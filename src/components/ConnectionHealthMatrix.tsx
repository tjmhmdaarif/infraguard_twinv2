import React, { useCallback, useEffect, useState } from 'react';
import {
  AlertCircle,
  CheckCircle2,
  Cpu,
  Database,
  Mail,
  MessageSquare,
  Radio,
  RefreshCw,
  Usb,
  Wifi,
} from 'lucide-react';
import { webSerialAdapter } from '../lib/webSerialEsp32';
import { useTwinStore } from '../store/twinStore';
import { RoutingSettings } from '../types/infraguard';

export interface ConnectionStatusSnapshot {
  checked_at: string;
  sse_clients: number;
  sqlite: {
    ok: boolean;
    wal_enabled: boolean;
    rows_total: number;
    sync_files: number;
    last_synced_at: string;
  };
  mqtt: {
    connected: boolean;
    broker_url: string;
    topic: string;
    last_message_at: string | null;
    last_error: string | null;
  };
  telegram: {
    token_configured: boolean;
    chat_id_set: boolean;
    dry_run: boolean;
    demo_only?: boolean;
  };
  whatsapp: {
    webhook_configured: boolean;
    webhook_policy_safe: boolean;
    target_set: boolean;
    dry_run: boolean;
    demo_only?: boolean;
  };
  gemini: {
    configured: boolean;
    fallback_active: boolean;
    model?: string;
    last_status?: 'standby' | 'live' | 'error';
    last_error?: string | null;
  };
  webhook_secret_required: boolean;
}

interface ConnectionHealthMatrixProps {
  settings: RoutingSettings;
  gmailConnected?: boolean;
  emailDispatchReady?: boolean;
  mqttBrokerUrl?: string;
  mqttTopic?: string;
  onSignInGmail?: () => Promise<unknown>;
  onSendRealtimeEmail?: () => Promise<void>;
  onOrganizeAndSync?: () => Promise<void>;
  compact?: boolean;
}

type ChannelTestKey = 'sync_root' | 'nodered_loopback' | 'mqtt' | 'telegram' | 'whatsapp';

export const ConnectionHealthMatrix: React.FC<ConnectionHealthMatrixProps> = ({
  settings,
  gmailConnected = false,
  emailDispatchReady = false,
  mqttBrokerUrl,
  mqttTopic,
  onSignInGmail,
  onSendRealtimeEmail,
  onOrganizeAndSync,
  compact = false,
}) => {
  const [snapshot, setSnapshot] = useState<ConnectionStatusSnapshot | null>(null);
  const [loading, setLoading] = useState(false);
  const [testingKey, setTestingKey] = useState<string | null>(null);
  const [feedback, setFeedback] = useState<Record<string, { ok: boolean; detail: string }>>({});
  const [lastRelayTested, setLastRelayTested] = useState<'telegram' | 'whatsapp'>('telegram');

  const serialConnected = useTwinStore((s) => s.serialConnected);
  const serialLogsCount = useTwinStore((s) => s.serialLogs.length);
  const webSerialSupported = webSerialAdapter.isSupported();

  const refreshStatus = useCallback(async () => {
    setLoading(true);
    try {
      const res = await fetch('/api/connections/status');
      if (res.ok) {
        const data: ConnectionStatusSnapshot = await res.json();
        setSnapshot(data);
      }
    } catch {
      // ignore transient poll error
    } finally {
      setLoading(false);
    }
  }, []);

  useEffect(() => {
    refreshStatus();
  }, [refreshStatus, settings.mqtt_broker_url, settings.mqtt_topic, settings.dry_run, settings.telegram_chat_id, settings.whatsapp_target]);

  const runChannelTest = async (channel: ChannelTestKey) => {
    setTestingKey(channel);
    if (channel === 'telegram' || channel === 'whatsapp') {
      setLastRelayTested(channel);
    }
    try {
      const body: Record<string, string> = { channel };
      if (channel === 'mqtt') {
        body.mqtt_broker_url = mqttBrokerUrl ?? settings.mqtt_broker_url ?? '';
        body.mqtt_topic = mqttTopic ?? settings.mqtt_topic ?? 'infraguard/sensors';
      }
      const res = await fetch('/api/connections/test', {
        method: 'POST',
        headers: { 'Content-Type': 'application/json' },
        body: JSON.stringify(body),
      });
      const data = await res.json().catch(() => ({}));
      setFeedback((prev) => ({
        ...prev,
        [channel]: {
          ok: Boolean(data.ok),
          detail: data.detail || data.error || (res.ok ? 'Connection check completed.' : `Failed (HTTP ${res.status})`),
        },
      }));
      if (channel === 'sync_root' && onOrganizeAndSync) {
        await onOrganizeAndSync().catch(() => {});
      }
      await refreshStatus();
    } catch (err: any) {
      setFeedback((prev) => ({
        ...prev,
        [channel]: { ok: false, detail: err?.message || 'Connection test error.' },
      }));
    } finally {
      setTestingKey(null);
    }
  };

  const handleCheckWebSerial = () => {
    setFeedback((prev) => ({
      ...prev,
      serial: webSerialSupported
        ? {
            ok: true,
            detail: serialConnected
              ? `USB Web Serial streaming at 115200 baud (${serialLogsCount} frames buffered).`
              : 'Web Serial API supported in this browser. Open Hardware -> Connect ESP32 USB Serial to stream.',
          }
        : {
            ok: false,
            detail: 'Web Serial API unavailable in this browser. Use Chromium/Edge over HTTPS or localhost, or use Node-RED HTTP sync.',
          },
    }));
  };

  const renderBadge = (state: 'LIVE' | 'READY' | 'STANDBY' | 'FALLBACK' | 'DEMO ONLY') => {
    const cls =
      state === 'LIVE'
        ? 'text-emerald-600 dark:text-emerald-400'
        : state === 'READY'
        ? 'text-sky-600 dark:text-sky-400'
        : state === 'FALLBACK' || state === 'DEMO ONLY'
        ? 'text-amber-600 dark:text-amber-400'
        : 'text-slate-500 dark:text-slate-400';
    return <span className={`text-[11px] font-mono font-semibold whitespace-nowrap ${cls}`}>{state}</span>;
  };

  const mailLive = emailDispatchReady;
  const mailSignedInOnly = gmailConnected && !emailDispatchReady;

  const items = [
    {
      key: 'sync_root' as const,
      title: 'SQLite WAL + Sync Root',
      icon: Database,
      state: snapshot?.sqlite.ok ? ('LIVE' as const) : ('STANDBY' as const),
      meta: snapshot
        ? `${snapshot.sqlite.rows_total} DB rows · ${snapshot.sqlite.sync_files} files in infraguard_data/`
        : 'Checking SQLite WAL & sync folder...',
      actionLabel: 'Verify & Resync',
      onTest: () => runChannelTest('sync_root'),
    },
    {
      key: 'nodered_loopback' as const,
      title: 'Node-RED / Webhook Loopback',
      icon: Cpu,
      state: 'LIVE' as const,
      meta: 'Open ingest on /api/ingest/nodered & /api/ingest/esp32 (Simulated / Live ready)',
      actionLabel: 'Run Loopback Packet',
      onTest: () => runChannelTest('nodered_loopback'),
    },
    {
      key: 'mqtt' as const,
      title: 'MQTT Broker Bridge',
      icon: Radio,
      state: snapshot?.mqtt.connected ? ('LIVE' as const) : settings.mqtt_broker_url ? ('READY' as const) : ('FALLBACK' as const),
      meta: snapshot?.mqtt.last_error
        ? snapshot.mqtt.last_error
        : snapshot?.mqtt.broker_url
        ? `${snapshot.mqtt.broker_url} (${snapshot.mqtt.topic})`
        : 'Simulated/Demo mode active · Optional: set mqtt:// / wss:// URL',
      actionLabel: settings.mqtt_broker_url ? 'Test MQTT' : 'Test Demo MQTT',
      onTest: () => runChannelTest('mqtt'),
    },
    {
      key: 'gmail' as const,
      title: 'Email Dispatch (Shared SMTP)',
      icon: Mail,
      state: mailLive ? ('LIVE' as const) : mailSignedInOnly ? ('READY' as const) : ('STANDBY' as const),
      meta: mailLive
        ? `Authorized -> ${settings.gmail_recipients.filter(Boolean).join(', ') || 'configured recipients'}`
        : mailSignedInOnly
        ? 'Email session active · Set Shared SMTP below for live outbound delivery'
        : 'Sign in with any email address in Settings to authorize live alert dispatch',
      actionLabel: mailLive ? 'Send Test Mail' : mailSignedInOnly ? 'Manage Session' : 'Email Sign-In',
      onTest: async () => {
        if (!mailLive && onSignInGmail) {
          await onSignInGmail();
        } else if (onSendRealtimeEmail) {
          await onSendRealtimeEmail();
        }
      },
    },
    {
      key: 'telegram' as const,
      title: 'Telegram & WhatsApp Relay',
      icon: MessageSquare,
      state: 'DEMO ONLY' as const,
      meta: `Demo Only (simulated locally · no external delivery) · TG ${
        settings.telegram_chat_id.trim() || 'demo-ops'
      } · WA ${settings.whatsapp_target.trim() || 'demo-ops'}`,
      actionLabel: 'Test Telegram (Demo)',
      secondaryActionLabel: 'Test WhatsApp (Demo)',
      onTest: () => runChannelTest('telegram'),
      onSecondaryTest: () => runChannelTest('whatsapp'),
    },
    {
      key: 'serial' as const,
      title: 'ESP32 USB Web Serial',
      icon: Usb,
      state: serialConnected ? ('LIVE' as const) : webSerialSupported ? ('READY' as const) : ('STANDBY' as const),
      meta: serialConnected
        ? `Streaming 115200 baud (${serialLogsCount} buffered frames)`
        : webSerialSupported
        ? 'Browser Web Serial API supported — connect ESP32 in Hardware'
        : 'Requires Chromium/Edge on localhost or HTTPS',
      actionLabel: 'Check Web Serial',
      onTest: () => handleCheckWebSerial(),
    },
  ];

  const geminiLabel = snapshot
    ? snapshot.gemini.last_status === 'live'
      ? `Live (${snapshot.gemini.model || 'gemini'})`
      : snapshot.gemini.last_status === 'error'
      ? `Fallback (${snapshot.gemini.last_error || 'API error'})`
      : snapshot.gemini.configured
      ? 'Ready (Fallback until AI burst)'
      : 'Deterministic Fallback (No API Key)'
    : 'Checking...';

  return (
    <div className="rounded-xl border border-slate-200 dark:border-slate-800 bg-white dark:bg-slate-900 p-4 sm:p-5 space-y-4">
      <div className="flex flex-wrap items-center justify-between gap-3">
        <div className="min-w-0">
          <div className="flex items-center gap-2">
            <Wifi className="w-4 h-4 text-sky-600 shrink-0" />
            <h2 className="text-base font-display font-semibold text-slate-900 dark:text-slate-100">
              Connection Health Matrix &amp; Safe Channel Testers
            </h2>
          </div>
          <p className="text-xs text-slate-500 dark:text-slate-400 mt-0.5 font-mono break-words">
            {snapshot
              ? `SSE Streams: ${snapshot.sse_clients} · Gemini AI: ${geminiLabel} · Checked ${new Date(snapshot.checked_at).toLocaleTimeString()}`
              : 'Polling connection status...'}
          </p>
        </div>
        <button
          type="button"
          disabled={loading}
          onClick={refreshStatus}
          className="flex items-center gap-1.5 px-3 min-h-[40px] rounded-lg border border-slate-300 dark:border-slate-700 text-xs font-medium text-slate-700 dark:text-slate-200 hover:bg-slate-100 dark:hover:bg-slate-800 cursor-pointer disabled:opacity-50 whitespace-nowrap"
        >
          <RefreshCw className={`w-3.5 h-3.5 ${loading ? 'animate-spin' : ''}`} />
          Refresh Status
        </button>
      </div>

      <div className={`grid grid-cols-1 ${compact ? 'sm:grid-cols-2 lg:grid-cols-3' : 'sm:grid-cols-2 xl:grid-cols-3'} gap-3`}>
        {items.map((item) => {
          const Icon = item.icon;
          const fb =
            item.key === 'telegram'
              ? feedback[lastRelayTested] || feedback.telegram || feedback.whatsapp
              : feedback[item.key];
          const isTesting =
            testingKey === item.key || (item.key === 'telegram' && testingKey === 'whatsapp');
          return (
            <div
              key={item.key}
              className="min-w-0 rounded-lg border border-slate-200 dark:border-slate-800 bg-slate-50/70 dark:bg-slate-950/60 p-3.5 flex flex-col justify-between gap-2.5"
            >
              <div className="space-y-1">
                <div className="flex items-center justify-between gap-2">
                  <span className="flex items-center gap-1.5 text-xs font-semibold text-slate-900 dark:text-slate-100 truncate">
                    <Icon className="w-3.5 h-3.5 text-sky-600 shrink-0" />
                    <span className="truncate">{item.title}</span>
                  </span>
                  {renderBadge(item.state)}
                </div>
                <p className="text-[11px] font-mono text-slate-600 dark:text-slate-400 break-words leading-snug">
                  {item.meta}
                </p>
              </div>

              <div className="space-y-1.5">
                {((item.key !== 'gmail') || onSignInGmail || onSendRealtimeEmail) && (
                  <div className="flex flex-wrap gap-2">
                    <button
                      type="button"
                      disabled={isTesting}
                      onClick={item.onTest}
                      className="flex-1 min-h-[38px] px-3 py-1.5 rounded-lg border border-slate-300 dark:border-slate-700 bg-white dark:bg-slate-900 hover:bg-slate-100 dark:hover:bg-slate-800 text-[11px] font-semibold text-slate-800 dark:text-slate-200 cursor-pointer disabled:opacity-50 whitespace-nowrap"
                    >
                      {testingKey === item.key ? 'Running Check...' : item.actionLabel}
                    </button>
                    {'onSecondaryTest' in item && item.onSecondaryTest && (
                      <button
                        type="button"
                        disabled={isTesting}
                        onClick={item.onSecondaryTest}
                        className="flex-1 min-h-[38px] px-3 py-1.5 rounded-lg border border-slate-300 dark:border-slate-700 bg-white dark:bg-slate-900 hover:bg-slate-100 dark:hover:bg-slate-800 text-[11px] font-semibold text-slate-800 dark:text-slate-200 cursor-pointer disabled:opacity-50 whitespace-nowrap"
                      >
                        {testingKey === 'whatsapp' ? 'Running Check...' : item.secondaryActionLabel}
                      </button>
                    )}
                  </div>
                )}
                {fb && (
                  <div
                    className={`flex items-start gap-1 text-[11px] leading-snug ${
                      fb.ok ? 'text-emerald-600 dark:text-emerald-400' : 'text-rose-600 dark:text-rose-400'
                    }`}
                  >
                    {fb.ok ? (
                      <CheckCircle2 className="w-3 h-3 shrink-0 mt-0.5" />
                    ) : (
                      <AlertCircle className="w-3 h-3 shrink-0 mt-0.5" />
                    )}
                    <span className="break-words">{fb.detail}</span>
                  </div>
                )}
              </div>
            </div>
          );
        })}
      </div>
    </div>
  );
};
