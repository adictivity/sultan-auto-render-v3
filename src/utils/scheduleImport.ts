import { parseTimeToMs } from './time';

export interface ScheduleVisualShot {
  rowIndex: number; // 1-based Excel/CSV row number
  sheetName: string;
  shotNo: number;
  narrationStartMs: number | null;
  narrationEndMs: number | null;
  narrationTimestampRaw: string;
  narrationText: string;
  visualStartMs: number | null;
  visualEndMs: number | null;
  visualTimestampRaw: string;
  description: string;
  imageFilename: string;
  videoFilename: string;
  durationMs: number | null;
}

export interface ParsedScheduleSheet {
  name: string;
  isValidSchedule: boolean;
  invalidReason?: string;
  shots: ScheduleVisualShot[];
  voGroupCount: number;
  totalDurationMs: number;
  hasImageCol: boolean;
  hasVideoCol: boolean;
  hasDurationCol: boolean;
}

export interface ParsedScheduleWorkbook {
  filename: string;
  fileKind: 'xlsx' | 'csv';
  sheets: ParsedScheduleSheet[];
}

// ============================================================================
// 1. Minimal Zero-Dependency ZIP Reader (supports STORE=0 & DEFLATE=8)
// ============================================================================

interface ZipCentralEntry {
  filename: string;
  compressionMethod: number;
  compressedSize: number;
  uncompressedSize: number;
  localHeaderOffset: number;
}

function findEndOfCentralDirectory(bytes: Uint8Array): number {
  const minOffset = Math.max(0, bytes.length - 65557);
  for (let i = bytes.length - 22; i >= minOffset; i--) {
    if (
      bytes[i] === 0x50 &&
      bytes[i + 1] === 0x4b &&
      bytes[i + 2] === 0x05 &&
      bytes[i + 3] === 0x06
    ) {
      return i;
    }
  }
  return -1;
}

function readZipCentralDirectory(buffer: ArrayBuffer): Map<string, ZipCentralEntry> {
  const bytes = new Uint8Array(buffer);
  const view = new DataView(buffer);
  const eocdOffset = findEndOfCentralDirectory(bytes);
  if (eocdOffset < 0) {
    throw new Error('File .xlsx tidak valid (struktur ZIP tidak ditemukan).');
  }

  const totalEntries = view.getUint16(eocdOffset + 10, true);
  const cdOffset = view.getUint32(eocdOffset + 16, true);
  const decoder = new TextDecoder('utf-8');
  const entries = new Map<string, ZipCentralEntry>();

  let offset = cdOffset;
  for (let i = 0; i < totalEntries; i++) {
    if (offset + 46 > bytes.length) break;
    const sig = view.getUint32(offset, true);
    if (sig !== 0x02014b50) break;

    const compressionMethod = view.getUint16(offset + 10, true);
    const compressedSize = view.getUint32(offset + 20, true);
    const uncompressedSize = view.getUint32(offset + 24, true);
    const fileNameLen = view.getUint16(offset + 28, true);
    const extraLen = view.getUint16(offset + 30, true);
    const commentLen = view.getUint16(offset + 32, true);
    const localHeaderOffset = view.getUint32(offset + 42, true);

    const filename = decoder.decode(bytes.subarray(offset + 46, offset + 46 + fileNameLen));
    entries.set(filename, {
      filename,
      compressionMethod,
      compressedSize,
      uncompressedSize,
      localHeaderOffset,
    });

    offset += 46 + fileNameLen + extraLen + commentLen;
  }

  return entries;
}

async function inflateRawBytes(compressed: Uint8Array): Promise<Uint8Array> {
  if (typeof DecompressionStream === 'undefined') {
    throw new Error(
      'Browser Anda tidak mendukung DecompressionStream untuk membaca .xlsx. Gunakan browser modern (Chrome/Edge/Safari/Firefox terbaru) atau ekspor sheet ke .csv.'
    );
  }
  const copy = new Uint8Array(compressed.byteLength);
  copy.set(compressed);
  const stream = new Blob([copy]).stream().pipeThrough(new DecompressionStream('deflate-raw'));
  const ab = await new Response(stream).arrayBuffer();
  return new Uint8Array(ab);
}

async function extractZipEntryText(
  buffer: ArrayBuffer,
  entries: Map<string, ZipCentralEntry>,
  targetPath: string
): Promise<string | null> {
  const normalizedTarget = targetPath.replace(/^\/+/, '');
  let entry = entries.get(normalizedTarget);
  if (!entry) {
    const lowerTarget = normalizedTarget.toLowerCase();
    for (const [k, v] of entries.entries()) {
      if (k.toLowerCase() === lowerTarget) {
        entry = v;
        break;
      }
    }
  }
  if (!entry) return null;

  const bytes = new Uint8Array(buffer);
  const view = new DataView(buffer);
  const lhOffset = entry.localHeaderOffset;
  if (lhOffset + 30 > bytes.length || view.getUint32(lhOffset, true) !== 0x04034b50) {
    throw new Error(`Header ZIP rusak pada entry ${normalizedTarget}.`);
  }

  const lhNameLen = view.getUint16(lhOffset + 26, true);
  const lhExtraLen = view.getUint16(lhOffset + 28, true);
  const dataStart = lhOffset + 30 + lhNameLen + lhExtraLen;
  const dataEnd = dataStart + entry.compressedSize;
  const rawSlice = bytes.subarray(dataStart, dataEnd);

  let decodedBytes: Uint8Array;
  if (entry.compressionMethod === 0) {
    decodedBytes = rawSlice;
  } else if (entry.compressionMethod === 8) {
    decodedBytes = await inflateRawBytes(rawSlice);
  } else {
    throw new Error(`Metode kompresi ZIP tidak didukung (${entry.compressionMethod}) di file .xlsx.`);
  }

  return new TextDecoder('utf-8').decode(decodedBytes).replace(/^\uFEFF/, '');
}

// ============================================================================
// 2. OOXML Worksheet & SharedStrings Parser (namespace-prefix agnostic)
// ============================================================================

function parseXmlDocument(xmlText: string): Document {
  const clean = xmlText.replace(/^\uFEFF/, '').trim();
  const parser = new DOMParser();
  const doc = parser.parseFromString(clean, 'application/xml');
  const parseError = doc.getElementsByTagName('parsererror')[0];
  if (parseError) {
    throw new Error('Struktur XML di dalam file .xlsx tidak valid.');
  }
  return doc;
}

function colRefToIndex(ref: string): number {
  const letters = ref.replace(/[^A-Za-z]/g, '').toUpperCase();
  let col = 0;
  for (let i = 0; i < letters.length; i++) {
    col = col * 26 + (letters.charCodeAt(i) - 64);
  }
  return Math.max(0, col - 1);
}

function getDirectChildByLocalName(parent: Element, localName: string): Element | null {
  for (let i = 0; i < parent.children.length; i++) {
    const child = parent.children[i];
    if (child.localName === localName) return child;
  }
  return null;
}

function parseSharedStringsXml(xmlText: string | null): string[] {
  if (!xmlText) return [];
  const doc = parseXmlDocument(xmlText);
  const siNodes = doc.getElementsByTagNameNS('*', 'si');
  const result: string[] = [];

  for (let i = 0; i < siNodes.length; i++) {
    const si = siNodes[i];
    const tNodes = si.getElementsByTagNameNS('*', 't');
    let text = '';
    for (let j = 0; j < tNodes.length; j++) {
      text += tNodes[j].textContent ?? '';
    }
    result.push(text);
  }
  return result;
}

/**
 * Lightweight fallback evaluator for simple uncached Excel formulas such as:
 *   ROW()-1
 *   "PART1_GAMBAR"&A2&".png"
 */
function tryEvaluateSimpleFormula(
  formula: string,
  rowNumber: number,
  currentRowCells: string[]
): string {
  const trimmed = formula.trim().replace(/^=/, '');
  if (!trimmed) return '';

  // Match ROW()-N or ROW()+N or ROW()
  const rowMatch = /^ROW\(\s*\)\s*([+-]\s*\d+)?$/i.exec(trimmed);
  if (rowMatch) {
    const offset = rowMatch[1] ? Number(rowMatch[1].replace(/\s+/g, '')) : 0;
    return Number.isFinite(offset) ? String(rowNumber + offset) : '';
  }

  // Match simple string concatenation with &: e.g. "PART1_GAMBAR"&A2&".png"
  if (trimmed.includes('&')) {
    const parts: string[] = [];
    let current = '';
    let inQuotes = false;
    for (let i = 0; i < trimmed.length; i++) {
      const ch = trimmed[i];
      if (ch === '"') {
        inQuotes = !inQuotes;
        current += ch;
      } else if (ch === '&' && !inQuotes) {
        parts.push(current.trim());
        current = '';
      } else {
        current += ch;
      }
    }
    if (current.trim()) parts.push(current.trim());

    let output = '';
    for (const part of parts) {
      if (part.startsWith('"') && part.endsWith('"') && part.length >= 2) {
        output += part.slice(1, -1).replace(/""/g, '"');
      } else if (/^\$?[A-Za-z]+\$?\d+$/.test(part)) {
        const colIdx = colRefToIndex(part.replace(/\$/g, ''));
        output += currentRowCells[colIdx] ?? '';
      } else {
        // Unsupported expression token; bail out safely
        return '';
      }
    }
    return output;
  }

  return '';
}

function parseWorksheetMatrix(xmlText: string, sharedStrings: string[]): { rowNum: number; cells: string[] }[] {
  const doc = parseXmlDocument(xmlText);
  const rowNodes = doc.getElementsByTagNameNS('*', 'row');
  const rows: { rowNum: number; cells: string[] }[] = [];

  for (let i = 0; i < rowNodes.length; i++) {
    const rowEl = rowNodes[i];
    const rowNum = Number(rowEl.getAttribute('r')) || i + 1;
    const cells: string[] = [];
    let nextSequentialCol = 0;

    for (let j = 0; j < rowEl.children.length; j++) {
      const cellEl = rowEl.children[j];
      if (cellEl.localName !== 'c') continue;

      const ref = cellEl.getAttribute('r');
      const colIdx = ref ? colRefToIndex(ref) : nextSequentialCol;
      nextSequentialCol = colIdx + 1;

      const cellType = cellEl.getAttribute('t') || '';
      const vEl = getDirectChildByLocalName(cellEl, 'v');
      const fEl = getDirectChildByLocalName(cellEl, 'f');
      const isEl = getDirectChildByLocalName(cellEl, 'is');

      let value = '';
      if (cellType === 's') {
        const ssIdx = Number(vEl?.textContent ?? '');
        value = Number.isFinite(ssIdx) && ssIdx >= 0 && ssIdx < sharedStrings.length
          ? sharedStrings[ssIdx]
          : '';
      } else if (cellType === 'inlineStr') {
        if (isEl) {
          const tNodes = isEl.getElementsByTagNameNS('*', 't');
          for (let k = 0; k < tNodes.length; k++) {
            value += tNodes[k].textContent ?? '';
          }
        }
      } else if (cellType === 'b') {
        value = vEl?.textContent === '1' ? 'TRUE' : 'FALSE';
      } else if (cellType === 'e') {
        value = '';
      } else {
        value = vEl?.textContent ?? '';
      }

      if (!value && fEl?.textContent) {
        value = tryEvaluateSimpleFormula(fEl.textContent, rowNum, cells);
      }

      cells[colIdx] = value;
    }

    rows.push({ rowNum, cells });
  }

  return rows;
}

// ============================================================================
// 3. RFC-4180 Multiline CSV Parser (supports quoted multiline prompts)
// ============================================================================

function detectCsvDelimiter(sample: string): string {
  // Inspect first non-empty line outside quotes
  let inQuotes = false;
  let commaCount = 0;
  let semiCount = 0;
  let tabCount = 0;

  for (let i = 0; i < sample.length; i++) {
    const ch = sample[i];
    if (ch === '"') {
      if (inQuotes && sample[i + 1] === '"') {
        i++;
      } else {
        inQuotes = !inQuotes;
      }
    } else if (!inQuotes) {
      if (ch === '\n' || ch === '\r') break;
      if (ch === ',') commaCount++;
      else if (ch === ';') semiCount++;
      else if (ch === '\t') tabCount++;
    }
  }

  if (tabCount > commaCount && tabCount > semiCount) return '\t';
  if (semiCount > commaCount) return ';';
  return ',';
}

export function parseCsvMatrix(csvText: string): { rowNum: number; cells: string[] }[] {
  const clean = csvText.replace(/^\uFEFF/, '');
  if (!clean.trim()) return [];
  const delimiter = detectCsvDelimiter(clean);

  const rows: { rowNum: number; cells: string[] }[] = [];
  let currentRow: string[] = [];
  let currentCell = '';
  let inQuotes = false;
  let rowNum = 1;

  for (let i = 0; i < clean.length; i++) {
    const ch = clean[i];
    if (inQuotes) {
      if (ch === '"') {
        if (i + 1 < clean.length && clean[i + 1] === '"') {
          currentCell += '"';
          i++;
        } else {
          inQuotes = false;
        }
      } else {
        currentCell += ch;
      }
    } else if (ch === '"') {
      inQuotes = true;
    } else if (ch === delimiter) {
      currentRow.push(currentCell);
      currentCell = '';
    } else if (ch === '\r' || ch === '\n') {
      if (ch === '\r' && clean[i + 1] === '\n') i++;
      currentRow.push(currentCell);
      if (currentRow.some((c) => c.trim().length > 0)) {
        rows.push({ rowNum, cells: currentRow });
      }
      rowNum++;
      currentRow = [];
      currentCell = '';
    } else {
      currentCell += ch;
    }
  }

  // Final cell/row
  currentRow.push(currentCell);
  if (currentRow.some((c) => c.trim().length > 0)) {
    rows.push({ rowNum, cells: currentRow });
  }

  return rows;
}

// ============================================================================
// 4. Column Detection & Schedule Row Extraction
// ============================================================================

interface ColumnMapping {
  headerRowIdx: number; // index in matrix array
  noAdegan: number;
  timestampNarasi: number;
  startCol: number;
  endCol: number;
  narasi: number;
  timestampVisual: number;
  deskripsi: number;
  namaGambar: number;
  namaVideo: number;
  durasiDetik: number;
}

function normalizeHeader(raw: string): string {
  return String(raw ?? '')
    .toLowerCase()
    .replace(/[\r\n]+/g, ' ')
    .replace(/[._/()\-:]+/g, ' ')
    .replace(/\s+/g, ' ')
    .trim();
}

function detectColumns(matrix: { rowNum: number; cells: string[] }[]): ColumnMapping | null {
  const maxScan = Math.min(matrix.length, 6);

  for (let r = 0; r < maxScan; r++) {
    const cells = matrix[r].cells;
    const mapping: ColumnMapping = {
      headerRowIdx: r,
      noAdegan: -1,
      timestampNarasi: -1,
      startCol: -1,
      endCol: -1,
      narasi: -1,
      timestampVisual: -1,
      deskripsi: -1,
      namaGambar: -1,
      namaVideo: -1,
      durasiDetik: -1,
    };

    cells.forEach((cell, idx) => {
      const h = normalizeHeader(cell);
      if (!h) return;

      if (
        mapping.timestampNarasi === -1 &&
        (h === 'timestamp narasi' ||
          h === 'timestamp vo' ||
          h === 'vo timestamp' ||
          h === 'waktu narasi' ||
          h === 'waktu vo' ||
          h === 'timestamp audio' ||
          h === 'narasi timestamp')
      ) {
        mapping.timestampNarasi = idx;
      } else if (
        mapping.timestampVisual === -1 &&
        (h === 'timestamp visual' || h === 'visual timestamp' || h === 'waktu visual')
      ) {
        mapping.timestampVisual = idx;
      } else if (
        mapping.namaGambar === -1 &&
        (h === 'nama gambar' ||
          h === 'filename gambar' ||
          h === 'file gambar' ||
          h === 'nama file gambar' ||
          h === 'image filename' ||
          h === 'image name' ||
          h === 'image file' ||
          h === 'gambar' ||
          h === 'image')
      ) {
        mapping.namaGambar = idx;
      } else if (
        mapping.namaVideo === -1 &&
        (h === 'nama video' ||
          h === 'filename video' ||
          h === 'file video' ||
          h === 'nama file video' ||
          h === 'video filename' ||
          h === 'video name' ||
          h === 'video file' ||
          h === 'video')
      ) {
        mapping.namaVideo = idx;
      } else if (
        mapping.durasiDetik === -1 &&
        (h === 'durasi detik' ||
          h === 'durasi' ||
          h === 'durasi s' ||
          h === 'duration' ||
          h === 'duration s' ||
          h === 'duration sec' ||
          h === 'duration seconds')
      ) {
        mapping.durasiDetik = idx;
      } else if (
        mapping.narasi === -1 &&
        (h === 'narasi' || h === 'teks' || h === 'kalimat' || h === 'script' || h === 'text' || h === 'vo')
      ) {
        mapping.narasi = idx;
      } else if (
        mapping.deskripsi === -1 &&
        (h === 'deskripsi adegan' || h === 'deskripsi' || h === 'description' || h === 'visual')
      ) {
        mapping.deskripsi = idx;
      } else if (
        mapping.noAdegan === -1 &&
        (h === 'no adegan' || h === 'no' || h === 'nomor' || h === 'shot' || h === 'urutan')
      ) {
        mapping.noAdegan = idx;
      } else if (mapping.startCol === -1 && (h === 'mulai' || h === 'start' || h === 'start time')) {
        mapping.startCol = idx;
      } else if (mapping.endCol === -1 && (h === 'selesai' || h === 'end' || h === 'end time')) {
        mapping.endCol = idx;
      }
    });

    // Secondary fallback: a generic "timestamp" column when timestampNarasi wasn't explicitly named
    if (mapping.timestampNarasi === -1) {
      cells.forEach((cell, idx) => {
        const h = normalizeHeader(cell);
        if (h === 'timestamp' && idx !== mapping.timestampVisual) {
          mapping.timestampNarasi = idx;
        }
      });
    }

    const hasMediaCol = mapping.namaGambar !== -1 || mapping.namaVideo !== -1;
    const hasTimingOrNarration =
      mapping.timestampNarasi !== -1 ||
      (mapping.startCol !== -1 && mapping.endCol !== -1) ||
      mapping.narasi !== -1;

    if (hasMediaCol && hasTimingOrNarration) {
      return mapping;
    }
  }

  return null;
}

export function parseTimestampRangeMs(
  raw: string
): { startMs: number; endMs: number } | null {
  const cleaned = String(raw ?? '').trim();
  if (!cleaned) return null;

  // Match separators: "-", "–", "—", " to ", " s/d ", " sd "
  const parts = cleaned.split(/\s*(?:–|—|-|\bto\b|\bs\/d\b|\bsd\b)\s*/i).filter(Boolean);
  if (parts.length < 2) return null;

  const startMs = parseTimeToMs(parts[0]);
  const endMs = parseTimeToMs(parts[1]);
  if (startMs === null || endMs === null || endMs <= startMs) return null;

  return { startMs, endMs };
}

function parseDurationSecondsToMs(raw: string): number | null {
  const cleaned = String(raw ?? '')
    .trim()
    .replace(/\s*(dtk|detik|sec|s)\s*$/i, '')
    .replace(',', '.');
  if (!cleaned) return null;
  const num = Number(cleaned);
  if (!Number.isFinite(num) || num <= 0) return null;
  return Math.round(num * 1000);
}

function sanitizeFilenameCell(raw: string): string {
  return String(raw ?? '')
    .trim()
    .replace(/^["'`]+|["'`]+$/g, '')
    .trim();
}

function isSummaryOrFooterCell(raw: string): boolean {
  const upper = String(raw ?? '').trim().toUpperCase();
  return (
    upper.startsWith('TOTAL') ||
    upper.startsWith('JUMLAH') ||
    upper.startsWith('SUBTOTAL') ||
    upper.startsWith('RINGKASAN')
  );
}

export function parseScheduleSheetFromMatrix(
  sheetName: string,
  matrix: { rowNum: number; cells: string[] }[]
): ParsedScheduleSheet {
  const mapping = detectColumns(matrix);
  if (!mapping) {
    return {
      name: sheetName,
      isValidSchedule: false,
      invalidReason: 'Tidak memiliki kolom jadwal visual (Nama Gambar/Video & Timestamp Narasi).',
      shots: [],
      voGroupCount: 0,
      totalDurationMs: 0,
      hasImageCol: false,
      hasVideoCol: false,
      hasDurationCol: false,
    };
  }

  const shots: ScheduleVisualShot[] = [];
  let lastNarrationRaw = '';
  let lastNarrationStart: number | null = null;
  let lastNarrationEnd: number | null = null;
  let lastNarrationText = '';

  const seenVoKeys = new Set<string>();
  let totalDurationMs = 0;

  for (let i = mapping.headerRowIdx + 1; i < matrix.length; i++) {
    const { rowNum, cells } = matrix[i];
    const firstNonEmpty = cells.find((c) => String(c ?? '').trim().length > 0) ?? '';
    if (!firstNonEmpty) continue;

    // Skip TOTAL / footer rows cleanly
    const colA = cells[0] ?? '';
    const colNo = mapping.noAdegan >= 0 ? (cells[mapping.noAdegan] ?? '') : colA;
    if (isSummaryOrFooterCell(colA) || isSummaryOrFooterCell(colNo)) continue;

    const imageFilename =
      mapping.namaGambar >= 0 ? sanitizeFilenameCell(cells[mapping.namaGambar] ?? '') : '';
    const videoFilename =
      mapping.namaVideo >= 0 ? sanitizeFilenameCell(cells[mapping.namaVideo] ?? '') : '';
    const visualRaw =
      mapping.timestampVisual >= 0 ? String(cells[mapping.timestampVisual] ?? '').trim() : '';

    // Parse narration timestamp (either combined range column or separate Mulai + Selesai columns)
    let narrationRaw = '';
    let narrationRange: { startMs: number; endMs: number } | null = null;

    if (mapping.timestampNarasi >= 0) {
      narrationRaw = String(cells[mapping.timestampNarasi] ?? '').trim();
      narrationRange = parseTimestampRangeMs(narrationRaw);
    } else if (mapping.startCol >= 0 && mapping.endCol >= 0) {
      const sRaw = String(cells[mapping.startCol] ?? '').trim();
      const eRaw = String(cells[mapping.endCol] ?? '').trim();
      const sMs = parseTimeToMs(sRaw);
      const eMs = parseTimeToMs(eRaw);
      if (sMs !== null && eMs !== null && eMs > sMs) {
        narrationRange = { startMs: sMs, endMs: eMs };
        narrationRaw = `${sRaw} - ${eRaw}`;
      }
    }

    const narrationTextRaw =
      mapping.narasi >= 0 ? String(cells[mapping.narasi] ?? '').trim() : '';

    // Skip rows that have neither media filenames nor valid narration timestamps
    if (!imageFilename && !videoFilename && !narrationRange) continue;

    // Support merged vertical cells in Excel: if row has media filename/visual timestamp
    // but blank narration timestamp, inherit from preceding row.
    if (narrationRange) {
      lastNarrationRaw = narrationRaw;
      lastNarrationStart = narrationRange.startMs;
      lastNarrationEnd = narrationRange.endMs;
      if (narrationTextRaw) lastNarrationText = narrationTextRaw;
    } else if (!narrationRaw && (imageFilename || videoFilename || visualRaw) && lastNarrationStart !== null) {
      narrationRaw = lastNarrationRaw;
      narrationRange = { startMs: lastNarrationStart, endMs: lastNarrationEnd! };
    }

    const effectiveNarrationText = narrationTextRaw || lastNarrationText;
    const visualRange = parseTimestampRangeMs(visualRaw);
    const parsedDurCol =
      mapping.durasiDetik >= 0 ? parseDurationSecondsToMs(cells[mapping.durasiDetik] ?? '') : null;
    const visualDur =
      visualRange !== null ? Math.max(100, visualRange.endMs - visualRange.startMs) : null;
    const durationMs = parsedDurCol ?? visualDur;

    const rawShotNo = mapping.noAdegan >= 0 ? Number(String(cells[mapping.noAdegan] ?? '').trim()) : NaN;
    const shotNo = Number.isFinite(rawShotNo) && rawShotNo > 0 ? Math.round(rawShotNo) : shots.length + 1;
    const description =
      mapping.deskripsi >= 0 ? String(cells[mapping.deskripsi] ?? '').trim() : '';

    shots.push({
      rowIndex: rowNum,
      sheetName,
      shotNo,
      narrationStartMs: narrationRange?.startMs ?? null,
      narrationEndMs: narrationRange?.endMs ?? null,
      narrationTimestampRaw: narrationRaw,
      narrationText: effectiveNarrationText,
      visualStartMs: visualRange?.startMs ?? null,
      visualEndMs: visualRange?.endMs ?? null,
      visualTimestampRaw: visualRaw,
      description,
      imageFilename,
      videoFilename,
      durationMs,
    });

    const voKey =
      narrationRange !== null
        ? `${narrationRange.startMs}-${narrationRange.endMs}`
        : effectiveNarrationText.toLowerCase().slice(0, 60);
    if (voKey) seenVoKeys.add(voKey);
    if (durationMs !== null) totalDurationMs += durationMs;
  }

  return {
    name: sheetName,
    isValidSchedule: shots.length > 0,
    invalidReason: shots.length === 0 ? 'Tidak ada baris adegan media yang ditemukan di sheet ini.' : undefined,
    shots,
    voGroupCount: seenVoKeys.size,
    totalDurationMs,
    hasImageCol: mapping.namaGambar !== -1,
    hasVideoCol: mapping.namaVideo !== -1,
    hasDurationCol: mapping.durasiDetik !== -1,
  };
}

// ============================================================================
// 5. Public Entrypoint: parseScheduleFile(file: File)
// ============================================================================

export async function parseXlsxBuffer(
  buffer: ArrayBuffer,
  filename: string
): Promise<ParsedScheduleWorkbook> {
  const entries = readZipCentralDirectory(buffer);

  const workbookXml = await extractZipEntryText(buffer, entries, 'xl/workbook.xml');
  const relsXml = await extractZipEntryText(buffer, entries, 'xl/_rels/workbook.xml.rels');
  if (!workbookXml || !relsXml) {
    throw new Error('File .xlsx tidak memiliki metadata workbook yang lengkap.');
  }

  const sharedStringsXml = await extractZipEntryText(buffer, entries, 'xl/sharedStrings.xml');
  const sharedStrings = parseSharedStringsXml(sharedStringsXml);

  // Build rId -> target path map
  const relsDoc = parseXmlDocument(relsXml);
  const relNodes = relsDoc.getElementsByTagNameNS('*', 'Relationship');
  const relMap = new Map<string, string>();
  for (let i = 0; i < relNodes.length; i++) {
    const rel = relNodes[i];
    const id = rel.getAttribute('Id');
    const target = rel.getAttribute('Target');
    if (id && target) {
      let cleanTarget = target.replace(/^\/+/, '').replace(/^\.\.\//, '');
      if (!cleanTarget.startsWith('xl/')) {
        cleanTarget = `xl/${cleanTarget.replace(/^\.\//, '')}`;
      }
      relMap.set(id, cleanTarget);
    }
  }

  // Enumerate sheets in workbook order
  const wbDoc = parseXmlDocument(workbookXml);
  const sheetNodes = wbDoc.getElementsByTagNameNS('*', 'sheet');
  const sheets: ParsedScheduleSheet[] = [];

  for (let i = 0; i < sheetNodes.length; i++) {
    const sheetEl = sheetNodes[i];
    const name = sheetEl.getAttribute('name') || `Sheet ${i + 1}`;
    const rId =
      sheetEl.getAttributeNS(
        'http://schemas.openxmlformats.org/officeDocument/2006/relationships',
        'id'
      ) ||
      sheetEl.getAttribute('r:id') ||
      sheetEl.getAttribute('id') ||
      '';

    const targetPath = relMap.get(rId);
    if (!targetPath) continue;

    const sheetXml = await extractZipEntryText(buffer, entries, targetPath);
    if (!sheetXml) continue;

    const matrix = parseWorksheetMatrix(sheetXml, sharedStrings);
    sheets.push(parseScheduleSheetFromMatrix(name, matrix));
  }

  if (sheets.length === 0) {
    throw new Error('Tidak ada sheet yang dapat dibaca dari file Excel ini.');
  }

  return {
    filename,
    fileKind: 'xlsx',
    sheets,
  };
}

export async function parseScheduleFile(file: File): Promise<ParsedScheduleWorkbook> {
  const lower = file.name.toLowerCase();
  if (lower.endsWith('.csv') || file.type === 'text/csv') {
    const text = await file.text();
    const matrix = parseCsvMatrix(text);
    const baseName = file.name.replace(/\.csv$/i, '') || 'CSV';
    const sheet = parseScheduleSheetFromMatrix(baseName, matrix);
    return {
      filename: file.name,
      fileKind: 'csv',
      sheets: [sheet],
    };
  }

  if (lower.endsWith('.xlsx')) {
    const buffer = await file.arrayBuffer();
    return parseXlsxBuffer(buffer, file.name);
  }

  throw new Error(
    'Format file tidak didukung. Gunakan file Excel (.xlsx) atau CSV (.csv).'
  );
}
