import { Folder, Trash2 } from 'lucide-react';

export function RecentConversation({ project, name, preview, path, active, disabled, running, open, remove }: {
  project: string; name: string; preview?: string; path: string; active: boolean; disabled: boolean;
  running: boolean; open: () => void; remove: (label: string) => void;
}) {
  const label = [project, name, preview].filter(Boolean).join(' · ');
  return <div className="recent-row">
    <button aria-current={active ? 'page' : undefined} title={[path, name, preview].filter(Boolean).join(' · ')} disabled={disabled} onClick={open}>
      <Folder size={14} /><span>{project}<small>{name}{preview ? ' · ' + preview : ''}</small></span>
    </button>
    <button className="recent-remove" aria-label={'删除对话：' + label} title={running ? '这一轮结束后可删除对话' : '删除对话'}
      disabled={disabled || running} onClick={() => remove(label)}><Trash2 size={14} /></button>
  </div>;
}
