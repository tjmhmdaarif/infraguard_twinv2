import React, { useDeferredValue, useMemo, useState } from 'react';
import {
  Area,
  AreaChart,
  Bar,
  BarChart,
  CartesianGrid,
  Cell,
  ComposedChart,
  Legend,
  Line,
  LineChart,
  ReferenceLine,
  ResponsiveContainer,
  Scatter,
  Tooltip,
  XAxis,
  YAxis,
} from 'recharts';
import { Activity, Download, FileBox, Layers, MapPin, Plus, X } from 'lucide-react';
import { deriveBridgeMetrics, getSensorAlias } from '../lib/sensorMapping';
import { usePreferencesStore } from '../store/preferencesStore';
import { useTwinStore } from '../store/twinStore';
import {
  AlertRecord,
  BridgeModel,
  SensorDefinition,
  SourceMode,
  TelemetryReading,
} from '../types/infraguard';
import { ImportBridgeModal } from './ImportBridgeModal';

interface LiveMonitoringAndSensorsViewProps {
  activeTab: 'live-monitoring' | 'sensors' | 'analytics' | 'bridge-models';
  bridges: BridgeModel[];
  selectedBridge: BridgeModel;
  onSelectBridge: (bridgeId: string) => void;
  sensors: SensorDefinition[];
  readings: TelemetryReading[];
  history: TelemetryReading[];
  alerts: AlertRecord[];
  sourceMode: SourceMode | 'ALL';
  onPlaceOnBridge?: () => void;
}

const TIME_RANGES = [
  { label: '5m', minutes: 5 },
  { label: '15m', minutes: 15 },
  { label: '1h', minutes: 60 },
  { label: '6h', minutes: 360 },
  { label: '24h', minutes: 1440 },
];

const SERIES_COLORS = ['#0284c7', '#10b981', '#f59e0b', '#e11d48'];

function downloadBlob(filename: string, content: string, mime: string) {
  const blob = new Blob([content], { type: mime });
  const url = URL.createObjectURL(blob);
  const a = document.createElement('a');
  a.href = url;
  a.download = filename;
  document.body.appendChild(a);
  a.click();
  a.remove();
  URL.revokeObjectURL(url);
}

interface SemiGaugeProps {
  title: string;
  value: number;
  min: number;
  max: number;
  unit: string;
  sublabel?: string;
  color: string;
}

const SemiGauge: React.FC<SemiGaugeProps> = React.memo(({ title, value, min, max, unit, sublabel, color }) => {
  const safeValue = Number.isFinite(value) ? value : min;
  const clamped = Math.min(max, Math.max(min, safeValue));
  const ratio = (clamped - min) / Math.max(0.0001, max - min);
  const angleDeg = -180 + ratio * 180;
  const rad = (angleDeg * Math.PI) / 180;
  const cx = 100;
  const cy = 92;
  const r = 68;
  const nx = cx + (r - 12) * Math.cos(rad);
  const ny = cy + (r - 12) * Math.sin(rad);
  const arcLen = Math.PI * r;
  const dashOffset = arcLen * (1 - ratio);

  return (
    <div className="rounded-xl border border-slate-200 dark:border-slate-800 bg-white dark:bg-slate-900 p-4 flex flex-col items-center">
      <div className="text-sm font-display font-semibold text-slate-900 dark:text-slate-100">{title}</div>
      <svg viewBox="0 0 200 112" className="w-48 h-28 mt-1">
        <path
          d={`M ${cx - r} ${cy} A ${r} ${r} 0 0 1 ${cx + r} ${cy}`}
          fill="none"
          stroke="currentColor"
          className="text-slate-200 dark:text-slate-800"
          strokeWidth="16"
          strokeLinecap="butt"
        />
        <path
          d={`M ${cx - r} ${cy} A ${r} ${r} 0 0 1 ${cx + r} ${cy}`}
          fill="none"
          stroke={color}
          strokeWidth="16"
          strokeDasharray={`${arcLen}`}
          strokeDashoffset={dashOffset}
          strokeLinecap="butt"
        />
        <line x1={cx} y1={cy} x2={nx} y2={ny} stroke="currentColor" className="text-slate-900 dark:text-slate-100" strokeWidth="2.5" />
        <circle cx={cx} cy={cy} r="4" fill="currentColor" className="text-slate-900 dark:text-slate-100" />
        <text x={cx - r} y={cy + 14} textAnchor="middle" className="fill-slate-400 text-[10px] font-mono">
          {min}
        </text>
        <text x={cx + r} y={cy + 14} textAnchor="middle" className="fill-slate-400 text-[10px] font-mono">
          {max}
        </text>
      </svg>
      <div className="text-xl font-mono font-bold tabular-nums text-slate-900 dark:text-slate-100 -mt-2">
        {Number.isFinite(value) ? value : '—'} <span className="text-xs font-normal text-slate-500">{unit}</span>
      </div>
      {sublabel && <div className="text-[11px] font-mono text-slate-500 dark:text-slate-400 mt-0.5">{sublabel}</div>}
    </div>
  );
});

interface LiveMetricChartCardProps {
  id: string;
  title: string;
  current: string;
  color: string;
  data: Array<{ time: string; val: number }>;
}

const LiveMetricChartCard: React.FC<LiveMetricChartCardProps> = React.memo(({ title, current, color, data }) => (
  <div className="min-w-0 rounded-xl border border-slate-200 dark:border-slate-800 bg-white dark:bg-slate-900 p-4">
    <div className="flex items-center justify-between mb-2">
      <div>
        <div className="text-xs font-semibold text-slate-900 dark:text-slate-100">{title}</div>
        <div className="text-lg font-mono font-bold tabular-nums text-slate-900 dark:text-slate-100">
          {current}
        </div>
      </div>
      <span className="text-[11px] font-mono text-slate-500 dark:text-slate-400 tabular-nums">
        {data.length} pts
      </span>
    </div>
    <div className="h-36 w-full min-w-0">
      <ResponsiveContainer width="100%" height="100%" minWidth={0}>
        <AreaChart data={data} margin={{ top: 4, right: 6, left: -20, bottom: 0 }}>
          <CartesianGrid strokeDasharray="3 3" stroke="#334155" opacity={0.18} />
          <XAxis dataKey="time" tick={{ fontSize: 10 }} stroke="#64748b" minTickGap={16} />
          <YAxis tick={{ fontSize: 10 }} stroke="#64748b" />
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
            name={title}
            stroke={color}
            fill={color}
            fillOpacity={0.2}
            strokeWidth={2}
            isAnimationActive={false}
          />
        </AreaChart>
      </ResponsiveContainer>
    </div>
  </div>
));

export const LiveMonitoringAndSensorsView: React.FC<LiveMonitoringAndSensorsViewProps> = ({
  activeTab,
  bridges,
  selectedBridge,
  onSelectBridge,
  sensors,
  readings,
  history,
  alerts,
  sourceMode,
  onPlaceOnBridge,
}) => {
  const defaultRangeMin = usePreferencesStore((s) => s.preferences.telemetry.defaultTimeRangeMinutes);
  const maxChartPoints = usePreferencesStore((s) => s.preferences.telemetry.maxChartPoints);
  const compactTables = usePreferencesStore((s) => s.preferences.interfacePrefs.compactTables);

  const [chartSensorId, setChartSensorId] = useState<string>('SEN-01');
  const [sensorSearch, setSensorSearch] = useState('');
  const deferredSensorSearch = useDeferredValue(sensorSearch);
  const [timeRangeMin, setTimeRangeMin] = useState<number>(defaultRangeMin || 60);
  const [overlaySensors, setOverlaySensors] = useState<string[]>(['SEN-01', 'SEN-03', 'SEN-06']);
  const [corrXSensor, setCorrXSensor] = useState<string>('SEN-04');
  const [corrYSensor, setCorrYSensor] = useState<string>('SEN-07');
  const [importOpen, setImportOpen] = useState(false);

  // Add Sensor modal state
  const [addModalOpen, setAddModalOpen] = useState(false);
  const [newAlias, setNewAlias] = useState('VIB-04');
  const [newLabel, setNewLabel] = useState('Auxiliary Span Accelerometer');
  const [newType, setNewType] = useState('Vibration');
  const [newZone, setNewZone] = useState('Z3-MIDSPAN');
  const [newUnit, setNewUnit] = useState('m/s²');
  const [newWarn, setNewWarn] = useState(2.0);
  const [newCrit, setNewCrit] = useState(4.0);

  const { customAsset, setCustomAsset, customSensors, addCustomSensor, removeCustomSensor, addPlacedSensor } =
    useTwinStore();

  const allSensors = useMemo(() => [...sensors, ...customSensors], [sensors, customSensors]);
  const readingMap = useMemo(() => new Map(readings.map((r) => [r.sensor_id, r])), [readings]);
  const metrics = useMemo(() => deriveBridgeMetrics(readings), [readings]);

  const getVal = (sid: string, fallback: number) => readingMap.get(sid)?.calibrated_value ?? fallback;
  const getRaw = (sid: string, fallback: number) => readingMap.get(sid)?.raw_value ?? fallback;

  const overallStatus = readings.some((r) => r.status === 'CRITICAL')
    ? 'CRITICAL'
    : readings.some((r) => r.status === 'WARNING' || r.status === 'STALE')
    ? 'WARNING'
    : 'NORMAL';

  const filteredHistory = useMemo(() => {
    if (history.length === 0) return [];
    const latestMs = Math.max(...history.map((h) => Date.parse(h.timestamp) || 0), Date.now());
    const cutoff = latestMs - timeRangeMin * 60 * 1000;
    const sliced = history.filter((h) => (Date.parse(h.timestamp) || latestMs) >= cutoff);
    return sliced.length > 0 ? sliced : history;
  }, [history, timeRangeMin]);

  const historyBySensor = useMemo(() => {
    const grouped = new Map<string, TelemetryReading[]>();
    for (let i = 0; i < filteredHistory.length; i++) {
      const row = filteredHistory[i];
      const bucket = grouped.get(row.sensor_id);
      if (bucket) {
        bucket.push(row);
      } else {
        grouped.set(row.sensor_id, [row]);
      }
    }
    return grouped;
  }, [filteredHistory]);

  // 6 Real-Time Live Monitoring Charts
  const sixLiveCharts = useMemo(() => {
    const build = (sid: string, transform?: (v: number) => number) =>
      (historyBySensor.get(sid) || [])
        .slice(0, 32)
        .reverse()
        .map((r) => ({
          time: new Date(r.timestamp).toLocaleTimeString([], {
            hour12: false,
            minute: '2-digit',
            second: '2-digit',
          }),
          val: transform ? transform(r.calibrated_value) : r.calibrated_value,
        }));

    return [
      {
        id: 'vib',
        title: 'Vibration (g)',
        current: `${metrics.vibrationG} g`,
        color: '#0284c7',
        data: build('SEN-06', (v) => Number((Math.abs(v) / 9.81).toFixed(3))),
      },
      {
        id: 'strain',
        title: 'Strain (µε)',
        current: `${metrics.strainMicro} µε`,
        color: '#f59e0b',
        data: build('SEN-07', (v) => Math.max(40, Math.round((v - 1400) * 0.16))),
      },
      {
        id: 'load',
        title: 'Load (kN)',
        current: `${metrics.loadKn} kN`,
        color: '#8b5cf6',
        data: build('SEN-07'),
      },
      {
        id: 'disp',
        title: 'Displacement (mm)',
        current: `${metrics.displacementMm} mm`,
        color: '#10b981',
        data: build('SEN-08'),
      },
      {
        id: 'temp',
        title: 'Temperature (°C)',
        current: `${metrics.temperatureC} °C`,
        color: '#ef4444',
        data: build('SEN-01'),
      },
      {
        id: 'rain',
        title: 'Rainfall (mm/h)',
        current: `${metrics.rainfallMmH} mm/h`,
        color: '#06b6d4',
        data: build('SEN-03', (v) => Number((Math.max(0, v) * 0.85).toFixed(1))),
      },
    ];
  }, [historyBySensor, metrics]);

  const chartDef = allSensors.find((s) => s.sensor_id === chartSensorId) || allSensors[0];

  const chartData = useMemo(() => {
    return (historyBySensor.get(chartSensorId) || [])
      .slice(0, maxChartPoints)
      .reverse()
      .map((r) => ({
        time: new Date(r.timestamp).toLocaleTimeString([], {
          hour12: false,
          hour: '2-digit',
          minute: '2-digit',
          second: '2-digit',
        }),
        value: r.calibrated_value,
        raw: r.raw_value,
        health: r.health_score,
        source: r.source_mode,
      }));
  }, [historyBySensor, chartSensorId, maxChartPoints]);

  const multiSensorTimeline = useMemo(() => {
    const bucketMap = new Map<string, Record<string, number | string>>();
    const ordered = [...filteredHistory].slice(0, maxChartPoints * 4).reverse();

    for (const r of ordered) {
      if (!overlaySensors.includes(r.sensor_id)) continue;
      const bucket = r.timestamp.slice(11, 19);
      const row = bucketMap.get(bucket) || { time: bucket };
      const def = allSensors.find((s) => s.sensor_id === r.sensor_id);
      const denom = Math.max(0.001, def?.crit_threshold ?? 100);
      row[r.sensor_id] = Number(((Math.abs(r.calibrated_value) / denom) * 100).toFixed(1));
      bucketMap.set(bucket, row);
    }

    return Array.from(bucketMap.values()).slice(-maxChartPoints);
  }, [filteredHistory, overlaySensors, allSensors, maxChartPoints]);

  const zoneStats = useMemo(() => {
    const map = new Map<string, { zone: string; total: number; critical: number; avgHealth: number }>();
    for (const z of selectedBridge.zones) {
      map.set(z, { zone: z, total: 0, critical: 0, avgHealth: 95 });
    }
    for (const a of alerts) {
      const entry = map.get(a.zone_id) || { zone: a.zone_id, total: 0, critical: 0, avgHealth: 85 };
      entry.total += 1;
      if (a.severity === 'CRITICAL') entry.critical += 1;
      map.set(a.zone_id, entry);
    }
    for (const r of readings) {
      const entry = map.get(r.zone_id);
      if (entry) entry.avgHealth = Math.round((entry.avgHealth + r.health_score) / 2);
    }
    return Array.from(map.values());
  }, [alerts, readings, selectedBridge.zones]);

  const { correlationPoints, regression } = useMemo(() => {
    const xMap = new Map<string, number>();
    const yMap = new Map<string, number>();
    for (const r of filteredHistory) {
      const key = r.timestamp.slice(0, 19);
      if (r.sensor_id === corrXSensor && !xMap.has(key)) xMap.set(key, r.calibrated_value);
      if (r.sensor_id === corrYSensor && !yMap.has(key)) yMap.set(key, r.calibrated_value);
    }
    const pts: Array<{ x: number; y: number; trend?: number }> = [];
    for (const [k, xVal] of xMap.entries()) {
      const yVal = yMap.get(k);
      if (typeof yVal === 'number') {
        pts.push({ x: xVal, y: yVal });
      }
    }
    if (pts.length < 2) {
      const xs = filteredHistory.filter((h) => h.sensor_id === corrXSensor).slice(0, 24);
      const ys = filteredHistory.filter((h) => h.sensor_id === corrYSensor).slice(0, 24);
      const n = Math.min(xs.length, ys.length);
      for (let i = 0; i < n; i++) {
        pts.push({ x: xs[i].calibrated_value, y: ys[i].calibrated_value });
      }
    }

    pts.sort((a, b) => a.x - b.x);

    let rSquared = 0;
    let slope = 0;
    let intercept = 0;
    if (pts.length >= 2) {
      const n = pts.length;
      const meanX = pts.reduce((s, p) => s + p.x, 0) / n;
      const meanY = pts.reduce((s, p) => s + p.y, 0) / n;
      let num = 0;
      let denX = 0;
      let denY = 0;
      for (const p of pts) {
        const dx = p.x - meanX;
        const dy = p.y - meanY;
        num += dx * dy;
        denX += dx * dx;
        denY += dy * dy;
      }
      if (denX > 1e-9) {
        slope = num / denX;
        intercept = meanY - slope * meanX;
        rSquared = denY > 1e-9 ? Number(((num * num) / (denX * denY)).toFixed(3)) : 0;
        for (const p of pts) {
          p.trend = Number((slope * p.x + intercept).toFixed(2));
        }
      }
    }

    return {
      correlationPoints: pts,
      regression: {
        slope: Number(slope.toFixed(3)),
        intercept: Number(intercept.toFixed(2)),
        rSquared,
      },
    };
  }, [filteredHistory, corrXSensor, corrYSensor]);

  const sensorComparisonStats = useMemo(() => {
    return allSensors.map((s) => {
      const rows = historyBySensor.get(s.sensor_id) || [];
      let minVal = Infinity;
      let maxVal = -Infinity;
      let sumVal = 0;
      for (let i = 0; i < rows.length; i++) {
        const v = rows[i].calibrated_value;
        if (v < minVal) minVal = v;
        if (v > maxVal) maxVal = v;
        sumVal += v;
      }
      const min = rows.length > 0 ? Number(minVal.toFixed(2)) : 0;
      const max = rows.length > 0 ? Number(maxVal.toFixed(2)) : 0;
      const avg = rows.length > 0 ? Number((sumVal / rows.length).toFixed(2)) : 0;
      const latest = readingMap.get(s.sensor_id);
      return {
        sensor_id: s.sensor_id,
        alias: getSensorAlias(s),
        label: s.label,
        unit: s.unit,
        samples: rows.length,
        min,
        avg,
        max,
        health: latest?.health_score ?? 95,
      };
    });
  }, [allSensors, historyBySensor, readingMap]);

  const toggleOverlaySensor = (sid: string) => {
    setOverlaySensors((prev) => {
      if (prev.includes(sid)) {
        return prev.length > 1 ? prev.filter((id) => id !== sid) : prev;
      }
      return [...prev.slice(-3), sid];
    });
  };

  if (activeTab === 'live-monitoring') {
    const rainRaw = getRaw('SEN-03', 1023);
    const rainCal = getVal('SEN-03', 0);

    return (
      <div className="space-y-6">
        {/* Node-RED & Live Monitoring Status Header */}
        <div className="rounded-xl border border-slate-200 dark:border-slate-800 bg-white dark:bg-slate-900 p-4 flex flex-wrap items-center justify-between gap-4">
          <div>
            <div className="text-xs text-slate-500 dark:text-slate-400">
              Node-RED & Telemetry Stream · Topic <span className="font-mono">infraguard/sensors</span>
            </div>
            <h2 className="text-lg font-display font-semibold text-slate-900 dark:text-slate-100 mt-0.5">
              Live Structural Monitoring & Calibrated Hardware Gauges
            </h2>
          </div>
          <div className="flex items-center gap-4">
            <span className="text-xs text-slate-500 dark:text-slate-400">Bridge Status</span>
            <span
              className={`text-sm font-mono font-bold ${
                overallStatus === 'CRITICAL'
                  ? 'text-rose-600 dark:text-rose-400'
                  : overallStatus === 'WARNING'
                  ? 'text-amber-600 dark:text-amber-400'
                  : 'text-emerald-600 dark:text-emerald-400'
              }`}
            >
              {overallStatus}
            </span>
          </div>
        </div>

        {/* Top 4 Live Structural Metric Cards (Vibration, Strain, Load, Displacement) */}
        <div className="grid grid-cols-1 sm:grid-cols-2 lg:grid-cols-4 gap-4">
          <div className="rounded-xl border border-slate-200 dark:border-slate-800 bg-white dark:bg-slate-900 p-4">
            <div className="text-xs text-slate-500 dark:text-slate-400">Vibration</div>
            <div className="mt-1.5 flex items-baseline gap-2">
              <span className="text-2xl font-mono font-bold tabular-nums text-slate-900 dark:text-slate-100">
                {metrics.vibrationG}
              </span>
              <span className="text-xs font-mono text-slate-500">g ({metrics.vibrationMs2} m/s²)</span>
            </div>
            <div className="mt-1 text-xs font-mono text-slate-500 dark:text-slate-400">VIB-01..03 · Midspan</div>
          </div>

          <div className="rounded-xl border border-slate-200 dark:border-slate-800 bg-white dark:bg-slate-900 p-4">
            <div className="text-xs text-slate-500 dark:text-slate-400">Strain</div>
            <div className="mt-1.5 flex items-baseline gap-2">
              <span className="text-2xl font-mono font-bold tabular-nums text-slate-900 dark:text-slate-100">
                {metrics.strainMicro}
              </span>
              <span className="text-xs font-mono text-slate-500">µε</span>
            </div>
            <div className="mt-1 text-xs font-mono text-slate-500 dark:text-slate-400">STR-01..03 · Derived Strain</div>
          </div>

          <div className="rounded-xl border border-slate-200 dark:border-slate-800 bg-white dark:bg-slate-900 p-4">
            <div className="text-xs text-slate-500 dark:text-slate-400">Load</div>
            <div className="mt-1.5 flex items-baseline gap-2">
              <span className="text-2xl font-mono font-bold tabular-nums text-slate-900 dark:text-slate-100">
                {metrics.loadKn}
              </span>
              <span className="text-xs font-mono text-slate-500">kN</span>
            </div>
            <div className="mt-1 text-xs font-mono text-slate-500 dark:text-slate-400">SEN-07 · West Pylon Stay</div>
          </div>

          <div className="rounded-xl border border-slate-200 dark:border-slate-800 bg-white dark:bg-slate-900 p-4">
            <div className="text-xs text-slate-500 dark:text-slate-400">Displacement</div>
            <div className="mt-1.5 flex items-baseline gap-2">
              <span className="text-2xl font-mono font-bold tabular-nums text-slate-900 dark:text-slate-100">
                {metrics.displacementMm}
              </span>
              <span className="text-xs font-mono text-slate-500">mm</span>
            </div>
            <div className="mt-1 text-xs font-mono text-slate-500 dark:text-slate-400">DIST-01 · East Abutment</div>
          </div>
        </div>

        {/* 6 Real-Time Charts Grid */}
        <div className="grid grid-cols-1 md:grid-cols-2 xl:grid-cols-3 gap-4">
          {sixLiveCharts.map((ch) => (
            <LiveMetricChartCard
              key={ch.id}
              id={ch.id}
              title={ch.title}
              current={ch.current}
              color={ch.color}
              data={ch.data}
            />
          ))}
        </div>

        {/* 4 Node-RED Gauges (Rain ADC, Temperature, Humidity, Acceleration Z) */}
        <div className="grid grid-cols-1 sm:grid-cols-2 lg:grid-cols-4 gap-4">
          <SemiGauge
            title="Rain (Raw ADC)"
            value={rainRaw}
            min={0}
            max={1023}
            unit="ADC"
            sublabel={`Calibrated Wetness: ${rainCal}%`}
            color="#dc2626"
          />
          <SemiGauge
            title="Temperature"
            value={getVal('SEN-01', 28.2)}
            min={0}
            max={100}
            unit="°C"
            sublabel="ESP32 Field: TEMP"
            color="#84cc16"
          />
          <SemiGauge
            title="Humidity"
            value={getVal('SEN-02', 77.4)}
            min={0}
            max={100}
            unit="% RH"
            sublabel="ESP32 Field: HUM"
            color="#d97706"
          />
          <SemiGauge
            title="Acceleration Z"
            value={getVal('SEN-06', 0)}
            min={-20}
            max={20}
            unit="m/s²"
            sublabel={`AX: ${getVal('SEN-04', 0)} · AY: ${getVal('SEN-05', 0)}`}
            color="#eab308"
          />
        </div>

        {/* Interactive Single-Channel AreaChart */}
        <div className="rounded-xl border border-slate-200 dark:border-slate-800 bg-white dark:bg-slate-900 p-5">
          <div className="flex flex-wrap items-center justify-between gap-3 mb-4">
            <div>
              <h3 className="text-sm font-display font-semibold text-slate-900 dark:text-slate-100">
                Channel Threshold Inspector · {getSensorAlias(chartDef)} ({chartDef.sensor_id}) · {chartDef.label}
              </h3>
              <p className="text-xs text-slate-500 dark:text-slate-400">
                Live calibrated stream ({sourceMode === 'ALL' ? 'All Sources' : sourceMode}) · Warn {chartDef.warn_threshold} / Crit {chartDef.crit_threshold}
              </p>
            </div>
            <div className="flex items-center gap-1.5 overflow-x-auto max-w-full pb-1">
              {allSensors.map((s) => (
                <button
                  key={s.sensor_id}
                  type="button"
                  onClick={() => setChartSensorId(s.sensor_id)}
                  className={`px-2.5 py-1.5 text-xs font-mono rounded-md transition-colors cursor-pointer whitespace-nowrap shrink-0 ${
                    chartSensorId === s.sensor_id
                      ? 'bg-sky-600 text-white'
                      : 'bg-slate-100 dark:bg-slate-800 text-slate-600 dark:text-slate-300 hover:bg-slate-200 dark:hover:bg-slate-700'
                  }`}
                >
                  {getSensorAlias(s)}
                </button>
              ))}
            </div>
          </div>

          {!chartDef || chartData.length === 0 ? (
            <div className="py-12 text-center text-sm text-slate-500 dark:text-slate-400">
              No telemetry samples recorded for {chartDef?.sensor_id || chartSensorId} in the selected source mode yet.
            </div>
          ) : (
            <div className="h-64 w-full min-w-0">
              <ResponsiveContainer width="100%" height="100%" minWidth={0}>
                <AreaChart data={chartData} margin={{ top: 10, right: 18, left: 0, bottom: 0 }}>
                  <defs>
                    <linearGradient id="sensorFill" x1="0" y1="0" x2="0" y2="1">
                      <stop offset="5%" stopColor="#0284c7" stopOpacity={0.35} />
                      <stop offset="95%" stopColor="#0284c7" stopOpacity={0.02} />
                    </linearGradient>
                  </defs>
                  <CartesianGrid strokeDasharray="3 3" stroke="#334155" opacity={0.2} />
                  <XAxis dataKey="time" tick={{ fontSize: 11 }} stroke="#64748b" />
                  <YAxis tick={{ fontSize: 11 }} stroke="#64748b" />
                  <Tooltip
                    contentStyle={{
                      backgroundColor: '#0f172a',
                      borderColor: '#334155',
                      borderRadius: '8px',
                      fontSize: '12px',
                      color: '#f8fafc',
                    }}
                  />
                  <ReferenceLine y={chartDef.warn_threshold} stroke="#d97706" strokeDasharray="4 4" label={{ value: 'Warn', fill: '#d97706', fontSize: 10 }} />
                  <ReferenceLine y={chartDef.crit_threshold} stroke="#dc2626" strokeDasharray="4 4" label={{ value: 'Crit', fill: '#dc2626', fontSize: 10 }} />
                  <Area
                    type="monotone"
                    dataKey="value"
                    name={chartDef.label}
                    stroke="#0284c7"
                    strokeWidth={2.2}
                    fillOpacity={1}
                    fill="url(#sensorFill)"
                    isAnimationActive={false}
                  />
                </AreaChart>
              </ResponsiveContainer>
            </div>
          )}
        </div>
      </div>
    );
  }

  if (activeTab === 'sensors') {
    const q = deferredSensorSearch.toLowerCase();
    const filtered = allSensors.filter(
      (s) =>
        s.label.toLowerCase().includes(q) ||
        s.sensor_id.toLowerCase().includes(q) ||
        (s.alias || '').toLowerCase().includes(q) ||
        s.zone_id.toLowerCase().includes(q)
    );

    const handleAddCustomSensor = (e: React.FormEvent) => {
      e.preventDefault();
      const maxNum = allSensors.reduce((max, s) => {
        const m = /^SEN-(\d+)$/.exec(s.sensor_id);
        return m ? Math.max(max, Number(m[1])) : max;
      }, 0);
      const id = `SEN-${String(maxNum + 1).padStart(2, '0')}`;
      const zoneXMap: Record<string, number> = {
        'Z1-DECK-NORTH': -11,
        'Z2-DRAINAGE': -5.5,
        'Z3-MIDSPAN': 0,
        'Z4-PYLON-WEST': -6.5,
        'Z5-ABUTMENT-EAST': 11,
        'Z6-PIER-SOUTH': 6.5,
      };
      const xPos = zoneXMap[newZone] ?? 0;
      const newSensor: SensorDefinition = {
        sensor_id: id,
        alias: newAlias.trim() || id,
        sensor_type: newType.trim() || 'Auxiliary',
        metric_name: 'custom_probe',
        label: newLabel.trim() || 'Custom Bridge Sensor',
        zone_id: newZone,
        zone_label: newZone,
        unit: newUnit.trim() || 'units',
        raw_unit: newUnit.trim() || 'units',
        nominal_min: 0,
        nominal_max: newWarn * 0.8,
        warn_threshold: newWarn,
        crit_threshold: newCrit,
        position_3d: [xPos, 1.35, 1.8],
        signal_strength: 95,
        battery_pct: 100,
        is_custom: true,
      };
      addCustomSensor(newSensor);
      addPlacedSensor({
        id: newSensor.alias || id,
        label: newSensor.label,
        zone_id: newZone,
        position: [xPos, 1.25, 1.8],
      });
      setAddModalOpen(false);
    };

    const handleExportSensorsCsv = () => {
      const headers = 'alias,sensor_id,type,zone,status,health,signal_pct,battery_pct,raw_value,calibrated_value,unit,source\n';
      const rows = filtered
        .map((s) => {
          const r = readingMap.get(s.sensor_id);
          return `${getSensorAlias(s)},${s.sensor_id},${s.sensor_type || s.metric_name},${s.zone_id},${r?.status || 'NORMAL'},${r?.health_score ?? 96},${s.signal_strength ?? 95},${s.battery_pct ?? 92},${r?.raw_value ?? 0},${r?.calibrated_value ?? 0},${s.unit},${r?.source_mode || 'SIMULATION'}`;
        })
        .join('\n');
      downloadBlob(`infraguard-sensors-${Date.now()}.csv`, headers + rows, 'text/csv');
    };

    const avgHealth =
      filtered.length > 0
        ? Math.round(
            filtered.reduce((acc, s) => {
              const r = readingMap.get(s.sensor_id);
              return acc + (r?.health_score ?? 96);
            }, 0) / filtered.length
          )
        : 96;

    const avgSignal =
      filtered.length > 0
        ? Math.round(filtered.reduce((acc, s) => acc + (s.signal_strength ?? 95), 0) / filtered.length)
        : 95;

    return (
      <div className="space-y-4">
        <div className="flex flex-wrap items-center justify-between gap-3 rounded-xl border border-slate-200 dark:border-slate-800 bg-white dark:bg-slate-900 p-4">
          <div>
            <h2 className="text-lg font-display font-semibold text-slate-900 dark:text-slate-100">
              Sensor Registry & Calibration Matrix ({allSensors.length} Nodes)
            </h2>
            <p className="text-xs text-slate-500 dark:text-slate-400">
              Walkthrough sensor aliases paired with canonical SEN-01–SEN-09 hardware pipeline keys
            </p>
          </div>
          <div className="flex flex-wrap items-center gap-2">
            <input
              type="text"
              value={sensorSearch}
              onChange={(e) => setSensorSearch(e.target.value)}
              placeholder="Filter alias, SEN ID, or zone..."
              className="rounded-lg border border-slate-300 dark:border-slate-700 bg-slate-50 dark:bg-slate-950 px-3 py-1.5 text-xs text-slate-900 dark:text-slate-100 focus:outline-none focus:ring-2 focus:ring-sky-500"
            />
            <button
              type="button"
              onClick={() => setAddModalOpen(true)}
              className="flex items-center gap-1.5 px-3 py-1.5 rounded-lg bg-sky-600 hover:bg-sky-700 text-white text-xs font-semibold cursor-pointer"
            >
              <Plus className="w-3.5 h-3.5" />
              Add Sensor
            </button>
            {onPlaceOnBridge && (
              <button
                type="button"
                onClick={onPlaceOnBridge}
                className="flex items-center gap-1.5 px-3 py-1.5 rounded-lg border border-slate-300 dark:border-slate-700 text-xs font-medium text-slate-800 dark:text-slate-200 hover:bg-slate-100 dark:hover:bg-slate-800 cursor-pointer"
              >
                <MapPin className="w-3.5 h-3.5 text-sky-600" />
                Place on Bridge
              </button>
            )}
            <button
              type="button"
              onClick={handleExportSensorsCsv}
              className="flex items-center gap-1.5 px-3 py-1.5 rounded-lg border border-slate-300 dark:border-slate-700 text-xs font-medium text-slate-800 dark:text-slate-200 hover:bg-slate-100 dark:hover:bg-slate-800 cursor-pointer"
            >
              <Download className="w-3.5 h-3.5" />
              Export CSV
            </button>
          </div>
        </div>

        <div className="overflow-x-auto rounded-xl border border-slate-200 dark:border-slate-800 bg-white dark:bg-slate-900">
          <table className="w-full text-left text-xs">
            <thead className="border-b border-slate-200 dark:border-slate-800 bg-slate-50 dark:bg-slate-950/50 text-slate-500 dark:text-slate-400">
              <tr>
                <th className="py-3 px-4 font-medium">Sensor (Alias · ID)</th>
                <th className="py-3 px-4 font-medium">Type</th>
                <th className="py-3 px-4 font-medium">Zone</th>
                <th className="py-3 px-4 font-medium">Status</th>
                <th className="py-3 px-4 font-medium text-right">Reading (Cal / Raw)</th>
                <th className="py-3 px-4 font-medium text-right">Health</th>
                <th className="py-3 px-4 font-medium text-right">Signal / Battery</th>
                <th className="py-3 px-4 font-medium">Source</th>
              </tr>
            </thead>
            <tbody className="divide-y divide-slate-100 dark:divide-slate-800">
              {filtered.map((s) => {
                const r = readingMap.get(s.sensor_id);
                const statusLabel = r?.status || (s.is_custom ? 'NORMAL' : 'ACTIVE');
                const rowPad = compactTables ? 'py-2 px-4' : 'py-3 px-4';

                return (
                  <tr key={s.sensor_id} className="hover:bg-slate-50 dark:hover:bg-slate-800/40">
                    <td className={rowPad}>
                      <div className="flex items-center gap-1.5">
                        <span className="font-mono font-bold text-slate-900 dark:text-slate-100">
                          {getSensorAlias(s)}
                        </span>
                        <span className="text-slate-400">·</span>
                        <span className="font-mono text-sky-600 dark:text-sky-400">{s.sensor_id}</span>
                      </div>
                      <div className="text-slate-500 dark:text-slate-400">{s.label}</div>
                    </td>
                    <td className={`${rowPad} text-slate-700 dark:text-slate-300`}>
                      {s.sensor_type || s.metric_name}
                    </td>
                    <td className={`${rowPad} font-mono text-slate-600 dark:text-slate-300`}>{s.zone_id}</td>
                    <td className={rowPad}>
                      <span
                        className={`font-semibold ${
                          statusLabel === 'CRITICAL'
                            ? 'text-rose-600 dark:text-rose-400'
                            : statusLabel === 'WARNING' || statusLabel === 'STALE'
                            ? 'text-amber-600 dark:text-amber-400'
                            : 'text-emerald-600 dark:text-emerald-400'
                        }`}
                      >
                        {statusLabel}
                      </span>
                    </td>
                    <td className={`${rowPad} font-mono tabular-nums text-right`}>
                      <div className="font-semibold text-slate-900 dark:text-slate-100">
                        {r ? `${r.calibrated_value} ${s.unit}` : s.is_custom ? `0.15 ${s.unit}` : '—'}
                      </div>
                      <div className="text-[11px] text-slate-500">
                        {r ? `${r.raw_value} ${s.raw_unit}` : `Warn ${s.warn_threshold} / Crit ${s.crit_threshold}`}
                      </div>
                    </td>
                    <td className={`${rowPad} font-mono tabular-nums text-right text-slate-900 dark:text-slate-100`}>
                      {r ? `${r.health_score}%` : '96%'}
                    </td>
                    <td className={`${rowPad} font-mono tabular-nums text-right text-slate-600 dark:text-slate-300`}>
                      {s.signal_strength ?? 95}% · {s.battery_pct ?? 92}%
                    </td>
                    <td className={`${rowPad} font-mono text-slate-500 dark:text-slate-400`}>
                      <div className="flex items-center justify-between gap-2">
                        <span>{r?.source_mode || (s.is_custom ? 'SIMULATION' : sourceMode === 'ALL' ? 'SIMULATION' : sourceMode)}</span>
                        {s.is_custom && (
                          <button
                            type="button"
                            onClick={() => {
                              if (chartSensorId === s.sensor_id) setChartSensorId('SEN-01');
                              removeCustomSensor(s.sensor_id);
                            }}
                            className="text-rose-500 hover:text-rose-700 cursor-pointer"
                            title="Remove custom sensor"
                          >
                            <X className="w-3.5 h-3.5" />
                          </button>
                        )}
                      </div>
                    </td>
                  </tr>
                );
              })}
            </tbody>
          </table>
        </div>

        {/* Bottom Summary Totals */}
        <div className="grid grid-cols-2 sm:grid-cols-4 gap-3 rounded-xl border border-slate-200 dark:border-slate-800 bg-white dark:bg-slate-900 p-4 text-xs">
          <div>
            <div className="text-slate-500 dark:text-slate-400">Total Sensors</div>
            <div className="text-base font-mono font-bold tabular-nums text-slate-900 dark:text-slate-100 mt-0.5">
              {filtered.length} / {allSensors.length}
            </div>
          </div>
          <div>
            <div className="text-slate-500 dark:text-slate-400">Mean Health Index</div>
            <div className="text-base font-mono font-bold tabular-nums text-emerald-600 dark:text-emerald-400 mt-0.5">
              {avgHealth}%
            </div>
          </div>
          <div>
            <div className="text-slate-500 dark:text-slate-400">Mean Signal / Mesh</div>
            <div className="text-base font-mono font-bold tabular-nums text-sky-600 dark:text-sky-400 mt-0.5">
              {avgSignal}%
            </div>
          </div>
          <div>
            <div className="text-slate-500 dark:text-slate-400">Open Sensor Alerts</div>
            <div className="text-base font-mono font-bold tabular-nums text-slate-900 dark:text-slate-100 mt-0.5">
              {alerts.filter((a) => a.status !== 'ACKNOWLEDGED').length}
            </div>
          </div>
        </div>

        {/* Add Sensor Modal */}
        {addModalOpen && (
          <div className="fixed inset-0 z-50 flex items-center justify-center bg-black/60 p-4">
            <form
              onSubmit={handleAddCustomSensor}
              className="w-full max-w-md rounded-xl border border-slate-200 dark:border-slate-800 bg-white dark:bg-slate-900 p-5 shadow-xl space-y-4 text-xs"
            >
              <div className="flex items-center justify-between">
                <h3 className="text-base font-display font-semibold text-slate-900 dark:text-slate-100">
                  Add Virtual / Auxiliary Sensor Node
                </h3>
                <button
                  type="button"
                  onClick={() => setAddModalOpen(false)}
                  className="text-slate-400 hover:text-slate-700 cursor-pointer"
                >
                  <X className="w-4 h-4" />
                </button>
              </div>
              <div className="grid grid-cols-2 gap-3">
                <div>
                  <label className="block font-medium text-slate-600 dark:text-slate-400 mb-1">Alias ID</label>
                  <input
                    type="text"
                    required
                    value={newAlias}
                    onChange={(e) => setNewAlias(e.target.value)}
                    className="w-full rounded-lg border border-slate-300 dark:border-slate-700 bg-slate-50 dark:bg-slate-950 px-3 py-2 font-mono"
                  />
                </div>
                <div>
                  <label className="block font-medium text-slate-600 dark:text-slate-400 mb-1">Sensor Type</label>
                  <input
                    type="text"
                    required
                    value={newType}
                    onChange={(e) => setNewType(e.target.value)}
                    className="w-full rounded-lg border border-slate-300 dark:border-slate-700 bg-slate-50 dark:bg-slate-950 px-3 py-2"
                  />
                </div>
                <div className="col-span-2">
                  <label className="block font-medium text-slate-600 dark:text-slate-400 mb-1">Sensor Label</label>
                  <input
                    type="text"
                    required
                    value={newLabel}
                    onChange={(e) => setNewLabel(e.target.value)}
                    className="w-full rounded-lg border border-slate-300 dark:border-slate-700 bg-slate-50 dark:bg-slate-950 px-3 py-2"
                  />
                </div>
                <div>
                  <label className="block font-medium text-slate-600 dark:text-slate-400 mb-1">Bridge Zone</label>
                  <select
                    value={newZone}
                    onChange={(e) => setNewZone(e.target.value)}
                    className="w-full rounded-lg border border-slate-300 dark:border-slate-700 bg-slate-50 dark:bg-slate-950 px-3 py-2 font-mono"
                  >
                    {selectedBridge.zones.map((z) => (
                      <option key={z} value={z}>
                        {z}
                      </option>
                    ))}
                  </select>
                </div>
                <div>
                  <label className="block font-medium text-slate-600 dark:text-slate-400 mb-1">Unit</label>
                  <input
                    type="text"
                    value={newUnit}
                    onChange={(e) => setNewUnit(e.target.value)}
                    className="w-full rounded-lg border border-slate-300 dark:border-slate-700 bg-slate-50 dark:bg-slate-950 px-3 py-2 font-mono"
                  />
                </div>
                <div>
                  <label className="block font-medium text-slate-600 dark:text-slate-400 mb-1">Warn Threshold</label>
                  <input
                    type="number"
                    step="0.1"
                    value={newWarn}
                    onChange={(e) => setNewWarn(Number(e.target.value) || 2)}
                    className="w-full rounded-lg border border-slate-300 dark:border-slate-700 bg-slate-50 dark:bg-slate-950 px-3 py-2 font-mono"
                  />
                </div>
                <div>
                  <label className="block font-medium text-slate-600 dark:text-slate-400 mb-1">Crit Threshold</label>
                  <input
                    type="number"
                    step="0.1"
                    value={newCrit}
                    onChange={(e) => setNewCrit(Number(e.target.value) || 4)}
                    className="w-full rounded-lg border border-slate-300 dark:border-slate-700 bg-slate-50 dark:bg-slate-950 px-3 py-2 font-mono"
                  />
                </div>
              </div>
              <div className="flex justify-end gap-2 pt-2">
                <button
                  type="button"
                  onClick={() => setAddModalOpen(false)}
                  className="px-3.5 py-2 rounded-lg border border-slate-300 dark:border-slate-700 cursor-pointer"
                >
                  Cancel
                </button>
                <button
                  type="submit"
                  className="px-4 py-2 rounded-lg bg-sky-600 hover:bg-sky-700 text-white font-semibold cursor-pointer"
                >
                  Register Sensor
                </button>
              </div>
            </form>
          </div>
        )}
      </div>
    );
  }

  if (activeTab === 'analytics') {
    const corrXDef = allSensors.find((s) => s.sensor_id === corrXSensor) || allSensors[3] || allSensors[0];
    const corrYDef = allSensors.find((s) => s.sensor_id === corrYSensor) || allSensors[6] || allSensors[0];

    return (
      <div className="space-y-6">
        <div className="rounded-xl border border-slate-200 dark:border-slate-800 bg-white dark:bg-slate-900 p-4 flex flex-wrap items-center justify-between gap-3">
          <div>
            <h2 className="text-base font-display font-semibold text-slate-900 dark:text-slate-100">
              Structural Analytics & Multi-Sensor Telemetry Window
            </h2>
            <p className="text-xs text-slate-500 dark:text-slate-400">
              Showing {filteredHistory.length} samples · Source {sourceMode}
            </p>
          </div>
          <div className="flex flex-wrap items-center gap-2">
            <div className="flex items-center gap-1 rounded-lg bg-slate-100 dark:bg-slate-800 p-1">
              {TIME_RANGES.map((tr) => (
                <button
                  key={tr.label}
                  type="button"
                  onClick={() => setTimeRangeMin(tr.minutes)}
                  className={`px-2.5 py-1 text-xs font-mono rounded-md cursor-pointer ${
                    timeRangeMin === tr.minutes
                      ? 'bg-sky-600 text-white'
                      : 'text-slate-600 dark:text-slate-400 hover:text-slate-900 dark:hover:text-slate-100'
                  }`}
                >
                  {tr.label}
                </button>
              ))}
            </div>
            <button
              type="button"
              onClick={() => {
                const headers = 'timestamp,source_mode,bridge_id,zone_id,sensor_id,raw_value,calibrated_value,unit,health_score,status\n';
                const rows = filteredHistory
                  .map((r) => `${r.timestamp},${r.source_mode},${r.bridge_id},${r.zone_id},${r.sensor_id},${r.raw_value},${r.calibrated_value},${r.unit},${r.health_score},${r.status}`)
                  .join('\n');
                downloadBlob(`infraguard-analytics-${Date.now()}.csv`, headers + rows, 'text/csv');
              }}
              className="flex items-center gap-1 px-2.5 py-1.5 rounded-lg border border-slate-300 dark:border-slate-700 text-xs font-medium text-slate-700 dark:text-slate-200 hover:bg-slate-100 dark:hover:bg-slate-800 cursor-pointer"
            >
              <Download className="w-3.5 h-3.5" />
              CSV
            </button>
            <button
              type="button"
              onClick={() =>
                downloadBlob(`infraguard-analytics-${Date.now()}.json`, JSON.stringify(filteredHistory, null, 2), 'application/json')
              }
              className="flex items-center gap-1 px-2.5 py-1.5 rounded-lg border border-slate-300 dark:border-slate-700 text-xs font-medium text-slate-700 dark:text-slate-200 hover:bg-slate-100 dark:hover:bg-slate-800 cursor-pointer"
            >
              <Download className="w-3.5 h-3.5" />
              JSON
            </button>
          </div>
        </div>

        <div className="rounded-xl border border-slate-200 dark:border-slate-800 bg-white dark:bg-slate-900 p-5 space-y-3">
          <div className="flex flex-wrap items-center justify-between gap-2">
            <div>
              <h3 className="text-base font-display font-semibold text-slate-900 dark:text-slate-100">
                Multi-Sensor Envelope Overlay (% of Critical Limit)
              </h3>
              <p className="text-xs text-slate-500 dark:text-slate-400">
                Compare up to 4 normalized sensor channels over the active time window
              </p>
            </div>
            <div className="flex flex-wrap items-center gap-1">
              {allSensors.map((s) => {
                const active = overlaySensors.includes(s.sensor_id);
                return (
                  <button
                    key={s.sensor_id}
                    type="button"
                    onClick={() => toggleOverlaySensor(s.sensor_id)}
                    className={`px-2 py-1 text-[11px] font-mono rounded-md cursor-pointer ${
                      active
                        ? 'bg-sky-600 text-white'
                        : 'bg-slate-100 dark:bg-slate-800 text-slate-600 dark:text-slate-400'
                    }`}
                  >
                    {getSensorAlias(s)}
                  </button>
                );
              })}
            </div>
          </div>

          <div className="h-64 w-full min-w-0">
            <ResponsiveContainer width="100%" height="100%" minWidth={0}>
              <LineChart data={multiSensorTimeline} margin={{ top: 10, right: 16, left: 0, bottom: 0 }}>
                <CartesianGrid strokeDasharray="3 3" stroke="#334155" opacity={0.2} />
                <XAxis dataKey="time" tick={{ fontSize: 11 }} stroke="#64748b" />
                <YAxis unit="%" tick={{ fontSize: 11 }} stroke="#64748b" />
                <Tooltip
                  contentStyle={{
                    backgroundColor: '#0f172a',
                    borderColor: '#334155',
                    borderRadius: '8px',
                    fontSize: '12px',
                    color: '#f8fafc',
                  }}
                />
                <Legend wrapperStyle={{ fontSize: '11px' }} />
                {overlaySensors.map((sid, idx) => (
                  <Line
                    key={sid}
                    type="monotone"
                    dataKey={sid}
                    name={allSensors.find((s) => s.sensor_id === sid)?.label || sid}
                    stroke={SERIES_COLORS[idx % SERIES_COLORS.length]}
                    strokeWidth={2}
                    dot={false}
                    connectNulls
                    isAnimationActive={false}
                  />
                ))}
              </LineChart>
            </ResponsiveContainer>
          </div>
        </div>

        <div className="grid grid-cols-1 lg:grid-cols-2 gap-6">
          <div className="min-w-0 rounded-xl border border-slate-200 dark:border-slate-800 bg-white dark:bg-slate-900 p-5 space-y-3">
            <div className="flex flex-wrap items-center justify-between gap-2">
              <div>
                <h2 className="text-base font-display font-semibold text-slate-900 dark:text-slate-100">
                  Cross-Sensor Correlation & OLS Fit
                </h2>
                <p className="text-xs text-slate-500 dark:text-slate-400 font-mono">
                  {corrXDef ? getSensorAlias(corrXDef) : corrXSensor} vs {corrYDef ? getSensorAlias(corrYDef) : corrYSensor} · R² = {regression.rSquared} · Slope = {regression.slope}
                </p>
              </div>
              <div className="flex items-center gap-2 text-xs">
                <select
                  value={corrXSensor}
                  onChange={(e) => setCorrXSensor(e.target.value)}
                  className="rounded border border-slate-300 dark:border-slate-700 bg-slate-50 dark:bg-slate-950 px-2 py-1 font-mono"
                >
                  {allSensors.map((s) => (
                    <option key={s.sensor_id} value={s.sensor_id}>
                      X: {getSensorAlias(s)} ({s.sensor_id})
                    </option>
                  ))}
                </select>
                <select
                  value={corrYSensor}
                  onChange={(e) => setCorrYSensor(e.target.value)}
                  className="rounded border border-slate-300 dark:border-slate-700 bg-slate-50 dark:bg-slate-950 px-2 py-1 font-mono"
                >
                  {allSensors.map((s) => (
                    <option key={s.sensor_id} value={s.sensor_id}>
                      Y: {getSensorAlias(s)} ({s.sensor_id})
                    </option>
                  ))}
                </select>
              </div>
            </div>

            <div className="h-64 w-full min-w-0">
              <ResponsiveContainer width="100%" height="100%" minWidth={0}>
                <ComposedChart data={correlationPoints} margin={{ top: 10, right: 16, bottom: 10, left: 0 }}>
                  <CartesianGrid strokeDasharray="3 3" stroke="#334155" opacity={0.2} />
                  <XAxis
                    type="number"
                    dataKey="x"
                    name={corrXDef?.label || corrXSensor}
                    unit={corrXDef ? ` ${corrXDef.unit}` : ''}
                    tick={{ fontSize: 11 }}
                    stroke="#64748b"
                  />
                  <YAxis type="number" dataKey="y" name={corrYDef?.label || corrYSensor} tick={{ fontSize: 11 }} stroke="#64748b" />
                  <Tooltip
                    cursor={{ strokeDasharray: '3 3' }}
                    contentStyle={{
                      backgroundColor: '#0f172a',
                      borderColor: '#334155',
                      borderRadius: '8px',
                      fontSize: '12px',
                      color: '#f8fafc',
                    }}
                  />
                  <Scatter name="Paired Readings" dataKey="y" fill="#06b6d4" isAnimationActive={false} />
                  <Line type="linear" dataKey="trend" name="OLS Trendline" stroke="#f59e0b" strokeWidth={2} dot={false} isAnimationActive={false} />
                </ComposedChart>
              </ResponsiveContainer>
            </div>
          </div>

          <div className="min-w-0 rounded-xl border border-slate-200 dark:border-slate-800 bg-white dark:bg-slate-900 p-5 space-y-3">
            <div className="flex items-center justify-between">
              <div>
                <h2 className="text-base font-display font-semibold text-slate-900 dark:text-slate-100">
                  Bridge Zone Health Comparison
                </h2>
                <p className="text-xs text-slate-500 dark:text-slate-400">
                  Computed across all 6 structural bridge zones
                </p>
              </div>
              <Activity className="w-4 h-4 text-sky-600" />
            </div>

            <div className="h-64 w-full min-w-0">
              <ResponsiveContainer width="100%" height="100%" minWidth={0}>
                <BarChart data={zoneStats} margin={{ top: 10, right: 16, bottom: 10, left: 0 }}>
                  <CartesianGrid strokeDasharray="3 3" stroke="#334155" opacity={0.2} />
                  <XAxis dataKey="zone" tick={{ fontSize: 10 }} stroke="#64748b" />
                  <YAxis domain={[0, 100]} tick={{ fontSize: 11 }} stroke="#64748b" />
                  <Tooltip
                    contentStyle={{
                      backgroundColor: '#0f172a',
                      borderColor: '#334155',
                      borderRadius: '8px',
                      fontSize: '12px',
                      color: '#f8fafc',
                    }}
                  />
                  <Legend wrapperStyle={{ fontSize: '11px' }} />
                  <Bar dataKey="avgHealth" name="Health Score" radius={[4, 4, 0, 0]} isAnimationActive={false}>
                    {zoneStats.map((entry, idx) => (
                      <Cell
                        key={idx}
                        fill={entry.avgHealth < 70 ? '#dc2626' : entry.avgHealth < 85 ? '#d97706' : '#10b981'}
                      />
                    ))}
                  </Bar>
                </BarChart>
              </ResponsiveContainer>
            </div>
          </div>
        </div>

        <div className="min-w-0 rounded-xl border border-slate-200 dark:border-slate-800 bg-white dark:bg-slate-900 p-5 space-y-4">
          <div className="flex items-center justify-between">
            <div>
              <h3 className="text-base font-display font-semibold text-slate-900 dark:text-slate-100">
                Sensor Statistical Comparison Matrix
              </h3>
              <p className="text-xs text-slate-500 dark:text-slate-400">
                Aggregated min / mean / peak envelope across {filteredHistory.length} window readings
              </p>
            </div>
          </div>

          <div className="h-56 w-full min-w-0">
            <ResponsiveContainer width="100%" height="100%" minWidth={0}>
              <LineChart data={sensorComparisonStats}>
                <CartesianGrid strokeDasharray="3 3" stroke="#334155" opacity={0.2} />
                <XAxis dataKey="alias" tick={{ fontSize: 11 }} stroke="#64748b" />
                <YAxis domain={[0, 100]} tick={{ fontSize: 11 }} stroke="#64748b" />
                <Tooltip
                  contentStyle={{
                    backgroundColor: '#0f172a',
                    borderColor: '#334155',
                    borderRadius: '8px',
                    fontSize: '12px',
                    color: '#f8fafc',
                  }}
                />
                <Line type="monotone" dataKey="health" name="Health Index" stroke="#0284c7" strokeWidth={2.5} dot={{ r: 4 }} isAnimationActive={false} />
              </LineChart>
            </ResponsiveContainer>
          </div>

          <div className="overflow-x-auto border-t border-slate-100 dark:border-slate-800 pt-3">
            <table className="w-full text-left text-xs">
              <thead className="text-slate-500 dark:text-slate-400 border-b border-slate-100 dark:border-slate-800">
                <tr>
                  <th className="py-2 pr-4 font-medium">Sensor</th>
                  <th className="py-2 pr-4 font-medium text-right">Samples</th>
                  <th className="py-2 pr-4 font-medium text-right">Min</th>
                  <th className="py-2 pr-4 font-medium text-right">Mean</th>
                  <th className="py-2 pr-4 font-medium text-right">Peak</th>
                  <th className="py-2 font-medium text-right">Health Score</th>
                </tr>
              </thead>
              <tbody className="divide-y divide-slate-100 dark:divide-slate-800">
                {sensorComparisonStats.map((st) => (
                  <tr key={st.sensor_id}>
                    <td className="py-2 pr-4">
                      <span className="font-mono font-semibold text-slate-900 dark:text-slate-100">{st.alias}</span>
                      <span className="text-slate-400 mx-1">·</span>
                      <span className="font-mono text-sky-600 dark:text-sky-400">{st.sensor_id}</span>
                      <span className="text-slate-400 mx-1.5">·</span>
                      <span className="text-slate-600 dark:text-slate-400">{st.label}</span>
                    </td>
                    <td className="py-2 pr-4 font-mono tabular-nums text-right">{st.samples}</td>
                    <td className="py-2 pr-4 font-mono tabular-nums text-right">
                      {st.min} {st.unit}
                    </td>
                    <td className="py-2 pr-4 font-mono tabular-nums text-right">
                      {st.avg} {st.unit}
                    </td>
                    <td className="py-2 pr-4 font-mono tabular-nums text-right font-semibold">
                      {st.max} {st.unit}
                    </td>
                    <td className="py-2 font-mono tabular-nums text-right font-semibold text-emerald-600 dark:text-emerald-400">
                      {st.health}/100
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

  // bridge-models
  return (
    <div className="space-y-4">
      <div className="rounded-xl border border-slate-200 dark:border-slate-800 bg-white dark:bg-slate-900 p-4 flex flex-wrap items-center justify-between gap-3">
        <div>
          <h2 className="text-lg font-display font-semibold text-slate-900 dark:text-slate-100">
            Monitored Bridge Asset Profiles & Custom 3D Import
          </h2>
          <p className="text-xs text-slate-500 dark:text-slate-400">
            Select a procedural twin topology or import your own .glb, .gltf, or .obj structural geometry
          </p>
        </div>
        <div className="flex items-center gap-2">
          {customAsset && (
            <button
              type="button"
              onClick={() => setCustomAsset(null)}
              className="px-3 py-1.5 rounded-lg border border-rose-300 dark:border-rose-900 text-xs font-medium text-rose-600 dark:text-rose-400 cursor-pointer"
            >
              Revert to Procedural Geometry
            </button>
          )}
          <button
            type="button"
            onClick={() => setImportOpen(true)}
            className="flex items-center gap-1.5 px-3.5 py-1.5 rounded-lg bg-sky-600 hover:bg-sky-700 text-white text-xs font-semibold cursor-pointer"
          >
            <FileBox className="w-3.5 h-3.5" />
            Import Custom GLB / OBJ
          </button>
        </div>
      </div>

      {customAsset && (
        <div className="rounded-xl border border-sky-500/60 bg-sky-50/40 dark:bg-sky-950/30 p-4 flex items-center justify-between text-xs">
          <div>
            <div className="font-semibold text-slate-900 dark:text-slate-100">
              Custom Asset Loaded in 3D Scene: {customAsset.name}
            </div>
            <div className="font-mono text-slate-600 dark:text-slate-400 mt-0.5">
              Format: {customAsset.format.toUpperCase()} · {(customAsset.fileSizeBytes / 1024).toFixed(1)} KB
            </div>
          </div>
        </div>
      )}

      <div className="grid grid-cols-1 md:grid-cols-3 gap-4">
        {bridges.map((b) => {
          const active = b.bridge_id === selectedBridge.bridge_id && !customAsset;
          return (
            <div
              key={b.bridge_id}
              className={`rounded-xl border p-5 flex flex-col justify-between transition-colors ${
                active
                  ? 'border-sky-600 bg-sky-50/40 dark:bg-sky-950/30'
                  : 'border-slate-200 dark:border-slate-800 bg-white dark:bg-slate-900'
              }`}
            >
              <div>
                <div className="flex items-center justify-between text-xs text-slate-500 dark:text-slate-400">
                  <span className="font-mono">{b.bridge_id}</span>
                  <Layers className="w-4 h-4 text-sky-600" />
                </div>
                <h3 className="text-base font-display font-semibold text-slate-900 dark:text-slate-100 mt-1">
                  {b.name}
                </h3>
                <p className="text-xs text-slate-600 dark:text-slate-400 mt-0.5">{b.location}</p>
                <dl className="mt-4 grid grid-cols-2 gap-2 text-xs border-t border-slate-100 dark:border-slate-800 pt-3">
                  <div>
                    <dt className="text-slate-500">Type</dt>
                    <dd className="font-medium text-slate-900 dark:text-slate-100">{b.bridge_type}</dd>
                  </div>
                  <div>
                    <dt className="text-slate-500">Main Span</dt>
                    <dd className="font-mono text-slate-900 dark:text-slate-100">{b.span_meters} m</dd>
                  </div>
                  <div>
                    <dt className="text-slate-500">Load Rating</dt>
                    <dd className="font-mono text-slate-900 dark:text-slate-100">{b.load_rating_tons} T</dd>
                  </div>
                  <div>
                    <dt className="text-slate-500">Built</dt>
                    <dd className="font-mono text-slate-900 dark:text-slate-100">{b.year_built}</dd>
                  </div>
                </dl>
              </div>
              <button
                type="button"
                onClick={() => {
                  setCustomAsset(null);
                  onSelectBridge(b.bridge_id);
                }}
                className={`mt-4 w-full py-2 px-3 rounded-lg text-xs font-semibold transition-colors cursor-pointer ${
                  active
                    ? 'bg-sky-600 text-white'
                    : 'border border-slate-300 dark:border-slate-700 hover:bg-slate-100 dark:hover:bg-slate-800 text-slate-900 dark:text-slate-100'
                }`}
              >
                {active ? 'Active in 3D Digital Twin' : 'Load Bridge Model'}
              </button>
            </div>
          );
        })}
      </div>

      <ImportBridgeModal open={importOpen} onClose={() => setImportOpen(false)} />
    </div>
  );
};
