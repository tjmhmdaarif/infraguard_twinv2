import { create } from 'zustand';
import { TimedScenarioConfig } from '../types/infraguard';

const STORAGE_KEY = 'infraguard_custom_scenarios_v1';

export const BUILT_IN_TIMED_SCENARIOS: TimedScenarioConfig[] = [
  {
    id: 'normal-operation',
    title: 'Normal Operation',
    subtitle: 'Baseline clear weather & balanced arterial traffic',
    summary: 'Nominal bridge oscillation, dry drainage scuppers, and light mixed vehicular flow across all 6 zones.',
    severity: 'INFO',
    durationSec: 30,
    weather: 'CLEAR',
    floodLevel: 16,
    trafficDensity: 0.45,
    readingsEnvelope: {
      temp: 27.4,
      hum: 62.0,
      rainAdc: 1012,
      ax: 0.18,
      ay: 0.14,
      az: 0.28,
      tension: 2950,
      disp: 17.5,
      tilt: 0.12,
    },
  },
  {
    id: 'medium-traffic',
    title: 'Medium Traffic',
    subtitle: 'Steady commuter peak lane occupancy',
    summary: 'Increases bridge vehicle fleet density to 65% with mild stay cable load variations under nominal structural damping.',
    severity: 'INFO',
    durationSec: 35,
    weather: 'CLEAR',
    floodLevel: 18,
    trafficDensity: 0.65,
    readingsEnvelope: {
      temp: 29.8,
      hum: 64.5,
      rainAdc: 1005,
      ax: 0.48,
      ay: 0.34,
      az: 0.72,
      tension: 3420,
      disp: 22.0,
      tilt: 0.18,
    },
  },
  {
    id: 'heavy-traffic',
    title: 'Heavy Traffic',
    subtitle: 'Dense multi-lane congestion elevating midspan strain',
    summary: 'Raises deck traffic density to 85% and stay tension toward 4,280 kN with moderate deck vibration.',
    severity: 'WARNING',
    durationSec: 40,
    weather: 'CLEAR',
    floodLevel: 20,
    trafficDensity: 0.85,
    readingsEnvelope: {
      temp: 32.1,
      hum: 66.2,
      rainAdc: 998,
      ax: 1.65,
      ay: 0.95,
      az: 2.15,
      tension: 4280,
      disp: 31.0,
      tilt: 0.31,
    },
  },
  {
    id: 'freight-vibration',
    title: 'Extreme Heavy Vehicle',
    subtitle: 'Elevated AX/AY/AZ dynamic acceleration + stay cable load spike',
    summary:
      'Drives dense heavy freight convoys across midspan (AZ 5.18 m/s², AX 3.74 m/s², stay tension 5,040 kN) while triggering live structural alarms.',
    severity: 'CRITICAL',
    durationSec: 40,
    weather: 'CLEAR',
    floodLevel: 24,
    trafficDensity: 0.98,
    readingsEnvelope: {
      temp: 33.4,
      hum: 68.0,
      rainAdc: 990,
      ax: 3.74,
      ay: 2.12,
      az: 5.18,
      tension: 5040,
      disp: 41.0,
      tilt: 0.38,
    },
  },
  {
    id: 'monsoon-runoff',
    title: 'Heavy Rain',
    subtitle: 'High Rain ADC drop + elevated humidity & drainage saturation',
    summary:
      'Ramps rain deck wetness toward 88.5%, swells coastal river stage to 82%, and stresses Z2-DRAINAGE scupper runoff capacity.',
    severity: 'CRITICAL',
    durationSec: 45,
    weather: 'HEAVY_RAIN',
    floodLevel: 82,
    trafficDensity: 0.45,
    readingsEnvelope: {
      temp: 24.1,
      hum: 95.4,
      rainAdc: 118,
      ax: 1.15,
      ay: 1.72,
      az: 1.4,
      tension: 3580,
      disp: 24.0,
      tilt: 0.92,
    },
  },
  {
    id: 'sudden-vibration-anomaly',
    title: 'Sudden Vibration Anomaly',
    subtitle: 'Sharp vertical & longitudinal resonance pulse on Z3-MIDSPAN',
    summary: 'Injects an abrupt midspan dynamic impact spike across VIB-01 and VIB-03 while keeping clear surface conditions.',
    severity: 'CRITICAL',
    durationSec: 30,
    weather: 'CLEAR',
    floodLevel: 22,
    trafficDensity: 0.58,
    readingsEnvelope: {
      temp: 30.2,
      hum: 64.0,
      rainAdc: 992,
      ax: 3.92,
      ay: 1.85,
      az: 4.88,
      tension: 4050,
      disp: 28.5,
      tilt: 0.42,
    },
  },
  {
    id: 'localized-strain-increase',
    title: 'Localized Strain Increase',
    subtitle: 'Concentrated stay anchorage & pier inclinometer load buildup',
    summary: 'Elevates STR-02 stay tension (4,560 kN) and STR-03 pier inclination (1.08 deg) around West Pylon & South Pier.',
    severity: 'WARNING',
    durationSec: 35,
    weather: 'CLEAR',
    floodLevel: 34,
    trafficDensity: 0.72,
    readingsEnvelope: {
      temp: 35.6,
      hum: 61.0,
      rainAdc: 1004,
      ax: 0.92,
      ay: 0.84,
      az: 1.35,
      tension: 4560,
      disp: 36.2,
      tilt: 1.08,
    },
  },
  {
    id: 'excessive-displacement',
    title: 'Excessive Displacement',
    subtitle: 'Thermal & mechanical excursion past LVDT joint threshold',
    summary: 'Drives DIST-01 East Abutment expansion joint displacement to 54.6 mm alongside elevated 44.8 °C deck temperatures.',
    severity: 'CRITICAL',
    durationSec: 35,
    weather: 'CLEAR',
    floodLevel: 20,
    trafficDensity: 0.62,
    readingsEnvelope: {
      temp: 44.8,
      hum: 48.0,
      rainAdc: 1018,
      ax: 0.85,
      ay: 0.54,
      az: 1.12,
      tension: 4120,
      disp: 54.6,
      tilt: 0.55,
    },
  },
  {
    id: 'sensor-adc-anomaly',
    title: 'Sensor Failure',
    subtitle: 'Out-of-range raw ADC reading (1099 ADC) flagged for probe inspection',
    summary:
      'Injects raw ADC saturation on SEN-03 so the staged pipeline routes it as a sensor verification anomaly rather than false structural damage.',
    severity: 'WARNING',
    durationSec: 25,
    weather: 'FOG',
    floodLevel: 32,
    trafficDensity: 0.55,
    readingsEnvelope: {
      temp: 28.1,
      hum: 77.6,
      rainAdc: 1099,
      ax: 0.25,
      ay: 0.18,
      az: 0.3,
      tension: 3120,
      disp: 21.0,
      tilt: 0.14,
    },
  },
  {
    id: 'communication-failure',
    title: 'Communication Failure',
    subtitle: 'MQTT broker heartbeat stall & node packet timeout simulation',
    summary: 'Simulates an intermittent telemetry dropout (-1 ADC rail fault) on drainage & midspan channels to test deduplication.',
    severity: 'WARNING',
    durationSec: 25,
    weather: 'FOG',
    floodLevel: 28,
    trafficDensity: 0.4,
    readingsEnvelope: {
      temp: 27.9,
      hum: 74.2,
      rainAdc: -1,
      ax: 0.12,
      ay: 0.1,
      az: 0.16,
      tension: 3010,
      disp: 19.2,
      tilt: 0.16,
    },
  },
  {
    id: 'coastal-cyclone',
    title: 'Combined Traffic + Rain',
    subtitle: 'Heavy storm runoff, lateral sway (AY) & 90% river flood stage',
    summary:
      'Combines intense rainfall and active river surge around East Pier footings with steady commuter traffic and strong crosswind sway.',
    severity: 'CRITICAL',
    durationSec: 55,
    weather: 'HEAVY_RAIN',
    floodLevel: 90,
    trafficDensity: 0.72,
    readingsEnvelope: {
      temp: 23.2,
      hum: 96.5,
      rainAdc: 95,
      ax: 2.1,
      ay: 3.15,
      az: 3.65,
      tension: 4480,
      disp: 35.0,
      tilt: 1.48,
    },
  },
  {
    id: 'combined-traffic-structural',
    title: 'Combined Traffic + Structural Anomaly',
    subtitle: 'Freight overload, midspan resonance & joint displacement',
    summary:
      'Multi-fault stress drill combining dense freight traffic, 5,220 kN stay load, 4.95 m/s² vertical shock, and floodwater pressure.',
    severity: 'CRITICAL',
    durationSec: 50,
    weather: 'RAIN',
    floodLevel: 68,
    trafficDensity: 0.96,
    readingsEnvelope: {
      temp: 31.8,
      hum: 88.4,
      rainAdc: 280,
      ax: 3.65,
      ay: 2.35,
      az: 4.95,
      tension: 5220,
      disp: 49.4,
      tilt: 1.56,
    },
  },
];

function loadCustomScenarios(): TimedScenarioConfig[] {
  try {
    const raw = localStorage.getItem(STORAGE_KEY);
    if (!raw) return [];
    const parsed = JSON.parse(raw);
    return Array.isArray(parsed) ? parsed : [];
  } catch {
    return [];
  }
}

function saveCustomScenarios(items: TimedScenarioConfig[]) {
  try {
    localStorage.setItem(STORAGE_KEY, JSON.stringify(items));
  } catch {
    // ignore storage quota errors
  }
}

export type ScenarioRunStatus = 'idle' | 'running' | 'paused' | 'completed';

interface ScenarioStoreState {
  customScenarios: TimedScenarioConfig[];
  activeScenario: TimedScenarioConfig | null;
  status: ScenarioRunStatus;
  elapsedSec: number;
  emittedTicks: number;

  startTimedScenario: (scenario: TimedScenarioConfig) => void;
  pauseTimedScenario: () => void;
  resumeTimedScenario: () => void;
  stopTimedScenario: () => void;
  resetTimedScenario: () => void;
  advanceElapsed: (deltaSec: number) => void;
  markTickEmitted: () => void;
  addCustomScenario: (scenario: TimedScenarioConfig) => void;
  removeCustomScenario: (id: string) => void;
}

export const useScenarioStore = create<ScenarioStoreState>((set) => ({
  customScenarios: loadCustomScenarios(),
  activeScenario: null,
  status: 'idle',
  elapsedSec: 0,
  emittedTicks: 0,

  startTimedScenario: (scenario) =>
    set({
      activeScenario: scenario,
      status: 'running',
      elapsedSec: 0,
      emittedTicks: 0,
    }),

  pauseTimedScenario: () =>
    set((state) => (state.status === 'running' ? { status: 'paused' } : state)),

  resumeTimedScenario: () =>
    set((state) => (state.status === 'paused' ? { status: 'running' } : state)),

  stopTimedScenario: () =>
    set({
      status: 'idle',
      elapsedSec: 0,
      activeScenario: null,
      emittedTicks: 0,
    }),

  resetTimedScenario: () =>
    set((state) => ({
      elapsedSec: 0,
      emittedTicks: 0,
      status: state.activeScenario ? 'paused' : 'idle',
    })),

  advanceElapsed: (deltaSec) =>
    set((state) => {
      if (state.status !== 'running' || !state.activeScenario) return state;
      const next = Math.min(state.activeScenario.durationSec, state.elapsedSec + deltaSec);
      const completed = next >= state.activeScenario.durationSec;
      return {
        elapsedSec: next,
        status: completed ? 'completed' : 'running',
      };
    }),

  markTickEmitted: () => set((state) => ({ emittedTicks: state.emittedTicks + 1 })),

  addCustomScenario: (scenario) =>
    set((state) => {
      const next = [...state.customScenarios.filter((s) => s.id !== scenario.id), { ...scenario, isCustom: true }];
      saveCustomScenarios(next);
      return { customScenarios: next };
    }),

  removeCustomScenario: (id) =>
    set((state) => {
      const next = state.customScenarios.filter((s) => s.id !== id);
      saveCustomScenarios(next);
      return { customScenarios: next };
    }),
}));
