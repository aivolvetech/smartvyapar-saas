import { useCallback, useEffect, useState } from 'react';
import type { createApiClient } from '@sv/api-client';
import type {
  BranchDto,
  CompanyProfileDto,
  NumberSequenceDto,
  OrganizationDto,
  SystemSettingsDto,
  WarehouseDto
} from '@sv/shared-types';

type ApiClient = ReturnType<typeof createApiClient>;

export function CompanyOrgSettingsPanel({
  tenantId,
  api,
  onMessage
}: {
  tenantId: string;
  api: ApiClient;
  onMessage: (msg: string, kind?: 'success' | 'error') => void;
}) {
  const [section, setSection] = useState<'company' | 'formats' | 'structure' | 'numbering'>('company');
  const [company, setCompany] = useState<CompanyProfileDto | null>(null);
  const [sys, setSys] = useState<SystemSettingsDto | null>(null);
  const [orgs, setOrgs] = useState<OrganizationDto[]>([]);
  const [branches, setBranches] = useState<BranchDto[]>([]);
  const [warehouses, setWarehouses] = useState<WarehouseDto[]>([]);
  const [depts, setDepts] = useState<Array<{ id: string; code: string; name: string; organization_id: string }>>([]);
  const [fys, setFys] = useState<Array<{ id: string; code: string; starts_on: string; ends_on: string; status: string }>>([]);
  const [sequences, setSequences] = useState<NumberSequenceDto[]>([]);

  // Company profile form state
  const [legalName, setLegalName] = useState('');
  const [displayName, setDisplayName] = useState('');
  const [logoUrl, setLogoUrl] = useState('');
  const [gstin, setGstin] = useState('');
  const [taxId, setTaxId] = useState('');
  const [email, setEmail] = useState('');
  const [phone, setPhone] = useState('');
  const [website, setWebsite] = useState('');
  const [billingLine, setBillingLine] = useState('');
  const [billingCity, setBillingCity] = useState('');
  const [shippingLine, setShippingLine] = useState('');
  const [timezone, setTimezone] = useState('Asia/Kolkata');
  const [locale, setLocale] = useState('en-IN');
  const [currencyCode, setCurrencyCode] = useState('INR');

  // System settings form state
  const [dateFormat, setDateFormat] = useState('DD/MM/YYYY');
  const [timeFormat, setTimeFormat] = useState<'12h' | '24h'>('24h');
  const [numberFormat, setNumberFormat] = useState('en-IN');
  const [sessionTimeout, setSessionTimeout] = useState(720);
  const [mfaAll, setMfaAll] = useState(false);

  // Org structure creation
  const [orgCode, setOrgCode] = useState('');
  const [orgName, setOrgName] = useState('');
  const [orgLegal, setOrgLegal] = useState('');
  const [branchOrgId, setBranchOrgId] = useState('');
  const [branchCode, setBranchCode] = useState('');
  const [branchName, setBranchName] = useState('');
  const [whBranchId, setWhBranchId] = useState('');
  const [whCode, setWhCode] = useState('');
  const [whName, setWhName] = useState('');
  const [deptOrgId, setDeptOrgId] = useState('');
  const [deptCode, setDeptCode] = useState('');
  const [deptName, setDeptName] = useState('');
  const [fyOrgId, setFyOrgId] = useState('');
  const [fyCode, setFyCode] = useState('');
  const [fyStart, setFyStart] = useState('2026-04-01');
  const [fyEnd, setFyEnd] = useState('2027-03-31');

  // Document numbering
  const [seqOrgId, setSeqOrgId] = useState('');
  const [seqBranchId, setSeqBranchId] = useState('');
  const [seqDocType, setSeqDocType] = useState('SALES_INVOICE');
  const [seqPrefix, setSeqPrefix] = useState('INV-');
  const [seqPadding, setSeqPadding] = useState(6);

  const loadAll = useCallback(async () => {
    try {
      const [cp, ss, o, b, w, d, f, n] = await Promise.all([
        api.getCompanyProfile(tenantId),
        api.getSystemSettings(tenantId),
        api.listOrganizations(tenantId),
        api.listBranches(tenantId),
        api.listWarehouses(tenantId),
        api.listDepartments(tenantId).catch(() => []),
        api.listFinancialYears(tenantId).catch(() => []),
        api.listNumberSequences(tenantId).catch(() => [])
      ]);
      setCompany(cp);
      setLegalName(cp.legal_name);
      setDisplayName(cp.display_name);
      setLogoUrl(cp.logo_url ?? '');
      setGstin(cp.gstin ?? '');
      setTaxId(cp.tax_id ?? '');
      setEmail(cp.email ?? '');
      setPhone(cp.phone ?? '');
      setWebsite(cp.website ?? '');
      setBillingLine(String(cp.billing_address_json?.line1 ?? ''));
      setBillingCity(String(cp.billing_address_json?.city ?? ''));
      setShippingLine(String(cp.shipping_address_json?.line1 ?? ''));
      setTimezone(cp.timezone);
      setLocale(cp.locale);
      setCurrencyCode(cp.currency_code);

      setSys(ss);
      setDateFormat(ss.date_format);
      setTimeFormat(ss.time_format === '12h' ? '12h' : '24h');
      setNumberFormat(ss.number_format);
      setSessionTimeout(ss.session_timeout_minutes);
      setMfaAll(ss.mfa_required_for_all);

      setOrgs(o);
      setBranches(b);
      setWarehouses(w);
      setDepts(d);
      setFys(f);
      setSequences(n);
      if (o[0]) {
        if (!branchOrgId) setBranchOrgId(o[0].id);
        if (!deptOrgId) setDeptOrgId(o[0].id);
        if (!fyOrgId) setFyOrgId(o[0].id);
        if (!seqOrgId) setSeqOrgId(o[0].id);
      }
      if (b[0]) {
        if (!whBranchId) setWhBranchId(b[0].id);
        if (!seqBranchId) setSeqBranchId(b[0].id);
      }
    } catch (err: unknown) {
      onMessage(err instanceof Error ? err.message : 'Unable to load organization configuration.', 'error');
    }
  }, [api, tenantId, branchOrgId, deptOrgId, fyOrgId, seqOrgId, whBranchId, seqBranchId, onMessage]);

  useEffect(() => {
    void loadAll();
  }, [loadAll]);

  return (
    <div style={{ display: 'grid', gap: 16 }}>
      <div className="actions">
        <button type="button" className={section === 'company' ? 'primary' : ''} onClick={() => setSection('company')}>
          Company Legal & GSTIN
        </button>
        <button type="button" className={section === 'formats' ? 'primary' : ''} onClick={() => setSection('formats')}>
          Timezone, Currency & Formats
        </button>
        <button type="button" className={section === 'structure' ? 'primary' : ''} onClick={() => setSection('structure')}>
          Orgs, Branches, Warehouses & FY
        </button>
        <button type="button" className={section === 'numbering' ? 'primary' : ''} onClick={() => setSection('numbering')}>
          Document Numbering
        </button>
      </div>

      {section === 'company' && company && (
        <form
          className="panel"
          onSubmit={(e) => {
            e.preventDefault();
            void (async () => {
              try {
                await api.updateCompanyProfile(tenantId, {
                  legalName,
                  displayName,
                  logoUrl: logoUrl || null,
                  gstin: gstin || null,
                  taxId: taxId || null,
                  email: email || null,
                  phone: phone || null,
                  website: website || null,
                  billingAddressJson: { line1: billingLine, city: billingCity },
                  shippingAddressJson: { line1: shippingLine },
                  timezone,
                  locale,
                  currencyCode
                });
                onMessage('Company profile & GSTIN details updated.', 'success');
                await loadAll();
              } catch (err: unknown) {
                onMessage(err instanceof Error ? err.message : 'Save failed.', 'error');
              }
            })();
          }}
          style={{ display: 'grid', gap: 12 }}
        >
          <h3 style={{ margin: 0 }}>Company Identity, GSTIN & Addresses</h3>
          <div className="rdms-grid-2">
            <label>
              Legal Entity Name
              <input required value={legalName} onChange={(e) => setLegalName(e.target.value)} />
            </label>
            <label>
              Trade / Display Name
              <input required value={displayName} onChange={(e) => setDisplayName(e.target.value)} />
            </label>
            <label>
              GSTIN
              <input value={gstin} onChange={(e) => setGstin(e.target.value.toUpperCase())} placeholder="27AABCA1234F1Z5" />
            </label>
            <label>
              PAN / Tax ID
              <input value={taxId} onChange={(e) => setTaxId(e.target.value.toUpperCase())} />
            </label>
            <label>
              Contact Email
              <input type="email" value={email} onChange={(e) => setEmail(e.target.value)} />
            </label>
            <label>
              Contact Phone
              <input value={phone} onChange={(e) => setPhone(e.target.value)} />
            </label>
            <label>
              Website
              <input value={website} onChange={(e) => setWebsite(e.target.value)} />
            </label>
            <label>
              Company Logo URL (HTTPS)
              <input value={logoUrl} onChange={(e) => setLogoUrl(e.target.value)} placeholder="https://..." />
            </label>
            <label>
              Billing Address Line
              <input value={billingLine} onChange={(e) => setBillingLine(e.target.value)} />
            </label>
            <label>
              Billing City / State
              <input value={billingCity} onChange={(e) => setBillingCity(e.target.value)} />
            </label>
            <label>
              Primary Dispatch / Shipping Address
              <input value={shippingLine} onChange={(e) => setShippingLine(e.target.value)} />
            </label>
          </div>
          {logoUrl.startsWith('https://') && (
            <div>
              <small className="rdms-muted">Logo Preview:</small>
              <div>
                <img src={logoUrl} alt="Company Logo Preview" style={{ maxHeight: 48, marginTop: 4 }} />
              </div>
            </div>
          )}
          <div className="actions">
            <button type="submit" className="primary">
              Save Company Information
            </button>
          </div>
        </form>
      )}

      {section === 'formats' && sys && (
        <form
          className="panel"
          onSubmit={(e) => {
            e.preventDefault();
            void (async () => {
              try {
                await api.updateCompanyProfile(tenantId, {
                  legalName,
                  displayName,
                  timezone,
                  locale,
                  currencyCode
                });
                await api.updateSystemSettings(tenantId, {
                  dateFormat,
                  timeFormat,
                  numberFormat,
                  defaultLocale: locale,
                  sessionTimeoutMinutes: sessionTimeout,
                  mfaRequiredForAll: mfaAll
                });
                onMessage('Regional formats and security policy updated.', 'success');
                await loadAll();
              } catch (err: unknown) {
                onMessage(err instanceof Error ? err.message : 'Save failed.', 'error');
              }
            })();
          }}
          style={{ display: 'grid', gap: 12 }}
        >
          <h3 style={{ margin: 0 }}>Currency, Timezone, Formatting & Security Policy</h3>
          <div className="rdms-grid-2">
            <label>
              Timezone
              <select value={timezone} onChange={(e) => setTimezone(e.target.value)}>
                <option value="Asia/Kolkata">Asia/Kolkata (IST UTC+05:30)</option>
                <option value="Asia/Dubai">Asia/Dubai (GST)</option>
                <option value="UTC">UTC</option>
              </select>
            </label>
            <label>
              Currency (ISO 3-letter)
              <select value={currencyCode} onChange={(e) => setCurrencyCode(e.target.value)}>
                <option value="INR">INR (₹)</option>
                <option value="USD">USD ($)</option>
                <option value="AED">AED</option>
              </select>
            </label>
            <label>
              Date Format
              <select value={dateFormat} onChange={(e) => setDateFormat(e.target.value)}>
                <option value="DD/MM/YYYY">DD/MM/YYYY</option>
                <option value="YYYY-MM-DD">YYYY-MM-DD</option>
                <option value="MM/DD/YYYY">MM/DD/YYYY</option>
              </select>
            </label>
            <label>
              Time Format
              <select value={timeFormat} onChange={(e) => setTimeFormat(e.target.value as '12h' | '24h')}>
                <option value="24h">24-hour</option>
                <option value="12h">12-hour (AM/PM)</option>
              </select>
            </label>
            <label>
              Number Format & Locale
              <select value={numberFormat} onChange={(e) => { setNumberFormat(e.target.value); setLocale(e.target.value); }}>
                <option value="en-IN">en-IN (1,23,456.78)</option>
                <option value="en-US">en-US (123,456.78)</option>
              </select>
            </label>
            <label>
              Session Idle Timeout (minutes)
              <input
                type="number"
                min={15}
                max={1440}
                value={sessionTimeout}
                onChange={(e) => setSessionTimeout(Number(e.target.value))}
              />
            </label>
          </div>
          <label style={{ display: 'flex', alignItems: 'center', gap: 8 }}>
            <input
              type="checkbox"
              style={{ width: 'auto' }}
              checked={mfaAll}
              onChange={(e) => setMfaAll(e.target.checked)}
            />
            Require TOTP MFA (aal2) for all tenant users (uncheck to allow non-admin staff without MFA; admin actions always enforce MFA)
          </label>
          <div className="actions">
            <button type="submit" className="primary">
              Save Regional & Security Preferences
            </button>
          </div>
        </form>
      )}

      {section === 'structure' && (
        <div style={{ display: 'grid', gap: 16 }}>
          <div className="rdms-grid-2">
            <form
              className="panel"
              onSubmit={(e) => {
                e.preventDefault();
                void (async () => {
                  try {
                    await api.createOrganization(tenantId, { code: orgCode, name: orgName, legalName: orgLegal });
                    setOrgCode('');
                    setOrgName('');
                    setOrgLegal('');
                    onMessage('Organization created (quota enforced).', 'success');
                    await loadAll();
                  } catch (err: unknown) {
                    onMessage(err instanceof Error ? err.message : 'Organization creation failed.', 'error');
                  }
                })();
              }}
              style={{ display: 'grid', gap: 8 }}
            >
              <h4 style={{ margin: 0 }}>Create Organization ({orgs.length})</h4>
              <input required placeholder="Code (HQ)" value={orgCode} onChange={(e) => setOrgCode(e.target.value.toUpperCase())} />
              <input required placeholder="Display Name" value={orgName} onChange={(e) => setOrgName(e.target.value)} />
              <input required placeholder="Legal Name" value={orgLegal} onChange={(e) => setOrgLegal(e.target.value)} />
              <button type="submit" className="primary">
                Add Organization
              </button>
            </form>

            <form
              className="panel"
              onSubmit={(e) => {
                e.preventDefault();
                void (async () => {
                  try {
                    await api.createBranch(tenantId, { organizationId: branchOrgId, code: branchCode, name: branchName });
                    setBranchCode('');
                    setBranchName('');
                    onMessage('Branch created (quota enforced).', 'success');
                    await loadAll();
                  } catch (err: unknown) {
                    onMessage(err instanceof Error ? err.message : 'Branch creation failed.', 'error');
                  }
                })();
              }}
              style={{ display: 'grid', gap: 8 }}
            >
              <h4 style={{ margin: 0 }}>Create Branch ({branches.length})</h4>
              <select required value={branchOrgId} onChange={(e) => setBranchOrgId(e.target.value)}>
                {orgs.map((o) => (
                  <option key={o.id} value={o.id}>
                    {o.name} ({o.code})
                  </option>
                ))}
              </select>
              <input required placeholder="Branch Code" value={branchCode} onChange={(e) => setBranchCode(e.target.value.toUpperCase())} />
              <input required placeholder="Branch Name" value={branchName} onChange={(e) => setBranchName(e.target.value)} />
              <button type="submit" className="primary">
                Add Branch
              </button>
            </form>

            <form
              className="panel"
              onSubmit={(e) => {
                e.preventDefault();
                void (async () => {
                  try {
                    const br = branches.find((b) => b.id === whBranchId);
                    if (!br) return;
                    await api.createWarehouse(tenantId, {
                      organizationId: br.organization_id,
                      branchId: br.id,
                      code: whCode,
                      name: whName
                    });
                    setWhCode('');
                    setWhName('');
                    onMessage('Warehouse created (quota enforced).', 'success');
                    await loadAll();
                  } catch (err: unknown) {
                    onMessage(err instanceof Error ? err.message : 'Warehouse creation failed.', 'error');
                  }
                })();
              }}
              style={{ display: 'grid', gap: 8 }}
            >
              <h4 style={{ margin: 0 }}>Create Warehouse ({warehouses.length})</h4>
              <select required value={whBranchId} onChange={(e) => setWhBranchId(e.target.value)}>
                {branches.map((b) => (
                  <option key={b.id} value={b.id}>
                    {b.name} ({b.code})
                  </option>
                ))}
              </select>
              <input required placeholder="Warehouse Code" value={whCode} onChange={(e) => setWhCode(e.target.value.toUpperCase())} />
              <input required placeholder="Warehouse Name" value={whName} onChange={(e) => setWhName(e.target.value)} />
              <button type="submit" className="primary">
                Add Warehouse
              </button>
            </form>

            <div className="panel" style={{ display: 'grid', gap: 8 }}>
              <h4 style={{ margin: 0 }}>Departments ({depts.length}) & Financial Years ({fys.length})</h4>
              <form
                onSubmit={(e) => {
                  e.preventDefault();
                  void (async () => {
                    try {
                      await api.createDepartment(tenantId, { organizationId: deptOrgId, code: deptCode, name: deptName });
                      setDeptCode('');
                      setDeptName('');
                      onMessage('Department added.', 'success');
                      await loadAll();
                    } catch (err: unknown) {
                      onMessage(err instanceof Error ? err.message : 'Department creation failed.', 'error');
                    }
                  })();
                }}
                style={{ display: 'grid', gridTemplateColumns: '1fr 1fr 1fr auto', gap: 6 }}
              >
                <select value={deptOrgId} onChange={(e) => setDeptOrgId(e.target.value)}>
                  {orgs.map((o) => (
                    <option key={o.id} value={o.id}>
                      {o.code}
                    </option>
                  ))}
                </select>
                <input required placeholder="Code" value={deptCode} onChange={(e) => setDeptCode(e.target.value.toUpperCase())} />
                <input required placeholder="Department" value={deptName} onChange={(e) => setDeptName(e.target.value)} />
                <button type="submit">Add</button>
              </form>

              <form
                onSubmit={(e) => {
                  e.preventDefault();
                  void (async () => {
                    try {
                      await api.createFinancialYear(tenantId, {
                        organizationId: fyOrgId,
                        code: fyCode,
                        startsOn: fyStart,
                        endsOn: fyEnd
                      });
                      setFyCode('');
                      onMessage('Financial year added.', 'success');
                      await loadAll();
                    } catch (err: unknown) {
                      onMessage(err instanceof Error ? err.message : 'Financial year failed.', 'error');
                    }
                  })();
                }}
                style={{ display: 'grid', gridTemplateColumns: '1fr 1fr 1fr 1fr auto', gap: 6 }}
              >
                <select value={fyOrgId} onChange={(e) => setFyOrgId(e.target.value)}>
                  {orgs.map((o) => (
                    <option key={o.id} value={o.id}>
                      {o.code}
                    </option>
                  ))}
                </select>
                <input required placeholder="FY26-27" value={fyCode} onChange={(e) => setFyCode(e.target.value.toUpperCase())} />
                <input type="date" value={fyStart} onChange={(e) => setFyStart(e.target.value)} />
                <input type="date" value={fyEnd} onChange={(e) => setFyEnd(e.target.value)} />
                <button type="submit">Add FY</button>
              </form>
            </div>
          </div>

          <div className="panel">
            <h4 style={{ marginTop: 0 }}>Branches & Warehouses Status Control</h4>
            <table>
              <thead>
                <tr>
                  <th>Type</th>
                  <th>Code</th>
                  <th>Name</th>
                  <th>Status</th>
                  <th>Toggle</th>
                </tr>
              </thead>
              <tbody>
                {orgs.map((o) => (
                  <tr key={o.id}>
                    <td>Organization</td>
                    <td>{o.code}</td>
                    <td>{o.name}</td>
                    <td>{o.active ? 'ACTIVE' : 'INACTIVE'}</td>
                    <td>
                      <button
                        type="button"
                        onClick={() =>
                          void api
                            .updateOrganization(tenantId, o.id, { active: !o.active })
                            .then(() => {
                              onMessage('Organization status updated.', 'success');
                              return loadAll();
                            })
                            .catch((err: unknown) => onMessage(err instanceof Error ? err.message : 'Update failed.', 'error'))
                        }
                      >
                        {o.active ? 'Deactivate' : 'Reactivate'}
                      </button>
                    </td>
                  </tr>
                ))}
                {branches.map((b) => (
                  <tr key={b.id}>
                    <td>Branch</td>
                    <td>{b.code}</td>
                    <td>{b.name}</td>
                    <td>{b.active ? 'ACTIVE' : 'INACTIVE'}</td>
                    <td>
                      <button
                        type="button"
                        onClick={() =>
                          void api
                            .updateBranch(tenantId, b.id, { active: !b.active })
                            .then(() => {
                              onMessage('Branch status updated.', 'success');
                              return loadAll();
                            })
                            .catch((err: unknown) => onMessage(err instanceof Error ? err.message : 'Update failed.', 'error'))
                        }
                      >
                        {b.active ? 'Deactivate' : 'Reactivate'}
                      </button>
                    </td>
                  </tr>
                ))}
                {warehouses.map((w) => (
                  <tr key={w.id}>
                    <td>Warehouse</td>
                    <td>{w.code}</td>
                    <td>{w.name}</td>
                    <td>{w.active ? 'ACTIVE' : 'INACTIVE'}</td>
                    <td>
                      <button
                        type="button"
                        onClick={() =>
                          void api
                            .updateWarehouse(tenantId, w.id, { active: !w.active })
                            .then(() => {
                              onMessage('Warehouse status updated.', 'success');
                              return loadAll();
                            })
                            .catch((err: unknown) => onMessage(err instanceof Error ? err.message : 'Update failed.', 'error'))
                        }
                      >
                        {w.active ? 'Deactivate' : 'Reactivate'}
                      </button>
                    </td>
                  </tr>
                ))}
              </tbody>
            </table>
          </div>
        </div>
      )}

      {section === 'numbering' && (
        <div className="panel" style={{ display: 'grid', gap: 14 }}>
          <h3 style={{ margin: 0 }}>Business Document Numbering Preferences</h3>
          <form
            onSubmit={(e) => {
              e.preventDefault();
              void (async () => {
                try {
                  await api.createNumberSequence(tenantId, {
                    organizationId: seqOrgId,
                    branchId: seqBranchId,
                    documentType: seqDocType,
                    prefix: seqPrefix,
                    padding: seqPadding
                  });
                  onMessage('Document number sequence saved.', 'success');
                  await loadAll();
                } catch (err: unknown) {
                  onMessage(err instanceof Error ? err.message : 'Unable to save numbering sequence.', 'error');
                }
              })();
            }}
            style={{ display: 'grid', gridTemplateColumns: 'repeat(5, minmax(0, 1fr)) auto', gap: 8, alignItems: 'end' }}
          >
            <label>
              Organization
              <select value={seqOrgId} onChange={(e) => setSeqOrgId(e.target.value)}>
                {orgs.map((o) => (
                  <option key={o.id} value={o.id}>
                    {o.code}
                  </option>
                ))}
              </select>
            </label>
            <label>
              Branch
              <select value={seqBranchId} onChange={(e) => setSeqBranchId(e.target.value)}>
                {branches.map((b) => (
                  <option key={b.id} value={b.id}>
                    {b.code}
                  </option>
                ))}
              </select>
            </label>
            <label>
              Document Type
              <input value={seqDocType} onChange={(e) => setSeqDocType(e.target.value.toUpperCase())} />
            </label>
            <label>
              Prefix
              <input value={seqPrefix} onChange={(e) => setSeqPrefix(e.target.value)} />
            </label>
            <label>
              Padding
              <input type="number" min={2} max={12} value={seqPadding} onChange={(e) => setSeqPadding(Number(e.target.value))} />
            </label>
            <button type="submit" className="primary">
              Add Sequence
            </button>
          </form>

          <table>
            <thead>
              <tr>
                <th>Document Type</th>
                <th>Prefix</th>
                <th>Next Number</th>
                <th>Padding</th>
                <th>Version</th>
              </tr>
            </thead>
            <tbody>
              {sequences.map((seq) => (
                <tr key={seq.id}>
                  <td>{seq.document_type}</td>
                  <td>
                    <code>{seq.prefix}</code>
                  </td>
                  <td>{seq.next_value}</td>
                  <td>{seq.padding}</td>
                  <td>v{seq.version}</td>
                </tr>
              ))}
            </tbody>
          </table>
        </div>
      )}
    </div>
  );
}
