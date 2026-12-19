import React, { useMemo, useState } from 'react';
import {
  AlertOctagon,
  CheckCircle2,
  Clock,
  Download,
  ExternalLink,
  Mail,
  RefreshCw,
  ShieldAlert,
  Trash2,
} from 'lucide-react';
import {
  AcknowledgmentRecord,
  AlertKpis,
  AlertRecord,
  AlertStatus,
  Severity,
  SourceMode,
} from '../types/infraguard';

interface AlertCenterViewProps {
  alerts: AlertRecord[];
  kpis: AlertKpis;
  acknowledgments: (AcknowledgmentRecord & {
    cause?: string;
    severity?: Severity;
    zone_id?: string;
    sensor_id?: string;
    source_mode?: SourceMode;
  })[];
  onAcknowledge: (payload: {
    alert_id: string;
    acknowledged_by: string;
    action_taken: string;
    notes: string;
  }) => Promise<void>;
  onClearAcknowledged: () => Promise<void>;
  onRunSweep: () => Promise<void>;
  onExportAlerts: (format: 'CSV' | 'JSON') => Promise<void>;
  onPreviewCard: (alertId: string) => Promise<{ ackUrl: string; subject: string; text: string; html: string }>;
  onDispatchAlert: (alertId: string, recipientOverride?: string) => Promise<void>;
  onEscalateNow?: (alertId: string, recipientOverride?: string) => Promise<void>;
  onSendRealtimeEmail: (alertId?: string, recipientOverride?: string) => Promise<void>;
  onSignInGmail: () => Promise<void>;
  primaryRecipient: string;
  gmailConnected: boolean;
  emailDispatchReady?: boolean;
  gmailAuthError?: string | null;
  onClearMailError?: () => void;
}

const ACTION_OPTIONS = [
  'Investigating',
  'Field Inspection Dispatched',
  'Drainage/Load Check',
  'Sensor Calibration Check',
  'Escalated',
  'Resolved',
];

export const AlertCenterView: React.FC<AlertCenterViewProps> = ({
  alerts,
  kpis,
  acknowledgments,
  onAcknowledge,
  onClearAcknowledged,
  onRunSweep,
  onExportAlerts,
  onPreviewCard,
  onDispatchAlert,
  onEscalateNow,
  onSendRealtimeEmail,
  onSignInGmail,
  primaryRecipient,
  gmailConnected,
  emailDispatchReady = false,
  gmailAuthError,
  onClearMailError,
}) => {
  const mailAuthorized = gmailConnected || emailDispatchReady;
  const [sendingRealtimeMail, setSendingRealtimeMail] = useState(false);
  const [escalatingId, setEscalatingId] = useState<string | null>(null);
  const [severityFilter, setSeverityFilter] = useState<Severity | 'ALL'>('ALL');
  const [statusFilter, setStatusFilter] = useState<AlertStatus | 'ALL' | 'OPEN'>('ALL');
  const [techNames, setTechNames] = useState<Record<string, string>>({});
  const [actionsTaken, setActionsTaken] = useState<Record<string, string>>({});
  const [notesMap, setNotesMap] = useState<Record<string, string>>({});
  const [formErrors, setFormErrors] = useState<Record<string, string>>({});
  const [submittingId, setSubmittingId] = useState<string | null>(null);

  const [cardPreview, setCardPreview] = useState<{
    alert: AlertRecord;
    ackUrl: string;
    subject: string;
    text: string;
  } | null>(null);
  const [confirmDispatchId, setConfirmDispatchId] = useState<string | null>(null);
    const [confirmRealtimeTarget, setConfirmRealtimeTarget] = useState<string | null>(null);
    const [confirmEscalateAlert, setConfirmEscalateAlert] = useState<AlertRecord | null>(null);
    const confirmAlert = confirmDispatchId
      ? alerts.find((a) => a.alert_id === confirmDispatchId)
      : null;

  const filteredAlerts = useMemo(() => {
    return alerts.filter((a) => {
      if (severityFilter !== 'ALL' && a.severity !== severityFilter) return false;
      if (statusFilter === 'OPEN' && a.status === 'ACKNOWLEDGED') return false;
      if (statusFilter !== 'ALL' && statusFilter !== 'OPEN' && a.status !== statusFilter) return false;
      return true;
    });
  }, [alerts, severityFilter, statusFilter]);

  const handleAckSubmit = async (alertId: string) => {
    const tech = (techNames[alertId] || '').trim();
    if (!tech) {
      setFormErrors((prev) => ({ ...prev, [alertId]: 'Technician Name is required before acknowledging.' }));
      return;
    }
    setFormErrors((prev) => ({ ...prev, [alertId]: '' }));
    setSubmittingId(alertId);
    try {
      await onAcknowledge({
        alert_id: alertId,
        acknowledged_by: tech,
        action_taken: actionsTaken[alertId] || 'Investigating',
        notes: (notesMap[alertId] || '').trim(),
      });
    } catch (err) {
      setFormErrors((prev) => ({
        ...prev,
        [alertId]: err instanceof Error ? err.message : 'Failed to acknowledge alert.',
      }));
    } finally {
      setSubmittingId(null);
    }
  };

  const handleOpenPreview = async (alert: AlertRecord) => {
    try {
      const res = await onPreviewCard(alert.alert_id);
      setCardPreview({ alert, ackUrl: res.ackUrl, subject: res.subject, text: res.text });
    } catch (err) {
      setFormErrors((prev) => ({
        ...prev,
        [alert.alert_id]: err instanceof Error ? err.message : 'Failed to generate card preview.',
      }));
    }
  };

  return (
    <div className="space-y-6">
      {/* Top 6 WindSense KPI Cards */}
      <div className="grid grid-cols-2 md:grid-cols-3 xl:grid-cols-6 gap-3">
        <div className="rounded-xl border border-slate-200 dark:border-slate-800 bg-white dark:bg-slate-900 p-4">
          <div className="text-xs text-slate-500 dark:text-slate-400">Total Alerts</div>
          <div className="mt-1.5 text-2xl font-display font-bold font-mono tabular-nums text-slate-900 dark:text-slate-100">
            {kpis.total_alerts}
          </div>
        </div>
        <div className="rounded-xl border border-slate-200 dark:border-slate-800 bg-white dark:bg-slate-900 p-4">
          <div className="text-xs text-slate-500 dark:text-slate-400">Critical</div>
          <div className="mt-1.5 text-2xl font-display font-bold font-mono tabular-nums text-rose-600 dark:text-rose-400">
            {kpis.critical_count}
          </div>
        </div>
        <div className="rounded-xl border border-slate-200 dark:border-slate-800 bg-white dark:bg-slate-900 p-4">
          <div className="text-xs text-slate-500 dark:text-slate-400">Warnings</div>
          <div className="mt-1.5 text-2xl font-display font-bold font-mono tabular-nums text-amber-600 dark:text-amber-400">
            {kpis.warning_count}
          </div>
        </div>
        <div className="rounded-xl border border-slate-200 dark:border-slate-800 bg-white dark:bg-slate-900 p-4">
          <div className="text-xs text-slate-500 dark:text-slate-400">Unacknowledged</div>
          <div className="mt-1.5 text-2xl font-display font-bold font-mono tabular-nums text-slate-900 dark:text-slate-100">
            {kpis.unacknowledged_count}
          </div>
        </div>
        <div className="rounded-xl border border-slate-200 dark:border-slate-800 bg-white dark:bg-slate-900 p-4">
          <div className="text-xs text-slate-500 dark:text-slate-400">Acknowledged %</div>
          <div className="mt-1.5 text-2xl font-display font-bold font-mono tabular-nums text-emerald-600 dark:text-emerald-400">
            {kpis.acknowledged_pct}%
          </div>
        </div>
        <div className="rounded-xl border border-slate-200 dark:border-slate-800 bg-white dark:bg-slate-900 p-4">
          <div className="text-xs text-slate-500 dark:text-slate-400">Avg Response Time</div>
          <div className="mt-1.5 text-2xl font-display font-bold font-mono tabular-nums text-sky-600 dark:text-sky-400">
            {kpis.avg_response_seconds}s
          </div>
        </div>
      </div>

      {/* Critical Alert & Email Escalation Architecture Overview */}
      <div className="min-w-0 rounded-xl border border-slate-200 dark:border-slate-800 bg-white dark:bg-slate-900 p-4 flex flex-wrap items-center justify-between gap-4">
        <div className="space-y-1 max-w-3xl min-w-0">
          <div className="text-xs font-semibold text-slate-900 dark:text-slate-100">
            How Critical Alert Email &amp; Managing Team Escalation Works
          </div>
          <p className="text-xs text-slate-600 dark:text-slate-400 leading-relaxed break-words">
            <strong>1. Threshold Breach</strong> updates the 3D LED gantry &amp; boom barriers, logs the incident in SQLite +{' '}
                        <span className="font-mono">infraguard_data/</span>, and <strong>assigns each CRITICAL fault to one of the three Gmail handlers</strong>.
                        The assigned handler can acknowledge from the one-click link; SLA escalations follow the same assigned handler &amp;
                        managing webhooks. Engineers can also trigger <strong>Escalate Now</strong> on any open alert below or send a live
                        example email right now.
          </p>
        </div>
        <button
          type="button"
          disabled={sendingRealtimeMail}
          onClick={() => setConfirmRealtimeTarget(primaryRecipient)}
          className="max-w-full flex items-center gap-1.5 px-3.5 min-h-[40px] py-2 rounded-lg bg-rose-600 hover:bg-rose-700 text-white text-xs font-semibold cursor-pointer disabled:opacity-50"
        >
          <Mail className="w-3.5 h-3.5 shrink-0" />
          <span className="truncate">
            {sendingRealtimeMail ? 'Sending Example...' : `Send Critical Example Mail (${primaryRecipient})`}
          </span>
        </button>
      </div>

      {/* Filter & Export Controls */}
      <div className="flex flex-wrap items-center justify-between gap-3 rounded-xl border border-slate-200 dark:border-slate-800 bg-white dark:bg-slate-900 p-3.5">
        <div className="flex flex-wrap items-center gap-2 min-w-0 max-w-full">
          <div className="flex items-center gap-1 rounded-lg bg-slate-100 dark:bg-slate-800 p-1 overflow-x-auto max-w-full">
            {(['ALL', 'CRITICAL', 'WARNING', 'INFO'] as const).map((sev) => (
              <button
                key={sev}
                type="button"
                onClick={() => setSeverityFilter(sev)}
                className={`px-2.5 py-1 text-xs font-medium rounded-md transition-colors cursor-pointer whitespace-nowrap shrink-0 ${
                  severityFilter === sev
                    ? 'bg-white dark:bg-slate-950 text-slate-900 dark:text-slate-100 shadow-sm'
                    : 'text-slate-600 dark:text-slate-400'
                }`}
              >
                {sev === 'ALL' ? 'All Severities' : sev}
              </button>
            ))}
          </div>

          <div className="flex items-center gap-1 rounded-lg bg-slate-100 dark:bg-slate-800 p-1 overflow-x-auto max-w-full">
            {(['ALL', 'OPEN', 'ACKNOWLEDGED', 'ESCALATED'] as const).map((st) => (
              <button
                key={st}
                type="button"
                onClick={() => setStatusFilter(st)}
                className={`px-2.5 py-1 text-xs font-medium rounded-md transition-colors cursor-pointer whitespace-nowrap shrink-0 ${
                  statusFilter === st
                    ? 'bg-white dark:bg-slate-950 text-slate-900 dark:text-slate-100 shadow-sm'
                    : 'text-slate-600 dark:text-slate-400'
                }`}
              >
                {st === 'ALL' ? 'All States' : st === 'OPEN' ? 'Unacknowledged' : st}
              </button>
            ))}
          </div>

          {(severityFilter !== 'ALL' || statusFilter !== 'ALL') && (
            <button
              type="button"
              onClick={() => {
                setSeverityFilter('ALL');
                setStatusFilter('ALL');
              }}
              className="px-2.5 py-1 text-xs font-medium text-sky-600 dark:text-sky-400 hover:underline cursor-pointer"
            >
              Clear Filters
            </button>
          )}
        </div>

        <div className="flex flex-wrap items-center gap-2">
          <button
            type="button"
            disabled={sendingRealtimeMail}
            onClick={() => setConfirmRealtimeTarget(primaryRecipient)}
            className="max-w-full flex items-center gap-1.5 px-3 py-1.5 rounded-lg bg-rose-600 hover:bg-rose-700 text-white text-xs font-semibold transition-colors cursor-pointer disabled:opacity-50"
          >
            <Mail className="w-3.5 h-3.5 shrink-0" />
            <span className="truncate">
              {sendingRealtimeMail
                ? 'Sending Live Alert...'
                : mailAuthorized
                ? `Send Real-Time Mail (${primaryRecipient})`
                : 'Sign In & Send Alert'}
            </span>
          </button>
          <button
            type="button"
            onClick={onRunSweep}
            className="flex items-center gap-1.5 px-3 py-1.5 rounded-lg border border-slate-300 dark:border-slate-700 text-xs font-medium text-slate-700 dark:text-slate-200 hover:bg-slate-100 dark:hover:bg-slate-800 transition-colors cursor-pointer whitespace-nowrap"
          >
            <RefreshCw className="w-3.5 h-3.5" />
            Check SLA Escalations
          </button>
          <button
            type="button"
            onClick={onClearAcknowledged}
            className="flex items-center gap-1.5 px-3 py-1.5 rounded-lg border border-slate-300 dark:border-slate-700 text-xs font-medium text-slate-700 dark:text-slate-200 hover:bg-slate-100 dark:hover:bg-slate-800 transition-colors cursor-pointer whitespace-nowrap"
          >
            <Trash2 className="w-3.5 h-3.5" />
            Clear Acknowledged
          </button>
          <button
            type="button"
            onClick={() => onExportAlerts('CSV')}
            className="flex items-center gap-1.5 px-3 py-1.5 rounded-lg bg-sky-600 hover:bg-sky-700 text-white text-xs font-medium transition-colors cursor-pointer whitespace-nowrap"
          >
            <Download className="w-3.5 h-3.5" />
            Export CSV
          </button>
          <button
            type="button"
            onClick={() => onExportAlerts('JSON')}
            className="flex items-center gap-1.5 px-3 py-1.5 rounded-lg border border-slate-300 dark:border-slate-700 text-xs font-medium text-slate-700 dark:text-slate-200 hover:bg-slate-100 dark:hover:bg-slate-800 transition-colors cursor-pointer whitespace-nowrap"
          >
            Export JSON
          </button>
        </div>
      </div>

      {/* Gmail Diagnostic / Recovery Banner when OAuth or Send fails */}
      {gmailAuthError && (
        <div className="rounded-xl border border-rose-300 dark:border-rose-800 bg-rose-50 dark:bg-rose-950/40 p-4 flex flex-wrap items-start justify-between gap-3">
          <div className="space-y-1 max-w-2xl">
            <div className="text-xs font-semibold text-rose-700 dark:text-rose-300">
              Email Dispatch Notice: {gmailAuthError}
            </div>
            <p className="text-[11px] text-rose-600/90 dark:text-rose-300/80">
              Sign in with any email address in Settings → Connections (no Google popup required), or open the formatted
              critical alarm in your default mail app.
            </p>
          </div>
          <div className="flex flex-wrap items-center gap-2">
            <button
              type="button"
              onClick={() => void onSignInGmail()}
              className="px-2.5 py-1.5 rounded-lg border border-rose-300 dark:border-rose-700 text-xs font-medium text-rose-700 dark:text-rose-200 hover:bg-rose-100 dark:hover:bg-rose-900/50 cursor-pointer"
            >
              Open Email Sign-In
            </button>
            <a
              href={`mailto:${encodeURIComponent(primaryRecipient)}?subject=${encodeURIComponent(
                `[CRITICAL ALARM] ${alerts[0]?.alert_id || 'INFRAGUARD'} — ${alerts[0]?.cause || 'Real-Time Structural Alert'}`
              )}&body=${encodeURIComponent(
                alerts[0]
                  ? `Alert ID: ${alerts[0].alert_id}\nZone/Sensor: ${alerts[0].zone_id} (${alerts[0].sensor_id})\nMeasured: ${alerts[0].value_display} (Limit ${alerts[0].threshold_display})\nRoot Cause: ${alerts[0].root_cause}`
                  : 'InfraGuard Real-Time Bridge Structural Alert'
              )}`}
              className="px-2.5 py-1.5 rounded-lg bg-rose-600 hover:bg-rose-700 text-white text-xs font-semibold"
            >
              Open in Mail App
            </a>
            {onClearMailError && (
              <button
                type="button"
                onClick={onClearMailError}
                className="px-2 py-1.5 text-xs text-rose-600 dark:text-rose-300 hover:underline cursor-pointer"
              >
                Dismiss
              </button>
            )}
          </div>
        </div>
      )}

      {/* Active Alerts Cards with Root Cause, Recommended Actions, & Per-Alert Acknowledgment Form */}
      {filteredAlerts.length === 0 ? (
        <div className="rounded-xl border border-slate-200 dark:border-slate-800 bg-white dark:bg-slate-900 p-10 text-center">
          <CheckCircle2 className="w-8 h-8 text-emerald-600 mx-auto mb-2" />
          <p className="text-sm font-medium text-slate-900 dark:text-slate-100">No alerts match the current filters.</p>
          <p className="text-xs text-slate-500 dark:text-slate-400 mt-1">
            Trigger a scenario or ingest live ESP32/Node-RED telemetry to observe reactive alert routing.
          </p>
        </div>
      ) : (
        <div className="space-y-4">
          {filteredAlerts.map((alert) => {
            const isAcked = alert.status === 'ACKNOWLEDGED';
            const isCrit = alert.severity === 'CRITICAL';
            return (
              <div
                key={alert.alert_id}
                className="cv-auto min-w-0 rounded-xl border border-slate-200 dark:border-slate-800 bg-white dark:bg-slate-900 p-4 sm:p-5"
              >
                {/* Header Row: Zero-Pill Unboxed Metadata */}
                <div className="flex flex-wrap items-start justify-between gap-4 border-b border-slate-100 dark:border-slate-800 pb-3 min-w-0">
                  <div className="min-w-0">
                    <div className="flex flex-wrap items-center gap-2 text-xs">
                      <span
                        className={`font-semibold ${
                          isCrit
                            ? 'text-rose-600 dark:text-rose-400'
                            : alert.severity === 'WARNING'
                            ? 'text-amber-600 dark:text-amber-400'
                            : 'text-sky-600 dark:text-sky-400'
                        }`}
                      >
                        {isCrit ? '✖ CRITICAL' : alert.severity === 'WARNING' ? '▲ WARNING' : '● INFO'}
                      </span>
                      <span className="text-slate-400">·</span>
                      <span className="font-mono font-semibold text-slate-800 dark:text-slate-200">
                        {alert.alert_id}
                      </span>
                      <span className="text-slate-400">·</span>
                      <span className="font-mono text-slate-600 dark:text-slate-400">
                        {alert.source_mode}
                        {alert.source_mode !== 'HARDWARE_MQTT' ? ' (Illustrative)' : ' (Live Hardware)'}
                      </span>
                      <span className="text-slate-400">·</span>
                      <span className="font-mono text-slate-500 dark:text-slate-400">
                        {new Date(alert.created_at).toLocaleString()}
                      </span>
                      {alert.occurrence_count > 1 && (
                        <>
                          <span className="text-slate-400">·</span>
                          <span className="font-mono text-amber-600 dark:text-amber-400">
                            Deduplicated ×{alert.occurrence_count}
                          </span>
                        </>
                      )}
                    </div>
                    <h3 className="text-base font-display font-semibold text-slate-900 dark:text-slate-100 mt-1">
                                          {alert.cause}
                                        </h3>
                    <div className="mt-1 flex flex-wrap items-center gap-2 text-[11px]">
                      <span className="text-slate-500 dark:text-slate-400">Assigned handler:</span>
                      <span className="font-mono font-medium text-sky-700 dark:text-sky-300">
                        {alert.assigned_handler || '—'}
                      </span>
                    </div>
                  </div>

                  <div className="flex flex-wrap items-center gap-2">
                    <span
                      className={`text-xs font-mono font-semibold ${
                        isAcked
                          ? 'text-emerald-600 dark:text-emerald-400'
                          : alert.status === 'ESCALATED'
                          ? 'text-rose-600 dark:text-rose-400'
                          : 'text-amber-600 dark:text-amber-400'
                      }`}
                    >
                      {alert.status}
                    </span>
                    <button
                      type="button"
                      onClick={() => handleOpenPreview(alert)}
                      className="flex items-center gap-1 px-2.5 py-1.5 rounded-lg border border-slate-300 dark:border-slate-700 text-xs font-medium text-slate-700 dark:text-slate-200 hover:bg-slate-100 dark:hover:bg-slate-800 cursor-pointer whitespace-nowrap"
                    >
                      <ExternalLink className="w-3.5 h-3.5" />
                      CRITICAL Card
                    </button>
                    <button
                      type="button"
                      onClick={() => setConfirmDispatchId(alert.alert_id)}
                      className="flex items-center gap-1 px-2.5 py-1.5 rounded-lg border border-slate-300 dark:border-slate-700 text-xs font-medium text-slate-700 dark:text-slate-200 hover:bg-slate-100 dark:hover:bg-slate-800 cursor-pointer whitespace-nowrap"
                    >
                      <Mail className="w-3.5 h-3.5" />
                      Dispatch
                    </button>
                    {!isAcked && onEscalateNow && (
                      <button
                        type="button"
                        disabled={escalatingId === alert.alert_id}
                        onClick={() => setConfirmEscalateAlert(alert)}
                        className="flex items-center gap-1 px-2.5 py-1.5 rounded-lg bg-rose-600 hover:bg-rose-700 text-white text-xs font-semibold cursor-pointer whitespace-nowrap disabled:opacity-50"
                      >
                        <ShieldAlert className="w-3.5 h-3.5" />
                        {escalatingId === alert.alert_id ? 'Escalating...' : 'Escalate Now'}
                      </button>
                    )}
                  </div>
                </div>

                {/* Telemetry Snapshot Row */}
                <div className="grid grid-cols-2 sm:grid-cols-5 gap-3 py-3 text-xs border-b border-slate-100 dark:border-slate-800">
                  <div>
                    <div className="text-slate-500 dark:text-slate-400">Zone</div>
                    <div className="font-mono font-medium text-slate-900 dark:text-slate-100 mt-0.5">{alert.zone_id}</div>
                  </div>
                  <div>
                    <div className="text-slate-500 dark:text-slate-400">Sensor</div>
                    <div className="font-mono font-medium text-slate-900 dark:text-slate-100 mt-0.5">{alert.sensor_id}</div>
                  </div>
                  <div>
                    <div className="text-slate-500 dark:text-slate-400">Measured Value</div>
                    <div className="font-mono font-semibold text-rose-600 dark:text-rose-400 mt-0.5">{alert.value_display}</div>
                  </div>
                  <div>
                    <div className="text-slate-500 dark:text-slate-400">Threshold</div>
                    <div className="font-mono font-medium text-slate-900 dark:text-slate-100 mt-0.5">{alert.threshold_display}</div>
                  </div>
                  <div>
                    <div className="text-slate-500 dark:text-slate-400">Health & SLA Due</div>
                    <div className="font-mono font-medium text-slate-900 dark:text-slate-100 mt-0.5">
                      {alert.health_score}/100 · {new Date(alert.escalation_due_at).toLocaleTimeString()} (
                      {Math.max(0, Math.round((new Date(alert.escalation_due_at).getTime() - Date.now()) / 60000))}m left)
                    </div>
                  </div>
                </div>

                {/* Root Cause, Contributing Factors & Recommended Actions */}
                <div className="grid grid-cols-1 lg:grid-cols-2 gap-4 py-4">
                  <div className="space-y-2">
                    <div className="text-xs font-semibold text-slate-700 dark:text-slate-300">
                      Root Cause & Contributing Factors ({alert.enrichment_source})
                    </div>
                    <p className="text-xs leading-relaxed text-slate-600 dark:text-slate-400">{alert.root_cause}</p>
                    <ul className="list-disc pl-4 space-y-1 text-xs text-slate-600 dark:text-slate-400">
                      {alert.contributing_factors.map((f, idx) => (
                        <li key={idx}>{f}</li>
                      ))}
                    </ul>
                  </div>
                  <div className="space-y-2">
                    <div className="text-xs font-semibold text-slate-700 dark:text-slate-300">
                      Recommended Engineering Actions
                    </div>
                    <ul className="list-decimal pl-4 space-y-1 text-xs text-slate-600 dark:text-slate-400">
                      {alert.recommended_actions.map((act, idx) => (
                        <li key={idx}>{act}</li>
                      ))}
                    </ul>
                  </div>
                </div>

                {/* Per-Alert Reactive Acknowledgment Form */}
                {!isAcked && (
                  <div className="mt-2 pt-4 border-t border-slate-100 dark:border-slate-800">
                    <div className="grid grid-cols-1 md:grid-cols-12 gap-3 items-end">
                      <div className="md:col-span-3">
                        <label className="block text-[11px] font-medium text-slate-600 dark:text-slate-400 mb-1">
                          Technician Name *
                        </label>
                        <input
                          type="text"
                          value={techNames[alert.alert_id] || ''}
                          onChange={(e) =>
                            setTechNames((prev) => ({ ...prev, [alert.alert_id]: e.target.value }))
                          }
                          placeholder="e.g. R. Karthikeyan"
                          className="w-full rounded-lg border border-slate-300 dark:border-slate-700 bg-slate-50 dark:bg-slate-950 px-3 py-2 text-xs text-slate-900 dark:text-slate-100 focus:outline-none focus:ring-2 focus:ring-sky-500"
                        />
                      </div>
                      <div className="md:col-span-3">
                        <label className="block text-[11px] font-medium text-slate-600 dark:text-slate-400 mb-1">
                          Action Taken
                        </label>
                        <select
                          value={actionsTaken[alert.alert_id] || 'Investigating'}
                          onChange={(e) =>
                            setActionsTaken((prev) => ({ ...prev, [alert.alert_id]: e.target.value }))
                          }
                          className="w-full rounded-lg border border-slate-300 dark:border-slate-700 bg-slate-50 dark:bg-slate-950 px-3 py-2 text-xs text-slate-900 dark:text-slate-100 focus:outline-none focus:ring-2 focus:ring-sky-500"
                        >
                          {ACTION_OPTIONS.map((opt) => (
                            <option key={opt} value={opt}>
                              {opt}
                            </option>
                          ))}
                        </select>
                      </div>
                      <div className="md:col-span-4">
                        <label className="block text-[11px] font-medium text-slate-600 dark:text-slate-400 mb-1">
                          Notes (Optional)
                        </label>
                        <input
                          type="text"
                          value={notesMap[alert.alert_id] || ''}
                          onChange={(e) =>
                            setNotesMap((prev) => ({ ...prev, [alert.alert_id]: e.target.value }))
                          }
                          placeholder="Inspection findings or field ticket ID..."
                          className="w-full rounded-lg border border-slate-300 dark:border-slate-700 bg-slate-50 dark:bg-slate-950 px-3 py-2 text-xs text-slate-900 dark:text-slate-100 focus:outline-none focus:ring-2 focus:ring-sky-500"
                        />
                      </div>
                      <div className="md:col-span-2">
                        <button
                          type="button"
                          disabled={submittingId === alert.alert_id}
                          onClick={() => handleAckSubmit(alert.alert_id)}
                          className="w-full py-2 px-4 rounded-lg bg-emerald-600 hover:bg-emerald-700 text-white text-xs font-semibold transition-colors cursor-pointer disabled:opacity-50"
                        >
                          {submittingId === alert.alert_id ? 'Saving...' : 'Acknowledge'}
                        </button>
                      </div>
                    </div>
                    {formErrors[alert.alert_id] && (
                      <p className="text-xs text-rose-600 dark:text-rose-400 mt-1.5">
                        {formErrors[alert.alert_id]}
                      </p>
                    )}
                  </div>
                )}
              </div>
            );
          })}
        </div>
      )}

      {/* Acknowledgment History Ledger */}
      <div className="rounded-xl border border-slate-200 dark:border-slate-800 bg-white dark:bg-slate-900 overflow-hidden">
        <div className="px-5 py-3.5 border-b border-slate-200 dark:border-slate-800 flex items-center justify-between">
          <div className="flex items-center gap-2">
            <Clock className="w-4 h-4 text-sky-600" />
            <h3 className="text-sm font-display font-semibold text-slate-900 dark:text-slate-100">
              Acknowledgment History
            </h3>
          </div>
          <span className="text-xs font-mono text-slate-500 dark:text-slate-400">
            {acknowledgments.length} recorded actions
          </span>
        </div>
        <div className="overflow-x-auto">
          <table className="w-full text-left text-xs">
            <thead className="bg-slate-50 dark:bg-slate-950/50 border-b border-slate-200 dark:border-slate-800 text-slate-500 dark:text-slate-400">
              <tr>
                <th className="py-2.5 px-4 font-medium">Alert ID</th>
                <th className="py-2.5 px-4 font-medium">Technician</th>
                <th className="py-2.5 px-4 font-medium">Action Taken</th>
                <th className="py-2.5 px-4 font-medium">Channel</th>
                <th className="py-2.5 px-4 font-medium text-right">Response</th>
                <th className="py-2.5 px-4 font-medium">Timestamp</th>
                <th className="py-2.5 px-4 font-medium">Notes</th>
              </tr>
            </thead>
            <tbody className="divide-y divide-slate-100 dark:divide-slate-800">
              {acknowledgments.map((ack) => (
                <tr key={ack.ack_id}>
                  <td className="py-2.5 px-4 font-mono font-semibold text-slate-900 dark:text-slate-100">
                    {ack.alert_id}
                  </td>
                  <td className="py-2.5 px-4 text-slate-800 dark:text-slate-200">{ack.acknowledged_by}</td>
                  <td className="py-2.5 px-4 text-slate-700 dark:text-slate-300">{ack.action_taken}</td>
                  <td className="py-2.5 px-4 font-mono text-slate-600 dark:text-slate-400">{ack.channel}</td>
                  <td className="py-2.5 px-4 font-mono tabular-nums text-right text-emerald-600 dark:text-emerald-400">
                    {ack.response_seconds}s
                  </td>
                  <td className="py-2.5 px-4 font-mono text-slate-500 dark:text-slate-400">
                    {new Date(ack.acknowledged_at).toLocaleString()}
                  </td>
                  <td className="py-2.5 px-4 text-slate-600 dark:text-slate-400">{ack.notes || '—'}</td>
                </tr>
              ))}
            </tbody>
          </table>
        </div>
      </div>

      {/* WindSense CRITICAL ALARM Card Modal */}
      {cardPreview && (
        <div className="fixed inset-0 z-50 flex items-center justify-center bg-black/60 p-4">
          <div className="w-full max-w-xl rounded-xl border border-slate-200 dark:border-slate-800 bg-white dark:bg-slate-900 overflow-hidden shadow-xl">
            <div className="bg-rose-600 text-white px-5 py-4 flex items-center justify-between">
              <div className="flex items-center gap-2">
                <AlertOctagon className="w-5 h-5" />
                <div>
                  <div className="text-[11px] uppercase tracking-wider opacity-90">
                    WindSense Style Outbound Notification Card
                  </div>
                  <div className="font-display font-bold text-base">{cardPreview.subject}</div>
                </div>
              </div>
              <button
                type="button"
                onClick={() => setCardPreview(null)}
                className="text-xs px-2 py-1 rounded bg-white/20 hover:bg-white/30 cursor-pointer"
              >
                Close
              </button>
            </div>
            <div className="p-5 space-y-4">
              <pre className="rounded-lg border border-slate-200 dark:border-slate-800 bg-slate-50 dark:bg-slate-950 p-3.5 text-xs font-mono whitespace-pre-wrap text-slate-800 dark:text-slate-200 max-h-72 overflow-y-auto">
                {cardPreview.text}
              </pre>
              <div className="flex flex-wrap items-center justify-between gap-3">
                <a
                  href={cardPreview.ackUrl}
                  target="_blank"
                  rel="noreferrer"
                  className="inline-flex items-center justify-center gap-2 px-5 py-2.5 rounded-lg bg-rose-600 hover:bg-rose-700 text-white text-xs font-bold tracking-wide transition-colors"
                >
                  <ShieldAlert className="w-4 h-4" />
                  ACKNOWLEDGE THIS ALARM
                </a>
                <span className="text-[11px] text-slate-500 dark:text-slate-400">
                  Signed HMAC link executes server acknowledgment directly
                </span>
              </div>
            </div>
          </div>
        </div>
      )}

      {/* Explicit Confirmation Modal Before External Email/Webhook Dispatch */}
      {confirmDispatchId && (
        <div className="fixed inset-0 z-50 flex items-center justify-center bg-black/60 p-4">
          <div className="w-full max-w-md rounded-xl border border-slate-200 dark:border-slate-800 bg-white dark:bg-slate-900 p-5 shadow-xl space-y-4">
            <h3 className="text-base font-display font-semibold text-slate-900 dark:text-slate-100">
              Confirm Outbound Alert Dispatch
            </h3>
            <p className="text-xs text-slate-600 dark:text-slate-400 leading-relaxed">
              Dispatch alert <strong>{confirmDispatchId}</strong> immediately via Shared SMTP Email to the{' '}
              assigned handler:{' '}
              <strong className="font-mono">
                {confirmAlert?.assigned_handler || primaryRecipient}
              </strong>
              {mailAuthorized
                ? ' (plus simulated Telegram/WhatsApp Demo Only relay logs).'
                : '. Sign in with any email address in Settings → Connections to authorize immediate live email delivery.'}
            </p>
            <div className="flex items-center justify-end gap-2">
              <button
                type="button"
                onClick={() => setConfirmDispatchId(null)}
                className="px-3.5 py-2 rounded-lg border border-slate-300 dark:border-slate-700 text-xs font-medium text-slate-700 dark:text-slate-300 cursor-pointer"
              >
                Cancel
              </button>
              {!mailAuthorized && (
                <button
                  type="button"
                  onClick={async () => {
                    setConfirmDispatchId(null);
                    await onSignInGmail();
                  }}
                  className="px-3.5 py-2 rounded-lg border border-sky-500 text-sky-600 dark:text-sky-400 text-xs font-semibold cursor-pointer"
                >
                  Open Email Sign-In
                </button>
              )}
              <button
                type="button"
                onClick={async () => {
                  const id = confirmDispatchId;
                  setConfirmDispatchId(null);
                  await onDispatchAlert(id);
                }}
                className="px-4 py-2 rounded-lg bg-sky-600 hover:bg-sky-700 text-white text-xs font-semibold cursor-pointer"
              >
                {mailAuthorized ? 'Send Live Alert Now' : 'Sign In & Send Alert'}
              </button>
            </div>
          </div>
        </div>
      )}

      {/* Explicit Confirmation Modal for Real-Time Critical Example Email */}
      {confirmRealtimeTarget && (
        <div className="fixed inset-0 z-50 flex items-center justify-center bg-black/60 p-4">
          <div className="w-full max-w-md rounded-xl border border-slate-200 dark:border-slate-800 bg-white dark:bg-slate-900 p-5 shadow-xl space-y-4">
            <h3 className="text-base font-display font-semibold text-slate-900 dark:text-slate-100">
              Confirm Sending Critical Alert Email
            </h3>
            <p className="text-xs text-slate-600 dark:text-slate-400 leading-relaxed">
              Send a live CRITICAL bridge structural alarm email to{' '}
              <strong className="font-mono">{confirmRealtimeTarget}</strong>?
              {!mailAuthorized && ' Sign in with any email address in Settings → Connections first to authorize delivery.'}
            </p>
            <div className="flex items-center justify-end gap-2">
              <button
                type="button"
                onClick={() => setConfirmRealtimeTarget(null)}
                className="px-3.5 py-2 rounded-lg border border-slate-300 dark:border-slate-700 text-xs font-medium text-slate-700 dark:text-slate-300 cursor-pointer"
              >
                Cancel
              </button>
              <button
                type="button"
                disabled={sendingRealtimeMail}
                onClick={async () => {
                  const target = confirmRealtimeTarget;
                  setConfirmRealtimeTarget(null);
                  setSendingRealtimeMail(true);
                  try {
                    await onSendRealtimeEmail(undefined, target);
                  } finally {
                    setSendingRealtimeMail(false);
                  }
                }}
                className="px-4 py-2 rounded-lg bg-rose-600 hover:bg-rose-700 text-white text-xs font-semibold cursor-pointer disabled:opacity-50"
              >
                {mailAuthorized ? 'Confirm & Send Email' : 'Sign In & Send Email'}
              </button>
            </div>
          </div>
        </div>
      )}

      {/* Explicit Confirmation Modal for Escalate Now */}
      {confirmEscalateAlert && onEscalateNow && (
        <div className="fixed inset-0 z-50 flex items-center justify-center bg-black/60 p-4">
          <div className="w-full max-w-md rounded-xl border border-slate-200 dark:border-slate-800 bg-white dark:bg-slate-900 p-5 shadow-xl space-y-4">
            <h3 className="text-base font-display font-semibold text-slate-900 dark:text-slate-100">
              Confirm Managing-Team Escalation
            </h3>
            <p className="text-xs text-slate-600 dark:text-slate-400 leading-relaxed">
              Escalate <strong className="font-mono">{confirmEscalateAlert.alert_id}</strong> ({confirmEscalateAlert.cause}) and dispatch an escalation email via Gmail to{' '}
                            the assigned handler for this alert?
            </p>
            <div className="flex items-center justify-end gap-2">
              <button
                type="button"
                onClick={() => setConfirmEscalateAlert(null)}
                className="px-3.5 py-2 rounded-lg border border-slate-300 dark:border-slate-700 text-xs font-medium text-slate-700 dark:text-slate-300 cursor-pointer"
              >
                Cancel
              </button>
              <button
                type="button"
                disabled={escalatingId === confirmEscalateAlert.alert_id}
                onClick={async () => {
                  const target = confirmEscalateAlert;
                  setConfirmEscalateAlert(null);
                  setEscalatingId(target.alert_id);
                  try {
                    await onEscalateNow(target.alert_id);
                  } finally {
                    setEscalatingId(null);
                  }
                }}
                className="px-4 py-2 rounded-lg bg-rose-600 hover:bg-rose-700 text-white text-xs font-semibold cursor-pointer disabled:opacity-50"
              >
                Confirm &amp; Escalate
              </button>
            </div>
          </div>
        </div>
      )}
    </div>
  );
};
