import type { createApiClient } from '@sv/api-client';
import type { BranchDto, OrganizationDto, WarehouseDto } from '@sv/shared-types';

type Api = ReturnType<typeof createApiClient>;
export type FinancialYear = Awaited<ReturnType<Api['listFinancialYears']>>[number];
export type BusinessStructure = {
  orgs: OrganizationDto[];
  branches: BranchDto[];
  warehouses: WarehouseDto[];
  years: FinancialYear[];
};
export type SetupChoice = {
  organizationId: string;
  branchId: string;
  warehouseId: string;
  branchName: string;
  warehouseName: string;
};
export type SetupScope = { organizationId: string; branchId: string; warehouseId: string };
type PlannedResource = { id?: string; code: string; name: string };
export type SetupPlan = {
  organizationId: string;
  branch: PlannedResource;
  warehouse: PlannedResource;
  year: { id?: string; code: string; startsOn: string; endsOn: string };
};

export async function readBusinessStructure(api: Api, tenantId: string): Promise<BusinessStructure> {
  const [orgs, branches, warehouses, years] = await Promise.all([
    api.listOrganizations(tenantId), api.listBranches(tenantId),
    api.listWarehouses(tenantId), api.listFinancialYears(tenantId)
  ]);
  return { orgs, branches, warehouses, years };
}

export function indiaBusinessDate(now = new Date()): string {
  const parts = new Intl.DateTimeFormat('en-CA', { timeZone: 'Asia/Kolkata', year: 'numeric', month: '2-digit', day: '2-digit' }).formatToParts(now);
  return ['year', 'month', 'day'].map(part => parts.find(p => p.type === part)!.value).join('-');
}

export function indianFinancialYear(today: string) {
  const y = Number(today.slice(0, 4)) - (today.slice(5, 7) < '04' ? 1 : 0);
  return { code: `FY${String(y).slice(-2)}-${String(y + 1).slice(-2)}`, startsOn: `${y}-04-01`, endsOn: `${y + 1}-03-31` };
}

function unusedCode(base: string, rows: Array<{ code: string }>) {
  const used = new Set(rows.map(row => row.code.toUpperCase()));
  let code = base;
  for (let index = 2; used.has(code); index++) code = `${base}-${index}`;
  return code;
}
function choose<T extends { id: string; active: boolean }>(rows: T[], requested: string, label: string): T | undefined {
  const active = rows.filter(row => row.active);
  if (requested) {
    const match = active.find(row => row.id === requested);
    if (!match) throw new Error(`Select an active ${label}.`);
    return match;
  }
  if (active.length > 1) throw new Error(`Select which ${label} you want to use.`);
  return active[0];
}
function validName(name: string, label: string) {
  const value = name.trim();
  if (!value || value.length > 160) throw new Error(`Enter a ${label} name (1–160 characters).`);
  return value;
}

export function planBusinessSetup(data: BusinessStructure, choice: SetupChoice, today: string): SetupPlan {
  const org = choose(data.orgs, choice.organizationId, 'organization');
  if (!org) throw new Error('No active organization. Create or reactivate it in Advanced Structure.');
  const orgBranches = data.branches.filter(row => row.organization_id === org.id);
  const branch = choose(orgBranches, choice.branchId, 'branch');
  const orgWarehouses = data.warehouses.filter(row => row.organization_id === org.id);
  const wh = choose(orgWarehouses.filter(row => branch && row.branch_id === branch.id), choice.warehouseId, 'warehouse');
  const years = data.years.filter(row => row.organization_id === org.id);
  const matching = years.filter(row => row.starts_on.slice(0, 10) <= today && row.ends_on.slice(0, 10) >= today);
  if (matching.length > 1) throw new Error('Multiple financial years cover today. Review Advanced Structure.');
  const current = matching[0];
  if (current && current.status !== 'OPEN') throw new Error('The current financial year is not open. Review Advanced Structure; Quick Setup will not reopen it.');
  const proposed = indianFinancialYear(today);
  if (!current && years.some(row => row.starts_on.slice(0, 10) <= proposed.endsOn && row.ends_on.slice(0, 10) >= proposed.startsOn))
    throw new Error('The suggested April–March financial year overlaps an existing year. Set the correct dates in Advanced Structure.');
  if (!current && years.some(row => row.code.toUpperCase() === proposed.code))
    throw new Error('The suggested financial year code already exists. Review Advanced Structure.');
  return {
    organizationId: org.id,
    branch: branch ? { id: branch.id, code: branch.code, name: branch.name } :
      { code: unusedCode('MAIN', data.branches), name: validName(choice.branchName, 'branch') },
    warehouse: wh ? { id: wh.id, code: wh.code, name: wh.name } :
      { code: unusedCode('WH-MAIN', data.warehouses), name: validName(choice.warehouseName, 'warehouse') },
    year: current ? { id: current.id, code: current.code, startsOn: current.starts_on.slice(0, 10), endsOn: current.ends_on.slice(0, 10) } : proposed
  };
}

export async function executeBusinessSetup(api: Api, tenantId: string, choice: SetupChoice, reviewed: SetupPlan, onStep: (step: string) => void): Promise<SetupScope> {
  // Read authoritative records again before writing. Never retry a mutation blindly.
  const fresh = planBusinessSetup(await readBusinessStructure(api, tenantId), choice, indiaBusinessDate());
  if (JSON.stringify(fresh) !== JSON.stringify(reviewed)) throw new Error('Business structure changed. Review the refreshed setup before continuing.');
  const organizationId = fresh.organizationId;
  let branchId = fresh.branch.id;
  if (!branchId) {
    onStep('Creating branch…');
    branchId = (await api.createBranch(tenantId, { organizationId, code: fresh.branch.code, name: fresh.branch.name })).id;
  }
  let warehouseId = fresh.warehouse.id;
  if (!warehouseId) {
    onStep('Creating warehouse…');
    warehouseId = (await api.createWarehouse(tenantId, { organizationId, branchId, code: fresh.warehouse.code, name: fresh.warehouse.name })).id;
  }
  if (!fresh.year.id) {
    onStep('Creating financial year…');
    await api.createFinancialYear(tenantId, { organizationId, code: fresh.year.code, startsOn: fresh.year.startsOn, endsOn: fresh.year.endsOn });
  }
  return { organizationId, branchId, warehouseId };
}
