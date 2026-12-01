// 기기 안 자동 분석 (빠르고 화면이 멈추지 않게)
//
// - 프레임 꺼내기: 영상을 소리 없이 빠르게 재생하며 requestVideoFrameCallback으로 필요한 프레임만 잡는다.
//   (예전처럼 0.2초마다 되감기(seek)하면 아이폰·아이패드에서 특히 느리다) 지원하지 않으면 되감기 방식.
// - 검출: 백그라운드 워커 여러 개가 나눠서 한다 (CPU 코어 수에 맞춰). GPU를 쓰면 워커 하나.
//   워커를 못 쓰는 환경이면 화면 스레드에서 한다.
// - 추적: 결과를 시간 순서대로 다시 맞춰 추적기에 넣는다 (멤버가 맞닿으면 0.1초 간격으로 촘촘하게).

import type { Stage, TrackSample } from '../core/types';
import { dropAudience } from './audience';
import type { EngineConfig } from './engine';
import type { Quality } from './quality';
import { CutDetector, frameSignature } from './scene';
import { Tracker, type Detection } from './tracker';
import type { WorkerInit, WorkerReply } from './worker';
import DetectWorker from './worker?worker&inline';

export type { Quality } from './quality';
export { QUALITY_LABEL } from './quality';

export const ANALYZE_STEP = 0.2; // 초 (5Hz). 멤버가 맞닿은 구간은 0.1초로 촘촘하게
const DENSE_STEP = 0.1;

const MODEL_FILE: Record<Quality, string> = { fast: 'person_detector_fast.tflite', accurate: 'person_detector.tflite', best: 'person_detector.tflite' };
const POSE_FILE = 'pose_landmarker.task';
/** 검출·색 특징 계산용 축소 폭. "최고"는 멀리 있는 작은 멤버도 잡도록 크게 */
const WORK_WIDTH: Record<Quality, number> = { fast: 640, accurate: 640, best: 960 };

export interface AnalyzeProgress {
  stage: 'loading' | 'detecting' | 'linking' | 'done';
  ratio: number;
  /** 지금까지 걸린 시간으로 추정한 남은 시간(초) */
  etaSec?: number;
  people?: number;
  /** 분석 방식 설명 (예: "워커 3개 · CPU") */
  mode?: string;
}

export class AnalyzeError extends Error {}

export interface AnalyzeResult {
  data: Record<string, TrackSample[]>;
  sampleRate: number;
  width: number;
  height: number;
  delegate: string;
  /** 분석에 걸린 시간(초) */
  seconds: number;
  /** 추적기에 넣은 검출 기록 (개발용 내보내기: 영상 없이 추적을 다시 돌려 볼 수 있게) */
  frames: RecordedFrame[];
  /** 영상 전체로 보아 관객으로 뺀 ID (결과에는 있지만 '멤버 아님'으로 숨김) */
  excluded: number[];
  /** 무대 위 인원 (알려주지 않았으면 추정값) */
  estimatedMembers: number;
}

/** [시각, 화면 전환 여부, 검출들([x, y, w, h, 점수, ...겉모습 48칸])] */
export type RecordedFrame = [number, 0 | 1, number[][]];

function assetBase(): string {
  return new URL('./mediapipe/', document.baseURI).href;
}

// 웹 링크(단일 HTML) 화면은 스크립트를 정해진 CDN에서만 불러올 수 있어, WASM 로더 스크립트만 jsDelivr에서 받는다
const CDN = 'https://cdn.jsdelivr.net/npm/@mediapipe/tasks-vision@1.2.3/wasm/';

function wasmAllowed(): boolean {
  try {
    new WebAssembly.Module(new Uint8Array([0, 97, 115, 109, 1, 0, 0, 0]));
    return true;
  } catch {
    return false;
  }
}

const modelCache = new Map<string, Promise<Uint8Array>>();

/** 웹 링크 버전: 모델이 base64 텍스트 조각(.b64.0.txt, .b64.1.txt…)으로 올라가 있어 받아서 합친다 */
function loadModelChunks(file: string): Promise<Uint8Array> {
  let p = modelCache.get(file);
  if (!p) {
    p = (async () => {
      const parts: Uint8Array[] = [];
      for (let i = 0; ; i++) {
        const res = await fetch(`${assetBase()}${file}.b64.${i}.txt`);
        if (!res.ok) break;
        const bin = atob((await res.text()).trim());
        const u = new Uint8Array(bin.length);
        for (let k = 0; k < bin.length; k++) u[k] = bin.charCodeAt(k);
        parts.push(u);
      }
      if (parts.length === 0) throw new AnalyzeError('사람 검출 모델 파일을 찾지 못했어요.');
      const out = new Uint8Array(parts.reduce((n, x) => n + x.length, 0));
      let o = 0;
      for (const x of parts) {
        out.set(x, o);
        o += x.length;
      }
      return out;
    })();
    p.catch(() => modelCache.delete(file));
    modelCache.set(file, p);
  }
  return p;
}

async function modelSource(file: string): Promise<{ url: string } | { buffer: Uint8Array }> {
  return __SINGLE_FILE__ ? { buffer: await loadModelChunks(file) } : { url: assetBase() + file };
}

// ───────── 영상 ─────────

function loadVideo(url: string): Promise<HTMLVideoElement> {
  return new Promise((resolve, reject) => {
    const v = document.createElement('video');
    v.muted = true;
    v.playsInline = true;
    v.preload = 'auto';
    v.setAttribute('aria-hidden', 'true');
    // 재생 중 프레임 콜백을 받으려면 문서 안에 있어야 한다 (화면에는 안 보이게)
    Object.assign(v.style, { position: 'fixed', left: '0', top: '0', width: '2px', height: '2px', opacity: '0', pointerEvents: 'none' });
    document.body.appendChild(v);
    v.onloadeddata = () => resolve(v);
    v.onerror = () => {
      v.remove();
      reject(new AnalyzeError('영상을 열 수 없어요.'));
    };
    v.src = url;
  });
}

function seek(video: HTMLVideoElement, t: number): Promise<void> {
  return new Promise((resolve, reject) => {
    const done = () => {
      video.removeEventListener('seeked', done);
      video.removeEventListener('error', fail);
      resolve();
    };
    const fail = () => {
      video.removeEventListener('seeked', done);
      video.removeEventListener('error', fail);
      reject(new AnalyzeError('영상을 읽는 중 오류가 났어요.'));
    };
    video.addEventListener('seeked', done);
    video.addEventListener('error', fail);
    video.currentTime = t;
  });
}

type VideoRVFC = HTMLVideoElement & {
  requestVideoFrameCallback?: (cb: (now: number, meta: { mediaTime: number }) => void) => number;
  cancelVideoFrameCallback?: (h: number) => void;
};

/**
 * 필요한 시각의 프레임을 차례로 넘겨준다.
 * onFrame이 false를 돌려주면(뒤가 밀림) 잠시 멈췄다가 resume()으로 이어 간다.
 */
interface FrameProducer {
  run(): Promise<void>;
  resume(): void;
  stop(): void;
}

function playbackProducer(video: VideoRVFC, duration: number, nextStep: () => number, onFrame: (t: number) => boolean): FrameProducer {
  let next = 0;
  let stopped = false;
  let handle = 0;
  let waiting = false;
  let resolveRun: () => void = () => {};
  let rejectRun: (e: unknown) => void = () => {};
  let lastProgress = performance.now();

  const finish = () => {
    if (stopped) return;
    stopped = true;
    video.pause();
    resolveRun();
  };

  const cb = (_now: number, meta: { mediaTime: number }) => {
    if (stopped) return;
    const t = meta.mediaTime;
    if (t + 0.02 >= next) {
      lastProgress = performance.now();
      const ok = onFrame(t);
      next = Math.round((t + nextStep()) * 100) / 100;
      if (!ok) {
        waiting = true;
        video.pause();
      }
    }
    if (next >= duration - 0.01) {
      finish();
      return;
    }
    handle = video.requestVideoFrameCallback!(cb);
  };

  return {
    run() {
      return new Promise<void>((resolve, reject) => {
        resolveRun = resolve;
        rejectRun = reject;
        video.currentTime = 0;
        video.playbackRate = 2;
        video.onended = () => finish();
        handle = video.requestVideoFrameCallback!(cb);
        video.play().catch((e) => rejectRun(new AnalyzeError(`영상을 재생할 수 없어요: ${e instanceof Error ? e.message : e}`)));
        // 다른 앱으로 갔다 오면 재생이 멈춰 있을 수 있어 이어서 재생
        const watchdog = setInterval(() => {
          if (stopped) return clearInterval(watchdog);
          if (!waiting && video.paused && !video.ended) void video.play().catch(() => {});
          if (performance.now() - lastProgress > 15000 && !waiting) {
            clearInterval(watchdog);
            stopped = true;
            rejectRun(new AnalyzeError('영상 재생이 멈췄어요. 화면을 켠 채로 다시 시도하세요.'));
          }
        }, 1000);
      });
    },
    resume() {
      if (!waiting || stopped) return;
      waiting = false;
      lastProgress = performance.now();
      void video.play().catch(() => {});
    },
    stop() {
      stopped = true;
      video.cancelVideoFrameCallback?.(handle);
      video.pause();
    },
  };
}

function seekProducer(video: HTMLVideoElement, duration: number, nextStep: () => number, onFrame: (t: number) => boolean): FrameProducer {
  let stopped = false;
  let wake: (() => void) | null = null;
  return {
    async run() {
      for (let t = 0; t < duration && !stopped; ) {
        t = Math.min(duration - 0.01, t);
        await seek(video, t);
        if (!onFrame(t)) await new Promise<void>((r) => (wake = r));
        if (t >= duration - 0.011) break;
        t = Math.round((t + nextStep()) * 10) / 10;
      }
    },
    resume() {
      wake?.();
      wake = null;
    },
    stop() {
      stopped = true;
      wake?.();
    },
  };
}

// ───────── 검출 실행기 (워커 여러 개 또는 화면 스레드) ─────────

interface Detector {
  /** 동시에 맡길 수 있는 프레임 수 */
  capacity: number;
  delegate: string;
  mode: string;
  detect(id: number, canvas: HTMLCanvasElement, scale: number): Promise<Detection[]>;
  close(): void;
}

function poolSize(quality: Quality): number {
  const cores = navigator.hardwareConcurrency || 4;
  const ios = /iPad|iPhone|iPod/.test(navigator.userAgent) || (navigator.platform === 'MacIntel' && navigator.maxTouchPoints > 1);
  let n = Math.max(1, Math.min(4, Math.floor(cores / 2)));
  if (ios) n = Math.min(n, 2); // 메모리 여유
  if (quality === 'best') n = Math.min(n, 2);
  return n;
}

async function makeWorkerPool(quality: Quality, sample: HTMLCanvasElement, scale: number, base: Omit<WorkerInit, 'type' | 'sample' | 'scale' | 'tryGpu'>): Promise<Detector> {
  const workers: Worker[] = [];
  const pending = new Map<number, { resolve: (d: Detection[]) => void; reject: (e: unknown) => void; w: number }>();
  const load: number[] = [];

  const start = (tryGpu: boolean) =>
    new Promise<{ w: Worker; reply: Extract<WorkerReply, { type: 'ready' }> }>((resolve, reject) => {
      const w = new DetectWorker();
      const idx = workers.length;
      workers.push(w);
      load.push(0);
      const timer = setTimeout(() => reject(new AnalyzeError('검출 워커가 응답하지 않아요.')), 90000);
      w.onmessage = (e: MessageEvent<WorkerReply>) => {
        const m = e.data;
        if (m.type === 'ready') {
          clearTimeout(timer);
          w.onmessage = (ev: MessageEvent<WorkerReply>) => {
            const r = ev.data;
            if (r.type === 'result' || (r.type === 'error' && r.id !== undefined)) {
              const p = pending.get(r.id!);
              if (!p) return;
              pending.delete(r.id!);
              load[idx]--;
              if (r.type === 'result') p.resolve(r.dets);
              else p.reject(new AnalyzeError(r.message));
            }
          };
          resolve({ w, reply: m });
        } else if (m.type === 'error') {
          clearTimeout(timer);
          reject(new AnalyzeError(m.message));
        }
      };
      w.onerror = (e) => {
        clearTimeout(timer);
        reject(new AnalyzeError(e.message || '검출 워커를 시작하지 못했어요.'));
      };
      void createImageBitmap(sample).then((bm) => {
        const msg: WorkerInit = { ...base, type: 'init', sample: bm, scale, tryGpu };
        w.postMessage(msg, [bm]);
      });
    });

  const close = () => {
    for (const w of workers) {
      w.postMessage({ type: 'close' });
      setTimeout(() => w.terminate(), 2000);
    }
    for (const p of pending.values()) p.reject(new DOMException('분석을 멈췄어요.', 'AbortError'));
    pending.clear();
  };

  try {
    const first = await start(true);
    let delegate = first.reply.delegate;
    // GPU면 워커 하나로 충분 (여러 개면 GPU를 나눠 써서 오히려 느려짐)
    if (delegate === 'CPU') {
      const more = poolSize(quality) - 1;
      const extra = await Promise.allSettled(Array.from({ length: more }, () => start(false)));
      // 시작 못 한 워커는 버린다
      extra.forEach((r, i) => {
        if (r.status === 'rejected') {
          const w = workers[i + 1];
          w.terminate();
          load[i + 1] = Infinity;
        }
      });
    }
    const alive = load.filter((l) => l !== Infinity).length;
    return {
      capacity: alive * 2,
      delegate,
      mode: `백그라운드 ${alive}개 · ${delegate}`,
      async detect(id, canvas, sc) {
        let wi = 0;
        for (let i = 1; i < load.length; i++) if (load[i] < load[wi]) wi = i;
        const bm = await createImageBitmap(canvas);
        load[wi]++;
        return new Promise<Detection[]>((resolve, reject) => {
          pending.set(id, { resolve, reject, w: wi });
          workers[wi].postMessage({ type: 'frame', id, bitmap: bm, scale: sc }, [bm]);
        });
      },
      close,
    };
  } catch (e) {
    close();
    throw e;
  }
}

async function makeMainThreadDetector(quality: Quality, sample: HTMLCanvasElement, scale: number, cfg: Omit<EngineConfig, 'fileset' | 'tryGpu'>): Promise<Detector> {
  if (typeof WebAssembly === 'undefined' || !wasmAllowed()) {
    throw new AnalyzeError('이 화면에서는 보안 설정 때문에 자동으로 찾기를 쓸 수 없어요. Windows 앱이나 직접 배포한 웹 버전에서 해보세요.');
  }
  const { Engine } = await import('./engine');
  const vision = await import('@mediapipe/tasks-vision');
  const fileset = __SINGLE_FILE__
    ? { wasmLoaderPath: CDN + 'vision_wasm_internal.js', wasmBinaryPath: assetBase() + 'vision_wasm_internal.wasm' }
    : await vision.FilesetResolver.forVisionTasks(assetBase().replace(/\/$/, ''));
  const engine = new Engine({ ...cfg, fileset: () => fileset, tryGpu: true });
  const ctx = sample.getContext('2d', { willReadFrequently: true })!;
  try {
    await engine.init({ canvas: sample, ctx, scale });
  } catch (e) {
    throw new AnalyzeError(`사람 검출 모델을 불러오지 못했어요. ${e instanceof Error ? e.message : String(e)}`.trim());
  }
  void quality;
  return {
    capacity: 1,
    delegate: engine.delegate,
    mode: `화면 스레드 · ${engine.delegate}`,
    async detect(_id, canvas, sc) {
      const c = canvas.getContext('2d', { willReadFrequently: true })!;
      return engine.detect({ canvas, ctx: c, scale: sc });
    },
    close: () => engine.close(),
  };
}

// ───────── 분석 ─────────

export async function analyzeVideo(
  videoUrl: string,
  opts: {
    quality: Quality;
    expectedMembers?: number;
    stage?: Stage;
    onProgress: (p: AnalyzeProgress) => void;
    signal: AbortSignal;
    /** 테스트용: 워커를 쓰지 않음 / 되감기 방식으로 */
    forceMainThread?: boolean;
    forceSeek?: boolean;
  },
): Promise<AnalyzeResult> {
  opts.onProgress({ stage: 'loading', ratio: 0 });
  if (!document.createElement('canvas').getContext('webgl2')) {
    throw new AnalyzeError('이 브라우저에서 WebGL을 쓸 수 없어 자동으로 찾기를 할 수 없어요. 최신 Chrome·Edge·Safari나 Windows 앱에서 해보세요.');
  }
  const video = (await loadVideo(videoUrl)) as VideoRVFC;
  const started = performance.now();
  const W = video.videoWidth;
  const H = video.videoHeight;
  const duration = video.duration;
  let detector: Detector | null = null;
  let producer: FrameProducer | null = null;
  try {
    if (!W || !H || !Number.isFinite(duration)) throw new AnalyzeError('영상 크기나 길이를 알 수 없어요.');
    const workW = Math.min(WORK_WIDTH[opts.quality], W);
    const scale = W / workW;
    const workH = Math.round(H / scale);
    const mkCanvas = () => {
      const c = document.createElement('canvas');
      c.width = workW;
      c.height = workH;
      return c;
    };

    // 모델 준비용 표본 프레임
    const sample = mkCanvas();
    await seek(video, Math.min(duration / 2, duration - 0.01));
    sample.getContext('2d')!.drawImage(video, 0, 0, workW, workH);

    const detModel = await modelSource(MODEL_FILE[opts.quality]);
    const poseModel = opts.quality === 'best' ? await modelSource(POSE_FILE) : undefined;
    const numPoses = Math.min(12, (opts.expectedMembers ?? 6) + 2);
    const canWorker = !opts.forceMainThread && typeof Worker !== 'undefined' && typeof OffscreenCanvas !== 'undefined' && typeof createImageBitmap !== 'undefined';
    if (canWorker) {
      try {
        detector = await makeWorkerPool(opts.quality, sample, scale, {
          quality: opts.quality,
          loaderUrl: __SINGLE_FILE__ ? CDN + 'vision_wasm_module_internal.js' : assetBase() + 'vision_wasm_module_internal.js',
          wasmUrl: assetBase() + 'vision_wasm_module_internal.wasm',
          detModel,
          poseModel,
          numPoses,
          stage: opts.stage,
        });
      } catch (e) {
        console.warn('워커로 분석할 수 없어 화면 스레드에서 해요:', e);
        detector = null;
      }
    }
    detector ??= await makeMainThreadDetector(opts.quality, sample, scale, { quality: opts.quality, detModel, poseModel, numPoses, stage: opts.stage });
    if (opts.signal.aborted) throw new DOMException('분석을 멈췄어요.', 'AbortError');

    const tracker = new Tracker({ expectedMembers: opts.expectedMembers, frameH: H });
    const recorded: RecordedFrame[] = [];
    const cuts = new CutDetector();
    const tiny = document.createElement('canvas');
    tiny.width = 48;
    tiny.height = Math.max(8, Math.round((48 * H) / W));
    const tctx = tiny.getContext('2d', { willReadFrequently: true })!;

    // 프레임 → 검출(병렬) → 시간 순서대로 추적기에
    const canvases: HTMLCanvasElement[] = [];
    const freeCanvas = () => canvases.pop() ?? mkCanvas();
    let nextId = 0;
    let consumeId = 0;
    let inFlight = 0;
    let lastPeople = 0;
    let lastUi = 0;
    const done = new Map<number, { t: number; cut: boolean; dets: Detection[] }>();
    let failure: unknown = null;
    let finishedProducing = false;
    let resolveAll: () => void = () => {};
    const allDone = new Promise<void>((r) => (resolveAll = r));

    const drain = () => {
      while (done.has(consumeId)) {
        const r = done.get(consumeId)!;
        done.delete(consumeId);
        consumeId++;
        // 관객(화면 아래 잘린 앞줄 머리, 카메라 바로 앞 사람)은 추적에서 뺀다
        tracker.update(r.t, dropAudience(r.dets, W, H), { cut: r.cut });
        recorded.push([r.t, r.cut ? 1 : 0, r.dets.map((d) => [d.x, d.y, d.w, d.h, d.score, ...(d.feat ? Array.from(d.feat) : [])].map((v) => Math.round(v * 1000) / 1000))]);
        lastPeople = r.dets.length;
        const now = performance.now();
        if (now - lastUi > 200) {
          lastUi = now;
          const ratio = Math.min(1, r.t / duration);
          const elapsed = (now - started) / 1000;
          opts.onProgress({ stage: 'detecting', ratio, etaSec: ratio > 0.03 ? (elapsed / ratio) * (1 - ratio) : undefined, people: lastPeople, mode: detector!.mode });
        }
      }
      if (finishedProducing && inFlight === 0) resolveAll();
    };

    const onFrame = (t: number): boolean => {
      if (failure || opts.signal.aborted) return false;
      const c = freeCanvas();
      c.getContext('2d')!.drawImage(video, 0, 0, workW, workH);
      tctx.drawImage(c, 0, 0, tiny.width, tiny.height);
      const cut = cuts.push(frameSignature(tctx.getImageData(0, 0, tiny.width, tiny.height)));
      const id = nextId++;
      inFlight++;
      detector!
        .detect(id, c, scale)
        .then((dets) => done.set(id, { t, cut, dets }))
        .catch((e) => {
          failure ??= e;
          done.set(id, { t, cut, dets: [] });
        })
        .finally(() => {
          inFlight--;
          canvases.push(c);
          drain();
          if (inFlight < detector!.capacity) producer?.resume();
          if (failure) resolveAll();
        });
      return inFlight < detector!.capacity;
    };

    const useRvfc = !opts.forceSeek && typeof video.requestVideoFrameCallback === 'function';
    const step = () => (tracker.crowded() ? DENSE_STEP : ANALYZE_STEP);
    producer = useRvfc ? playbackProducer(video, duration, step, onFrame) : seekProducer(video, duration, step, onFrame);
    const abort = () => producer?.stop();
    opts.signal.addEventListener('abort', abort);
    try {
      await producer.run();
      finishedProducing = true;
      drain();
      await allDone;
    } finally {
      opts.signal.removeEventListener('abort', abort);
    }
    if (opts.signal.aborted) throw new DOMException('분석을 멈췄어요.', 'AbortError');
    if (failure) throw failure instanceof Error ? failure : new AnalyzeError(String(failure));
    if (nextId === 0) throw new AnalyzeError('영상에서 프레임을 읽지 못했어요.');

    opts.onProgress({ stage: 'linking', ratio: 1, mode: detector.mode });
    await new Promise((r) => setTimeout(r, 0));
    const data = tracker.result(ANALYZE_STEP);
    opts.onProgress({ stage: 'done', ratio: 1, mode: detector.mode });
    return { data, sampleRate: 1 / ANALYZE_STEP, width: W, height: H, delegate: detector.mode, seconds: (performance.now() - started) / 1000, frames: recorded, excluded: tracker.excluded, estimatedMembers: tracker.estimated };
  } finally {
    producer?.stop();
    detector?.close();
    video.removeAttribute('src');
    video.load();
    video.remove();
  }
}
