import { useEffect, useRef, useState, useSyncExternalStore } from 'react';
import { errorText } from '../../shared/protocol';
import type { Embodiment, StageAssets } from '../../shared/protocol';
import { Crest } from './panels';
import { assetUrl, officialPortrait } from './avatar-paint';
import './avatar.css';

const narrowAvatar = matchMedia('(width < 960px)');
const avatarSize = () => narrowAvatar.matches ? 36 : 44;
function subscribeAvatarSize(update: () => void) {
  narrowAvatar.addEventListener('change', update);
  return () => narrowAvatar.removeEventListener('change', update);
}

const EMOTIONS: Record<Embodiment['emotion'], string> = {
  neutral: '平静', happy: '高兴', gentle: '温柔', focused: '专注', surprised: '惊讶', sad: '难过', worried: '担心',
};

interface AvatarProps {
  assets?: StageAssets;
  embodiment?: Embodiment;
  messageId?: string;
  streaming?: boolean;
  latest?: boolean;
  speaking?: boolean;
}

type Portrait =
  | { timeline: 'pre34' | 'v36_khaslana'; emotion: Embodiment['emotion'] }
  | { source: string };

function avatarPortrait(assets: StageAssets | undefined, emotion: Embodiment['emotion'] | undefined): Portrait | undefined {
  if (!assets) return;
  const custom = emotion && assets.avatar.emotions[emotion];
  if (custom) return { source: custom.preview_44_url ?? custom.url };
  const timeline = assets.timeline_id;
  if (assets.character_id === 'phainon' && (timeline === 'pre34' || timeline === 'v36_khaslana')) {
    return { timeline, emotion: emotion ?? 'neutral' };
  }
  if (assets.avatar.static_url) return { source: assets.avatar.static_url };
}

function AvatarLayer({ portrait, size, reveal, muted, onError }: {
  size: 36 | 44;
  portrait?: Portrait;
  reveal?: boolean;
  muted?: boolean;
  onError: (message: string) => void;
}) {
  const canvas = useRef<HTMLCanvasElement>(null);
  const [ready, setReady] = useState(!portrait);
  const target = 'timeline' in (portrait ?? {}) ? portrait as Extract<Portrait, { timeline: string }> : undefined;
  const source = portrait && 'source' in portrait ? portrait.source : undefined;
  const errorEvent = useRef(onError);
  useEffect(() => { errorEvent.current = onError; }, [onError]);
  useEffect(() => {
    if (!target) return;
    let cancelled = false;
    void officialPortrait(target.timeline, target.emotion, size).then(image => {
      if (cancelled || !canvas.current) return;
      const ctx = canvas.current.getContext('2d');
      if (!ctx) throw new Error('无法显示头像画布');
      ctx.drawImage(image, 0, 0);
      setReady(true);
    }).catch(cause => { if (!cancelled) errorEvent.current(errorText(cause)); });
    return () => { cancelled = true; };
  }, [target?.timeline, target?.emotion, size]);

  const url = source ? assetUrl(source) : undefined;
  useEffect(() => { if (source && !url) errorEvent.current('无效的头像地址：' + source); }, [source, url]);
  return <span className="avatar-layer" data-reveal={reveal && ready || undefined} data-ready={ready} data-muted={muted || undefined}>
    {target ? <canvas ref={canvas} width={size} height={size} /> : url ? <img src={url} alt="" onLoad={() => {
      setReady(true);
    }} onError={() => onError('素材加载失败：' + source)} /> : <Crest size={16} />}
  </span>;
}

function portraitKey(portrait: Portrait | undefined) {
  if (!portrait) return 'crest';
  return 'source' in portrait ? portrait.source : portrait.timeline + ':' + portrait.emotion;
}

export function CharacterAvatar({ assets, embodiment, messageId = '', streaming, latest, speaking }: AvatarProps) {
  const size = useSyncExternalStore(subscribeAvatarSize, avatarSize);
  const pendingEmotion = Boolean(streaming && !embodiment);
  const neutral = avatarPortrait(assets, streaming || embodiment ? 'neutral' : undefined);
  const portrait = embodiment ? avatarPortrait(assets, embodiment.emotion) : neutral;
  const current = portraitKey(portrait);
  const neutralKey = portraitKey(neutral);
  const [awaitedEmotion, setAwaitedEmotion] = useState(pendingEmotion);
  const [error, setError] = useState<{ key: string; message: string }>();
  useEffect(() => { if (pendingEmotion) setAwaitedEmotion(true); }, [pendingEmotion]);
  const reveal = awaitedEmotion && Boolean(embodiment) && current !== neutralKey;
  const currentError = error?.key === current ? error.message : undefined;
  const shape = Array.from(messageId).reduce((sum, char) => (sum * 31 + char.charCodeAt(0)) >>> 0, 0) % 3;
  return <span className="character-avatar easel-avatar" data-shape={shape} data-compact={size === 36 || undefined} data-gaze={embodiment?.gaze_target}
    data-latest={latest || undefined} data-speaking={speaking || undefined}
    data-emotion={embodiment?.emotion} role="img" aria-label={currentError ?? '角色头像'}
    title={currentError ?? (embodiment ? EMOTIONS[embodiment.emotion] : streaming ? undefined : '这条消息没有记录神态')}>
    <span className="avatar-rim" aria-hidden="true"><span className="avatar-window">
      <Crest size={16} />
      {reveal ? <AvatarLayer key={size + ':neutral:' + neutralKey} portrait={neutral} size={size} muted={streaming} onError={message => setError({ key: neutralKey, message })} /> : null}
      {currentError ? <span className="avatar-error">!</span> : <AvatarLayer key={size + ':' + current} portrait={portrait} size={size} reveal={reveal}
        muted={pendingEmotion} onError={message => setError({ key: current, message })} />}
    </span></span>
  </span>;
}
