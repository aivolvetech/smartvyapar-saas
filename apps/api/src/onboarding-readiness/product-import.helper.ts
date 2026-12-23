import { BadRequestException } from '@nestjs/common';
import { createHash } from 'node:crypto';
import { formatScaledDecimal, parseDecimalScaled } from '@sv/shared-types';

export function importMasterCode(label: string, max: number): string {
  const normalized = label.trim().replace(/\s+/g, '_').toUpperCase();
  if (!normalized) throw new BadRequestException('Master code or name is required');
  return normalized.length <= max
    ? normalized
    : normalized.slice(0, max - 9) +
        '_' +
        createHash('sha256').update(normalized).digest('hex').slice(0, 8);
}
/** Only interpret explicit numeric rates or GST-prefixed numeric codes; never guess a tax rate. */
export function parseImportedGst(value: string): string | null {
  const match = /^(?:GST[ _-]*)?(\d{1,3}(?:\.\d{1,4})?)\s*%?$/i.exec(value.trim());
  if (!match) return null;
  const rate = parseDecimalScaled(match[1]!, 4);
  if (rate > 1000000n) throw new BadRequestException('GST must be between 0 and 100 percent');
  return formatScaledDecimal(rate, 4, 4);
}
export function matchImportedMaster<T extends { id: string; code: string; name: string }>(
  rows: T[],
  value: string
): T | undefined {
  const norm = value.trim().toLowerCase().replace(/\s+/g, ' ');
  const code = norm.replace(/\s+/g, '_');
  const matches = rows.filter(
    (row) =>
      row.code.trim().toLowerCase().replace(/\s+/g, '_') === code ||
      row.name.trim().toLowerCase().replace(/\s+/g, ' ') === norm
  );
  if (matches.length > 1) throw new BadRequestException('Ambiguous master value: ' + value);
  return matches[0];
}
