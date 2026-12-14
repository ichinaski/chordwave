import React, { useEffect, useRef, useState } from 'react';
import { SectionMarker } from '../model/types';

const SECTION_COLORS = [
  '#40C8E0', // Teal (default)
  '#5E5CE6', // Indigo
  '#60a5fa', // Blue
  '#BF5AF2', // Purple
  '#FF375F', // Pink
  '#FF9F0A', // Orange
  '#32D74B', // Green
  '#98989D', // Grey
];

interface SectionPopoverProps {
  marker: SectionMarker;
  isNew?: boolean;
  defaultColor: string;
  anchorRect: DOMRect;
  onSave: (id: string, name: string, color: string) => void;
  onDelete: (id: string) => void;
  onClose: () => void;
}

export const SectionPopover: React.FC<SectionPopoverProps> = ({
  marker,
  isNew = false,
  defaultColor,
  anchorRect,
  onSave,
  onDelete,
  onClose,
}) => {
  const [name, setName] = useState(isNew ? '' : marker.name);
  const [color, setColor] = useState(marker.color);
  const inputRef = useRef<HTMLInputElement | null>(null);

  useEffect(() => {
    inputRef.current?.focus();
    if (!isNew) inputRef.current?.select();
  }, [isNew]);

  const top = Math.min(window.innerHeight - 210, Math.max(56, anchorRect.bottom + 6));
  const left = Math.min(window.innerWidth - 285, Math.max(12, anchorRect.left));
  const effectiveColor = color || defaultColor;

  const submit = () => {
    const trimmed = name.trim();
    if (!trimmed) return;
    onSave(marker.id, trimmed, color);
    onClose();
  };

  return (
    <>
      <div className="popover-backdrop" onClick={onClose} />
      <div className="popover-card" style={{ top, left }}>
        <div className="form-row">
          <strong>{isNew ? 'New Section' : 'Edit Section'}</strong>
          {color && (
            <button
              className="btn"
              style={{ padding: '1px 6px', fontSize: 10 }}
              onClick={() => setColor('')}
              title="Inherit Sections lane color"
            >
              Use Lane Color
            </button>
          )}
        </div>
        <input
          ref={inputRef}
          className="text-input"
          value={name}
          autoFocus
          placeholder="Intro, Verse, Chorus, Bridge…"
          onChange={(e) => setName(e.target.value)}
          onKeyDown={(e) => {
            if (e.key === 'Enter') submit();
            if (e.key === 'Escape') onClose();
          }}
        />
        <div style={{ display: 'flex', gap: 6, flexWrap: 'wrap' }}>
          {SECTION_COLORS.map((c) => (
            <button
              key={c}
              onClick={() => setColor(c === defaultColor ? '' : c)}
              style={{
                width: 22,
                height: 22,
                borderRadius: '50%',
                background: c,
                border: effectiveColor === c ? '2px solid #fff' : '1px solid rgba(255,255,255,0.2)',
                cursor: 'pointer',
              }}
            />
          ))}
        </div>
        <div className="modal-actions">
          {!isNew && (
            <button
              className="btn"
              style={{ color: '#f87171', marginRight: 'auto' }}
              onClick={() => {
                onDelete(marker.id);
                onClose();
              }}
            >
              Delete
            </button>
          )}
          <button className="btn" onClick={onClose}>
            Cancel
          </button>
          <button className="btn btn-primary" disabled={!name.trim()} onClick={submit}>
            {isNew ? 'Add' : 'Save'}
          </button>
        </div>
      </div>
    </>
  );
};
