// 공유 코드: 세트리스트·곡(유튜브 링크, 구간)을 글자 하나로 묶어
// 카카오톡 등으로 보내고 붙여넣어 연다. 서버가 필요 없다. 영상 자체는 담지 않는다.
import { normalizeSections } from './song';
import type { Section } from './types';

export interface SharedSong {
  title: string;
  /** 유튜브 곡이면 영상 ID. 없으면 받는 사람이 같은 영상 파일을 연결해야 함 */
  youtubeId?: string;
  duration: number;
  width: number;
  height: number;
  sections: Section[];
}

export interface SharedPayload {
  /** 세트리스트면 제목 (곡 하나만 공유하면 없음) */
  setTitle?: string;
  gap?: number;
  songs: SharedSong[];
}

const PREFIX_Z = 'MS1.';
const PREFIX_PLAIN = 'MS0.';

function toB64Url(bytes: Uint8Array): string {
  let bin = '';
  for (let i = 0; i < bytes.length; i += 0x8000) bin += String.fromCharCode(...bytes.subarray(i, i + 0x8000));
  return btoa(bin).replace(/\+/g, '-').replace(/\//g, '_').replace(/=+$/, '');
}

function fromB64Url(s: string): Uint8Array {
  const b = s.replace(/-/g, '+').replace(/_/g, '/');
  const bin = atob(b + '='.repeat((4 - (b.length % 4)) % 4));
  const out = new Uint8Array(bin.length);
  for (let i = 0; i < bin.length; i++) out[i] = bin.charCodeAt(i);
  return out;
}

async function pipe(bytes: Uint8Array, stream: CompressionStream | DecompressionStream): Promise<Uint8Array> {
  const res = new Response(new Blob([bytes as BlobPart]).stream().pipeThrough(stream));
  return new Uint8Array(await res.arrayBuffer());
}

/** 숫자를 짧게 (소수 둘째 자리) */
function compact(p: SharedPayload): unknown {
  const r2 = (n: number) => Math.round(n * 100) / 100;
  return {
    v: 1,
    st: p.setTitle,
    g: p.gap,
    s: p.songs.map((x) => ({
      t: x.title,
      y: x.youtubeId,
      d: r2(x.duration),
      w: x.width,
      h: x.height,
      c: x.sections.map((q) => (q.end !== undefined ? [q.name, r2(q.start), r2(q.end)] : [q.name, r2(q.start)])),
    })),
  };
}

export class ShareCodeError extends Error {}

function expand(raw: unknown): SharedPayload {
  const o = raw as Record<string, unknown>;
  if (!o || o.v !== 1 || !Array.isArray(o.s)) throw new ShareCodeError('공유 코드 형식이 맞지 않아요.');
  const str = (v: unknown, d = '') => (typeof v === 'string' ? v : d);
  const num = (v: unknown, d = 0) => (typeof v === 'number' && Number.isFinite(v) ? v : d);
  const arr = (v: unknown) => (Array.isArray(v) ? (v as unknown[][]).filter(Array.isArray) : []);
  const songs: SharedSong[] = (o.s as Record<string, unknown>[]).slice(0, 100).map((x) => {
    let sections: Section[];
    if (Array.isArray(x.c)) sections = arr(x.c).map((q) => ({ name: str(q[0], '구간'), start: num(q[1]), end: q.length > 2 ? num(q[2]) : undefined }));
    else {
      // 예전 코드: 파트 이름 + 저장한 반복 구간
      sections = [
        ...arr(x.p).filter((q) => str(q[4])).map((q) => ({ name: str(q[4]), start: num(q[0]) })),
        ...arr(x.l).map((q) => ({ name: str(q[0], '구간'), start: num(q[1]), end: num(q[2]) })),
      ];
    }
    return {
      title: str(x.t, '제목 없음').slice(0, 200),
      youtubeId: typeof x.y === 'string' && /^[A-Za-z0-9_-]{11}$/.test(x.y) ? x.y : undefined,
      duration: num(x.d),
      width: num(x.w, 1280) || 1280,
      height: num(x.h, 720) || 720,
      sections: normalizeSections(sections.slice(0, 200)),
    };
  });
  if (songs.length === 0) throw new ShareCodeError('공유 코드에 곡이 없어요.');
  return { setTitle: typeof o.st === 'string' ? o.st.slice(0, 100) : undefined, gap: typeof o.g === 'number' ? Math.max(0, Math.min(60, o.g)) : undefined, songs };
}

export async function encodeShare(p: SharedPayload): Promise<string> {
  const json = new TextEncoder().encode(JSON.stringify(compact(p)));
  if (typeof CompressionStream === 'function') {
    try {
      return PREFIX_Z + toB64Url(await pipe(json, new CompressionStream('deflate-raw')));
    } catch {
      /* 압축 불가 → 그대로 */
    }
  }
  return PREFIX_PLAIN + toB64Url(json);
}

/** 붙여넣은 글(메시지 전체여도 됨)에서 코드를 찾아 푼다 */
export async function decodeShare(text: string): Promise<SharedPayload> {
  const m = /MS([01])\.([A-Za-z0-9_-]+)/.exec(text.replace(/\s+/g, ''));
  if (!m) throw new ShareCodeError('공유 코드를 찾을 수 없어요. "MS1."로 시작하는 글자 전체를 붙여넣어 주세요.');
  let bytes: Uint8Array;
  try {
    bytes = fromB64Url(m[2]);
    if (m[1] === '1') {
      if (typeof DecompressionStream !== 'function') throw new ShareCodeError('이 브라우저는 공유 코드를 열 수 없어요. 최신 브라우저나 Windows 앱에서 열어주세요.');
      bytes = await pipe(bytes, new DecompressionStream('deflate-raw'));
    }
    return expand(JSON.parse(new TextDecoder().decode(bytes)));
  } catch (e) {
    if (e instanceof ShareCodeError) throw e;
    throw new ShareCodeError('공유 코드가 잘렸거나 손상됐어요. 보낸 사람에게 다시 받아주세요.');
  }
}
