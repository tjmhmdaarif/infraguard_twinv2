import { SensorDefinition, TelemetryReading } from '../types/infraguard';

export interface DerivedBridgeMetrics {
  vibrationMs2: number;
  vibrationG: number;
  strainMicro: number;
  loadKn: number;
  displacementMm: number;
  temperatureC: number;
  humidityPct: number;
  rainWetPct: number;
  rainfallMmH: number;
  pierTiltDeg: number;
  bridgeIntegrityPct: number;
  integrityLabel: 'STABLE' | 'ELEVATED' | 'CRITICAL';
  strainBarPct: number;
  vibrationBarPct: number;
}

export function getSensorAlias(sensor?: Pick<SensorDefinition, 'sensor_id' | 'alias'>): string {
  if (!sensor) return '';
  return sensor.alias || sensor.sensor_id;
}

export function getSensorDualId(sensor?: Pick<SensorDefinition, 'sensor_id' | 'alias'>): string {
  if (!sensor) return '';
  return sensor.alias ? `${sensor.alias} · ${sensor.sensor_id}` : sensor.sensor_id;
}

export function deriveBridgeMetrics(readings: TelemetryReading[]): DerivedBridgeMetrics {
  const getCal = (sid: string, fallback: number) =>
    readings.find((r) => r.sensor_id === sid)?.calibrated_value ?? fallback;

  const temperatureC = getCal('SEN-01', 28.2);
  const humidityPct = getCal('SEN-02', 66.5);
  const rainWetPct = getCal('SEN-03', 4.5);
  const ax = Math.abs(getCal('SEN-04', 0.22));
  const ay = Math.abs(getCal('SEN-05', 0.18));
  const az = Math.abs(getCal('SEN-06', 0.34));
  const loadKn = getCal('SEN-07', 3120);
  const displacementMm = getCal('SEN-08', 18.4);
  const pierTiltDeg = Math.abs(getCal('SEN-09', 0.14));

  const vibrationMs2 = Number(Math.max(ax, ay, az).toFixed(2));
  const vibrationG = Number((vibrationMs2 / 9.81).toFixed(3));
  const strainMicro = Math.max(
    40,
    Math.round((loadKn - 1400) * 0.145 + displacementMm * 4.2 + pierTiltDeg * 90)
  );
  const rainfallMmH = Number((Math.max(0, rainWetPct) * 0.85).toFixed(1));

  const avgHealth =
    readings.length > 0
      ? Math.round(readings.reduce((sum, r) => sum + r.health_score, 0) / readings.length)
      : 96;

  const hasCrit = readings.some((r) => r.status === 'CRITICAL');
  const hasWarn = readings.some((r) => r.status === 'WARNING' || r.status === 'STALE');

  const integrityLabel: DerivedBridgeMetrics['integrityLabel'] =
    avgHealth < 68 || hasCrit ? 'CRITICAL' : avgHealth < 86 || hasWarn ? 'ELEVATED' : 'STABLE';

  const strainBarPct = Math.min(100, Math.max(6, Math.round((strainMicro / 900) * 100)));
  const vibrationBarPct = Math.min(100, Math.max(4, Math.round((vibrationMs2 / 5.5) * 100)));

  return {
    vibrationMs2,
    vibrationG,
    strainMicro,
    loadKn,
    displacementMm,
    temperatureC,
    humidityPct,
    rainWetPct,
    rainfallMmH,
    pierTiltDeg,
    bridgeIntegrityPct: avgHealth,
    integrityLabel,
    strainBarPct,
    vibrationBarPct,
  };
}
