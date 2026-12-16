import type { BridgeModel, ScenarioDefinition, SensorDefinition } from '../src/types/infraguard.ts';

export const BRIDGE_MODELS: BridgeModel[] = [
  {
    bridge_id: 'BRG-GODAVARI-01',
    name: 'Kaveri Cable-Stayed Crossing',
    location: 'Corridor NH-47 · Km 118.4',
    bridge_type: 'Cable-Stayed',
    span_meters: 480,
    lanes: 6,
    load_rating_tons: 120,
    zones: ['Z1-DECK-NORTH', 'Z2-DRAINAGE', 'Z3-MIDSPAN', 'Z4-PYLON-WEST', 'Z5-ABUTMENT-EAST', 'Z6-PIER-SOUTH'],
    year_built: 2021,
    status: 'OPERATIONAL',
  },
  {
    bridge_id: 'BRG-COASTAL-02',
    name: 'Ennore Tidal Suspension Span',
    location: 'Coastal Freight Link · Sector 4',
    bridge_type: 'Suspension',
    span_meters: 720,
    lanes: 4,
    load_rating_tons: 150,
    zones: ['Z1-DECK-NORTH', 'Z2-DRAINAGE', 'Z3-MIDSPAN', 'Z4-PYLON-WEST', 'Z5-ABUTMENT-EAST', 'Z6-PIER-SOUTH'],
    year_built: 2019,
    status: 'CAUTION',
  },
  {
    bridge_id: 'BRG-RAIL-03',
    name: 'Western Ghats Steel Arch Viaduct',
    location: 'Highland Rail & Freight Spine',
    bridge_type: 'Arch-Truss',
    span_meters: 340,
    lanes: 2,
    load_rating_tons: 180,
    zones: ['Z1-DECK-NORTH', 'Z2-DRAINAGE', 'Z3-MIDSPAN', 'Z4-PYLON-WEST', 'Z5-ABUTMENT-EAST', 'Z6-PIER-SOUTH'],
    year_built: 2023,
    status: 'OPERATIONAL',
  },
];

export const SENSOR_REGISTRY: SensorDefinition[] = [
  {
    sensor_id: 'SEN-01',
    alias: 'TEMP-01',
    sensor_type: 'Thermal',
    metric_name: 'temperature',
    label: 'Deck Thermal Probe',
    zone_id: 'Z1-DECK-NORTH',
    zone_label: 'North Deck Approach',
    unit: '°C',
    raw_unit: '°C',
    nominal_min: 10,
    nominal_max: 38,
    warn_threshold: 40,
    crit_threshold: 48,
    esp32_field: 'TEMP',
    position_3d: [-11.5, 1.4, 2.2],
    signal_strength: 97,
    battery_pct: 94,
  },
  {
    sensor_id: 'SEN-02',
    alias: 'STR-01',
    sensor_type: 'Humidity / Strain',
    metric_name: 'humidity',
    label: 'Deck Relative Humidity',
    zone_id: 'Z1-DECK-NORTH',
    zone_label: 'North Deck Approach',
    unit: '% RH',
    raw_unit: '% RH',
    nominal_min: 30,
    nominal_max: 82,
    warn_threshold: 86,
    crit_threshold: 94,
    esp32_field: 'HUM',
    position_3d: [-11.5, 1.4, -2.2],
    signal_strength: 96,
    battery_pct: 92,
  },
  {
    sensor_id: 'SEN-03',
    alias: 'RAIN-01',
    sensor_type: 'Rainfall / Runoff',
    metric_name: 'rain_moisture',
    label: 'Surface Runoff & Rain Node',
    zone_id: 'Z2-DRAINAGE',
    zone_label: 'Scupper Drainage Channel',
    unit: '% Wet',
    raw_unit: 'ADC',
    nominal_min: 0,
    nominal_max: 40,
    warn_threshold: 65,
    crit_threshold: 85,
    esp32_field: 'RAIN',
    position_3d: [-5.5, 0.9, 2.7],
    signal_strength: 95,
    battery_pct: 91,
  },
  {
    sensor_id: 'SEN-04',
    alias: 'VIB-01',
    sensor_type: 'Vibration (X)',
    metric_name: 'accel_x',
    label: 'Longitudinal Vibration (AX)',
    zone_id: 'Z3-MIDSPAN',
    zone_label: 'Center Box Girder Span',
    unit: 'm/s²',
    raw_unit: 'm/s²',
    nominal_min: -0.6,
    nominal_max: 0.6,
    warn_threshold: 1.8,
    crit_threshold: 3.5,
    esp32_field: 'AX',
    position_3d: [-1.5, 1.1, 0.0],
    signal_strength: 99,
    battery_pct: 96,
  },
  {
    sensor_id: 'SEN-05',
    alias: 'VIB-02',
    sensor_type: 'Vibration (Y)',
    metric_name: 'accel_y',
    label: 'Lateral Sway Accel (AY)',
    zone_id: 'Z3-MIDSPAN',
    zone_label: 'Center Box Girder Span',
    unit: 'm/s²',
    raw_unit: 'm/s²',
    nominal_min: -0.5,
    nominal_max: 0.5,
    warn_threshold: 1.5,
    crit_threshold: 3.0,
    esp32_field: 'AY',
    position_3d: [0.0, 1.1, 2.5],
    signal_strength: 98,
    battery_pct: 95,
  },
  {
    sensor_id: 'SEN-06',
    alias: 'VIB-03',
    sensor_type: 'Vibration (Z)',
    metric_name: 'accel_z',
    label: 'Vertical Deck Impact (AZ)',
    zone_id: 'Z3-MIDSPAN',
    zone_label: 'Center Box Girder Span',
    unit: 'm/s²',
    raw_unit: 'm/s²',
    nominal_min: -0.8,
    nominal_max: 0.8,
    warn_threshold: 2.2,
    crit_threshold: 4.5,
    esp32_field: 'AZ',
    position_3d: [1.5, 1.1, -2.5],
    signal_strength: 98,
    battery_pct: 97,
  },
  {
    sensor_id: 'SEN-07',
    alias: 'STR-02',
    sensor_type: 'Stay Load / Strain',
    metric_name: 'cable_tension',
    label: 'Stay Cable Load Cell',
    zone_id: 'Z4-PYLON-WEST',
    zone_label: 'West Main Pylon',
    unit: 'kN',
    raw_unit: 'mV/V',
    nominal_min: 2400,
    nominal_max: 3900,
    warn_threshold: 4200,
    crit_threshold: 4900,
    position_3d: [-6.5, 6.2, 0.0],
    signal_strength: 94,
    battery_pct: 89,
  },
  {
    sensor_id: 'SEN-08',
    alias: 'DIST-01',
    sensor_type: 'Displacement',
    metric_name: 'expansion_disp',
    label: 'Expansion Joint LVDT',
    zone_id: 'Z5-ABUTMENT-EAST',
    zone_label: 'East Abutment Bearing',
    unit: 'mm',
    raw_unit: 'mm',
    nominal_min: 8,
    nominal_max: 32,
    warn_threshold: 38,
    crit_threshold: 52,
    position_3d: [12.0, 0.9, 0.0],
    signal_strength: 93,
    battery_pct: 88,
  },
  {
    sensor_id: 'SEN-09',
    alias: 'STR-03',
    sensor_type: 'Pier Strain / Tilt',
    metric_name: 'pier_tilt',
    label: 'Substructure Pier Inclinometer',
    zone_id: 'Z6-PIER-SOUTH',
    zone_label: 'East Main Pier Footing',
    unit: 'deg',
    raw_unit: 'deg',
    nominal_min: 0,
    nominal_max: 0.45,
    warn_threshold: 0.85,
    crit_threshold: 1.5,
    position_3d: [6.5, -2.2, 0.0],
    signal_strength: 91,
    battery_pct: 87,
  },
];

export const SCENARIOS: ScenarioDefinition[] = [
  {
    id: 'normal-operation',
    title: 'Normal Operation',
    subtitle: 'Baseline clear weather & balanced arterial bridge flow',
    source_mode: 'SIMULATION',
    severity: 'INFO',
    summary: 'Maintains nominal structural oscillation, dry drainage scuppers, and steady light-to-moderate mixed traffic.',
  },
  {
    id: 'medium-traffic',
    title: 'Medium Traffic',
    subtitle: 'Commuter peak lane occupancy without overload alarms',
    source_mode: 'SIMULATION',
    severity: 'INFO',
    summary: 'Increases bridge vehicle fleet density to 65% with mild stay cable load variations under nominal structural damping.',
  },
  {
    id: 'heavy-traffic',
    title: 'Heavy Traffic',
    subtitle: 'Dense multi-lane congestion elevating midspan strain',
    source_mode: 'SIMULATION',
    severity: 'WARNING',
    summary: 'Raises deck traffic density to 85% and stay tension toward 4,280 kN to exercise warning deduplication.',
  },
  {
    id: 'freight-vibration',
    title: 'Extreme Heavy Vehicle',
    subtitle: 'Elevated AX/AY/AZ dynamic acceleration + stay cable load spike',
    source_mode: 'SIMULATION',
    severity: 'CRITICAL',
    summary:
      'Simulates an overloaded multi-axle freight convoy crossing midspan (AZ 5.18 m/s², AX 3.74 m/s², Cable Tension 5,040 kN), triggering immediate CRITICAL structural inspection workflow.',
  },
  {
    id: 'monsoon-runoff',
    title: 'Heavy Rain',
    subtitle: 'High Rain ADC drop + elevated humidity & drainage saturation',
    source_mode: 'SIMULATION',
    severity: 'CRITICAL',
    summary:
      'Simulates intense monsoon rainfall (RAIN ADC dropping to 118 -> 88.5% surface wetness, HUM 95.4%) triggering deck drainage runoff alerts and compliance wet-weather safety logging.',
  },
  {
    id: 'sudden-vibration-anomaly',
    title: 'Sudden Vibration Anomaly',
    subtitle: 'Sharp vertical & longitudinal resonance pulse on Z3-MIDSPAN',
    source_mode: 'SIMULATION',
    severity: 'CRITICAL',
    summary: 'Injects an abrupt midspan dynamic impact spike across VIB-01/VIB-03 to test rapid alert enrichment and 3D deck deflection.',
  },
  {
    id: 'localized-strain-increase',
    title: 'Localized Strain Increase',
    subtitle: 'Concentrated stay anchorage & pier inclinometer load buildup',
    source_mode: 'SIMULATION',
    severity: 'WARNING',
    summary: 'Elevates STR-02 stay load and STR-03 pier inclination while highlighting West Pylon & South Pier heatmaps.',
  },
  {
    id: 'excessive-displacement',
    title: 'Excessive Displacement',
    subtitle: 'Thermal & mechanical excursion past LVDT joint threshold',
    source_mode: 'SIMULATION',
    severity: 'CRITICAL',
    summary: 'Drives DIST-01 East Abutment expansion joint movement past 54 mm alongside elevated deck temperature.',
  },
  {
    id: 'sensor-adc-anomaly',
    title: 'Sensor Failure',
    subtitle: 'Out-of-range raw ADC reading (1099 ADC) flagged for probe inspection',
    source_mode: 'SIMULATION',
    severity: 'WARNING',
    summary:
      'Simulates an uncalibrated or disconnected ESP32 rain/humidity sensor channel (raw ADC -1 / 1099 saturation) flagged for sensor verification rather than structural failure.',
  },
  {
    id: 'communication-failure',
    title: 'Communication Failure',
    subtitle: 'MQTT broker heartbeat stall & node packet timeout simulation',
    source_mode: 'SIMULATION',
    severity: 'WARNING',
    summary: 'Simulates an intermittent ESP32 telemetry dropout across Z2/Z3 nodes so operators can verify alert deduplication and node diagnostics.',
  },
  {
    id: 'master-node-cutoff',
    title: 'Master Base Station Cutoff',
    subtitle: 'Five-node mesh failover with substitute-master promotion',
    source_mode: 'SIMULATION',
    severity: 'CRITICAL',
    summary: 'Exercises the six-second master cutoff, epoch increment, substitute election, and priority queue rerouting path without touching hardware.',
  },

  {
    id: 'coastal-cyclone',
    title: 'Combined Traffic + Rain',
    subtitle: 'Cyclonic crosswind, heavy storm runoff & high river surge',
    source_mode: 'SIMULATION',
    severity: 'CRITICAL',
    summary: 'Combines heavy storm precipitation, active river surge, and steady bridge traffic under strong lateral sway (VIB-02).',
  },
  {
    id: 'combined-traffic-structural',
    title: 'Combined Traffic + Structural Anomaly',
    subtitle: 'Simultaneous freight overload, vibration surge & displacement fault',
    source_mode: 'SIMULATION',
    severity: 'CRITICAL',
    summary: 'Multi-fault stress drill elevating vibration, stay tension, abutment displacement, and flood water interaction simultaneously.',
  },
  {
    id: 'compliance-digest',
    title: 'Scheduled Compliance & Health Digest',
    subtitle: 'GITAUTO-style batched summary across all 9 sensors & zones',
    source_mode: 'SIMULATION',
    severity: 'INFO',
    summary:
      'Compiles a batched digest across active zones with structured Source/Zone, Impact/Use Cases, Action/Applications, Reference/Link, and Verdict/Status blocks separated by ---.',
  },
];

export interface PlaybookEntry {
  cause: string;
  root_cause: string;
  contributing_factors: string[];
  recommended_actions: string[];
}

export function getDeterministicPlaybook(sensorId: string, severity: string, customCause?: string): PlaybookEntry {
  const playbooks: Record<string, PlaybookEntry> = {
    'SEN-01': {
      cause: customCause || 'Deck Thermal Expansion Threshold Exceeded',
      root_cause: 'Sustained ambient solar heating combined with asphalt deck heat retention raised thermal probe above structural comfort band.',
      contributing_factors: [
        'Peak afternoon solar irradiance on steel-concrete composite deck',
        'Reduced longitudinal joint clearance margin during thermal peak',
        'Co-occurring expansion joint displacement shift on Z5-ABUTMENT-EAST',
      ],
      recommended_actions: [
        'Verify expansion joint LVDT clearance on Z5-ABUTMENT-EAST',
        'Inspect elastomeric bearing pads for binding or thermal creep',
        'Log thermal cycle in daily structural compliance audit',
      ],
    },
    'SEN-02': {
      cause: customCause || 'High Atmospheric Moisture / Condensation Risk',
      root_cause: 'Relative humidity exceeded corrosion-acceleration threshold inside enclosed box girder and deck joints.',
      contributing_factors: [
        'Monsoon front or coastal moisture intrusion across Z1-DECK-NORTH',
        'Reduced dehumidifier airflow inside structural box sections',
        'Elevated surface wetness detected downstream on Z2-DRAINAGE',
      ],
      recommended_actions: [
        'Inspect box girder ventilation louvers and drainage weep holes',
        'Verify protective coating integrity at stay-cable anchorages',
        'Cross-check with SEN-03 surface rain wetness trend',
      ],
    },
    'SEN-03': {
      cause: customCause || 'Deck Drainage Saturation & Heavy Runoff Alert',
      root_cause: 'Calibrated rain sensor wetness exceeded safe deck runoff capacity, indicating heavy precipitation or blocked scupper drains.',
      contributing_factors: [
        'Raw ESP32 RAIN ADC dropped sharply below wet-surface threshold',
        'High surface film thickness increases vehicle hydroplaning hazard',
        'Possible debris buildup in Z2-DRAINAGE scupper grates',
      ],
      recommended_actions: [
        'Dispatch maintenance crew to clear Z2-DRAINAGE scupper inlets',
        'Activate wet-weather variable speed advisory signage on bridge approaches',
        'Document storm runoff mitigation in municipal compliance log',
      ],
    },
    'SEN-04': {
      cause: customCause || 'Excessive Longitudinal Deck Vibration (AX)',
      root_cause: 'Braking or resonant multi-axle freight loading induced longitudinal deck oscillation exceeding nominal structural damping.',
      contributing_factors: [
        'Heavy commercial vehicle deceleration across midspan expansion zone',
        'Potential elastomeric damper wear at pylon/abutment interface',
        'Concurrent vertical acceleration spike on SEN-06',
      ],
      recommended_actions: [
        'Dispatch field structural engineer for midspan girder & damper check',
        'Review weigh-in-motion axle loads for overweight freight violations',
        'Restrict heavy convoy spacing until vibration decays below 1.2 m/s²',
      ],
    },
    'SEN-05': {
      cause: customCause || 'Lateral Sway & Wind-Induced Oscillation (AY)',
      root_cause: 'Crosswind buffeting or eccentric lateral vehicle loading elevated transverse deck acceleration.',
      contributing_factors: [
        'Gust loading perpendicular to bridge longitudinal axis',
        'Asymmetric lane traffic distribution during heavy vehicle pass',
        'Stay-cable harmonic vibration coupling',
      ],
      recommended_actions: [
        'Inspect stay-cable viscous dampers on West and East pylons',
        'Monitor wind speed advisories and restrict high-profile vehicles if > 2.5 m/s²',
        'Verify lateral guide bearings at abutments',
      ],
    },
    'SEN-06': {
      cause: customCause || 'Critical Vertical Deck Impact & Structural Load Spike (AZ)',
      root_cause: 'High-amplitude vertical acceleration recorded on center box girder, consistent with overweight dynamic axle impact.',
      contributing_factors: [
        'Dynamic impact factor amplified by approach joint step or pavement bump',
        'Concurrent stay cable load surge on SEN-07',
        'Peak structural stress window requiring immediate verification',
      ],
      recommended_actions: [
        'Dispatch structural inspection team to Z3-MIDSPAN within SLA window',
        'Verify expansion joint approach slab smoothness for impact amplification',
        'Cross-correlate with SEN-07 cable tension before clearing critical alarm',
      ],
    },
    'SEN-07': {
      cause: customCause || 'Stay Cable Over-Tension Alert',
      root_cause: 'Stay cable axial load exceeded nominal dead+live design threshold due to concentrated heavy deck loading.',
      contributing_factors: [
        'Platoon of heavy freight vehicles occupying midspan simultaneously',
        'Thermal contraction tightening cable preload',
        'Adjacent midspan vertical acceleration surge',
      ],
      recommended_actions: [
        'Enforce single-truck spacing protocol on outer lanes',
        'Inspect wedge anchorage block and load cell calibration at West Pylon',
        'Run structural safety verification and export incident packet',
      ],
    },
    'SEN-08': {
      cause: customCause || 'Expansion Joint Displacement Out of Band',
      root_cause: 'East abutment longitudinal movement exceeded expected thermal-strain envelope.',
      contributing_factors: [
        'Extreme diurnal temperature swing or seized sliding bearing plate',
        'Accumulated debris inside modular expansion joint gap',
      ],
      recommended_actions: [
        'Perform visual gap measurement and clear joint seal channels',
        'Inspect pot/spherical bearings at Z5-ABUTMENT-EAST',
      ],
    },
    'SEN-09': {
      cause: customCause || 'Substructure Pier Tilt / Scour Anomaly',
      root_cause: 'Pier inclinometer detected angular drift beyond baseline tolerance, signaling potential foundation scour or hydraulic thrust.',
      contributing_factors: [
        'Elevated river discharge velocity around South Pier footing',
        'Subsurface sediment erosion or thermal sensor drift',
      ],
      recommended_actions: [
        'Schedule underwater sonar scour inspection around Z6-PIER-SOUTH',
        'Cross-verify inclinometer zero-reference against total-station survey',
      ],
    },
  };

  if (customCause && /adc|stale|dropout|heartbeat/i.test(customCause)) {
    return {
      cause: customCause,
      root_cause:
        'Telemetry stream reported an out-of-bounds raw ADC value or missed MQTT heartbeat interval; flagged for instrumentation verification rather than structural failure.',
      contributing_factors: [
        'ESP32 Wi-Fi/MQTT packet drop or ADC rail short/open circuit',
        'Sensor probe wiring oxidation or loose JST terminal',
        'Node-RED broker bridge latency spike on LAN',
      ],
      recommended_actions: [
        'Check ESP32 serial monitor and MQTT broker connectivity (infraguard/sensors)',
        'Inspect analog rain sensor pull-up resistor and power rail (3.3V)',
        'Mark alert as Sensor Calibration Check once physical probe is verified',
      ],
    };
  }

  return (
    playbooks[sensorId] ?? {
      cause: customCause || `${severity} Bridge Sensor Excursion`,
      root_cause: 'Sensor telemetry deviated beyond configured engineering operating thresholds.',
      contributing_factors: ['Environmental or traffic load excursion', 'Requires field verification'],
      recommended_actions: ['Inspect affected zone', 'Log findings in Acknowledgment form'],
    }
  );
}

export const POSTGRES_COMPATIBLE_SCHEMA_SQL = `-- InfraGuard 2.0 Postgres-Compatible Cloud Migration Schema
-- Mirrors the local SQLite database for seamless production migration.

CREATE TABLE IF NOT EXISTS telemetry_readings (
  id BIGSERIAL PRIMARY KEY,
  timestamp TIMESTAMPTZ NOT NULL,
  source_mode TEXT NOT NULL CHECK (source_mode IN ('HARDWARE_MQTT', 'CALIBRATED_SYNTH', 'SIMULATION', 'DEMO')),
  bridge_id TEXT NOT NULL,
  zone_id TEXT NOT NULL,
  sensor_id TEXT NOT NULL,
  metric_name TEXT NOT NULL,
  raw_value DOUBLE PRECISION NOT NULL,
  calibrated_value DOUBLE PRECISION NOT NULL,
  unit TEXT NOT NULL,
  health_score DOUBLE PRECISION NOT NULL,
  status TEXT NOT NULL CHECK (status IN ('NORMAL', 'WARNING', 'CRITICAL', 'STALE')),
  is_simulated BOOLEAN NOT NULL DEFAULT FALSE
);

CREATE INDEX IF NOT EXISTS idx_telemetry_ts_source ON telemetry_readings (timestamp DESC, source_mode);

CREATE TABLE IF NOT EXISTS alerts (
  alert_id TEXT PRIMARY KEY,
  created_at TIMESTAMPTZ NOT NULL,
  updated_at TIMESTAMPTZ NOT NULL,
  source_mode TEXT NOT NULL CHECK (source_mode IN ('HARDWARE_MQTT', 'CALIBRATED_SYNTH', 'SIMULATION', 'DEMO')),
  bridge_id TEXT NOT NULL,
  zone_id TEXT NOT NULL,
  sensor_id TEXT NOT NULL,
  severity TEXT NOT NULL CHECK (severity IN ('CRITICAL', 'WARNING', 'INFO')),
  cause TEXT NOT NULL,
  value_display TEXT NOT NULL,
  threshold_display TEXT NOT NULL,
  health_score DOUBLE PRECISION NOT NULL,
  status TEXT NOT NULL CHECK (status IN ('UNACKNOWLEDGED', 'ACKNOWLEDGED', 'ESCALATED')),
  dedupe_key TEXT NOT NULL,
  occurrence_count INTEGER NOT NULL DEFAULT 1,
  root_cause TEXT NOT NULL,
  contributing_factors_json TEXT NOT NULL,
  recommended_actions_json TEXT NOT NULL,
  enrichment_source TEXT NOT NULL DEFAULT 'DETERMINISTIC',
  escalation_due_at TIMESTAMPTZ NOT NULL,
  escalated_at TIMESTAMPTZ
);

CREATE INDEX IF NOT EXISTS idx_alerts_dedupe ON alerts (dedupe_key, severity, status);

CREATE TABLE IF NOT EXISTS acknowledgments (
  ack_id TEXT PRIMARY KEY,
  alert_id TEXT NOT NULL REFERENCES alerts(alert_id) ON DELETE CASCADE,
  acknowledged_by TEXT NOT NULL,
  action_taken TEXT NOT NULL,
  notes TEXT NOT NULL DEFAULT '',
  channel TEXT NOT NULL CHECK (channel IN ('UI', 'EMAIL_LINK', 'TELEGRAM', 'WHATSAPP', 'API')),
  acknowledged_at TIMESTAMPTZ NOT NULL,
  response_seconds INTEGER NOT NULL
);

CREATE TABLE IF NOT EXISTS notification_logs (
  delivery_id TEXT PRIMARY KEY,
  alert_id TEXT REFERENCES alerts(alert_id) ON DELETE SET NULL,
  digest_id TEXT,
  profile_mode TEXT NOT NULL CHECK (profile_mode IN ('LIVE', 'ESCALATION', 'DUPLICATE_TEST')),
  channel TEXT NOT NULL CHECK (channel IN ('EMAIL', 'TELEGRAM', 'WHATSAPP', 'WEBHOOK')),
  recipient TEXT NOT NULL,
  status TEXT NOT NULL CHECK (status IN ('SENT', 'QUEUED', 'FAILED', 'DRY_RUN')),
  attempts INTEGER NOT NULL DEFAULT 1,
  last_attempt_at TIMESTAMPTZ NOT NULL,
  error_message TEXT,
  payload_preview TEXT NOT NULL DEFAULT ''
);

CREATE TABLE IF NOT EXISTS compliance_reports (
  report_id TEXT PRIMARY KEY,
  generated_at TIMESTAMPTZ NOT NULL,
  period_start TIMESTAMPTZ NOT NULL,
  period_end TIMESTAMPTZ NOT NULL,
  source_mode TEXT NOT NULL,
  zone_filter TEXT NOT NULL,
  summary_json TEXT NOT NULL,
  format TEXT NOT NULL CHECK (format IN ('CSV', 'JSON', 'SUMMARY')),
  certified BOOLEAN NOT NULL DEFAULT FALSE
);

CREATE TABLE IF NOT EXISTS routing_settings (
  id INTEGER PRIMARY KEY CHECK (id = 1),
  dry_run BOOLEAN NOT NULL DEFAULT FALSE,
  gmail_recipients_json TEXT NOT NULL,
  escalation_gmail TEXT NOT NULL,
  duplicate_test_gmail TEXT NOT NULL,
  telegram_chat_id TEXT NOT NULL DEFAULT '',
  whatsapp_target TEXT NOT NULL DEFAULT '',
  dedupe_cooldown_sec INTEGER NOT NULL DEFAULT 300,
  sla_critical_minutes INTEGER NOT NULL DEFAULT 15,
  sla_warning_minutes INTEGER NOT NULL DEFAULT 60,
  mqtt_broker_url TEXT NOT NULL DEFAULT '',
  mqtt_topic TEXT NOT NULL DEFAULT 'infraguard/sensors',
  rain_adc_inverted BOOLEAN NOT NULL DEFAULT TRUE
);
`;
