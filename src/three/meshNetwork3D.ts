import * as THREE from 'three';
import type { MeshNodeRecord, MeshSnapshot, SensorDefinition } from '../types/infraguard';

/**
 * Lightweight 3D representation of the LoRaWAN mesh for the digital twin.
 * Nodes are placed from the authoritative mesh snapshot; packet hops are drawn
 * as temporary edges. The object is purely visual and is rebuilt on sync.
 */
export class MeshNetwork3DController {
  group = new THREE.Group();
  pickables: THREE.Object3D[] = [];
  private nodeObjects = new Map<string, THREE.Object3D>();

  update(
    _delta: number,
    _simTime: number,
    _paused: boolean,
    _reducedMotion: boolean
  ): void {
    // Static mesh presentation; optional gentle pulse is applied by the parent render loop.
  }

  getNodeAnchorPosition(nodeId: string, out: THREE.Vector3): boolean {
    const object = this.nodeObjects.get(nodeId);
    if (!object) return false;
    out.copy(object.position);
    return true;
  }

  dispose(): void {
    this.group.traverse((object) => {
      const mesh = object as THREE.Mesh;
      if (mesh.geometry) mesh.geometry.dispose();
      const material = (mesh as unknown as { material?: THREE.Material | THREE.Material[] }).material;
      if (Array.isArray(material)) material.forEach((entry) => entry.dispose());
      else if (material) material.dispose();
    });
    this.group.clear();
    this.pickables = [];
    this.nodeObjects.clear();
  }

  sync(
    snapshot: MeshSnapshot | null,
    sensors: SensorDefinition[],
    selectedMeshNodeId: string | null,
    _darkMode: boolean
  ): void {
    this.group.clear();
    this.pickables = [];
    this.nodeObjects.clear();
    if (!snapshot) return;

    const nodes = snapshot.nodes || [];
    const positions = new Map<string, THREE.Vector3>();

    for (const node of nodes) {
      const pos = new THREE.Vector3(...node.position_3d);
      positions.set(node.node_id, pos);
      const isBase = Boolean(node.is_base_station);
      const color = isBase ? 0x0ea5e9 : node.online ? 0x22c55e : 0xef4444;
      const material = new THREE.MeshStandardMaterial({
        color,
        emissive: node.online ? new THREE.Color(color).multiplyScalar(0.25) : new THREE.Color(0x7f1d1d),
        emissiveIntensity: 0.5,
        roughness: 0.45,
        metalness: 0.15,
      });
      const radius = isBase ? 0.38 : 0.22;
      const mesh = new THREE.Mesh(new THREE.SphereGeometry(radius, 16, 12), material);
      mesh.position.copy(pos);
      mesh.userData.meshNodeId = node.node_id;
      this.group.add(mesh);
      this.pickables.push(mesh);
      this.nodeObjects.set(node.node_id, mesh);

      if (selectedMeshNodeId === node.node_id) {
        const ringGeo = new THREE.RingGeometry(radius * 1.8, radius * 2.1, 32);
        const ringMat = new THREE.MeshBasicMaterial({
          color: 0xfbbf24,
          side: THREE.DoubleSide,
          transparent: true,
          opacity: 0.9,
        });
        const ring = new THREE.Mesh(ringGeo, ringMat);
        ring.rotation.x = -Math.PI / 2;
        ring.position.copy(pos).y += 0.05;
        this.group.add(ring);
      }
    }

    // Draw the most recent verified paths so the twin shows how packets traverse the mesh.
    const paths = snapshot.packets
      .slice()
      .sort((a, b) => Date.parse(b.created_at) - Date.parse(a.created_at))
      .slice(0, 8);
    for (const packet of paths) {
      const path = packet.hop_path || [];
      for (let i = 0; i < path.length - 1; i += 1) {
        const a = positions.get(path[i]);
        const b = positions.get(path[i + 1]);
        if (!a || !b) continue;
        const mid = a.clone().add(b).multiplyScalar(0.5);
        mid.y += 0.35;
        const start = a.clone().add(new THREE.Vector3(0, 0.3, 0));
        const end = b.clone().add(new THREE.Vector3(0, 0.3, 0));
        const curve = new THREE.QuadraticBezierCurve3(start, mid, end);
        const geo = new THREE.BufferGeometry().setFromPoints(curve.getPoints(12));
        const line = new THREE.Line(geo, new THREE.LineBasicMaterial({ color: 0x38bdf8, transparent: true, opacity: 0.55 }));
        this.group.add(line);
      }
    }

    // Tiny sensor markers make the mesh anchors meaningful in the scene.
    if (sensors.length > 0) {
      const sensorMat = new THREE.MeshBasicMaterial({ color: 0xfbbf24, transparent: true, opacity: 0.85 });
      for (const sensor of sensors.slice(0, 24)) {
        const anchor = new THREE.Mesh(new THREE.SphereGeometry(0.06, 8, 6), sensorMat);
        anchor.position.set(0, 0.55, 0);
        this.group.add(anchor);
      }
    }
  }
}