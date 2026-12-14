import React, { useState } from 'react';
import { IS_PHONE, PHONE_MEMORY_WARNING } from '../device';
import { BarGrid, SelectionRegion, TrackState } from '../model/types';

export interface AnalyzeFormResult {
  runTempo: boolean;
  runChords: boolean;
  scope: 'whole' | 'region';
  sourceTrackIds: string[];
  keepUserEdits: boolean;
}

interface AnalyzeModalProps {
  tracks: readonly TrackState[];
  grid: BarGrid | null;
  hasChords: boolean;
  hasUserEditedChords: boolean;
  region: SelectionRegion | null;
  loopEnabled: boolean;
  onStart: (res: AnalyzeFormResult) => void;
  onClose: () => void;
}

export const AnalyzeModal: React.FC<AnalyzeModalProps> = ({
  tracks,
  grid,
  hasChords,
  hasUserEditedChords,
  region,
  loopEnabled,
  onStart,
  onClose,
}) => {
  const pitchedStems = tracks.filter(
    (t) => t.role !== 'original' && t.role !== 'drums' && t.role !== 'vocals'
  );
  const original = tracks.find((t) => t.role === 'original') ?? tracks[0];

  const tempoDone = grid !== null;
  const chordsDone = hasChords;

  const canRegionScope = Boolean(region && grid);
  const [scope, setScope] = useState<'whole' | 'region'>(
    canRegionScope && loopEnabled ? 'region' : 'whole'
  );
  const [runTempo, setRunTempo] = useState(!tempoDone && scope === 'whole');
  const [runChords, setRunChords] = useState(!chordsDone || tempoDone);
  const [keepUserEdits, setKeepUserEdits] = useState(hasUserEditedChords);

  const defaultSources =
    pitchedStems.length > 0 ? pitchedStems.map((t) => t.id) : original ? [original.id] : [];
  const [selectedSources, setSelectedSources] = useState<string[]>(defaultSources);

  const toggleSource = (id: string) => {
    if (original && id === original.id) {
      setSelectedSources([original.id]);
      return;
    }
    const withoutOrig = selectedSources.filter((s) => s !== original?.id);
    if (withoutOrig.includes(id)) {
      const next = withoutOrig.filter((s) => s !== id);
      setSelectedSources(next.length > 0 ? next : original ? [original.id] : []);
    } else {
      setSelectedSources([...withoutOrig, id]);
    }
  };

  const effectiveRunTempo = scope === 'whole' && runTempo;

  return (
    <div className="modal-backdrop" onClick={onClose}>
      <div className="modal-card" onClick={(e) => e.stopPropagation()}>
        <h3>Analyze</h3>

        {IS_PHONE && <div className="split-cpu-warning">{PHONE_MEMORY_WARNING}</div>}

        {canRegionScope && (
          <div className="form-row">
            <span>Scope</span>
            <select
              className="select-input"
              value={scope}
              onChange={(e) => {
                const v = e.target.value as 'whole' | 'region';
                setScope(v);
                if (v === 'region') setRunTempo(false);
              }}
            >
              <option value="whole">Whole Recording</option>
              <option value="region">Selected Region (Chords only)</option>
            </select>
          </div>
        )}

        <div className="form-row" style={{ opacity: scope === 'region' ? 0.45 : 1 }}>
          <label
            style={{
              display: 'flex',
              alignItems: 'center',
              gap: 8,
              cursor: scope === 'region' ? 'default' : 'pointer',
            }}
          >
            <input
              type="checkbox"
              checked={effectiveRunTempo}
              disabled={scope === 'region'}
              onChange={(e) => setRunTempo(e.target.checked)}
            />
            <strong>Tempo & Bar Grid</strong>
          </label>
          <span className={`badge ${tempoDone ? 'badge-green' : ''}`}>
            {tempoDone ? 'Done' : 'Not done'}
          </span>
        </div>

        <div className="form-row">
          <label style={{ display: 'flex', alignItems: 'center', gap: 8, cursor: 'pointer' }}>
            <input
              type="checkbox"
              checked={runChords}
              onChange={(e) => setRunChords(e.target.checked)}
            />
            <strong>Chords & Key</strong>
          </label>
          <span className={`badge ${chordsDone ? 'badge-green' : ''}`}>
            {chordsDone ? (hasUserEditedChords ? 'Done, with edits' : 'Done') : 'Not done'}
          </span>
        </div>

        {runChords && hasUserEditedChords && (
          <label
            style={{
              display: 'flex',
              alignItems: 'center',
              gap: 8,
              paddingLeft: 22,
              fontSize: 12,
              color: 'var(--text-1)',
              cursor: 'pointer',
            }}
          >
            <input
              type="checkbox"
              checked={keepUserEdits}
              onChange={(e) => setKeepUserEdits(e.target.checked)}
            />
            Keep my edited chords
          </label>
        )}

        {runChords && pitchedStems.length > 0 && (
          <div className="form-col" style={{ paddingLeft: 22 }}>
            <span style={{ fontSize: 11, color: 'var(--text-1)' }}>Source</span>
            <div style={{ display: 'flex', flexWrap: 'wrap', gap: 6 }}>
              {tracks
                .filter((t) => t.role !== 'drums')
                .map((t) => {
                  const active = selectedSources.includes(t.id);
                  return (
                    <button
                      key={t.id}
                      type="button"
                      className={`btn ${active ? 'btn-active' : ''}`}
                      style={{ padding: '3px 8px', fontSize: 12 }}
                      onClick={() => toggleSource(t.id)}
                    >
                      {t.name}
                    </button>
                  );
                })}
            </div>
          </div>
        )}

        <div className="modal-actions">
          <button className="btn" onClick={onClose}>
            Cancel
          </button>
          <button
            className="btn btn-primary"
            disabled={!effectiveRunTempo && !runChords}
            onClick={() => {
              onStart({
                runTempo: effectiveRunTempo,
                runChords,
                scope,
                sourceTrackIds: selectedSources,
                keepUserEdits,
              });
              onClose();
            }}
          >
            Analyze
          </button>
        </div>
      </div>
    </div>
  );
};
