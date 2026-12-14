import React, { useEffect, useRef, useState } from 'react';
import {
  COMMON_CHORD_QUALITIES,
  EXTENDED_CHORD_QUALITIES,
  formatChord,
  formatPitchClass,
  parseChord,
  QUALITY_SUFFIX,
} from '../model/chord';
import { Chord, ChordMarker, ChordQuality, PitchClass } from '../model/types';

interface ChordPopoverProps {
  marker: ChordMarker;
  isNew?: boolean;
  useFlats: boolean;
  anchorRect: DOMRect;
  onSave: (id: string, chord: Chord) => void;
  onDelete: (id: string) => void;
  onClose: () => void;
}

const ALL_PITCH_CLASSES: readonly PitchClass[] = [0, 1, 2, 3, 4, 5, 6, 7, 8, 9, 10, 11];

export const ChordPopover: React.FC<ChordPopoverProps> = ({
  marker,
  isNew = false,
  useFlats,
  anchorRect,
  onSave,
  onDelete,
  onClose,
}) => {
  const [text, setText] = useState(isNew ? '' : formatChord(marker.chord, useFlats));
  const [chordDraft, setChordDraft] = useState<Chord>(marker.chord);
  const [invalid, setInvalid] = useState(false);
  const inputRef = useRef<HTMLInputElement | null>(null);

  useEffect(() => {
    inputRef.current?.focus();
    if (!isNew) inputRef.current?.select();
  }, [isNew]);

  const top = Math.min(window.innerHeight - 360, Math.max(56, anchorRect.bottom + 6));
  const left = Math.min(window.innerWidth - 310, Math.max(12, anchorRect.left));

  const applyPickerChord = (next: Chord) => {
    setChordDraft(next);
    setText(formatChord(next, useFlats));
    setInvalid(false);
  };

  const handleTextChange = (val: string) => {
    setText(val);
    setInvalid(false);
    const parsed = parseChord(val);
    if (parsed) {
      setChordDraft(parsed);
    }
  };

  const submit = () => {
    const parsed = parseChord(text);
    if (!parsed) {
      setInvalid(true);
      return;
    }
    onSave(marker.id, parsed);
    onClose();
  };

  const isNoChord = chordDraft.quality === 'noChord' || chordDraft.root === null;

  return (
    <>
      <div className="popover-backdrop" onClick={onClose} />
      <div className="popover-card" style={{ top, left, width: 296 }}>
        <div className="form-row">
          <strong>{isNew ? 'New Chord' : 'Edit Chord'}</strong>
          {!isNew && marker.match !== undefined && (
            <span className="badge">{Math.round(marker.match * 100)}% match</span>
          )}
        </div>

        <input
          ref={inputRef}
          className="text-input"
          value={text}
          autoFocus
          placeholder="e.g. Am7, F#m7b5, C6/9, G/B, N.C."
          style={invalid ? { borderColor: 'var(--danger)' } : undefined}
          onChange={(e) => handleTextChange(e.target.value)}
          onKeyDown={(e) => {
            if (e.key === 'Enter') submit();
            if (e.key === 'Escape') onClose();
          }}
        />

        {/* Structured Root / Quality / Slash Bass pickers live-synced with text */}
        <div className="form-row" style={{ gap: 6 }}>
          <select
            className="select-input"
            aria-label="Root"
            style={{ width: 72 }}
            value={isNoChord ? 'nc' : String(chordDraft.root)}
            onChange={(e) => {
              if (e.target.value === 'nc') {
                applyPickerChord({ root: null, quality: 'noChord', bass: null });
              } else {
                const root = Number(e.target.value) as PitchClass;
                const quality = chordDraft.quality === 'noChord' ? 'major' : chordDraft.quality;
                applyPickerChord({ root, quality, bass: chordDraft.bass ?? null });
              }
            }}
          >
            <option value="nc">N.C.</option>
            {ALL_PITCH_CLASSES.map((pc) => (
              <option key={pc} value={pc}>
                {formatPitchClass(pc, useFlats)}
              </option>
            ))}
          </select>

          <select
            className="select-input"
            aria-label="Quality"
            style={{ flex: 1 }}
            disabled={isNoChord}
            value={isNoChord ? 'major' : chordDraft.quality}
            onChange={(e) => {
              const q = e.target.value as ChordQuality;
              applyPickerChord({
                root: chordDraft.root ?? 0,
                quality: q,
                bass: chordDraft.bass ?? null,
              });
            }}
          >
            <optgroup label="Common">
              {COMMON_CHORD_QUALITIES.map((q) => (
                <option key={q} value={q}>
                  {QUALITY_SUFFIX[q] || 'maj'}
                </option>
              ))}
            </optgroup>
            <optgroup label="Extended">
              {EXTENDED_CHORD_QUALITIES.map((q) => (
                <option key={q} value={q}>
                  {QUALITY_SUFFIX[q]}
                </option>
              ))}
            </optgroup>
          </select>

          <select
            className="select-input"
            aria-label="Slash Bass"
            style={{ width: 66 }}
            disabled={isNoChord}
            value={chordDraft.bass !== undefined && chordDraft.bass !== null ? String(chordDraft.bass) : ''}
            onChange={(e) => {
              const bass = e.target.value === '' ? null : (Number(e.target.value) as PitchClass);
              applyPickerChord({
                root: chordDraft.root ?? 0,
                quality: chordDraft.quality === 'noChord' ? 'major' : chordDraft.quality,
                bass,
              });
            }}
          >
            <option value="">/ —</option>
            {ALL_PITCH_CLASSES.map((pc) => (
              <option key={pc} value={pc}>
                /{formatPitchClass(pc, useFlats)}
              </option>
            ))}
          </select>
        </div>

        {!isNew && marker.candidates && marker.candidates.length > 0 && (
          <div className="form-col" style={{ gap: 4 }}>
            <span style={{ fontSize: 11, color: 'var(--text-2)' }}>Detected alternatives</span>
            {marker.candidates.map((cand, idx) => (
              <button
                key={idx}
                className="candidate-row"
                onClick={() => {
                  onSave(marker.id, cand.chord);
                  onClose();
                }}
              >
                <span style={{ minWidth: 64, fontWeight: 600 }}>
                  {formatChord(cand.chord, useFlats)}
                </span>
                <div className="candidate-bar">
                  <div
                    className="candidate-bar-fill"
                    style={{ width: `${Math.round(cand.match * 100)}%` }}
                  />
                </div>
                <span style={{ fontSize: 11, color: 'var(--text-1)', minWidth: 32, textAlign: 'right' }}>
                  {Math.round(cand.match * 100)}%
                </span>
              </button>
            ))}
          </div>
        )}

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
          <button className="btn btn-primary" onClick={submit}>
            {isNew ? 'Add' : 'Save'}
          </button>
        </div>
      </div>
    </>
  );
};
