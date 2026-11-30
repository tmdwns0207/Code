// 사람 검출 엔진: 모델 준비 + 한 프레임 검출. 화면(메인 스레드)과 백그라운드 워커에서 같이 쓴다.

// 정적 import: 워커 번들 안에 함께 묶여야 한다 (화면 스레드에서는 이 파일 자체를 필요할 때 불러온다)
import { ObjectDetector, PoseLandmarker } from '@mediapipe/tasks-vision';

export interface WasmFileset {
  wasmLoaderPath: string;
  wasmBinaryPath: string;
}
import { makeStageFilter } from '../core/stage';
import type { Stage } from '../core/types';
import { colorFeature, rectFeature } from './appearance';
import { fusePose, poseToBox, type PoseBox } from './pose';
import { applyBoost, boostFor, lightStats, smoothBoost, type Boost } from './lowlight';
import type { Detection } from './tracker';

import type { Quality } from './quality';
export type { Quality };

export interface EngineConfig {
  quality: Quality;
  /** 모델 파일: 주소 또는 내용 */
  detModel: { url: string } | { buffer: Uint8Array };
  poseModel?: { url: string } | { buffer: Uint8Array };
  numPoses: number;
  /** WASM 로더 주소 만들기 (한 워커에서 모델을 둘 만들 때 주소가 달라야 함) */
  fileset: (n: number) => Promise<WasmFileset> | WasmFileset;
  /** GPU를 써 볼지 (false면 CPU만) */
  tryGpu: boolean;
  stage?: Stage;
  /** 어두운 프레임 밝기 보정 (기본 켬) */
  lowLight?: boolean;
  /** (비교용) 보정 세기 */
  boostOptions?: import('./lowlight').BoostOptions;
  /** 어두운 프레임은 원본과 보정본을 둘 다 검출해 합친다 (기본 켬, false면 보정본만) */
  union?: boolean;
}

export interface FrameInput {
  /** 축소한 프레임이 그려진 캔버스 */
  canvas: HTMLCanvasElement | OffscreenCanvas;
  ctx: CanvasRenderingContext2D | OffscreenCanvasRenderingContext2D;
  /** 원본 영상 픽셀 / 축소 캔버스 픽셀 */
  scale: number;
}

type DetectableCanvas = HTMLCanvasElement & OffscreenCanvas;

export class Engine {
  private det: ObjectDetector | null = null;
  private pose: PoseLandmarker | null = null;
  delegate: 'GPU' | 'CPU' = 'CPU';
  msPerFrame = 0;
  private onStage: ReturnType<typeof makeStageFilter>;
  private n = 0;
  /** 어두운 영상 보정 값 (프레임 사이에 천천히 바뀜) */
  private boost: Boost | null = null;
  /** 보정한 프레임 수 (진행 표시·확인용) */
  boosted = 0;

  constructor(private readonly cfg: EngineConfig) {
    this.onStage = makeStageFilter(cfg.stage);
  }

  private async make(delegate: 'GPU' | 'CPU'): Promise<ObjectDetector> {
    const m = this.cfg.detModel;
    return ObjectDetector.createFromOptions(await this.cfg.fileset(this.n++), {
      baseOptions: { ...('url' in m ? { modelAssetPath: m.url } : { modelAssetBuffer: m.buffer }), delegate },
      runningMode: 'IMAGE',
      categoryAllowlist: ['person'],
      // 어두운 프레임에서는 점수가 낮게 나와 0.2까지 받고, 밝은 프레임은 detect()에서 0.3으로 거른다
      scoreThreshold: 0.2,
      maxResults: 20,
    });
  }

  private time(det: ObjectDetector, img: FrameInput, n: number): number {
    det.detect(img.canvas as DetectableCanvas);
    const t0 = performance.now();
    for (let i = 0; i < n; i++) det.detect(img.canvas as DetectableCanvas);
    return n ? (performance.now() - t0) / n : 0;
  }

  /** GPU가 있으면 GPU, 없거나 CPU보다 느리면(소프트웨어 렌더링 등) CPU */
  async init(sample: FrameInput): Promise<void> {
    let gpu: ObjectDetector | null = null;
    if (this.cfg.tryGpu) {
      try {
        gpu = await this.make('GPU');
        const g = this.time(gpu, sample, 2);
        if (g < 120) {
          this.det = gpu;
          this.delegate = 'GPU';
          this.msPerFrame = g;
        } else {
          const cpu = await this.make('CPU');
          const c = this.time(cpu, sample, 2);
          if (g <= c) {
            safeClose(cpu);
            this.det = gpu;
            this.delegate = 'GPU';
            this.msPerFrame = g;
          } else {
            safeClose(gpu);
            this.det = cpu;
            this.msPerFrame = c;
          }
        }
      } catch {
        safeClose(gpu);
      }
    }
    if (!this.det) {
      this.det = await this.make('CPU');
      this.msPerFrame = this.time(this.det, sample, 1);
      this.delegate = 'CPU';
    }
    if (this.cfg.quality === 'best' && this.cfg.poseModel) {
      const m = this.cfg.poseModel;
      const mk = async (d: 'GPU' | 'CPU') =>
        PoseLandmarker.createFromOptions(await this.cfg.fileset(this.n++), {
          baseOptions: { ...('url' in m ? { modelAssetPath: m.url } : { modelAssetBuffer: m.buffer }), delegate: d },
          runningMode: 'IMAGE',
          numPoses: this.cfg.numPoses,
          minPoseDetectionConfidence: 0.4,
          minPosePresenceConfidence: 0.4,
        });
      try {
        this.pose = await mk(this.delegate);
      } catch {
        this.pose = await mk('CPU');
      }
    }
  }

  detect(f: FrameInput): Detection[] {
    if (!this.det) throw new Error('엔진이 준비되지 않았어요');
    const { canvas, ctx, scale } = f;
    const onStage = this.onStage;
    // 어두우면 검출 전에 밝기 보정 (옷 색 특징도 보정한 화면에서 잰다)
    let img: ImageData | null = ctx.getImageData(0, 0, canvas.width, canvas.height);
    const stats = lightStats(img.data);
    // 보정한 화면만 쓰면 잡음이 커져 오히려 놓치는 사람이 생기므로(측정: 61%→39%),
    // 어두운 프레임은 원본과 보정본을 둘 다 검출해 합친다(측정: 매우 어두운 영상 43%→55%)
    this.boost = this.cfg.lowLight === false ? null : smoothBoost(this.boost, boostFor(stats, this.cfg.boostOptions));
    const orig = this.boost && this.cfg.union !== false ? this.det.detect(canvas as DetectableCanvas).detections : null;
    const dark = !!this.boost;
    if (this.boost) {
      applyBoost(img.data, this.boost);
      ctx.putImageData(img, 0, 0);
      this.boosted++;
    }
    const res0 = this.det.detect(canvas as DetectableCanvas);
    const res = orig ? { detections: mergeDetections(orig, res0.detections) } : res0;
    const poseRes = this.pose ? this.pose.detect(canvas as DetectableCanvas) : null;
    if (!res.detections.length && !poseRes?.landmarks.length) img = null;
    const minScore = dark ? 0.2 : 0.3;
    let dets: Detection[] = [];
    for (const d of res.detections) {
      const b = d.boundingBox;
      if (!b || b.width < 4 || b.height < 10) continue;
      if ((d.categories[0]?.score ?? 0) < minScore) continue;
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
    return dets;
  }

  close() {
    safeClose(this.det);
    safeClose(this.pose);
    this.det = null;
    this.pose = null;
  }
}

type MpDet = ReturnType<ObjectDetector['detect']>['detections'][number];

/** 두 검출 목록 합치기: 많이 겹치면(IoU>0.5) 점수 높은 쪽만 */
function mergeDetections(a: MpDet[], b: MpDet[]): MpDet[] {
  const all = [...a, ...b].filter((d) => d.boundingBox).sort((x, y) => (y.categories[0]?.score ?? 0) - (x.categories[0]?.score ?? 0));
  const out: MpDet[] = [];
  const iou = (p: NonNullable<MpDet['boundingBox']>, q: NonNullable<MpDet['boundingBox']>) => {
    const x1 = Math.max(p.originX, q.originX);
    const y1 = Math.max(p.originY, q.originY);
    const x2 = Math.min(p.originX + p.width, q.originX + q.width);
    const y2 = Math.min(p.originY + p.height, q.originY + q.height);
    const i = Math.max(0, x2 - x1) * Math.max(0, y2 - y1);
    return i / (p.width * p.height + q.width * q.height - i);
  };
  for (const d of all) if (!out.some((o) => iou(o.boundingBox!, d.boundingBox!) > 0.5)) out.push(d);
  return out;
}

export function safeClose(d: { close(): void } | null) {
  try {
    d?.close();
  } catch {
    /* GPU 문맥이 이미 없으면 닫기도 실패할 수 있다 */
  }
}
