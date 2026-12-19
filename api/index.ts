import type { IncomingMessage, ServerResponse } from 'http';
import { createApp } from '../server.ts';

export default async function handler(req: IncomingMessage, res: ServerResponse) {
  try {
    const app = await createApp();
    return app(req as any, res as any);
  } catch (err: any) {
    console.error('Vercel API handler error:', err);
    res.statusCode = 500;
    res.setHeader('Content-Type', 'application/json');
    res.end(JSON.stringify({ error: err?.message || 'Internal server error' }));
  }
}
