import React, { useRef, useState } from 'react';
import { formatMeter } from '../model/gridEdit';
import { BarGrid } from '../model/types';

interface TempoPopoverProps {
  grid: BarGrid | null;
  anchorRect: DOMRect;
  onApplyTempo: (bpm: number, beatsPerBar: number) => void;
  onHalve: () => void;
  onDouble: () => void;
  onChangeMeter: (beatsPerBar: number) => void;
  onSetBarOneAtPlayhead: () => void;
  onClose: () => void;
}

const METERS = [
  { label: '4/4', beats: 4 },
  { label: '3/4', beats: 3 },
  { label: '6/8', beats: 6 },
  { label: '2/4', beats: 2 },
  { label: '5/4', beats: 5 },
];

export const TempoPopover: React.FC<TempoPopoverProps> = ({
  grid,
  anchorRect,
  onApplyTempo,
  onHalve,
  onDouble,
  onChangeMeter,
  onSetBarOneAtPlayhead,
  onClose,
}) => {
  const initialBpm = grid ? Math.round(grid.bpm) : 120;
  const [bpmText, setBpmText] = useState(String(initialBpm));
  const [meter, setMeter] = useState(grid?.beatsPerBar ?? 4);
  const tapsRef = useRef<number[]>([]);

  const left = Math.max(12, Math.min(window.innerWidth - 290, anchorRect.left + anchorRect.width / 2 - 140));
  const top = anchorRect.bottom + 8;

  const handleTap = () => {
    const now = performance.now();
    const prev = tapsRef.current;
    if (prev.length > 0 && now - prev[prev.length - 1] > 2200) {
      tapsRef.current = [now];
      return;
    }
    const next = [...prev, now].slice(-8);
    tapsRef.current = next;
    if (next.length >= 2) {
      let sum = 0;
      for (let i = 1; i < next.length; i++) sum += next[i] - next[i - 1];
      const avgMs = sum / (next.length - 1);
      const bpm = Math.round(Math.max(30, Math.min(300, 60000 / avgMs)));
      setBpmText(String(bpm));
    }
  };

  const commit = () => {
    const val = Number(bpmText);
    if (!Number.isFinite(val) || val < 30 || val > 300) return;
    // If BPM is unchanged on an existing Beat This! grid, preserve beat timestamps and only change meter
    if (grid && Math.round(val) === Math.round(grid.bpm)) {
      if (meter !== grid.beatsPerBar) {
        onChangeMeter(meter);
      }
    } else {
      onApplyTempo(val, meter);
    }
    onClose();
  };

  const halvedBpm = grid ? Math.max(30, Math.min(300, Math.round(grid.bpm / 2))) : 60;
  const doubledBpm = grid ? Math.max(30, Math.min(300, Math.round(grid.bpm * 2))) : 240;

  return (
    <>
      <div className="popover-backdrop" onClick={onClose} />
      <div className="popover-card" style={{ top, left, width: 280 }}>
        <div className="form-row">
          <strong>Tempo & Meter</strong>
          {grid && (
            <span className="badge">
              {Math.round(grid.bpm)} BPM · {formatMeter(grid.beatsPerBar)}
            </span>
          )}
        </div>

        <div className="form-row">
          <span style={{ color: 'var(--text-1)', fontSize: 12 }}>BPM</span>
          <div style={{ display: 'flex', alignItems: 'center', gap: 4 }}>
            <input
              type="number"
              className="text-input"
              min={30}
              max={300}
              step={1}
              value={bpmText}
              style={{ width: 76, textAlign: 'right', fontVariantNumeric: 'tabular-nums' }}
              onChange={(e) => setBpmText(e.target.value)}
              onKeyDown={(e) => {
                if (e.key === 'Enter') commit();
                if (e.key === 'Escape') onClose();
              }}
            />
            <button className="btn" style={{ padding: '4px 8px' }} onClick={handleTap} title="Tap repeatedly to set tempo">
              Tap
            </button>
          </div>
        </div>

        {grid && (
          <>
            <div className="form-row">
              <span style={{ color: 'var(--text-1)', fontSize: 12 }}>Adjust Grid</span>
              <div style={{ display: 'flex', gap: 6 }}>
                <button
                  className="btn"
                  style={{ padding: '3px 9px', fontSize: 12 }}
                  onClick={() => {
                    onHalve();
                    onClose();
                  }}
                >
                  ÷2 ({halvedBpm})
                </button>
                <button
                  className="btn"
                  style={{ padding: '3px 9px', fontSize: 12 }}
                  onClick={() => {
                    onDouble();
                    onClose();
                  }}
                >
                  ×2 ({doubledBpm})
                </button>
              </div>
            </div>
            <div className="form-row">
              <span style={{ color: 'var(--text-1)', fontSize: 12 }}>Downbeat</span>
              <button
                className="btn"
                style={{ padding: '3px 9px', fontSize: 12 }}
                onClick={() => {
                  onSetBarOneAtPlayhead();
                  onClose();
                }}
              >
                Set Bar 1 at Playhead
              </button>
            </div>
          </>
        )}

        <div className="form-col" style={{ gap: 6 }}>
          <span style={{ color: 'var(--text-1)', fontSize: 12 }}>Time Signature</span>
          <div style={{ display: 'flex', gap: 4 }}>
            {METERS.map((m) => (
              <button
                key={m.label}
                className={`btn ${meter === m.beats ? 'btn-active' : ''}`}
                style={{ flex: 1, justifyContent: 'center', padding: '4px 0', fontSize: 12 }}
                onClick={() => setMeter(m.beats)}
              >
                {m.label}
              </button>
            ))}
          </div>
        </div>

        <div className="modal-actions">
          <button className="btn" onClick={onClose}>
            Cancel
          </button>
          <button className="btn btn-primary" onClick={commit}>
            Apply
          </button>
        </div>
      </div>
    </>
  );
};
