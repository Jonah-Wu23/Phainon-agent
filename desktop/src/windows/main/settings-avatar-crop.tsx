import { ImagePlus, RotateCcw } from 'lucide-react';
import { useEffect, useLayoutEffect, useRef, useState } from 'react';
import type { KeyboardEvent, PointerEvent } from 'react';
import { errorText } from '../../shared/protocol';

export type AvatarCropBox = [left: number, top: number, right: number, bottom: number];
const MAX_FILE_SIZE = 16 * 1024 * 1024;
const FORMATS = '.png,.apng,.jpg,.jpeg,.webp,.gif';
const PREVIEW_SIZE = 512;

type Frame = { x: number; y: number; zoom: number };
type Drag = { id: number; x: number; y: number; frame: Frame; scale: number };

function cropBox(image: ImageBitmap, frame: Frame): AvatarCropBox {
  const side = Math.max(1, Math.round(Math.min(image.width, image.height) / frame.zoom));
  const x = Math.min(image.width - side, Math.max(0, Math.round(frame.x - side / 2)));
  const y = Math.min(image.height - side, Math.max(0, Math.round(frame.y - side / 2)));
  return [x, y, x + side, y + side];
}

function centered(image: ImageBitmap): Frame { return { x: image.width / 2, y: image.height / 2, zoom: 1 }; }

export async function avatarFileContent(file: File) {
  const data = await new Promise<string>((resolve, reject) => {
    const reader = new FileReader();
    reader.onload = () => resolve(String(reader.result));
    reader.onerror = () => reject(reader.error);
    reader.readAsDataURL(file);
  });
  return { name: file.name, base64: data.slice(data.indexOf(',') + 1) };
}

function CropPreview({ image, onSave, onCancel, disabled }: {
  image: ImageBitmap; onSave: (crop: AvatarCropBox) => void; onCancel: () => void; disabled: boolean;
}) {
  const [frame, setFrame] = useState(() => centered(image));
  const canvas = useRef<HTMLCanvasElement>(null);
  const drag = useRef<Drag | undefined>(undefined);
  const [dragging, setDragging] = useState(false);
  const [x, y, right, bottom] = cropBox(image, frame);
  const side = right - x;
  useLayoutEffect(() => {
    const ctx = canvas.current!.getContext('2d')!;
    ctx.clearRect(0, 0, PREVIEW_SIZE, PREVIEW_SIZE);
    ctx.imageSmoothingQuality = 'high';
    ctx.drawImage(image, x, y, right - x, bottom - y, 0, 0, PREVIEW_SIZE, PREVIEW_SIZE);
  }, [image, x, y, right, bottom]);

  function move(base: Frame, dx: number, dy: number) {
    const [left, top, end] = cropBox(image, { ...base, x: base.x + dx, y: base.y + dy });
    const half = (end - left) / 2;
    setFrame({ ...base, x: left + half, y: top + half });
  }
  function centerOfCrop(): Frame { return { ...frame, x: x + side / 2, y: y + side / 2 }; }
  function startDrag(event: PointerEvent<HTMLDivElement>) {
    if (disabled || event.button !== 0 || drag.current) return;
    const target = event.currentTarget;
    target.setPointerCapture(event.pointerId);
    drag.current = { id: event.pointerId, x: event.clientX, y: event.clientY, frame: centerOfCrop(), scale: side / target.clientWidth };
    setDragging(true);
  }
  function moveDrag(event: PointerEvent<HTMLDivElement>) {
    const start = drag.current;
    if (disabled || start?.id !== event.pointerId) return;
    move(start.frame, (start.x - event.clientX) * start.scale, (start.y - event.clientY) * start.scale);
  }
  function stopDrag(event: PointerEvent<HTMLDivElement>) {
    if (drag.current?.id !== event.pointerId) return;
    drag.current = undefined;
    setDragging(false);
  }
  function moveWithKeys(event: KeyboardEvent<HTMLDivElement>) {
    if (disabled) return;
    const step = Math.max(1, Math.round(side / (event.shiftKey ? 8 : 36)));
    switch (event.key) {
      case 'ArrowLeft': move(centerOfCrop(), step, 0); break;
      case 'ArrowRight': move(centerOfCrop(), -step, 0); break;
      case 'ArrowUp': move(centerOfCrop(), 0, step); break;
      case 'ArrowDown': move(centerOfCrop(), 0, -step); break;
      default: return;
    }
    event.preventDefault();
  }
  return <div className="preferences-crop-editor">
    <div className="preferences-crop-window" data-dragging={dragging || undefined} role="group"
      aria-label="头像裁切框" aria-describedby="preferences-crop-help" aria-disabled={disabled} tabIndex={disabled ? -1 : 0} onKeyDown={moveWithKeys}
      onPointerDown={startDrag} onPointerMove={moveDrag} onPointerUp={stopDrag} onLostPointerCapture={stopDrag} onPointerCancel={stopDrag}>
      <canvas ref={canvas} width={PREVIEW_SIZE} height={PREVIEW_SIZE} aria-hidden="true" />
    </div>
    <p id="preferences-crop-help">拖动原图调整位置，也可以使用方向键。</p>
    <label className="preferences-crop-zoom"><span>缩放 <output>{Math.round(frame.zoom * 100)}%</output></span>
      <input type="range" min="1" max="4" step=".01" value={frame.zoom}
        onChange={event => setFrame({ ...centerOfCrop(), zoom: Number(event.target.value) })} /></label>
    <div className="preferences-actions">
      <button type="button" className="button primary" onClick={() => onSave([x, y, right, bottom])}>{disabled ? '正在保存…' : '保存头像'}</button>
      <button type="button" className="button quiet" onClick={() => setFrame(centered(image))}><RotateCcw size={13} />重置裁切</button>
      <button type="button" className="button quiet" onClick={onCancel}>取消裁切</button>
    </div>
  </div>;
}

export function AvatarCrop({ onSave, onDraft, disabled }: {
  onSave: (file: File, crop: AvatarCropBox) => Promise<boolean>; onDraft: () => void; disabled: boolean;
}) {
  const input = useRef<HTMLInputElement>(null);
  const [file, setFile] = useState<File>();
  const [ready, setReady] = useState<{ file: File; image: ImageBitmap }>();
  const [error, setError] = useState('');
  useEffect(() => {
    if (!file) return;
    let active = true;
    let image: ImageBitmap | undefined;
    void createImageBitmap(file, { imageOrientation: 'from-image' }).then(bitmap => {
      if (!active) { bitmap.close(); return; }
      image = bitmap;
      setReady({ file, image });
    }, cause => { if (active) setError('图片无法打开：' + errorText(cause)); });
    return () => { active = false; image?.close(); };
  }, [file]);
  function reset() { setReady(undefined); setFile(undefined); setError(''); }
  return <>
    <input ref={input} type="file" accept={FORMATS} tabIndex={-1} hidden onChange={event => {
      const selected = event.target.files?.[0];
      event.target.value = '';
      if (!selected) return;
      onDraft();
      reset();
      if (selected.size > MAX_FILE_SIZE) { setError('图片不能大于 16 MiB，请选择较小的原图。'); return; }
      setFile(selected);
    }} />
    <div className="preferences-actions">
      <button type="button" className="button quiet" onClick={() => input.current?.click()}>
        <ImagePlus size={14} />{file ? '选择另一张图' : '选择原图'}
      </button>
    </div>
    {error ? <p role="alert">{error}</p> : file && !ready ? <p role="status">正在打开原图…</p> : null}
    {file && ready?.file === file ? <CropPreview image={ready.image} disabled={disabled} onCancel={reset} onSave={crop => {
      void onSave(file, crop).then(saved => { if (saved) reset(); });
    }} /> : null}
  </>;
}
