import { open, save } from '@tauri-apps/plugin-dialog';
import { Download, LibraryBig, Plus, RefreshCw } from 'lucide-react';
import { useEffect, useState } from 'react';
import './library.css';

export type CardSummary = { card_id: string; name: string; spec: string; has_png: boolean };
export type DshModel = { provider: string; model: string };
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

function describeError(error: unknown) {
  if (error instanceof Error) return error.message;
  if (error && typeof error === 'object' && 'message' in error) return String(error.message);
  return String(error);
}

export function CharacterLibraryPanel({ request, onError }: LibraryProps) {
  const [cards, setCards] = useState<CardSummary[] | null>(null);
  const [busy, setBusy] = useState(false);
  const [message, setMessage] = useState('');
  useEffect(() => {
    let active = true;
    void request('library.cards.list', {}).then(items => {
      if (active) setCards(items);
    }, error => {
      if (active) setMessage(describeError(error));
    });
    return () => { active = false; };
  }, [request]);

  async function act(action: () => Promise<void>) {
    setBusy(true);
    setMessage('');
    try { await action(); }
    catch (error) {
      const detail = describeError(error);
      setMessage(detail);
      onError(detail);
    } finally { setBusy(false); }
  }

  function importCard() {
    return act(async () => {
      const path = await open({ title: '导入角色卡', multiple: false, directory: false,
        filters: [{ name: 'SillyTavern 角色卡', extensions: ['json', 'png'] }] });
      if (!path) return;
      const card = await request('library.cards.import', { path });
      setCards(await request('library.cards.list', {}));
      setMessage(`已导入「${card.name}」`);
    });
  }

  function exportCard(card: CardSummary, format: 'png' | 'json') {
    return act(async () => {
      const safeName = card.name.replace(/[<>:"/\\|?*\u0000-\u001f]/g, '_').slice(0, 80);
      const path = await save({ title: `导出 ${format.toUpperCase()} 角色卡`,
        defaultPath: `角色卡-${safeName}.${format}`,
        filters: [{ name: `${format.toUpperCase()} 角色卡`, extensions: [format] }] });
      if (!path) return;
      if (!path.toLowerCase().endsWith(`.${format}`)) {
        throw new Error(`请选择以 .${format} 结尾的导出路径`);
      }
      await request('library.cards.export', { card_id: card.card_id, path });
      setMessage(`已导出「${card.name}」`);
    });
  }

  return <section className="ph-library" aria-label="角色卡档案">
    <header className="ph-library__header">
      <div><span className="ph-library__index">奥赫玛 · 角色档案</span><h2>角色卡</h2></div>
      <button type="button" className="ph-library__action" disabled={busy || cards === null && !message}
        onClick={importCard}><Plus size={16} aria-hidden="true" /> 导入</button>
    </header>
    <p className="ph-library__notice">支持 SillyTavern v2/v3 的 JSON 和 PNG 角色卡。</p>
    {cards === null && !message && <p role="status">正在读取档案…</p>}
    {cards?.length === 0 && <div className="ph-library__empty">
      <LibraryBig size={22} aria-hidden="true" /><p>档案还是空的。导入一张角色卡开始。</p>
    </div>}
    {!!cards?.length && <ul className="ph-library__cards">
      {cards.map(card => <li key={card.card_id}>
        <div className="ph-library__card-name"><strong>{card.name}</strong>
          <small>{card.spec === 'chara_card_v3' ? 'V3' : 'V2'} · {card.has_png ? 'PNG' : 'JSON'}</small></div>
        <div className="ph-library__actions">
          {card.has_png && <button type="button" className="ph-library__action" disabled={busy}
            aria-label={`导出 ${card.name} 的 PNG`} onClick={() => exportCard(card, 'png')}>
            <Download size={14} aria-hidden="true" /> PNG</button>}
          <button type="button" className="ph-library__action" disabled={busy}
            aria-label={`导出 ${card.name} 的 JSON`} onClick={() => exportCard(card, 'json')}>
            <Download size={14} aria-hidden="true" /> JSON</button>
        </div>
      </li>)}
    </ul>}
    {message && <p role="status" className="ph-library__notice">{message}</p>}
  </section>;
}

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
      if (active) { setError(describeError(reason)); setLoading(false); }
    });
    return () => { active = false; };
  }, [request, reload, locked]);

  const grouped = new Map<string, DshModel[]>();
  for (const option of models) {
    const group = grouped.get(option.provider);
    if (group) group.push(option);
    else grouped.set(option.provider, [option]);
  }
  const selected = modelKey(value);
  const selectedUnavailable = value !== null && !models.some(option => modelKey(option) === selected);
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
