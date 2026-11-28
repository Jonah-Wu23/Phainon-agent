import { useEffect } from 'react';

interface Movement { x: number; time: number }

export function trackWindowShake() {
  let turn: Movement | undefined;
  let tip: Movement | undefined;
  let direction = 0;
  const reversals: number[] = [];
  return (point: Movement): boolean => {
    if (!turn || !tip || point.time - tip.time > 800 || point.time < tip.time) {
      turn = tip = point;
      direction = 0;
      reversals.length = 0;
      return false;
    }
    if (!direction) {
      if (Math.abs(point.x - turn.x) >= 24) {
        direction = Math.sign(point.x - turn.x);
        tip = point;
      }
      return false;
    }
    const distance = (point.x - tip.x) * direction;
    if (distance > 0) { tip = point; return false; }
    if (distance > -24) return false;
    const windowStart = tip.time - 800;
    reversals.push(tip.time);
    tip = point;
    direction *= -1;
    while (reversals.length && reversals[0]! < windowStart) reversals.shift();
    if (reversals.length < 4) return false;
    reversals.length = 0;
    return true;
  };
}

export function usePetShake(enabled: boolean, trigger: () => void) {
  useEffect(() => {
    if (!enabled) return;
    const windowShake = trackWindowShake();
    function onMove(event: Event) {
      const point = (event as CustomEvent<Movement>).detail;
      if (!document.hidden && point && Number.isFinite(point.x) && Number.isFinite(point.time)
        && windowShake({ x: point.x / window.devicePixelRatio, time: point.time })) trigger();
    }
    let previous: number | undefined;
    const spikes: number[] = [];
    function onMotion(event: DeviceMotionEvent) {
      const value = event.accelerationIncludingGravity;
      if (!value || value.x === null || value.y === null || value.z === null || document.hidden) return;
      const magnitude = Math.hypot(value.x, value.y, value.z);
      const delta = previous === undefined ? 0 : Math.abs(magnitude - previous);
      previous = magnitude;
      if (delta <= 18) return;
      const now = performance.now();
      spikes.push(now);
      while (spikes.length && now - spikes[0]! > 700) spikes.shift();
      if (spikes.length >= 3) { spikes.length = 0; trigger(); }
    }
    window.addEventListener('phainon:window-moved', onMove);
    const mobile = window.matchMedia('(pointer: coarse)').matches;
    if (mobile) window.addEventListener('devicemotion', onMotion);
    return () => {
      window.removeEventListener('phainon:window-moved', onMove);
      if (mobile) window.removeEventListener('devicemotion', onMotion);
    };
  }, [enabled, trigger]);
}

let askedMotionPermission = false;
export function requestPetMotionPermission() {
  const motion = window.DeviceMotionEvent as (typeof DeviceMotionEvent & { requestPermission?: () => Promise<string> }) | undefined;
  if (askedMotionPermission || !motion?.requestPermission || !window.matchMedia('(pointer: coarse)').matches) return;
  askedMotionPermission = true;
  return motion.requestPermission();
}
