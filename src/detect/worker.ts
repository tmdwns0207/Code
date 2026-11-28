// 백그라운드 검출 워커: 화면이 멈추지 않도록 무거운 검출을 여기서 한다.
// 메인 스레드가 축소한 프레임(ImageBitmap)을 보내면, 사람 박스·옷 색 특징을 돌려준다.

import { Engine, type EngineConfig, type Quality } from './engine';
import type { Stage } from '../core/types';

export type WorkerInit = {
  type: 'init';
  quality: Quality;
  loaderUrl: string; // 모듈판 WASM 로더 (vision_wasm_module_internal.js)
  wasmUrl: string;
  detModel: { url: string } | { buffer: Uint8Array };
  poseModel?: { url: string } | { buffer: Uint8Array };
  numPoses: number;
  tryGpu: boolean;
  stage?: Stage;
  sample: ImageBitmap;
  scale: number;
};

export type WorkerFrame = { type: 'frame'; id: number; bitmap: ImageBitmap; scale: number };

export type WorkerReply =
  | { type: 'ready'; delegate: 'GPU' | 'CPU'; msPerFrame: number }
  | { type: 'result'; id: number; dets: { x: number; y: number; w: number; h: number; score: number; feat?: Float32Array }[] }
  | { type: 'error'; id?: number; message: string };

let engine: Engine | null = null;
let canvas: OffscreenCanvas | null = null;
let ctx: OffscreenCanvasRenderingContext2D | null = null;

function draw(bitmap: ImageBitmap) {
  if (!canvas || canvas.width !== bitmap.width || canvas.height !== bitmap.height) {
    canvas = new OffscreenCanvas(bitmap.width, bitmap.height);
    ctx = canvas.getContext('2d', { willReadFrequently: true });
  }
  ctx!.drawImage(bitmap, 0, 0);
  bitmap.close();
  return { canvas: canvas!, ctx: ctx! };
}

const post = (m: WorkerReply, transfer: Transferable[] = []) => (self as unknown as Worker).postMessage(m, transfer);

self.onmessage = async (e: MessageEvent<WorkerInit | WorkerFrame | { type: 'close' }>) => {
  const msg = e.data;
  try {
    if (msg.type === 'init') {
      const cfg: EngineConfig = {
        quality: msg.quality,
        detModel: msg.detModel,
        poseModel: msg.poseModel,
        numPoses: msg.numPoses,
        tryGpu: msg.tryGpu,
        stage: msg.stage,
        // 같은 모듈을 두 번 import하면 다시 실행되지 않으므로 모델마다 주소를 다르게
        fileset: (n) => ({ wasmLoaderPath: `${msg.loaderUrl}?m=${n}`, wasmBinaryPath: msg.wasmUrl }),
      };
      engine = new Engine(cfg);
      const f = draw(msg.sample);
      await engine.init({ ...f, scale: msg.scale });
      post({ type: 'ready', delegate: engine.delegate, msPerFrame: engine.msPerFrame });
    } else if (msg.type === 'frame') {
      const f = draw(msg.bitmap);
      const dets = engine!.detect({ ...f, scale: msg.scale });
      post(
        { type: 'result', id: msg.id, dets },
        // 같은 특징 배열을 두 박스가 함께 쓸 수 있어 중복 없이 넘긴다
        [...new Set(dets.flatMap((d) => (d.feat ? [d.feat.buffer as ArrayBuffer] : [])))],
      );
    } else if (msg.type === 'close') {
      engine?.close();
      engine = null;
      self.close();
    }
  } catch (err) {
    post({ type: 'error', id: msg.type === 'frame' ? msg.id : undefined, message: err instanceof Error ? err.message : String(err) });
  }
};
