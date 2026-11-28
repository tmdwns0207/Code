// 기기 안 사람 검출에 필요한 파일을 public/mediapipe/ 에 준비한다.
// - MediaPipe WASM: node_modules 에서 복사
// - 사람 검출 모델(EfficientDet-Lite2 약 12MB, Lite0 약 7MB): 처음 한 번 내려받는다 (git에는 넣지 않음)
import { copyFileSync, existsSync, mkdirSync, statSync, writeFileSync } from 'node:fs';
import { dirname, join } from 'node:path';
import { fileURLToPath } from 'node:url';

const root = join(dirname(fileURLToPath(import.meta.url)), '..');
const out = join(root, 'public', 'mediapipe');
mkdirSync(out, { recursive: true });

// 모듈판(백그라운드 워커용)도 함께
for (const f of ['vision_wasm_internal.js', 'vision_wasm_internal.wasm', 'vision_wasm_module_internal.js', 'vision_wasm_module_internal.wasm']) {
  const src = join(root, 'node_modules', '@mediapipe', 'tasks-vision', 'wasm', f);
  const dst = join(out, f);
  if (!existsSync(dst) || statSync(dst).size !== statSync(src).size) copyFileSync(src, dst);
}

const BASE = 'https://storage.googleapis.com/mediapipe-models/object_detector';
const MODELS = {
  // 정확하게: EfficientDet-Lite2 (약 12MB)
  'person_detector.tflite': `${BASE}/efficientdet_lite2/float16/1/efficientdet_lite2.tflite`,
  // 빠르게: EfficientDet-Lite0 (약 7MB)
  'person_detector_fast.tflite': `${BASE}/efficientdet_lite0/float16/1/efficientdet_lite0.tflite`,
  // 최고: 여러 명 포즈(관절점) 모델 (약 9MB)
  'pose_landmarker.task': 'https://storage.googleapis.com/mediapipe-models/pose_landmarker/pose_landmarker_full/float16/1/pose_landmarker_full.task',
};
for (const [name, url] of Object.entries(MODELS)) {
  const model = join(out, name);
  if (existsSync(model) && statSync(model).size > 1_000_000) continue;
  console.log(`사람 검출 모델 내려받는 중… (${name})`);
  const res = await fetch(url);
  if (!res.ok) {
    console.error(`모델을 내려받지 못했어요 (${res.status}). 인터넷 연결을 확인하세요: ${url}`);
    process.exit(1);
  }
  writeFileSync(model, Buffer.from(await res.arrayBuffer()));
}
console.log('사람 검출 파일 준비 완료:', out);
