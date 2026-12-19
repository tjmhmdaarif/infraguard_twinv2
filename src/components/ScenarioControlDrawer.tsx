import React, { useEffect, useMemo, useRef, useState } from 'react';
import {
  CloudRain,
  GripHorizontal,
  Maximize2,
  Minimize2,
  Move,
  PanelRight,
  Pause,
  Play,
  Sliders,
  Square,
  Sun,
  Truck,
  Waves,
  X,
} from 'lucide-react';
import { deriveBridgeMetrics } from '../lib/sensorMapping';
import { BUILT_IN_TIMED_SCENARIOS, useScenarioStore } from '../store/scenarioStore';
import { useTwinStore } from '../store/twinStore';
import { BridgeMaterialMode, TelemetryReading } from '../types/infraguard';

interface ScenarioControlDrawerProps {
  readings: TelemetryReading[];
  onClose?: () => void;
  compact?: boolean;
  allowFloating?: boolean;
  onTriggerBackendScenario?: (scenarioId: string) => Promise<void>;
}

export const ScenarioControlDrawer: React.FC<ScenarioControlDrawerProps> = ({
  readings,
  onClose,
  compact = false,
  allowFloating = false,
  onTriggerBackendScenario,
}) => {
  const {
    weather,
    floodWaterEnabled,
    floodLevel,
    trafficDensity,
    hideVehicles,
    lightIntensity,
    bridgeMaterialMode,
    autoSyncEnvironment,
    controlPanelMode,
    controlPanelRect,
    setWeather,
    setFloodWaterEnabled,
    setFloodLevel,
    setTrafficDensity,
    setHideVehicles,
    setLightIntensity,
    setBridgeMaterialMode,
    setAutoSyncEnvironment,
    setControlPanelMode,
    setControlPanelRect,
    clampControlPanel,
    applyScenarioEnvironment,
  } = useTwinStore();

  const {
    customScenarios,
    activeScenario,
    status: timedStatus,
    elapsedSec,
    startTimedScenario,
    pauseTimedScenario,
    resumeTimedScenario,
    stopTimedScenario,
  } = useScenarioStore();

  const allScenarios = useMemo(() => [...BUILT_IN_TIMED_SCENARIOS, ...customScenarios], [customScenarios]);
  const [selectedPresetId, setSelectedPresetId] = useState<string>(allScenarios[0]?.id || 'normal-operation');
  const [showAdvancedLight, setShowAdvancedLight] = useState(false);

  const metrics = useMemo(() => deriveBridgeMetrics(readings), [readings]);

  // Drag & resize pointer tracking
  const dragStateRef = useRef<{
    type: 'move' | 'resize';
    startX: number;
    startY: number;
    origX: number;
    origY: number;
    origW: number;
    origH: number;
  } | null>(null);

  const [viewportWidth, setViewportWidth] = useState<number>(
    typeof window !== 'undefined' ? window.innerWidth : 1280
  );

  useEffect(() => {
    const onPointerMove = (e: PointerEvent) => {
      const d = dragStateRef.current;
      if (!d) return;
      const dx = e.clientX - d.startX;
      const dy = e.clientY - d.startY;
      if (d.type === 'move') {
        setControlPanelRect({ x: d.origX + dx, y: d.origY + dy });
      } else {
        setControlPanelRect({ width: d.origW + dx, height: d.origH + dy });
      }
    };
    const onPointerUp = () => {
      dragStateRef.current = null;
    };
    const onWindowResize = () => {
      setViewportWidth(window.innerWidth);
      clampControlPanel();
    };
    window.addEventListener('pointermove', onPointerMove);
    window.addEventListener('pointerup', onPointerUp);
    window.addEventListener('resize', onWindowResize);
    return () => {
      window.removeEventListener('pointermove', onPointerMove);
      window.removeEventListener('pointerup', onPointerUp);
      window.removeEventListener('resize', onWindowResize);
    };
  }, [setControlPanelRect, clampControlPanel]);

  const startDrag = (type: 'move' | 'resize', e: React.PointerEvent) => {
    e.preventDefault();
    dragStateRef.current = {
      type,
      startX: e.clientX,
      startY: e.clientY,
      origX: controlPanelRect.x,
      origY: controlPanelRect.y,
      origW: controlPanelRect.width,
      origH: controlPanelRect.height,
    };
  };

  const handleLaunchPreset = (id: string) => {
    setSelectedPresetId(id);
    const sc = allScenarios.find((s) => s.id === id);
    if (!sc) return;
    setAutoSyncEnvironment(false);
    applyScenarioEnvironment({
      weather: sc.weather,
      floodLevel: Math.max(16, Math.round(sc.floodLevel * 0.5)),
      trafficDensity: sc.trafficDensity,
      floodWaterEnabled: sc.floodLevel >= 45 || sc.weather === 'HEAVY_RAIN' || sc.weather === 'CYCLONE',
    });
    startTimedScenario(sc);
    if (onTriggerBackendScenario) {
      void onTriggerBackendScenario(sc.id);
    }
  };

  const isMobileViewport = viewportWidth < 768;
  const isFloatingActive = allowFloating && controlPanelMode === 'floating';
  const isMiniActive = allowFloating && controlPanelMode === 'mini';

  // Floating Mini-Pill Mode: compact & movable anywhere
  if (isMiniActive) {
    return (
      <div
        style={
          isMobileViewport
            ? { left: '12px', bottom: '68px' }
            : { left: `${controlPanelRect.x}px`, top: `${controlPanelRect.y}px` }
        }
        className="fixed z-40 rounded-full border border-slate-300 dark:border-slate-700 bg-white dark:bg-slate-900 shadow-lg px-3 py-1.5 flex items-center gap-2 text-xs select-none max-w-[calc(100vw-24px)]"
      >
        <button
          type="button"
          onPointerDown={(e) => startDrag('move', e)}
          className="touch-none cursor-grab active:cursor-grabbing text-slate-400 hover:text-slate-700 dark:hover:text-slate-200 p-1 min-w-[28px] min-h-[28px] flex items-center justify-center"
          title="Drag mini widget anywhere"
        >
          <GripHorizontal className="w-3.5 h-3.5" />
        </button>
        <span className="font-mono font-semibold text-slate-800 dark:text-slate-100 whitespace-nowrap">
          {metrics.bridgeIntegrityPct}% · {weather === 'HEAVY_RAIN' ? 'Storm' : weather} · {Math.round(trafficDensity * 100)}%
        </span>
        <button
          type="button"
          onClick={() => setControlPanelMode('floating')}
          className="px-2 py-0.5 rounded-full bg-sky-600 text-white text-[11px] font-medium cursor-pointer whitespace-nowrap"
          title="Expand floating widget"
        >
          <Maximize2 className="w-3 h-3 inline mr-1" />
          Open
        </button>
        {onClose && (
          <button
            type="button"
            onClick={onClose}
            className="text-slate-400 hover:text-slate-700 dark:hover:text-slate-200 cursor-pointer"
            aria-label="Close control widget"
          >
            <X className="w-3.5 h-3.5" />
          </button>
        )}
      </div>
    );
  }

  const cardBody = (
    <>
      {/* Drag Header */}
      <div
        onPointerDown={isFloatingActive && !isMobileViewport ? (e) => startDrag('move', e) : undefined}
        className={`px-3.5 py-2.5 border-b border-slate-200 dark:border-slate-800 flex items-center justify-between gap-2 select-none ${
          isFloatingActive && !isMobileViewport
            ? 'touch-none cursor-grab active:cursor-grabbing bg-slate-50/90 dark:bg-slate-950/60'
            : ''
        }`}
      >
        <div className="flex items-center gap-2 min-w-0">
          {isFloatingActive ? (
            <Move className="w-3.5 h-3.5 text-sky-600 dark:text-sky-400 shrink-0" />
          ) : (
            <Sliders className="w-3.5 h-3.5 text-sky-600 dark:text-sky-400 shrink-0" />
          )}
          <h3 className="text-xs font-display font-semibold text-slate-900 dark:text-slate-100 truncate">
            Quick Twin Controls
          </h3>
        </div>

        <div
          className="flex items-center gap-1"
          onPointerDown={(e) => e.stopPropagation()}
        >
          <button
            type="button"
            onClick={() => setAutoSyncEnvironment(!autoSyncEnvironment)}
            className={`px-2 py-0.5 rounded text-[10px] font-mono border cursor-pointer whitespace-nowrap ${
              autoSyncEnvironment
                ? 'border-emerald-500/60 bg-emerald-500/10 text-emerald-700 dark:text-emerald-300'
                : 'border-slate-300 dark:border-slate-700 text-slate-500 dark:text-slate-400'
            }`}
            title="Sync environment automatically from live telemetry"
          >
            {autoSyncEnvironment ? 'AUTO' : 'MANUAL'}
          </button>

          {allowFloating && (
            <>
              <button
                type="button"
                onClick={() => setControlPanelMode('mini')}
                className="p-1 rounded hover:bg-slate-200/70 dark:hover:bg-slate-800 text-slate-500 dark:text-slate-400 cursor-pointer"
                title="Collapse to mini pill"
              >
                <Minimize2 className="w-3.5 h-3.5" />
              </button>
              <button
                type="button"
                onClick={() => setControlPanelMode(controlPanelMode === 'floating' ? 'docked' : 'floating')}
                className="p-1 rounded hover:bg-slate-200/70 dark:hover:bg-slate-800 text-slate-500 dark:text-slate-400 cursor-pointer"
                title={controlPanelMode === 'floating' ? 'Dock inside sidebar' : 'Pop out floating widget'}
              >
                {controlPanelMode === 'floating' ? (
                  <PanelRight className="w-3.5 h-3.5" />
                ) : (
                  <Move className="w-3.5 h-3.5" />
                )}
              </button>
            </>
          )}

          {onClose && (
            <button
              type="button"
              onClick={onClose}
              className="p-1 rounded hover:bg-slate-200/70 dark:hover:bg-slate-800 text-slate-500 dark:text-slate-400 cursor-pointer"
              aria-label="Hide control panel"
            >
              <X className="w-3.5 h-3.5" />
            </button>
          )}
        </div>
      </div>

      {/* Simple & Clear Scrollable Body */}
      <div className="p-3.5 space-y-3.5 overflow-y-auto text-xs flex-1">
        {/* Compact Bridge Health Summary */}
        <div className="rounded-lg border border-slate-200 dark:border-slate-800 bg-slate-50 dark:bg-slate-950/60 px-3 py-2 flex items-center justify-between gap-2">
          <div>
            <div className="text-[10px] uppercase tracking-wide text-slate-500 dark:text-slate-400">
              Structural Health
            </div>
            <div className="text-base font-mono font-bold tabular-nums text-slate-900 dark:text-slate-100">
              {metrics.bridgeIntegrityPct}% ·{' '}
              <span
                className={
                  metrics.integrityLabel === 'CRITICAL'
                    ? 'text-rose-600 dark:text-rose-400'
                    : metrics.integrityLabel === 'ELEVATED'
                    ? 'text-amber-600 dark:text-amber-400'
                    : 'text-emerald-600 dark:text-emerald-400'
                }
              >
                {metrics.integrityLabel}
              </span>
            </div>
          </div>
          <div className="text-right font-mono text-[11px] tabular-nums text-slate-600 dark:text-slate-300">
            <div>Vib {metrics.vibrationG} g</div>
            <div>Strain {metrics.strainMicro} µε</div>
          </div>
        </div>

        {/* 1. Simple Weather + Flood Controls */}
        <section className="space-y-2 pb-3 border-b border-slate-100 dark:border-slate-800">
          <div className="font-semibold text-slate-900 dark:text-slate-100 flex items-center gap-1.5">
            <CloudRain className="w-3.5 h-3.5 text-sky-600" />
            Weather & Flood
          </div>

          <div className="grid grid-cols-3 gap-1.5">
            {(
              [
                { id: 'CLEAR', label: 'Clear' },
                { id: 'RAIN', label: 'Rain' },
                { id: 'HEAVY_RAIN', label: 'Storm' },
              ] as const
            ).map((opt) => (
              <button
                key={opt.id}
                type="button"
                onClick={() => {
                  setAutoSyncEnvironment(false);
                  setWeather(opt.id);
                }}
                className={`py-1.5 px-2 rounded-lg text-[11px] font-medium border transition-colors cursor-pointer whitespace-nowrap ${
                  weather === opt.id
                    ? 'border-sky-600 bg-sky-600 text-white'
                    : 'border-slate-200 dark:border-slate-700 text-slate-700 dark:text-slate-300 hover:bg-slate-100 dark:hover:bg-slate-800'
                }`}
              >
                {opt.label}
              </button>
            ))}
          </div>

          <div className="flex items-center justify-between pt-0.5">
            <span className="text-slate-700 dark:text-slate-300 flex items-center gap-1.5">
              <Waves className="w-3.5 h-3.5 text-cyan-600" />
              Flood Surge
            </span>
            <button
              type="button"
              onClick={() => {
                setAutoSyncEnvironment(false);
                setFloodWaterEnabled(!floodWaterEnabled);
              }}
              className={`px-3 py-1 rounded-lg text-[11px] font-semibold cursor-pointer ${
                floodWaterEnabled
                  ? 'bg-cyan-600 text-white'
                  : 'border border-slate-300 dark:border-slate-700 text-slate-600 dark:text-slate-300'
              }`}
            >
              {floodWaterEnabled ? `Active (${floodLevel}%)` : 'Normal River'}
            </button>
          </div>

          {floodWaterEnabled && (
            <input
              type="range"
              min={25}
              max={100}
              value={floodLevel}
              onChange={(e) => {
                setAutoSyncEnvironment(false);
                setFloodLevel(Number(e.target.value));
              }}
              className="w-full accent-cyan-600 cursor-pointer"
            />
          )}
        </section>

        {/* 2. Simple Traffic Controls */}
        <section className="space-y-2 pb-3 border-b border-slate-100 dark:border-slate-800">
          <div className="flex items-center justify-between">
            <span className="font-semibold text-slate-900 dark:text-slate-100 flex items-center gap-1.5">
              <Truck className="w-3.5 h-3.5 text-sky-600" />
              Traffic Density
            </span>
            <button
              type="button"
              onClick={() => setHideVehicles(!hideVehicles)}
              className={`px-2.5 py-0.5 rounded-lg border text-[11px] font-medium cursor-pointer ${
                hideVehicles
                  ? 'border-amber-500 bg-amber-500/15 text-amber-700 dark:text-amber-300'
                  : 'border-slate-200 dark:border-slate-700 text-slate-600 dark:text-slate-300'
              }`}
            >
              {hideVehicles ? 'Show Traffic' : 'Hide Traffic'}
            </button>
          </div>

          <div className="flex items-center gap-2">
            <input
              type="range"
              min={0.1}
              max={1}
              step={0.05}
              value={trafficDensity}
              onChange={(e) => {
                setAutoSyncEnvironment(false);
                setTrafficDensity(Number(e.target.value));
              }}
              className="flex-1 accent-sky-600 cursor-pointer"
            />
            <span className="font-mono tabular-nums text-slate-900 dark:text-slate-100 w-9 text-right">
              {Math.round(trafficDensity * 100)}%
            </span>
          </div>
        </section>

        {/* 3. Quick Scenario Launcher */}
        <section className="space-y-2 pb-2 border-b border-slate-100 dark:border-slate-800">
          <div className="font-semibold text-slate-900 dark:text-slate-100">Quick Scenario</div>
          <div className="flex items-center gap-1.5">
            <select
              value={selectedPresetId}
              onChange={(e) => setSelectedPresetId(e.target.value)}
              className="flex-1 min-w-0 rounded-lg border border-slate-300 dark:border-slate-700 bg-slate-50 dark:bg-slate-950 px-2 py-1.5 text-xs text-slate-900 dark:text-slate-100 cursor-pointer"
            >
              {allScenarios.map((sc) => (
                <option key={sc.id} value={sc.id}>
                  {sc.title} ({sc.severity})
                </option>
              ))}
            </select>
            <button
              type="button"
              onClick={() => handleLaunchPreset(selectedPresetId)}
              className="flex items-center gap-1 px-2.5 py-1.5 rounded-lg bg-sky-600 hover:bg-sky-700 text-white text-xs font-semibold cursor-pointer shrink-0"
            >
              <Play className="w-3 h-3" />
              Run
            </button>
          </div>

          {activeScenario && timedStatus !== 'idle' && (
            <div className="rounded-lg border border-sky-500/40 bg-sky-50/50 dark:bg-sky-950/30 p-2 space-y-1.5">
              <div className="flex items-center justify-between gap-2 text-[11px]">
                <span className="font-semibold text-slate-900 dark:text-slate-100 truncate">
                  {activeScenario.title}
                </span>
                <span className="font-mono tabular-nums text-slate-600 dark:text-slate-300 shrink-0">
                  {elapsedSec}s / {activeScenario.durationSec}s
                </span>
              </div>
              <div className="flex items-center gap-1.5">
                {timedStatus === 'running' ? (
                  <button
                    type="button"
                    onClick={pauseTimedScenario}
                    className="flex-1 py-1 rounded border border-slate-300 dark:border-slate-700 text-[11px] font-medium cursor-pointer"
                  >
                    <Pause className="w-3 h-3 inline mr-1" />
                    Pause
                  </button>
                ) : (
                  <button
                    type="button"
                    onClick={resumeTimedScenario}
                    className="flex-1 py-1 rounded bg-sky-600 text-white text-[11px] font-medium cursor-pointer"
                  >
                    <Play className="w-3 h-3 inline mr-1" />
                    Resume
                  </button>
                )}
                <button
                  type="button"
                  onClick={stopTimedScenario}
                  className="flex-1 py-1 rounded border border-rose-300 dark:border-rose-800 text-[11px] font-medium text-rose-600 dark:text-rose-400 cursor-pointer"
                >
                  <Square className="w-3 h-3 inline mr-1" />
                  Stop
                </button>
              </div>
            </div>
          )}
        </section>

        {/* Optional Appearance Toggle */}
        <div>
          <button
            type="button"
            onClick={() => setShowAdvancedLight((v) => !v)}
            className="flex items-center justify-between w-full text-[11px] font-medium text-slate-600 dark:text-slate-400 hover:text-slate-900 dark:hover:text-slate-200 cursor-pointer"
          >
            <span className="flex items-center gap-1.5">
              <Sun className="w-3.5 h-3.5 text-amber-500" />
              Lighting & Surface Mode
            </span>
            <span>{showAdvancedLight ? 'Hide' : 'Show'}</span>
          </button>

          {showAdvancedLight && (
            <div className="mt-2 space-y-2 pt-2 border-t border-slate-100 dark:border-slate-800">
              <div className="flex items-center justify-between gap-2">
                <span className="text-[11px] text-slate-500">Sun Intensity</span>
                <input
                  type="range"
                  min={0.4}
                  max={3.5}
                  step={0.05}
                  value={lightIntensity}
                  onChange={(e) => setLightIntensity(Number(e.target.value))}
                  className="w-28 accent-amber-500 cursor-pointer"
                />
              </div>
              <select
                value={bridgeMaterialMode}
                onChange={(e) => setBridgeMaterialMode(e.target.value as BridgeMaterialMode)}
                className="w-full rounded-lg border border-slate-300 dark:border-slate-700 bg-slate-50 dark:bg-slate-950 px-2 py-1 text-xs text-slate-900 dark:text-slate-100 cursor-pointer"
              >
                <option value="pbr-steel">PBR Steel</option>
                <option value="stress-tint">Stress Heat Tint</option>
                <option value="concrete-matte">Concrete Matte</option>
                <option value="wireframe-cad">Wireframe CAD</option>
              </select>
            </div>
          )}
        </div>
      </div>

      {/* Bottom-Right Resize Grip when Floating on Tablet/Desktop */}
      {isFloatingActive && !isMobileViewport && (
        <div
          onPointerDown={(e) => startDrag('resize', e)}
          className="touch-none h-5 flex items-center justify-end px-2 bg-slate-50 dark:bg-slate-950/70 border-t border-slate-200 dark:border-slate-800 cursor-nwse-resize select-none"
          title="Drag corner to resize panel"
        >
          <span className="text-[9px] font-mono text-slate-400">RESIZE ↘</span>
        </div>
      )}
    </>
  );

  if (isFloatingActive) {
    if (isMobileViewport) {
      return (
        <aside className="fixed inset-x-3 bottom-16 z-40 max-h-[60vh] rounded-xl border border-slate-300 dark:border-slate-700 bg-white dark:bg-slate-900 shadow-2xl flex flex-col overflow-hidden">
          {cardBody}
        </aside>
      );
    }
    return (
      <aside
        style={{
          left: `${controlPanelRect.x}px`,
          top: `${controlPanelRect.y}px`,
          width: `${controlPanelRect.width}px`,
          height: `${controlPanelRect.height}px`,
        }}
        className="fixed z-40 rounded-xl border border-slate-300 dark:border-slate-700 bg-white dark:bg-slate-900 shadow-2xl flex flex-col overflow-hidden"
      >
        {cardBody}
      </aside>
    );
  }

  return (
    <aside
      className={`rounded-xl border border-slate-200 dark:border-slate-800 bg-white dark:bg-slate-900 flex flex-col overflow-hidden ${
        compact ? 'max-h-[560px]' : 'h-full'
      }`}
    >
      {cardBody}
    </aside>
  );
};
