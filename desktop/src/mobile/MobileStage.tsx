import { useEffect, useRef, useState } from 'react';
import { PawPrint } from 'lucide-react';
import type { RemoteArtwork } from '../shared/protocol';
import type { Conversation } from '../windows/main/state';
import { paperEdgeMask } from '../windows/stage-pixel/engine/paper-edge';
import { requestPetMotionPermission, usePetShake } from '../windows/main/pet-motion';
import idle from '../../../assets/characters/phainon/pixel/composer_pet/idle_1.gif?url';
import attention from '../../../assets/characters/phainon/pixel/composer_pet/attention.gif?url';
import working from '../../../assets/characters/phainon/pixel/composer_pet/busy.gif?url';
import dizzy from '../../../assets/characters/phainon/pixel/composer_pet/dizzy.gif?url';
import celebrating from '../../../assets/characters/phainon/pixel/composer_pet/celebrate.gif?url';
import sleeping from '../../../assets/characters/phainon/pixel/composer_pet/sleep.gif?url';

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
    data-emotion={emotion} role="img" aria-label="白厄头像">
    <span className="avatar-rim"><span className="avatar-window">
      {failed === url ? <span className="mobile-avatar-initial">白</span> : <img src={url} alt="" loading="lazy" onError={() => setFailed(url)} />}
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
  const source = { 休息: sleeping, 眩晕: dizzy, 等待授权: attention, 庆祝: celebrating, 工作: working, 待机: idle }[activity];
  return <button type="button" className="remote-pet" aria-label={'奇美拉 · ' + activity} data-motion-error={motionError || undefined} onClick={() => {
    if (approval) { onApproval(approval); return; }
    const permission = requestPetMotionPermission();
    if (permission) void permission.then(value => {
      if (value !== 'granted') { setMotionError(true); onError('手机未允许读取动作传感器'); }
    }, cause => onError(String(cause)));
  }}><img key={source} src={source} alt="" draggable={false} /></button>;
}
