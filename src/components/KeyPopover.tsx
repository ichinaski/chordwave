import React, { useEffect, useState } from 'react';
import { KeySignature, PitchClass } from '../model/types';

interface KeyPopoverProps {
  songKey: KeySignature | null;
  anchorRect: DOMRect;
  onChangeKey: (key: KeySignature | null) => void;
  onClose: () => void;
}

const KEYS: { pc: PitchClass; label: string }[] = [
  { pc: 0, label: 'C' },
  { pc: 1, label: 'Db' },
  { pc: 2, label: 'D' },
  { pc: 3, label: 'Eb' },
  { pc: 4, label: 'E' },
  { pc: 5, label: 'F' },
  { pc: 6, label: 'F#' },
  { pc: 7, label: 'G' },
  { pc: 8, label: 'Ab' },
  { pc: 9, label: 'A' },
  { pc: 10, label: 'Bb' },
  { pc: 11, label: 'B' },
];

export const KeyPopover: React.FC<KeyPopoverProps> = ({
  songKey,
  anchorRect,
  onChangeKey,
  onClose,
}) => {
  const [mode, setMode] = useState<'major' | 'minor'>(songKey?.mode ?? 'major');

  // Keep mode in sync if Undo/Redo changes songKey while popover is open
  useEffect(() => {
    if (songKey) setMode(songKey.mode);
  }, [songKey]);

  const left = Math.max(12, Math.min(window.innerWidth - 280, anchorRect.left + anchorRect.width / 2 - 134));
  const top = anchorRect.bottom + 8;

  const handleModeToggle = (nextMode: 'major' | 'minor') => {
    setMode(nextMode);
    if (songKey) {
      onChangeKey({ tonic: songKey.tonic, mode: nextMode, userSet: true });
    }
  };

  return (
    <>
      <div className="popover-backdrop" onClick={onClose} />
      <div className="popover-card" style={{ top, left, width: 268 }}>
        <div className="form-row">
          <strong>Recording Key</strong>
          <div style={{ display: 'flex', gap: 4 }}>
            <button
              className={`btn ${mode === 'major' ? 'btn-active' : ''}`}
              style={{ padding: '2px 8px', fontSize: 11 }}
              onClick={() => handleModeToggle('major')}
            >
              Major
            </button>
            <button
              className={`btn ${mode === 'minor' ? 'btn-active' : ''}`}
              style={{ padding: '2px 8px', fontSize: 11 }}
              onClick={() => handleModeToggle('minor')}
            >
              Minor
            </button>
          </div>
        </div>

        <div style={{ display: 'grid', gridTemplateColumns: 'repeat(4, 1fr)', gap: 5 }}>
          {KEYS.map((k) => {
            const active = songKey !== null && songKey.tonic === k.pc && songKey.mode === mode;
            return (
              <button
                key={k.pc}
                className={`btn ${active ? 'btn-primary' : ''}`}
                style={{ justifyContent: 'center', padding: '5px 0', fontWeight: 600 }}
                onClick={() => onChangeKey({ tonic: k.pc, mode, userSet: true })}
              >
                {k.label}{mode === 'minor' ? 'm' : ''}
              </button>
            );
          })}
        </div>

        <div className="modal-actions">
          {songKey && (
            <button
              className="btn"
              style={{ marginRight: 'auto', color: 'var(--text-1)' }}
              onClick={() => {
                onChangeKey(null);
                onClose();
              }}
            >
              Clear
            </button>
          )}
          <button className="btn btn-primary" onClick={onClose}>
            Done
          </button>
        </div>
      </div>
    </>
  );
};
