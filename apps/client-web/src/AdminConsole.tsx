import React, { useCallback, useEffect, useState } from 'react';
import type { createApiClient } from '@sv/api-client';
import type {
  BranchDto,
  InvitationDto,
  OrganizationDto,
  PermissionSetDto,
  ProfileDto,
  RoleDto,
  TenantUserDto,
  WarehouseDto
} from '@sv/shared-types';
import { SubscriptionConsole } from './SubscriptionConsole.js';

type ApiClient = ReturnType<typeof createApiClient>;
type AdminTab = 'users' | 'orgs' | 'access' | 'subscription';

export interface AdminConsoleProps {
  tenantId: string;
  api: ApiClient;
  onMessage: (msg: string, kind?: 'success' | 'error') => void;
}

export function AdminConsole({ tenantId, api, onMessage }: AdminConsoleProps) {
  const [tab, setTab] = useState<AdminTab>('users');
  const [loading, setLoading] = useState(false);

  const [users, setUsers] = useState<TenantUserDto[]>([]);
  const [invitations, setInvitations] = useState<InvitationDto[]>([]);
  const [orgs, setOrgs] = useState<OrganizationDto[]>([]);
  const [branches, setBranches] = useState<BranchDto[]>([]);
  const [warehouses, setWarehouses] = useState<WarehouseDto[]>([]);
  const [profiles, setProfiles] = useState<ProfileDto[]>([]);
  const [roles, setRoles] = useState<RoleDto[]>([]);
  const [permSets, setPermSets] = useState<PermissionSetDto[]>([]);
  const [permCatalog, setPermCatalog] = useState<Array<{ code: string; object_name: string; action: string; description: string }>>([]);

  const [inviteEmail, setInviteEmail] = useState('');
  const [inviteRole, setInviteRole] = useState<'OPERATOR' | 'ADMIN'>('OPERATOR');
  const [lastCreatedInvite, setLastCreatedInvite] = useState<{ email: string; token: string; expiresAt: string } | null>(null);
  const [orgCode, setOrgCode] = useState('');
  const [orgName, setOrgName] = useState('');
  const [orgLegal, setOrgLegal] = useState('');
  const [branchOrgId, setBranchOrgId] = useState('');
  const [branchCode, setBranchCode] = useState('');
  const [branchName, setBranchName] = useState('');
  const [whBranchId, setWhBranchId] = useState('');
  const [whCode, setWhCode] = useState('');
  const [whName, setWhName] = useState('');
  const [profileCode, setProfileCode] = useState('');
  const [profileName, setProfileName] = useState('');
  const [roleCode, setRoleCode] = useState('');
  const [roleName, setRoleName] = useState('');
  const [permSetCode, setPermSetCode] = useState('');
  const [permSetName, setPermSetName] = useState('');
  const [assignUserId, setAssignUserId] = useState('');
  const [assignProfileId, setAssignProfileId] = useState('');
  const [assignRoleId, setAssignRoleId] = useState('');
  const [targetProfileId, setTargetProfileId] = useState('');
  const [targetPermSetId, setTargetPermSetId] = useState('');
  const [permCodeChoice, setPermCodeChoice] = useState('');
  const [permSetAssignUserId, setPermSetAssignUserId] = useState('');
  const [parentRoleId, setParentRoleId] = useState('');
  const [childRoleId, setChildRoleId] = useState('');

  const loadData = useCallback(async () => {
    setLoading(true);
    try {
      const [u, inv, o, b, w, p, r, ps, cat] = await Promise.all([
        api.listTenantUsers(tenantId),
        api.listInvitations(tenantId).catch(() => []),
        api.listOrganizations(tenantId),
        api.listBranches(tenantId),
        api.listWarehouses(tenantId),
        api.listProfiles(tenantId),
        api.listRoles(tenantId),
        api.listPermissionSets(tenantId),
        api.getPermissionCatalog(tenantId).catch(() => [])
      ]);
      setUsers(u);
      setInvitations(inv);
      setOrgs(o);
      setBranches(b);
      setWarehouses(w);
      setProfiles(p);
      setRoles(r);
      setPermSets(ps);
      setPermCatalog(cat);
      if (o[0] && !branchOrgId) setBranchOrgId(o[0].id);
      if (b[0] && !whBranchId) setWhBranchId(b[0].id);
      if (p[0] && !targetProfileId) setTargetProfileId(p[0].id);
      if (ps[0] && !targetPermSetId) setTargetPermSetId(ps[0].id);
      if (cat[0] && !permCodeChoice) setPermCodeChoice(cat[0].code);
    } catch (err: unknown) {
      onMessage(err instanceof Error ? err.message : 'Unable to load administration data.', 'error');
    } finally {
      setLoading(false);
    }
  }, [api, tenantId, branchOrgId, whBranchId, targetProfileId, targetPermSetId, permCodeChoice, onMessage]);

  useEffect(() => {
    void loadData();
  }, [loadData]);

  async function runAction(action: () => Promise<void>, successMessage: string) {
    setLoading(true);
    try {
      await action();
      onMessage(successMessage, 'success');
      await loadData();
    } catch (err: unknown) {
      onMessage(err instanceof Error ? err.message : 'Operation failed.', 'error');
    } finally {
      setLoading(false);
    }
  }

  return (
    <div className="panel">
      <div className="actions" style={{ marginBottom: 16 }}>
        <button
          type="button"
          className={tab === 'users' ? 'primary' : ''}
          onClick={() => setTab('users')}
        >
          Users & Invitations ({users.length})
        </button>
        <button
          type="button"
          className={tab === 'orgs' ? 'primary' : ''}
          onClick={() => setTab('orgs')}
        >
          Organizations, Branches & Warehouses ({orgs.length})
        </button>
        <button
          type="button"
          className={tab === 'access' ? 'primary' : ''}
          onClick={() => setTab('access')}
        >
          Profiles, Roles & Permission Sets ({profiles.length})
        </button>
        <button
          type="button"
          className={tab === 'subscription' ? 'primary' : ''}
          onClick={() => setTab('subscription')}
        >
          Subscription & Licenses
        </button>
      </div>

      {loading && <p className="eyebrow">Loading...</p>}

      {tab === 'users' && (
        <>
          <h3>Invite User</h3>
          <div className="actions">
            <input
              placeholder="user@company.com"
              value={inviteEmail}
              onChange={(e) => setInviteEmail(e.target.value)}
            />
            <select
              value={inviteRole}
              onChange={(e) => setInviteRole(e.target.value as 'OPERATOR' | 'ADMIN')}
            >
              <option value="OPERATOR">OPERATOR</option>
              <option value="ADMIN">ADMIN</option>
            </select>
            <button
              type="button"
              className="primary"
              disabled={loading || !inviteEmail}
              onClick={() =>
                void runAction(async () => {
                  const targetEmail = inviteEmail.trim();
                  const res = await api.createInvitation(tenantId, {
                    email: targetEmail,
                    role: inviteRole
                  });
                  setLastCreatedInvite({
                    email: targetEmail,
                    token: res.token,
                    expiresAt: res.expiresAt
                  });
                  setInviteEmail('');
                }, 'Invitation created cleanly.')
              }
            >
              Send Invite
            </button>
          </div>

          {lastCreatedInvite && (
            <div className="message success" style={{ margin: '12px 0' }}>
              <div className="actions" style={{ justifyContent: 'space-between' }}>
                <strong>Invitation Token Created for {lastCreatedInvite.email}</strong>
                <button type="button" onClick={() => setLastCreatedInvite(null)}>Dismiss</button>
              </div>
              <p style={{ margin: '6px 0 0', color: 'inherit', wordBreak: 'break-all' }}>
                <strong>Token (share securely):</strong> <code>{lastCreatedInvite.token}</code> ·{' '}
                Expires: {lastCreatedInvite.expiresAt}
              </p>
            </div>
          )}

          <h3>Tenant Users</h3>
          {users.length === 0 ? (
            <p>No users found.</p>
          ) : (
            <div className="scroll">
              <table>
                <thead>
                  <tr>
                    <th>Email</th>
                    <th>Role</th>
                    <th>Status</th>
                    <th>Actions</th>
                  </tr>
                </thead>
                <tbody>
                  {users.map((u) => (
                    <tr key={u.user_id}>
                      <td>{u.email || u.user_id}</td>
                      <td>{u.role}</td>
                      <td>{u.active ? 'ACTIVE' : 'SUSPENDED'}</td>
                      <td>
                        <button
                          type="button"
                          disabled={loading}
                          onClick={() =>
                            void runAction(
                              () => api.updateUserStatus(tenantId, u.user_id, !u.active).then(() => {}),
                              u.active ? 'User suspended.' : 'User reactivated.'
                            )
                          }
                        >
                          {u.active ? 'Suspend' : 'Reactivate'}
                        </button>
                      </td>
                    </tr>
                  ))}
                </tbody>
              </table>
            </div>
          )}

          <h3>Pending & Past Invitations</h3>
          {invitations.length === 0 ? (
            <p>No invitations recorded.</p>
          ) : (
            <div className="scroll">
              <table>
                <thead>
                  <tr>
                    <th>Email</th>
                    <th>Role</th>
                    <th>Status</th>
                    <th>Email Delivery</th>
                    <th>Action</th>
                  </tr>
                </thead>
                <tbody>
                  {invitations.map((inv) => (
                    <tr key={inv.id}>
                      <td>{inv.email}</td>
                      <td>{inv.role}</td>
                      <td>{inv.status}</td>
                      <td>{inv.email_delivery_status ?? 'PENDING'}</td>
                      <td className="actions">
                        {(inv.status === 'PENDING' || inv.status === 'EXPIRED') && (
                          <button
                            type="button"
                            disabled={loading}
                            onClick={() =>
                              void runAction(
                                () => api.resendInvitation(tenantId, inv.id).then(() => {}),
                                'Invitation email re-sent.'
                              )
                            }
                          >
                            Resend
                          </button>
                        )}
                        {inv.status === 'PENDING' && (
                          <button
                            type="button"
                            disabled={loading}
                            onClick={() =>
                              void runAction(
                                () => api.revokeInvitation(tenantId, inv.id).then(() => {}),
                                'Invitation revoked.'
                              )
                            }
                          >
                            Revoke
                          </button>
                        )}
                      </td>
                    </tr>
                  ))}
                </tbody>
              </table>
            </div>
          )}
        </>
      )}

      {tab === 'orgs' && (
        <>
          <h3>Organizations ({orgs.length})</h3>
          <div className="actions">
            <input placeholder="CODE" value={orgCode} onChange={(e) => setOrgCode(e.target.value)} />
            <input placeholder="Organization Name" value={orgName} onChange={(e) => setOrgName(e.target.value)} />
            <input placeholder="Legal Name" value={orgLegal} onChange={(e) => setOrgLegal(e.target.value)} />
            <button
              type="button"
              className="primary"
              disabled={loading || !orgCode || !orgName || !orgLegal}
              onClick={() =>
                void runAction(async () => {
                  await api.createOrganization(tenantId, {
                    code: orgCode.toUpperCase(),
                    name: orgName,
                    legalName: orgLegal
                  });
                  setOrgCode('');
                  setOrgName('');
                  setOrgLegal('');
                }, 'Organization created.')
              }
            >
              Add Organization
            </button>
          </div>
          {orgs.length === 0 ? <p>No organizations configured.</p> : (
            <ul>{orgs.map((o) => <li key={o.id}><strong>{o.code}</strong> — {o.name}</li>)}</ul>
          )}

          <h3>Branches ({branches.length})</h3>
          <div className="actions">
            <select value={branchOrgId} onChange={(e) => setBranchOrgId(e.target.value)}>
              <option value="">Select Organization</option>
              {orgs.map((o) => <option key={o.id} value={o.id}>{o.name}</option>)}
            </select>
            <input placeholder="BR_CODE" value={branchCode} onChange={(e) => setBranchCode(e.target.value)} />
            <input placeholder="Branch Name" value={branchName} onChange={(e) => setBranchName(e.target.value)} />
            <button
              type="button"
              className="primary"
              disabled={loading || !branchOrgId || !branchCode || !branchName}
              onClick={() =>
                void runAction(async () => {
                  await api.createBranch(tenantId, {
                    organizationId: branchOrgId,
                    code: branchCode.toUpperCase(),
                    name: branchName
                  });
                  setBranchCode('');
                  setBranchName('');
                }, 'Branch created.')
              }
            >
              Add Branch
            </button>
          </div>
          {branches.length === 0 ? <p>No branches configured.</p> : (
            <ul>{branches.map((b) => <li key={b.id}><strong>{b.code}</strong> — {b.name}</li>)}</ul>
          )}

          <h3>Warehouses ({warehouses.length})</h3>
          <div className="actions">
            <select value={whBranchId} onChange={(e) => setWhBranchId(e.target.value)}>
              <option value="">Select Branch</option>
              {branches.map((b) => <option key={b.id} value={b.id}>{b.name}</option>)}
            </select>
            <input placeholder="WH_CODE" value={whCode} onChange={(e) => setWhCode(e.target.value)} />
            <input placeholder="Warehouse Name" value={whName} onChange={(e) => setWhName(e.target.value)} />
            <button
              type="button"
              className="primary"
              disabled={loading || !whBranchId || !whCode || !whName}
              onClick={() => {
                const branch = branches.find((b) => b.id === whBranchId);
                if (!branch) return;
                void runAction(async () => {
                  await api.createWarehouse(tenantId, {
                    organizationId: branch.organization_id,
                    branchId: branch.id,
                    code: whCode.toUpperCase(),
                    name: whName
                  });
                  setWhCode('');
                  setWhName('');
                }, 'Warehouse created.');
              }}
            >
              Add Warehouse
            </button>
          </div>
          {warehouses.length === 0 ? <p>No warehouses configured.</p> : (
            <ul>{warehouses.map((w) => <li key={w.id}><strong>{w.code}</strong> — {w.name}</li>)}</ul>
          )}
        </>
      )}

      {tab === 'access' && (
        <>
          <h3>Profiles ({profiles.length})</h3>
          {profiles.length > 0 && (
            <ul>{profiles.map((p) => <li key={p.id}><strong>{p.code}</strong> — {p.name}</li>)}</ul>
          )}
          <div className="actions">
            <input placeholder="PROFILE_CODE" value={profileCode} onChange={(e) => setProfileCode(e.target.value)} />
            <input placeholder="Profile Name" value={profileName} onChange={(e) => setProfileName(e.target.value)} />
            <button
              type="button"
              className="primary"
              disabled={loading || !profileCode || !profileName}
              onClick={() =>
                void runAction(async () => {
                  await api.createProfile(tenantId, { code: profileCode.toUpperCase(), name: profileName });
                  setProfileCode('');
                  setProfileName('');
                }, 'Profile created.')
              }
            >
              Add Profile
            </button>
          </div>

          {profiles.length > 0 && permCatalog.length > 0 && (
            <div className="actions" style={{ marginTop: 8 }}>
              <select value={targetProfileId} onChange={(e) => setTargetProfileId(e.target.value)}>
                <option value="">Select Profile</option>
                {profiles.map((p) => <option key={p.id} value={p.id}>{p.name}</option>)}
              </select>
              <select value={permCodeChoice} onChange={(e) => setPermCodeChoice(e.target.value)}>
                <option value="">Select Permission</option>
                {permCatalog.map((c) => <option key={c.code} value={c.code}>{c.code} — {c.description}</option>)}
              </select>
              <button
                type="button"
                disabled={loading || !targetProfileId || !permCodeChoice}
                onClick={() =>
                  void runAction(
                    () => api.setProfilePermissions(tenantId, targetProfileId, [{ code: permCodeChoice, allowed: true }]).then(() => {}),
                    `Granted ${permCodeChoice} to profile.`
                  )
                }
              >
                Grant to Profile
              </button>
            </div>
          )}

          <h3>Roles ({roles.length})</h3>
          {roles.length > 0 && (
            <ul>{roles.map((r) => <li key={r.id}><strong>{r.code}</strong> — {r.name}</li>)}</ul>
          )}
          <div className="actions">
            <input placeholder="ROLE_CODE" value={roleCode} onChange={(e) => setRoleCode(e.target.value)} />
            <input placeholder="Role Name" value={roleName} onChange={(e) => setRoleName(e.target.value)} />
            <button
              type="button"
              className="primary"
              disabled={loading || !roleCode || !roleName}
              onClick={() =>
                void runAction(async () => {
                  await api.createRole(tenantId, { code: roleCode.toUpperCase(), name: roleName });
                  setRoleCode('');
                  setRoleName('');
                }, 'Role created.')
              }
            >
              Add Role
            </button>
          </div>

          {roles.length >= 2 && (
            <div className="actions" style={{ marginTop: 8 }}>
              <select value={parentRoleId} onChange={(e) => setParentRoleId(e.target.value)}>
                <option value="">Parent Role</option>
                {roles.map((r) => <option key={r.id} value={r.id}>{r.name}</option>)}
              </select>
              <select value={childRoleId} onChange={(e) => setChildRoleId(e.target.value)}>
                <option value="">Child Role</option>
                {roles.map((r) => <option key={r.id} value={r.id}>{r.name}</option>)}
              </select>
              <button
                type="button"
                disabled={loading || !parentRoleId || !childRoleId || parentRoleId === childRoleId}
                onClick={() =>
                  void runAction(
                    () => api.linkRoleHierarchy(tenantId, parentRoleId, childRoleId).then(() => {}),
                    'Role hierarchy linked.'
                  )
                }
              >
                Link Hierarchy
              </button>
            </div>
          )}

          <h3>Permission Sets ({permSets.length})</h3>
          {permSets.length > 0 && (
            <ul>{permSets.map((ps) => <li key={ps.id}><strong>{ps.code}</strong> — {ps.name}</li>)}</ul>
          )}
          <div className="actions">
            <input placeholder="PERMSET_CODE" value={permSetCode} onChange={(e) => setPermSetCode(e.target.value)} />
            <input placeholder="Permission Set Name" value={permSetName} onChange={(e) => setPermSetName(e.target.value)} />
            <button
              type="button"
              className="primary"
              disabled={loading || !permSetCode || !permSetName}
              onClick={() =>
                void runAction(async () => {
                  await api.createPermissionSet(tenantId, { code: permSetCode.toUpperCase(), name: permSetName });
                  setPermSetCode('');
                  setPermSetName('');
                }, 'Permission set created.')
              }
            >
              Add Permission Set
            </button>
          </div>

          {permSets.length > 0 && (
            <div className="actions" style={{ marginTop: 8 }}>
              <select value={targetPermSetId} onChange={(e) => setTargetPermSetId(e.target.value)}>
                <option value="">Select Permission Set</option>
                {permSets.map((ps) => <option key={ps.id} value={ps.id}>{ps.name}</option>)}
              </select>
              {permCatalog.length > 0 && (
                <>
                  <select value={permCodeChoice} onChange={(e) => setPermCodeChoice(e.target.value)}>
                    <option value="">Select Permission</option>
                    {permCatalog.map((c) => <option key={c.code} value={c.code}>{c.code}</option>)}
                  </select>
                  <button
                    type="button"
                    disabled={loading || !targetPermSetId || !permCodeChoice}
                    onClick={() =>
                      void runAction(
                        () => api.setPermissionSetPermissions(tenantId, targetPermSetId, [{ code: permCodeChoice, allowed: true }]).then(() => {}),
                        `Added ${permCodeChoice} to permission set.`
                      )
                    }
                  >
                    Grant to Set
                  </button>
                </>
              )}
              <select value={permSetAssignUserId} onChange={(e) => setPermSetAssignUserId(e.target.value)}>
                <option value="">Assign Set to User</option>
                {users.map((u) => <option key={u.user_id} value={u.user_id}>{u.email || u.user_id}</option>)}
              </select>
              <button
                type="button"
                disabled={loading || !targetPermSetId || !permSetAssignUserId}
                onClick={() =>
                  void runAction(
                    () => api.assignPermissionSet(tenantId, targetPermSetId, permSetAssignUserId).then(() => {}),
                    'Permission set assigned to user.'
                  )
                }
              >
                Assign Set
              </button>
            </div>
          )}

          <h3>User Access Assignment</h3>
          <div className="actions">
            <select value={assignUserId} onChange={(e) => setAssignUserId(e.target.value)}>
              <option value="">Select User</option>
              {users.map((u) => <option key={u.user_id} value={u.user_id}>{u.email || u.user_id}</option>)}
            </select>
            <select value={assignProfileId} onChange={(e) => setAssignProfileId(e.target.value)}>
              <option value="">Select Profile</option>
              {profiles.map((p) => <option key={p.id} value={p.id}>{p.name}</option>)}
            </select>
            <select value={assignRoleId} onChange={(e) => setAssignRoleId(e.target.value)}>
              <option value="">Select Role</option>
              {roles.map((r) => <option key={r.id} value={r.id}>{r.name}</option>)}
            </select>
            <button
              type="button"
              className="primary"
              disabled={loading || !assignUserId}
              onClick={() =>
                void runAction(
                  () =>
                    api
                      .updateUserAssignments(tenantId, assignUserId, {
                        profileId: assignProfileId || null,
                        roleId: assignRoleId || null
                      })
                      .then(() => {}),
                  'User access assignment updated.'
                )
              }
            >
              Save Assignment
            </button>
          </div>
        </>
      )}

      {tab === 'subscription' && (
        <SubscriptionConsole tenantId={tenantId} users={users} api={api} onMessage={onMessage} />
      )}
    </div>
  );
}
