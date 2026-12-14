import React, { useEffect, useRef, useState } from 'react';
import { pressHandlers, trackDrag } from './pointerInput';
import {
  Gauge,
  Maximize2,
  Music2,
  Pause,
  Play,
  Repeat,
  SkipBack,
  Volume2,
  VolumeX,
  ZoomIn,
  ZoomOut,
} from 'lucide-react';
import { SelectionRegion } from '../model/types';

/** Classic pyramid metronome icon matching Lucide's 24x24, 2px-stroke style. */
const MetronomeIcon: React.FC<{ size?: number }> = ({ size = 14 }) => (
  <svg
    width={size}
    height={size}
    viewBox="0 0 24 24"
    fill="none"
    stroke="currentColor"
    strokeWidth={2}
    strokeLinecap="round"
    strokeLinejoin="round"
    aria-hidden="true"
  >
    <path d="M5 20L9.2 4.5A2 2 0 0 1 11.13 3h1.74a2 2 0 0 1 1.93 1.5L19 20a1 1 0 0 1-.96 1.25H5.96A1 1 0 0 1 5 20Z" />
    <path d="M6.5 16.5h11" />
    <path d="M12 16.5L17.5 6" />
    <circle cx="15.5" cy="9.8" r="1.2" fill="currentColor" stroke="none" />
  </svg>
);

interface BottomTransportBarProps {
  hasAudio: boolean;
  isPlaying: boolean;
  playhead: number;
  duration: number;
  region: SelectionRegion | null;
  loopEnabled: boolean;
  hasGrid: boolean;
  metronomeEnabled: boolean;
  masterVolume: number;
  masterMuted: boolean;
  rate: number;
  semitones: number;
  cents: number;
  pxPerSec: number;
  onMasterVolumeChange: (vol: number) => void;
  onToggleMasterMute: () => void;
  onRateChange: (rate: number) => void;
  onSemitonesChange: (st: number) => void;
  onCentsChange: (cents: number) => void;
  onHome: () => void;
  onTogglePlay: () => void;
  onToggleLoop: () => void;
  onToggleMetronome: () => void;
  onSeek: (time: number) => void;
  onZoomChange: (pxPerSec: number) => void;
  onZoomFit: () => void;
}

function fmtMMSS(sec: number): string {
  const s = Math.max(0, Math.floor(sec));
  const m = Math.floor(s / 60);
  const r = s % 60;
  return `${m}:${String(r).padStart(2, '0')}`;
}

const SPEED_PRESETS = [0.5, 0.75, 0.85, 1.0, 1.25];

export const BottomTransportBar: React.FC<BottomTransportBarProps> = ({
  hasAudio,
  isPlaying,
  playhead,
  duration,
  region,
  loopEnabled,
  hasGrid,
  metronomeEnabled,
  masterVolume,
  masterMuted,
  rate,
  semitones,
  cents,
  pxPerSec,
  onMasterVolumeChange,
  onToggleMasterMute,
  onRateChange,
  onSemitonesChange,
  onCentsChange,
  onHome,
  onTogglePlay,
  onToggleLoop,
  onToggleMetronome,
  onSeek,
  onZoomChange,
  onZoomFit,
}) => {
  const [openPopover, setOpenPopover] = useState<'speed' | 'pitch' | null>(null);
  const [popoverRect, setPopoverRect] = useState<DOMRect | null>(null);
  const scrubberRef = useRef<HTMLDivElement | null>(null);

  useEffect(() => {
    if (!openPopover) return;
    const onEsc = (e: KeyboardEvent) => {
      if (e.key === 'Escape') {
        e.stopPropagation();
        setOpenPopover(null);
      }
    };
    window.addEventListener('keydown', onEsc, true);
    return () => window.removeEventListener('keydown', onEsc, true);
  }, [openPopover]);

  const speedModified = Math.abs(rate - 1.0) > 0.005;
  const pitchModified = semitones !== 0 || cents !== 0;

  const pitchLabel = (() => {
    if (!pitchModified) return '0 st';
    const stPart = semitones !== 0 ? `${semitones > 0 ? '+' : ''}${semitones} st` : '';
    const cPart = cents !== 0 ? `${cents > 0 ? '+' : ''}${cents}c` : '';
    return [stPart, cPart].filter(Boolean).join(' ');
  })();

  const togglePopover = (kind: 'speed' | 'pitch', rect: DOMRect) => {
    if (openPopover === kind) {
      setOpenPopover(null);
    } else {
      setPopoverRect(rect);
      setOpenPopover(kind);
    }
  };

  const handleScrubMouseDown = (e: React.MouseEvent) => {
    if (!hasAudio || duration <= 0 || !scrubberRef.current) return;
    const seekFromClientX = (clientX: number) => {
      const rect = scrubberRef.current!.getBoundingClientRect();
      const ratio = Math.max(0, Math.min(1, (clientX - rect.left) / Math.max(1, rect.width)));
      onSeek(ratio * duration);
    };
    seekFromClientX(e.clientX);
    trackDrag(e, (ev) => seekFromClientX(ev.clientX));
  };

  const pct = duration > 0 ? Math.max(0, Math.min(100, (playhead / duration) * 100)) : 0;
  const regLeftPct = region && duration > 0 ? (region.start / duration) * 100 : 0;
  const regWidthPct = region && duration > 0 ? ((region.end - region.start) / duration) * 100 : 0;

  return (
    <div className="transport-bar">
      {/* Left: Listening controls (Master Volume, Speed popover, Pitch popover) */}
      <div className="transport-left">
        <div className="master-vol-group">
          <button
            className="transport-ghost-btn"
            disabled={!hasAudio}
            onClick={onToggleMasterMute}
            title={masterMuted ? 'Unmute' : 'Mute'}
          >
            {masterMuted || masterVolume === 0 ? <VolumeX size={16} /> : <Volume2 size={16} />}
          </button>
          <input
            type="range"
            className="thin-slider"
            min={0}
            max={1.25}
            step={0.01}
            value={masterMuted ? 0 : masterVolume}
            disabled={!hasAudio}
            style={{
              width: 78,
              background: `linear-gradient(to right, rgba(229, 231, 235, 0.72) 0%, rgba(229, 231, 235, 0.72) ${Math.round(((masterMuted ? 0 : masterVolume) / 1.25) * 100)}%, rgba(255,255,255,0.14) ${Math.round(((masterMuted ? 0 : masterVolume) / 1.25) * 100)}%)`,
            }}
            title={`Master Volume: ${Math.round((masterMuted ? 0 : masterVolume) * 100)}% (double-click to reset)`}
            onChange={(e) => onMasterVolumeChange(Number(e.target.value))}
            onDoubleClick={() => onMasterVolumeChange(1.0)}
          />
        </div>

        <button
          className={`listening-pill ${speedModified ? 'lit' : ''}`}
          disabled={!hasAudio}
          title="Playback speed (pitch-preserving)"
          onClick={(e) => togglePopover('speed', e.currentTarget.getBoundingClientRect())}
        >
          <Gauge size={13} />
          <span>{Math.round(rate * 100)}%</span>
        </button>

        <button
          className={`listening-pill ${pitchModified ? 'lit' : ''}`}
          disabled={!hasAudio}
          title="Fine pitch shift (semitones & cents)"
          onClick={(e) => togglePopover('pitch', e.currentTarget.getBoundingClientRect())}
        >
          <Music2 size={13} />
          <span>{pitchLabel}</span>
        </button>
      </div>

      {/* Center: Hero playback buttons stacked above full-recording scrubber */}
      <div className="transport-center">
        <div className="hero-controls">
          <button
            className="transport-ghost-btn"
            disabled={!hasAudio}
            onClick={onHome}
            title="Go to start (Home)"
          >
            <SkipBack size={15} />
          </button>

          <button
            className={`hero-play-btn ${isPlaying ? 'playing' : ''}`}
            disabled={!hasAudio}
            onClick={onTogglePlay}
            title="Play / Pause (Space)"
          >
            {isPlaying ? <Pause size={15} /> : <Play size={15} style={{ marginLeft: 2 }} />}
          </button>

          <button
            className={`transport-loop-btn ${loopEnabled ? 'lit' : ''}`}
            disabled={!hasAudio || !region}
            onClick={onToggleLoop}
            title={region ? 'Toggle loop (L)' : 'Drag on timeline to select a region to loop'}
          >
            <Repeat size={14} />
          </button>

          <button
            className={`transport-metro-btn ${metronomeEnabled ? 'lit' : ''}`}
            disabled={!hasAudio || !hasGrid}
            onClick={onToggleMetronome}
            title={hasGrid ? 'Toggle Metronome' : 'Detect or set a tempo grid to enable Metronome'}
          >
            <MetronomeIcon size={14} />
          </button>
        </div>

        <div className="scrubber-row">
          <span className="scrubber-time">{fmtMMSS(playhead)}</span>
          <div className="scrubber-track" ref={scrubberRef} {...pressHandlers(handleScrubMouseDown)}>
            {region && regWidthPct > 0 && (
              <div
                className={`scrubber-region ${loopEnabled ? 'looping' : ''}`}
                style={{ left: `${regLeftPct}%`, width: `${regWidthPct}%` }}
              />
            )}
            <div className="scrubber-fill" style={{ width: `${pct}%` }} />
            <div className="scrubber-thumb" style={{ left: `${pct}%` }} />
          </div>
          <span className="scrubber-time">{fmtMMSS(duration)}</span>
        </div>
      </div>

      {/* Right: Horizontal Zoom */}
      <div className="transport-right">
        <button
          className="transport-ghost-btn"
          disabled={!hasAudio}
          onClick={() => onZoomChange(Math.max(8, pxPerSec / 1.35))}
          title="Zoom Out"
        >
          <ZoomOut size={14} />
        </button>
        <input
          type="range"
          className="thin-slider"
          min={8}
          max={200}
          step={1}
          value={Math.round(pxPerSec)}
          disabled={!hasAudio}
          style={{ width: 84 }}
          title="Timeline Zoom"
          onChange={(e) => onZoomChange(Number(e.target.value))}
        />
        <button
          className="transport-ghost-btn"
          disabled={!hasAudio}
          onClick={() => onZoomChange(Math.min(200, pxPerSec * 1.35))}
          title="Zoom In"
        >
          <ZoomIn size={14} />
        </button>
        <button
          className="transport-ghost-btn"
          disabled={!hasAudio}
          onClick={onZoomFit}
          title="Fit Recording to Window"
        >
          <Maximize2 size={13} />
        </button>
      </div>

      {/* Upward Speed Popover */}
      {openPopover === 'speed' && popoverRect && (
        <>
          <div className="popover-backdrop" onClick={() => setOpenPopover(null)} />
          <div
            className="popover-card"
            style={{
              bottom: window.innerHeight - popoverRect.top + 10,
              left: Math.max(12, popoverRect.left - 40),
              width: 248,
            }}
          >
            <div className="form-row">
              <strong>Playback Speed</strong>
              <span style={{ fontVariantNumeric: 'tabular-nums', fontWeight: 600 }}>
                {Math.round(rate * 100)}%
              </span>
            </div>
            <input
              type="range"
              min={0.25}
              max={1.5}
              step={0.05}
              value={rate}
              onChange={(e) => onRateChange(Number(e.target.value))}
            />
            <div style={{ display: 'flex', gap: 4 }}>
              {SPEED_PRESETS.map((p) => (
                <button
                  key={p}
                  className={`btn ${Math.abs(rate - p) < 0.01 ? 'btn-active' : ''}`}
                  style={{ flex: 1, justifyContent: 'center', padding: '3px 0', fontSize: 11 }}
                  onClick={() => onRateChange(p)}
                >
                  {Math.round(p * 100)}%
                </button>
              ))}
            </div>
            <div className="modal-actions">
              <button className="btn" onClick={() => onRateChange(1.0)}>
                Reset
              </button>
              <button className="btn btn-primary" onClick={() => setOpenPopover(null)}>
                Done
              </button>
            </div>
          </div>
        </>
      )}

      {/* Upward Pitch Popover */}
      {openPopover === 'pitch' && popoverRect && (
        <>
          <div className="popover-backdrop" onClick={() => setOpenPopover(null)} />
          <div
            className="popover-card"
            style={{
              bottom: window.innerHeight - popoverRect.top + 10,
              left: Math.max(12, popoverRect.left - 40),
              width: 260,
            }}
          >
            <div className="form-row">
              <strong>Pitch Shift</strong>
              <span style={{ fontVariantNumeric: 'tabular-nums', fontWeight: 600 }}>
                {pitchLabel}
              </span>
            </div>

            <div className="form-col" style={{ gap: 4 }}>
              <div className="form-row" style={{ fontSize: 11, color: 'var(--text-1)' }}>
                <span>Semitones</span>
                <span>{semitones > 0 ? `+${semitones}` : semitones} st</span>
              </div>
              <input
                type="range"
                min={-12}
                max={12}
                step={1}
                value={semitones}
                onChange={(e) => onSemitonesChange(Number(e.target.value))}
              />
            </div>

            <div className="form-col" style={{ gap: 4 }}>
              <div className="form-row" style={{ fontSize: 11, color: 'var(--text-1)' }}>
                <span>Fine Tune (Cents)</span>
                <span>{cents > 0 ? `+${cents}` : cents} c</span>
              </div>
              <input
                type="range"
                min={-50}
                max={50}
                step={5}
                value={cents}
                onChange={(e) => onCentsChange(Number(e.target.value))}
              />
            </div>

            <div className="modal-actions">
              <button
                className="btn"
                onClick={() => {
                  onSemitonesChange(0);
                  onCentsChange(0);
                }}
              >
                Reset
              </button>
              <button className="btn btn-primary" onClick={() => setOpenPopover(null)}>
                Done
              </button>
            </div>
          </div>
        </>
      )}
    </div>
  );
};
