import { useEffect, useId, useRef } from 'react';
import type { ReactNode } from 'react';
import { Shield, Trash2 } from 'lucide-react';

export function ConfirmDialog({ title, children, close, confirm, danger }: {
  title: string; children: ReactNode; close: () => void; confirm: () => void; danger?: boolean;
}) {
  const dialog = useRef<HTMLDialogElement>(null);
  const heading = useId();
  const description = useId();
  useEffect(() => { dialog.current?.showModal(); }, []);
  return <dialog className="confirm-dialog" ref={dialog} onClose={close} aria-labelledby={heading} aria-describedby={description} data-danger={danger || undefined}>
    <div className="dialog-mark">{danger ? <Trash2 size={19} /> : <Shield size={22} />}</div>
    <h2 id={heading}>{title}</h2>
    <div id={description} className="dialog-copy">{children}</div>
    <div className="dialog-actions">
      <button className="button quiet" onClick={close} autoFocus>{danger ? '取消' : '返回'}</button>
      <button className={danger ? 'button confirm-delete' : 'button amber'} onClick={confirm}>{danger ? '删除对话' : '确认'}</button>
    </div>
  </dialog>;
}
