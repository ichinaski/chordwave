import { deflateSync, strToU8 } from 'fflate';
import { chordsEqual as modelChordsEqual, formatChord, formatKey, prefersFlats } from './chord';
import { formatMeter } from './gridEdit';
import { DEFAULT_SHEET_EXPORT_SETTINGS, SheetExportSettings } from './settings';
import { BarGrid, Chord, ChordMarker, KeySignature, SectionMarker } from './types';

export const CHORDSHEET_BASE_URL = 'https://chordsheet.ichinaski.com/';

function sanitizeHeaderValue(value: string): string {
  return value.replace(/[\r\n]+/g, ' ').trim();
}

function sanitizeSectionName(name: string): string {
  return name.replace(/[\[\]\r\n]+/g, ' ').trim();
}

function toBase64Url(bytes: Uint8Array): string {
  let binary = '';
  for (let i = 0; i < bytes.length; i += 0x8000) {
    binary += String.fromCharCode(...bytes.subarray(i, i + 0x8000));
  }
  return btoa(binary).replace(/\+/g, '-').replace(/\//g, '_').replace(/=+$/, '');
}

/**
 * Encodes sheet text into a ChordSheet URL (`#s=1.<deflate-raw-base64url>`).
 * Synchronous via fflate raw deflate so callers can invoke `window.open` directly in a click handler.
 */
export function buildChordSheetUrl(text: string, baseUrl = CHORDSHEET_BASE_URL): string {
  const compressed = deflateSync(strToU8(text));
  const data = toBase64Url(compressed);
  return `${baseUrl}#s=1.${data}`;
}

interface BarText {
  content: string;
  beats: number;
  isPartial: boolean;
}

interface RowCell {
  text: string;
  opensRepeat: boolean;
  closingSign: string | null;
}

function chordsEqual(a: Chord | null, b: Chord | null): boolean {
  if (a === b) return true;
  if (!a || !b) return false;
  return modelChordsEqual(a, b);
}

function nearestIndex(times: readonly number[], target: number): number {
  let bestIdx = 0;
  let bestDist = Infinity;
  for (let i = 0; i < times.length; i++) {
    const d = Math.abs(times[i] - target);
    if (d < bestDist) {
      bestDist = d;
      bestIdx = i;
    }
  }
  return bestIdx;
}

function barTextEqual(a: BarText, b: BarText): boolean {
  return a.content === b.content && a.beats === b.beats && a.isPartial === b.isPartial;
}

/**
 * Best consecutive repeated phrase starting at `start` (played 2+ times), ported from Holst SheetGenerator.
 * Prefers the run covering the most bars, breaking ties by shortest phrase.
 * Requires at least two distinct non-empty bars so a held chord is never turned into a repeat.
 */
function repeatedRun(bars: readonly BarText[], start: number): { length: number; count: number } | null {
  const remaining = bars.length - start;
  if (remaining < 4) return null;

  let best: { length: number; count: number } | null = null;
  const maxLen = Math.floor(remaining / 2);

  for (let length = 2; length <= maxLen; length++) {
    const phrase = bars.slice(start, start + length);
    if (phrase.some((b) => b.content === '')) continue;
    const distinct = new Set(phrase.map((b) => b.content));
    if (distinct.size < 2) continue;

    let count = 1;
    while (start + (count + 1) * length <= bars.length) {
      let matches = true;
      for (let k = 0; k < length; k++) {
        if (!barTextEqual(bars[start + count * length + k], phrase[k])) {
          matches = false;
          break;
        }
      }
      if (!matches) break;
      count += 1;
    }

    if (count < 2) continue;
    if (!best || length * count > best.length * best.count) {
      best = { length, count };
    }
  }
  return best;
}

function formatCells(
  bars: readonly BarText[],
  previousBeatsRef: { value: number | null },
  usesPercent: boolean,
  forceFirstMeter = false
): string[] {
  const result: string[] = [];
  for (let i = 0; i < bars.length; i++) {
    const bar = bars[i];
    let content = bar.content;
    if (
      usesPercent &&
      i > 0 &&
      content !== '' &&
      content === bars[i - 1].content &&
      bar.beats === bars[i - 1].beats
    ) {
      content = '%';
    }
    if (!bar.isPartial) {
      const changesMeter =
        (forceFirstMeter && i === 0) ||
        (previousBeatsRef.value !== null ? previousBeatsRef.value !== bar.beats : bar.beats !== 4);
      if (changesMeter) {
        const meter = formatMeter(bar.beats);
        content = content ? `${meter} ${content}` : meter;
      }
      previousBeatsRef.value = bar.beats;
    }
    result.push(content);
  }
  return result;
}

function formatRowLine(row: readonly RowCell[]): string {
  const parts: string[] = [row[0].opensRepeat ? '|:' : '|'];
  for (let j = 0; j < row.length; j++) {
    const cell = row[j];
    parts.push(cell.text === '' ? ' ' : cell.text);
    const close = cell.closingSign ?? '|';
    if (j + 1 < row.length && row[j + 1].opensRepeat) {
      if (cell.closingSign === ':|') {
        parts.push(':||:');
      } else if (cell.closingSign) {
        parts.push(`${cell.closingSign} |:`);
      } else {
        parts.push('|:');
      }
    } else {
      parts.push(close);
    }
  }
  return parts.join(' ');
}

function formatSectionLines(
  bars: readonly BarText[],
  previousBeatsRef: { value: number | null },
  options: SheetExportSettings
): string[] {
  if (bars.length === 0) return [];
  const perLine = Math.max(1, options.barsPerLine);

  if (!options.usesRepeatSigns) {
    const cellTexts = formatCells(bars, previousBeatsRef, options.usesPercent);
    const lines: string[] = [];
    for (let i = 0; i < cellTexts.length; i += perLine) {
      const slice = cellTexts.slice(i, i + perLine).map((c) => (c === '' ? ' ' : c));
      lines.push(`| ${slice.join(' | ')} |`);
    }
    return lines;
  }

  const rows: RowCell[][] = [[]];
  const addCell = (cell: RowCell) => {
    if (rows[rows.length - 1].length >= perLine) rows.push([]);
    rows[rows.length - 1].push(cell);
  };

  let pending: BarText[] = [];
  const flushPending = () => {
    if (pending.length === 0) return;
    for (const text of formatCells(pending, previousBeatsRef, options.usesPercent)) {
      addCell({ text, opensRepeat: false, closingSign: null });
    }
    pending = [];
  };

  let i = 0;
  while (i < bars.length) {
    const run = repeatedRun(bars, i);
    if (run) {
      flushPending();
      const phrase = bars.slice(i, i + run.length);
      const restates = phrase[0].beats !== phrase[run.length - 1].beats;
      const phraseCells = formatCells(phrase, previousBeatsRef, options.usesPercent, restates);
      if (rows[rows.length - 1].length > 0 && rows[rows.length - 1].length + run.length > perLine) {
        rows.push([]);
      }
      for (let j = 0; j < phraseCells.length; j++) {
        addCell({
          text: phraseCells[j],
          opensRepeat: j === 0,
          closingSign: j === run.length - 1 ? `:|${run.count > 2 ? ` x${run.count}` : ''}` : null,
        });
      }
      i += run.length * run.count;
    } else {
      pending.push(bars[i]);
      i += 1;
    }
  }
  flushPending();

  return rows.filter((r) => r.length > 0).map(formatRowLine);
}

/**
 * Converts the current timeline (title, key, bar grid, sections, chords) into
 * ChordSheet syntax per `chordsheet/docs/INTEGRATION.md`, honoring the Holst
 * "From Timeline" export options (`usesPercent`, `usesRepeatSigns`, `barsPerLine`).
 */
export function timelineToSheetDraft(params: {
  title: string;
  key: KeySignature | null;
  grid: BarGrid | null;
  sections: readonly SectionMarker[];
  chords: readonly ChordMarker[];
  options?: Partial<SheetExportSettings>;
}): string {
  const { title, key, grid, sections, chords } = params;
  const opts: SheetExportSettings = {
    ...DEFAULT_SHEET_EXPORT_SETTINGS,
    ...params.options,
  };
  const perLine = Math.max(1, opts.barsPerLine);
  const useFlats = prefersFlats(key);
  const headerLines: string[] = [];

  const cleanTitle = sanitizeHeaderValue(title);
  if (cleanTitle) headerLines.push(`Title: ${cleanTitle}`);
  if (grid) headerLines.push(`Notes: ♩ = ${Math.round(grid.bpm)}`);
  if (key) headerLines.push(`Key: ${formatKey(key)}`);

  const sortedChords = [...chords].sort((a, b) => a.start - b.start);
  const sortedSections = [...sections].sort((a, b) => a.start - b.start);

  let body = '';

  if (!grid || grid.beats.length === 0) {
    if (sortedChords.length > 0 || sortedSections.length > 0) {
      const lastChordTime = sortedChords.length > 0 ? sortedChords[sortedChords.length - 1].start : 0;
      const lastSecEnd = sortedSections.reduce((m, s) => Math.max(m, s.end ?? s.start), 0);
      const songEnd = Math.max(lastChordTime + 1, lastSecEnd + 1);

      const segments: { start: number; end: number; section: SectionMarker | null }[] = [];
      let cursor = 0;
      for (let sIdx = 0; sIdx < sortedSections.length; sIdx++) {
        const sec = sortedSections[sIdx];
        const start = sec.start;
        if (start > cursor) segments.push({ start: cursor, end: start, section: null });
        const rawEnd = sec.end ?? (sIdx + 1 < sortedSections.length ? sortedSections[sIdx + 1].start : songEnd);
        const stop = Math.max(start, rawEnd);
        segments.push({ start, end: Math.max(stop, start + 1e-9), section: sec });
        cursor = stop;
      }
      if (cursor < songEnd) segments.push({ start: cursor, end: songEnd, section: null });

      const blocks: string[] = [];
      for (const seg of segments) {
        const segChords = sortedChords
          .filter((c) => c.start >= seg.start && c.start < seg.end)
          .map((c) => formatChord(c.chord, useFlats));
        if (!seg.section && segChords.length === 0) continue;
        const name = seg.section ? sanitizeSectionName(seg.section.name) : '';
        const blockLines: string[] = name ? [`[${name}]`] : [];
        for (let i = 0; i < segChords.length; i += perLine) {
          blockLines.push(`| ${segChords.slice(i, i + perLine).join(' | ')} |`);
        }
        if (blockLines.length > 0) blocks.push(blockLines.join('\n'));
      }
      body = blocks.join('\n\n');
    }
  } else {
    const beats = grid.beats;
    const beatDur = 60 / grid.bpm;
    const beatTimes = beats.map((b) => b.time);
    const gridEnd = beatTimes[beatTimes.length - 1] + beatDur;
    const beatBoundaries = [...beatTimes, gridEnd];

    // Assign each chord marker to its covered beats
    const perBeat: (Chord | null)[] = new Array(beats.length).fill(null);
    for (let i = 0; i < sortedChords.length; i++) {
      const marker = sortedChords[i];
      if (marker.start >= gridEnd - 0.001) continue;
      const startIdx = nearestIndex(beatTimes, marker.start);
      const effectiveEnd =
        marker.end ?? (i + 1 < sortedChords.length ? sortedChords[i + 1].start : gridEnd);
      const endIdx = Math.max(startIdx + 1, nearestIndex(beatBoundaries, effectiveEnd));
      for (let b = startIdx; b < Math.min(endIdx, beats.length); b++) {
        perBeat[b] = marker.chord;
      }
    }

    // Group beats into bars (each bar starts at beatInBar === 1, or index 0 for a leading pickup)
    const rawBars: { barIndex: number; startBeat: number; beatCount: number; startTime: number }[] = [];
    for (let i = 0; i < beats.length; i++) {
      if (i === 0 || beats[i].beatInBar === 1) {
        rawBars.push({
          barIndex: beats[i].barIndex,
          startBeat: i,
          beatCount: 1,
          startTime: beats[i].time,
        });
      } else {
        rawBars[rawBars.length - 1].beatCount += 1;
      }
    }

    const firstFullBarIdx = rawBars.findIndex((b) => b.barIndex >= 1);
    const fullBarRefIdx = firstFullBarIdx >= 0 ? firstFullBarIdx : 0;

    const bars: BarText[] = rawBars.map((rb, idx) => {
      const barBeats = rb.beatCount;
      const changes: { beat: number; chord: Chord | null }[] = [];
      for (let b = 0; b < barBeats; b++) {
        const ch = perBeat[rb.startBeat + b] ?? null;
        if (b === 0 || !chordsEqual(ch, changes[changes.length - 1].chord)) {
          changes.push({ beat: b, chord: ch });
        }
      }

      let content = '';
      if (changes.length === 1) {
        content = changes[0].chord ? formatChord(changes[0].chord, useFlats) : '';
      } else {
        const symbols = changes.map((c) => (c.chord ? formatChord(c.chord, useFlats) : null));
        const even =
          barBeats % changes.length === 0 &&
          changes.every((c, ci) => c.beat === ci * (barBeats / changes.length));
        if (even && symbols.every((s) => s !== null)) {
          content = symbols.join(' ');
        } else {
          const tokens: string[] = [];
          for (let ci = 0; ci < changes.length; ci++) {
            const nextBeat = ci + 1 < changes.length ? changes[ci + 1].beat : barBeats;
            const sym = symbols[ci];
            if (sym !== null) {
              tokens.push(sym);
              for (let k = 0; k < nextBeat - changes[ci].beat - 1; k++) tokens.push('/');
            } else {
              for (let k = 0; k < nextBeat - changes[ci].beat; k++) tokens.push('/');
            }
          }
          content = tokens.join(' ');
        }
      }

      const isLeadingPartial = idx < fullBarRefIdx && barBeats < grid.beatsPerBar;
      const isTrailingPartial =
        idx === rawBars.length - 1 && idx > 0 && barBeats < rawBars[idx - 1].beatCount;

      return {
        content,
        beats: barBeats,
        isPartial: isLeadingPartial || isTrailingPartial,
      };
    });

    // Skip silent bars before Bar 1
    let firstWritten = 0;
    for (let i = 0; i < bars.length; i++) {
      if (i >= fullBarRefIdx || bars[i].content !== '') {
        firstWritten = i;
        break;
      }
    }

    // Map sections to bar indices via nearest bar line
    const lineTimes = [...rawBars.map((b) => b.startTime), gridEnd];
    const owner: (number | null)[] = new Array(bars.length).fill(null);
    for (let sIdx = 0; sIdx < sortedSections.length; sIdx++) {
      const sec = sortedSections[sIdx];
      const firstBar = nearestIndex(lineTimes, sec.start);
      const effectiveEnd =
        sec.end ?? (sIdx + 1 < sortedSections.length ? sortedSections[sIdx + 1].start : gridEnd);
      const stopBar =
        sec.end === null && sIdx + 1 === sortedSections.length
          ? bars.length
          : nearestIndex(lineTimes, effectiveEnd);
      for (let b = firstBar; b < Math.min(Math.max(firstBar, stopBar), bars.length); b++) {
        owner[b] = sIdx;
      }
    }

    const blocks: string[] = [];
    const previousBeatsRef: { value: number | null } = { value: null };
    let b = firstWritten;
    while (b < bars.length) {
      const who = owner[b];
      let stop = b;
      while (stop < bars.length && owner[stop] === who) stop += 1;
      const name = who !== null ? sanitizeSectionName(sortedSections[who].name) : '';
      const blockLines: string[] = name ? [`[${name}]`] : [];
      blockLines.push(...formatSectionLines(bars.slice(b, stop), previousBeatsRef, opts));
      if (blockLines.length > 0) blocks.push(blockLines.join('\n'));
      b = stop;
    }

    body = blocks.join('\n\n');
  }

  const parts: string[] = [];
  if (headerLines.length > 0) parts.push(headerLines.join('\n'));
  if (body) parts.push(body);
  return parts.join('\n\n').trim() + '\n';
}
