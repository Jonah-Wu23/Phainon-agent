import { useId, useLayoutEffect, useRef, useState } from 'react';
import type { CSSProperties } from 'react';
import type { PixelCue, PixelState } from '../../../shared/protocol';
import './interaction.css';

export interface InteractionPoint { x: number; y: number }
export interface InteractionRect extends InteractionPoint { width: number; height: number }

type Action = 'focus_input' | 'open_approval' | 'open_failure' | 'wave' | 'nuzzle';
type Hint = 'delegation_summary' | 'recent_read' | 'recent_change' | 'recent_command' | 'task_summary';

export interface RoomHotspot {
  label: string;
  rect: InteractionRect;
  relativeTo?: 'actor' | 'companion' | 'helper';
  states?: readonly PixelState[];
  action?: Action;
  hint?: Hint;
}

export interface InteractionFrame {
  name: string;
  hotspots: Readonly<Record<string, RoomHotspot>>;
  project: (rect: InteractionRect) => InteractionRect;
  pixelSize: number;
  viewport?: { width: number; height: number };
  actor?: InteractionPoint;
  companion?: InteractionPoint;
  owls?: readonly (InteractionPoint & { id: string })[];
}

export interface InteractionText {
  delegationSummary?: string;
  recentRead?: string;
  recentChange?: string;
  recentCommand?: string;
  owlSummaries?: Readonly<Record<string, string | undefined>>;
}

export interface StageInteractionProps {
  frame: InteractionFrame | null;
  pixel?: PixelCue;
  text?: InteractionText;
  onFocusInput: () => void;
  onFocusApproval: (id: string) => void;
  onOpenError: () => void;
  onWave: () => void;
  onNuzzle: () => void;
}

interface Target {
  id: string;
  label: string;
  rect: InteractionRect;
  action?: Action;
  hint?: string;
}

const hintKeys = {
  delegation_summary: 'delegationSummary',
  recent_read: 'recentRead',
  recent_change: 'recentChange',
  recent_command: 'recentCommand',
} as const;

function clipToViewport(rect: InteractionRect, viewport: InteractionFrame['viewport']): InteractionRect {
  if (!viewport) return rect;
  const x = Math.max(0, rect.x);
  const y = Math.max(0, rect.y);
  return { x, y, width: Math.min(viewport.width, rect.x + rect.width) - x,
    height: Math.min(viewport.height, rect.y + rect.height) - y };
}

function targetsFor(frame: InteractionFrame, pixel?: PixelCue, text?: InteractionText): Target[] {
  const targets: Target[] = [];
  const activeOwls = pixel?.active_subagents.slice(0, 3);
  for (const [key, hotspot] of Object.entries(frame.hotspots)) {
    if (hotspot.states && !hotspot.states.includes(pixel?.pixel_state ?? 'IDLE')) continue;
    if (hotspot.action === 'open_approval' && !pixel?.approval) continue;

    function add(id: string, hint: string | undefined, position?: InteractionPoint) {
      if (!hotspot.action && hint === undefined) return;
      const { x, y, width, height } = hotspot.rect;
      const rect = clipToViewport(frame.project({ x: x + (position?.x ?? 0), y: y + (position?.y ?? 0), width, height }), frame.viewport);
      if (rect.width <= 0 || rect.height <= 0) return;
      targets.push({ id, label: hotspot.label, rect, action: hotspot.action, hint });
    }

    if (hotspot.relativeTo === 'helper') {
      for (const owl of frame.owls ?? []) {
        if (activeOwls?.includes(owl.id)) add(key + ':' + owl.id, text?.owlSummaries?.[owl.id], owl);
      }
      continue;
    }
    const position = hotspot.relativeTo ? frame[hotspot.relativeTo] : undefined;
    if (hotspot.relativeTo && !position) continue;
    const hint = hotspot.hint && hotspot.hint !== 'task_summary' ? text?.[hintKeys[hotspot.hint]] : undefined;
    add(key, hint, position);
  }
  return targets;
}

export function StageInteractions({ frame, pixel, text, onFocusInput, onFocusApproval,
  onOpenError, onWave, onNuzzle }: StageInteractionProps) {
  const id = useId();
  const layer = useRef<HTMLDivElement>(null);
  const [hovered, setHovered] = useState<string>();
  const [focused, setFocused] = useState<string>();
  const [dismissed, setDismissed] = useState(false);
  const targets = frame ? targetsFor(frame, pixel, text) : [];
  const focusedExists = targets.some(target => target.id === focused);
  const hoveredHint = targets.find(target => target.id === hovered && target.hint !== undefined);
  const activeHint = dismissed ? undefined : hoveredHint?.id ?? focused;
  const approvalId = pixel?.approval?.approval_id;

  useLayoutEffect(() => {
    if (!focused || focusedExists) return;
    setFocused(undefined);
    if (document.activeElement === document.body) layer.current?.focus({ preventScroll: true });
  }, [focused, focusedExists]);

  if (!frame) return null;

  function activate(target: Target) {
    switch (target.action) {
      case 'focus_input': onFocusInput(); break;
      case 'open_approval': if (approvalId) onFocusApproval(approvalId); break;
      case 'open_failure': onOpenError(); break;
      case 'wave': onWave(); break;
      case 'nuzzle': onNuzzle(); break;
      default: setDismissed(false);
    }
  }

  return <div ref={layer} className="pixel-interaction-layer" role="group" aria-label={frame.name} tabIndex={0}
    style={{ '--pixel-focus-size': frame.pixelSize + 'px' } as CSSProperties}
    onKeyDown={event => {
      if (event.key === 'Escape' && targets.some(target => target.id === activeHint && target.hint !== undefined)) {
        event.stopPropagation();
        setDismissed(true);
      }
    }}>
    {targets.map(target => {
      const { x, y, width, height } = target.rect;
      const tooltipId = id + '-' + target.id;
      return <div key={target.id} className="pixel-interaction-target"
        style={{ '--target-x': x + 'px', '--target-y': y + 'px', '--target-width': width + 'px',
          '--target-height': height + 'px' } as CSSProperties}
        onPointerEnter={() => { setHovered(target.id); setDismissed(false); }}
        onPointerLeave={() => setHovered(old => old === target.id ? undefined : old)}>
        <button type="button" className="pixel-interaction-hit" aria-label={target.label}
          aria-describedby={target.hint !== undefined ? tooltipId : undefined}
          onFocus={() => { setFocused(target.id); setDismissed(false); }}
          onBlur={() => setFocused(old => old === target.id ? undefined : old)}
          onKeyDown={event => {
            // 等到松开 Enter 再转移焦点，长按不会继续触发授权笺里的按钮。
            if (target.action === 'open_approval' && event.key === 'Enter') event.preventDefault();
          }}
          onKeyUp={event => {
            if (target.action !== 'open_approval' || event.key !== 'Enter') return;
            event.preventDefault();
            event.currentTarget.click();
          }}
          onClick={event => {
            if (!target.action) event.currentTarget.focus({ preventScroll: true });
            activate(target);
          }} />
        {target.hint !== undefined ? <span id={tooltipId} role="tooltip" className="pixel-interaction-paper"
          hidden={activeHint !== target.id}>{target.hint}</span> : null}
      </div>;
    })}
  </div>;
}
