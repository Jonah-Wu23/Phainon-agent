import { RefreshCw } from 'lucide-react';
import { useEffect, useState } from 'react';
import { errorText } from '../../shared/protocol';
import './library.css';

export type CardSummary = { card_id: string; name: string; spec: string; has_png: boolean };
export type DshModel = {
  provider: string; model: string;
  display_name?: string; name?: string; description?: string; badge?: string;
  input_modalities?: string[]; source?: string; source_version?: string;
  registered?: boolean; status?: string; tools?: string; error?: string;
};
export interface LibraryMethods {
  'library.cards.list': [Record<string, never>, CardSummary[]];
  'library.cards.import': [{ path: string }, CardSummary];
  'library.cards.export': [{ card_id: string; path: string }, CardSummary];
  'library.models.list': [Record<string, never>, DshModel[]];
}

type LibraryRequest = <K extends keyof LibraryMethods>(
  method: K, params: LibraryMethods[K][0],
) => Promise<LibraryMethods[K][1]>;

type LibraryProps = { request: LibraryRequest; onError: (message: string) => void };

function modelKey(value: DshModel | null): string {
  return value ? JSON.stringify([value.provider, value.model]) : '';
}

export function DshModelPicker({ request, value, onChange, locked, onError }: LibraryProps & {
  value: DshModel | null;
  onChange: (model: DshModel | null) => void;
  locked: boolean;
}) {
  const [models, setModels] = useState<DshModel[]>([]);
  const [loading, setLoading] = useState(true);
  const [reload, setReload] = useState(0);
  const [error, setError] = useState('');
  useEffect(() => {
    if (locked) return;
    let active = true;
    setLoading(true);
    setError('');
    void request('library.models.list', {}).then(items => {
      if (active) { setModels(items); setLoading(false); }
    }, reason => {
      if (active) { setError(errorText(reason)); setLoading(false); }
    });
    return () => { active = false; };
  }, [request, reload, locked]);

  const grouped = new Map<string, DshModel[]>();
  for (const option of models) {
    if (!option.model) continue;
    const group = grouped.get(option.provider);
    if (group) group.push(option);
    else grouped.set(option.provider, [option]);
  }
  const selected = modelKey(value);
  const selectedUnavailable = value !== null && !models.some(option => option.model && modelKey(option) === selected);
  const note = locked ? '执行会话已绑定此模型' : error || '模型和订阅线路来自本机 DSH';
  return <div className="ph-model" title={note}>
    <label><span>执行模型</span>
      <select value={selected} disabled={locked || loading} onChange={event => {
        const key = event.currentTarget.value;
        const option = models.find(item => modelKey(item) === key);
        if (!key || option) onChange(option ?? null);
        else onError('请从本机 DSH 提供的线路中选择模型');
      }}>
        <option value="">{locked ? '会话默认模型' : loading ? '正在读取 DSH…' : 'DSH 默认模型'}</option>
        {selectedUnavailable && <option value={selected}>{value.model} · {value.provider}</option>}
        {Array.from(grouped, ([provider, options]) => <optgroup key={provider} label={provider}>
          {options.map(option => <option key={modelKey(option)} value={modelKey(option)}>{option.model}</option>)}
        </optgroup>)}
      </select>
    </label>
    {!locked && <button type="button" title={error || '刷新 DSH 模型'} aria-label="刷新 DSH 模型"
      className="ph-library__action" disabled={loading} onClick={() => setReload(attempt => attempt + 1)}>
      <RefreshCw size={14} aria-hidden="true" />
    </button>}
    {!locked && error && <span className="ph-model__status" role="status">读取线路失败，请刷新</span>}
  </div>;
}
