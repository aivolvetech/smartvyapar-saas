import { BadRequestException } from '@nestjs/common';
import zlib from 'node:zlib';

export const MAX_XLSX_BYTES = 4 * 1024 * 1024;
export const MAX_UNCOMPRESSED_XLSX_BYTES = 16 * 1024 * 1024;
export const MAX_XLSX_ENTRIES = 64;
export const MAX_XLSX_ROWS = 2000;
export const MAX_SHARED_STRINGS = 100_000;
export const MAX_CELLS_PER_SHEET = 100_000;

function assertSafeXml(xml: string, label: string): void {
  if (/<!(?:DOCTYPE|ENTITY)\b/i.test(xml)) {
    throw new BadRequestException(`Unsafe XML construct rejected in ${label}`);
  }
}

export interface ParsedSpreadsheetResult {
  sheetNames: string[];
  selectedSheet: string;
  headers: string[];
  rawHeaders: string[];
  rows: Array<{ rowNumber: number; values: Record<string, string> }>;
}

const crcTable = new Uint32Array(256);
for (let n = 0; n < 256; n++) {
  let c = n;
  for (let k = 0; k < 8; k++) c = c & 1 ? 0xedb88320 ^ (c >>> 1) : c >>> 1;
  crcTable[n] = c >>> 0;
}

function crc32(buf: Buffer): number {
  let c = 0xffffffff;
  for (let i = 0; i < buf.length; i++) c = crcTable[(c ^ buf[i]!) & 0xff]! ^ (c >>> 8);
  return (c ^ 0xffffffff) >>> 0;
}

function escapeXml(value: string): string {
  return String(value)
    .replace(/&/g, '&amp;')
    .replace(/</g, '&lt;')
    .replace(/>/g, '&gt;')
    .replace(/"/g, '&quot;')
    .replace(/'/g, '&apos;');
}

function decodeXmlEntities(value: string): string {
  return value
    .replace(/&lt;/g, '<')
    .replace(/&gt;/g, '>')
    .replace(/&quot;/g, '"')
    .replace(/&apos;/g, "'")
    .replace(/&amp;/g, '&');
}

function normalizeHeader(header: string): string {
  return header
    .replace(/^\uFEFF/, '')
    .trim()
    .toLowerCase()
    .replace(/[\s-]+/g, '_');
}

function readZipEntries(buffer: Buffer): Map<string, Buffer> {
  if (buffer.length > MAX_XLSX_BYTES) {
    throw new BadRequestException(`XLSX file exceeds maximum size of ${MAX_XLSX_BYTES} bytes`);
  }
  const entries = new Map<string, Buffer>();
  let offset = 0;
  let totalUncompressed = 0;

  while (offset + 30 <= buffer.length) {
    const sig = buffer.readUInt32LE(offset);
    if (sig !== 0x04034b50) break;
    if (entries.size >= MAX_XLSX_ENTRIES) {
      throw new BadRequestException('XLSX archive contains too many entries');
    }

    const flags = buffer.readUInt16LE(offset + 6);
    const method = buffer.readUInt16LE(offset + 8);
    const compressedSize = buffer.readUInt32LE(offset + 18);
    const nameLen = buffer.readUInt16LE(offset + 26);
    const extraLen = buffer.readUInt16LE(offset + 28);
    const dataStart = offset + 30 + nameLen + extraLen;

    if ((flags & 0x08) !== 0) {
      throw new BadRequestException('Streaming ZIP data descriptors are not supported; re-save the XLSX file');
    }
    if (dataStart + compressedSize > buffer.length) {
      throw new BadRequestException('Corrupted XLSX ZIP entry');
    }

    const name = buffer.subarray(offset + 30, offset + 30 + nameLen).toString('utf8');
    if (!name || name.includes('..') || name.startsWith('/') || name.includes('\\') || name.includes('\0')) {
      throw new BadRequestException('Unsafe ZIP entry path rejected');
    }
    const compressed = buffer.subarray(dataStart, dataStart + compressedSize);
    let data: Buffer;
    if (method === 0) {
      data = compressed;
    } else if (method === 8) {
      data = zlib.inflateRawSync(compressed, { maxOutputLength: MAX_UNCOMPRESSED_XLSX_BYTES });
    } else {
      throw new BadRequestException(`Unsupported XLSX compression method: ${method}`);
    }

    totalUncompressed += data.length;
    if (totalUncompressed > MAX_UNCOMPRESSED_XLSX_BYTES) {
      throw new BadRequestException('XLSX uncompressed size exceeds safety limit');
    }
    entries.set(name, data);
    offset = dataStart + compressedSize;
  }

  if (entries.size === 0) {
    throw new BadRequestException('Invalid XLSX file: no ZIP entries found');
  }
  return entries;
}

function colLettersToIndex(col: string): number {
  let idx = 0;
  for (let i = 0; i < col.length; i++) {
    idx = idx * 26 + (col.charCodeAt(i) - 64);
  }
  return idx - 1;
}

function indexToColLetters(idx: number): string {
  let n = idx + 1;
  let out = '';
  while (n > 0) {
    const rem = (n - 1) % 26;
    out = String.fromCharCode(65 + rem) + out;
    n = Math.floor((n - 1) / 26);
  }
  return out;
}

function parseSharedStrings(xml: string | undefined): string[] {
  if (!xml) return [];
  assertSafeXml(xml, 'sharedStrings.xml');
  const items: string[] = [];
  const siRegex = /<si\b[^>]*>([\s\S]*?)<\/si>/g;
  let m: RegExpExecArray | null;
  while ((m = siRegex.exec(xml)) !== null) {
    if (items.length >= MAX_SHARED_STRINGS) {
      throw new BadRequestException(`XLSX exceeds maximum of ${MAX_SHARED_STRINGS} shared strings`);
    }
    const parts: string[] = [];
    const tRegex = /<t\b[^>]*>([\s\S]*?)<\/t>/g;
    let tm: RegExpExecArray | null;
    while ((tm = tRegex.exec(m[1]!)) !== null) {
      parts.push(decodeXmlEntities(tm[1]!));
    }
    items.push(parts.join(''));
  }
  return items;
}

export function parseXlsxBase64(base64Content: string, requestedSheetName?: string): ParsedSpreadsheetResult {
  const cleaned = base64Content.replace(/^data:[^;]+;base64,/, '').trim();
  if (!cleaned) {
    throw new BadRequestException('XLSX payload is empty');
  }
  const buffer = Buffer.from(cleaned, 'base64');
  const entries = readZipEntries(buffer);

  const workbookXml = entries.get('xl/workbook.xml')?.toString('utf8');
  if (!workbookXml) {
    throw new BadRequestException('Invalid XLSX file: missing xl/workbook.xml');
  }
  assertSafeXml(workbookXml, 'workbook.xml');
  const relsXml = entries.get('xl/_rels/workbook.xml.rels')?.toString('utf8') ?? '';
  if (relsXml) assertSafeXml(relsXml, 'workbook.xml.rels');
  const relMap = new Map<string, string>();
  const relRegex = /<Relationship\b[^>]*Id="([^"]+)"[^>]*Target="([^"]+)"/g;
  let rm: RegExpExecArray | null;
  while ((rm = relRegex.exec(relsXml)) !== null) {
    const target = rm[2]!.startsWith('/') ? rm[2]!.slice(1) : `xl/${rm[2]!}`;
    relMap.set(rm[1]!, target);
  }

  const sheets: Array<{ name: string; target: string }> = [];
  const sheetRegex = /<sheet\b[^>]*name="([^"]+)"[^>]*r:id="([^"]+)"/g;
  let sm: RegExpExecArray | null;
  while ((sm = sheetRegex.exec(workbookXml)) !== null) {
    const target = relMap.get(sm[2]!);
    if (target) sheets.push({ name: decodeXmlEntities(sm[1]!), target });
  }
  if (sheets.length === 0) {
    throw new BadRequestException('No worksheets found in XLSX file');
  }

  const selected = requestedSheetName
    ? sheets.find((s) => s.name.toLowerCase() === requestedSheetName.toLowerCase())
    : sheets[0];
  if (!selected) {
    throw new BadRequestException(`Worksheet not found: ${requestedSheetName}`);
  }

  const sheetXml = entries.get(selected.target)?.toString('utf8');
  if (!sheetXml) {
    throw new BadRequestException(`Worksheet XML missing for ${selected.name}`);
  }
  assertSafeXml(sheetXml, selected.name);

  const sharedStrings = parseSharedStrings(entries.get('xl/sharedStrings.xml')?.toString('utf8'));
  const matrix: string[][] = [];
  let cellCount = 0;
  const rowRegex = /<row\b[^>]*>([\s\S]*?)<\/row>/g;
  let rowMatch: RegExpExecArray | null;

  while ((rowMatch = rowRegex.exec(sheetXml)) !== null) {
    const rowCells: string[] = [];
    const cellRegex = /<c\b([^>]*)>([\s\S]*?)<\/c>/g;
    let cm: RegExpExecArray | null;
    while ((cm = cellRegex.exec(rowMatch[1]!)) !== null) {
      cellCount++;
      if (cellCount > MAX_CELLS_PER_SHEET) {
        throw new BadRequestException(`Worksheet exceeds maximum of ${MAX_CELLS_PER_SHEET} cells`);
      }
      const attrs = cm[1]!;
      const body = cm[2]!;
      const refMatch = attrs.match(/\br="([A-Z]+)\d+"/);
      const typeMatch = attrs.match(/\bt="([^"]+)"/);
      const colIdx = refMatch ? colLettersToIndex(refMatch[1]!) : rowCells.length;
      const cellType = typeMatch?.[1] ?? 'n';

      let value = '';
      if (cellType === 'inlineStr') {
        const tMatch = body.match(/<t\b[^>]*>([\s\S]*?)<\/t>/);
        value = tMatch ? decodeXmlEntities(tMatch[1]!) : '';
      } else {
        const vMatch = body.match(/<v\b[^>]*>([\s\S]*?)<\/v>/);
        const rawVal = vMatch ? decodeXmlEntities(vMatch[1]!) : '';
        if (cellType === 's') {
          value = sharedStrings[Number(rawVal)] ?? '';
        } else if (cellType === 'b') {
          value = rawVal === '1' ? 'true' : 'false';
        } else {
          value = rawVal;
        }
      }
      rowCells[colIdx] = value.trim();
    }
    if (rowCells.some((c) => (c ?? '').trim() !== '')) {
      matrix.push(rowCells);
    }
  }

  if (matrix.length < 2) {
    throw new BadRequestException('Selected worksheet must contain a header row and at least one data row');
  }
  if (matrix.length - 1 > MAX_XLSX_ROWS) {
    throw new BadRequestException(`XLSX exceeds maximum of ${MAX_XLSX_ROWS} data rows per import`);
  }

  const rawHeaders = matrix[0]!.map((h) => (h ?? '').trim());
  const headers = rawHeaders.map(normalizeHeader);
  if (headers.some((h) => !h)) {
    throw new BadRequestException('XLSX header row contains an empty column name');
  }
  const seen = new Set<string>();
  for (const h of headers) {
    if (seen.has(h)) throw new BadRequestException(`Duplicate XLSX header column: ${h}`);
    seen.add(h);
  }

  const rows = matrix.slice(1).map((cells, idx) => {
    const values: Record<string, string> = {};
    for (let c = 0; c < headers.length; c++) {
      values[headers[c]!] = (cells[c] ?? '').trim();
    }
    return { rowNumber: idx + 2, values };
  });

  return {
    sheetNames: sheets.map((s) => s.name),
    selectedSheet: selected.name,
    headers,
    rawHeaders,
    rows
  };
}

export function buildXlsxBuffer(sheetName: string, rows: string[][]): Buffer {
  const safeSheet = escapeXml(sheetName.slice(0, 31) || 'Sheet1');
  const sheetRows = rows
    .map((cells, rIdx) => {
      const rNum = rIdx + 1;
      const cXml = cells
        .map((val, cIdx) => {
          const text = String(val ?? '');
          const safe = /^[=+\-@\t\r]/.test(text) ? `'${text}` : text;
          return `<c r="${indexToColLetters(cIdx)}${rNum}" t="inlineStr"><is><t xml:space="preserve">${escapeXml(safe)}</t></is></c>`;
        })
        .join('');
      return `<row r="${rNum}">${cXml}</row>`;
    })
    .join('');

  const sheetXml = `<?xml version="1.0" encoding="UTF-8" standalone="yes"?>
<worksheet xmlns="http://schemas.openxmlformats.org/spreadsheetml/2006/main"><sheetData>${sheetRows}</sheetData></worksheet>`;
  const workbookXml = `<?xml version="1.0" encoding="UTF-8" standalone="yes"?>
<workbook xmlns="http://schemas.openxmlformats.org/spreadsheetml/2006/main" xmlns:r="http://schemas.openxmlformats.org/officeDocument/2006/relationships"><sheets><sheet name="${safeSheet}" sheetId="1" r:id="rId1"/></sheets></workbook>`;
  const workbookRels = `<?xml version="1.0" encoding="UTF-8" standalone="yes"?>
<Relationships xmlns="http://schemas.openxmlformats.org/package/2006/relationships"><Relationship Id="rId1" Type="http://schemas.openxmlformats.org/officeDocument/2006/relationships/worksheet" Target="worksheets/sheet1.xml"/></Relationships>`;
  const rootRels = `<?xml version="1.0" encoding="UTF-8" standalone="yes"?>
<Relationships xmlns="http://schemas.openxmlformats.org/package/2006/relationships"><Relationship Id="rId1" Type="http://schemas.openxmlformats.org/officeDocument/2006/relationships/officeDocument" Target="xl/workbook.xml"/></Relationships>`;
  const contentTypes = `<?xml version="1.0" encoding="UTF-8" standalone="yes"?>
<Types xmlns="http://schemas.openxmlformats.org/package/2006/content-types"><Default Extension="rels" ContentType="application/vnd.openxmlformats-openxmlformats-officedocument.package.relationships+xml"/><Default Extension="xml" ContentType="application/xml"/><Override PartName="/xl/workbook.xml" ContentType="application/vnd.openxmlformats-officedocument.spreadsheetml.sheet.main+xml"/><Override PartName="/xl/worksheets/sheet1.xml" ContentType="application/vnd.openxmlformats-officedocument.spreadsheetml.worksheet+xml"/></Types>`;

  const zipEntries = [
    { name: '[Content_Types].xml', data: Buffer.from(contentTypes.replace('openxmlformats-openxmlformats-officedocument', 'openxmlformats'), 'utf8') },
    { name: '_rels/.rels', data: Buffer.from(rootRels, 'utf8') },
    { name: 'xl/workbook.xml', data: Buffer.from(workbookXml, 'utf8') },
    { name: 'xl/_rels/workbook.xml.rels', data: Buffer.from(workbookRels, 'utf8') },
    { name: 'xl/worksheets/sheet1.xml', data: Buffer.from(sheetXml, 'utf8') }
  ];

  const localParts: Buffer[] = [];
  const centralParts: Buffer[] = [];
  let offset = 0;

  for (const entry of zipEntries) {
    const compressed = zlib.deflateRawSync(entry.data);
    const nameBuf = Buffer.from(entry.name, 'utf8');
    const crc = crc32(entry.data);

    const local = Buffer.alloc(30 + nameBuf.length);
    local.writeUInt32LE(0x04034b50, 0);
    local.writeUInt16LE(20, 4);
    local.writeUInt16LE(8, 8);
    local.writeUInt32LE(crc, 14);
    local.writeUInt32LE(compressed.length, 18);
    local.writeUInt32LE(entry.data.length, 22);
    local.writeUInt16LE(nameBuf.length, 26);
    nameBuf.copy(local, 30);
    localParts.push(local, compressed);

    const central = Buffer.alloc(46 + nameBuf.length);
    central.writeUInt32LE(0x02014b50, 0);
    central.writeUInt16LE(20, 4);
    central.writeUInt16LE(20, 6);
    central.writeUInt16LE(8, 10);
    central.writeUInt32LE(crc, 16);
    central.writeUInt32LE(compressed.length, 20);
    central.writeUInt32LE(entry.data.length, 24);
    central.writeUInt16LE(nameBuf.length, 28);
    central.writeUInt32LE(offset, 42);
    nameBuf.copy(central, 46);
    centralParts.push(central);
    offset += local.length + compressed.length;
  }

  const centralSize = centralParts.reduce((s, b) => s + b.length, 0);
  const eocd = Buffer.alloc(22);
  eocd.writeUInt32LE(0x06054b50, 0);
  eocd.writeUInt16LE(zipEntries.length, 8);
  eocd.writeUInt16LE(zipEntries.length, 10);
  eocd.writeUInt32LE(centralSize, 12);
  eocd.writeUInt32LE(offset, 16);

  return Buffer.concat([...localParts, ...centralParts, eocd]);
}
