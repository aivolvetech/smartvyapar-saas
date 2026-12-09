import { useCallback, useEffect, useState } from 'react';
import type { createApiClient } from '@sv/api-client';
import type {
  CustomFieldDto,
  CustomObjectDto,
  PageLayoutDto,
  ProfileDto,
  RecordTypeDto,
  ValidationRuleDto,
  ValidationRuleNode
} from '@sv/shared-types';

type ApiClient = ReturnType<typeof createApiClient>;

interface RuleConditionDraft {
  kind: 'IS_BLANK' | 'IS_NOT_BLANK' | 'EQUALS_VALUE' | 'NUMERIC_COMPARE' | 'DATE_COMPARE' | 'FIELD_COMPARE';
  field: string;
  comparator: string;
  value: string;
  rightField: string;
}

function buildAst(
  logic: 'AND' | 'OR' | 'NOT',
  rows: RuleConditionDraft[]
): ValidationRuleNode {
  const leafNodes: ValidationRuleNode[] = rows.map((row) => {
    switch (row.kind) {
      case 'IS_BLANK':
        return { op: 'IS_BLANK', field: row.field };
      case 'IS_NOT_BLANK':
        return { op: 'IS_NOT_BLANK', field: row.field };
      case 'EQUALS_VALUE':
        return {
          op: 'EQUALS_VALUE',
          field: row.field,
          value: row.value === 'true' ? true : row.value === 'false' ? false : row.value
        };
      case 'NUMERIC_COMPARE':
        return {
          op: 'NUMERIC_COMPARE',
          field: row.field,
          comparator: (row.comparator || 'LTE') as 'GT' | 'GTE' | 'LT' | 'LTE' | 'EQ' | 'NEQ',
          value: Number(row.value) || 0
        };
      case 'DATE_COMPARE':
        return {
          op: 'DATE_COMPARE',
          field: row.field,
          comparator: (row.comparator || 'BEFORE') as
            | 'BEFORE'
            | 'AFTER'
            | 'ON_OR_BEFORE'
            | 'ON_OR_AFTER'
            | 'EQUALS',
          value: row.value
        };
      case 'FIELD_COMPARE':
        return {
          op: 'FIELD_COMPARE',
          leftField: row.field,
          comparator: (row.comparator || 'EQ') as 'EQ' | 'NEQ' | 'GT' | 'GTE' | 'LT' | 'LTE',
          rightField: row.rightField
        };
    }
  });

  if (logic === 'NOT') {
    const inner: ValidationRuleNode =
      leafNodes.length === 1 ? leafNodes[0]! : { op: 'AND', children: leafNodes };
    return { op: 'NOT', child: inner };
  }
  return leafNodes.length === 1 ? leafNodes[0]! : { op: logic, children: leafNodes };
}

export function RecordTypesRulesPanel({
  tenantId,
  api,
  onMessage
}: {
  tenantId: string;
  api: ApiClient;
  onMessage: (msg: string, kind?: 'success' | 'error') => void;
}) {
  const [objects, setObjects] = useState<CustomObjectDto[]>([]);
  const [profiles, setProfiles] = useState<ProfileDto[]>([]);
  const [selectedObjId, setSelectedObjId] = useState('');
  const [fields, setFields] = useState<CustomFieldDto[]>([]);
  const [layouts, setLayouts] = useState<PageLayoutDto[]>([]);
  const [recordTypes, setRecordTypes] = useState<RecordTypeDto[]>([]);
  const [rules, setRules] = useState<ValidationRuleDto[]>([]);

  // Record Type form
  const [rtDevName, setRtDevName] = useState('');
  const [rtLabel, setRtLabel] = useState('');
  const [rtDesc, setRtDesc] = useState('');
  const [rtLayoutId, setRtLayoutId] = useState('');
  const [rtIsDefault, setRtIsDefault] = useState(false);
  const [rtProfiles, setRtProfiles] = useState<string[]>([]);
  const [rtPicklistRestrictions, setRtPicklistRestrictions] = useState<Record<string, string[]>>({});

  // Validation Rule form
  const [ruleName, setRuleName] = useState('');
  const [ruleDesc, setRuleDesc] = useState('');
  const [ruleLogic, setRuleLogic] = useState<'AND' | 'OR' | 'NOT'>('AND');
  const [ruleConditions, setRuleConditions] = useState<RuleConditionDraft[]>([
    { kind: 'IS_BLANK', field: 'name', comparator: 'LTE', value: '', rightField: 'name' }
  ]);
  const [ruleErrorField, setRuleErrorField] = useState('');
  const [ruleErrorMsg, setRuleErrorMsg] = useState('');

  const loadBase = useCallback(async () => {
    try {
      const [objs, profs] = await Promise.all([api.listCustomObjects(tenantId), api.listProfiles(tenantId)]);
      const active = objs.filter((o) => o.status !== 'ARCHIVED');
      setObjects(active);
      setProfiles(profs);
      if (active[0] && !selectedObjId) setSelectedObjId(active[0].id);
    } catch (err: unknown) {
      onMessage(err instanceof Error ? err.message : 'Unable to load customization objects.', 'error');
    }
  }, [api, tenantId, selectedObjId, onMessage]);

  const loadObjectMeta = useCallback(async () => {
    if (!selectedObjId) return;
    try {
      const [fList, lList, rtList, vrList] = await Promise.all([
        api.listCustomFields(tenantId, selectedObjId),
        api.listPageLayouts(tenantId, selectedObjId),
        api.listRecordTypes(tenantId, selectedObjId),
        api.listValidationRules(tenantId, selectedObjId)
      ]);
      const activeFields = fList.filter((f) => f.status !== 'ARCHIVED');
      setFields(activeFields);
      setLayouts(lList);
      setRecordTypes(rtList);
      setRules(vrList);
      if (activeFields[0]) {
        setRuleConditions((prev) =>
          prev.map((c) => (c.field === 'name' ? { ...c, field: activeFields[0]!.api_name } : c))
        );
      }
    } catch (err: unknown) {
      onMessage(err instanceof Error ? err.message : 'Unable to load record types & rules.', 'error');
    }
  }, [api, tenantId, selectedObjId, onMessage]);

  useEffect(() => {
    void loadBase();
  }, [loadBase]);

  useEffect(() => {
    void loadObjectMeta();
  }, [loadObjectMeta]);

  async function handleCreateRecordType(e: React.FormEvent) {
    e.preventDefault();
    if (!selectedObjId) return;
    try {
      const cleanedRestrictions: Record<string, string[]> = {};
      for (const [k, vals] of Object.entries(rtPicklistRestrictions)) {
        if (vals.length > 0) cleanedRestrictions[k] = vals;
      }
      await api.createRecordType(tenantId, selectedObjId, {
        developerName: rtDevName.trim().toUpperCase(),
        label: rtLabel.trim(),
        description: rtDesc.trim() || undefined,
        active: true,
        isDefault: rtIsDefault,
        layoutId: rtLayoutId || null,
        allowedProfileIds: rtProfiles,
        picklistRestrictions: cleanedRestrictions
      });
      onMessage(`Record Type ${rtLabel} created.`, 'success');
      setRtDevName('');
      setRtLabel('');
      setRtDesc('');
      setRtPicklistRestrictions({});
      await loadObjectMeta();
    } catch (err: unknown) {
      onMessage(err instanceof Error ? err.message : 'Unable to create record type.', 'error');
    }
  }

  async function handleToggleRecordTypeActive(rt: RecordTypeDto) {
    try {
      await api.updateRecordType(tenantId, rt.id, { active: !rt.active });
      onMessage(`Record Type ${rt.label} ${!rt.active ? 'activated' : 'deactivated'}.`, 'success');
      await loadObjectMeta();
    } catch (err: unknown) {
      onMessage(err instanceof Error ? err.message : 'Unable to toggle record type.', 'error');
    }
  }

  async function handleCreateRule(e: React.FormEvent) {
    e.preventDefault();
    if (!selectedObjId) return;
    try {
      const expressionJson = buildAst(ruleLogic, ruleConditions);
      await api.createValidationRule(tenantId, selectedObjId, {
        ruleName: ruleName.trim(),
        description: ruleDesc.trim() || undefined,
        active: true,
        expressionJson,
        errorFieldApiName: ruleErrorField || null,
        errorMessage: ruleErrorMsg.trim()
      });
      onMessage(`Validation rule ${ruleName} saved and active.`, 'success');
      setRuleName('');
      setRuleDesc('');
      setRuleErrorMsg('');
      await loadObjectMeta();
    } catch (err: unknown) {
      onMessage(err instanceof Error ? err.message : 'Unable to create validation rule.', 'error');
    }
  }

  async function handleToggleRuleActive(rule: ValidationRuleDto) {
    try {
      await api.updateValidationRule(tenantId, rule.id, { active: !rule.active });
      onMessage(`Validation rule ${rule.rule_name} ${!rule.active ? 'enabled' : 'disabled'}.`, 'success');
      await loadObjectMeta();
    } catch (err: unknown) {
      onMessage(err instanceof Error ? err.message : 'Unable to toggle validation rule.', 'error');
    }
  }

  const picklistFields = fields.filter((f) => f.field_type === 'PICKLIST' || f.field_type === 'MULTI_PICKLIST');
  const queryableFields = ['name', 'record_number', ...fields.map((f) => f.api_name)];

  return (
    <div style={{ display: 'grid', gap: 16 }}>
      <section className="panel">
        <p className="eyebrow">M07 RECORD TYPES &amp; VALIDATION RULES</p>
        <h2>Object Behavior Configuration</h2>
        <label style={{ maxWidth: 420 }}>
          Target Object
          <select value={selectedObjId} onChange={(e) => setSelectedObjId(e.target.value)}>
            {objects.map((o) => (
              <option key={o.id} value={o.id}>
                {o.singular_label} ({o.api_name})
              </option>
            ))}
          </select>
        </label>
      </section>

      <section className="panel">
        <h3>Record Types ({recordTypes.length})</h3>
        <details style={{ marginBottom: 12 }}>
          <summary style={{ cursor: 'pointer', fontWeight: 600 }}>+ Create Record Type</summary>
          <form onSubmit={handleCreateRecordType} className="form-grid" style={{ marginTop: 12 }}>
            <label>
              Developer Name (UPPER_SNAKE)
              <input
                required
                placeholder="URGENT_SR"
                value={rtDevName}
                onChange={(e) => setRtDevName(e.target.value)}
              />
            </label>
            <label>
              Label
              <input required placeholder="Urgent Request" value={rtLabel} onChange={(e) => setRtLabel(e.target.value)} />
            </label>
            <label>
              Assigned Page Layout
              <select value={rtLayoutId} onChange={(e) => setRtLayoutId(e.target.value)}>
                <option value="">Default layout</option>
                {layouts.map((l) => (
                  <option key={l.id} value={l.id}>
                    {l.name} ({l.layout_type})
                  </option>
                ))}
              </select>
            </label>
            <label>
              Description
              <input value={rtDesc} onChange={(e) => setRtDesc(e.target.value)} />
            </label>
            <label style={{ display: 'flex', alignItems: 'center', gap: 6 }}>
              <input
                type="checkbox"
                style={{ width: 'auto' }}
                checked={rtIsDefault}
                onChange={(e) => setRtIsDefault(e.target.checked)}
              />
              Default Record Type
            </label>
            <div>
              <strong>Allowed Profiles (empty = all profiles)</strong>
              <div className="actions" style={{ flexWrap: 'wrap', marginTop: 4 }}>
                {profiles.map((p) => (
                  <label key={p.id} style={{ display: 'flex', alignItems: 'center', gap: 4 }}>
                    <input
                      type="checkbox"
                      style={{ width: 'auto' }}
                      checked={rtProfiles.includes(p.id)}
                      onChange={(e) =>
                        setRtProfiles((prev) =>
                          e.target.checked ? [...prev, p.id] : prev.filter((id) => id !== p.id)
                        )
                      }
                    />
                    {p.name}
                  </label>
                ))}
              </div>
            </div>
            {picklistFields.map((pf) => (
              <div key={pf.id}>
                <strong>Allowed values for {pf.label}</strong>
                <div className="actions" style={{ flexWrap: 'wrap', marginTop: 4 }}>
                  {pf.picklist_values.map((val) => {
                    const selected = rtPicklistRestrictions[pf.api_name] ?? [];
                    return (
                      <label key={val} style={{ display: 'flex', alignItems: 'center', gap: 4 }}>
                        <input
                          type="checkbox"
                          style={{ width: 'auto' }}
                          checked={selected.includes(val)}
                          onChange={(e) =>
                            setRtPicklistRestrictions((prev) => {
                              const curr = prev[pf.api_name] ?? [];
                              return {
                                ...prev,
                                [pf.api_name]: e.target.checked
                                  ? [...curr, val]
                                  : curr.filter((x) => x !== val)
                              };
                            })
                          }
                        />
                        {val}
                      </label>
                    );
                  })}
                </div>
              </div>
            ))}
            <div className="actions">
              <button type="submit" className="primary">
                Create Record Type
              </button>
            </div>
          </form>
        </details>

        <div className="scroll">
          <table>
            <thead>
              <tr>
                <th>Label</th>
                <th>Developer Name</th>
                <th>Default</th>
                <th>Status</th>
                <th>Actions</th>
              </tr>
            </thead>
            <tbody>
              {recordTypes.map((rt) => (
                <tr key={rt.id}>
                  <td>{rt.label}</td>
                  <td>
                    <code>{rt.developer_name}</code>
                  </td>
                  <td>{rt.is_default ? 'Yes' : 'No'}</td>
                  <td>{rt.active ? 'ACTIVE' : 'INACTIVE'}</td>
                  <td>
                    <button type="button" onClick={() => handleToggleRecordTypeActive(rt)}>
                      {rt.active ? 'Deactivate' : 'Activate'}
                    </button>
                  </td>
                </tr>
              ))}
            </tbody>
          </table>
        </div>
      </section>

      <section className="panel">
        <h3>Declarative Validation Rules ({rules.length})</h3>
        <p className="rdms-muted">
          Rule fires an error message when its declarative AST evaluates to true. No JavaScript eval or SQL
          expressions are allowed.
        </p>

        <details style={{ marginBottom: 12 }}>
          <summary style={{ cursor: 'pointer', fontWeight: 600 }}>+ Create Declarative Validation Rule</summary>
          <form onSubmit={handleCreateRule} className="form-grid" style={{ marginTop: 12 }}>
            <label>
              Rule Name (Alphanumeric/Underscore)
              <input
                required
                placeholder="Urgent_Requires_Amount"
                value={ruleName}
                onChange={(e) => setRuleName(e.target.value)}
              />
            </label>
            <label>
              Condition Combinator
              <select value={ruleLogic} onChange={(e) => setRuleLogic(e.target.value as typeof ruleLogic)}>
                <option value="AND">ALL conditions match (AND)</option>
                <option value="OR">ANY condition matches (OR)</option>
                <option value="NOT">NEGATE condition group (NOT)</option>
              </select>
            </label>
            <label>
              Error Target Field (Optional)
              <select value={ruleErrorField} onChange={(e) => setRuleErrorField(e.target.value)}>
                <option value="">Record-level error</option>
                {fields.map((f) => (
                  <option key={f.id} value={f.api_name}>
                    {f.label} ({f.api_name})
                  </option>
                ))}
              </select>
            </label>
            <label>
              Error Message
              <input
                required
                placeholder="Critical requests require positive Estimated Amount."
                value={ruleErrorMsg}
                onChange={(e) => setRuleErrorMsg(e.target.value)}
              />
            </label>

            <div style={{ gridColumn: '1 / -1', display: 'grid', gap: 8 }}>
              <strong>Condition Clauses</strong>
              {ruleConditions.map((cond, idx) => (
                <div key={idx} className="actions" style={{ flexWrap: 'wrap' }}>
                  <select
                    value={cond.kind}
                    onChange={(e) =>
                      setRuleConditions((prev) =>
                        prev.map((c, ci) =>
                          ci === idx ? { ...c, kind: e.target.value as RuleConditionDraft['kind'] } : c
                        )
                      )
                    }
                  >
                    <option value="IS_BLANK">Is Blank</option>
                    <option value="IS_NOT_BLANK">Is Not Blank</option>
                    <option value="EQUALS_VALUE">Equals Value</option>
                    <option value="NUMERIC_COMPARE">Numeric Compare</option>
                    <option value="DATE_COMPARE">Date Compare</option>
                    <option value="FIELD_COMPARE">Field-to-Field Compare</option>
                  </select>
                  <select
                    value={cond.field}
                    onChange={(e) =>
                      setRuleConditions((prev) =>
                        prev.map((c, ci) => (ci === idx ? { ...c, field: e.target.value } : c))
                      )
                    }
                  >
                    {queryableFields.map((fn) => (
                      <option key={fn} value={fn}>
                        {fn}
                      </option>
                    ))}
                  </select>
                  {(cond.kind === 'NUMERIC_COMPARE' ||
                    cond.kind === 'DATE_COMPARE' ||
                    cond.kind === 'FIELD_COMPARE') && (
                    <select
                      value={cond.comparator}
                      onChange={(e) =>
                        setRuleConditions((prev) =>
                          prev.map((c, ci) => (ci === idx ? { ...c, comparator: e.target.value } : c))
                        )
                      }
                    >
                      {cond.kind === 'DATE_COMPARE' ? (
                        <>
                          <option value="BEFORE">BEFORE</option>
                          <option value="AFTER">AFTER</option>
                          <option value="ON_OR_BEFORE">ON_OR_BEFORE</option>
                          <option value="ON_OR_AFTER">ON_OR_AFTER</option>
                          <option value="EQUALS">EQUALS</option>
                        </>
                      ) : (
                        <>
                          <option value="EQ">EQ</option>
                          <option value="NEQ">NEQ</option>
                          <option value="GT">GT</option>
                          <option value="GTE">GTE</option>
                          <option value="LT">LT</option>
                          <option value="LTE">LTE</option>
                        </>
                      )}
                    </select>
                  )}
                  {(cond.kind === 'EQUALS_VALUE' ||
                    cond.kind === 'NUMERIC_COMPARE' ||
                    cond.kind === 'DATE_COMPARE') && (
                    <input
                      placeholder="Literal value"
                      value={cond.value}
                      onChange={(e) =>
                        setRuleConditions((prev) =>
                          prev.map((c, ci) => (ci === idx ? { ...c, value: e.target.value } : c))
                        )
                      }
                    />
                  )}
                  {cond.kind === 'FIELD_COMPARE' && (
                    <select
                      value={cond.rightField}
                      onChange={(e) =>
                        setRuleConditions((prev) =>
                          prev.map((c, ci) => (ci === idx ? { ...c, rightField: e.target.value } : c))
                        )
                      }
                    >
                      {queryableFields.map((fn) => (
                        <option key={fn} value={fn}>
                          {fn}
                        </option>
                      ))}
                    </select>
                  )}
                  {ruleConditions.length > 1 && (
                    <button
                      type="button"
                      onClick={() => setRuleConditions((prev) => prev.filter((_, ci) => ci !== idx))}
                    >
                      Remove
                    </button>
                  )}
                </div>
              ))}
              <button
                type="button"
                onClick={() =>
                  setRuleConditions((prev) => [
                    ...prev,
                    {
                      kind: 'NUMERIC_COMPARE',
                      field: queryableFields[0] ?? 'name',
                      comparator: 'LTE',
                      value: '0',
                      rightField: queryableFields[0] ?? 'name'
                    }
                  ])
                }
              >
                + Add Condition Row
              </button>
            </div>

            <div className="actions">
              <button type="submit" className="primary">
                Save Validation Rule
              </button>
            </div>
          </form>
        </details>

        <div className="scroll">
          <table>
            <thead>
              <tr>
                <th>Rule Name</th>
                <th>Error Message</th>
                <th>Status</th>
                <th>Actions</th>
              </tr>
            </thead>
            <tbody>
              {rules.map((vr) => (
                <tr key={vr.id}>
                  <td>
                    <code>{vr.rule_name}</code>
                  </td>
                  <td>{vr.error_message}</td>
                  <td>{vr.active ? 'ACTIVE' : 'INACTIVE'}</td>
                  <td>
                    <button type="button" onClick={() => handleToggleRuleActive(vr)}>
                      {vr.active ? 'Disable' : 'Enable'}
                    </button>
                  </td>
                </tr>
              ))}
            </tbody>
          </table>
        </div>
      </section>
    </div>
  );
}
