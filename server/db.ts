import Database from 'better-sqlite3';
import crypto from 'crypto';
import fs from 'fs';
import path from 'path';
import { Pool, type PoolClient } from 'pg';
import type {
  AckChannel,
  AcknowledgmentRecord,
  AlertKpis,
  AlertRecord,
  AlertStatus,
  ComplianceReportRecord,
  DeliveryStatus,
  GoogleProfile,
  GoogleUserRecord,
  NotificationChannel,
  NotificationLogRecord,
  ProfileMode,
  ReportFormat,
  RoutingSettings,
  Severity,
  SourceMode,
  TelemetryReading,
  VehicleClass,
  VehicleRoutingMode,
  VehicleRoutingState,
} from '../src/types/infraguard.ts';
import { DEFAULT_GMAIL_RECIPIENT, DEFAULT_GMAIL_RECIPIENTS } from './defaults.ts';
import { BRIDGE_MODELS, getDeterministicPlaybook, SENSOR_REGISTRY } from './config.ts';

const IS_VERCEL = Boolean(process.env.VERCEL);
const RENDER_DISK_PATH = process.env.RENDER_DISK_PATH?.trim();
export const DATA_DIR = IS_VERCEL
  ? '/tmp/infraguard-data'
  : RENDER_DISK_PATH
  ? path.join(path.resolve(RENDER_DISK_PATH), 'data')
  : path.join(process.cwd(), 'data');
if (!fs.existsSync(DATA_DIR)) {
  fs.mkdirSync(DATA_DIR, { recursive: true });
}

export const DB_PATH = path.join(DATA_DIR, 'infraguard.db');
export const db = new Database(DB_PATH);

try {
  db.pragma('journal_mode = WAL');
} catch {
  // fallback to default journal mode if filesystem disallows WAL
}
db.pragma('foreign_keys = ON');

// ============================================================================

// PostgreSQL (Neon) read/write store — optional, enabled when DATABASE_URL is set
// Provides pooled Postgres access for telemetry_readings & alerts with SQLite fallback.
export const DATABASE_URL = process.env.DATABASE_URL?.trim();
let pgPool: Pool | null = null;

export function getPgPool(): Pool | null {
  if (pgPool) return pgPool;
  if (!DATABASE_URL) return null;
  try {
    pgPool = new Pool({
          connectionString: DATABASE_URL,
          max: 5,
          idleTimeoutMillis: 30_000,
          connectionTimeoutMillis: 10_000,
          // Neon pooler: allow more connections for dual-write + reads under load
        });
    pgPool.on('error', (err) => console.warn('[pg] idle client error', err.message));
    return pgPool;
  } catch (err) {
    console.warn('[pg] failed to create pool:', (err as Error).message);
    return null;
  }
}

const PG_TELEMETRY_DDL = `
  CREATE TABLE IF NOT EXISTS telemetry_readings (
    id SERIAL PRIMARY KEY,
    timestamp TEXT NOT NULL,
    source_mode TEXT NOT NULL,
    bridge_id TEXT NOT NULL,
    zone_id TEXT NOT NULL,
    sensor_id TEXT NOT NULL,
    metric_name TEXT NOT NULL,
    raw_value REAL NOT NULL,
    calibrated_value REAL NOT NULL,
    unit TEXT NOT NULL,
    health_score REAL NOT NULL,
    status TEXT NOT NULL,
    is_simulated INTEGER NOT NULL DEFAULT 0
  );
  CREATE INDEX IF NOT EXISTS idx_telemetry_bridge_sensor_ts_pg
    ON telemetry_readings(bridge_id, source_mode, sensor_id, timestamp);
  CREATE INDEX IF NOT EXISTS idx_telemetry_ts_pg
    ON telemetry_readings(timestamp DESC, source_mode);
`;

const PG_ALERTS_DDL = `
  CREATE TABLE IF NOT EXISTS alerts (
    alert_id TEXT PRIMARY KEY,
    created_at TEXT NOT NULL,
    updated_at TEXT NOT NULL,
    source_mode TEXT NOT NULL,
    bridge_id TEXT NOT NULL,
    zone_id TEXT NOT NULL,
    sensor_id TEXT NOT NULL,
    severity TEXT NOT NULL,
    cause TEXT NOT NULL,
    value_display TEXT NOT NULL,
    threshold_display TEXT NOT NULL,
    health_score REAL NOT NULL,
    status TEXT NOT NULL,
    dedupe_key TEXT NOT NULL,
    occurrence_count INTEGER NOT NULL DEFAULT 1,
    root_cause TEXT NOT NULL,
    contributing_factors_json TEXT NOT NULL DEFAULT '[]',
    recommended_actions_json TEXT NOT NULL DEFAULT '[]',
    enrichment_source TEXT NOT NULL DEFAULT 'DETERMINISTIC',
    escalation_due_at TEXT NOT NULL,
    escalated_at TEXT
  );
  CREATE INDEX IF NOT EXISTS idx_alerts_dedupe_pg ON alerts(dedupe_key, severity, status);
  CREATE INDEX IF NOT EXISTS idx_alerts_status_pg ON alerts(status, created_at DESC);
`;

export async function initPgSchema(): Promise<void> {
  const pool = getPgPool();
  if (!pool) return;
  try {
    await pool.query(PG_TELEMETRY_DDL);
    await pool.query(PG_ALERTS_DDL);
    console.log('[pg] schema initialized (telemetry_readings, alerts)');
  } catch (err) {
    console.warn('[pg] schema init failed:', (err as Error).message);
  }
}

export async function pgInsertTelemetryReading(r: {
  timestamp: string; source_mode: string; bridge_id: string; zone_id: string;
  sensor_id: string; metric_name: string; raw_value: number; calibrated_value: number;
  unit: string; health_score: number; status: string; is_simulated?: number;
}): Promise<void> {
  const pool = getPgPool();
  if (!pool) return;
  await pool.query(
    `INSERT INTO telemetry_readings
       (timestamp, source_mode, bridge_id, zone_id, sensor_id, metric_name,
        raw_value, calibrated_value, unit, health_score, status, is_simulated)
     VALUES ($1,$2,$3,$4,$5,$6,$7,$8,$9,$10,$11,$12)`,
    [r.timestamp, r.source_mode, r.bridge_id, r.zone_id, r.sensor_id, r.metric_name,
     r.raw_value, r.calibrated_value, r.unit, r.health_score, r.status, r.is_simulated ?? 0]
  );
}

export async function pgGetLatestReadingsBySensor(
  sourceMode?: string, bridgeId?: string
): Promise<Array<{ timestamp: string; source_mode: string; bridge_id: string;
  zone_id: string; sensor_id: string; metric_name: string; raw_value: number;
  calibrated_value: number; unit: string; health_score: number; status: string;
  is_simulated: number }>> {
  const pool = getPgPool();
  if (!pool) return [];
  const conditions: string[] = [];
  const params: any[] = [];
  if (sourceMode && sourceMode !== 'ALL') { conditions.push(`source_mode = $${params.length + 1}`); params.push(sourceMode); }
  if (bridgeId) { conditions.push(`bridge_id = $${params.length + 1}`); params.push(bridgeId); }
  const where = conditions.length ? `WHERE ${conditions.join(' AND ')}` : '';
  const res = await pool.query(
    `SELECT DISTINCT ON (sensor_id) timestamp, source_mode, bridge_id, zone_id, sensor_id,
            metric_name, raw_value, calibrated_value, unit, health_score, status, is_simulated
     FROM telemetry_readings ${where}
     ORDER BY sensor_id, id DESC`,
    params
  );
  return res.rows;
}

export async function pgGetTelemetryHistory(
  limit = 180, sourceMode?: string, sensorId?: string, bridgeId?: string
): Promise<Array<{ timestamp: string; source_mode: string; bridge_id: string;
  zone_id: string; sensor_id: string; metric_name: string; raw_value: number;
  calibrated_value: number; unit: string; health_score: number; status: string;
  is_simulated: number }>> {
  const pool = getPgPool();
  if (!pool) return [];
  const conditions: string[] = [];
  const params: any[] = [];
  if (sourceMode && sourceMode !== 'ALL') { conditions.push(`source_mode = $${params.length + 1}`); params.push(sourceMode); }
  if (sensorId) { conditions.push(`sensor_id = $${params.length + 1}`); params.push(sensorId); }
  if (bridgeId) { conditions.push(`bridge_id = $${params.length + 1}`); params.push(bridgeId); }
  const where = conditions.length ? `WHERE ${conditions.join(' AND ')}` : '';
  params.push(limit);
  const res = await pool.query(
    `SELECT timestamp, source_mode, bridge_id, zone_id, sensor_id, metric_name,
            raw_value, calibrated_value, unit, health_score, status, is_simulated
     FROM telemetry_readings ${where}
     ORDER BY id DESC LIMIT $${params.length}`,
    params
  );
  return res.rows;
}

export async function pgInsertAlert(a: {
  alert_id: string; created_at: string; updated_at: string; source_mode: string;
  bridge_id: string; zone_id: string; sensor_id: string; severity: string;
  cause: string; value_display: string; threshold_display: string;
  health_score: number; status: string; dedupe_key: string; occurrence_count: number;
  root_cause: string; contributing_factors: string[]; recommended_actions: string[];
  enrichment_source: string; escalation_due_at: string; escalated_at: string | null;
}): Promise<void> {
  const pool = getPgPool();
  if (!pool) return;
  await pool.query(
    `INSERT INTO alerts
       (alert_id, created_at, updated_at, source_mode, bridge_id, zone_id, sensor_id,
        severity, cause, value_display, threshold_display, health_score, status,
        dedupe_key, occurrence_count, root_cause, contributing_factors_json,
        recommended_actions_json, enrichment_source, escalation_due_at, escalated_at)
     VALUES ($1,$2,$3,$4,$5,$6,$7,$8,$9,$10,$11,$12,$13,$14,$15,$16,$17,$18,$19,$20,$21)`,
    [a.alert_id, a.created_at, a.updated_at, a.source_mode, a.bridge_id, a.zone_id, a.sensor_id,
     a.severity, a.cause, a.value_display, a.threshold_display, a.health_score, a.status,
     a.dedupe_key, a.occurrence_count, a.root_cause, JSON.stringify(a.contributing_factors),
     JSON.stringify(a.recommended_actions), a.enrichment_source, a.escalation_due_at, a.escalated_at]
  );
}

db.exec(`
  CREATE TABLE IF NOT EXISTS telemetry_readings (
    id INTEGER PRIMARY KEY AUTOINCREMENT,
    timestamp TEXT NOT NULL,
    source_mode TEXT NOT NULL CHECK (source_mode IN ('HARDWARE_MQTT', 'CALIBRATED_SYNTH', 'SIMULATION', 'DEMO')),
    bridge_id TEXT NOT NULL,
    zone_id TEXT NOT NULL,
    sensor_id TEXT NOT NULL,
    metric_name TEXT NOT NULL,
    raw_value REAL NOT NULL,
    calibrated_value REAL NOT NULL,
    unit TEXT NOT NULL,
    health_score REAL NOT NULL,
    status TEXT NOT NULL CHECK (status IN ('NORMAL', 'WARNING', 'CRITICAL', 'STALE'))
  );

  CREATE INDEX IF NOT EXISTS idx_telemetry_ts ON telemetry_readings (timestamp DESC, source_mode);
  CREATE INDEX IF NOT EXISTS idx_telemetry_sensor ON telemetry_readings (sensor_id, timestamp DESC);

  CREATE TABLE IF NOT EXISTS alerts (
    alert_id TEXT PRIMARY KEY,
    created_at TEXT NOT NULL,
    updated_at TEXT NOT NULL,
    source_mode TEXT NOT NULL CHECK (source_mode IN ('HARDWARE_MQTT', 'CALIBRATED_SYNTH', 'SIMULATION', 'DEMO')),
    bridge_id TEXT NOT NULL,
    zone_id TEXT NOT NULL,
    sensor_id TEXT NOT NULL,
    severity TEXT NOT NULL CHECK (severity IN ('CRITICAL', 'WARNING', 'INFO')),
    cause TEXT NOT NULL,
    value_display TEXT NOT NULL,
    threshold_display TEXT NOT NULL,
    health_score REAL NOT NULL,
    status TEXT NOT NULL CHECK (status IN ('UNACKNOWLEDGED', 'ACKNOWLEDGED', 'ESCALATED')),
    dedupe_key TEXT NOT NULL,
    occurrence_count INTEGER NOT NULL DEFAULT 1,
    root_cause TEXT NOT NULL,
    contributing_factors_json TEXT NOT NULL,
    recommended_actions_json TEXT NOT NULL,
    enrichment_source TEXT NOT NULL DEFAULT 'DETERMINISTIC',
    escalation_due_at TEXT NOT NULL,
    escalated_at TEXT
  );

  CREATE INDEX IF NOT EXISTS idx_alerts_dedupe ON alerts (dedupe_key, severity, status);
  CREATE INDEX IF NOT EXISTS idx_alerts_status ON alerts (status, created_at DESC);

  CREATE TABLE IF NOT EXISTS acknowledgments (
    ack_id TEXT PRIMARY KEY,
    alert_id TEXT NOT NULL REFERENCES alerts(alert_id) ON DELETE CASCADE,
    acknowledged_by TEXT NOT NULL,
    action_taken TEXT NOT NULL,
    notes TEXT NOT NULL DEFAULT '',
    channel TEXT NOT NULL CHECK (channel IN ('UI', 'EMAIL_LINK', 'TELEGRAM', 'WHATSAPP', 'API')),
    acknowledged_at TEXT NOT NULL,
    response_seconds INTEGER NOT NULL
  );

  CREATE INDEX IF NOT EXISTS idx_acks_alert ON acknowledgments (alert_id, acknowledged_at DESC);

  CREATE TABLE IF NOT EXISTS notification_logs (
    delivery_id TEXT PRIMARY KEY,
    alert_id TEXT REFERENCES alerts(alert_id) ON DELETE SET NULL,
    digest_id TEXT,
    profile_mode TEXT NOT NULL CHECK (profile_mode IN ('LIVE', 'ESCALATION', 'DUPLICATE_TEST')),
    channel TEXT NOT NULL CHECK (channel IN ('EMAIL', 'TELEGRAM', 'WHATSAPP', 'WEBHOOK')),
    recipient TEXT NOT NULL,
    status TEXT NOT NULL CHECK (status IN ('SENT', 'QUEUED', 'FAILED', 'DRY_RUN')),
    attempts INTEGER NOT NULL DEFAULT 1,
    last_attempt_at TEXT NOT NULL,
        error_message TEXT,
        payload_preview TEXT NOT NULL DEFAULT '',
        mailer TEXT
      );

      CREATE INDEX IF NOT EXISTS idx_notif_status ON notification_logs (status, last_attempt_at DESC);

  CREATE TABLE IF NOT EXISTS compliance_reports (
    report_id TEXT PRIMARY KEY,
    generated_at TEXT NOT NULL,
    period_start TEXT NOT NULL,
    period_end TEXT NOT NULL,
    source_mode TEXT NOT NULL,
    zone_filter TEXT NOT NULL,
    summary_json TEXT NOT NULL,
    format TEXT NOT NULL CHECK (format IN ('CSV', 'JSON', 'SUMMARY')),
    certified INTEGER NOT NULL DEFAULT 0
  );

  CREATE TABLE IF NOT EXISTS routing_settings (
    id INTEGER PRIMARY KEY CHECK (id = 1),
    dry_run INTEGER NOT NULL DEFAULT 0,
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
    rain_adc_inverted INTEGER NOT NULL DEFAULT 1
  );

  CREATE TABLE IF NOT EXISTS users (
    id TEXT PRIMARY KEY,
    google_sub TEXT UNIQUE,
    email TEXT NOT NULL COLLATE NOCASE UNIQUE,
    display_name TEXT,
    photo_url TEXT,
    email_verified INTEGER NOT NULL DEFAULT 0,
    provider TEXT NOT NULL DEFAULT 'google',
    created_at TEXT NOT NULL,
    last_seen_at TEXT NOT NULL,
    signin_count INTEGER NOT NULL DEFAULT 1
  );

  CREATE INDEX IF NOT EXISTS idx_users_email ON users(email);
  CREATE INDEX IF NOT EXISTS idx_users_google_sub ON users(google_sub);

  CREATE TABLE IF NOT EXISTS signin_events (
    event_id TEXT PRIMARY KEY,
    user_id TEXT NOT NULL REFERENCES users(id) ON DELETE CASCADE,
    email TEXT NOT NULL,
    provider TEXT NOT NULL DEFAULT 'google',
    signed_in_at TEXT NOT NULL
  );

  CREATE INDEX IF NOT EXISTS idx_signin_events_user ON signin_events(user_id, signed_in_at DESC);

    CREATE TABLE IF NOT EXISTS email_otp_challenges (
      email TEXT PRIMARY KEY,
      code_hash TEXT NOT NULL,
      expires_at TEXT NOT NULL,
      attempts INTEGER NOT NULL DEFAULT 0,
      consumed_at TEXT,
      sent_at TEXT NOT NULL,
      send_count INTEGER NOT NULL DEFAULT 1,
      send_window_start TEXT NOT NULL
    );

    CREATE TABLE IF NOT EXISTS email_sessions (
      token_hash TEXT PRIMARY KEY,
      user_id TEXT NOT NULL REFERENCES users(id) ON DELETE CASCADE,
      created_at TEXT NOT NULL,
      expires_at TEXT NOT NULL
    );

    CREATE INDEX IF NOT EXISTS idx_email_sessions_user ON email_sessions(user_id, expires_at DESC);

    CREATE TABLE IF NOT EXISTS vehicle_routing_rules (
    bridge_id TEXT PRIMARY KEY,
    mode TEXT NOT NULL CHECK (mode IN ('ALL_ALLOWED', 'LIGHT_ONLY', 'EMERGENCY_ONLY', 'NO_VEHICLES_CLOSED')),
    reason TEXT NOT NULL,
    trigger_source TEXT NOT NULL CHECK (trigger_source IN ('AUTO_ALARM', 'SCENARIO', 'MONITOR_OVERRIDE', 'MAINTENANCE_LOCK')),
    maintenance_mode INTEGER NOT NULL DEFAULT 0,
    speed_limit_kmh INTEGER NOT NULL DEFAULT 60,
    allowed_classes_json TEXT NOT NULL,
    blocked_classes_json TEXT NOT NULL,
    gantry_headline TEXT NOT NULL,
    gantry_subline TEXT NOT NULL,
    severity TEXT NOT NULL CHECK (severity IN ('CRITICAL', 'WARNING', 'INFO')),
    linked_alert_id TEXT,
    scenario_id TEXT,
    updated_at TEXT NOT NULL
  );

  CREATE INDEX IF NOT EXISTS idx_telemetry_bridge_sensor ON telemetry_readings (bridge_id, source_mode, sensor_id, id DESC);
  CREATE INDEX IF NOT EXISTS idx_alerts_bridge_status ON alerts (bridge_id, status, created_at DESC);
`);

// Migrate existing vehicle_routing_rules CHECK constraint if created before MAINTENANCE_LOCK was added
// Extend the legacy SQLite CHECK constraints additively for calibrated model data.
function ensureCalibratedSynthSchema(): void {
  const telemetrySql = db.prepare("SELECT sql FROM sqlite_master WHERE type = 'table' AND name = 'telemetry_readings'").get() as { sql?: string } | undefined;
  const telemetryColumns = db.prepare('PRAGMA table_info(telemetry_readings)').all() as { name: string }[];
  const telemetryNeedsRebuild = Boolean(telemetrySql?.sql && !telemetrySql.sql.includes('CALIBRATED_SYNTH'));
  const addSimulationMarker = !telemetryColumns.some((column) => column.name === 'is_simulated');
  if (!telemetryNeedsRebuild && !addSimulationMarker) return;
  db.pragma('foreign_keys = OFF');
  try {
    db.transaction(() => {
      if (telemetryNeedsRebuild) {
        db.exec(`
          CREATE TABLE telemetry_readings_new (
            id INTEGER PRIMARY KEY AUTOINCREMENT,
            timestamp TEXT NOT NULL,
            source_mode TEXT NOT NULL CHECK (source_mode IN ('HARDWARE_MQTT', 'CALIBRATED_SYNTH', 'SIMULATION', 'DEMO')),
            bridge_id TEXT NOT NULL,
            zone_id TEXT NOT NULL,
            sensor_id TEXT NOT NULL,
            metric_name TEXT NOT NULL,
            raw_value REAL NOT NULL,
            calibrated_value REAL NOT NULL,
            unit TEXT NOT NULL,
            health_score REAL NOT NULL,
            status TEXT NOT NULL CHECK (status IN ('NORMAL', 'WARNING', 'CRITICAL', 'STALE')),
            is_simulated INTEGER NOT NULL DEFAULT 0
          );
          INSERT INTO telemetry_readings_new (id, timestamp, source_mode, bridge_id, zone_id, sensor_id, metric_name, raw_value, calibrated_value, unit, health_score, status)
          SELECT id, timestamp, source_mode, bridge_id, zone_id, sensor_id, metric_name, raw_value, calibrated_value, unit, health_score, status FROM telemetry_readings;
          DROP TABLE telemetry_readings;
          ALTER TABLE telemetry_readings_new RENAME TO telemetry_readings;
          CREATE INDEX IF NOT EXISTS idx_telemetry_ts ON telemetry_readings (timestamp DESC, source_mode);
          CREATE INDEX IF NOT EXISTS idx_telemetry_sensor ON telemetry_readings (sensor_id, timestamp DESC);
        `);
      } else if (addSimulationMarker) {
        db.exec('ALTER TABLE telemetry_readings ADD COLUMN is_simulated INTEGER NOT NULL DEFAULT 0');
      }
      const alertsSql = db.prepare("SELECT sql FROM sqlite_master WHERE type = 'table' AND name = 'alerts'").get() as { sql?: string } | undefined;
      if (alertsSql?.sql && !alertsSql.sql.includes('CALIBRATED_SYNTH')) {
        db.exec(`
          CREATE TABLE alerts_new AS SELECT * FROM alerts WHERE 0;
          DROP TABLE alerts_new;
        `);
        db.exec(`
          CREATE TABLE alerts_new (
            alert_id TEXT PRIMARY KEY, created_at TEXT NOT NULL, updated_at TEXT NOT NULL,
            source_mode TEXT NOT NULL CHECK (source_mode IN ('HARDWARE_MQTT', 'CALIBRATED_SYNTH', 'SIMULATION', 'DEMO')),
            bridge_id TEXT NOT NULL, zone_id TEXT NOT NULL, sensor_id TEXT NOT NULL,
            severity TEXT NOT NULL CHECK (severity IN ('CRITICAL', 'WARNING', 'INFO')),
            cause TEXT NOT NULL, value_display TEXT NOT NULL, threshold_display TEXT NOT NULL,
            health_score REAL NOT NULL, status TEXT NOT NULL CHECK (status IN ('UNACKNOWLEDGED', 'ACKNOWLEDGED', 'ESCALATED')),
            dedupe_key TEXT NOT NULL, occurrence_count INTEGER NOT NULL DEFAULT 1, root_cause TEXT NOT NULL,
            contributing_factors_json TEXT NOT NULL, recommended_actions_json TEXT NOT NULL,
            enrichment_source TEXT NOT NULL DEFAULT 'DETERMINISTIC', escalation_due_at TEXT NOT NULL, escalated_at TEXT
          );
          INSERT INTO alerts_new SELECT * FROM alerts;
          DROP TABLE alerts;
          ALTER TABLE alerts_new RENAME TO alerts;
          CREATE INDEX IF NOT EXISTS idx_alerts_dedupe ON alerts (dedupe_key, severity, status);
          CREATE INDEX IF NOT EXISTS idx_alerts_status ON alerts (status, created_at DESC);
        `);
      }
    })();
  } finally {
    db.pragma('foreign_keys = ON');
  }
}

ensureCalibratedSynthSchema();

const vrrDdl = db
  .prepare(`SELECT sql FROM sqlite_master WHERE type = 'table' AND name = 'vehicle_routing_rules'`)
  .get() as { sql?: string } | undefined;
if (vrrDdl?.sql && !vrrDdl.sql.includes('MAINTENANCE_LOCK')) {
  db.exec(`
    CREATE TABLE vehicle_routing_rules_new (
      bridge_id TEXT PRIMARY KEY,
      mode TEXT NOT NULL CHECK (mode IN ('ALL_ALLOWED', 'LIGHT_ONLY', 'EMERGENCY_ONLY', 'NO_VEHICLES_CLOSED')),
      reason TEXT NOT NULL,
      trigger_source TEXT NOT NULL CHECK (trigger_source IN ('AUTO_ALARM', 'SCENARIO', 'MONITOR_OVERRIDE', 'MAINTENANCE_LOCK')),
      maintenance_mode INTEGER NOT NULL DEFAULT 0,
      speed_limit_kmh INTEGER NOT NULL DEFAULT 60,
      allowed_classes_json TEXT NOT NULL,
      blocked_classes_json TEXT NOT NULL,
      gantry_headline TEXT NOT NULL,
      gantry_subline TEXT NOT NULL,
      severity TEXT NOT NULL CHECK (severity IN ('CRITICAL', 'WARNING', 'INFO')),
      linked_alert_id TEXT,
      scenario_id TEXT,
      updated_at TEXT NOT NULL
    );
    INSERT INTO vehicle_routing_rules_new SELECT * FROM vehicle_routing_rules;
    DROP TABLE vehicle_routing_rules;
    ALTER TABLE vehicle_routing_rules_new RENAME TO vehicle_routing_rules;
  `);
  }

  const notificationLogColumns = db
    .prepare('PRAGMA table_info(notification_logs)')
    .all() as { name: string }[];
  if (!notificationLogColumns.some((column) => column.name === 'mailer')) {
    db.exec('ALTER TABLE notification_logs ADD COLUMN mailer TEXT');
  }

  function initRoutingSettings() {
  const existing = db.prepare('SELECT id, gmail_recipients_json, escalation_gmail, duplicate_test_gmail FROM routing_settings WHERE id = 1').get() as any;

  const legacyRecipients = (() => {
    try {
      const parsed = JSON.parse(String(existing?.gmail_recipients_json || '[]'));
      return Array.isArray(parsed) ? parsed.map((v) => String(v || '')) : [];
    } catch {
      return [];
    }
  })();

  const isLegacySingle =
    legacyRecipients.length > 0 &&
    legacyRecipients[0] === DEFAULT_GMAIL_RECIPIENT &&
    legacyRecipients.slice(1).every((v) => !v);

  const needsDefaultMigration =
    !existing ||
    String(existing.gmail_recipients_json || '').includes('@infraguard.local') ||
    isLegacySingle;

  if (needsDefaultMigration) {
    const defaultRecipients = JSON.stringify([...DEFAULT_GMAIL_RECIPIENTS]);
    if (!existing) {
      const defaultDryRun = process.env.DRY_RUN === 'true' ? 1 : 0;
      db.prepare(`
        INSERT INTO routing_settings (
          id, dry_run, gmail_recipients_json, escalation_gmail, duplicate_test_gmail,
          telegram_chat_id, whatsapp_target, dedupe_cooldown_sec, sla_critical_minutes,
          sla_warning_minutes, mqtt_broker_url, mqtt_topic, rain_adc_inverted
        ) VALUES (1, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?)
      `).run(
        defaultDryRun,
        defaultRecipients,
        DEFAULT_GMAIL_RECIPIENT,
        DEFAULT_GMAIL_RECIPIENT,
        '',
        '',
        300,
        15,
        60,
        '',
        'infraguard/sensors',
        1
      );
    } else {
      db.prepare(`
        UPDATE routing_settings
        SET gmail_recipients_json = ?,
            escalation_gmail = CASE
              WHEN escalation_gmail LIKE '%@infraguard.local' OR escalation_gmail = ? THEN ?
              ELSE escalation_gmail
            END,
            duplicate_test_gmail = CASE
              WHEN duplicate_test_gmail LIKE '%@infraguard.local' THEN ?
              ELSE duplicate_test_gmail
            END
        WHERE id = 1
      `).run(
        defaultRecipients,
        DEFAULT_GMAIL_RECIPIENT,
        DEFAULT_GMAIL_RECIPIENT,
        DEFAULT_GMAIL_RECIPIENT
      );
    }
  }
}

initRoutingSettings();

function seedDemoBaselineIfEmpty() {
  const countRow = db.prepare('SELECT COUNT(*) as cnt FROM telemetry_readings').get() as { cnt: number };
  if (countRow.cnt > 0) return;

  const now = Date.now();
  const insertReading = db.prepare(`
    INSERT INTO telemetry_readings (
      timestamp, source_mode, bridge_id, zone_id, sensor_id, metric_name,
      raw_value, calibrated_value, unit, health_score, status
    ) VALUES (?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?)
  `);

  const baselineValues: Record<string, { raw: number; cal: number; health: number; status: 'NORMAL' | 'WARNING' | 'CRITICAL' }> = {
    'SEN-01': { raw: 28.2, cal: 28.2, health: 96, status: 'NORMAL' },
    'SEN-02': { raw: 77.4, cal: 77.4, health: 91, status: 'NORMAL' },
    'SEN-03': { raw: 1023, cal: 0.0, health: 99, status: 'NORMAL' },
    'SEN-04': { raw: 0.14, cal: 0.14, health: 97, status: 'NORMAL' },
    'SEN-05': { raw: 0.09, cal: 0.09, health: 98, status: 'NORMAL' },
    'SEN-06': { raw: 0.22, cal: 0.22, health: 96, status: 'NORMAL' },
    'SEN-07': { raw: 3180, cal: 3180, health: 94, status: 'NORMAL' },
    'SEN-08': { raw: 19.4, cal: 19.4, health: 95, status: 'NORMAL' },
    'SEN-09': { raw: 0.18, cal: 0.18, health: 97, status: 'NORMAL' },
  };

  const tx = db.transaction(() => {
    for (let step = 12; step >= 0; step--) {
      const ts = new Date(now - step * 30_000).toISOString();
      for (const s of SENSOR_REGISTRY) {
        const base = baselineValues[s.sensor_id];
        const jitter = step === 0 ? 0 : Math.sin(step + s.sensor_id.charCodeAt(4)) * 0.4;
        const cal = Number((base.cal + (s.sensor_id === 'SEN-03' ? 0 : jitter)).toFixed(2));
        const raw = s.sensor_id === 'SEN-03' ? 1023 : cal;
        insertReading.run(
          ts,
          'DEMO',
          'BRG-GODAVARI-01',
          s.zone_id,
          s.sensor_id,
          s.metric_name,
          raw,
          cal,
          s.unit,
          base.health,
          base.status
        );
      }
    }

    const alertSpecs: Array<{
      id: string;
      offsetMin: number;
      sensorId: string;
      severity: Severity;
      cause: string;
      val: string;
      thresh: string;
      health: number;
      status: AlertStatus;
      occ: number;
      ack?: { by: string; action: string; notes: string; respSec: number; channel: AckChannel };
    }> = [
      {
        id: 'ALT-1001',
        offsetMin: 42,
        sensorId: 'SEN-06',
        severity: 'CRITICAL',
        cause: 'Vertical Deck Impact Spike (AZ)',
        val: '4.82 m/s²',
        thresh: '> 4.50 m/s²',
        health: 58,
        status: 'ACKNOWLEDGED',
        occ: 2,
        ack: {
          by: 'A. Subramanian',
          action: 'Field Inspection Dispatched',
          notes: 'Overweight 6-axle convoy recorded; approach slab joint verified.',
          respSec: 184,
          channel: 'UI',
        },
      },
      {
        id: 'ALT-1002',
        offsetMin: 18,
        sensorId: 'SEN-03',
        severity: 'WARNING',
        cause: 'Deck Scupper Runoff Accumulation',
        val: '69.4 % Wet (RAW 313 ADC)',
        thresh: '> 65.0 % Wet',
        health: 76,
        status: 'UNACKNOWLEDGED',
        occ: 3,
      },
      {
        id: 'ALT-1003',
        offsetMin: 6,
        sensorId: 'SEN-07',
        severity: 'CRITICAL',
        cause: 'Stay Cable Tension Excursion',
        val: '4,965 kN',
        thresh: '> 4,900 kN',
        health: 61,
        status: 'UNACKNOWLEDGED',
        occ: 1,
      },
    ];

    const insertAlert = db.prepare(`
      INSERT INTO alerts (
        alert_id, created_at, updated_at, source_mode, bridge_id, zone_id, sensor_id,
        severity, cause, value_display, threshold_display, health_score, status,
        dedupe_key, occurrence_count, root_cause, contributing_factors_json,
        recommended_actions_json, enrichment_source, escalation_due_at, escalated_at
      ) VALUES (?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?)
    `);

    const insertAck = db.prepare(`
      INSERT INTO acknowledgments (
        ack_id, alert_id, acknowledged_by, action_taken, notes, channel, acknowledged_at, response_seconds
      ) VALUES (?, ?, ?, ?, ?, ?, ?, ?)
    `);

    const insertNotif = db.prepare(`
      INSERT INTO notification_logs (
        delivery_id, alert_id, digest_id, profile_mode, channel, recipient,
        status, attempts, last_attempt_at, error_message, payload_preview
      ) VALUES (?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?)
    `);

    for (const spec of alertSpecs) {
      const sensor = SENSOR_REGISTRY.find((x) => x.sensor_id === spec.sensorId)!;
      const createdAt = new Date(now - spec.offsetMin * 60_000).toISOString();
      const dueAt = new Date(now - spec.offsetMin * 60_000 + (spec.severity === 'CRITICAL' ? 15 : 60) * 60_000).toISOString();
      const playbook = getDeterministicPlaybook(spec.sensorId, spec.severity, spec.cause);

      insertAlert.run(
        spec.id,
        createdAt,
        createdAt,
        'DEMO',
        'BRG-GODAVARI-01',
        sensor.zone_id,
        sensor.sensor_id,
        spec.severity,
        spec.cause,
        spec.val,
        spec.thresh,
        spec.health,
        spec.status,
        `DEMO:BRG-GODAVARI-01:${sensor.sensor_id}`,
        spec.occ,
        playbook.root_cause,
        JSON.stringify(playbook.contributing_factors),
        JSON.stringify(playbook.recommended_actions),
        'DETERMINISTIC',
        dueAt,
        null
      );

      if (spec.ack) {
        const ackAt = new Date(now - spec.offsetMin * 60_000 + spec.ack.respSec * 1000).toISOString();
        insertAck.run(
          `ACK-${spec.id}`,
          spec.id,
          spec.ack.by,
          spec.ack.action,
          spec.ack.notes,
          spec.ack.channel,
          ackAt,
          spec.ack.respSec
        );
      }

      insertNotif.run(
        `DLV-${spec.id}-TEST`,
        spec.id,
        null,
        'DUPLICATE_TEST',
        'EMAIL',
        'sandbox-test-mirror@infraguard.local',
        'DRY_RUN',
        1,
        createdAt,
        null,
        `[DEMO ILLUSTRATIVE] ${spec.severity} ${spec.cause} on ${sensor.zone_id}`
      );
    }
  });

  tx();
}

seedDemoBaselineIfEmpty();

function ensureAllBridgesBaseline() {
  const demoCount = (
    db.prepare("SELECT COUNT(*) as cnt FROM telemetry_readings WHERE source_mode = 'DEMO'").get() as {
      cnt: number;
    }
  ).cnt;
  if (demoCount === 0) return;

  const insertReading = db.prepare(`
    INSERT INTO telemetry_readings (
      timestamp, source_mode, bridge_id, zone_id, sensor_id, metric_name,
      raw_value, calibrated_value, unit, health_score, status
    ) VALUES (?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?)
  `);

  const baselineValues: Record<
    string,
    { raw: number; cal: number; health: number; status: 'NORMAL' | 'WARNING' | 'CRITICAL' }
  > = {
    'SEN-01': { raw: 28.2, cal: 28.2, health: 96, status: 'NORMAL' },
    'SEN-02': { raw: 77.4, cal: 77.4, health: 91, status: 'NORMAL' },
    'SEN-03': { raw: 1023, cal: 0.0, health: 99, status: 'NORMAL' },
    'SEN-04': { raw: 0.14, cal: 0.14, health: 97, status: 'NORMAL' },
    'SEN-05': { raw: 0.09, cal: 0.09, health: 98, status: 'NORMAL' },
    'SEN-06': { raw: 0.22, cal: 0.22, health: 96, status: 'NORMAL' },
    'SEN-07': { raw: 3180, cal: 3180, health: 94, status: 'NORMAL' },
    'SEN-08': { raw: 19.4, cal: 19.4, health: 95, status: 'NORMAL' },
    'SEN-09': { raw: 0.18, cal: 0.18, health: 97, status: 'NORMAL' },
  };

  const now = Date.now();
  const tx = db.transaction(() => {
    for (let bIdx = 0; bIdx < BRIDGE_MODELS.length; bIdx++) {
      const bridge = BRIDGE_MODELS[bIdx];
      const existingBridgeCount = (
        db.prepare('SELECT COUNT(*) as cnt FROM telemetry_readings WHERE bridge_id = ?').get(bridge.bridge_id) as {
          cnt: number;
        }
      ).cnt;
      if (existingBridgeCount > 0) continue;

      const bridgeOffset = bIdx * 0.6;
      for (let step = 8; step >= 0; step--) {
        const ts = new Date(now - step * 30_000).toISOString();
        for (const s of SENSOR_REGISTRY) {
          const base = baselineValues[s.sensor_id];
          if (!base) continue;
          const jitter = step === 0 ? 0 : Math.sin(step + s.sensor_id.charCodeAt(4) + bIdx) * 0.35;
          const cal = Number(
            (base.cal + (s.sensor_id === 'SEN-03' ? 0 : jitter + (s.sensor_id === 'SEN-07' ? bridgeOffset * 40 : bridgeOffset * 0.25))).toFixed(2)
          );
          const raw = s.sensor_id === 'SEN-03' ? 1023 : cal;
          insertReading.run(
            ts,
            'DEMO',
            bridge.bridge_id,
            s.zone_id,
            s.sensor_id,
            s.metric_name,
            raw,
            cal,
            s.unit,
            base.health,
            base.status
          );
        }
      }
    }
  });

  tx();
}

ensureAllBridgesBaseline();

export function getRoutingSettings(): RoutingSettings {
  const row = db.prepare('SELECT * FROM routing_settings WHERE id = 1').get() as any;
  let recipients: [string, string, string] = [
      DEFAULT_GMAIL_RECIPIENTS[0],
      DEFAULT_GMAIL_RECIPIENTS[1],
      DEFAULT_GMAIL_RECIPIENTS[2],
    ];
  try {
    const parsed = JSON.parse(row.gmail_recipients_json);
    if (Array.isArray(parsed)) {
      recipients = [parsed[0] || '', parsed[1] || '', parsed[2] || ''];
    }
  } catch {
    // keep defaults
  }

  return {
    dry_run: Boolean(row.dry_run),
    gmail_recipients: recipients,
    escalation_gmail: row.escalation_gmail,
    duplicate_test_gmail: row.duplicate_test_gmail,
    telegram_chat_id: row.telegram_chat_id || '',
    telegram_configured: false,
    whatsapp_target: row.whatsapp_target || '',
    whatsapp_configured: false,
    dedupe_cooldown_sec: Number(row.dedupe_cooldown_sec) || 300,
    sla_critical_minutes: Number(row.sla_critical_minutes) || 15,
    sla_warning_minutes: Number(row.sla_warning_minutes) || 60,
    mqtt_broker_url: row.mqtt_broker_url || process.env.MQTT_BROKER_URL?.trim() || '',
    mqtt_topic: row.mqtt_topic || process.env.MQTT_TOPIC?.trim() || 'infraguard/sensors',
    mqtt_connected: false,
    rain_adc_inverted: Boolean(row.rain_adc_inverted),
  };
}

interface GoogleUserRow {
  id: string;
  google_sub: string | null;
  email: string;
  display_name: string | null;
  photo_url: string | null;
  email_verified: number;
  provider: string;
  created_at: string;
  last_seen_at: string;
  signin_count: number;
}

function mapGoogleUserRow(row: GoogleUserRow): GoogleUserRecord {
  return {
    id: row.id,
    google_sub: row.google_sub || null,
    email: row.email,
    display_name: row.display_name || null,
    photo_url: row.photo_url || null,
    email_verified: Boolean(row.email_verified),
    provider: row.provider,
    created_at: row.created_at,
    last_seen_at: row.last_seen_at,
    signin_count: row.signin_count,
  };
}

/**
 * Upsert a Google identity and append a sign-in event.
 *
 * The Google access token is verified by the caller before this runs; only the
 * verified profile fields are persisted. The token itself is never stored.
 */
export function upsertGoogleUser(profile: GoogleProfile): GoogleUserRecord {
  const email = String(profile.email || '').trim().toLowerCase();
  if (!email || !email.includes('@')) {
    throw new Error('Google profile is missing a valid email address.');
  }
  const googleSub = profile.sub ? String(profile.sub).trim() || null : null;
  const displayName = profile.name?.trim() || null;
  const photoUrl = profile.picture?.trim() || null;
  const emailVerified = profile.email_verified ? 1 : 0;
  const now = new Date().toISOString();

  const write = db.transaction((): GoogleUserRecord => {
    const bySub = googleSub
      ? (db.prepare('SELECT * FROM users WHERE google_sub = ?').get(googleSub) as GoogleUserRow | undefined)
      : undefined;
    const byEmail = db.prepare('SELECT * FROM users WHERE email = ?').get(email) as GoogleUserRow | undefined;
    const existing = bySub || byEmail;

    let user: GoogleUserRecord;
    if (existing) {
      db.prepare(`
        UPDATE users SET
          google_sub = COALESCE(google_sub, @googleSub),
          email = @email,
          display_name = @displayName,
          photo_url = @photoUrl,
          email_verified = @emailVerified,
          last_seen_at = @now,
          signin_count = signin_count + 1
        WHERE id = @id
      `).run({
        id: existing.id,
        googleSub,
        email,
        displayName,
        photoUrl,
        emailVerified,
        now,
      });
      user = mapGoogleUserRow(db.prepare('SELECT * FROM users WHERE id = ?').get(existing.id) as GoogleUserRow);
    } else {
      const id = googleSub || email;
      db.prepare(`
        INSERT INTO users
          (id, google_sub, email, display_name, photo_url, email_verified, provider, created_at, last_seen_at, signin_count)
        VALUES
          (@id, @googleSub, @email, @displayName, @photoUrl, @emailVerified, 'google', @now, @now, 1)
      `).run({ id, googleSub, email, displayName, photoUrl, emailVerified, now });
      user = {
        id,
        google_sub: googleSub,
        email,
        display_name: displayName,
        photo_url: photoUrl,
        email_verified: Boolean(emailVerified),
        provider: 'google',
        created_at: now,
        last_seen_at: now,
        signin_count: 1,
      };
    }

    db.prepare(`
      INSERT INTO signin_events (event_id, user_id, email, provider, signed_in_at)
      VALUES (@eventId, @userId, @email, 'google', @now)
    `).run({ eventId: crypto.randomUUID(), userId: user.id, email: user.email, now });

    return user;
  });

  return write();
  }

  export function upsertEmailUser(email: string): GoogleUserRecord {
    const normalized = String(email || '').trim().toLowerCase();
    if (!normalized || !normalized.includes('@')) {
      throw new Error('Email is missing a valid address.');
    }
    const now = new Date().toISOString();
    let user: GoogleUserRecord;

    const existing = db.prepare('SELECT * FROM users WHERE email = ?').get(normalized) as
      | GoogleUserRow
      | undefined;

    if (existing) {
      db.prepare(`
        UPDATE users SET
          email = @email,
          display_name = COALESCE(display_name, 'InfraGuard User'),
          email_verified = 1,
          last_seen_at = @now,
          signin_count = signin_count + 1,
          provider = CASE WHEN google_sub IS NOT NULL THEN 'both' ELSE 'email' END
        WHERE id = @id
      `).run({ id: existing.id, email: normalized, now });
      user = mapGoogleUserRow(
        db.prepare('SELECT * FROM users WHERE id = ?').get(existing.id) as GoogleUserRow
      );
    } else {
      const id = `email_${crypto.createHash('sha256').update(normalized).digest('hex').slice(0, 32)}`;
      db.prepare(`
        INSERT INTO users
          (id, google_sub, email, display_name, photo_url, email_verified, provider, created_at, last_seen_at, signin_count)
        VALUES
          (@id, NULL, @email, 'InfraGuard User', NULL, 1, 'email', @now, @now, 1)
      `).run({ id, email: normalized, now });
      user = mapGoogleUserRow(db.prepare('SELECT * FROM users WHERE id = ?').get(id) as GoogleUserRow);
    }

    db.prepare(`
      INSERT INTO signin_events (event_id, user_id, email, provider, signed_in_at)
      VALUES (?, ?, ?, 'email', ?)
    `).run(crypto.randomUUID(), user.id, user.email, now);

    return user;
  }

  export interface EmailOtpChallenge {
    email: string;
    code_hash: string;
    expires_at: string;
    attempts: number;
    consumed_at: string | null;
    sent_at: string;
    send_count: number;
    send_window_start: string;
  }

  export function createEmailOtpChallenge(
    email: string,
    codeHash: string,
    expiresAt: string,
    sentAt: string,
    sendCount: number,
    sendWindowStart: string
  ): void {
    db.prepare(`
      INSERT INTO email_otp_challenges
        (email, code_hash, expires_at, attempts, consumed_at, sent_at, send_count, send_window_start)
      VALUES (?, ?, ?, 0, NULL, ?, ?, ?)
      ON CONFLICT(email) DO UPDATE SET
        code_hash = excluded.code_hash,
        expires_at = excluded.expires_at,
        attempts = 0,
        consumed_at = NULL,
        sent_at = excluded.sent_at,
        send_count = excluded.send_count,
        send_window_start = excluded.send_window_start
    `).run(email, codeHash, expiresAt, sentAt, sendCount, sendWindowStart);
  }

  export function getEmailOtpChallenge(email: string): EmailOtpChallenge | undefined {
    return db.prepare('SELECT * FROM email_otp_challenges WHERE email = ?').get(email) as
      | EmailOtpChallenge
      | undefined;
  }

  export function recordEmailOtpFailure(email: string): void {
    db.prepare(`
      UPDATE email_otp_challenges SET
        attempts = attempts + 1,
        consumed_at = CASE WHEN attempts + 1 >= 5 THEN ? ELSE consumed_at END
      WHERE email = ?
    `).run(new Date().toISOString(), email);
  }

  export function consumeEmailOtpChallenge(email: string): void {
    db.prepare('UPDATE email_otp_challenges SET consumed_at = ? WHERE email = ?').run(
      new Date().toISOString(),
      email
    );
  }

  export function deleteEmailOtpChallenge(email: string): void {
    db.prepare('DELETE FROM email_otp_challenges WHERE email = ?').run(email);
  }

  export function createEmailSession(
    userId: string,
    tokenHash: string,
    createdAt: string,
    expiresAt: string
  ): void {
    db.prepare(`
      INSERT INTO email_sessions (token_hash, user_id, created_at, expires_at)
      VALUES (?, ?, ?, ?)
    `).run(tokenHash, userId, createdAt, expiresAt);
  }

  export function getSessionUserByToken(tokenHash: string): GoogleUserRecord | null {
    const row = db.prepare(`
      SELECT u.*
      FROM email_sessions s
      JOIN users u ON u.id = s.user_id
      WHERE s.token_hash = ? AND s.expires_at > ?
    `).get(tokenHash, new Date().toISOString()) as GoogleUserRow | undefined;
    return row ? mapGoogleUserRow(row) : null;
  }

  export function deleteEmailSession(tokenHash: string): void {
    db.prepare('DELETE FROM email_sessions WHERE token_hash = ?').run(tokenHash);
  }

  export function updateRoutingSettings(patch: Partial<RoutingSettings>): RoutingSettings {
  const current = getRoutingSettings();
  const next: RoutingSettings = {
    ...current,
    ...patch,
    gmail_recipients: patch.gmail_recipients
      ? [
          patch.gmail_recipients[0] || '',
          patch.gmail_recipients[1] || '',
          patch.gmail_recipients[2] || '',
        ]
      : current.gmail_recipients,
  };

  db.prepare(`
    UPDATE routing_settings SET
      dry_run = ?,
      gmail_recipients_json = ?,
      escalation_gmail = ?,
      duplicate_test_gmail = ?,
      telegram_chat_id = ?,
      whatsapp_target = ?,
      dedupe_cooldown_sec = ?,
      sla_critical_minutes = ?,
      sla_warning_minutes = ?,
      mqtt_broker_url = ?,
      mqtt_topic = ?,
      rain_adc_inverted = ?
    WHERE id = 1
  `).run(
    next.dry_run ? 1 : 0,
    JSON.stringify(next.gmail_recipients),
    next.escalation_gmail,
    next.duplicate_test_gmail,
    next.telegram_chat_id,
    next.whatsapp_target,
    Math.max(10, Number(next.dedupe_cooldown_sec) || 300),
    Math.max(1, Number(next.sla_critical_minutes) || 15),
    Math.max(5, Number(next.sla_warning_minutes) || 60),
    next.mqtt_broker_url,
    next.mqtt_topic || 'infraguard/sensors',
    next.rain_adc_inverted ? 1 : 0
  );

  return getRoutingSettings();
}

// Neon pooler connections can flap (idle drops / transient timeouts). Retry the
// Postgres dual-write with exponential backoff so a transient failure never loses
// a reading — the SQLite write is already durable and is the source of truth.
async function withPgRetry<T>(label: string, fn: () => Promise<T>, attempts = 4): Promise<T | null> {
  let lastErr: unknown;
  for (let i = 0; i < attempts; i++) {
    try {
      return await fn();
    } catch (err) {
      lastErr = err;
      if (i < attempts - 1) {
        const backoff = 100 * Math.pow(2, i); // 100, 200, 400ms
        console.warn(`[pg] ${label} attempt ${i + 1}/${attempts} failed, retrying in ${backoff}ms:`, (err as Error).message);
        await new Promise((r) => setTimeout(r, backoff));
      }
    }
  }
  console.warn(`[pg] ${label} FAILED after ${attempts} attempts:`, (lastErr as Error).message);
  return null;
}

export function insertTelemetryReading(reading: Omit<TelemetryReading, 'id'>): TelemetryReading {
  const info = db
    .prepare(`
      INSERT INTO telemetry_readings (
        timestamp, source_mode, bridge_id, zone_id, sensor_id, metric_name,
        raw_value, calibrated_value, unit, health_score, status
      ) VALUES (?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?)
    `)
    .run(
      reading.timestamp,
      reading.source_mode,
      reading.bridge_id,
      reading.zone_id,
      reading.sensor_id,
      reading.metric_name,
      reading.raw_value,
      reading.calibrated_value,
      reading.unit,
      reading.health_score,
      reading.status
    );

// Dual-write: also persist to Postgres (Neon) when configured — fire and forget
  // (never block the SQLite write path), with exponential-backoff retries so a
  // transient Neon pooler timeout cannot lose a reading.
  void withPgRetry('dual-write telemetry', () =>
    pgInsertTelemetryReading({
      timestamp: reading.timestamp,
      source_mode: reading.source_mode,
      bridge_id: reading.bridge_id,
      zone_id: reading.zone_id,
      sensor_id: reading.sensor_id,
      metric_name: reading.metric_name,
      raw_value: reading.raw_value,
      calibrated_value: reading.calibrated_value,
      unit: reading.unit,
      health_score: reading.health_score,
      status: reading.status,
      is_simulated: 0,
    })
  );

  return { id: Number(info.lastInsertRowid), ...reading };
}

export function getLatestReadingsBySensor(sourceMode?: SourceMode | 'ALL', bridgeId?: string): TelemetryReading[] {
  const conditions: string[] = [];
  const params: any[] = [];
  if (sourceMode && sourceMode !== 'ALL') {
    conditions.push('source_mode = ?');
    params.push(sourceMode);
  }
  if (bridgeId) {
    conditions.push('bridge_id = ?');
    params.push(bridgeId);
  }
  const whereClause = conditions.length > 0 ? `WHERE ${conditions.join(' AND ')}` : '';
  const sql = `
    SELECT t1.*
    FROM telemetry_readings t1
    INNER JOIN (
      SELECT sensor_id, MAX(id) as max_id
      FROM telemetry_readings
      ${whereClause}
      GROUP BY sensor_id
    ) t2 ON t1.id = t2.max_id
    ORDER BY t1.sensor_id ASC
  `;
  return db.prepare(sql).all(...params) as TelemetryReading[];
}

export function getTelemetryHistory(
  limit = 180,
  sourceMode?: SourceMode | 'ALL',
  sensorId?: string,
  bridgeId?: string
): TelemetryReading[] {
  const conditions: string[] = [];
  const params: any[] = [];
  if (sourceMode && sourceMode !== 'ALL') {
    conditions.push('source_mode = ?');
    params.push(sourceMode);
  }
  if (sensorId) {
    conditions.push('sensor_id = ?');
    params.push(sensorId);
  }
  if (bridgeId) {
    conditions.push('bridge_id = ?');
    params.push(bridgeId);
  }
  const whereClause = conditions.length > 0 ? `WHERE ${conditions.join(' AND ')}` : '';
  return db
    .prepare(`SELECT * FROM telemetry_readings ${whereClause} ORDER BY id DESC LIMIT ?`)
    .all(...params, limit) as TelemetryReading[];
}

function mapAlertRow(row: any): AlertRecord {
  return {
    alert_id: row.alert_id,
    created_at: row.created_at,
    updated_at: row.updated_at,
    source_mode: row.source_mode,
    bridge_id: row.bridge_id,
    zone_id: row.zone_id,
    sensor_id: row.sensor_id,
    severity: row.severity,
    cause: row.cause,
    value_display: row.value_display,
    threshold_display: row.threshold_display,
    health_score: Number(row.health_score),
    status: row.status,
    dedupe_key: row.dedupe_key,
    occurrence_count: Number(row.occurrence_count),
    root_cause: row.root_cause,
    contributing_factors: JSON.parse(row.contributing_factors_json || '[]'),
    recommended_actions: JSON.parse(row.recommended_actions_json || '[]'),
    enrichment_source: row.enrichment_source,
    escalation_due_at: row.escalation_due_at,
    escalated_at: row.escalated_at,
  };
}

export function findActiveDedupeAlert(
  dedupeKey: string,
  severity: Severity,
  cooldownSec: number
): AlertRecord | null {
  const cutoffIso = new Date(Date.now() - cooldownSec * 1000).toISOString();
  const row = db
    .prepare(`
      SELECT * FROM alerts
      WHERE dedupe_key = ?
        AND severity = ?
        AND status IN ('UNACKNOWLEDGED', 'ESCALATED')
        AND updated_at >= ?
      ORDER BY created_at DESC
      LIMIT 1
    `)
    .get(dedupeKey, severity, cutoffIso);
  return row ? mapAlertRow(row) : null;
}

export function incrementAlertOccurrence(
  alertId: string,
  valueDisplay: string,
  healthScore: number,
  updatedAt: string
): AlertRecord {
  db.prepare(`
    UPDATE alerts
    SET occurrence_count = occurrence_count + 1,
        value_display = ?,
        health_score = ?,
        updated_at = ?
    WHERE alert_id = ?
  `).run(valueDisplay, healthScore, updatedAt, alertId);

  const row = db.prepare('SELECT * FROM alerts WHERE alert_id = ?').get(alertId);
  return mapAlertRow(row);
}

export function insertAlert(alert: AlertRecord): AlertRecord {
  db.prepare(`
    INSERT INTO alerts (
      alert_id, created_at, updated_at, source_mode, bridge_id, zone_id, sensor_id,
      severity, cause, value_display, threshold_display, health_score, status,
      dedupe_key, occurrence_count, root_cause, contributing_factors_json,
      recommended_actions_json, enrichment_source, escalation_due_at, escalated_at
    ) VALUES (?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?)
  `).run(
    alert.alert_id,
    alert.created_at,
    alert.updated_at,
    alert.source_mode,
    alert.bridge_id,
    alert.zone_id,
    alert.sensor_id,
    alert.severity,
    alert.cause,
    alert.value_display,
    alert.threshold_display,
    alert.health_score,
    alert.status,
    alert.dedupe_key,
    alert.occurrence_count,
    alert.root_cause,
    JSON.stringify(alert.contributing_factors),
    JSON.stringify(alert.recommended_actions),
    alert.enrichment_source,
    alert.escalation_due_at,
    alert.escalated_at
  );

  // Dual-write: also persist alert to Postgres (Neon) when configured.
    void withPgRetry('dual-write alert', () =>
      pgInsertAlert({
        alert_id: alert.alert_id,
        created_at: alert.created_at,
        updated_at: alert.updated_at,
        source_mode: alert.source_mode,
        bridge_id: alert.bridge_id,
        zone_id: alert.zone_id,
        sensor_id: alert.sensor_id,
        severity: alert.severity,
        cause: alert.cause,
        value_display: alert.value_display,
        threshold_display: alert.threshold_display,
        health_score: alert.health_score,
        status: alert.status,
        dedupe_key: alert.dedupe_key,
        occurrence_count: alert.occurrence_count,
        root_cause: alert.root_cause,
        contributing_factors: alert.contributing_factors,
        recommended_actions: alert.recommended_actions,
        enrichment_source: alert.enrichment_source,
        escalation_due_at: alert.escalation_due_at,
        escalated_at: alert.escalated_at,
      })
    );

  return alert;
}

export function getAlertById(alertId: string): AlertRecord | null {
  const row = db.prepare('SELECT * FROM alerts WHERE alert_id = ?').get(alertId);
  return row ? mapAlertRow(row) : null;
}

export function listAlerts(filters?: {
  severity?: Severity | 'ALL';
  status?: AlertStatus | 'ALL' | 'OPEN';
  source_mode?: SourceMode | 'ALL';
}): AlertRecord[] {
  const conditions: string[] = [];
  const params: any[] = [];
  if (filters?.severity && filters.severity !== 'ALL') {
    conditions.push('severity = ?');
    params.push(filters.severity);
  }
  if (filters?.status && filters.status !== 'ALL') {
    if (filters.status === 'OPEN') {
      conditions.push("status IN ('UNACKNOWLEDGED', 'ESCALATED')");
    } else {
      conditions.push('status = ?');
      params.push(filters.status);
    }
  }
  if (filters?.source_mode && filters.source_mode !== 'ALL') {
    conditions.push('source_mode = ?');
    params.push(filters.source_mode);
  }
  const whereClause = conditions.length > 0 ? `WHERE ${conditions.join(' AND ')}` : '';
  const rows = db
    .prepare(`SELECT * FROM alerts ${whereClause} ORDER BY created_at DESC LIMIT 250`)
    .all(...params);
  return rows.map(mapAlertRow);
}

export function getAlertKpis(sourceMode?: SourceMode | 'ALL'): AlertKpis {
  const whereAlert = sourceMode && sourceMode !== 'ALL' ? 'WHERE source_mode = ?' : '';
  const params = sourceMode && sourceMode !== 'ALL' ? [sourceMode] : [];

  const counts = db
    .prepare(`
      SELECT
        COUNT(*) as total_alerts,
        SUM(CASE WHEN severity = 'CRITICAL' THEN 1 ELSE 0 END) as critical_count,
        SUM(CASE WHEN severity = 'WARNING' THEN 1 ELSE 0 END) as warning_count,
        SUM(CASE WHEN severity = 'INFO' THEN 1 ELSE 0 END) as info_count,
        SUM(CASE WHEN status IN ('UNACKNOWLEDGED', 'ESCALATED') THEN 1 ELSE 0 END) as unacknowledged_count,
        SUM(CASE WHEN status = 'ACKNOWLEDGED' THEN 1 ELSE 0 END) as acknowledged_count,
        SUM(CASE WHEN status = 'ESCALATED' THEN 1 ELSE 0 END) as escalated_count
      FROM alerts
      ${whereAlert}
    `)
    .get(...params) as any;

  const avgRow = db
    .prepare(`
      SELECT AVG(ack.response_seconds) as avg_resp
      FROM acknowledgments ack
      INNER JOIN alerts a ON a.alert_id = ack.alert_id
      ${whereAlert ? 'WHERE a.source_mode = ?' : ''}
    `)
    .get(...params) as any;

  const total = Number(counts.total_alerts) || 0;
  const acked = Number(counts.acknowledged_count) || 0;

  return {
    total_alerts: total,
    critical_count: Number(counts.critical_count) || 0,
    warning_count: Number(counts.warning_count) || 0,
    info_count: Number(counts.info_count) || 0,
    unacknowledged_count: Number(counts.unacknowledged_count) || 0,
    acknowledged_count: acked,
    escalated_count: Number(counts.escalated_count) || 0,
    acknowledged_pct: total > 0 ? Number(((acked / total) * 100).toFixed(1)) : 0,
    avg_response_seconds: Math.round(Number(avgRow?.avg_resp) || 0),
  };
}

export function acknowledgeAlertInDb(input: {
  alert_id: string;
  acknowledged_by: string;
  action_taken: string;
  notes: string;
  channel: AckChannel;
}): { alert: AlertRecord; ack: AcknowledgmentRecord } | null {
  const existing = getAlertById(input.alert_id);
  if (!existing) return null;

  const now = new Date();
  const nowIso = now.toISOString();
  const createdMs = new Date(existing.created_at).getTime();
  const responseSeconds = Math.max(1, Math.round((now.getTime() - createdMs) / 1000));
  const ackId = `ACK-${Date.now()}-${Math.floor(Math.random() * 1000)}`;

  const tx = db.transaction(() => {
    db.prepare(`
      UPDATE alerts
      SET status = 'ACKNOWLEDGED', updated_at = ?
      WHERE alert_id = ?
    `).run(nowIso, input.alert_id);

    db.prepare(`
      INSERT INTO acknowledgments (
        ack_id, alert_id, acknowledged_by, action_taken, notes, channel, acknowledged_at, response_seconds
      ) VALUES (?, ?, ?, ?, ?, ?, ?, ?)
    `).run(
      ackId,
      input.alert_id,
      input.acknowledged_by,
      input.action_taken,
      input.notes,
      input.channel,
      nowIso,
      responseSeconds
    );
  });

  tx();

  return {
    alert: getAlertById(input.alert_id)!,
    ack: {
      ack_id: ackId,
      alert_id: input.alert_id,
      acknowledged_by: input.acknowledged_by,
      action_taken: input.action_taken,
      notes: input.notes,
      channel: input.channel,
      acknowledged_at: nowIso,
      response_seconds: responseSeconds,
    },
  };
}

export function listAcknowledgments(limit = 100): (AcknowledgmentRecord & {
  cause?: string;
  severity?: Severity;
  zone_id?: string;
  sensor_id?: string;
  source_mode?: SourceMode;
})[] {
  return db
    .prepare(`
      SELECT ack.*, a.cause, a.severity, a.zone_id, a.sensor_id, a.source_mode
      FROM acknowledgments ack
      LEFT JOIN alerts a ON a.alert_id = ack.alert_id
      ORDER BY ack.acknowledged_at DESC
      LIMIT ?
    `)
    .all(limit) as any[];
}

export function clearAcknowledgedAlerts(): number {
  const info = db.prepare(`DELETE FROM alerts WHERE status = 'ACKNOWLEDGED'`).run();
  return info.changes;
}

export function clearNonHardwareDemoData(): { deletedReadings: number; deletedAlerts: number } {
  const r = db.prepare(`DELETE FROM telemetry_readings WHERE source_mode IN ('SIMULATION', 'DEMO')`).run();
  const a = db.prepare(`DELETE FROM alerts WHERE source_mode IN ('SIMULATION', 'DEMO')`).run();
  return { deletedReadings: r.changes, deletedAlerts: a.changes };
}

export function insertNotificationLog(log: NotificationLogRecord): NotificationLogRecord {
  const mailer = log.mailer ?? null;
  db.prepare(`
    INSERT INTO notification_logs (
      delivery_id, alert_id, digest_id, profile_mode, channel, recipient,
      status, attempts, last_attempt_at, error_message, payload_preview, mailer
    ) VALUES (?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?)
  `).run(
    log.delivery_id,
    log.alert_id,
    log.digest_id,
    log.profile_mode,
    log.channel,
    log.recipient,
    log.status,
    log.attempts,
    log.last_attempt_at,
    log.error_message,
    log.payload_preview,
    mailer
  );
  return log;
}

export function updateNotificationLogStatus(
  deliveryId: string,
  status: DeliveryStatus,
  attempts: number,
  errorMessage: string | null
) {
  db.prepare(`
    UPDATE notification_logs
    SET status = ?, attempts = ?, last_attempt_at = ?, error_message = ?
    WHERE delivery_id = ?
  `).run(status, attempts, new Date().toISOString(), errorMessage, deliveryId);
}

export function listNotificationLogs(limit = 120): NotificationLogRecord[] {
  return db
    .prepare('SELECT * FROM notification_logs ORDER BY last_attempt_at DESC LIMIT ?')
    .all(limit) as NotificationLogRecord[];
}

export function listQueuedNotifications(): NotificationLogRecord[] {
  return db
    .prepare(`SELECT * FROM notification_logs WHERE status = 'QUEUED' AND attempts < 4 ORDER BY last_attempt_at ASC`)
    .all() as NotificationLogRecord[];
}

export function listAlertsDueForEscalation(nowIso: string): AlertRecord[] {
  const rows = db
    .prepare(`
      SELECT * FROM alerts
      WHERE status = 'UNACKNOWLEDGED'
        AND escalation_due_at <= ?
      ORDER BY created_at ASC
    `)
    .all(nowIso);
  return rows.map(mapAlertRow);
}

export function markAlertEscalated(alertId: string, escalatedAt: string) {
  db.prepare(`
    UPDATE alerts
    SET status = 'ESCALATED', escalated_at = ?, updated_at = ?
    WHERE alert_id = ? AND status = 'UNACKNOWLEDGED'
  `).run(escalatedAt, escalatedAt, alertId);
}

export function insertComplianceReport(report: ComplianceReportRecord): ComplianceReportRecord {
  db.prepare(`
    INSERT INTO compliance_reports (
      report_id, generated_at, period_start, period_end, source_mode, zone_filter, summary_json, format, certified
    ) VALUES (?, ?, ?, ?, ?, ?, ?, ?, ?)
  `).run(
    report.report_id,
    report.generated_at,
    report.period_start,
    report.period_end,
    report.source_mode,
    report.zone_filter,
    report.summary_json,
    report.format,
    report.certified ? 1 : 0
  );
  return report;
}

export function listComplianceReports(limit = 50): ComplianceReportRecord[] {
  const rows = db
    .prepare('SELECT * FROM compliance_reports ORDER BY generated_at DESC LIMIT ?')
    .all(limit) as any[];
  return rows.map((r) => ({ ...r, certified: Boolean(r.certified) }));
}

export function defaultVehicleRoutingState(bridgeId: string): VehicleRoutingState {
  return {
    bridge_id: bridgeId,
    mode: 'ALL_ALLOWED',
    reason: 'Nominal Structural & Weather Conditions',
    trigger_source: 'AUTO_ALARM',
    maintenance_mode: false,
    speed_limit_kmh: 60,
    allowed_classes: ['CAR', 'LIGHT_TRUCK', 'BUS', 'HEAVY_TRUCK', 'EMERGENCY'],
    blocked_classes: [],
    gantry_headline: 'ALL LANES OPEN · NORMAL TRAFFIC FLOW',
    gantry_subline: 'SENSORS NOMINAL · REAL-TIME SYNC ACTIVE',
    severity: 'INFO',
    linked_alert_id: null,
    scenario_id: null,
    updated_at: new Date().toISOString(),
  };
}

function mapVehicleRoutingRow(row: any): VehicleRoutingState {
  let allowed: VehicleClass[] = ['CAR', 'LIGHT_TRUCK', 'BUS', 'HEAVY_TRUCK', 'EMERGENCY'];
  let blocked: VehicleClass[] = [];
  try {
    allowed = JSON.parse(row.allowed_classes_json);
    blocked = JSON.parse(row.blocked_classes_json);
  } catch {
    // keep defaults
  }
  return {
    bridge_id: row.bridge_id,
    mode: row.mode as VehicleRoutingMode,
    reason: row.reason,
    trigger_source: row.trigger_source,
    maintenance_mode: Boolean(row.maintenance_mode),
    speed_limit_kmh: Number(row.speed_limit_kmh) || 60,
    allowed_classes: allowed,
    blocked_classes: blocked,
    gantry_headline: row.gantry_headline,
    gantry_subline: row.gantry_subline,
    severity: row.severity,
    linked_alert_id: row.linked_alert_id || null,
    scenario_id: row.scenario_id || null,
    updated_at: row.updated_at,
  };
}

export function getVehicleRoutingState(bridgeId: string): VehicleRoutingState {
  const safeBridge = BRIDGE_MODELS.some((b) => b.bridge_id === bridgeId)
    ? bridgeId
    : BRIDGE_MODELS[0].bridge_id;
  const row = db.prepare('SELECT * FROM vehicle_routing_rules WHERE bridge_id = ?').get(safeBridge);
  if (row) return mapVehicleRoutingRow(row);
  const initial = defaultVehicleRoutingState(safeBridge);
  upsertVehicleRoutingState(initial);
  return initial;
}

export function listAllVehicleRoutingStates(): VehicleRoutingState[] {
  return BRIDGE_MODELS.map((b) => getVehicleRoutingState(b.bridge_id));
}

export function upsertVehicleRoutingState(state: VehicleRoutingState): VehicleRoutingState {
  db.prepare(`
    INSERT INTO vehicle_routing_rules (
      bridge_id, mode, reason, trigger_source, maintenance_mode, speed_limit_kmh,
      allowed_classes_json, blocked_classes_json, gantry_headline, gantry_subline,
      severity, linked_alert_id, scenario_id, updated_at
    ) VALUES (?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?)
    ON CONFLICT(bridge_id) DO UPDATE SET
      mode = excluded.mode,
      reason = excluded.reason,
      trigger_source = excluded.trigger_source,
      maintenance_mode = excluded.maintenance_mode,
      speed_limit_kmh = excluded.speed_limit_kmh,
      allowed_classes_json = excluded.allowed_classes_json,
      blocked_classes_json = excluded.blocked_classes_json,
      gantry_headline = excluded.gantry_headline,
      gantry_subline = excluded.gantry_subline,
      severity = excluded.severity,
      linked_alert_id = excluded.linked_alert_id,
      scenario_id = excluded.scenario_id,
      updated_at = excluded.updated_at
  `).run(
    state.bridge_id,
    state.mode,
    state.reason,
    state.trigger_source,
    state.maintenance_mode ? 1 : 0,
    state.speed_limit_kmh,
    JSON.stringify(state.allowed_classes),
    JSON.stringify(state.blocked_classes),
    state.gantry_headline,
    state.gantry_subline,
    state.severity,
    state.linked_alert_id,
    state.scenario_id || null,
    state.updated_at
  );
  return state;
}

export function getDatabaseOrganizationSummary() {
  const countTable = (table: string) => {
    const r = db.prepare(`SELECT COUNT(*) as cnt FROM ${table}`).get() as { cnt: number };
    return Number(r?.cnt) || 0;
  };
  return {
    telemetry_rows: countTable('telemetry_readings'),
    alerts_rows: countTable('alerts'),
    acknowledgments_rows: countTable('acknowledgments'),
    notifications_rows: countTable('notification_logs'),
    reports_rows: countTable('compliance_reports'),
    users_rows: countTable('users'),
    signin_events_rows: countTable('signin_events'),
    routing_rules_rows: countTable('vehicle_routing_rules'),
  };
}

export function organizeAndCompactDatabase(): { trimmedTelemetry: number; dbSummary: ReturnType<typeof getDatabaseOrganizationSummary> } {
  // Retain latest 3,000 telemetry rows while preserving all hardware records or recent 2,000 simulation rows
  const countRow = db.prepare(`SELECT COUNT(*) as cnt FROM telemetry_readings WHERE source_mode != 'HARDWARE_MQTT'`).get() as { cnt: number };
  let trimmed = 0;
  if ((countRow?.cnt || 0) > 2000) {
    const del = db.prepare(`
      DELETE FROM telemetry_readings
      WHERE source_mode != 'HARDWARE_MQTT'
        AND id NOT IN (
          SELECT id FROM telemetry_readings
          WHERE source_mode != 'HARDWARE_MQTT'
          ORDER BY id DESC
          LIMIT 2000
        )
    `).run();
    trimmed = del.changes;
  }
  db.pragma('wal_checkpoint(TRUNCATE)');
  db.exec('ANALYZE;');
  return { trimmedTelemetry: trimmed, dbSummary: getDatabaseOrganizationSummary() };
}

