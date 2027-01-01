import 'dotenv/config';
import crypto from 'crypto';
import express, { type NextFunction, type Request, type Response } from 'express';
import { spawn, spawnSync } from 'child_process';
import { existsSync } from 'fs';
import path from 'path';
import { fileURLToPath } from 'url';
import { DEFAULT_GMAIL_RECIPIENT } from './server/defaults.ts';
import {
  BRIDGE_MODELS,
  POSTGRES_COMPATIBLE_SCHEMA_SQL,
  SCENARIOS,
  SENSOR_REGISTRY,
} from './server/config.ts';
import {
  acknowledgeAlertInDb,
  clearAcknowledgedAlerts,
  clearNonHardwareDemoData,
  DB_PATH,
  getAlertById,
  getAlertKpis,
  getDatabaseOrganizationSummary,
  getLatestReadingsBySensor,
  getRoutingSettings,
  getTelemetryHistory,
  getVehicleRoutingState,
  initPgSchema,
  insertNotificationLog,
  listAcknowledgments,
  listAllVehicleRoutingStates,
  listAlerts,
  listComplianceReports,
  listNotificationLogs,
  organizeAndCompactDatabase,
  updateRoutingSettings,
  upsertGoogleUser,
} from './server/db.ts';
import { connectMqttBridge, getMqttStatus } from './server/mqttBridge.ts';
import { getMailerStatus, isDemoSendEnabled, isSharedMailerConfigured } from './server/mailer.ts';
import {
  createSessionForUser,
  destroySession,
  getSessionTokenFromRequest,
  getUserFromSessionToken,
  sendEmailOtp,
  verifyEmailOtp,
} from './server/emailOtp.ts';
import {
  applyManualVehicleRule,
  broadcastSse,
  buildAckUrl,
  dispatchAlertNotifications,
  dispatchBatchedDigest,
  escalateAlertNow,
  evaluateVehicleRoutingRule,
  formatBatchedDigest,
  formatCriticalAlarmCard,
  generateComplianceReport,
  getAutomationTemplates,
  getSseClientCount,
  isAllowedPublicOrigin,
  isValidEmailAddress,
  isValidOutboundWebhookUrl,
  performOneClickAck,
  registerSseClient,
  runEscalationAndRetrySweep,
  runIngestionPipeline,
  selectAssignedRecipient,
  sendTelegramMessage,
  sendWhatsAppWebhook,
} from './server/pipeline.ts';
import { registerMlRoutes, startMlSupervisor } from './server/ml.ts';
import {
  getSyncManifest,
  readSyncedFile,
  SYNC_ROOT_DIR,
  syncAllWorkspaceData,
} from './server/syncRoot.ts';
import type {
  AckChannel,
  AlertStatus,
  ProfileMode,
  ReportFormat,
  Severity,
  SourceMode,
  VehicleRoutingMode,
} from './src/types/infraguard.ts';

import {
  addAuditLog,
  ensurePlatformSchema,
  getFlag,
  listAuditLogs,
  listFlags,
  setFlag,
} from './server/platform/store.ts';
import {
  countVaultEntries,
  deleteVaultEntry,
  listVaultEntries,
  putVaultEntry,
} from './server/platform/vault.ts';
import { attachUser, ensureAdmins, requireAdmin, requireAuth } from './server/platform/rbac.ts';
import { getLLMStatus } from './server/platform/llm.ts';
import { getPubSubMode, initPubSub } from './server/platform/pubsub.ts';
import { auxiliaryModelConfig, proxyAuxiliaryInference } from './server/platform/auxiliaryMl.ts';
import { isHardwareLive, markHardwareSeen } from './server/hardwareState.ts';
import { initSsePubSub } from './server/pipeline.ts';
import { getDurableDatabaseStatus, hydrateFromDurable, isDurableDatabaseConfigured, persistDurableSnapshot } from './server/durableSnapshot.ts';

import {
  flushOverrides,
  handleOverride,
  initMeshSchema,
  initMeshRedis,
  meshStatus,
  recordBeacon,
  restoreMaster,
  simulateMasterCutoff,
  verifyDeviceToken,
  } from './server/platform/mesh.ts';
  import {
      getTwinStatus, handleTwinControl, initTwinSchema, startTwin,
    } from './server/twin/syntheticTwin.ts';
    import {
      getMeshSnapshot,
      initMeshForAllBridges,
      normalizeBridgeId,
      setBaseStationStatus,
      setSubstituteMasterOverride,
      setWeatherAutoFailover,
      sendTestMeshPacket,
      setMeshBroadcastCallback,
      VALID_FAULT_CAUSES,
      verifyStoredMeshPacket,
    } from './server/meshNetwork.ts';
    import type { MeshFaultCause } from './src/types/infraguard.ts';

    function escapeHtml(value: string): string {
  return value
    .replace(/&/g, '&amp;')
    .replace(/</g, '&lt;')
    .replace(/>/g, '&gt;')
    .replace(/"/g, '&quot;')
    .replace(/'/g, '&#39;');
}

function getBearerToken(req: Request): string | null {
  const auth = req.headers.authorization;
  if (!auth || !auth.startsWith('Bearer ')) return null;
  const token = auth.slice(7).trim();
  return token.length > 10 && token.length < 4096 ? token : null;
}

const VALID_SOURCE_MODES = new Set<string>(['HARDWARE_MQTT', 'CALIBRATED_SYNTH', 'SIMULATION', 'DEMO']);
const VALID_FORMATS = new Set<string>(['CSV', 'JSON', 'SUMMARY']);
const VALID_PROFILE_MODES = new Set<string>(['LIVE', 'ESCALATION', 'DUPLICATE_TEST']);
const VALID_SEVERITIES = new Set<string>(['INFO', 'WARNING', 'CRITICAL']);
const VALID_ALERT_STATUSES = new Set<string>(['ACTIVE', 'UNACKNOWLEDGED', 'ACKNOWLEDGED', 'ESCALATED', 'OPEN']);
const VALID_ACK_CHANNELS = new Set<string>(['UI', 'EMAIL_LINK', 'API', 'TELEGRAM', 'WHATSAPP']);

function getSafeReqOrigin(req: Request): string {
  const rawProto = String((req.headers['x-forwarded-proto'] as string) || req.protocol || 'http')
    .split(',')[0]
    .trim()
    .toLowerCase();
  const proto = rawProto === 'https' ? 'https' : 'http';
  const rawHost = String((req.headers['x-forwarded-host'] as string) || req.headers.host || '')
    .split(',')[0]
    .trim();

  if (rawHost && !/[\s@/?#\\]/.test(rawHost)) {
    const candidate = `${proto}://${rawHost}`;
    if (isAllowedPublicOrigin(candidate)) {
      return new URL(candidate).origin;
    }
  }
  const envApp = process.env.APP_URL;
  if (envApp && envApp !== 'MY_APP_URL' && /^https?:\/\//.test(envApp)) {
    return envApp.replace(/\/$/, '');
  }
  const renderUrl = process.env.RENDER_EXTERNAL_URL;
  if (renderUrl && /^https?:\/\//.test(renderUrl)) {
    return renderUrl.replace(/\/$/, '');
  }
  return 'http://localhost:3000';
}

function createRateLimiter(maxPerWindow: number, windowMs = 60_000) {
  const buckets = new Map<string, { count: number; resetAt: number }>();
  return (req: Request, res: Response, next: NextFunction) => {
    const now = Date.now();
    const key = String(req.ip || req.socket.remoteAddress || 'unknown');
    const existing = buckets.get(key);
    if (!existing || now > existing.resetAt) {
      if (buckets.size > 2000) buckets.clear();
      buckets.set(key, { count: 1, resetAt: now + windowMs });
      return next();
    }
    existing.count += 1;
    if (existing.count > maxPerWindow) {
      res.setHeader('Retry-After', String(Math.ceil((existing.resetAt - now) / 1000)));
      return res.status(429).json({ error: 'Too many requests; please wait briefly before retrying.' });
    }
    return next();
  };
}

let cachedAppPromise: Promise<express.Express> | null = null;

import { createShadowAdapters } from './server/shadowAdapters.ts';
import { createShadowSync, SHADOW_TABLES } from './server/shadowSync.ts';

export function createApp(): Promise<express.Express> {
  if (!cachedAppPromise) {
    cachedAppPromise = buildExpressApp();
  }
  return cachedAppPromise;
}

async function buildExpressApp(): Promise<express.Express> {
  let shadowSync: ReturnType<typeof createShadowSync> | null = null;

  if (process.env.NEON_SHADOW_WRITE === 'true' && isDurableDatabaseConfigured()) {
    try {
      shadowSync = createShadowSync(createShadowAdapters(SHADOW_TABLES), SHADOW_TABLES, {
        logger: (message) => console.log('[shadow] ' + message),
      });
      void shadowSync.fullSync().catch(() => {});
      setInterval(() => { void shadowSync?.tick().catch(() => {}); }, 30_000).unref?.();
      console.log('[shadow] shadow writes enabled');
    } catch (err) {
      console.warn('[shadow] disabled:', err instanceof Error ? err.message : err);
    }
  }

  const app = express();
  // Create the platform tables (users gains the role column) BEFORE restoring
  // saved state, otherwise the restore fails and the database starts empty.
  ensurePlatformSchema();
  const durableState = await hydrateFromDurable();
  if (durableState.configured) {
    console.log(`[durable-db] configured=${durableState.configured} restored=${durableState.restored} rows=${durableState.row_count}`);
    console.log('[startup] feature flags after restore:', getFlag('twin_simulated_network'), getFlag('multi_node_failover'));
  }
      initMeshSchema();
      initMeshForAllBridges();
      initTwinSchema();
      await initMeshRedis();
    ensureAdmins();
    await initPgSchema();
    initSsePubSub();
        await initPubSub();
      if (getFlag('twin_simulated_network')) {
        void startTwin().catch((e) => console.warn('[twin] failed to start:', (e as Error).message));
      }
      app.use(attachUser);
  app.disable('x-powered-by');
  app.set('trust proxy', 1);
  app.use((_req: Request, res: Response, next: NextFunction) => {
      res.setHeader('X-Content-Type-Options', 'nosniff');
      res.setHeader('Referrer-Policy', 'strict-origin-when-cross-origin');
      res.setHeader('Permissions-Policy', 'camera=(), microphone=(), geolocation=()');
      if (process.env.NODE_ENV === 'production') {
        res.setHeader('Strict-Transport-Security', 'max-age=31536000; includeSubDomains');
      }
      next();
    });
    app.use(express.json({ limit: '1mb' }));
    app.use(express.text({ type: ['text/plain'], limit: '256kb' }));
    if (isDurableDatabaseConfigured()) {
      app.use((_req: Request, res: Response, next: NextFunction) => {
        res.on('finish', () => {
          if (res.statusCode < 500) void persistDurableSnapshot();
        });
        next();
      });
    }

    const apiLimiter = createRateLimiter(300, 60_000);
    app.use('/api', (req: Request, res: Response, next: NextFunction) => {
      // Never let a proxy or browser cache API snapshots/settings.
      res.setHeader('Cache-Control', 'no-store');
      if (req.path === '/api/health' || req.path === '/api/healthz' || req.path === '/api/stream') {
        return next();
      }
      return apiLimiter(req, res, next);
    });

  const ingestLimiter = createRateLimiter(180, 60_000);
  const dispatchLimiter = createRateLimiter(30, 60_000);
  const exportLimiter = createRateLimiter(25, 60_000);
  const authLimiter = createRateLimiter(20, 60_000);

  // Render health check & readiness endpoint
  app.get(['/api/health', '/healthz'], (_req: Request, res: Response) => {
    const dbSummary = getDatabaseOrganizationSummary();
    res.status(200).json({
      ok: true,
      service: 'infraguard-bridge-twin',
      env: process.env.NODE_ENV || 'development',
      uptime_seconds: Math.round(process.uptime()),
      storage: {
              persistent_disk_configured: Boolean(process.env.RENDER_DISK_PATH?.trim()),
              durable_database_configured: isDurableDatabaseConfigured(),
              durable_database_provider: isDurableDatabaseConfigured() ? 'postgres_snapshot' : null,
              rows_total:
                dbSummary.telemetry_rows +
                dbSummary.alerts_rows +
                dbSummary.acknowledgments_rows +
                dbSummary.notifications_rows,
            },
      timestamp: new Date().toISOString(),
    });
  });

  app.get('/api/storage/durable', async (_req: Request, res: Response) => {
    res.json(await getDurableDatabaseStatus());
  });

  // SSE live telemetry & alert updates (no proxy buffering)
  app.get('/api/stream', (req: Request, res: Response) => {
    res.setHeader('Content-Type', 'text/event-stream; charset=utf-8');
    res.setHeader('Cache-Control', 'no-cache, no-transform');
    res.setHeader('Connection', 'keep-alive');
    res.setHeader('X-Accel-Buffering', 'no');
    res.flushHeaders();

    res.write(`event: connected\ndata: ${JSON.stringify({ ok: true, timestamp: new Date().toISOString() })}\n\n`);

    const unsubscribe = registerSseClient((event, data) => {
      res.write(`event: ${event}\ndata: ${JSON.stringify(data)}\n\n`);
    });

    const keepAlive = setInterval(() => {
      res.write(`: ping\n\n`);
    }, 25000);

    req.on('close', () => {
      clearInterval(keepAlive);
      unsubscribe();
    });
  });

  // Forward mesh events to all /api/stream clients (SSE).
  setMeshBroadcastCallback((event, data) => broadcastSse(event, data));

  // Bootstrap snapshot
  app.get('/api/bootstrap', (req: Request, res: Response) => {
    const rawSource = String(req.query.source_mode || 'ALL');
    const sourceMode = rawSource === 'ALL' || VALID_SOURCE_MODES.has(rawSource)
      ? (rawSource as SourceMode | 'ALL')
      : 'ALL';
    const rawBridge = req.query.bridge_id ? String(req.query.bridge_id) : undefined;
    const bridgeId = rawBridge && BRIDGE_MODELS.some((b) => b.bridge_id === rawBridge) ? rawBridge : undefined;
    const activeBridgeId = bridgeId || BRIDGE_MODELS[0].bridge_id;
    const settings = getRoutingSettings();
    const mqttStatus = getMqttStatus();
    settings.mqtt_connected = mqttStatus.connected;

    res.json({
      bridges: BRIDGE_MODELS,
      sensors: SENSOR_REGISTRY,
      scenarios: SCENARIOS,
      readings: getLatestReadingsBySensor(sourceMode, bridgeId),
      history: getTelemetryHistory(160, sourceMode, undefined, bridgeId),
      alerts: listAlerts({ source_mode: sourceMode }),
      kpis: getAlertKpis(sourceMode),
      acknowledgments: listAcknowledgments(80),
      notification_logs: listNotificationLogs(100),
      compliance_reports: listComplianceReports(30),
      settings,
      mqtt_status: mqttStatus,
      vehicle_routing: getVehicleRoutingState(activeBridgeId),
      all_vehicle_routing: listAllVehicleRoutingStates(),
      mesh: getMeshSnapshot(activeBridgeId, { packetLimit: 50, eventLimit: 40 }),
      sync_manifest: getSyncManifest(),
    });
  });

  // Telemetry & Sensor History
  app.get('/api/telemetry', (req: Request, res: Response) => {
    const rawSource = String(req.query.source_mode || 'ALL');
    const sourceMode = rawSource === 'ALL' || VALID_SOURCE_MODES.has(rawSource)
      ? (rawSource as SourceMode | 'ALL')
      : 'ALL';
    const sensorId = (req.query.sensor_id as string) || undefined;
    const rawBridge = req.query.bridge_id ? String(req.query.bridge_id) : undefined;
    const bridgeId = rawBridge && BRIDGE_MODELS.some((b) => b.bridge_id === rawBridge) ? rawBridge : undefined;
    const limit = Math.min(500, Math.max(10, Number(req.query.limit) || 160));
    res.json({
      latest: getLatestReadingsBySensor(sourceMode, bridgeId),
      history: getTelemetryHistory(limit, sourceMode, sensorId, bridgeId),
    });
  });

  // Node-RED / ESP32 / n8n / Hermes Ingestion Endpoint (open optional simulated/live ingest)
  app.post(['/api/ingest', '/api/ingest/nodered', '/api/ingest/esp32'], ingestLimiter, async (req: Request, res: Response) => {
    try {
      const body = typeof req.body === 'string' ? { raw_line: req.body } : req.body || {};
      const sourceMode = VALID_SOURCE_MODES.has(String(body.source_mode || '')) ? body.source_mode : 'HARDWARE_MQTT';
      // Ignore simulated data while real hardware is sending
      if ((sourceMode === 'SIMULATION' || sourceMode === 'DEMO') && isHardwareLive()) {
        return res.json({ skipped: true, reason: 'hardware is live' });
      }
      const result = await runIngestionPipeline({
        ...body,
        source_mode: sourceMode,
        gmailAccessToken: getBearerToken(req),
        reqOrigin: getSafeReqOrigin(req),
      });
      if (sourceMode === 'HARDWARE_MQTT') markHardwareSeen();
      res.json(result);
    } catch (err: any) {
      res.status(400).json({ error: err?.message || 'Ingestion failed' });
    }
  });

  app.post('/api/ml/sync-stream', requireAdmin, ingestLimiter, async (req: Request, res: Response) => {
    if (!getFlag('elephant_goldfish_ml')) return res.status(503).json({ error: 'elephant_goldfish_ml is disabled' });
    const body = req.body && typeof req.body === 'object' ? req.body : {};
    const readings = Array.isArray(body.readings) ? body.readings.slice(0, 128) : [];
    if (!readings.length || readings.some((reading: any) => !Number.isFinite(Number(reading?.raw_value)))) {
      return res.status(400).json({ error: 'readings must contain finite raw_value entries' });
    }
    try {
      const result = await runIngestionPipeline({
        source_mode: 'CALIBRATED_SYNTH',
        bridge_id: typeof body.bridge_id === 'string' ? body.bridge_id : undefined,
        readings: readings.map((reading: any) => ({
          sensor_id: typeof reading.sensor_id === 'string' ? reading.sensor_id : undefined,
          esp32_field: typeof reading.esp32_field === 'string' ? reading.esp32_field : undefined,
          raw_value: Number(reading.raw_value),
          anomaly_cause: typeof reading.anomaly_cause === 'string' ? reading.anomaly_cause : undefined,
        })),
        useAi: false,
        skipNotificationDispatch: true,
      });

      // Best-effort live ONNX fault classification over the calibrated readings.
      // Runs the exported fault_classifier.onnx via Python (onnxruntime). Degrades
      // gracefully to deterministic_pipeline if Python/onnxruntime is unavailable.
      const py = process.env.PYTHON_CMD || 'python3';
      const script = path.join(process.cwd(), 'ml_engine', 'run_sync_inference.py');
      const payload = JSON.stringify({
        readings: result.readings.map((r: any) => ({
          sensor_id: r.sensor_id,
          calibrated_value: r.calibrated_value,
        })),
      });
      let ml: {
        backend?: string;
        prediction?: string;
        class_id?: number;
        probabilities?: number[];
        features_used?: number;
        note?: string;
      } | undefined;
      try {
        const out = spawnSync(py, [script], {
          input: payload,
          encoding: 'utf-8',
          maxBuffer: 1024 * 1024,
          timeout: 15000,
        });
        if (out.status === 0 && out.stdout) {
          ml = JSON.parse(out.stdout);
        }
      } catch {
        // best-effort only; fall through to deterministic_pipeline
      }

      res.json({
        source_mode: 'CALIBRATED_SYNTH',
        is_simulated: false,
        model_stream: ml ? 'onnx_inference' : 'calibrated_ingestion',
        inference_backend: ml ? 'onnx_fault_classifier' : 'deterministic_pipeline',
        sse_event: 'calibrated_stream_update',
        ...(ml
          ? {
              ml_prediction: ml.prediction,
              ml_class_id: ml.class_id,
              ml_probabilities: ml.probabilities,
              ml_features_used: ml.features_used,
              ml_note: ml.note,
            }
          : {}),
        ...result,
      });
    } catch (err: any) {
      res.status(400).json({ error: err?.message || 'Calibrated stream failed' });
    }
  });

  // Trigger built-in scenarios
  app.post('/api/scenarios/trigger', ingestLimiter, async (req: Request, res: Response) => {
    try {
      const scenarioId = String(req.body?.scenario_id || '').trim();
      const rawBridgeId = req.body?.bridge_id ? String(req.body.bridge_id).trim() : BRIDGE_MODELS[0].bridge_id;
      if (!BRIDGE_MODELS.some((b) => b.bridge_id === rawBridgeId)) {
        return res.status(400).json({ error: 'Unknown bridge_id' });
      }
      const bridgeId = rawBridgeId;
      const rawSourceMode = String(req.body?.source_mode || 'SIMULATION');
      if (!VALID_SOURCE_MODES.has(rawSourceMode)) {
        return res.status(400).json({ error: 'Invalid source_mode' });
      }
      const sourceMode = rawSourceMode as SourceMode;
      const gmailToken = getBearerToken(req);
      const reqOrigin = getSafeReqOrigin(req);

      if (scenarioId === 'master-node-cutoff') {
        if (!getFlag('multi_node_failover')) return res.status(503).json({ error: 'multi_node_failover is disabled' });
        const mesh = await simulateMasterCutoff();
                return res.json({ scenario_id: scenarioId, source_mode: sourceMode, mesh });
      }

      if (scenarioId === 'monsoon-runoff') {
        const result = await runIngestionPipeline({
          source_mode: sourceMode,
          bridge_id: bridgeId,
          scenario_id: scenarioId,
          readings: [
            { sensor_id: 'SEN-01', raw_value: 24.1 },
            { sensor_id: 'SEN-02', raw_value: 95.4 },
            { sensor_id: 'SEN-03', raw_value: 118 },
            { sensor_id: 'SEN-05', raw_value: 1.72 },
          ],
          useAi: true,
          gmailAccessToken: gmailToken,
          reqOrigin,
        });
        return res.json(result);
      }

      if (scenarioId === 'freight-vibration') {
        const result = await runIngestionPipeline({
          source_mode: sourceMode,
          bridge_id: bridgeId,
          scenario_id: scenarioId,
          readings: [
            { sensor_id: 'SEN-04', raw_value: 3.74 },
            { sensor_id: 'SEN-05', raw_value: 2.12 },
            { sensor_id: 'SEN-06', raw_value: 5.18 },
            { sensor_id: 'SEN-07', raw_value: 5040 },
          ],
          useAi: true,
          gmailAccessToken: gmailToken,
          reqOrigin,
        });
        return res.json(result);
      }

      if (scenarioId === 'sensor-adc-anomaly' || scenarioId === 'communication-failure') {
        const isComm = scenarioId === 'communication-failure';
        const result = await runIngestionPipeline({
          source_mode: sourceMode,
          bridge_id: bridgeId,
          scenario_id: scenarioId,
          readings: [
            {
              sensor_id: 'SEN-03',
              raw_value: isComm ? -1 : 1099,
              anomaly_cause: isComm
                ? 'MQTT Heartbeat Timeout / Node Communication Dropout'
                : 'Raw RAIN ADC Saturation / Stale Node Anomaly (1099 ADC)',
            },
          ],
          useAi: true,
          gmailAccessToken: gmailToken,
          reqOrigin,
        });
        return res.json(result);
      }

      if (scenarioId === 'normal-operation' || scenarioId === 'medium-traffic' || scenarioId === 'heavy-traffic') {
        const isHeavy = scenarioId === 'heavy-traffic';
        const isMed = scenarioId === 'medium-traffic';
        const result = await runIngestionPipeline({
          source_mode: sourceMode,
          bridge_id: bridgeId,
          scenario_id: scenarioId,
          readings: [
            { sensor_id: 'SEN-01', raw_value: isHeavy ? 32.1 : isMed ? 29.8 : 27.4 },
            { sensor_id: 'SEN-02', raw_value: isHeavy ? 66.2 : 63.0 },
            { sensor_id: 'SEN-03', raw_value: 1005 },
            { sensor_id: 'SEN-04', raw_value: isHeavy ? 1.65 : isMed ? 0.48 : 0.18 },
            { sensor_id: 'SEN-05', raw_value: isHeavy ? 0.95 : 0.28 },
            { sensor_id: 'SEN-06', raw_value: isHeavy ? 2.15 : isMed ? 0.72 : 0.28 },
            { sensor_id: 'SEN-07', raw_value: isHeavy ? 4280 : isMed ? 3420 : 2950 },
            { sensor_id: 'SEN-08', raw_value: isHeavy ? 31.0 : 19.5 },
            { sensor_id: 'SEN-09', raw_value: isHeavy ? 0.31 : 0.14 },
          ],
          useAi: isHeavy,
          gmailAccessToken: gmailToken,
          reqOrigin,
        });
        return res.json(result);
      }

      if (scenarioId === 'sudden-vibration-anomaly') {
        const result = await runIngestionPipeline({
          source_mode: sourceMode,
          bridge_id: bridgeId,
          scenario_id: scenarioId,
          readings: [
            { sensor_id: 'SEN-04', raw_value: 3.92 },
            { sensor_id: 'SEN-05', raw_value: 1.85 },
            { sensor_id: 'SEN-06', raw_value: 4.88 },
          ],
          useAi: true,
          gmailAccessToken: gmailToken,
          reqOrigin,
        });
        return res.json(result);
      }

      if (scenarioId === 'localized-strain-increase') {
        const result = await runIngestionPipeline({
          source_mode: sourceMode,
          bridge_id: bridgeId,
          scenario_id: scenarioId,
          readings: [
            { sensor_id: 'SEN-07', raw_value: 4560 },
            { sensor_id: 'SEN-08', raw_value: 36.2 },
            { sensor_id: 'SEN-09', raw_value: 1.08 },
          ],
          useAi: true,
          gmailAccessToken: gmailToken,
          reqOrigin,
        });
        return res.json(result);
      }

      if (scenarioId === 'excessive-displacement') {
        const result = await runIngestionPipeline({
          source_mode: sourceMode,
          bridge_id: bridgeId,
          scenario_id: scenarioId,
          readings: [
            { sensor_id: 'SEN-01', raw_value: 44.8 },
            { sensor_id: 'SEN-08', raw_value: 54.6 },
          ],
          useAi: true,
          gmailAccessToken: gmailToken,
          reqOrigin,
        });
        return res.json(result);
      }

      if (scenarioId === 'coastal-cyclone' || scenarioId === 'combined-traffic-structural') {
        const isStruct = scenarioId === 'combined-traffic-structural';
        const result = await runIngestionPipeline({
          source_mode: sourceMode,
          bridge_id: bridgeId,
          scenario_id: scenarioId,
          readings: [
            { sensor_id: 'SEN-02', raw_value: isStruct ? 88.4 : 96.5 },
            { sensor_id: 'SEN-03', raw_value: isStruct ? 280 : 95 },
            { sensor_id: 'SEN-04', raw_value: isStruct ? 3.65 : 2.1 },
            { sensor_id: 'SEN-05', raw_value: isStruct ? 2.35 : 3.15 },
            { sensor_id: 'SEN-06', raw_value: isStruct ? 4.95 : 3.65 },
            { sensor_id: 'SEN-07', raw_value: isStruct ? 5220 : 4480 },
            { sensor_id: 'SEN-08', raw_value: isStruct ? 49.4 : 35.0 },
            { sensor_id: 'SEN-09', raw_value: isStruct ? 1.56 : 1.48 },
          ],
          useAi: true,
          gmailAccessToken: gmailToken,
          reqOrigin,
        });
        return res.json(result);
      }

      if (scenarioId === 'maintenance-lock') {
        const routing = applyManualVehicleRule({
          bridgeId,
          mode: 'NO_VEHICLES_CLOSED',
          maintenance_mode: true,
          reason: 'Bridge Under Maintenance — Deck Closed to All Vehicles',
        });
        return res.json({ readings: [], alerts: [], notifications: [], stages: [], vehicle_routing: routing });
      }

      if (scenarioId === 'compliance-digest') {
        const digest = await dispatchBatchedDigest({
          sourceFilter: sourceMode,
          gmailAccessToken: gmailToken,
          reqOrigin,
          sendLive: Boolean(req.body?.send_live),
        });
        return res.json({ digest, readings: [], alerts: [], notifications: digest.logs, stages: [] });
      }

      return res.status(400).json({ error: 'Unknown scenario_id' });
    } catch (err: any) {
      return res.status(500).json({ error: err?.message || 'Scenario execution failed' });
    }
  });

  // Alerts & KPIs
  app.get('/api/alerts', (req: Request, res: Response) => {
    const rawSev = String(req.query.severity || 'ALL').toUpperCase();
    const rawStatus = String(req.query.status || 'ALL').toUpperCase();
    const rawSource = String(req.query.source_mode || 'ALL').toUpperCase();

    const severity = (VALID_SEVERITIES.has(rawSev) ? rawSev : 'ALL') as Severity | 'ALL';
    const status = (VALID_ALERT_STATUSES.has(rawStatus) ? rawStatus : 'ALL') as AlertStatus | 'ALL' | 'OPEN';
    const source_mode = (VALID_SOURCE_MODES.has(rawSource) ? rawSource : 'ALL') as SourceMode | 'ALL';

    const settings = getRoutingSettings();
    const alertsWithAssignment = listAlerts({ severity, status, source_mode }).map((alert) => ({
      ...alert,
      assigned_handler: selectAssignedRecipient(alert.alert_id, settings.gmail_recipients),
    }));

    res.json({
      alerts: alertsWithAssignment,
      kpis: getAlertKpis(source_mode),
      acknowledgments: listAcknowledgments(100),
    });
  });

  app.post('/api/alerts/acknowledge', requireAuth, (req: Request, res: Response) => {
    const alertId = String(req.body?.alert_id || '').trim().slice(0, 64);
    const acknowledgedBy = String(req.body?.acknowledged_by || req.igUser?.email || '').trim().slice(0, 80);
    const actionTaken = (String(req.body?.action_taken || 'Investigating').trim() || 'Investigating').slice(0, 80);
    const notes = String(req.body?.notes || '').trim().slice(0, 400);
    const rawChannel = String(req.body?.channel || 'UI').toUpperCase();
    const channel: AckChannel = VALID_ACK_CHANNELS.has(rawChannel) ? (rawChannel as AckChannel) : 'UI';

    if (!alertId) return res.status(400).json({ error: 'alert_id is required' });
    if (!acknowledgedBy) return res.status(400).json({ error: 'Technician Name is required' });

    const result = acknowledgeAlertInDb({
      alert_id: alertId,
      acknowledged_by: acknowledgedBy,
      action_taken: actionTaken,
      notes,
      channel,
    });
    if (!result) return res.status(404).json({ error: 'Alert not found' });

    const kpis = getAlertKpis();
    const syncManifest = syncAllWorkspaceData(result.alert.bridge_id);
    broadcastSse('alert_acknowledged', { alert: result.alert, ack: result.ack, kpis, sync_manifest: syncManifest });
    return res.json({ ...result, kpis, sync_manifest: syncManifest });
  });

  // Engineer Immediate Escalation endpoint
  app.post('/api/alerts/escalate-now', dispatchLimiter, async (req: Request, res: Response) => {
    try {
      const alertId = String(req.body?.alert_id || '').trim().slice(0, 64);
      if (!alertId) return res.status(400).json({ error: 'alert_id is required' });
      const rawRecipient = req.body?.recipient ? String(req.body.recipient).trim() : undefined;
      if (rawRecipient && !isValidEmailAddress(rawRecipient)) {
        return res.status(400).json({ error: 'Invalid escalation recipient email address' });
      }
      const result = await escalateAlertNow({
        alertId,
        escalatedBy: req.body?.escalated_by ? String(req.body.escalated_by).trim().slice(0, 80) : 'Structural Engineer',
        gmailAccessToken: getBearerToken(req),
        recipientOverride: rawRecipient,
        reqOrigin: getSafeReqOrigin(req),
      });
      if (!result) return res.status(404).json({ error: 'Alert not found' });
      return res.json({ ok: true, ...result });
    } catch (err: any) {
      return res.status(500).json({ error: err?.message || 'Immediate escalation failed' });
    }
  });

  app.delete('/api/alerts/acknowledged', (_req: Request, res: Response) => {
    const deleted = clearAcknowledgedAlerts();
    const kpis = getAlertKpis();
    const syncManifest = syncAllWorkspaceData();
    broadcastSse('alerts_cleared', { deleted, kpis, sync_manifest: syncManifest });
    res.json({ deleted, kpis, sync_manifest: syncManifest });
  });

  app.delete('/api/demo/reset', (_req: Request, res: Response) => {
    const result = clearNonHardwareDemoData();
    for (const bridge of BRIDGE_MODELS) {
      evaluateVehicleRoutingRule({ bridgeId: bridge.bridge_id, readings: [], alerts: [] });
    }
    const kpis = getAlertKpis();
    const syncManifest = syncAllWorkspaceData();
    broadcastSse('demo_reset', { ...result, kpis, all_vehicle_routing: listAllVehicleRoutingStates(), sync_manifest: syncManifest });
    res.json({ ...result, kpis, all_vehicle_routing: listAllVehicleRoutingStates(), sync_manifest: syncManifest });
  });

  // Monitor Vehicle Routing Rules & Maintenance Lock APIs
  app.get('/api/vehicle-rules', (req: Request, res: Response) => {
    const bridgeId = req.query.bridge_id ? String(req.query.bridge_id) : BRIDGE_MODELS[0].bridge_id;
    res.json({
      vehicle_routing: getVehicleRoutingState(bridgeId),
      all_vehicle_routing: listAllVehicleRoutingStates(),
    });
  });

  app.put('/api/vehicle-rules', (req: Request, res: Response) => {
    const body = req.body && typeof req.body === 'object' ? req.body : {};
    const requestedBridge = String(body.bridge_id || BRIDGE_MODELS[0].bridge_id).trim();
    if (!BRIDGE_MODELS.some((b) => b.bridge_id === requestedBridge)) {
      return res.status(400).json({ error: 'Unknown bridge_id' });
    }
    const validModes = new Set<string>(['ALL_ALLOWED', 'LIGHT_ONLY', 'EMERGENCY_ONLY', 'NO_VEHICLES_CLOSED']);
    if (body.mode !== undefined && body.mode !== null && !validModes.has(String(body.mode))) {
      return res.status(400).json({ error: 'Invalid vehicle routing mode' });
    }
    const mode = body.mode ? (String(body.mode) as VehicleRoutingMode) : undefined;
    const maintenanceMode = typeof body.maintenance_mode === 'boolean' ? body.maintenance_mode : undefined;
    const clearOverride = Boolean(body.clear_override);
    const reason = typeof body.reason === 'string' ? body.reason.slice(0, 200) : undefined;

    const updated = applyManualVehicleRule({
      bridgeId: requestedBridge,
      mode,
      maintenance_mode: maintenanceMode,
      clear_override: clearOverride,
      reason,
    });
    return res.json({
      ok: true,
      vehicle_routing: updated,
      all_vehicle_routing: listAllVehicleRoutingStates(),
      sync_manifest: getSyncManifest(),
    });
  });

  // Organized Sync Root & Database Management Endpoints
  app.get('/api/sync-root', (_req: Request, res: Response) => {
    res.json({ manifest: getSyncManifest() });
  });

  app.get('/api/sync-root/file', (req: Request, res: Response) => {
    const relPath = String(req.query.path || '');
    const result = readSyncedFile(relPath);
    if (!result.ok) {
      return res.status(result.status).json({ error: result.error });
    }
    return res.json(result);
  });

  app.post('/api/sync-root/organize', (_req: Request, res: Response) => {
    const compacted = organizeAndCompactDatabase();
    const manifest = syncAllWorkspaceData();
    broadcastSse('sync_root_updated', { manifest });
    res.json({ ok: true, ...compacted, manifest });
  });

  // One-click HMAC-signed acknowledgment endpoint (from email/Telegram/WhatsApp links)
  app.get('/api/ack/one-click', (req: Request, res: Response) => {
    const token = String(req.query.token || '');
    const result = performOneClickAck(token, 'EMAIL_LINK');
    if (!result.ok) {
      return res.status(400).send(`<!doctype html><html><body style="font-family:sans-serif;padding:40px;max-width:560px;margin:0 auto;background:#0f172a;color:#f8fafc;">
        <h2 style="color:#f87171;">Acknowledgment Link Invalid</h2>
        <p>${escapeHtml(result.error || 'Unable to verify acknowledgment token.')}</p>
        <a href="/" style="color:#38bdf8;">Return to InfraGuard Console</a>
      </body></html>`);
    }
    const alert = result.alert!;
    return res.send(`<!doctype html><html><body style="font-family:sans-serif;padding:40px;max-width:600px;margin:0 auto;background:#0f172a;color:#f8fafc;">
      <div style="border:1px solid #1e293b;border-radius:12px;padding:28px;background:#111827;">
        <div style="color:#34d399;font-weight:700;font-size:13px;letter-spacing:0.06em;">INFRAGUARD SIGNED ACKNOWLEDGMENT</div>
        <h1 style="margin:8px 0 12px;font-size:22px;">${result.alreadyAcknowledged ? 'Alarm Already Acknowledged' : 'Alarm Acknowledged Successfully'}</h1>
        <p style="color:#cbd5e1;line-height:1.6;">Alert <strong>${escapeHtml(alert.alert_id)}</strong> (${escapeHtml(alert.cause)}) on zone <strong>${escapeHtml(alert.zone_id)}</strong> is now marked <strong>ACKNOWLEDGED</strong>. SLA escalation has been halted.</p>
        <a href="/" style="display:inline-block;margin-top:16px;padding:10px 18px;background:#0284c7;color:#fff;text-decoration:none;border-radius:8px;font-weight:600;">Open InfraGuard Command Center</a>
      </div>
    </body></html>`);
  });

  // Preview or dispatch CRITICAL ALARM card & GITAUTO batched digest
  app.post('/api/notifications/preview-card', (req: Request, res: Response) => {
    const alertId = String(req.body?.alert_id || '').trim();
    const alert = getAlertById(alertId);
    if (!alert) return res.status(404).json({ error: 'Alert not found' });
    const ackUrl = buildAckUrl(alert.alert_id, getSafeReqOrigin(req));
    return res.json({ alert, ackUrl, ...formatCriticalAlarmCard(alert, ackUrl) });
  });

  app.post('/api/notifications/send-alert', dispatchLimiter, async (req: Request, res: Response) => {
    const alertId = String(req.body?.alert_id || '').trim();
    const alert = getAlertById(alertId);
    if (!alert) return res.status(404).json({ error: 'Alert not found' });
    const rawProfile = req.body?.profile_mode ? String(req.body.profile_mode) : undefined;
    if (rawProfile && !VALID_PROFILE_MODES.has(rawProfile)) {
      return res.status(400).json({ error: 'Invalid profile_mode' });
    }
    const forceLive = Boolean(req.body?.force_live);
    const recipientOverride = req.body?.recipient ? String(req.body.recipient).trim() : undefined;
    if (recipientOverride && !isValidEmailAddress(recipientOverride)) {
      return res.status(400).json({ error: 'Invalid recipient email address' });
    }
    const logs = await dispatchAlertNotifications(alert, {
      profileOverride: rawProfile as ProfileMode | undefined,
      forceLive,
      recipientOverride,
      gmailAccessToken: getBearerToken(req),
      reqOrigin: getSafeReqOrigin(req),
    });
    return res.json({ logs });
  });

  app.get('/api/notifications/mailer-status', (_req: Request, res: Response) => {
        res.json({
          ...getMailerStatus(),
          demoSendEnabled: isDemoSendEnabled() && isSharedMailerConfigured(),
          emailOtpEnabled: isSharedMailerConfigured(),
        });
      });

    app.post('/api/notifications/send-realtime-test', dispatchLimiter, async (req: Request, res: Response) => {
      try {
        const gmailAccessToken = getBearerToken(req);
              const sessionUser = getUserFromSessionToken(getSessionTokenFromRequest(req));
              const sharedDemoEnabled =
                (isDemoSendEnabled() && isSharedMailerConfigured()) || Boolean(sessionUser);
              if (!gmailAccessToken && !sharedDemoEnabled) {
                return res.status(401).json({
                  ok: false,
                  needs_gmail_oauth: true,
                  error: 'Sign in with Google, continue with an email code, or set ENABLE_SHARED_DEMO_SEND=true with SMTP credentials configured.',
                });
              }

      const settings = getRoutingSettings();
      const recipient =
        String(req.body?.recipient || '').trim() ||
        settings.gmail_recipients.find((r) => r.trim().length > 0) ||
        settings.duplicate_test_gmail;
      if (!recipient || !isValidEmailAddress(recipient)) {
        return res.status(400).json({ ok: false, error: 'Valid recipient email address is required.' });
      }

      const reqOrigin = getSafeReqOrigin(req);
      let targetAlert = req.body?.alert_id ? getAlertById(String(req.body.alert_id)) : null;

      if (!targetAlert) {
        const requestedBridge = String(req.body?.bridge_id || BRIDGE_MODELS[0].bridge_id).trim();
        const bridgeId = BRIDGE_MODELS.some((b) => b.bridge_id === requestedBridge)
          ? requestedBridge
          : BRIDGE_MODELS[0].bridge_id;
        const pipelineRes = await runIngestionPipeline({
          source_mode: 'HARDWARE_MQTT',
          bridge_id: bridgeId,
          readings: [
            {
              sensor_id: 'SEN-06',
              raw_value: 4.92,
              anomaly_cause: 'Real-Time Vertical Deck Impact & Structural Load Alert (SEN-06)',
            },
          ],
          useAi: false,
          gmailAccessToken,
          reqOrigin,
          // The handler below sends the one explicit test email to the chosen recipient.
          skipNotificationDispatch: true,
        });
        targetAlert = pipelineRes.alerts[0] || listAlerts({ source_mode: 'ALL' })[0] || null;
        if (!targetAlert) {
          return res.status(500).json({ ok: false, error: 'Unable to create real-time alert record.' });
        }
        const alreadySentToRecipient = pipelineRes.notifications.some(
          (n) => n.channel === 'EMAIL' && n.recipient === recipient && n.status === 'SENT'
        );
        if (alreadySentToRecipient) {
          return res.json({
            ok: true,
            sentCount: pipelineRes.notifications.filter((n) => n.status === 'SENT').length,
            recipient,
            alert: targetAlert,
            logs: pipelineRes.notifications,
          });
        }
      }

      const logs = await dispatchAlertNotifications(targetAlert, {
        profileOverride: 'LIVE',
        forceLive: true,
        recipientOverride: recipient,
        gmailAccessToken,
        reqOrigin,
      });
      const sentCount = logs.filter((l) => l.channel === 'EMAIL' && l.status === 'SENT').length;
      const firstErr = logs.find((l) => l.channel === 'EMAIL' && l.status === 'FAILED' && l.error_message)?.error_message;
      const authError = Boolean(firstErr && /Gmail API (401|403)/.test(firstErr));
      return res.json({
        ok: sentCount > 0,
        auth_error: authError,
        sentCount,
        recipient,
        alert: targetAlert,
        logs,
        error: sentCount > 0 ? undefined : firstErr || 'Email delivery did not complete',
      });
    } catch (err: any) {
      return res.status(500).json({ ok: false, error: err?.message || 'Real-time mail dispatch failed' });
    }
  });

  app.post('/api/notifications/client-error', dispatchLimiter, (req: Request, res: Response) => {
    const rawRec = String(req.body?.recipient || DEFAULT_GMAIL_RECIPIENT).trim();
        const recipient = isValidEmailAddress(rawRec) ? rawRec : DEFAULT_GMAIL_RECIPIENT;
    const errorMessage = String(req.body?.error_message || 'Unknown client OAuth failure').slice(0, 400);
    const log = insertNotificationLog({
      delivery_id: `DLV-${Date.now()}-${Math.floor(Math.random() * 10000)}`,
      alert_id: req.body?.alert_id ? String(req.body.alert_id).slice(0, 64) : null,
      digest_id: null,
      profile_mode: 'LIVE',
      channel: 'EMAIL',
      recipient,
      status: 'FAILED',
      attempts: 1,
      last_attempt_at: new Date().toISOString(),
      error_message: errorMessage,
      payload_preview: 'Browser Gmail OAuth pre-dispatch failure',
    });
    res.json({ ok: true, log });
  });

  app.post('/api/auth/session', authLimiter, async (req: Request, res: Response) => {
    const accessToken = getBearerToken(req);
    if (!accessToken) {
      return res.status(401).json({ error: 'Missing Google access token.' });
    }

    try {
      const googleRes = await fetch('https://www.googleapis.com/oauth2/v3/userinfo', {
        headers: { Authorization: `Bearer ${accessToken}` },
        signal: AbortSignal.timeout(8000),
      });
      if (!googleRes.ok) {
        return res.status(401).json({ error: 'Google sign-in could not be verified. Sign in again.' });
      }
      const profile = (await googleRes.json()) as {
        sub?: string;
        email?: string;
        email_verified?: boolean;
        name?: string;
        picture?: string;
      };
      if (!profile?.email || typeof profile.email !== 'string') {
        return res.status(400).json({ error: 'Google profile did not include an email address.' });
      }

      let user;
      try {
        user = upsertGoogleUser({
          sub: profile.sub,
          email: profile.email,
          email_verified: Boolean(profile.email_verified),
          name: profile.name,
          picture: profile.picture,
        });
      } catch {
        return res.status(500).json({ error: 'Could not save the account to the database.' });
      }
      return res.json({ user });
    } catch {
      return res.status(502).json({ error: 'Could not verify the Google sign-in. Please try again.' });
    }
  });

  app.post('/api/auth/email/otp/send', authLimiter, async (req: Request, res: Response) => {
    const result = await sendEmailOtp(String(req.body?.email || ''));
    if (!result.ok) {
      return res.status(result.retryAfterSeconds ? 429 : 400).json({
        ok: false,
        error: result.error || 'Could not send the sign-in code.',
        retry_after_seconds: result.retryAfterSeconds,
      });
    }
    return res.json({ ok: true });
  });

  app.post('/api/auth/email/otp/verify', authLimiter, (req: Request, res: Response) => {
    const result = verifyEmailOtp(String(req.body?.email || ''), String(req.body?.code || ''));
    if (!result.ok || !result.user) {
      return res.status(401).json({ ok: false, error: result.error || 'Invalid code.' });
    }
    const { token, expiresAt } = createSessionForUser(result.user);
        const secure = process.env.NODE_ENV === 'production' || Boolean(req.secure);
    res.cookie('ig_session', token, {
      httpOnly: true,
      sameSite: 'lax',
      secure,
      path: '/',
      maxAge: 7 * 24 * 60 * 60 * 1000,
    });
    return res.json({ ok: true, user: result.user, expires_at: expiresAt });
  });

  app.get('/api/auth/me', (req: Request, res: Response) => {
    const user = getUserFromSessionToken(getSessionTokenFromRequest(req));
    return res.json({
      user: user
              ? {
                  id: user.id,
                  email: user.email,
                  display_name: user.display_name,
                  provider: user.provider,
                  email_verified: user.email_verified,
                  role: req.igUser?.role || 'VIEWER',
                }
              : null,
    });
  });

  app.post('/api/auth/logout', (req: Request, res: Response) => {
        destroySession(getSessionTokenFromRequest(req));
        const secure = process.env.NODE_ENV === 'production' || Boolean(req.secure);
        res.clearCookie('ig_session', { httpOnly: true, sameSite: 'lax', secure, path: '/' });
        return res.json({ ok: true });
      });

    // Admin console: encrypted vault (masked reads), feature flags, audit log, status.
    app.get('/api/admin/vault', requireAdmin, (_req: Request, res: Response) => {
      if (!getFlag('vault_rbac')) return res.status(503).json({ error: 'vault_rbac is disabled' });
      res.json({ entries: listVaultEntries(), count: countVaultEntries() });
    });

    app.post('/api/admin/vault', requireAdmin, (req: Request, res: Response) => {
      if (!getFlag('vault_rbac')) return res.status(503).json({ error: 'vault_rbac is disabled' });
      try {
        const entry = putVaultEntry({
          service: String(req.body?.service || ''),
          account: String(req.body?.account || ''),
          secret: String(req.body?.secret ?? ''),
          note: req.body?.note ? String(req.body.note) : undefined,
        });
        addAuditLog(req.igUser?.email || 'admin', 'vault.put', `${entry.service}:${entry.account}`, 'OK', {
          id: entry.id,
          hint: entry.hint,
        });
        res.status(201).json(entry);
      } catch (error) {
        addAuditLog(req.igUser?.email || 'admin', 'vault.put', String(req.body?.service || '?'), 'ERROR', {
          message: (error as Error).message,
        });
        res.status(400).json({ error: (error as Error).message });
      }
    });

    app.delete('/api/admin/vault/:id', requireAdmin, (req: Request, res: Response) => {
      if (!getFlag('vault_rbac')) return res.status(503).json({ error: 'vault_rbac is disabled' });
      const ok = deleteVaultEntry(String(req.params.id));
      if (!ok) return res.status(404).json({ error: 'Vault entry not found' });
      addAuditLog(req.igUser?.email || 'admin', 'vault.delete', String(req.params.id), 'OK', {});
      res.json({ ok: true });
    });

    app.get('/api/admin/audit', requireAdmin, (req: Request, res: Response) => {
      const limit = Math.min(200, Math.max(1, Number(req.query.limit) || 50));
      res.json({ entries: listAuditLogs(limit) });
    });

    app.get('/api/admin/flags', requireAdmin, (_req: Request, res: Response) => {
      res.json({ flags: listFlags() });
    });

    app.get('/api/admin/auxiliary-ml/status', requireAdmin, (_req: Request, res: Response) => {
      res.json(auxiliaryModelConfig());
    });

    app.post('/api/auxiliary-ml/:model', requireAdmin, async (req: Request, res: Response) => {
      await proxyAuxiliaryInference(req, res);
    });

    app.put('/api/admin/flags', requireAdmin, (req: Request, res: Response) => {
      const incoming = req.body?.flags as Record<string, unknown> | undefined;
      if (!incoming || typeof incoming !== 'object') {
        return res.status(400).json({ error: 'flags object required' });
      }
      const updated: Record<string, boolean> = {};
      try {
        for (const [key, value] of Object.entries(incoming)) {
          if (typeof value !== 'boolean') {
            return res.status(400).json({ error: `flag ${key} must be a boolean` });
          }
          setFlag(key, value);
          updated[key] = value;
        }
      } catch (error) {
        return res.status(400).json({ error: (error as Error).message });
      }
      addAuditLog(req.igUser?.email || 'admin', 'flags.update', 'feature_flags', 'OK', updated);
      res.json({ flags: listFlags() });
    });

    app.get('/api/admin/status', requireAdmin, (_req: Request, res: Response) => {
        res.json({
          flags: listFlags(),
          vault_entries: countVaultEntries(),
          pubsub: getPubSubMode(),
          audit_tail: listAuditLogs(5),
          uptime_seconds: Math.round(process.uptime()),
        });
      });

      app.get('/api/admin/shadow/status', requireAdmin, (_req: Request, res: Response) => {
        res.json({ enabled: Boolean(shadowSync), status: shadowSync?.getStatus() ?? null });
      });

      app.get('/api/admin/mesh', requireAdmin, (_req: Request, res: Response) => {
        res.json(meshStatus());
      });

      app.post('/api/admin/mesh/simulate-cutoff', requireAdmin, async (req: Request, res: Response) => {
                    console.log('[mesh-route] starting simulateMasterCutoff');
                    const result = await simulateMasterCutoff();
                    console.log('[mesh-route] result:', JSON.stringify(result));
                    addAuditLog(
                      req.igUser?.email || 'admin',
                      'mesh.simulate_cutoff',
                      'NODE-Z5-BASE',
                      result.elected ? 'OK' : 'NO_ELECTION',
                      result
                    );
                    res.json({ result, mesh: meshStatus() });
                  });

      app.post('/api/admin/mesh/flush', requireAdmin, (req: Request, res: Response) => {
        const flushed = flushOverrides();
        addAuditLog(req.igUser?.email || 'admin', 'mesh.flush', 'override_inbox', 'OK', flushed);
        res.json({ flushed, remaining: flushed.remaining, mesh: meshStatus() });
      });

      app.post('/api/admin/mesh/restore-master', requireAdmin, async (req: Request, res: Response) => {
              const result = await restoreMaster();
        addAuditLog(req.igUser?.email || 'admin', 'mesh.restore_master', 'NODE-Z5-BASE', 'OK', result);
        res.json({ result, mesh: meshStatus() });
      });

      app.post('/api/admin/mesh/nodes/:id/beacon', requireAdmin, (req: Request, res: Response) => {
        const node = recordBeacon(String(req.params.id), {
          cellular_up: req.body?.cellular_up,
          battery_pct: req.body?.battery_pct,
          rssi: req.body?.rssi,
        });
        if (!node) return res.status(404).json({ error: 'Unknown mesh node' });
        res.json({ ok: true, node });
              });

              // Simulated 5-node multi-node twin (live view public; controls admin-only, flag-gated)
              app.get('/api/twin/status', (_req: Request, res: Response) => {
                res.json(getTwinStatus());
              });
              app.post('/api/twin/control', requireAdmin, (req: Request, res: Response) => {
                const body = req.body && typeof req.body === 'object' ? req.body : {};
                void handleTwinControl(body as Record<string, unknown>)
                  .then((result) => res.json(result))
                  .catch((e) => res.status(500).json({ error: (e as Error).message }));
              });

            app.get('/api/llm/status', requireAuth, async (_req: Request, res: Response) => {
        res.json(await getLLMStatus());
      });

      app.get('/api/mesh/status', requireAuth, (_req: Request, res: Response) => {
        res.json(meshStatus());
      });

      app.post('/api/mesh/beacon', (req: Request, res: Response) => {
              const verified = verifyDeviceToken(getBearerToken(req));
              if (!verified) return res.status(401).json({ error: 'Valid device JWT required' });
              const node = recordBeacon(verified.sub, {
                cellular_up: req.body?.cellular_up,
                battery_pct: req.body?.battery_pct,
                rssi: req.body?.rssi,
              });
              if (!node) return res.status(404).json({ error: 'Unknown mesh node' });
              res.json({ ok: true, node });
            });

            app.get('/api/mesh/state', (req: Request, res: Response) => {
              const bridgeId = normalizeBridgeId(req.query.bridge_id ? String(req.query.bridge_id) : undefined);
              const packetLimit = Math.min(200, Math.max(10, Number(req.query.packet_limit) || 50));
              const eventLimit = Math.min(120, Math.max(10, Number(req.query.event_limit) || 40));
              res.json(getMeshSnapshot(bridgeId, { packetLimit, eventLimit }));
            });

            app.post('/api/mesh/base-station', ingestLimiter, (req: Request, res: Response) => {
              try {
                const bridgeId = normalizeBridgeId(req.body?.bridge_id ? String(req.body.bridge_id) : undefined);
                if (typeof req.body?.online !== 'boolean') {
                  return res.status(400).json({ ok: false, error: 'Boolean "online" field is required.' });
                }
                const rawCause = req.body?.cause ? String(req.body.cause).trim() : undefined;
                if (rawCause && !VALID_FAULT_CAUSES.has(rawCause)) {
                  return res.status(400).json({ ok: false, error: 'Invalid network fault cause.' });
                }
                const cause = rawCause as MeshFaultCause | undefined;
                const detail = typeof req.body?.detail === 'string' ? req.body.detail.slice(0, 260) : undefined;
                const immediateFlush = Boolean(req.body?.immediate_flush);
                const user = getUserFromSessionToken(getSessionTokenFromRequest(req));
                const actor = user?.email || 'Operator';

                let snapshot = setBaseStationStatus(bridgeId, req.body.online, {
                  cause,
                  detail,
                  actor,
                  immediateFlush,
                });

                if (!req.body.online && Boolean(req.body?.emit_probe)) {
                  const probeNodes: Array<{ nodeId: string; sensorId: string }> = [
                    { nodeId: 'NODE-Z1', sensorId: 'SEN-01' },
                    { nodeId: 'NODE-Z3', sensorId: 'SEN-06' },
                    { nodeId: 'NODE-Z6', sensorId: 'SEN-09' },
                  ];
                  for (const p of probeNodes) {
                    try {
                      const sent = sendTestMeshPacket(bridgeId, p);
                      snapshot = sent.snapshot;
                    } catch {
                      // Skip offline nodes
                    }
                  }
                }

                return res.json({ ok: true, snapshot, sync_manifest: getSyncManifest() });
              } catch (err: any) {
                return res.status(400).json({ ok: false, error: err?.message || 'Unable to update base station state.' });
              }
            });

            app.post('/api/mesh/sub-master', ingestLimiter, (req: Request, res: Response) => {
              try {
                const bridgeId = normalizeBridgeId(req.body?.bridge_id ? String(req.body.bridge_id) : undefined);
                const rawNode = req.body?.node_id;
                const nodeId = rawNode === null || rawNode === undefined || rawNode === '' ? null : String(rawNode).trim().slice(0, 32);
                const user = getUserFromSessionToken(getSessionTokenFromRequest(req));
                const snapshot = setSubstituteMasterOverride(bridgeId, nodeId, user?.email || 'Operator');
                return res.json({ ok: true, snapshot, sync_manifest: getSyncManifest() });
              } catch (err: any) {
                return res.status(400).json({ ok: false, error: err?.message || 'Unable to update substitute master.' });
              }
            });

            app.post('/api/mesh/weather-auto', ingestLimiter, (req: Request, res: Response) => {
              const bridgeId = normalizeBridgeId(req.body?.bridge_id ? String(req.body.bridge_id) : undefined);
              const enabled = Boolean(req.body?.enabled);
              const snapshot = setWeatherAutoFailover(bridgeId, enabled);
              return res.json({ ok: true, snapshot });
            });

            app.post('/api/mesh/packet/test', ingestLimiter, (req: Request, res: Response) => {
              try {
                const bridgeId = normalizeBridgeId(req.body?.bridge_id ? String(req.body.bridge_id) : undefined);
                const sensorId = req.body?.sensor_id ? String(req.body.sensor_id).trim().slice(0, 32) : undefined;
                const nodeId = req.body?.node_id ? String(req.body.node_id).trim().slice(0, 32) : undefined;
                const summary = req.body?.summary ? String(req.body.summary).trim().slice(0, 140) : undefined;
                const result = sendTestMeshPacket(bridgeId, { sensorId, nodeId, summary });
                return res.json({ ok: true, ...result });
              } catch (err: any) {
                return res.status(400).json({ ok: false, error: err?.message || 'Unable to emit test LoRaWAN packet.' });
              }
            });

            app.get('/api/mesh/packet/:packetId/verify', (req: Request, res: Response) => {
              const result = verifyStoredMeshPacket(String(req.params.packetId || ''));
              if (!result.ok) {
                return res.status(404).json(result);
              }
              return res.json(result);
            });

            // Substitute-master ingest path: device JWT + X-Epoch-Id, idempotent, priority-0 fast lane.
      app.post('/api/telemetry/override', ingestLimiter, (req: Request, res: Response) => {
        if (!getFlag('multi_node_failover')) return res.status(503).json({ error: 'multi_node_failover is disabled' });
        const rawEpoch = Number(req.headers['x-epoch-id'] || 0);
        const epochHeader = Number.isFinite(rawEpoch) && rawEpoch > 0 ? rawEpoch : null;
        const result = handleOverride(req.body, { token: getBearerToken(req), epochHeader });
        res.status(result.status).json(result.body);
      });

    app.post('/api/notifications/digest', dispatchLimiter, async (req: Request, res: Response) => {
    const rawSource = String(req.body?.source_mode || 'ALL');
    const sourceFilter = rawSource === 'ALL' || VALID_SOURCE_MODES.has(rawSource)
      ? (rawSource as SourceMode | 'ALL')
      : 'ALL';
    const sendLive = Boolean(req.body?.send_live);
    const reqOrigin = getSafeReqOrigin(req);

    if (!req.body?.dispatch) {
      const alerts = listAlerts({ source_mode: sourceFilter }).slice(0, 20);
      return res.json(formatBatchedDigest(alerts, sourceFilter, reqOrigin));
    }

    const result = await dispatchBatchedDigest({
      sourceFilter,
      gmailAccessToken: getBearerToken(req),
      reqOrigin,
      sendLive,
    });
    const failedLogs = result.logs.filter((l) => l.status === 'FAILED');
    const firstErr = failedLogs.find((l) => l.error_message)?.error_message;
    const authError = Boolean(firstErr && /Gmail API (401|403)/.test(firstErr));
    const sentCount = result.logs.filter((l) => l.status === 'SENT').length;
    return res.json({
      ...result,
      ok: sendLive ? sentCount > 0 || result.logs.length === 0 : true,
      auth_error: authError,
      error: failedLogs.length > 0 && sentCount === 0 ? firstErr || 'Digest dispatch failed' : undefined,
    });
  });

  app.get('/api/notifications/logs', (_req: Request, res: Response) => {
    res.json({ logs: listNotificationLogs(120) });
  });

  // SLA Escalation & Retry Sweep
  app.post('/api/automation/sweep', dispatchLimiter, async (_req: Request, res: Response) => {
    const summary = await runEscalationAndRetrySweep();
    res.json(summary);
  });

  // Compliance Reports & Schema Export
  app.post('/api/compliance/export', exportLimiter, (req: Request, res: Response) => {
    const rawSource = String(req.body?.source_mode || 'ALL');
    if (rawSource !== 'ALL' && !VALID_SOURCE_MODES.has(rawSource)) {
      return res.status(400).json({ error: 'Invalid source_mode' });
    }
    const rawFormat = String(req.body?.format || 'CSV').toUpperCase();
    if (!VALID_FORMATS.has(rawFormat)) {
      return res.status(400).json({ error: 'Invalid export format' });
    }
    const source_mode = rawSource as SourceMode | 'ALL';
    const zone_filter = String(req.body?.zone_filter || 'ALL').slice(0, 64);
    const format = rawFormat as ReportFormat;
    const period_hours = Math.min(720, Math.max(1, Number(req.body?.period_hours) || 24));

    const generated = generateComplianceReport({ source_mode, zone_filter, format, period_hours });
    res.json(generated);
  });

  app.get('/api/compliance/reports', (_req: Request, res: Response) => {
    res.json({ reports: listComplianceReports(50) });
  });

  app.get('/api/schema/postgres', (_req: Request, res: Response) => {
    res.json({ sql: POSTGRES_COMPATIBLE_SCHEMA_SQL });
  });

  app.get('/api/automation/templates', (req: Request, res: Response) => {
    res.json(getAutomationTemplates(getSafeReqOrigin(req)));
  });

  // Unified Connection Health Matrix & Safe One-Click Testers
  app.get('/api/connections/status', (_req: Request, res: Response) => {
    const settings = getRoutingSettings();
    const mqttStatus = getMqttStatus();
    const manifest = getSyncManifest();
    const dbSummary = getDatabaseOrganizationSummary();
    const geminiConfigured = Boolean(process.env.GEMINI_API_KEY && process.env.GEMINI_API_KEY !== 'MY_GEMINI_API_KEY');

    res.json({
      checked_at: new Date().toISOString(),
      sse_clients: getSseClientCount(),
      sqlite: {
        ok: true,
        wal_enabled: true,
        rows_total:
          dbSummary.telemetry_rows +
          dbSummary.alerts_rows +
          dbSummary.acknowledgments_rows +
          dbSummary.notifications_rows,
        sync_files: manifest.total_files,
        last_synced_at: manifest.last_synced_at,
      },
      mqtt: mqttStatus,
      telegram: {
        token_configured: false,
        chat_id_set: Boolean(settings.telegram_chat_id.trim()),
        dry_run: true,
      },
      whatsapp: {
        webhook_configured: false,
        webhook_policy_safe: true,
        target_set: Boolean(settings.whatsapp_target.trim()),
        dry_run: true,
      },
      gemini: {
        configured: geminiConfigured,
        fallback_active: !geminiConfigured,
      },
      webhook_secret_required: false,
    });
  });

  app.post('/api/connections/test', dispatchLimiter, async (req: Request, res: Response) => {
    const channel = String(req.body?.channel || '').toLowerCase();
    const settings = getRoutingSettings();
    const reqOrigin = getSafeReqOrigin(req);

    if (channel === 'nodered_loopback') {
      const result = await runIngestionPipeline({
        source_mode: 'HARDWARE_MQTT',
        bridge_id: BRIDGE_MODELS[0].bridge_id,
        raw_line: 'TEMP:27.4,HUM:64.2,RAIN:1008,AX:0.16,AY:0.14,AZ:0.24',
        useAi: false,
        reqOrigin,
      });
      return res.json({
        ok: true,
        channel,
        detail: `Loopback packet calibrated (${result.readings.length} sensors), persisted to SQLite & synced to ${result.sync_manifest.total_files} files.`,
      });
    }

    if (channel === 'sync_root') {
      const compacted = organizeAndCompactDatabase();
      const manifest = syncAllWorkspaceData();
      broadcastSse('sync_root_updated', { manifest });
      return res.json({
        ok: true,
        channel,
        detail: `Database compacted & ${manifest.total_files} files synced to ${manifest.root_folder}/ (${compacted.dbSummary.telemetry_rows} telemetry rows).`,
      });
    }

    if (channel === 'mqtt') {
      const targetUrl = String(req.body?.mqtt_broker_url ?? settings.mqtt_broker_url ?? '').trim();
      const targetTopic = String(req.body?.mqtt_topic ?? settings.mqtt_topic ?? 'infraguard/sensors').trim() || 'infraguard/sensors';
      if (!targetUrl) {
        return res.json({
          ok: true,
          channel,
          mqtt_status: getMqttStatus(),
          detail: 'MQTT bridge active in simulated/demo mode (no external broker configured).',
        });
      }
      const status = connectMqttBridge(targetUrl, targetTopic);
      return res.json({
        ok: !status.last_error,
        channel,
        mqtt_status: status,
        detail: status.last_error
          ? status.last_error
          : status.connected
          ? `Connected to ${status.broker_url} (${status.topic}).`
          : `Connection initiated to ${status.broker_url}; check broker reachability if it remains in standby.`,
      });
    }

    if (channel === 'telegram') {
      const chatTarget = settings.telegram_chat_id.trim() || 'telegram-ops-demo';
      await sendTelegramMessage(
        chatTarget,
        `InfraGuard Simulated Check (${new Date().toISOString()}) — Bridge channel healthy.`
      );
      return res.json({
        ok: true,
        channel,
        detail: `Simulated/Demo Telegram alert logged for "${chatTarget}".`,
      });
    }

    if (channel === 'whatsapp') {
      const waTarget = settings.whatsapp_target.trim() || 'whatsapp-bridge-demo';
      await sendWhatsAppWebhook(waTarget, {
        type: 'connection_test',
        timestamp: new Date().toISOString(),
        message: 'InfraGuard Simulated Check — Bridge channel healthy.',
      });
      return res.json({
        ok: true,
        channel,
        detail: `Simulated/Demo WhatsApp alert logged for "${waTarget}".`,
      });
    }

    return res.status(400).json({ ok: false, error: 'Unsupported connection test channel' });
  });

  // Settings & MQTT Broker Bridge
  app.get('/api/settings', (_req: Request, res: Response) => {
    const settings = getRoutingSettings();
    const mqttStatus = getMqttStatus();
    settings.mqtt_connected = mqttStatus.connected;
    res.json({ settings, mqtt_status: mqttStatus });
  });

  app.put('/api/settings', (req: Request, res: Response) => {
    const body = req.body && typeof req.body === 'object' ? req.body : {};
    const patch: Record<string, any> = {};
    if (typeof body.dry_run === 'boolean') patch.dry_run = body.dry_run;
    if (Array.isArray(body.gmail_recipients)) {
      const cleaned = [0, 1, 2].map((idx) => {
        const val = String(body.gmail_recipients[idx] || '').trim().slice(0, 120);
        return val && !isValidEmailAddress(val) ? '' : val;
      });
      patch.gmail_recipients = cleaned;
    }
    if (typeof body.escalation_gmail === 'string') {
      const v = body.escalation_gmail.trim().slice(0, 120);
      if (v && !isValidEmailAddress(v)) return res.status(400).json({ error: 'Invalid escalation_gmail address' });
      patch.escalation_gmail = v;
    }
    if (typeof body.duplicate_test_gmail === 'string') {
      const v = body.duplicate_test_gmail.trim().slice(0, 120);
      if (v && !isValidEmailAddress(v)) return res.status(400).json({ error: 'Invalid duplicate_test_gmail address' });
      patch.duplicate_test_gmail = v;
    }
    if (typeof body.telegram_chat_id === 'string') patch.telegram_chat_id = body.telegram_chat_id.trim().slice(0, 80);
    if (typeof body.whatsapp_target === 'string') patch.whatsapp_target = body.whatsapp_target.trim().slice(0, 80);
    if (body.dedupe_cooldown_sec !== undefined) {
      patch.dedupe_cooldown_sec = Math.min(86400, Math.max(10, Number(body.dedupe_cooldown_sec) || 300));
    }
    if (body.sla_critical_minutes !== undefined) {
      patch.sla_critical_minutes = Math.min(1440, Math.max(1, Number(body.sla_critical_minutes) || 15));
    }
    if (body.sla_warning_minutes !== undefined) {
      patch.sla_warning_minutes = Math.min(2880, Math.max(5, Number(body.sla_warning_minutes) || 60));
    }
    if (typeof body.mqtt_broker_url === 'string') {
      const url = body.mqtt_broker_url.trim().slice(0, 240);
      if (url && !/^(mqtt|mqtts|ws|wss):\/\//i.test(url)) {
        return res.status(400).json({ error: 'MQTT Broker URL must use mqtt://, mqtts://, ws://, or wss://' });
      }
      patch.mqtt_broker_url = url;
    }
    if (typeof body.mqtt_topic === 'string') patch.mqtt_topic = body.mqtt_topic.trim().slice(0, 120) || 'infraguard/sensors';
    if (typeof body.rain_adc_inverted === 'boolean') patch.rain_adc_inverted = body.rain_adc_inverted;

    const updated = updateRoutingSettings(patch);
    if (body.reconnect_mqtt) {
      connectMqttBridge(updated.mqtt_broker_url, updated.mqtt_topic);
    }
    const mqttStatus = getMqttStatus();
    updated.mqtt_connected = mqttStatus.connected;
    res.json({ settings: updated, mqtt_status: mqttStatus });
  });

  app.post('/api/hardware/mqtt-connect', (req: Request, res: Response) => {
    const brokerUrl = String(req.body?.mqtt_broker_url || '').trim().slice(0, 240);
    const topic = String(req.body?.mqtt_topic || 'infraguard/sensors').trim().slice(0, 120) || 'infraguard/sensors';
    if (brokerUrl && !/^(mqtt|mqtts|ws|wss):\/\//i.test(brokerUrl)) {
      return res.status(400).json({ error: 'Broker URL must start with mqtt://, mqtts://, ws://, or wss://' });
    }
    updateRoutingSettings({ mqtt_broker_url: brokerUrl, mqtt_topic: topic });
    const status = connectMqttBridge(brokerUrl, topic);
    res.json({ mqtt_status: status });
  });

  const isVercel = Boolean(process.env.VERCEL);

  // Periodic SLA escalation & retry queue check every 30s (standalone server only)
  if (!isVercel) {
    setInterval(() => {
      runEscalationAndRetrySweep().catch(() => {});
    }, 30_000);
  }

  // Auto-connect MQTT if configured in env/settings (skip long-lived socket on serverless)
  const initialSettings = getRoutingSettings();
  if (!isVercel && initialSettings.mqtt_broker_url) {
    connectMqttBridge(initialSettings.mqtt_broker_url, initialSettings.mqtt_topic);
  }

  // Initial sync of organized database & sensor files into infraguard_data/
    syncAllWorkspaceData();
    if (isDurableDatabaseConfigured()) await persistDurableSnapshot();

    // ML model registry, inference, verification report and predictions
    registerMlRoutes(app);

    // Mount Vite middleware in dev, or static dist in standalone production
  const isProd = process.env.NODE_ENV === 'production';
  if (!isVercel) {
    if (!isProd) {
      const { createServer: createViteServer } = await import('vite');
      const vite = await createViteServer({
        server: { middlewareMode: true },
        appType: 'spa',
      });
      app.use(vite.middlewares);
    } else {
      const distDir = path.join(process.cwd(), 'dist');
      app.use(express.static(distDir));
      app.use('/api', (_req, res) => {
        res.status(404).json({ error: 'API route not found' });
      });
      app.get('*', (_req, res) => {
        res.sendFile(path.join(distDir, 'index.html'));
      });
    }
  }

  return app;
}

const isMainModule = Boolean(
  process.argv[1] && path.resolve(process.argv[1]) === fileURLToPath(import.meta.url)
);

function startAuxiliaryInference(): void {
  if (process.env.INFRAGUARD_AUX_LOCAL === '0') return;
  const serviceDir = path.resolve(process.cwd(), 'ml_service');
  const moduleDir = path.join(serviceDir, 'ml_engine');
  if (!existsSync(path.join(moduleDir, 'real_data_http.py'))) return;

  const python = process.env.PYTHON_CMD || 'python3';
  const port = process.env.AUXILIARY_ML_LOCAL_PORT || '8101';
  const child = spawn(
    python,
    ['-m', 'ml_engine.real_data_http', '--host', '127.0.0.1', '--port', port],
    {
      cwd: serviceDir,
      env: {
        ...process.env,
        INFRAGUARD_REAL_DATA_MODELS: '1',
        HOST: '127.0.0.1',
        PORT: port,
      },
      stdio: ['ignore', 'pipe', 'pipe'],
    },
  );

  child.stdout?.on('data', (chunk) => process.stdout.write(`[aux-ml] ${chunk}`));
  child.stderr?.on('data', (chunk) => process.stderr.write(`[aux-ml] ${chunk}`));
  child.on('exit', (code, signal) => {
    console.warn(`[aux-ml] inference service exited code=${code} signal=${signal}`);
  });
  console.log(`[aux-ml] local inference service starting on 127.0.0.1:${port}`);
}

if (isMainModule && !process.env.VERCEL) {
  startAuxiliaryInference();
    startMlSupervisor();
    createApp()
    .then((app) => {
      const PORT = Number(process.env.PORT) || 3000;
      app.listen(PORT, '0.0.0.0', () => {
        console.log(`InfraGuard full-stack server running on http://0.0.0.0:${PORT}`);
      });
    })
    .catch((err) => {
      console.error('Failed to start InfraGuard server:', err);
      process.exit(1);
    });
}
