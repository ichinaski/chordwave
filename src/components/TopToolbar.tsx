import React, { useEffect, useState } from 'react';
import {
  ChevronDown,
  Download,
  ExternalLink,
  FileMusic,
  FolderOpen,
  Heart,
  LogOut,
  Redo2,
  Save,
  Scissors,
  Settings,
  Share,
  Sparkles,
  Undo2,
  Upload,
} from 'lucide-react';
import { BrandIcon } from './BrandIcon';
import { DONATE_URL, GITHUB_URL, GitHubIcon } from './ProjectLinks';
import { formatKey } from '../model/chord';
import { formatMeter } from '../model/gridEdit';
import { RecentProjectSummary } from '../model/projectFormat';
import { BarGrid, KeySignature } from '../model/types';

interface TopToolbarProps {
  hasProject: boolean;
  hasAudio: boolean;
  hasStems: boolean;
  hasChords: boolean;
  projectId: string | null;
  songTitle: string;
  hasUnsavedFileChanges: boolean;
  hasFileHandle: boolean;
  recentProjects: readonly RecentProjectSummary[];
  grid: BarGrid | null;
  songKey: KeySignature | null;
  canUndo: boolean;
  canRedo: boolean;
  busy: boolean;
  onImportAudioClick: () => void;
  onOpenProjectClick: () => void;
  onSaveProject: () => void;
  onSaveAsProject: () => void;
  onOpenRecentProject: (id: string) => void;
  onCloseProject: () => void;
  onOpenSplit: () => void;
  onOpenAnalyze: () => void;
  onOpenChordSheet: () => void;
  onOpenExportAudio: () => void;
  onOpenTempo: (rect: DOMRect) => void;
  onOpenKey: (rect: DOMRect) => void;
  onOpenSettings: () => void;
  onUndo: () => void;
  onRedo: () => void;
}

const IS_MAC = typeof navigator !== 'undefined' && /Mac|iPhone|iPad/i.test(navigator.platform || navigator.userAgent);
const MOD_KEY = IS_MAC ? '⌘' : 'Ctrl+';

export const TopToolbar: React.FC<TopToolbarProps> = ({
  hasProject,
  hasAudio,
  hasStems,
  hasChords,
  projectId,
  songTitle,
  hasUnsavedFileChanges,
  hasFileHandle,
  recentProjects,
  grid,
  songKey,
  canUndo,
  canRedo,
  busy,
  onImportAudioClick,
  onOpenProjectClick,
  onSaveProject,
  onSaveAsProject,
  onOpenRecentProject,
  onCloseProject,
  onOpenSplit,
  onOpenAnalyze,
  onOpenChordSheet,
  onOpenExportAudio,
  onOpenTempo,
  onOpenKey,
  onOpenSettings,
  onUndo,
  onRedo,
}) => {
  const [openMenu, setOpenMenu] = useState<'project' | 'export' | null>(null);
  const [menuRect, setMenuRect] = useState<DOMRect | null>(null);

  useEffect(() => {
    if (!openMenu) return;
    const onKeyDown = (e: KeyboardEvent) => {
      if (e.key === 'Escape') {
        e.stopPropagation();
        setOpenMenu(null);
      }
    };
    window.addEventListener('keydown', onKeyDown, true);
    return () => window.removeEventListener('keydown', onKeyDown, true);
  }, [openMenu]);

  useEffect(() => {
    if (!hasProject) setOpenMenu(null);
  }, [hasProject]);

  const toggleMenu = (kind: 'project' | 'export', rect: DOMRect) => {
    if (openMenu === kind) {
      setOpenMenu(null);
    } else {
      setMenuRect(rect);
      setOpenMenu(kind);
    }
  };

  const bpmText = grid ? `${Math.round(grid.bpm)} BPM` : '— BPM';
  const meterText = grid ? formatMeter(grid.beatsPerBar) : '—';
  const keyText = formatKey(songKey);
  const keyConfirmed = Boolean(songKey?.userSet);
  const otherRecents = recentProjects.filter((p) => p.id !== projectId).slice(0, 5);

  return (
    <div className="toolbar">
      {/* Left: Brand / Project Menu + Dedicated Core Tools (Split & Analyze) */}
      <div className="toolbar-group toolbar-left">
        {hasProject ? (
          <>
            <button
              className={`project-menu-btn ${openMenu === 'project' ? 'open' : ''}`}
              onClick={(e) => toggleMenu('project', e.currentTarget.getBoundingClientRect())}
              title={`${songTitle || 'Untitled'} — Project menu (Open, Save, Recent…)`}
              aria-haspopup="menu"
              aria-expanded={openMenu === 'project'}
            >
              <BrandIcon size={16} />
              <span className="project-menu-title">{songTitle || 'Untitled'}</span>
              {hasUnsavedFileChanges && (
                <span className="dirty-dot" title="Unsaved changes to .chordwave file" />
              )}
              <ChevronDown size={13} className="menu-chevron" />
            </button>

            <span className="toolbar-divider" />

            <div className="core-tools-group" role="group" aria-label="Core audio tools">
              <button
                className="core-tool-btn"
                disabled={!hasAudio || busy}
                onClick={onOpenSplit}
                title="Split recording into stems (vocals, drums, bass, …)"
              >
                <Scissors size={13} />
                <span>Split Stems</span>
                {hasStems && <span className="tool-done-dot" title="Stems separated" />}
              </button>
              <span className="core-tools-sep" />
              <button
                className="core-tool-btn"
                disabled={!hasAudio || busy}
                onClick={onOpenAnalyze}
                title="Detect tempo, bar grid, chords & key"
              >
                <Sparkles size={13} />
                <span>Analyze</span>
                {hasChords && <span className="tool-done-dot" title="Chords detected" />}
              </button>
            </div>
          </>
        ) : (
          <span className="brand-title">
            <BrandIcon size={18} />
            ChordWave
          </span>
        )}
      </div>

      {/* Center: Musical Info Pill (BPM | Meter | Key) */}
      <div className="toolbar-center">
        {hasProject && (
          <div className="musical-pill">
            <button
              className="musical-pill-btn"
              title="Edit tempo and time signature"
              onClick={(e) => onOpenTempo(e.currentTarget.getBoundingClientRect())}
            >
              <span className={grid ? 'pill-strong' : 'pill-muted'}>{bpmText}</span>
              <span className="pill-sep pill-meter" />
              <span className={`pill-meter ${grid ? 'pill-strong' : 'pill-muted'}`}>{meterText}</span>
            </button>
            <span className="pill-sep" />
            <button
              className="musical-pill-btn"
              title="Edit recording key"
              onClick={(e) => onOpenKey(e.currentTarget.getBoundingClientRect())}
            >
              <span className="pill-label">Key</span>
              <span className={keyConfirmed ? 'pill-strong' : 'pill-muted'}>{keyText}</span>
            </button>
          </div>
        )}
      </div>

      {/* Right: Undo/Redo, Export Dropdown, Settings */}
      <div className="toolbar-group toolbar-right">
        {hasProject && (
          <>
            <button
              className="btn btn-icon"
              disabled={!canUndo}
              onClick={onUndo}
              title={`Undo (${MOD_KEY}Z)`}
            >
              <Undo2 size={14} />
            </button>
            <button
              className="btn btn-icon"
              disabled={!canRedo}
              onClick={onRedo}
              title={`Redo (${MOD_KEY}Shift+Z)`}
            >
              <Redo2 size={14} />
            </button>

            <span className="toolbar-divider" />

            <button
              className={`btn export-trigger-btn ${openMenu === 'export' ? 'open' : ''}`}
              onClick={(e) => toggleMenu('export', e.currentTarget.getBoundingClientRect())}
              title="Export chords to ChordSheet or download audio"
              aria-haspopup="menu"
              aria-expanded={openMenu === 'export'}
            >
              <Share size={13} />
              <span>Export</span>
              <ChevronDown size={12} className="menu-chevron" />
            </button>
          </>
        )}

        <button className="btn btn-icon" onClick={onOpenSettings} title="Settings">
          <Settings size={14} />
        </button>
      </div>

      {/* Project Dropdown Menu */}
      {openMenu === 'project' && menuRect && (
        <>
          <div className="popover-backdrop" onClick={() => setOpenMenu(null)} />
          <div
            className="context-menu toolbar-menu"
            role="menu"
            style={{ top: menuRect.bottom + 6, left: menuRect.left, minWidth: 236, maxWidth: 300 }}
          >
            <button
              className="context-menu-item toolbar-menu-row"
              role="menuitem"
              onClick={() => {
                setOpenMenu(null);
                onImportAudioClick();
              }}
            >
              <span className="toolbar-menu-label">
                <Upload size={13} />
                <span>Import Audio…</span>
              </span>
              <span className="toolbar-menu-kbd">{MOD_KEY}O</span>
            </button>

            <button
              className="context-menu-item toolbar-menu-row"
              role="menuitem"
              onClick={() => {
                setOpenMenu(null);
                onOpenProjectClick();
              }}
            >
              <span className="toolbar-menu-label">
                <FolderOpen size={13} />
                <span>Open Project…</span>
              </span>
              <span className="toolbar-menu-kbd">{MOD_KEY}Shift+O</span>
            </button>

            <button
              className="context-menu-item toolbar-menu-row"
              role="menuitem"
              disabled={busy}
              onClick={() => {
                setOpenMenu(null);
                onSaveProject();
              }}
            >
              <span className="toolbar-menu-label">
                <Save size={13} />
                <span>
                  {hasFileHandle ? 'Save .chordwave' : 'Save .chordwave…'}
                  {hasUnsavedFileChanges ? ' •' : ''}
                </span>
              </span>
              <span className="toolbar-menu-kbd">{MOD_KEY}S</span>
            </button>

            {hasFileHandle && (
              <button
                className="context-menu-item toolbar-menu-row"
                role="menuitem"
                disabled={busy}
                onClick={() => {
                  setOpenMenu(null);
                  onSaveAsProject();
                }}
              >
                <span className="toolbar-menu-label">
                  <Save size={13} style={{ opacity: 0.65 }} />
                  <span>Save As…</span>
                </span>
              </button>
            )}

            {otherRecents.length > 0 && (
              <>
                <div className="context-menu-sep" />
                <div className="toolbar-menu-section">Recent Projects</div>
                {otherRecents.map((p) => (
                  <button
                    key={p.id}
                    className="context-menu-item toolbar-menu-recent"
                    role="menuitem"
                    onClick={() => {
                      setOpenMenu(null);
                      onOpenRecentProject(p.id);
                    }}
                  >
                    <span className="toolbar-menu-recent-title">{p.title}</span>
                    <span className="toolbar-menu-recent-meta">
                      {[
                        p.bpm ? `${p.bpm} BPM` : null,
                        p.chordCount > 0 ? `${p.chordCount} chords` : null,
                        p.stemCount > 0 ? `${p.stemCount} stems` : null,
                      ]
                        .filter(Boolean)
                        .join(' · ') || 'Saved in browser'}
                    </span>
                  </button>
                ))}
              </>
            )}

            <div className="context-menu-sep" />
            <button
              className="context-menu-item toolbar-menu-row"
              role="menuitem"
              onClick={() => {
                setOpenMenu(null);
                onCloseProject();
              }}
            >
              <span className="toolbar-menu-label">
                <LogOut size={13} />
                <span>Close Project</span>
              </span>
            </button>

            <div className="context-menu-sep" />
            <a
              className="context-menu-item toolbar-menu-row toolbar-menu-link"
              role="menuitem"
              href={GITHUB_URL}
              target="_blank"
              rel="noopener noreferrer"
              onClick={() => window.setTimeout(() => setOpenMenu(null), 0)}
            >
              <span className="toolbar-menu-label">
                <GitHubIcon size={13} />
                <span>GitHub</span>
              </span>
              <ExternalLink size={11} className="toolbar-menu-ext" />
            </a>
            <a
              className="context-menu-item toolbar-menu-row toolbar-menu-link"
              role="menuitem"
              href={DONATE_URL}
              target="_blank"
              rel="noopener noreferrer"
              onClick={() => window.setTimeout(() => setOpenMenu(null), 0)}
            >
              <span className="toolbar-menu-label">
                <Heart size={13} />
                <span>Donate</span>
              </span>
              <ExternalLink size={11} className="toolbar-menu-ext" />
            </a>
          </div>
        </>
      )}

      {/* Export Dropdown Menu */}
      {openMenu === 'export' && menuRect && (
        <>
          <div className="popover-backdrop" onClick={() => setOpenMenu(null)} />
          <div
            className="context-menu toolbar-menu export-menu"
            role="menu"
            style={{
              top: menuRect.bottom + 6,
              right: Math.max(12, window.innerWidth - menuRect.right),
              width: 276,
            }}
          >
            <button
              className="context-menu-item toolbar-menu-rich"
              role="menuitem"
              disabled={!hasChords}
              onClick={() => {
                setOpenMenu(null);
                onOpenChordSheet();
              }}
            >
              <span className="toolbar-menu-rich-icon">
                <FileMusic size={15} />
              </span>
              <span className="toolbar-menu-rich-body">
                <span className="toolbar-menu-rich-title">
                  Open in ChordSheet
                  <ExternalLink size={11} style={{ opacity: 0.7 }} />
                </span>
                <span className="toolbar-menu-rich-sub">
                  {hasChords
                    ? 'Open transcribed chords in a new window on chordsheet.ichinaski.com'
                    : 'Analyze or add chords first to open in ChordSheet'}
                </span>
              </span>
            </button>

            <button
              className="context-menu-item toolbar-menu-rich"
              role="menuitem"
              disabled={!hasAudio || busy}
              onClick={() => {
                setOpenMenu(null);
                onOpenExportAudio();
              }}
            >
              <span className="toolbar-menu-rich-icon">
                <Download size={15} />
              </span>
              <span className="toolbar-menu-rich-body">
                <span className="toolbar-menu-rich-title">Export Audio…</span>
                <span className="toolbar-menu-rich-sub">
                  {hasAudio
                    ? 'Download the current mix or selected region as WAV or M4A'
                    : 'Locate or import audio first to export a mix'}
                </span>
              </span>
            </button>
          </div>
        </>
      )}
    </div>
  );
};
