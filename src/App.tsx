import { DEFAULT_GMAIL_RECIPIENT } from './lib/settingsDefaults';
import {
  Activity,
  AlertTriangle,
  BarChart3,
  Box,
    Brain,
    Cpu,
  GitBranch,
  Home,
  Layers,
  LayoutDashboard,
  Menu,
  Moon,
  Network,
  Radio,
  Settings,
  Sun,
  Workflow,
  X,
} from 'lucide-react';
import React, { useCallback, useEffect, useRef, useState } from 'react';
import { AlertCenterView } from './components/AlertCenterView';
import { DataFlowAndHardwareView } from './components/DataFlowAndHardwareView';
import { EmergencyBanner } from './components/EmergencyBanner';
import { ErrorBoundary } from './components/ErrorBoundary';
import { LandingView } from './components/LandingView';
import { LiveMonitoringAndSensorsView } from './components/LiveMonitoringAndSensorsView';
import { MlModelsView } from './components/MlModelsView';
import { MeshNetworkView } from './components/MeshNetworkView';
import { OverviewAndTwinView } from './components/OverviewAndTwinView';
import { ScenariosAndComplianceView } from './components/ScenariosAndComplianceView';
import { EmailSessionUser, SettingsView } from './components/SettingsView';
import { usePreferencesStore } from './store/preferencesStore';
import { BUILT_IN_TIMED_SCENARIOS, useScenarioStore } from './store/scenarioStore';
import { useTwinStore } from './store/twinStore';
import {
  AcknowledgmentRecord,
  AlertKpis,
  AlertRecord,
  BridgeModel,
  ComplianceReportRecord,
  MeshFaultCause,
  MeshSnapshot,
  NavView,
  NotificationLogRecord,
  ReportFormat,
  RoutingSettings,
  ScenarioDefinition,
  SensorDefinition,
  Severity,
  SourceMode,
  SyncManifest,
  TelemetryReading,
  VehicleRoutingMode,
  VehicleRoutingState,
} from './types/infraguard';

const NAV_ITEMS: Array<{ id: NavView; label: string; icon: React.ComponentType<{ className?: string }> }> = [
  { id: 'overview', label: 'Overview', icon: LayoutDashboard },
  { id: 'landing', label: 'Landing', icon: Home },
  { id: 'digital-twin', label: 'Digital Twin', icon: Box },
  { id: 'live-monitoring', label: 'Live Monitoring', icon: Activity },
  { id: 'sensors', label: 'Sensors', icon: Radio },
  { id: 'analytics', label: 'Analytics', icon: BarChart3 },
  { id: 'scenarios', label: 'Scenarios', icon: Workflow },
  { id: 'bridge-models', label: 'Bridge Models', icon: Layers },
  { id: 'ml-models', label: 'ML Models', icon: Brain },
  { id: 'alerts', label: 'Alerts', icon: AlertTriangle },
  { id: 'mesh-network', label: 'Mesh Network', icon: Network },
  { id: 'data-flow', label: 'Data Flow', icon: GitBranch },
  { id: 'hardware', label: 'Hardware', icon: Cpu },
  { id: 'settings', label: 'Settings', icon: Settings },
];

const MOBILE_BAR_ITEMS: Array<{ id: NavView; label: string; icon: React.ComponentType<{ className?: string }> }> = [
  { id: 'overview', label: 'Overview', icon: LayoutDashboard },
  { id: 'digital-twin', label: '3D Twin', icon: Box },
  { id: 'live-monitoring', label: 'Live', icon: Activity },
  { id: 'alerts', label: 'Alerts', icon: AlertTriangle },
];

async function fetchWithTimeout(input: RequestInfo | URL, init?: RequestInit & { timeoutMs?: number }) {
  const timeoutMs = init?.timeoutMs ?? 12000;
  const controller = new AbortController();
  const timeoutId = window.setTimeout(() => controller.abort(), timeoutMs);
  try {
    return await fetch(input, { ...init, signal: controller.signal });
  } finally {
    window.clearTimeout(timeoutId);
  }
}

function mergeAlertsById(prev: AlertRecord[], incoming: AlertRecord[]): AlertRecord[] {
  if (!incoming || incoming.length === 0) return prev;
  const map = new Map<string, AlertRecord>();
  for (const item of incoming) map.set(item.alert_id, item);
  for (const item of prev) {
    if (!map.has(item.alert_id)) map.set(item.alert_id, item);
  }
  return Array.from(map.values())
    .sort((a, b) => Date.parse(b.created_at) - Date.parse(a.created_at))
    .slice(0, 120);
}

function triggerDownload(filename: string, content: string, mimeType: string) {
  const blob = new Blob([content], { type: mimeType });
  const url = URL.createObjectURL(blob);
  const a = document.createElement('a');
  a.href = url;
  a.download = filename;
  document.body.appendChild(a);
  a.click();
  a.remove();
  URL.revokeObjectURL(url);
}

export default function App() {
  const [darkMode, setDarkMode] = useState(true);
  const [activeView, setActiveView] = useState<NavView>('overview');
  const [mobileNavOpen, setMobileNavOpen] = useState(false);

  const [sourceMode, setSourceMode] = useState<SourceMode | 'ALL'>('ALL');
  const [playbackSpeed, setPlaybackSpeed] = useState<number>(1);
  const [selectedBridgeId, setSelectedBridgeId] = useState<string>('BRG-GODAVARI-01');
  const [selectedSensorId, setSelectedSensorId] = useState<string | null>('SEN-03');

  const [bridges, setBridges] = useState<BridgeModel[]>([]);
  const [sensors, setSensors] = useState<SensorDefinition[]>([]);
  const [scenarios, setScenarios] = useState<ScenarioDefinition[]>([]);
  const [readings, setReadings] = useState<TelemetryReading[]>([]);
  const [history, setHistory] = useState<TelemetryReading[]>([]);
  const [alerts, setAlerts] = useState<AlertRecord[]>([]);
  const [kpis, setKpis] = useState<AlertKpis>({
    total_alerts: 0,
    critical_count: 0,
    warning_count: 0,
    info_count: 0,
    unacknowledged_count: 0,
    acknowledged_count: 0,
    escalated_count: 0,
    acknowledged_pct: 0,
    avg_response_seconds: 0,
  });
  const [acknowledgments, setAcknowledgments] = useState<
    (AcknowledgmentRecord & {
      cause?: string;
      severity?: Severity;
      zone_id?: string;
      sensor_id?: string;
      source_mode?: SourceMode;
    })[]
  >([]);
  const [notificationLogs, setNotificationLogs] = useState<NotificationLogRecord[]>([]);
  const [complianceReports, setComplianceReports] = useState<ComplianceReportRecord[]>([]);
  const [settings, setSettings] = useState<RoutingSettings | null>(null);
  const [vehicleRouting, setVehicleRouting] = useState<VehicleRoutingState | null>(null);
  const [syncManifest, setSyncManifest] = useState<SyncManifest | null>(null);
  const [mqttStatus, setMqttStatus] = useState({
    connected: false,
    broker_url: '',
    topic: 'infraguard/sensors',
    last_message_at: null as string | null,
    last_error: null as string | null,
  });

  const [loading, setLoading] = useState(true);
  const [loadError, setLoadError] = useState<string | null>(null);
  const [isTriggering, setIsTriggering] = useState<string | null>(null);
  const [toast, setToast] = useState<string | null>(null);

  const [emailSessionUser, setEmailSessionUser] = useState<EmailSessionUser | null>(null);
  const [sharedSmtpReady, setSharedSmtpReady] = useState(false);
  const [sharedDemoSendEnabled, setSharedDemoSendEnabled] = useState(false);
  const [emailNotice, setEmailNotice] = useState<string | null>(null);
  const [settingsSubTab, setSettingsSubTab] = useState<'connections' | undefined>(undefined);
  const [settingsSubTabKey, setSettingsSubTabKey] = useState(0);
  const [meshSnapshot, setMeshSnapshot] = useState<MeshSnapshot | null>(null);
  const [meshBusy, setMeshBusy] = useState(false);

  useEffect(() => {
    document.documentElement.classList.toggle('dark', darkMode);
  }, [darkMode]);

  // Apply persisted rendering/simulation/interface workspace preferences once on load
  useEffect(() => {
    const prefs = usePreferencesStore.getState().preferences;
    useTwinStore.setState({
      cameraProjection: prefs.rendering.defaultProjection,
      shadowsEnabled: prefs.rendering.shadowsEnabled,
      highDetailVehicles: prefs.rendering.highDetailVehicles,
      showZones: prefs.rendering.showZonesByDefault,
      showLabels: prefs.rendering.showLabelsByDefault,
      showSensors: prefs.rendering.showSensorsByDefault,
      heatmapMode: prefs.rendering.defaultHeatmapMode,
      bridgeMaterialMode: prefs.rendering.defaultMaterialMode,
      lightIntensity: prefs.rendering.defaultLightIntensity,
      autoSyncEnvironment: prefs.simulation.autoSyncEnvironment,
      scenarioDrawerOpen: prefs.interfacePrefs.openScenarioDrawerOnTwin,
    });
  }, []);

  useEffect(() => {
    let cancelled = false;
    fetch('/api/auth/me', { credentials: 'include' })
      .then((res) => (res.ok ? res.json() : null))
      .then((data) => {
        if (!cancelled) setEmailSessionUser(data?.user ?? null);
      })
      .catch(() => {});
    fetch('/api/notifications/mailer-status')
      .then((res) => (res.ok ? res.json() : null))
      .then((data) => {
        if (!cancelled && data) {
          setSharedSmtpReady(data.transport === 'smtp');
          setSharedDemoSendEnabled(Boolean(data.demoSendEnabled));
        }
      })
      .catch(() => {});
    return () => {
      cancelled = true;
    };
  }, []);

  const toastTimerRef = useRef<number | null>(null);
  const registriesKeyRef = useRef({ bridges: '', sensors: '', scenarios: '' });
  const bootstrapInFlightRef = useRef<Promise<void> | null>(null);
  const bootstrapQueuedRef = useRef<boolean>(false);
  const fetchBootstrapRef = useRef<((opts?: { preserveStreamHistory?: boolean }) => Promise<void>) | null>(null);
  const selectedBridgeIdRef = useRef(selectedBridgeId);
  const sourceModeRef = useRef(sourceMode);
  const [pageHidden, setPageHidden] = useState<boolean>(
    typeof document !== 'undefined' ? document.visibilityState === 'hidden' : false
  );

  useEffect(() => {
    selectedBridgeIdRef.current = selectedBridgeId;
  }, [selectedBridgeId]);

  useEffect(() => {
    sourceModeRef.current = sourceMode;
  }, [sourceMode]);

  useEffect(() => {
    const onVisibilityChange = () => {
      setPageHidden(document.visibilityState === 'hidden');
    };
    document.addEventListener('visibilitychange', onVisibilityChange);
    return () => document.removeEventListener('visibilitychange', onVisibilityChange);
  }, []);

  const showToast = useCallback((msg: string) => {
    setToast(msg);
    if (toastTimerRef.current !== null) {
      window.clearTimeout(toastTimerRef.current);
    }
    toastTimerRef.current = window.setTimeout(() => {
      setToast(null);
      toastTimerRef.current = null;
    }, 4000);
  }, []);

  useEffect(() => {
    return () => {
      if (toastTimerRef.current !== null) {
        window.clearTimeout(toastTimerRef.current);
      }
    };
  }, []);

  const fetchBootstrap = useCallback(
    async (opts?: { preserveStreamHistory?: boolean }) => {
      if (bootstrapInFlightRef.current) {
        bootstrapQueuedRef.current = true;
        return bootstrapInFlightRef.current;
      }

      const reqBridge = selectedBridgeId;
      const reqSource = sourceMode;
      const run = (async () => {
        try {
          let res: Response | null = null;
          let lastErr: unknown = null;
          for (let attempt = 0; attempt < 2; attempt++) {
            try {
              const qs = new URLSearchParams({ source_mode: reqSource, bridge_id: reqBridge });
              const candidate = await fetchWithTimeout(`/api/bootstrap?${qs.toString()}`, { timeoutMs: 25000 });
              if (!candidate.ok) throw new Error(`HTTP ${candidate.status}`);
              res = candidate;
              break;
            } catch (err: any) {
              lastErr = err;
              if (err?.name === 'AbortError' || attempt === 1) break;
              await new Promise((r) => window.setTimeout(r, 1500));
            }
          }
          if (!res) throw lastErr || new Error('Failed to connect to InfraGuard backend');
          const data = await res.json();

          // Ignore stale responses if the operator switched bridge or source mid-flight
          if (reqBridge !== selectedBridgeIdRef.current || reqSource !== sourceModeRef.current) {
            return;
          }

          const bridgesJson = JSON.stringify(data.bridges);
          if (bridgesJson !== registriesKeyRef.current.bridges) {
            registriesKeyRef.current.bridges = bridgesJson;
            setBridges(data.bridges);
          }

          const sensorsJson = JSON.stringify(data.sensors);
          if (sensorsJson !== registriesKeyRef.current.sensors) {
            registriesKeyRef.current.sensors = sensorsJson;
            setSensors(data.sensors);
          }

          const scenariosJson = JSON.stringify(data.scenarios);
          if (scenariosJson !== registriesKeyRef.current.scenarios) {
            registriesKeyRef.current.scenarios = scenariosJson;
            setScenarios(data.scenarios);
          }

          if (opts?.preserveStreamHistory) {
            const serverHistory: TelemetryReading[] = data.history || [];
            const serverLatestMs = serverHistory.length > 0 ? Date.parse(serverHistory[0].timestamp) || 0 : 0;
            setHistory((prev) => {
              const newerLocal = prev.filter(
                (r) =>
                  r.bridge_id === reqBridge &&
                  (reqSource === 'ALL' || r.source_mode === reqSource) &&
                  (Date.parse(r.timestamp) || 0) > serverLatestMs
              );
              if (newerLocal.length === 0) return serverHistory;
              return [...newerLocal, ...serverHistory].slice(0, 320);
            });
            setReadings((prev) => {
              const prevLatestMs = prev.length > 0 ? Date.parse(prev[0].timestamp) || 0 : 0;
              const serverReads: TelemetryReading[] = data.readings || [];
              const serverReadMs = serverReads.length > 0 ? Date.parse(serverReads[0].timestamp) || 0 : 0;
              const sameBridge = prev.length > 0 && prev[0].bridge_id === reqBridge;
              if (sameBridge && prevLatestMs > serverReadMs) return prev;
              return serverReads;
            });
          } else {
            setReadings(data.readings);
            setHistory(data.history);
          }

          setAlerts(data.alerts);
          setKpis(data.kpis);
          setAcknowledgments(data.acknowledgments);
          setNotificationLogs(data.notification_logs);
          setComplianceReports(data.compliance_reports);
          setSettings(data.settings);
          setVehicleRouting(data.vehicle_routing || null);
          setSyncManifest(data.sync_manifest || null);
          setMqttStatus(data.mqtt_status);
          if (data.mesh) setMeshSnapshot(data.mesh);
          setLoadError(null);

          if (useScenarioStore.getState().status !== 'running') {
            useTwinStore.getState().syncFromLiveReadings(data.readings || []);
          }
        } catch (err: any) {
          if (err?.name !== 'AbortError') {
            setLoadError(err?.message || 'Failed to connect to InfraGuard backend');
          }
        } finally {
          setLoading(false);
          bootstrapInFlightRef.current = null;
          if (bootstrapQueuedRef.current) {
            bootstrapQueuedRef.current = false;
            window.setTimeout(() => {
              void fetchBootstrapRef.current?.();
            }, 0);
          }
        }
      })();

      bootstrapInFlightRef.current = run;
      return run;
    },
    [sourceMode, selectedBridgeId]
  );

  useEffect(() => {
    fetchBootstrapRef.current = fetchBootstrap;
    fetchBootstrap();
  }, [fetchBootstrap]);

  // Real-time incremental SSE delta patching (eliminates redundant full-bootstrap refetch storms)
  useEffect(() => {
    const es = new EventSource('/api/stream');
    let resetDebounceTimer: number | null = null;
    let kpiRefreshTimer: number | null = null;

    const parseJson = (ev: Event) => {
      try {
        return JSON.parse((ev as MessageEvent).data || '{}');
      } catch {
        return null;
      }
    };

    const alertMatchesActiveScope = (alert: AlertRecord | undefined | null) => {
      if (!alert) return false;
      const curBridge = selectedBridgeIdRef.current;
      const curSource = sourceModeRef.current;
      return (
        alert.bridge_id === curBridge &&
        (curSource === 'ALL' || alert.source_mode === curSource)
      );
    };

    const scheduleScopedKpisRefresh = () => {
      if (kpiRefreshTimer !== null) window.clearTimeout(kpiRefreshTimer);
      kpiRefreshTimer = window.setTimeout(async () => {
        kpiRefreshTimer = null;
        const reqBridge = selectedBridgeIdRef.current;
        const reqSource = sourceModeRef.current;
        try {
          const qs = new URLSearchParams({ bridge_id: reqBridge, source_mode: reqSource });
          const res = await fetch(`/api/alerts?${qs.toString()}`);
          if (!res.ok) return;
          const data = await res.json();
          if (reqBridge === selectedBridgeIdRef.current && reqSource === sourceModeRef.current && data?.kpis) {
            setKpis(data.kpis);
          }
        } catch {
          // ignore transient KPI refresh failure
        }
      }, 250);
    };

    const onTelemetryUpdate = (ev: Event) => {
      const payload = parseJson(ev);
      if (!payload) return;

      const curBridge = selectedBridgeIdRef.current;
      const curSource = sourceModeRef.current;
      const matchesScope =
        (!payload.bridge_id || payload.bridge_id === curBridge) &&
        (curSource === 'ALL' || !payload.source_mode || payload.source_mode === curSource);

      if (matchesScope && Array.isArray(payload.readings) && payload.readings.length > 0) {
        setReadings(payload.readings);
        setHistory((prev) => [...payload.readings, ...prev].slice(0, 320));
        if (useScenarioStore.getState().status !== 'running') {
          useTwinStore.getState().syncFromLiveReadings(payload.readings);
        }
      }
      if (Array.isArray(payload.alerts) && payload.alerts.length > 0) {
        const scopedAlerts = payload.alerts.filter((a: AlertRecord) => alertMatchesActiveScope(a));
        if (scopedAlerts.length > 0) {
          setAlerts((prev) => mergeAlertsById(prev, scopedAlerts));
          scheduleScopedKpisRefresh();
        }
      }
      if (payload.vehicle_routing && (!payload.bridge_id || payload.bridge_id === curBridge)) {
        setVehicleRouting(payload.vehicle_routing);
      }
      if (payload.sync_manifest) setSyncManifest(payload.sync_manifest);
    };

    const onAlertAcknowledged = (ev: Event) => {
      const payload = parseJson(ev);
      if (!payload) return;
      if (payload.alert && alertMatchesActiveScope(payload.alert)) {
        setAlerts((prev) => mergeAlertsById(prev, [payload.alert]));
        if (payload.ack) {
          setAcknowledgments((prev) => [
            {
              ...payload.ack,
              cause: payload.alert.cause,
              severity: payload.alert.severity,
              zone_id: payload.alert.zone_id,
              sensor_id: payload.alert.sensor_id,
              source_mode: payload.alert.source_mode,
            },
            ...prev.filter((a) => a.ack_id !== payload.ack.ack_id),
          ].slice(0, 120));
        }
        scheduleScopedKpisRefresh();
      }
      if (payload.sync_manifest) setSyncManifest(payload.sync_manifest);
    };

    const onAlertEscalated = (ev: Event) => {
      const payload = parseJson(ev);
      if (!payload) return;
      if (payload.alert && alertMatchesActiveScope(payload.alert)) {
        setAlerts((prev) => mergeAlertsById(prev, [payload.alert]));
        scheduleScopedKpisRefresh();
      }
      if (Array.isArray(payload.logs) && payload.logs.length > 0) {
        setNotificationLogs((prev) => {
          const seen = new Set(payload.logs.map((l: NotificationLogRecord) => l.delivery_id));
          return [...payload.logs, ...prev.filter((l) => !seen.has(l.delivery_id))].slice(0, 120);
        });
      }
      if (payload.vehicle_routing && (!payload.alert?.bridge_id || payload.alert.bridge_id === selectedBridgeIdRef.current)) {
        setVehicleRouting(payload.vehicle_routing);
      }
      if (payload.sync_manifest) setSyncManifest(payload.sync_manifest);
    };

    const onAlertsCleared = (ev: Event) => {
      const payload = parseJson(ev);
      if (!payload) return;
      setAlerts((prev) => prev.filter((a) => a.status !== 'ACKNOWLEDGED'));
      scheduleScopedKpisRefresh();
      if (payload.sync_manifest) setSyncManifest(payload.sync_manifest);
    };

    const onNotificationDispatched = (ev: Event) => {
      const payload = parseJson(ev);
      if (!payload || !Array.isArray(payload.logs)) return;
      setNotificationLogs((prev) => {
        const seen = new Set(payload.logs.map((l: NotificationLogRecord) => l.delivery_id));
        return [...payload.logs, ...prev.filter((l) => !seen.has(l.delivery_id))].slice(0, 120);
      });
    };

    const onVehicleRoutingUpdated = (ev: Event) => {
      const payload = parseJson(ev);
      if (!payload) return;
      if (payload.routing && (!payload.bridge_id || payload.bridge_id === selectedBridgeIdRef.current)) {
        setVehicleRouting(payload.routing);
      }
      if (payload.sync_manifest) setSyncManifest(payload.sync_manifest);
    };

    const onSyncRootUpdated = (ev: Event) => {
      const payload = parseJson(ev);
      if (payload?.manifest) setSyncManifest(payload.manifest);
    };

    const onMeshUpdate = (ev: Event) => {
      const payload = parseJson(ev);
      if (!payload) return;
      const snap = (payload.snapshot ?? payload) as MeshSnapshot;
      if (snap?.state && (!snap.bridge_id || snap.bridge_id === selectedBridgeIdRef.current)) {
        setMeshSnapshot(snap);
      }
    };

    const onDemoReset = () => {
      if (resetDebounceTimer !== null) window.clearTimeout(resetDebounceTimer);
      resetDebounceTimer = window.setTimeout(() => {
        fetchBootstrap();
      }, 250);
    };

    es.addEventListener('telemetry_update', onTelemetryUpdate);
    es.addEventListener('alert_acknowledged', onAlertAcknowledged);
    es.addEventListener('alert_escalated', onAlertEscalated);
    es.addEventListener('alerts_cleared', onAlertsCleared);
    es.addEventListener('notification_dispatched', onNotificationDispatched);
    es.addEventListener('vehicle_routing_updated', onVehicleRoutingUpdated);
    es.addEventListener('sync_root_updated', onSyncRootUpdated);
    es.addEventListener('mesh_update', onMeshUpdate);
    es.addEventListener('demo_reset', onDemoReset);

    return () => {
      if (resetDebounceTimer !== null) window.clearTimeout(resetDebounceTimer);
      if (kpiRefreshTimer !== null) window.clearTimeout(kpiRefreshTimer);
      es.close();
    };
  }, [fetchBootstrap]);

  // Global Timed Scenario Progression Ticker (persists across view navigation)
  const scenarioStatus = useScenarioStore((s) => s.status);
  const activeTimedScenario = useScenarioStore((s) => s.activeScenario);
  const playbackPaused = useTwinStore((s) => s.playbackPaused);
  const autoStreamWhenIdle = usePreferencesStore((s) => s.preferences.simulation.autoStreamWhenIdle);

  // True while real hardware data has arrived in the last 30 seconds
  const [hardwareLive, setHardwareLive] = useState(false);
  useEffect(() => {
    const es = new EventSource('/api/stream');
    let timer: number | undefined;
    es.addEventListener('telemetry_update', (ev) => {
      try {
        if (JSON.parse((ev as MessageEvent).data).source_mode !== 'HARDWARE_MQTT') return;
      } catch {
        return;
      }
      setHardwareLive(true);
      window.clearTimeout(timer);
      timer = window.setTimeout(() => setHardwareLive(false), 30000);
    });
    return () => {
      window.clearTimeout(timer);
      es.close();
    };
  }, []);

  useEffect(() => {
    if (scenarioStatus !== 'running' || !activeTimedScenario || pageHidden) return;
    let accumEmitSec = 0;
    let ingestInFlight = false;

    const timer = window.setInterval(async () => {
      const scState = useScenarioStore.getState();
      const sc = scState.activeScenario;
      if (!sc || scState.status !== 'running' || useTwinStore.getState().playbackPaused || document.hidden) return;

      const stepSec = 1;
      scState.advanceElapsed(stepSec);
      const updatedElapsed = Math.min(sc.durationSec, scState.elapsedSec + stepSec);
      const progress = Math.max(0.08, Math.min(1, updatedElapsed / Math.max(1, sc.durationSec)));

      // Smoothly ramp 3D weather, river flood stage & traffic density along progress curve
      const twin = useTwinStore.getState();
      twin.applyScenarioEnvironment({
        weather: progress > 0.25 ? sc.weather : twin.weather,
        floodLevel: Math.round(18 + (sc.floodLevel - 18) * progress),
        trafficDensity: Number((0.45 + (sc.trafficDensity - 0.45) * progress).toFixed(2)),
      });

      accumEmitSec += stepSec;
      const emitEvery = Math.max(2, usePreferencesStore.getState().preferences.simulation.emitIntervalSec);

      if ((accumEmitSec >= emitEvery || progress >= 1) && !ingestInFlight) {
        accumEmitSec = 0;
        ingestInFlight = true;
        scState.markTickEmitted();
        const env = sc.readingsEnvelope;
        const jitter = () => (Math.random() - 0.5) * 0.08;
        const rainAdc = Math.round(1023 - (1023 - env.rainAdc) * progress);

        try {
          await fetchWithTimeout('/api/ingest', {
            method: 'POST',
            timeoutMs: 9000,
            headers: { 'Content-Type': 'application/json' },
            body: JSON.stringify({
              source_mode: 'SIMULATION',
              bridge_id: selectedBridgeId,
              scenario_id: sc.id,
              useAi: progress >= 0.95,
              readings: [
                { sensor_id: 'SEN-01', raw_value: Number((26 + (env.temp - 26) * progress + jitter()).toFixed(1)) },
                { sensor_id: 'SEN-02', raw_value: Number((65 + (env.hum - 65) * progress + jitter()).toFixed(1)) },
                { sensor_id: 'SEN-03', raw_value: env.rainAdc > 1023 || env.rainAdc < 0 ? env.rainAdc : rainAdc },
                { sensor_id: 'SEN-04', raw_value: Number((0.2 + (env.ax - 0.2) * progress + jitter()).toFixed(2)) },
                { sensor_id: 'SEN-05', raw_value: Number((0.15 + (env.ay - 0.15) * progress + jitter()).toFixed(2)) },
                { sensor_id: 'SEN-06', raw_value: Number((0.3 + (env.az - 0.3) * progress + jitter()).toFixed(2)) },
                { sensor_id: 'SEN-07', raw_value: Math.round(2900 + (env.tension - 2900) * progress) },
                { sensor_id: 'SEN-08', raw_value: Number((18 + (env.disp - 18) * progress).toFixed(1)) },
                { sensor_id: 'SEN-09', raw_value: Number((0.1 + (env.tilt - 0.1) * progress).toFixed(2)) },
              ],
            }),
          });
        } catch {
          // ignore transient timed tick failure
        } finally {
          ingestInFlight = false;
        }
      }
    }, 1000);

    return () => window.clearInterval(timer);
  }, [scenarioStatus, activeTimedScenario, selectedBridgeId, pageHidden]);

  // Continuous Speed-Scaled Auto-Stream when Hardware MQTT is Idle (pauses automatically when tab is hidden)
  useEffect(() => {
    if (
      loading ||
      pageHidden ||
      playbackPaused ||
      !autoStreamWhenIdle ||
      scenarioStatus === 'running' ||
      sourceMode === 'HARDWARE_MQTT' ||
      mqttStatus.connected ||
      hardwareLive ||
      sensors.length === 0
    ) {
      return;
    }

    const tickIntervalMs = Math.max(400, Math.round(2600 / Math.max(0.25, playbackSpeed)));
    const timer = window.setInterval(() => {
      const twin = useTwinStore.getState();
      if (twin.playbackPaused || document.hidden) return;
      const nowIso = new Date().toISOString();
      const targetStream: SourceMode = sourceMode === 'DEMO' ? 'DEMO' : 'SIMULATION';

      const rainWetTarget =
        twin.weather === 'CYCLONE'
          ? 88
          : twin.weather === 'HEAVY_RAIN'
          ? 74
          : twin.weather === 'RAIN'
          ? 36
          : twin.floodWaterEnabled
          ? 24
          : 4;
      const trafficFactor = twin.hideVehicles ? 0.12 : twin.trafficDensity;
      const floodFactor = twin.floodWaterEnabled ? twin.floodLevel / 100 : 0.18;

      const targets: Record<string, { raw: number; cal: number }> = {
        'SEN-01': { raw: Number((27.5 + (Math.random() - 0.5) * 1.1).toFixed(1)), cal: 0 },
        'SEN-02': {
          raw: Number((62 + rainWetTarget * 0.33 + (Math.random() - 0.5) * 1.8).toFixed(1)),
          cal: 0,
        },
        'SEN-03': {
          raw: Math.max(40, Math.min(1023, Math.round(1023 - (rainWetTarget / 100) * 1023 + (Math.random() - 0.5) * 20))),
          cal: Number(Math.max(0, Math.min(100, rainWetTarget + (Math.random() - 0.5) * 3)).toFixed(1)),
        },
        'SEN-04': {
          raw: Number((0.18 + trafficFactor * 0.95 + (Math.random() - 0.5) * 0.22).toFixed(2)),
          cal: 0,
        },
        'SEN-05': {
          raw: Number(
            (0.14 + (twin.weather === 'CYCLONE' ? 1.4 : twin.weather === 'HEAVY_RAIN' ? 0.65 : 0.2) + (Math.random() - 0.5) * 0.18).toFixed(2)
          ),
          cal: 0,
        },
        'SEN-06': {
          raw: Number((0.26 + trafficFactor * 1.25 + (Math.random() - 0.5) * 0.3).toFixed(2)),
          cal: 0,
        },
        'SEN-07': {
          raw: Math.round(2550 + trafficFactor * 1480 + (Math.random() - 0.5) * 95),
          cal: 0,
        },
        'SEN-08': {
          raw: Number((15.5 + trafficFactor * 9.5 + (Math.random() - 0.5) * 1.2).toFixed(1)),
          cal: 0,
        },
        'SEN-09': {
          raw: Number((0.11 + floodFactor * 0.45 + (Math.random() - 0.5) * 0.05).toFixed(2)),
          cal: 0,
        },
      };

      const syntheticBatch: TelemetryReading[] = sensors.map((def, idx) => {
        const pair = targets[def.sensor_id] || { raw: def.nominal_min, cal: def.nominal_min };
        const cal = def.sensor_id === 'SEN-03' ? pair.cal : pair.raw;
        const absCal = Math.abs(cal);
        const status: TelemetryReading['status'] =
          absCal >= def.crit_threshold ? 'CRITICAL' : absCal >= def.warn_threshold ? 'WARNING' : 'NORMAL';
        const health =
          status === 'CRITICAL'
            ? 56
            : status === 'WARNING'
            ? 78
            : Math.max(88, Math.min(99, Math.round(97 - (absCal / Math.max(1, def.crit_threshold)) * 12)));

        return {
          id: Date.now() + idx,
          timestamp: nowIso,
          source_mode: targetStream,
          bridge_id: selectedBridgeId,
          zone_id: def.zone_id,
          sensor_id: def.sensor_id,
          metric_name: def.metric_name,
          raw_value: pair.raw,
          calibrated_value: cal,
          unit: def.unit,
          health_score: health,
          status,
        };
      });

      setReadings(syntheticBatch);
      setHistory((prev) => [...syntheticBatch, ...prev].slice(0, 320));
    }, tickIntervalMs);

    return () => window.clearInterval(timer);
  }, [loading, pageHidden, playbackPaused, autoStreamWhenIdle, scenarioStatus, sourceMode, mqttStatus.connected, hardwareLive, playbackSpeed, sensors, selectedBridgeId]);

  const getAuthHeaders = (): Record<string, string> => ({ 'Content-Type': 'application/json' });

  const configuredRecipient =
      settings?.gmail_recipients.find((r) => r.trim().length > 0 && !r.includes('@infraguard.local'))?.trim() ||
      DEFAULT_GMAIL_RECIPIENT;

  const openEmailSignIn = useCallback(async (notice?: string) => {
    if (notice) setEmailNotice(notice);
    setSettingsSubTab('connections');
    setSettingsSubTabKey((k) => k + 1);
    setActiveView('settings');
  }, []);

  const handleRefreshMesh = useCallback(async () => {
    try {
      const qs = new URLSearchParams({ bridge_id: selectedBridgeId });
      const res = await fetch(`/api/mesh/state?${qs.toString()}`);
      if (!res.ok) return;
      const data = await res.json();
      const snap = data?.snapshot ?? data;
      if (snap?.state) setMeshSnapshot(snap);
    } catch {
      // ignore transient mesh refresh error
    }
  }, [selectedBridgeId]);

  useEffect(() => {
    void handleRefreshMesh();
    const timer = window.setInterval(() => {
      void handleRefreshMesh();
    }, 3000);
    return () => window.clearInterval(timer);
  }, [handleRefreshMesh]);

  const handleMeshSetBaseStation = async (online: boolean, cause: MeshFaultCause = 'BASE_POWER_LOSS') => {
    setMeshBusy(true);
    try {
      const res = await fetch('/api/mesh/base-station', {
        method: 'POST',
        headers: { 'Content-Type': 'application/json' },
        credentials: 'include',
        body: JSON.stringify({
          bridge_id: selectedBridgeId,
          online,
          cause: online ? undefined : cause,
          emit_probe: !online,
        }),
      });
      const data = await res.json().catch(() => ({}));
      if (!res.ok) {
        showToast(data?.error || 'Failed to update land base station state.');
        return;
      }
      const snap = data?.snapshot ?? data;
      if (snap?.state) setMeshSnapshot(snap);
      if (data?.sync_manifest) setSyncManifest(data.sync_manifest);
      showToast(
        online
          ? 'Land base station reconnected — flushing buffered packets to GW-BASE-01.'
          : `Base station offline — ${snap?.state?.active_master_id || 'substitute master'} assumed mesh leadership.`
      );
    } catch (err: any) {
      showToast(err?.message || 'Unable to update base station state.');
    } finally {
      setMeshBusy(false);
    }
  };

  const handleMeshSetSubMaster = async (nodeId: string | null) => {
    setMeshBusy(true);
    try {
      const res = await fetch('/api/mesh/sub-master', {
        method: 'POST',
        headers: { 'Content-Type': 'application/json' },
        credentials: 'include',
        body: JSON.stringify({ bridge_id: selectedBridgeId, node_id: nodeId }),
      });
      const data = await res.json().catch(() => ({}));
      if (!res.ok) {
        showToast(data?.error || 'Failed to update substitute master selection.');
        return;
      }
      const snap = data?.snapshot ?? data;
      if (snap?.state) setMeshSnapshot(snap);
      if (data?.sync_manifest) setSyncManifest(data.sync_manifest);
      showToast(
        nodeId
          ? `Manual substitute master locked to ${nodeId}.`
          : 'Restored automatic signal/battery substitute master election.'
      );
    } catch (err: any) {
      showToast(err?.message || 'Unable to update substitute master.');
    } finally {
      setMeshBusy(false);
    }
  };

  const handleMeshSetWeatherAuto = async (enabled: boolean) => {
    setMeshBusy(true);
    try {
      const res = await fetch('/api/mesh/weather-auto', {
        method: 'POST',
        headers: { 'Content-Type': 'application/json' },
        credentials: 'include',
        body: JSON.stringify({ bridge_id: selectedBridgeId, enabled }),
      });
      const data = await res.json().catch(() => ({}));
      if (!res.ok) {
        showToast(data?.error || 'Failed to update weather auto-failover setting.');
        return;
      }
      const snap = data?.snapshot ?? data;
      if (snap?.state) setMeshSnapshot(snap);
      showToast(enabled ? 'Weather auto-failover enabled.' : 'Weather auto-failover disabled.');
    } catch (err: any) {
      showToast(err?.message || 'Unable to update weather auto-failover.');
    } finally {
      setMeshBusy(false);
    }
  };

  const handleMeshSendTestPacket = async (nodeId?: string) => {
    setMeshBusy(true);
    try {
      const res = await fetch('/api/mesh/packet/test', {
        method: 'POST',
        headers: { 'Content-Type': 'application/json' },
        credentials: 'include',
        body: JSON.stringify({ bridge_id: selectedBridgeId, node_id: nodeId }),
      });
      const data = await res.json().catch(() => ({}));
      if (!res.ok) {
        showToast(data?.error || 'Failed to transmit LoRaWAN test packet.');
        return;
      }
      const snap = data?.snapshot ?? data;
      if (snap?.state) setMeshSnapshot(snap);
      const pkt = data?.packet;
      showToast(
        pkt
          ? `LoRaWAN packet ${pkt.packet_id} from ${pkt.origin_node_id} (${pkt.delivery_status}).`
          : 'LoRaWAN test packet transmitted.'
      );
    } catch (err: any) {
      showToast(err?.message || 'Unable to send LoRaWAN test packet.');
    } finally {
      setMeshBusy(false);
    }
  };

  const handleTriggerScenario = async (scenarioId: string, overrideSource?: SourceMode) => {
    setIsTriggering(scenarioId);
    try {
      const matched = BUILT_IN_TIMED_SCENARIOS.find((s) => s.id === scenarioId);
      if (matched) {
        useTwinStore.getState().applyScenarioEnvironment({
          weather: matched.weather,
          floodLevel: matched.floodLevel,
          trafficDensity: matched.trafficDensity,
        });
      }
      const res = await fetch('/api/scenarios/trigger', {
        method: 'POST',
        headers: getAuthHeaders(),
        body: JSON.stringify({
          scenario_id: scenarioId,
          bridge_id: selectedBridgeId,
          source_mode: overrideSource || (sourceMode === 'ALL' ? 'SIMULATION' : sourceMode),
        }),
      });
      const data = await res.json().catch(() => ({}));
      if (!res.ok) {
        showToast(data?.error || `Scenario ${scenarioId} failed (HTTP ${res.status})`);
        return {};
      }
      await fetchBootstrap();
      showToast(`Scenario ${scenarioId} completed.`);
      return data;
    } catch (err: any) {
      showToast(err?.message || 'Scenario request failed.');
      return {};
    } finally {
      setIsTriggering(null);
    }
  };

  const handleAcknowledge = async (payload: {
    alert_id: string;
    acknowledged_by: string;
    action_taken: string;
    notes: string;
  }) => {
    const res = await fetch('/api/alerts/acknowledge', {
      method: 'POST',
      headers: { 'Content-Type': 'application/json' },
      body: JSON.stringify({ ...payload, channel: 'UI' }),
    });
    if (!res.ok) {
      const err = await res.json().catch(() => ({}));
      showToast(err.error || 'Acknowledgment failed');
      return;
    }
    await fetchBootstrap({ preserveStreamHistory: true });
    showToast(`Alert ${payload.alert_id} acknowledged by ${payload.acknowledged_by}`);
  };

  const handleClearAcknowledged = async () => {
    const res = await fetch('/api/alerts/acknowledged', { method: 'DELETE' });
    if (!res.ok) {
      showToast('Failed to clear acknowledged alerts.');
      return;
    }
    await fetchBootstrap({ preserveStreamHistory: true });
    showToast('Cleared acknowledged alerts from active list.');
  };

  const handleRunSweep = async () => {
    const res = await fetch('/api/automation/sweep', { method: 'POST' });
    if (!res.ok) {
      showToast('SLA escalation sweep failed.');
      return;
    }
    const data = await res.json();
    await fetchBootstrap({ preserveStreamHistory: true });
    showToast(`SLA check complete: ${data.escalatedCount} escalated, ${data.retriedCount} retried.`);
  };

  const handleExportCompliance = async (params: {
    source_mode: SourceMode | 'ALL';
    bridge_id?: string | 'ALL';
    zone_filter: string;
    format: ReportFormat;
    period_hours: number;
  }) => {
    const res = await fetch('/api/compliance/export', {
      method: 'POST',
      headers: { 'Content-Type': 'application/json' },
      body: JSON.stringify({
        ...params,
        bridge_id: params.bridge_id ?? selectedBridgeId,
      }),
    });
    const data = await res.json().catch(() => ({}));
    if (!res.ok) {
      showToast(data?.error || 'Compliance export failed.');
      return;
    }
    triggerDownload(data.filename, data.content, data.mimeType);
    await fetchBootstrap({ preserveStreamHistory: true });
    showToast(`Exported ${data.filename}`);
  };

  const handlePreviewCard = async (alertId: string) => {
    const res = await fetch('/api/notifications/preview-card', {
      method: 'POST',
      headers: { 'Content-Type': 'application/json' },
      body: JSON.stringify({ alert_id: alertId }),
    });
    const data = await res.json().catch(() => ({}));
    if (!res.ok) {
      showToast(data?.error || 'Unable to load alert card preview.');
      throw new Error(data?.error || 'Unable to load alert card preview.');
    }
    return data;
  };

  const handleDispatchAlert = async (alertId: string, recipientOverride?: string) => {
    setEmailNotice(null);
    const res = await fetch('/api/notifications/send-alert', {
      method: 'POST',
      headers: getAuthHeaders(),
      credentials: 'include',
      body: JSON.stringify({
        alert_id: alertId,
        profile_mode: 'LIVE',
        force_live: true,
        recipient: recipientOverride,
      }),
    });
    const data = await res.json().catch(() => ({}));
    if (res.status === 401 || data?.needs_email_auth) {
      const msg = data?.error || 'Sign in with your email address in Settings → Connections to send live emails.';
      showToast(msg);
      await openEmailSignIn(msg);
      return;
    }
    if (!res.ok) {
      showToast(data?.error || 'Notification dispatch failed.');
      return;
    }
    await fetchBootstrap({ preserveStreamHistory: true });
    const sentLogs = (data.logs || []).filter((l: NotificationLogRecord) => l.status === 'SENT');
    const failedLogs = (data.logs || []).filter((l: NotificationLogRecord) => l.status === 'FAILED');
    if (sentLogs.length > 0) {
      setEmailNotice(null);
      showToast(`Real-time alert ${alertId} sent via SMTP to ${sentLogs.map((l: NotificationLogRecord) => l.recipient).join(', ')}`);
    } else if (failedLogs.length > 0) {
      const errMsg = failedLogs[0].error_message || 'Email delivery failed.';
      setEmailNotice(errMsg);
      showToast(`Email dispatch failed: ${errMsg}`);
    } else {
      showToast(`Dispatched ${data.logs?.length || 0} notification records for ${alertId}`);
    }
  };

  const handleSendRealtimeEmail = async (alertId?: string, recipientOverride?: string) => {
    setEmailNotice(null);
    try {
      const res = await fetch('/api/notifications/send-realtime-test', {
        method: 'POST',
        headers: getAuthHeaders(),
        credentials: 'include',
        body: JSON.stringify({
          alert_id: alertId,
          bridge_id: selectedBridgeId,
          recipient: recipientOverride,
        }),
      });
      const data = await res.json().catch(() => ({}));
      if (res.status === 401 || data?.needs_email_auth) {
        const msg = data?.error || 'Sign in with your email address in Settings → Connections to send live emails.';
        showToast(msg);
        await openEmailSignIn(msg);
        return;
      }
      await fetchBootstrap({ preserveStreamHistory: true });
      if (data.ok) {
        setEmailNotice(null);
        showToast(`Real-time CRITICAL alert sent to ${data.recipient}!`);
      } else {
        const errMsg = typeof data.error === 'string' && data.error.trim()
          ? data.error
          : `Real-time alert email failed (HTTP ${res.status}).`;
        setEmailNotice(errMsg);
        showToast(errMsg);
      }
    } catch (err: any) {
      const errMsg = err?.message || 'Network failure calling email dispatch endpoint.';
      setEmailNotice(errMsg);
      showToast(errMsg);
    }
  };

  const handleGenerateDigestPreview = async (src: SourceMode | 'ALL') => {
    const res = await fetch('/api/notifications/digest', {
      method: 'POST',
      headers: { 'Content-Type': 'application/json' },
      body: JSON.stringify({ source_mode: src, bridge_id: selectedBridgeId, dispatch: false }),
    });
    const data = await res.json().catch(() => ({}));
    if (!res.ok) {
      showToast(data?.error || 'Digest preview failed.');
      throw new Error(data?.error || 'Digest preview failed.');
    }
    return data;
  };

  const handleDispatchDigest = async (src: SourceMode | 'ALL', sendLive: boolean) => {
    const res = await fetch('/api/notifications/digest', {
      method: 'POST',
      headers: getAuthHeaders(),
      credentials: 'include',
      body: JSON.stringify({ source_mode: src, bridge_id: selectedBridgeId, dispatch: true, send_live: sendLive }),
    });
    const data = await res.json().catch(() => ({}));
    if (res.status === 401 || data?.needs_email_auth) {
      const msg = data?.error || 'Sign in with your email address in Settings → Connections to send live emails.';
      showToast(msg);
      await openEmailSignIn(msg);
      return;
    }
    if (!res.ok) {
      showToast(data?.error || 'Digest dispatch failed.');
      return;
    }
    await fetchBootstrap({ preserveStreamHistory: true });
    if (data.ok === false && data.error) {
      setEmailNotice(data.error);
      showToast(`Digest ${data.digestId} failed: ${data.error}`);
    } else {
      showToast(`Digest ${data.digestId} processed (${data.logs?.length || 0} deliveries).`);
    }
  };

  const handleIngestRawLine = async (rawLine: string) => {
    const res = await fetch('/api/ingest/esp32', {
      method: 'POST',
      headers: getAuthHeaders(),
      credentials: 'include',
      body: JSON.stringify({ raw_line: rawLine, source_mode: 'HARDWARE_MQTT', bridge_id: selectedBridgeId }),
    });
    const data = await res.json().catch(() => ({}));
    if (!res.ok) throw new Error(data?.error || 'Ingestion failed');
    await fetchBootstrap();
  };

  const handleConnectMqtt = async (brokerUrl: string, topic: string) => {
    const res = await fetch('/api/hardware/mqtt-connect', {
      method: 'POST',
      headers: { 'Content-Type': 'application/json' },
      body: JSON.stringify({ mqtt_broker_url: brokerUrl, mqtt_topic: topic }),
    });
    const data = await res.json().catch(() => ({}));
    if (!res.ok) {
      showToast(data?.error || 'MQTT update failed.');
      return;
    }
    setMqttStatus(data.mqtt_status);
    showToast(
      data.mqtt_status?.last_error
        ? `MQTT: ${data.mqtt_status.last_error}`
        : data.mqtt_status?.connected
        ? 'Connected to MQTT broker.'
        : 'MQTT connection settings updated.'
    );
  };

  const handleSaveSettings = async (patch: Partial<RoutingSettings>) => {
    const res = await fetch('/api/settings', {
      method: 'PUT',
      headers: { 'Content-Type': 'application/json' },
      body: JSON.stringify(patch),
    });
    const data = await res.json().catch(() => ({}));
    if (!res.ok) {
      showToast(data?.error || 'Failed to save settings.');
      return;
    }
    setSettings(data.settings);
    setMqttStatus(data.mqtt_status);
    showToast('Settings saved.');
  };

  const handleResetDemo = async () => {
    const res = await fetch('/api/demo/reset', { method: 'DELETE' });
    if (!res.ok) {
      showToast('Failed to reset demo records.');
      return;
    }
    await fetchBootstrap();
    showToast('Cleared illustrative simulation and demo records.');
  };

  const handleUpdateVehicleRule = async (patch: {
    mode?: VehicleRoutingMode;
    maintenance_mode?: boolean;
    clear_override?: boolean;
    reason?: string;
  }) => {
    const res = await fetch('/api/vehicle-rules', {
      method: 'PUT',
      headers: { 'Content-Type': 'application/json' },
      body: JSON.stringify({ bridge_id: selectedBridgeId, ...patch }),
    });
    const data = await res.json().catch(() => ({}));
    if (!res.ok) {
      showToast(data?.error || 'Failed to update vehicle routing rule.');
      return;
    }
    if (data.vehicle_routing) setVehicleRouting(data.vehicle_routing);
    if (data.sync_manifest) setSyncManifest(data.sync_manifest);
    showToast(
      patch.clear_override
        ? 'Restored automated telemetry-driven vehicle routing.'
        : `Vehicle rule updated: ${data.vehicle_routing?.gantry_headline || 'Updated'}`
    );
  };

  const handleEscalateNow = async (alertId: string, recipientOverride?: string) => {
    setEmailNotice(null);
    const res = await fetch('/api/alerts/escalate-now', {
      method: 'POST',
      headers: getAuthHeaders(),
      credentials: 'include',
      body: JSON.stringify({
        alert_id: alertId,
        escalated_by: 'Chief Structural Engineer',
        recipient: recipientOverride,
      }),
    });
    const data = await res.json().catch(() => ({}));
    if (res.status === 401 || data?.needs_email_auth) {
      const msg = data?.error || 'Sign in with your email address in Settings → Connections to send live emails.';
      showToast(msg);
      await openEmailSignIn(msg);
      return;
    }
    if (!res.ok) {
      showToast(data?.error || 'Escalation failed.');
      return;
    }
    await fetchBootstrap({ preserveStreamHistory: true });
    const sentEmails = (data.logs || []).filter((l: NotificationLogRecord) => l.channel === 'EMAIL' && l.status === 'SENT');
    if (sentEmails.length > 0) {
      showToast(`Alert ${alertId} escalated & emailed to ${sentEmails.map((l: NotificationLogRecord) => l.recipient).join(', ')}`);
    } else {
      showToast(`Alert ${alertId} escalated to Management Team (${data.logs?.length || 0} dispatch records logged).`);
    }
  };

  const handleQuickAcknowledge = async (alertId: string) => {
    await handleAcknowledge({
      alert_id: alertId,
      acknowledged_by: 'Chief Structural Engineer',
      action_taken: 'Investigating',
      notes: 'Quick acknowledged from Bridge Digital Twin command strip.',
    });
  };

  const handleOrganizeAndSync = async () => {
    const res = await fetch('/api/sync-root/organize', { method: 'POST' });
    const data = await res.json().catch(() => ({}));
    if (!res.ok) {
      showToast(data?.error || 'Database organize & sync failed.');
      return;
    }
    if (data.manifest) setSyncManifest(data.manifest);
    showToast('SQLite database compacted & real-time sync root (infraguard_data/) updated.');
  };

  const selectedBridge = bridges.find((b) => b.bridge_id === selectedBridgeId) || bridges[0];

  if (loading) {
    return (
      <div className="min-h-screen flex items-center justify-center bg-slate-50 dark:bg-slate-950 text-slate-700 dark:text-slate-300 text-sm">
        Initializing InfraGuard Digital Twin & SQLite Engine...
      </div>
    );
  }

  if (loadError || !selectedBridge || !settings) {
    return (
      <div className="min-h-screen flex items-center justify-center bg-slate-50 dark:bg-slate-950 p-6">
        <div className="rounded-xl border border-slate-200 dark:border-slate-800 bg-white dark:bg-slate-900 p-6 max-w-md text-center space-y-3">
          <h2 className="text-base font-display font-semibold text-slate-900 dark:text-slate-100">
            Backend Connection Interrupted
          </h2>
          <p className="text-xs text-slate-600 dark:text-slate-400">{loadError || 'Unable to load workspace state.'}</p>
          <button
            type="button"
            onClick={() => fetchBootstrap()}
            className="px-4 py-2 rounded-lg bg-sky-600 text-white text-xs font-semibold cursor-pointer"
          >
            Retry Connection
          </button>
        </div>
      </div>
    );
  }

  const activeNavItem = NAV_ITEMS.find((n) => n.id === activeView)!;
  const openCriticalAlerts = alerts.filter((a) => a.severity === 'CRITICAL' && a.status !== 'ACKNOWLEDGED');
  const emailDispatchReady =
    sharedSmtpReady && (Boolean(emailSessionUser?.email_verified) || sharedDemoSendEnabled);

  return (
    <div className="min-h-screen flex bg-slate-50 dark:bg-slate-950 text-slate-900 dark:text-slate-100">
      {/* Mobile Slide-Out Drawer Backdrop */}
      {mobileNavOpen && (
        <button
          type="button"
          aria-label="Close navigation drawer"
          onClick={() => setMobileNavOpen(false)}
          className="fixed inset-0 z-30 bg-slate-950/60 lg:hidden cursor-pointer"
        />
      )}

      {/* Sidebar Navigation (12-View Shell on Desktop + Slide-Out Drawer on Mobile/Tablet) */}
      <aside
        className={`fixed inset-y-0 left-0 z-40 w-64 lg:w-60 border-r border-slate-200 dark:border-slate-800 bg-white dark:bg-slate-900 flex flex-col justify-between transition-transform duration-200 ease-out lg:sticky lg:top-0 lg:h-screen overflow-y-auto shrink-0 lg:translate-x-0 pb-safe ${
          mobileNavOpen ? 'translate-x-0' : '-translate-x-full'
        }`}
      >
        <div>
          <div className="h-12 lg:h-14 px-5 flex items-center justify-between border-b border-slate-200 dark:border-slate-800">
            <span className="font-display text-lg font-bold tracking-tight text-slate-900 dark:text-slate-100 whitespace-nowrap">
              InfraGuard
            </span>
            <button
              type="button"
              onClick={() => setMobileNavOpen(false)}
              className="lg:hidden min-w-[44px] min-h-[44px] flex items-center justify-center text-slate-500 hover:text-slate-900 dark:hover:text-slate-100 cursor-pointer"
              aria-label="Close navigation"
            >
              <X className="w-5 h-5" />
            </button>
          </div>

          <nav className="p-3 space-y-1">
            {NAV_ITEMS.map((item) => {
              const Icon = item.icon;
              const isActive = activeView === item.id;
              return (
                <button
                  key={item.id}
                  type="button"
                  onClick={() => {
                    setActiveView(item.id);
                    setMobileNavOpen(false);
                  }}
                  className={`w-full flex items-center justify-between px-3 py-2.5 lg:py-2 min-h-[44px] lg:min-h-0 rounded-lg text-xs font-medium transition-colors cursor-pointer whitespace-nowrap ${
                    isActive
                      ? 'bg-sky-600 text-white'
                      : 'text-slate-600 dark:text-slate-400 hover:bg-slate-100 dark:hover:bg-slate-800 hover:text-slate-900 dark:hover:text-slate-100'
                  }`}
                >
                  <span className="flex items-center gap-2.5">
                    <Icon className="w-4 h-4 shrink-0" />
                    <span>{item.label}</span>
                  </span>
                  {item.id === 'alerts' && kpis.unacknowledged_count > 0 && (
                    <span
                      className={`font-mono text-[11px] font-semibold tabular-nums ${
                        isActive ? 'text-white' : 'text-rose-600 dark:text-rose-400'
                      }`}
                    >
                      {kpis.unacknowledged_count}
                    </span>
                  )}
                  {item.id === 'mesh-network' &&
                    meshSnapshot &&
                    (meshSnapshot.state.buffered_count > 0 || meshSnapshot.state.mode === 'FAILOVER') && (
                      <span
                        className={`font-mono text-[11px] font-semibold tabular-nums ${
                          isActive ? 'text-white' : 'text-amber-600 dark:text-amber-400'
                        }`}
                      >
                        {meshSnapshot.state.buffered_count > 0
                          ? `BUF ${meshSnapshot.state.buffered_count}`
                          : 'FAIL'}
                      </span>
                    )}
                </button>
              );
            })}
          </nav>
        </div>

        <div className="p-4 border-t border-slate-200 dark:border-slate-800 text-xs text-slate-500 dark:text-slate-400 space-y-1.5">
          <div className="font-medium text-slate-700 dark:text-slate-300 truncate">{selectedBridge.name}</div>
          <div className="font-mono text-[11px]">
            {settings.dry_run ? 'DRY_RUN Safe Mode' : 'Live Dispatch Mode'}
          </div>
        </div>
      </aside>

      {/* Main Content Area */}
      <div className="flex-1 flex flex-col min-w-0">
        <header className="sticky top-0 z-20 shrink-0 h-12 lg:h-14 px-3 sm:px-6 border-b border-slate-200 dark:border-slate-800 bg-white dark:bg-slate-900 flex items-center justify-between gap-3">
          <div className="flex items-center gap-2.5 min-w-0">
            <button
              type="button"
              onClick={() => setMobileNavOpen(true)}
              className="lg:hidden min-w-[40px] min-h-[40px] flex items-center justify-center rounded-lg border border-slate-200 dark:border-slate-700 text-slate-700 dark:text-slate-300 cursor-pointer shrink-0"
              aria-label="Open navigation"
            >
              <Menu className="w-4 h-4" />
            </button>
            <div className="flex items-center gap-1.5 text-xs text-slate-500 dark:text-slate-400 min-w-0">
              <span className="hidden sm:inline font-mono truncate max-w-[140px]">{selectedBridge.bridge_id}</span>
              <span className="hidden sm:inline" aria-hidden="true">/</span>
              <span className="font-display font-semibold text-sm text-slate-900 dark:text-slate-100 truncate">
                {activeNavItem.label}
              </span>
            </div>
          </div>

          <div className="flex items-center gap-2 shrink-0">
            <button
              type="button"
              onClick={() => setDarkMode((d) => !d)}
              className="flex items-center justify-center gap-1.5 min-w-[40px] min-h-[38px] px-2.5 sm:px-3 rounded-lg border border-slate-200 dark:border-slate-700 text-xs font-medium text-slate-700 dark:text-slate-200 hover:bg-slate-100 dark:hover:bg-slate-800 transition-colors cursor-pointer whitespace-nowrap"
              title="Toggle dark or light workspace theme"
              aria-label="Toggle theme"
            >
              {darkMode ? <Sun className="w-3.5 h-3.5 text-amber-400" /> : <Moon className="w-3.5 h-3.5 text-slate-700" />}
              <span className="hidden sm:inline">{darkMode ? 'Light' : 'Dark'}</span>
            </button>

            <button
              type="button"
              onClick={() => setActiveView('alerts')}
              className="px-3 sm:px-3.5 min-h-[38px] rounded-lg bg-sky-600 hover:bg-sky-700 text-white text-xs font-semibold transition-colors cursor-pointer whitespace-nowrap shrink-0 tabular-nums"
            >
              Alerts ({kpis.unacknowledged_count})
            </button>
          </div>
        </header>

        {/* Active View Viewport */}
        <main className="flex-1 p-3 sm:p-6 pb-20 lg:pb-6 max-w-[1440px] w-full mx-auto min-w-0">
          {activeView !== 'alerts' && (
            <EmergencyBanner
              criticalAlerts={openCriticalAlerts}
              onOpenAlerts={() => setActiveView('alerts')}
            />
          )}

          <ErrorBoundary
            sectionName={activeNavItem.label}
            onReset={() => {
              fetchBootstrap({ preserveStreamHistory: true });
            }}
          >
            <div key={activeView} className="view-enter">
              {activeView === 'landing' && (
                <LandingView
                  bridge={selectedBridge}
                  kpis={kpis}
                  sensorCount={sensors.length}
                  onNavigate={setActiveView}
                />
              )}

          {(activeView === 'overview' || activeView === 'digital-twin') && (
            <OverviewAndTwinView
              mode={activeView}
              bridge={selectedBridge}
              sensors={sensors}
              readings={readings}
              history={history}
              alerts={alerts}
              kpis={kpis}
              scenarios={scenarios}
              vehicleRouting={vehicleRouting}
              sourceMode={sourceMode}
              onChangeSourceMode={setSourceMode}
              playbackSpeed={playbackSpeed}
              onChangePlaybackSpeed={setPlaybackSpeed}
              selectedSensorId={selectedSensorId}
              onSelectSensor={setSelectedSensorId}
              onNavigateAlerts={() => setActiveView('alerts')}
              onTriggerScenario={async (id) => {
                await handleTriggerScenario(id);
              }}
              onUpdateVehicleRule={handleUpdateVehicleRule}
              onQuickAcknowledge={handleQuickAcknowledge}
              onEscalateNow={handleEscalateNow}
              isTriggering={isTriggering}
              darkMode={darkMode}
              mqttConnected={mqttStatus.connected}
              meshSnapshot={meshSnapshot}
              onMeshSetBaseStation={handleMeshSetBaseStation}
              onMeshSetSubMaster={handleMeshSetSubMaster}
              onMeshSendTestPacket={handleMeshSendTestPacket}
              onOpenMeshTab={() => setActiveView('mesh-network')}
            />
          )}

          {(activeView === 'live-monitoring' ||
            activeView === 'sensors' ||
            activeView === 'analytics' ||
            activeView === 'bridge-models') && (
            <LiveMonitoringAndSensorsView
              activeTab={activeView}
              bridges={bridges}
              selectedBridge={selectedBridge}
              onSelectBridge={(id) => {
                setSelectedBridgeId(id);
                showToast(`Switched active digital twin to ${id}`);
              }}
              sensors={sensors}
              readings={readings}
              history={history}
              alerts={alerts}
              sourceMode={sourceMode}
              onPlaceOnBridge={() => {
                useTwinStore.getState().setSensorPlacementMode(true);
                setActiveView('digital-twin');
                showToast('Placement mode active — click anywhere on the bridge deck to drop a probe.');
              }}
            />
          )}

          {activeView === 'ml-models' && <MlModelsView />}

          {activeView === 'scenarios' && (
            <ScenariosAndComplianceView
              scenarios={scenarios}
              bridge={selectedBridge}
              complianceReports={complianceReports}
              onTriggerScenario={handleTriggerScenario}
              onGenerateDigestPreview={handleGenerateDigestPreview}
              onDispatchDigest={handleDispatchDigest}
              onExportCompliance={handleExportCompliance}
              isTriggering={isTriggering}
              gmailConnected={emailDispatchReady}
            />
          )}

          {activeView === 'alerts' && (
            <AlertCenterView
              alerts={alerts}
              kpis={kpis}
              acknowledgments={acknowledgments}
              onAcknowledge={handleAcknowledge}
              onClearAcknowledged={handleClearAcknowledged}
              onRunSweep={handleRunSweep}
              onExportAlerts={(fmt) =>
                handleExportCompliance({
                  source_mode: sourceMode,
                  bridge_id: selectedBridgeId,
                  zone_filter: 'ALL',
                  format: fmt,
                  period_hours: 24,
                })
              }
              onPreviewCard={handlePreviewCard}
              onDispatchAlert={handleDispatchAlert}
              onEscalateNow={handleEscalateNow}
              onSendRealtimeEmail={handleSendRealtimeEmail}
              onSignInGmail={() => openEmailSignIn()}
              primaryRecipient={configuredRecipient}
              gmailConnected={emailDispatchReady}
              emailDispatchReady={emailDispatchReady}
              gmailAuthError={emailNotice}
              onClearMailError={() => setEmailNotice(null)}
            />
          )}

          {activeView === 'mesh-network' && (
                      <MeshNetworkView
                meshSnapshot={meshSnapshot}
                onMeshSetBaseStation={handleMeshSetBaseStation}
                busy={meshBusy}
              />
                    )}

          {(activeView === 'data-flow' || activeView === 'hardware') && (
            <DataFlowAndHardwareView
              activeTab={activeView}
              notificationLogs={notificationLogs}
              settings={settings}
              mqttStatus={mqttStatus}
              syncManifest={syncManifest}
              emailDispatchReady={emailDispatchReady}
              onOrganizeAndSync={handleOrganizeAndSync}
              onIngestRawLine={handleIngestRawLine}
              onConnectMqtt={handleConnectMqtt}
            />
          )}

          {activeView === 'settings' && (
            <SettingsView
              darkMode={darkMode}
              onToggleDarkMode={() => setDarkMode((d) => !d)}
              settings={settings}
              onSaveSettings={handleSaveSettings}
              onResetDemo={handleResetDemo}
              onSendRealtimeEmail={handleSendRealtimeEmail}
                            gmailUser={emailSessionUser}
                            gmailTokenActive={Boolean(emailSessionUser)}
                            gmailDbUser={null}
                            gmailDbError={null}
                            gmailDbSaving={false}
                            onSignInGmail={() => openEmailSignIn()}
                            onSignOutGmail={async () => {
                                            try {
                                              await fetch('/api/auth/logout', { method: 'POST', credentials: 'include' });
                                            } catch {
                                              // Ignore logout failures; the local session reset still runs below.
                                            }
                                            setEmailSessionUser(null);
                                          }}
                                          gmailAuthError={emailNotice}
                                          emailNotice={emailNotice}
              emailDispatchReady={emailDispatchReady}
              initialSubTab={settingsSubTab}
              initialSubTabKey={settingsSubTabKey}
              onEmailSessionChange={setEmailSessionUser}
              onMailerStatusChange={(smtpReady, demoSend) => {
                setSharedSmtpReady(smtpReady);
                if (typeof demoSend === 'boolean') setSharedDemoSendEnabled(demoSend);
              }}
              onNotify={showToast}
            />
          )}
            </div>
          </ErrorBoundary>
        </main>
      </div>

      {/* Fixed Bottom Navigation Bar for Phones & Tablets (< lg) */}
      <nav
        aria-label="Mobile workspace navigation"
        className="lg:hidden fixed bottom-0 inset-x-0 z-25 border-t border-slate-200 dark:border-slate-800 bg-white dark:bg-slate-900 pb-safe"
      >
        <div className="grid grid-cols-5 h-14">
          {MOBILE_BAR_ITEMS.map((item) => {
            const Icon = item.icon;
            const isActive = activeView === item.id;
            return (
              <button
                key={item.id}
                type="button"
                onClick={() => {
                  setActiveView(item.id);
                  setMobileNavOpen(false);
                }}
                className={`relative flex flex-col items-center justify-center gap-0.5 min-h-[44px] text-[10px] font-medium transition-colors cursor-pointer ${
                  isActive ? 'text-sky-600 dark:text-sky-400' : 'text-slate-600 dark:text-slate-400'
                }`}
              >
                <Icon className="w-4 h-4 shrink-0" />
                <span className="truncate max-w-[64px]">{item.label}</span>
                {item.id === 'alerts' && kpis.unacknowledged_count > 0 && (
                  <span className="absolute top-1.5 right-3 min-w-[16px] h-4 px-1 rounded-full bg-rose-600 text-white text-[10px] font-mono font-bold flex items-center justify-center tabular-nums">
                    {kpis.unacknowledged_count > 99 ? '99+' : kpis.unacknowledged_count}
                  </span>
                )}
              </button>
            );
          })}
          <button
            type="button"
            onClick={() => setMobileNavOpen((prev) => !prev)}
            className={`flex flex-col items-center justify-center gap-0.5 min-h-[44px] text-[10px] font-medium transition-colors cursor-pointer ${
              mobileNavOpen ? 'text-sky-600 dark:text-sky-400' : 'text-slate-600 dark:text-slate-400'
            }`}
          >
            <Menu className="w-4 h-4 shrink-0" />
            <span>More</span>
          </button>
        </div>
      </nav>

      {/* Transient Toast Notification */}
      {toast && (
        <div className="fixed bottom-16 lg:bottom-4 right-3 sm:right-4 left-3 sm:left-auto z-50 rounded-lg border border-slate-200 dark:border-slate-700 bg-white dark:bg-slate-900 px-4 py-2.5 text-xs font-medium text-slate-900 dark:text-slate-100 shadow-lg max-w-md">
          {toast}
        </div>
      )}
    </div>
  );
}
