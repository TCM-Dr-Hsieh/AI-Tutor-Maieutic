// SPDX-License-Identifier: GPL-3.0-only
// Additional permission under GNU GPL version 3 section 7: see LICENSE-EXCEPTION.md
/**
 * 「插入圖片」視窗（SPEC §11）：預覽、拖曳裁切框、圖說。選檔、貼上、拖曳檔案、從講義挑圖之後都先開這個視窗；
 * 白板上的圖按「✂ 裁切」也用它。裁切框用 pointer 事件，滑鼠與手指都能拖。
 */
import { useEffect, useRef, useState } from "react";
import Modal from "./Modal";
import type { CropRect } from "../figure/browser";

type Handle = "move" | "nw" | "ne" | "sw" | "se";

export interface ImageDialogProps {
  title: string;
  src: string;
  /** 原圖尺寸（像素） */
  size: { width: number; height: number };
  initialCrop?: CropRect;
  caption: string;
  confirmLabel: string;
  /** 視窗下方的說明（例如 AI 圖裁切會刪掉超出範圍的標籤） */
  note?: string;
  /** 不顯示圖說欄位（圖案視窗裡裁切單張圖片時） */
  hideCaption?: boolean;
  busy?: boolean;
  error?: string | null;
  /** crop 是整張圖時給 undefined */
  onConfirm(r: { crop: CropRect | undefined; caption: string }): void;
  onClose(): void;
}

const MIN = 12;

export default function ImageDialog(p: ImageDialogProps) {
  const { width: W, height: H } = p.size;
  const full: CropRect = { x: 0, y: 0, width: W, height: H };
  const [crop, setCrop] = useState<CropRect>(p.initialCrop ?? full);
  const [caption, setCaption] = useState(p.caption);
  const boxRef = useRef<HTMLDivElement>(null);
  const drag = useRef<{ handle: Handle; x0: number; y0: number; start: CropRect } | null>(null);
  // 預覽縮放：放得進視窗（最寬 640、最高 420）
  const maxW = Math.min(640, (typeof window !== "undefined" ? window.innerWidth : 800) - 80);
  const s = Math.min(maxW / W, 420 / H, 1);

  const onDown = (handle: Handle) => (e: React.PointerEvent) => {
    e.preventDefault();
    e.stopPropagation();
    try {
      (e.target as Element).setPointerCapture(e.pointerId);
    } catch {
      /* 有些瀏覽器（或沒有對應指標）不能 capture：拖曳仍由 crop-stage 接收 */
    }
    drag.current = { handle, x0: e.clientX, y0: e.clientY, start: crop };
  };
  const onMove = (e: React.PointerEvent) => {
    const d = drag.current;
    if (!d) return;
    const dx = (e.clientX - d.x0) / s;
    const dy = (e.clientY - d.y0) / s;
    const c = d.start;
    let { x, y, width, height } = c;
    if (d.handle === "move") {
      x = Math.max(0, Math.min(W - width, c.x + dx));
      y = Math.max(0, Math.min(H - height, c.y + dy));
    } else {
      let x1 = c.x;
      let y1 = c.y;
      let x2 = c.x + c.width;
      let y2 = c.y + c.height;
      if (d.handle.includes("w")) x1 = Math.max(0, Math.min(x2 - MIN, c.x + dx));
      if (d.handle.includes("e")) x2 = Math.min(W, Math.max(x1 + MIN, c.x + c.width + dx));
      if (d.handle.includes("n")) y1 = Math.max(0, Math.min(y2 - MIN, c.y + dy));
      if (d.handle.includes("s")) y2 = Math.min(H, Math.max(y1 + MIN, c.y + c.height + dy));
      x = x1;
      y = y1;
      width = x2 - x1;
      height = y2 - y1;
    }
    setCrop({ x, y, width, height });
  };
  const onUp = () => {
    drag.current = null;
  };

  useEffect(() => setCaption(p.caption), [p.caption]);

  const isFull = crop.x < 0.5 && crop.y < 0.5 && Math.abs(crop.width - W) < 0.5 && Math.abs(crop.height - H) < 0.5;
  const round = (c: CropRect): CropRect => ({ x: Math.round(c.x), y: Math.round(c.y), width: Math.round(c.width), height: Math.round(c.height) });

  return (
    <Modal
      title={p.title}
      wide
      closeOnBackdrop={false}
      onClose={p.onClose}
      footer={
        <>
          <button type="button" className="btn small" onClick={() => setCrop(full)} disabled={isFull || p.busy}>
            重設裁切
          </button>
          <span className="muted small">
            {Math.round(crop.width)} × {Math.round(crop.height)} px
          </span>
          <div className="spacer" />
          <button type="button" className="btn" onClick={p.onClose}>
            取消
          </button>
          <button type="button" className="btn primary" disabled={p.busy} onClick={() => p.onConfirm({ crop: isFull ? undefined : round(crop), caption: caption.trim() })}>
            {p.busy ? "處理中…" : p.confirmLabel}
          </button>
        </>
      }
    >
      <div className="image-dialog">
        <div className="crop-stage" ref={boxRef} style={{ width: W * s, height: H * s }} onPointerMove={onMove} onPointerUp={onUp} onPointerCancel={onUp}>
          <img src={p.src} alt="" draggable={false} style={{ width: W * s, height: H * s }} />
          <div
            className="crop-box"
            style={{ left: crop.x * s, top: crop.y * s, width: crop.width * s, height: crop.height * s }}
            onPointerDown={onDown("move")}
            title="拖曳移動裁切範圍"
          >
            {(["nw", "ne", "sw", "se"] as const).map((h) => (
              <span key={h} className={`crop-handle ${h}`} onPointerDown={onDown(h)} />
            ))}
          </div>
        </div>
        <p className="muted small">拖曳四個角調整範圍，拖曳中間移動；不需要裁切就直接按「{p.confirmLabel}」。</p>
        {p.note && <p className="warn small">{p.note}</p>}
        {!p.hideCaption && (
          <label className="image-caption">
            圖說
            <input value={caption} maxLength={80} placeholder="例如：骨髓切片" onChange={(e) => setCaption(e.target.value)} />
          </label>
        )}
        {p.error && <p className="warn small">{p.error}</p>}
      </div>
    </Modal>
  );
}
