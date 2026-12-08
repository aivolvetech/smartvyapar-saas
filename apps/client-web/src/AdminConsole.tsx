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
  onMessage: (msg: string) => void;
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

  const [inviteEmail, setInviteEmail] = useState('');
  const [inviteRole, setInviteRole] = useState<'OPERATOR' | 'ADMIN'>('OPERATOR');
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

  const loadData = useCallback(async () => {
    setLoading(true);
    try {
      const [u, inv, o, b, w, p, r, ps] = await Promise.all([
        api.listTenantUsers(tenantId),
        api.listInvitations(tenantId).catch(() => []),
        api.listOrganizations(tenantId),
        api.listBranches(tenantId),
        api.listWarehouses(tenantId),
        api.listProfiles(tenantId),
        api.listRoles(tenantId),
        api.listPermissionSets(tenantId)
      ]);
      setUsers(u);
      setInvitations(inv);
      setOrgs(o);
      setBranches(b);
      setWarehouses(w);
      setProfiles(p);
      setRoles(r);
      setPermSets(ps);
      if (o[0] && !branchOrgId) setBranchOrgId(o[0].id);
      if (b[0] && !whBranchId) setWhBranchId(b[0].id);
    } catch (err: unknown) {
      onMessage(err instanceof Error ? err.message : 'Unable to load administration data.');
    } finally {
      setLoading(false);
    }
  }, [api, tenantId, branchOrgId, whBranchId, onMessage]);

  useEffect(() => {
    void loadData();
  }, [loadData]);

  async function runAction(action: () => Promise<void>, successMessage: string) {
    setLoading(true);
    try {
      await action();
      onMessage(successMessage);
      await loadData();
    } catch (err: unknown) {
      onMessage(err instanceof Error ? err.message : 'Operation failed.');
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
                  const res = await api.createInvitation(tenantId, {
                    email: inviteEmail,
                    role: inviteRole
                  });
                  setInviteEmail('');
                  onMessage(`Invitation created. Token: ${res.token}`);
                }, 'Invitation created.')
              }
            >
              Send Invite
            </button>
          </div>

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
                    <th>Action</th>
                  </tr>
                </thead>
                <tbody>
                  {invitations.map((inv) => (
                    <tr key={inv.id}>
                      <td>{inv.email}</td>
                      <td>{inv.role}</td>
                      <td>{inv.status}</td>
                      <td>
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

          <h3>Roles ({roles.length})</h3>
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

          <h3>Permission Sets ({permSets.length})</h3>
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
