import type React from 'react';
import type { createApiClient } from '@sv/api-client';
import type {
  BranchDto,
  CustomFieldDto,
  DynamicObjectRuntimeBundleDto,
  OrganizationDto,
  RecordTypeDto
} from '@sv/shared-types';

export type MasterDataApiClient = ReturnType<typeof createApiClient>;

export const formGridStyle: React.CSSProperties = {
  display: 'grid',
  gridTemplateColumns: 'repeat(auto-fit, minmax(min(100%, 210px), 1fr))',
  gap: 10,
  alignItems: 'start'
};

export function isAccessDeniedMessage(message: string): boolean {
  const lower = message.toLowerCase();
  return (
    lower.includes('403') ||
    lower.includes('forbidden') ||
    lower.includes('not licensed') ||
    lower.includes('not entitled') ||
    lower.includes('permission') ||
    lower.includes('read-only') ||
    lower.includes('subscription')
  );
}

export function formatRecordDate(iso?: string | null): string {
  if (!iso) return '—';
  return iso.slice(0, 10);
}

export function AccessBlockedNotice({
  moduleTitle,
  error
}: {
  moduleTitle: string;
  error: string;
}) {
  return (
    <section className="panel" aria-live="polite">
      <p className="eyebrow">ACCESS &amp; ENTITLEMENT CHECK</p>
      <h2>{moduleTitle} — Access Restricted</h2>
      <p className="note">{error}</p>
      <p className="rdms-muted">
        Verify your tenant subscription, active user license, commercial module entitlement, and
        RBAC object permissions in Client Setup or Platform Control Center.
      </p>
    </section>
  );
}

export function StandardCustomFieldsEditor({
  bundle,
  recordTypeId,
  onRecordTypeChange,
  customData,
  onCustomDataChange
}: {
  bundle: DynamicObjectRuntimeBundleDto | null;
  recordTypeId: string;
  onRecordTypeChange?: (nextId: string) => void;
  customData: Record<string, unknown>;
  onCustomDataChange: (next: Record<string, unknown>) => void;
}) {
  if (!bundle) return null;
  const activeRecordTypes: RecordTypeDto[] = (bundle.recordTypes ?? []).filter((r) => r.active);
  const selectedRecordType = activeRecordTypes.find((r) => r.id === recordTypeId) ?? null;
  const editableFields = (bundle.fields ?? []).filter((f) => f.effectiveRead);

  if (activeRecordTypes.length === 0 && editableFields.length === 0) {
    return null;
  }

  return (
    <div
      style={{ marginTop: 12, paddingTop: 12, borderTop: '1px solid var(--rdms-border, #dbe3eb)' }}
    >
      <p className="eyebrow" style={{ marginBottom: 8 }}>
        Configured Object Extensions (M07)
      </p>
      <div style={formGridStyle}>
        {activeRecordTypes.length > 0 && onRecordTypeChange && (
          <label>
            Record Type
            <select value={recordTypeId} onChange={(e) => onRecordTypeChange(e.target.value)}>
              <option value="">Default</option>
              {activeRecordTypes.map((rt) => (
                <option key={rt.id} value={rt.id}>
                  {rt.label}
                </option>
              ))}
            </select>
          </label>
        )}

        {editableFields.map((field) => {
          const val = customData[field.api_name];
          const disabled = !field.effectiveEdit;
          const restrictedValues = selectedRecordType?.picklist_restrictions_json?.[field.api_name];
          const picklistOpts = (field.picklist_values ?? []).filter(
            (opt) =>
              !restrictedValues || restrictedValues.length === 0 || restrictedValues.includes(opt)
          );

          if (field.field_type === 'CHECKBOX') {
            return (
              <label
                key={field.id}
                style={{ display: 'flex', alignItems: 'center', gap: 8, paddingTop: 20 }}
              >
                <input
                  type="checkbox"
                  style={{ width: 'auto' }}
                  disabled={disabled}
                  checked={Boolean(val)}
                  onChange={(e) =>
                    onCustomDataChange({ ...customData, [field.api_name]: e.target.checked })
                  }
                />
                {field.label}
                {field.required ? ' *' : ''}
              </label>
            );
          }

          if (field.field_type === 'PICKLIST') {
            return (
              <label key={field.id}>
                {field.label}
                {field.required ? ' *' : ''}
                <select
                  disabled={disabled}
                  required={field.required && !disabled}
                  value={typeof val === 'string' ? val : ''}
                  onChange={(e) =>
                    onCustomDataChange({ ...customData, [field.api_name]: e.target.value || null })
                  }
                >
                  <option value="">Select…</option>
                  {picklistOpts.map((opt) => (
                    <option key={opt} value={opt}>
                      {opt}
                    </option>
                  ))}
                </select>
              </label>
            );
          }

          const inputType =
            field.field_type === 'DATE'
              ? 'date'
              : field.field_type === 'DATETIME'
                ? 'datetime-local'
                : field.field_type === 'EMAIL'
                  ? 'email'
                  : field.field_type === 'URL'
                    ? 'url'
                    : ['INTEGER', 'DECIMAL', 'CURRENCY', 'PERCENTAGE'].includes(field.field_type)
                      ? 'number'
                      : 'text';

          return (
            <label key={field.id}>
              {field.label}
              {field.required ? ' *' : ''}
              <input
                type={inputType}
                step={field.field_type === 'INTEGER' ? '1' : 'any'}
                disabled={disabled}
                required={field.required && !disabled}
                placeholder={field.help_text || undefined}
                value={val === null || val === undefined ? '' : String(val)}
                onChange={(e) =>
                  onCustomDataChange({
                    ...customData,
                    [field.api_name]: e.target.value === '' ? null : e.target.value
                  })
                }
              />
            </label>
          );
        })}
      </div>
    </div>
  );
}

export function appendCustomFieldsToRecordDetail(
  target: Record<string, string>,
  bundle: DynamicObjectRuntimeBundleDto | null,
  customData: Record<string, unknown> | undefined
) {
  if (!bundle) return;
  const visibleFields: Array<CustomFieldDto & { effectiveRead: boolean; effectiveEdit: boolean }> =
    (bundle.fields ?? []).filter((f) => f.effectiveRead);
  for (const field of visibleFields) {
    const raw = customData?.[field.api_name];
    target[`[Custom] ${field.label}`] =
      raw === null || raw === undefined || raw === ''
        ? '—'
        : Array.isArray(raw)
          ? raw.join(', ')
          : typeof raw === 'boolean'
            ? raw
              ? 'Yes'
              : 'No'
            : String(raw);
  }
}

export function ScopeSelectors({
  orgs,
  branches,
  organizationId,
  branchId,
  onOrganizationChange,
  onBranchChange
}: {
  orgs: OrganizationDto[];
  branches: BranchDto[];
  organizationId: string;
  branchId: string;
  onOrganizationChange: (orgId: string) => void;
  onBranchChange: (branchId: string) => void;
}) {
  const filteredBranches = branches.filter(
    (b) => !organizationId || b.organization_id === organizationId
  );
  return (
    <>
      <label>
        Organization Scope
        <select
          value={organizationId}
          onChange={(e) => {
            onOrganizationChange(e.target.value);
            onBranchChange('');
          }}
        >
          <option value="">All Tenant Organizations</option>
          {orgs.map((o) => (
            <option key={o.id} value={o.id}>
              {o.name} ({o.code})
            </option>
          ))}
        </select>
      </label>
      <label>
        Branch Scope
        <select value={branchId} onChange={(e) => onBranchChange(e.target.value)}>
          <option value="">All Branches</option>
          {filteredBranches.map((b) => (
            <option key={b.id} value={b.id}>
              {b.name} ({b.code})
            </option>
          ))}
        </select>
      </label>
    </>
  );
}
