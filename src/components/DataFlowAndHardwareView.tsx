import React, { useEffect, useState } from 'react';
import { ArrowRight, Check, Copy, Cpu, Database, FileCode2, FolderTree, Radio, RefreshCw, Send, Usb, Wifi } from 'lucide-react';
import { webSerialAdapter } from '../lib/webSerialEsp32';
import { useTwinStore } from '../store/twinStore';
import { NotificationLogRecord, RoutingSettings, SyncManifest } from '../types/infraguard';
import { ConnectionHealthMatrix } from './ConnectionHealthMatrix';

interface DataFlowAndHardwareViewProps {
  activeTab: 'data-flow' | 'hardware';
  notificationLogs: NotificationLogRecord[];
  settings: RoutingSettings;
  mqttStatus: {
    connected: boolean;
    broker_url: string;
    topic: string;
    last_message_at: string | null;
    last_error: string | null;
  };
  syncManifest?: SyncManifest | null;
  onOrganizeAndSync?: () => Promise<void>;
  onIngestRawLine: (rawLine: string) => Promise<void>;
  onConnectMqtt: (brokerUrl: string, topic: string) => Promise<void>;
}

const PIPELINE_STAGES = [
  { step: '01', name: 'Ingest & Poll', desc: 'ESP32 Web Serial/MQTT (infraguard/sensors) · Node-RED · n8n' },
  { step: '02', name: 'Calibrate & Filter', desc: 'Raw RAIN ADC (0–1023) → % Wet · AX/AY/AZ m/s² · Threshold Check' },
  { step: '03', name: 'Deduplicate', desc: 'Group by (dedupe_key, severity) inside cooldown window; increment occurrences' },
  { step: '04', name: 'Enrich', desc: 'Gemini 4 Hydrogen root-cause synthesis with deterministic engineering fallback' },
  { step: '05', name: 'Persist', desc: 'Embedded SQLite WAL tables (telemetry, alerts, acks, routing, reports)' },
  { step: '06', name: 'Deliver & Retry', desc: '3x Gmail OAuth + Telegram + WhatsApp · Queued exponential retries · DRY_RUN guard' },
  { step: '07', name: 'Escalate & Export', desc: 'Per-fault SLA escalation + GITAUTO digests + CSV/JSON Compliance' },
];

export const DataFlowAndHardwareView: React.FC<DataFlowAndHardwareViewProps> = ({
  activeTab,
  notificationLogs,
  settings,
  mqttStatus,
  syncManifest,
  onOrganizeAndSync,
  onIngestRawLine,
  onConnectMqtt,
}) => {
  const [templates, setTemplates] = useState<{ noderedFlow: any; n8nWorkflow: any; hermesContract: any } | null>(null);
  const [copiedKey, setCopiedKey] = useState<string | null>(null);

  const [rawLine, setRawLine] = useState('TEMP:28.1,HUM:77.5,RAIN:1023,AX:0.04,AY:0.02,AZ:0.08');
  const [ingesting, setIngesting] = useState(false);
  const [ingestFeedback, setIngestFeedback] = useState<{ ok: boolean; text: string } | null>(null);

  const [brokerUrl, setBrokerUrl] = useState(settings.mqtt_broker_url || '');
  const [mqttTopic, setMqttTopic] = useState(settings.mqtt_topic || 'infraguard/sensors');

  const [selectedSyncFile, setSelectedSyncFile] = useState<string | null>(null);
  const [syncFileContent, setSyncFileContent] = useState<string>('');
  const [loadingSyncFile, setLoadingSyncFile] = useState(false);
  const [organizingDb, setOrganizingDb] = useState(false);

  // Multi-node mesh topology (master / substitute / epoch) for the hardware view.
  const [mesh, setMesh] = useState<{
    current_epoch: number;
    active_substitute: string | null;
    master_id: string;
    nodes: Array<{
      node_id: string; zone_id: string; role: string;
      gateway_capable: boolean; sensors: string[]; cellular_up: boolean;
      battery_pct: number; rssi: number; last_beacon_at: string | null;
      beacon_age_seconds: number | null; epoch_id: number;
    }>;
    queue_depth: number; inbox_total: number;
    counters: { received: number; duplicates: number; rejected: number; flushed: number };
  } | null>(null);
  const [meshError, setMeshError] = useState<string | null>(null);
  const [meshLoading, setMeshLoading] = useState(false);

  const handleOpenSyncFile = async (relPath: string) => {
    setSelectedSyncFile(relPath);
    setLoadingSyncFile(true);
    try {
      const res = await fetch(`/api/sync-root/file?path=${encodeURIComponent(relPath)}`);
      const data = await res.json().catch(() => ({}));
      if (!res.ok) {
        setSyncFileContent(data?.error || 'Unable to load synced file.');
      } else {
        setSyncFileContent(data.content || '');
      }
    } catch {
      setSyncFileContent('Failed to read synced file from server.');
    } finally {
      setLoadingSyncFile(false);
    }
  };

  useEffect(() => {
    setBrokerUrl(settings.mqtt_broker_url || '');
    setMqttTopic(settings.mqtt_topic || 'infraguard/sensors');
  }, [settings.mqtt_broker_url, settings.mqtt_topic]);

  const fetchMesh = async () => {
    setMeshLoading(true);
    try {
      const res = await fetch('/api/mesh/status', { credentials: 'include' });
      if (res.status === 401 || res.status === 403) {
        setMeshError('sign in to view mesh topology'); setMesh(null); return;
      }
      if (!res.ok) throw new Error(`mesh status ${res.status}`);
      const data = await res.json();
      setMesh(data);
      setMeshError(null);
    } catch (e: any) {
      setMeshError(e?.message || 'mesh unavailable');
    } finally {
      setMeshLoading(false);
    }
  };

  const handleSimulateCutoff = async () => {
    try {
      const res = await fetch('/api/scenarios/trigger', {
        method: 'POST',
        headers: { 'Content-Type': 'application/json' },
        body: JSON.stringify({ scenario_id: 'master-node-cutoff', source_mode: 'SIMULATION' }),
      });
      if (!res.ok) { setMeshError(`cutoff scenario failed (${res.status})`); return; }
      await fetchMesh();
    } catch (e: any) {
      setMeshError(e?.message || 'cutoff simulation failed');
    }
  };

  useEffect(() => {
    fetchMesh();
    const t = setInterval(fetchMesh, 5000);
    return () => clearInterval(t);
  }, []);

  const {
    serialConnected,
    serialAutoSync,
    serialLogs,
    serialError,
    setSerialState,
    appendSerialLog,
  } = useTwinStore();

  const webSerialSupported = webSerialAdapter.isSupported();

  useEffect(() => {
    fetch('/api/automation/templates')
      .then((r) => r.json())
      .then(setTemplates)
      .catch(() => {});
  }, []);

  const copyText = (key: string, text: string) => {
    navigator.clipboard?.writeText(text);
    setCopiedKey(key);
    setTimeout(() => setCopiedKey(null), 1800);
  };

  const handleInject = async () => {
    const trimmed = rawLine.trim();
    if (!trimmed) {
      setIngestFeedback({ ok: false, text: 'Enter a valid ESP32 telemetry packet before ingesting.' });
      return;
    }
    setIngesting(true);
    setIngestFeedback(null);
    try {
      await onIngestRawLine(trimmed);
      setIngestFeedback({ ok: true, text: 'Hardware packet parsed, calibrated, persisted to SQLite, and broadcast to 3D Twin.' });
    } catch (err: any) {
      setIngestFeedback({ ok: false, text: err?.message || 'Failed to ingest packet' });
    } finally {
      setIngesting(false);
    }
  };

  const handleConnectWebSerial = async () => {
    setSerialState({ serialError: null });
    try {
      await webSerialAdapter.connect(115200, {
        onLine: (line) => appendSerialLog(line),
        onPacketParsed: (packet) => {
          setRawLine(packet);
          if (useTwinStore.getState().serialAutoSync) {
            onIngestRawLine(packet).catch(() => {});
          }
        },
        onDisconnect: () => setSerialState({ serialConnected: false }),
        onError: (msg) => setSerialState({ serialError: msg, serialConnected: false }),
      });
      setSerialState({ serialConnected: true });
    } catch (err: any) {
      setSerialState({ serialError: err?.message || 'Unable to open serial port.' });
    }
  };

  const handleDisconnectWebSerial = async () => {
    await webSerialAdapter.disconnect();
    setSerialState({ serialConnected: false });
  };

  if (activeTab === 'data-flow') {
    return (
      <div className="space-y-6">
        {/* GITAUTO Staged Pipeline */}
        <div className="rounded-xl border border-slate-200 dark:border-slate-800 bg-white dark:bg-slate-900 p-5">
          <h2 className="text-lg font-display font-semibold text-slate-900 dark:text-slate-100">
            Staged Automation & Notification Pipeline
          </h2>
          <p className="text-xs text-slate-500 dark:text-slate-400 mt-0.5">
            End-to-end telemetry normalization, deduplication, enrichment, multi-channel routing, and SLA escalation
          </p>

          <div className="mt-4 grid grid-cols-1 sm:grid-cols-2 lg:grid-cols-7 gap-2.5">
            {PIPELINE_STAGES.map((st, idx) => (
              <div
                key={st.step}
                className="relative rounded-lg border border-slate-200 dark:border-slate-800 bg-slate-50/70 dark:bg-slate-950/60 p-3 flex flex-col justify-between"
              >
                <div>
                  <div className="flex items-center justify-between text-[11px] font-mono text-sky-600 dark:text-sky-400 font-semibold">
                    <span>{st.step}</span>
                    {idx < PIPELINE_STAGES.length - 1 && <ArrowRight className="w-3.5 h-3.5 text-slate-400 hidden lg:block" />}
                  </div>
                  <div className="text-xs font-semibold text-slate-900 dark:text-slate-100 mt-1">{st.name}</div>
                  <p className="text-[11px] text-slate-600 dark:text-slate-400 mt-1 leading-snug">{st.desc}</p>
                </div>
              </div>
            ))}
          </div>
        </div>

        {/* Node-RED, n8n, & Hermes Integration Contracts */}
        {templates && (
          <div className="grid grid-cols-1 lg:grid-cols-3 gap-4">
            {[
              { key: 'nodered', title: 'Node-RED Flow (infraguard/sensors)', data: templates.noderedFlow },
              { key: 'n8n', title: 'n8n Orchestrator Template', data: templates.n8nWorkflow },
              { key: 'hermes', title: 'Hermes Routing Contract', data: templates.hermesContract },
            ].map((tpl) => {
              const jsonStr = JSON.stringify(tpl.data, null, 2);
              return (
                <div
                  key={tpl.key}
                  className="min-w-0 rounded-xl border border-slate-200 dark:border-slate-800 bg-white dark:bg-slate-900 p-4 flex flex-col"
                >
                  <div className="flex flex-wrap items-center justify-between gap-2 mb-2">
                    <h3 className="text-sm font-display font-semibold text-slate-900 dark:text-slate-100">{tpl.title}</h3>
                    <button
                      type="button"
                      onClick={() => copyText(tpl.key, jsonStr)}
                      className="flex items-center gap-1 px-2.5 py-1 rounded border border-slate-300 dark:border-slate-700 text-[11px] font-medium text-slate-700 dark:text-slate-300 hover:bg-slate-100 dark:hover:bg-slate-800 cursor-pointer"
                    >
                      {copiedKey === tpl.key ? <Check className="w-3 h-3 text-emerald-600" /> : <Copy className="w-3 h-3" />}
                      {copiedKey === tpl.key ? 'Copied' : 'Copy JSON'}
                    </button>
                  </div>
                  <pre className="flex-1 rounded-lg border border-slate-200 dark:border-slate-800 bg-slate-50 dark:bg-slate-950 p-3 text-[11px] font-mono overflow-x-auto max-h-56 text-slate-700 dark:text-slate-300">
                    {jsonStr}
                  </pre>
                </div>
              );
            })}
          </div>
        )}

        {/* Real-Time Sensor Sync Root (infraguard_data/) & SQLite Database Organizer */}
        <div className="rounded-xl border border-slate-200 dark:border-slate-800 bg-white dark:bg-slate-900 p-5 space-y-4">
          <div className="flex flex-wrap items-center justify-between gap-3">
            <div className="flex items-center gap-2.5">
              <FolderTree className="w-5 h-5 text-sky-600" />
              <div>
                <h3 className="text-base font-display font-semibold text-slate-900 dark:text-slate-100">
                  Real-Time Sensor Sync Root (<span className="font-mono">infraguard_data/</span>) &amp; Organized SQLite DB
                </h3>
                <p className="text-xs text-slate-500 dark:text-slate-400">
                  Every incoming telemetry batch, vehicle rule shift, alert escalation, and compliance report automatically syncs to structured folders
                </p>
              </div>
            </div>
            {onOrganizeAndSync && (
              <button
                type="button"
                disabled={organizingDb}
                onClick={async () => {
                  setOrganizingDb(true);
                  try {
                    await onOrganizeAndSync();
                  } finally {
                    setOrganizingDb(false);
                  }
                }}
                className="flex items-center gap-1.5 px-3.5 py-2 rounded-lg bg-sky-600 hover:bg-sky-700 text-white text-xs font-semibold cursor-pointer whitespace-nowrap disabled:opacity-50"
              >
                <RefreshCw className={`w-3.5 h-3.5 ${organizingDb ? 'animate-spin' : ''}`} />
                {organizingDb ? 'Compacting & Syncing...' : 'Compact DB & Resync Root'}
              </button>
            )}
          </div>

          {syncManifest ? (
            <>
              <div className="grid grid-cols-2 sm:grid-cols-3 lg:grid-cols-6 gap-2.5 text-xs">
                {[
                  { label: 'Telemetry Rows', value: syncManifest.db_summary.telemetry_rows },
                  { label: 'Alerts', value: syncManifest.db_summary.alerts_rows },
                  { label: 'Acknowledgments', value: syncManifest.db_summary.acknowledgments_rows },
                  { label: 'Notifications', value: syncManifest.db_summary.notifications_rows },
                  { label: 'Vehicle Rules', value: syncManifest.db_summary.routing_rules_rows },
                  { label: 'Sync Files', value: syncManifest.files.length },
                ].map((stat) => (
                  <div
                    key={stat.label}
                    className="rounded-lg border border-slate-200 dark:border-slate-800 bg-slate-50 dark:bg-slate-950/60 px-3 py-2"
                  >
                    <div className="text-[11px] text-slate-500 dark:text-slate-400">{stat.label}</div>
                    <div className="font-mono font-semibold text-sm text-slate-900 dark:text-slate-100 tabular-nums">
                      {stat.value}
                    </div>
                  </div>
                ))}
              </div>

              <div className="grid grid-cols-1 lg:grid-cols-12 gap-4">
                <div className="lg:col-span-5 rounded-lg border border-slate-200 dark:border-slate-800 bg-slate-50 dark:bg-slate-950 p-3 max-h-64 overflow-y-auto space-y-1">
                  <div className="flex items-center justify-between text-[11px] font-mono text-slate-500 dark:text-slate-400 pb-1.5 border-b border-slate-200 dark:border-slate-800">
                    <span className="flex items-center gap-1">
                      <Database className="w-3 h-3" />
                      {syncManifest.root_folder}/
                    </span>
                    <span>{new Date(syncManifest.last_synced_at).toLocaleTimeString()}</span>
                  </div>
                  {syncManifest.files.map((f) => {
                    const active = selectedSyncFile === f.relative_path;
                    return (
                      <button
                        key={f.relative_path}
                        type="button"
                        onClick={() => handleOpenSyncFile(f.relative_path)}
                        className={`w-full flex items-center justify-between gap-2 px-2 py-1.5 rounded text-left text-[11px] font-mono cursor-pointer ${
                          active
                            ? 'bg-sky-600 text-white'
                            : 'text-slate-700 dark:text-slate-300 hover:bg-slate-200/70 dark:hover:bg-slate-800'
                        }`}
                      >
                        <span className="flex items-center gap-1.5 truncate">
                          <FileCode2 className="w-3.5 h-3.5 shrink-0" />
                          <span className="truncate">{f.relative_path}</span>
                        </span>
                        <span className="shrink-0 opacity-75">{Math.max(1, Math.round(f.size_bytes / 1024))} KB</span>
                      </button>
                    );
                  })}
                </div>

                <div className="lg:col-span-7 rounded-lg border border-slate-200 dark:border-slate-800 bg-slate-950 text-slate-100 p-3 flex flex-col">
                  <div className="flex items-center justify-between text-[11px] font-mono text-slate-400 pb-1.5 border-b border-slate-800">
                    <span>{selectedSyncFile ? `infraguard_data/${selectedSyncFile}` : 'Select a synced file to inspect live state'}</span>
                    {selectedSyncFile && (
                      <button
                        type="button"
                        onClick={() => handleOpenSyncFile(selectedSyncFile)}
                        className="text-sky-400 hover:underline cursor-pointer"
                      >
                        Refresh
                      </button>
                    )}
                  </div>
                  <pre className="mt-2 text-[11px] font-mono text-emerald-300 overflow-auto max-h-52 whitespace-pre-wrap">
                    {loadingSyncFile
                      ? 'Loading synced file...'
                      : syncFileContent || 'Click any JSON or NDJSON file on the left to inspect its real-time contents.'}
                  </pre>
                </div>
              </div>
            </>
          ) : (
            <div className="text-xs text-slate-500 dark:text-slate-400">
              Sync manifest initializes automatically as sensor data arrives.
            </div>
          )}
        </div>

        {/* Notification Routing & Delivery Audit Log */}
        <div className="rounded-xl border border-slate-200 dark:border-slate-800 bg-white dark:bg-slate-900 overflow-hidden">
          <div className="px-5 py-3.5 border-b border-slate-200 dark:border-slate-800 flex items-center justify-between">
            <h3 className="text-sm font-display font-semibold text-slate-900 dark:text-slate-100">
              Notification Routing & Delivery Ledger
            </h3>
            <span className="text-xs font-mono text-slate-500 dark:text-slate-400">
              {notificationLogs.length} dispatch entries
            </span>
          </div>
          <div className="overflow-x-auto">
            <table className="w-full text-left text-xs">
              <thead className="bg-slate-50 dark:bg-slate-950/50 border-b border-slate-200 dark:border-slate-800 text-slate-500 dark:text-slate-400">
                <tr>
                  <th className="py-2.5 px-4 font-medium">Profile</th>
                  <th className="py-2.5 px-4 font-medium">Channel</th>
                  <th className="py-2.5 px-4 font-medium">Recipient</th>
                  <th className="py-2.5 px-4 font-medium">Status</th>
                  <th className="py-2.5 px-4 font-medium text-right">Attempts</th>
                  <th className="py-2.5 px-4 font-medium">Timestamp</th>
                  <th className="py-2.5 px-4 font-medium">Payload Preview</th>
                </tr>
              </thead>
              <tbody className="divide-y divide-slate-100 dark:divide-slate-800">
                {notificationLogs.map((log) => (
                  <tr key={log.delivery_id}>
                    <td className="py-2.5 px-4 font-mono text-slate-700 dark:text-slate-300">{log.profile_mode}</td>
                    <td className="py-2.5 px-4 font-mono text-slate-800 dark:text-slate-200">{log.channel}</td>
                    <td className="py-2.5 px-4 font-mono text-slate-600 dark:text-slate-400">{log.recipient}</td>
                    <td className="py-2.5 px-4 font-mono">
                      <span
                        className={
                          log.status === 'SENT'
                            ? 'text-emerald-600 dark:text-emerald-400 font-semibold'
                            : log.status === 'FAILED'
                            ? 'text-rose-600 dark:text-rose-400 font-semibold'
                            : log.status === 'QUEUED'
                            ? 'text-amber-600 dark:text-amber-400 font-semibold'
                            : 'text-slate-500 dark:text-slate-400'
                        }
                      >
                        {log.status}
                      </span>
                    </td>
                    <td className="py-2.5 px-4 font-mono tabular-nums text-right">{log.attempts}</td>
                    <td className="py-2.5 px-4 font-mono text-slate-500 dark:text-slate-400">
                      {new Date(log.last_attempt_at).toLocaleTimeString()}
                    </td>
                    <td className="py-2.5 px-4 text-slate-600 dark:text-slate-400 max-w-xs truncate">
                      {log.payload_preview}
                    </td>
                  </tr>
                ))}
              </tbody>
            </table>
          </div>
        </div>
      </div>
    );
  }

  // hardware tab
  const webhookEndpoint = `${window.location.origin}/api/ingest/nodered`;

  return (
    <div className="space-y-6">
      <ConnectionHealthMatrix
        settings={settings}
        mqttBrokerUrl={brokerUrl}
        mqttTopic={mqttTopic}
        onOrganizeAndSync={onOrganizeAndSync}
      />

      {meshError && !mesh && (
        <div className="rounded-xl border border-rose-200 dark:border-rose-900/30 bg-rose-50 dark:bg-rose-900/10 p-4">
          <p className="text-xs text-rose-700 dark:text-rose-300 font-mono">{meshError}</p>
        </div>
      )}

      {mesh && (
        <div className="rounded-xl border border-slate-200 dark:border-slate-800 bg-white dark:bg-slate-900 p-5 space-y-4">
          <div className="flex flex-wrap items-center justify-between gap-3">
            <div className="flex items-center gap-2">
              <FolderTree className="w-5 h-5 text-sky-600" />
              <div>
                <h3 className="text-base font-display font-semibold text-slate-900 dark:text-slate-100">
                  Multi-Node Mesh Topology &amp; Failover
                </h3>
                <p className="text-xs text-slate-500 dark:text-slate-400">
                  5-node bridge mesh · 2 s beacons · 6 s cutoff · epoch-guard elections
                </p>
              </div>
            </div>
            <div className="flex gap-2">
              <button
                type="button"
                disabled={meshLoading}
                onClick={handleSimulateCutoff}
                className="px-3 py-1.5 rounded border border-slate-300 dark:border-slate-700 text-xs font-medium text-slate-700 dark:text-slate-200 hover:bg-slate-100 dark:hover:bg-slate-800 cursor-pointer disabled:opacity-50"
              >
                {meshLoading ? '…' : 'Simulate Master Cutoff'}
              </button>
            </div>
          </div>

          <div className="grid grid-cols-2 sm:grid-cols-3 lg:grid-cols-4 gap-2 text-xs">
            <div className="rounded-lg border border-slate-200 dark:border-slate-800 bg-slate-50 dark:bg-slate-950/60 p-2">
              <div className="text-[10px] text-slate-500 dark:text-slate-400">Current epoch</div>
              <div className="font-mono font-semibold text-sm text-slate-900 dark:text-slate-100">
                {mesh.current_epoch}
              </div>
            </div>
            <div className="rounded-lg border border-slate-200 dark:border-slate-800 bg-slate-50 dark:bg-slate-950/60 p-2">
              <div className="text-[10px] text-slate-500 dark:text-slate-400">Master</div>
              <div className="font-mono font-semibold text-sm text-slate-900 dark:text-slate-100 truncate">
                {mesh.master_id}
              </div>
            </div>
            <div className="rounded-lg border border-slate-200 dark:border-slate-800 bg-slate-50 dark:bg-slate-950/60 p-2">
              <div className="text-[10px] text-slate-500 dark:text-slate-400">Active substitute</div>
              <div className={`font-mono font-semibold text-sm truncate ${
                mesh.active_substitute ? 'text-amber-800 dark:text-amber-400' : 'text-slate-500 dark:text-slate-400'
              }`}>
                {mesh.active_substitute || '—'}
              </div>
            </div>
            <div className="rounded-lg border border-slate-200 dark:border-slate-800 bg-slate-50 dark:bg-slate-950/60 p-2">
              <div className="text-[10px] text-slate-500 dark:text-slate-400">Override queue</div>
              <div className="font-mono font-semibold text-sm text-slate-900 dark:text-slate-100">
                {mesh.queue_depth}
              </div>
            </div>
          </div>

          {mesh.active_substitute && (
            <div className="rounded-lg border border-amber-200 dark:border-amber-900/30 bg-amber-50 dark:bg-amber-900/10 p-3 flex items-center gap-3">
              <span className="text-amber-800 dark:text-amber-300 font-semibold text-xs">▲ SUBSTITUTE PROMOTED</span>
              <span className="text-xs text-amber-700 dark:text-amber-400">
                {mesh.active_substitute} elected as SUBSTITUTE_MASTER — priority queue rerouted, master demoted to SLAVE_SENSOR.
              </span>
            </div>
          )}

          <div className="overflow-x-auto">
            <table className="w-full text-left text-xs border-collapse">
              <thead className="bg-slate-50 dark:bg-slate-950/50 border-b border-slate-200 dark:border-slate-800">
                <tr>
                  <th className="py-2 px-3 font-medium text-slate-500 dark:text-slate-400">Node</th>
                  <th className="py-2 px-3 font-medium text-slate-500 dark:text-slate-400">Zone</th>
                  <th className="py-2 px-3 font-medium text-slate-500 dark:text-slate-400">Role</th>
                  <th className="py-2 px-3 font-medium text-slate-500 dark:text-slate-400">Beacon age (s)</th>
                  <th className="py-2 px-3 font-medium text-slate-500 dark:text-slate-400">Battery</th>
                  <th className="py-2 px-3 font-medium text-slate-500 dark:text-slate-400">RSSI</th>
                  <th className="py-2 px-3 font-medium text-right text-slate-500 dark:text-slate-400">Epoch</th>
                </tr>
              </thead>
              <tbody className="divide-y divide-slate-100 dark:divide-slate-800">
                {mesh.nodes.map((n) => {
                  const promoted = n.role === 'SUBSTITUTE_MASTER';
                  const master = n.role === 'MASTER_GATEWAY';
                  const rowClass = promoted
                    ? 'bg-amber-50 dark:bg-amber-900/20 border-amber-200 dark:border-amber-900/30'
                    : master
                    ? 'bg-sky-50 dark:bg-sky-900/20 border-sky-200 dark:border-sky-900/30'
                    : 'bg-transparent';
                  return (
                    <tr
                      key={n.node_id}
                      className={`${rowClass} border-b border-slate-100 dark:border-slate-800 last:border-0`}
                    >
                      <td className="py-2 px-3 font-mono font-semibold text-slate-900 dark:text-slate-100">
                        {n.node_id}
                      </td>
                      <td className="py-2 px-3 text-slate-600 dark:text-slate-400 truncate">
                        {n.zone_id}
                      </td>
                      <td className="py-2 px-3">
                        <span className={`inline-flex items-center gap-1 px-2 py-0.5 rounded text-[10px] font-bold ${
                          promoted
                            ? 'bg-amber-100 text-amber-800 dark:bg-amber-900 dark:text-amber-300'
                            : master
                            ? 'bg-sky-100 text-sky-800 dark:bg-sky-900 dark:text-sky-300'
                            : 'bg-slate-100 text-slate-700 dark:bg-slate-800 dark:text-slate-300'
                        }`}>
                          {n.role}
                        </span>
                      </td>
                      <td className="py-2 px-3 font-mono text-slate-700 dark:text-slate-300">
                        {n.beacon_age_seconds === null ? '—' : n.beacon_age_seconds}
                      </td>
                      <td className="py-2 px-3 text-slate-700 dark:text-slate-300">{n.battery_pct}%</td>
                      <td className="py-2 px-3 font-mono text-slate-700 dark:text-slate-300">{n.rssi}</td>
                      <td className="py-2 px-3 font-mono text-right text-slate-500 dark:text-slate-400">
                        {n.epoch_id}
                      </td>
                    </tr>
                  );
                })}
              </tbody>
            </table>
          </div>

          <div className="text-[10px] text-slate-500 dark:text-slate-400">
            Counters: received {mesh.counters.received} · duplicates {mesh.counters.duplicates} · rejected {mesh.counters.rejected} · flushed {mesh.counters.flushed} · inbox {mesh.inbox_total} (queue {mesh.queue_depth})
          </div>
        </div>
      )}

      {/* ESP32 Web Serial Auto-Sync Adapter + Node-RED Endpoint */}
      <div className="grid grid-cols-1 lg:grid-cols-2 gap-6">
        {/* Web Serial USB ESP32 Auto-Sync Card */}
        <div className="min-w-0 rounded-xl border border-slate-200 dark:border-slate-800 bg-white dark:bg-slate-900 p-4 sm:p-5 space-y-4">
          <div className="flex flex-wrap items-center justify-between gap-2">
            <div className="flex items-center gap-2">
              <Usb className="w-5 h-5 text-sky-600" />
              <h2 className="text-base font-display font-semibold text-slate-900 dark:text-slate-100">
                Direct ESP32 USB Web Serial Auto-Sync
              </h2>
            </div>
            <span
              className={`text-xs font-mono font-semibold ${
                serialConnected ? 'text-emerald-600 dark:text-emerald-400' : 'text-slate-500 dark:text-slate-400'
              }`}
            >
              {serialConnected ? '● USB STREAMING' : '○ DISCONNECTED'}
            </span>
          </div>

          <p className="text-xs text-slate-600 dark:text-slate-400 leading-relaxed">
            Plug your ESP32 via USB and stream real <span className="font-mono">115200 baud</span> packets directly from
            Chrome/Edge. Every parsed frame automatically pushes to SQLite (<span className="font-mono">HARDWARE_MQTT</span>),
            evaluating thresholds and updating your 3D Digital Twin and Node-RED gauges.
          </p>

          <div className="flex flex-wrap items-center justify-between gap-3">
            <div className="flex items-center gap-2">
              {!serialConnected ? (
                <button
                  type="button"
                  disabled={!webSerialSupported}
                  onClick={handleConnectWebSerial}
                  className="flex items-center gap-1.5 px-4 py-2 rounded-lg bg-sky-600 hover:bg-sky-700 text-white text-xs font-semibold cursor-pointer disabled:opacity-50"
                >
                  <Usb className="w-3.5 h-3.5" />
                  Connect ESP32 USB Serial
                </button>
              ) : (
                <button
                  type="button"
                  onClick={handleDisconnectWebSerial}
                  className="px-4 py-2 rounded-lg border border-rose-300 dark:border-rose-900 text-xs font-semibold text-rose-600 dark:text-rose-400 cursor-pointer"
                >
                  Disconnect Serial
                </button>
              )}
            </div>

            <label className="flex items-center gap-2 text-xs text-slate-700 dark:text-slate-300 cursor-pointer">
              <input
                type="checkbox"
                checked={serialAutoSync}
                onChange={(e) => setSerialState({ serialAutoSync: e.target.checked })}
                className="w-4 h-4 accent-sky-600"
              />
              Auto-sync serial packets to SQLite
            </label>
          </div>

          {!webSerialSupported && (
            <div className="text-xs text-amber-600 dark:text-amber-400">
              Web Serial API requires Chromium/Edge over HTTPS/localhost. Use the Node-RED HTTP webhook or MQTT bridge alongside it.
            </div>
          )}

          {serialError && <div className="text-xs text-rose-600 dark:text-rose-400 font-mono">{serialError}</div>}

          <div className="rounded-lg border border-slate-200 dark:border-slate-800 bg-slate-950 text-emerald-300 p-3.5 font-mono text-[11px] space-y-1 max-h-44 overflow-y-auto">
            <div className="text-slate-400">Live Serial Monitor Buffer ({serialLogs.length} lines)</div>
            {serialLogs.length === 0 ? (
              <div className="text-slate-500">
                Awaiting ESP32 output (e.g. TEMP:27.9,HUM:77.6,RAIN:1023,AX:0.00,AY:0.00,AZ:0.00)...
              </div>
            ) : (
              serialLogs.map((l, idx) => <div key={idx}>{l}</div>)
            )}
          </div>
        </div>

        {/* Node-RED Webhook & Manual Hardware Packet Injector */}
        <div className="min-w-0 rounded-xl border border-slate-200 dark:border-slate-800 bg-white dark:bg-slate-900 p-4 sm:p-5 space-y-4">
          <div className="flex flex-wrap items-center justify-between gap-2">
            <div className="flex items-center gap-2 min-w-0">
              <Cpu className="w-5 h-5 text-sky-600 shrink-0" />
              <h2 className="text-base font-display font-semibold text-slate-900 dark:text-slate-100">
                Node-RED HTTP Sync & Test Injector
              </h2>
            </div>
            <span className="text-xs font-mono text-slate-500 dark:text-slate-400">Topic: infraguard/sensors</span>
          </div>

          <div>
            <div className="text-[11px] font-medium text-slate-600 dark:text-slate-400 mb-1">
              Node-RED HTTP Sync Endpoint (POST)
            </div>
            <div className="flex flex-wrap sm:flex-nowrap items-center gap-2">
              <input
                type="text"
                readOnly
                value={webhookEndpoint}
                className="min-w-0 w-full sm:flex-1 rounded-lg border border-slate-300 dark:border-slate-700 bg-slate-50 dark:bg-slate-950 px-3 py-2 text-xs font-mono text-slate-800 dark:text-slate-200"
              />
              <button
                type="button"
                onClick={() => copyText('webhook', webhookEndpoint)}
                className="px-3 min-h-[38px] rounded-lg border border-slate-300 dark:border-slate-700 text-xs font-medium text-slate-700 dark:text-slate-200 hover:bg-slate-100 dark:hover:bg-slate-800 cursor-pointer shrink-0"
              >
                {copiedKey === 'webhook' ? 'Copied' : 'Copy'}
              </button>
            </div>
          </div>

          <div className="pt-2 border-t border-slate-100 dark:border-slate-800 space-y-2.5">
            <label className="block text-xs font-semibold text-slate-800 dark:text-slate-200">
              Send Live ESP32 Telemetry String (HARDWARE_MQTT)
            </label>
            <input
              type="text"
              value={rawLine}
              onChange={(e) => setRawLine(e.target.value)}
              className="w-full rounded-lg border border-slate-300 dark:border-slate-700 bg-slate-50 dark:bg-slate-950 px-3 py-2 text-xs font-mono text-slate-900 dark:text-slate-100"
            />
            <div className="flex flex-wrap items-center gap-2">
              <button
                type="button"
                disabled={ingesting}
                onClick={handleInject}
                className="flex items-center gap-1.5 px-4 py-2 rounded-lg bg-sky-600 hover:bg-sky-700 text-white text-xs font-semibold cursor-pointer disabled:opacity-50"
              >
                <Send className="w-3.5 h-3.5" />
                {ingesting ? 'Ingesting...' : 'Ingest Hardware Packet'}
              </button>
              <button
                type="button"
                onClick={() => setRawLine('TEMP:27.9,HUM:94.8,RAIN:140,AX:3.65,AY:0.42,AZ:4.90')}
                className="px-3 py-2 rounded-lg border border-slate-300 dark:border-slate-700 text-xs text-slate-700 dark:text-slate-300 hover:bg-slate-100 dark:hover:bg-slate-800 cursor-pointer"
              >
                Load Heavy Storm + Axle Spike Packet
              </button>
            </div>
            {ingestFeedback && (
              <p
                className={`text-xs ${
                  ingestFeedback.ok ? 'text-emerald-600 dark:text-emerald-400' : 'text-rose-600 dark:text-rose-400'
                }`}
              >
                {ingestFeedback.text}
              </p>
            )}
          </div>
        </div>
      </div>

      {/* MQTT Broker Connection Panel */}
      <div className="rounded-xl border border-slate-200 dark:border-slate-800 bg-white dark:bg-slate-900 p-5 space-y-4">
        <div className="flex items-center justify-between">
          <div className="flex items-center gap-2">
            <Radio className="w-5 h-5 text-emerald-600" />
            <h2 className="text-base font-display font-semibold text-slate-900 dark:text-slate-100">
              Direct MQTT Broker Bridge
            </h2>
          </div>
          <span
            className={`text-xs font-mono font-semibold ${
              mqttStatus.connected ? 'text-emerald-600 dark:text-emerald-400' : 'text-slate-500 dark:text-slate-400'
            }`}
          >
            {mqttStatus.connected ? '● CONNECTED' : '○ STANDBY'}
          </span>
        </div>

        <div className="grid grid-cols-1 sm:grid-cols-3 gap-3 items-end">
          <div>
            <label className="block text-[11px] font-medium text-slate-600 dark:text-slate-400 mb-1">
              MQTT Broker URL
            </label>
            <input
              type="text"
              value={brokerUrl}
              onChange={(e) => setBrokerUrl(e.target.value)}
              placeholder="mqtt://broker.hivemq.com:1883"
              className="w-full rounded-lg border border-slate-300 dark:border-slate-700 bg-slate-50 dark:bg-slate-950 px-3 py-2 text-xs font-mono text-slate-900 dark:text-slate-100"
            />
          </div>
          <div>
            <label className="block text-[11px] font-medium text-slate-600 dark:text-slate-400 mb-1">
              MQTT Topic
            </label>
            <input
              type="text"
              value={mqttTopic}
              onChange={(e) => setMqttTopic(e.target.value)}
              className="w-full rounded-lg border border-slate-300 dark:border-slate-700 bg-slate-50 dark:bg-slate-950 px-3 py-2 text-xs font-mono text-slate-900 dark:text-slate-100"
            />
          </div>
          <button
            type="button"
            onClick={() => onConnectMqtt(brokerUrl, mqttTopic)}
            className="flex items-center justify-center gap-1.5 px-4 py-2 rounded-lg border border-slate-300 dark:border-slate-700 hover:bg-slate-100 dark:hover:bg-slate-800 text-xs font-semibold text-slate-900 dark:text-slate-100 cursor-pointer"
          >
            <Wifi className="w-3.5 h-3.5" />
            Connect / Update MQTT Subscription
          </button>
        </div>

        {mqttStatus.last_error && (
          <div className="text-xs text-rose-600 dark:text-rose-400 font-mono">{mqttStatus.last_error}</div>
        )}
      </div>
    </div>
  );
};
