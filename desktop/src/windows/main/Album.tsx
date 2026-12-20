import { useEffect, useRef, useState } from 'react';
import { ChevronLeft, ChevronRight, X } from 'lucide-react';
import { defaultRole, hasGallery, type CharacterSummary, type ConversationRef } from '../../shared/protocol';
import { assetUrl, portraitRecipe } from './avatar-paint';
import { useStageAssets } from './stage';
import { applyTheme } from '../../shared/theme';
import './album.css';
import { open } from '@tauri-apps/plugin-dialog';

export async function pickProject() {
  const path = await open({ directory: true, multiple: false, title: '选择 Phainon 工作区' });
  return typeof path === 'string' ? path : undefined;
}

const paintings = import.meta.glob('../../../../assets/characters/*/easel/gallery/portrait.webp', { eager: true, import: 'default' }) as Record<string,string>;
const plates = import.meta.glob('../../../../assets/characters/*/easel/collection/portrait.png', { eager: true, import: 'default' }) as Record<string,string>;
const covers = import.meta.glob('../../../../assets/characters/*/easel/collection/portrait.webp', { eager: true, import: 'default' }) as Record<string,string>;
export function painting(id: string) {
  return paintings['../../../../assets/characters/' + id + '/easel/gallery/portrait.webp'];
}

export function Album({ roles, active, recent, project, onClose, onSelect, working, cancel }: {
  roles: CharacterSummary[]; active: string; recent: ConversationRef[]; project?: string;
  onClose: () => void; onSelect: (role: CharacterSummary, saved?: ConversationRef) => void;
  working?: string; cancel: () => void;
}) {
  const dialog = useRef<HTMLDialogElement>(null);
  const [index, turn] = useState(() => Math.max(0, roles.findIndex(role => role.character_id === active)));
  const role = roles[index]!;
  const id = role.character_id;
  const rows = recent.filter(row => (row.character_id ?? defaultRole) === id);
  const saved = rows.find(row => row.project_path === project);
  const last = rows.find(row => row.last_message_at)?.last_message_at;
  const timeline = saved?.timeline_id ?? role.default_timeline;
  const page = useStageAssets(id, timeline, true);
  const avatar = page?.assets?.avatar.static_url;
  const plate = plates['../../../../assets/characters/' + id + '/easel/collection/portrait.png'];
  const cover = covers['../../../../assets/characters/' + id + '/easel/collection/portrait.webp'];
  const art = plate ?? cover ?? painting(id) ?? (hasGallery(timeline)
    ? assetUrl('phainon-asset://localhost/backdrops/' + portraitRecipe(timeline, 'neutral')[0])
    : avatar ? assetUrl(avatar) : undefined);
  const theme = applyTheme(page?.assets, page?.assets?.pack.theme.mode === 'dark');
  useEffect(() => { dialog.current?.showModal(); }, []);
  function step(delta: number) { turn((index + delta + roles.length) % roles.length); }
  return <dialog ref={dialog} className="role-album" aria-label="角色收藏册" onClose={onClose}
    onKeyDown={event => { if (event.key === 'ArrowLeft') step(-1); if (event.key === 'ArrowRight') step(1); }}>
    <article key={id} style={theme.colors} data-plate={plate ? 'cutout' : undefined}>
      {art ? <img src={art} alt={role.name} /> : <strong>{role.name.slice(0, 1)}</strong>}
      <section>
        <header>角色收藏册　{index + 1} / {roles.length}<button aria-label="合上收藏册" onClick={onClose}><X /></button></header>
        <h2>{role.name}</h2>
        <p>{role.timelines.find(item => item.id === timeline)?.label}</p>
        <p>{role.assistant.name}</p>
        <small>{last && <>上次陪伴　{new Date(last).toLocaleString('zh-CN', { dateStyle:'medium', timeStyle:'short' })}<br /></>}
          {saved ? '可继续当前项目的最近会话' : rows.length ? '在此项目开始新会话' : '初次相见'}</small>
        {page?.error && <p role="alert">{page.error}</p>}
        {working ? <div><p>{working}还在处理手头的事</p><button onClick={onClose}>回到会话</button>
          <button onClick={cancel}>取消任务</button></div> :
          <div>{saved && <button onClick={() => onSelect(role, saved)}>继续会话</button>}
            <button onClick={() => onSelect(role)}>开始新会话</button></div>}
        <footer><button aria-label="上一位" onClick={() => step(-1)}><ChevronLeft /></button>
          <button aria-label="下一位" onClick={() => step(1)}><ChevronRight /></button></footer>
      </section>
    </article>
  </dialog>;
}
