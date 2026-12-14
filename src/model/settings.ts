import { BTCSettings } from './types';

export type PlayheadFollowMode = 'page' | 'continuous' | 'off';
export type SheetBarsPerLine = 4 | 6 | 8;

export const SHEET_BARS_PER_LINE_CHOICES: readonly SheetBarsPerLine[] = [4, 6, 8];

export interface SheetExportSettings {
  usesPercent: boolean;
  usesRepeatSigns: boolean;
  barsPerLine: SheetBarsPerLine;
}

export interface AppSettings {
  autoAnalyzeBeats: boolean;
  playheadFollow: PlayheadFollowMode;
  btcDefaults: BTCSettings;
  sheetExport: SheetExportSettings;
}

const STORAGE_KEY = 'chordwave-settings-v1';

export const DEFAULT_SHEET_EXPORT_SETTINGS: SheetExportSettings = {
  usesPercent: false,
  usesRepeatSigns: true,
  barsPerLine: 4,
};

export const DEFAULT_APP_SETTINGS: AppSettings = {
  autoAnalyzeBeats: true,
  playheadFollow: 'page',
  btcDefaults: {
    vocabulary: 'basic',
    barSplits: 'halfBar',
    changeRate: 'normal',
  },
  sheetExport: { ...DEFAULT_SHEET_EXPORT_SETTINGS },
};

function cloneDefaultSettings(): AppSettings {
  return {
    ...DEFAULT_APP_SETTINGS,
    btcDefaults: { ...DEFAULT_APP_SETTINGS.btcDefaults },
    sheetExport: { ...DEFAULT_SHEET_EXPORT_SETTINGS },
  };
}

export function loadAppSettings(): AppSettings {
  if (typeof localStorage === 'undefined') return cloneDefaultSettings();
  try {
    const raw = localStorage.getItem(STORAGE_KEY);
    if (!raw) return cloneDefaultSettings();
    const parsed = JSON.parse(raw) as Partial<AppSettings>;
    const rawBars = parsed.sheetExport?.barsPerLine;
    const barsPerLine: SheetBarsPerLine =
      rawBars === 4 || rawBars === 6 || rawBars === 8
        ? rawBars
        : DEFAULT_SHEET_EXPORT_SETTINGS.barsPerLine;
    return {
      autoAnalyzeBeats:
        typeof parsed.autoAnalyzeBeats === 'boolean'
          ? parsed.autoAnalyzeBeats
          : DEFAULT_APP_SETTINGS.autoAnalyzeBeats,
      playheadFollow:
        parsed.playheadFollow === 'page' ||
        parsed.playheadFollow === 'continuous' ||
        parsed.playheadFollow === 'off'
          ? parsed.playheadFollow
          : DEFAULT_APP_SETTINGS.playheadFollow,
      btcDefaults: {
        vocabulary: parsed.btcDefaults?.vocabulary ?? DEFAULT_APP_SETTINGS.btcDefaults.vocabulary,
        barSplits: parsed.btcDefaults?.barSplits ?? DEFAULT_APP_SETTINGS.btcDefaults.barSplits,
        changeRate: parsed.btcDefaults?.changeRate ?? DEFAULT_APP_SETTINGS.btcDefaults.changeRate,
      },
      sheetExport: {
        usesPercent:
          typeof parsed.sheetExport?.usesPercent === 'boolean'
            ? parsed.sheetExport.usesPercent
            : DEFAULT_SHEET_EXPORT_SETTINGS.usesPercent,
        usesRepeatSigns:
          typeof parsed.sheetExport?.usesRepeatSigns === 'boolean'
            ? parsed.sheetExport.usesRepeatSigns
            : DEFAULT_SHEET_EXPORT_SETTINGS.usesRepeatSigns,
        barsPerLine,
      },
    };
  } catch {
    return cloneDefaultSettings();
  }
}

export function saveAppSettings(settings: AppSettings): void {
  if (typeof localStorage === 'undefined') return;
  try {
    localStorage.setItem(STORAGE_KEY, JSON.stringify(settings));
  } catch {
    // ignore storage quota / private mode errors
  }
}
