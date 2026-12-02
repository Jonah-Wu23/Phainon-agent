import { useEffect, useRef, useState } from 'react';
import { Check, ChevronUp, Eye, Lock, Shield, ShieldAlert, ShieldCheck } from 'lucide-react';
import type { PermissionPreset } from '../../shared/protocol';

export const PERMISSIONS: Record<PermissionPreset, string> = {
  'read-only': '仅可查看', 'workspace-write': '工作区内修改', auto: '自动审查', 'danger-full-access': '完全权限',
};
const options: PermissionPreset[] = ['read-only', 'workspace-write', 'auto', 'danger-full-access'];
const descriptions: Record<PermissionPreset, string> = {
  'read-only': '只读文件和搜索，不做任何改动',
  'workspace-write': '可以改项目目录里的文件，越界时请你授权',
  auto: '越界操作先交给审查模型判断，拒绝时再问你',
  'danger-full-access': '不受沙箱限制，命令可以改动项目外的文件',
};
const icons = { 'read-only': Eye, 'workspace-write': Shield, auto: ShieldCheck, 'danger-full-access': ShieldAlert };

export function PermissionStamp({ permission, running, disabled, choose }: {
  permission: PermissionPreset; running: boolean; disabled: boolean; choose?: (preset: PermissionPreset) => void;
}) {
  const [open, setOpen] = useState(false);
  const root = useRef<HTMLDivElement>(null);
  const trigger = useRef<HTMLButtonElement>(null);
  useEffect(() => {
    if (!open) return;
    const close = (event: PointerEvent) => { if (!root.current?.contains(event.target as Node)) setOpen(false); };
    document.addEventListener('pointerdown', close);
    return () => document.removeEventListener('pointerdown', close);
  }, [open]);
  useEffect(() => { if (running || disabled || !choose) setOpen(false); }, [running, disabled, choose]);
  const Icon = running ? Lock : icons[permission];
  const label = <><Icon size={13} aria-hidden="true" />{PERMISSIONS[permission]}{permission === 'auto' && <span className="permission-exp">EXP</span>}</>;
  return <div className="permission-stamp" ref={root} data-danger={!running && permission === 'danger-full-access' || undefined} onKeyDown={event => {
    if (open && event.key === 'Escape') { event.preventDefault(); setOpen(false); trigger.current?.focus(); }
  }}>
    {choose && !running ? <button ref={trigger} type="button" className="permission-trigger" disabled={disabled}
      aria-haspopup="menu" aria-expanded={open} onClick={() => setOpen(!open)} onKeyDown={event => {
        if (event.key !== 'ArrowDown' && event.key !== 'ArrowUp') return;
        event.preventDefault(); setOpen(true);
        requestAnimationFrame(() => {
          const items = root.current?.querySelectorAll<HTMLButtonElement>('[role=menuitemradio]');
          items?.[event.key === 'ArrowDown' ? 0 : items.length - 1]?.focus();
        });
      }}>{label}<ChevronUp size={11} aria-hidden="true" /></button>
      : <span className="permission-trigger" title={running ? '执行中不能切换，这一轮结束后可改' : undefined}>{label}</span>}
    {open && <div className="permission-menu" role="menu" aria-label="执行权限" onKeyDown={event => {
      if (!['ArrowDown', 'ArrowUp', 'Home', 'End'].includes(event.key)) return;
      event.preventDefault();
      const items = Array.from(event.currentTarget.querySelectorAll<HTMLButtonElement>('[role=menuitemradio]'));
      const index = items.indexOf(document.activeElement as HTMLButtonElement);
      const next = event.key === 'Home' ? 0 : event.key === 'End' ? items.length - 1 : (index + (event.key === 'ArrowDown' ? 1 : -1) + items.length) % items.length;
      items[next]?.focus();
    }}>
      {options.map(id => { const ItemIcon = icons[id]; return <button type="button" key={id} role="menuitemradio" aria-checked={permission === id}
        className="permission-item" onClick={() => { setOpen(false); choose?.(id); trigger.current?.focus(); }}>
        <ItemIcon size={14} aria-hidden="true" /><span><b>{PERMISSIONS[id]} {id === 'auto' && <span className="permission-exp">EXP</span>}</b><small>{descriptions[id]}</small></span>
        {permission === id && <Check size={14} aria-hidden="true" />}
      </button>; })}
    </div>}
  </div>;
}
