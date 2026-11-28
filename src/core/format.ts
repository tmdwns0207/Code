export function fmtTime(sec: number): string {
  if (!Number.isFinite(sec) || sec < 0) sec = 0;
  const m = Math.floor(sec / 60);
  const s = Math.floor(sec % 60);
  return `${m}:${s.toString().padStart(2, '0')}`;
}

/** "1:27" 또는 "87.3" 같은 입력을 초로 바꾼다. 실패하면 null. */
export function parseTime(text: string): number | null {
  const t = text.trim();
  if (!t) return null;
  if (t.includes(':')) {
    const [m, s] = t.split(':');
    const mm = Number(m);
    const ss = Number(s);
    if (!Number.isFinite(mm) || !Number.isFinite(ss)) return null;
    return mm * 60 + ss;
  }
  const n = Number(t);
  return Number.isFinite(n) ? n : null;
}

export function clamp(v: number, lo: number, hi: number): number {
  return Math.max(lo, Math.min(hi, v));
}

export function uid(prefix = 'p'): string {
  return `${prefix}-${Date.now().toString(36)}${Math.random().toString(36).slice(2, 7)}`;
}

/** 받침 유무에 따라 조사 선택: josa('지아','와','과') → '지아와' */
export function josa(word: string, noBatchim: string, batchim: string): string {
  const ch = word.trim().slice(-1);
  const code = ch.charCodeAt(0);
  if (code >= 0xac00 && code <= 0xd7a3) return word + ((code - 0xac00) % 28 === 0 ? noBatchim : batchim);
  // 숫자·영문으로 끝나면 읽는 소리 기준 대략: 0136780 받침 있음
  if (/[0136780]$/.test(ch)) return word + batchim;
  if (/[a-zA-Z2459]$/.test(ch)) return word + noBatchim;
  return word + noBatchim;
}
