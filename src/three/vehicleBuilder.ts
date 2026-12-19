import * as THREE from 'three';
import type { VehicleClass, VehicleRoutingMode } from '../types/infraguard';

export type VehicleArchetype = VehicleClass;

export interface VehicleAgent {
  x: number;
  laneZ: number;
  dir: 1 | -1;
  speed: number;
  archetype: VehicleArchetype;
  length: number;
  width: number;
  bodyHeight: number;
  hasCargo: boolean;
  queueSlotOffset: number;
}

const MAX_VEHICLES = 22;
const WHEELS_PER_VEHICLE = 4;

const PALETTE: Record<VehicleArchetype, number[]> = {
  CAR: [0x2563eb, 0xe2e8f0, 0x0d9488, 0x475569, 0x3b82f6],
  BUS: [0xf59e0b, 0x0284c7, 0xd97706],
  LIGHT_TRUCK: [0x64748b, 0x94a3b8, 0x38bdf8],
  HEAVY_TRUCK: [0xb45309, 0x1e3a8a, 0x334155],
  EMERGENCY: [0xf8fafc, 0xf1f5f9],
};

const _matHelper = new THREE.Object3D();
const _colorTmp = new THREE.Color();

export interface CompositeTrafficFleet {
  group: THREE.Group;
  update: (
    delta: number,
    speedMultiplier: number,
    density: number,
    deckBounceY: number,
    highDetail: boolean,
    routingMode?: VehicleRoutingMode,
    speedLimitKmh?: number,
    simTime?: number
  ) => void;
  dispose: () => void;
}

function isClassAllowed(archetype: VehicleArchetype, mode: VehicleRoutingMode): boolean {
  if (mode === 'NO_VEHICLES_CLOSED') return false;
  if (mode === 'EMERGENCY_ONLY') return archetype === 'EMERGENCY';
  if (mode === 'LIGHT_ONLY') {
    return archetype === 'CAR' || archetype === 'LIGHT_TRUCK' || archetype === 'EMERGENCY';
  }
  return true;
}

export function createCompositeTrafficFleet(): CompositeTrafficFleet {
  const group = new THREE.Group();

  const unitBoxGeo = new THREE.BoxGeometry(1, 1, 1);
  const wheelGeo = new THREE.CylinderGeometry(0.18, 0.18, 0.14, 12);
  wheelGeo.rotateX(Math.PI / 2);

  const chassisMat = new THREE.MeshStandardMaterial({
    roughness: 0.38,
    metalness: 0.45,
  });
  const cabinMat = new THREE.MeshStandardMaterial({
    color: 0xbfe3f7,
    roughness: 0.15,
    metalness: 0.75,
  });
  const cargoMat = new THREE.MeshStandardMaterial({
    roughness: 0.62,
    metalness: 0.24,
  });
  const wheelMat = new THREE.MeshStandardMaterial({
    color: 0x18181b,
    roughness: 0.85,
    metalness: 0.12,
  });
  const headLightMat = new THREE.MeshBasicMaterial({ color: 0xfef3c7 });
  const tailLightMat = new THREE.MeshBasicMaterial({ color: 0xef4444 });
  const beaconMat = new THREE.MeshBasicMaterial({ color: 0xffffff });

  const chassisMesh = new THREE.InstancedMesh(unitBoxGeo, chassisMat, MAX_VEHICLES);
  const cabinMesh = new THREE.InstancedMesh(unitBoxGeo, cabinMat, MAX_VEHICLES);
  const cargoMesh = new THREE.InstancedMesh(unitBoxGeo, cargoMat, MAX_VEHICLES);
  const wheelMesh = new THREE.InstancedMesh(wheelGeo, wheelMat, MAX_VEHICLES * WHEELS_PER_VEHICLE);
  const headLightMesh = new THREE.InstancedMesh(unitBoxGeo, headLightMat, MAX_VEHICLES);
  const tailLightMesh = new THREE.InstancedMesh(unitBoxGeo, tailLightMat, MAX_VEHICLES);
  const beaconMesh = new THREE.InstancedMesh(unitBoxGeo, beaconMat, MAX_VEHICLES);

  chassisMesh.castShadow = true;
  cargoMesh.castShadow = true;

  [chassisMesh, cabinMesh, cargoMesh, wheelMesh, headLightMesh, tailLightMesh, beaconMesh].forEach((m) => {
    m.frustumCulled = false;
  });

  const agents: VehicleAgent[] = Array.from({ length: MAX_VEHICLES }, (_, i) => {
    const dir: 1 | -1 = i % 2 === 0 ? 1 : -1;
    const isOuter = i % 4 >= 2;
    const laneZ = dir === 1 ? (isOuter ? 1.55 : 0.72) : isOuter ? -1.55 : -0.72;

    let archetype: VehicleArchetype = 'CAR';
    if (i === 2 || i === 9 || i === 16) archetype = 'EMERGENCY';
    else if (i % 7 === 0) archetype = 'HEAVY_TRUCK';
    else if (i % 5 === 0) archetype = 'BUS';
    else if (i % 3 === 0) archetype = 'LIGHT_TRUCK';

    const dims =
      archetype === 'HEAVY_TRUCK'
        ? { length: 2.85, width: 0.92, bodyHeight: 0.36, speed: 2.3, hasCargo: true }
        : archetype === 'BUS'
        ? { length: 2.55, width: 0.88, bodyHeight: 0.85, speed: 2.6, hasCargo: false }
        : archetype === 'LIGHT_TRUCK'
        ? { length: 1.95, width: 0.82, bodyHeight: 0.38, speed: 3.1, hasCargo: true }
        : archetype === 'EMERGENCY'
        ? { length: 2.05, width: 0.84, bodyHeight: 0.36, speed: 4.3, hasCargo: true }
        : { length: 1.45, width: 0.74, bodyHeight: 0.32, speed: 3.9 + (i % 3) * 0.45, hasCargo: false };

    const colors = PALETTE[archetype];
    _colorTmp.setHex(colors[i % colors.length]);
    chassisMesh.setColorAt(i, _colorTmp);

    const cargoTint =
      archetype === 'EMERGENCY'
        ? 0xdc2626
        : archetype === 'HEAVY_TRUCK'
        ? 0xdbeafe
        : 0xe2e8f0;
    _colorTmp.setHex(cargoTint);
    cargoMesh.setColorAt(i, _colorTmp);

    _colorTmp.setHex(0xef4444);
    beaconMesh.setColorAt(i, _colorTmp);

    return {
      x: -14.2 + (i / MAX_VEHICLES) * 28.4,
      laneZ,
      dir,
      archetype,
      queueSlotOffset: (i % 5) * 3.1,
      ...dims,
    };
  });

  if (chassisMesh.instanceColor) chassisMesh.instanceColor.needsUpdate = true;
  if (cargoMesh.instanceColor) cargoMesh.instanceColor.needsUpdate = true;
  if (beaconMesh.instanceColor) beaconMesh.instanceColor.needsUpdate = true;

  group.add(chassisMesh, cabinMesh, cargoMesh, wheelMesh, headLightMesh, tailLightMesh, beaconMesh);

  const update = (
    delta: number,
    speedMultiplier: number,
    density: number,
    deckBounceY: number,
    highDetail: boolean,
    routingMode: VehicleRoutingMode = 'ALL_ALLOWED',
    speedLimitKmh = 60,
    simTime = 0
  ) => {
    const minVisible = routingMode === 'EMERGENCY_ONLY' ? MAX_VEHICLES : Math.max(4, Math.min(MAX_VEHICLES, Math.round(density * MAX_VEHICLES)));
    const activeCount = routingMode === 'EMERGENCY_ONLY' ? MAX_VEHICLES : minVisible;

    chassisMesh.count = activeCount;
    cabinMesh.count = activeCount;
    cargoMesh.count = activeCount;
    beaconMesh.count = activeCount;
    wheelMesh.count = highDetail ? activeCount * WHEELS_PER_VEHICLE : 0;
    headLightMesh.count = highDetail ? activeCount : 0;
    tailLightMesh.count = highDetail ? activeCount : 0;

    const roadY = 0.78 + deckBounceY;
    const speedFactor = routingMode === 'NO_VEHICLES_CLOSED'
      ? 1.15
      : Math.max(0.35, Math.min(1.25, speedLimitKmh / 60));

    const flashPhase = Math.floor(simTime * 7) % 2 === 0;

    for (let i = 0; i < activeCount; i++) {
      const v = agents[i];
      const allowed = isClassAllowed(v.archetype, routingMode);
      const entryGateX = v.dir === 1 ? -15.6 - v.queueSlotOffset : 15.6 + v.queueSlotOffset;

      if (allowed) {
        v.x += v.dir * v.speed * delta * speedMultiplier * speedFactor;
        if (v.dir === 1 && v.x > 16.2) v.x = -16.2;
        if (v.dir === -1 && v.x < -16.2) v.x = 16.2;
      } else {
        // Blocked vehicles on the deck evacuate off the bridge quickly, otherwise hold queued outside approach gate
        const onSpan = Math.abs(v.x) < 14.5;
        if (onSpan) {
          v.x += v.dir * v.speed * 1.45 * delta * Math.max(0.6, speedMultiplier);
          if (v.dir === 1 && v.x >= 15.2) v.x = entryGateX;
          if (v.dir === -1 && v.x <= -15.2) v.x = entryGateX;
        } else {
          // Hold neatly queued before the lowered approach barrier
          const distToGate = entryGateX - v.x;
          if (Math.abs(distToGate) > 0.15) {
            v.x += Math.sign(distToGate) * Math.min(Math.abs(distToGate), v.speed * delta * 1.5);
          }
        }
      }

      const wheelRadius = 0.16;
      const bodyCenterY = roadY + wheelRadius + v.bodyHeight * 0.5;

      // 1. Primary chassis / body
      _matHelper.position.set(v.x, bodyCenterY, v.laneZ);
      _matHelper.rotation.set(0, 0, 0);
      _matHelper.scale.set(v.length, v.bodyHeight, v.width);
      _matHelper.updateMatrix();
      chassisMesh.setMatrixAt(i, _matHelper.matrix);

      // 2. Cabin / windshield
      if (v.archetype === 'CAR') {
        _matHelper.position.set(v.x - v.dir * 0.1, bodyCenterY + v.bodyHeight * 0.5 + 0.14, v.laneZ);
        _matHelper.scale.set(v.length * 0.52, 0.28, v.width * 0.84);
      } else if (v.archetype === 'BUS') {
        _matHelper.position.set(v.x + v.dir * 0.05, bodyCenterY + 0.12, v.laneZ);
        _matHelper.scale.set(v.length * 0.88, 0.34, v.width * 0.92);
      } else {
        _matHelper.position.set(
          v.x + v.dir * (v.length * 0.31),
          bodyCenterY + v.bodyHeight * 0.5 + 0.26,
          v.laneZ
        );
        _matHelper.scale.set(v.length * 0.32, 0.52, v.width * 0.9);
      }
      _matHelper.updateMatrix();
      cabinMesh.setMatrixAt(i, _matHelper.matrix);

      // 3. Cargo trailer / rescue module
      if (v.hasCargo) {
        const cargoH = v.archetype === 'HEAVY_TRUCK' ? 0.78 : v.archetype === 'EMERGENCY' ? 0.62 : 0.56;
        _matHelper.position.set(
          v.x - v.dir * (v.length * 0.16),
          bodyCenterY + v.bodyHeight * 0.5 + cargoH * 0.5,
          v.laneZ
        );
        _matHelper.scale.set(v.length * 0.64, cargoH, v.width * 0.94);
      } else {
        _matHelper.scale.set(0, 0, 0);
      }
      _matHelper.updateMatrix();
      cargoMesh.setMatrixAt(i, _matHelper.matrix);

      // 4. Emergency strobing lightbar on EMERGENCY units
      if (v.archetype === 'EMERGENCY') {
        _matHelper.position.set(
          v.x + v.dir * (v.length * 0.26),
          bodyCenterY + v.bodyHeight * 0.5 + 0.68,
          v.laneZ
        );
        _matHelper.scale.set(0.28, 0.14, v.width * 0.65);
        _matHelper.updateMatrix();
        beaconMesh.setMatrixAt(i, _matHelper.matrix);
        _colorTmp.setHex((flashPhase ? i % 2 === 0 : i % 2 !== 0) ? 0xef4444 : 0x38bdf8);
        beaconMesh.setColorAt(i, _colorTmp);
      } else {
        _matHelper.scale.set(0, 0, 0);
        _matHelper.updateMatrix();
        beaconMesh.setMatrixAt(i, _matHelper.matrix);
      }

      if (highDetail) {
        const axleX = v.length * 0.32;
        const wheelZ = v.width * 0.46;
        const offsets: [number, number][] = [
          [-axleX, -wheelZ],
          [-axleX, wheelZ],
          [axleX, -wheelZ],
          [axleX, wheelZ],
        ];
        for (let w = 0; w < WHEELS_PER_VEHICLE; w++) {
          const [ox, oz] = offsets[w];
          _matHelper.position.set(v.x + ox, roadY + wheelRadius * 0.9, v.laneZ + oz);
          _matHelper.rotation.set(0, 0, 0);
          _matHelper.scale.set(1, 1, 1);
          _matHelper.updateMatrix();
          wheelMesh.setMatrixAt(i * WHEELS_PER_VEHICLE + w, _matHelper.matrix);
        }

        _matHelper.position.set(
          v.x + v.dir * (v.length * 0.5 + 0.02),
          bodyCenterY,
          v.laneZ
        );
        _matHelper.scale.set(0.05, 0.11, v.width * 0.72);
        _matHelper.updateMatrix();
        headLightMesh.setMatrixAt(i, _matHelper.matrix);

        _matHelper.position.set(
          v.x - v.dir * (v.length * 0.5 + 0.02),
          bodyCenterY,
          v.laneZ
        );
        _matHelper.scale.set(0.05, 0.1, v.width * 0.72);
        _matHelper.updateMatrix();
        tailLightMesh.setMatrixAt(i, _matHelper.matrix);
      }
    }

    chassisMesh.instanceMatrix.needsUpdate = true;
    cabinMesh.instanceMatrix.needsUpdate = true;
    cargoMesh.instanceMatrix.needsUpdate = true;
    beaconMesh.instanceMatrix.needsUpdate = true;
    if (beaconMesh.instanceColor) beaconMesh.instanceColor.needsUpdate = true;
    if (highDetail) {
      wheelMesh.instanceMatrix.needsUpdate = true;
      headLightMesh.instanceMatrix.needsUpdate = true;
      tailLightMesh.instanceMatrix.needsUpdate = true;
    }
  };

  const dispose = () => {
    unitBoxGeo.dispose();
    wheelGeo.dispose();
    chassisMat.dispose();
    cabinMat.dispose();
    cargoMat.dispose();
    wheelMat.dispose();
    headLightMat.dispose();
    tailLightMat.dispose();
    beaconMat.dispose();
  };

  return { group, update, dispose };
}
