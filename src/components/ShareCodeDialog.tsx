import { useEffect, useRef, useState, type ReactNode } from 'react';
import { shareLink } from '../config';

/** 공유하기: 누르면 바로 열리는 링크(기본) + 붙여넣기용 코드 */
export function ShareCodeDialog({ code, note, onClose, extra }: { code: string; note?: string; onClose: () => void; extra?: ReactNode }) {
  const [copied, setCopied] = useState<'link' | 'code' | 'fail' | null>(null);
  const box = useRef<HTMLTextAreaElement>(null);
  const link = shareLink(code);
  const codeText = `MirrorStep 공유 코드 (앱 처음 화면 → "공유 코드로 열기"에 붙여넣기)\n${code}`;
  const [showCode, setShowCode] = useState(false);
  async function copy(which: 'link' | 'code') {
    try {
      await navigator.clipboard.writeText(which === 'link' ? link : codeText);
      setCopied(which);
    } catch {
      // 복사가 막힌 화면: 글을 골라 두어 직접 복사하게
      box.current?.select();
      setCopied('fail');
    }
  }
  async function shareNative() {
    try {
      await navigator.share({ title: 'MirrorStep', text: 'MirrorStep 연습 곡 공유 (누르면 바로 열려요)', url: link });
    } catch {
      /* 취소 */
    }
  }
  useEffect(() => {
    const on = (e: KeyboardEvent) => e.key === 'Escape' && onClose();
    window.addEventListener('keydown', on);
    return () => window.removeEventListener('keydown', on);
  }, [onClose]);
  const canNative = typeof navigator.share === 'function';
  return (
    <div className="help-overlay" role="dialog" aria-label="공유하기" onClick={onClose}>
      <div className="card share-card" onClick={(e) => e.stopPropagation()}>
        <h2>공유하기</h2>
        <p className="muted small">
          이 링크를 카카오톡 등으로 보내면, 받은 사람이 누르기만 해도 같은 곡·구간·세트리스트가 생겨요 (폰·PC 모두). 고친 뒤 다시 보내면 받은 사람도 최신으로 바뀌어요.
        </p>
        {note && <p className="warn small">{note}</p>}
        <textarea ref={box} className="input code-box" readOnly value={showCode ? codeText : link} onFocus={(e) => e.currentTarget.select()} rows={4} aria-label={showCode ? '공유 코드' : '공유 링크'} />
        <div className="row gap wrap">
          <button className="btn primary grow" onClick={() => void copy(showCode ? 'code' : 'link')}>
            {copied === 'link' && !showCode ? '링크를 복사했어요' : copied === 'code' && showCode ? '코드를 복사했어요' : showCode ? '코드 복사' : '링크 복사'}
          </button>
          {canNative && !showCode && (
            <button className="btn" onClick={() => void shareNative()}>
              보내기
            </button>
          )}
          <button className="btn ghost" onClick={onClose}>
            닫기
          </button>
        </div>
        <button className="link small" onClick={() => setShowCode((v) => !v)}>
          {showCode ? '링크로 보기' : '링크 대신 코드로 보내기 (앱 안에서 붙여넣기)'}
        </button>
        {extra}
        {copied === 'fail' && <p className="muted small">이 화면에서는 자동 복사가 막혀 있어요. 위 글을 길게 눌러(또는 Ctrl+C) 복사해주세요.</p>}
      </div>
    </div>
  );
}
