export type SourceMode = 'HARDWARE_MQTT' | 'SIMULATION' | 'DEMO';

export type Severity = 'CRITICAL' | 'WARNING' | 'INFO';

export type AlertStatus = 'UNACKNOWLEDGED' | 'ACKNOWLEDGED' | 'ESCALATED';

export type AckChannel = 'UI' | 'EMAIL_LINK' | 'TELEGRAM' | 'WHATSAPP' | 'API';

export type ProfileMode = 'LIVE' | 'ESCALATION' | 'DUPLICATE_TEST';

export type NotificationChannel = 'EMAIL' | 'TELEGRAM' | 'WHATSAPP' | 'WEBHOOK';

export type DeliveryStatus = 'SENT' | 'QUEUED' | 'FAILED' | 'DRY_RUN';

export type ReportFormat = 'CSV' | 'JSON' | 'SUMMARY';

export type WeatherCondition = 'CLEAR' | 'RAIN' | 'HEAVY_RAIN' | 'FOG' | 'CYCLONE';

export type CameraProjection = 'perspective' | 'orthographic';

export type HeatmapMode = 'health' | 'vibration' | 'strain' | 'load' | 'temperature';

export type BridgeMaterialMode = 'pbr-steel' | 'stress-tint' | 'concrete-matte' | 'wireframe-cad';

export type NavView =
  | 'overview'
  | 'landing'
  | 'digital-twin'
  | 'live-monitoring'
  | 'sensors'
  | 'analytics'
  | 'scenarios'
  | 'bridge-models'
    | 'ml-models'
    | 'alerts'
  | 'mesh-network'
  | 'data-flow'
  | 'hardware'
  | 'settings';

export interface CustomBridgeAsset {
  id: string;
  name: string;
  format: 'glb' | 'gltf' | 'obj';
  objectUrl: string;
  fileSizeBytes: number;
  uploadedAt: string;
}

export interface PlacedSensorMarker {
  id: string;
  label: string;
  zone_id: string;
  position: [number, number, number];
}

export interface BridgeModel {
  bridge_id: string;
  name: string;
  location: string;
  bridge_type: 'Cable-Stayed' | 'Suspension' | 'Arch-Truss';
  span_meters: number;
  lanes: number;
  load_rating_tons: number;
  zones: string[];
  year_built: number;
  status: 'OPERATIONAL' | 'CAUTION' | 'ALERT';
}

export interface SensorDefinition {
  sensor_id: string;
  alias?: string;
  sensor_type?: string;
  metric_name: string;
  label: string;
  zone_id: string;
  zone_label: string;
  unit: string;
  raw_unit: string;
  nominal_min: number;
  nominal_max: number;
  warn_threshold: number;
  crit_threshold: number;
  esp32_field?: 'TEMP' | 'HUM' | 'RAIN' | 'AX' | 'AY' | 'AZ';
  position_3d: [number, number, number];
  signal_strength?: number;
  battery_pct?: number;
  is_custom?: boolean;
}

export interface TelemetryReading {
  id: number;
  timestamp: string;
  source_mode: SourceMode;
  bridge_id: string;
  zone_id: string;
  sensor_id: string;
  metric_name: string;
  raw_value: number;
  calibrated_value: number;
  unit: string;
  health_score: number;
  status: 'NORMAL' | 'WARNING' | 'CRITICAL' | 'STALE';
}

export interface AlertRecord {
  alert_id: string;
  created_at: string;
  updated_at: string;
  source_mode: SourceMode;
  bridge_id: string;
  zone_id: string;
  sensor_id: string;
  severity: Severity;
  cause: string;
  value_display: string;
  threshold_display: string;
  health_score: number;
  status: AlertStatus;
  dedupe_key: string;
  occurrence_count: number;
  root_cause: string;
  contributing_factors: string[];
  recommended_actions: string[];
  enrichment_source: 'GEMINI' | 'DETERMINISTIC';
  escalation_due_at: string;
    escalated_at: string | null;
    /** Populated by /api/alerts from the same alert-id hash used for dispatch. */
    assigned_handler?: string;
  }

export interface AcknowledgmentRecord {
  ack_id: string;
  alert_id: string;
  acknowledged_by: string;
  action_taken: string;
  notes: string;
  channel: AckChannel;
  acknowledged_at: string;
  response_seconds: number;
}

export interface NotificationLogRecord {
  delivery_id: string;
  alert_id: string | null;
  digest_id: string | null;
  profile_mode: ProfileMode;
  channel: NotificationChannel;
  recipient: string;
  status: DeliveryStatus;
  attempts: number;
  last_attempt_at: string;
  error_message: string | null;
    payload_preview: string;
    /** smtp | gmail | dry_run when the log was written by the shared-mailer path. */
    mailer?: string | null;
  }

export interface ComplianceReportRecord {
  report_id: string;
  generated_at: string;
  period_start: string;
  period_end: string;
  source_mode: SourceMode | 'ALL';
  zone_filter: string;
  summary_json: string;
  format: ReportFormat;
  certified: boolean;
}

export interface GoogleProfile {
  sub?: string;
  email: string;
  email_verified?: boolean;
  name?: string;
  picture?: string;
}

export interface GoogleUserRecord {
  id: string;
  google_sub: string | null;
  email: string;
  display_name: string | null;
  photo_url: string | null;
  email_verified: boolean;
  provider: string;
  created_at: string;
  last_seen_at: string;
  signin_count: number;
}

export interface RoutingSettings {
  dry_run: boolean;
  gmail_recipients: [string, string, string];
  escalation_gmail: string;
  duplicate_test_gmail: string;
  telegram_chat_id: string;
  telegram_configured: boolean;
  whatsapp_target: string;
  whatsapp_configured: boolean;
  dedupe_cooldown_sec: number;
  sla_critical_minutes: number;
  sla_warning_minutes: number;
  mqtt_broker_url: string;
  mqtt_topic: string;
  mqtt_connected: boolean;
  rain_adc_inverted: boolean;
}

export interface AlertKpis {
  total_alerts: number;
  critical_count: number;
  warning_count: number;
  info_count: number;
  unacknowledged_count: number;
  acknowledged_count: number;
  escalated_count: number;
  acknowledged_pct: number;
  avg_response_seconds: number;
}

export interface PipelineStageTrace {
  stage: string;
  status: 'PASSED' | 'SKIPPED' | 'DEDUPED' | 'FALLBACK' | 'QUEUED' | 'SENT' | 'DRY_RUN';
  detail: string;
  timestamp: string;
}

export interface ScenarioDefinition {
  id: string;
  title: string;
  subtitle: string;
  source_mode: SourceMode;
  severity: Severity;
  summary: string;
}

export interface ReplayFrame {
  timestamp: string;
  readings: TelemetryReading[];
}

export interface TimedScenarioConfig {
  id: string;
  title: string;
  subtitle: string;
  summary: string;
  severity: Severity;
  durationSec: number;
  weather: WeatherCondition;
  floodLevel: number;
  trafficDensity: number;
  readingsEnvelope: {
    temp: number;
    hum: number;
    rainAdc: number;
    ax: number;
    ay: number;
    az: number;
    tension: number;
    disp: number;
    tilt: number;
  };
  isCustom?: boolean;
}

export interface WorkspacePreferences {
  simulation: {
    defaultDurationSec: number;
    emitIntervalSec: number;
    autoSyncEnvironment: boolean;
    autoStreamWhenIdle: boolean;
  };
  rendering: {
    defaultProjection: CameraProjection;
    shadowsEnabled: boolean;
    highDetailVehicles: boolean;
    showZonesByDefault: boolean;
    showLabelsByDefault: boolean;
    showSensorsByDefault: boolean;
    defaultHeatmapMode: HeatmapMode;
    defaultMaterialMode: BridgeMaterialMode;
    defaultLightIntensity: number;
  };
  telemetry: {
    defaultTimeRangeMinutes: number;
    maxChartPoints: number;
  };
  interfacePrefs: {
    openScenarioDrawerOnTwin: boolean;
    showBottomStatusTiles: boolean;
    compactTables: boolean;
  };
}

export type VehicleClass = 'CAR' | 'LIGHT_TRUCK' | 'BUS' | 'HEAVY_TRUCK' | 'EMERGENCY';

export type VehicleRoutingMode =
  | 'ALL_ALLOWED'
  | 'LIGHT_ONLY'
  | 'EMERGENCY_ONLY'
  | 'NO_VEHICLES_CLOSED';

export type OperatorRole = 'AUTO' | 'MONITOR' | 'ENGINEER';

export interface VehicleRoutingState {
  bridge_id: string;
  mode: VehicleRoutingMode;
  reason: string;
  trigger_source: 'AUTO_ALARM' | 'SCENARIO' | 'MONITOR_OVERRIDE' | 'MAINTENANCE_LOCK';
  maintenance_mode: boolean;
  speed_limit_kmh: number;
  allowed_classes: VehicleClass[];
  blocked_classes: VehicleClass[];
  gantry_headline: string;
  gantry_subline: string;
  severity: Severity;
  linked_alert_id: string | null;
  scenario_id?: string | null;
  updated_at: string;
}

export interface SyncRootFileInfo {
  relative_path: string;
  category: 'manifest' | 'telemetry' | 'routing' | 'alerts' | 'reports' | 'database' | 'bridges' | 'network';
  size_bytes: number;
  updated_at: string;
}

export interface SyncManifest {
  root_folder: string;
  root_path?: string;
  last_synced_at: string;
  total_files: number;
  total_bytes?: number;
  db_summary: {
    telemetry_rows: number;
    alerts_rows: number;
    acknowledgments_rows: number;
    notifications_rows: number;
    reports_rows: number;
    routing_rules_rows: number;
  };
  files: SyncRootFileInfo[];
}

export type MeshOperatingMode = 'NORMAL' | 'FAILOVER' | 'FLUSHING';
export type MeshElectionMode = 'AUTO' | 'MANUAL';
export type MeshNodeRole = 'MASTER' | 'SUB_MASTER' | 'SLAVE' | 'OFFLINE';
export type MeshFaultCause =
  | 'NONE'
  | 'BASE_POWER_LOSS'
  | 'BACKHAUL_FIBER_CUT'
  | 'STORM_ATTENUATION'
  | 'RF_INTERFERENCE'
  | 'GATEWAY_UPLINK_CUT'
  | 'MANUAL_DRILL';
export type MeshPacketVerificationStatus = 'VERIFIED' | 'FAILED' | 'DUPLICATE';
export type MeshPacketDeliveryStatus =
  | 'DELIVERED_VERIFIED'
  | 'BUFFERED'
  | 'FLUSHED_VERIFIED'
  | 'DROPPED';
export type MeshEventType =
  | 'BASE_CUTOFF'
  | 'BASE_RECONNECTED'
  | 'SUB_MASTER_ELECTED'
  | 'MANUAL_OVERRIDE'
  | 'FLUSH_COMPLETED'
  | 'WEATHER_TRIGGER'
  | 'MESH_INITIALIZED'
  | 'PROBE_SENT'
  | (string & {});

export interface MeshStateRecord {
  bridge_id: string;
  mode: MeshOperatingMode;
  base_station_online: boolean;
  fault_cause: MeshFaultCause;
  fault_detail: string;
  weather_auto_failover: boolean;
  election_mode: MeshElectionMode;
  active_master_id: string;
  sub_master_id: string | null;
  manual_sub_master_id: string | null;
  buffered_count: number;
  last_flush_count: number;
  last_flush_at: string | null;
  total_delivered: number;
  total_flushed: number;
  total_verified: number;
  updated_at: string;
}

export interface MeshNodeRecord {
  node_id: string;
  bridge_id: string;
  label: string;
  short_label: string;
  zone_id: string;
  is_base_station: boolean;
  sensor_ids: string[];
  position_3d: [number, number, number];
  role: MeshNodeRole;
  online: boolean;
  battery_pct: number;
  rssi_dbm: number;
  snr_db: number;
  spreading_factor: number;
  frequency_mhz: number;
  election_score: number;
  last_seq: number;
  packets_sent: number;
  packets_buffered: number;
  updated_at: string;
}

export interface MeshPacketRecord {
  packet_id: string;
  bridge_id: string;
  origin_sensor_id: string;
  origin_node_id: string;
  seq_num: number;
  hop_path: string[];
  frequency_band: string;
  spreading_factor: number;
  rssi_dbm: number;
  snr_db: number;
  airtime_ms: number;
  payload_summary: string;
  payload_json: string;
  checksum_sha256: string;
  verification_status: MeshPacketVerificationStatus;
  delivery_status: MeshPacketDeliveryStatus;
  buffered_by_node_id: string | null;
  created_at: string;
  flushed_at: string | null;
  verified_at: string | null;
}

export interface MeshScoreSnapshotItem {
  node_id: string;
  score: number;
  rssi_dbm: number;
  snr_db?: number;
  battery_pct: number;
}

export interface MeshEventRecord {
  event_id: string;
  bridge_id: string;
  event_type: MeshEventType;
  title: string;
  detail: string;
  actor: string;
  score_snapshot: MeshScoreSnapshotItem[];
  created_at: string;
}

export interface MeshBandPlan {
  region: string;
  bandwidth_khz: number;
  coding_rate: string;
  device_class: string;
  base_frequency_mhz: number;
}

export interface MeshSnapshot {
  bridge_id: string;
  state: MeshStateRecord;
  nodes: MeshNodeRecord[];
  packets: MeshPacketRecord[];
  events: MeshEventRecord[];
  band_plan: MeshBandPlan;
}


