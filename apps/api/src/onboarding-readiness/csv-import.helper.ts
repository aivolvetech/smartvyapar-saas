import { BadRequestException } from '@nestjs/common';

export const MAX_CSV_BYTES = 2 * 1024 * 1024; // 2 MB
export const MAX_CSV_ROWS = 500;

export interface ParsedCsvResult {
  headers: string[];
  rows: Array<{ rowNumber: number; values: Record<string, string> }>;
}

/**
 * Normalizes CSV header names to snake_case lowercase identifiers.
 */
export function normalizeCsvHeader(header: string): string {
  return header
    .replace(/^\uFEFF/, '')
    .trim()
    .toLowerCase()
    .replace(/[\s-]+/g, '_');
}

/**
 * Neutralizes spreadsheet formula injection prefixes on exported CSV cells.
 */
export function sanitizeCsvCell(value: unknown): string {
  const str = String(value ?? '');
  const safe = /^[=+\-@\t\r]/.test(str) ? `'${str}` : str;
  if (/[",\r\n]/.test(safe)) {
    return `"${safe.replace(/"/g, '""')}"`;
  }
  return safe;
}

/**
 * Parses RFC 4180 CSV text with strict byte and row bounds.
 * Rejects empty files, duplicate headers, and oversized payloads.
 */
export function parseCsvText(
  csvText: string,
  options?: { maxBytes?: number; maxRows?: number }
): ParsedCsvResult {
  const maxBytes = options?.maxBytes ?? MAX_CSV_BYTES;
  const maxRows = options?.maxRows ?? MAX_CSV_ROWS;

  if (typeof csvText !== 'string') {
    throw new BadRequestException('csvText must be a string');
  }

  const byteLen = Buffer.byteLength(csvText, 'utf8');
  if (byteLen === 0) {
    throw new BadRequestException('CSV payload is empty');
  }
  if (byteLen > maxBytes) {
    throw new BadRequestException(`CSV payload exceeds maximum size of ${maxBytes} bytes`);
  }

  const cleaned = csvText.replace(/^\uFEFF/, '');
  const rawRows: string[][] = [];
  let currentRow: string[] = [];
  let currentField = '';
  let inQuotes = false;

  for (let i = 0; i < cleaned.length; i++) {
    const ch = cleaned[i];
    const next = cleaned[i + 1];

    if (inQuotes) {
      if (ch === '"') {
        if (next === '"') {
          currentField += '"';
          i++;
        } else {
          inQuotes = false;
        }
      } else {
        currentField += ch;
      }
      continue;
    }

    if (ch === '"') {
      if (currentField.length > 0) {
        throw new BadRequestException('Unexpected quote inside unquoted CSV field');
      }
      inQuotes = true;
    } else if (ch === ',') {
      currentRow.push(currentField);
      currentField = '';
    } else if (ch === '\r' && next === '\n') {
      currentRow.push(currentField);
      rawRows.push(currentRow);
      currentRow = [];
      currentField = '';
      i++;
    } else if (ch === '\n' || ch === '\r') {
      currentRow.push(currentField);
      rawRows.push(currentRow);
      currentRow = [];
      currentField = '';
    } else {
      currentField += ch;
    }
  }

  if (inQuotes) {
    throw new BadRequestException('Unterminated quoted field in CSV payload');
  }

  if (currentField.length > 0 || currentRow.length > 0) {
    currentRow.push(currentField);
    rawRows.push(currentRow);
  }

  const nonEmptyRows = rawRows.filter((r) => r.some((cell) => cell.trim() !== ''));
  if (nonEmptyRows.length < 2) {
    throw new BadRequestException('CSV must contain a header row and at least one data row');
  }

  const headers = nonEmptyRows[0]!.map(normalizeCsvHeader);
  if (headers.some((h) => !h)) {
    throw new BadRequestException('CSV header row contains an empty column name');
  }
  const seenHeaders = new Set<string>();
  for (const h of headers) {
    if (seenHeaders.has(h)) {
      throw new BadRequestException(`Duplicate CSV header column: ${h}`);
    }
    seenHeaders.add(h);
  }

  const dataRows = nonEmptyRows.slice(1);
  if (dataRows.length > maxRows) {
    throw new BadRequestException(`CSV exceeds maximum of ${maxRows} data rows per import`);
  }

  const rows = dataRows.map((cells, idx) => {
    const values: Record<string, string> = {};
    for (let col = 0; col < headers.length; col++) {
      values[headers[col]!] = (cells[col] ?? '').trim();
    }
    return {
      rowNumber: idx + 2,
      values
    };
  });

  return { headers, rows };
}

export function parseCsvBoolean(raw: string | undefined, defaultValue = false): boolean {
  if (!raw || raw.trim() === '') return defaultValue;
  const normalized = raw.trim().toLowerCase();
  if (['true', '1', 'yes', 'y'].includes(normalized)) return true;
  if (['false', '0', 'no', 'n'].includes(normalized)) return false;
  throw new BadRequestException(`Invalid boolean value: ${raw}`);
}
