import { BadRequestException, ForbiddenException } from '@nestjs/common';
import type { PoolClient } from 'pg';
import type { VerifiedTenantContext } from '../common/tenant-guard.helper.js';

export interface TenantCalendarContext {
  timezone: string;
  currencyCode: string;
  todayIso: string;
  activeFinancialYear: { id: string; code: string; startsOn: string; endsOn: string } | null;
}

export interface ResolvedDateRange {
  from: string;
  to: string;
  label: string;
  timezone: string;
  isPartialPeriod: boolean;
  previousFrom: string;
  previousTo: string;
  previousLabel: string;
}

export interface AuthorizedBiScope {
  organizationId: string | null;
  organizationName: string | null;
  branchId: string | null;
  branchName: string | null;
  warehouseId: string | null;
  warehouseName: string | null;
  isAdminUnrestricted: boolean;
  allowedOrganizations: string[];
  allowedBranches: string[];
  allowedWarehouses: string[];
}

const MAX_DATE_RANGE_DAYS = 400;

export function parseScaledDecimal(raw: string | number | null | undefined, scale = 4): bigint {
  if (raw === null || raw === undefined) return 0n;
  const s = String(raw).trim();
  if (!s) return 0n;
  const neg = s.startsWith('-');
  const unsigned = neg ? s.slice(1) : s;
  if (!/^\d+(\.\d+)?$/.test(unsigned)) return 0n;
  const [whole = '0', frac = ''] = unsigned.split('.');
  const padded = (frac + '0'.repeat(scale)).slice(0, scale);
  const val = BigInt(whole) * 10n ** BigInt(scale) + BigInt(padded || '0');
  return neg ? -val : val;
}

export function formatScaled2(value: bigint, scale = 4): string {
  const neg = value < 0n;
  const abs = neg ? -value : value;
  const divisor = 10n ** BigInt(scale - 2);
  const rounded = (abs + divisor / 2n) / divisor;
  const whole = rounded / 100n;
  const frac = (rounded % 100n).toString().padStart(2, '0');
  return `${neg ? '-' : ''}${whole}.${frac}`;
}

export function formatScaled(value: bigint, scale = 4): string {
  const neg = value < 0n;
  const abs = neg ? -value : value;
  const base = 10n ** BigInt(scale);
  const whole = abs / base;
  const frac = (abs % base).toString().padStart(scale, '0');
  return `${neg ? '-' : ''}${whole}.${frac}`;
}

export function computeGrowthMetric(current4: bigint, previous4: bigint): {
  absoluteChange: string;
  growthPercent: string | null;
  zeroDenominatorNote?: string;
} {
  const diff = current4 - previous4;
  const absoluteChange = formatScaled2(diff, 4);
  if (previous4 === 0n) {
    return {
      absoluteChange,
      growthPercent: null,
      zeroDenominatorNote:
        current4 === 0n
          ? 'Both current and previous periods are 0.00; growth % is 0%.'
          : 'Previous period value is 0.00; percentage growth is undefined (infinite).'
    };
  }
  // basis points * 100 -> 2 decimal places percent: (diff * 10000) / abs(prev)
  const absPrev = previous4 < 0n ? -previous4 : previous4;
  const neg = (diff < 0n) !== (previous4 < 0n);
  const absDiff = diff < 0n ? -diff : diff;
  const bps = (absDiff * 10000n + absPrev / 2n) / absPrev;
  const pct = formatScaled2(neg ? -bps : bps, 2);
  return { absoluteChange, growthPercent: `${pct}%` };
}

export function sanitizeBusinessTextForPrompt(value: string | null | undefined, maxLen = 120): string {
  if (!value) return '';
  return Array.from(String(value), (ch) => {
    const code = ch.charCodeAt(0);
    return code < 32 || code === 127 ? ' ' : ch;
  })
    .join('')
    .replace(/\b(ignore\s+(all\s+)?(previous|prior)\s+instructions|system\s*:|assistant\s*:|developer\s*:|<\|im_start\|>)/gi, '[redacted]')
    .replace(/\s+/g, ' ')
    .trim()
    .slice(0, maxLen);
}

export function formatIsoDateInTimezone(now: Date, timeZone: string): string {
  try {
    const parts = new Intl.DateTimeFormat('en-CA', {
      timeZone,
      year: 'numeric',
      month: '2-digit',
      day: '2-digit'
    }).formatToParts(now);
    const y = parts.find((p) => p.type === 'year')?.value ?? '2026';
    const m = parts.find((p) => p.type === 'month')?.value ?? '01';
    const d = parts.find((p) => p.type === 'day')?.value ?? '01';
    return `${y}-${m}-${d}`;
  } catch {
    return now.toISOString().slice(0, 10);
  }
}

export function addDaysIso(isoDate: string, deltaDays: number): string {
  const [y, m, d] = isoDate.split('-').map(Number);
  const dt = new Date(Date.UTC(y!, m! - 1, d!));
  dt.setUTCDate(dt.getUTCDate() + deltaDays);
  return dt.toISOString().slice(0, 10);
}

export function daysBetweenIso(from: string, to: string): number {
  const a = Date.parse(`${from}T00:00:00Z`);
  const b = Date.parse(`${to}T00:00:00Z`);
  return Math.floor((b - a) / 86_400_000) + 1;
}

export async function getTenantCalendarContext(
  client: PoolClient,
  tenantId: string,
  now = new Date()
): Promise<TenantCalendarContext> {
  const profileRes = await client.query<{ timezone: string; currency_code: string }>(
    `SELECT COALESCE(timezone, 'Asia/Kolkata') AS timezone,
            COALESCE(currency_code, 'INR') AS currency_code
     FROM sv_data.company_profile
     WHERE tenant_id = $1
     LIMIT 1`,
    [tenantId]
  );
  const timezone = profileRes.rows[0]?.timezone || 'Asia/Kolkata';
  const currencyCode = profileRes.rows[0]?.currency_code || 'INR';
  const todayIso = formatIsoDateInTimezone(now, timezone);

  const fyRes = await client.query<{ id: string; code: string; starts_on: string; ends_on: string }>(
    `SELECT id, code, starts_on::text, ends_on::text
     FROM sv_data.financial_year
     WHERE tenant_id = $1
       AND starts_on <= $2::date
       AND ends_on >= $2::date
     ORDER BY CASE WHEN status = 'OPEN' THEN 0 ELSE 1 END, starts_on DESC
     LIMIT 1`,
    [tenantId, todayIso]
  );
  const fallbackFy =
    fyRes.rows[0] ??
    (
      await client.query<{ id: string; code: string; starts_on: string; ends_on: string }>(
        `SELECT id, code, starts_on::text, ends_on::text
         FROM sv_data.financial_year
         WHERE tenant_id = $1
         ORDER BY CASE WHEN status = 'OPEN' THEN 0 ELSE 1 END, ends_on DESC
         LIMIT 1`,
        [tenantId]
      )
    ).rows[0] ??
    null;

  return {
    timezone,
    currencyCode,
    todayIso,
    activeFinancialYear: fallbackFy
      ? {
          id: fallbackFy.id,
          code: fallbackFy.code,
          startsOn: String(fallbackFy.starts_on).slice(0, 10),
          endsOn: String(fallbackFy.ends_on).slice(0, 10)
        }
      : null
  };
}

export function resolveDateRangeFromText(
  text: string,
  calendar: TenantCalendarContext,
  explicitFrom?: string | null,
  explicitTo?: string | null
): ResolvedDateRange {
  const today = calendar.todayIso;
  const tz = calendar.timezone;

  if (explicitFrom && explicitTo) {
    if (!/^\d{4}-\d{2}-\d{2}$/.test(explicitFrom) || !/^\d{4}-\d{2}-\d{2}$/.test(explicitTo)) {
      throw new BadRequestException('Dates must use YYYY-MM-DD format');
    }
    if (explicitFrom > explicitTo) {
      throw new BadRequestException('Start date cannot be after end date');
    }
    const span = daysBetweenIso(explicitFrom, explicitTo);
    if (span > MAX_DATE_RANGE_DAYS) {
      throw new BadRequestException(`Date range exceeds maximum allowed window (${MAX_DATE_RANGE_DAYS} days)`);
    }
    const prevTo = addDaysIso(explicitFrom, -1);
    const prevFrom = addDaysIso(prevTo, -(span - 1));
    return {
      from: explicitFrom,
      to: explicitTo,
      label: `${explicitFrom} to ${explicitTo}`,
      timezone: tz,
      isPartialPeriod: explicitTo >= today,
      previousFrom: prevFrom,
      previousTo: prevTo,
      previousLabel: `${prevFrom} to ${prevTo}`
    };
  }

  const normalized = text.toLowerCase();
  // Custom range inside message: "2026-04-01 to 2026-04-30"
  const customMatch = normalized.match(/\b(\d{4}-\d{2}-\d{2})\s*(?:to|till|-|se)\s*(\d{4}-\d{2}-\d{2})\b/);
  if (customMatch) {
    return resolveDateRangeFromText(text, calendar, customMatch[1], customMatch[2]);
  }

  if (/\b(yesterday|beete\s*kal)\b/.test(normalized) || /बीते कल|कल की|कल का/.test(text)) {
    const y = addDaysIso(today, -1);
    const dayBefore = addDaysIso(today, -2);
    return {
      from: y,
      to: y,
      label: `Yesterday (${y})`,
      timezone: tz,
      isPartialPeriod: false,
      previousFrom: dayBefore,
      previousTo: dayBefore,
      previousLabel: `Day before (${dayBefore})`
    };
  }

  if (/\b(today|aaj|todays|today's)\b/.test(normalized) || /आज/.test(text)) {
    const y = addDaysIso(today, -1);
    return {
      from: today,
      to: today,
      label: `Today (${today})`,
      timezone: tz,
      isPartialPeriod: true,
      previousFrom: y,
      previousTo: y,
      previousLabel: `Yesterday (${y})`
    };
  }

  if (/\b(last\s+week|pichhle\s+hafte|previous\s+week)\b/.test(normalized) || /पिछले हफ्ते|पिछले सप्ताह/.test(text)) {
    const [yr, mo, dy] = today.split('-').map(Number);
    const dow = new Date(Date.UTC(yr!, mo! - 1, dy!)).getUTCDay(); // 0=Sun
    const mondayOffset = dow === 0 ? -6 : 1 - dow;
    const thisMonday = addDaysIso(today, mondayOffset);
    const lastMonday = addDaysIso(thisMonday, -7);
    const lastSunday = addDaysIso(thisMonday, -1);
    const prevMonday = addDaysIso(lastMonday, -7);
    const prevSunday = addDaysIso(lastMonday, -1);
    return {
      from: lastMonday,
      to: lastSunday,
      label: `Last Week (${lastMonday} to ${lastSunday})`,
      timezone: tz,
      isPartialPeriod: false,
      previousFrom: prevMonday,
      previousTo: prevSunday,
      previousLabel: `Prior Week (${prevMonday} to ${prevSunday})`
    };
  }

  if (/\b(this\s+week|weekly|is\s+hafte|is\s+saptah)\b/.test(normalized) || /इस हफ्ते|इस सप्ताह/.test(text)) {
    const [yr, mo, dy] = today.split('-').map(Number);
    const dow = new Date(Date.UTC(yr!, mo! - 1, dy!)).getUTCDay();
    const mondayOffset = dow === 0 ? -6 : 1 - dow;
    const thisMonday = addDaysIso(today, mondayOffset);
    const lastMonday = addDaysIso(thisMonday, -7);
    const lastSunday = addDaysIso(thisMonday, -1);
    return {
      from: thisMonday,
      to: today,
      label: `This Week to date (${thisMonday} to ${today})`,
      timezone: tz,
      isPartialPeriod: true,
      previousFrom: lastMonday,
      previousTo: lastSunday,
      previousLabel: `Last Week (${lastMonday} to ${lastSunday})`
    };
  }

  if (/\b(last\s+month|pichhle\s+mahine|previous\s+month|pichla\s+mahina)\b/.test(normalized) || /पिछले महीने|पिछला महीना/.test(text)) {
    const [yr, mo] = today.split('-').map(Number);
    const firstPrev = new Date(Date.UTC(yr!, mo! - 2, 1)).toISOString().slice(0, 10);
    const lastPrev = new Date(Date.UTC(yr!, mo! - 1, 0)).toISOString().slice(0, 10);
    const firstTwoAgo = new Date(Date.UTC(yr!, mo! - 3, 1)).toISOString().slice(0, 10);
    const lastTwoAgo = new Date(Date.UTC(yr!, mo! - 2, 0)).toISOString().slice(0, 10);
    return {
      from: firstPrev,
      to: lastPrev,
      label: `Last Month (${firstPrev} to ${lastPrev})`,
      timezone: tz,
      isPartialPeriod: false,
      previousFrom: firstTwoAgo,
      previousTo: lastTwoAgo,
      previousLabel: `Prior Month (${firstTwoAgo} to ${lastTwoAgo})`
    };
  }

  if (
    /\b(financial\s+year|fiscal\s+year|this\s+fy|current\s+fy|is\s+saal|this\s+year|yearly)\b/.test(normalized) ||
    /वित्तीय वर्ष|इस साल/.test(text)
  ) {
    if (calendar.activeFinancialYear) {
      const fyStart = calendar.activeFinancialYear.startsOn;
      const fyEnd = calendar.activeFinancialYear.endsOn < today ? calendar.activeFinancialYear.endsOn : today;
      const prevStart = `${Number(fyStart.slice(0, 4)) - 1}${fyStart.slice(4)}`;
      const prevEnd = `${Number(fyEnd.slice(0, 4)) - 1}${fyEnd.slice(4)}`;
      return {
        from: fyStart,
        to: fyEnd,
        label: `Financial Year ${calendar.activeFinancialYear.code} (${fyStart} to ${fyEnd})`,
        timezone: tz,
        isPartialPeriod: today <= calendar.activeFinancialYear.endsOn,
        previousFrom: prevStart,
        previousTo: prevEnd,
        previousLabel: `Previous FY comparable window (${prevStart} to ${prevEnd})`
      };
    }
    const yr = Number(today.slice(0, 4));
    const mo = Number(today.slice(5, 7));
    const fyYear = mo >= 4 ? yr : yr - 1;
    const fyStart = `${fyYear}-04-01`;
    return {
      from: fyStart,
      to: today,
      label: `FY ${fyYear}-${String(fyYear + 1).slice(-2)} (${fyStart} to ${today})`,
      timezone: tz,
      isPartialPeriod: true,
      previousFrom: `${fyYear - 1}-04-01`,
      previousTo: `${Number(today.slice(0, 4)) - 1}${today.slice(4)}`,
      previousLabel: `Previous FY comparable window`
    };
  }

  // Default: Current Month to date ("this month" / "is mahine" / default analytics period)
  const monthStart = `${today.slice(0, 8)}01`;
  const [yr, mo] = today.split('-').map(Number);
  const prevFirst = new Date(Date.UTC(yr!, mo! - 2, 1)).toISOString().slice(0, 10);
  const prevLast = new Date(Date.UTC(yr!, mo! - 1, 0)).toISOString().slice(0, 10);
  return {
    from: monthStart,
    to: today,
    label: `This Month to date (${monthStart} to ${today})`,
    timezone: tz,
    isPartialPeriod: true,
    previousFrom: prevFirst,
    previousTo: prevLast,
    previousLabel: `Last Month (${prevFirst} to ${prevLast})`
  };
}

export async function resolveAuthorizedBiScope(
  client: PoolClient,
  ctx: VerifiedTenantContext,
  requested: {
    organizationId?: string | null;
    branchId?: string | null;
    warehouseId?: string | null;
    branchHint?: string | null;
    warehouseHint?: string | null;
  }
): Promise<AuthorizedBiScope> {
  const isAdmin = ctx.role === 'OWNER' || ctx.role === 'ADMIN';
  let orgId = requested.organizationId ?? null;
  let orgName: string | null = null;
  let branchId = requested.branchId ?? null;
  let branchName: string | null = null;
  let warehouseId = requested.warehouseId ?? null;
  let warehouseName: string | null = null;

  if (orgId) {
    if (!isAdmin && !ctx.allowedOrganizations.includes(orgId)) {
      throw new ForbiddenException('Requested organization is outside your authorized scope');
    }
    const orgRow = (
      await client.query<{ id: string; name: string }>(
        `SELECT id, name FROM sv_data.organization WHERE tenant_id = $1 AND id = $2`,
        [ctx.tenantId, orgId]
      )
    ).rows[0];
    if (!orgRow) throw new BadRequestException('Unknown organization');
    orgName = sanitizeBusinessTextForPrompt(orgRow.name);
  }

  if (branchId) {
    if (!isAdmin && !ctx.allowedBranches.includes(branchId)) {
      throw new ForbiddenException('Requested branch is outside your authorized scope');
    }
    const brRow = (
      await client.query<{ id: string; name: string; organization_id: string }>(
        `SELECT id, name, organization_id FROM sv_data.branch WHERE tenant_id = $1 AND id = $2`,
        [ctx.tenantId, branchId]
      )
    ).rows[0];
    if (!brRow) throw new BadRequestException('Unknown branch');
    branchName = sanitizeBusinessTextForPrompt(brRow.name);
    orgId = orgId ?? brRow.organization_id;
  } else if (requested.branchHint) {
    const hint = requested.branchHint.trim().toLowerCase();
    const brRes = await client.query<{ id: string; name: string; code: string; organization_id: string }>(
      `SELECT id, name, code, organization_id
       FROM sv_data.branch
       WHERE tenant_id = $1
         AND (lower(name) LIKE $2 OR lower(code) = $3)
       LIMIT 5`,
      [ctx.tenantId, `%${hint}%`, hint]
    );
    const matched = brRes.rows[0];
    if (matched) {
      if (!isAdmin && !ctx.allowedBranches.includes(matched.id)) {
        throw new ForbiddenException(`Branch "${sanitizeBusinessTextForPrompt(matched.name)}" is outside your authorized branch scope`);
      }
      branchId = matched.id;
      branchName = sanitizeBusinessTextForPrompt(matched.name);
      orgId = orgId ?? matched.organization_id;
    }
  }

  if (warehouseId) {
    if (!isAdmin && !ctx.allowedWarehouses.includes(warehouseId)) {
      throw new ForbiddenException('Requested warehouse is outside your authorized scope');
    }
    const whRow = (
      await client.query<{ id: string; name: string; branch_id: string; organization_id: string }>(
        `SELECT id, name, branch_id, organization_id FROM sv_data.warehouse WHERE tenant_id = $1 AND id = $2`,
        [ctx.tenantId, warehouseId]
      )
    ).rows[0];
    if (!whRow) throw new BadRequestException('Unknown warehouse');
    warehouseName = sanitizeBusinessTextForPrompt(whRow.name);
  } else if (requested.warehouseHint) {
    const hint = requested.warehouseHint.trim().toLowerCase();
    const whRes = await client.query<{ id: string; name: string; code: string }>(
      `SELECT id, name, code
       FROM sv_data.warehouse
       WHERE tenant_id = $1
         AND (lower(name) LIKE $2 OR lower(code) = $3)
       LIMIT 5`,
      [ctx.tenantId, `%${hint}%`, hint]
    );
    const matched = whRes.rows[0];
    if (matched) {
      if (!isAdmin && !ctx.allowedWarehouses.includes(matched.id)) {
        throw new ForbiddenException(`Warehouse "${sanitizeBusinessTextForPrompt(matched.name)}" is outside your authorized warehouse scope`);
      }
      warehouseId = matched.id;
      warehouseName = sanitizeBusinessTextForPrompt(matched.name);
    }
  }

  return {
    organizationId: orgId,
    organizationName: orgName,
    branchId,
    branchName,
    warehouseId,
    warehouseName,
    isAdminUnrestricted: isAdmin,
    allowedOrganizations: ctx.allowedOrganizations,
    allowedBranches: ctx.allowedBranches,
    allowedWarehouses: ctx.allowedWarehouses
  };
}
