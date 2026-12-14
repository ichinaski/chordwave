import React, { useEffect, useRef, useState } from 'react';
import { pressHandlers, trackDrag } from './pointerInput';
import { defaultEQSettings, EQSettings } from '../model/types';

interface EQPopoverProps {
  trackName: string;
  eq: EQSettings;
  anchorRect: DOMRect;
  onChange: (next: EQSettings) => void;
  onClose: () => void;
}

type HandleKind = 'lowCut' | 'highCut' | 'focus';

const PLOT_W = 400;
const PLOT_H = 132;
const F_MIN = 30;
const F_MAX = 20_000;
const DB_RANGE = 12;
const OFF_ZONE = 0.03;
const CUT_LIMIT = 0.05;
const AXIS_LABELS = [50, 100, 200, 500, 1000, 2000, 5000, 10000, 20000];

const LOG_MIN = Math.log(F_MIN);
const LOG_MAX = Math.log(F_MAX);

function hzToPos(hz: number): number {
  const clamped = Math.max(F_MIN, Math.min(F_MAX, hz));
  return (Math.log(clamped) - LOG_MIN) / (LOG_MAX - LOG_MIN);
}

function posToHz(pos: number): number {
  const clamped = Math.max(0, Math.min(1, pos));
  return Math.exp(LOG_MIN + clamped * (LOG_MAX - LOG_MIN));
}

function formatHz(hz: number): string {
  if (hz >= 1000) {
    const k = hz / 1000;
    return k >= 10 ? `${Math.round(k)} kHz` : `${k.toFixed(1).replace(/\.0$/, '')} kHz`;
  }
  return `${Math.round(hz)} Hz`;
}

function dbToY(db: number): number {
  const clamped = Math.max(-DB_RANGE, Math.min(DB_RANGE, db));
  return (0.5 - clamped / (2 * DB_RANGE)) * PLOT_H;
}

/** Visual frequency response curve (in dB) for the 3-band track EQ. */
function responseDb(eq: EQSettings, hz: number): number {
  let db = 0;
  if (eq.lowCutHz !== null) {
    db -= 10 * Math.log10(1 + Math.pow(eq.lowCutHz / hz, 4));
  }
  if (eq.highCutHz !== null) {
    db -= 10 * Math.log10(1 + Math.pow(hz / eq.highCutHz, 4));
  }
  if (eq.focus !== null) {
    const octaves = Math.log2(hz / eq.focus.frequency) / 0.5;
    db += eq.focus.gainDb * Math.exp(-0.5 * octaves * octaves);
  }
  return db;
}

export const EQPopover: React.FC<EQPopoverProps> = ({
  trackName,
  eq,
  anchorRect,
  onChange,
  onClose,
}) => {
  const [active, setActive] = useState<HandleKind>('focus');
  const svgRef = useRef<SVGSVGElement | null>(null);
  const eqRef = useRef(eq);
  eqRef.current = eq;
  const onChangeRef = useRef(onChange);
  onChangeRef.current = onChange;
  const cleanupDragRef = useRef<(() => void) | null>(null);

  useEffect(() => {
    return () => {
      cleanupDragRef.current?.();
    };
  }, []);

  const popW = PLOT_W + 32;
  const top = Math.min(window.innerHeight - 250, Math.max(54, anchorRect.top));
  const left = Math.min(window.innerWidth - popW - 12, Math.max(12, anchorRect.right + 10));

  const isFlat = eq.lowCutHz === null && eq.highCutHz === null && eq.focus === null;

  const startDrag = (kind: HandleKind, e: React.MouseEvent) => {
    e.preventDefault();
    e.stopPropagation();
    cleanupDragRef.current?.();
    setActive(kind);

    const updateFromClient = (clientX: number, clientY: number) => {
      const svg = svgRef.current;
      if (!svg) return;
      const rect = svg.getBoundingClientRect();
      const posX = (clientX - rect.left) / PLOT_W;
      const localY = clientY - rect.top;
      const cur = eqRef.current;

      if (kind === 'lowCut') {
        const lowCutHz = posX <= OFF_ZONE ? null : posToHz(Math.max(posX, CUT_LIMIT));
        onChangeRef.current({ ...cur, enabled: true, lowCutHz });
      } else if (kind === 'highCut') {
        const highCutHz = posX >= 1 - OFF_ZONE ? null : posToHz(Math.min(posX, 1 - CUT_LIMIT));
        onChangeRef.current({ ...cur, enabled: true, highCutHz });
      } else {
        const freq = posToHz(Math.max(0, Math.min(1, posX)));
        const gainDb = Math.round(
          Math.max(-DB_RANGE, Math.min(DB_RANGE, (1 - (2 * localY) / PLOT_H) * DB_RANGE))
        );
        onChangeRef.current({
          ...cur,
          enabled: true,
          focus: { frequency: freq, gainDb, q: 1.4 },
        });
      }
    };

    updateFromClient(e.clientX, e.clientY);

    const onMove = (ev: MouseEvent) => updateFromClient(ev.clientX, ev.clientY);
    const cleanup = () => {
      stopTracking();
      if (cleanupDragRef.current === cleanup) cleanupDragRef.current = null;
    };
    const onUp = (ev: MouseEvent) => {
      cleanup();
      if (kind === 'focus') {
        const svg = svgRef.current;
        if (svg) {
          const rect = svg.getBoundingClientRect();
          const localY = ev.clientY - rect.top;
          const gainDb = Math.round(
            Math.max(-DB_RANGE, Math.min(DB_RANGE, (1 - (2 * localY) / PLOT_H) * DB_RANGE))
          );
          if (Math.abs(gainDb) < 0.5) {
            onChangeRef.current({ ...eqRef.current, focus: null });
          }
        }
      }
    };

    const stopTracking = trackDrag(e, onMove, (ev) => onUp(ev));
    cleanupDragRef.current = cleanup;
  };

  // Build SVG response path
  const steps = 160;
  const pts: string[] = [];
  for (let i = 0; i <= steps; i++) {
    const p = i / steps;
    const x = p * PLOT_W;
    const y = dbToY(responseDb(eq, posToHz(p)));
    pts.push(`${i === 0 ? 'M' : 'L'} ${x.toFixed(1)} ${y.toFixed(1)}`);
  }
  const curvePath = pts.join(' ');
  const fillPath = `${curvePath} L ${PLOT_W} ${PLOT_H / 2} L 0 ${PLOT_H / 2} Z`;

  const lowX = hzToPos(eq.lowCutHz ?? F_MIN) * PLOT_W;
  const lowY = dbToY(-3);
  const highX = hzToPos(eq.highCutHz ?? F_MAX) * PLOT_W;
  const highY = dbToY(-3);
  const focusX = hzToPos(eq.focus?.frequency ?? 180) * PLOT_W;
  const focusY = dbToY(eq.focus?.gainDb ?? 0);

  const readout = (() => {
    if (active === 'lowCut') {
      return eq.lowCutHz !== null ? `Low cut  ${formatHz(eq.lowCutHz)}` : 'Low cut  off';
    }
    if (active === 'highCut') {
      return eq.highCutHz !== null ? `High cut  ${formatHz(eq.highCutHz)}` : 'High cut  off';
    }
    if (eq.focus !== null) {
      const sign = eq.focus.gainDb >= 0 ? '+' : '';
      return `Focus  ${formatHz(eq.focus.frequency)}  ${sign}${Math.round(eq.focus.gainDb)} dB`;
    }
    return 'Focus  drag dot to boost or cut';
  })();

  const curveOpacity = eq.enabled ? 1 : 0.32;

  return (
    <>
      <div className="popover-backdrop" onClick={onClose} />
      <div className="popover-card" style={{ top, left, width: popW, padding: 14 }}>
        <div className="form-row">
          <strong>EQ: {trackName}</strong>
          <label style={{ display: 'flex', alignItems: 'center', gap: 6, fontSize: 12, cursor: 'pointer' }}>
            <input
              type="checkbox"
              checked={eq.enabled}
              onChange={(e) => onChange({ ...eq, enabled: e.target.checked })}
            />
            On
          </label>
        </div>

        <svg
          ref={svgRef}
          width={PLOT_W}
          height={PLOT_H + 20}
          viewBox={`0 0 ${PLOT_W} ${PLOT_H + 20}`}
          style={{ overflow: 'visible', display: 'block' }}
        >
          {/* Plot background */}
          <rect
            x={0}
            y={0}
            width={PLOT_W}
            height={PLOT_H}
            rx={6}
            fill="rgba(255,255,255,0.035)"
            stroke="rgba(255,255,255,0.08)"
          />

          {/* Vertical log-Hz grid lines & labels */}
          {AXIS_LABELS.map((hz) => {
            const x = hzToPos(hz) * PLOT_W;
            const lbl = hz >= 1000 ? `${hz / 1000}k` : String(hz);
            return (
              <g key={hz}>
                <line x1={x} y1={0} x2={x} y2={PLOT_H} stroke="rgba(255,255,255,0.08)" strokeWidth={0.75} />
                <text
                  x={Math.min(x, PLOT_W - 10)}
                  y={PLOT_H + 14}
                  textAnchor="middle"
                  fill="#7c8494"
                  fontSize="10"
                >
                  {lbl}
                </text>
              </g>
            );
          })}

          {/* 0 dB midline */}
          <line x1={0} y1={PLOT_H / 2} x2={PLOT_W} y2={PLOT_H / 2} stroke="rgba(255,255,255,0.28)" strokeWidth={0.75} />

          {/* Frequency response fill & stroke */}
          <path d={fillPath} fill={`rgba(59, 130, 246, ${(0.18 * curveOpacity).toFixed(2)})`} />
          <path
            d={curvePath}
            fill="none"
            stroke={`rgba(96, 165, 250, ${curveOpacity})`}
            strokeWidth={1.75}
          />

          {/* Low Cut handle */}
          <g
            className="eq-handle"
            style={{ cursor: 'ew-resize' }}
            {...pressHandlers<SVGGElement>((e) => startDrag('lowCut', e))}
          >
            <text x={Math.max(20, lowX)} y={lowY - 11} textAnchor="middle" fill="#9ca3af" fontSize="9.5">
              Low cut
            </text>
            <circle cx={lowX} cy={lowY} r={11} fill="transparent" />
            <circle
              cx={lowX}
              cy={lowY}
              r={6}
              fill={eq.lowCutHz !== null ? '#3b82f6' : '#1b1d22'}
              stroke="#60a5fa"
              strokeWidth={1.75}
            />
          </g>

          {/* High Cut handle */}
          <g
            className="eq-handle"
            style={{ cursor: 'ew-resize' }}
            {...pressHandlers<SVGGElement>((e) => startDrag('highCut', e))}
          >
            <text x={Math.min(PLOT_W - 22, highX)} y={highY - 11} textAnchor="middle" fill="#9ca3af" fontSize="9.5">
              High cut
            </text>
            <circle cx={highX} cy={highY} r={11} fill="transparent" />
            <circle
              cx={highX}
              cy={highY}
              r={6}
              fill={eq.highCutHz !== null ? '#3b82f6' : '#1b1d22'}
              stroke="#60a5fa"
              strokeWidth={1.75}
            />
          </g>

          {/* Focus 2D handle */}
          <g
            className="eq-handle"
            style={{ cursor: 'move' }}
            {...pressHandlers<SVGGElement>((e) => startDrag('focus', e))}
          >
            <text x={focusX} y={focusY - 11} textAnchor="middle" fill="#9ca3af" fontSize="9.5">
              Focus
            </text>
            <circle cx={focusX} cy={focusY} r={12} fill="transparent" />
            <circle
              cx={focusX}
              cy={focusY}
              r={6.5}
              fill={eq.focus !== null ? '#3b82f6' : '#1b1d22'}
              stroke="#60a5fa"
              strokeWidth={1.75}
            />
          </g>
        </svg>

        <div className="form-row" style={{ marginTop: 2 }}>
          <span
            style={{
              fontSize: 11.5,
              color: 'var(--text-1)',
              fontVariantNumeric: 'tabular-nums',
            }}
          >
            {readout}
          </span>
          <div style={{ display: 'flex', gap: 6 }}>
            <button
              className="btn"
              disabled={isFlat}
              onClick={() => onChange(defaultEQSettings())}
            >
              Reset
            </button>
            <button className="btn btn-primary" onClick={onClose}>
              Done
            </button>
          </div>
        </div>
      </div>
    </>
  );
};
