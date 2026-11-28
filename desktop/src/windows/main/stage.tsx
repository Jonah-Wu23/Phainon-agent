import { useEffect, useState } from 'react';
import { errorText, request } from '../../shared/protocol';
import type { PixelState, StageAssets, TimelineId } from '../../shared/protocol';
import { ComposerPet } from './pet';
import type { PetActions } from './pet';
import type { Conversation } from './state';

export { CharacterAvatar } from './avatar';

export function useStageAssets(characterId: string, timelineId: TimelineId, enabled: boolean, revision = 0) {
  const [result, setResult] = useState<{ key: string; assets?: StageAssets; error?: string }>();
  const key = characterId + ':' + timelineId;
  useEffect(() => {
    if (!enabled) return;
    let disposed = false;
    void request('library.stage.assets', { character_id: characterId, timeline_id: timelineId }).then(assets => {
      if (!disposed) setResult({ key, assets });
    }, cause => { if (!disposed) setResult({ key, error: errorText(cause) }); });
    return () => { disposed = true; };
  }, [characterId, timelineId, enabled, key, revision]);
  if (result?.key !== key) return;
  return enabled || result.assets ? result : undefined;
}

const PIXEL_LABEL: Record<Exclude<PixelState, 'IDLE'>, string> = {
  DISCUSSING: '正在交谈', DELEGATING: '正在委派', READING: '正在阅读', CODING: '正在修改',
  RUNNING_CMD: '正在运行命令', WAITING_APPROVAL: '等待授权', CELEBRATE: '工作已完成', ERROR_ALERT: '执行异常',
  VERDICT_SPEAKING: '正在报告结果',
};

export function StageStatus({ conversation, connected, assets, ...actions }: PetActions & {
  conversation: Conversation; connected: boolean; assets?: StageAssets;
}) {
  const pixel = conversation.pixel;
  const state = pixel?.pixel_state ?? 'IDLE';
  const stateDetail = pixel?.approval?.summary ?? (pixel?.active_subagents.length
    ? pixel.active_subagents.length + ' 位子代理正在工作' : undefined);
  const cue = conversation.celebration;
  const [celebrationEnded, setCelebrationEnded] = useState<number>();
  const celebrate = connected && cue && cue.cursor !== celebrationEnded && Date.now() - Date.parse(cue.timestamp) < 3200;
  const label = connected && state !== 'IDLE' ? PIXEL_LABEL[state] : undefined;
  if (!label && !assets?.composer_pet && !celebrate) return null;
  return <div className="stage-status" data-pixel={connected ? state : undefined} data-pet-era={assets?.timeline_id}>
    {label ? <span role="status" title={stateDetail}>{label}</span> : null}
    {assets?.composer_pet ? <ComposerPet pack={assets.composer_pet} pixel={state} conversation={conversation}
      connected={connected} {...actions} /> : null}
    {celebrate ? <span className="usage-celebration" key={cue.cursor} onAnimationEnd={() => setCelebrationEnded(cue.cursor)}>
      {cue.milestones.length ? '累计用量达到 ' + cue.milestones.at(-1)?.toLocaleString() + ' Token' : '庆祝任务完成'}
    </span> : null}
  </div>;
}
