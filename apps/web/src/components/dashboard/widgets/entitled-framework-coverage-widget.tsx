'use client';

import React from 'react';
import { EntitledFrameworkCoverageSummaryDto, ControlCoverageMetricsDto } from '@omnigrc/shared';
import { Layers, Lock, AlertCircle, ChevronRight } from 'lucide-react';
import { ModuleNotLicensedCard } from '@/components/ui/module-not-licensed-card';

interface EntitledFrameworkCoverageWidgetProps {
  metrics?: EntitledFrameworkCoverageSummaryDto[];
  controls?: ControlCoverageMetricsDto;
  onNavigateToView?: (view: string, params?: Record<string, any>) => void;
}

export function EntitledFrameworkCoverageWidget({
  metrics = [],
  controls,
  onNavigateToView,
}: EntitledFrameworkCoverageWidgetProps) {
  if (controls?.isAvailable === false) {
    return (
      <ModuleNotLicensedCard
        title="Framework Coverage"
        description="Compliance framework alignment"
        icon={<Layers size={18} />}
      />
    );
  }

  const colorPalette = ['#0d9488', '#3b82f6', '#8b5cf6', '#ec4899', '#f59e0b', '#6366f1'];
  const hasUnavailable = metrics.some((fw) => fw.status === 'UNAVAILABLE');
  const inScopeFrameworks = metrics.filter((fw) => !fw.code.startsWith('NIST_'));
  const activeScope = inScopeFrameworks.length > 0 ? inScopeFrameworks : metrics;
  const dpdp = activeScope.find((fw) => fw.code === 'DPDP') || activeScope[0];
  const otherFrameworks = activeScope.filter((fw) => !dpdp || fw.code !== dpdp.code);

  if (!metrics || metrics.length === 0) {
    return (
      <div className="w-full min-w-0 bg-white border border-slate-200 rounded-xl p-5 shadow-2xs flex flex-col justify-between h-full overflow-hidden">
        <div className="min-w-0">
          <div className="flex items-center justify-between gap-2 mb-3 pb-3 border-b border-slate-100">
            <div className="flex items-center gap-2.5 min-w-0">
              <div className="p-2 bg-slate-100 border border-slate-200 rounded-lg text-slate-600 shrink-0">
                <Lock size={18} />
              </div>
              <div className="min-w-0">
                <h3 className="text-sm font-semibold text-slate-900 truncate">Entitled Framework Coverage</h3>
                <p className="text-xs text-slate-500 truncate">Licensed framework compliance posture</p>
              </div>
            </div>
            <button
              onClick={() => onNavigateToView?.('frameworks')}
              className="text-xs font-semibold text-teal-700 hover:text-teal-800 flex items-center gap-1 hover:underline shrink-0"
              title="Open Framework Library"
            >
              <span>Frameworks</span>
              <ChevronRight size={14} />
            </button>
          </div>
          <div className="p-4 bg-slate-50 border border-dashed border-slate-200 rounded-lg text-center text-xs text-slate-500 font-medium">
            No entitled frameworks active for this organization.
          </div>
        </div>
      </div>
    );
  }

  return (
    <div className="w-full min-w-0 bg-white border border-slate-200 rounded-xl p-5 shadow-2xs hover:shadow-md transition-shadow flex flex-col justify-between h-full overflow-hidden">
      <div className="min-w-0">
        <div className="flex items-center justify-between gap-2 mb-4 pb-3 border-b border-slate-100">
          <div className="flex items-center gap-2.5 min-w-0">
            <div className="p-2 bg-teal-50 border border-teal-100 rounded-lg text-teal-600 shrink-0">
              <Layers size={18} />
            </div>
            <div className="min-w-0">
              <h3 className="text-sm font-semibold text-slate-900 truncate">Entitled Framework Coverage</h3>
              <p className="text-xs text-slate-500 truncate">Authoritative clause coverage across licensed frameworks</p>
            </div>
          </div>
          <button
            onClick={() => onNavigateToView?.('frameworks')}
            className="text-xs font-semibold text-teal-700 hover:text-teal-800 flex items-center gap-1 hover:underline shrink-0"
            title="Open Framework Library"
          >
            <span>Frameworks</span>
            <ChevronRight size={14} />
          </button>
        </div>

        {hasUnavailable && (
          <div className="mb-3 px-3 py-2 bg-amber-50 border border-amber-200 rounded-lg text-[11px] text-amber-800 flex items-center gap-2">
            <AlertCircle size={14} className="text-amber-600 shrink-0" />
            <span>One or more framework coverage calculations timed out. Existing framework data is preserved.</span>
          </div>
        )}

        {/* Headline DPDP Coverage */}
        {dpdp && (
          <div
            onClick={() => onNavigateToView?.('frameworks', { frameworkCode: dpdp.code })}
            className="mb-4 p-3.5 rounded-lg border border-teal-200 bg-teal-50/60 hover:bg-teal-50 transition-colors cursor-pointer"
          >
            <div className="flex items-center justify-between gap-2">
              <div className="min-w-0">
                <div className="text-[11px] font-semibold uppercase tracking-wide text-teal-800">
                  Headline Framework · {dpdp.code}
                </div>
                <div className="text-xs text-slate-700 truncate mt-0.5">{dpdp.name}</div>
              </div>
              <div className="text-right shrink-0">
                <div className="text-xl font-bold text-teal-900 omni-mono">{dpdp.coveragePercentage}%</div>
                <div className="text-[11px] font-medium text-teal-800">
                  {dpdp.covered} of {dpdp.totalReferences} clauses covered
                </div>
              </div>
            </div>
          </div>
        )}

        {/* In-Scope Frameworks List beneath */}
        <div className="mb-3 space-y-2.5">
          {otherFrameworks.length === 0 ? (
            <div className="text-xs text-slate-500 text-center py-4 border border-dashed border-slate-200 rounded-lg">
              No additional in-scope framework coverage data available
            </div>
          ) : (
            otherFrameworks.map((fw, index) => {
              const isUnavailable = fw.status === 'UNAVAILABLE';
              const barColor = isUnavailable ? '#94A3B8' : colorPalette[index % colorPalette.length];
              const pct = isUnavailable ? 0 : fw.coveragePercentage;
              return (
                <div
                  key={fw.frameworkId || fw.code}
                  onClick={() => onNavigateToView?.('frameworks', { frameworkCode: fw.code })}
                  className="space-y-1 cursor-pointer group"
                >
                  <div className="flex items-center justify-between gap-2 text-xs">
                    <div className="flex items-center gap-1.5 min-w-0">
                      <span className="w-2 h-2 rounded-full shrink-0" style={{ backgroundColor: barColor }} />
                      <span className="font-semibold text-slate-800 group-hover:text-teal-700 truncate">
                        {fw.code}
                      </span>
                      <span className="text-[11px] text-slate-500 whitespace-nowrap">
                        {isUnavailable
                          ? 'Unavailable'
                          : `${fw.covered} of ${fw.totalReferences} clauses covered`}
                      </span>
                    </div>
                    <span className="font-bold text-slate-900 omni-mono shrink-0">{pct}%</span>
                  </div>
                  <div className="w-full bg-slate-100 h-2 rounded-full overflow-hidden">
                    <div
                      className="h-full rounded-full transition-all duration-300"
                      style={{ width: `${Math.min(100, Math.max(0, pct))}%`, backgroundColor: barColor }}
                    />
                  </div>
                </div>
              );
            })
          )}
        </div>
      </div>

      {/* Control Register Count & Review Link */}
      {controls && (
        <div className="pt-3 border-t border-slate-100 flex items-center justify-between gap-2 text-xs text-slate-600 flex-wrap">
          <div>
            <button
              type="button"
              onClick={() => onNavigateToView?.('controls')}
              className="font-semibold text-slate-800 hover:text-teal-700 hover:underline omni-mono"
            >
              {controls.total} controls
            </button>
            <span className="text-slate-500 ml-1">in control register</span>
          </div>
          <button
            type="button"
            onClick={() => onNavigateToView?.('controls', { status: 'NEEDS_REVIEW' })}
            className="text-[11px] font-semibold text-amber-800 hover:text-amber-900 hover:underline"
          >
            Needs review →
          </button>
        </div>
      )}
    </div>
  );
}
