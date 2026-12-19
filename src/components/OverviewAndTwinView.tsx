import React, { useEffect, useMemo, useState } from 'react';
import {
  Activity,
  AlertTriangle,
  ArrowRight,
  Ban,
  Car,
  CheckCircle2,
  CloudRain,
  Cpu,
  Film,
  Pause,
  Play,
  Radio,
  RotateCcw,
  Send,
  ShieldAlert,
  ShieldCheck,
  Sliders,
  Square,
  Trash2,
  Truck,
  Waves,
  Wrench,
} from 'lucide-react';
import {
  Area,
  AreaChart,
  CartesianGrid,
  ResponsiveContainer,
  Tooltip,
  XAxis,
  YAxis,
} from 'recharts';
import { deriveBridgeMetrics, getSensorAlias } from '../lib/sensorMapping';
import { usePreferencesStore } from '../store/preferencesStore';
import { useScenarioStore } from '../store/scenarioStore';
import { useTwinStore } from '../store/twinStore';
import {
  AlertKpis,
  AlertRecord,
  BridgeModel,
  OperatorRole,
  ScenarioDefinition,
  SensorDefinition,
  SourceMode,
  TelemetryReading,
  VehicleRoutingMode,
  VehicleRoutingState,
  MeshFaultCause,
  MeshSnapshot,
} from '../types/infraguard';
import { BridgeDigitalTwin3D } from './BridgeDigitalTwin3D';
import { ComponentInspectorPanel } from './ComponentInspectorPanel';
import { ErrorBoundary } from './ErrorBoundary';
import { ScenarioControlDrawer } from './ScenarioControlDrawer';

interface OverviewAndTwinViewProps {
  mode: 'overview' | 'digital-twin';
  bridge: BridgeModel;
  sensors: SensorDefinition[];
  readings: TelemetryReading[];
  history: TelemetryReading[];
  alerts: AlertRecord[];
  kpis: AlertKpis;
  scenarios: ScenarioDefinition[];
  vehicleRouting: VehicleRoutingState | null;
  sourceMode: SourceMode | 'ALL';
  onChangeSourceMode: (mode: SourceMode | 'ALL') => void;
  playbackSpeed: number;
  onChangePlaybackSpeed: (speed: number) => void;
  selectedSensorId: string | null;
  onSelectSensor: (sensorId: string) => void;
  onNavigateAlerts: () => void;
  onTriggerScenario: (scenarioId: string) => Promise<void>;
  onUpdateVehicleRule?: (patch: {
    mode?: VehicleRoutingMode;
    maintenance_mode?: boolean;
    clear_override?: boolean;
  }) => Promise<void>;
  onQuickAcknowledge?: (alertId: string) => Promise<void>;
  onEscalateNow?: (alertId: string) => Promise<void>;
  isTriggering: string | null;
  darkMode: boolean;
  mqttConnected?: boolean;
  meshSnapshot?: MeshSnapshot | null;
  onMeshSetBaseStation?: (online: boolean, cause?: Exclude<MeshFaultCause, 'NONE'>) => Promise<void> | void;
  onMeshSetSubMaster?: (nodeId: string | null) => Promise<void> | void;
  onMeshSendTestPacket?: () => Promise<void> | void;
  onOpenMeshTab?: () => void;
}

const SPEEDS = [0.25, 0.5, 1, 2, 5, 10];

function formatWeatherLabel(w: string): string {
  if (w === 'HEAVY_RAIN') return 'Heavy Rain';
  if (w === 'CYCLONE') return 'Cyclone';
  if (w === 'RAIN') return 'Rain';
  if (w === 'FOG') return 'Fog';
  return 'Clear';
}

export const OverviewAndTwinView: React.FC<OverviewAndTwinViewProps> = ({
  mode,
  bridge,
  sensors,
  readings,
  history,
  alerts,
  scenarios,
  vehicleRouting,
  sourceMode,
  onChangeSourceMode,
  playbackSpeed,
  onChangePlaybackSpeed,
  selectedSensorId,
  onSelectSensor,
  onNavigateAlerts,
  onTriggerScenario,
  onUpdateVehicleRule,
  onQuickAcknowledge,
  onEscalateNow,
  isTriggering,
  darkMode,
  mqttConnected = false,
  meshSnapshot = null,
  onMeshSetBaseStation,
  onMeshSetSubMaster,
  onMeshSendTestPacket,
  onOpenMeshTab,
}) => {
  const {
    weather,
    floodWaterEnabled,
    floodLevel,
    trafficDensity,
    hideVehicles,
    operatorRole,
    setOperatorRole,
    controlPanelMode,
    scenarioDrawerOpen,
    setScenarioDrawerOpen,
    selectedComponentId,
    setSelectedComponentId,
    placedSensors,
    clearPlacedSensors,
    isRecording,
    recordedFrames,
    isReplaying,
    replayPlaying,
    replayIndex,
    activeDockPanel,
    startRecording,
    pushRecordedFrame,
    stopRecording,
    loadReplayFrames,
    setIsReplaying,
    setReplayPlaying,
    setReplayIndex,
  } = useTwinStore();

  const showBottomStatusTiles = usePreferencesStore((s) => s.preferences.interfacePrefs.showBottomStatusTiles);

  const {
    activeScenario,
    status: timedStatus,
    elapsedSec,
    startTimedScenario,
    pauseTimedScenario,
    resumeTimedScenario,
    stopTimedScenario,
  } = useScenarioStore();

  const [overviewSideTab, setOverviewSideTab] = useState<'alerts' | 'controls'>('alerts');
  const [confirmEscalateAlert, setConfirmEscalateAlert] = useState<AlertRecord | null>(null);
  const [escalatingModalBusy, setEscalatingModalBusy] = useState(false);

  // Capture live readings while recording is active
  useEffect(() => {
    if (isRecording && readings.length > 0) {
      pushRecordedFrame(readings);
    }
  }, [isRecording, readings, pushRecordedFrame]);

  // Replay ticker (stable interval reading current index from store)
  useEffect(() => {
    if (!isReplaying || !replayPlaying || recordedFrames.length === 0) return;
    const ms = Math.max(120, Math.round(900 / playbackSpeed));
    const timer = window.setInterval(() => {
      const idx = useTwinStore.getState().replayIndex;
      setReplayIndex((idx + 1) % recordedFrames.length);
    }, ms);
    return () => window.clearInterval(timer);
  }, [isReplaying, replayPlaying, recordedFrames.length, playbackSpeed, setReplayIndex]);

  const activeReadings =
    isReplaying && recordedFrames[replayIndex] ? recordedFrames[replayIndex].readings : readings;

  const readingMap = useMemo(
    () => new Map(activeReadings.map((r) => [r.sensor_id, r])),
    [activeReadings]
  );

  const metrics = useMemo(() => deriveBridgeMetrics(activeReadings), [activeReadings]);

  const onlineSensors = useMemo(
    () =>
      sensors.filter((s) => {
        const r = readingMap.get(s.sensor_id);
        return r && r.status !== 'STALE';
      }).length || sensors.length,
    [sensors, readingMap]
  );

  // Memoize 4 live Overview time-series graphs with single-pass history grouping
  const overviewCharts = useMemo(() => {
    const grouped = new Map<string, TelemetryReading[]>();
    for (let i = 0; i < history.length; i++) {
      const item = history[i];
      const bucket = grouped.get(item.sensor_id) || [];
      if (bucket.length < 28) {
        bucket.push(item);
        grouped.set(item.sensor_id, bucket);
      }
    }

    const buildSeries = (sensorId: string, transform?: (val: number) => number) => {
      const rows = (grouped.get(sensorId) || []).slice().reverse();
      return rows.map((r) => ({
        time: new Date(r.timestamp).toLocaleTimeString([], {
          hour12: false,
          minute: '2-digit',
          second: '2-digit',
        }),
        val: transform ? transform(r.calibrated_value) : r.calibrated_value,
      }));
    };

    const vibSeries = buildSeries('SEN-06', (v) => Number((Math.abs(v) / 9.81).toFixed(3)));
    const strainSeries = buildSeries('SEN-07', (v) => Math.max(40, Math.round((v - 1400) * 0.16)));
    const dispSeries = buildSeries('SEN-08');
    const tempSeries = buildSeries('SEN-01');

    return [
      {
        id: 'vib',
        title: 'Vibration (g)',
        unit: 'g',
        current: `${metrics.vibrationG} g`,
        color: '#0284c7',
        data: vibSeries,
      },
      {
        id: 'strain',
        title: 'Strain (µε)',
        unit: 'µε',
        current: `${metrics.strainMicro} µε`,
        color: '#f59e0b',
        data: strainSeries,
      },
      {
        id: 'disp',
        title: 'Displacement (mm)',
        unit: 'mm',
        current: `${metrics.displacementMm} mm`,
        color: '#10b981',
        data: dispSeries,
      },
      {
        id: 'temp',
        title: 'Temperature (°C)',
        unit: '°C',
        current: `${metrics.temperatureC} °C`,
        color: '#ef4444',
        data: tempSeries,
      },
    ];
  }, [history, metrics]);

  const openAlerts = useMemo(() => alerts.filter((a) => a.status !== 'ACKNOWLEDGED'), [alerts]);
  const selectedSensor = sensors.find((s) => s.sensor_id === selectedSensorId) || sensors[2] || sensors[0];
  const selectedReading = selectedSensor ? readingMap.get(selectedSensor.sensor_id) : undefined;

  const isHardwareStream =
    sourceMode === 'HARDWARE_MQTT' ||
    (sourceMode === 'ALL' && activeReadings.some((r) => r.source_mode === 'HARDWARE_MQTT'));

  const handleLoadFromHistory = () => {
    const byTs = new Map<string, TelemetryReading[]>();
    const ordered = [...history].reverse();
    for (const r of ordered) {
      const bucket = r.timestamp.slice(0, 19);
      const list = byTs.get(bucket) || [];
      list.push(r);
      byTs.set(bucket, list);
    }
    const frames = Array.from(byTs.entries()).map(([timestamp, group]) => ({
      timestamp,
      readings: group,
    }));
    if (frames.length > 0) {
      loadReplayFrames(frames);
    }
  };

  return (
    <div className="space-y-5">
      {/* Operational Source, Role Switcher & Speed Bar */}
      <div className="flex flex-wrap items-center justify-between gap-2.5 rounded-xl border border-slate-200 dark:border-slate-800 bg-white dark:bg-slate-900 px-3 sm:px-4 py-2.5 sm:py-3">
        <div className="flex flex-wrap items-center gap-2 min-w-0 max-w-full">
          <div className="flex items-center gap-1 rounded-lg bg-slate-100 dark:bg-slate-800 p-1 overflow-x-auto max-w-full">
            {(['ALL', 'HARDWARE_MQTT', 'SIMULATION', 'DEMO'] as const).map((m) => (
              <button
                key={m}
                type="button"
                onClick={() => onChangeSourceMode(m)}
                className={`px-2 py-1 min-h-[34px] sm:min-h-0 text-xs font-medium rounded-md transition-colors whitespace-nowrap shrink-0 cursor-pointer ${
                  sourceMode === m
                    ? 'bg-white dark:bg-slate-950 text-slate-900 dark:text-slate-100 shadow-sm'
                    : 'text-slate-600 dark:text-slate-400 hover:text-slate-900 dark:hover:text-slate-200'
                }`}
              >
                {m === 'ALL' ? 'All Streams' : m}
              </button>
            ))}
          </div>

          <div className="h-4 w-px bg-slate-200 dark:bg-slate-700 hidden sm:block" />

          {/* Quick Role Switcher */}
          <div className="flex items-center gap-1 rounded-lg bg-slate-100 dark:bg-slate-800 p-1 overflow-x-auto max-w-full" role="group" aria-label="Operator Role Switcher">
            {(
              [
                { id: 'AUTO', label: 'Unified Auto' },
                { id: 'MONITOR', label: 'Traffic Monitor' },
                { id: 'ENGINEER', label: 'Structural Engineer' },
              ] as Array<{ id: OperatorRole; label: string }>
            ).map((role) => (
              <button
                key={role.id}
                type="button"
                onClick={() => setOperatorRole(role.id)}
                className={`px-2.5 py-1 min-h-[34px] sm:min-h-0 text-xs font-medium rounded-md transition-colors whitespace-nowrap shrink-0 cursor-pointer ${
                  operatorRole === role.id
                    ? 'bg-sky-600 text-white shadow-sm'
                    : 'text-slate-600 dark:text-slate-400 hover:text-slate-900 dark:hover:text-slate-200'
                }`}
              >
                {role.label}
              </button>
            ))}
          </div>
        </div>

        <div className="flex items-center gap-2 max-w-full overflow-x-auto">
          <span className="text-xs text-slate-500 dark:text-slate-400 whitespace-nowrap shrink-0">Twin Speed</span>
          <div className="flex items-center gap-1 rounded-lg bg-slate-100 dark:bg-slate-800 p-1">
            {SPEEDS.map((sp) => (
              <button
                key={sp}
                type="button"
                onClick={() => onChangePlaybackSpeed(sp)}
                className={`px-2 py-1 min-h-[34px] sm:min-h-0 text-xs font-mono rounded-md transition-colors whitespace-nowrap shrink-0 cursor-pointer ${
                  playbackSpeed === sp
                    ? 'bg-sky-600 text-white'
                    : 'text-slate-600 dark:text-slate-400 hover:text-slate-900 dark:hover:text-slate-200'
                }`}
              >
                {sp}x
              </button>
            ))}
          </div>
        </div>
      </div>

      {/* Live Overhead LED Gantry & Vehicle Routing / Engineer Incident Bar */}
      <div
        className={`rounded-xl border px-4 py-3 space-y-3 ${
          vehicleRouting?.mode === 'NO_VEHICLES_CLOSED'
            ? 'border-rose-500/70 bg-rose-50 dark:bg-rose-950/30'
            : vehicleRouting?.mode === 'EMERGENCY_ONLY'
            ? 'border-orange-500/70 bg-orange-50 dark:bg-orange-950/30'
            : vehicleRouting?.mode === 'LIGHT_ONLY'
            ? 'border-amber-500/70 bg-amber-50 dark:bg-amber-950/30'
            : 'border-emerald-500/50 bg-emerald-50/70 dark:bg-emerald-950/20'
        }`}
      >
        <div className="flex flex-wrap items-center justify-between gap-3">
          <div className="min-w-0">
            <div className="flex flex-wrap items-center gap-2 text-xs font-mono">
              <span
                className={`font-bold uppercase ${
                  vehicleRouting?.mode === 'NO_VEHICLES_CLOSED'
                    ? 'text-rose-700 dark:text-rose-300'
                    : vehicleRouting?.mode === 'EMERGENCY_ONLY'
                    ? 'text-orange-700 dark:text-orange-300'
                    : vehicleRouting?.mode === 'LIGHT_ONLY'
                    ? 'text-amber-700 dark:text-amber-300'
                    : 'text-emerald-700 dark:text-emerald-300'
                }`}
              >
                GANTRY SIGN · {vehicleRouting?.gantry_headline || 'ALL LANES OPEN · NORMAL TRAFFIC FLOW'}
              </span>
              <span className="text-slate-400">·</span>
              <span className="font-semibold text-slate-700 dark:text-slate-200 tabular-nums">
                Limit {vehicleRouting?.speed_limit_kmh ?? 60} km/h
              </span>
              {vehicleRouting?.trigger_source && (
                <>
                  <span className="text-slate-400">·</span>
                  <span className="text-slate-600 dark:text-slate-400">
                    {vehicleRouting.trigger_source === 'MONITOR_OVERRIDE'
                      ? 'Monitor Override'
                      : vehicleRouting.trigger_source === 'MAINTENANCE_LOCK'
                      ? 'Maintenance Lock'
                      : 'Auto Alarm Sync'}
                  </span>
                </>
              )}
            </div>
            <p className="text-xs text-slate-600 dark:text-slate-300 mt-0.5">
              {vehicleRouting?.reason || 'Nominal structural and environmental bridge conditions'}
            </p>
          </div>

          <div className="flex flex-wrap items-center gap-2 text-xs font-mono">
            <span className="text-slate-700 dark:text-slate-200">
              Allowed:{' '}
              <strong>
                {vehicleRouting?.allowed_classes?.length
                  ? vehicleRouting.allowed_classes.map((c) => c.replace('_', ' ')).join(', ')
                  : 'NONE (BRIDGE CLOSED)'}
              </strong>
            </span>
          </div>
        </div>

        {/* Role Controls: Monitor Vehicle Rules (visible in MONITOR or AUTO) */}
        {(operatorRole === 'MONITOR' || operatorRole === 'AUTO') && onUpdateVehicleRule && (
          <div className="flex flex-wrap items-center justify-between gap-2 pt-2 border-t border-slate-200/70 dark:border-slate-800/80 text-xs">
            <span className="font-medium text-slate-700 dark:text-slate-300 flex items-center gap-1.5">
              <Car className="w-3.5 h-3.5 text-sky-600" />
              Traffic Monitor Vehicle Rules:
            </span>
            <div className="flex flex-wrap items-center gap-1.5">
              {(
                [
                  { mode: 'ALL_ALLOWED', label: 'All Allowed' },
                  { mode: 'LIGHT_ONLY', label: 'Light Only' },
                  { mode: 'EMERGENCY_ONLY', label: 'Emergency Only' },
                  { mode: 'NO_VEHICLES_CLOSED', label: 'Close Bridge' },
                ] as Array<{ mode: VehicleRoutingMode; label: string }>
              ).map((item) => (
                <button
                  key={item.mode}
                  type="button"
                  onClick={() => onUpdateVehicleRule({ mode: item.mode, maintenance_mode: false })}
                  className={`px-2.5 py-1 rounded-md border font-medium transition-colors cursor-pointer whitespace-nowrap shrink-0 ${
                    vehicleRouting?.mode === item.mode && !vehicleRouting?.maintenance_mode
                      ? 'border-sky-600 bg-sky-600 text-white'
                      : 'border-slate-300 dark:border-slate-700 bg-white dark:bg-slate-900 text-slate-700 dark:text-slate-200 hover:bg-slate-100 dark:hover:bg-slate-800'
                  }`}
                >
                  {item.label}
                </button>
              ))}
              <button
                type="button"
                onClick={() =>
                  onUpdateVehicleRule({
                    maintenance_mode: !vehicleRouting?.maintenance_mode,
                    mode: !vehicleRouting?.maintenance_mode ? 'NO_VEHICLES_CLOSED' : 'ALL_ALLOWED',
                  })
                }
                className={`flex items-center gap-1 px-2.5 py-1 rounded-md border font-medium cursor-pointer whitespace-nowrap shrink-0 ${
                  vehicleRouting?.maintenance_mode
                    ? 'border-rose-600 bg-rose-600 text-white'
                    : 'border-slate-300 dark:border-slate-700 bg-white dark:bg-slate-900 text-slate-700 dark:text-slate-200 hover:bg-slate-100 dark:hover:bg-slate-800'
                }`}
              >
                <Wrench className="w-3 h-3" />
                {vehicleRouting?.maintenance_mode ? 'Maintenance ON' : 'Maintenance Lock'}
              </button>
              {(vehicleRouting?.trigger_source === 'MONITOR_OVERRIDE' || vehicleRouting?.maintenance_mode) && (
                <button
                  type="button"
                  onClick={() => onUpdateVehicleRule({ clear_override: true })}
                  className="px-2.5 py-1 rounded-md border border-emerald-500/60 bg-emerald-500/10 text-emerald-700 dark:text-emerald-300 font-medium cursor-pointer whitespace-nowrap shrink-0"
                >
                  Reset to Auto
                </button>
              )}
            </div>
          </div>
        )}

        {/* Role Controls: Structural Engineer Workbench (visible in ENGINEER mode) */}
        {operatorRole === 'ENGINEER' && (
          <div className="pt-2 border-t border-slate-200/70 dark:border-slate-800/80 space-y-2 text-xs">
            <div className="flex flex-wrap items-center justify-between gap-2">
              <span className="font-medium text-slate-800 dark:text-slate-200 flex items-center gap-1.5">
                <ShieldAlert className="w-3.5 h-3.5 text-rose-600" />
                Structural Engineer Incident Escalation & Acknowledgment ({openAlerts.length} open)
              </span>
              <button
                type="button"
                onClick={onNavigateAlerts}
                className="text-sky-600 dark:text-sky-400 font-medium hover:underline cursor-pointer whitespace-nowrap"
              >
                Open Full Alert Center →
              </button>
            </div>
            {openAlerts.length === 0 ? (
              <div className="text-slate-600 dark:text-slate-400 flex items-center gap-1.5">
                <CheckCircle2 className="w-3.5 h-3.5 text-emerald-600" />
                No open structural bridge problems awaiting engineer acknowledgment.
              </div>
            ) : (
              <div className="grid grid-cols-1 md:grid-cols-2 gap-2">
                {openAlerts.slice(0, 2).map((al) => (
                  <div
                    key={al.alert_id}
                    className="rounded-lg border border-slate-200 dark:border-slate-800 bg-white dark:bg-slate-900 p-2.5 flex items-center justify-between gap-2"
                  >
                    <div className="min-w-0">
                      <div className="font-mono text-[10px] font-bold text-rose-600 dark:text-rose-400">
                        {al.severity} · {al.status} · {al.zone_id}
                      </div>
                      <div className="font-semibold text-slate-900 dark:text-slate-100 truncate">
                        {al.cause}
                      </div>
                    </div>
                    <div className="flex items-center gap-1.5 shrink-0">
                      {onQuickAcknowledge && (
                        <button
                          type="button"
                          onClick={() => onQuickAcknowledge(al.alert_id)}
                          className="px-2 py-1 rounded bg-emerald-600 hover:bg-emerald-700 text-white text-[11px] font-medium cursor-pointer whitespace-nowrap"
                        >
                          Acknowledge
                        </button>
                      )}
                      {onEscalateNow && (
                        <button
                          type="button"
                          onClick={() => setConfirmEscalateAlert(al)}
                          className="flex items-center gap-1 px-2 py-1 rounded bg-rose-600 hover:bg-rose-700 text-white text-[11px] font-medium cursor-pointer whitespace-nowrap"
                        >
                          <Send className="w-3 h-3" />
                          Escalate Mail
                        </button>
                      )}
                    </div>
                  </div>
                ))}
              </div>
            )}
          </div>
        )}
      </div>

      {/* Overview Top 4 KPI Summary Cards */}
      {mode === 'overview' && (
        <div className="grid grid-cols-1 sm:grid-cols-2 lg:grid-cols-4 gap-4">
          <div className="rounded-xl border border-slate-200 dark:border-slate-800 bg-white dark:bg-slate-900 p-4">
            <div className="flex items-center justify-between text-xs text-slate-500 dark:text-slate-400">
              <span>Bridge Health</span>
              <Activity
                className={`w-4 h-4 ${
                  metrics.integrityLabel === 'CRITICAL'
                    ? 'text-rose-500'
                    : metrics.integrityLabel === 'ELEVATED'
                    ? 'text-amber-500'
                    : 'text-emerald-500'
                }`}
              />
            </div>
            <div className="mt-2 flex items-baseline gap-2">
              <span className="text-2xl font-display font-bold font-mono tabular-nums text-slate-900 dark:text-slate-100">
                {metrics.bridgeIntegrityPct}%
              </span>
              <span
                className={`text-xs font-mono font-semibold ${
                  metrics.integrityLabel === 'CRITICAL'
                    ? 'text-rose-600 dark:text-rose-400'
                    : metrics.integrityLabel === 'ELEVATED'
                    ? 'text-amber-600 dark:text-amber-400'
                    : 'text-emerald-600 dark:text-emerald-400'
                }`}
              >
                {metrics.integrityLabel}
              </span>
            </div>
            <div className="mt-1 text-xs text-slate-500 dark:text-slate-400">
              Vibration {metrics.vibrationG} g · Strain {metrics.strainMicro} µε
            </div>
          </div>

          <div className="rounded-xl border border-slate-200 dark:border-slate-800 bg-white dark:bg-slate-900 p-4">
            <div className="flex items-center justify-between text-xs text-slate-500 dark:text-slate-400">
              <span>Sensors Online</span>
              <Radio className="w-4 h-4 text-sky-600 dark:text-sky-400" />
            </div>
            <div className="mt-2 flex items-baseline gap-2">
              <span className="text-2xl font-display font-bold font-mono tabular-nums text-slate-900 dark:text-slate-100">
                {onlineSensors}/{sensors.length}
              </span>
              <span className="text-xs font-mono text-emerald-600 dark:text-emerald-400">
                Active
              </span>
            </div>
            <div className="mt-1 text-xs text-slate-500 dark:text-slate-400">
              {openAlerts.length} open alerts tracked in SQLite
            </div>
          </div>

          <div className="rounded-xl border border-slate-200 dark:border-slate-800 bg-white dark:bg-slate-900 p-4">
            <div className="flex items-center justify-between text-xs text-slate-500 dark:text-slate-400">
              <span>Traffic Density</span>
              <Truck className="w-4 h-4 text-sky-600 dark:text-sky-400" />
            </div>
            <div className="mt-2 flex items-baseline gap-2">
              <span className="text-2xl font-display font-bold font-mono tabular-nums text-slate-900 dark:text-slate-100">
                {hideVehicles ? '0%' : `${Math.round(trafficDensity * 100)}%`}
              </span>
              <span className="text-xs font-mono text-slate-500 dark:text-slate-400">
                {hideVehicles ? 'Hidden' : `${metrics.loadKn} kN`}
              </span>
            </div>
            <div className="mt-1 text-xs text-slate-500 dark:text-slate-400">
              Multi-type articulated 3D fleet
            </div>
          </div>

          <div className="rounded-xl border border-slate-200 dark:border-slate-800 bg-white dark:bg-slate-900 p-4">
            <div className="flex items-center justify-between text-xs text-slate-500 dark:text-slate-400">
              <span>Weather</span>
              <CloudRain className="w-4 h-4 text-cyan-600 dark:text-cyan-400" />
            </div>
            <div className="mt-2 flex items-baseline gap-2">
              <span className="text-2xl font-display font-bold text-slate-900 dark:text-slate-100">
                {formatWeatherLabel(weather)}
              </span>
              <span className="text-xs font-mono text-cyan-600 dark:text-cyan-400">
                Flood {floodWaterEnabled ? `${floodLevel}%` : 'Off'}
              </span>
            </div>
            <div className="mt-1 text-xs text-slate-500 dark:text-slate-400">
              Rain {metrics.rainfallMmH} mm/h · {metrics.temperatureC} °C
            </div>
          </div>
        </div>
      )}

      {/* Overview 4 Live Time-Series Graphs with Sample Counters */}
      {mode === 'overview' && (
        <div className="grid grid-cols-1 sm:grid-cols-2 xl:grid-cols-4 gap-4">
          {overviewCharts.map((ch) => (
            <div
              key={ch.id}
              className="min-w-0 rounded-xl border border-slate-200 dark:border-slate-800 bg-white dark:bg-slate-900 p-3.5"
            >
              <div className="flex items-center justify-between gap-2 mb-2">
                <div>
                  <div className="text-xs font-semibold text-slate-900 dark:text-slate-100">{ch.title}</div>
                  <div className="text-base font-mono font-bold tabular-nums text-slate-900 dark:text-slate-100">
                    {ch.current}
                  </div>
                </div>
                <span className="text-[11px] font-mono text-slate-500 dark:text-slate-400 tabular-nums">
                  {ch.data.length} samples
                </span>
              </div>
              <div className="h-28 w-full min-w-0">
                <ResponsiveContainer width="100%" height="100%" minWidth={0}>
                  <AreaChart data={ch.data} margin={{ top: 4, right: 4, left: -24, bottom: 0 }}>
                    <CartesianGrid strokeDasharray="3 3" stroke="#334155" opacity={0.18} />
                    <XAxis dataKey="time" tick={{ fontSize: 9 }} stroke="#64748b" minTickGap={18} />
                    <YAxis tick={{ fontSize: 9 }} stroke="#64748b" />
                    <Tooltip
                      contentStyle={{
                        backgroundColor: '#0f172a',
                        borderColor: '#334155',
                        borderRadius: '8px',
                        fontSize: '11px',
                        color: '#f8fafc',
                      }}
                    />
                    <Area
                      type="monotone"
                      dataKey="val"
                      stroke={ch.color}
                      fill={ch.color}
                      fillOpacity={0.18}
                      strokeWidth={1.8}
                      isAnimationActive={false}
                    />
                  </AreaChart>
                </ResponsiveContainer>
              </div>
            </div>
          ))}
        </div>
      )}

      {/* Main 3D Bridge Viewport + Collapsible Right-Side Scenario Control Drawer / Overview Alerts */}
      <div className="grid grid-cols-1 xl:grid-cols-12 gap-5 items-stretch">
        <div
          className={
            mode === 'digital-twin'
              ? scenarioDrawerOpen && controlPanelMode === 'docked'
                ? 'xl:col-span-9 flex flex-col space-y-4 min-w-0'
                : 'xl:col-span-12 flex flex-col space-y-4 min-w-0'
              : 'xl:col-span-8 flex flex-col space-y-4 min-w-0'
          }
        >
          <ErrorBoundary sectionName="3D Bridge Digital Twin" compact={mode === 'overview'}>
            <BridgeDigitalTwin3D
              bridge={bridge}
              sensors={sensors}
              readings={activeReadings}
              alerts={alerts}
              vehicleRouting={vehicleRouting}
              selectedSensorId={selectedSensor?.sensor_id || null}
              onSelectSensor={onSelectSensor}
              playbackSpeed={playbackSpeed}
              onChangePlaybackSpeed={onChangePlaybackSpeed}
              darkMode={darkMode}
              compact={mode === 'overview'}
              meshSnapshot={meshSnapshot}
              onMeshSetBaseStation={onMeshSetBaseStation}
              onMeshSetSubMaster={onMeshSetSubMaster}
              onMeshSendTestPacket={onMeshSendTestPacket}
              onOpenMeshTab={onOpenMeshTab}
            />
          </ErrorBoundary>

          {/* Active Timed Scenario Live Progress Bar */}
          {activeScenario && timedStatus !== 'idle' && (
            <div className="rounded-xl border border-sky-500/40 bg-sky-50/50 dark:bg-sky-950/30 px-4 py-3 flex flex-wrap items-center justify-between gap-3 text-xs">
              <div className="flex items-center gap-3 min-w-0">
                <span className="font-mono font-semibold text-sky-700 dark:text-sky-300 uppercase">
                  {timedStatus}
                </span>
                <span className="text-slate-400">·</span>
                <span className="font-semibold text-slate-900 dark:text-slate-100 truncate">
                  {activeScenario.title}
                </span>
                <span className="font-mono text-slate-600 dark:text-slate-300 tabular-nums">
                  {elapsedSec}s / {activeScenario.durationSec}s
                </span>
              </div>
              <div className="flex items-center gap-2 flex-1 max-w-xs">
                <div className="w-full h-2 rounded-full bg-slate-200 dark:bg-slate-800 overflow-hidden">
                  <div
                    className="h-full bg-sky-600 transition-all"
                    style={{ width: `${Math.round((elapsedSec / Math.max(1, activeScenario.durationSec)) * 100)}%` }}
                  />
                </div>
                {timedStatus === 'running' ? (
                  <button
                    type="button"
                    onClick={pauseTimedScenario}
                    className="px-2 py-1 rounded border border-slate-300 dark:border-slate-700 text-xs font-medium cursor-pointer"
                  >
                    Pause
                  </button>
                ) : timedStatus === 'paused' ? (
                  <button
                    type="button"
                    onClick={resumeTimedScenario}
                    className="px-2 py-1 rounded bg-sky-600 text-white text-xs font-medium cursor-pointer"
                  >
                    Resume
                  </button>
                ) : (
                  <button
                    type="button"
                    onClick={() => startTimedScenario(activeScenario)}
                    className="px-2 py-1 rounded bg-sky-600 text-white text-xs font-medium cursor-pointer"
                  >
                    Replay
                  </button>
                )}
                <button
                  type="button"
                  onClick={stopTimedScenario}
                  className="px-2 py-1 rounded border border-rose-300 dark:border-rose-800 text-rose-600 dark:text-rose-400 text-xs font-medium cursor-pointer"
                >
                  Stop
                </button>
              </div>
            </div>
          )}

          {/* Session Recording & Replay Panel on Digital Twin (or when Replay dock pill toggled) */}
          {(mode === 'digital-twin' || activeDockPanel === 'replay') && (
            <div className="rounded-xl border border-slate-200 dark:border-slate-800 bg-white dark:bg-slate-900 p-4 space-y-3">
              <div className="flex flex-wrap items-center justify-between gap-2">
                <div className="flex items-center gap-2">
                  <Film className="w-4 h-4 text-sky-600" />
                  <h3 className="text-sm font-display font-semibold text-slate-900 dark:text-slate-100">
                    Session Recording & Telemetry Replay
                  </h3>
                  {placedSensors.length > 0 && (
                    <button
                      type="button"
                      onClick={clearPlacedSensors}
                      className="flex items-center gap-1 ml-2 text-xs text-rose-600 dark:text-rose-400 hover:underline cursor-pointer"
                    >
                      <Trash2 className="w-3 h-3" />
                      Clear Placed ({placedSensors.length})
                    </button>
                  )}
                </div>
                <div className="flex items-center gap-1.5">
                  {!isRecording ? (
                    <button
                      type="button"
                      onClick={startRecording}
                      className="px-2.5 py-1 rounded-md bg-rose-600 hover:bg-rose-700 text-white text-xs font-medium cursor-pointer"
                    >
                      Record Session
                    </button>
                  ) : (
                    <button
                      type="button"
                      onClick={stopRecording}
                      className="flex items-center gap-1 px-2.5 py-1 rounded-md bg-slate-800 text-white text-xs font-medium cursor-pointer"
                    >
                      <Square className="w-3 h-3" />
                      Stop ({recordedFrames.length})
                    </button>
                  )}
                  <button
                    type="button"
                    onClick={handleLoadFromHistory}
                    className="px-2.5 py-1 rounded-md border border-slate-300 dark:border-slate-700 text-xs font-medium text-slate-700 dark:text-slate-200 hover:bg-slate-100 dark:hover:bg-slate-800 cursor-pointer"
                  >
                    Load SQLite History
                  </button>
                </div>
              </div>

              {isReplaying && recordedFrames.length > 0 ? (
                <div className="flex items-center gap-3 text-xs">
                  <button
                    type="button"
                    onClick={() => setReplayPlaying(!replayPlaying)}
                    className="p-1.5 rounded-md bg-sky-600 text-white cursor-pointer"
                    aria-label={replayPlaying ? 'Pause replay' : 'Play replay'}
                  >
                    {replayPlaying ? <Pause className="w-3.5 h-3.5" /> : <Play className="w-3.5 h-3.5" />}
                  </button>
                  <input
                    type="range"
                    min={0}
                    max={Math.max(0, recordedFrames.length - 1)}
                    value={replayIndex}
                    onChange={(e) => setReplayIndex(Number(e.target.value))}
                    className="flex-1 accent-sky-600 cursor-pointer"
                  />
                  <span className="font-mono text-slate-600 dark:text-slate-300 whitespace-nowrap">
                    Frame {replayIndex + 1}/{recordedFrames.length}
                  </span>
                  <button
                    type="button"
                    onClick={() => setIsReplaying(false)}
                    className="flex items-center gap-1 px-2 py-1 rounded border border-slate-300 dark:border-slate-700 text-xs text-slate-600 dark:text-slate-300 cursor-pointer"
                  >
                    <RotateCcw className="w-3 h-3" />
                    Live
                  </button>
                </div>
              ) : (
                <p className="text-xs text-slate-500 dark:text-slate-400">
                  Record live telemetry sessions or load stored SQLite history frames to scrub 3D bridge behavior over time.
                </p>
              )}
            </div>
          )}

          {/* Component Inspector Drawer when any structural assembly is clicked in 3D */}
          {selectedComponentId && (
            <ComponentInspectorPanel
              componentId={selectedComponentId}
              sensors={sensors}
              readings={activeReadings}
              onSelectSensor={onSelectSensor}
              onClose={() => setSelectedComponentId(null)}
            />
          )}
        </div>

        {/* Hybrid Movable / Dockable Control Panel on Digital Twin */}
        {mode === 'digital-twin' && scenarioDrawerOpen && (
          controlPanelMode === 'docked' ? (
            <div className="xl:col-span-3">
              <ScenarioControlDrawer
                readings={activeReadings}
                allowFloating
                onTriggerBackendScenario={onTriggerScenario}
                onClose={() => setScenarioDrawerOpen(false)}
              />
            </div>
          ) : (
            <ScenarioControlDrawer
              readings={activeReadings}
              allowFloating
              onTriggerBackendScenario={onTriggerScenario}
              onClose={() => setScenarioDrawerOpen(false)}
            />
          )
        )}

        {mode === 'overview' && (
          <div className="xl:col-span-4 flex flex-col gap-3">
            <div className="flex items-center gap-1 rounded-xl border border-slate-200 dark:border-slate-800 bg-white dark:bg-slate-900 p-1.5">
              <button
                type="button"
                onClick={() => setOverviewSideTab('alerts')}
                className={`flex-1 py-1.5 px-3 rounded-lg text-xs font-medium cursor-pointer transition-colors ${
                  overviewSideTab === 'alerts'
                    ? 'bg-sky-600 text-white'
                    : 'text-slate-600 dark:text-slate-300 hover:bg-slate-100 dark:hover:bg-slate-800'
                }`}
              >
                Active Alerts ({openAlerts.length})
              </button>
              <button
                type="button"
                onClick={() => setOverviewSideTab('controls')}
                className={`flex-1 flex items-center justify-center gap-1.5 py-1.5 px-3 rounded-lg text-xs font-medium cursor-pointer transition-colors ${
                  overviewSideTab === 'controls'
                    ? 'bg-sky-600 text-white'
                    : 'text-slate-600 dark:text-slate-300 hover:bg-slate-100 dark:hover:bg-slate-800'
                }`}
              >
                <Sliders className="w-3.5 h-3.5" />
                Scenario Control
              </button>
            </div>

            {overviewSideTab === 'controls' ? (
              <ScenarioControlDrawer readings={activeReadings} compact />
            ) : (
              <div className="flex-1 flex flex-col justify-between gap-4">
                {/* Selected Sensor Card */}
                {selectedSensor && (
                  <div className="rounded-xl border border-slate-200 dark:border-slate-800 bg-white dark:bg-slate-900 p-4">
                    <div className="flex items-center justify-between">
                      <div>
                        <div className="text-xs font-mono text-slate-500 dark:text-slate-400">
                          {getSensorAlias(selectedSensor)} · {selectedSensor.sensor_id} · {selectedSensor.zone_id}
                        </div>
                        <h3 className="text-base font-display font-semibold text-slate-900 dark:text-slate-100 mt-0.5">
                          {selectedSensor.label}
                        </h3>
                      </div>
                      <span
                        className={`text-xs font-medium ${
                          selectedReading?.status === 'CRITICAL'
                            ? 'text-rose-600 dark:text-rose-400'
                            : selectedReading?.status === 'WARNING' || selectedReading?.status === 'STALE'
                            ? 'text-amber-600 dark:text-amber-400'
                            : 'text-emerald-600 dark:text-emerald-400'
                        }`}
                      >
                        {selectedReading?.status === 'CRITICAL'
                          ? '✖ Critical'
                          : selectedReading?.status === 'WARNING' || selectedReading?.status === 'STALE'
                          ? '▲ Warning'
                          : '● Nominal'}
                      </span>
                    </div>

                    <div className="mt-3 flex items-baseline justify-between border-t border-slate-100 dark:border-slate-800 pt-3">
                      <div>
                        <div className="text-2xl font-mono font-bold tabular-nums text-slate-900 dark:text-slate-100">
                          {selectedReading ? selectedReading.calibrated_value : '—'}{' '}
                          <span className="text-xs font-normal text-slate-500 dark:text-slate-400">
                            {selectedSensor.unit}
                          </span>
                        </div>
                        <div className="text-xs font-mono text-slate-500 dark:text-slate-400 mt-0.5">
                          Raw: {selectedReading ? `${selectedReading.raw_value} ${selectedSensor.raw_unit}` : '—'}
                        </div>
                      </div>
                      <div className="text-right text-xs text-slate-500 dark:text-slate-400 font-mono">
                        <div>
                          Warn: {selectedSensor.warn_threshold} {selectedSensor.unit}
                        </div>
                        <div>
                          Crit: {selectedSensor.crit_threshold} {selectedSensor.unit}
                        </div>
                      </div>
                    </div>
                  </div>
                )}

                {/* Open Alerts Queue Summary */}
                <div className="flex-1 rounded-xl border border-slate-200 dark:border-slate-800 bg-white dark:bg-slate-900 p-4 flex flex-col justify-between">
                  <div>
                    <div className="flex items-center justify-between mb-3">
                      <h3 className="text-sm font-display font-semibold text-slate-900 dark:text-slate-100">
                        Active Alerts
                      </h3>
                      <button
                        type="button"
                        onClick={onNavigateAlerts}
                        className="flex items-center gap-1 text-xs font-medium text-sky-600 dark:text-sky-400 hover:underline cursor-pointer whitespace-nowrap"
                      >
                        Open Alert Center
                        <ArrowRight className="w-3.5 h-3.5" />
                      </button>
                    </div>

                    {openAlerts.length === 0 ? (
                      <div className="py-6 text-center text-xs text-slate-500 dark:text-slate-400">
                        All bridge alerts are currently acknowledged.
                      </div>
                    ) : (
                      <div className="space-y-2.5">
                        {openAlerts.slice(0, 3).map((a) => (
                          <div
                            key={a.alert_id}
                            className="rounded-lg border border-slate-200 dark:border-slate-800 bg-slate-50 dark:bg-slate-950/60 p-3"
                          >
                            <div className="flex items-center justify-between text-xs">
                              <span
                                className={`font-semibold ${
                                  a.severity === 'CRITICAL'
                                    ? 'text-rose-600 dark:text-rose-400'
                                    : 'text-amber-600 dark:text-amber-400'
                                }`}
                              >
                                {a.severity === 'CRITICAL' ? '✖ CRITICAL' : '▲ WARNING'} · {a.alert_id}
                              </span>
                              <span className="font-mono text-slate-500 dark:text-slate-400">{a.source_mode}</span>
                            </div>
                            <div className="text-sm font-medium text-slate-900 dark:text-slate-100 mt-1">
                              {a.cause}
                            </div>
                            <div className="text-xs font-mono text-slate-600 dark:text-slate-400 mt-1">
                              {a.zone_id} · {a.value_display} (Limit {a.threshold_display})
                            </div>
                          </div>
                        ))}
                      </div>
                    )}
                  </div>

                  <button
                    type="button"
                    onClick={onNavigateAlerts}
                    className="mt-4 w-full py-2 px-4 rounded-lg bg-sky-600 hover:bg-sky-700 text-white text-xs font-semibold transition-colors cursor-pointer whitespace-nowrap"
                  >
                    Acknowledge & Inspect Alerts ({openAlerts.length})
                  </button>
                </div>
              </div>
            )}
          </div>
        )}
      </div>

      {/* 9-Sensor Spatial Strip */}
      <div className="rounded-xl border border-slate-200 dark:border-slate-800 bg-white dark:bg-slate-900 p-4">
        <div className="flex items-center justify-between mb-3">
          <h3 className="text-sm font-display font-semibold text-slate-900 dark:text-slate-100">
            9-Sensor Structural & Environmental Array
          </h3>
          <span className="text-xs text-slate-500 dark:text-slate-400">
            Click any node to highlight in 3D Digital Twin
          </span>
        </div>
        <div className="grid grid-cols-1 sm:grid-cols-2 md:grid-cols-3 xl:grid-cols-9 gap-2.5">
          {sensors.slice(0, 9).map((s) => {
            const r = readingMap.get(s.sensor_id);
            const active = selectedSensor?.sensor_id === s.sensor_id;
            const statusTone =
              r?.status === 'CRITICAL'
                ? 'text-rose-600 dark:text-rose-400'
                : r?.status === 'WARNING' || r?.status === 'STALE'
                ? 'text-amber-600 dark:text-amber-400'
                : 'text-emerald-600 dark:text-emerald-400';

            return (
              <button
                key={s.sensor_id}
                type="button"
                onClick={() => onSelectSensor(s.sensor_id)}
                className={`text-left rounded-lg border p-2.5 transition-colors cursor-pointer ${
                  active
                    ? 'border-sky-600 bg-sky-50/70 dark:bg-sky-950/40'
                    : 'border-slate-200 dark:border-slate-800 bg-slate-50/60 dark:bg-slate-950/50 hover:border-slate-300 dark:hover:border-slate-700'
                }`}
              >
                <div className="flex items-center justify-between text-[11px]">
                  <span className="font-mono font-semibold text-slate-700 dark:text-slate-300">
                    {getSensorAlias(s)}
                  </span>
                  <span className={statusTone}>
                    {r?.status === 'CRITICAL' ? '✖' : r?.status === 'WARNING' || r?.status === 'STALE' ? '▲' : '●'}
                  </span>
                </div>
                <div className="text-[11px] font-mono text-slate-500 dark:text-slate-400 truncate">
                  {s.sensor_id}
                </div>
                <div className="text-sm font-mono font-bold tabular-nums text-slate-900 dark:text-slate-100 mt-1">
                  {r ? r.calibrated_value : '—'}{' '}
                  <span className="text-[10px] font-normal text-slate-500">{s.unit}</span>
                </div>
              </button>
            );
          })}
        </div>
      </div>

      {/* Overview Bottom Status Tiles */}
      {mode === 'overview' && showBottomStatusTiles && (
        <div className="grid grid-cols-1 sm:grid-cols-2 lg:grid-cols-4 gap-4">
          <div className="rounded-xl border border-slate-200 dark:border-slate-800 bg-white dark:bg-slate-900 p-3.5 flex items-center justify-between">
            <div>
              <div className="text-[11px] text-slate-500 dark:text-slate-400">Data Source</div>
              <div className="text-xs font-mono font-semibold text-slate-900 dark:text-slate-100 mt-0.5">
                {isHardwareStream ? 'HARDWARE_MQTT (Certified)' : sourceMode === 'ALL' ? 'SIMULATION + HARDWARE' : sourceMode}
              </div>
            </div>
            <Cpu className="w-4 h-4 text-sky-600" />
          </div>

          <div className="rounded-xl border border-slate-200 dark:border-slate-800 bg-white dark:bg-slate-900 p-3.5 flex items-center justify-between">
            <div>
              <div className="text-[11px] text-slate-500 dark:text-slate-400">External Stream</div>
              <div
                className={`text-xs font-mono font-semibold mt-0.5 ${
                  mqttConnected ? 'text-emerald-600 dark:text-emerald-400' : 'text-sky-600 dark:text-sky-400'
                }`}
              >
                {mqttConnected ? 'MQTT Live Connected' : 'HTTP / SSE Auto-Stream'}
              </div>
            </div>
            <Radio className="w-4 h-4 text-emerald-600" />
          </div>

          <div className="rounded-xl border border-slate-200 dark:border-slate-800 bg-white dark:bg-slate-900 p-3.5 flex items-center justify-between">
            <div>
              <div className="text-[11px] text-slate-500 dark:text-slate-400">Simulation</div>
              <div className="text-xs font-mono font-semibold text-slate-900 dark:text-slate-100 mt-0.5">
                {activeScenario && timedStatus !== 'idle'
                  ? `${activeScenario.title} (${timedStatus})`
                  : `Active · ${playbackSpeed}x Speed`}
              </div>
            </div>
            <Waves className="w-4 h-4 text-amber-600" />
          </div>

          <div className="rounded-xl border border-slate-200 dark:border-slate-800 bg-white dark:bg-slate-900 p-3.5 flex items-center justify-between">
            <div>
              <div className="text-[11px] text-slate-500 dark:text-slate-400">System Health</div>
              <div className="text-xs font-mono font-semibold text-emerald-600 dark:text-emerald-400 mt-0.5">
                SQLite + SSE Healthy
              </div>
            </div>
            <ShieldCheck className="w-4 h-4 text-emerald-600" />
          </div>
        </div>
      )}

      {/* Quick Scenario Triggers on Overview */}
      {mode === 'overview' && (
        <div className="rounded-xl border border-slate-200 dark:border-slate-800 bg-white dark:bg-slate-900 p-4">
          <div className="flex items-center justify-between mb-3">
            <div>
              <h3 className="text-sm font-display font-semibold text-slate-900 dark:text-slate-100">
                Quick Incident & Pipeline Scenarios
              </h3>
              <p className="text-xs text-slate-500 dark:text-slate-400">
                Runs staged calibration, deduplication, AI/deterministic enrichment, and SQLite audit logging
              </p>
            </div>
          </div>
          <div className="grid grid-cols-1 md:grid-cols-2 xl:grid-cols-4 gap-3">
            {scenarios.slice(0, 4).map((sc) => (
              <div
                key={sc.id}
                className="rounded-lg border border-slate-200 dark:border-slate-800 bg-slate-50/60 dark:bg-slate-950/50 p-3.5 flex flex-col justify-between"
              >
                <div>
                  <div className="flex items-center justify-between text-xs text-slate-500 dark:text-slate-400">
                    <span className="font-mono">{sc.severity}</span>
                    {sc.id === 'monsoon-runoff' ? (
                      <Waves className="w-3.5 h-3.5 text-sky-600" />
                    ) : sc.id === 'freight-vibration' ? (
                      <AlertTriangle className="w-3.5 h-3.5 text-rose-600" />
                    ) : (
                      <Cpu className="w-3.5 h-3.5 text-amber-600" />
                    )}
                  </div>
                  <div className="text-sm font-semibold text-slate-900 dark:text-slate-100 mt-1">{sc.title}</div>
                  <p className="text-xs text-slate-600 dark:text-slate-400 mt-1 line-clamp-2">{sc.subtitle}</p>
                </div>
                <button
                  type="button"
                  disabled={isTriggering === sc.id}
                  onClick={() => onTriggerScenario(sc.id)}
                  className="mt-3 flex items-center justify-center gap-1.5 py-1.5 px-3 rounded-md border border-slate-300 dark:border-slate-700 bg-white dark:bg-slate-900 hover:bg-slate-100 dark:hover:bg-slate-800 text-xs font-medium text-slate-900 dark:text-slate-100 transition-colors cursor-pointer disabled:opacity-50"
                >
                  <Play className="w-3.5 h-3.5" />
                  {isTriggering === sc.id ? 'Running...' : 'Trigger Scenario'}
                </button>
              </div>
            ))}
          </div>
        </div>
      )}
      {confirmEscalateAlert && onEscalateNow && (
        <div className="fixed inset-0 z-50 flex items-center justify-center bg-black/60 p-4">
          <div className="w-full max-w-md rounded-xl border border-slate-200 dark:border-slate-800 bg-white dark:bg-slate-900 p-5 shadow-xl space-y-4">
            <h3 className="text-base font-display font-semibold text-slate-900 dark:text-slate-100">
              Confirm Managing-Team Escalation Email
            </h3>
            <p className="text-xs text-slate-600 dark:text-slate-400 leading-relaxed">
              Escalate alert <strong className="font-mono">{confirmEscalateAlert.alert_id}</strong> ({confirmEscalateAlert.cause}) on{' '}
              <span className="font-mono">{confirmEscalateAlert.zone_id}</span> and dispatch escalation email via connected Gmail &amp; management webhooks?
            </p>
            <div className="flex items-center justify-end gap-2">
              <button
                type="button"
                disabled={escalatingModalBusy}
                onClick={() => setConfirmEscalateAlert(null)}
                className="px-3.5 py-2 rounded-lg border border-slate-300 dark:border-slate-700 text-xs font-medium text-slate-700 dark:text-slate-300 cursor-pointer"
              >
                Cancel
              </button>
              <button
                type="button"
                disabled={escalatingModalBusy}
                onClick={async () => {
                  const target = confirmEscalateAlert;
                  setEscalatingModalBusy(true);
                  try {
                    await onEscalateNow(target.alert_id);
                  } finally {
                    setEscalatingModalBusy(false);
                    setConfirmEscalateAlert(null);
                  }
                }}
                className="px-4 py-2 rounded-lg bg-rose-600 hover:bg-rose-700 text-white text-xs font-semibold cursor-pointer disabled:opacity-50"
              >
                {escalatingModalBusy ? 'Escalating...' : 'Confirm & Escalate'}
              </button>
            </div>
          </div>
        </div>
      )}
    </div>
  );
};
