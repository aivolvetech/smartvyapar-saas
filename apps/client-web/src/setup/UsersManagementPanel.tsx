import { useCallback, useEffect, useRef, useState } from 'react';
import type { createApiClient } from '@sv/api-client';
import type {
  BranchDto,
  EmailDeliveryResultDto,
  InvitationDto,
  LicenseTypeDto,
  PermissionSetDto,
  ProfileDto,
  RoleDto,
  TenantRole,
  TenantSubscriptionOverviewDto,
  TenantUserDetailDto,
  TenantUserDto,
  WarehouseDto
} from '@sv/shared-types';
import { RecordDetail, RecordList, type ListRecord } from '@sv/ui';

type ApiClient = ReturnType<typeof createApiClient>;

export function UsersManagementPanel({
  tenantId,
  api,
  onMessage,
  onInspectEffectiveAccess
}: {
  tenantId: string;
  api: ApiClient;
  onMessage: (msg: string, kind?: 'success' | 'error') => void;
  onInspectEffectiveAccess: (userId: string) => void;
}) {
  const [loading, setLoading] = useState(false);
  const [users, setUsers] = useState<TenantUserDto[]>([]);
  const [invitations, setInvitations] = useState<InvitationDto[]>([]);
  const [profiles, setProfiles] = useState<ProfileDto[]>([]);
  const [roles, setRoles] = useState<RoleDto[]>([]);
  const [permSets, setPermSets] = useState<PermissionSetDto[]>([]);
  const [branches, setBranches] = useState<BranchDto[]>([]);
  const [warehouses, setWarehouses] = useState<WarehouseDto[]>([]);
  const [subOverview, setSubOverview] = useState<TenantSubscriptionOverviewDto | null>(null);

  const [selectedUserId, setSelectedUserId] = useState('');
  const [detail, setDetail] = useState<TenantUserDetailDto | null>(null);
  const [detailLoading, setDetailLoading] = useState(false);

  const [inviteEmail, setInviteEmail] = useState('');
  const [inviteName, setInviteName] = useState('');
  const [actionBusy, setActionBusy] = useState(false);
  const actionInFlight = useRef(false);
  const [inviteRole, setInviteRole] = useState<'OPERATOR' | 'ADMIN'>('OPERATOR');
  const [createdInvite, setCreatedInvite] = useState<{ email: string; token: string; expiresAt: string; emailDelivery?: EmailDeliveryResultDto } | null>(null);

  const [editRole, setEditRole] = useState<TenantRole>('OPERATOR');
  const [editProfileId, setEditProfileId] = useState('');
  const [editRoleId, setEditRoleId] = useState('');
  const [editBranches, setEditBranches] = useState<string[]>([]);
  const [editWarehouses, setEditWarehouses] = useState<string[]>([]);
  const [addPermSetId, setAddPermSetId] = useState('');
  const [assignLicenseTypeId, setAssignLicenseTypeId] = useState('');
  const [transferToUserId, setTransferToUserId] = useState('');
  const [licenseReason, setLicenseReason] = useState('');

  const loadBase = useCallback(async () => {
    setLoading(true);
    try {
      const [u, inv, p, r, ps, b, w, sub] = await Promise.all([
        api.listTenantUsers(tenantId),
        api.listInvitations(tenantId).catch(() => []),
        api.listProfiles(tenantId),
        api.listRoles(tenantId),
        api.listPermissionSets(tenantId),
        api.listBranches(tenantId),
        api.listWarehouses(tenantId),
        api.getTenantSubscriptionOverview(tenantId).catch(() => null)
      ]);
      setUsers(u);
      setInvitations(inv);
      setProfiles(p);
      setRoles(r);
      setPermSets(ps);
      setBranches(b);
      setWarehouses(w);
      setSubOverview(sub);
      if (ps[0] && !addPermSetId) setAddPermSetId(ps[0].id);
      if (sub?.licenseTypes[0] && !assignLicenseTypeId) setAssignLicenseTypeId(sub.licenseTypes[0].id);
      if (u[0] && !selectedUserId) setSelectedUserId(u[0].user_id);
    } catch (err: unknown) {
      onMessage(err instanceof Error ? err.message : 'Unable to load user directory.', 'error');
    } finally {
      setLoading(false);
    }
  }, [api, tenantId, addPermSetId, assignLicenseTypeId, selectedUserId, onMessage]);

  const loadUserDetail = useCallback(
    async (userId: string) => {
      if (!userId) {
        setDetail(null);
        return;
      }
      setDetailLoading(true);
      try {
        const d = await api.getUserDetails(tenantId, userId);
        setDetail(d);
        setEditRole(d.role);
        setEditProfileId(d.profile?.id ?? '');
        setEditRoleId(d.accessRole?.id ?? '');
        setEditBranches(d.branches.map((b) => b.id));
        setEditWarehouses(d.warehouses.map((w) => w.id));
      } catch (err: unknown) {
        onMessage(err instanceof Error ? err.message : 'Unable to load user details.', 'error');
      } finally {
        setDetailLoading(false);
      }
    },
    [api, tenantId, onMessage]
  );

  useEffect(() => {
    void loadBase();
  }, [loadBase]);

  useEffect(() => {
    if (selectedUserId) {
      void loadUserDetail(selectedUserId);
    }
  }, [selectedUserId, loadUserDetail]);

  async function runAction(label: string, work: () => Promise<void>) {
    if (actionInFlight.current) return;
    actionInFlight.current = true;
    setActionBusy(true);
    try {
      await work();
      onMessage(label, 'success');
      await loadBase();
      if (selectedUserId) await loadUserDetail(selectedUserId);
    } catch (err: unknown) {
      onMessage(err instanceof Error ? err.message : `${label} failed.`, 'error');
    } finally {
      actionInFlight.current = false;
      setActionBusy(false);
    }
  }

  const listRecords: ListRecord[] = users.map((u) => ({
    id: u.user_id,
    name: `${u.display_name || u.email} (${u.email} · ${u.role})`,
    status: u.active ? 'ACTIVE' : 'SUSPENDED'
  }));

  const availableLicenseTypes: LicenseTypeDto[] = subOverview?.licenseTypes ?? [];

  return (
    <div style={{ display: 'grid', gap: 16 }}>
      <div className="panel">
        <h3 style={{ marginTop: 0 }}>Invite New Tenant User</h3>
        <form
          onSubmit={(e) => {
            e.preventDefault();
            void runAction(`Invitation created for ${inviteEmail}`, async () => {
              const res = await api.createInvitation(tenantId, { email: inviteEmail, role: inviteRole, ...(inviteName.trim() ? { recipientName: inviteName.trim() } : {}) });
              setCreatedInvite({ email: inviteEmail, token: res.token, expiresAt: res.expiresAt, emailDelivery: res.emailDelivery });
              setInviteEmail('');
              setInviteName('');
            });
          }}
          className="invitation-form"
        >
          <label>Recipient name<input value={inviteName} onChange={(e) => setInviteName(e.target.value)} maxLength={120} autoComplete="name" /></label>
          <label>
            Work email
            <input type="email" required value={inviteEmail} onChange={(e) => setInviteEmail(e.target.value)} />
          </label>
          <label>
            Membership role
            <select value={inviteRole} onChange={(e) => setInviteRole(e.target.value as 'OPERATOR' | 'ADMIN')}>
              <option value="OPERATOR">Operator</option>
              <option value="ADMIN">Admin</option>
            </select>
          </label>
          <button type="submit" className="primary" disabled={actionBusy}>
            {actionBusy ? 'Sending…' : 'Send Invite'}
          </button>
        </form>
        {createdInvite && (
          <div className="note" style={{ marginTop: 10 }}>
            <strong>Invitation created</strong> for {createdInvite.email} (expires{' '}
            {new Date(createdInvite.expiresAt).toLocaleString()}):{' '}
            <p>Email delivery: {createdInvite.emailDelivery?.status ?? 'PENDING'}{createdInvite.emailDelivery?.error ? ` — ${createdInvite.emailDelivery.error}` : ''}</p>
            <span>Share the activation link securely if email delivery is unavailable.</span>{' '}
            <button
              type="button"
              onClick={() => void navigator.clipboard?.writeText(`${window.location.origin}/?invite=${encodeURIComponent(createdInvite.token)}`)}
              style={{ marginLeft: 8 }}
            >
              Copy activation link
            </button>
          </div>
        )}
      </div>

      <div className="setup-split">
        <div className="panel">
          <h3 style={{ marginTop: 0 }}>User Directory ({users.length})</h3>
          <RecordList
            records={listRecords}
            objectApiName="client_user"
            loading={loading}
            onOpen={(rec) => setSelectedUserId(rec.id)}
          />
        </div>

        <div className="panel">
          {!detail || detailLoading ? (
            <p className="rdms-muted">{detailLoading ? 'Loading user details…' : 'Select a user from the directory to inspect and administer.'}</p>
          ) : (
            <div style={{ display: 'grid', gap: 14 }}>
              <div style={{ display: 'flex', justifyContent: 'space-between', flexWrap: 'wrap', gap: 8 }}>
                <div>
                  <h3 style={{ margin: 0 }}>{detail.display_name || detail.email}</h3>
                  <div className="rdms-muted">{detail.email}</div>
                </div>
                <div className="actions">
                  <button
                    type="button"
                    className="primary"
                    onClick={() => onInspectEffectiveAccess(detail.user_id)}
                  >
                    Inspect Effective Access
                  </button>
                  <button
                    type="button"
                    onClick={() =>
                      void runAction(detail.active ? 'User suspended' : 'User reactivated', async () => {
                        await api.updateUserStatus(tenantId, detail.user_id, !detail.active);
                      })
                    }
                  >
                    {detail.active ? 'Deactivate User' : 'Activate User'}
                  </button>
                  <button
                    type="button"
                    onClick={() =>
                      void runAction('User removed from tenant', async () => {
                        await api.removeTenantUser(tenantId, detail.user_id);
                      })
                    }
                  >
                    Remove Membership
                  </button>
                </div>
              </div>

              <RecordDetail
                objectApiName="client_user"
                title="Account & Security Posture"
                fields={{
                  'Account Status': detail.user_status,
                  'Tenant Membership': `${detail.role} (${detail.active ? 'Active' : 'Suspended'})`,
                  'MFA Enrolled': detail.mfa_enabled ? 'Yes (TOTP Enabled)' : 'No',
                  'Last Login': detail.last_login_at ? new Date(detail.last_login_at).toLocaleString() : 'No recorded login',
                  'Active License': detail.licenseAssignment
                    ? `${detail.licenseAssignment.license_type_name ?? 'Standard'} (${detail.licenseAssignment.status})`
                    : 'Unlicensed'
                }}
              />

              <form
                onSubmit={(e) => {
                  e.preventDefault();
                  void runAction('Membership role updated', async () => {
                    await api.updateUserRole(tenantId, detail.user_id, editRole);
                  });
                }}
                style={{ display: 'grid', gridTemplateColumns: '1fr auto', gap: 10, alignItems: 'end' }}
              >
                <label>
                  Tenant Membership Role (Protected by Last-Owner Guard)
                  <select value={editRole} onChange={(e) => setEditRole(e.target.value as TenantRole)}>
                    <option value="OPERATOR">OPERATOR</option>
                    <option value="ADMIN">ADMIN</option>
                    <option value="OWNER">OWNER</option>
                  </select>
                </label>
                <button type="submit">Update Role</button>
              </form>

              <form
                onSubmit={(e) => {
                  e.preventDefault();
                  void runAction('Profile, Role Hierarchy, and Organizational Scope saved', async () => {
                    await api.updateUserAssignments(tenantId, detail.user_id, {
                      profileId: editProfileId || null,
                      roleId: editRoleId || null,
                      branchIds: editBranches,
                      warehouseIds: editWarehouses
                    });
                  });
                }}
                style={{ display: 'grid', gap: 10, borderTop: '1px solid var(--rdms-border)', paddingTop: 12 }}
              >
                <h4 style={{ margin: 0 }}>Profile, Role Hierarchy & Location Scope</h4>
                <div className="rdms-grid-2">
                  <label>
                    Assigned Profile
                    <select value={editProfileId} onChange={(e) => setEditProfileId(e.target.value)}>
                      <option value="">No Profile</option>
                      {profiles.map((p) => (
                        <option key={p.id} value={p.id}>
                          {p.name} ({p.code})
                        </option>
                      ))}
                    </select>
                  </label>
                  <label>
                    Reporting Hierarchy Role
                    <select value={editRoleId} onChange={(e) => setEditRoleId(e.target.value)}>
                      <option value="">Unassigned</option>
                      {roles.map((r) => (
                        <option key={r.id} value={r.id}>
                          {r.name} ({r.code})
                        </option>
                      ))}
                    </select>
                  </label>
                </div>

                <div>
                  <strong style={{ fontSize: 12 }}>Authorized Branches</strong>
                  <div style={{ display: 'flex', flexWrap: 'wrap', gap: 10, marginTop: 4 }}>
                    {branches.map((b) => (
                      <label key={b.id} style={{ display: 'inline-flex', alignItems: 'center', gap: 6, margin: 0 }}>
                        <input
                          type="checkbox"
                          style={{ width: 'auto' }}
                          checked={editBranches.includes(b.id)}
                          onChange={(e) =>
                            setEditBranches((prev) =>
                              e.target.checked ? [...prev, b.id] : prev.filter((id) => id !== b.id)
                            )
                          }
                        />
                        {b.code} — {b.name}
                      </label>
                    ))}
                  </div>
                </div>

                <div>
                  <strong style={{ fontSize: 12 }}>Authorized Warehouses</strong>
                  <div style={{ display: 'flex', flexWrap: 'wrap', gap: 10, marginTop: 4 }}>
                    {warehouses.map((w) => (
                      <label key={w.id} style={{ display: 'inline-flex', alignItems: 'center', gap: 6, margin: 0 }}>
                        <input
                          type="checkbox"
                          style={{ width: 'auto' }}
                          checked={editWarehouses.includes(w.id)}
                          onChange={(e) =>
                            setEditWarehouses((prev) =>
                              e.target.checked ? [...prev, w.id] : prev.filter((id) => id !== w.id)
                            )
                          }
                        />
                        {w.code} — {w.name}
                      </label>
                    ))}
                  </div>
                </div>

                <div className="actions">
                  <button type="submit" className="primary">
                    Save Access & Scope
                  </button>
                </div>
              </form>

              <div style={{ borderTop: '1px solid var(--rdms-border)', paddingTop: 12 }}>
                <h4 style={{ margin: '0 0 8px' }}>Assigned Permission Sets ({detail.permissionSets.length})</h4>
                <div style={{ marginBottom: 8 }}>
                  {detail.permissionSets.length === 0 ? (
                    <span className="rdms-muted">No additive permission sets assigned.</span>
                  ) : (
                    detail.permissionSets.map((ps) => (
                      <span key={ps.id} className="setup-tag">
                        {ps.name} ({ps.code}){' '}
                        <button
                          type="button"
                          onClick={() =>
                            void runAction(`Removed ${ps.name}`, async () => {
                              await api.unassignPermissionSet(tenantId, ps.id, detail.user_id);
                            })
                          }
                          style={{ marginLeft: 4, border: 0, background: 'transparent', cursor: 'pointer', padding: 0 }}
                        >
                          ×
                        </button>
                      </span>
                    ))
                  )}
                </div>
                <div style={{ display: 'flex', gap: 8, alignItems: 'center' }}>
                  <select value={addPermSetId} onChange={(e) => setAddPermSetId(e.target.value)}>
                    <option value="">Select permission set</option>
                    {permSets.map((ps) => (
                      <option key={ps.id} value={ps.id}>
                        {ps.name} ({ps.code})
                      </option>
                    ))}
                  </select>
                  <button
                    type="button"
                    disabled={!addPermSetId}
                    onClick={() =>
                      void runAction('Permission set assigned', async () => {
                        await api.assignPermissionSet(tenantId, addPermSetId, detail.user_id);
                      })
                    }
                  >
                    Assign Set
                  </button>
                </div>
              </div>

              <div style={{ borderTop: '1px solid var(--rdms-border)', paddingTop: 12 }}>
                <h4 style={{ margin: '0 0 8px' }}>License Seat Management</h4>
                <div style={{ display: 'grid', gridTemplateColumns: '1fr 1fr auto', gap: 8, alignItems: 'end' }}>
                  <label>
                    License Type
                    <select value={assignLicenseTypeId} onChange={(e) => setAssignLicenseTypeId(e.target.value)}>
                      <option value="">Default allocated license</option>
                      {availableLicenseTypes.map((lt) => (
                        <option key={lt.id} value={lt.id}>
                          {lt.name} ({lt.code})
                        </option>
                      ))}
                    </select>
                  </label>
                  <label>
                    Audit Reason
                    <input
                      value={licenseReason}
                      onChange={(e) => setLicenseReason(e.target.value)}
                      placeholder="Onboarding / role transfer"
                    />
                  </label>
                  <div className="actions">
                    <button
                      type="button"
                      className="primary"
                      onClick={() =>
                        void runAction('License assigned to user', async () => {
                          await api.assignUserLicense(tenantId, {
                            userId: detail.user_id,
                            ...(assignLicenseTypeId ? { licenseTypeId: assignLicenseTypeId } : {}),
                            ...(licenseReason ? { reason: licenseReason } : {})
                          });
                        })
                      }
                    >
                      Assign Seat
                    </button>
                    <button
                      type="button"
                      onClick={() =>
                        void runAction('License revoked from user', async () => {
                          await api.revokeUserLicense(tenantId, {
                            userId: detail.user_id,
                            ...(licenseReason ? { reason: licenseReason } : {})
                          });
                        })
                      }
                    >
                      Revoke Seat
                    </button>
                  </div>
                </div>
                <div style={{ display: 'flex', gap: 8, marginTop: 8, alignItems: 'center' }}>
                  <select value={transferToUserId} onChange={(e) => setTransferToUserId(e.target.value)}>
                    <option value="">Transfer active seat to user…</option>
                    {users
                      .filter((u) => u.user_id !== detail.user_id && u.active)
                      .map((u) => (
                        <option key={u.user_id} value={u.user_id}>
                          {u.display_name || u.email} ({u.email})
                        </option>
                      ))}
                  </select>
                  <button
                    type="button"
                    disabled={!transferToUserId}
                    onClick={() =>
                      void runAction('License seat transferred', async () => {
                        await api.transferUserLicense(tenantId, {
                          fromUserId: detail.user_id,
                          toUserId: transferToUserId,
                          reason: licenseReason || 'Administrative transfer'
                        });
                        setTransferToUserId('');
                      })
                    }
                  >
                    Transfer Seat
                  </button>
                </div>
              </div>
            </div>
          )}
        </div>
      </div>

      <div className="panel">
        <h3 style={{ marginTop: 0 }}>Invitations ({invitations.length})</h3>
        <table>
          <thead>
            <tr>
              <th>Email</th>
              <th>Role</th>
              <th>Status</th>
              <th>Email delivery</th>
              <th>Expires</th>
              <th>Action</th>
            </tr>
          </thead>
          <tbody>
            {invitations.map((inv) => (
              <tr key={inv.id}>
                <td>{inv.email}</td>
                <td>{inv.role}</td>
                <td>{inv.status}</td>
                <td>{inv.email_delivery_status ?? 'PENDING'}{inv.email_error ? ` — ${inv.email_error}` : ''}</td>
                <td>{new Date(inv.expires_at).toLocaleString()}</td>
                <td>
                  {(inv.status === 'PENDING' || inv.status === 'EXPIRED') && (
                    <button type="button" disabled={actionBusy || loading} onClick={() => {
                      if (!window.confirm(`Send a new invitation to ${inv.email}? The previous link will stop working.`)) return;
                      void runAction(`Invitation delivery status refreshed for ${inv.email}.`, async () => { await api.resendInvitation(tenantId, inv.id); setCreatedInvite(null); });
                    }}>Resend</button>
                  )}
                  {inv.status === 'PENDING' && (
                    <button
                      type="button"
                      disabled={actionBusy || loading}
                      onClick={() => {
                        if (!window.confirm(`Revoke the invitation for ${inv.email}? Its activation link will stop working.`)) return;
                        void runAction(`Revoked invitation for ${inv.email}`, async () => {
                          await api.revokeInvitation(tenantId, inv.id);
                          setCreatedInvite(null);
                        });
                      }}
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
    </div>
  );
}
