import React, { useRef, useState } from 'react';
import type { BoundingBox } from '@omnibridge/shared';

/**
 * Fallback Viewport Canvas Selector for Browser Built-in PDF Viewers / Protected Embeds
 * where Content Script DOM overlays cannot inject onto the PDF plugin surface.
 */
export const PdfCanvasLassoModal: React.FC<{
  screenshotDataUrl: string;
  onConfirmRegion: (cssBox: BoundingBox) => void;
  onCancel: () => void;
}> = ({ screenshotDataUrl, onConfirmRegion, onCancel }) => {
  const imgRef = useRef<HTMLImageElement | null>(null);
  const [dragStart, setDragStart] = useState<{ x: number; y: number } | null>(null);
  const [dragEnd, setDragEnd] = useState<{ x: number; y: number } | null>(null);

  const rect =
    dragStart && dragEnd
      ? {
          x: Math.min(dragStart.x, dragEnd.x),
          y: Math.min(dragStart.y, dragEnd.y),
          width: Math.abs(dragEnd.x - dragStart.x),
          height: Math.abs(dragEnd.y - dragStart.y),
        }
      : null;

  return (
    <div
      style={{
        position: 'fixed',
        inset: 0,
        zIndex: 50,
        background: 'rgba(10, 14, 20, 0.88)',
        display: 'flex',
        flexDirection: 'column',
        padding: 10,
        gap: 8,
      }}
    >
      <div className="ob-mono" style={{ fontSize: 11.5, color: 'var(--ob-fg-primary)' }}>
        [PDF / Canvas 纯视觉框选兜底] 在下方视口快照上拖拽框选公式或图表区域：
      </div>
      <div
        style={{
          position: 'relative',
          flex: 1,
          overflow: 'hidden',
          border: '1px solid var(--ob-border-strong)',
          borderRadius: 6,
          cursor: 'crosshair',
        }}
        onMouseDown={(e) => {
          const bounds = e.currentTarget.getBoundingClientRect();
          const pt = { x: e.clientX - bounds.left, y: e.clientY - bounds.top };
          setDragStart(pt);
          setDragEnd(pt);
        }}
        onMouseMove={(e) => {
          if (!dragStart) return;
          const bounds = e.currentTarget.getBoundingClientRect();
          setDragEnd({ x: e.clientX - bounds.left, y: e.clientY - bounds.top });
        }}
        onMouseUp={() => {
          if (!rect || !imgRef.current || rect.width < 8) return;
          const scaleX = window.innerWidth / Math.max(1, imgRef.current.clientWidth);
          const scaleY = window.innerHeight / Math.max(1, imgRef.current.clientHeight);
          onConfirmRegion({
            x: Math.round(rect.x * scaleX),
            y: Math.round(rect.y * scaleY),
            width: Math.round(rect.width * scaleX),
            height: Math.round(rect.height * scaleY),
          });
        }}
      >
        <img
          ref={imgRef}
          src={screenshotDataUrl}
          alt="Viewport Preview"
          draggable={false}
          style={{ width: '100%', height: 'auto', display: 'block' }}
        />
        {rect && (
          <div
            style={{
              position: 'absolute',
              left: rect.x,
              top: rect.y,
              width: rect.width,
              height: rect.height,
              border: '2px solid #f43f5e',
              background: 'rgba(244, 63, 94, 0.16)',
              pointerEvents: 'none',
            }}
          />
        )}
      </div>
      <div style={{ display: 'flex', justifyContent: 'flex-end' }}>
        <button className="sp-pill ob-mono" onClick={onCancel}>
          取消
        </button>
      </div>
    </div>
  );
};
