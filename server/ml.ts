import fs from 'fs';
import path from 'path';
import { spawn, spawnSync } from 'child_process';
import type { ChildProcess } from 'child_process';
import type { Request, Response } from 'express';

const ROOT = process.cwd();
const MODELS_DIR = path.join(ROOT, 'models', 'exported');
const ML_ENGINE_DIR = path.join(ROOT, 'ml_engine');
const DATASET_MANIFEST_PATH = path.join(ROOT, 'data', 'processed', 'dataset_manifest.json');
const PARQUET_PATH = path.join(ROOT, 'data', 'processed', 'infraguard_verified_synth.parquet');
const VERIFICATION_PATH = path.join(ROOT, 'reports', 'ml_verification', 'verification_report.json');
const PREDICTIONS_CSV_PATH = path.join(ROOT, 'reports', 'ml_verification', 'test_predictions_verified.csv');
const WINDOW_SERVICE = path.join(ML_ENGINE_DIR, 'window_service.py');
const PORT = process.env.WINDOW_SERVICE_PORT || '8102';
const BASE_URL = `http://127.0.0.1:${PORT}`;

let mlChild: ChildProcess | null = null;
let mlReady = false;
let mlReadyPromise: Promise<boolean> | null = null;

function readJson<T>(filePath: string): T | null {
  try {
    return JSON.parse(fs.readFileSync(filePath, 'utf8')) as T;
  } catch {
    return null;
  }
}

function pythonExecutable(): string | null {
  const candidates = [
    process.env.PYTHON_CMD,
    process.platform === 'win32'
      ? path.join(ROOT, '.venv', 'Scripts', 'python.exe')
      : path.join(ROOT, '.venv', 'bin', 'python'),
    'python3',
    'python',
  ].filter((value): value is string => Boolean(value));

  for (const candidate of candidates) {
    try {
      const probe = spawnSync(candidate, ['--version'], { encoding: 'utf8', timeout: 5_000 });
      if (probe.status === 0) return candidate;
    } catch {
      // try the next interpreter
    }
  }
  return null;
}

async function waitForHealth(timeoutMs: number): Promise<boolean> {
  const deadline = Date.now() + timeoutMs;
  while (Date.now() < deadline) {
    try {
      const response = await fetch(`${BASE_URL}/health`, { signal: AbortSignal.timeout(750) });
      if (response.ok) return true;
    } catch {
      // service not listening yet
    }
    await new Promise((resolve) => setTimeout(resolve, 250));
  }
  return false;
}

export function startMlService(): Promise<boolean> {
  if (mlReadyPromise) return mlReadyPromise;

  mlReadyPromise = (async () => {
    if (process.env.ML_SERVICE_DISABLED === '1') return false;
    if (!fs.existsSync(WINDOW_SERVICE)) {
      console.warn('[ml] ml_engine/window_service.py not found; inference disabled');
      return false;
    }

    const python = pythonExecutable();
    if (!python) {
      console.warn('[ml] no Python interpreter found; run scripts/install_ml_deps.mjs or install numpy/onnxruntime/pandas');
      return false;
    }

    mlChild = spawn(python, [WINDOW_SERVICE], {
      cwd: ML_ENGINE_DIR,
      env: { ...process.env, WINDOW_SERVICE_PORT: PORT },
      stdio: ['ignore', 'pipe', 'pipe'],
    });

    mlChild.stdout?.on('data', (chunk) => process.stdout.write(`[ml] ${chunk}`));
    mlChild.stderr?.on('data', (chunk) => process.stderr.write(`[ml] ${chunk}`));
    mlChild.on('exit', (code, signal) => {
      mlReady = false;
      console.warn(`[ml] window inference service exited code=${code} signal=${signal}`);
    });

    mlReady = await waitForHealth(20_000);
    if (mlReady) {
      console.log(`[ml] window inference service ready on 127.0.0.1:${PORT}`);
    } else {
      console.warn('[ml] window inference service did not become ready; /api/ml/predict will return 503');
    }
    return mlReady;
  })();

  return mlReadyPromise;
}

export type MLStatus = {
  ok: boolean;
  generated_at: string;
  model: any | null;
  dataset: any | null;
  verification: { verified: boolean; draft: boolean; verdict: string; summary: { checks_passed: number; checks_total: number } } | null;
  service: { ready: boolean; port: string; backend: string; script: string };
  models: Array<Record<string, any>>;
};

export async function getMlStatus(): Promise<MLStatus> {
  const metrics = readJson<any>(path.join(MODELS_DIR, 'model_metrics.json'));
  const dataset = readJson<any>(DATASET_MANIFEST_PATH);
  const verification = readJson<any>(VERIFICATION_PATH);

  return {
    ok: true,
    generated_at: new Date().toISOString(),
    model: metrics,
    dataset,
    verification: verification
      ? {
          verified: Boolean(verification.verified),
          draft: Boolean(verification.draft),
          verdict: String(verification.verdict || ''),
          summary: verification.summary || { checks_passed: 0, checks_total: 0 },
        }
      : null,
    service: {
      ready: mlReady,
      port: PORT,
      backend: 'onnx_window_service',
      script: 'ml_engine/window_service.py',
    },
    models: [
      {
        name: 'Fault classifier',
        file: 'fault_classifier.onnx',
        backend: 'LightGBM → ONNX',
        inputs: 91,
        outputs: 6,
        metrics: metrics?.classifier || null,
      },
      {
        name: 'ST-GAE autoencoder',
        file: 'st_gae.onnx',
        backend: 'GATv2-style attention + temporal conv',
        inputs: '32 × 5 × 8',
        outputs: '32 × 5 × 8',
        metrics: metrics?.st_gae || null,
      },
      {
        name: 'TTM forecaster',
        file: 'ttm_forecaster.onnx',
        backend: 'Compact strided TCN',
        inputs: '512 × 4',
        outputs: '64 × 2',
        metrics: metrics?.forecaster || null,
      },
    ],
  };
}

export type MLPrediction =
  | {
      ok: true;
      backend: 'onnx_window_service';
      prediction: string;
      class_id: number;
      probabilities: number[];
      confidence: number;
      rows: number;
    }
  | {
      ok: false;
      backend: 'unavailable' | 'onnx_window_service';
      error: string;
      hint?: string;
    };

function validWindow(value: unknown): value is number[][] {
  if (!Array.isArray(value) || value.length !== 60) return false;
  return value.every(
    (row) =>
      Array.isArray(row) &&
      row.length === 12 &&
      row.every((item) => typeof item === 'number' && Number.isFinite(item)),
  );
}

export async function predictWindow(window: unknown): Promise<MLPrediction> {
  if (!validWindow(window)) {
    return {
      ok: false,
      backend: 'unavailable',
      error: 'window must be 60 rows × 12 finite numbers',
      hint: 'Use the sample window or upload a CSV with exactly 60 data rows and 12 columns.',
    };
  }

  try {
    const controller = new AbortController();
    const timer = setTimeout(() => controller.abort(), 15_000);
    const response = await fetch(`${BASE_URL}/predict`, {
      method: 'POST',
      headers: { 'content-type': 'application/json', accept: 'application/json' },
      body: JSON.stringify({ window: [window] }),
      signal: controller.signal,
    });
    clearTimeout(timer);

    const body = (await response.json().catch(() => null)) as any;
    if (!response.ok || !body?.results?.[0]) {
      return {
        ok: false,
        backend: 'onnx_window_service',
        error: body?.error || `ML inference service HTTP ${response.status}`,
        hint: 'The Python ONNX service is running but rejected the request.',
      };
    }

    const result = body.results[0];
    return {
      ok: true,
      backend: 'onnx_window_service',
      prediction: String(result.prediction),
      class_id: Number(result.class_id),
      probabilities: result.probabilities.map((value: number) => Number(value)),
      confidence: Number(result.confidence),
      rows: 60,
    };
  } catch (error) {
    return {
      ok: false,
      backend: 'unavailable',
      error: `ML inference unavailable: ${(error as Error).message}`,
      hint: 'Start the service or check that Python, numpy, onnxruntime and pandas are installed.',
    };
  }
}

export function registerMlRoutes(app: import('express').Express): void {
  app.get('/api/ml/status', async (_req: Request, res: Response) => {
    await startMlService();
    res.json(await getMlStatus());
  });

  app.post('/api/ml/predict', async (req: Request, res: Response) => {
    await startMlService();
    const result = await predictWindow(req.body?.window);
    res.status(result.ok ? 200 : 503).json(result);
  });

  app.get('/api/ml/dataset', (_req: Request, res: Response) => {
    const dataset = readJson<any>(DATASET_MANIFEST_PATH);
    if (!dataset) {
      res.status(404).json({ ok: false, error: 'dataset manifest not found' });
      return;
    }
    res.json({ ok: true, dataset, download_url: '/api/ml/dataset/download' });
  });

  app.get('/api/ml/dataset/download', (_req: Request, res: Response) => {
    if (!fs.existsSync(PARQUET_PATH)) {
      res.status(404).json({ ok: false, error: 'dataset parquet not found' });
      return;
    }
    res.type('application/octet-stream').sendFile(PARQUET_PATH);
  });

  app.get('/api/model/verification', (_req: Request, res: Response) => {
    const report = readJson<any>(VERIFICATION_PATH);
    if (!report) {
      res.status(404).json({ ok: false, error: 'verification report not found' });
      return;
    }
    res.json(report);
  });

  app.get('/api/model/verification/predictions', (_req: Request, res: Response) => {
    if (!fs.existsSync(PREDICTIONS_CSV_PATH)) {
      res.status(404).json({ ok: false, error: 'predictions CSV not found' });
      return;
    }
    res.type('text/csv').sendFile(PREDICTIONS_CSV_PATH);
  });
}