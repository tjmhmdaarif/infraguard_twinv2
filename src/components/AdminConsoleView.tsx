import React, { useCallback, useEffect, useRef, useState } from 'react';
import {
  AlertTriangle,
  Check,
  Cpu,
  Database,
  FileText,
  FlaskConical,
  Lock,
  Loader2,
  Plus,
  RefreshCw,
  RotateCcw,
  Server,
  ShieldAlert,
  ShieldCheck,
  Trash2,
  ToggleLeft,
} from 'lucide-react';
import { TwinNetworkPanel } from './TwinNetworkPanel';

export type AdminAccess = 'checking' | 'admin' | 'denied' | 'error';

type LoadState = 'idle' | 'loading' | 'ready' | 'error';

interface AuditEntry {
  id: string;
  actor: string;
  action: string;
  target: string;
  outcome: string;
  detail: unknown;
  created_at: string;
}

interface AdminStatus {
  flags: Record<string, boolean>;
  vault_entries: number;
  pubsub: 'in-process' | 'redis';
  audit_tail: AuditEntry[];
  uptime_seconds: number;
}

interface FlagsResponse {
  flags: Record<string, boolean>;
}

interface VaultEntry {
  id: string;
  service: string;
  account: string;
  hint: string;
  note: string;
  created_at: string;
  updated_at: string;
}

interface VaultResponse {
  entries: VaultEntry[];
  count: number;
}

interface AuditResponse {
  entries: AuditEntry[];
}

type MeshRole = 'MASTER_GATEWAY' | 'SLAVE_SENSOR' | 'SUBSTITUTE_MASTER';

interface MeshNode {
  node_id: string;
  zone_id: string;
  role: MeshRole;
  gateway_capable: boolean;
  sensors: string[];
  cellular_up: boolean;
  battery_pct: number;
  rssi: number;
  last_beacon_at: string | null;
  beacon_age_seconds: number | null;
  epoch_id: number;
}

interface MeshCounters {
  received: number;
  duplicates: number;
  rejected: number;
  flushed: number;
}

interface MeshStatus {
  current_epoch: number;
  active_substitute: string | null;
  master_id: string;
  nodes: MeshNode[];
  queue_depth: number;
  inbox_total: number;
  counters: MeshCounters;
}

interface MeshActionResponse {
  result?: unknown;
  flushed?: { remaining?: number };
  mesh: MeshStatus;
}

type MeshAction = 'simulate-cutoff' | 'flush' | 'restore-master';

interface ConfirmState {
  title: string;
  description: string;
  confirmLabel: string;
  tone: 'danger' | 'default';
  onConfirm: () => void;
}

interface AdminConsoleViewProps {
  adminState: AdminAccess;
  onRetryAdminCheck: () => void;
  onNotify: (message: string) => void;
}

const FLAG_META: Record<string, { label: string; description: string }> = {
  vault_rbac: {
    label: 'Vault RBAC',
    description: 'Require an administrator session for encrypted vault reads and writes.',
  },
  multi_llm_router: {
    label: 'Multi-LLM Router',
    description: 'Route assistant requests across the configured model providers.',
  },
  multi_node_failover: {
    label: 'Multi-node Failover',
    description: 'Allow substitute-master overrides on the active mesh epoch.',
  },
  elephant_goldfish_ml: {
    label: 'Elephant Goldfish ML',
    description: 'Enable the auxiliary inference model when the local service is healthy.',
  },
  real_data_aux_models: {
    label: 'Real-data Auxiliary Models',
    description: 'Use auxiliary models against live telemetry instead of synthetic data.',
  },
};

const MESH_ACTION_COPY: Record<MeshAction, { title: string; description: string; confirmLabel: string }> = {
  'simulate-cutoff': {
    title: 'Simulate a master cutoff?',
    description:
      'This triggers a mesh election and promotes a substitute master. It changes the current epoch and active node, so review before proceeding.',
    confirmLabel: 'Simulate cutoff',
  },
  flush: {
    title: 'Flush the override inbox?',
    description:
      'This permanently flushes received and queued overrides. They cannot be recovered and the counter will increase.',
    confirmLabel: 'Flush overrides',
  },
  'restore-master': {
    title: 'Restore the master node?',
    description:
      'This restarts the master gateway and clears the substitute-master election. Active traffic may briefly rebalance.',
    confirmLabel: 'Restore master',
  },
};

const inputClass =
  'w-full rounded-lg border border-slate-300 dark:border-slate-700 bg-white dark:bg-slate-950 px-2.5 py-1.5 text-xs text-slate-900 dark:text-slate-100 placeholder:text-slate-400 focus:border-sky-500 focus:outline-none focus:ring-1 focus:ring-sky-500 disabled:cursor-not-allowed disabled:opacity-60';

function isAbortError(error: unknown): boolean {
  return (error as { name?: string } | null)?.name === 'AbortError';
}

function toErrorMessage(error: unknown): string {
  if (error instanceof Error) return error.message;
  return String(error);
}

async function adminFetch<T>(url: string, init?: RequestInit): Promise<T> {
  const headers = new Headers(init?.headers);
  headers.set('Accept', 'application/json');
  if (init?.body) headers.set('Content-Type', 'application/json');

  const response = await fetch(url, {
    ...init,
    headers,
    credentials: 'same-origin',
    cache: 'no-store',
  });

  if (!response.ok) {
    let message = `Request failed (HTTP ${response.status})`;
    try {
      const body = (await response.json()) as { error?: string };
      if (body?.error) message = body.error;
    } catch {
      // Non-JSON error body; keep the status-based message.
    }
    throw new Error(message);
  }

  return (await response.json()) as T;
}

function formatUptime(seconds: number): string {
  const days = Math.floor(seconds / 86400);
  const hours = Math.floor((seconds % 86400) / 3600);
  const minutes = Math.floor((seconds % 3600) / 60);
  return [days > 0 ? `${days}d` : '', hours > 0 ? `${hours}h` : '', `${minutes}m`].filter(Boolean).join(' ') || '0m';
}

function formatDateTime(value: string): string {
  const date = new Date(value);
  if (Number.isNaN(date.getTime())) return '—';
  return date.toLocaleString(undefined, {
    year: 'numeric',
    month: 'short',
    day: '2-digit',
    hour: '2-digit',
    minute: '2-digit',
    second: '2-digit',
  });
}

function truncate(value: string, max: number): string {
  return value.length > max ? `${value.slice(0, max - 1)}…` : value;
}

function useAdminResource<T>(load: (signal: AbortSignal) => Promise<T>, enabled: boolean) {
  const [data, setData] = useState<T | null>(null);
  const [status, setStatus] = useState<LoadState>('idle');
  const [error, setError] = useState<string | null>(null);
  const [nonce, setNonce] = useState(0);
  const loadRef = useRef(load);

  useEffect(() => {
    loadRef.current = load;
  }, [load]);

  useEffect(() => {
    if (!enabled) {
      setStatus('idle');
      setError(null);
      return;
    }

    const controller = new AbortController();
    let active = true;
    setStatus('loading');
    setError(null);

    loadRef.current(controller.signal).then(
      (value) => {
        if (active) {
          setData(value);
          setStatus('ready');
        }
      },
      (err: unknown) => {
        if (!active || isAbortError(err)) return;
        setError(toErrorMessage(err));
        setStatus('error');
      }
    );

    return () => {
      active = false;
      controller.abort();
    };
    // The loader is held in a ref so identity changes do not refetch; reload() is explicit.
    // eslint-disable-next-line react-hooks/exhaustive-deps
  }, [enabled, nonce]);

  const reload = useCallback(() => setNonce((value) => value + 1), []);
  return { data, status, error, reload };
}

function LoadingRows({ rows = 3 }: { rows?: number }) {
  return (
    <div className="space-y-2" aria-busy="true">
      {Array.from({ length: rows }).map((_, index) => (
        <div key={index} className="h-8 animate-pulse rounded-md bg-slate-100 dark:bg-slate-800/70" />
      ))}
    </div>
  );
}

function ErrorState({ message, onRetry }: { message: string; onRetry: () => void }) {
  return (
    <div className="flex items-start justify-between gap-3 rounded-lg border border-rose-200 dark:border-rose-900 bg-rose-50 dark:bg-rose-950/30 px-3 py-2.5">
      <div className="flex items-start gap-2 text-[11px] text-rose-800 dark:text-rose-200">
        <AlertTriangle className="mt-0.5 h-3.5 w-3.5 shrink-0" />
        <span>{message}</span>
      </div>
      <button
        type="button"
        onClick={onRetry}
        className="shrink-0 cursor-pointer rounded-md border border-rose-300 px-2 py-1 text-[11px] font-medium text-rose-700 hover:bg-rose-100 dark:border-rose-800 dark:text-rose-300 dark:hover:bg-rose-900/40"
      >
        Retry
      </button>
    </div>
  );
}

function EmptyState({
  icon: Icon,
  title,
  description,
}: {
  icon: React.ComponentType<{ className?: string }>;
  title: string;
  description: string;
}) {
  return (
    <div className="flex flex-col items-center justify-center gap-1.5 rounded-lg border border-dashed border-slate-300 px-4 py-6 text-center dark:border-slate-700">
      <Icon className="h-5 w-5 text-slate-400" />
      <p className="text-xs font-medium text-slate-700 dark:text-slate-300">{title}</p>
      <p className="max-w-sm text-[11px] text-slate-500 dark:text-slate-400">{description}</p>
    </div>
  );
}

function ErrorBanner({ message }: { message: string }) {
  return (
    <div className="flex items-start gap-2 rounded-lg border border-rose-200 bg-rose-50 px-3 py-2 text-[11px] text-rose-800 dark:border-rose-900 dark:bg-rose-950/30 dark:text-rose-200">
      <AlertTriangle className="mt-0.5 h-3.5 w-3.5 shrink-0" />
      <span>{message}</span>
    </div>
  );
}

function SuccessBanner({ message }: { message: string }) {
  return (
    <div className="flex items-start gap-2 rounded-lg border border-emerald-200 bg-emerald-50 px-3 py-2 text-[11px] text-emerald-800 dark:border-emerald-900 dark:bg-emerald-950/30 dark:text-emerald-200">
      <Check className="mt-0.5 h-3.5 w-3.5 shrink-0" />
      <span>{message}</span>
    </div>
  );
}

function SectionCard({
  title,
  description,
  icon: Icon,
  actions,
  children,
}: {
  title: string;
  description: string;
  icon: React.ComponentType<{ className?: string }>;
  actions?: React.ReactNode;
  children: React.ReactNode;
}) {
  return (
    <section className="rounded-xl border border-slate-200 bg-white shadow-sm dark:border-slate-800 dark:bg-slate-900">
      <header className="flex items-start justify-between gap-3 border-b border-slate-200 px-4 py-3 dark:border-slate-800">
        <div className="flex min-w-0 items-start gap-2.5">
          <span className="mt-0.5 flex h-7 w-7 shrink-0 items-center justify-center rounded-lg bg-sky-50 text-sky-700 dark:bg-sky-500/10 dark:text-sky-300">
            <Icon className="h-4 w-4" />
          </span>
          <div className="min-w-0">
            <h2 className="font-display text-sm font-semibold text-slate-900 dark:text-slate-100">{title}</h2>
            <p className="mt-0.5 text-[11px] leading-relaxed text-slate-500 dark:text-slate-400">{description}</p>
          </div>
        </div>
        {actions}
      </header>
      <div className="p-4">{children}</div>
    </section>
  );
}

function StatCard({
  icon: Icon,
  label,
  value,
  hint,
}: {
  icon: React.ComponentType<{ className?: string }>;
  label: string;
  value: string;
  hint?: string;
}) {
  return (
    <div className="rounded-xl border border-slate-200 bg-white p-3.5 shadow-sm dark:border-slate-800 dark:bg-slate-900">
      <div className="flex items-center gap-1.5 text-[11px] text-slate-500 dark:text-slate-400">
        <Icon className="h-3.5 w-3.5" />
        {label}
      </div>
      <div className="mt-1 truncate font-mono text-sm font-semibold text-slate-900 dark:text-slate-100">{value}</div>
      {hint && <div className="mt-0.5 truncate text-[10px] text-slate-400 dark:text-slate-500">{hint}</div>}
    </div>
  );
}

function OutcomeBadge({ outcome }: { outcome: string }) {
  const normalized = outcome.toUpperCase();
  const styles =
    normalized === 'OK'
      ? 'bg-emerald-100 text-emerald-800 dark:bg-emerald-950 dark:text-emerald-300'
      : normalized === 'ERROR' || normalized === 'FAILED' || normalized === 'NO_ELECTION'
        ? 'bg-rose-100 text-rose-800 dark:bg-rose-950 dark:text-rose-300'
        : 'bg-amber-100 text-amber-800 dark:bg-amber-950 dark:text-amber-300';
  return (
    <span className={`inline-flex rounded px-1.5 py-0.5 font-mono text-[10px] font-semibold ${styles}`}>{outcome}</span>
  );
}

function RoleBadge({ role }: { role: MeshRole }) {
  const styles =
    role === 'MASTER_GATEWAY'
      ? 'bg-sky-100 text-sky-800 dark:bg-sky-950 dark:text-sky-300'
      : role === 'SUBSTITUTE_MASTER'
        ? 'bg-amber-100 text-amber-800 dark:bg-amber-950 dark:text-amber-300'
        : 'bg-slate-100 text-slate-700 dark:bg-slate-800 dark:text-slate-300';
  return <span className={`rounded px-1.5 py-0.5 font-mono text-[10px] ${styles}`}>{role}</span>;
}

function ConfirmDialog({
  state,
  busy,
  onCancel,
}: {
  state: ConfirmState;
  busy: boolean;
  onCancel: () => void;
}) {
  return (
    <div
      className="fixed inset-0 z-50 flex items-center justify-center bg-slate-950/50 p-4"
      onClick={onCancel}
    >
      <div
        role="dialog"
        aria-modal="true"
        aria-label={state.title}
        className="w-full max-w-sm rounded-xl border border-slate-200 bg-white p-4 shadow-xl dark:border-slate-800 dark:bg-slate-900"
        onClick={(event) => event.stopPropagation()}
      >
        <h2 className="font-display text-sm font-semibold text-slate-900 dark:text-slate-100">{state.title}</h2>
        <p className="mt-1.5 text-xs leading-relaxed text-slate-600 dark:text-slate-400">{state.description}</p>
        <div className="mt-4 flex justify-end gap-2">
          <button
            type="button"
            onClick={onCancel}
            disabled={busy}
            className="cursor-pointer rounded-lg border border-slate-300 px-3 py-1.5 text-xs font-medium text-slate-700 hover:bg-slate-100 disabled:cursor-not-allowed disabled:opacity-60 dark:border-slate-700 dark:text-slate-200 dark:hover:bg-slate-800"
          >
            Cancel
          </button>
          <button
            type="button"
            onClick={state.onConfirm}
            disabled={busy}
            className={`inline-flex items-center gap-1.5 cursor-pointer rounded-lg px-3 py-1.5 text-xs font-semibold text-white disabled:cursor-not-allowed disabled:opacity-60 ${
              state.tone === 'danger' ? 'bg-rose-600 hover:bg-rose-700' : 'bg-sky-600 hover:bg-sky-700'
            }`}
          >
            {busy && <Loader2 className="h-3.5 w-3.5 animate-spin" />}
            {state.confirmLabel}
          </button>
        </div>
      </div>
    </div>
  );
}

function AccessPanel({
  state,
  onRetry,
}: {
  state: Exclude<AdminAccess, 'admin'>;
  onRetry: () => void;
}) {
  if (state === 'checking') {
    return (
      <div className="flex flex-col items-center justify-center gap-3 rounded-xl border border-slate-200 bg-white px-6 py-16 text-center dark:border-slate-800 dark:bg-slate-900">
        <Loader2 className="h-6 w-6 animate-spin text-sky-600" />
        <p className="text-sm font-medium text-slate-900 dark:text-slate-100">Checking administrator access…</p>
        <p className="text-xs text-slate-500 dark:text-slate-400">Verifying your session with GET /api/admin/status.</p>
      </div>
    );
  }

  if (state === 'denied') {
    return (
      <div className="mx-auto max-w-md space-y-3 rounded-xl border border-rose-200 bg-white p-6 text-center dark:border-rose-900 dark:bg-slate-900">
        <ShieldAlert className="mx-auto h-8 w-8 text-rose-600 dark:text-rose-400" />
        <h2 className="font-display text-base font-semibold text-slate-900 dark:text-slate-100">Not authorized</h2>
        <p className="text-xs leading-relaxed text-slate-600 dark:text-slate-400">
          This console is limited to administrators. The server returned 401/403 for the access check, so no admin
          data was requested.
        </p>
        <button
          type="button"
          onClick={onRetry}
          className="inline-flex cursor-pointer items-center gap-1.5 rounded-lg border border-slate-300 px-3 py-1.5 text-xs font-medium text-slate-700 hover:bg-slate-100 dark:border-slate-700 dark:text-slate-200 dark:hover:bg-slate-800"
        >
          <RefreshCw className="h-3.5 w-3.5" />
          Retry access check
        </button>
      </div>
    );
  }

  return (
    <div className="mx-auto max-w-md space-y-3 rounded-xl border border-amber-200 bg-white p-6 text-center dark:border-amber-900 dark:bg-slate-900">
      <AlertTriangle className="mx-auto h-8 w-8 text-amber-600 dark:text-amber-400" />
      <h2 className="font-display text-base font-semibold text-slate-900 dark:text-slate-100">Could not verify access</h2>
      <p className="text-xs leading-relaxed text-slate-600 dark:text-slate-400">
        The administrator status check failed. Your session may be invalid or the network may be unavailable. No
        admin data was requested.
      </p>
      <button
        type="button"
        onClick={onRetry}
        className="inline-flex cursor-pointer items-center gap-1.5 rounded-lg border border-slate-300 px-3 py-1.5 text-xs font-medium text-slate-700 hover:bg-slate-100 dark:border-slate-700 dark:text-slate-200 dark:hover:bg-slate-800"
      >
        <RefreshCw className="h-3.5 w-3.5" />
        Retry access check
      </button>
    </div>
  );
}

export function AdminConsoleView({ adminState, onRetryAdminCheck, onNotify }: AdminConsoleViewProps) {
  const enabled = adminState === 'admin';

  const loadSystem = useCallback(async (signal: AbortSignal): Promise<AdminStatus> => {
    return adminFetch<AdminStatus>('/api/admin/status', { signal });
  }, []);

  const loadFlags = useCallback(async (signal: AbortSignal): Promise<FlagsResponse> => {
    return adminFetch<FlagsResponse>('/api/admin/flags', { signal });
  }, []);

  const loadVault = useCallback(async (signal: AbortSignal): Promise<VaultResponse> => {
    return adminFetch<VaultResponse>('/api/admin/vault', { signal });
  }, []);

  const loadMesh = useCallback(async (signal: AbortSignal): Promise<MeshStatus> => {
    return adminFetch<MeshStatus>('/api/admin/mesh', { signal });
  }, []);

  const loadAudit = useCallback(async (signal: AbortSignal): Promise<AuditResponse> => {
    return adminFetch<AuditResponse>('/api/admin/audit?limit=50', { signal });
  }, []);

  const { data: system, status: systemStatus, error: systemError, reload: reloadSystem } =
    useAdminResource<AdminStatus>(loadSystem, enabled);
  const { data: flagsResponse, status: flagsStatus, error: flagsError, reload: reloadFlags } =
    useAdminResource<FlagsResponse>(loadFlags, enabled);
  const { data: vaultResponse, status: vaultStatus, error: vaultError, reload: reloadVault } =
    useAdminResource<VaultResponse>(loadVault, enabled);
  const { data: mesh, status: meshStatus, error: meshError, reload: reloadMesh } =
    useAdminResource<MeshStatus>(loadMesh, enabled);
  const { data: auditResponse, status: auditStatus, error: auditError, reload: reloadAudit } =
    useAdminResource<AuditResponse>(loadAudit, enabled);

  const [displayFlags, setDisplayFlags] = useState<Record<string, boolean> | null>(null);
  const [pendingFlag, setPendingFlag] = useState<string | null>(null);
  const [flagNotice, setFlagNotice] = useState<string | null>(null);
  const [flagError, setFlagError] = useState<string | null>(null);

  const [vaultForm, setVaultForm] = useState({ service: '', account: '', secret: '', note: '' });
  const [vaultSaving, setVaultSaving] = useState(false);
  const [vaultActionBusy, setVaultActionBusy] = useState(false);
  const [vaultFormError, setVaultFormError] = useState<string | null>(null);
  const [vaultActionError, setVaultActionError] = useState<string | null>(null);

  const [meshAction, setMeshAction] = useState<MeshAction | null>(null);
  const [meshActionError, setMeshActionError] = useState<string | null>(null);

  const [confirm, setConfirm] = useState<ConfirmState | null>(null);
  const [refreshing, setRefreshing] = useState(false);

  useEffect(() => {
    if (flagsResponse?.flags) setDisplayFlags(flagsResponse.flags);
  }, [flagsResponse]);

  const handleToggleFlag = async (key: string) => {
    if (!displayFlags || pendingFlag) return;

    const previous = displayFlags;
    const next = { ...previous, [key]: !previous[key] };
    setPendingFlag(key);
    setFlagError(null);
    setFlagNotice(null);
    setDisplayFlags(next);

    try {
      const response = await adminFetch<FlagsResponse>('/api/admin/flags', {
        method: 'PUT',
        body: JSON.stringify({ flags: next }),
      });
      const authoritative = response.flags || next;
      setDisplayFlags(authoritative);
      setFlagNotice(
        `"${key}" is now ${authoritative[key] ? 'on' : 'off'}. The server wrote a flags.update audit entry — see the Audit section.`
      );
      await reloadAudit();
    } catch (error) {
      setDisplayFlags(previous);
      setFlagError(toErrorMessage(error));
    } finally {
      setPendingFlag(null);
    }
  };

  const handleAddVault = async (event: React.FormEvent<HTMLFormElement>) => {
    event.preventDefault();
    if (vaultSaving) return;

    const service = vaultForm.service.trim();
    const account = vaultForm.account.trim();
    const secret = vaultForm.secret;

    if (!service || !account || !secret) {
      setVaultFormError('Service, account, and secret are required.');
      return;
    }

    setVaultSaving(true);
    setVaultFormError(null);
    try {
      await adminFetch<VaultEntry>('/api/admin/vault', {
        method: 'POST',
        body: JSON.stringify({
          service,
          account,
          secret,
          note: vaultForm.note.trim() || undefined,
        }),
      });
      setVaultForm({ service: '', account: '', secret: '', note: '' });
      await reloadVault();
      await reloadAudit();
      onNotify('Vault entry saved. Only a masked hint is stored and returned.');
    } catch (error) {
      setVaultFormError(toErrorMessage(error));
    } finally {
      setVaultSaving(false);
    }
  };

  const deleteVaultEntry = async (entry: VaultEntry) => {
    setConfirm(null);
    setVaultActionBusy(true);
    setVaultActionError(null);
    try {
      await adminFetch<{ ok: true }>(`/api/admin/vault/${encodeURIComponent(entry.id)}`, { method: 'DELETE' });
      await reloadVault();
      await reloadAudit();
      onNotify(`Deleted vault entry ${entry.service}/${entry.account}.`);
    } catch (error) {
      setVaultActionError(toErrorMessage(error));
    } finally {
      setVaultActionBusy(false);
    }
  };

  const requestDeleteVault = (entry: VaultEntry) => {
    setConfirm({
      title: 'Delete this vault entry?',
      description: `${entry.service} / ${entry.account} and its encrypted secret will be permanently removed. This cannot be undone.`,
      confirmLabel: 'Delete entry',
      tone: 'danger',
      onConfirm: () => void deleteVaultEntry(entry),
    });
  };

  const runMeshAction = async (action: MeshAction) => {
    setMeshAction(action);
    setMeshActionError(null);
    try {
      const response = await adminFetch<MeshActionResponse>(`/api/admin/mesh/${action}`, { method: 'POST' });
      await reloadMesh();
      await reloadAudit();
      if (action === 'flush') {
        onNotify(`Override inbox flushed. Remaining in queue: ${response.flushed?.remaining ?? 'unknown'}.`);
      } else if (action === 'restore-master') {
        onNotify('Master node restored. Mesh state refreshed.');
      } else {
        onNotify('Master cutoff simulated. Mesh state refreshed.');
      }
    } catch (error) {
      setMeshActionError(toErrorMessage(error));
    } finally {
      setMeshAction(null);
    }
  };

  const requestMeshAction = (action: MeshAction) => {
    const copy = MESH_ACTION_COPY[action];
    setConfirm({
      title: copy.title,
      description: copy.description,
      confirmLabel: copy.confirmLabel,
      tone: 'danger',
      onConfirm: () => void runMeshAction(action),
    });
  };

  const refreshAll = async () => {
    setRefreshing(true);
    try {
      await Promise.all([reloadSystem(), reloadFlags(), reloadVault(), reloadMesh(), reloadAudit()]);
    } finally {
      setRefreshing(false);
    }
  };

  const anyBusy =
    refreshing || pendingFlag !== null || vaultSaving || vaultActionBusy || meshAction !== null;

  if (adminState !== 'admin') {
    return <AccessPanel state={adminState} onRetry={onRetryAdminCheck} />;
  }

  return (
    <div className="space-y-4">
      <div className="flex flex-col gap-3 sm:flex-row sm:items-center sm:justify-between">
        <div className="flex items-start gap-3">
          <span className="flex h-9 w-9 shrink-0 items-center justify-center rounded-lg bg-sky-600 text-white">
            <ShieldCheck className="h-5 w-5" />
          </span>
          <div>
            <h1 className="font-display text-lg font-semibold text-slate-900 dark:text-slate-100">Admin Console</h1>
            <p className="text-xs text-slate-500 dark:text-slate-400">
              Restricted to administrators. Every write is recorded in the audit log.
            </p>
          </div>
        </div>
        <div className="flex items-center gap-2">
          <span className="inline-flex items-center gap-1.5 rounded-full border border-emerald-200 bg-emerald-50 px-2.5 py-1 text-[11px] font-medium text-emerald-700 dark:border-emerald-900 dark:bg-emerald-950/40 dark:text-emerald-300">
            <ShieldCheck className="h-3.5 w-3.5" />
            Administrator
          </span>
          <button
            type="button"
            onClick={() => void refreshAll()}
            disabled={anyBusy}
            className="inline-flex cursor-pointer items-center gap-1.5 rounded-lg border border-slate-300 px-2.5 py-1.5 text-xs font-medium text-slate-700 hover:bg-slate-100 disabled:cursor-not-allowed disabled:opacity-60 dark:border-slate-700 dark:text-slate-200 dark:hover:bg-slate-800"
          >
            <RefreshCw className={`h-3.5 w-3.5 ${refreshing ? 'animate-spin' : ''}`} />
            Refresh
          </button>
        </div>
      </div>

      <SectionCard
        title="System"
        description="Live process, pubsub, vault, and feature-flag counts from GET /api/admin/status."
        icon={Cpu}
        actions={systemStatus === 'loading' ? <Loader2 className="h-4 w-4 animate-spin text-slate-400" /> : null}
      >
        {systemStatus === 'loading' ? (
          <LoadingRows rows={2} />
        ) : systemStatus === 'error' || !system ? (
          <ErrorState message={systemError || 'Unable to load system status.'} onRetry={reloadSystem} />
        ) : (
          <div className="grid gap-3 sm:grid-cols-2 xl:grid-cols-4">
            <StatCard icon={Cpu} label="Uptime" value={formatUptime(system.uptime_seconds)} />
            <StatCard
              icon={Server}
              label="Pubsub mode"
              value={system.pubsub === 'redis' ? 'Redis' : 'In-process'}
            />
            <StatCard icon={Database} label="Vault entries" value={String(system.vault_entries)} />
            <StatCard icon={ToggleLeft} label="Feature flags" value={String(Object.keys(system.flags).length)} />
          </div>
        )}
      </SectionCard>

      <div className="grid gap-4 xl:grid-cols-2">
        <SectionCard
          title="Feature Flags"
          description="Toggle platform features. Changes take effect immediately and are audited."
          icon={ToggleLeft}
          actions={flagsStatus === 'loading' ? <Loader2 className="h-4 w-4 animate-spin text-slate-400" /> : null}
        >
          {flagsStatus === 'loading' ? (
            <LoadingRows rows={4} />
          ) : flagsStatus === 'error' || !flagsResponse ? (
            <ErrorState message={flagsError || 'Unable to load feature flags.'} onRetry={reloadFlags} />
          ) : (
            <>
              <div className="divide-y divide-slate-100 dark:divide-slate-800">
                {Object.entries(displayFlags || {}).map(([key, value]) => {
                  const meta = FLAG_META[key] || { label: key, description: 'No description available.' };
                  return (
                    <div key={key} className="flex items-start justify-between gap-3 py-3">
                      <div className="min-w-0">
                        <div className="flex items-center gap-2">
                          <span className="text-xs font-medium text-slate-900 dark:text-slate-100">{meta.label}</span>
                          {pendingFlag === key && <Loader2 className="h-3 w-3 animate-spin text-slate-400" />}
                        </div>
                        <p className="mt-0.5 text-[11px] text-slate-500 dark:text-slate-400">{meta.description}</p>
                        <p className="mt-1 font-mono text-[10px] text-slate-400 dark:text-slate-500">{key}</p>
                      </div>
                      <button
                        type="button"
                        role="switch"
                        aria-checked={Boolean(value)}
                        aria-label={`Toggle ${meta.label}`}
                        disabled={pendingFlag !== null}
                        onClick={() => void handleToggleFlag(key)}
                        className={`relative inline-flex h-5 w-9 shrink-0 cursor-pointer items-center rounded-full transition-colors disabled:cursor-not-allowed disabled:opacity-60 ${
                          value ? 'bg-sky-600' : 'bg-slate-300 dark:bg-slate-700'
                        }`}
                      >
                        <span
                          className={`inline-block h-4 w-4 transform rounded-full bg-white transition-transform ${
                            value ? 'translate-x-4' : 'translate-x-0.5'
                          }`}
                        />
                      </button>
                    </div>
                  );
                })}
              </div>
              {flagNotice && <div className="mt-3"><SuccessBanner message={flagNotice} /></div>}
              {flagError && (
                <div className="mt-3">
                  <ErrorBanner message={`${flagError} Previous value restored.`} />
                </div>
              )}
            </>
          )}
        </SectionCard>

        <SectionCard
          title="Vault"
          description="Encrypted credentials. Only masked hints are exposed; secrets are never returned by the API."
          icon={Database}
          actions={
            <span className="font-mono text-[11px] text-slate-500 dark:text-slate-400">
              {vaultResponse?.count ?? 0} entries
            </span>
          }
        >
          <form onSubmit={handleAddVault} className="space-y-3">
            <div className="grid gap-3 sm:grid-cols-2">
              <label className="block">
                <span className="mb-1 block text-[11px] font-medium text-slate-600 dark:text-slate-400">Service</span>
                <input
                  value={vaultForm.service}
                  onChange={(event) => setVaultForm((form) => ({ ...form, service: event.target.value }))}
                  disabled={vaultSaving}
                  placeholder="llm"
                  className={inputClass}
                />
              </label>
              <label className="block">
                <span className="mb-1 block text-[11px] font-medium text-slate-600 dark:text-slate-400">Account</span>
                <input
                  value={vaultForm.account}
                  onChange={(event) => setVaultForm((form) => ({ ...form, account: event.target.value }))}
                  disabled={vaultSaving}
                  placeholder="primary"
                  className={inputClass}
                />
              </label>
              <label className="block sm:col-span-2">
                <span className="mb-1 block text-[11px] font-medium text-slate-600 dark:text-slate-400">Secret</span>
                <input
                  type="password"
                  autoComplete="new-password"
                  value={vaultForm.secret}
                  onChange={(event) => setVaultForm((form) => ({ ...form, secret: event.target.value }))}
                  disabled={vaultSaving}
                  placeholder="Enter the credential (never stored in plaintext)"
                  className={inputClass}
                />
              </label>
              <label className="block sm:col-span-2">
                <span className="mb-1 block text-[11px] font-medium text-slate-600 dark:text-slate-400">
                  Note (optional)
                </span>
                <input
                  value={vaultForm.note}
                  onChange={(event) => setVaultForm((form) => ({ ...form, note: event.target.value }))}
                  disabled={vaultSaving}
                  placeholder="Usage context"
                  className={inputClass}
                />
              </label>
            </div>
            <div className="flex flex-wrap items-center justify-between gap-2">
              <p className="flex items-center gap-1.5 text-[11px] text-slate-500 dark:text-slate-400">
                <Lock className="h-3 w-3" />
                Encrypted at rest; only a masked hint is stored.
              </p>
              <button
                type="submit"
                disabled={vaultSaving || !vaultForm.service.trim() || !vaultForm.account.trim() || !vaultForm.secret}
                className="inline-flex cursor-pointer items-center gap-1.5 rounded-lg bg-sky-600 px-3 py-1.5 text-xs font-semibold text-white hover:bg-sky-700 disabled:cursor-not-allowed disabled:opacity-60"
              >
                {vaultSaving ? <Loader2 className="h-3.5 w-3.5 animate-spin" /> : <Plus className="h-3.5 w-3.5" />}
                Add entry
              </button>
            </div>
            {vaultFormError && <ErrorBanner message={vaultFormError} />}
          </form>

          <div className="mt-4">
            {vaultStatus === 'loading' ? (
              <LoadingRows rows={3} />
            ) : vaultStatus === 'error' || !vaultResponse ? (
              <ErrorState message={vaultError || 'Unable to load vault entries.'} onRetry={reloadVault} />
            ) : vaultResponse.entries.length === 0 ? (
              <EmptyState
                icon={Lock}
                title="No vault entries"
                description="Add a service credential above. Only its masked hint will be visible here."
              />
            ) : (
              <ul className="divide-y divide-slate-100 dark:divide-slate-800">
                {vaultResponse.entries.map((entry) => (
                  <li key={entry.id} className="flex items-start justify-between gap-3 py-3">
                    <div className="min-w-0">
                      <div className="flex items-center gap-1.5 text-xs font-medium text-slate-900 dark:text-slate-100">
                        <span>{entry.service}</span>
                        <span className="text-slate-400">/</span>
                        <span className="truncate">{entry.account}</span>
                      </div>
                      <p className="mt-0.5 font-mono text-[11px] text-slate-500 dark:text-slate-400">{entry.hint}</p>
                      {entry.note && <p className="mt-1 text-[11px] text-slate-500 dark:text-slate-400">{entry.note}</p>}
                      <p className="mt-1 text-[10px] text-slate-400 dark:text-slate-500">
                        Added {formatDateTime(entry.created_at)} · updated {formatDateTime(entry.updated_at)}
                      </p>
                    </div>
                    <button
                      type="button"
                      onClick={() => requestDeleteVault(entry)}
                      disabled={vaultActionBusy}
                      className="inline-flex shrink-0 cursor-pointer items-center gap-1.5 rounded-lg border border-rose-200 px-2 py-1 text-[11px] font-medium text-rose-700 hover:bg-rose-50 disabled:cursor-not-allowed disabled:opacity-60 dark:border-rose-900 dark:text-rose-300 dark:hover:bg-rose-950/40"
                    >
                      <Trash2 className="h-3.5 w-3.5" />
                      Delete
                    </button>
                  </li>
                ))}
              </ul>
            )}
            {vaultActionError && <div className="mt-3"><ErrorBanner message={vaultActionError} /></div>}
          </div>
        </SectionCard>
      </div>

      <SectionCard
        title="Mesh"
        description="Master/substitute node state and the override inbox. Actions are audited and refresh the view."
        icon={Server}
        actions={meshStatus === 'loading' ? <Loader2 className="h-4 w-4 animate-spin text-slate-400" /> : null}
      >
        {meshStatus === 'loading' ? (
          <LoadingRows rows={4} />
        ) : meshStatus === 'error' || !mesh ? (
          <ErrorState message={meshError || 'Unable to load mesh status.'} onRetry={reloadMesh} />
        ) : (
          <div className="space-y-4">
            <div className="grid gap-3 sm:grid-cols-2 xl:grid-cols-4">
              <StatCard icon={Server} label="Current epoch" value={String(mesh.current_epoch)} />
              <StatCard icon={ShieldCheck} label="Active substitute" value={mesh.active_substitute || 'None'} />
              <StatCard icon={Server} label="Master" value={mesh.master_id} />
              <StatCard
                icon={Database}
                label="Queue depth"
                value={String(mesh.queue_depth)}
                hint={`${mesh.inbox_total} total in inbox`}
              />
            </div>

            <div className="flex flex-wrap items-center gap-2">
              <button
                type="button"
                onClick={() => requestMeshAction('simulate-cutoff')}
                disabled={meshAction !== null}
                className="inline-flex cursor-pointer items-center gap-1.5 rounded-lg border border-slate-300 px-2.5 py-1.5 text-xs font-medium text-slate-700 hover:bg-slate-100 disabled:cursor-not-allowed disabled:opacity-60 dark:border-slate-700 dark:text-slate-200 dark:hover:bg-slate-800"
              >
                {meshAction === 'simulate-cutoff' ? (
                  <Loader2 className="h-3.5 w-3.5 animate-spin" />
                ) : (
                  <FlaskConical className="h-3.5 w-3.5" />
                )}
                Simulate cutoff
              </button>
              <button
                type="button"
                onClick={() => requestMeshAction('flush')}
                disabled={meshAction !== null}
                className="inline-flex cursor-pointer items-center gap-1.5 rounded-lg border border-slate-300 px-2.5 py-1.5 text-xs font-medium text-slate-700 hover:bg-slate-100 disabled:cursor-not-allowed disabled:opacity-60 dark:border-slate-700 dark:text-slate-200 dark:hover:bg-slate-800"
              >
                {meshAction === 'flush' ? <Loader2 className="h-3.5 w-3.5 animate-spin" /> : <RotateCcw className="h-3.5 w-3.5" />}
                Flush overrides
              </button>
              <button
                type="button"
                onClick={() => requestMeshAction('restore-master')}
                disabled={meshAction !== null}
                className="inline-flex cursor-pointer items-center gap-1.5 rounded-lg border border-slate-300 px-2.5 py-1.5 text-xs font-medium text-slate-700 hover:bg-slate-100 disabled:cursor-not-allowed disabled:opacity-60 dark:border-slate-700 dark:text-slate-200 dark:hover:bg-slate-800"
              >
                {meshAction === 'restore-master' ? (
                  <Loader2 className="h-3.5 w-3.5 animate-spin" />
                ) : (
                  <Server className="h-3.5 w-3.5" />
                )}
                Restore master
              </button>
              {mesh.queue_depth > 0 && (
                <span className="inline-flex items-center gap-1.5 rounded-full bg-amber-100 px-2 py-1 text-[11px] font-medium text-amber-800 dark:bg-amber-950 dark:text-amber-300">
                  <AlertTriangle className="h-3 w-3" />
                  {mesh.queue_depth} override(s) queued
                </span>
              )}
            </div>

            <div className="grid gap-3 sm:grid-cols-2 xl:grid-cols-4">
              <StatCard icon={Database} label="Received" value={String(mesh.counters.received)} />
              <StatCard icon={Database} label="Duplicates" value={String(mesh.counters.duplicates)} />
              <StatCard icon={Database} label="Rejected" value={String(mesh.counters.rejected)} />
              <StatCard icon={Database} label="Flushed" value={String(mesh.counters.flushed)} />
            </div>

            {meshActionError && <ErrorBanner message={meshActionError} />}

            <div className="overflow-x-auto">
              <table className="w-full min-w-[860px] border-collapse text-left">
                <thead>
                  <tr className="border-b border-slate-200 text-[10px] uppercase tracking-wide text-slate-500 dark:border-slate-800 dark:text-slate-400">
                    <th className="py-2 pr-3 font-medium">Node</th>
                    <th className="py-2 pr-3 font-medium">Zone</th>
                    <th className="py-2 pr-3 font-medium">Role</th>
                    <th className="py-2 pr-3 font-medium">Sensors</th>
                    <th className="py-2 pr-3 font-medium">Cellular</th>
                    <th className="py-2 pr-3 font-medium">Battery</th>
                    <th className="py-2 pr-3 font-medium">RSSI</th>
                    <th className="py-2 pr-3 font-medium">Last beacon</th>
                    <th className="py-2 font-medium">Epoch</th>
                  </tr>
                </thead>
                <tbody className="divide-y divide-slate-100 dark:divide-slate-800">
                  {mesh.nodes.map((node) => (
                    <tr key={node.node_id}>
                      <td className="py-2 pr-3 font-mono text-[11px] text-slate-700 dark:text-slate-300">{node.node_id}</td>
                      <td className="py-2 pr-3 text-xs text-slate-600 dark:text-slate-400">{node.zone_id}</td>
                      <td className="py-2 pr-3"><RoleBadge role={node.role} /></td>
                      <td className="py-2 pr-3 text-xs text-slate-600 dark:text-slate-400">
                        {node.sensors.length > 0 ? node.sensors.join(', ') : '—'}
                      </td>
                      <td className="py-2 pr-3 text-xs text-slate-600 dark:text-slate-400">
                        {node.cellular_up ? 'Up' : 'Down'}
                      </td>
                      <td className="py-2 pr-3 font-mono text-xs text-slate-600 dark:text-slate-400">
                        {Math.round(node.battery_pct)}%
                      </td>
                      <td className="py-2 pr-3 font-mono text-xs text-slate-600 dark:text-slate-400">
                        {Math.round(node.rssi)}
                      </td>
                      <td className="py-2 pr-3 font-mono text-[11px] text-slate-500 dark:text-slate-400">
                        {node.beacon_age_seconds === null
                          ? '—'
                          : `${node.beacon_age_seconds}s ago`}
                      </td>
                      <td className="py-2 font-mono text-xs text-slate-600 dark:text-slate-400">{node.epoch_id}</td>
                    </tr>
                  ))}
                </tbody>
              </table>
            </div>
          </div>
        )}
      </SectionCard>

      <TwinNetworkPanel onNotify={onNotify} />

      <SectionCard
        title="Audit Log"
        description="Recent administrator and system actions (newest first)."
        icon={FileText}
        actions={<span className="font-mono text-[11px] text-slate-500 dark:text-slate-400">limit 50</span>}
      >
        {auditStatus === 'loading' ? (
          <LoadingRows rows={6} />
        ) : auditStatus === 'error' || !auditResponse ? (
          <ErrorState message={auditError || 'Unable to load audit entries.'} onRetry={reloadAudit} />
        ) : auditResponse.entries.length === 0 ? (
          <EmptyState
            icon={FileText}
            title="No audit entries"
            description="Administrator actions will appear here."
          />
        ) : (
          <>
            <div className="overflow-x-auto">
              <table className="w-full min-w-[760px] border-collapse text-left">
                <thead>
                  <tr className="border-b border-slate-200 text-[10px] uppercase tracking-wide text-slate-500 dark:border-slate-800 dark:text-slate-400">
                    <th className="py-2 pr-3 font-medium">Time</th>
                    <th className="py-2 pr-3 font-medium">Actor</th>
                    <th className="py-2 pr-3 font-medium">Action</th>
                    <th className="py-2 pr-3 font-medium">Target</th>
                    <th className="py-2 font-medium">Outcome</th>
                  </tr>
                </thead>
                <tbody className="divide-y divide-slate-100 dark:divide-slate-800">
                  {auditResponse.entries.map((entry) => (
                    <tr key={entry.id} className="align-middle">
                      <td className="whitespace-nowrap py-2 pr-3 font-mono text-[11px] text-slate-500 dark:text-slate-400">
                        {formatDateTime(entry.created_at)}
                      </td>
                      <td className="py-2 pr-3 text-xs text-slate-700 dark:text-slate-300">{entry.actor}</td>
                      <td className="py-2 pr-3">
                        <code className="rounded bg-slate-100 px-1.5 py-0.5 font-mono text-[11px] text-slate-700 dark:bg-slate-800 dark:text-slate-300">
                          {entry.action}
                        </code>
                      </td>
                      <td
                        className="py-2 pr-3 text-xs text-slate-600 dark:text-slate-400"
                        title={entry.target}
                      >
                        {truncate(entry.target, 40)}
                      </td>
                      <td className="py-2">
                        <OutcomeBadge outcome={entry.outcome} />
                      </td>
                    </tr>
                  ))}
                </tbody>
              </table>
            </div>
            <p className="mt-2 text-[10px] text-slate-400 dark:text-slate-500">
              Showing the 50 most recent entries.
            </p>
          </>
        )}
      </SectionCard>

      {confirm && (
        <ConfirmDialog
          state={confirm}
          busy={pendingFlag !== null || vaultActionBusy || meshAction !== null}
          onCancel={() => setConfirm(null)}
        />
      )}
    </div>
  );
}