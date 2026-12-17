// Pub/sub for SSE, cooldowns, and resolution toasts across workers.
// In-process by default; Redis (REDIS_URL) broadcasts across workers with automatic fallback.
import { createClient } from 'redis';

type EventListener = (event: string, data: unknown) => void;
type RedisClientType = Awaited<ReturnType<typeof createClient>>;

const CHANNEL = 'infraguard:events';
let localSink: EventListener | null = null;
// Subscriber (receives) and publisher (sends) must be separate connections:
// a Redis client in SUBSCRIBE mode can only run SUBSCRIBE/UNSUBSCRIBE/QUIT.
let subClient: RedisClientType | null = null;
let pubClient: RedisClientType | null = null;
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
      subClient = createClient({ url, RESP: 2 });
      subClient.on('error', (error) => {
        console.warn('[pubsub] redis subscriber error:', error.message);
        redisReady = false;
      });
      await subClient.connect();
      await subClient.subscribe(CHANNEL, (message) => {
        try {
          const parsed = JSON.parse(message) as { event?: string; data?: unknown };
          if (parsed.event) localSink?.(parsed.event, parsed.data);
        } catch {
          // ignore malformed envelopes
        }
      });

      // Separate client for publishing (cannot publish on a subscribed connection).
      pubClient = createClient({ url, RESP: 2 });
      pubClient.on('error', (error) => console.warn('[pubsub] redis publisher error:', error.message));
      await pubClient.connect();

      redisReady = true;
      console.log('[pubsub] Redis channel active — multi-worker SSE sync enabled');
    } catch (error) {
      redisReady = false;
      subClient = null;
      pubClient = null;
      console.warn('[pubsub] Redis unavailable, falling back to in-process:', (error as Error).message);
    }
  })();

  return redisPromise;
}

export function publishEvent(event: string, data: unknown): void {
  const payload = JSON.stringify({ event, data, timestamp: new Date().toISOString() });
  if (pubClient && redisReady) {
    void pubClient.publish(CHANNEL, payload);
    return;
  }
  localSink?.(event, data);
}

export function getPubSubMode(): 'in-process' | 'redis' {
  return redisReady ? 'redis' : 'in-process';
}
