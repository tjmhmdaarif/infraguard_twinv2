import React, { useState } from 'react';
import {
  Clock,
  Download,
  FileText,
  Mail,
  Pause,
  Play,
  Plus,
  RotateCcw,
  ShieldCheck,
  Square,
  Trash2,
  X,
} from 'lucide-react';
import { BUILT_IN_TIMED_SCENARIOS, useScenarioStore } from '../store/scenarioStore';
import { useTwinStore } from '../store/twinStore';
import {
  BridgeModel,
  ComplianceReportRecord,
  PipelineStageTrace,
  ReportFormat,
  ScenarioDefinition,
  Severity,
  SourceMode,
  TimedScenarioConfig,
  WeatherCondition,
} from '../types/infraguard';

interface ScenariosAndComplianceViewProps {
  scenarios: ScenarioDefinition[];
  bridge: BridgeModel;
  complianceReports: ComplianceReportRecord[];
  onTriggerScenario: (scenarioId: string, sourceMode?: SourceMode) => Promise<{
    stages?: PipelineStageTrace[];
    digest?: { digestId: string; subject: string; text: string };
  }>;
  onGenerateDigestPreview: (sourceMode: SourceMode | 'ALL') => Promise<{
    digestId: string;
    subject: string;
    text: string;
  }>;
  onDispatchDigest: (sourceMode: SourceMode | 'ALL', sendLive: boolean) => Promise<void>;
  onExportCompliance: (params: {
    source_mode: SourceMode | 'ALL';
    bridge_id?: string | 'ALL';
    zone_filter: string;
    format: ReportFormat;
    period_hours: number;
  }) => Promise<void>;
  isTriggering: string | null;
  gmailConnected: boolean;
}

function formatClock(sec: number) {
  const m = Math.floor(sec / 60).toString().padStart(2, '0');
  const s = Math.floor(sec % 60).toString().padStart(2, '0');
  return `${m}:${s}`;
}

function getExpectedVehicleRuleBadge(sc: { id: string; weather?: string; readingsEnvelope?: { az?: number; disp?: number; tilt?: number } }) {
  const id = sc.id.toLowerCase();
  if (id.includes('maintenance')) return { label: 'Rule: Maintenance Lock (Closed)', color: 'text-rose-600 dark:text-rose-400' };
  if (
    id.includes('displacement') ||
    id.includes('structural') ||
    (sc.readingsEnvelope && ((sc.readingsEnvelope.disp ?? 0) >= 52 || (sc.readingsEnvelope.tilt ?? 0) >= 1.5))
  ) {
    return { label: 'Rule: Bridge Closed (No Vehicles)', color: 'text-rose-600 dark:text-rose-400' };
  }
  if (
    id.includes('cyclone') ||
    id.includes('heavy-rain') ||
    id.includes('storm') ||
    sc.weather === 'CYCLONE' ||
    sc.weather === 'HEAVY_RAIN'
  ) {
    return { label: 'Rule: Emergency Vehicles Only', color: 'text-orange-600 dark:text-orange-400' };
  }
  if (
    id.includes('vibration') ||
    id.includes('heavy-traffic') ||
    id.includes('overload') ||
    (sc.readingsEnvelope && (sc.readingsEnvelope.az ?? 0) >= 2.2)
  ) {
    return { label: 'Rule: Light Vehicles Only', color: 'text-amber-600 dark:text-amber-400' };
  }
  return { label: 'Rule: All Vehicles Permitted', color: 'text-emerald-600 dark:text-emerald-400' };
}

export const ScenariosAndComplianceView: React.FC<ScenariosAndComplianceViewProps> = ({
  scenarios,
  bridge,
  complianceReports,
  onTriggerScenario,
  onGenerateDigestPreview,
  onDispatchDigest,
  onExportCompliance,
  isTriggering,
  gmailConnected,
}) => {
  const [scenarioSource, setScenarioSource] = useState<SourceMode>('SIMULATION');
  const [lastStages, setLastStages] = useState<PipelineStageTrace[]>([]);
  const [digestPreview, setDigestPreview] = useState<{ digestId: string; subject: string; text: string } | null>(null);
  const [confirmDigestSend, setConfirmDigestSend] = useState(false);

  const [reportSource, setReportSource] = useState<SourceMode | 'ALL'>('ALL');
  const [reportBridgeScope, setReportBridgeScope] = useState<string>('SELECTED');
  const [reportZone, setReportZone] = useState<string>('ALL');
  const [reportFormat, setReportFormat] = useState<ReportFormat>('CSV');
  const [periodHours, setPeriodHours] = useState<number>(24);
  const [exporting, setExporting] = useState(false);

  // Custom Scenario Builder modal state
  const [builderOpen, setBuilderOpen] = useState(false);
  const [cTitle, setCTitle] = useState('Monsoon Axle Overload Test');
  const [cSeverity, setCSeverity] = useState<Severity>('CRITICAL');
  const [cDuration, setCDuration] = useState(35);
  const [cWeather, setCWeather] = useState<WeatherCondition>('HEAVY_RAIN');
  const [cFlood, setCFlood] = useState(72);
  const [cTraffic, setCTraffic] = useState(0.85);
  const [cRainAdc, setCRainAdc] = useState(180);
  const [cAz, setCAz] = useState(4.4);
  const [cTension, setCTension] = useState(4850);

  const {
    customScenarios,
    activeScenario,
    status: timedStatus,
    elapsedSec,
    emittedTicks,
    startTimedScenario,
    pauseTimedScenario,
    resumeTimedScenario,
    stopTimedScenario,
    resetTimedScenario,
    addCustomScenario,
    removeCustomScenario,
  } = useScenarioStore();

  const { applyScenarioEnvironment } = useTwinStore();

  const handleInstantRun = async (id: string) => {
    const res = await onTriggerScenario(id, scenarioSource);
    if (res?.stages) setLastStages(res.stages);
    if (res?.digest) setDigestPreview(res.digest);
  };

  const handleStartTimed = (sc: TimedScenarioConfig) => {
    applyScenarioEnvironment({
      weather: sc.weather,
      floodLevel: Math.max(20, Math.round(sc.floodLevel * 0.45)),
      trafficDensity: sc.trafficDensity,
    });
    startTimedScenario(sc);
  };

  const handleCreateCustom = (e: React.FormEvent) => {
    e.preventDefault();
    const id = `custom-${Date.now().toString().slice(-5)}`;
    const newScenario: TimedScenarioConfig = {
      id,
      title: cTitle.trim() || 'Custom Bridge Scenario',
      subtitle: `${cWeather} · Flood ${cFlood}% · Traffic ${Math.round(cTraffic * 100)}%`,
      summary: `User-configured ${cDuration}s scenario driving RAIN ADC ${cRainAdc}, AZ ${cAz} m/s², and stay tension ${cTension} kN.`,
      severity: cSeverity,
      durationSec: Math.max(10, Math.min(300, cDuration)),
      weather: cWeather,
      floodLevel: cFlood,
      trafficDensity: cTraffic,
      readingsEnvelope: {
        temp: 29.5,
        hum: cWeather === 'CLEAR' ? 68 : 92,
        rainAdc: cRainAdc,
        ax: Number((cAz * 0.65).toFixed(2)),
        ay: Number((cAz * 0.45).toFixed(2)),
        az: cAz,
        tension: cTension,
        disp: 34,
        tilt: cFlood > 70 ? 0.95 : 0.3,
      },
      isCustom: true,
    };
    addCustomScenario(newScenario);
    setBuilderOpen(false);
  };

  const handlePreviewDigest = async () => {
    const res = await onGenerateDigestPreview(reportSource);
    setDigestPreview(res);
  };

  const handleExport = async () => {
    setExporting(true);
    try {
      await onExportCompliance({
        source_mode: reportSource,
        bridge_id: reportBridgeScope === 'ALL' ? 'ALL' : bridge.bridge_id,
        zone_filter: reportZone,
        format: reportFormat,
        period_hours: periodHours,
      });
    } finally {
      setExporting(false);
    }
  };

  const allTimedScenarios = [...BUILT_IN_TIMED_SCENARIOS, ...customScenarios];

  const scrollToSection = (sectionId: string) => {
    const el = document.getElementById(sectionId);
    if (el) el.scrollIntoView({ behavior: 'smooth', block: 'start' });
  };

  return (
    <div className="space-y-6">
      {/* Smooth Section Quick-Jump Bar */}
      <div className="md:sticky md:top-16 z-10 rounded-xl border border-slate-200 dark:border-slate-800 bg-white dark:bg-slate-900 px-3 sm:px-4 py-2.5 flex flex-wrap items-center justify-between gap-2 shadow-sm">
        <div className="flex items-center gap-1.5 text-xs overflow-x-auto max-w-full pb-0.5">
          <span className="font-mono text-[11px] uppercase tracking-wide text-slate-400 mr-1 shrink-0">Jump To:</span>
          {[
            { id: 'sec-presets', label: `Presets (${allTimedScenarios.length})` },
            { id: 'sec-single-burst', label: `Single Burst (${scenarios.length})` },
            { id: 'sec-digest', label: 'Compliance Digest' },
            { id: 'sec-report-builder', label: 'Report Builder' },
          ].map((sec) => (
            <button
              key={sec.id}
              type="button"
              onClick={() => scrollToSection(sec.id)}
              className="px-2.5 py-1.5 rounded-md border border-slate-200 dark:border-slate-700 hover:bg-slate-100 dark:hover:bg-slate-800 text-slate-700 dark:text-slate-200 font-medium cursor-pointer whitespace-nowrap shrink-0"
            >
              {sec.label}
            </button>
          ))}
        </div>
        <div className="text-[11px] font-mono text-slate-500 dark:text-slate-400">
          Auto-coupled to 3D LED Gantry, Boom Barriers &amp; Vehicle Rules
        </div>
      </div>
      {/* Active Timed Scenario Timeline Bar */}
      {activeScenario && timedStatus !== 'idle' && (
        <div className="rounded-xl border border-sky-500/50 bg-sky-50/50 dark:bg-sky-950/30 p-4 space-y-3">
          <div className="flex flex-wrap items-center justify-between gap-3">
            <div>
              <div className="flex items-center gap-2 text-xs font-mono">
                <span className="font-semibold text-sky-700 dark:text-sky-300 uppercase">
                  Timed Run · {timedStatus}
                </span>
                <span className="text-slate-400">·</span>
                <span className="text-slate-600 dark:text-slate-400">{emittedTicks} telemetry snapshots synced</span>
              </div>
              <h3 className="text-base font-display font-semibold text-slate-900 dark:text-slate-100 mt-0.5">
                {activeScenario.title}
              </h3>
            </div>
            <div className="flex items-center gap-2">
              {timedStatus === 'running' ? (
                <button
                  type="button"
                  onClick={pauseTimedScenario}
                  className="flex items-center gap-1.5 px-3 py-1.5 rounded-lg bg-amber-600 hover:bg-amber-700 text-white text-xs font-semibold cursor-pointer"
                >
                  <Pause className="w-3.5 h-3.5" />
                  Pause
                </button>
              ) : timedStatus === 'paused' ? (
                <button
                  type="button"
                  onClick={resumeTimedScenario}
                  className="flex items-center gap-1.5 px-3 py-1.5 rounded-lg bg-sky-600 hover:bg-sky-700 text-white text-xs font-semibold cursor-pointer"
                >
                  <Play className="w-3.5 h-3.5" />
                  Resume
                </button>
              ) : (
                <button
                  type="button"
                  onClick={() => handleStartTimed(activeScenario)}
                  className="flex items-center gap-1.5 px-3 py-1.5 rounded-lg bg-sky-600 hover:bg-sky-700 text-white text-xs font-semibold cursor-pointer"
                >
                  <Play className="w-3.5 h-3.5" />
                  Replay
                </button>
              )}
              <button
                type="button"
                onClick={resetTimedScenario}
                className="flex items-center gap-1 px-2.5 py-1.5 rounded-lg border border-slate-300 dark:border-slate-700 text-xs font-medium text-slate-700 dark:text-slate-200 cursor-pointer"
              >
                <RotateCcw className="w-3.5 h-3.5" />
                Reset
              </button>
              <button
                type="button"
                onClick={stopTimedScenario}
                className="flex items-center gap-1 px-2.5 py-1.5 rounded-lg border border-rose-300 dark:border-rose-800 text-xs font-medium text-rose-600 dark:text-rose-400 cursor-pointer"
              >
                <Square className="w-3.5 h-3.5" />
                Stop
              </button>
            </div>
          </div>

          <div className="flex items-center gap-3">
            <span className="text-xs font-mono tabular-nums text-slate-600 dark:text-slate-300">
              {formatClock(elapsedSec)}
            </span>
            <div className="flex-1 h-2.5 rounded-full bg-slate-200 dark:bg-slate-800 overflow-hidden">
              <div
                className="h-full bg-sky-600 transition-all"
                style={{ width: `${Math.round((elapsedSec / Math.max(1, activeScenario.durationSec)) * 100)}%` }}
              />
            </div>
            <span className="text-xs font-mono tabular-nums text-slate-600 dark:text-slate-300">
              {formatClock(activeScenario.durationSec)}
            </span>
          </div>
        </div>
      )}

      {/* Timed + Custom Scenario Library */}
      <div id="sec-presets" className="scroll-mt-28 rounded-xl border border-slate-200 dark:border-slate-800 bg-white dark:bg-slate-900 p-5 space-y-4">
        <div className="flex flex-wrap items-center justify-between gap-3">
          <div>
            <h2 className="text-lg font-display font-semibold text-slate-900 dark:text-slate-100">
              Scenario Presets &amp; Timed Simulation Library ({allTimedScenarios.length} Scenarios)
            </h2>
            <p className="text-xs text-slate-500 dark:text-slate-400">
              Ramps 3D weather, river flood stage, vehicle routing gates, and traffic load while emitting tagged SIMULATION packets to SQLite
            </p>
          </div>
          <button
            type="button"
            onClick={() => setBuilderOpen(true)}
            className="flex items-center gap-1.5 px-3.5 py-2 rounded-lg bg-sky-600 hover:bg-sky-700 text-white text-xs font-semibold cursor-pointer whitespace-nowrap"
          >
            <Plus className="w-3.5 h-3.5" />
            Create Scenario
          </button>
        </div>

        <div className="grid grid-cols-1 md:grid-cols-2 lg:grid-cols-3 gap-4">
          {allTimedScenarios.map((sc) => {
            const isThisActive = activeScenario?.id === sc.id && timedStatus !== 'idle';
            const instantMatch = scenarios.find((b) => b.id === sc.id);
            const ruleBadge = getExpectedVehicleRuleBadge(sc);

            return (
              <div
                key={sc.id}
                className={`cv-auto min-w-0 rounded-xl border p-4 flex flex-col justify-between ${
                  isThisActive
                    ? 'border-sky-500 bg-sky-50/40 dark:bg-sky-950/30'
                    : 'border-slate-200 dark:border-slate-800 bg-slate-50/70 dark:bg-slate-950/60'
                }`}
              >
                <div>
                  <div className="flex items-center justify-between text-xs font-mono text-slate-500 dark:text-slate-400">
                    <span>
                      {sc.weather} · Flood {sc.floodLevel}% · <Clock className="inline w-3 h-3 mr-0.5" />
                      {sc.durationSec}s
                    </span>
                    <span
                      className={
                        sc.severity === 'CRITICAL'
                          ? 'text-rose-600 dark:text-rose-400 font-semibold'
                          : 'text-amber-600 dark:text-amber-400 font-semibold'
                      }
                    >
                      {sc.severity}
                    </span>
                  </div>
                  <h3 className="text-sm font-display font-semibold text-slate-900 dark:text-slate-100 mt-1">
                    {sc.title}
                  </h3>
                  <div className={`text-[11px] font-mono font-semibold mt-1 ${ruleBadge.color}`}>
                    {ruleBadge.label}
                  </div>
                  <p className="text-xs text-slate-600 dark:text-slate-400 mt-1 leading-relaxed">{sc.summary}</p>
                </div>

                <div className="mt-4 flex flex-wrap items-center gap-2">
                  <button
                    type="button"
                    onClick={() => handleStartTimed(sc)}
                    className="flex-1 flex items-center justify-center gap-1.5 py-2 px-3 rounded-lg bg-sky-600 hover:bg-sky-700 text-white text-xs font-semibold transition-colors cursor-pointer"
                  >
                    <Play className="w-3.5 h-3.5" />
                    {isThisActive ? 'Restart Timed Run' : 'Start Timed Run'}
                  </button>
                  {instantMatch && (
                    <button
                      type="button"
                      disabled={isTriggering === sc.id}
                      onClick={() => handleInstantRun(sc.id)}
                      className="px-3 py-2 rounded-lg border border-slate-300 dark:border-slate-700 bg-white dark:bg-slate-900 hover:bg-slate-100 dark:hover:bg-slate-800 text-xs font-medium text-slate-800 dark:text-slate-200 cursor-pointer disabled:opacity-50"
                    >
                      {isTriggering === sc.id ? 'Running...' : 'Instant Burst'}
                    </button>
                  )}
                  {sc.isCustom && (
                    <button
                      type="button"
                      onClick={() => removeCustomScenario(sc.id)}
                      className="p-2 rounded-lg border border-rose-300 dark:border-rose-900 text-rose-600 dark:text-rose-400 hover:bg-rose-50 dark:hover:bg-rose-950/40 cursor-pointer"
                      aria-label="Delete custom scenario"
                    >
                      <Trash2 className="w-3.5 h-3.5" />
                    </button>
                  )}
                </div>
              </div>
            );
          })}
        </div>
      </div>

      {/* Built-In Instant Fault & Digest Pipeline Runner */}
      <div id="sec-single-burst" className="scroll-mt-28 rounded-xl border border-slate-200 dark:border-slate-800 bg-white dark:bg-slate-900 p-5 space-y-4">
        <div className="flex flex-wrap items-center justify-between gap-3">
          <div>
            <h2 className="text-base font-display font-semibold text-slate-900 dark:text-slate-100">
              Single-Burst Staged Pipeline Injection
            </h2>
            <p className="text-xs text-slate-500 dark:text-slate-400">
              Executes calibration, deduplication, AI/deterministic enrichment, and SQLite audit trace in one shot
            </p>
          </div>
          <div className="flex items-center gap-2">
            <span className="text-xs text-slate-500 dark:text-slate-400">Tag Run As</span>
            <select
              value={scenarioSource}
              onChange={(e) => setScenarioSource(e.target.value as SourceMode)}
              className="rounded-lg border border-slate-300 dark:border-slate-700 bg-slate-50 dark:bg-slate-950 px-3 py-1.5 text-xs text-slate-900 dark:text-slate-100"
            >
              <option value="SIMULATION">SIMULATION (Illustrative)</option>
              <option value="DEMO">DEMO (Illustrative)</option>
              <option value="HARDWARE_MQTT">HARDWARE_MQTT (Live Profile Test)</option>
            </select>
          </div>
        </div>

        <div className="grid grid-cols-1 md:grid-cols-2 lg:grid-cols-4 gap-3">
          {scenarios.map((sc) => (
            <button
              key={sc.id}
              type="button"
              disabled={isTriggering === sc.id}
              onClick={() => handleInstantRun(sc.id)}
              className="cv-auto min-w-0 text-left rounded-lg border border-slate-200 dark:border-slate-800 bg-slate-50/70 dark:bg-slate-950/60 hover:border-sky-500 p-3.5 transition-colors cursor-pointer disabled:opacity-50"
            >
              <div className="text-[11px] font-mono text-slate-500 dark:text-slate-400">{sc.severity}</div>
              <div className="text-xs font-semibold text-slate-900 dark:text-slate-100 mt-1">{sc.title}</div>
              <div className="mt-2 text-[11px] font-medium text-sky-600 dark:text-sky-400">
                {isTriggering === sc.id ? 'Executing Pipeline...' : 'Run Single Burst →'}
              </div>
            </button>
          ))}
        </div>

        {lastStages.length > 0 && (
          <div className="rounded-lg border border-slate-200 dark:border-slate-800 bg-slate-50 dark:bg-slate-950 p-3.5">
            <div className="text-xs font-semibold text-slate-800 dark:text-slate-200 mb-2">
              Last Pipeline Execution Trace
            </div>
            <div className="space-y-1.5">
              {lastStages.map((st, idx) => (
                <div key={idx} className="flex flex-wrap items-center justify-between text-xs font-mono">
                  <span className="text-slate-700 dark:text-slate-300">{st.stage}</span>
                  <span className="text-slate-500 dark:text-slate-400">
                    [{st.status}] {st.detail}
                  </span>
                </div>
              ))}
            </div>
          </div>
        )}
      </div>

      {/* GITAUTO Batched Digest Preview & Dispatch */}
      <div id="sec-digest" className="scroll-mt-28 rounded-xl border border-slate-200 dark:border-slate-800 bg-white dark:bg-slate-900 p-5 space-y-4">
        <div className="flex flex-wrap items-center justify-between gap-3">
          <div>
            <h2 className="text-base font-display font-semibold text-slate-900 dark:text-slate-100">
              GITAUTO-Style Batched Compliance Digest
            </h2>
            <p className="text-xs text-slate-500 dark:text-slate-400">
              Count header + structured Source/Zone, Impact, Action, Reference Link, and Verdict blocks separated by ---
            </p>
          </div>
          <div className="flex items-center gap-2">
            <button
              type="button"
              onClick={handlePreviewDigest}
              className="flex items-center gap-1.5 px-3 py-1.5 rounded-lg border border-slate-300 dark:border-slate-700 text-xs font-medium text-slate-800 dark:text-slate-200 hover:bg-slate-100 dark:hover:bg-slate-800 cursor-pointer"
            >
              <FileText className="w-3.5 h-3.5" />
              Generate Digest Preview
            </button>
            <button
              type="button"
              onClick={() => setConfirmDigestSend(true)}
              className="flex items-center gap-1.5 px-3 py-1.5 rounded-lg bg-sky-600 hover:bg-sky-700 text-white text-xs font-semibold cursor-pointer"
            >
              <Mail className="w-3.5 h-3.5" />
              Dispatch Digest
            </button>
          </div>
        </div>

        {digestPreview && (
          <div className="space-y-2">
            <div className="text-xs font-mono font-semibold text-slate-700 dark:text-slate-300">
              Subject: {digestPreview.subject}
            </div>
            <pre className="rounded-lg border border-slate-200 dark:border-slate-800 bg-slate-50 dark:bg-slate-950 p-4 text-xs font-mono whitespace-pre-wrap text-slate-800 dark:text-slate-200 max-h-72 overflow-y-auto">
              {digestPreview.text}
            </pre>
          </div>
        )}
      </div>

      {/* Automated Compliance Report Builder & Exporter */}
      <div id="sec-report-builder" className="scroll-mt-28 rounded-xl border border-slate-200 dark:border-slate-800 bg-white dark:bg-slate-900 p-5 space-y-4">
        <div className="flex items-center justify-between">
          <div>
            <h2 className="text-base font-display font-semibold text-slate-900 dark:text-slate-100">
              Automated Compliance Report Builder
            </h2>
            <p className="text-xs text-slate-500 dark:text-slate-400">
              Clearly distinguishes certified HARDWARE_MQTT telemetry from illustrative SIMULATION / DEMO records
            </p>
          </div>
          <ShieldCheck className="w-5 h-5 text-emerald-600" />
        </div>

        <div className="grid grid-cols-1 sm:grid-cols-2 lg:grid-cols-6 gap-3 items-end">
          <div>
            <label className="block text-[11px] font-medium text-slate-600 dark:text-slate-400 mb-1">
              Bridge Scope
            </label>
            <select
              value={reportBridgeScope}
              onChange={(e) => setReportBridgeScope(e.target.value)}
              className="w-full rounded-lg border border-slate-300 dark:border-slate-700 bg-slate-50 dark:bg-slate-950 px-3 py-2 text-xs text-slate-900 dark:text-slate-100"
            >
              <option value="SELECTED">{bridge.bridge_id} (Active)</option>
              <option value="ALL">All Bridges</option>
            </select>
          </div>

          <div>
            <label className="block text-[11px] font-medium text-slate-600 dark:text-slate-400 mb-1">
              Source Scope
            </label>
            <select
              value={reportSource}
              onChange={(e) => setReportSource(e.target.value as SourceMode | 'ALL')}
              className="w-full rounded-lg border border-slate-300 dark:border-slate-700 bg-slate-50 dark:bg-slate-950 px-3 py-2 text-xs text-slate-900 dark:text-slate-100"
            >
              <option value="ALL">ALL (Mixed · Illustrative)</option>
              <option value="HARDWARE_MQTT">HARDWARE_MQTT (Certified)</option>
              <option value="SIMULATION">SIMULATION (Illustrative)</option>
              <option value="DEMO">DEMO (Illustrative)</option>
            </select>
          </div>

          <div>
            <label className="block text-[11px] font-medium text-slate-600 dark:text-slate-400 mb-1">
              Zone Filter
            </label>
            <select
              value={reportZone}
              onChange={(e) => setReportZone(e.target.value)}
              className="w-full rounded-lg border border-slate-300 dark:border-slate-700 bg-slate-50 dark:bg-slate-950 px-3 py-2 text-xs text-slate-900 dark:text-slate-100"
            >
              <option value="ALL">All Bridge Zones</option>
              {bridge.zones.map((z) => (
                <option key={z} value={z}>
                  {z}
                </option>
              ))}
            </select>
          </div>

          <div>
            <label className="block text-[11px] font-medium text-slate-600 dark:text-slate-400 mb-1">
              Window (Hours)
            </label>
            <input
              type="number"
              min={1}
              max={720}
              value={periodHours}
              onChange={(e) => setPeriodHours(Number(e.target.value) || 24)}
              className="w-full rounded-lg border border-slate-300 dark:border-slate-700 bg-slate-50 dark:bg-slate-950 px-3 py-2 text-xs font-mono text-slate-900 dark:text-slate-100"
            />
          </div>

          <div>
            <label className="block text-[11px] font-medium text-slate-600 dark:text-slate-400 mb-1">
              Export Format
            </label>
            <select
              value={reportFormat}
              onChange={(e) => setReportFormat(e.target.value as ReportFormat)}
              className="w-full rounded-lg border border-slate-300 dark:border-slate-700 bg-slate-50 dark:bg-slate-950 px-3 py-2 text-xs text-slate-900 dark:text-slate-100"
            >
              <option value="CSV">CSV Audit Sheet</option>
              <option value="JSON">JSON Structured Packet</option>
              <option value="SUMMARY">Formatted Summary TXT</option>
            </select>
          </div>

          <button
            type="button"
            disabled={exporting}
            onClick={handleExport}
            className="flex items-center justify-center gap-1.5 py-2 px-4 rounded-lg bg-emerald-600 hover:bg-emerald-700 text-white text-xs font-semibold transition-colors cursor-pointer disabled:opacity-50"
          >
            <Download className="w-3.5 h-3.5" />
            {exporting ? 'Generating...' : 'Generate & Download'}
          </button>
        </div>

        {complianceReports.length > 0 && (
          <div className="overflow-x-auto border-t border-slate-100 dark:border-slate-800 pt-3">
            <table className="w-full text-left text-xs">
              <thead className="text-slate-500 dark:text-slate-400 border-b border-slate-100 dark:border-slate-800">
                <tr>
                  <th className="py-2 pr-4 font-medium">Report ID</th>
                  <th className="py-2 pr-4 font-medium">Generated</th>
                  <th className="py-2 pr-4 font-medium">Source Scope</th>
                  <th className="py-2 pr-4 font-medium">Zone</th>
                  <th className="py-2 pr-4 font-medium">Format</th>
                  <th className="py-2 font-medium">Certification</th>
                </tr>
              </thead>
              <tbody className="divide-y divide-slate-100 dark:divide-slate-800">
                {complianceReports.slice(0, 8).map((r) => (
                  <tr key={r.report_id}>
                    <td className="py-2 pr-4 font-mono font-semibold text-slate-900 dark:text-slate-100">
                      {r.report_id}
                    </td>
                    <td className="py-2 pr-4 font-mono text-slate-500 dark:text-slate-400">
                      {new Date(r.generated_at).toLocaleString()}
                    </td>
                    <td className="py-2 pr-4 font-mono">{r.source_mode}</td>
                    <td className="py-2 pr-4 font-mono">{r.zone_filter}</td>
                    <td className="py-2 pr-4 font-mono">{r.format}</td>
                    <td className="py-2 font-mono">
                      <span className={r.certified ? 'text-emerald-600 dark:text-emerald-400' : 'text-amber-600 dark:text-amber-400'}>
                        {r.certified ? 'CERTIFIED HARDWARE' : 'ILLUSTRATIVE / NON-CERTIFIED'}
                      </span>
                    </td>
                  </tr>
                ))}
              </tbody>
            </table>
          </div>
        )}
      </div>

      {/* Custom Scenario Builder Modal */}
      {builderOpen && (
        <div className="fixed inset-0 z-50 flex items-center justify-center bg-black/60 p-4">
          <form
            onSubmit={handleCreateCustom}
            className="w-full max-w-lg rounded-xl border border-slate-200 dark:border-slate-800 bg-white dark:bg-slate-900 p-5 shadow-xl space-y-4"
          >
            <div className="flex items-center justify-between">
              <h3 className="text-base font-display font-semibold text-slate-900 dark:text-slate-100">
                Create Custom Bridge Scenario
              </h3>
              <button type="button" onClick={() => setBuilderOpen(false)} className="text-slate-400 hover:text-slate-700 cursor-pointer">
                <X className="w-4 h-4" />
              </button>
            </div>

            <div className="grid grid-cols-1 sm:grid-cols-2 gap-3 text-xs">
              <div className="sm:col-span-2">
                <label className="block font-medium text-slate-600 dark:text-slate-400 mb-1">Scenario Title</label>
                <input
                  type="text"
                  required
                  value={cTitle}
                  onChange={(e) => setCTitle(e.target.value)}
                  className="w-full rounded-lg border border-slate-300 dark:border-slate-700 bg-slate-50 dark:bg-slate-950 px-3 py-2 text-slate-900 dark:text-slate-100"
                />
              </div>

              <div>
                <label className="block font-medium text-slate-600 dark:text-slate-400 mb-1">Severity</label>
                <select
                  value={cSeverity}
                  onChange={(e) => setCSeverity(e.target.value as Severity)}
                  className="w-full rounded-lg border border-slate-300 dark:border-slate-700 bg-slate-50 dark:bg-slate-950 px-3 py-2"
                >
                  <option value="CRITICAL">CRITICAL</option>
                  <option value="WARNING">WARNING</option>
                </select>
              </div>

              <div>
                <label className="block font-medium text-slate-600 dark:text-slate-400 mb-1">Duration (seconds)</label>
                <input
                  type="number"
                  min={10}
                  max={300}
                  value={cDuration}
                  onChange={(e) => setCDuration(Number(e.target.value) || 35)}
                  className="w-full rounded-lg border border-slate-300 dark:border-slate-700 bg-slate-50 dark:bg-slate-950 px-3 py-2 font-mono"
                />
              </div>

              <div>
                <label className="block font-medium text-slate-600 dark:text-slate-400 mb-1">3D Weather</label>
                <select
                  value={cWeather}
                  onChange={(e) => setCWeather(e.target.value as WeatherCondition)}
                  className="w-full rounded-lg border border-slate-300 dark:border-slate-700 bg-slate-50 dark:bg-slate-950 px-3 py-2"
                >
                  <option value="CLEAR">CLEAR</option>
                  <option value="RAIN">RAIN</option>
                  <option value="HEAVY_RAIN">HEAVY_RAIN</option>
                  <option value="FOG">FOG</option>
                  <option value="CYCLONE">CYCLONE</option>
                </select>
              </div>

              <div>
                <label className="block font-medium text-slate-600 dark:text-slate-400 mb-1">Flood Stage (%)</label>
                <input
                  type="number"
                  min={0}
                  max={100}
                  value={cFlood}
                  onChange={(e) => setCFlood(Number(e.target.value) || 0)}
                  className="w-full rounded-lg border border-slate-300 dark:border-slate-700 bg-slate-50 dark:bg-slate-950 px-3 py-2 font-mono"
                />
              </div>

              <div>
                <label className="block font-medium text-slate-600 dark:text-slate-400 mb-1">Traffic Density (0.1–1.0)</label>
                <input
                  type="number"
                  step={0.05}
                  min={0.1}
                  max={1}
                  value={cTraffic}
                  onChange={(e) => setCTraffic(Number(e.target.value) || 0.5)}
                  className="w-full rounded-lg border border-slate-300 dark:border-slate-700 bg-slate-50 dark:bg-slate-950 px-3 py-2 font-mono"
                />
              </div>

              <div>
                <label className="block font-medium text-slate-600 dark:text-slate-400 mb-1">Target RAIN ADC (0–1023)</label>
                <input
                  type="number"
                  min={0}
                  max={1100}
                  value={cRainAdc}
                  onChange={(e) => setCRainAdc(Number(e.target.value) || 1023)}
                  className="w-full rounded-lg border border-slate-300 dark:border-slate-700 bg-slate-50 dark:bg-slate-950 px-3 py-2 font-mono"
                />
              </div>

              <div>
                <label className="block font-medium text-slate-600 dark:text-slate-400 mb-1">Vertical Accel AZ (m/s²)</label>
                <input
                  type="number"
                  step={0.1}
                  min={0}
                  max={12}
                  value={cAz}
                  onChange={(e) => setCAz(Number(e.target.value) || 0.5)}
                  className="w-full rounded-lg border border-slate-300 dark:border-slate-700 bg-slate-50 dark:bg-slate-950 px-3 py-2 font-mono"
                />
              </div>

              <div>
                <label className="block font-medium text-slate-600 dark:text-slate-400 mb-1">Stay Cable Tension (kN)</label>
                <input
                  type="number"
                  min={2000}
                  max={6500}
                  value={cTension}
                  onChange={(e) => setCTension(Number(e.target.value) || 3200)}
                  className="w-full rounded-lg border border-slate-300 dark:border-slate-700 bg-slate-50 dark:bg-slate-950 px-3 py-2 font-mono"
                />
              </div>
            </div>

            <div className="flex items-center justify-end gap-2 pt-2">
              <button
                type="button"
                onClick={() => setBuilderOpen(false)}
                className="px-3.5 py-2 rounded-lg border border-slate-300 dark:border-slate-700 text-xs font-medium cursor-pointer"
              >
                Cancel
              </button>
              <button
                type="submit"
                className="px-4 py-2 rounded-lg bg-sky-600 hover:bg-sky-700 text-white text-xs font-semibold cursor-pointer"
              >
                Save Custom Scenario
              </button>
            </div>
          </form>
        </div>
      )}

      {/* Confirm Digest Dispatch Modal */}
      {confirmDigestSend && (
        <div className="fixed inset-0 z-50 flex items-center justify-center bg-black/60 p-4">
          <div className="w-full max-w-md rounded-xl border border-slate-200 dark:border-slate-800 bg-white dark:bg-slate-900 p-5 shadow-xl space-y-4">
            <h3 className="text-base font-display font-semibold text-slate-900 dark:text-slate-100">
              Confirm Compliance Digest Dispatch
            </h3>
            <p className="text-xs text-slate-600 dark:text-slate-400 leading-relaxed">
              Send the batched digest for source filter <strong>{reportSource}</strong>?{' '}
              {gmailConnected && reportSource === 'HARDWARE_MQTT'
                ? 'This will email the assigned handler for this digest using your authorized email transport (Shared SMTP or Gmail).'
                : 'Non-hardware or unauthenticated runs will be logged safely in the isolated test/DRY_RUN delivery ledger.'}
            </p>
            <div className="flex items-center justify-end gap-2">
              <button
                type="button"
                onClick={() => setConfirmDigestSend(false)}
                className="px-3.5 py-2 rounded-lg border border-slate-300 dark:border-slate-700 text-xs font-medium text-slate-700 dark:text-slate-300 cursor-pointer"
              >
                Cancel
              </button>
              <button
                type="button"
                onClick={async () => {
                  setConfirmDigestSend(false);
                  await onDispatchDigest(reportSource, gmailConnected && reportSource === 'HARDWARE_MQTT');
                }}
                className="px-4 py-2 rounded-lg bg-sky-600 hover:bg-sky-700 text-white text-xs font-semibold cursor-pointer"
              >
                Confirm & Send Digest
              </button>
            </div>
          </div>
        </div>
      )}
    </div>
  );
};
