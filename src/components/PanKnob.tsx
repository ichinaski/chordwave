import React from 'react';
import { pressHandlers, trackDrag } from './pointerInput';

interface PanKnobProps {
  value: number; // -1..+1
  onChange: (value: number) => void;
}

function polarToCartesian(cx: number, cy: number, r: number, angleDeg: number) {
  const rad = ((angleDeg - 90) * Math.PI) / 180;
  return { x: cx + r * Math.cos(rad), y: cy + r * Math.sin(rad) };
}

function describeArc(cx: number, cy: number, r: number, startAngle: number, endAngle: number) {
  const start = polarToCartesian(cx, cy, r, endAngle);
  const end = polarToCartesian(cx, cy, r, startAngle);
  const largeArc = Math.abs(endAngle - startAngle) > 180 ? 1 : 0;
  const sweep = endAngle >= startAngle ? 0 : 1;
  return `M ${start.x} ${start.y} A ${r} ${r} 0 ${largeArc} ${sweep} ${end.x} ${end.y}`;
}

export const PanKnob: React.FC<PanKnobProps> = ({ value, onChange }) => {
  const angle = value * 135; // -135° (L) to +135° (R), 0° = 12 o'clock
  const needle = polarToCartesian(12, 12, 6.5, angle);

  const label =
    Math.abs(value) < 0.03
      ? 'Pan: Center (double-click to reset)'
      : value < 0
        ? `Pan: L${Math.round(-value * 100)} (double-click to reset)`
        : `Pan: R${Math.round(value * 100)} (double-click to reset)`;

  const handleMouseDown = (e: React.MouseEvent) => {
    e.preventDefault();
    e.stopPropagation();
    const startY = e.clientY;
    const startX = e.clientX;
    const startVal = value;

    const onMove = (ev: MouseEvent) => {
      const delta = (startY - ev.clientY + (ev.clientX - startX)) / 90;
      let next = Math.max(-1, Math.min(1, startVal + delta));
      if (Math.abs(next) < 0.04) next = 0; // gentle center detent
      onChange(Math.round(next * 100) / 100);
    };

    trackDrag(e, onMove);
  };

  const hasPan = Math.abs(value) >= 0.03;

  return (
    <div
      className="pan-knob"
      title={label}
      {...pressHandlers(handleMouseDown)}
      onDoubleClick={(e) => {
        e.stopPropagation();
        onChange(0);
      }}
      role="slider"
      aria-label="Pan"
      aria-valuemin={-1}
      aria-valuemax={1}
      aria-valuenow={value}
    >
      <svg width="24" height="24" viewBox="0 0 24 24">
        {/* Background track arc */}
        <path
          d={describeArc(12, 12, 9.5, -135, 135)}
          fill="none"
          stroke="rgba(255,255,255,0.14)"
          strokeWidth="2"
          strokeLinecap="round"
        />
        {/* Active bipolar arc from center */}
        {hasPan && (
          <path
            d={describeArc(12, 12, 9.5, Math.min(0, angle), Math.max(0, angle))}
            fill="none"
            stroke="#60a5fa"
            strokeWidth="2.2"
            strokeLinecap="round"
          />
        )}
        {/* Knob body */}
        <circle cx="12" cy="12" r="7" fill="#262a33" stroke="rgba(255,255,255,0.22)" strokeWidth="1" />
        {/* Indicator needle */}
        <line
          x1="12"
          y1="12"
          x2={needle.x}
          y2={needle.y}
          stroke={hasPan ? '#93c5fd' : '#d1d5db'}
          strokeWidth="1.6"
          strokeLinecap="round"
        />
      </svg>
    </div>
  );
};
