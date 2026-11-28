// 기기 안 자동 분석: 영상을 0.2초 간격으로 넘기며 사람을 찾고(MediaPipe 사람 검출),
// 추적기로 ID를 잇고, 끊긴 조각은 옷 색·위치로 다시 잇는다(재식별).
// 서버 없이 동작하지만, 설계서 지적대로 여러 명이 겹치면 ID가 바뀌거나 짧은 ID가 생길 수 있다
// → 멤버 지정 화면의 교환·합치기로 고친다.

import type { ObjectDetector, PoseLandmarker } from '@mediapipe/tasks-vision';
import type { TrackSample } from '../core/types';
import { colorFeature, rectFeature } from './appearance';
import { fusePose, poseToBox, type PoseBox } from './pose';
import { makeStageFilter } from '../core/stage';
import type { Stage } from '../core/types';
import { CutDetector, frameSignature } from './scene';
import { Tracker, type Detection } from './tracker';

export const ANALYZE_STEP = 0.2; // 초 (5Hz). 멤버가 맞닿은 구간은 0.1초로 촘촘하게
const DENSE_STEP = 0.1;
export type Quality = 'fast' | 'accurate' | 'best';
export const QUALITY_LABEL: Record<Quality, string> = { fast: '빠르게', accurate: '정확하게', best: '최고 (포즈 사용·느림)' };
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
}

export class AnalyzeError extends Error {}

function assetBase(): string {
  return new URL('./mediapipe/', window.location.href).href;
}

type Vision = typeof import('@mediapipe/tasks-vision');
let visionPromise: Promise<{ vision: Vision; fileset: Awaited<ReturnType<Vision['FilesetResolver']['forVisionTasks']>> }> | null = null;

// 웹 링크(단일 HTML) 화면은 스크립트를 정해진 CDN에서만 불러올 수 있어, WASM 로더 스크립트만 jsDelivr에서 받는다
const CDN_LOADER = 'https://cdn.jsdelivr.net/npm/@mediapipe/tasks-vision@1.2.3/wasm/vision_wasm_internal.js';

function wasmAllowed(): boolean {
  try {
    new WebAssembly.Module(new Uint8Array([0, 97, 115, 109, 1, 0, 0, 0]));
    return true;
  } catch {
    return false;
  }
}

function loadVision() {
  visionPromise ??= (async () => {
    if (typeof WebAssembly === 'undefined' || !wasmAllowed()) {
      throw new AnalyzeError('이 화면에서는 보안 설정 때문에 자동으로 찾기를 쓸 수 없어요. Windows 앱이나 직접 배포한 웹 버전에서 해보세요.');
    }
    const vision = await import('@mediapipe/tasks-vision');
    const fileset = __SINGLE_FILE__
      ? { wasmLoaderPath: CDN_LOADER, wasmBinaryPath: assetBase() + 'vision_wasm_internal.wasm' }
      : await vision.FilesetResolver.forVisionTasks(assetBase().replace(/\/$/, ''));
    return { vision, fileset };
  })().catch((e) => {
    visionPromise = null;
    throw e;
  });
  return visionPromise;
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

async function makeDetector(quality: Quality, delegate: 'GPU' | 'CPU'): Promise<ObjectDetector> {
  const { vision, fileset } = await loadVision();
  const model = __SINGLE_FILE__ ? { modelAssetBuffer: await loadModelChunks(MODEL_FILE[quality]) } : { modelAssetPath: assetBase() + MODEL_FILE[quality] };
  return vision.ObjectDetector.createFromOptions(fileset, {
    baseOptions: { ...model, delegate },
    runningMode: 'IMAGE',
    categoryAllowlist: ['person'],
    scoreThreshold: 0.3,
    maxResults: 20,
  });
}

async function makePose(delegate: 'GPU' | 'CPU', numPoses: number): Promise<PoseLandmarker> {
  const { vision, fileset } = await loadVision();
  const model = __SINGLE_FILE__ ? { modelAssetBuffer: await loadModelChunks(POSE_FILE) } : { modelAssetPath: assetBase() + POSE_FILE };
  const make = (d: 'GPU' | 'CPU') =>
    vision.PoseLandmarker.createFromOptions(fileset, {
      baseOptions: { ...model, delegate: d },
      runningMode: 'IMAGE',
      numPoses,
      minPoseDetectionConfidence: 0.4,
      minPosePresenceConfidence: 0.4,
    });
  try {
    return await make(delegate);
  } catch {
    return make('CPU');
  }
}

function safeClose(d: { close(): void } | null) {
  try {
    d?.close();
  } catch {
    /* GPU 문맥이 이미 없으면 닫기도 실패할 수 있다 */
  }
}

function timeDetect(det: ObjectDetector, img: HTMLCanvasElement, n: number): number {
  det.detect(img); // 준비 운동
  const t0 = performance.now();
  for (let i = 0; i < n; i++) det.detect(img);
  return (performance.now() - t0) / n;
}

/** GPU가 있으면 GPU, 없거나 CPU보다 느리면(소프트웨어 렌더링 등) CPU */
async function pickDetector(quality: Quality, sample: HTMLCanvasElement): Promise<{ det: ObjectDetector; delegate: 'GPU' | 'CPU' }> {
  let gpu: ObjectDetector | null = null;
  try {
    gpu = await makeDetector(quality, 'GPU');
    const g = timeDetect(gpu, sample, 2);
    if (g < 120) return { det: gpu, delegate: 'GPU' };
    const cpu = await makeDetector(quality, 'CPU');
    const c = timeDetect(cpu, sample, 2);
    if (g <= c) {
      safeClose(cpu);
      return { det: gpu, delegate: 'GPU' };
    }
    safeClose(gpu);
    return { det: cpu, delegate: 'CPU' };
  } catch {
    safeClose(gpu);
    try {
      const cpu = await makeDetector(quality, 'CPU');
      timeDetect(cpu, sample, 0);
      return { det: cpu, delegate: 'CPU' };
    } catch (e) {
      if (e instanceof AnalyzeError) throw e;
      throw new AnalyzeError(`사람 검출 모델을 불러오지 못했어요. ${e instanceof Error ? e.message : String(e)}`.trim());
    }
  }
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

function loadVideo(url: string): Promise<HTMLVideoElement> {
  return new Promise((resolve, reject) => {
    const v = document.createElement('video');
    v.muted = true;
    v.playsInline = true;
    v.preload = 'auto';
    v.onloadeddata = () => resolve(v);
    v.onerror = () => reject(new AnalyzeError('영상을 열 수 없어요.'));
    v.src = url;
  });
}

export async function analyzeVideo(
  videoUrl: string,
  opts: { quality: Quality; expectedMembers?: number; stage?: Stage; onProgress: (p: AnalyzeProgress) => void; signal: AbortSignal },
): Promise<{ data: Record<string, TrackSample[]>; sampleRate: number; width: number; height: number; delegate: string }> {
  opts.onProgress({ stage: 'loading', ratio: 0 });
  const video = await loadVideo(videoUrl);
  const W = video.videoWidth;
  const H = video.videoHeight;
  const duration = video.duration;
  if (!W || !H || !Number.isFinite(duration)) throw new AnalyzeError('영상 크기나 길이를 알 수 없어요.');

  const scale = W / WORK_WIDTH[opts.quality];
  const canvas = document.createElement('canvas');
  canvas.width = WORK_WIDTH[opts.quality];
  canvas.height = Math.round(H / scale);
  const ctx = canvas.getContext('2d', { willReadFrequently: true })!;

  await seek(video, Math.min(duration / 2, duration - 0.01));
  ctx.drawImage(video, 0, 0, canvas.width, canvas.height);
  if (!document.createElement('canvas').getContext('webgl2')) {
    throw new AnalyzeError('이 브라우저에서 WebGL을 쓸 수 없어 자동으로 찾기를 할 수 없어요. 최신 Chrome·Edge·Safari나 Windows 앱에서 해보세요.');
  }
  const { det, delegate } = await pickDetector(opts.quality, canvas);
  let pose: PoseLandmarker | null = null;
  if (opts.quality === 'best') {
    try {
      pose = await makePose(delegate, Math.min(12, (opts.expectedMembers ?? 6) + 2));
    } catch (e) {
      safeClose(det);
      throw new AnalyzeError(`포즈 모델을 불러오지 못했어요. "정확하게"로 해보세요. ${e instanceof Error ? e.message : ''}`.trim());
    }
  }

  // 장면 전환 감지용 작은 화면
  const tiny = document.createElement('canvas');
  tiny.width = 48;
  tiny.height = Math.max(8, Math.round((48 * H) / W));
  const tctx = tiny.getContext('2d', { willReadFrequently: true })!;
  const cuts = new CutDetector();
  // 무대 바닥을 찍어 두었으면 발이 무대 밖인 사람(관객·스태프)은 뺀다
  const onStage = makeStageFilter(opts.stage);

  try {
    const tracker = new Tracker({ expectedMembers: opts.expectedMembers });
    const started = performance.now();
    let lastUi = 0;
    let frames = 0;

    for (let t = 0; t < duration; ) {
      if (opts.signal.aborted) throw new DOMException('분석을 멈췄어요.', 'AbortError');
      t = Math.min(duration - 0.01, t);
      await seek(video, t);
      ctx.drawImage(video, 0, 0, canvas.width, canvas.height);
      tctx.drawImage(canvas, 0, 0, tiny.width, tiny.height);
      const cut = cuts.push(frameSignature(tctx.getImageData(0, 0, tiny.width, tiny.height)));
      const res = det.detect(canvas);
      const poseRes = pose ? pose.detect(canvas) : null;
      const img = res.detections.length || poseRes?.landmarks.length ? ctx.getImageData(0, 0, canvas.width, canvas.height) : null;
      let dets: Detection[] = [];
      for (const d of res.detections) {
        const b = d.boundingBox;
        if (!b || b.width < 4 || b.height < 10) continue;
        if (onStage && !onStage(b.originX * scale, b.originY * scale, b.width * scale, b.height * scale)) continue;
        dets.push({
          x: b.originX * scale,
          y: b.originY * scale,
          w: b.width * scale,
          h: b.height * scale,
          score: d.categories[0]?.score ?? 0,
          feat: img ? colorFeature(img, b.originX, b.originY, b.width, b.height) : undefined,
        });
      }
      if (poseRes && poseRes.landmarks.length) {
        const poses: PoseBox[] = [];
        for (const lm of poseRes.landmarks) {
          const pb = poseToBox(lm.map((p) => ({ x: p.x * canvas.width * scale, y: p.y * canvas.height * scale, v: p.visibility ?? 1 })));
          if (pb && (!onStage || onStage(pb.box.x, pb.box.y, pb.box.w, pb.box.h))) poses.push(pb);
        }
        dets = fusePose(dets, poses, (r) => (img ? rectFeature(img, r.x / scale, r.y / scale, r.w / scale, r.h / scale) : undefined));
      }
      tracker.update(t, dets, { cut });
      frames++;

      const now = performance.now();
      if (now - lastUi > 150) {
        lastUi = now;
        const ratio = Math.min(1, (t + ANALYZE_STEP) / duration);
        const elapsed = (now - started) / 1000;
        opts.onProgress({ stage: 'detecting', ratio, etaSec: ratio > 0.02 ? (elapsed / ratio) * (1 - ratio) : undefined, people: dets.length });
        // 화면이 멈추지 않게 잠깐 양보
        await new Promise((r) => setTimeout(r, 0));
      }
      if (t >= duration - 0.011) break;
      // 0.1초 단위로 맞춰 두어 시각이 어긋나지 않게
      t = Math.round((t + (tracker.crowded() ? DENSE_STEP : ANALYZE_STEP)) * 10) / 10;
    }
    if (frames === 0) throw new AnalyzeError('영상에서 프레임을 읽지 못했어요.');
    opts.onProgress({ stage: 'linking', ratio: 1 });
    await new Promise((r) => setTimeout(r, 0));
    const data = tracker.result(ANALYZE_STEP);
    opts.onProgress({ stage: 'done', ratio: 1 });
    return { data, sampleRate: 1 / ANALYZE_STEP, width: W, height: H, delegate };
  } finally {
    safeClose(det);
    safeClose(pose);
    video.removeAttribute('src');
    video.load();
  }
}
