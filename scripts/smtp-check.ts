import net from 'node:net';
import tls from 'node:tls';
import type { Socket } from 'node:net';

type Reply = { code: number; lines: string[] };

function fail(stage: string, code: string): never {
  console.log(`FAIL stage=${stage} code=${code}`);
  process.exit(1);
}

function smtpCode(reply: Reply): string {
  return String(reply.code);
}

function readReply(socket: Socket): Promise<Reply> {
  return new Promise((resolve, reject) => {
    let buffer = '';
    const timeout = setTimeout(() => finish(new Error('ETIMEDOUT')), 8_000);
    const cleanup = () => {
      clearTimeout(timeout);
      socket.off('data', onData);
      socket.off('error', onError);
      socket.off('close', onClose);
    };
    const finish = (error?: Error, reply?: Reply) => {
      cleanup();
      if (error) reject(error);
      else resolve(reply!);
    };
    const onError = (error: NodeJS.ErrnoException) => finish(new Error(error.code || 'SOCKET_ERROR'));
    const onClose = () => finish(new Error('ECONNECTION_CLOSED'));
    const onData = (chunk: Buffer) => {
      buffer += chunk.toString('utf8');
      const lines = buffer.split(/\r?\n/).filter(Boolean);
      if (lines.length === 0) return;
      const first = lines[0].match(/^(\d{3})([ -])/);
      if (!first) return;
      const code = Number(first[1]);
      const done = lines.some((line) => line.startsWith(`${first[1]} `));
      if (done) finish(undefined, { code, lines });
    };
    socket.on('data', onData);
    socket.once('error', onError);
    socket.once('close', onClose);
  });
}

async function expectReply(socket: Socket, stage: string, command?: string, expected = 250): Promise<Reply> {
  if (command) socket.write(`${command}\r\n`);
  let reply: Reply;
  try {
    reply = await readReply(socket);
  } catch (error) {
    fail(stage, (error as Error).message || 'SMTP_ERROR');
  }
  if (reply.code !== expected) fail(stage, smtpCode(reply));
  return reply;
}

function wrapTls(socket: Socket, host: string): Promise<Socket> {
  return new Promise((resolve, reject) => {
    const secureSocket = tls.connect({ socket, servername: host, rejectUnauthorized: true }, () => resolve(secureSocket));
    secureSocket.setTimeout(8_000, () => secureSocket.destroy(new Error('ETIMEDOUT')));
    secureSocket.once('error', (error: NodeJS.ErrnoException) => reject(new Error(error.code || 'TLS_ERROR')));
  });
}

async function main() {
  const host = (process.env.SMTP_HOST || '').trim();
  const port = Number.parseInt(process.env.SMTP_PORT || '', 10);
  const user = (process.env.SMTP_USER || '').trim();
  const pass = process.env.SMTP_PASS || '';
  const from = (process.env.MAIL_FROM || user).trim();
  if (!host || !Number.isInteger(port) || port < 1 || port > 65535 || !user || !pass || !/^[^\s@]+@[^\s@]+\.[^\s@]+$/.test(from)) {
    fail('CONFIG', 'MISSING_OR_INVALID_SMTP_ENV');
  }

  let socket: Socket;
  try {
    socket = await new Promise<Socket>((resolve, reject) => {
      const tcp = net.connect({ host, port });
      const timer = setTimeout(() => {
        tcp.destroy();
        reject(new Error('ETIMEDOUT'));
      }, 8_000);
      tcp.once('connect', () => { clearTimeout(timer); resolve(tcp); });
      tcp.once('error', (error: NodeJS.ErrnoException) => { clearTimeout(timer); reject(new Error(error.code || 'TCP_ERROR')); });
    });
  } catch (error) {
    fail('TCP', (error as Error).message || 'TCP_ERROR');
  }

  try {
    if (port === 465) {
      socket = await wrapTls(socket, host).catch((error) => fail('TLS', (error as Error).message || 'TLS_ERROR'));
    }
    socket.setTimeout(8_000, () => socket.destroy(new Error('ETIMEDOUT')));
    await expectReply(socket, 'GREETING', undefined, 220);

    const ehlo = await expectReply(socket, 'EHLO', `EHLO ${from.split('@')[1] || 'localhost'}`);
    if (port !== 465) {
      if (!ehlo.lines.some((line) => /\bSTARTTLS\b/i.test(line))) fail('STARTTLS', 'STARTTLS_NOT_ADVERTISED');
      const startTls = await expectReply(socket, 'STARTTLS', 'STARTTLS', 220);
      void startTls;
      socket.removeAllListeners('data');
      socket = await wrapTls(socket, host).catch((error) => fail('TLS', (error as Error).message || 'TLS_ERROR'));
      await expectReply(socket, 'EHLO_AFTER_STARTTLS', `EHLO ${from.split('@')[1] || 'localhost'}`);
    }

    await expectReply(socket, 'AUTH', 'AUTH LOGIN', 334);
    await expectReply(socket, 'AUTH_USER', Buffer.from(user, 'utf8').toString('base64'), 334);
    await expectReply(socket, 'AUTH_PASS', Buffer.from(pass, 'utf8').toString('base64'), 235);
    console.log('PASS stage=AUTH code=235');
  } catch (error) {
    fail('SMTP', (error as Error).message || 'SMTP_ERROR');
  } finally {
    socket.destroy();
  }
}

await main();
