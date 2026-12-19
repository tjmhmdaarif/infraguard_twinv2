import { create } from 'zustand';
import { WorkspacePreferences } from '../types/infraguard';

const PREFS_STORAGE_KEY = 'infraguard_workspace_preferences_v2';

export const DEFAULT_WORKSPACE_PREFERENCES: WorkspacePreferences = {
  simulation: {
    defaultDurationSec: 45,
    emitIntervalSec: 4,
    autoSyncEnvironment: true,
    autoStreamWhenIdle: true,
  },
  rendering: {
    defaultProjection: 'perspective',
    shadowsEnabled: true,
    highDetailVehicles: true,
    showZonesByDefault: true,
    showLabelsByDefault: true,
    showSensorsByDefault: true,
    defaultHeatmapMode: 'health',
    defaultMaterialMode: 'pbr-steel',
    defaultLightIntensity: 1.85,
  },
  telemetry: {
    defaultTimeRangeMinutes: 60,
    maxChartPoints: 60,
  },
  interfacePrefs: {
    openScenarioDrawerOnTwin: false,
    showBottomStatusTiles: true,
    compactTables: false,
  },
};

function mergePrefs(parsed?: Partial<WorkspacePreferences> | null): WorkspacePreferences {
  return {
    simulation: { ...DEFAULT_WORKSPACE_PREFERENCES.simulation, ...(parsed?.simulation || {}) },
    rendering: { ...DEFAULT_WORKSPACE_PREFERENCES.rendering, ...(parsed?.rendering || {}) },
    telemetry: { ...DEFAULT_WORKSPACE_PREFERENCES.telemetry, ...(parsed?.telemetry || {}) },
    interfacePrefs: { ...DEFAULT_WORKSPACE_PREFERENCES.interfacePrefs, ...(parsed?.interfacePrefs || {}) },
  };
}

function loadPrefs(): WorkspacePreferences {
  try {
    const raw = localStorage.getItem(PREFS_STORAGE_KEY) || localStorage.getItem('infraguard_workspace_preferences_v1');
    if (!raw) return DEFAULT_WORKSPACE_PREFERENCES;
    return mergePrefs(JSON.parse(raw));
  } catch {
    return DEFAULT_WORKSPACE_PREFERENCES;
  }
}

function savePrefs(prefs: WorkspacePreferences) {
  try {
    localStorage.setItem(PREFS_STORAGE_KEY, JSON.stringify(prefs));
  } catch {
    // ignore storage errors
  }
}

interface PreferencesStoreState {
  preferences: WorkspacePreferences;
  updateSimulation: (patch: Partial<WorkspacePreferences['simulation']>) => void;
  updateRendering: (patch: Partial<WorkspacePreferences['rendering']>) => void;
  updateTelemetry: (patch: Partial<WorkspacePreferences['telemetry']>) => void;
  updateInterface: (patch: Partial<WorkspacePreferences['interfacePrefs']>) => void;
  replacePreferences: (prefs: Partial<WorkspacePreferences>) => void;
  resetPreferences: () => void;
}

export const usePreferencesStore = create<PreferencesStoreState>((set) => ({
  preferences: loadPrefs(),
  updateSimulation: (patch) =>
    set((state) => {
      const next = { ...state.preferences, simulation: { ...state.preferences.simulation, ...patch } };
      savePrefs(next);
      return { preferences: next };
    }),
  updateRendering: (patch) =>
    set((state) => {
      const next = { ...state.preferences, rendering: { ...state.preferences.rendering, ...patch } };
      savePrefs(next);
      return { preferences: next };
    }),
  updateTelemetry: (patch) =>
    set((state) => {
      const next = { ...state.preferences, telemetry: { ...state.preferences.telemetry, ...patch } };
      savePrefs(next);
      return { preferences: next };
    }),
  updateInterface: (patch) =>
    set((state) => {
      const next = { ...state.preferences, interfacePrefs: { ...state.preferences.interfacePrefs, ...patch } };
      savePrefs(next);
      return { preferences: next };
    }),
  replacePreferences: (prefs) => {
    const merged = mergePrefs(prefs);
    savePrefs(merged);
    set({ preferences: merged });
  },
  resetPreferences: () => {
    savePrefs(DEFAULT_WORKSPACE_PREFERENCES);
    set({ preferences: DEFAULT_WORKSPACE_PREFERENCES });
  },
}));
