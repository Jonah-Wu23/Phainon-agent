import { FolderOpen } from 'lucide-react';
import { useEffect, useState } from 'react';
import { errorText, request } from '../../shared/protocol';
import type { SettingsPageId } from './Settings';
import './first-run.css';

type Props = {
  disabled: boolean;
  chooseProject: () => void;
  settings: (page: SettingsPageId) => void;
};

export function FirstRun({ disabled, chooseProject, settings }: Props) {
  const [dsh, setDsh] = useState<{ text: string; detail?: string }>({ text: '正在查找桌面版 DSH…' });
  useEffect(() => {
    let active = true;
    void request('settings.connections.probe', {}).then(result => {
      if (active) setDsh(result.found ? { text: '已找到桌面版 DSH' }
        : { text: '桌面版 DSH 尚未就绪', detail: result.error?.message });
    }, cause => { if (active) setDsh({ text: '桌面版 DSH 探测失败', detail: errorText(cause) }); });
    return () => { active = false; };
  }, []);

  return <section className="first-letter" aria-labelledby="first-letter-title">
    <h2 id="first-letter-title">准备第一封信</h2>
    <p>选一个项目目录，或先到设置里选好对话模型。</p>
    <button type="button" className="button quiet first-letter-project" disabled={disabled} onClick={chooseProject}>
      <FolderOpen size={16} />打开项目目录
    </button>
    <div className="first-letter-connection">
      <span role="status" title={dsh.detail}>{dsh.text}</span>
      <button type="button" onClick={() => settings('connections')}>配置模型</button>
    </div>
    <div className="first-letter-links" aria-label="可选设置">
      <button type="button" onClick={() => settings('gallery')}>图库</button>
      <button type="button" onClick={() => settings('studio')}>3D 模型</button>
      <button type="button" onClick={() => settings('voice')}>声音</button>
    </div>
  </section>;
}
