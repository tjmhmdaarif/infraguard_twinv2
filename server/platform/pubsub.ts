// Pub/sub for SSE, cooldowns, and resolution toasts across workers.
// In-process by default; Redis (REDIS_URL) broadcasts across workers with automatic fallback.
import { createClient } from 'redis';

type EventListener = (event: string, data: unknown) => void;

const CHANNEL = 'infraguard:events';
let localSink: EventListener | null = null;
let redisClient: any = null;
let redisReady = false;
let redisPromise: Promise<void> | null = null;

export function setLocalSink(sink: EventListener | null): void {
  localSink = sink;
}

export function initPubSub(): Promise<void> {
  const url = (process.env.REDIS_URL || '').trim();
  if (!url) return Promise.resolve();
  if (redisPromise) return redisPromise;

  redisPromise = (async () => {
    try {
      const client = createClient({ url });
      client.on('error', (error) => {
        console.warn('[pubsub] redis error:', error.message);
        redisReady = false;
      });
      await client.connect();
      await client.subscribe(CHANNEL, (message) => {
        try {
          const parsed = JSON.parse(message) as { event?: string; data?: unknown };
          if (parsed.event) localSink?.(parsed.event, parsed.data);
        } catch {
          // ignore malformed envelopes
        }
      });
      redisClient = client;
      redisReady = true;
      console.log('[pubsub] Redis channel active — multi-worker SSE sync enabled');
    } catch (error) {
      redisReady = false;
      redisClient = null;
      console.warn('[pubsub] Redis unavailable, falling back to in-process:', (error as Error).message);
    }
  })();

  return redisPromise;
}

export function publishEvent(event: string, data: unknown): void {
  const payload = JSON.stringify({ event, data, timestamp: new Date().toISOString() });
  if (redisClient && redisReady) {
    void redisClient.publish(CHANNEL, payload);
    return;
  }
  localSink?.(event, data);
}

export function getPubSubMode(): 'in-process' | 'redis' {
  return redisReady ? 'redis' : 'in-process';
}
