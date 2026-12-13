import { FolderOpen } from 'lucide-react';
import { useRuntimeHealth } from './runtime-health';
import type { SettingsPageId } from './Settings';
import './first-run.css';

type Props = {
  disabled: boolean;
  chooseProject: () => void;
  settings: (page: SettingsPageId) => void;
};

export function FirstRun({ disabled, chooseProject, settings }: Props) {
  const [dsh] = useRuntimeHealth(true);

  return <section className="first-letter" aria-labelledby="first-letter-title">
    <h2 id="first-letter-title">准备第一封信</h2>
    <p>选一个项目目录，或先到设置里选好对话模型。</p>
    <button type="button" className="button quiet first-letter-project" disabled={disabled} onClick={chooseProject}>
      <FolderOpen size={16} />打开项目目录
    </button>
    <div className="first-letter-connection">
      <span role="status">{!dsh ? '正在检查 DeepSeek Harness…' : dsh.ready ? 'DeepSeek Harness 已就绪' : dsh.error?.message}</span>
      <button type="button" onClick={() => settings('connections')}>{dsh && !dsh.ready ? '检查必选依赖' : '配置模型'}</button>
    </div>
    <div className="first-letter-links" aria-label="可选设置">
      <button type="button" onClick={() => settings('gallery')}>图库</button>
      <button type="button" onClick={() => settings('studio')}>3D 模型</button>
      <button type="button" onClick={() => settings('voice')}>声音</button>
    </div>
  </section>;
}
