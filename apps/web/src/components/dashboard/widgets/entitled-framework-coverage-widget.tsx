'use client';

import React from 'react';
import { EntitledFrameworkCoverageSummaryDto, ControlCoverageMetricsDto } from '@omnigrc/shared';
import { Layers, Lock, ShieldCheck, AlertCircle, HelpCircle, ChevronRight } from 'lucide-react';
import { HorizontalBarChart, BarItem } from '../charts/horizontal-bar-chart';
import { AnimatedCountUp } from '@/components/ui/animated-count-up';

import { ModuleNotLicensedCard } from '@/components/ui/module-not-licensed-card';

interface EntitledFrameworkCoverageWidgetProps {
  metrics?: EntitledFrameworkCoverageSummaryDto[];
  controls?: ControlCoverageMetricsDto;
  onNavigateToView?: (view: string) => void;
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

  const coverageItems: BarItem[] = metrics.map((fw, index) => {
    const isUnavailable = fw.status === 'UNAVAILABLE';
    return {
      key: fw.frameworkId || fw.code,
      label: `${fw.code} (${fw.name})`,
      value: isUnavailable ? 0 : fw.coveragePercentage,
      percentage: isUnavailable ? 0 : fw.coveragePercentage,
      color: isUnavailable ? '#94A3B8' : colorPalette[index % colorPalette.length],
      badgeText: isUnavailable ? 'Calculation Unavailable (Timed out)' : `${fw.covered}/${fw.totalReferences} Covered`,
    };
  });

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
              <p className="text-xs text-slate-500 truncate">Authoritative coverage for licensed frameworks</p>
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

        {/* Horizontal Bar Chart for Entitled Frameworks */}
        <div className="mb-4">
          <HorizontalBarChart
            items={coverageItems}
            maxValue={100}
            showPercentage={true}
            emptyMessage="No coverage data available for entitled frameworks"
          />
        </div>
      </div>

      {/* Controls Coverage Breakdown */}
      {controls && (
        <div className="pt-3 border-t border-slate-100 min-w-0">
          <div className="flex items-center justify-between gap-2 text-xs text-slate-500 font-medium mb-2">
            <span className="truncate">Control Coverage ({controls.total} Controls)</span>
            <span className="text-teal-700 font-bold omni-mono shrink-0">{controls.coveragePercentage}% Overall</span>
          </div>

          <div className="grid grid-cols-3 gap-2">
            <div
              onClick={() => onNavigateToView?.('controls')}
              className="min-w-0 bg-emerald-50/50 p-2 rounded-lg border border-emerald-100/60 hover:bg-emerald-100/50 transition-colors cursor-pointer"
            >
              <div className="flex items-center gap-1 text-[11px] font-medium text-emerald-700 truncate">
                <ShieldCheck size={12} className="shrink-0" /> <span className="truncate">Covered</span>
              </div>
              <div className="text-base font-bold text-emerald-900 mt-1 omni-mono">
                <AnimatedCountUp value={controls.covered} />
              </div>
            </div>

            <div
              onClick={() => onNavigateToView?.('controls')}
              className="min-w-0 bg-amber-50/50 p-2 rounded-lg border border-amber-100/60 hover:bg-amber-100/50 transition-colors cursor-pointer"
            >
              <div className="flex items-center gap-1 text-[11px] font-medium text-amber-700 truncate">
                <HelpCircle size={12} className="shrink-0" /> <span className="truncate">Partial</span>
              </div>
              <div className="text-base font-bold text-amber-900 mt-1 omni-mono">
                <AnimatedCountUp value={controls.partial} />
              </div>
            </div>

            <div
              onClick={() => onNavigateToView?.('controls')}
              className="min-w-0 bg-rose-50/50 p-2 rounded-lg border border-rose-100/60 hover:bg-rose-100/50 transition-colors cursor-pointer"
            >
              <div className="flex items-center gap-1 text-[11px] font-medium text-rose-700 truncate">
                <AlertCircle size={12} className="shrink-0" /> <span className="truncate">Uncovered</span>
              </div>
              <div className="text-base font-bold text-rose-900 mt-1 omni-mono">
                <AnimatedCountUp value={controls.notCovered} />
              </div>
            </div>
          </div>
        </div>
      )}
    </div>
  );
}
