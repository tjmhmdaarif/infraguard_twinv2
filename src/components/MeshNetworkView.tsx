import React, { useEffect, useState } from 'react';
import {
  Activity,
  AlertTriangle,
  CheckCircle2,
  Radio,
  ShieldCheck,
  Wifi,
} from 'lucide-react';
import type { MeshSnapshot, MeshNodeRecord } from '../types/infraguard';

const fmt = (value: unknown, digits = 1) => {
  const n = Number(value);
  return Number.isFinite(n) ? n.toFixed(digits) : '—';
};

export const MeshNetworkView: React.FC = () => {
  const [snapshot, setSnapshot] = useState<MeshSnapshot | null>(null);
  const [error, setError] = useState<string | null>(null);
  const [loading, setLoading] = useState(true);

  useEffect(() => {
    let alive = true;
    fetch('/api/mesh/state', { cache: 'no-store' })
      .then((response) => {
        if (!response.ok) throw new Error(`HTTP ${response.status}`);
        return response.json() as Promise<MeshSnapshot>;
      })
      .then((data) => {
        if (alive) setSnapshot(data);
      })
      .catch((err) => {
        if (alive) setError((err as Error)?.message || String(err));
      })
      .finally(() => {
        if (alive) setLoading(false);
      });
    return () => {
      alive = false;
    };
  }, []);

  const online = snapshot?.nodes.filter((node) => node.online) || [];
  const offline = (snapshot?.nodes || []).filter((node) => !node.online);
  const base = snapshot?.nodes.find((node) => node.is_base_station) || null;
  const master = snapshot?.nodes.find((node) => node.role === 'MASTER') || null;
  const recentPackets = snapshot?.packets || [];

  return (
    <div className="space-y-4">
      <div className="rounded-xl border border-slate-200 dark:border-slate-800 bg-white dark:bg-slate-900 p-4 flex flex-wrap items-center justify-between gap-3">
        <div>
          <h2 className="text-lg font-display font-semibold text-slate-900 dark:text-slate-100">Mesh Network</h2>
          <p className="text-xs text-slate-500 dark:text-slate-400 mt-0.5">
            LoRaWAN verified packet path · gateway and node health
          </p>
        </div>
        <div className="flex items-center gap-2">
          {loading ? (
            <span className="text-[11px] text-slate-500 dark:text-slate-400">Loading mesh…</span>
          ) : snapshot?.state.base_station_online ? (
            <span className="inline-flex items-center gap-1.5 rounded-lg border border-emerald-300 dark:border-emerald-900 bg-emerald-50 dark:bg-emerald-950/40 px-3 py-1.5 text-[11px] font-semibold text-emerald-700 dark:text-emerald-300">
              <CheckCircle2 className="w-3.5 h-3.5" /> Base station online
            </span>
          ) : (
            <span className="inline-flex items-center gap-1.5 rounded-lg border border-rose-300 dark:border-rose-900 bg-rose-50 dark:bg-rose-950/40 px-3 py-1.5 text-[11px] font-semibold text-rose-700 dark:text-rose-300">
              <AlertTriangle className="w-3.5 h-3.5" /> Base station offline
            </span>
          )}
        </div>
      </div>

      {error && (
        <div className="rounded-xl border border-rose-200 dark:border-rose-900 bg-rose-50 dark:bg-rose-950/30 p-4 text-xs text-rose-700 dark:text-rose-300">
          Could not load mesh state: {error}
        </div>
      )}

      <div className="grid grid-cols-2 lg:grid-cols-4 gap-3">
        <div className="rounded-xl border border-slate-200 dark:border-slate-800 bg-white dark:bg-slate-900 p-3">
          <div className="text-[11px] text-slate-500 dark:text-slate-400">Nodes online</div>
          <div className="mt-1 text-lg font-semibold text-slate-900 dark:text-slate-100">{online.length} / {snapshot?.nodes.length || 0}</div>
        </div>
        <div className="rounded-xl border border-slate-200 dark:border-slate-800 bg-white dark:bg-slate-900 p-3">
          <div className="text-[11px] text-slate-500 dark:text-slate-400">Packets</div>
          <div className="mt-1 text-lg font-semibold text-slate-900 dark:text-slate-100">{snapshot?.state.total_delivered ?? 0}</div>
        </div>
        <div className="rounded-xl border border-slate-200 dark:border-slate-800 bg-white dark:bg-slate-900 p-3">
          <div className="text-[11px] text-slate-500 dark:text-slate-400">Verified</div>
          <div className="mt-1 text-lg font-semibold text-slate-900 dark:text-slate-100">{snapshot?.state.total_verified ?? 0}</div>
        </div>
        <div className="rounded-xl border border-slate-200 dark:border-slate-800 bg-white dark:bg-slate-900 p-3">
          <div className="text-[11px] text-slate-500 dark:text-slate-400">Buffered</div>
          <div className="mt-1 text-lg font-semibold text-slate-900 dark:text-slate-100">{snapshot?.state.buffered_count ?? 0}</div>
        </div>
      </div>

      <div className="rounded-xl border border-slate-200 dark:border-slate-800 bg-white dark:bg-slate-900 p-4">
        <div className="flex items-center gap-2">
          <Wifi className="w-4 h-4 text-slate-400" />
          <div className="text-sm font-semibold text-slate-900 dark:text-slate-100">Nodes</div>
        </div>
        <div className="mt-3 grid grid-cols-1 md:grid-cols-2 xl:grid-cols-3 gap-2">
          {(snapshot?.nodes || []).map((node: MeshNodeRecord) => (
            <div key={node.node_id} className="rounded-lg border border-slate-200 dark:border-slate-800 p-2.5">
              <div className="flex items-center justify-between gap-2">
                <div className="flex items-center gap-1.5 text-xs font-semibold text-slate-900 dark:text-slate-100">
                  {node.is_base_station ? <Radio className="w-3.5 h-3.5 text-sky-500" /> : <Activity className="w-3.5 h-3.5 text-slate-400" />}
                  {node.short_label || node.node_id}
                </div>
                <span className={`h-2 w-2 rounded-full ${node.online ? 'bg-emerald-500' : 'bg-rose-500'}`} title={node.online ? 'online' : 'offline'} />
              </div>
              <div className="mt-1 text-[10px] text-slate-500 dark:text-slate-400">
                {node.role} · RSSI {fmt(node.rssi_dbm)} dBm · SNR {fmt(node.snr_db)} dB · {fmt(node.battery_pct, 0)}%
              </div>
            </div>
          ))}
        </div>
        {offline.length > 0 && (
          <div className="mt-2 text-[11px] text-rose-600 dark:text-rose-400">
            Offline: {offline.map((node) => node.short_label || node.node_id).join(', ')}
          </div>
        )}
      </div>

      <div className="grid grid-cols-1 lg:grid-cols-2 gap-4">
        <div className="rounded-xl border border-slate-200 dark:border-slate-800 bg-white dark:bg-slate-900 p-4">
          <div className="flex items-center gap-2">
            <ShieldCheck className="w-4 h-4 text-slate-400" />
            <div className="text-sm font-semibold text-slate-900 dark:text-slate-100">Recent packets</div>
          </div>
          <div className="mt-2 overflow-hidden rounded-lg border border-slate-200 dark:border-slate-800">
            <table className="w-full text-[11px]">
              <thead className="bg-slate-50 dark:bg-slate-950/60 text-slate-500 dark:text-slate-400">
                <tr>
                  <th className="px-2 py-1.5 text-left font-medium">Packet</th>
                  <th className="px-2 py-1.5 text-left font-medium">Origin</th>
                  <th className="px-2 py-1.5 text-left font-medium">Hops</th>
                  <th className="px-2 py-1.5 text-right font-medium">RSSI</th>
                </tr>
              </thead>
              <tbody className="divide-y divide-slate-100 dark:divide-slate-800">
                {recentPackets.slice(0, 10).map((packet) => (
                  <tr key={packet.packet_id}>
                    <td className="px-2 py-1.5 font-mono text-slate-600 dark:text-slate-300">{packet.packet_id.slice(0, 12)}</td>
                    <td className="px-2 py-1.5 text-slate-600 dark:text-slate-400">{packet.origin_sensor_id}</td>
                    <td className="px-2 py-1.5 text-slate-600 dark:text-slate-400">{packet.hop_path.join(' → ') || '—'}</td>
                    <td className="px-2 py-1.5 text-right font-mono text-slate-600 dark:text-slate-300">{fmt(packet.rssi_dbm)}</td>
                  </tr>
                ))}
              </tbody>
            </table>
            {recentPackets.length === 0 && <div className="p-3 text-center text-[11px] text-slate-500 dark:text-slate-400">No packets in the recent window.</div>}
          </div>
        </div>

        <div className="rounded-xl border border-slate-200 dark:border-slate-800 bg-white dark:bg-slate-900 p-4">
          <div className="flex items-center gap-2">
            <Activity className="w-4 h-4 text-slate-400" />
            <div className="text-sm font-semibold text-slate-900 dark:text-slate-100">Band plan & master</div>
          </div>
          <div className="mt-2 grid grid-cols-2 gap-2 text-xs text-slate-600 dark:text-slate-400">
            <div>Band</div><div className="text-right font-mono">{snapshot?.band_plan.base_frequency_mhz ? `${snapshot.band_plan.base_frequency_mhz} MHz` : '—'}</div>
            <div>Bandwidth</div><div className="text-right font-mono">{snapshot?.band_plan.bandwidth_khz ?? '—'} kHz</div>
            <div>Active master</div><div className="text-right font-mono">{master?.short_label || snapshot?.state.active_master_id || '—'}</div>
            <div>Sub-master</div><div className="text-right font-mono">{snapshot?.state.sub_master_id || '—'}</div>
          </div>
        </div>
      </div>
    </div>
  );
};

export default MeshNetworkView;