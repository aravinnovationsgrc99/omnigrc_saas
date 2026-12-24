'use client';

import React, { useEffect, useState } from 'react';
import { apiRequest } from '@/lib/api-client';
import {
  UserCheck,
  ShieldCheck,
  AlertTriangle,
  Activity,
  ArrowRight,
  Lock,
} from 'lucide-react';

interface ConsentMetricsPayload {
  activeSubjects: number;
  erasedSubjects: number;
  minorSubjects: number;
  totalEvents: number;
  withdrawalsLast30Days: number;
  openDsrCount: number;
  purposeDeviations?: {
    alertCount: number;
    totalOccurrences: number;
  };
  grantRatePerPurpose: Array<{
    purposeId: string;
    code: string;
    name: string;
    legalBasis: string;
    status: string;
    grantedCount: number;
    totalSubjectsDecided: number;
    grantRatePct: number;
  }>;
  trend30d?: Array<{
    date: string;
    grants: number;
    withdrawals: number;
    expiries: number;
  }>;
  deliveries: {
    total: number;
    pending: number;
    delivered: number;
    acknowledged: number;
    failed: number;
    deadLettered: number;
    overdue: number;
  };
  slaBreaches: {
    overdueWithdrawals: number;
    tasksOpened: number;
    risksEscalated: number;
  };
  chainVerificationStatus: 'VERIFIED' | 'TAMPERED' | 'EMPTY';
  chainDetails?: {
    checkedSubjects: number;
    brokenSubjects: number;
    lastCheckpointAt: string | null;
  };
}

interface ConsentHealthWidgetProps {
  onNavigateToView?: (view: string, params?: Record<string, any>) => void;
}

export function ConsentHealthWidget({ onNavigateToView }: ConsentHealthWidgetProps) {
  const [data, setData] = useState<ConsentMetricsPayload | null>(null);
  const [loading, setLoading] = useState(true);
  const [errMsg, setErrMsg] = useState<string | null>(null);

  useEffect(() => {
    let active = true;
    apiRequest<ConsentMetricsPayload>('/consent/metrics')
      .then((res) => {
        if (active) setData(res);
      })
      .catch((err: any) => {
        if (active) setErrMsg(err?.message || 'Unable to load consent health metrics');
      })
      .finally(() => {
        if (active) setLoading(false);
      });
    return () => {
      active = false;
    };
  }, []);

  const chainColor =
    data?.chainVerificationStatus === 'VERIFIED'
      ? 'bg-emerald-50 text-emerald-800 border-emerald-200'
      : data?.chainVerificationStatus === 'TAMPERED'
        ? 'bg-rose-50 text-rose-800 border-rose-200'
        : 'bg-slate-100 text-slate-700 border-slate-200';

  return (
    <section
      data-testid="consent-health-widget"
      className="bg-white border border-slate-200 rounded-xl p-5 shadow-2xs space-y-4"
    >
      <div className="flex flex-col sm:flex-row sm:items-center justify-between gap-3 border-b border-slate-100 pb-3">
        <div className="flex items-center gap-2.5">
          <div className="w-8 h-8 rounded-lg bg-teal-50 border border-teal-200 flex items-center justify-center text-teal-700">
            <UserCheck size={17} />
          </div>
          <div>
            <h2 className="text-sm font-bold text-slate-900">Consent Health</h2>
            <p className="text-[11px] text-slate-500">
              Live subject ledger posture, grant rates, webhook SLAs, and cryptographic chain integrity.
            </p>
          </div>
        </div>
        <div className="flex items-center gap-2">
          {data && (
            <span
              className={`px-2.5 py-1 rounded-full border text-[11px] font-semibold inline-flex items-center gap-1 ${chainColor}`}
            >
              <Lock size={11} />
              Chain: {data.chainVerificationStatus}
            </span>
          )}
          {onNavigateToView && (
            <button
              type="button"
              onClick={() => onNavigateToView('consent', { initialTab: 'records' })}
              className="px-3 py-1.5 rounded-lg bg-teal-50 hover:bg-teal-100 text-teal-800 text-xs font-semibold inline-flex items-center gap-1 transition"
            >
              Open Consent <ArrowRight size={13} />
            </button>
          )}
        </div>
      </div>

      {loading && (
        <div className="text-xs text-slate-500 py-4">Loading Consent Health metrics...</div>
      )}
      {!loading && errMsg && (
        <div className="text-xs text-rose-700 bg-rose-50 border border-rose-200 rounded-lg p-3">
          {errMsg}
        </div>
      )}

      {!loading && data && (
        <>
          <div className="grid grid-cols-2 sm:grid-cols-6 gap-3">
            <button
              type="button"
              onClick={() => onNavigateToView?.('consent', { initialTab: 'records' })}
              className="text-left p-3 rounded-lg bg-slate-50 hover:bg-slate-100 border border-slate-200 transition"
            >
              <div className="text-[11px] text-slate-500 font-medium">Active Subjects</div>
              <div className="text-lg font-bold text-slate-900 mt-0.5">{data.activeSubjects}</div>
              <div className="text-[10px] text-slate-500">Minors: {data.minorSubjects}</div>
            </button>

            <button
              type="button"
              onClick={() => onNavigateToView?.('consent', { initialTab: 'records' })}
              className="text-left p-3 rounded-lg bg-slate-50 hover:bg-slate-100 border border-slate-200 transition"
            >
              <div className="text-[11px] text-slate-500 font-medium">Withdrawals (30d)</div>
              <div className="text-lg font-bold text-slate-900 mt-0.5">
                {data.withdrawalsLast30Days}
              </div>
              <div className="text-[10px] text-slate-500">Total events: {data.totalEvents}</div>
            </button>

            <button
              type="button"
              onClick={() => onNavigateToView?.('consent', { initialTab: 'deliveries' })}
              className="text-left p-3 rounded-lg bg-slate-50 hover:bg-slate-100 border border-slate-200 transition"
            >
              <div className="text-[11px] text-slate-500 font-medium">Deliveries Pending</div>
              <div className="text-lg font-bold text-slate-900 mt-0.5">
                {data.deliveries.pending}
              </div>
              <div className="text-[10px] text-slate-500">
                Overdue: {data.deliveries.overdue} · Failed: {data.deliveries.failed}
              </div>
            </button>

            <button
              type="button"
              onClick={() => onNavigateToView?.('consent', { initialTab: 'deliveries' })}
              className={`text-left p-3 rounded-lg border transition ${
                data.slaBreaches.overdueWithdrawals > 0
                  ? 'bg-rose-50 border-rose-200 hover:bg-rose-100'
                  : 'bg-slate-50 border-slate-200 hover:bg-slate-100'
              }`}
            >
              <div className="text-[11px] text-slate-500 font-medium flex items-center gap-1">
                {data.slaBreaches.overdueWithdrawals > 0 && (
                  <AlertTriangle size={12} className="text-rose-600" />
                )}
                SLA Breaches
              </div>
              <div className="text-lg font-bold text-slate-900 mt-0.5">
                {data.slaBreaches.overdueWithdrawals}
              </div>
              <div className="text-[10px] text-slate-500">
                Tasks: {data.slaBreaches.tasksOpened} · Risks: {data.slaBreaches.risksEscalated}
              </div>
            </button>

            <button
              type="button"
              onClick={() => onNavigateToView?.('consent', { initialTab: 'dsr' })}
              className="text-left p-3 rounded-lg bg-slate-50 hover:bg-slate-100 border border-slate-200 transition"
            >
              <div className="text-[11px] text-slate-500 font-medium">Open DSRs</div>
              <div className="text-lg font-bold text-slate-900 mt-0.5">{data.openDsrCount}</div>
              <div className="text-[10px] text-slate-500">Rights &amp; Erasure</div>
            </button>

            <button
              type="button"
              data-testid="consent-deviation-counter"
              onClick={() => onNavigateToView?.('consent', { initialTab: 'purposes' })}
              className={`text-left p-3 rounded-lg border transition ${
                (data.purposeDeviations?.alertCount || 0) > 0
                  ? 'bg-amber-50 border-amber-200 hover:bg-amber-100'
                  : 'bg-slate-50 border-slate-200 hover:bg-slate-100'
              }`}
            >
              <div className="text-[11px] text-slate-500 font-medium">Purpose Deviations</div>
              <div className="text-lg font-bold text-slate-900 mt-0.5">
                {data.purposeDeviations?.alertCount ?? 0}
              </div>
              <div className="text-[10px] text-slate-500">
                Calls: {data.purposeDeviations?.totalOccurrences ?? 0}
              </div>
            </button>
          </div>

          {data.trend30d && data.trend30d.length > 0 && (() => {
            const maxDay = Math.max(
              1,
              ...data.trend30d.map((d) => d.grants + d.withdrawals + d.expiries),
            );
            return (
              <div data-testid="consent-trend-30d" className="space-y-2">
                <div className="flex items-center justify-between text-[11px]">
                  <span className="font-bold uppercase tracking-wider text-slate-500">
                    30-Day Activity Trend
                  </span>
                  <div className="flex items-center gap-3 text-[10px] text-slate-500">
                    <span className="inline-flex items-center gap-1">
                      <span className="w-2 h-2 rounded-sm bg-emerald-500" /> Grants
                    </span>
                    <span className="inline-flex items-center gap-1">
                      <span className="w-2 h-2 rounded-sm bg-rose-500" /> Withdrawals
                    </span>
                    <span className="inline-flex items-center gap-1">
                      <span className="w-2 h-2 rounded-sm bg-amber-400" /> Expiries
                    </span>
                  </div>
                </div>
                <div className="flex items-end gap-[2px] h-16 p-2 rounded-lg bg-slate-50 border border-slate-200">
                  {data.trend30d.map((d) => {
                    const total = d.grants + d.withdrawals + d.expiries;
                    const gH = Math.round((d.grants / maxDay) * 44);
                    const wH = Math.round((d.withdrawals / maxDay) * 44);
                    const eH = Math.round((d.expiries / maxDay) * 44);
                    return (
                      <div
                        key={d.date}
                        title={`${d.date}: ${d.grants} grants, ${d.withdrawals} withdrawals, ${d.expiries} expiries`}
                        className="flex-1 flex flex-col justify-end h-full min-w-[3px]"
                      >
                        {total === 0 ? (
                          <div className="h-[2px] bg-slate-200 rounded-sm" />
                        ) : (
                          <>
                            {eH > 0 && <div style={{ height: `${eH}px` }} className="bg-amber-400" />}
                            {wH > 0 && <div style={{ height: `${wH}px` }} className="bg-rose-500" />}
                            {gH > 0 && <div style={{ height: `${gH}px` }} className="bg-emerald-500 rounded-t-[1px]" />}
                          </>
                        )}
                      </div>
                    );
                  })}
                </div>
              </div>
            );
          })()}

          {data.grantRatePerPurpose.length > 0 && (
            <div>
              <div className="flex items-center justify-between mb-2">
                <span className="text-[11px] font-bold uppercase tracking-wider text-slate-500 flex items-center gap-1">
                  <ShieldCheck size={12} className="text-teal-700" />
                  Grant Rate by Purpose
                </span>
                <button
                  type="button"
                  onClick={() => onNavigateToView?.('consent', { initialTab: 'purposes' })}
                  className="text-[11px] font-semibold text-teal-700 hover:underline"
                >
                  Manage Purposes →
                </button>
              </div>
              <div className="grid grid-cols-1 sm:grid-cols-2 lg:grid-cols-3 gap-2">
                {data.grantRatePerPurpose.slice(0, 6).map((p) => (
                  <div
                    key={p.purposeId}
                    className="p-2.5 rounded-lg border border-slate-200 bg-slate-50/70 space-y-1.5 text-xs"
                  >
                    <div className="flex items-center justify-between">
                      <div className="min-w-0 pr-2">
                        <div className="font-semibold text-slate-800 truncate">{p.name}</div>
                        <div className="text-[10px] font-mono text-slate-500">
                          {p.code} · {p.grantedCount}/{p.totalSubjectsDecided}
                        </div>
                      </div>
                      <span className="font-mono font-bold text-teal-800 shrink-0">
                        {p.grantRatePct}%
                      </span>
                    </div>
                    <div className="h-1.5 w-full rounded-full bg-slate-200 overflow-hidden">
                      <div
                        className="h-full bg-teal-600 rounded-full"
                        style={{ width: `${Math.min(100, Math.max(0, p.grantRatePct))}%` }}
                      />
                    </div>
                  </div>
                ))}
              </div>
            </div>
          )}

          <div className="flex flex-wrap items-center gap-3 pt-1 text-[11px] text-slate-600">
            <Activity size={13} className="text-teal-700" />
            <button
              type="button"
              onClick={() => onNavigateToView?.('consent', { initialTab: 'notices' })}
              className="hover:text-teal-800 font-medium underline"
            >
              Notices
            </button>
            <button
              type="button"
              onClick={() => onNavigateToView?.('consent', { initialTab: 'integrations' })}
              className="hover:text-teal-800 font-medium underline"
            >
              Integrations
            </button>
            <button
              type="button"
              onClick={() => onNavigateToView?.('consent', { initialTab: 'dsr' })}
              className="hover:text-teal-800 font-medium underline"
            >
              DSR Queue
            </button>
            <button
              type="button"
              onClick={() => onNavigateToView?.('consent', { initialTab: 'settings' })}
              className="hover:text-teal-800 font-medium underline"
            >
              API Keys &amp; Retention Settings
            </button>
          </div>
        </>
      )}
    </section>
  );
}
