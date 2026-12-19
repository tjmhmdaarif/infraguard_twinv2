import React from 'react';
import {
  Activity,
  AlertTriangle,
  ArrowRight,
  BarChart3,
  Box,
  Cpu,
  FileCheck2,
  Layers,
  Radio,
  Shield,
  Wind,
} from 'lucide-react';
import { AlertKpis, BridgeModel, NavView } from '../types/infraguard';

interface LandingViewProps {
  bridge: BridgeModel;
  kpis: AlertKpis;
  sensorCount: number;
  onNavigate: (view: NavView) => void;
}

const CAPABILITIES: Array<{
  title: string;
  tag: string;
  desc: string;
  view: NavView;
  icon: React.ComponentType<{ className?: string }>;
}> = [
  {
    title: '3D Structural Digital Twin',
    tag: '3D ENGINE',
    desc: 'Interactive cable-stayed, suspension, and arch bridges with traffic flow, river flood surge, weather particles, heatmaps, load vectors, replay, and GLB/OBJ import.',
    view: 'digital-twin',
    icon: Box,
  },
  {
    title: 'Live ESP32 & Node-RED Sync',
    tag: 'HARDWARE',
    desc: 'Auto-ingests Web Serial USB, MQTT (infraguard/sensors), and Node-RED packets into embedded SQLite while preserving raw ADC alongside calibrated units.',
    view: 'hardware',
    icon: Cpu,
  },
  {
    title: 'Node-RED Gauges & Trends',
    tag: 'TELEMETRY',
    desc: 'Real-time Rain ADC, Temperature, Humidity, and Vertical Acceleration Z gauges paired with interactive Recharts sensor curves.',
    view: 'live-monitoring',
    icon: Activity,
  },
  {
    title: 'Correlation & Zone Analytics',
    tag: 'ANALYTICS',
    desc: 'Cross-sensor scatter correlation, 6-zone structural health comparisons, and min/mean/peak matrix statistics.',
    view: 'analytics',
    icon: BarChart3,
  },
  {
    title: '9-Sensor Network Matrix',
    tag: 'IoT ARRAY',
    desc: 'Manage deck thermal probes, scupper runoff nodes, tri-axial accelerometers, stay cable load cells, LVDTs, and pier inclinometers.',
    view: 'sensors',
    icon: Radio,
  },
  {
    title: 'Reactive Alert Center',
    tag: 'WINDSENSE',
    desc: 'Deduplicated incidents enriched with AI + deterministic playbooks, technician acknowledgments, SLA countdowns, and one-click email links.',
    view: 'alerts',
    icon: Shield,
  },
  {
    title: 'Scenario Fault Engine',
    tag: 'SIMULATION',
    desc: 'Inject monsoon runoff, heavy freight vibration spikes, and raw ADC anomalies at 0.25x–10x speeds without polluting certified hardware metrics.',
    view: 'scenarios',
    icon: Wind,
  },
  {
    title: 'Bridge Asset Profiles',
    tag: 'TOPOLOGY',
    desc: 'Switch between pre-configured crossings or load custom Wavefront OBJ and binary GLTF/GLB structural geometries.',
    view: 'bridge-models',
    icon: Layers,
  },
  {
    title: 'Compliance & Digest Exports',
    tag: 'GITAUTO',
    desc: 'Automated CSV, JSON, and summary audits plus GITAUTO batched digests clearly marking certified hardware vs. illustrative streams.',
    view: 'scenarios',
    icon: FileCheck2,
  },
];

export const LandingView: React.FC<LandingViewProps> = ({ bridge, kpis, sensorCount, onNavigate }) => {
  return (
    <div className="space-y-8">
      {/* Clean Hero Band */}
      <div className="rounded-xl border border-slate-200 dark:border-slate-800 bg-white dark:bg-slate-900 p-6 sm:p-8 flex flex-col lg:flex-row lg:items-center justify-between gap-6">
        <div className="max-w-2xl space-y-3">
          <div className="text-xs font-mono text-sky-600 dark:text-sky-400 font-semibold">
            INFRAGUARD 2.0 · STRUCTURAL DIGITAL TWIN & COMPLIANCE PLATFORM
          </div>
          <h1 className="text-2xl sm:text-3xl font-display font-bold tracking-tight text-slate-900 dark:text-slate-100">
            Real-Time Bridge Telemetry, Reactive Incident Acknowledgment & Automated Compliance
          </h1>
          <p className="text-sm text-slate-600 dark:text-slate-400 leading-relaxed">
            Inspect structural response in real time on {bridge.name}, stream live ESP32 USB/MQTT hardware packets
            through Node-RED directly into SQLite, acknowledge critical alarms with SLA accountability, and export
            certified engineering audits.
          </p>
          <div className="flex flex-wrap items-center gap-3 pt-2">
            <button
              type="button"
              onClick={() => onNavigate('overview')}
              className="flex items-center gap-1.5 px-4 py-2.5 rounded-lg bg-sky-600 hover:bg-sky-700 text-white text-xs font-semibold transition-colors cursor-pointer"
            >
              Open Unified Overview
              <ArrowRight className="w-3.5 h-3.5" />
            </button>
            <button
              type="button"
              onClick={() => onNavigate('digital-twin')}
              className="flex items-center gap-1.5 px-4 py-2.5 rounded-lg border border-slate-300 dark:border-slate-700 hover:bg-slate-100 dark:hover:bg-slate-800 text-xs font-semibold text-slate-800 dark:text-slate-200 transition-colors cursor-pointer"
            >
              Launch 3D Digital Twin
            </button>
            <button
              type="button"
              onClick={() => onNavigate('hardware')}
              className="flex items-center gap-1.5 px-4 py-2.5 rounded-lg border border-slate-300 dark:border-slate-700 hover:bg-slate-100 dark:hover:bg-slate-800 text-xs font-semibold text-slate-800 dark:text-slate-200 transition-colors cursor-pointer"
            >
              Connect ESP32 Hardware
            </button>
          </div>
        </div>

        <div className="grid grid-cols-2 gap-3 min-w-[260px]">
          <div className="rounded-lg border border-slate-200 dark:border-slate-800 bg-slate-50 dark:bg-slate-950/60 p-3.5">
            <div className="text-xs text-slate-500 dark:text-slate-400">Monitored Array</div>
            <div className="text-xl font-mono font-bold text-slate-900 dark:text-slate-100 mt-1">{sensorCount} Nodes</div>
          </div>
          <div className="rounded-lg border border-slate-200 dark:border-slate-800 bg-slate-50 dark:bg-slate-950/60 p-3.5">
            <div className="text-xs text-slate-500 dark:text-slate-400">Active Span</div>
            <div className="text-xl font-mono font-bold text-slate-900 dark:text-slate-100 mt-1">{bridge.span_meters}m</div>
          </div>
          <div className="rounded-lg border border-slate-200 dark:border-slate-800 bg-slate-50 dark:bg-slate-950/60 p-3.5">
            <div className="text-xs text-slate-500 dark:text-slate-400">Open Alerts</div>
            <div className="text-xl font-mono font-bold text-rose-600 dark:text-rose-400 mt-1 flex items-center gap-1.5">
              <AlertTriangle className="w-4 h-4" />
              {kpis.unacknowledged_count}
            </div>
          </div>
          <div className="rounded-lg border border-slate-200 dark:border-slate-800 bg-slate-50 dark:bg-slate-950/60 p-3.5">
            <div className="text-xs text-slate-500 dark:text-slate-400">Ack SLA Rate</div>
            <div className="text-xl font-mono font-bold text-emerald-600 dark:text-emerald-400 mt-1">
              {kpis.acknowledged_pct}%
            </div>
          </div>
        </div>
      </div>

      {/* Capabilities Grid */}
      <div className="grid grid-cols-1 md:grid-cols-2 xl:grid-cols-3 gap-4">
        {CAPABILITIES.map((cap) => {
          const Icon = cap.icon;
          return (
            <button
              key={cap.title}
              type="button"
              onClick={() => onNavigate(cap.view)}
              className="text-left rounded-xl border border-slate-200 dark:border-slate-800 bg-white dark:bg-slate-900 hover:border-sky-500 dark:hover:border-sky-500 p-5 transition-colors cursor-pointer flex flex-col justify-between"
            >
              <div>
                <div className="flex items-center justify-between text-xs">
                  <Icon className="w-5 h-5 text-sky-600 dark:text-sky-400" />
                  <span className="font-mono text-[11px] text-slate-500 dark:text-slate-400">{cap.tag}</span>
                </div>
                <h3 className="text-sm font-display font-semibold text-slate-900 dark:text-slate-100 mt-3">
                  {cap.title}
                </h3>
                <p className="text-xs text-slate-600 dark:text-slate-400 mt-1.5 leading-relaxed">{cap.desc}</p>
              </div>
              <div className="mt-4 flex items-center gap-1 text-xs font-medium text-sky-600 dark:text-sky-400">
                <span>Open Module</span>
                <ArrowRight className="w-3.5 h-3.5" />
              </div>
            </button>
          );
        })}
      </div>
    </div>
  );
};
