// Multi-provider LLM router with structured-output validation and deterministic fallback.
import { z } from 'zod';
import { getFlag } from './store.ts';
import { getSecret } from './vault.ts';

export const IncidentDigest = z.object({
  summary: z.string().min(8).max(600),
  severity: z.enum(['INFO', 'WARNING', 'CRITICAL']),
  zone_ids: z.array(z.string().max(80)).max(8),
  recommended_actions: z.array(z.string().min(1).max(300)).max(8),
  epoch_id: z.number().int().nonnegative().optional(),
  human_required: z.boolean(),
});

export type IncidentDigest = z.infer<typeof IncidentDigest>;

export interface DigestInput {
  bridge_id: string;
  zone_id: string;
  sensor_id: string;
  metric: string;
  value: number;
  unit: string;
  threshold?: number;
  severity: 'INFO' | 'WARNING' | 'CRITICAL';
  source_mode: string;
  epoch_id?: number;
}

export interface LLMResult {
  digest: IncidentDigest;
  provider: string;
  latency_ms: number;
  fallback: boolean;
  reason?: string;
}

function ollamaUrl(): string {
  return (process.env.OLLAMA_URL || 'http://localhost:11434').replace(/\/+$/, '');
}

function ollamaModel(): string {
  return process.env.OLLAMA_MODEL || 'qwen2.5:7b-instruct';
}
const OPENAI_URL = (process.env.OPENAI_BASE_URL || 'https://api.openai.com/v1').replace(/\/+$/, '');
const OPENAI_MODEL = process.env.OPENAI_MODEL || 'gpt-4o-mini';
const ANTHROPIC_MODEL = process.env.ANTHROPIC_MODEL || 'claude-sonnet-4-5';
const GOOGLE_MODEL = process.env.GOOGLE_MODEL || 'gemini-2.5-flash';
const PROVIDER_TIMEOUT_MS = Number(process.env.LLM_TIMEOUT_MS || 1200);

let ollamaState: { up: boolean; checkedAt: number } = { up: false, checkedAt: 0 };

async function ollamaReachable(force = false): Promise<boolean> {
  const now = Date.now();
  if (!force && now - ollamaState.checkedAt < 30_000) return ollamaState.up;
  try {
    const res = await fetch(`${ollamaUrl()}/api/tags`, { signal: AbortSignal.timeout(400) });
    ollamaState = { up: res.ok, checkedAt: now };
  } catch {
    ollamaState = { up: false, checkedAt: now };
  }
  return ollamaState.up;
}

function resolveKey(service: string, account: string, envValue?: string): string {
  return envValue?.trim() || getSecret(service, account) || '';
}

export function deterministicDigest(input: DigestInput): IncidentDigest {
  const structural = /cable|tension|strain|displacement|tilt|vibration|accel/i.test(
    `${input.metric} ${input.sensor_id}`
  );
  const actions =
    input.severity === 'CRITICAL'
      ? [
          'Dispatch a certified operator to the affected zone',
          'Verify sensor calibration, cabling, and power integrity',
          ...(structural
            ? ['Evaluate load restriction and hold Gantry sign at Emergency Only until structural trend is confirmed']
            : ['Isolate the suspect channel and re-check the next sample']),
        ]
      : input.severity === 'WARNING'
        ? ['Increase monitoring frequency', 'Check for sensor drift or environmental cause']
        : ['Log reading; no action required'];

  const value = Number.isFinite(input.value) ? input.value.toFixed(2) : String(input.value);
  const threshold =
    input.threshold !== undefined && Number.isFinite(input.threshold)
      ? ` (threshold ${input.threshold})`
      : '';

  return {
    summary: `${input.severity} ${input.metric} on ${input.sensor_id} at ${input.zone_id}: ${value} ${input.unit}${threshold}`,
    severity: input.severity,
    zone_ids: input.zone_id ? [input.zone_id] : [],
    recommended_actions: actions,
    epoch_id: input.epoch_id,
    human_required: input.severity === 'CRITICAL' && structural,
  };
}

function parseJsonObject(text: string): unknown {
  const cleaned = text
    .replace(/^```(?:json)?/i, '')
    .replace(/```$/i, '')
    .trim();
  const start = cleaned.indexOf('{');
  const end = cleaned.lastIndexOf('}');
  if (start === -1 || end === -1 || end <= start) throw new Error('No JSON object found in model output');
  return JSON.parse(cleaned.slice(start, end + 1));
}

function promptFor(input: DigestInput): string {
  return [
    'You are InfraGuard\u2019s structured incident analyst.',
    'Return ONE JSON object only, no markdown, matching this schema exactly:',
    '{"summary": string, "severity": "INFO"|"WARNING"|"CRITICAL", "zone_ids": [string], "recommended_actions": [string], "epoch_id": number, "human_required": boolean}',
    `Telemetry: bridge=${input.bridge_id} zone=${input.zone_id} sensor=${input.sensor_id} metric=${input.metric} value=${input.value} ${input.unit} threshold=${input.threshold ?? 'n/a'} severity=${input.severity} source=${input.source_mode} epoch=${input.epoch_id ?? 'n/a'}`,
    'Summarize the reading, keep severity consistent with the input, and give concise operator actions.',
  ].join('\n');
}

async function callOllama(prompt: string, signal: AbortSignal): Promise<string> {
  const res = await fetch(`${ollamaUrl()}/api/chat`, {
    method: 'POST',
    headers: { 'Content-Type': 'application/json' },
    body: JSON.stringify({
      model: ollamaModel(),
      messages: [{ role: 'user', content: prompt }],
      format: 'json',
      stream: false,
    }),
    signal,
  });
  if (!res.ok) throw new Error(`ollama HTTP ${res.status}`);
  const payload = (await res.json()) as { message?: { content?: string } };
  const content = payload.message?.content;
  if (!content) throw new Error('ollama empty response');
  return content;
}

async function callOpenAI(prompt: string, signal: AbortSignal): Promise<string> {
  const key = resolveKey('llm', 'openai', process.env.OPENAI_API_KEY);
  if (!key) throw new Error('openai key not configured');
  const res = await fetch(`${OPENAI_URL}/chat/completions`, {
    method: 'POST',
    headers: {
      'Content-Type': 'application/json',
      Authorization: `Bearer ${key}`,
    },
    body: JSON.stringify({
      model: OPENAI_MODEL,
      temperature: 0,
      response_format: { type: 'json_object' },
      messages: [{ role: 'user', content: prompt }],
    }),
    signal,
  });
  if (!res.ok) throw new Error(`openai HTTP ${res.status}`);
  const payload = (await res.json()) as { choices?: { message?: { content?: string } }[] };
  const content = payload.choices?.[0]?.message?.content;
  if (!content) throw new Error('openai empty response');
  return content;
}

async function callAnthropic(prompt: string, signal: AbortSignal): Promise<string> {
  const key = resolveKey('llm', 'anthropic', process.env.ANTHROPIC_API_KEY);
  if (!key) throw new Error('anthropic key not configured');
  const res = await fetch('https://api.anthropic.com/v1/messages', {
    method: 'POST',
    headers: {
      'Content-Type': 'application/json',
      'x-api-key': key,
      'anthropic-version': '2023-06-01',
    },
    body: JSON.stringify({
      model: ANTHROPIC_MODEL,
      max_tokens: 900,
      system: 'Return only a single JSON object matching the user\u2019s schema.',
      messages: [{ role: 'user', content: prompt }],
    }),
    signal,
  });
  if (!res.ok) throw new Error(`anthropic HTTP ${res.status}`);
  const payload = (await res.json()) as { content?: { type?: string; text?: string }[] };
  const text = payload.content?.find((part) => part.type === 'text')?.text;
  if (!text) throw new Error('anthropic empty response');
  return text;
}

async function callGoogle(prompt: string, signal: AbortSignal): Promise<string> {
  const key = resolveKey('llm', 'google', process.env.GOOGLE_API_KEY || process.env.GEMINI_API_KEY);
  if (!key) throw new Error('google key not configured');
  const res = await fetch(
    `${'https://generativelanguage.googleapis.com/v1beta/models/${GOOGLE_MODEL}:generateContent?key=${encodeURIComponent(key)}'}`,
    {
      method: 'POST',
      headers: { 'Content-Type': 'application/json' },
      body: JSON.stringify({
        contents: [{ role: 'user', parts: [{ text: prompt }] }],
        generationConfig: { responseMimeType: 'application/json', temperature: 0 },
      }),
      signal,
    }
  );
  if (!res.ok) throw new Error(`google HTTP ${res.status}`);
  const payload = (await res.json()) as {
    candidates?: { content?: { parts?: { text?: string }[] } }[];
  };
  const text = payload.candidates?.[0]?.content?.parts?.map((part) => part.text || '').join('');
  if (!text) throw new Error('google empty response');
  return text;
}

function providerConfigured(provider: string): boolean {
  switch (provider) {
    case 'ollama':
      return true;
    case 'openai':
      return Boolean(resolveKey('llm', 'openai', process.env.OPENAI_API_KEY));
    case 'anthropic':
      return Boolean(resolveKey('llm', 'anthropic', process.env.ANTHROPIC_API_KEY));
    case 'google':
      return Boolean(resolveKey('llm', 'google', process.env.GOOGLE_API_KEY || process.env.GEMINI_API_KEY));
    default:
      return false;
  }
}

async function callProvider(
  provider: string,
  prompt: string,
  signal: AbortSignal
): Promise<string> {
  switch (provider) {
    case 'ollama':
      return callOllama(prompt, signal);
    case 'openai':
      return callOpenAI(prompt, signal);
    case 'anthropic':
      return callAnthropic(prompt, signal);
    case 'google':
      return callGoogle(prompt, signal);
    default:
      throw new Error(`unknown provider: ${provider}`);
  }
}

export async function routeLLM(input: DigestInput): Promise<LLMResult> {
  const started = performance.now();
  if (!getFlag('multi_llm_router')) {
    return {
      digest: deterministicDigest(input),
      provider: 'deterministic',
      latency_ms: Math.round(performance.now() - started),
      fallback: true,
      reason: 'feature_flag_off',
    };
  }

  const order = (process.env.LLM_PROVIDER_ORDER || 'ollama,openai,anthropic,google')
    .split(',')
    .map((value) => value.trim())
    .filter(Boolean);
  const attempts: string[] = [];

  for (const provider of order) {
    if (provider === 'ollama' && !(await ollamaReachable())) {
      attempts.push('ollama:unreachable');
      continue;
    }
    if (!providerConfigured(provider)) {
      attempts.push(`${provider}:not_configured`);
      continue;
    }
    const providerStarted = performance.now();
    try {
      const text = await callProvider(provider, promptFor(input), AbortSignal.timeout(PROVIDER_TIMEOUT_MS));
      const parsed = IncidentDigest.safeParse(parseJsonObject(text));
      if (!parsed.success) {
        attempts.push(`${provider}:invalid_schema`);
        continue;
      }
      return {
        digest: parsed.data,
        provider,
        latency_ms: Math.round(performance.now() - providerStarted),
        fallback: false,
      };
    } catch (error) {
      attempts.push(`${provider}:${(error as Error)?.message?.slice(0, 120) || 'error'}`);
    }
  }

  return {
    digest: deterministicDigest(input),
    provider: 'deterministic',
    latency_ms: Math.round(performance.now() - started),
    fallback: true,
    reason: attempts.slice(0, 4).join(' | ') || 'no_provider_available',
  };
}

export function __resetOllamaProbeForTests(): void {
  ollamaState = { up: false, checkedAt: 0 };
}

export async function getLLMStatus(): Promise<Record<string, unknown>> {
  const ollamaUp = await ollamaReachable(true);
  return {
    flag: getFlag('multi_llm_router'),
    provider_order: (process.env.LLM_PROVIDER_ORDER || 'ollama,openai,anthropic,google')
      .split(',')
      .map((value) => value.trim())
      .filter(Boolean),
    ollama: { url: ollamaUrl(), model: ollamaModel(), reachable: ollamaUp },
    openai: { model: OPENAI_MODEL, configured: providerConfigured('openai') },
    anthropic: { model: ANTHROPIC_MODEL, configured: providerConfigured('anthropic') },
    google: { model: GOOGLE_MODEL, configured: providerConfigured('google') },
  };
}
