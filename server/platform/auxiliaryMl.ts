import type { Request, Response } from 'express';
import { getFlag } from './store.ts';

const MODEL_PATHS: Record<string, { path: string; features: number }> = {
  network: { path: '/v1/network', features: 19 },
  antwerp: { path: '/v1/antwerp', features: 89 },
  sdnet: { path: '/v1/sdnet', features: 44 },
};
const MAX_BATCH = 32;
const MAX_RESPONSE_CHARS = 128_000;

function validFeatureMatrix(value: unknown, count: number): value is number[][] {
  if (!Array.isArray(value) || value.length < 1 || value.length > MAX_BATCH) return false;
  return value.every((row) =>
    Array.isArray(row) && row.length === count &&
    row.every((item) => typeof item === 'number' && Number.isFinite(item))
  );
}

const LOCAL_INFERENCE_URL = 'http://127.0.0.1:8101';

function getInferenceUrl(): URL | null {
  const raw = process.env.AUXILIARY_ML_URL?.trim() || LOCAL_INFERENCE_URL;
  if (raw.length > 2048) return null;
  try {
    const url = new URL(raw);
    const localHost = ['127.0.0.1', 'localhost', '::1'].includes(url.hostname);
    if (!['http:', 'https:'].includes(url.protocol) || url.username || url.password ||
        (!localHost && (url.protocol !== 'https:' || !process.env.AUXILIARY_ML_TOKEN?.trim()))) return null;
    return url;
  } catch {
    return null;
  }
}

export async function proxyAuxiliaryInference(req: Request, res: Response): Promise<void> {
  if (!getFlag('real_data_aux_models')) {
    res.status(503).json({ error: 'auxiliary_models_disabled' });
    return;
  }

  const model = String(req.params.model || '').toLowerCase();
  const config = MODEL_PATHS[model];
  if (!config) {
    res.status(404).json({ error: 'unknown_auxiliary_model' });
    return;
  }
  const features = req.body?.features;
  if (!validFeatureMatrix(features, config.features)) {
    res.status(400).json({
      error: 'invalid_features',
      expected: { rows: `1-${MAX_BATCH}`, columns: config.features, finite_numbers: true },
    });
    return;
  }

  const base = getInferenceUrl();
  if (!base) {
    res.status(503).json({ error: 'auxiliary_inference_unconfigured' });
    return;
  }
  const target = new URL(config.path, base);
  try {
    const headers: Record<string, string> = {
      'content-type': 'application/json',
      accept: 'application/json',
    };
    const token = process.env.AUXILIARY_ML_TOKEN?.trim();
    if (token) headers.authorization = `Bearer ${token}`;
    const upstream = await fetch(target, {
      method: 'POST',
      headers,
      body: JSON.stringify({ features }),
      signal: AbortSignal.timeout(5_000),
    });
    const text = await upstream.text();
    if (text.length > MAX_RESPONSE_CHARS) {
      res.status(502).json({ error: 'auxiliary_inference_response_too_large' });
      return;
    }
    let body: unknown;
    try {
      body = JSON.parse(text);
    } catch {
      res.status(502).json({ error: 'invalid_auxiliary_inference_response' });
      return;
    }
    if (!upstream.ok) {
      res.status(503).json({ error: 'auxiliary_inference_unavailable' });
      return;
    }
    if (!body || typeof body !== 'object' || !Array.isArray((body as { results?: unknown }).results) ||
        (body as { results: unknown[] }).results.length !== features.length) {
      res.status(502).json({ error: 'invalid_auxiliary_inference_response' });
      return;
    }
    res.json(body);
  } catch {
    res.status(503).json({ error: 'auxiliary_inference_unavailable' });
  }
}

export function auxiliaryModelConfig(): { enabled: boolean; configured: boolean; models: string[] } {
  return {
    enabled: getFlag('real_data_aux_models'),
    configured: Boolean(getInferenceUrl()),
    models: Object.keys(MODEL_PATHS),
  };
}
