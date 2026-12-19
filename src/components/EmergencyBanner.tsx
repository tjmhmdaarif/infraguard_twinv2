import React from 'react';
import { ArrowRight, ShieldAlert } from 'lucide-react';
import { AlertRecord } from '../types/infraguard';

interface EmergencyBannerProps {
  criticalAlerts: AlertRecord[];
  onOpenAlerts: () => void;
}

export const EmergencyBanner: React.FC<EmergencyBannerProps> = ({ criticalAlerts, onOpenAlerts }) => {
  if (criticalAlerts.length === 0) return null;
  const topAlert = criticalAlerts[0];

  return (
    <div className="mb-5 rounded-xl border border-rose-300 dark:border-rose-900 bg-rose-50 dark:bg-rose-950/40 px-4 py-3 flex flex-wrap items-center justify-between gap-3">
      <div className="flex items-center gap-3 text-xs">
        <ShieldAlert className="w-5 h-5 text-rose-600 dark:text-rose-400 shrink-0" />
        <div>
          <div className="font-semibold text-rose-800 dark:text-rose-200">
            {criticalAlerts.length} Unacknowledged Critical {criticalAlerts.length === 1 ? 'Alarm' : 'Alarms'} Active
          </div>
          <div className="font-mono text-rose-700 dark:text-rose-300 mt-0.5">
            {topAlert.alert_id} · {topAlert.zone_id} · {topAlert.cause} ({topAlert.value_display}) · {topAlert.source_mode}
          </div>
        </div>
      </div>

      <button
        type="button"
        onClick={onOpenAlerts}
        className="flex items-center gap-1.5 px-3.5 py-1.5 rounded-lg bg-rose-600 hover:bg-rose-700 text-white text-xs font-semibold transition-colors cursor-pointer whitespace-nowrap"
      >
        Inspect & Acknowledge
        <ArrowRight className="w-3.5 h-3.5" />
      </button>
    </div>
  );
};
