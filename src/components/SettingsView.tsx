import React, { useEffect, useRef, useState } from 'react';
import {
  Activity,
  Box,
  Database,
  Download,
  Layout,
  Mail,
  Moon,
  RotateCcw,
  Save,
  ShieldCheck,
  Sliders,
  Sun,
  Upload,
} from 'lucide-react';
import { usePreferencesStore } from '../store/preferencesStore';
import { DEFAULT_GMAIL_RECIPIENT } from '../lib/settingsDefaults';
import { useTwinStore } from '../store/twinStore';
import { BridgeMaterialMode, CameraProjection, HeatmapMode, RoutingSettings } from '../types/infraguard';
import { ConnectionHealthMatrix } from './ConnectionHealthMatrix';

export type EmailSessionUser = {
  id: string;
  email: string;
  display_name: string | null;
  provider: string;
  email_verified: boolean;
};

interface SettingsViewProps {
  darkMode: boolean;
  onToggleDarkMode: () => void;
  settings: RoutingSettings;
  onSaveSettings: (patch: Partial<RoutingSettings>) => Promise<void>;
  onResetDemo: () => Promise<void>;
  onSendRealtimeEmail: (alertId?: string, recipientOverride?: string) => Promise<void>;
  emailNotice?: string | null;
  emailDispatchReady?: boolean;
  initialSubTab?: SettingsTab;
  initialSubTabKey?: number;
  onEmailSessionChange?: (user: EmailSessionUser | null) => void;
  onMailerStatusChange?: (smtpReady: boolean, demoSendEnabled?: boolean) => void;
  onNotify?: (msg: string) => void;
}

type SettingsTab = 'simulation' | 'rendering' | 'telemetry' | 'connections' | 'interface';

const TABS: Array<{ id: SettingsTab; label: string; icon: React.ComponentType<{ className?: string }> }> = [
  { id: 'simulation', label: 'Simulation', icon: Sliders },
  { id: 'rendering', label: 'Rendering', icon: Box },
  { id: 'telemetry', label: 'Telemetry', icon: Activity },
  { id: 'connections', label: 'Connections', icon: Mail },
  { id: 'interface', label: 'Interface', icon: Layout },
];

export const SettingsView: React.FC<SettingsViewProps> = ({
  darkMode,
  onToggleDarkMode,
  settings,
  onSaveSettings,
  onResetDemo,
  onSendRealtimeEmail,
  emailNotice = null,
  emailDispatchReady = false,
  initialSubTab,
  initialSubTabKey,
  onEmailSessionChange,
  onMailerStatusChange,
  onNotify,
}) => {
  const [activeTab, setActiveTab] = useState<SettingsTab>(initialSubTab || 'simulation');
  useEffect(() => {
    if (initialSubTab) {
      setActiveTab(initialSubTab);
      if (initialSubTab === 'connections') {
        window.setTimeout(() => {
          document.getElementById('email-signin-card')?.scrollIntoView({ behavior: 'smooth', block: 'center' });
          document.getElementById('simple-email-input')?.focus();
        }, 80);
      }
    }
  }, [initialSubTab, initialSubTabKey]);

  const focusEmailSignIn = async () => {
    setActiveTab('connections');
    window.setTimeout(() => {
      document.getElementById('email-signin-card')?.scrollIntoView({ behavior: 'smooth', block: 'center' });
      document.getElementById('simple-email-input')?.focus();
    }, 60);
  };

  const [form, setForm] = useState<RoutingSettings>(settings);
  const primaryRecipient =
    form.gmail_recipients.find((r) => r.trim().length > 0 && !r.includes('@infraguard.local'))?.trim() ||
    DEFAULT_GMAIL_RECIPIENT;
  useEffect(() => {
    setForm(settings);
  }, [settings]);

  const [saving, setSaving] = useState(false);
  const [sendingTestEmail, setSendingTestEmail] = useState(false);
  const [confirmRealtimeEmailTarget, setConfirmRealtimeEmailTarget] = useState<string | null>(null);
  const [statusMsg, setStatusMsg] = useState<string | null>(null);
  const [schemaSql, setSchemaSql] = useState<string | null>(null);
  const [mailerStatus, setMailerStatus] = useState<{
    transport: 'smtp' | 'unset';
    from: string | null;
    fromName: string | null;
    host: string | null;
    port: number | null;
    secure: boolean | null;
    demoSendEnabled: boolean;
    emailOtpEnabled: boolean;
  } | null>(null);
  const [sendingSharedDemo, setSendingSharedDemo] = useState(false);
  const [emailUser, setEmailUser] = useState<EmailSessionUser | null>(null);
  const [emailOtpStep, setEmailOtpStep] = useState<'idle' | 'email' | 'code'>('idle');
  const [otpEmail, setOtpEmail] = useState(primaryRecipient);
  const [otpCode, setOtpCode] = useState('');
  const [otpBusy, setOtpBusy] = useState(false);
  const [otpError, setOtpError] = useState<string | null>(null);
  const [otpInfo, setOtpInfo] = useState<string | null>(null);
  const [guardStatus, setGuardStatus] = useState<{
    rollback_active: boolean;
    env_rollback: boolean;
    runtime_rollback: boolean;
    active_sessions_count: number;
    shared_smtp_ready: boolean;
    demo_send_enabled: boolean;
    last_revoked_at: string | null;
  } | null>(null);
  const [guardBusy, setGuardBusy] = useState(false);
  const fileInputRef = useRef<HTMLInputElement | null>(null);

  const refreshGuardStatus = async () => {
    try {
      const res = await fetch('/api/auth/notification-guard/status');
      if (res.ok) {
        const data = await res.json();
        setGuardStatus(data);
      }
    } catch {
      // ignore transient error
    }
  };

  useEffect(() => {
    let cancelled = false;
    fetch('/api/notifications/mailer-status')
      .then((res) => (res.ok ? res.json() : null))
      .then((data) => {
        if (!cancelled && data) {
          setMailerStatus(data);
          onMailerStatusChange?.(data.transport === 'smtp', Boolean(data.demoSendEnabled));
        }
      })
      .catch(() => {
        if (!cancelled) setMailerStatus(null);
      });
    fetch('/api/auth/me')
      .then((res) => (res.ok ? res.json() : null))
      .then((data) => {
        if (!cancelled) {
          const nextUser = data?.user ?? null;
          setEmailUser(nextUser);
          onEmailSessionChange?.(nextUser);
        }
      })
      .catch(() => {});
    fetch('/api/auth/notification-guard/status')
      .then((res) => (res.ok ? res.json() : null))
      .then((data) => {
        if (!cancelled && data) setGuardStatus(data);
      })
      .catch(() => {});
    return () => {
      cancelled = true;
    };
  }, []);

          const handleSharedDemoSend = async () => {
      setSendingSharedDemo(true);
      setStatusMsg(null);
      try {
        const res = await fetch('/api/notifications/send-realtime-test', {
          method: 'POST',
          headers: { 'Content-Type': 'application/json' },
          body: JSON.stringify({ force_live: true, recipient: primaryRecipient, bridge_id: 'BRG-GODAVARI-01' }),
        });
        const data = await res.json().catch(() => null);
        const emailLogs = Array.isArray(data?.logs)
          ? data.logs.filter((log: { channel?: string; status?: string }) => log.channel === 'EMAIL')
          : [];
        const sent = emailLogs.filter((log: { status?: string }) => log.status === 'SENT').length;
        const failed = emailLogs.filter((log: { status?: string }) => log.status === 'FAILED').length;
        const msg =
          res.ok && data?.ok && sent > 0
            ? `Shared-mailbox demo sent to ${primaryRecipient}${failed ? ` · ${failed} failed` : ''}`
            : `Shared demo send incomplete · ${data?.error || 'check the notification logs'}`;
        setStatusMsg(msg);
        onNotify?.(msg);
      } catch (err) {
        const msg = err instanceof Error ? err.message : 'Shared demo send failed';
        setStatusMsg(msg);
        onNotify?.(msg);
      } finally {
        setSendingSharedDemo(false);
      }
    };

    const handleSimpleEmailSignIn = async () => {
      setOtpBusy(true);
      setOtpError(null);
      setOtpInfo(null);
      try {
        const res = await fetch('/api/auth/email/simple', {
          method: 'POST',
          headers: { 'Content-Type': 'application/json' },
          body: JSON.stringify({ email: otpEmail }),
        });
        const data = await res.json().catch(() => null);
        if (!res.ok || !data?.ok || !data?.user) {
          setOtpError(data?.error || 'Could not sign in with that email address.');
          return;
        }
        setEmailUser(data.user);
        onEmailSessionChange?.(data.user);
        if (!form.gmail_recipients[0] || form.gmail_recipients[0].includes('@infraguard.local')) {
          setForm((f) => ({
            ...f,
            gmail_recipients: [data.user.email, f.gmail_recipients[1] || '', f.gmail_recipients[2] || ''],
          }));
        }
        setEmailOtpStep('idle');
        setOtpCode('');
        setOtpError(null);
        setOtpInfo(null);
        void refreshGuardStatus();
        const msg = `Signed in as ${data.user.email}. Email alert dispatch is ready.`;
        setStatusMsg(msg);
        onNotify?.(msg);
      } catch (err) {
        setOtpError(err instanceof Error ? err.message : 'Could not sign in with email.');
      } finally {
        setOtpBusy(false);
      }
    };

    const handleEmailOtpSend = async () => {
      setOtpBusy(true);
      setOtpError(null);
      setOtpInfo(null);
      try {
        const res = await fetch('/api/auth/email/otp/send', {
          method: 'POST',
          headers: { 'Content-Type': 'application/json' },
          body: JSON.stringify({ email: otpEmail }),
        });
        const data = await res.json().catch(() => null);
        if (!res.ok || !data?.ok) {
          setOtpError(
            data?.retry_after_seconds
              ? `${data.error || 'Wait before requesting another code.'} Wait ${data.retry_after_seconds}s.`
              : data?.error || 'Could not send the code.'
          );
          return;
        }
        setEmailOtpStep('code');
        setOtpCode('');
        setOtpInfo('Code sent. Check the inbox (and spam).');
      } catch (err) {
        setOtpError(err instanceof Error ? err.message : 'Could not send the code.');
      } finally {
        setOtpBusy(false);
      }
    };

    const handleEmailOtpVerify = async () => {
      setOtpBusy(true);
      setOtpError(null);
      setOtpInfo(null);
      try {
        const res = await fetch('/api/auth/email/otp/verify', {
          method: 'POST',
          headers: { 'Content-Type': 'application/json' },
          body: JSON.stringify({ email: otpEmail, code: otpCode }),
        });
        const data = await res.json().catch(() => null);
        if (!res.ok || !data?.ok || !data?.user) {
          setOtpError(data?.error || 'Invalid code.');
          return;
        }
        setEmailUser(data.user);
        onEmailSessionChange?.(data.user);
        setEmailOtpStep('idle');
        setOtpCode('');
        setOtpError(null);
        setOtpInfo(null);
        void refreshGuardStatus();
        const msg = `Signed in with email code as ${data.user.email}.`;
        setStatusMsg(msg);
        onNotify?.(msg);
      } catch (err) {
        setOtpError(err instanceof Error ? err.message : 'Could not verify the code.');
      } finally {
        setOtpBusy(false);
      }
    };

    const handleEmailSignOut = async () => {
      try {
        await fetch('/api/auth/logout', { method: 'POST' });
      } catch {
        // The local state reset below is still useful if the call fails.
      }
      setEmailUser(null);
      onEmailSessionChange?.(null);
      setEmailOtpStep('idle');
      setOtpCode('');
      setOtpError(null);
      setOtpInfo(null);
      void refreshGuardStatus();
    };

    const getGuardHeaders = (withJson = false): Record<string, string> => {
      const headers: Record<string, string> = {};
      if (withJson) headers['Content-Type'] = 'application/json';
      return headers;
    };

    const handleToggleGuardRollback = async () => {
      if (!guardStatus) return;
      setGuardBusy(true);
      try {
        const res = await fetch('/api/auth/notification-guard/rollback', {
          method: 'POST',
          credentials: 'include',
          headers: getGuardHeaders(true),
          body: JSON.stringify({ rollback: !guardStatus.rollback_active }),
        });
        const data = await res.json().catch(() => null);
        const nextStatus = data?.status ?? (typeof data?.rollback_active === 'boolean' ? data : null);
        if (nextStatus) setGuardStatus(nextStatus);
        const msg = res.ok
          ? nextStatus?.rollback_active
            ? 'Notification auth rollback enabled — live email guard bypassed safely.'
            : 'Notification auth guard restored — sign-in required for live email dispatch.'
          : data?.error || 'Sign in first to update notification guard rollback state.';
        setStatusMsg(msg);
        onNotify?.(msg);
      } catch {
        setStatusMsg('Failed to toggle notification auth rollback.');
      } finally {
        setGuardBusy(false);
      }
    };

    const handleRevokeAllEmailSessions = async () => {
      setGuardBusy(true);
      try {
        const res = await fetch('/api/auth/notification-guard/revoke', {
          method: 'POST',
          credentials: 'include',
          headers: getGuardHeaders(false),
        });
        const data = await res.json().catch(() => null);
        if (data?.status) setGuardStatus(data.status);
        if (res.ok) {
          setEmailUser(null);
          onEmailSessionChange?.(null);
        }
        const msg = res.ok
          ? 'All email dispatch sessions revoked. Dashboard and 3D twin remain unaffected.'
          : data?.error || 'Sign in first to revoke active email sessions.';
        setStatusMsg(msg);
        onNotify?.(msg);
      } catch {
        setStatusMsg('Failed to revoke email sessions.');
      } finally {
        setGuardBusy(false);
      }
    };

  const {
    preferences,
    updateSimulation,
    updateRendering,
    updateTelemetry,
    updateInterface,
    replacePreferences,
    resetPreferences,
  } = usePreferencesStore();

  const {
    setCameraProjection,
    setShadowsEnabled,
    setHighDetailVehicles,
    setShowZones,
    setShowLabels,
    setShowSensors,
    setHeatmapMode,
    setBridgeMaterialMode,
    setLightIntensity,
    setAutoSyncEnvironment,
    setScenarioDrawerOpen,
  } = useTwinStore();

  const handleSave = async () => {
    setSaving(true);
    setStatusMsg(null);
    try {
      await onSaveSettings(form);
      setStatusMsg('All preferences, routing, SLA, and calibration settings saved.');
    } catch (err) {
      setStatusMsg(err instanceof Error ? err.message : 'Failed to save settings.');
    } finally {
      setSaving(false);
    }
  };

  const handleFetchPostgresSchema = async () => {
    try {
      const res = await fetch('/api/schema/postgres');
      if (!res.ok) {
        const text = await res.text().catch(() => '');
        throw new Error(text || `Schema request failed (${res.status})`);
      }
      const data = await res.json();
      setSchemaSql(data.sql);
    } catch (err) {
      setStatusMsg(err instanceof Error ? err.message : 'Failed to load PostgreSQL schema.');
    }
  };

  const handleExportProfileJson = () => {
    const packet = {
      exportedAt: new Date().toISOString(),
      preferences,
      routingTemplate: {
        dry_run: form.dry_run,
        gmail_recipients: form.gmail_recipients,
        escalation_gmail: form.escalation_gmail,
        duplicate_test_gmail: form.duplicate_test_gmail,
        telegram_chat_id: form.telegram_chat_id,
        whatsapp_target: form.whatsapp_target,
        dedupe_cooldown_sec: form.dedupe_cooldown_sec,
        sla_critical_minutes: form.sla_critical_minutes,
        sla_warning_minutes: form.sla_warning_minutes,
        rain_adc_inverted: form.rain_adc_inverted,
      },
    };
    const blob = new Blob([JSON.stringify(packet, null, 2)], { type: 'application/json' });
    const url = URL.createObjectURL(blob);
    const a = document.createElement('a');
    a.href = url;
    a.download = `infraguard-profile-${Date.now()}.json`;
    document.body.appendChild(a);
    a.click();
    a.remove();
    URL.revokeObjectURL(url);
    setStatusMsg('Exported JSON workspace profile.');
  };

  const handleImportProfileJson = async (e: React.ChangeEvent<HTMLInputElement>) => {
    const file = e.target.files?.[0];
    if (!file) return;
    try {
      const text = await file.text();
      const parsed = JSON.parse(text);
      if (parsed?.preferences) {
        replacePreferences(parsed.preferences);
        const r = parsed.preferences.rendering;
        const s = parsed.preferences.simulation;
        const iface = parsed.preferences.interfacePrefs;
        if (r) {
          setCameraProjection(r.defaultProjection || 'perspective');
          setShadowsEnabled(Boolean(r.shadowsEnabled));
          setHighDetailVehicles(Boolean(r.highDetailVehicles));
          setShowZones(Boolean(r.showZonesByDefault));
          setShowLabels(Boolean(r.showLabelsByDefault));
          setShowSensors(Boolean(r.showSensorsByDefault));
          setHeatmapMode(r.defaultHeatmapMode || 'health');
          if (r.defaultMaterialMode) setBridgeMaterialMode(r.defaultMaterialMode);
          if (typeof r.defaultLightIntensity === 'number') setLightIntensity(r.defaultLightIntensity);
        }
        if (s) {
          setAutoSyncEnvironment(Boolean(s.autoSyncEnvironment));
        }
        if (iface && typeof iface.openScenarioDrawerOnTwin === 'boolean') {
          setScenarioDrawerOpen(iface.openScenarioDrawerOnTwin);
        }
      }
      if (parsed?.routingTemplate) {
        const merged = { ...form, ...parsed.routingTemplate };
        setForm(merged);
        await onSaveSettings(merged);
      }
      setStatusMsg('Imported JSON profile and updated workspace + SQLite settings.');
    } catch {
      setStatusMsg('Invalid JSON profile file.');
    } finally {
      if (fileInputRef.current) fileInputRef.current.value = '';
    }
  };

  const handleResetAll = () => {
    resetPreferences();
    setCameraProjection('perspective');
    setShadowsEnabled(true);
    setHighDetailVehicles(true);
    setShowZones(true);
    setShowLabels(true);
    setShowSensors(true);
    setHeatmapMode('health');
    setBridgeMaterialMode('pbr-steel');
    setLightIntensity(1.85);
    setAutoSyncEnvironment(true);
    setScenarioDrawerOpen(true);
    setStatusMsg('Restored local Simulation, Rendering, Telemetry, and Interface defaults.');
  };

  return (
    <div className="space-y-6">
      {/* Walkthrough 5-Tab Settings Header with Export / Import / Reset / Save */}
      <div className="rounded-xl border border-slate-200 dark:border-slate-800 bg-white dark:bg-slate-900 p-3 flex flex-wrap items-center justify-between gap-3">
        <div className="flex items-center gap-1 overflow-x-auto max-w-full pb-0.5">
          {TABS.map((t) => {
            const Icon = t.icon;
            const active = activeTab === t.id;
            return (
              <button
                key={t.id}
                type="button"
                onClick={() => setActiveTab(t.id)}
                className={`flex items-center gap-1.5 px-3 min-h-[40px] rounded-lg text-xs font-medium transition-colors whitespace-nowrap shrink-0 cursor-pointer ${
                  active
                    ? 'bg-sky-600 text-white'
                    : 'text-slate-600 dark:text-slate-300 hover:bg-slate-100 dark:hover:bg-slate-800'
                }`}
              >
                <Icon className="w-3.5 h-3.5" />
                {t.label}
              </button>
            );
          })}
        </div>

        <div className="flex flex-wrap items-center gap-2">
          <button
            type="button"
            onClick={handleExportProfileJson}
            className="flex items-center gap-1 px-2.5 py-1.5 rounded-lg border border-slate-300 dark:border-slate-700 text-xs font-medium text-slate-700 dark:text-slate-200 hover:bg-slate-100 dark:hover:bg-slate-800 cursor-pointer"
          >
            <Download className="w-3.5 h-3.5" />
            Export
          </button>
          <label className="flex items-center gap-1 px-2.5 py-1.5 rounded-lg border border-slate-300 dark:border-slate-700 text-xs font-medium text-slate-700 dark:text-slate-200 hover:bg-slate-100 dark:hover:bg-slate-800 cursor-pointer">
            <Upload className="w-3.5 h-3.5" />
            Import
            <input
              ref={fileInputRef}
              type="file"
              accept="application/json,.json"
              onChange={handleImportProfileJson}
              className="hidden"
            />
          </label>
          <button
            type="button"
            onClick={handleResetAll}
            className="flex items-center gap-1 px-2.5 py-1.5 rounded-lg border border-slate-300 dark:border-slate-700 text-xs font-medium text-slate-700 dark:text-slate-200 hover:bg-slate-100 dark:hover:bg-slate-800 cursor-pointer"
          >
            <RotateCcw className="w-3.5 h-3.5" />
            Reset
          </button>
          <button
            type="button"
            disabled={saving}
            onClick={handleSave}
            className="flex items-center gap-1 px-3 py-1.5 rounded-lg bg-sky-600 hover:bg-sky-700 text-white text-xs font-semibold cursor-pointer disabled:opacity-50"
          >
            <Save className="w-3.5 h-3.5" />
            {saving ? 'Saving...' : 'Save'}
          </button>
        </div>
      </div>

      {statusMsg && (
        <div className="rounded-lg border border-emerald-500/40 bg-emerald-50/50 dark:bg-emerald-950/30 px-4 py-2 text-xs text-emerald-700 dark:text-emerald-300">
          {statusMsg}
        </div>
      )}

      {/* TAB 1: Simulation */}
      {activeTab === 'simulation' && (
        <div className="rounded-xl border border-slate-200 dark:border-slate-800 bg-white dark:bg-slate-900 p-5 space-y-4">
          <h2 className="text-base font-display font-semibold text-slate-900 dark:text-slate-100">
            Simulation & Continuous Telemetry Coupling
          </h2>
          <div className="grid grid-cols-1 md:grid-cols-2 gap-4 text-xs">
            <label className="md:col-span-2 flex items-center justify-between gap-3 rounded-lg border border-slate-200 dark:border-slate-800 p-3.5 cursor-pointer">
              <div>
                <div className="font-medium text-slate-900 dark:text-slate-100">
                  Auto-Sync 3D Weather, Flood & Traffic from Live Telemetry
                </div>
                <div className="text-[11px] text-slate-500 dark:text-slate-400">
                  Automatically drives 3D rain, flood water stage, and traffic load from incoming ESP32 wetness & cable tension packets
                </div>
              </div>
              <input
                type="checkbox"
                checked={preferences.simulation.autoSyncEnvironment}
                onChange={(e) => {
                  updateSimulation({ autoSyncEnvironment: e.target.checked });
                  setAutoSyncEnvironment(e.target.checked);
                }}
                className="w-4 h-4 accent-sky-600 cursor-pointer"
              />
            </label>

            <label className="md:col-span-2 flex items-center justify-between gap-3 rounded-lg border border-slate-200 dark:border-slate-800 p-3.5 cursor-pointer">
              <div>
                <div className="font-medium text-slate-900 dark:text-slate-100">
                  Auto-Stream Continuous Simulation Ticks When Hardware MQTT Is Idle
                </div>
                <div className="text-[11px] text-slate-500 dark:text-slate-400">
                  Keeps Overview and Live Monitoring charts updating smoothly at active playback speed (0.25x–10x)
                </div>
              </div>
              <input
                type="checkbox"
                checked={preferences.simulation.autoStreamWhenIdle}
                onChange={(e) => updateSimulation({ autoStreamWhenIdle: e.target.checked })}
                className="w-4 h-4 accent-sky-600 cursor-pointer"
              />
            </label>

            <div>
              <label className="block font-medium text-slate-600 dark:text-slate-400 mb-1">
                Default Scenario Duration (sec)
              </label>
              <input
                type="number"
                min={10}
                max={300}
                value={preferences.simulation.defaultDurationSec}
                onChange={(e) => updateSimulation({ defaultDurationSec: Number(e.target.value) || 45 })}
                className="w-full rounded-lg border border-slate-300 dark:border-slate-700 bg-slate-50 dark:bg-slate-950 px-3 py-2 font-mono"
              />
            </div>

            <div>
              <label className="block font-medium text-slate-600 dark:text-slate-400 mb-1">
                Timed SQLite Emit Interval (sec)
              </label>
              <input
                type="number"
                min={2}
                max={30}
                value={preferences.simulation.emitIntervalSec}
                onChange={(e) => updateSimulation({ emitIntervalSec: Math.max(2, Number(e.target.value) || 4) })}
                className="w-full rounded-lg border border-slate-300 dark:border-slate-700 bg-slate-50 dark:bg-slate-950 px-3 py-2 font-mono"
              />
            </div>
          </div>
        </div>
      )}

      {/* TAB 2: Rendering */}
      {activeTab === 'rendering' && (
        <div className="rounded-xl border border-slate-200 dark:border-slate-800 bg-white dark:bg-slate-900 p-5 space-y-4">
          <h2 className="text-base font-display font-semibold text-slate-900 dark:text-slate-100">
            3D Digital Twin Rendering, Lighting & Materials
          </h2>
          <div className="grid grid-cols-1 md:grid-cols-2 gap-4 text-xs">
            <div>
              <label className="block font-medium text-slate-600 dark:text-slate-400 mb-1">Camera Projection</label>
              <select
                value={preferences.rendering.defaultProjection}
                onChange={(e) => {
                  const v = e.target.value as CameraProjection;
                  updateRendering({ defaultProjection: v });
                  setCameraProjection(v);
                }}
                className="w-full rounded-lg border border-slate-300 dark:border-slate-700 bg-slate-50 dark:bg-slate-950 px-3 py-2"
              >
                <option value="perspective">Perspective Projection</option>
                <option value="orthographic">Orthographic Engineering Projection</option>
              </select>
            </div>

            <div>
              <label className="block font-medium text-slate-600 dark:text-slate-400 mb-1">Default Bridge Material</label>
              <select
                value={preferences.rendering.defaultMaterialMode}
                onChange={(e) => {
                  const v = e.target.value as BridgeMaterialMode;
                  updateRendering({ defaultMaterialMode: v });
                  setBridgeMaterialMode(v);
                }}
                className="w-full rounded-lg border border-slate-300 dark:border-slate-700 bg-slate-50 dark:bg-slate-950 px-3 py-2"
              >
                <option value="pbr-steel">PBR steel</option>
                <option value="stress-tint">Stress tint (Illustrative)</option>
                <option value="concrete-matte">Concrete matte</option>
                <option value="wireframe-cad">Wireframe CAD</option>
              </select>
            </div>

            <div>
              <label className="block font-medium text-slate-600 dark:text-slate-400 mb-1">Default Heatmap Metric</label>
              <select
                value={preferences.rendering.defaultHeatmapMode}
                onChange={(e) => {
                  const v = e.target.value as HeatmapMode;
                  updateRendering({ defaultHeatmapMode: v });
                  setHeatmapMode(v);
                }}
                className="w-full rounded-lg border border-slate-300 dark:border-slate-700 bg-slate-50 dark:bg-slate-950 px-3 py-2"
              >
                <option value="health">Structural Health Score</option>
                <option value="vibration">Dynamic Vibration (AX/AY/AZ)</option>
                <option value="strain">Expansion & Pier Tilt Strain</option>
                <option value="load">Stay Cable Tension Load</option>
                <option value="temperature">Deck Thermal & Wetness</option>
              </select>
            </div>

            <div>
              <label className="block font-medium text-slate-600 dark:text-slate-400 mb-1">
                Default Sun Light Intensity ({preferences.rendering.defaultLightIntensity.toFixed(2)})
              </label>
              <input
                type="range"
                min={0.4}
                max={3.5}
                step={0.05}
                value={preferences.rendering.defaultLightIntensity}
                onChange={(e) => {
                  const v = Number(e.target.value);
                  updateRendering({ defaultLightIntensity: v });
                  setLightIntensity(v);
                }}
                className="w-full accent-amber-500 cursor-pointer mt-2"
              />
            </div>

            {[
              {
                key: 'highDetailVehicles' as const,
                title: 'Composite Multi-Part 3D Vehicles',
                desc: 'Renders sedans, buses, and heavy freight trucks with wheels, cabins, and light bars',
                onToggle: (val: boolean) => setHighDetailVehicles(val),
              },
              {
                key: 'shadowsEnabled' as const,
                title: 'Directional Sun Shadows',
                desc: 'Renders PCF soft cast shadows across piers, cables, and moving vehicles',
                onToggle: (val: boolean) => setShadowsEnabled(val),
              },
              {
                key: 'showZonesByDefault' as const,
                title: 'Zone Boundary Wireframes',
                desc: 'Highlights Z1 through Z6 structural engineering bounding volumes',
                onToggle: (val: boolean) => setShowZones(val),
              },
              {
                key: 'showLabelsByDefault' as const,
                title: 'Projected 3D Sensor Labels',
                desc: 'Displays live crisp sensor readouts projected over 3D nodes',
                onToggle: (val: boolean) => setShowLabels(val),
              },
              {
                key: 'showSensorsByDefault' as const,
                title: 'Sensor Beacon Markers',
                desc: 'Shows interactive clickable sensor spheres on bridge spans',
                onToggle: (val: boolean) => setShowSensors(val),
              },
            ].map((item) => (
              <label
                key={item.key}
                className="flex items-center justify-between gap-3 rounded-lg border border-slate-200 dark:border-slate-800 p-3.5 cursor-pointer"
              >
                <div>
                  <div className="font-medium text-slate-900 dark:text-slate-100">{item.title}</div>
                  <div className="text-[11px] text-slate-500 dark:text-slate-400">{item.desc}</div>
                </div>
                <input
                  type="checkbox"
                  checked={preferences.rendering[item.key]}
                  onChange={(e) => {
                    const checked = e.target.checked;
                    updateRendering({ [item.key]: checked });
                    item.onToggle(checked);
                  }}
                  className="w-4 h-4 accent-sky-600 cursor-pointer"
                />
              </label>
            ))}
          </div>
        </div>
      )}

      {/* TAB 3: Telemetry & ADC Calibration & SLA */}
      {activeTab === 'telemetry' && (
        <div className="rounded-xl border border-slate-200 dark:border-slate-800 bg-white dark:bg-slate-900 p-5 space-y-4">
          <h2 className="text-base font-display font-semibold text-slate-900 dark:text-slate-100">
            Telemetry Window, Hardware Calibration & SLA Policy
          </h2>
          <div className="grid grid-cols-1 md:grid-cols-3 gap-4 text-xs">
            <label className="md:col-span-3 flex items-center justify-between gap-3 rounded-lg border border-slate-200 dark:border-slate-800 p-3.5 cursor-pointer">
              <div>
                <div className="font-medium text-slate-900 dark:text-slate-100">
                  Invert ESP32 Rain ADC (1023 = Dry Deck)
                </div>
                <div className="text-[11px] text-slate-500 dark:text-slate-400">
                  Calibrates resistive deck wetness probes where 1023 raw ADC equals 0% surface wetness
                </div>
              </div>
              <input
                type="checkbox"
                checked={form.rain_adc_inverted}
                onChange={(e) => setForm((f) => ({ ...f, rain_adc_inverted: e.target.checked }))}
                className="w-4 h-4 accent-sky-600 cursor-pointer"
              />
            </label>

            <div>
              <label className="block font-medium text-slate-600 dark:text-slate-400 mb-1">
                Default Analytics Window (minutes)
              </label>
              <select
                value={preferences.telemetry.defaultTimeRangeMinutes}
                onChange={(e) => updateTelemetry({ defaultTimeRangeMinutes: Number(e.target.value) })}
                className="w-full rounded-lg border border-slate-300 dark:border-slate-700 bg-slate-50 dark:bg-slate-950 px-3 py-2"
              >
                <option value={5}>5 minutes</option>
                <option value={15}>15 minutes</option>
                <option value={60}>1 hour</option>
                <option value={360}>6 hours</option>
                <option value={1440}>24 hours</option>
              </select>
            </div>

            <div>
              <label className="block font-medium text-slate-600 dark:text-slate-400 mb-1">
                Max Recharts Points per Series
              </label>
              <input
                type="number"
                min={20}
                max={200}
                value={preferences.telemetry.maxChartPoints}
                onChange={(e) => updateTelemetry({ maxChartPoints: Number(e.target.value) || 60 })}
                className="w-full rounded-lg border border-slate-300 dark:border-slate-700 bg-slate-50 dark:bg-slate-950 px-3 py-2 font-mono"
              />
            </div>

            <div>
              <label className="block font-medium text-slate-600 dark:text-slate-400 mb-1">
                Dedupe Cooldown (sec)
              </label>
              <input
                type="number"
                min={10}
                value={form.dedupe_cooldown_sec}
                onChange={(e) => setForm((f) => ({ ...f, dedupe_cooldown_sec: Number(e.target.value) || 300 }))}
                className="w-full rounded-lg border border-slate-300 dark:border-slate-700 bg-slate-50 dark:bg-slate-950 px-3 py-2 font-mono"
              />
            </div>

            <div>
              <label className="block font-medium text-slate-600 dark:text-slate-400 mb-1">
                CRITICAL SLA Window (min)
              </label>
              <input
                type="number"
                min={1}
                value={form.sla_critical_minutes}
                onChange={(e) => setForm((f) => ({ ...f, sla_critical_minutes: Number(e.target.value) || 15 }))}
                className="w-full rounded-lg border border-slate-300 dark:border-slate-700 bg-slate-50 dark:bg-slate-950 px-3 py-2 font-mono"
              />
            </div>

            <div>
              <label className="block font-medium text-slate-600 dark:text-slate-400 mb-1">
                WARNING SLA Window (min)
              </label>
              <input
                type="number"
                min={5}
                value={form.sla_warning_minutes}
                onChange={(e) => setForm((f) => ({ ...f, sla_warning_minutes: Number(e.target.value) || 60 }))}
                className="w-full rounded-lg border border-slate-300 dark:border-slate-700 bg-slate-50 dark:bg-slate-950 px-3 py-2 font-mono"
              />
            </div>
          </div>
        </div>
      )}

      {/* TAB 4: Connections (Gmail OAuth, 3-Gmail Routing, Telegram, WhatsApp, MQTT, SQLite/Postgres) */}
      {activeTab === 'connections' && (
        <div className="space-y-6">
          <ConnectionHealthMatrix
            settings={form}
            gmailConnected={Boolean(emailUser)}
            emailDispatchReady={
              emailDispatchReady ||
              (mailerStatus?.transport === 'smtp' && (Boolean(emailUser) || mailerStatus.demoSendEnabled))
            }
            mqttBrokerUrl={form.mqtt_broker_url}
            mqttTopic={form.mqtt_topic}
            onSignInGmail={focusEmailSignIn}
            onSendRealtimeEmail={async () => {
              setConfirmRealtimeEmailTarget(primaryRecipient);
            }}
          />

          <div className="grid grid-cols-1 lg:grid-cols-2 gap-6">
            <div className="rounded-xl border border-slate-200 dark:border-slate-800 bg-white dark:bg-slate-900 p-5 space-y-4">
              <h2 className="text-base font-display font-semibold text-slate-900 dark:text-slate-100">
                Dispatch Safety Mode & Broker
              </h2>
              <div className="flex items-center justify-between gap-3 py-2 border-b border-slate-100 dark:border-slate-800">
                <div>
                  <div className="text-sm font-medium text-slate-900 dark:text-slate-100">DRY_RUN Safety Guard</div>
                  <div className="text-xs text-slate-500 dark:text-slate-400">
                    Logs outbound Email/Telegram/WhatsApp payloads locally without firing live external sends
                  </div>
                </div>
                <button
                  type="button"
                  onClick={() => setForm((f) => ({ ...f, dry_run: !f.dry_run }))}
                  className={`px-3.5 py-1.5 rounded-lg text-xs font-mono font-semibold cursor-pointer whitespace-nowrap shrink-0 ${
                    form.dry_run ? 'bg-amber-600 text-white' : 'bg-emerald-600 text-white'
                  }`}
                >
                  {form.dry_run ? 'DRY_RUN: ON' : 'LIVE SEND: ON'}
                </button>
              </div>
              <div className="grid grid-cols-1 sm:grid-cols-2 gap-3 text-xs">
                <div>
                  <label className="block text-[11px] font-medium text-slate-600 dark:text-slate-400 mb-1">
                    MQTT Broker URL
                  </label>
                  <input
                    type="text"
                    value={form.mqtt_broker_url}
                    onChange={(e) => setForm((f) => ({ ...f, mqtt_broker_url: e.target.value }))}
                    placeholder="mqtt://broker.hivemq.com:1883"
                    className="w-full rounded-lg border border-slate-300 dark:border-slate-700 bg-slate-50 dark:bg-slate-950 px-3 py-2 font-mono"
                  />
                </div>
                <div>
                  <label className="block text-[11px] font-medium text-slate-600 dark:text-slate-400 mb-1">
                    MQTT Topic
                  </label>
                  <input
                    type="text"
                    value={form.mqtt_topic}
                    onChange={(e) => setForm((f) => ({ ...f, mqtt_topic: e.target.value }))}
                    className="w-full rounded-lg border border-slate-300 dark:border-slate-700 bg-slate-50 dark:bg-slate-950 px-3 py-2 font-mono"
                  />
                </div>
              </div>
              <div className="text-xs text-slate-500 dark:text-slate-400 font-mono">
                Optional Relay Channels: Telegram (Simulated Demo Mode) · WhatsApp (Simulated Demo Mode) · Webhook Ingest (Open Demo Ready)
              </div>
            </div>

            <div className="rounded-xl border border-slate-200 dark:border-slate-800 bg-white dark:bg-slate-900 p-5 space-y-4">
              <div className="flex items-start justify-between gap-3">
                <div>
                  <h2 className="text-base font-display font-semibold text-slate-900 dark:text-slate-100">
                    Shared Mailbox SMTP Status
                  </h2>
                  <p className="text-xs text-slate-600 dark:text-slate-400 mt-0.5 leading-relaxed">
                    Server-side mailbox used to deliver live CRITICAL alarm cards, escalations, and 6-digit sign-in codes with no Google popup.
                  </p>
                </div>
                <span
                  className={`text-xs font-mono font-semibold whitespace-nowrap ${
                    mailerStatus?.transport === 'smtp'
                      ? 'text-emerald-600 dark:text-emerald-400'
                      : 'text-amber-600 dark:text-amber-400'
                  }`}
                >
                  {mailerStatus?.transport === 'smtp' ? 'Ready' : 'Not Set'}
                </span>
              </div>

              <div className="rounded-lg bg-slate-50 dark:bg-slate-950/60 p-3 text-xs space-y-1.5 text-slate-600 dark:text-slate-400">
                {mailerStatus?.transport === 'smtp' ? (
                  <>
                    <div className="font-semibold text-slate-900 dark:text-slate-100">
                      From {mailerStatus.fromName} &lt;{mailerStatus.from}&gt;
                    </div>
                    <div className="font-mono text-[11px]">
                      {mailerStatus.host}:{mailerStatus.port}
                      {mailerStatus.secure ? ' (TLS)' : ''} · Primary handler: {primaryRecipient}
                    </div>
                  </>
                ) : (
                  <div>
                    Shared SMTP credentials are not configured yet. Set{' '}
                    <span className="font-mono">SMTP_HOST</span>, <span className="font-mono">SMTP_PORT</span>,{' '}
                    <span className="font-mono">SMTP_USER</span>, and <span className="font-mono">SMTP_PASS</span> (a
                    Google App Password for Gmail) on the server to enable live outbound alert delivery.
                  </div>
                )}
              </div>

              <div className="flex flex-wrap items-center gap-2">
                <button
                  type="button"
                  disabled={
                    sendingSharedDemo ||
                    mailerStatus?.transport !== 'smtp' ||
                    !(mailerStatus.demoSendEnabled || Boolean(emailUser))
                  }
                  onClick={() => void handleSharedDemoSend()}
                  className="inline-flex items-center gap-2 px-3.5 py-2 rounded-lg bg-sky-600 hover:bg-sky-700 text-white text-xs font-semibold cursor-pointer disabled:opacity-40 whitespace-nowrap"
                >
                  <Mail className="w-3.5 h-3.5" />
                  {sendingSharedDemo ? 'Sending Demo...' : 'Send Demo via Shared Mailbox'}
                </button>
                <button
                  type="button"
                  disabled={sendingTestEmail || mailerStatus?.transport !== 'smtp' || !emailUser}
                  onClick={() => setConfirmRealtimeEmailTarget(primaryRecipient)}
                  className="inline-flex items-center gap-2 px-3.5 py-2 rounded-lg bg-rose-600 hover:bg-rose-700 text-white text-xs font-semibold cursor-pointer disabled:opacity-40 whitespace-nowrap"
                >
                  {sendingTestEmail ? 'Sending...' : 'Send Live Critical Alert'}
                </button>
              </div>
              {emailNotice && (
                <div className="rounded-lg border border-amber-300 dark:border-amber-800 bg-amber-50 dark:bg-amber-950/40 p-3 text-xs text-amber-800 dark:text-amber-300">
                  {emailNotice}
                </div>
              )}
            </div>
          </div>

          <div
            id="email-signin-card"
            className="rounded-xl border border-slate-200 dark:border-slate-800 bg-white dark:bg-slate-900 p-5 space-y-4"
          >
            <div className="flex flex-wrap items-start justify-between gap-3">
              <div>
                <h2 className="text-base font-display font-semibold text-slate-900 dark:text-slate-100">
                  {mailerStatus?.transport === 'smtp'
                    ? 'Email Sign-In — 6-Digit Verification Code'
                    : 'Email Sign-In — Works With Any Gmail or Email'}
                </h2>
                <p className="text-xs text-slate-600 dark:text-slate-400 mt-1 leading-relaxed">
                  {mailerStatus?.transport === 'smtp'
                    ? 'Enter any Gmail or email address to receive a one-time 6-digit sign-in code. No Google OAuth popup or app approval is required.'
                    : 'Enter any Gmail or email address for an instant operator session (no Google popup or password required). Configure Shared SMTP above when ready to send real outbound emails.'}
                </p>
              </div>
              <span
                className={`text-xs font-mono font-semibold whitespace-nowrap ${
                  emailUser ? 'text-emerald-600 dark:text-emerald-400' : 'text-sky-600 dark:text-sky-400'
                }`}
              >
                {emailUser ? 'Signed in' : mailerStatus?.transport === 'smtp' ? 'OTP Required' : 'Instant Local Session'}
              </span>
            </div>

            {emailUser ? (
              <div className="rounded-lg bg-emerald-50/70 dark:bg-emerald-950/30 p-4 flex flex-wrap items-center justify-between gap-3">
                <div>
                  <div className="text-xs font-semibold text-emerald-700 dark:text-emerald-400">
                    Signed in · {emailUser.email}
                  </div>
                  <div className="text-[11px] text-slate-600 dark:text-slate-400 mt-0.5">
                    Provider: {emailUser.provider} ·{' '}
                    {mailerStatus?.transport === 'smtp'
                      ? 'Verified for live alert dispatch via Shared SMTP.'
                      : 'Local operator session active — configure Shared SMTP above for external email delivery.'}
                  </div>
                </div>
                <button
                  type="button"
                  onClick={handleEmailSignOut}
                  className="px-3 py-1.5 rounded-lg border border-slate-300 dark:border-slate-700 text-xs font-medium text-slate-700 dark:text-slate-200 cursor-pointer"
                >
                  Sign out
                </button>
              </div>
            ) : emailOtpStep === 'code' ? (
              <div className="flex flex-col sm:flex-row sm:items-end gap-2">
                <div className="flex-1">
                  <label className="block text-[11px] font-medium text-slate-600 dark:text-slate-400 mb-1">
                    6-digit code
                  </label>
                  <input
                    inputMode="numeric"
                    maxLength={6}
                    value={otpCode}
                    onChange={(e) => setOtpCode(e.target.value.replace(/\D/g, '').slice(0, 6))}
                    placeholder="123456"
                    className="w-full rounded-lg border border-slate-300 dark:border-slate-700 bg-slate-50 dark:bg-slate-950 px-3 py-2 font-mono text-sm tracking-[0.3em] text-slate-900 dark:text-slate-100"
                  />
                </div>
                <button
                  type="button"
                  onClick={handleEmailOtpVerify}
                  disabled={otpBusy || otpCode.length !== 6}
                  className="inline-flex items-center justify-center gap-2 px-4 py-2 rounded-lg bg-emerald-600 hover:bg-emerald-700 text-white text-xs font-semibold cursor-pointer disabled:opacity-50"
                >
                  {otpBusy ? 'Verifying...' : 'Verify code'}
                </button>
                <button
                  type="button"
                  onClick={() => setEmailOtpStep('idle')}
                  className="px-3 py-2 rounded-lg border border-slate-300 dark:border-slate-700 text-xs font-medium text-slate-700 dark:text-slate-200 cursor-pointer"
                >
                  Back
                </button>
              </div>
            ) : (
              <div className="space-y-2.5">
                <div className="flex flex-col sm:flex-row sm:items-end gap-2">
                  <div className="flex-1">
                    <label htmlFor="simple-email-input" className="block text-[11px] font-medium text-slate-600 dark:text-slate-400 mb-1">
                      Any Gmail or Email Address
                    </label>
                    <input
                      id="simple-email-input"
                      type="email"
                      value={otpEmail}
                      onChange={(e) => setOtpEmail(e.target.value)}
                      onKeyDown={(e) => {
                        if (e.key === 'Enter' && !otpBusy) {
                          if (mailerStatus?.transport === 'smtp') void handleEmailOtpSend();
                          else void handleSimpleEmailSignIn();
                        }
                      }}
                      placeholder="you@gmail.com (Gmail, Outlook, Yahoo, work...)"
                      className="w-full rounded-lg border border-slate-300 dark:border-slate-700 bg-slate-50 dark:bg-slate-950 px-3 py-2 text-sm text-slate-900 dark:text-slate-100"
                    />
                  </div>
                  <button
                    type="button"
                    onClick={() =>
                      mailerStatus?.transport === 'smtp'
                        ? void handleEmailOtpSend()
                        : void handleSimpleEmailSignIn()
                    }
                    disabled={otpBusy || !otpEmail.trim()}
                    className="inline-flex items-center justify-center gap-2 px-4 py-2.5 rounded-lg bg-sky-600 hover:bg-sky-700 text-white text-xs font-semibold cursor-pointer disabled:opacity-50 whitespace-nowrap"
                  >
                    {otpBusy
                      ? mailerStatus?.transport === 'smtp'
                        ? 'Sending code...'
                        : 'Signing in...'
                      : mailerStatus?.transport === 'smtp'
                      ? 'Send 6-Digit Code'
                      : 'Sign in with Email'}
                  </button>
                </div>
              </div>
            )}

            {(otpError || otpInfo) && (
              <div className={`rounded-lg p-3 text-xs ${otpError ? 'border border-rose-300 dark:border-rose-800 bg-rose-50 dark:bg-rose-950/40 text-rose-700 dark:text-rose-300' : 'border border-emerald-300 dark:border-emerald-800 bg-emerald-50 dark:bg-emerald-950/40 text-emerald-700 dark:text-emerald-300'}`}>
                {otpError || otpInfo}
              </div>
            )}

            {/* Isolated Notification Dispatch Guard & Revoke / Rollback Controls */}
            <div className="pt-4 mt-2 border-t border-slate-200 dark:border-slate-800 flex flex-wrap items-center justify-between gap-3">
              <div className="space-y-0.5 max-w-xl">
                <div className="flex items-center gap-2 text-xs font-semibold text-slate-900 dark:text-slate-100">
                  <ShieldCheck className="w-4 h-4 text-sky-600 shrink-0" />
                  <span>Notification Dispatch Guard:</span>
                  <span
                    className={`font-mono ${
                      guardStatus?.rollback_active
                        ? 'text-amber-600 dark:text-amber-400'
                        : 'text-emerald-600 dark:text-emerald-400'
                    }`}
                  >
                    {guardStatus?.rollback_active ? 'ROLLED BACK (Bypass Active)' : 'ACTIVE (Auth Required)'}
                  </span>
                </div>
                <p className="text-[11px] text-slate-500 dark:text-slate-400 leading-relaxed">
                  Governs live email dispatch only — core 3D Digital Twin, scenarios, and hardware telemetry stay untouched.
                  {guardStatus ? ` Active email sessions: ${guardStatus.active_sessions_count}` : ''}
                  {guardStatus?.last_revoked_at ? ` · Last revoked ${new Date(guardStatus.last_revoked_at).toLocaleTimeString()}` : ''}
                </p>
              </div>
              <div className="flex flex-wrap items-center gap-2">
                <button
                  type="button"
                  disabled={guardBusy || !guardStatus}
                  onClick={handleToggleGuardRollback}
                  className={`px-3 py-1.5 rounded-lg text-xs font-semibold cursor-pointer disabled:opacity-50 whitespace-nowrap ${
                    guardStatus?.rollback_active
                      ? 'bg-emerald-600 hover:bg-emerald-700 text-white'
                      : 'border border-amber-400 dark:border-amber-700 text-amber-700 dark:text-amber-300 hover:bg-amber-50 dark:hover:bg-amber-950/40'
                  }`}
                >
                  {guardStatus?.rollback_active
                    ? 'Restore Auth Guard'
                    : 'Enable Instant Rollback'}
                </button>
                <button
                  type="button"
                  disabled={guardBusy}
                  onClick={handleRevokeAllEmailSessions}
                  className="px-3 py-1.5 rounded-lg border border-rose-300 dark:border-rose-800 text-xs font-semibold text-rose-700 dark:text-rose-300 hover:bg-rose-50 dark:hover:bg-rose-950/40 cursor-pointer disabled:opacity-50 whitespace-nowrap"
                >
                  Revoke All Email Sessions
                </button>
              </div>
            </div>
          </div>



          <div className="rounded-xl border border-slate-200 dark:border-slate-800 bg-white dark:bg-slate-900 p-5 space-y-4">
            <h2 className="text-base font-display font-semibold text-slate-900 dark:text-slate-100">
                          3 Gmail Handlers — Critical Alarms, Escalation, Telegram & WhatsApp
                        </h2>

                        <div className="grid grid-cols-1 md:grid-cols-3 gap-4">
                          {[0, 1, 2].map((idx) => (
                            <div key={idx}>
                              <label className="block text-[11px] font-medium text-slate-600 dark:text-slate-400 mb-1">
                                Critical / Escalation Handler #{idx + 1}
                              </label>
                              <input
                                type="email"
                                value={form.gmail_recipients[idx]}
                                onChange={(e) => {
                                  const next: [string, string, string] = [...form.gmail_recipients] as [string, string, string];
                                  next[idx] = e.target.value;
                                  setForm((f) => ({ ...f, gmail_recipients: next }));
                                }}
                                className="w-full rounded-lg border border-slate-300 dark:border-slate-700 bg-slate-50 dark:bg-slate-950 px-3 py-2 text-xs font-mono text-slate-900 dark:text-slate-100"
                              />
                            </div>
                          ))}
                        </div>

                        <p className="text-[11px] leading-relaxed text-slate-500 dark:text-slate-400">
                          Each CRITICAL alarm is assigned to one handler by alert ID, so the total load is split across all three.
                          SLA escalations follow the same assigned handler. Every handler can acknowledge from the one-click
                          signed link in the email.
                        </p>

                        <div className="grid grid-cols-1 md:grid-cols-4 gap-4">
                          <div>
                            <label className="block text-[11px] font-medium text-slate-600 dark:text-slate-400 mb-1">
                              Escalation Fallback Gmail
                            </label>
                            <input
                              type="email"
                              value={form.escalation_gmail}
                              onChange={(e) => setForm((f) => ({ ...f, escalation_gmail: e.target.value }))}
                              className="w-full rounded-lg border border-slate-300 dark:border-slate-700 bg-slate-50 dark:bg-slate-950 px-3 py-2 text-xs font-mono"
                            />
                          </div>
              <div>
                <label className="block text-[11px] font-medium text-slate-600 dark:text-slate-400 mb-1">
                  Duplicate / Test Gmail
                </label>
                <input
                  type="email"
                  value={form.duplicate_test_gmail}
                  onChange={(e) => setForm((f) => ({ ...f, duplicate_test_gmail: e.target.value }))}
                  className="w-full rounded-lg border border-slate-300 dark:border-slate-700 bg-slate-50 dark:bg-slate-950 px-3 py-2 text-xs font-mono"
                />
              </div>
              <div>
                <label className="block text-[11px] font-medium text-slate-600 dark:text-slate-400 mb-1">
                  Telegram Chat ID (Demo Only)
                </label>
                <input
                  type="text"
                  value={form.telegram_chat_id}
                  onChange={(e) => setForm((f) => ({ ...f, telegram_chat_id: e.target.value }))}
                  placeholder="-100xxxxxxxxxx"
                  className="w-full rounded-lg border border-slate-300 dark:border-slate-700 bg-slate-50 dark:bg-slate-950 px-3 py-2 text-xs font-mono"
                />
              </div>
              <div>
                <label className="block text-[11px] font-medium text-slate-600 dark:text-slate-400 mb-1">
                  WhatsApp Group / Number (Demo Only)
                </label>
                <input
                  type="text"
                  value={form.whatsapp_target}
                  onChange={(e) => setForm((f) => ({ ...f, whatsapp_target: e.target.value }))}
                  placeholder="+9198xxxxxxxx"
                  className="w-full rounded-lg border border-slate-300 dark:border-slate-700 bg-slate-50 dark:bg-slate-950 px-3 py-2 text-xs font-mono"
                />
              </div>
            </div>
          </div>

          <div className="rounded-xl border border-slate-200 dark:border-slate-800 bg-white dark:bg-slate-900 p-5 space-y-4">
            <div className="flex flex-wrap items-center justify-between gap-3">
              <div className="flex items-center gap-2">
                <Database className="w-5 h-5 text-sky-600" />
                <div>
                  <h2 className="text-base font-display font-semibold text-slate-900 dark:text-slate-100">
                    SQLite Ledger & Postgres Migration Schema
                  </h2>
                  <p className="text-xs text-slate-500 dark:text-slate-400">
                    Embedded SQLite automatically stores telemetry readings, alerts, acknowledgments, routing logs, and reports.
                  </p>
                </div>
              </div>
              <div className="flex items-center gap-2">
                <button
                  type="button"
                  onClick={handleFetchPostgresSchema}
                  className="flex items-center gap-1.5 px-3 py-1.5 rounded-lg border border-slate-300 dark:border-slate-700 text-xs font-medium text-slate-700 dark:text-slate-200 hover:bg-slate-100 dark:hover:bg-slate-800 cursor-pointer"
                >
                  <Download className="w-3.5 h-3.5" />
                  View Postgres DDL
                </button>
                <button
                  type="button"
                  onClick={onResetDemo}
                  className="flex items-center gap-1.5 px-3 py-1.5 rounded-lg border border-rose-300 dark:border-rose-900 text-xs font-medium text-rose-700 dark:text-rose-400 hover:bg-rose-50 dark:hover:bg-rose-950/40 cursor-pointer"
                >
                  <RotateCcw className="w-3.5 h-3.5" />
                  Clear Demo / Simulation Records
                </button>
              </div>
            </div>

            {schemaSql && (
              <pre className="rounded-lg border border-slate-200 dark:border-slate-800 bg-slate-50 dark:bg-slate-950 p-4 text-[11px] font-mono overflow-x-auto max-h-64 text-slate-800 dark:text-slate-200">
                {schemaSql}
              </pre>
            )}
          </div>
        </div>
      )}

      {/* TAB 5: Interface */}
      {activeTab === 'interface' && (
        <div className="rounded-xl border border-slate-200 dark:border-slate-800 bg-white dark:bg-slate-900 p-5 space-y-4">
          <h2 className="text-base font-display font-semibold text-slate-900 dark:text-slate-100">
            Workspace Interface & Layout Preferences
          </h2>
          <div className="grid grid-cols-1 md:grid-cols-2 gap-4 text-xs">
            <div className="flex items-center justify-between gap-3 rounded-lg border border-slate-200 dark:border-slate-800 p-3.5">
              <div>
                <div className="font-medium text-slate-900 dark:text-slate-100">Workspace Color Theme</div>
                <div className="text-[11px] text-slate-500 dark:text-slate-400">
                  Switch between dark control-room slate and bright daylight CAD contrast
                </div>
              </div>
              <button
                type="button"
                onClick={onToggleDarkMode}
                className="flex items-center gap-1.5 px-3 py-1.5 rounded-lg border border-slate-300 dark:border-slate-700 font-medium cursor-pointer"
              >
                {darkMode ? <Sun className="w-3.5 h-3.5 text-amber-400" /> : <Moon className="w-3.5 h-3.5" />}
                {darkMode ? 'Light' : 'Dark'}
              </button>
            </div>

            {[
              {
                key: 'openScenarioDrawerOnTwin' as const,
                title: 'Open Scenario Control Drawer on Digital Twin',
                desc: 'Displays the right-side Scenario Control drawer automatically when opening Digital Twin',
                onToggle: (v: boolean) => setScenarioDrawerOpen(v),
              },
              {
                key: 'showBottomStatusTiles' as const,
                title: 'Show Overview Bottom Status Tiles',
                desc: 'Displays Data Source, External Stream, Simulation, and System Health cards on Overview',
                onToggle: () => {},
              },
              {
                key: 'compactTables' as const,
                title: 'Compact Table Row Density',
                desc: 'Tightens vertical padding across Sensors and Alert Center data tables',
                onToggle: () => {},
              },
            ].map((item) => (
              <label
                key={item.key}
                className="flex items-center justify-between gap-3 rounded-lg border border-slate-200 dark:border-slate-800 p-3.5 cursor-pointer"
              >
                <div>
                  <div className="font-medium text-slate-900 dark:text-slate-100">{item.title}</div>
                  <div className="text-[11px] text-slate-500 dark:text-slate-400">{item.desc}</div>
                </div>
                <input
                  type="checkbox"
                  checked={preferences.interfacePrefs[item.key]}
                  onChange={(e) => {
                    const checked = e.target.checked;
                    updateInterface({ [item.key]: checked });
                    item.onToggle(checked);
                  }}
                  className="w-4 h-4 accent-sky-600 cursor-pointer"
                />
              </label>
            ))}
          </div>
        </div>
      )}
      {/* Explicit Confirmation Modal Before Sending Real-Time Test Alert Email */}
      {confirmRealtimeEmailTarget && (
        <div className="fixed inset-0 z-50 flex items-center justify-center bg-black/60 p-4">
          <div className="w-full max-w-md rounded-xl border border-slate-200 dark:border-slate-800 bg-white dark:bg-slate-900 p-5 shadow-xl space-y-4">
            <h3 className="text-base font-display font-semibold text-slate-900 dark:text-slate-100">
              Confirm Live Alert Email Dispatch
            </h3>
            <p className="text-xs text-slate-600 dark:text-slate-400 leading-relaxed">
              Send a live CRITICAL structural alarm email to{' '}
              <strong className="font-mono">{confirmRealtimeEmailTarget}</strong>?
              {!(mailerStatus?.transport === 'smtp' && (Boolean(emailUser) || mailerStatus.demoSendEnabled)) &&
                ' Sign in with your email address and configure Shared SMTP first to send live emails.'}
            </p>
            <div className="flex items-center justify-end gap-2">
              <button
                type="button"
                onClick={() => setConfirmRealtimeEmailTarget(null)}
                className="px-3.5 py-2 rounded-lg border border-slate-300 dark:border-slate-700 text-xs font-medium text-slate-700 dark:text-slate-300 cursor-pointer"
              >
                Cancel
              </button>
              <button
                type="button"
                disabled={sendingTestEmail}
                onClick={async () => {
                  const target = confirmRealtimeEmailTarget;
                  setConfirmRealtimeEmailTarget(null);
                  setSendingTestEmail(true);
                  try {
                    await onSendRealtimeEmail(undefined, target);
                  } finally {
                    setSendingTestEmail(false);
                  }
                }}
                className="px-4 py-2 rounded-lg bg-rose-600 hover:bg-rose-700 text-white text-xs font-semibold cursor-pointer disabled:opacity-50"
              >
                {mailerStatus?.transport === 'smtp' && (Boolean(emailUser) || mailerStatus.demoSendEnabled)
                  ? 'Confirm & Send Email'
                  : 'Open Email Sign-In'}
              </button>
            </div>
          </div>
        </div>
      )}
    </div>
  );
};
