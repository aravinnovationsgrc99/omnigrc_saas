'use client';

import React, { useState, useEffect, useCallback, Suspense } from 'react';
import { useSearchParams } from 'next/navigation';

interface PrefPurpose {
  id: string;
  code: string;
  name: string;
  description?: string | null;
  legalBasis: string;
  retentionDays: number;
  required: boolean;
}

interface PrefState {
  purposeId: string;
  status: 'GRANT' | 'DENY' | 'WITHDRAW' | 'EXPIRE';
  noticeVersion: number;
  updatedAt: string;
}

interface PrefEvent {
  id: string;
  seq: number;
  action: string;
  noticeVersion: number;
  channel: string;
  occurredAt: string;
  purpose?: { code: string; name: string };
}

interface PrefPayload {
  subjectRef: string;
  language: string;
  activeNotice: {
    id: string;
    title?: string | null;
    language: string;
    text: string;
    version: number;
    purposeIds: string[];
  } | null;
  availableLanguages: string[];
  purposes: PrefPurpose[];
  states: PrefState[];
  events: PrefEvent[];
}

function PreferenceCentreContent() {
  const searchParams = useSearchParams();
  const token = searchParams.get('token') || '';

  const [data, setData] = useState<PrefPayload | null>(null);
  const [lang, setLang] = useState<string>('');
  const [loading, setLoading] = useState(true);
  const [saving, setSaving] = useState(false);
  const [error, setError] = useState<string | null>(null);
  const [banner, setBanner] = useState<string | null>(null);

  const loadData = useCallback(
    async (requestedLang?: string) => {
      if (!token) {
        setError('Missing consent preference token (?token=...).');
        setLoading(false);
        return;
      }
      setLoading(true);
      setError(null);
      try {
        const lq = requestedLang ? `&lang=${encodeURIComponent(requestedLang)}` : '';
        const res = await fetch(
          `/api/v1/consent/preferences?token=${encodeURIComponent(token)}${lq}`,
          { cache: 'no-store' },
        );
        if (!res.ok) {
          const errJson = await res.json().catch(() => ({}));
          throw new Error(errJson.message || `Failed to load preferences (${res.status})`);
        }
        const json: PrefPayload = await res.json();
        setData(json);
        if (!requestedLang) {
          setLang(json.language || 'en');
        }
      } catch (err: any) {
        setError(err?.message || 'Unable to load preference centre.');
      } finally {
        setLoading(false);
      }
    },
    [token],
  );

  useEffect(() => {
    loadData();
  }, [loadData]);

  const handleToggle = async (purpose: PrefPurpose, nextGrant: boolean) => {
    setSaving(true);
    setBanner(null);
    try {
      const res = await fetch('/api/v1/consent/preferences/submit', {
        method: 'POST',
        headers: { 'Content-Type': 'application/json' },
        body: JSON.stringify({
          token,
          purposes: [{ code: purpose.code, action: nextGrant ? 'GRANT' : 'WITHDRAW' }],
          channel: 'PREFERENCE_CENTRE',
        }),
      });
      if (!res.ok) {
        const errJson = await res.json().catch(() => ({}));
        throw new Error(errJson.message || 'Update failed');
      }
      setBanner(
        nextGrant
          ? `Granted consent for ${purpose.name}.`
          : `Withdrew consent for ${purpose.name}.`,
      );
      await loadData(lang);
    } catch (err: any) {
      setError(err?.message || 'Failed to save preference.');
    } finally {
      setSaving(false);
    }
  };

  const handleWithdrawAll = async () => {
    setSaving(true);
    setBanner(null);
    try {
      const res = await fetch('/api/v1/consent/preferences/submit', {
        method: 'POST',
        headers: { 'Content-Type': 'application/json' },
        body: JSON.stringify({
          token,
          withdrawAll: true,
          channel: 'PREFERENCE_CENTRE',
        }),
      });
      if (!res.ok) {
        const errJson = await res.json().catch(() => ({}));
        throw new Error(errJson.message || 'Withdraw all failed');
      }
      setBanner('All consent-based purposes have been withdrawn.');
      await loadData(lang);
    } catch (err: any) {
      setError(err?.message || 'Failed to withdraw all.');
    } finally {
      setSaving(false);
    }
  };

  if (loading && !data) {
    return (
      <main className="min-h-screen bg-slate-50 py-10 px-4">
        <div className="max-w-3xl mx-auto bg-white border border-slate-200 rounded-xl p-8 text-sm text-slate-600">
          Loading consent preferences...
        </div>
      </main>
    );
  }

  if (error && !data) {
    return (
      <main className="min-h-screen bg-slate-50 py-10 px-4">
        <div
          role="alert"
          className="max-w-3xl mx-auto bg-white border border-red-200 rounded-xl p-8 text-sm text-red-800 space-y-2"
        >
          <h1 className="text-lg font-bold">Preference Centre Unavailable</h1>
          <p>{error}</p>
        </div>
      </main>
    );
  }

  const stateByPurposeId = new Map((data?.states || []).map((s) => [s.purposeId, s]));

  return (
    <main className="min-h-screen bg-slate-50 py-10 px-4 text-slate-900">
      <div className="max-w-3xl mx-auto space-y-6">
        <header className="bg-white border border-slate-200 rounded-xl p-6 flex flex-col sm:flex-row sm:items-center sm:justify-between gap-4">
          <div>
            <h1 className="text-xl font-bold text-slate-900">Privacy &amp; Consent Preferences</h1>
            <p className="text-xs text-slate-600 mt-1">
              Subject Reference: <span className="font-mono font-semibold">{data?.subjectRef}</span>
            </p>
          </div>
          <div className="flex items-center gap-3">
            {data && data.availableLanguages.length > 0 && (
              <label className="text-xs text-slate-700 flex items-center gap-1.5">
                <span>Language:</span>
                <select
                  aria-label="Notice language"
                  value={lang || data.language}
                  onChange={(e) => {
                    setLang(e.target.value);
                    loadData(e.target.value);
                  }}
                  className="border border-slate-300 rounded-md px-2 py-1 text-xs bg-white"
                >
                  {data.availableLanguages.map((l) => (
                    <option key={l} value={l}>
                      {l.toUpperCase()}
                    </option>
                  ))}
                </select>
              </label>
            )}
            <button
              type="button"
              disabled={saving}
              onClick={handleWithdrawAll}
              className="px-3.5 py-2 rounded-lg bg-rose-700 text-white text-xs font-semibold hover:bg-rose-800 disabled:opacity-50"
            >
              Withdraw All
            </button>
          </div>
        </header>

        {banner && (
          <div
            role="status"
            className="bg-emerald-50 border border-emerald-200 text-emerald-900 rounded-xl px-4 py-3 text-xs font-semibold"
          >
            {banner}
          </div>
        )}

        {data?.activeNotice && (
          <section
            aria-labelledby="notice-heading"
            className="bg-white border border-slate-200 rounded-xl p-6 space-y-2"
          >
            <div className="flex items-center justify-between">
              <h2 id="notice-heading" className="text-sm font-bold text-slate-900">
                {data.activeNotice.title || 'Active Privacy Notice'}
              </h2>
              <span className="text-[11px] font-mono text-slate-500">
                v{data.activeNotice.version} · {data.activeNotice.language.toUpperCase()}
              </span>
            </div>
            <p className="text-xs text-slate-700 leading-relaxed">{data.activeNotice.text}</p>
          </section>
        )}

        <section
          aria-labelledby="purposes-heading"
          className="bg-white border border-slate-200 rounded-xl overflow-hidden"
        >
          <div className="px-6 py-4 border-b border-slate-200">
            <h2 id="purposes-heading" className="text-sm font-bold text-slate-900">
              Data Processing Purposes
            </h2>
          </div>
          <div className="divide-y divide-slate-100">
            {(data?.purposes || []).map((p) => {
              const st = stateByPurposeId.get(p.id);
              const isGranted = st?.status === 'GRANT';
              const isConsentBasis = p.legalBasis.toUpperCase() === 'CONSENT';

              return (
                <div
                  key={p.id}
                  className="p-5 flex flex-col sm:flex-row sm:items-center justify-between gap-4"
                >
                  <div className="space-y-1">
                    <div className="flex items-center gap-2">
                      <span className="text-sm font-semibold text-slate-900">{p.name}</span>
                      <span className="text-[10px] font-mono px-2 py-0.5 rounded bg-slate-100 text-slate-700">
                        {p.legalBasis} · {p.retentionDays}d
                      </span>
                    </div>
                    {p.description && <p className="text-xs text-slate-600">{p.description}</p>}
                    <div className="text-[11px] text-slate-500">
                      Current state:{' '}
                      <strong className="font-mono">
                        {!isConsentBasis ? `NOT_REQUIRED (${p.legalBasis})` : st?.status || 'NONE'}
                      </strong>
                      {st ? ` · Notice v${st.noticeVersion}` : ''}
                    </div>
                  </div>
                  <div className="flex items-center gap-2 shrink-0">
                    {isConsentBasis ? (
                      <button
                        type="button"
                        role="switch"
                        aria-checked={isGranted}
                        aria-label={`${isGranted ? 'Withdraw' : 'Grant'} consent for ${p.name}`}
                        disabled={saving}
                        onClick={() => handleToggle(p, !isGranted)}
                        className={`px-3.5 py-2 rounded-lg text-xs font-semibold border transition ${
                          isGranted
                            ? 'bg-emerald-50 border-emerald-300 text-emerald-900 hover:bg-rose-50 hover:border-rose-300 hover:text-rose-900'
                            : 'bg-white border-slate-300 text-slate-800 hover:bg-teal-700 hover:text-white hover:border-teal-700'
                        }`}
                      >
                        {isGranted ? 'Granted (Click to Withdraw)' : 'Not Granted (Click to Grant)'}
                      </button>
                    ) : (
                      <span className="text-[11px] font-semibold text-slate-500 px-3 py-1.5 bg-slate-100 rounded-lg">
                        Required by {p.legalBasis}
                      </span>
                    )}
                  </div>
                </div>
              );
            })}
          </div>
        </section>

        <section
          aria-labelledby="history-heading"
          className="bg-white border border-slate-200 rounded-xl overflow-hidden"
        >
          <div className="px-6 py-4 border-b border-slate-200">
            <h2 id="history-heading" className="text-sm font-bold text-slate-900">
              Consent Decision History
            </h2>
          </div>
          {!data?.events || data.events.length === 0 ? (
            <div className="p-6 text-xs text-slate-500">No consent events recorded yet.</div>
          ) : (
            <table className="w-full text-left border-collapse text-xs">
              <thead>
                <tr className="bg-slate-50 border-b border-slate-200 text-[11px] font-semibold text-slate-500 uppercase">
                  <th className="py-2.5 px-4">Date</th>
                  <th className="py-2.5 px-4">Purpose</th>
                  <th className="py-2.5 px-4">Action</th>
                  <th className="py-2.5 px-4">Notice Version</th>
                </tr>
              </thead>
              <tbody className="divide-y divide-slate-100">
                {data.events.map((ev) => (
                  <tr key={ev.id}>
                    <td className="py-2.5 px-4 text-slate-600">
                      {new Date(ev.occurredAt).toLocaleString()}
                    </td>
                    <td className="py-2.5 px-4 font-semibold text-slate-800">
                      {ev.purpose?.name || ev.purpose?.code || 'Purpose'}
                    </td>
                    <td className="py-2.5 px-4 font-mono">{ev.action}</td>
                    <td className="py-2.5 px-4 font-mono">v{ev.noticeVersion}</td>
                  </tr>
                ))}
              </tbody>
            </table>
          )}
        </section>
      </div>
    </main>
  );
}

export default function ConsentPreferencesPage() {
  return (
    <Suspense
      fallback={
        <div className="min-h-screen bg-slate-50 p-10 text-center text-sm text-slate-600">
          Loading consent preferences...
        </div>
      }
    >
      <PreferenceCentreContent />
    </Suspense>
  );
}
