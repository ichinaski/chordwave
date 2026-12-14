import React, { useEffect, useState } from 'react';
import { pressHandlers, trackDrag } from './pointerInput';
import { Trash2 } from 'lucide-react';
import { ChannelIsolation, isEQShaping, TrackState } from '../model/types';
import { PanKnob } from './PanKnob';

const TRACK_COLORS = [
  '#60a5fa', // Blue
  '#6366f1', // Indigo
  '#a855f7', // Purple
  '#ec4899', // Pink
  '#ef4444', // Red
  '#f59e0b', // Amber
  '#22c55e', // Green
  '#14b8a6', // Teal
];

interface TrackHeaderProps {
  track: TrackState;
  height: number;
  isHeard: boolean;
  canResize: boolean;
  onUpdate: (id: string, patch: Partial<TrackState>) => void;
  onResizeHeight: (id: string, nextHeight: number) => void;
  onSoloAlone: (id: string) => void;
  onDelete?: (id: string) => void;
  onOpenEQ: (id: string, rect: DOMRect) => void;
  onContextMenu?: (track: TrackState, e: React.MouseEvent, startRename: () => void) => void;
}

export const TrackHeader: React.FC<TrackHeaderProps> = ({
  track,
  height,
  isHeard,
  canResize,
  onUpdate,
  onResizeHeight,
  onSoloAlone,
  onDelete,
  onOpenEQ,
  onContextMenu,
}) => {
  const [editing, setEditing] = useState(false);
  const [draftName, setDraftName] = useState(track.name);
  const [colorRect, setColorRect] = useState<DOMRect | null>(null);

  useEffect(() => {
    if (!colorRect) return;
    const onEsc = (e: KeyboardEvent) => {
      if (e.key === 'Escape') {
        e.stopPropagation();
        setColorRect(null);
      }
    };
    window.addEventListener('keydown', onEsc, true);
    return () => window.removeEventListener('keydown', onEsc, true);
  }, [colorRect]);

  const toggleChannel = (side: 'left' | 'right') => {
    const next: ChannelIsolation = track.isolation === side ? 'stereo' : side;
    onUpdate(track.id, { isolation: next });
  };

  const commitName = () => {
    setEditing(false);
    const trimmed = draftName.trim();
    if (trimmed && trimmed !== track.name) {
      onUpdate(track.id, { name: trimmed });
    } else {
      setDraftName(track.name);
    }
  };

  // L is lit ONLY when left channel is isolated; R is lit ONLY when right is isolated.
  const lLit = track.isolation === 'left';
  const rLit = track.isolation === 'right';
  const eqShaping = isEQShaping(track.eq);
  const volPct = Math.round((track.volume / 1.5) * 100);
  const volFill = isHeard ? 'rgba(96, 165, 250, 0.78)' : 'rgba(156, 163, 175, 0.45)';

  const startHeightResize = (e: React.MouseEvent) => {
    e.preventDefault();
    e.stopPropagation();
    const startY = e.clientY;
    const startH = height;
    const onMove = (ev: MouseEvent) => {
      const next = Math.max(76, Math.min(400, Math.round(startH + (ev.clientY - startY))));
      onResizeHeight(track.id, next);
    };
    trackDrag(e, onMove);
  };

  return (
    <div
      className="track-header"
      style={{ height }}
      onContextMenu={(e) => {
        if (!onContextMenu) return;
        e.preventDefault();
        onContextMenu(track, e, () => {
          setDraftName(track.name);
          setEditing(true);
        });
      }}
    >
      <div className="track-header-body">
        {/* Row 1: Color bar + Track name + Delete stem */}
        <div className="track-header-top">
          <div style={{ display: 'flex', alignItems: 'center', gap: 7, minWidth: 0, flex: 1 }}>
            <button
              className="track-color-bar"
              style={{
                background: track.color,
                opacity: isHeard ? 1 : 0.35,
              }}
              title="Change track color"
              onClick={(e) => setColorRect(e.currentTarget.getBoundingClientRect())}
            />
            {editing ? (
              <input
                className="track-name-input"
                value={draftName}
                autoFocus
                onChange={(e) => setDraftName(e.target.value)}
                onBlur={commitName}
                onKeyDown={(e) => {
                  if (e.key === 'Enter') commitName();
                  if (e.key === 'Escape') {
                    setDraftName(track.name);
                    setEditing(false);
                  }
                }}
              />
            ) : (
              <span
                className="track-name"
                style={{ color: isHeard ? 'var(--text-0)' : 'var(--text-2)' }}
                title="Double-click to rename track"
                onDoubleClick={() => {
                  setDraftName(track.name);
                  setEditing(true);
                }}
              >
                {track.name}
              </span>
            )}
          </div>

          {onDelete && track.role !== 'original' && (
            <button
              className="track-del-btn"
              title="Delete Stem"
              onClick={() => onDelete(track.id)}
            >
              <Trash2 size={12} />
            </button>
          )}
        </div>

        {/* Row 2: DAW strip: [M|S] [L|R] [EQ] [Volume slider] [PanKnob] */}
        <div className="track-daw-row">
          <div className="lit-pair">
            <button
              className={`lit-btn ${track.muted ? 'lit-mute' : ''}`}
              title="Mute"
              onClick={() => onUpdate(track.id, { muted: !track.muted })}
            >
              M
            </button>
            <button
              className={`lit-btn ${track.solo ? 'lit-solo' : ''}`}
              title="Solo (Alt-click to solo this track alone)"
              onClick={(e) => {
                if (e.altKey) onSoloAlone(track.id);
                else onUpdate(track.id, { solo: !track.solo });
              }}
            >
              S
            </button>
          </div>

          <div className="lit-pair lit-pair-channels">
            <button
              className={`lit-btn ${lLit ? 'lit-iso' : ''}`}
              title="Hear only the left channel in both ears (click again for stereo)"
              onClick={() => toggleChannel('left')}
            >
              L
            </button>
            <button
              className={`lit-btn ${rLit ? 'lit-iso' : ''}`}
              title="Hear only the right channel in both ears (click again for stereo)"
              onClick={() => toggleChannel('right')}
            >
              R
            </button>
          </div>

          <button
            className={`eq-btn ${eqShaping ? 'lit-eq' : track.eq.enabled ? 'eq-on' : ''}`}
            title={eqShaping ? 'EQ is shaping the sound' : 'Track 3-Band EQ'}
            onClick={(e) => onOpenEQ(track.id, e.currentTarget.getBoundingClientRect())}
          >
            EQ
          </button>

          <input
            type="range"
            className="thin-slider track-vol-slider"
            min={0}
            max={1.5}
            step={0.01}
            value={track.volume}
            style={{
              background: `linear-gradient(to right, ${volFill} 0%, ${volFill} ${volPct}%, rgba(255,255,255,0.14) ${volPct}%)`,
            }}
            title={`Volume: ${Math.round(track.volume * 100)}% (double-click to reset)`}
            onChange={(e) => onUpdate(track.id, { volume: Number(e.target.value) })}
            onDoubleClick={() => onUpdate(track.id, { volume: 1.0 })}
          />

          <PanKnob
            value={track.pan}
            onChange={(pan) => onUpdate(track.id, { pan })}
          />
        </div>
      </div>

      {canResize && (
        <div
          className="track-resize-handle"
          title="Drag to resize track height"
          {...pressHandlers(startHeightResize)}
        />
      )}

      {/* Color picker popover */}
      {colorRect && (
        <>
          <div className="popover-backdrop" onClick={() => setColorRect(null)} />
          <div
            className="popover-card"
            style={{
              top: Math.min(window.innerHeight - 90, colorRect.top),
              left: colorRect.right + 10,
              width: 184,
              padding: 10,
            }}
          >
            <span style={{ fontSize: 11, color: 'var(--text-1)', fontWeight: 600 }}>Track Color</span>
            <div style={{ display: 'grid', gridTemplateColumns: 'repeat(4, 1fr)', gap: 8 }}>
              {TRACK_COLORS.map((c) => (
                <button
                  key={c}
                  onClick={() => {
                    onUpdate(track.id, { color: c });
                    setColorRect(null);
                  }}
                  style={{
                    width: 26,
                    height: 20,
                    borderRadius: 5,
                    background: c,
                    border: track.color === c ? '2px solid #fff' : '1px solid rgba(255,255,255,0.2)',
                    cursor: 'pointer',
                  }}
                />
              ))}
            </div>
          </div>
        </>
      )}
    </div>
  );
};
