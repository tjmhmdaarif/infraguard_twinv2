import fs from 'fs';
import path from 'path';
import { BRIDGE_MODELS } from './config.ts';
import {
  DB_PATH,
  getAlertKpis,
  getDatabaseOrganizationSummary,
  getLatestReadingsBySensor,
  getRoutingSettings,
  getTelemetryHistory,
  getVehicleRoutingState,
  listAcknowledgments,
  listAllVehicleRoutingStates,
  listAlerts,
  listComplianceReports,
  listNotificationLogs,
} from './db.ts';
import type { SyncManifest, SyncRootFileInfo, TelemetryReading } from '../src/types/infraguard.ts';

const IS_VERCEL = ['1', 'true', 'yes'].includes((process.env.VERCEL || '').trim().toLowerCase());
const RENDER_DISK_PATH = process.env.RENDER_DISK_PATH?.trim();
export const SYNC_ROOT_NAME = 'infraguard_data';
export const SYNC_ROOT_DIR = IS_VERCEL
  ? path.join('/tmp', SYNC_ROOT_NAME)
  : RENDER_DISK_PATH
  ? path.join(path.resolve(RENDER_DISK_PATH), SYNC_ROOT_NAME)
  : path.join(process.cwd(), SYNC_ROOT_NAME);

function ensureDir(dirPath: string) {
  if (!fs.existsSync(dirPath)) {
    fs.mkdirSync(dirPath, { recursive: true });
  }
}

function writeJsonAtomic(filePath: string, data: unknown) {
  ensureDir(path.dirname(filePath));
  const tmpPath = `${filePath}.tmp`;
  fs.writeFileSync(tmpPath, JSON.stringify(data, null, 2), 'utf8');
  fs.renameSync(tmpPath, filePath);
}

function walkFiles(dir: string, rootDir: string, out: SyncRootFileInfo[]) {
  if (!fs.existsSync(dir)) return;
  const entries = fs.readdirSync(dir, { withFileTypes: true }).sort((a, b) => a.name.localeCompare(b.name));
  for (const entry of entries) {
    if (entry.name.endsWith('.tmp')) continue;
    const full = path.join(dir, entry.name);
    if (entry.isDirectory()) {
      walkFiles(full, rootDir, out);
    } else if (entry.isFile()) {
      const stat = fs.statSync(full);
      const rel = path.relative(rootDir, full).split(path.sep).join('/');
      let category: SyncRootFileInfo['category'] = 'database';
      if (rel.startsWith('bridges/')) category = 'bridges';
      else if (rel.startsWith('alerts/')) category = 'alerts';
      else if (rel.startsWith('reports/')) category = 'reports';
      else if (rel.startsWith('network/')) category = 'network';
      out.push({
        relative_path: rel,
        size_bytes: stat.size,
        updated_at: stat.mtime.toISOString(),
        category,
      });
    }
  }
}

export function getSyncManifest(): SyncManifest {
  ensureDir(SYNC_ROOT_DIR);
  const files: SyncRootFileInfo[] = [];
  walkFiles(SYNC_ROOT_DIR, SYNC_ROOT_DIR, files);
  const dbSummary = getDatabaseOrganizationSummary();
  const totalBytes = files.reduce((acc, f) => acc + f.size_bytes, 0);
  return {
    root_folder: SYNC_ROOT_NAME,
    root_path: SYNC_ROOT_DIR,
    last_synced_at: new Date().toISOString(),
    total_files: files.length,
    total_bytes: totalBytes,
    db_summary: dbSummary,
    files,
  };
}

export function appendTelemetryHistorySync(bridgeId: string, readings: TelemetryReading[]) {
  if (!readings || readings.length === 0) return;
  const safeBridge = BRIDGE_MODELS.some((b) => b.bridge_id === bridgeId)
    ? bridgeId
    : BRIDGE_MODELS[0].bridge_id;
  const bridgeDir = path.join(SYNC_ROOT_DIR, 'bridges', safeBridge);
  ensureDir(bridgeDir);
  const ndjsonPath = path.join(bridgeDir, 'sensor_history.ndjson');
  const lines = readings.map((r) =>
    JSON.stringify({
      id: r.id,
      timestamp: r.timestamp,
      source_mode: r.source_mode,
      bridge_id: r.bridge_id,
      zone_id: r.zone_id,
      sensor_id: r.sensor_id,
      metric_name: r.metric_name,
      raw_value: r.raw_value,
      calibrated_value: r.calibrated_value,
      unit: r.unit,
      health_score: r.health_score,
      status: r.status,
    })
  );
  fs.appendFileSync(ndjsonPath, `${lines.join('\n')}\n`, 'utf8');

  // Keep sensor_history.ndjson organized and bounded (~400 latest lines)
  try {
    const raw = fs.readFileSync(ndjsonPath, 'utf8');
    const allLines = raw.trim().split('\n');
    if (allLines.length > 450) {
      const trimmed = `${allLines.slice(-300).join('\n')}\n`;
      fs.writeFileSync(ndjsonPath, trimmed, 'utf8');
    }
  } catch {
    // non-fatal
  }
}

export function saveReportToSyncRoot(filename: string, content: string): string {
  const safeName = path.basename(filename).replace(/[^a-zA-Z0-9._-]/g, '_');
  const reportDir = path.join(SYNC_ROOT_DIR, 'reports');
  ensureDir(reportDir);
  const fullPath = path.join(reportDir, safeName);
  fs.writeFileSync(fullPath, content, 'utf8');
  return path.relative(SYNC_ROOT_DIR, fullPath).split(path.sep).join('/');
}

export function syncAllWorkspaceData(focusBridgeId?: string): SyncManifest {
  ensureDir(SYNC_ROOT_DIR);
  ensureDir(path.join(SYNC_ROOT_DIR, 'database'));
  ensureDir(path.join(SYNC_ROOT_DIR, 'alerts'));
  ensureDir(path.join(SYNC_ROOT_DIR, 'reports'));

  const nowIso = new Date().toISOString();
  const dbSummary = getDatabaseOrganizationSummary();
  const kpis = getAlertKpis('ALL');
  const settings = getRoutingSettings();
  const allAlerts = listAlerts({ source_mode: 'ALL' });
  const activeIncidents = allAlerts.filter((a) => a.status !== 'ACKNOWLEDGED');
  const acknowledgments = listAcknowledgments(120);
  const notificationLogs = listNotificationLogs(120);
  const routingStates = listAllVehicleRoutingStates();
  const complianceReports = listComplianceReports(30);

  writeJsonAtomic(path.join(SYNC_ROOT_DIR, 'database', 'organized_summary.json'), {
    synced_at: nowIso,
    sqlite_file: process.env.RENDER_DISK_PATH?.trim() ? DB_PATH : 'data/infraguard.db',
    table_counts: dbSummary,
    kpis,
    settings_summary: {
      dry_run: settings.dry_run,
      gmail_recipients: settings.gmail_recipients,
      escalation_gmail: settings.escalation_gmail,
      sla_critical_minutes: settings.sla_critical_minutes,
      sla_warning_minutes: settings.sla_warning_minutes,
      mqtt_topic: settings.mqtt_topic,
    },
    compliance_reports_index: complianceReports.map((r) => ({
      report_id: r.report_id,
      generated_at: r.generated_at,
      source_mode: r.source_mode,
      format: r.format,
      certified: r.certified,
    })),
  });

  writeJsonAtomic(path.join(SYNC_ROOT_DIR, 'alerts', 'active_incidents.json'), {
    synced_at: nowIso,
    total_active: activeIncidents.length,
    critical_active: activeIncidents.filter((a) => a.severity === 'CRITICAL').length,
    escalated_active: activeIncidents.filter((a) => a.status === 'ESCALATED').length,
    incidents: activeIncidents.slice(0, 60),
    recent_resolved: allAlerts.filter((a) => a.status === 'ACKNOWLEDGED').slice(0, 20),
  });

  writeJsonAtomic(path.join(SYNC_ROOT_DIR, 'alerts', 'acknowledgment_ledger.json'), {
    synced_at: nowIso,
    count: acknowledgments.length,
    acknowledgments,
  });

  writeJsonAtomic(path.join(SYNC_ROOT_DIR, 'alerts', 'notification_deliveries.json'), {
    synced_at: nowIso,
    count: notificationLogs.length,
    deliveries: notificationLogs,
  });

  const bridgesToSync = focusBridgeId
    ? BRIDGE_MODELS.filter((b) => b.bridge_id === focusBridgeId)
    : BRIDGE_MODELS;

  for (const bridge of bridgesToSync) {
    const bDir = path.join(SYNC_ROOT_DIR, 'bridges', bridge.bridge_id);
    ensureDir(bDir);
    const latest = getLatestReadingsBySensor('ALL', bridge.bridge_id);
    const routing = getVehicleRoutingState(bridge.bridge_id);
    writeJsonAtomic(path.join(bDir, 'live_telemetry.json'), {
      synced_at: nowIso,
      bridge_id: bridge.bridge_id,
      bridge_name: bridge.name,
      readings: latest,
    });
    writeJsonAtomic(path.join(bDir, 'vehicle_routing_state.json'), routing);

    const ndjsonPath = path.join(bDir, 'sensor_history.ndjson');
    if (!fs.existsSync(ndjsonPath)) {
      const history = getTelemetryHistory(60, 'ALL', undefined, bridge.bridge_id);
      const seedLines = history
        .slice()
        .reverse()
        .map((r) => JSON.stringify(r))
        .join('\n');
      fs.writeFileSync(ndjsonPath, seedLines ? `${seedLines}\n` : '', 'utf8');
    }
  }

  // Ensure all bridges have routing files on initial bootstrap
  if (focusBridgeId) {
    for (const r of routingStates) {
      const bDir = path.join(SYNC_ROOT_DIR, 'bridges', r.bridge_id);
      const routingFile = path.join(bDir, 'vehicle_routing_state.json');
      if (!fs.existsSync(routingFile)) {
        writeJsonAtomic(routingFile, r);
      }
    }
  }

  const manifest = getSyncManifest();
  writeJsonAtomic(path.join(SYNC_ROOT_DIR, 'sync_manifest.json'), manifest);
  return getSyncManifest();
}

export function readSyncedFile(relativePath: string): { ok: true; relative_path: string; content: string; size_bytes: number } | { ok: false; status: number; error: string } {
  const trimmed = String(relativePath || '').trim();
  if (!trimmed || trimmed.includes('\0')) {
    return { ok: false, status: 400, error: 'Valid file path is required.' };
  }

  const resolvedRoot = path.resolve(SYNC_ROOT_DIR);
  const resolvedTarget = path.resolve(resolvedRoot, trimmed);
  if (
    resolvedTarget === resolvedRoot ||
    !resolvedTarget.startsWith(resolvedRoot + path.sep)
  ) {
    return { ok: false, status: 403, error: 'Access denied: path escapes infraguard_data sync root.' };
  }

  if (!fs.existsSync(resolvedTarget) || !fs.statSync(resolvedTarget).isFile()) {
    return { ok: false, status: 404, error: 'Synced file not found.' };
  }

  const stat = fs.statSync(resolvedTarget);
  const maxBytes = 512 * 1024;
  const raw = fs.readFileSync(resolvedTarget, 'utf8');
  const content = stat.size > maxBytes ? raw.slice(-maxBytes) : raw;
  return {
    ok: true,
    relative_path: path.relative(resolvedRoot, resolvedTarget).split(path.sep).join('/'),
    content,
    size_bytes: stat.size,
  };
}
