import { useEffect, useRef, useState } from 'react';
import { PawPrint } from 'lucide-react';
import type { RemoteArtwork } from '../shared/protocol';
import type { Conversation } from '../windows/main/state';
import { paperEdgeMask } from '../windows/stage-pixel/engine/paper-edge';
import { requestPetMotionPermission, usePetShake } from '../windows/main/pet-motion';
import { defaultRole } from '../shared/protocol';
const pets = import.meta.glob('../../../assets/characters/*/pixel/composer_pet/manifest.json', { eager: true, import: 'default' }) as
  Record<string, { display_name: string; states: Record<string, { files: string[] }> }>;
const clips = import.meta.glob('../../../assets/characters/*/pixel/composer_pet/*.gif', { eager: true, import: 'default' }) as Record<string,string>;

export function MobileStage({ conversationId, artwork, onError }: {
  conversationId?: string; artwork?: RemoteArtwork & { revision: number }; onError: (message: string) => void;
}) {
  const frame = useRef<HTMLElement>(null);
  const [mask, setMask] = useState<string>();
  useEffect(() => {
    const host = frame.current;
    if (!host) return;
    const observer = new ResizeObserver(([entry]) => {
      if (!entry) return;
      const { width, height } = entry.contentRect;
      setMask(paperEdgeMask(Math.max(1, Math.ceil(width / 2)), Math.max(1, Math.ceil(height / 2)), 2, true));
    });
    observer.observe(host);
    return () => observer.disconnect();
  }, []);
  const url = conversationId && artwork ? '/remote/artwork?' + new URLSearchParams({
    conversation_id: conversationId, v: String(artwork.revision),
  }) : undefined;
  const [failed, setFailed] = useState<string>();
  return <figure className="mobile-stage" ref={frame} aria-label="静息官图">
    {url && artwork && failed !== url ? <div className="mobile-stage-image" style={{ maskImage: mask }}>
      <img src={url} alt={artwork.title} style={{ objectPosition: ((artwork.stripX ?? artwork.fx) * 100)
        + '% ' + ((artwork.stripY ?? artwork.fy) * 100) + '%', scale: artwork.stripZoom ?? 1 }}
        onError={() => { setFailed(url); onError('无法从电脑载入静息官图'); }} />
    </div> : <div className="mobile-stage-blank"><PawPrint size={34} aria-hidden="true" /><span>画架信笺</span></div>}
    {artwork && failed !== url && <figcaption>{artwork.title}</figcaption>}
  </figure>;
}

export function MobileAvatar({ message, conversation }: {
  message: Conversation['messages'][number]; conversation: Conversation;
}) {
  const emotion = message.embodiment?.emotion ?? 'neutral';
  const url = '/remote/avatar/' + encodeURIComponent(emotion) + '?' + new URLSearchParams({ conversation_id: conversation.conversation_id });
  const [failed, setFailed] = useState<string>();
  return <span className="character-avatar easel-avatar mobile-avatar" data-avatar-timeline={conversation.timeline_id}
    data-emotion={emotion} role="img" aria-label={conversation.character_name + '头像'}>
    <span className="avatar-rim"><span className="avatar-window">
      {failed === url ? <span className="mobile-avatar-initial">{conversation.character_name?.slice(0,1)}</span> : <img src={url} alt="" loading="lazy" onError={() => setFailed(url)} />}
    </span></span>
  </span>;
}

export function MobilePet({ conversation, connected, onApproval, onError }: {
  conversation: Conversation; connected: boolean; onApproval: (id: string) => void; onError: (message: string) => void;
}) {
  const approval = Object.keys(conversation.approvals)[0];
  const state = conversation.pixel?.pixel_state;
  const [shaken, setShaken] = useState(false);
  const [motionError, setMotionError] = useState(false);
  usePetShake(connected, () => setShaken(true));
  useEffect(() => {
    if (!shaken) return;
    const handle = window.setTimeout(() => setShaken(false), 2800);
    return () => window.clearTimeout(handle);
  }, [shaken]);
  const activity = !connected ? '休息' : shaken || state === 'ERROR_ALERT' ? '眩晕' : approval ? '等待授权'
    : state === 'CELEBRATE' ? '庆祝' : Object.values(conversation.runs).some(run => run.phase === 'running') ? '工作' : '待机';
  const action = { 休息: 'sleep', 眩晕: 'dizzy', 等待授权: 'attention', 庆祝: 'celebrate', 工作: 'busy', 待机: 'idle' }[activity];
  const directory = (id: string) => '../../../assets/characters/' + id + '/pixel/composer_pet/';
  const requested = directory(conversation.character_id ?? defaultRole);
  const root = pets[requested + 'manifest.json'] ? requested : directory(defaultRole);
  const pet = pets[root + 'manifest.json']!;
  const source = clips[root + pet.states[action]!.files[0]];
  return <button type="button" className="remote-pet" aria-label={pet.display_name + ' · ' + activity} data-motion-error={motionError || undefined} onClick={() => {
    if (approval) { onApproval(approval); return; }
    const permission = requestPetMotionPermission();
    if (permission) void permission.then(value => {
      if (value !== 'granted') { setMotionError(true); onError('手机未允许读取动作传感器'); }
    }, cause => onError(String(cause)));
  }}><img key={source} src={source} alt="" draggable={false} /></button>;
}
