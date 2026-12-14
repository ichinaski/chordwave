import React, { useCallback, useEffect, useState } from 'react';
import { Heart } from 'lucide-react';
import { IS_PHONE } from '../device';
import { DONATE_URL, GITHUB_URL, GitHubIcon } from './ProjectLinks';
import { CachedModelInfo, clearModelCache, listCachedModels } from '../ml/modelCache';
import {
  AppSettings,
  PlayheadFollowMode,
  SHEET_BARS_PER_LINE_CHOICES,
  SheetBarsPerLine,
} from '../model/settings';
import { BarSplits, ChangeRate, ChordVocabulary } from '../model/types';
import {
  clearAllLocalProjects,
  estimateStorageUsage,
  listRecentProjects,
} from '../storage/localLibrary';

interface SettingsModalProps {
  settings: AppSettings;
  onChange: (next: AppSettings) => void;
  onProjectsCleared?: () => void;
  onClose: () => void;
}

function fmtBytes(bytes: number): string {
  if (bytes <= 0) return '0 MB';
  if (bytes < 1024 * 1024) return `${Math.round(bytes / 1024)} KB`;
  return `${(bytes / (1024 * 1024)).toFixed(1)} MB`;
}

export const SettingsModal: React.FC<SettingsModalProps> = ({
  settings,
  onChange,
  onProjectsCleared,
  onClose,
}) => {
  const [cachedModels, setCachedModels] = useState<CachedModelInfo[]>([]);
  const [projectCount, setProjectCount] = useState(0);
  const [storageUsage, setStorageUsage] = useState<{ usageBytes: number; quotaBytes: number } | null>(
    null
  );
  const [clearing, setClearing] = useState(false);

  const refreshStorage = useCallback(async () => {
    const [models, recents, est] = await Promise.all([
      listCachedModels(),
      listRecentProjects(),
      estimateStorageUsage(),
    ]);
    setCachedModels(models);
    setProjectCount(recents.length);
    setStorageUsage(est);
  }, []);

  useEffect(() => {
    void refreshStorage();
  }, [refreshStorage]);

  const modelTotalBytes = cachedModels.reduce((acc, m) => acc + m.bytes, 0);

  return (
    <div className="modal-backdrop" onClick={onClose}>
      <div className="modal-card" onClick={(e) => e.stopPropagation()}>
        <h3>Settings</h3>

        <div className="form-col" style={{ gap: 10 }}>
          <label style={{ display: 'flex', alignItems: 'flex-start', gap: 10, cursor: 'pointer' }}>
            <input
              type="checkbox"
              checked={settings.autoAnalyzeBeats && !IS_PHONE}
              disabled={IS_PHONE}
              onChange={(e) => onChange({ ...settings, autoAnalyzeBeats: e.target.checked })}
              style={{ marginTop: 2 }}
            />
            <div className="form-col" style={{ gap: 2 }}>
              <strong>Auto-detect tempo & bar grid on import</strong>
              <span style={{ fontSize: 11, color: 'var(--text-1)' }}>
                {IS_PHONE
                  ? 'Off on phones, which give a web page less memory than tempo detection needs. Use Analyze to run it yourself.'
                  : 'Automatically detects tempo and bar lines in the background when you import a recording.'}
              </span>
            </div>
          </label>

          <div className="form-row">
            <span style={{ color: 'var(--text-1)' }}>Follow Playhead</span>
            <select
              className="select-input"
              value={settings.playheadFollow}
              onChange={(e) =>
                onChange({ ...settings, playheadFollow: e.target.value as PlayheadFollowMode })
              }
            >
              <option value="page">Page (jump near right edge)</option>
              <option value="continuous">Continuous (keep centered)</option>
              <option value="off">Off</option>
            </select>
          </div>
        </div>

        <div className="form-col" style={{ gap: 8, paddingTop: 10, borderTop: '1px solid var(--border)' }}>
          <strong style={{ fontSize: 12, color: 'var(--text-1)', textTransform: 'uppercase', letterSpacing: '0.04em' }}>
            Default Chord Detection
          </strong>
          <div className="form-row">
            <span style={{ color: 'var(--text-1)' }}>Chord Types</span>
            <select
              className="select-input"
              value={settings.btcDefaults.vocabulary}
              onChange={(e) =>
                onChange({
                  ...settings,
                  btcDefaults: { ...settings.btcDefaults, vocabulary: e.target.value as ChordVocabulary },
                })
              }
            >
              <option value="basic">Basic (Triads)</option>
              <option value="sevenths">Sevenths (7, maj7, m7, m7b5)</option>
              <option value="extended">Extended (6, sus, aug, dim7…)</option>
            </select>
          </div>
          <div className="form-row">
            <span style={{ color: 'var(--text-1)' }}>Chords Can Change</span>
            <select
              className="select-input"
              value={settings.btcDefaults.barSplits}
              onChange={(e) =>
                onChange({
                  ...settings,
                  btcDefaults: { ...settings.btcDefaults, barSplits: e.target.value as BarSplits },
                })
              }
            >
              <option value="never">Bar Lines Only</option>
              <option value="halfBar">Half Bars</option>
              <option value="anyBeat">Any Beat</option>
            </select>
          </div>
          <div className="form-row">
            <span style={{ color: 'var(--text-1)' }}>Chord Changes</span>
            <select
              className="select-input"
              value={settings.btcDefaults.changeRate}
              onChange={(e) =>
                onChange({
                  ...settings,
                  btcDefaults: { ...settings.btcDefaults, changeRate: e.target.value as ChangeRate },
                })
              }
            >
              <option value="fewer">Fewer</option>
              <option value="normal">Normal</option>
              <option value="more">More</option>
            </select>
          </div>
        </div>

        <div className="form-col" style={{ gap: 8, paddingTop: 10, borderTop: '1px solid var(--border)' }}>
          <strong style={{ fontSize: 12, color: 'var(--text-1)', textTransform: 'uppercase', letterSpacing: '0.04em' }}>
            ChordSheet Export
          </strong>
          <label style={{ display: 'flex', alignItems: 'center', justifyContent: 'space-between', cursor: 'pointer' }}>
            <span style={{ color: 'var(--text-1)' }}>Use % for Repeated Bars</span>
            <input
              type="checkbox"
              checked={settings.sheetExport.usesPercent}
              onChange={(e) =>
                onChange({
                  ...settings,
                  sheetExport: { ...settings.sheetExport, usesPercent: e.target.checked },
                })
              }
            />
          </label>
          <label style={{ display: 'flex', alignItems: 'center', justifyContent: 'space-between', cursor: 'pointer' }}>
            <span style={{ color: 'var(--text-1)' }}>Use Repeat Signs</span>
            <input
              type="checkbox"
              checked={settings.sheetExport.usesRepeatSigns}
              onChange={(e) =>
                onChange({
                  ...settings,
                  sheetExport: { ...settings.sheetExport, usesRepeatSigns: e.target.checked },
                })
              }
            />
          </label>
          <div className="form-row">
            <span style={{ color: 'var(--text-1)' }}>Bars per Line</span>
            <select
              className="select-input"
              value={settings.sheetExport.barsPerLine}
              onChange={(e) =>
                onChange({
                  ...settings,
                  sheetExport: {
                    ...settings.sheetExport,
                    barsPerLine: Number(e.target.value) as SheetBarsPerLine,
                  },
                })
              }
            >
              {SHEET_BARS_PER_LINE_CHOICES.map((count) => (
                <option key={count} value={count}>
                  {count}
                </option>
              ))}
            </select>
          </div>
        </div>

        <div className="form-col" style={{ gap: 8, paddingTop: 10, borderTop: '1px solid var(--border)' }}>
          <strong style={{ fontSize: 12, color: 'var(--text-1)', textTransform: 'uppercase', letterSpacing: '0.04em' }}>
            Browser Storage & Model Cache
          </strong>
          {storageUsage && (
            <div className="form-row" style={{ fontSize: 12, color: 'var(--text-1)' }}>
              <span>Total browser storage used</span>
              <span className="badge">{fmtBytes(storageUsage.usageBytes)}</span>
            </div>
          )}
          <div className="form-row" style={{ fontSize: 12 }}>
            <span style={{ color: 'var(--text-1)' }}>
              Cached ML models ({cachedModels.length} · {fmtBytes(modelTotalBytes)})
            </span>
            <button
              className="btn"
              style={{ padding: '3px 8px', fontSize: 11 }}
              disabled={clearing || cachedModels.length === 0}
              onClick={async () => {
                setClearing(true);
                await clearModelCache();
                await refreshStorage();
                setClearing(false);
              }}
            >
              Clear Models
            </button>
          </div>
          <div className="form-row" style={{ fontSize: 12 }}>
            <span style={{ color: 'var(--text-1)' }}>
              Auto-saved local projects ({projectCount})
            </span>
            <button
              className="btn"
              style={{ padding: '3px 8px', fontSize: 11, color: projectCount > 0 ? '#f87171' : undefined }}
              disabled={clearing || projectCount === 0}
              onClick={async () => {
                setClearing(true);
                await clearAllLocalProjects();
                onProjectsCleared?.();
                await refreshStorage();
                setClearing(false);
              }}
            >
              Clear Projects
            </button>
          </div>
        </div>

        <div className="modal-actions modal-actions-split">
          <div className="modal-footer-links">
            <a
              href={GITHUB_URL}
              target="_blank"
              rel="noopener noreferrer"
              className="modal-footer-link"
            >
              <GitHubIcon size={13} />
              <span>GitHub</span>
            </a>
            <a
              href={DONATE_URL}
              target="_blank"
              rel="noopener noreferrer"
              className="modal-footer-link modal-footer-donate"
            >
              <Heart size={13} />
              <span>Donate</span>
            </a>
          </div>
          <button className="btn btn-primary" onClick={onClose}>
            Done
          </button>
        </div>
      </div>
    </div>
  );
};
