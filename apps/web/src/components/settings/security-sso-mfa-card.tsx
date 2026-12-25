'use client';

import React, { useEffect, useState } from 'react';
import { ShieldCheck, KeyRound, Lock, RefreshCw } from 'lucide-react';
import { Role } from '@omnigrc/shared';
import { useAuth } from '@/context/auth-context';
import { useToast } from '@/context/toast-context';
import { apiRequest } from '@/lib/api-client';

export function SecuritySsoMfaCard() {
  const { user, refreshUser } = useAuth();
  const { addToast } = useToast();
  const isAdmin = user?.role === Role.ADMIN || user?.role === Role.MSSP_ADMIN;

  // MFA state (all authenticated users)
  const [mfaEnabled, setMfaEnabled] = useState(Boolean((user as any)?.mfaEnabled));
  const [enrolSecret, setEnrolSecret] = useState<string | null>(null);
  const [enrolUrl, setEnrolUrl] = useState<string | null>(null);
  const [totpCode, setTotpCode] = useState('');
  const [recoveryCodes, setRecoveryCodes] = useState<string[]>([]);
  const [disableCode, setDisableCode] = useState('');

  // Admin policy + OIDC state
  const [requireMfa, setRequireMfa] = useState(false);
  const [idleMinutes, setIdleMinutes] = useState(480);
  const [oidcEnabled, setOidcEnabled] = useState(false);
  const [discoveryUrl, setDiscoveryUrl] = useState('');
  const [clientId, setClientId] = useState('');
  const [clientSecret, setClientSecret] = useState('');
  const [allowedDomains, setAllowedDomains] = useState('');
  const [groupMappingJson, setGroupMappingJson] = useState('{"privacy-officers":"PRIVACY_OFFICER"}');
  const [defaultRole, setDefaultRole] = useState<string>('EXTERNAL_AUDITOR');
  const [autoProvision, setAutoProvision] = useState(false);
  const [enforceSso, setEnforceSso] = useState(false);
  const [breakGlassEmail, setBreakGlassEmail] = useState('');

  useEffect(() => {
    if (!isAdmin && user?.role !== Role.PRIVACY_OFFICER && user?.role !== Role.EXTERNAL_AUDITOR) return;
    apiRequest('/auth/security-policy')
      .then((res: any) => {
        setRequireMfa(Boolean(res?.requireMfaForPrivileged));
        setIdleMinutes(Number(res?.sessionIdleTimeoutMinutes || 480));
      })
      .catch(() => {});
    if (isAdmin) {
      apiRequest('/auth/sso/oidc/config')
        .then((res: any) => {
          const c = res?.config;
          if (!c) return;
          setOidcEnabled(Boolean(c.enabled));
          setDiscoveryUrl(c.discoveryUrl || '');
          setClientId(c.clientId || '');
          setAllowedDomains((c.allowedEmailDomains || []).join(', '));
          setGroupMappingJson(JSON.stringify(c.groupToRoleMapping || {}));
          setDefaultRole(c.defaultRole || 'EXTERNAL_AUDITOR');
          setAutoProvision(Boolean(c.autoProvision));
          setEnforceSso(Boolean(c.enforceSso));
          setBreakGlassEmail(c.breakGlassAdminEmail || '');
        })
        .catch(() => {});
    }
  }, [isAdmin, user?.role]);

  const handleStartMfa = async () => {
    try {
      const res: any = await apiRequest('/auth/mfa/enrol/start', { method: 'POST' });
      setEnrolSecret(res.secret);
      setEnrolUrl(res.otpauthUrl);
      setRecoveryCodes([]);
    } catch (err: any) {
      addToast(err?.message || 'Failed to start MFA enrolment', 'error');
    }
  };

  const handleConfirmMfa = async (e: React.FormEvent) => {
    e.preventDefault();
    try {
      const res: any = await apiRequest('/auth/mfa/enrol/confirm', {
        method: 'POST',
        body: JSON.stringify({ code: totpCode.trim() }),
      });
      setMfaEnabled(true);
      setRecoveryCodes(res.recoveryCodes || []);
      setEnrolSecret(null);
      setEnrolUrl(null);
      setTotpCode('');
      await refreshUser().catch(() => {});
      addToast('TOTP MFA enabled. Save your recovery codes.', 'success');
    } catch (err: any) {
      addToast(err?.message || 'MFA verification failed', 'error');
    }
  };

  const handleDisableMfa = async (e: React.FormEvent) => {
    e.preventDefault();
    try {
      await apiRequest('/auth/mfa/disable', {
        method: 'POST',
        body: JSON.stringify({ code: disableCode.trim() }),
      });
      setMfaEnabled(false);
      setDisableCode('');
      addToast('MFA disabled', 'success');
    } catch (err: any) {
      addToast(err?.message || 'Failed to disable MFA', 'error');
    }
  };

  const handleSavePolicy = async (e: React.FormEvent) => {
    e.preventDefault();
    try {
      await apiRequest('/auth/security-policy', {
        method: 'PUT',
        body: JSON.stringify({
          requireMfaForPrivileged: requireMfa,
          sessionIdleTimeoutMinutes: Number(idleMinutes),
        }),
      });
      addToast('Security policy saved', 'success');
    } catch (err: any) {
      addToast(err?.message || 'Failed to save security policy', 'error');
    }
  };

  const handleSaveOidc = async (e: React.FormEvent) => {
    e.preventDefault();
    try {
      let mapping: Record<string, string> = {};
      if (groupMappingJson.trim()) mapping = JSON.parse(groupMappingJson);
      await apiRequest('/auth/sso/oidc/config', {
        method: 'PUT',
        body: JSON.stringify({
          enabled: oidcEnabled,
          discoveryUrl: discoveryUrl.trim(),
          clientId: clientId.trim(),
          ...(clientSecret.trim() ? { clientSecret: clientSecret.trim() } : {}),
          allowedEmailDomains: allowedDomains.split(',').map((s) => s.trim()).filter(Boolean),
          groupToRoleMapping: mapping,
          defaultRole,
          autoProvision,
          enforceSso,
          breakGlassAdminEmail: breakGlassEmail.trim() || undefined,
        }),
      });
      setClientSecret('');
      addToast('OIDC SSO configuration saved', 'success');
    } catch (err: any) {
      addToast(err?.message || 'Failed to save OIDC config', 'error');
    }
  };

  return (
    <div data-testid="security-sso-mfa-card" className="bg-white border border-slate-200 rounded-2xl p-6 space-y-5 shadow-xs">
      <div className="flex items-center gap-2 border-b border-slate-100 pb-3">
        <ShieldCheck className="w-5 h-5 text-teal-600" />
        <div>
          <h3 className="text-sm font-bold text-slate-900">Authentication Security: TOTP MFA, OIDC SSO &amp; Session Policy</h3>
          <p className="text-xs text-slate-500">SCIM directory sync is not included; configure OIDC group-to-role mapping and optional auto-provisioning.</p>
        </div>
      </div>

      {/* Personal TOTP MFA section */}
      <div className="p-4 rounded-xl bg-slate-50 border border-slate-200 space-y-3 text-xs">
        <div className="flex items-center justify-between">
          <div className="font-bold text-slate-900 flex items-center gap-1.5">
            <KeyRound size={14} className="text-teal-600" /> Multi-Factor Authentication (TOTP)
          </div>
          <span
            data-testid="mfa-status-badge"
            className={`px-2 py-0.5 rounded-full text-[10px] font-bold border ${
              mfaEnabled ? 'bg-emerald-50 text-emerald-800 border-emerald-200' : 'bg-slate-200 text-slate-700 border-slate-300'
            }`}
          >
            {mfaEnabled ? 'ENABLED' : 'NOT ENROLLED'}
          </span>
        </div>

        {!mfaEnabled && !enrolSecret && (
          <button
            type="button"
            data-testid="mfa-enrol-start-btn"
            onClick={handleStartMfa}
            className="px-3 py-1.5 rounded-lg bg-teal-600 hover:bg-teal-700 text-white font-semibold"
          >
            Enrol TOTP Authenticator
          </button>
        )}

        {enrolSecret && (
          <form onSubmit={handleConfirmMfa} className="space-y-2">
            <div className="p-2.5 bg-white border border-slate-300 rounded-lg font-mono text-[11px] break-all">
              <div><strong>Secret:</strong> <span data-testid="mfa-secret-value">{enrolSecret}</span></div>
              <div className="text-slate-500 mt-1">{enrolUrl}</div>
            </div>
            <div className="flex gap-2">
              <input
                type="text"
                required
                data-testid="mfa-confirm-code-input"
                placeholder="6-digit TOTP code"
                value={totpCode}
                onChange={(e) => setTotpCode(e.target.value)}
                className="px-2.5 py-1.5 rounded-lg border border-slate-300 bg-white w-48"
              />
              <button
                type="submit"
                data-testid="mfa-confirm-btn"
                className="px-3 py-1.5 rounded-lg bg-emerald-600 text-white font-semibold"
              >
                Verify &amp; Enable MFA
              </button>
            </div>
          </form>
        )}

        {recoveryCodes.length > 0 && (
          <div data-testid="mfa-recovery-codes" className="p-3 rounded-lg bg-amber-50 border border-amber-200 space-y-1">
            <div className="font-bold text-amber-900">Single-Use Recovery Codes (save now):</div>
            <div className="grid grid-cols-2 sm:grid-cols-4 gap-1 font-mono text-[11px]">
              {recoveryCodes.map((c) => <span key={c}>{c}</span>)}
            </div>
          </div>
        )}

        {mfaEnabled && (
          <form onSubmit={handleDisableMfa} className="flex flex-wrap items-center gap-2 pt-1">
            <input
              type="text"
              required
              placeholder="TOTP or recovery code"
              value={disableCode}
              onChange={(e) => setDisableCode(e.target.value)}
              className="px-2.5 py-1.5 rounded-lg border border-slate-300 bg-white w-48"
            />
            <button type="submit" className="px-3 py-1.5 rounded-lg bg-rose-50 border border-rose-200 text-rose-800 font-semibold">
              Disable MFA
            </button>
          </form>
        )}
      </div>

      {/* Admin-only Org Policy & OIDC SSO Config */}
      {isAdmin && (
        <>
          <form onSubmit={handleSavePolicy} className="p-4 rounded-xl bg-white border border-slate-200 space-y-3 text-xs">
            <div className="font-bold text-slate-900 flex items-center gap-1.5">
              <Lock size={14} className="text-slate-600" /> Organization MFA &amp; Session Timeout Policy
            </div>
            <div className="flex flex-wrap items-center gap-4">
              <label className="inline-flex items-center gap-2">
                <input type="checkbox" checked={requireMfa} onChange={(e) => setRequireMfa(e.target.checked)} />
                Require MFA for ADMIN and PRIVACY_OFFICER
              </label>
              <label className="inline-flex items-center gap-2">
                Idle Timeout (minutes):
                <input
                  type="number"
                  min={5}
                  max={10080}
                  value={idleMinutes}
                  onChange={(e) => setIdleMinutes(Number(e.target.value))}
                  className="w-24 px-2 py-1 rounded border border-slate-300"
                />
              </label>
              <button type="submit" className="px-3 py-1.5 rounded-lg bg-slate-900 text-white font-semibold">
                Save Policy
              </button>
            </div>
          </form>

          <form onSubmit={handleSaveOidc} data-testid="oidc-config-form" className="p-4 rounded-xl bg-white border border-slate-200 space-y-3 text-xs">
            <div className="flex items-center justify-between">
              <div className="font-bold text-slate-900">OIDC Single Sign-On (PKCE S256 + RS256 JWKS)</div>
              <label className="inline-flex items-center gap-1.5 font-semibold">
                <input type="checkbox" checked={oidcEnabled} onChange={(e) => setOidcEnabled(e.target.checked)} />
                Enabled
              </label>
            </div>
            <div className="grid grid-cols-1 md:grid-cols-2 gap-2">
              <input placeholder="Discovery URL (e.g. https://idp/.well-known/openid-configuration)" value={discoveryUrl} onChange={(e) => setDiscoveryUrl(e.target.value)} className="px-2.5 py-1.5 rounded-lg border border-slate-300" />
              <input placeholder="Client ID" value={clientId} onChange={(e) => setClientId(e.target.value)} className="px-2.5 py-1.5 rounded-lg border border-slate-300" />
              <input type="password" placeholder="Client Secret (leave blank to keep existing)" value={clientSecret} onChange={(e) => setClientSecret(e.target.value)} className="px-2.5 py-1.5 rounded-lg border border-slate-300" />
              <input placeholder="Allowed Email Domains (comma separated)" value={allowedDomains} onChange={(e) => setAllowedDomains(e.target.value)} className="px-2.5 py-1.5 rounded-lg border border-slate-300" />
              <input placeholder='Group-to-Role JSON (e.g. {"dpo":"PRIVACY_OFFICER"})' value={groupMappingJson} onChange={(e) => setGroupMappingJson(e.target.value)} className="px-2.5 py-1.5 rounded-lg border border-slate-300 font-mono text-[11px]" />
              <select value={defaultRole} onChange={(e) => setDefaultRole(e.target.value)} className="px-2.5 py-1.5 rounded-lg border border-slate-300 bg-white">
                <option value="EXTERNAL_AUDITOR">Default Role: EXTERNAL_AUDITOR (least privilege)</option>
                <option value="ANALYST">Default Role: ANALYST</option>
                <option value="PRIVACY_OFFICER">Default Role: PRIVACY_OFFICER</option>
              </select>
              <input placeholder="Break-glass local admin email" value={breakGlassEmail} onChange={(e) => setBreakGlassEmail(e.target.value)} className="px-2.5 py-1.5 rounded-lg border border-slate-300" />
            </div>
            <div className="flex flex-wrap items-center gap-4">
              <label className="inline-flex items-center gap-1.5">
                <input type="checkbox" checked={autoProvision} onChange={(e) => setAutoProvision(e.target.checked)} />
                Allow auto-provisioning
              </label>
              <label className="inline-flex items-center gap-1.5">
                <input type="checkbox" checked={enforceSso} onChange={(e) => setEnforceSso(e.target.checked)} />
                Enforce SSO (disable local password except break-glass)
              </label>
              <button type="submit" className="px-3 py-1.5 rounded-lg bg-teal-600 text-white font-semibold inline-flex items-center gap-1">
                <RefreshCw size={12} /> Save OIDC Config
              </button>
            </div>
          </form>
        </>
      )}
    </div>
  );
}
