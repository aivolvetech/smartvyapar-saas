import { useCallback, useEffect, useState } from 'react';
import type { createApiClient } from '@sv/api-client';
import type {
  DashboardDefinitionDto,
  TenantBrandingDto,
  WorkspaceDensity,
  WorkspacePreferenceDto,
  WorkspaceTheme
} from '@sv/shared-types';

type ApiClient = ReturnType<typeof createApiClient>;

export function BrandingPersonalizationPanel({
  tenantId,
  api,
  onMessage,
  onBrandingUpdated,
  onPreferencesReset
}: {
  tenantId: string;
  api: ApiClient;
  onMessage: (msg: string, kind?: 'success' | 'error') => void;
  onBrandingUpdated?: (branding: TenantBrandingDto) => void;
  onPreferencesReset?: (prefs: WorkspacePreferenceDto) => void;
}) {
  const [branding, setBranding] = useState<TenantBrandingDto | null>(null);
  const [dashboards, setDashboards] = useState<DashboardDefinitionDto[]>([]);

  const [appDisplayName, setAppDisplayName] = useState('');
  const [logoUrl, setLogoUrl] = useState('');
  const [primaryColor, setPrimaryColor] = useState('#0f766e');
  const [defaultTheme, setDefaultTheme] = useState<WorkspaceTheme>('light');
  const [defaultDensity, setDefaultDensity] = useState<WorkspaceDensity>('comfortable');
  const [defaultDashboardId, setDefaultDashboardId] = useState('');

  const loadData = useCallback(async () => {
    try {
      const [b, d] = await Promise.all([api.getTenantBranding(tenantId), api.listDashboards(tenantId)]);
      setBranding(b);
      setDashboards(d);
      setAppDisplayName(b.app_display_name ?? '');
      setLogoUrl(b.logo_url ?? '');
      setPrimaryColor(b.primary_color || '#0f766e');
      setDefaultTheme(b.default_theme);
      setDefaultDensity(b.default_density);
      setDefaultDashboardId(b.default_dashboard_id ?? '');
    } catch (err: unknown) {
      onMessage(err instanceof Error ? err.message : 'Unable to load tenant branding.', 'error');
    }
  }, [api, tenantId, onMessage]);

  useEffect(() => {
    void loadData();
  }, [loadData]);

  function handleLogoUpload(e: React.ChangeEvent<HTMLInputElement>) {
    const file = e.target.files?.[0];
    if (!file) return;
    if (!['image/png', 'image/jpeg', 'image/webp'].includes(file.type)) {
      onMessage('Only PNG, JPEG, or WebP logos are allowed (SVG uploads blocked for XSS protection).', 'error');
      return;
    }
    if (file.size > 250 * 1024) {
      onMessage('Logo file must be 250 KB or smaller.', 'error');
      return;
    }
    const reader = new FileReader();
    reader.onload = () => {
      if (typeof reader.result === 'string') {
        setLogoUrl(reader.result);
      }
    };
    reader.readAsDataURL(file);
  }

  async function handleSaveBranding(e: React.FormEvent) {
    e.preventDefault();
    try {
      const updated = await api.updateTenantBranding(tenantId, {
        appDisplayName: appDisplayName.trim() || null,
        logoUrl: logoUrl.trim() || null,
        primaryColor,
        defaultTheme,
        defaultDensity,
        defaultDashboardId: defaultDashboardId || null
      });
      setBranding(updated);
      onBrandingUpdated?.(updated);
      onMessage('Customer branding & workspace defaults updated.', 'success');
    } catch (err: unknown) {
      onMessage(err instanceof Error ? err.message : 'Unable to update branding.', 'error');
    }
  }

  async function handleResetPersonalPreferences() {
    try {
      const prefs = await api.resetWorkspacePreferences(tenantId);
      onPreferencesReset?.(prefs);
      onMessage('Personal tabs, theme, density, and pinned routes reset to tenant defaults.', 'success');
    } catch (err: unknown) {
      onMessage(err instanceof Error ? err.message : 'Unable to reset preferences.', 'error');
    }
  }

  return (
    <div style={{ display: 'grid', gap: 16 }}>
      <section className="panel">
        <p className="eyebrow">M09 CUSTOMER BRANDING & DEFAULTS</p>
        <h2>Workspace Branding & Theme Defaults</h2>
        <p className="rdms-muted">
          Customize your tenant application title, validated logo (HTTPS or PNG/JPEG/WebP ≤ 250 KB), accent color, default theme,
          density, and landing dashboard while preserving {branding?.product_name ?? 'Smart Vyapar RDMS'} ({branding?.company_attribution ?? 'AIVOLVE Tech'}).
        </p>

        <form onSubmit={handleSaveBranding} style={{ display: 'grid', gap: 14, marginTop: 12 }}>
          <div className="form-grid">
            <label>
              Application Display Name
              <input
                value={appDisplayName}
                onChange={(e) => setAppDisplayName(e.target.value)}
                placeholder={branding?.display_name ?? 'Workspace Name'}
              />
            </label>
            <label>
              Primary Brand Color
              <div className="actions">
                <input
                  type="color"
                  value={primaryColor}
                  onChange={(e) => setPrimaryColor(e.target.value)}
                  style={{ width: 52, height: 36, padding: 2 }}
                />
                <input
                  pattern="^#[0-9a-fA-F]{6}$"
                  value={primaryColor}
                  onChange={(e) => setPrimaryColor(e.target.value)}
                />
              </div>
            </label>
            <label>
              Default Theme
              <select value={defaultTheme} onChange={(e) => setDefaultTheme(e.target.value as WorkspaceTheme)}>
                <option value="light">Light Theme</option>
                <option value="dark">Dark Theme</option>
              </select>
            </label>
            <label>
              Default Density
              <select value={defaultDensity} onChange={(e) => setDefaultDensity(e.target.value as WorkspaceDensity)}>
                <option value="comfortable">Comfortable</option>
                <option value="compact">Compact (High Density)</option>
              </select>
            </label>
            <label>
              Default Workspace Dashboard
              <select value={defaultDashboardId} onChange={(e) => setDefaultDashboardId(e.target.value)}>
                <option value="">None (Standard Executive Summary)</option>
                {dashboards
                  .filter((d) => d.visibility === 'SHARED' && d.status === 'PUBLISHED')
                  .map((d) => (
                    <option key={d.id} value={d.id}>
                      {d.name}
                    </option>
                  ))}
              </select>
            </label>
          </div>

          <div className="form-grid">
            <label>
              HTTPS Logo URL (Optional)
              <input
                value={logoUrl}
                onChange={(e) => setLogoUrl(e.target.value)}
                placeholder="https://cdn.example.com/logo.png"
              />
            </label>
            <label>
              Upload Safe Raster Logo (PNG / JPEG / WebP ≤ 250 KB)
              <input type="file" accept="image/png,image/jpeg,image/webp" onChange={handleLogoUpload} />
            </label>
          </div>

          {logoUrl && (
            <div className="actions">
              <img
                src={logoUrl}
                alt="Tenant logo preview"
                style={{ maxHeight: 48, maxWidth: 160, borderRadius: 6, border: '1px solid var(--rdms-border)' }}
              />
              <button type="button" onClick={() => setLogoUrl('')}>
                Remove Logo
              </button>
            </div>
          )}

          <div className="actions">
            <button type="submit" className="primary">
              Save Customer Branding
            </button>
          </div>
        </form>
      </section>

      <section className="panel">
        <h3>User Workspace Personalization</h3>
        <p className="rdms-muted">
          Restore your personal theme, density, open tabs, favourite apps, table column selections, and recent workspace history to
          your tenant defaults.
        </p>
        <button type="button" onClick={handleResetPersonalPreferences}>
          Reset My Personal Preferences
        </button>
      </section>
    </div>
  );
}
