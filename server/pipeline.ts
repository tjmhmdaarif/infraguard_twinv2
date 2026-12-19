import { GoogleGenAI } from '@google/genai';
import crypto from 'crypto';
import type {
  AlertRecord,
  ComplianceReportRecord,
  NotificationLogRecord,
  PipelineStageTrace,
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
import { DEFAULT_GMAIL_RECIPIENT } from './defaults.ts';
import {
  BRIDGE_MODELS,
  getDeterministicPlaybook,
  SENSOR_REGISTRY,
  } from './config.ts';
  import { isSharedMailerConfigured, sendSharedMailerMessage } from './mailer.ts';
import {
  acknowledgeAlertInDb,
  findActiveDedupeAlert,
  getAlertById,
  getAlertKpis,
  getLatestReadingsBySensor,
  getRoutingSettings,
  getTelemetryHistory,
  getVehicleRoutingState,
  incrementAlertOccurrence,
  insertAlert,
  insertComplianceReport,
  insertNotificationLog,
  insertTelemetryReading,
  listAlerts,
  listAlertsDueForEscalation,
  listNotificationLogs,
  listQueuedNotifications,
  markAlertEscalated,
  updateNotificationLogStatus,
  upsertVehicleRoutingState,
} from './db.ts';
import {
  appendTelemetryHistorySync,
  saveReportToSyncRoot,
  syncAllWorkspaceData,
} from './syncRoot.ts';
import { applyScenarioToMesh, emitMeshPacketsFromReadings } from './meshNetwork.ts';

const ACK_SECRET = process.env.ACK_SIGNING_SECRET || crypto.randomBytes(32).toString('hex');

function escapeHtml(value: unknown): string {
  return String(value ?? '')
    .replace(/&/g, '&amp;')
    .replace(/</g, '&lt;')
    .replace(/>/g, '&gt;')
    .replace(/"/g, '&quot;')
    .replace(/'/g, '&#39;');
}

export function sanitizeHeaderValue(value: string): string {
  return value.replace(/[\r\n]+/g, ' ').trim();
}

export function isValidEmailAddress(email: string): boolean {
  const cleaned = sanitizeHeaderValue(email);
  return cleaned.length > 3 && cleaned.length <= 120 && /^[^\s@<>()[\]\\,;:"']+@[^\s@<>()[\]\\,;:"']+\.[^\s@]{2,}$/.test(cleaned);
}

/**
 * Deterministic handler assignment for CRITICAL alarms and escalations.
 * FNV-1a keeps the same alert on the same mailbox across restarts, so the
 * handler who owns the alert also owns its escalation and ack link.
 */
export function selectAssignedRecipient(alertId: string, recipients: string[]): string | null {
  const list = recipients.map((r) => r.trim()).filter(Boolean);
  if (list.length === 0) return null;
  if (list.length === 1) return list[0];

  let hash = 2166136261 >>> 0;
  for (let i = 0; i < alertId.length; i++) {
    hash ^= alertId.charCodeAt(i);
    hash = Math.imul(hash, 16777619) >>> 0;
  }
  return list[hash % list.length];
}

export function withAssignedHandler(alert: AlertRecord, recipients?: string[]): AlertRecord {
  const list = recipients ?? getRoutingSettings().gmail_recipients;
  const assigned = selectAssignedRecipient(alert.alert_id, list);
  return assigned ? { ...alert, assigned_handler: assigned } : alert;
}

const RETRY_BACKOFF_MS = [30_000, 120_000, 600_000, 1_800_000];

export function getRetryBackoffMs(attempts: number): number {
  const idx = Math.max(0, Math.min(RETRY_BACKOFF_MS.length - 1, Math.floor(attempts) - 1));
  return RETRY_BACKOFF_MS[idx];
}

export function isQueuedRetryReady(
  lastAttemptAt: string,
  attempts: number,
  nowMs = Date.now()
): boolean {
  const lastMs = Date.parse(lastAttemptAt);
  if (!Number.isFinite(lastMs)) return true;
  return nowMs - lastMs >= getRetryBackoffMs(attempts);
}

const sseClients = new Set<(event: string, data: unknown) => void>();

export function registerSseClient(listener: (event: string, data: unknown) => void) {
  sseClients.add(listener);
  return () => sseClients.delete(listener);
}

export function getSseClientCount(): number {
  return sseClients.size;
}

export function broadcastSse(event: string, data: unknown) {
  for (const client of sseClients) {
    try {
      client(event, data);
    } catch {
      // ignore disconnected stream
    }
  }
}

export function isValidOutboundWebhookUrl(rawUrl: string): boolean {
  try {
    const parsed = new URL(rawUrl);
    if (parsed.protocol !== 'https:' && parsed.protocol !== 'http:') return false;
    const host = parsed.hostname.toLowerCase().replace(/^\[|\]$/g, '');
    if (
      host === 'localhost' ||
      host === '127.0.0.1' ||
      host === '::1' ||
      host === '0.0.0.0' ||
      host.startsWith('169.254.') ||
      host.startsWith('10.') ||
      host.startsWith('192.168.') ||
      (host.includes(':') && (host.startsWith('fe80:') || host.startsWith('fc') || host.startsWith('fd'))) ||
      host.startsWith('::ffff:127.') ||
      host.startsWith('::ffff:10.') ||
      host.startsWith('::ffff:169.254.') ||
      host.startsWith('::ffff:192.168.') ||
      /^172\.(1[6-9]|2\d|3[0-1])\./.test(host)
    ) {
      return false;
    }
    return true;
  } catch {
    return false;
  }
}

export function signAckToken(alertId: string): string {
  const payload = Buffer.from(
    JSON.stringify({
      alert_id: alertId,
      exp: Date.now() + 7 * 24 * 60 * 60 * 1000,
    })
  ).toString('base64url');
  const sig = crypto.createHmac('sha256', ACK_SECRET).update(payload).digest('base64url');
  return `${payload}.${sig}`;
}

export function verifyAckToken(token: string): { valid: boolean; alert_id?: string; error?: string } {
  const parts = token.split('.');
  if (parts.length !== 2) return { valid: false, error: 'Malformed acknowledgment token' };
  const [payloadB64, sigB64] = parts;
  const expectedSig = crypto.createHmac('sha256', ACK_SECRET).update(payloadB64).digest('base64url');
  const a = Buffer.from(sigB64);
  const b = Buffer.from(expectedSig);
  if (a.length !== b.length || !crypto.timingSafeEqual(a, b)) {
    return { valid: false, error: 'Invalid acknowledgment signature' };
  }
  try {
    const parsed = JSON.parse(Buffer.from(payloadB64, 'base64url').toString('utf-8'));
    if (!parsed.alert_id || typeof parsed.exp !== 'number' || Date.now() > parsed.exp) {
      return { valid: false, error: 'Acknowledgment link expired' };
    }
    return { valid: true, alert_id: String(parsed.alert_id) };
  } catch {
    return { valid: false, error: 'Corrupt acknowledgment payload' };
  }
}

export function isAllowedPublicOrigin(rawOrigin: string): boolean {
  try {
    const parsed = new URL(rawOrigin);
    if (parsed.protocol !== 'https:' && parsed.protocol !== 'http:') return false;
    if (parsed.username || parsed.password) return false;
    const hostname = parsed.hostname.toLowerCase();
    if (
      hostname === 'localhost' ||
      hostname === '127.0.0.1' ||
      hostname === '0.0.0.0' ||
      hostname.endsWith('.run.app') ||
      hostname.endsWith('.aistudio.google.com') ||
      hostname.endsWith('.vercel.app') ||
      hostname.endsWith('.onrender.com')
    ) {
      return true;
    }
    const envApp = process.env.APP_URL;
    if (envApp && envApp !== 'MY_APP_URL') {
      try {
        if (new URL(envApp).hostname.toLowerCase() === hostname) return true;
      } catch {
        // ignore invalid APP_URL
      }
    }
    if (process.env.RENDER_EXTERNAL_URL) {
      try {
        if (new URL(process.env.RENDER_EXTERNAL_URL).hostname.toLowerCase() === hostname) return true;
      } catch {
        // ignore invalid RENDER_EXTERNAL_URL
      }
    }
    if (process.env.VERCEL_URL && process.env.VERCEL_URL.toLowerCase() === hostname) {
      return true;
    }
    return false;
  } catch {
    return false;
  }
}

function getAppBaseUrl(reqOrigin?: string): string {
  if (reqOrigin && isAllowedPublicOrigin(reqOrigin)) {
    return new URL(reqOrigin).origin;
  }
  if (process.env.APP_URL && process.env.APP_URL !== 'MY_APP_URL' && /^https?:\/\//.test(process.env.APP_URL)) {
    return process.env.APP_URL.replace(/\/$/, '');
  }
  if (process.env.RENDER_EXTERNAL_URL && /^https?:\/\//.test(process.env.RENDER_EXTERNAL_URL)) {
    return process.env.RENDER_EXTERNAL_URL.replace(/\/$/, '');
  }
  if (process.env.VERCEL_URL) {
    return `https://${process.env.VERCEL_URL.replace(/^https?:\/\//, '')}`;
  }
  return 'http://localhost:3000';
}

export function buildAckUrl(alertId: string, reqOrigin?: string): string {
  const token = signAckToken(alertId);
  return `${getAppBaseUrl(reqOrigin)}/api/ack/one-click?token=${encodeURIComponent(token)}`;
}

export function parseEsp32Line(rawPayload: string): Record<string, number | string> {
  const out: Record<string, number | string> = {};
  const cleaned = rawPayload.replace(/[\r\n]+/g, ',').trim();
  const pairs = cleaned.split(',');
  for (const pair of pairs) {
    const idx = pair.indexOf(':');
    if (idx === -1) continue;
    const key = pair.slice(0, idx).trim().toUpperCase();
    const valStr = pair.slice(idx + 1).trim();
    const num = Number(valStr);
    if (!Number.isNaN(num) && valStr !== '') {
      out[key] = num;
    } else if (valStr) {
      out[key] = valStr;
    }
  }
  return out;
}

export function calibrateSensorValue(
  sensorId: string,
  rawValue: number,
  settings: RoutingSettings
): { calibrated: number; status: 'NORMAL' | 'WARNING' | 'CRITICAL' | 'STALE'; healthScore: number; anomalyCause?: string } {
  const def = SENSOR_REGISTRY.find((s) => s.sensor_id === sensorId);
  if (!def) {
    return { calibrated: rawValue, status: 'NORMAL', healthScore: 100 };
  }

  if (!Number.isFinite(rawValue)) {
    return {
      calibrated: 0,
      status: 'STALE',
      healthScore: 45,
      anomalyCause: `Raw ADC / Telemetry NaN Dropout on ${def.label}`,
    };
  }

  if (sensorId === 'SEN-03') {
    if (rawValue < 0 || rawValue > 1023) {
      return {
        calibrated: rawValue,
        status: 'STALE',
        healthScore: 48,
        anomalyCause: `Raw RAIN ADC Out-of-Range Anomaly (${rawValue} ADC)`,
      };
    }
    const pctWet = settings.rain_adc_inverted
      ? Number((((1023 - rawValue) / 1023) * 100).toFixed(1))
      : Number(((rawValue / 1023) * 100).toFixed(1));
    if (pctWet >= def.crit_threshold) {
      return { calibrated: pctWet, status: 'CRITICAL', healthScore: Math.max(35, Math.round(100 - pctWet * 0.65)) };
    }
    if (pctWet >= def.warn_threshold) {
      return { calibrated: pctWet, status: 'WARNING', healthScore: Math.max(60, Math.round(100 - pctWet * 0.45)) };
    }
    return { calibrated: pctWet, status: 'NORMAL', healthScore: Math.min(100, Math.round(100 - pctWet * 0.2)) };
  }

  const absMetric = ['SEN-04', 'SEN-05', 'SEN-06', 'SEN-09'].includes(sensorId)
    ? Math.abs(rawValue)
    : rawValue;

  if (absMetric >= def.crit_threshold) {
    const excessRatio = (absMetric - def.crit_threshold) / Math.max(1, def.crit_threshold);
    return {
      calibrated: Number(rawValue.toFixed(2)),
      status: 'CRITICAL',
      healthScore: Math.max(32, Math.round(64 - excessRatio * 30)),
    };
  }
  if (absMetric >= def.warn_threshold) {
    const warnRatio = (absMetric - def.warn_threshold) / Math.max(1, def.crit_threshold - def.warn_threshold);
    return {
      calibrated: Number(rawValue.toFixed(2)),
      status: 'WARNING',
      healthScore: Math.max(65, Math.round(82 - warnRatio * 15)),
    };
  }
  const normSpan = Math.max(1, def.warn_threshold - def.nominal_min);
  const stress = Math.max(0, (absMetric - def.nominal_min) / normSpan);
  return {
    calibrated: Number(rawValue.toFixed(2)),
    status: 'NORMAL',
    healthScore: Math.min(100, Math.max(85, Math.round(99 - stress * 10))),
  };
}

const GEMINI_MODEL = 'gemini-4-hydrogen';

const geminiHealth: {
  model: string;
  last_status: 'standby' | 'live' | 'error';
  last_error: string | null;
  last_success_at: string | null;
  last_attempt_at: string | null;
} = {
  model: GEMINI_MODEL,
  last_status: 'standby',
  last_error: null,
  last_success_at: null,
  last_attempt_at: null,
};

export function getGeminiHealthStatus() {
  const configured = Boolean(process.env.GEMINI_API_KEY && process.env.GEMINI_API_KEY !== 'MY_GEMINI_API_KEY');
  return {
    configured,
    fallback_active: !configured || geminiHealth.last_status === 'error',
    model: geminiHealth.model,
    last_status: configured ? geminiHealth.last_status : 'standby',
    last_error: configured ? geminiHealth.last_error : 'GEMINI_API_KEY not configured (using deterministic fallback)',
    last_success_at: geminiHealth.last_success_at,
    last_attempt_at: geminiHealth.last_attempt_at,
  };
}

let cachedGeminiClient: { apiKey: string; client: GoogleGenAI } | null = null;

function getGeminiClient(apiKey: string): GoogleGenAI {
  if (!cachedGeminiClient || cachedGeminiClient.apiKey !== apiKey) {
    cachedGeminiClient = {
      apiKey,
      client: new GoogleGenAI({
        apiKey,
        httpOptions: {
          headers: {
            'User-Agent': 'aistudio-build',
          },
        },
      }),
    };
  }
  return cachedGeminiClient.client;
}

async function enrichAlert(
  sensorId: string,
  severity: Severity,
  cause: string,
  valueDisplay: string,
  thresholdDisplay: string,
  zoneId: string,
  useAi: boolean
): Promise<{
  root_cause: string;
  contributing_factors: string[];
  recommended_actions: string[];
  enrichment_source: 'GEMINI' | 'DETERMINISTIC';
}> {
  const fallback = getDeterministicPlaybook(sensorId, severity, cause);
  const apiKey = process.env.GEMINI_API_KEY;
  if (!useAi || !apiKey || apiKey === 'MY_GEMINI_API_KEY') {
    return {
      root_cause: fallback.root_cause,
      contributing_factors: fallback.contributing_factors,
      recommended_actions: fallback.recommended_actions,
      enrichment_source: 'DETERMINISTIC',
    };
  }

  const lastAttemptMs = geminiHealth.last_attempt_at ? Date.parse(geminiHealth.last_attempt_at) : 0;
  if (geminiHealth.last_status === 'error' && Number.isFinite(lastAttemptMs) && Date.now() - lastAttemptMs < 60_000) {
    return {
      root_cause: fallback.root_cause,
      contributing_factors: fallback.contributing_factors,
      recommended_actions: fallback.recommended_actions,
      enrichment_source: 'DETERMINISTIC',
    };
  }

  geminiHealth.last_attempt_at = new Date().toISOString();
  let timeoutId: ReturnType<typeof setTimeout> | null = null;
  try {
    const ai = getGeminiClient(apiKey);
    const timeoutPromise = new Promise<never>((_, reject) => {
      timeoutId = setTimeout(() => reject(new Error('Gemini enrichment timed out after 5s')), 5000);
      if (typeof timeoutId.unref === 'function') timeoutId.unref();
    });
    const interaction = await Promise.race([
      ai.interactions.create({
        model: GEMINI_MODEL,
        store: false,
        system_instruction:
          'You are a senior bridge structural health monitoring engineer. Keep responses concise, technical, and actionable.',
        input: `Analyze this bridge structural telemetry alert:
Sensor: ${sensorId}
Zone: ${zoneId}
Severity: ${severity}
Cause: ${cause}
Reading: ${valueDisplay} (Threshold: ${thresholdDisplay})
Provide concise civil/structural engineering root cause, 3 contributing factors, and 3 actionable technician recommendations.`,
        response_format: {
          type: 'text',
          mime_type: 'application/json',
          schema: {
            type: 'object',
            properties: {
              root_cause: { type: 'string' },
              contributing_factors: {
                type: 'array',
                items: { type: 'string' },
              },
              recommended_actions: {
                type: 'array',
                items: { type: 'string' },
              },
            },
            required: ['root_cause', 'contributing_factors', 'recommended_actions'],
          },
        },
      }),
      timeoutPromise,
    ]);

    const text = (interaction.output_text ?? '').trim();
    if (!text) throw new Error('Empty Gemini response');
    const parsed = JSON.parse(text);
    if (!parsed.root_cause || !Array.isArray(parsed.contributing_factors) || !Array.isArray(parsed.recommended_actions)) {
      throw new Error('Incomplete Gemini JSON schema');
    }
    geminiHealth.last_status = 'live';
    geminiHealth.last_error = null;
    geminiHealth.last_success_at = new Date().toISOString();
    return {
      root_cause: String(parsed.root_cause),
      contributing_factors: parsed.contributing_factors.slice(0, 4).map(String),
      recommended_actions: parsed.recommended_actions.slice(0, 4).map(String),
      enrichment_source: 'GEMINI',
    };
  } catch (err: any) {
    const errMsg = String(err?.message || 'Gemini enrichment request failed').slice(0, 240);
    geminiHealth.last_status = 'error';
    geminiHealth.last_error = errMsg;
    console.warn(`[gemini] Falling back to deterministic engineering playbook: ${errMsg}`);
    return {
      root_cause: fallback.root_cause,
      contributing_factors: fallback.contributing_factors,
      recommended_actions: fallback.recommended_actions,
      enrichment_source: 'DETERMINISTIC',
    };
  } finally {
    if (timeoutId) clearTimeout(timeoutId);
  }
}

export function formatCriticalAlarmCard(
  alert: AlertRecord,
  ackUrl: string,
  assignedRecipient?: string
): {
  subject: string;
  text: string;
  html: string;
} {
  const bridge = BRIDGE_MODELS.find((b) => b.bridge_id === alert.bridge_id);
  const sourceBanner =
    alert.source_mode === 'HARDWARE_MQTT'
      ? 'CERTIFIED LIVE HARDWARE (ESP32 / MQTT)'
      : `ILLUSTRATIVE / NON-CERTIFIED (${alert.source_mode})`;

  const subject = `[${alert.severity} ALARM] ${alert.alert_id} — ${alert.cause} (${alert.zone_id})`;

  const text = [
    `CRITICAL ALARM — INFRAGUARD BRIDGE DIGITAL TWIN`,
    `================================================`,
    `Alert ID      : ${alert.alert_id}`,
        `Assigned handler: ${assignedRecipient || 'Primary'}`,
        `Bridge        : ${bridge?.name || alert.bridge_id} (${alert.bridge_id})`,
    `Zone / Sensor : ${alert.zone_id} / ${alert.sensor_id}`,
    `Severity      : ${alert.severity} (Health: ${alert.health_score}/100)`,
    `Source Mode   : ${sourceBanner}`,
    `Alarm Cause   : ${alert.cause}`,
    `Telemetry     : ${alert.value_display} (Threshold: ${alert.threshold_display})`,
    `Occurrences   : ${alert.occurrence_count}`,
    `Timestamp     : ${alert.created_at}`,
    `SLA Escalate  : ${alert.escalation_due_at}`,
    ``,
    `Root Cause:`,
    `${alert.root_cause}`,
    ``,
    `Recommended Actions:`,
    ...alert.recommended_actions.map((a, i) => `  ${i + 1}. ${a}`),
    ``,
    `ACKNOWLEDGE THIS ALARM (One-Click Signed Action):`,
    `${ackUrl}`,
  ].join('\n');

  const bridgeName = bridge?.name || alert.bridge_id;
  const headerBg = alert.severity === 'CRITICAL' ? '#dc2626' : '#d97706';
  const html = `
<div style="font-family: -apple-system, BlinkMacSystemFont, 'Segoe UI', Roboto, sans-serif; max-width: 640px; margin: 0 auto; border: 1px solid #e2e8f0; border-radius: 10px; overflow: hidden; background: #ffffff; color: #0f172a;">
  <div style="background: ${headerBg}; color: #ffffff; padding: 18px 24px;">
    <div style="font-size: 12px; letter-spacing: 0.08em; text-transform: uppercase; opacity: 0.9;">InfraGuard Bridge Digital Twin · ${escapeHtml(sourceBanner)}</div>
    <h2 style="margin: 6px 0 0; font-size: 20px;">${escapeHtml(alert.severity)} ALARM: ${escapeHtml(alert.cause)}</h2>
  </div>
  <div style="padding: 20px 24px;">
    <table style="width: 100%; border-collapse: collapse; font-size: 14px; margin-bottom: 16px;">
      <tr><td style="padding: 6px 0; color: #64748b; width: 140px;">Alert ID</td><td style="padding: 6px 0; font-weight: 600;">${escapeHtml(alert.alert_id)}</td></tr>
      <tr><td style="padding: 6px 0; color: #64748b;">Assigned handler</td><td style="padding: 6px 0;">${assignedRecipient ? escapeHtml(assignedRecipient) : 'Primary'}</td></tr>
      <tr><td style="padding: 6px 0; color: #64748b;">Bridge / Zone</td><td style="padding: 6px 0;">${escapeHtml(bridgeName)} · ${escapeHtml(alert.zone_id)} (${escapeHtml(alert.sensor_id)})</td></tr>
      <tr><td style="padding: 6px 0; color: #64748b;">Measured vs Limit</td><td style="padding: 6px 0; font-weight: 600; color: #dc2626;">${escapeHtml(alert.value_display)} (Limit ${escapeHtml(alert.threshold_display)})</td></tr>
      <tr><td style="padding: 6px 0; color: #64748b;">Health Score</td><td style="padding: 6px 0;">${escapeHtml(alert.health_score)}/100 · Occurrences: ${escapeHtml(alert.occurrence_count)}</td></tr>
      <tr><td style="padding: 6px 0; color: #64748b;">Timestamp</td><td style="padding: 6px 0;">${escapeHtml(alert.created_at)}</td></tr>
    </table>
    <div style="background: #f8fafc; border: 1px solid #e2e8f0; border-radius: 8px; padding: 14px; margin-bottom: 16px;">
      <div style="font-size: 12px; font-weight: 700; text-transform: uppercase; color: #475569; margin-bottom: 6px;">Root Cause Analysis (${escapeHtml(alert.enrichment_source)})</div>
      <div style="font-size: 14px; line-height: 1.5; margin-bottom: 10px;">${escapeHtml(alert.root_cause)}</div>
      <div style="font-size: 12px; font-weight: 700; text-transform: uppercase; color: #475569; margin-bottom: 6px;">Recommended Actions</div>
      <ul style="margin: 0; padding-left: 18px; font-size: 13px; line-height: 1.5;">
        ${alert.recommended_actions.map((a) => `<li>${escapeHtml(a)}</li>`).join('')}
      </ul>
    </div>
    <div style="text-align: center; margin-top: 20px;">
      <a href="${escapeHtml(ackUrl)}" style="display: inline-block; background: #dc2626; color: #ffffff; text-decoration: none; font-weight: 700; font-size: 14px; padding: 14px 28px; border-radius: 8px;">ACKNOWLEDGE THIS ALARM</a>
      <div style="font-size: 11px; color: #64748b; margin-top: 8px;">Signed one-click action updates the InfraGuard incident ledger and halts SLA escalation.</div>
    </div>
  </div>
</div>`;

  return { subject, text, html };
}

export function formatBatchedDigest(
  alerts: AlertRecord[],
  sourceFilter: SourceMode | 'ALL',
  reqOrigin?: string
): { digestId: string; subject: string; text: string; html: string } {
  const digestId = `DIG-${Date.now()}`;
  const isHardwareOnly = sourceFilter === 'HARDWARE_MQTT' || (alerts.length > 0 && alerts.every((a) => a.source_mode === 'HARDWARE_MQTT'));
  const certTag = isHardwareOnly ? 'CERTIFIED HARDWARE' : 'ILLUSTRATIVE / MIXED STREAM';
  const subject = `[InfraGuard Digest] Found ${alerts.length} Bridge Alert Findings (${certTag})`;

  const entries = alerts.map((a) => {
    const ackUrl = buildAckUrl(a.alert_id, reqOrigin);
    return [
      `Source/Zone: ${a.bridge_id} · ${a.zone_id} (${a.sensor_id}) [${a.source_mode}]`,
      `Impact/Use Cases: ${a.cause} — Measured ${a.value_display} vs ${a.threshold_display} (Health ${a.health_score}/100, Occurrences: ${a.occurrence_count})`,
      `Action/Applications: ${a.recommended_actions[0] || 'Inspect affected bridge zone and log verification.'}`,
      `Reference/Link: ${ackUrl}`,
      `Verdict/Status: ${a.severity} · ${a.status}`,
    ].join('\n');
  });

  const text = [
    `Found ${alerts.length} active or recent bridge telemetry findings for compliance review (${certTag}).`,
    ``,
    entries.length > 0 ? entries.join('\n\n---\n\n') : 'No active alerts in the selected compliance window. All 9 bridge sensors are operating within nominal tolerances.',
    ``,
    `---`,
    `Digest ID: ${digestId} | Generated: ${new Date().toISOString()}`,
  ].join('\n');

  const html = `
<div style="font-family: -apple-system, BlinkMacSystemFont, 'Segoe UI', Roboto, sans-serif; max-width: 680px; margin: 0 auto; color: #0f172a; background: #ffffff; border: 1px solid #e2e8f0; border-radius: 10px; padding: 24px;">
  <h2 style="margin: 0 0 6px; font-size: 18px;">Found ${alerts.length} bridge alert findings (${escapeHtml(certTag)})</h2>
  <p style="margin: 0 0 18px; font-size: 13px; color: #64748b;">Digest ID: ${escapeHtml(digestId)} · Generated ${escapeHtml(new Date().toISOString())}</p>
  ${
    alerts.length === 0
      ? '<p style="font-size: 14px;">All 9 monitored bridge sensors are operating within nominal structural tolerances.</p>'
      : alerts
          .map((a) => {
            const ackUrl = buildAckUrl(a.alert_id, reqOrigin);
            return `
    <div style="padding: 14px 0; border-top: 1px solid #cbd5e1;">
      <div><strong>Source/Zone:</strong> ${escapeHtml(a.bridge_id)} · ${escapeHtml(a.zone_id)} (${escapeHtml(a.sensor_id)}) [${escapeHtml(a.source_mode)}]</div>
      <div><strong>Impact/Use Cases:</strong> ${escapeHtml(a.cause)} — ${escapeHtml(a.value_display)} vs ${escapeHtml(a.threshold_display)} (Health ${escapeHtml(a.health_score)}/100)</div>
      <div><strong>Action/Applications:</strong> ${escapeHtml(a.recommended_actions[0] || 'Field verification required')}</div>
      <div><strong>Reference/Link:</strong> <a href="${escapeHtml(ackUrl)}">One-Click Acknowledge (${escapeHtml(a.alert_id)})</a></div>
      <div><strong>Verdict/Status:</strong> ${escapeHtml(a.severity)} · ${escapeHtml(a.status)} (Occurrences: ${escapeHtml(a.occurrence_count)})</div>
    </div>`;
          })
          .join('')
  }
</div>`;

  return { digestId, subject, text, html };
}

async function sendGmailViaApi(
  accessToken: string,
  to: string,
  subject: string,
  htmlBody: string,
  textBody: string
): Promise<{ ok: boolean; error?: string; authError?: boolean }> {
  const safeTo = sanitizeHeaderValue(to);
  if (!safeTo || !/^[^\s@]+@[^\s@]+\.[^\s@]+$/.test(safeTo)) {
    return { ok: false, error: `Invalid recipient email address: ${safeTo || '(empty)'}` };
  }
  const safeSubject = sanitizeHeaderValue(subject);
  const boundary = `infraguard_${Date.now()}`;
  const encodedSubject = `=?UTF-8?B?${Buffer.from(safeSubject, 'utf-8').toString('base64')}?=`;
  const rawEmail = [
    `To: ${safeTo}`,
    `Subject: ${encodedSubject}`,
    `MIME-Version: 1.0`,
    `Content-Type: multipart/alternative; boundary="${boundary}"`,
    ``,
    `--${boundary}`,
    `Content-Type: text/plain; charset="UTF-8"`,
    ``,
    textBody,
    ``,
    `--${boundary}`,
    `Content-Type: text/html; charset="UTF-8"`,
    ``,
    htmlBody,
    ``,
    `--${boundary}--`,
  ].join('\r\n');

  const encoded = Buffer.from(rawEmail)
    .toString('base64')
    .replace(/\+/g, '-')
    .replace(/\//g, '_')
    .replace(/=+$/, '');

  try {
    const res = await fetch('https://gmail.googleapis.com/gmail/v1/users/me/messages/send', {
      method: 'POST',
      headers: {
        Authorization: `Bearer ${accessToken}`,
        'Content-Type': 'application/json',
      },
      body: JSON.stringify({ raw: encoded }),
    });
    if (!res.ok) {
      const errText = await res.text();
      return {
        ok: false,
        authError: res.status === 401 || res.status === 403,
        error: `Gmail API ${res.status}: ${errText.slice(0, 220)}`,
      };
    }
    return { ok: true };
  } catch (err: any) {
      return { ok: false, error: err?.message || 'Gmail network error' };
    }
  }

  interface SendNotificationEmailOptions {
    to: string;
    subject: string;
    html: string;
    text: string;
    gmailAccessToken?: string | null;
  }

  interface SendNotificationEmailResult {
    ok: boolean;
    transport: 'smtp' | 'gmail' | 'none';
    messageId?: string;
    error?: string;
    authError?: boolean;
  }

  async function sendNotificationEmail(
    options: SendNotificationEmailOptions
  ): Promise<SendNotificationEmailResult> {
    if (isSharedMailerConfigured()) {
      const result = await sendSharedMailerMessage({
        to: options.to,
        subject: options.subject,
        html: options.html,
        text: options.text,
      });
      return { ...result, transport: 'smtp' };
    }

    if (options.gmailAccessToken) {
      const result = await sendGmailViaApi(
        options.gmailAccessToken,
        options.to,
        options.subject,
        options.html,
        options.text
      );
      return { ...result, transport: 'gmail' };
    }

    return {
      ok: false,
      transport: 'none',
      error:
        'No shared SMTP mailbox is configured on the server. Add SMTP settings in your deployment environment to send real outbound emails.',
    };
  }

  export async function sendTelegramMessage(
  chatId: string,
  _text: string
): Promise<{ ok: boolean; simulated: boolean; retryable: boolean; error?: string }> {
  void chatId;
  return { ok: true, simulated: true, retryable: false };
}

export async function sendWhatsAppWebhook(
  target: string,
  payload: Record<string, unknown>
): Promise<{ ok: boolean; simulated: boolean; retryable: boolean; error?: string }> {
  void target;
  void payload;
  return { ok: true, simulated: true, retryable: false };
}

export async function dispatchAlertNotifications(
  alert: AlertRecord,
  options?: {
    profileOverride?: ProfileMode;
    forceLive?: boolean;
    recipientOverride?: string;
    gmailAccessToken?: string | null;
    reqOrigin?: string;
  }
): Promise<NotificationLogRecord[]> {
  const settings = getRoutingSettings();
  const isLiveHardware = alert.source_mode === 'HARDWARE_MQTT';
  const profileMode: ProfileMode =
    options?.profileOverride ?? (options?.forceLive || isLiveHardware ? 'LIVE' : 'DUPLICATE_TEST');

  const ackUrl = buildAckUrl(alert.alert_id, options?.reqOrigin);
    const manualRecipient = options?.recipientOverride?.trim();
    const assignedRecipient = manualRecipient || selectAssignedRecipient(alert.alert_id, settings.gmail_recipients);
    const effectiveTargets = assignedRecipient
      ? [assignedRecipient]
      : [settings.duplicate_test_gmail].filter(Boolean);
    const card = formatCriticalAlarmCard(alert, ackUrl, assignedRecipient || undefined);
    const logs: NotificationLogRecord[] = [];
    const nowIso = new Date().toISOString();

  // Routing Rules:
  // 1. LIVE CRITICAL (or explicit forceLive manual dispatch) -> configured Gmail recipients + Telegram + WhatsApp
  // 2. ESCALATION -> escalation_gmail + Telegram + WhatsApp
  // 3. DUPLICATE_TEST (SIMULATION/DEMO auto runs) -> duplicate_test_gmail (isolated)
  if (profileMode === 'LIVE' && (alert.severity === 'CRITICAL' || options?.forceLive)) {
      const sharedMailer = isSharedMailerConfigured();
      const isDryRun = settings.dry_run && !options?.forceLive;
      const canSend = Boolean(options?.gmailAccessToken) || sharedMailer;
        for (const recipient of effectiveTargets) {
          const deliveryId = `DLV-${Date.now()}-${Math.floor(Math.random() * 10000)}`;
        if (isDryRun || !canSend) {
          const log = insertNotificationLog({
            delivery_id: deliveryId,
            alert_id: alert.alert_id,
            digest_id: null,
            profile_mode: profileMode,
            channel: 'EMAIL',
            recipient,
            status: isDryRun ? 'DRY_RUN' : 'QUEUED',
            attempts: 1,
            last_attempt_at: nowIso,
            error_message: isDryRun
              ? null
              : 'No Gmail OAuth token and no shared SMTP sender configured',
            payload_preview: `${card.subject} | Ack: ${ackUrl}`,
            mailer: null,
          });
          logs.push(log);
        } else {
          const result = await sendNotificationEmail({
            to: recipient,
            subject: card.subject,
            html: card.html,
            text: card.text,
            gmailAccessToken: options?.gmailAccessToken,
          });
          const log = insertNotificationLog({
            delivery_id: deliveryId,
            alert_id: alert.alert_id,
            digest_id: null,
            profile_mode: profileMode,
            channel: 'EMAIL',
            recipient,
            status: result.ok ? 'SENT' : 'FAILED',
            attempts: 1,
            last_attempt_at: nowIso,
            error_message: result.ok ? null : result.error || null,
            payload_preview: `${card.subject} | Ack: ${ackUrl}`,
            mailer: result.transport,
          });
          logs.push(log);
        }
      }

    // Telegram simulated/demo-only fan-out
    const tgId = `DLV-${Date.now()}-${Math.floor(Math.random() * 10000)}`;
    const tgTarget = settings.telegram_chat_id.trim() || 'telegram-ops-demo';
    await sendTelegramMessage(tgTarget, card.text);
    logs.push(
      insertNotificationLog({
        delivery_id: tgId,
        alert_id: alert.alert_id,
        digest_id: null,
        profile_mode: profileMode,
        channel: 'TELEGRAM',
        recipient: tgTarget,
        status: 'DRY_RUN',
        attempts: 1,
        last_attempt_at: nowIso,
        error_message: null,
        payload_preview: `[DEMO ONLY · SIMULATED] ${card.text.slice(0, 240)}`,
        mailer: 'dry_run',
      })
    );

    // WhatsApp simulated/demo-only fan-out
    const waId = `DLV-${Date.now()}-${crypto.randomUUID().slice(0, 6)}`;
    const waTarget = settings.whatsapp_target.trim() || 'whatsapp-bridge-demo';
    await sendWhatsAppWebhook(waTarget, {
      alert_id: alert.alert_id,
      severity: alert.severity,
      message: card.text,
      ack_url: ackUrl,
    });
    logs.push(
      insertNotificationLog({
        delivery_id: waId,
        alert_id: alert.alert_id,
        digest_id: null,
        profile_mode: profileMode,
        channel: 'WHATSAPP',
        recipient: waTarget,
        status: 'DRY_RUN',
        attempts: 1,
        last_attempt_at: nowIso,
        error_message: null,
        payload_preview: `[DEMO ONLY · SIMULATED] ${card.text.slice(0, 240)}`,
        mailer: 'dry_run',
      })
    );
  } else if (profileMode === 'ESCALATION') {
    const escId = `DLV-${Date.now()}-${Math.floor(Math.random() * 10000)}`;
    const escSubject = `[CRITICAL ESCALATION] ${card.subject}`;
    const routing = getVehicleRoutingState(alert.bridge_id);
    const routingSummary = `\nBridge Traffic Rule: ${routing.mode} (${routing.reason}) — ${routing.gantry_headline}`;
    const escText = `${card.text}\n${routingSummary}`;
    const escHtml = `${card.html}<div style="max-width:640px;margin:12px auto 0;padding:12px 18px;border-radius:8px;background:#fef2f2;border:1px solid #fecaca;font-family:sans-serif;font-size:13px;color:#991b1b;"><strong>Active Bridge Gantry Rule:</strong> ${escapeHtml(routing.gantry_headline)} — ${escapeHtml(routing.reason)}</div>`;
    const escRecipient =
      options?.recipientOverride?.trim() ||
      assignedRecipient ||
      settings.escalation_gmail ||
      settings.gmail_recipients[0] ||
      '';
    const sharedMailer = isSharedMailerConfigured();
        const isDryRun = settings.dry_run && !options?.forceLive;
        const canSend = Boolean(options?.gmailAccessToken) || sharedMailer;
        if (!isDryRun && canSend && escRecipient) {
          const res = await sendNotificationEmail({
            to: escRecipient,
            subject: escSubject,
            html: escHtml,
            text: escText,
            gmailAccessToken: options?.gmailAccessToken,
          });
          logs.push(
            insertNotificationLog({
              delivery_id: escId,
              alert_id: alert.alert_id,
              digest_id: null,
              profile_mode: 'ESCALATION',
              channel: 'EMAIL',
              recipient: escRecipient,
              status: res.ok ? 'SENT' : 'FAILED',
              attempts: 1,
              last_attempt_at: nowIso,
              error_message: res.error || null,
              payload_preview: `${escSubject} | Rule: ${routing.mode} | Ack: ${ackUrl}`,
              mailer: res.transport,
            })
          );
        } else {
          logs.push(
            insertNotificationLog({
              delivery_id: escId,
              alert_id: alert.alert_id,
              digest_id: null,
              profile_mode: 'ESCALATION',
              channel: 'EMAIL',
              recipient: escRecipient || DEFAULT_GMAIL_RECIPIENT,
              status: isDryRun ? 'DRY_RUN' : 'QUEUED',
              attempts: 1,
              last_attempt_at: nowIso,
              error_message: isDryRun
                ? null
                : 'No Gmail OAuth token and no shared SMTP sender configured',
              payload_preview: `${escSubject} | Rule: ${routing.mode} | Ack: ${ackUrl}`,
              mailer: null,
            })
          );
        }
  } else {
    // DUPLICATE_TEST or non-critical simulation/demo -> isolated test profile
    const testId = `DLV-${Date.now()}-${Math.floor(Math.random() * 10000)}`;
    logs.push(
      insertNotificationLog({
        delivery_id: testId,
        alert_id: alert.alert_id,
        digest_id: null,
        profile_mode: 'DUPLICATE_TEST',
        channel: 'EMAIL',
        recipient: settings.duplicate_test_gmail,
        status: 'DRY_RUN',
        attempts: 1,
        last_attempt_at: nowIso,
        error_message: null,
        payload_preview: `[ISOLATED TEST/DEMO] ${card.subject} | Ack: ${ackUrl}`,
        mailer: 'dry_run',
      })
    );
  }

  broadcastSse('notification_dispatched', { logs });
  return logs;
}

const ALL_VEHICLE_CLASSES: VehicleClass[] = ['CAR', 'LIGHT_TRUCK', 'BUS', 'HEAVY_TRUCK', 'EMERGENCY'];

export function buildVehicleRoutingStateForMode(params: {
  bridgeId: string;
  mode: VehicleRoutingMode;
  reason: string;
  trigger_source: VehicleRoutingState['trigger_source'];
  maintenance_mode: boolean;
  severity: VehicleRoutingState['severity'];
  linked_alert_id?: string | null;
  scenario_id?: string | null;
}): VehicleRoutingState {
  const nowIso = new Date().toISOString();
  if (params.maintenance_mode || params.mode === 'NO_VEHICLES_CLOSED') {
    const isMaint = params.maintenance_mode || params.trigger_source === 'MAINTENANCE_LOCK';
    return {
      bridge_id: params.bridgeId,
      mode: 'NO_VEHICLES_CLOSED',
      reason: params.reason,
      trigger_source: params.trigger_source,
      maintenance_mode: params.maintenance_mode,
      speed_limit_kmh: 0,
      allowed_classes: [],
      blocked_classes: [...ALL_VEHICLE_CLASSES],
      gantry_headline: isMaint ? 'BRIDGE UNDER MAINTENANCE · CLOSED' : 'BRIDGE CLOSED · STRUCTURAL ANOMALY',
      gantry_subline: 'NO VEHICLES ALLOWED · APPROACH BARRIERS LOCKED',
      severity: 'CRITICAL',
      linked_alert_id: params.linked_alert_id ?? null,
      scenario_id: params.scenario_id ?? null,
      updated_at: nowIso,
    };
  }
  if (params.mode === 'EMERGENCY_ONLY') {
    return {
      bridge_id: params.bridgeId,
      mode: 'EMERGENCY_ONLY',
      reason: params.reason,
      trigger_source: params.trigger_source,
      maintenance_mode: false,
      speed_limit_kmh: 25,
      allowed_classes: ['EMERGENCY'],
      blocked_classes: ['CAR', 'LIGHT_TRUCK', 'BUS', 'HEAVY_TRUCK'],
      gantry_headline: 'HEAVY CYCLONE · EMERGENCY VEHICLES ONLY',
      gantry_subline: 'CIVILIAN TRAFFIC DIVERTED · MAX 25 KM/H ESCORT',
      severity: 'CRITICAL',
      linked_alert_id: params.linked_alert_id ?? null,
      scenario_id: params.scenario_id ?? null,
      updated_at: nowIso,
    };
  }
  if (params.mode === 'LIGHT_ONLY') {
    return {
      bridge_id: params.bridgeId,
      mode: 'LIGHT_ONLY',
      reason: params.reason,
      trigger_source: params.trigger_source,
      maintenance_mode: false,
      speed_limit_kmh: 35,
      allowed_classes: ['CAR', 'LIGHT_TRUCK', 'EMERGENCY'],
      blocked_classes: ['BUS', 'HEAVY_TRUCK'],
      gantry_headline: 'HIGH VIBRATION · LIGHT VEHICLES ONLY',
      gantry_subline: 'HEAVY TRUCKS & BUSES DIVERTED · MAX 35 KM/H',
      severity: params.severity === 'INFO' ? 'WARNING' : params.severity,
      linked_alert_id: params.linked_alert_id ?? null,
      scenario_id: params.scenario_id ?? null,
      updated_at: nowIso,
    };
  }
  return {
    bridge_id: params.bridgeId,
    mode: 'ALL_ALLOWED',
    reason: params.reason,
    trigger_source: params.trigger_source,
    maintenance_mode: false,
    speed_limit_kmh: 60,
    allowed_classes: [...ALL_VEHICLE_CLASSES],
    blocked_classes: [],
    gantry_headline: 'ALL LANES OPEN · NORMAL TRAFFIC FLOW',
    gantry_subline: 'SENSORS NOMINAL · REAL-TIME SYNC ACTIVE',
    severity: 'INFO',
    linked_alert_id: null,
    scenario_id: params.scenario_id ?? null,
    updated_at: nowIso,
  };
}

export function evaluateVehicleRoutingRule(params: {
  bridgeId: string;
  readings: TelemetryReading[];
  alerts: AlertRecord[];
  scenarioId?: string;
}): VehicleRoutingState {
  const current = getVehicleRoutingState(params.bridgeId);
  const latestAll = getLatestReadingsBySensor('ALL', params.bridgeId);
  const bySensor = new Map<string, TelemetryReading>();
  for (const r of latestAll) bySensor.set(r.sensor_id, r);
  for (const r of params.readings) bySensor.set(r.sensor_id, r);

  const openBridgeAlerts = listAlerts({ status: 'OPEN', source_mode: 'ALL' }).filter(
    (a) => a.bridge_id === params.bridgeId
  );
  const primaryAlert = params.alerts[0] || openBridgeAlerts[0] || null;

  if (current.maintenance_mode) {
    const maintained = buildVehicleRoutingStateForMode({
      bridgeId: params.bridgeId,
      mode: 'NO_VEHICLES_CLOSED',
      reason: 'Bridge Under Scheduled Maintenance Lockout (Monitor Hold)',
      trigger_source: 'MAINTENANCE_LOCK',
      maintenance_mode: true,
      severity: 'CRITICAL',
      linked_alert_id: primaryAlert?.alert_id ?? current.linked_alert_id,
      scenario_id: params.scenarioId ?? current.scenario_id,
    });
    return upsertVehicleRoutingState(maintained);
  }

  // Respect explicit Monitor manual override unless a brand-new scenario or fresh CRITICAL alarm overrides safety
  const hasNewCritical = params.alerts.some((a) => a.severity === 'CRITICAL');
  if (current.trigger_source === 'MONITOR_OVERRIDE' && !params.scenarioId && !hasNewCritical) {
    return current;
  }

  const getVal = (sid: string) => bySensor.get(sid)?.calibrated_value ?? 0;
  const rainWet = getVal('SEN-03');
  const hum = getVal('SEN-02');
  const ax = Math.abs(getVal('SEN-04'));
  const ay = Math.abs(getVal('SEN-05'));
  const az = Math.abs(getVal('SEN-06'));
  const tension = getVal('SEN-07');
  const disp = getVal('SEN-08');
  const tilt = Math.abs(getVal('SEN-09'));

  const sid = params.scenarioId;

  // Priority 1: Structural Anomaly -> NO_VEHICLES_CLOSED
  if (
    sid === 'excessive-displacement' ||
    sid === 'combined-traffic-structural' ||
    disp >= 52 ||
    tilt >= 1.5
  ) {
    const next = buildVehicleRoutingStateForMode({
      bridgeId: params.bridgeId,
      mode: 'NO_VEHICLES_CLOSED',
      reason: `Structural Anomaly Detected (Disp ${disp.toFixed(1)}mm / Tilt ${tilt.toFixed(2)}°)`,
      trigger_source: 'AUTO_ALARM',
      maintenance_mode: false,
      severity: 'CRITICAL',
      linked_alert_id: primaryAlert?.alert_id ?? null,
      scenario_id: sid ?? null,
    });
    return upsertVehicleRoutingState(next);
  }

  // Priority 2: Heavy Cyclone / Severe Storm -> EMERGENCY_ONLY
  if (
    sid === 'coastal-cyclone' ||
    sid === 'monsoon-runoff' ||
    (rainWet >= 78 && (ay >= 1.6 || hum >= 90))
  ) {
    const next = buildVehicleRoutingStateForMode({
      bridgeId: params.bridgeId,
      mode: 'EMERGENCY_ONLY',
      reason: `Heavy Cyclone & Flood Surge (Rain ${rainWet.toFixed(1)}% / Sway ${ay.toFixed(2)}m/s²)`,
      trigger_source: 'AUTO_ALARM',
      maintenance_mode: false,
      severity: 'CRITICAL',
      linked_alert_id: primaryAlert?.alert_id ?? null,
      scenario_id: sid ?? null,
    });
    return upsertVehicleRoutingState(next);
  }

  // Priority 3: High Vibration / Freight / Localized Strain -> LIGHT_ONLY
  if (
    sid === 'freight-vibration' ||
    sid === 'sudden-vibration-anomaly' ||
    sid === 'localized-strain-increase' ||
    sid === 'heavy-traffic' ||
    az >= 2.1 ||
    ax >= 1.6 ||
    tension >= 4200
  ) {
    const isCriticalVib = az >= 3.2 || ax >= 2.5 || tension >= 4800 || sid === 'freight-vibration' || sid === 'sudden-vibration-anomaly';
    const next = buildVehicleRoutingStateForMode({
      bridgeId: params.bridgeId,
      mode: 'LIGHT_ONLY',
      reason: `High Deck Vibration / Load (AZ ${az.toFixed(2)}m/s² / Tension ${tension.toFixed(0)}kN)`,
      trigger_source: 'AUTO_ALARM',
      maintenance_mode: false,
      severity: isCriticalVib ? 'CRITICAL' : 'WARNING',
      linked_alert_id: primaryAlert?.alert_id ?? null,
      scenario_id: sid ?? null,
    });
    return upsertVehicleRoutingState(next);
  }

  // Nominal / cleared
  const next = buildVehicleRoutingStateForMode({
    bridgeId: params.bridgeId,
    mode: 'ALL_ALLOWED',
    reason: 'Nominal Structural & Environmental Telemetry',
    trigger_source: 'AUTO_ALARM',
    maintenance_mode: false,
    severity: 'INFO',
    linked_alert_id: null,
    scenario_id: sid ?? null,
  });
  return upsertVehicleRoutingState(next);
}

export function applyManualVehicleRule(params: {
  bridgeId: string;
  mode?: VehicleRoutingMode;
  maintenance_mode?: boolean;
  clear_override?: boolean;
  reason?: string;
}): VehicleRoutingState {
  const safeBridge = BRIDGE_MODELS.some((b) => b.bridge_id === params.bridgeId)
    ? params.bridgeId
    : BRIDGE_MODELS[0].bridge_id;

  if (params.clear_override) {
    const cleared = upsertVehicleRoutingState({
      ...getVehicleRoutingState(safeBridge),
      maintenance_mode: false,
      trigger_source: 'AUTO_ALARM',
    });
    const reEvaluated = evaluateVehicleRoutingRule({
      bridgeId: safeBridge,
      readings: [],
      alerts: [],
    });
    const syncManifest = syncAllWorkspaceData(safeBridge);
    broadcastSse('vehicle_routing_updated', { routing: reEvaluated, bridge_id: safeBridge, sync_manifest: syncManifest });
    return reEvaluated || cleared;
  }

  const current = getVehicleRoutingState(safeBridge);
  const nextMaint = typeof params.maintenance_mode === 'boolean' ? params.maintenance_mode : current.maintenance_mode;
  const nextMode: VehicleRoutingMode = nextMaint
    ? 'NO_VEHICLES_CLOSED'
    : params.mode || current.mode;

  const updated = upsertVehicleRoutingState(
    buildVehicleRoutingStateForMode({
      bridgeId: safeBridge,
      mode: nextMode,
      reason:
        params.reason?.trim() ||
        (nextMaint
          ? 'Monitor Activated Maintenance Lockout'
          : `Traffic Monitor Rule Set to ${nextMode.replace(/_/g, ' ')}`),
      trigger_source: nextMaint ? 'MAINTENANCE_LOCK' : 'MONITOR_OVERRIDE',
      maintenance_mode: nextMaint,
      severity: nextMode === 'ALL_ALLOWED' ? 'INFO' : nextMode === 'LIGHT_ONLY' ? 'WARNING' : 'CRITICAL',
      linked_alert_id: current.linked_alert_id,
      scenario_id: current.scenario_id,
    })
  );

  const syncManifest = syncAllWorkspaceData(safeBridge);
  broadcastSse('vehicle_routing_updated', { routing: updated, bridge_id: safeBridge, sync_manifest: syncManifest });
  return updated;
}

export async function escalateAlertNow(params: {
  alertId: string;
  escalatedBy?: string;
  gmailAccessToken?: string | null;
  recipientOverride?: string;
  reqOrigin?: string;
}): Promise<{ alert: AlertRecord; logs: NotificationLogRecord[]; kpis: ReturnType<typeof getAlertKpis> } | null> {
  const existing = getAlertById(params.alertId);
  if (!existing) return null;
  const nowIso = new Date().toISOString();
  markAlertEscalated(existing.alert_id, nowIso);
  const updated = getAlertById(existing.alert_id) || existing;

  const logs = await dispatchAlertNotifications(updated, {
    profileOverride: 'ESCALATION',
    forceLive: Boolean(params.gmailAccessToken),
    recipientOverride: params.recipientOverride,
    gmailAccessToken: params.gmailAccessToken,
    reqOrigin: params.reqOrigin,
  });

  const routing = evaluateVehicleRoutingRule({
    bridgeId: updated.bridge_id,
    readings: [],
    alerts: [updated],
  });
  const syncManifest = syncAllWorkspaceData(updated.bridge_id);
  const kpis = getAlertKpis();
  const enrichedAlert = withAssignedHandler(updated);
  broadcastSse('alert_escalated', {
    alert: enrichedAlert,
    bridge_id: updated.bridge_id,
    logs,
    kpis,
    vehicle_routing: routing,
    sync_manifest: syncManifest,
  });
  return { alert: enrichedAlert, logs, kpis };
}

export async function dispatchBatchedDigest(options: {
  sourceFilter: SourceMode | 'ALL';
  bridgeId?: string | 'ALL';
  gmailAccessToken?: string | null;
  reqOrigin?: string;
  sendLive?: boolean;
}): Promise<{
  digestId: string;
  subject: string;
  text: string;
  html: string;
  logs: NotificationLogRecord[];
}> {
  const settings = getRoutingSettings();
  const alerts = listAlerts({ source_mode: options.sourceFilter, bridge_id: options.bridgeId }).slice(0, 20);
  const digest = formatBatchedDigest(alerts, options.sourceFilter, options.reqOrigin);
  const isLiveHardware = options.sourceFilter === 'HARDWARE_MQTT';
  const profileMode: ProfileMode = isLiveHardware ? 'LIVE' : 'DUPLICATE_TEST';
  const logs: NotificationLogRecord[] = [];
  const nowIso = new Date().toISOString();

  const digestRecipient = selectAssignedRecipient(
      `digest:${digest.digestId}`,
      settings.gmail_recipients
    );
    const targets =
      profileMode === 'LIVE'
        ? digestRecipient
          ? [digestRecipient]
          : [settings.duplicate_test_gmail].filter(Boolean)
        : [settings.duplicate_test_gmail];

  for (const recipient of targets) {
      const deliveryId = `DLV-${Date.now()}-${Math.floor(Math.random() * 10000)}`;
      const shouldSend = Boolean(options.sendLive) && !settings.dry_run;
      const sharedMailer = isSharedMailerConfigured();
      const canSend = Boolean(options.gmailAccessToken) || sharedMailer;
      if (shouldSend && canSend) {
        const res = await sendNotificationEmail({
          to: recipient,
          subject: digest.subject,
          html: digest.html,
          text: digest.text,
          gmailAccessToken: options.gmailAccessToken,
        });
        logs.push(
          insertNotificationLog({
            delivery_id: deliveryId,
            alert_id: null,
            digest_id: digest.digestId,
            profile_mode: profileMode,
            channel: 'EMAIL',
            recipient,
            status: res.ok ? 'SENT' : 'FAILED',
            attempts: 1,
            last_attempt_at: nowIso,
            error_message: res.error || null,
            payload_preview: digest.text.slice(0, 320),
            mailer: res.transport,
          })
        );
      } else {
        logs.push(
          insertNotificationLog({
            delivery_id: deliveryId,
            alert_id: null,
            digest_id: digest.digestId,
            profile_mode: profileMode,
            channel: 'EMAIL',
            recipient,
            status: shouldSend ? 'QUEUED' : 'DRY_RUN',
            attempts: 1,
            last_attempt_at: nowIso,
            error_message: shouldSend
              ? 'No Gmail OAuth token and no shared SMTP sender configured'
              : null,
            payload_preview: digest.text.slice(0, 320),
            mailer: null,
          })
        );
      }
    }

  broadcastSse('notification_dispatched', { logs });
  return { ...digest, logs };
}

export interface IngestInput {
  source_mode?: SourceMode;
  bridge_id?: string;
  scenario_id?: string;
  raw_line?: string;
  readings?: Array<{
    sensor_id?: string;
    esp32_field?: string;
    raw_value: number;
    anomaly_cause?: string;
  }>;
  TEMP?: number;
  HUM?: number;
  RAIN?: number;
  AX?: number;
  AY?: number;
  AZ?: number;
  ALARM?: string;
  useAi?: boolean;
    gmailAccessToken?: string | null;
    reqOrigin?: string;
    skipNotificationDispatch?: boolean;
  }

export async function runIngestionPipeline(input: IngestInput): Promise<{
  readings: TelemetryReading[];
  alerts: AlertRecord[];
  notifications: NotificationLogRecord[];
  stages: PipelineStageTrace[];
  vehicle_routing: VehicleRoutingState;
  sync_manifest: ReturnType<typeof syncAllWorkspaceData>;
}> {
  const settings = getRoutingSettings();
  const sourceMode: SourceMode = input.source_mode || 'HARDWARE_MQTT';
  const requestedBridge = typeof input.bridge_id === 'string' ? input.bridge_id.trim() : '';
  const bridgeId = BRIDGE_MODELS.some((b) => b.bridge_id === requestedBridge)
    ? requestedBridge
    : BRIDGE_MODELS[0].bridge_id;
  const nowIso = new Date().toISOString();
  const stages: PipelineStageTrace[] = [];

  // Stage 1: Ingest & Parse
  const rawFields: Array<{ sensor_id: string; raw_value: number; anomalyCause?: string }> = [];
  if (input.raw_line) {
    const parsed = parseEsp32Line(input.raw_line);
    for (const sensor of SENSOR_REGISTRY) {
      if (sensor.esp32_field && parsed[sensor.esp32_field] !== undefined) {
        const val = Number(parsed[sensor.esp32_field]);
        if (Number.isFinite(val)) {
          rawFields.push({ sensor_id: sensor.sensor_id, raw_value: val });
        }
      }
    }
  }
  const directMap: Record<string, number | undefined> = {
    'SEN-01': input.TEMP,
    'SEN-02': input.HUM,
    'SEN-03': input.RAIN,
    'SEN-04': input.AX,
    'SEN-05': input.AY,
    'SEN-06': input.AZ,
  };
  for (const [sensorId, val] of Object.entries(directMap)) {
    if (typeof val === 'number' && Number.isFinite(val)) {
      rawFields.push({ sensor_id: sensorId, raw_value: val });
    }
  }
  if (Array.isArray(input.readings)) {
    for (const item of input.readings) {
      let sid = item.sensor_id;
      if (!sid && item.esp32_field) {
        sid = SENSOR_REGISTRY.find((s) => s.esp32_field === item.esp32_field?.toUpperCase())?.sensor_id;
      }
      const numericVal = Number(item.raw_value);
      if (sid && Number.isFinite(numericVal) && SENSOR_REGISTRY.some((s) => s.sensor_id === sid)) {
        rawFields.push({
          sensor_id: sid,
          raw_value: numericVal,
          anomalyCause: item.anomaly_cause ? String(item.anomaly_cause).slice(0, 240) : undefined,
        });
      }
    }
  }

  if (rawFields.length === 0) {
    throw new Error('No valid sensor channels found in telemetry payload.');
  }

  stages.push({
    stage: '1. Ingest & Parse',
    status: 'PASSED',
    detail: `Parsed ${rawFields.length} sensor channels from ${sourceMode} payload`,
    timestamp: nowIso,
  });

  // Stage 2 & 3: Calibrate, Persist Telemetry & Threshold Filter
  const savedReadings: TelemetryReading[] = [];
  const breaches: Array<{
    reading: TelemetryReading;
    severity: Severity;
    cause: string;
    thresholdDisplay: string;
  }> = [];

  for (const item of rawFields) {
    const def = SENSOR_REGISTRY.find((s) => s.sensor_id === item.sensor_id);
    if (!def) continue;
    const cal = calibrateSensorValue(def.sensor_id, item.raw_value, settings);
    const saved = insertTelemetryReading({
      timestamp: nowIso,
      source_mode: sourceMode,
      bridge_id: bridgeId,
      zone_id: def.zone_id,
      sensor_id: def.sensor_id,
      metric_name: def.metric_name,
      raw_value: item.raw_value,
      calibrated_value: cal.calibrated,
      unit: def.unit,
      health_score: cal.healthScore,
      status: cal.status,
    });
    savedReadings.push(saved);

    if (cal.status === 'CRITICAL' || cal.status === 'WARNING' || cal.status === 'STALE') {
      const severity: Severity = cal.status === 'CRITICAL' ? 'CRITICAL' : 'WARNING';
      const cause =
        item.anomalyCause ||
        cal.anomalyCause ||
        getDeterministicPlaybook(def.sensor_id, severity).cause;
      const thresholdDisplay =
        cal.status === 'CRITICAL'
          ? `> ${def.crit_threshold} ${def.unit}`
          : cal.status === 'STALE'
          ? `0–1023 ${def.raw_unit}`
          : `> ${def.warn_threshold} ${def.unit}`;
      breaches.push({ reading: saved, severity, cause, thresholdDisplay });
    }
  }

  stages.push({
    stage: '2. Calibrate & Filter',
    status: 'PASSED',
    detail: `Normalized ${savedReadings.length} readings · Detected ${breaches.length} threshold/anomaly events`,
    timestamp: nowIso,
  });

  // Update LoRaWAN mesh failover & emit verified packets immediately before async AI enrichment
  if (input.scenario_id) {
    try {
      applyScenarioToMesh(bridgeId, input.scenario_id);
    } catch {
      // Mesh failover hooks are isolated and must never block telemetry ingestion
    }
  }
  try {
    emitMeshPacketsFromReadings(bridgeId, savedReadings, { broadcast: true, maxPackets: 6 });
  } catch {
    // Non-fatal
  }

  // Stage 4, 5, 6, 7: Dedupe -> Enrich -> Persist -> Deliver
  const producedAlerts: AlertRecord[] = [];
  const producedNotifications: NotificationLogRecord[] = [];

  for (const b of breaches) {
    const dedupeKey = `${sourceMode}:${bridgeId}:${b.reading.sensor_id}`;
    const valueDisplay =
      b.reading.sensor_id === 'SEN-03'
        ? `${b.reading.calibrated_value} % Wet (RAW ${b.reading.raw_value} ADC)`
        : `${b.reading.calibrated_value} ${b.reading.unit}`;

    const existing = findActiveDedupeAlert(dedupeKey, b.severity, settings.dedupe_cooldown_sec);
    if (existing) {
      const updated = incrementAlertOccurrence(existing.alert_id, valueDisplay, b.reading.health_score, nowIso);
      producedAlerts.push(updated);
      stages.push({
        stage: '3. Deduplicate',
        status: 'DEDUPED',
        detail: `Merged into active ${updated.alert_id} (occurrences: ${updated.occurrence_count})`,
        timestamp: nowIso,
      });
      continue;
    }

    const enrichment = await enrichAlert(
      b.reading.sensor_id,
      b.severity,
      b.cause,
      valueDisplay,
      b.thresholdDisplay,
      b.reading.zone_id,
      input.useAi !== false
    );

    stages.push({
      stage: '4. Enrich',
      status: enrichment.enrichment_source === 'GEMINI' ? 'PASSED' : 'FALLBACK',
      detail: `Root cause & actions generated via ${enrichment.enrichment_source}`,
      timestamp: nowIso,
    });

    const slaMinutes =
      b.severity === 'CRITICAL' ? settings.sla_critical_minutes : settings.sla_warning_minutes;
    const escalationDueAt = new Date(Date.now() + slaMinutes * 60_000).toISOString();
    const alertId = `ALT-${Date.now().toString().slice(-5)}-${Math.floor(10 + Math.random() * 89)}`;

    const alertRecord: AlertRecord = insertAlert({
      alert_id: alertId,
      created_at: nowIso,
      updated_at: nowIso,
      source_mode: sourceMode,
      bridge_id: bridgeId,
      zone_id: b.reading.zone_id,
      sensor_id: b.reading.sensor_id,
      severity: b.severity,
      cause: b.cause,
      value_display: valueDisplay,
      threshold_display: b.thresholdDisplay,
      health_score: b.reading.health_score,
      status: 'UNACKNOWLEDGED',
      dedupe_key: dedupeKey,
      occurrence_count: 1,
      root_cause: enrichment.root_cause,
      contributing_factors: enrichment.contributing_factors,
      recommended_actions: enrichment.recommended_actions,
      enrichment_source: enrichment.enrichment_source,
      escalation_due_at: escalationDueAt,
      escalated_at: null,
    });

    producedAlerts.push(alertRecord);

    const logs = input.skipNotificationDispatch
          ? []
          : await dispatchAlertNotifications(alertRecord, {
              gmailAccessToken: input.gmailAccessToken,
              reqOrigin: input.reqOrigin,
            });
        producedNotifications.push(...logs);

    stages.push({
      stage: '5. Persist & Deliver',
      status: producedNotifications.some((l) => l.status === 'SENT')
        ? 'SENT'
        : producedNotifications.some((l) => l.status === 'QUEUED')
        ? 'QUEUED'
        : 'DRY_RUN',
      detail: `Created ${alertRecord.alert_id} · Dispatched ${logs.length} notifications`,
      timestamp: nowIso,
    });
  }

  if (breaches.length === 0) {
    stages.push({
      stage: '3–5. Alert & Delivery',
      status: 'SKIPPED',
      detail: 'All telemetry channels within nominal operating bounds',
      timestamp: nowIso,
    });
  }

  const vehicleRouting = evaluateVehicleRoutingRule({
    bridgeId,
    readings: savedReadings,
    alerts: producedAlerts,
    scenarioId: input.scenario_id,
  });

  appendTelemetryHistorySync(bridgeId, savedReadings);
  const syncManifest = syncAllWorkspaceData(bridgeId);

  const alertsWithHandlers = producedAlerts.map((a) => withAssignedHandler(a, settings.gmail_recipients));

  broadcastSse('telemetry_update', {
    source_mode: sourceMode,
    bridge_id: bridgeId,
    readings: savedReadings,
    alerts: alertsWithHandlers,
    kpis: getAlertKpis(),
    vehicle_routing: vehicleRouting,
    sync_manifest: syncManifest,
  });

  return {
    readings: savedReadings,
    alerts: alertsWithHandlers,
    notifications: producedNotifications,
    stages,
    vehicle_routing: vehicleRouting,
    sync_manifest: syncManifest,
  };
}

export async function runEscalationAndRetrySweep(): Promise<{
  escalatedCount: number;
  retriedCount: number;
}> {
  const nowIso = new Date().toISOString();
  const dueAlerts = listAlertsDueForEscalation(nowIso);
  let escalatedCount = 0;

  const recipients = getRoutingSettings().gmail_recipients;
  for (const alert of dueAlerts) {
    markAlertEscalated(alert.alert_id, nowIso);
    const updated = getAlertById(alert.alert_id);
    if (updated) {
      await dispatchAlertNotifications(updated, { profileOverride: 'ESCALATION' });
      escalatedCount++;
      broadcastSse('alert_escalated', {
        alert: withAssignedHandler(updated, recipients),
        bridge_id: updated.bridge_id,
        kpis: getAlertKpis(),
      });
    }
  }

  const queued = listQueuedNotifications();
  const smtpReady = isSharedMailerConfigured();
  const nowMs = Date.now();
  let retriedCount = 0;
  for (const q of queued) {
    if (!isQueuedRetryReady(q.last_attempt_at, q.attempts, nowMs)) continue;

    if (q.channel === 'EMAIL') {
      if (!smtpReady) continue;
      if (!isValidEmailAddress(q.recipient)) {
        updateNotificationLogStatus(
          q.delivery_id,
          'FAILED',
          q.attempts + 1,
          'Invalid queued recipient email address',
          null
        );
        retriedCount++;
        continue;
      }

      const linkedAlert = q.alert_id ? getAlertById(q.alert_id) : null;
      if (linkedAlert?.status === 'ACKNOWLEDGED') {
        updateNotificationLogStatus(
          q.delivery_id,
          'DRY_RUN',
          q.attempts,
          'Superseded: alert already acknowledged',
          'dry_run'
        );
        retriedCount++;
        continue;
      }

      let subject = `InfraGuard Queued Notification Retry (${q.delivery_id})`;
      let text = q.payload_preview || 'InfraGuard bridge structural alert notification.';
      let html = `<div style="font-family:sans-serif;max-width:600px;padding:20px;border:1px solid #e2e8f0;border-radius:10px;"><h3>InfraGuard Structural Alert Retry</h3><p>${escapeHtml(text)}</p></div>`;

      if (linkedAlert) {
        const ackUrl = buildAckUrl(linkedAlert.alert_id);
        const card = formatCriticalAlarmCard(linkedAlert, ackUrl, q.recipient);
        subject =
          q.profile_mode === 'ESCALATION' ? `[CRITICAL ESCALATION] ${card.subject}` : card.subject;
        text = card.text;
        html = card.html;
      }

      const res = await sendSharedMailerMessage({
        to: q.recipient,
        subject,
        html,
        text,
      });
      const nextAttempts = q.attempts + 1;
      updateNotificationLogStatus(
        q.delivery_id,
        res.ok ? 'SENT' : nextAttempts >= 4 ? 'FAILED' : 'QUEUED',
        nextAttempts,
        res.ok ? null : res.error || 'Queued SMTP retry failed',
        res.ok ? 'smtp' : null
      );
      retriedCount++;
    } else if (q.channel === 'TELEGRAM') {
      const res = await sendTelegramMessage(q.recipient, q.payload_preview);
      updateNotificationLogStatus(
        q.delivery_id,
        res.simulated ? 'DRY_RUN' : res.ok ? 'SENT' : q.attempts + 1 >= 4 ? 'FAILED' : 'QUEUED',
        q.attempts + 1,
        res.error || null,
        res.simulated ? 'dry_run' : null
      );
      retriedCount++;
    } else if (q.channel === 'WHATSAPP') {
      const res = await sendWhatsAppWebhook(q.recipient, { message: q.payload_preview, retry: true });
      updateNotificationLogStatus(
        q.delivery_id,
        res.simulated ? 'DRY_RUN' : res.ok ? 'SENT' : q.attempts + 1 >= 4 ? 'FAILED' : 'QUEUED',
        q.attempts + 1,
        res.error || null,
        res.simulated ? 'dry_run' : null
      );
      retriedCount++;
    }
  }

  if (retriedCount > 0) {
    broadcastSse('notification_dispatched', { logs: listNotificationLogs(30) });
  }

  if (escalatedCount > 0 || retriedCount > 0) {
    syncAllWorkspaceData();
  }

  return { escalatedCount, retriedCount };
}

export function generateComplianceReport(params: {
  source_mode: SourceMode | 'ALL';
  bridge_id?: string | 'ALL';
  zone_filter: string;
  format: ReportFormat;
  period_hours?: number;
}): { report: ComplianceReportRecord; content: string; mimeType: string; filename: string } {
  const periodEnd = new Date();
  const periodStart = new Date(periodEnd.getTime() - (params.period_hours || 24) * 3600_000);
  const bridgeScope = params.bridge_id && params.bridge_id !== 'ALL' ? params.bridge_id : undefined;
  const alerts = listAlerts({ source_mode: params.source_mode, bridge_id: bridgeScope }).filter(
    (a) => params.zone_filter === 'ALL' || a.zone_id === params.zone_filter
  );
  const readings = getLatestReadingsBySensor(params.source_mode, bridgeScope).filter(
    (r) => params.zone_filter === 'ALL' || r.zone_id === params.zone_filter
  );
  const history = getTelemetryHistory(200, params.source_mode, undefined, bridgeScope).filter(
    (r) => params.zone_filter === 'ALL' || r.zone_id === params.zone_filter
  );
  const kpis = getAlertKpis(params.source_mode, bridgeScope);
  const certified = params.source_mode === 'HARDWARE_MQTT';

  const certificationNotice = certified
    ? 'CERTIFIED LIVE HARDWARE TELEMETRY (HARDWARE_MQTT)'
    : 'ILLUSTRATIVE / NON-CERTIFIED DATA — INCLUDES SIMULATION OR DEMO TELEMETRY';

  const summary = {
    certification_status: certificationNotice,
    certified,
    source_mode: params.source_mode,
    bridge_id: bridgeScope || 'ALL',
    zone_filter: params.zone_filter,
    period_start: periodStart.toISOString(),
    period_end: periodEnd.toISOString(),
    kpis,
    sensor_count: readings.length,
    total_telemetry_samples: history.length,
    latest_readings: readings,
    alerts,
  };

  const reportId = `RPT-${Date.now()}`;
  const saved = insertComplianceReport({
    report_id: reportId,
    generated_at: periodEnd.toISOString(),
    period_start: periodStart.toISOString(),
    period_end: periodEnd.toISOString(),
    source_mode: params.source_mode,
    zone_filter: params.zone_filter,
    summary_json: JSON.stringify(summary),
    format: params.format,
    certified,
  });

  if (params.format === 'CSV') {
    const header = [
      'certification_notice',
      'record_type',
      'id',
      'timestamp',
      'source_mode',
      'bridge_id',
      'zone_id',
      'sensor_id',
      'severity_or_status',
      'metric_or_cause',
      'raw_or_value',
      'calibrated_or_threshold',
      'health_score',
    ].join(',');

    const escapeCsv = (v: unknown) => `"${String(v ?? '').replace(/"/g, '""')}"`;

    const alertRows = alerts.map((a) =>
      [
        certificationNotice,
        'ALERT',
        a.alert_id,
        a.created_at,
        a.source_mode,
        a.bridge_id,
        a.zone_id,
        a.sensor_id,
        `${a.severity}/${a.status}`,
        a.cause,
        a.value_display,
        a.threshold_display,
        a.health_score,
      ]
        .map(escapeCsv)
        .join(',')
    );

    const readingRows = history.slice(0, 100).map((r) =>
      [
        certificationNotice,
        'TELEMETRY',
        r.id,
        r.timestamp,
        r.source_mode,
        r.bridge_id,
        r.zone_id,
        r.sensor_id,
        r.status,
        r.metric_name,
        `${r.raw_value}`,
        `${r.calibrated_value} ${r.unit}`,
        r.health_score,
      ]
        .map(escapeCsv)
        .join(',')
    );

    const csvContent = [header, ...alertRows, ...readingRows].join('\n');
    const csvFilename = `infraguard-compliance-${params.source_mode.toLowerCase()}-${reportId}.csv`;
    saveReportToSyncRoot(csvFilename, csvContent);
    syncAllWorkspaceData();
    return {
      report: saved,
      content: csvContent,
      mimeType: 'text/csv;charset=utf-8',
      filename: csvFilename,
    };
  }

  if (params.format === 'JSON') {
    const jsonContent = JSON.stringify(summary, null, 2);
    const jsonFilename = `infraguard-compliance-${params.source_mode.toLowerCase()}-${reportId}.json`;
    saveReportToSyncRoot(jsonFilename, jsonContent);
    syncAllWorkspaceData();
    return {
      report: saved,
      content: jsonContent,
      mimeType: 'application/json;charset=utf-8',
      filename: jsonFilename,
    };
  }

  const summaryText = [
    `INFRAGUARD STRUCTURAL COMPLIANCE REPORT (${reportId})`,
    `====================================================================`,
    `CERTIFICATION : ${certificationNotice}`,
    `BRIDGE FILTER : ${bridgeScope || 'ALL'}`,
    `SOURCE FILTER : ${params.source_mode} | ZONE FILTER: ${params.zone_filter}`,
    `PERIOD        : ${periodStart.toISOString()} -> ${periodEnd.toISOString()}`,
    `--------------------------------------------------------------------`,
    `KPI SUMMARY`,
    `  Total Alerts      : ${kpis.total_alerts}`,
    `  Critical / Warn   : ${kpis.critical_count} / ${kpis.warning_count}`,
    `  Unacknowledged    : ${kpis.unacknowledged_count} (Escalated: ${kpis.escalated_count})`,
    `  Acknowledged %    : ${kpis.acknowledged_pct}%`,
    `  Avg Response Time : ${kpis.avg_response_seconds}s`,
    `--------------------------------------------------------------------`,
    `LATEST CALIBRATED SENSOR SNAPSHOTS`,
    ...readings.map(
      (r) =>
        `  ${r.sensor_id} (${r.zone_id}) [${r.source_mode}]: ${r.calibrated_value} ${r.unit} (raw ${r.raw_value}) · Health ${r.health_score}/100 · ${r.status}`
    ),
    `--------------------------------------------------------------------`,
    `INCIDENT & ACKNOWLEDGMENT LOG`,
    ...alerts.map(
      (a) =>
        `  ${a.alert_id} | ${a.severity} | ${a.status} | ${a.zone_id} | ${a.cause} | ${a.value_display} (Limit ${a.threshold_display})`
    ),
  ].join('\n');

  const txtFilename = `infraguard-compliance-${params.source_mode.toLowerCase()}-${reportId}.txt`;
  saveReportToSyncRoot(txtFilename, summaryText);
  syncAllWorkspaceData();

  return {
    report: saved,
    content: summaryText,
    mimeType: 'text/plain;charset=utf-8',
    filename: txtFilename,
  };
}

export function performOneClickAck(token: string, channel: 'EMAIL_LINK' | 'API' = 'EMAIL_LINK') {
  const verified = verifyAckToken(token);
  if (!verified.valid || !verified.alert_id) {
    return { ok: false, error: verified.error || 'Invalid token' };
  }
  const existing = getAlertById(verified.alert_id);
  if (!existing) {
    return { ok: false, error: 'Alert not found' };
  }
  if (existing.status === 'ACKNOWLEDGED') {
    return { ok: true, alreadyAcknowledged: true, alert: existing };
  }
  const res = acknowledgeAlertInDb({
    alert_id: verified.alert_id,
    acknowledged_by: 'Verified Link Responder',
    action_taken: 'Investigating',
    notes: 'Acknowledged via signed one-click alert action link.',
    channel,
  });
  if (res) {
    const syncManifest = syncAllWorkspaceData(res.alert.bridge_id);
    const enriched = withAssignedHandler(res.alert);
    broadcastSse('alert_acknowledged', {
      alert: enriched,
      ack: res.ack,
      bridge_id: res.alert.bridge_id,
      kpis: getAlertKpis(),
      sync_manifest: syncManifest,
    });
  }
  return { ok: true, alreadyAcknowledged: false, alert: res?.alert, ack: res?.ack };
}

export function getAutomationTemplates(baseUrl: string) {
  const ingestUrl = `${baseUrl}/api/ingest/nodered`;
  const digestUrl = `${baseUrl}/api/notifications/digest`;
  const escalationUrl = `${baseUrl}/api/automation/sweep`;

  const noderedFlow = [
    {
      id: 'ig-mqtt-in',
      type: 'mqtt in',
      name: 'infraguard/sensors',
      topic: 'infraguard/sensors',
      qos: '0',
      datatype: 'utf8',
    },
    {
      id: 'ig-parse-fn',
      type: 'function',
      name: 'Parse InfraGuard Sensor Data',
      func: `const raw = String(msg.payload || '');\nconst out = { source_mode: 'HARDWARE_MQTT', bridge_id: 'BRG-GODAVARI-01', raw_line: raw };\nmsg.payload = out;\nmsg.headers = { 'Content-Type': 'application/json' };\nreturn msg;`,
    },
    {
      id: 'ig-http-post',
      type: 'http request',
      name: 'Sync to InfraGuard Twin',
      method: 'POST',
      ret: 'obj',
      url: ingestUrl,
    },
  ];

  const n8nWorkflow = {
    name: 'InfraGuard Critical Alert & Digest Orchestrator',
    nodes: [
      {
        name: 'InfraGuard Webhook Trigger',
        type: 'n8n-nodes-base.webhook',
        parameters: { path: 'infraguard-events', httpMethod: 'POST' },
      },
      {
        name: 'Route CRITICAL vs Digest',
        type: 'n8n-nodes-base.if',
        parameters: { conditions: { string: [{ value1: '={{$json.severity}}', value2: 'CRITICAL' }] } },
      },
      {
        name: 'Post to InfraGuard Ingest API',
        type: 'n8n-nodes-base.httpRequest',
        parameters: { url: ingestUrl, method: 'POST' },
      },
    ],
  };

  const hermesContract = {
    service: 'InfraGuard-Hermes-Bridge-Dispatcher',
    endpoints: {
      ingest: { method: 'POST', url: ingestUrl },
      digest: { method: 'POST', url: digestUrl },
      sla_sweep: { method: 'POST', url: escalationUrl },
    },
    routing_rules: {
      LIVE_CRITICAL: ['1 of 3 assigned Gmail handlers (hash by alert ID)', 'Telegram Bot API', 'WhatsApp Webhook'],
            ESCALATION_PAST_SLA: ['Same assigned Gmail handler', 'Telegram Escalation Alert'],
      SIMULATION_OR_DUPLICATE: ['Isolated Sandbox/Duplicate Gmail Profile'],
    },
  };

  return { noderedFlow, n8nWorkflow, hermesContract };
}

export function getRecentNotificationPreview() {
  return listNotificationLogs(30);
}
