import type { TimestampRow } from '../types';

/**
 * Formats milliseconds into consistent MM:SS.mmm (or HH:MM:SS.mmm if >= 1 hour,
 * wait — requirement specifies MM:SS.mmm consistently! Even for >= 60 min,
 * e.g. 75:12.340 keeps exact MM:SS.mmm format with zero ambiguity).
 */
export function formatMs(ms: number): string {
  const safe = Math.max(0, Math.round(Number.isFinite(ms) ? ms : 0));
  const totalMinutes = Math.floor(safe / 60000);
  const seconds = Math.floor((safe % 60000) / 1000);
  const millis = safe % 1000;
  const mm = String(totalMinutes).padStart(2, '0');
  const ss = String(seconds).padStart(2, '0');
  const mmm = String(millis).padStart(3, '0');
  return `${mm}:${ss}.${mmm}`;
}

export function formatDurationSec(ms: number): string {
  const sec = Math.max(0, ms) / 1000;
  return `${sec.toFixed(2)} dtk`;
}

export function parseTimeToMs(raw: string): number | null {
  const cleaned = raw.trim().replace(',', '.');
  if (!cleaned) return null;

  // Support HH:MM:SS.mmm, MM:SS.mmm, MM:SS, or raw seconds
  const parts = cleaned.split(':');
  if (parts.length === 3) {
    const h = Number(parts[0]);
    const m = Number(parts[1]);
    const s = Number(parts[2]);
    if ([h, m, s].some((n) => !Number.isFinite(n) || n < 0)) return null;
    return Math.round((h * 3600 + m * 60 + s) * 1000);
  }
  if (parts.length === 2) {
    const m = Number(parts[0]);
    const s = Number(parts[1]);
    if ([m, s].some((n) => !Number.isFinite(n) || n < 0)) return null;
    return Math.round((m * 60 + s) * 1000);
  }
  if (parts.length === 1) {
    const s = Number(parts[0]);
    if (!Number.isFinite(s) || s < 0) return null;
    return Math.round(s * 1000);
  }
  return null;
}

function escapeCsvCell(val: string): string {
  const str = String(val ?? '');
  if (str.includes(',') || str.includes('"') || str.includes('\n') || str.includes('\r')) {
    return `"${str.replace(/"/g, '""')}"`;
  }
  return str;
}

export function exportTimestampsToCsv(rows: TimestampRow[]): string {
  const header = ['No', 'Mulai', 'Selesai', 'Durasi_Detik', 'Teks'];
  const lines = [header.join(',')];
  rows.forEach((row, idx) => {
    const durSec = Math.max(0, (row.endMs - row.startMs) / 1000).toFixed(3);
    lines.push(
      [
        String(idx + 1),
        formatMs(row.startMs),
        formatMs(row.endMs),
        durSec,
        escapeCsvCell(row.text),
      ].join(',')
    );
  });
  return '\uFEFF' + lines.join('\n');
}

function parseCsvLine(line: string, delimiter: string): string[] {
  const cells: string[] = [];
  let current = '';
  let inQuotes = false;

  for (let i = 0; i < line.length; i++) {
    const ch = line[i];
    if (inQuotes) {
      if (ch === '"') {
        if (i + 1 < line.length && line[i + 1] === '"') {
          current += '"';
          i++;
        } else {
          inQuotes = false;
        }
      } else {
        current += ch;
      }
    } else if (ch === '"') {
      inQuotes = true;
    } else if (ch === delimiter) {
      cells.push(current.trim());
      current = '';
    } else {
      current += ch;
    }
  }
  cells.push(current.trim());
  return cells;
}

export function parseCsvToTimestamps(
  csvText: string,
  maxDurationMs?: number
): { rows: TimestampRow[]; error?: string } {
  const cleanText = csvText.replace(/^\uFEFF/, '').trim();
  if (!cleanText) {
    return { rows: [], error: 'File CSV kosong.' };
  }

  const rawLines = cleanText
    .split(/\r?\n/)
    .map((l) => l.trim())
    .filter((l) => l.length > 0);

  if (rawLines.length === 0) {
    return { rows: [], error: 'Tidak ada baris data pada CSV.' };
  }

  // Detect delimiter (comma or semicolon)
  const firstLine = rawLines[0];
  const delimiter =
    (firstLine.match(/;/g)?.length ?? 0) > (firstLine.match(/,/g)?.length ?? 0) ? ';' : ',';

  const parsedLines = rawLines.map((line) => parseCsvLine(line, delimiter));
  const headerLower = parsedLines[0].map((c) => c.toLowerCase());

  const hasHeader = headerLower.some((h) =>
    ['mulai', 'start', 'start_time', 'selesai', 'end', 'end_time', 'teks', 'text', 'no'].includes(h)
  );

  let startCol = -1;
  let endCol = -1;
  let textCol = -1;

  if (hasHeader) {
    startCol = headerLower.findIndex((h) =>
      ['mulai', 'start', 'start_time', 'start_ms', 'waktu_mulai'].includes(h)
    );
    endCol = headerLower.findIndex((h) =>
      ['selesai', 'end', 'end_time', 'end_ms', 'waktu_selesai'].includes(h)
    );
    textCol = headerLower.findIndex((h) =>
      ['teks', 'text', 'kalimat', 'narasi', 'caption', 'subtitle', 'transcript'].includes(h)
    );
  }

  const dataRows = hasHeader ? parsedLines.slice(1) : parsedLines;
  const result: TimestampRow[] = [];

  for (let i = 0; i < dataRows.length; i++) {
    const cols = dataRows[i];
    if (cols.length < 2) continue;

    let sCol = startCol;
    let eCol = endCol;
    let tCol = textCol;

    if (sCol === -1 || eCol === -1) {
      // Auto-detect columns by checking which cells parse as timestamps
      if (cols.length >= 5 && parseTimeToMs(cols[1]) !== null && parseTimeToMs(cols[2]) !== null) {
        sCol = 1;
        eCol = 2;
        tCol = 4;
      } else if (
        cols.length >= 4 &&
        parseTimeToMs(cols[1]) !== null &&
        parseTimeToMs(cols[2]) !== null
      ) {
        sCol = 1;
        eCol = 2;
        tCol = 3;
      } else if (
        cols.length >= 3 &&
        parseTimeToMs(cols[0]) !== null &&
        parseTimeToMs(cols[1]) !== null
      ) {
        sCol = 0;
        eCol = 1;
        tCol = 2;
      } else {
        continue;
      }
    }

    const startMs = parseTimeToMs(cols[sCol] ?? '');
    const endMs = parseTimeToMs(cols[eCol] ?? '');
    const text = tCol >= 0 ? (cols[tCol] ?? '').trim() : '';

    if (startMs === null || endMs === null) continue;
    const clampedStart = Math.max(0, startMs);
    const clampedEnd =
      maxDurationMs && maxDurationMs > 0
        ? Math.min(maxDurationMs, Math.max(clampedStart + 50, endMs))
        : Math.max(clampedStart + 50, endMs);

    result.push({
      id: `ts_csv_${i + 1}_${clampedStart}`,
      startMs: clampedStart,
      endMs: clampedEnd,
      text: text || `Segmen ${i + 1}`,
    });
  }

  if (result.length === 0) {
    return {
      rows: [],
      error:
        'Format CSV tidak dikenali. Gunakan kolom Mulai, Selesai (MM:SS.mmm), dan Teks.',
    };
  }

  result.sort((a, b) => a.startMs - b.startMs);
  return { rows: result };
}

function formatSrtTime(ms: number): string {
  const safe = Math.max(0, Math.round(ms));
  const h = Math.floor(safe / 3600000);
  const m = Math.floor((safe % 3600000) / 60000);
  const s = Math.floor((safe % 60000) / 1000);
  const millis = safe % 1000;
  return `${String(h).padStart(2, '0')}:${String(m).padStart(2, '0')}:${String(s).padStart(2, '0')},${String(millis).padStart(3, '0')}`;
}

export function exportTimestampsToSrt(rows: TimestampRow[]): string {
  return rows
    .map(
      (row, i) =>
        `${i + 1}\n${formatSrtTime(row.startMs)} --> ${formatSrtTime(row.endMs)}\n${row.text}\n`
    )
    .join('\n');
}

export function triggerFileDownload(content: string | Blob, filename: string, mimeType: string) {
  const blob = content instanceof Blob ? content : new Blob([content], { type: mimeType });
  const url = URL.createObjectURL(blob);
  const anchor = document.createElement('a');
  anchor.href = url;
  anchor.download = filename;
  document.body.appendChild(anchor);
  anchor.click();
  document.body.removeChild(anchor);
  setTimeout(() => URL.revokeObjectURL(url), 1000);
}
