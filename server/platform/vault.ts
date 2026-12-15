// Encrypted credentials vault (AES-256-GCM envelope encryption).
// Plaintext is never returned by list endpoints and never written to disk.
import { createCipheriv, createDecipheriv, randomBytes, randomUUID } from 'crypto';
import { db } from '../db.ts';

let cachedKey: Buffer | null = null;
let ephemeralWarned = false;

function loadMasterKey(): Buffer {
  if (cachedKey) return cachedKey;
  const raw = (process.env.VAULT_MASTER_KEY || '').trim();
  let key: Buffer | null = null;
  if (raw) {
    if (/^[a-f0-9]{64}$/i.test(raw)) {
      key = Buffer.from(raw, 'hex');
    } else {
      const decoded = Buffer.from(raw, 'base64');
      if (decoded.length === 32) key = decoded;
    }
  }
  if (!key) {
    if (process.env.NODE_ENV === 'production') {
      throw new Error('VAULT_MASTER_KEY must be set (32 bytes, base64 or hex) in production');
    }
    key = randomBytes(32);
    if (!ephemeralWarned) {
      console.warn('[vault] VAULT_MASTER_KEY missing: using an ephemeral dev key; stored secrets will not survive a restart');
      ephemeralWarned = true;
    }
  }
  cachedKey = key;
  return key;
}

export interface VaultBlob {
  iv_b64: string;
  tag_b64: string;
  ciphertext_b64: string;
}

function encryptSecret(plain: string): VaultBlob {
  const iv = randomBytes(12);
  const cipher = createCipheriv('aes-256-gcm', loadMasterKey(), iv);
  const ciphertext = Buffer.concat([cipher.update(plain, 'utf8'), cipher.final()]);
  return {
    iv_b64: iv.toString('base64'),
    tag_b64: cipher.getAuthTag().toString('base64'),
    ciphertext_b64: ciphertext.toString('base64'),
  };
}

function decryptBlob(blob: VaultBlob): string {
  const decipher = createDecipheriv(
    'aes-256-gcm',
    loadMasterKey(),
    Buffer.from(blob.iv_b64, 'base64')
  );
  decipher.setAuthTag(Buffer.from(blob.tag_b64, 'base64'));
  const plaintext = Buffer.concat([
    decipher.update(Buffer.from(blob.ciphertext_b64, 'base64')),
    decipher.final(),
  ]);
  return plaintext.toString('utf8');
}

/** Masked display form, e.g. `sk-...9f2a` or `•••a9f2`. */
export function maskSecret(secret: string): string {
  const last = secret.slice(-4);
  const matched = secret.match(/^(sk-|ghp_|gho_|github_pat_|AIza)/);
  const prefix = matched ? matched[1] : '';
  return `${prefix}•••${last}`;
}

export interface VaultInput {
  service: string;
  account: string;
  secret: string;
  note?: string;
}

export interface VaultEntry {
  id: string;
  service: string;
  account: string;
  hint: string;
  note: string;
  created_at: string;
  updated_at: string;
}

function toEntry(row: any): VaultEntry {
  return {
    id: row.id,
    service: row.service,
    account: row.account,
    hint: row.hint,
    note: row.note || '',
    created_at: row.created_at,
    updated_at: row.updated_at,
  };
}

const COLUMNS = `
  id, service, account, hint, note, created_at, updated_at
`;

export function putVaultEntry(input: VaultInput): VaultEntry {
  const service = String(input.service || '').trim().slice(0, 80);
  const account = String(input.account || '').trim().slice(0, 120);
  const secret = String(input.secret ?? '');
  if (!service) throw new Error('service is required');
  if (!account) throw new Error('account is required');
  if (!secret) throw new Error('secret is required');

  const id = randomUUID();
  const now = new Date().toISOString();
  const encrypted = encryptSecret(secret);

  db.prepare(`
    INSERT INTO vault_secrets
      (id, service, account, hint, iv_b64, tag_b64, ciphertext_b64, key_version, note, created_at, updated_at)
    VALUES (?, ?, ?, ?, ?, ?, ?, 'v1', ?, ?, ?)
    ON CONFLICT(service, account) DO UPDATE SET
      hint = excluded.hint,
      iv_b64 = excluded.iv_b64,
      tag_b64 = excluded.tag_b64,
      ciphertext_b64 = excluded.ciphertext_b64,
      key_version = excluded.key_version,
      note = excluded.note,
      updated_at = excluded.updated_at
  `).run(
    id,
    service,
    account,
    maskSecret(secret),
    encrypted.iv_b64,
    encrypted.tag_b64,
    encrypted.ciphertext_b64,
    (input.note || '').slice(0, 500),
    now,
    now
  );

  const row = db.prepare('SELECT * FROM vault_secrets WHERE service = ? AND account = ?').get(service, account);
  return toEntry(row as any);
}

export function listVaultEntries(): VaultEntry[] {
  const rows = db.prepare(`SELECT ${COLUMNS} FROM vault_secrets ORDER BY service, account`).all() as any[];
  return rows.map(toEntry);
}

export function countVaultEntries(): number {
  return (db.prepare('SELECT COUNT(*) AS n FROM vault_secrets').get() as { n: number }).n;
}

export function deleteVaultEntry(id: string): boolean {
  const result = db.prepare('DELETE FROM vault_secrets WHERE id = ?').run(id);
  return result.changes > 0;
}

/** Internal-only decryption. Never expose this over an HTTP endpoint. */
export function getSecret(service: string, account: string): string | null {
  const row = db.prepare('SELECT * FROM vault_secrets WHERE service = ? AND account = ?').get(service, account) as
    | (VaultBlob & { id: string; service: string; account: string })
    | undefined;
  if (!row) return null;
  try {
    return decryptBlob(row);
  } catch {
    return null;
  }
}

/** Internal-only decryption by id (LLM router / notification dispatcher). */
export function getSecretById(id: string): string | null {
  const row = db.prepare('SELECT * FROM vault_secrets WHERE id = ?').get(id) as
    | (VaultBlob & { id: string })
    | undefined;
  if (!row) return null;
  try {
    return decryptBlob(row);
  } catch {
    return null;
  }
}
