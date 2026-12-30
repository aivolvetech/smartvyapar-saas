import React, { useEffect, useState } from 'react';
import type { createApiClient } from '@sv/api-client';
import type { EmailDeliveryResultDto, FeatureCatalogDto, SubscriptionPlanDto } from '@sv/shared-types';

type ApiClient = ReturnType<typeof createApiClient>;

export interface OnboardingSuccessDetails {
  message: string;
  tenantId: string;
  invitationId?: string;
  invitationToken: string;
  adminEmail: string;
  emailDelivery?: EmailDeliveryResultDto;
}

export interface OnboardingWizardProps {
  api: ApiClient;
  plans: SubscriptionPlanDto[];
  features: FeatureCatalogDto[];
  onComplete: (details: OnboardingSuccessDetails) => void;
  onCancel: () => void;
}

const STEPS = [
  'Company Info',
  'Subscription Plan',
  'License Capacity',
  'Modules & Features',
  'Primary Organization',
  'Initial Admin',
  'Review & Confirm'
] as const;

export function OnboardingWizard({
  api,
  plans,
  features,
  onComplete,
  onCancel
}: OnboardingWizardProps) {
  const [step, setStep] = useState(0);
  const [busy, setBusy] = useState(false);
  const [error, setError] = useState('');

  const [tenantName, setTenantName] = useState('');
  const [tenantCode, setTenantCode] = useState('');
  const [companyName, setCompanyName] = useState('');
  const [contactPerson, setContactPerson] = useState('');
  const [contactEmail, setContactEmail] = useState('');
  const [planId, setPlanId] = useState(plans[0]?.id ?? '');
  const [seats, setSeats] = useState(5);
  const [expiresAt, setExpiresAt] = useState('2027-12-31T23:59:59Z');
  const [selectedFeatures, setSelectedFeatures] = useState<string[]>([]);
  const [orgCode, setOrgCode] = useState('HQ_ORG');
  const [orgName, setOrgName] = useState('');
  const [orgLegalName, setOrgLegalName] = useState('');
  const [adminName, setAdminName] = useState('');
  const [adminEmail, setAdminEmail] = useState('');
  const [mfaRequiredForAll, setMfaRequiredForAll] = useState(true);

  useEffect(() => {
    if (!planId && plans[0]?.id) {
      setPlanId(plans[0].id);
    }
  }, [plans, planId]);

  function validateStep(currentStep: number): string | null {
    if (currentStep === 0) {
      if (!tenantName.trim() || !/^[a-z0-9-]{2,64}$/.test(tenantCode.trim())) {
        return 'Enter a valid Tenant Name and lowercase slug Tenant Code (2-64 chars: a-z, 0-9, -).';
      }
      if (!companyName.trim() || !contactPerson.trim() || !contactEmail.includes('@')) {
        return 'Company Legal Name, Contact Person, and valid Contact Email are required.';
      }
    } else if (currentStep === 1 && !planId) {
      return 'Select a subscription plan.';
    } else if (currentStep === 2 && (!Number.isFinite(seats) || seats < 1 || !expiresAt.trim())) {
      return 'Purchased seats (>= 1) and ISO-8601 expiry timestamp are required.';
    } else if (currentStep === 4 && !/^[A-Za-z0-9_-]{2,32}$/.test(orgCode.trim())) {
      return 'Enter a valid Primary Organization Code (2-32 alphanumeric/-/_ chars).';
    } else if (currentStep === 5 && !(adminEmail.trim() || contactEmail.trim()).includes('@')) {
      return 'Enter a valid Primary Tenant Administrator Email.';
    }
    return null;
  }

  function nextStep() {
    const validationError = validateStep(step);
    if (validationError) {
      setError(validationError);
      return;
    }
    setError('');
    setStep(step + 1);
  }

  function toggleFeature(code: string) {
    setSelectedFeatures((prev) =>
      prev.includes(code) ? prev.filter((item) => item !== code) : [...prev, code]
    );
  }

  async function submitOnboarding() {
    setBusy(true);
    setError('');
    const resolvedAdminEmail = (adminEmail || contactEmail).trim();
    const resolvedAdminName = (adminName || contactPerson).trim();
    try {
      const idempotencyKey = `onboard-${tenantCode}-${Date.now()}`;
      const res = await api.onboardTenant({
        idempotencyKey,
        tenantName: tenantName.trim(),
        tenantCode: tenantCode.trim(),
        companyName: companyName.trim(),
        contactPerson: contactPerson.trim(),
        contactEmail: contactEmail.trim(),
        planId,
        seats,
        expiresAt: expiresAt.trim(),
        featureCodes: selectedFeatures,
        initialOrgCode: orgCode.trim().toUpperCase(),
        initialOrgName: (orgName || companyName).trim(),
        initialOrgLegalName: (orgLegalName || companyName).trim(),
        adminName: resolvedAdminName,
        adminEmail: resolvedAdminEmail,
        mfaRequiredForAll
      });
      onComplete({
        message: `Tenant "${tenantName}" provisioned cleanly (ID: ${res.tenantId}).`,
        tenantId: res.tenantId,
        invitationId: res.invitationId,
        invitationToken: res.invitationToken,
        adminEmail: resolvedAdminEmail,
        emailDelivery: res.emailDelivery
      });
    } catch (err: unknown) {
      setError(err instanceof Error ? err.message : 'Provisioning failed.');
    } finally {
      setBusy(false);
    }
  }

  return (
    <div className="panel onboarding-wizard">
      <div className="wizard-heading">
        <div><p className="eyebrow">New tenant setup</p><h2>Onboard a tenant</h2><p>Complete the essentials now; commercial settings can be refined later.</p></div>
        <button type="button" onClick={onCancel}>Cancel</button>
      </div>

      <div className="wizard-progress" aria-label={`Step ${step + 1} of ${STEPS.length}`}>
        {STEPS.map((label, idx) => (
          <div key={label} className={idx === step ? 'wizard-step active' : idx < step ? 'wizard-step complete' : 'wizard-step'}><span>{idx < step ? '✓' : idx + 1}</span><small>{label}</small></div>
        ))}
      </div>

      <div className="wizard-body">
      {step === 0 && (
        <div className="form-grid">
          <label>Tenant Name<input value={tenantName} onChange={(e) => setTenantName(e.target.value)} /></label>
          <label>Unique Tenant Code (lowercase-slug)<input value={tenantCode} onChange={(e) => setTenantCode(e.target.value)} /></label>
          <label>Company Legal Name<input value={companyName} onChange={(e) => setCompanyName(e.target.value)} /></label>
          <label>Contact Person<input value={contactPerson} onChange={(e) => setContactPerson(e.target.value)} /></label>
          <label>Contact Email<input type="email" value={contactEmail} onChange={(e) => setContactEmail(e.target.value)} /></label>
        </div>
      )}

      {step === 1 && (
        <div className="form-grid">
          <label>
            Subscription Plan
            <select value={planId} onChange={(e) => setPlanId(e.target.value)}>
              {plans.map((p) => (
                <option key={p.id} value={p.id}>
                  {p.name} ({p.billing_interval} · Max {p.max_seats} seats)
                </option>
              ))}
            </select>
          </label>
        </div>
      )}

      {step === 2 && (
        <div className="form-grid">
          <label>Purchased Seats<input type="number" min={1} value={seats} onChange={(e) => setSeats(Number(e.target.value))} /></label>
          <label>License Expiry (ISO-8601 UTC)<input value={expiresAt} onChange={(e) => setExpiresAt(e.target.value)} /></label>
        </div>
      )}

      {step === 3 && (
        <div>
          <p>Select commercial entitlements (note: implementation availability is tracked separately):</p>
          <div className="actions">
            {features.map((f) => (
              <button
                key={f.code}
                type="button"
                className={selectedFeatures.includes(f.code) ? 'primary' : ''}
                onClick={() => toggleFeature(f.code)}
              >
                {f.label}
              </button>
            ))}
          </div>
        </div>
      )}

      {step === 4 && (
        <div className="form-grid">
          <label>Organization Code<input value={orgCode} onChange={(e) => setOrgCode(e.target.value)} /></label>
          <label>Organization Name<input value={orgName} onChange={(e) => setOrgName(e.target.value)} placeholder={companyName} /></label>
          <label>Legal Name<input value={orgLegalName} onChange={(e) => setOrgLegalName(e.target.value)} placeholder={companyName} /></label>
        </div>
      )}

      {step === 5 && (
        <div className="form-grid">
          <label>
            Primary Tenant Administrator Name
            <input
              value={adminName}
              onChange={(e) => setAdminName(e.target.value)}
              placeholder={contactPerson}
            />
          </label>
          <label>
            Primary Tenant Administrator Email
            <input
              type="email"
              value={adminEmail}
              onChange={(e) => setAdminEmail(e.target.value)}
              placeholder={contactEmail}
            />
          </label>
          <label style={{ display: 'flex', alignItems: 'center', gap: 8 }}>
            <input
              type="checkbox"
              style={{ width: 'auto' }}
              checked={mfaRequiredForAll}
              onChange={(e) => setMfaRequiredForAll(e.target.checked)}
            />
            Require MFA (aal2) for all client users (default ON; can be disabled for non-admin staff)
          </label>
        </div>
      )}

      {step === 6 && (
        <div className="review-grid">
          <p><strong>Tenant:</strong> {tenantName} ({tenantCode})</p>
          <p><strong>Seats:</strong> {seats} · <strong>Expires:</strong> {expiresAt}</p>
          <p><strong>Features:</strong> {selectedFeatures.join(', ') || 'None'}</p>
          <p><strong>Initial Org:</strong> {orgCode.toUpperCase()} — {orgName || companyName}</p>
          <p><strong>Admin Invite:</strong> {adminName || contactPerson} &lt;{adminEmail || contactEmail}&gt;</p>
          <p><strong>Client MFA Policy:</strong> {mfaRequiredForAll ? 'Required for all users' : 'Optional for non-admin staff'}</p>
        </div>
      )}
      </div>

      {error && <div className="message">{error}</div>}

      <div className="wizard-actions">
        {step > 0 && (
          <button type="button" onClick={() => setStep(step - 1)}>Back</button>
        )}
        {step < 6 ? (
          <button type="button" className="primary" onClick={nextStep}>Next</button>
        ) : (
          <button type="button" className="primary" disabled={busy} onClick={() => void submitOnboarding()}>
            {busy ? 'Provisioning...' : 'Confirm & Provision Tenant'}
          </button>
        )}
      </div>
    </div>
  );
}
