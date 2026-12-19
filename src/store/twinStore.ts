import { create } from 'zustand';
import {
  BridgeMaterialMode,
  CameraProjection,
  CustomBridgeAsset,
  HeatmapMode,
  OperatorRole,
  PlacedSensorMarker,
  ReplayFrame,
  SensorDefinition,
  TelemetryReading,
  WeatherCondition,
} from '../types/infraguard';

export type TwinDockPanel = 'none' | 'telemetry' | 'alerts' | 'events' | 'replay';

export function clampControlPanelRect(rect: { x: number; y: number; width: number; height: number }) {
  const maxW = typeof window !== 'undefined' ? window.innerWidth : 1280;
  const maxH = typeof window !== 'undefined' ? window.innerHeight : 820;
  const maxAllowedW = Math.max(240, maxW - 16);
  const width = Math.max(240, Math.min(Math.min(520, maxAllowedW), rect.width));
  const maxAllowedH = Math.max(220, maxH - 32);
  const height = Math.max(220, Math.min(maxAllowedH, rect.height));
  const maxX = Math.max(8, maxW - width - 8);
  const maxY = Math.max(8, maxH - Math.min(height, 140) - 8);
  const x = Math.max(8, Math.min(maxX, rect.x));
  const y = Math.max(8, Math.min(maxY, rect.y));
  return { x, y, width, height };
}

interface TwinStoreState {
  weather: WeatherCondition;
  floodWaterEnabled: boolean;
  floodLevel: number;
  trafficDensity: number;
  hideVehicles: boolean;
  cameraProjection: CameraProjection;
  heatmapMode: HeatmapMode;

  // Lighting & Materials (Scenario Control Drawer)
  lightX: number;
  lightY: number;
  lightZ: number;
  lightIntensity: number;
  bridgeMaterialMode: BridgeMaterialMode;

  // Collapsible Hybrid Movable/Resizable/Dockable Control Panel & Operator Role Switcher
  operatorRole: OperatorRole;
  controlPanelMode: 'floating' | 'mini' | 'docked';
  controlPanelRect: { x: number; y: number; width: number; height: number };
  scenarioDrawerOpen: boolean;
  playbackPaused: boolean;
  activeDockPanel: TwinDockPanel;

  showTraffic: boolean;
  showRiver: boolean;
  showHeatmap: boolean;
  showLoadVectors: boolean;
  showSensors: boolean;
  showZones: boolean;
  showLabels: boolean;
  autoSyncEnvironment: boolean;
  shadowsEnabled: boolean;
  highDetailVehicles: boolean;

  sensorPlacementMode: boolean;
  selectedComponentId: string | null;
  customAsset: CustomBridgeAsset | null;
  placedSensors: PlacedSensorMarker[];
  customSensors: SensorDefinition[];
  showMeshNetwork: boolean;
  selectedMeshNodeId: string | null;
  meshHudExpanded: boolean;

  // Recording & Replay
  isRecording: boolean;
  recordedFrames: ReplayFrame[];
  isReplaying: boolean;
  replayPlaying: boolean;
  replayIndex: number;

  // Web Serial live status
  serialConnected: boolean;
  serialAutoSync: boolean;
  serialLogs: string[];
  serialError: string | null;

  setWeather: (weather: WeatherCondition) => void;
  setFloodWaterEnabled: (enabled: boolean) => void;
  setFloodLevel: (level: number) => void;
  setTrafficDensity: (density: number) => void;
  setHideVehicles: (hide: boolean) => void;
  setCameraProjection: (proj: CameraProjection) => void;
  setHeatmapMode: (mode: HeatmapMode) => void;

  setLightPosition: (axis: 'x' | 'y' | 'z', val: number) => void;
  setLightIntensity: (val: number) => void;
  setBridgeMaterialMode: (mode: BridgeMaterialMode) => void;

  setOperatorRole: (role: OperatorRole) => void;
  setControlPanelMode: (mode: 'floating' | 'mini' | 'docked') => void;
  setControlPanelRect: (rect: Partial<{ x: number; y: number; width: number; height: number }>) => void;
  clampControlPanel: () => void;
  resetControlPanelRect: () => void;
  setScenarioDrawerOpen: (open: boolean) => void;
  setPlaybackPaused: (paused: boolean) => void;
  setActiveDockPanel: (panel: TwinDockPanel) => void;

  setShowTraffic: (v: boolean) => void;
  setShowRiver: (v: boolean) => void;
  setShowHeatmap: (v: boolean) => void;
  setShowLoadVectors: (v: boolean) => void;
  setShowSensors: (v: boolean) => void;
  setShowZones: (v: boolean) => void;
  setShowLabels: (v: boolean) => void;
  setAutoSyncEnvironment: (v: boolean) => void;
  setShadowsEnabled: (v: boolean) => void;
  setHighDetailVehicles: (v: boolean) => void;

  applyScenarioEnvironment: (patch: {
    weather?: WeatherCondition;
    floodLevel?: number;
    trafficDensity?: number;
    floodWaterEnabled?: boolean;
  }) => void;
  syncFromLiveReadings: (readings: TelemetryReading[]) => void;

  setSensorPlacementMode: (v: boolean) => void;
  setSelectedComponentId: (id: string | null) => void;
  setCustomAsset: (asset: CustomBridgeAsset | null) => void;
  addPlacedSensor: (marker: PlacedSensorMarker) => void;
  clearPlacedSensors: () => void;
  addCustomSensor: (sensor: SensorDefinition) => void;
  removeCustomSensor: (sensorId: string) => void;
  setShowMeshNetwork: (v: boolean) => void;
  setSelectedMeshNodeId: (id: string | null) => void;
  setMeshHudExpanded: (v: boolean) => void;

  startRecording: () => void;
  pushRecordedFrame: (readings: TelemetryReading[]) => void;
  stopRecording: () => void;
  loadReplayFrames: (frames: ReplayFrame[]) => void;
  setIsReplaying: (v: boolean) => void;
  setReplayPlaying: (v: boolean) => void;
  setReplayIndex: (idx: number) => void;

  setSerialState: (patch: Partial<Pick<TwinStoreState, 'serialConnected' | 'serialAutoSync' | 'serialError'>>) => void;
  appendSerialLog: (line: string) => void;
}

export const useTwinStore = create<TwinStoreState>((set) => ({
  weather: 'CLEAR',
  floodWaterEnabled: false,
  floodLevel: 18,
  trafficDensity: 0.65,
  hideVehicles: false,
  cameraProjection: 'perspective',
  heatmapMode: 'health',

  lightX: 20,
  lightY: 28,
  lightZ: 16,
  lightIntensity: 1.85,
  bridgeMaterialMode: 'pbr-steel',

  operatorRole: 'AUTO',
  controlPanelMode: 'floating',
  controlPanelRect: clampControlPanelRect({
    x: typeof window !== 'undefined' ? Math.max(16, window.innerWidth - 348) : 880,
    y: 235,
    width: 312,
    height: 440,
  }),
  scenarioDrawerOpen: false,
  playbackPaused: false,
  activeDockPanel: 'none',

  showTraffic: true,
  showRiver: true,
  showHeatmap: false,
  showLoadVectors: false,
  showSensors: true,
  showZones: true,
  showLabels: true,
  autoSyncEnvironment: true,
  shadowsEnabled: true,
  highDetailVehicles: true,

  sensorPlacementMode: false,
  selectedComponentId: null,
  customAsset: null,
  placedSensors: [],
  customSensors: [],
  showMeshNetwork: true,
  selectedMeshNodeId: null,
  meshHudExpanded: true,

  isRecording: false,
  recordedFrames: [],
  isReplaying: false,
  replayPlaying: false,
  replayIndex: 0,

  serialConnected: false,
  serialAutoSync: true,
  serialLogs: [],
  serialError: null,

  setWeather: (weather) =>
    set((state) => ({
      weather,
      floodWaterEnabled: weather === 'HEAVY_RAIN' || weather === 'CYCLONE' ? true : state.floodWaterEnabled,
    })),
  setFloodWaterEnabled: (floodWaterEnabled) =>
    set((state) => ({
      floodWaterEnabled,
      showRiver: true,
      floodLevel: floodWaterEnabled ? Math.max(58, state.floodLevel) : 18,
    })),
  setFloodLevel: (floodLevel) => set({ floodLevel: Math.max(0, Math.min(100, floodLevel)) }),
  setTrafficDensity: (trafficDensity) => set({ trafficDensity: Math.max(0.05, Math.min(1, trafficDensity)) }),
  setHideVehicles: (hideVehicles) => set({ hideVehicles, showTraffic: !hideVehicles }),
  setCameraProjection: (cameraProjection) => set({ cameraProjection }),
  setHeatmapMode: (heatmapMode) => set({ heatmapMode }),

  setLightPosition: (axis, val) =>
    set(() => {
      const clamped = Math.max(-45, Math.min(45, val));
      if (axis === 'x') return { lightX: clamped };
      if (axis === 'y') return { lightY: Math.max(4, clamped) };
      return { lightZ: clamped };
    }),
  setLightIntensity: (lightIntensity) => set({ lightIntensity: Math.max(0.2, Math.min(4, lightIntensity)) }),
  setBridgeMaterialMode: (bridgeMaterialMode) =>
    set({
      bridgeMaterialMode,
      showHeatmap: bridgeMaterialMode === 'stress-tint',
    }),

  setOperatorRole: (operatorRole) => set({ operatorRole }),
  setControlPanelMode: (controlPanelMode) => set({ controlPanelMode }),
  setControlPanelRect: (patch) =>
    set((state) => ({
      controlPanelRect: clampControlPanelRect({
        x: patch.x ?? state.controlPanelRect.x,
        y: patch.y ?? state.controlPanelRect.y,
        width: patch.width ?? state.controlPanelRect.width,
        height: patch.height ?? state.controlPanelRect.height,
      }),
    })),
  clampControlPanel: () =>
    set((state) => ({
      controlPanelRect: clampControlPanelRect(state.controlPanelRect),
    })),
  resetControlPanelRect: () =>
    set({
      controlPanelRect: clampControlPanelRect({ x: 24, y: 120, width: 310, height: 460 }),
    }),
  setScenarioDrawerOpen: (scenarioDrawerOpen) => set({ scenarioDrawerOpen }),
  setPlaybackPaused: (playbackPaused) => set({ playbackPaused }),
  setActiveDockPanel: (activeDockPanel) =>
    set((state) => ({ activeDockPanel: state.activeDockPanel === activeDockPanel ? 'none' : activeDockPanel })),

  setShowTraffic: (showTraffic) => set({ showTraffic, hideVehicles: !showTraffic }),
  setShowRiver: (showRiver) => set({ showRiver }),
  setShowHeatmap: (showHeatmap) => set({ showHeatmap }),
  setShowLoadVectors: (showLoadVectors) => set({ showLoadVectors }),
  setShowSensors: (showSensors) => set({ showSensors }),
  setShowZones: (showZones) => set({ showZones }),
  setShowLabels: (showLabels) => set({ showLabels }),
  setAutoSyncEnvironment: (autoSyncEnvironment) => set({ autoSyncEnvironment }),
  setShadowsEnabled: (shadowsEnabled) => set({ shadowsEnabled }),
  setHighDetailVehicles: (highDetailVehicles) => set({ highDetailVehicles }),

  applyScenarioEnvironment: ({ weather, floodLevel, trafficDensity, floodWaterEnabled }) =>
    set((state) => {
      const nextFlood = typeof floodLevel === 'number' ? Math.max(0, Math.min(100, floodLevel)) : state.floodLevel;
      const nextFloodOn =
        typeof floodWaterEnabled === 'boolean'
          ? floodWaterEnabled
          : nextFlood >= 45 || weather === 'HEAVY_RAIN' || weather === 'CYCLONE';
      return {
        weather: weather ?? state.weather,
        floodLevel: nextFlood,
        floodWaterEnabled: nextFloodOn,
        trafficDensity:
          typeof trafficDensity === 'number' ? Math.max(0.05, Math.min(1, trafficDensity)) : state.trafficDensity,
      };
    }),

  syncFromLiveReadings: (readings) =>
    set((state) => {
      if (!state.autoSyncEnvironment || readings.length === 0) return state;
      const rain = readings.find((r) => r.sensor_id === 'SEN-03');
      const hum = readings.find((r) => r.sensor_id === 'SEN-02');
      const az = readings.find((r) => r.sensor_id === 'SEN-06');
      const tension = readings.find((r) => r.sensor_id === 'SEN-07');
      const tilt = readings.find((r) => r.sensor_id === 'SEN-09');

      const rainWet = rain && rain.status !== 'STALE' ? rain.calibrated_value : 0;
      const humVal = hum?.calibrated_value ?? 65;
      const azAbs = Math.abs(az?.calibrated_value ?? 0.2);

      let nextWeather: WeatherCondition = state.weather;
      if (rainWet >= 80 || (rainWet >= 65 && azAbs >= 2.2)) {
        nextWeather = 'CYCLONE';
      } else if (rainWet >= 55) {
        nextWeather = 'HEAVY_RAIN';
      } else if (rainWet >= 20) {
        nextWeather = 'RAIN';
      } else if (humVal >= 90 && rainWet < 15) {
        nextWeather = 'FOG';
      } else if (rainWet < 12 && state.weather !== 'CLEAR') {
        nextWeather = 'CLEAR';
      }

      const tiltBoost = Math.min(25, Math.abs(tilt?.calibrated_value ?? 0) * 18);
      const targetFlood = Math.round(Math.max(12, Math.min(96, 14 + rainWet * 0.72 + tiltBoost)));
      const nextFloodEnabled = targetFlood >= 45 || nextWeather === 'HEAVY_RAIN' || nextWeather === 'CYCLONE';

      const loadRatio = tension ? Math.max(0.2, Math.min(1, (tension.calibrated_value - 1800) / 3400)) : state.trafficDensity;
      const targetTraffic = Number(loadRatio.toFixed(2));

      if (
        nextWeather === state.weather &&
        nextFloodEnabled === state.floodWaterEnabled &&
        Math.abs(targetFlood - state.floodLevel) < 2 &&
        Math.abs(targetTraffic - state.trafficDensity) < 0.04
      ) {
        return state;
      }

      return {
        weather: nextWeather,
        floodLevel: targetFlood,
        floodWaterEnabled: nextFloodEnabled,
        trafficDensity: targetTraffic,
      };
    }),

  setSensorPlacementMode: (sensorPlacementMode) => set({ sensorPlacementMode }),
  setSelectedComponentId: (selectedComponentId) => set({ selectedComponentId }),
  setCustomAsset: (customAsset) =>
    set((state) => {
      if (state.customAsset?.objectUrl) {
        URL.revokeObjectURL(state.customAsset.objectUrl);
      }
      return { customAsset };
    }),
  addPlacedSensor: (marker) => set((state) => ({ placedSensors: [...state.placedSensors, marker] })),
  clearPlacedSensors: () => set({ placedSensors: [] }),
  addCustomSensor: (sensor) =>
    set((state) => ({ customSensors: [...state.customSensors.filter((s) => s.sensor_id !== sensor.sensor_id), sensor] })),
  removeCustomSensor: (sensorId) =>
    set((state) => ({ customSensors: state.customSensors.filter((s) => s.sensor_id !== sensorId) })),

  startRecording: () => set({ isRecording: true, recordedFrames: [], isReplaying: false, replayPlaying: false }),
  pushRecordedFrame: (readings) =>
    set((state) => {
      if (!state.isRecording || readings.length === 0) return state;
      const frame: ReplayFrame = { timestamp: new Date().toISOString(), readings };
      return { recordedFrames: [...state.recordedFrames.slice(-119), frame] };
    }),
  stopRecording: () => set({ isRecording: false }),
  loadReplayFrames: (frames) =>
    set({ recordedFrames: frames, isReplaying: frames.length > 0, replayIndex: 0, replayPlaying: false }),
  setIsReplaying: (isReplaying) => set({ isReplaying, replayPlaying: false }),
  setReplayPlaying: (replayPlaying) => set({ replayPlaying }),
  setReplayIndex: (replayIndex) => set({ replayIndex }),

  setSerialState: (patch) => set(patch),
  appendSerialLog: (line) => set((state) => ({ serialLogs: [...state.serialLogs.slice(-39), line] })),
  setShowMeshNetwork: (showMeshNetwork) => set({ showMeshNetwork }),
  setSelectedMeshNodeId: (selectedMeshNodeId) => set({ selectedMeshNodeId }),
  setMeshHudExpanded: (meshHudExpanded) => set({ meshHudExpanded }),
}));
