import { useEffect, useRef, useState, type ReactNode } from 'react';

/** 공유 코드 보여주기: 복사 버튼 + 직접 골라 복사할 수 있는 글 상자 */
export function ShareCodeDialog({ code, note, onClose, extra }: { code: string; note?: string; onClose: () => void; extra?: ReactNode }) {
  const [copied, setCopied] = useState<'ok' | 'fail' | null>(null);
  const box = useRef<HTMLTextAreaElement>(null);
  const text = `MirrorStep 공유 코드 (앱 처음 화면 → "공유 코드로 열기"에 붙여넣기)\n${code}`;
  async function copy() {
    try {
      await navigator.clipboard.writeText(text);
      setCopied('ok');
    } catch {
      // 복사가 막힌 화면: 글을 골라 두어 직접 복사하게
      box.current?.select();
      setCopied('fail');
    }
  }
  useEffect(() => {
    const on = (e: KeyboardEvent) => e.key === 'Escape' && onClose();
    window.addEventListener('keydown', on);
    return () => window.removeEventListener('keydown', on);
  }, [onClose]);
  return (
    <div className="help-overlay" role="dialog" aria-label="공유 코드" onClick={onClose}>
      <div className="card share-card" onClick={(e) => e.stopPropagation()}>
        <h2>공유 코드</h2>
        <p className="muted small">카카오톡 등으로 보내면, 받은 사람은 MirrorStep 처음 화면의 "공유 코드로 열기"에 붙여넣어 같은 곡·파트·구간으로 연습해요.</p>
        {note && <p className="warn small">{note}</p>}
        <textarea ref={box} className="input code-box" readOnly value={text} onFocus={(e) => e.currentTarget.select()} rows={5} />
        <div className="row gap">
          <button className="btn primary grow" onClick={() => void copy()}>
            {copied === 'ok' ? '복사했어요' : '코드 복사'}
          </button>
          <button className="btn ghost" onClick={onClose}>
            닫기
          </button>
        </div>
        {extra}
        {copied === 'fail' && <p className="muted small">이 화면에서는 자동 복사가 막혀 있어요. 위 글을 길게 눌러(또는 Ctrl+C) 복사해주세요.</p>}
      </div>
    </div>
  );
}
