export const MESH_FAULT_LABELS: Record<string, string> = {
  NONE: 'No fault',
  BASE_POWER_LOSS: 'Base station power loss',
  BACKHAUL_FIBER_CUT: 'Backhaul fiber cut',
  STORM_ATTENUATION: 'Storm attenuation',
  RF_INTERFERENCE: 'RF interference',
  GATEWAY_UPLINK_CUT: 'Gateway uplink cut',
  MANUAL_DRILL: 'Manual drill',
};

export const MESH_NODE_ROLE_LABELS: Record<string, string> = {
  MASTER: 'Master',
  SUB_MASTER: 'Sub-master',
  GATEWAY: 'Gateway',
  NODE: 'Node',
};