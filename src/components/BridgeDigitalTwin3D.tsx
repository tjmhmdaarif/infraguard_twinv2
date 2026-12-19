import React, { useEffect, useMemo, useRef, useState } from 'react';
import {
  Activity,
  Bell,
  Box,
  Car,
  ChartNoAxesColumn,
  ChevronDown,
  ChevronUp,
  Compass,
  ExternalLink,
  FileBox,
  Film,
  Layers,
  MapPin,
  Network,
  Pause,
  Play,
  Radio,
  RefreshCw,
  RotateCcw,
  Send,
  SlidersVertical,
  Tag,
  Thermometer,
  TriangleAlert,
  Waves,
  WifiOff,
  X,
} from 'lucide-react';
import {
  ACESFilmicToneMapping,
  AdditiveBlending,
  BackSide,
  Box3,
  BoxGeometry,
  BufferAttribute,
  BufferGeometry,
  CanvasTexture,
  CatmullRomCurve3,
  ClampToEdgeWrapping,
  Clock,
  Color,
  ConeGeometry,
  CylinderGeometry,
  DirectionalLight,
  DoubleSide,
  EdgesGeometry,
  Float32BufferAttribute,
  FogExp2,
  FrontSide,
  Group,
  HemisphereLight,
  LineBasicMaterial,
  LineSegments,
  MathUtils,
  Mesh,
  MeshBasicMaterial,
  MeshStandardMaterial,
  OctahedronGeometry,
  OrthographicCamera,
  PCFSoftShadowMap,
  PMREMGenerator,
  PerspectiveCamera,
  PlaneGeometry,
  Points,
  PointsMaterial,
  QuadraticBezierCurve3,
  Raycaster,
  RepeatWrapping,
  RingGeometry,
  SRGBColorSpace,
  Scene,
  SphereGeometry,
  TubeGeometry,
  Vector2,
  Vector3,
  WebGLRenderer,
} from 'three';
import { OrbitControls } from 'three/examples/jsm/controls/OrbitControls.js';
import { RoomEnvironment } from 'three/examples/jsm/environments/RoomEnvironment.js';
import { GLTFLoader } from 'three/examples/jsm/loaders/GLTFLoader.js';
import { OBJLoader } from 'three/examples/jsm/loaders/OBJLoader.js';
import { deriveBridgeMetrics, getSensorAlias } from '../lib/sensorMapping';
import { MESH_FAULT_LABELS } from '../lib/meshLabels';
import { useTwinStore } from '../store/twinStore';
import { useScenarioStore } from '../store/scenarioStore';
import { createCompositeTrafficFleet } from '../three/vehicleBuilder';
import { MeshNetwork3DController } from '../three/meshNetwork3D';
import { ImportBridgeModal } from './ImportBridgeModal';
import type {
  AlertRecord,
  BridgeModel,
  HeatmapMode,
  MeshFaultCause,
  MeshSnapshot,
  SensorDefinition,
  TelemetryReading,
  VehicleRoutingState,
} from '../types/infraguard';

export interface BridgeDigitalTwin3DProps {
  bridge: BridgeModel;
  sensors: SensorDefinition[];
  readings: TelemetryReading[];
  alerts?: AlertRecord[];
  vehicleRouting?: VehicleRoutingState | null;
  selectedSensorId: string | null;
  onSelectSensor: (sensorId: string) => void;
  playbackSpeed: number;
  onChangePlaybackSpeed: (speed: number) => void;
  darkMode: boolean;
  compact?: boolean;
  meshSnapshot?: MeshSnapshot | null;
  onMeshSetBaseStation?: (online: boolean, cause?: Exclude<MeshFaultCause, 'NONE'>) => Promise<void> | void;
  onMeshSetSubMaster?: (nodeId: string | null) => Promise<void> | void;
  onMeshSendTestPacket?: () => Promise<void> | void;
  onOpenMeshTab?: () => void;
}

const CAMERA_PRESETS: Record<string, { label: string; pos: [number, number, number]; target: [number, number, number] }> = {
	overview: {
		label: "Overview",
		pos: [
			14,
			14.5,
			36
		],
		target: [
			5,
			2.5,
			-2.5
		]
	},
	base: {
		label: "Base Station",
		pos: [
			16.5,
			13,
			29
		],
		target: [
			9.5,
			3,
			-3.5
		]
	},
	front: {
		label: "Elevation",
		pos: [
			0,
			5.2,
			26
		],
		target: [
			0,
			1.4,
			0
		]
	},
	side: {
		label: "Profile",
		pos: [
			28,
			6.2,
			.2
		],
		target: [
			0,
			1.2,
			0
		]
	},
	midspan: {
		label: "Midspan",
		pos: [
			0,
			4.5,
			11
		],
		target: [
			0,
			1,
			0
		]
	},
	pylon: {
		label: "Pylon",
		pos: [
			-12,
			8.5,
			11
		],
		target: [
			-6.5,
			4,
			0
		]
	},
	pier: {
		label: "Scour",
		pos: [
			12,
			1.2,
			12
		],
		target: [
			6.5,
			-1.8,
			0
		]
	},
	plan: {
		label: "Plan",
		pos: [
			0,
			28,
			.1
		],
		target: [
			0,
			0,
			0
		]
	}
};
const HEATMAP_MODES: Array<{ id: HeatmapMode; label: string }> = [
	{
		id: "health",
		label: "Health"
	},
	{
		id: "vibration",
		label: "Vibration"
	},
	{
		id: "strain",
		label: "Strain"
	},
	{
		id: "load",
		label: "Load"
	},
	{
		id: "temperature",
		label: "Thermal"
	}
];
var SPEEDS = [
	.25,
	.5,
	1,
	2,
	5,
	10
];
var ZONE_BOUNDS = [
	{
		zoneId: "Z1-DECK-NORTH",
		short: "Z1 Deck",
		xCenter: -11,
		width: 5.5,
		height: 2.2
	},
	{
		zoneId: "Z2-DRAINAGE",
		short: "Z2 Drain",
		xCenter: -5.5,
		width: 5,
		height: 2
	},
	{
		zoneId: "Z3-MIDSPAN",
		short: "Z3 Midspan",
		xCenter: 0,
		width: 5.8,
		height: 2.4
	},
	{
		zoneId: "Z4-PYLON-WEST",
		short: "Z4 Pylon",
		xCenter: -6.5,
		width: 3,
		height: 9.2
	},
	{
		zoneId: "Z5-ABUTMENT-EAST",
		short: "Z5 Abutment",
		xCenter: 11,
		width: 5.5,
		height: 2.2
	},
	{
		zoneId: "Z6-PIER-SOUTH",
		short: "Z6 Pier",
		xCenter: 5.8,
		width: 5,
		height: 4.5
	}
];
var _targetPos = new Vector3();
var _targetLook = new Vector3();
var _vecTmp = new Vector3();
var _projVec = new Vector3();
var _stressColor = new Color();
var _stressSteelTarget = new Color(0xef4444);
var _stressConcreteTarget = new Color(0xf59e0b);
function createWaterSurfaceTexture(maxAniso: number) {
	const canvas = document.createElement("canvas");
	canvas.width = 512;
	canvas.height = 512;
	const ctx = canvas.getContext("2d")!;
	ctx.fillStyle = "#0d3b54";
	ctx.fillRect(0, 0, 512, 512);
	for (let i = 0; i < 420; i++) {
		const x = i * 97 % 512;
		const y = i * 53 % 512;
		const len = 18 + i % 40;
		ctx.strokeStyle = i % 3 === 0 ? "rgba(186, 230, 253, 0.16)" : "rgba(56, 189, 248, 0.10)";
		ctx.lineWidth = 1.5;
		ctx.beginPath();
		ctx.moveTo(x, y);
		ctx.bezierCurveTo(x + 6, y + len * .35, x - 6, y + len * .65, x, y + len);
		ctx.stroke();
	}
	const tex = new CanvasTexture(canvas);
	tex.colorSpace = SRGBColorSpace;
	tex.wrapS = RepeatWrapping;
	tex.wrapT = RepeatWrapping;
	tex.repeat.set(8, 5);
	tex.anisotropy = maxAniso;
	return tex;
}
function drawGantrySignCanvas(canvas: HTMLCanvasElement, routing: any, topAlert: any, metrics: any) {
	const ctx = canvas.getContext("2d")!;
	if (!ctx) return;
	const w = canvas.width;
	const h = canvas.height;
	const isClosed = routing?.mode === "NO_VEHICLES_CLOSED" || routing?.maintenance_mode;
	const isEmergencyOnly = routing?.mode === "EMERGENCY_ONLY";
	const isLightOnly = routing?.mode === "LIGHT_ONLY";
	const isCritical = isClosed || isEmergencyOnly || topAlert?.severity === "CRITICAL";
	ctx.fillStyle = "#05080f";
	ctx.fillRect(0, 0, w, h);
	const accent = isClosed ? "#ef4444" : isEmergencyOnly ? "#f97316" : isLightOnly ? "#f59e0b" : isCritical ? "#ef4444" : "#10b981";
	ctx.strokeStyle = accent;
	ctx.lineWidth = 10;
	ctx.strokeRect(8, 8, w - 16, h - 16);
	ctx.fillStyle = isClosed ? "#7f1d1d" : isEmergencyOnly ? "#7c2d12" : isLightOnly ? "#78350f" : "#064e3b";
	ctx.fillRect(16, 16, w - 32, 66);
	ctx.fillStyle = "#ffffff";
	ctx.font = "bold 30px \"JetBrains Mono\", monospace";
	ctx.textBaseline = "middle";
	const headerTag = isClosed ? "CRITICAL LOCKOUT · BRIDGE CLOSED TO ALL TRAFFIC" : isEmergencyOnly ? "CYCLONE / FLOOD EMERGENCY · EMERGENCY VEHICLES ONLY" : isLightOnly ? "HIGH VIBRATION ALERT · LIGHT VEHICLES ONLY (MAX 35 KM/H)" : topAlert ? `${topAlert.severity} SENSOR ALERT · ${topAlert.zone_id}` : "INFRAGUARD SMART BRIDGE · ALL LANES OPEN (60 KM/H)";
	ctx.fillText(headerTag.slice(0, 56), 34, 49);
	ctx.fillStyle = isClosed ? "#fca5a5" : isEmergencyOnly ? "#fdba74" : isLightOnly ? "#fde68a" : "#6ee7b7";
	ctx.font = "bold 52px \"Plus Jakarta Sans\", sans-serif";
	const headline = routing?.gantry_headline || "ALL LANES OPEN · NORMAL TRAFFIC FLOW";
	ctx.fillText(headline.slice(0, 38), 34, 148);
	ctx.fillStyle = "#e2e8f0";
	ctx.font = "600 26px \"JetBrains Mono\", monospace";
	const subline = routing?.gantry_subline || "SENSORS NOMINAL · REAL-TIME SYNC ACTIVE";
	ctx.fillText(subline.slice(0, 62), 34, 214);
	ctx.fillStyle = "#0f172a";
	ctx.fillRect(w - 280, 96, 246, 198);
	ctx.strokeStyle = accent;
	ctx.lineWidth = 4;
	ctx.strokeRect(w - 280, 96, 246, 198);
	ctx.fillStyle = "#94a3b8";
	ctx.font = "bold 20px \"JetBrains Mono\", monospace";
	ctx.fillText("SPEED LIMIT", w - 258, 126);
	ctx.fillStyle = "#ffffff";
	ctx.font = "bold 64px \"JetBrains Mono\", monospace";
	const spdText = isClosed ? "0" : `${routing?.speed_limit_kmh ?? 60}`;
	ctx.fillText(`${spdText} KM/H`, w - 258, 188);
	ctx.fillStyle = "#38bdf8";
	ctx.font = "600 18px \"JetBrains Mono\", monospace";
	ctx.fillText(`VIB ${metrics.vibrationG}g · ${metrics.displacementMm}mm`, w - 258, 254);
	ctx.fillStyle = "#94a3b8";
	ctx.font = "500 20px \"JetBrains Mono\", monospace";
	const incidentStr = topAlert ? `ACTIVE ALARM: ${topAlert.alert_id} (${topAlert.cause})` : `RULE REASON: ${routing?.reason || "Nominal bridge parameters"}`;
	ctx.fillText(incidentStr.slice(0, 68), 34, 274);
}
function createRoadTexture(maxAniso: number) {
	const canvas = document.createElement("canvas");
	canvas.width = 512;
	canvas.height = 128;
	const ctx = canvas.getContext("2d")!;
	ctx.fillStyle = "#262b33";
	ctx.fillRect(0, 0, 512, 128);
	for (let i = 0; i < 1800; i++) {
		const x = i * 73 % 512;
		const y = i * 41 % 128;
		ctx.fillStyle = i % 2 === 0 ? "rgba(255,255,255,0.03)" : "rgba(0,0,0,0.08)";
		ctx.fillRect(x, y, 2, 2);
	}
	ctx.fillStyle = "#cbd5e1";
	ctx.fillRect(0, 10, 512, 3);
	ctx.fillRect(0, 115, 512, 3);
	ctx.fillStyle = "#fbbf24";
	for (let x = 0; x < 512; x += 48) ctx.fillRect(x, 62, 26, 4);
	const tex = new CanvasTexture(canvas);
	tex.colorSpace = SRGBColorSpace;
	tex.wrapS = RepeatWrapping;
	tex.wrapT = ClampToEdgeWrapping;
	tex.repeat.set(6, 1);
	tex.anisotropy = maxAniso;
	return tex;
}
function getZoneFromX(x: number) {
	if (x < -8.5) return "Z1-DECK-NORTH";
	if (x < -3) return "Z2-DRAINAGE";
	if (x <= 3) return "Z3-MIDSPAN";
	if (x <= 8.5) return "Z6-PIER-SOUTH";
	return "Z5-ABUTMENT-EAST";
}
function computeZoneHeatmapColor(zoneId: string, mode: HeatmapMode, readings: TelemetryReading[], readingsMap: Map<string, TelemetryReading>) {
	if (mode === "health") {
		let sumH = 0;
		let countH = 0;
		for (let i = 0; i < readings.length; i++) if (readings[i].zone_id === zoneId) {
			sumH += readings[i].health_score;
			countH++;
		}
		const avgH = countH > 0 ? sumH / countH : 95;
		if (avgH < 70) return 0xef4444;
		if (avgH < 85) return 0xf59e0b;
		return 1096065;
	}
	if (mode === "vibration") {
		const ax = Math.abs(readingsMap.get("SEN-04")?.calibrated_value ?? .2);
		const ay = Math.abs(readingsMap.get("SEN-05")?.calibrated_value ?? .2);
		const az = Math.abs(readingsMap.get("SEN-06")?.calibrated_value ?? .3);
		const eff = Math.max(ax, ay, az) * (zoneId === "Z3-MIDSPAN" ? 1 : .65);
		if (eff >= 2.8) return 0xef4444;
		if (eff >= 1.4) return 0xf59e0b;
		return 1096065;
	}
	if (mode === "load") {
		const tension = readingsMap.get("SEN-07")?.calibrated_value ?? 3100;
		const eff = zoneId === "Z4-PYLON-WEST" || zoneId === "Z3-MIDSPAN" ? tension : tension * .85;
		if (eff >= 4500) return 0xef4444;
		if (eff >= 3900) return 0xf59e0b;
		return 440020;
	}
	if (mode === "strain") {
		const disp = readingsMap.get("SEN-08")?.calibrated_value ?? 18;
		const tilt = Math.abs(readingsMap.get("SEN-09")?.calibrated_value ?? .15);
		if (disp >= 44 || tilt >= 1.2) return 0xef4444;
		if (disp >= 34 || tilt >= .7) return 0xf59e0b;
		return 1096065;
	}
	const temp = readingsMap.get("SEN-01")?.calibrated_value ?? 28;
	const wet = readingsMap.get("SEN-03")?.calibrated_value ?? 5;
	if (temp >= 45 || wet >= 75) return 0xef4444;
	if (temp >= 38 || wet >= 45) return 0xf59e0b;
	return 3718648;
}
function disposeObjectSubtree(root: any) {
	root.traverse((obj: any) => {
		if (obj.geometry && typeof obj.geometry.dispose === "function") obj.geometry.dispose();
		if (obj.material) {
			if (Array.isArray(obj.material)) obj.material.forEach((m: any) => m.dispose());
			else if (typeof obj.material.dispose === "function") obj.material.dispose();
		}
	});
}
export const BridgeDigitalTwin3D: React.FC<BridgeDigitalTwin3DProps> = ({ bridge, sensors, readings, alerts = [], vehicleRouting = null, selectedSensorId, onSelectSensor, playbackSpeed, onChangePlaybackSpeed, darkMode, compact = false, meshSnapshot = null, onMeshSetBaseStation, onMeshSetSubMaster, onMeshSendTestPacket, onOpenMeshTab }) => {
	const mountRef = useRef<any>(null);
	const labelRefs = useRef<Record<string, any>>({});
	const meshLabelRefs = useRef<Record<string, any>>({});
	const [dockCollapsed, setDockCollapsed] = useState(false);
	const [activePreset, setActivePreset] = useState("overview");
	const [exploded, setExploded] = useState(0);
	const [importModalOpen, setImportModalOpen] = useState(false);
	const [hoveredSensor, setHoveredSensor] = useState<any>(null);
	const [webglError, setWebglError] = useState<any>(null);
	const [meshActionBusy, setMeshActionBusy] = useState(false);
	const { weather, floodWaterEnabled, floodLevel, trafficDensity, hideVehicles, cameraProjection, heatmapMode, lightX, lightY, lightZ, lightIntensity, bridgeMaterialMode, scenarioDrawerOpen, playbackPaused, activeDockPanel, showTraffic, showRiver, showHeatmap, showLoadVectors, showSensors, showZones, showLabels, shadowsEnabled, highDetailVehicles, sensorPlacementMode, customAsset, placedSensors, showMeshNetwork, selectedMeshNodeId, meshHudExpanded, setCameraProjection, setHeatmapMode, setBridgeMaterialMode, setScenarioDrawerOpen, setPlaybackPaused, setActiveDockPanel, setShowTraffic, setShowRiver, setShowHeatmap, setShowLoadVectors, setShowSensors, setShowZones, setShowLabels, setSensorPlacementMode, setSelectedComponentId, addPlacedSensor, setShowMeshNetwork, setSelectedMeshNodeId, setMeshHudExpanded } = useTwinStore();
	const readingsMap = useMemo(() => new Map(readings.map((r) => [r.sensor_id, r])), [readings]);
	const metrics = useMemo(() => deriveBridgeMetrics(readings), [readings]);
	const onlineSensorCount = useMemo(() => sensors.filter((s) => {
		const r = readingsMap.get(s.sensor_id);
		return r && r.status !== "STALE";
	}).length || sensors.length, [sensors, readingsMap]);
	const livePropsRef = useRef({
		sensors,
		readings,
		readingsMap,
		alerts,
		vehicleRouting,
		metrics,
		selectedSensorId,
		playbackSpeed,
		playbackPaused,
		exploded,
		darkMode,
		bridgeType: bridge.bridge_type,
		weather,
		floodWaterEnabled,
		floodLevel,
		trafficDensity,
		hideVehicles,
		cameraProjection,
		heatmapMode,
		lightX,
		lightY,
		lightZ,
		lightIntensity,
		bridgeMaterialMode,
		showTraffic,
		showRiver,
		showHeatmap,
		showLoadVectors,
		showSensors,
		showZones,
		showLabels,
		shadowsEnabled,
		highDetailVehicles,
		sensorPlacementMode,
		customAsset,
		placedSensors,
		meshSnapshot,
		showMeshNetwork,
		selectedMeshNodeId
	});
	livePropsRef.current = {
		sensors,
		readings,
		readingsMap,
		alerts,
		vehicleRouting,
		metrics,
		selectedSensorId,
		playbackSpeed,
		playbackPaused,
		exploded,
		darkMode,
		bridgeType: bridge.bridge_type,
		weather,
		floodWaterEnabled,
		floodLevel,
		trafficDensity,
		hideVehicles,
		cameraProjection,
		heatmapMode,
		lightX,
		lightY,
		lightZ,
		lightIntensity,
		bridgeMaterialMode,
		showTraffic,
		showRiver,
		showHeatmap,
		showLoadVectors,
		showSensors,
		showZones,
		showLabels,
		shadowsEnabled,
		highDetailVehicles,
		sensorPlacementMode,
		customAsset,
		placedSensors,
		meshSnapshot,
		showMeshNetwork,
		selectedMeshNodeId
	};
	const presetTriggerRef = useRef<any>(null);
	const onSelectRef = useRef(onSelectSensor);
	onSelectRef.current = onSelectSensor;
	const onSelectComponentRef = useRef(setSelectedComponentId);
	onSelectComponentRef.current = setSelectedComponentId;
	const onPlaceSensorRef = useRef(addPlacedSensor);
	onPlaceSensorRef.current = addPlacedSensor;
	const onSelectMeshNodeRef = useRef(setSelectedMeshNodeId);
	onSelectMeshNodeRef.current = setSelectedMeshNodeId;
	const handleSelectPreset = (key: string) => {
		setActivePreset(key);
		const p = CAMERA_PRESETS[key];
		presetTriggerRef.current = {
			pos: new Vector3(...p.pos),
			target: new Vector3(...p.target)
		};
	};
	useEffect(() => {
		const container = mountRef.current;
		if (!container) return;
		const isSoftwareGl = (() => {
			try {
				const gl = document.createElement("canvas").getContext("webgl2");
				if (!gl) return true;
				const ext = gl.getExtension("WEBGL_debug_renderer_info");
				const param = ext ? ext.UNMASKED_RENDERER_WEBGL : gl.RENDERER;
				const gpu = String(gl.getParameter(param));
				gl.getExtension("WEBGL_lose_context")?.loseContext();
				return /SwiftShader|llvmpipe|softpipe|Software|Basic Render/i.test(gpu);
			} catch {
				return true;
			}
		})();
		const viewportW = typeof window !== "undefined" ? window.innerWidth : 1280;
		const hwCores = typeof navigator !== "undefined" ? navigator.hardwareConcurrency || 4 : 4;
		const deviceMem = typeof navigator !== "undefined" ? (navigator as any).deviceMemory ?? 8 : 8;
		const qualityTier = isSoftwareGl || viewportW < 640 || hwCores <= 4 || deviceMem <= 4 ? "compact" : viewportW >= 1200 && hwCores >= 8 && deviceMem >= 8 ? "high" : "balanced";
		let currentDpr = isSoftwareGl ? 1 : qualityTier === "compact" ? Math.min(window.devicePixelRatio || 1, 1.35) : qualityTier === "balanced" ? Math.min(window.devicePixelRatio || 1, 1.75) : Math.min(window.devicePixelRatio || 1, 2);
		const shadowMapSize = qualityTier === "high" ? 2048 : qualityTier === "balanced" ? 1024 : 512;
		const waterSegX = qualityTier === "compact" ? 36 : qualityTier === "balanced" ? 52 : 68;
		const waterSegZ = qualityTier === "compact" ? 18 : qualityTier === "balanced" ? 24 : 32;
		const RAIN_COUNT = qualityTier === "compact" ? 320 : qualityTier === "balanced" ? 560 : 820;
		let renderer: WebGLRenderer;
		try {
			renderer = new WebGLRenderer({
				antialias: !isSoftwareGl,
				powerPreference: qualityTier === "compact" ? "default" : "high-performance"
			});
		} catch {
			setWebglError("WebGL rendering is unavailable in this browser context.");
			return;
		}
		renderer.outputColorSpace = SRGBColorSpace;
		renderer.toneMapping = 4;
		renderer.toneMappingExposure = 1.08;
		renderer.setPixelRatio(currentDpr);
		renderer.shadowMap.enabled = !isSoftwareGl && livePropsRef.current.shadowsEnabled;
		renderer.shadowMap.type = 2;
		const width = container.clientWidth || 800;
		const height = container.clientHeight || 480;
		renderer.setSize(width, height);
		container.innerHTML = "";
		container.appendChild(renderer.domElement);
		const handleContextLost = (e: Event) => {
			e.preventDefault();
			setWebglError("3D graphics context paused; attempting restore.");
		};
		const handleContextRestored = () => setWebglError(null);
		renderer.domElement.addEventListener("webglcontextlost", handleContextLost);
		renderer.domElement.addEventListener("webglcontextrestored", handleContextRestored);
		const scene = new Scene();
		const bgHex = livePropsRef.current.darkMode ? 725280 : 0xe2e8f0;
		scene.background = new Color(bgHex);
		scene.fog = new FogExp2(bgHex, .013);
		const pmremGenerator = new PMREMGenerator(renderer);
		const roomEnv = new RoomEnvironment();
		const envTex = pmremGenerator.fromScene(roomEnv, .04).texture;
		roomEnv.dispose();
		scene.environment = envTex;
		pmremGenerator.dispose();
		const perspCam = new PerspectiveCamera(46, width / height, .1, 220);
		perspCam.position.set(...CAMERA_PRESETS.overview.pos);
		const frustumBase = 24;
		const aspect = width / height;
		const orthoCam = new OrthographicCamera(-24 * aspect / 2, frustumBase * aspect / 2, frustumBase / 2, -12, -60, 220);
		orthoCam.position.copy(perspCam.position);
		let activeProj = livePropsRef.current.cameraProjection;
		let activeCamera = activeProj === "orthographic" ? orthoCam : perspCam;
		const controls = new OrbitControls(activeCamera, renderer.domElement);
		controls.enableDamping = !isSoftwareGl;
		controls.dampingFactor = .06;
		controls.maxPolarAngle = Math.PI / 2 - .04;
		controls.minDistance = 6;
		controls.maxDistance = 58;
		controls.target.set(...CAMERA_PRESETS.overview.target);
		controls.addEventListener("start", () => {
			presetTriggerRef.current = null;
		});
		const hemiLight = new HemisphereLight(0xcbe5ff, 1976635, .8);
		scene.add(hemiLight);
		const keyLight = new DirectionalLight(0xfff5e4, livePropsRef.current.lightIntensity);
		keyLight.position.set(livePropsRef.current.lightX, livePropsRef.current.lightY, livePropsRef.current.lightZ);
		keyLight.castShadow = !isSoftwareGl;
		keyLight.shadow.mapSize.set(shadowMapSize, shadowMapSize);
		keyLight.shadow.camera.near = 2;
		keyLight.shadow.camera.far = 80;
		keyLight.shadow.camera.left = -22;
		keyLight.shadow.camera.right = 22;
		keyLight.shadow.camera.top = 18;
		keyLight.shadow.camera.bottom = -18;
		keyLight.shadow.bias = -5e-4;
		keyLight.shadow.normalBias = .02;
		scene.add(keyLight);
		const rimLight = new DirectionalLight(9684477, .65);
		rimLight.position.set(-18, 12, -20);
		scene.add(rimLight);
		const riverGroup = new Group();
		const waterGeo = new PlaneGeometry(160, 80, waterSegX, waterSegZ);
		waterGeo.rotateX(-Math.PI / 2);
		const waterBaseY = new Float32Array(waterGeo.attributes.position.count);
		for (let i = 0; i < waterBaseY.length; i++) waterBaseY[i] = waterGeo.attributes.position.getY(i);
		const waterTex = createWaterSurfaceTexture(Math.min(4, renderer.capabilities.getMaxAnisotropy()));
		const waterMat = new MeshStandardMaterial({
			color: 998231,
			map: waterTex,
			roughness: .12,
			metalness: .82,
			transparent: true,
			opacity: .88
		});
		const waterMesh = new Mesh(waterGeo, waterMat);
		waterMesh.position.y = -3.4;
		waterMesh.receiveShadow = true;
		riverGroup.add(waterMesh);
		const foamGeo = new RingGeometry(1.5, 2.25, 28);
		const foamMat = new MeshBasicMaterial({
			color: 0xe0f2fe,
			transparent: true,
			opacity: .36,
			side: 2
		});
		const pierFoamRings: any[] = [];
		for (const px of [-6.5, 6.5]) for (let r = 0; r < 2; r++) {
			const foam = new Mesh(foamGeo, foamMat);
			foam.rotation.x = -Math.PI / 2;
			foam.position.set(px, -3.32, r * .45);
			riverGroup.add(foam);
			pierFoamRings.push(foam);
		}
		scene.add(riverGroup);
		const bankGeo = new BoxGeometry(28, 4.4, 46);
		const bankMat = new MeshStandardMaterial({
			color: 4674921,
			roughness: .9,
			metalness: .04
		});
		const leftBank = new Mesh(bankGeo, bankMat);
		leftBank.position.set(-25, -2.2, 0);
		leftBank.receiveShadow = true;
		const rightBank = new Mesh(bankGeo, bankMat);
		rightBank.position.set(25, -2.2, 0);
		rightBank.receiveShadow = true;
		scene.add(leftBank, rightBank);
		const bridgeRoot = new Group();
		scene.add(bridgeRoot);
		const proceduralGroup = new Group();
		const customModelGroup = new Group();
		bridgeRoot.add(proceduralGroup, customModelGroup);
		const deckGroup = new Group();
		const superGroup = new Group();
		const pierGroup = new Group();
		proceduralGroup.add(deckGroup, superGroup, pierGroup);
		const concreteMat = new MeshStandardMaterial({
			color: 9741240,
			roughness: .82,
			metalness: .08
		});
		const steelMat = new MeshStandardMaterial({
			color: 3359061,
			roughness: .34,
			metalness: .78
		});
		const cableMat = new MeshStandardMaterial({
			color: 0xe2e8f0,
			roughness: .24,
			metalness: .88
		});
		const roadTex = createRoadTexture(renderer.capabilities.getMaxAnisotropy());
		const asphaltMat = new MeshStandardMaterial({
			map: roadTex,
			roughness: .85,
			metalness: .05
		});
		const baseInspectableMeshes: any[] = [];
		const customInspectableMeshes: any[] = [];
		const girderGeo = new BoxGeometry(28, .9, 5.4);
		const girder = new Mesh(girderGeo, concreteMat);
		girder.position.y = .25;
		girder.castShadow = true;
		girder.receiveShadow = true;
		girder.userData.componentId = "deck-girder";
		baseInspectableMeshes.push(girder);
		const roadSurfaceGeo = new BoxGeometry(28, .08, 4.6);
		const roadSurface = new Mesh(roadSurfaceGeo, asphaltMat);
		roadSurface.position.y = .74;
		roadSurface.receiveShadow = true;
		roadSurface.userData.componentId = "deck-girder";
		baseInspectableMeshes.push(roadSurface);
		const railGeo = new BoxGeometry(28, .35, .12);
		const railNorth = new Mesh(railGeo, steelMat);
		railNorth.position.set(0, .92, 2.55);
		const railSouth = new Mesh(railGeo, steelMat);
		railSouth.position.set(0, .92, -2.55);
		deckGroup.add(girder, roadSurface, railNorth, railSouth);
		const ribGeo = new BoxGeometry(.26, .38, 5.1);
		for (let rx = -12; rx <= 12; rx += 3) {
			const rib = new Mesh(ribGeo, steelMat);
			rib.position.set(rx, -.35, 0);
			rib.userData.componentId = "deck-girder";
			deckGroup.add(rib);
		}
		const expJointGeo = new BoxGeometry(.22, .14, 4.64);
		const expJointMat = new MeshStandardMaterial({
			color: 0xf59e0b,
			roughness: .45,
			metalness: .6
		});
		const westExpJoint = new Mesh(expJointGeo, expJointMat);
		westExpJoint.position.set(-13.75, .78, 0);
		const eastExpJoint = new Mesh(expJointGeo, expJointMat);
		eastExpJoint.position.set(13.75, .78, 0);
		deckGroup.add(westExpJoint, eastExpJoint);
		const lampPostGeo = new CylinderGeometry(.05, .06, 2.1, 8);
		const lampBulbGeo = new BoxGeometry(.32, .08, .16);
		const lampBulbMat = new MeshBasicMaterial({ color: 0xfef3c7 });
		for (let lx = -11; lx <= 11; lx += 5.5) for (const lz of [-2.5, 2.5]) {
			const post = new Mesh(lampPostGeo, steelMat);
			post.position.set(lx, 1.85, lz);
			const bulb = new Mesh(lampBulbGeo, lampBulbMat);
			bulb.position.set(lx, 2.9, lz - Math.sign(lz) * .14);
			deckGroup.add(post, bulb);
		}
		const gantryGroup = new Group();
		const gantryCanvas = document.createElement("canvas");
		gantryCanvas.width = 1024;
		gantryCanvas.height = 320;
		const gantryTexture = new CanvasTexture(gantryCanvas);
		gantryTexture.colorSpace = SRGBColorSpace;
		gantryTexture.anisotropy = renderer.capabilities.getMaxAnisotropy();
		const gantryScreenMat = new MeshBasicMaterial({ map: gantryTexture });
		const portalPostGeo = new BoxGeometry(.28, 4.4, .28);
		const portalCrossGeo = new BoxGeometry(.32, .28, 5.8);
		const portalBoardGeo = new BoxGeometry(.26, 2.05, 6.2);
		const faceGeo = new PlaneGeometry(5.95, 1.86);
		for (const gx of [-10.6]) {
			const pL = new Mesh(portalPostGeo, steelMat);
			pL.position.set(gx, 2.9, 2.72);
			const pR = new Mesh(portalPostGeo, steelMat);
			pR.position.set(gx, 2.9, -2.72);
			const cross = new Mesh(portalCrossGeo, steelMat);
			cross.position.set(gx, 4.95, 0);
			const housing = new Mesh(portalBoardGeo, steelMat);
			housing.position.set(gx, 4.15, 0);
			const faceFront = new Mesh(faceGeo, gantryScreenMat);
			faceFront.position.set(gx + .14, 4.15, 0);
			faceFront.rotation.y = Math.PI / 2;
			const faceBack = new Mesh(faceGeo, gantryScreenMat);
			faceBack.position.set(gx - .14, 4.15, 0);
			faceBack.rotation.y = -Math.PI / 2;
			gantryGroup.add(pL, pR, cross, housing, faceFront, faceBack);
		}
		const centralMastGeo = new CylinderGeometry(.11, .14, 4.7, 10);
		const centralMastL = new Mesh(centralMastGeo, steelMat);
		centralMastL.position.set(-2.9, 3.05, 2.48);
		const centralMastR = new Mesh(centralMastGeo, steelMat);
		centralMastR.position.set(2.9, 3.05, 2.48);
		const centralHousingGeo = new BoxGeometry(8.4, 2.35, .34);
		const centralHousing = new Mesh(centralHousingGeo, steelMat);
		centralHousing.position.set(0, 5.45, 0);
		const centralFaceGeo = new PlaneGeometry(8.1, 2.18);
		const centralFaceFront = new Mesh(centralFaceGeo, gantryScreenMat);
		centralFaceFront.position.set(0, 5.45, .18);
		const centralFaceBack = new Mesh(centralFaceGeo, gantryScreenMat);
		centralFaceBack.position.set(0, 5.45, -.18);
		centralFaceBack.rotation.y = Math.PI;
		const beaconLampGeo = new SphereGeometry(.24, 14, 14);
		const gantryStrobeMat = new MeshBasicMaterial({ color: 1096065 });
		const strobeLeft = new Mesh(beaconLampGeo, gantryStrobeMat);
		strobeLeft.position.set(-3.95, 6.75, 0);
		const strobeRight = new Mesh(beaconLampGeo, gantryStrobeMat);
		strobeRight.position.set(3.95, 6.75, 0);
		const supportDropGeo = new CylinderGeometry(.08, .08, 4.2, 8);
		const supportDropL = new Mesh(supportDropGeo, steelMat);
		supportDropL.position.set(-3.4, 2.8, -2.5);
		const supportDropR = new Mesh(supportDropGeo, steelMat);
		supportDropR.position.set(3.4, 2.8, -2.5);
		gantryGroup.add(centralMastL, centralMastR, supportDropL, supportDropR, centralHousing, centralFaceFront, centralFaceBack, strobeLeft, strobeRight);
		deckGroup.add(gantryGroup);
		const barrierPostGeo = new BoxGeometry(.3, 1.05, .3);
		const barrierArmGeo = new BoxGeometry(.1, .12, 4.7);
		barrierArmGeo.translate(0, 0, -2.35);
		const barrierArmMat = new MeshStandardMaterial({
			color: 0xef4444,
			roughness: .35,
			metalness: .3
		});
		const westBarrierPost = new Mesh(barrierPostGeo, steelMat);
		westBarrierPost.position.set(-13.6, 1.25, 2.38);
		const westBarrierArm = new Mesh(barrierArmGeo, barrierArmMat);
		westBarrierArm.position.set(-13.6, 1.58, 2.38);
		westBarrierArm.rotation.x = Math.PI / 2 - .1;
		const eastBarrierPost = new Mesh(barrierPostGeo, steelMat);
		eastBarrierPost.position.set(13.6, 1.25, 2.38);
		const eastBarrierArm = new Mesh(barrierArmGeo, barrierArmMat);
		eastBarrierArm.position.set(13.6, 1.58, 2.38);
		eastBarrierArm.rotation.x = Math.PI / 2 - .1;
		deckGroup.add(westBarrierPost, westBarrierArm, eastBarrierPost, eastBarrierArm);
		let lastGantryRenderKey = "";
		const capGeo = new BoxGeometry(2.4, .7, 6.2);
		const colGeo = new CylinderGeometry(.65, .8, 3.6, 16);
		const footingGeo = new BoxGeometry(3.2, .8, 6.8);
		const cutwaterGeo = new ConeGeometry(.75, 1.6, 4);
		const pierPositions = [-6.5, 6.5];
		for (const px of pierPositions) {
			const cap = new Mesh(capGeo, concreteMat);
			cap.position.set(px, -.5, 0);
			cap.castShadow = true;
			cap.userData.componentId = "substructure-piers";
			const colL = new Mesh(colGeo, concreteMat);
			colL.position.set(px, -2.3, 1.8);
			colL.castShadow = true;
			colL.userData.componentId = "substructure-piers";
			const colR = new Mesh(colGeo, concreteMat);
			colR.position.set(px, -2.3, -1.8);
			colR.castShadow = true;
			colR.userData.componentId = "substructure-piers";
			const footing = new Mesh(footingGeo, concreteMat);
			footing.position.set(px, -3.7, 0);
			footing.userData.componentId = "substructure-piers";
			const cutwaterUp = new Mesh(cutwaterGeo, concreteMat);
			cutwaterUp.position.set(px, -2.6, -2.95);
			cutwaterUp.rotation.x = -Math.PI / 2;
			cutwaterUp.userData.componentId = "substructure-piers";
			pierGroup.add(cap, colL, colR, footing, cutwaterUp);
			baseInspectableMeshes.push(cap, colL, colR, footing, cutwaterUp);
		}
		const buildSuperstructure = (type: string) => {
			while (superGroup.children.length > 0) {
				const child: any = superGroup.children.pop();
				if (child?.geometry) child.geometry.dispose();
				if (child) superGroup.remove(child);
			}
			if (type === "Arch-Truss") {
				const archCurve = new QuadraticBezierCurve3(new Vector3(-12, .8, 0), new Vector3(0, 10.6, 0), new Vector3(12, .8, 0));
				for (const zOff of [-2.4, 2.4]) {
					const arch = new Mesh(new TubeGeometry(archCurve, 36, .28, 10, false), steelMat);
					arch.position.z = zOff;
					arch.castShadow = true;
					arch.userData.componentId = "superstructure-pylons";
					superGroup.add(arch);
					for (let x = -9; x <= 9; x += 2.25) {
						const t = (x + 12) / 24;
						const pt = archCurve.getPoint(t);
						const h = Math.max(.4, pt.y - .75);
						const hanger = new Mesh(new CylinderGeometry(.06, .06, h, 8), cableMat);
						hanger.position.set(x, .75 + h / 2, zOff);
						hanger.userData.componentId = "superstructure-pylons";
						superGroup.add(hanger);
						if (x < 8) {
							const tNext = (x + 2.25 + 12) / 24;
							const ptNext = archCurve.getPoint(tNext);
							const start = new Vector3(x, pt.y, zOff);
							const end = new Vector3(x + 2.25, .8, zOff);
							const diag = new Mesh(new CylinderGeometry(.05, .05, start.distanceTo(end), 6), steelMat);
							diag.position.copy(start).lerp(end, .5);
							diag.quaternion.setFromUnitVectors(new Vector3(0, 1, 0), end.clone().sub(start).normalize());
							diag.userData.componentId = "superstructure-pylons";
							superGroup.add(diag);
							if (ptNext.y > 4.2 && zOff === -2.4) {
								const brace = new Mesh(new BoxGeometry(.22, .22, 4.8), steelMat);
								brace.position.set(x + 2.25, ptNext.y - .1, 0);
								superGroup.add(brace);
							}
						}
					}
				}
				return;
			}
			const towerHeight = type === "Suspension" ? 8.2 : 9.4;
			for (const px of pierPositions) {
				const legL = new Mesh(new BoxGeometry(.75, towerHeight, .75), steelMat);
				legL.position.set(px, towerHeight / 2 + .3, 2.4);
				legL.castShadow = true;
				legL.userData.componentId = "superstructure-pylons";
				const legR = new Mesh(new BoxGeometry(.75, towerHeight, .75), steelMat);
				legR.position.set(px, towerHeight / 2 + .3, -2.4);
				legR.castShadow = true;
				legR.userData.componentId = "superstructure-pylons";
				const crossTop = new Mesh(new BoxGeometry(.7, .75, 5.6), steelMat);
				crossTop.position.set(px, towerHeight - .3, 0);
				const crossMid = new Mesh(new BoxGeometry(.55, .55, 5.2), steelMat);
				crossMid.position.set(px, towerHeight * .52, 0);
				superGroup.add(legL, legR, crossTop, crossMid);
			}
			if (type === "Cable-Stayed") for (const ax of [
				-12.2,
				-10.2,
				-8.5,
				-4.5,
				-2.8,
				-1,
				1,
				2.8,
				4.5,
				8.5,
				10.2,
				12.2
			]) {
				const px = ax < 0 ? -6.5 : 6.5;
				for (const zOff of [-2.4, 2.4]) {
					const start = new Vector3(px, towerHeight - .6, zOff);
					const end = new Vector3(ax, .85, zOff);
					const stay = new Mesh(new CylinderGeometry(.045, .045, start.distanceTo(end), 6), cableMat);
					stay.position.copy(start).lerp(end, .5);
					stay.quaternion.setFromUnitVectors(new Vector3(0, 1, 0), end.clone().sub(start).normalize());
					stay.userData.componentId = "superstructure-pylons";
					superGroup.add(stay);
				}
			}
			else {
				const catCurve = new CatmullRomCurve3([
					new Vector3(-13.5, 1.1, 0),
					new Vector3(-6.5, towerHeight - .1, 0),
					new Vector3(0, 2.2, 0),
					new Vector3(6.5, towerHeight - .1, 0),
					new Vector3(13.5, 1.1, 0)
				]);
				for (const zOff of [-2.4, 2.4]) {
					const mainCable = new Mesh(new TubeGeometry(catCurve, 40, .13, 8, false), cableMat);
					mainCable.position.z = zOff;
					superGroup.add(mainCable);
					for (let x = -11; x <= 11; x += 1.8) {
						if (Math.abs(Math.abs(x) - 6.5) < .7) continue;
						const u = (x + 13.5) / 27;
						const pt = catCurve.getPoint(Math.min(.99, Math.max(.01, u)));
						const h = Math.max(.3, pt.y - .8);
						const susp = new Mesh(new CylinderGeometry(.035, .035, h, 6), cableMat);
						susp.position.set(x, .8 + h / 2, zOff);
						superGroup.add(susp);
					}
				}
			}
		};
		let currentBridgeType = livePropsRef.current.bridgeType;
		buildSuperstructure(currentBridgeType);
		let loadedAssetId: string | null = null;
		const gltfLoader = new GLTFLoader();
		const objLoader = new OBJLoader();
		const syncCustomAsset = (asset: any) => {
			customInspectableMeshes.length = 0;
			while (customModelGroup.children.length > 0) {
				const c = customModelGroup.children.pop();
				disposeObjectSubtree(c);
				if (c) customModelGroup.remove(c);
			}
			if (!asset) {
				proceduralGroup.visible = true;
				return;
			}
			proceduralGroup.visible = false;
			const normalizeAndAttach = (root: any) => {
				root.traverse((child: any) => {
					if (child.isMesh) {
						child.castShadow = true;
						child.receiveShadow = true;
						child.userData.componentId = "deck-girder";
						customInspectableMeshes.push(child);
						if (!child.material) child.material = steelMat;
					}
				});
				const box = new Box3().setFromObject(root);
				const size = box.getSize(new Vector3());
				const center = box.getCenter(new Vector3());
				const scale = 27 / Math.max(size.x, size.y, size.z, .01);
				root.scale.setScalar(scale);
				root.position.set(-center.x * scale, -center.y * scale + 1.2, -center.z * scale);
				customModelGroup.add(root);
			};
			if (asset.format === "obj") objLoader.load(asset.objectUrl, normalizeAndAttach, void 0, () => {
				proceduralGroup.visible = true;
			});
			else gltfLoader.load(asset.objectUrl, (gltf) => normalizeAndAttach(gltf.scene), void 0, () => {
				proceduralGroup.visible = true;
			});
		};
		if (livePropsRef.current.customAsset) {
			loadedAssetId = livePropsRef.current.customAsset.id;
			syncCustomAsset(livePropsRef.current.customAsset);
		}
		const zonesGroup = new Group();
		const zoneWireMeshes: any[] = [];
		for (const zb of ZONE_BOUNDS) {
			const boxGeo = new BoxGeometry(zb.width - .15, zb.height, 6.2);
			const edges = new EdgesGeometry(boxGeo);
			const lMat = new LineBasicMaterial({
				color: 3718648,
				transparent: true,
				opacity: .42
			});
			const wire = new LineSegments(edges, lMat);
			const yOffset = zb.zoneId === "Z4-PYLON-WEST" ? 4.4 : zb.zoneId === "Z6-PIER-SOUTH" ? -1.4 : 1.05;
			wire.position.set(zb.xCenter, yOffset, 0);
			zonesGroup.add(wire);
			zoneWireMeshes.push({
				zoneId: zb.zoneId,
				mat: lMat,
				geo: edges
			});
			boxGeo.dispose();
		}
		zonesGroup.visible = livePropsRef.current.showZones;
		bridgeRoot.add(zonesGroup);
		const heatmapGroup = new Group();
		const zoneHeatMeshes: any[] = [];
		for (const zb of ZONE_BOUNDS) {
			const mat = new MeshBasicMaterial({
				color: 1096065,
				transparent: true,
				opacity: .44,
				depthWrite: false
			});
			const geo = new BoxGeometry(zb.width, .14, 4.9);
			const ribbon = new Mesh(geo, mat);
			ribbon.position.set(zb.xCenter, .88, 0);
			heatmapGroup.add(ribbon);
			zoneHeatMeshes.push({
				zoneId: zb.zoneId,
				mat,
				geo
			});
		}
		heatmapGroup.visible = livePropsRef.current.showHeatmap;
		bridgeRoot.add(heatmapGroup);
		const loadGroup = new Group();
		const loadBarGeo = new CylinderGeometry(.12, .12, 1, 8);
		const loadBars: any[] = [];
		const loadMat = new MeshBasicMaterial({
			color: 3718648,
			transparent: true,
			opacity: .72
		});
		for (let x = -10; x <= 10; x += 2.5) {
			const bar = new Mesh(loadBarGeo, loadMat);
			bar.position.set(x, 1.35, 0);
			loadGroup.add(bar);
			loadBars.push({
				mesh: bar,
				x
			});
		}
		loadGroup.visible = livePropsRef.current.showLoadVectors;
		bridgeRoot.add(loadGroup);
		const trafficFleet = createCompositeTrafficFleet();
		bridgeRoot.add(trafficFleet.group);
		const rainPositions = new Float32Array(RAIN_COUNT * 3);
		for (let i = 0; i < RAIN_COUNT; i++) {
			rainPositions[i * 3] = (Math.random() - .5) * 44;
			rainPositions[i * 3 + 1] = Math.random() * 18;
			rainPositions[i * 3 + 2] = (Math.random() - .5) * 28;
		}
		const rainGeo = new BufferGeometry();
		rainGeo.setAttribute("position", new BufferAttribute(rainPositions, 3));
		const rainMat = new PointsMaterial({
			color: 9684477,
			size: .16,
			transparent: true,
			opacity: .68
		});
		const rainPoints = new Points(rainGeo, rainMat);
		rainPoints.visible = false;
		scene.add(rainPoints);
		const sensorGroup = new Group();
		bridgeRoot.add(sensorGroup);
		const beaconGeo = new SphereGeometry(.36, 18, 18);
		const ringGeo = new RingGeometry(.45, .64, 24);
		const placedPinGeo = new OctahedronGeometry(.28, 0);
		const placedPinMat = new MeshStandardMaterial({
			color: 440020,
			emissive: 537412
		});
		let sensorMeshes: Record<string, any> = {};
		let clickableProxies: any[] = [];
		const customPlacedGroup = new Group();
		sensorGroup.add(customPlacedGroup);
		let renderedPlacedCount = 0;
		let syncedSensorsKey = "";
		const syncSensorBeacons = (sensorList: SensorDefinition[]) => {
			const nextKey = sensorList.map((s) => `${s.sensor_id}:${s.position_3d.join(",")}`).join("|");
			if (nextKey === syncedSensorsKey) return;
			syncedSensorsKey = nextKey;
			Object.values(sensorMeshes).forEach((sm) => {
				sensorGroup.remove(sm.mesh);
				sensorGroup.remove(sm.ring);
				sm.mat.dispose();
				sm.ringMat.dispose();
			});
			sensorMeshes = {};
			clickableProxies = [];
			for (const s of sensorList) {
				const mat = new MeshStandardMaterial({
					color: 1483594,
					emissive: 339478,
					roughness: .25,
					metalness: .3
				});
				const beacon = new Mesh(beaconGeo, mat);
				beacon.position.set(...s.position_3d);
				beacon.layers.enable(1);
				beacon.userData.sensorId = s.sensor_id;
				const ringMat = new MeshBasicMaterial({
					color: 440020,
					side: 2,
					transparent: true,
					opacity: .55
				});
				const ring = new Mesh(ringGeo, ringMat);
				ring.rotation.x = -Math.PI / 2;
				ring.position.set(s.position_3d[0], s.position_3d[1] - .18, s.position_3d[2]);
				ring.visible = false;
				sensorGroup.add(beacon, ring);
				clickableProxies.push(beacon);
				sensorMeshes[s.sensor_id] = {
					mesh: beacon,
					ring,
					mat,
					ringMat
				};
			}
		};
		syncSensorBeacons(livePropsRef.current.sensors);
		const meshController = new MeshNetwork3DController();
		scene.add(meshController.group);
		meshController.group.visible = livePropsRef.current.showMeshNetwork;
		meshController.sync(livePropsRef.current.meshSnapshot ?? null, livePropsRef.current.sensors, livePropsRef.current.selectedMeshNodeId, livePropsRef.current.darkMode);
		const prefersReducedMotion = typeof window !== "undefined" && Boolean(window.matchMedia?.("(prefers-reduced-motion: reduce)").matches);
		if (!isSoftwareGl) renderer.compile(scene, activeCamera);
		const sensorRaycaster = new Raycaster();
		sensorRaycaster.layers.set(1);
		const bridgeRaycaster = new Raycaster();
		const pointer = new Vector2();
		let lastMoveTs = 0;
		let pointerDownPos: { x: number; y: number } | null = null;
		let lastHoveredId: string | null = null;
		const updatePointer = (ev: PointerEvent) => {
			const rect = renderer.domElement.getBoundingClientRect();
			pointer.x = (ev.clientX - rect.left) / rect.width * 2 - 1;
			pointer.y = -((ev.clientY - rect.top) / rect.height) * 2 + 1;
		};
		const onPointerMove = (ev: PointerEvent) => {
			const now = performance.now();
			if (now - lastMoveTs < 50) return;
			lastMoveTs = now;
			updatePointer(ev);
			if (livePropsRef.current.showSensors) {
				sensorRaycaster.setFromCamera(pointer, activeCamera);
				const hits = sensorRaycaster.intersectObjects(clickableProxies, false);
				if (hits.length > 0) {
					const sid = hits[0].object.userData.sensorId;
					const def = livePropsRef.current.sensors.find((s) => s.sensor_id === sid);
					const r = livePropsRef.current.readingsMap.get(sid);
					renderer.domElement.style.cursor = "pointer";
					lastHoveredId = sid;
					setHoveredSensor({
						id: def ? `${getSensorAlias(def)} (${sid})` : sid,
						label: def?.label || sid,
						val: r ? `${r.calibrated_value} ${r.unit} (${r.status})` : "Streaming live..."
					});
					return;
				}
			}
			if (livePropsRef.current.showMeshNetwork && meshController.pickables.length > 0) {
				bridgeRaycaster.setFromCamera(pointer, activeCamera);
				const mHits = bridgeRaycaster.intersectObjects(meshController.pickables, false);
				if (mHits.length > 0 && mHits[0].object.userData.meshNodeId) {
					renderer.domElement.style.cursor = "pointer";
					if (lastHoveredId !== null) {
						lastHoveredId = null;
						setHoveredSensor(null);
					}
					return;
				}
			}
			renderer.domElement.style.cursor = livePropsRef.current.sensorPlacementMode ? "crosshair" : "grab";
			if (lastHoveredId !== null) {
				lastHoveredId = null;
				setHoveredSensor(null);
			}
		};
		const onPointerDown = (ev: PointerEvent) => {
			pointerDownPos = {
				x: ev.clientX,
				y: ev.clientY
			};
		};
		const onPointerUp = (ev: PointerEvent) => {
			if (!pointerDownPos) return;
			const dragDist = Math.hypot(ev.clientX - pointerDownPos.x, ev.clientY - pointerDownPos.y);
			pointerDownPos = null;
			if (dragDist >= 6) return;
			updatePointer(ev);
			const activeBridgeMeshes = proceduralGroup.visible ? baseInspectableMeshes : customInspectableMeshes;
			if (livePropsRef.current.sensorPlacementMode) {
				bridgeRaycaster.setFromCamera(pointer, activeCamera);
				const bHits = bridgeRaycaster.intersectObjects(activeBridgeMeshes, true);
				if (bHits.length > 0) {
					const p = bHits[0].point;
					const zoneId = getZoneFromX(p.x);
					onPlaceSensorRef.current({
						id: `AUX-${Date.now().toString().slice(-4)}`,
						label: `Placed Probe (${zoneId})`,
						zone_id: zoneId,
						position: [
							Number(p.x.toFixed(2)),
							Number((p.y + .25).toFixed(2)),
							Number(p.z.toFixed(2))
						]
					});
				}
				return;
			}
			if (livePropsRef.current.showSensors) {
				sensorRaycaster.setFromCamera(pointer, activeCamera);
				const sHits = sensorRaycaster.intersectObjects(clickableProxies, false);
				if (sHits.length > 0) {
					const sid = sHits[0].object.userData.sensorId;
					onSelectRef.current(sid);
					return;
				}
			}
			if (livePropsRef.current.showMeshNetwork && meshController.pickables.length > 0) {
				bridgeRaycaster.setFromCamera(pointer, activeCamera);
				const mHits = bridgeRaycaster.intersectObjects(meshController.pickables, false);
				if (mHits.length > 0 && mHits[0].object.userData.meshNodeId) {
					onSelectMeshNodeRef.current(String(mHits[0].object.userData.meshNodeId));
					return;
				}
			}
			bridgeRaycaster.setFromCamera(pointer, activeCamera);
			const cHits = bridgeRaycaster.intersectObjects(activeBridgeMeshes, true);
			if (cHits.length > 0 && cHits[0].object.userData.componentId) onSelectComponentRef.current(String(cHits[0].object.userData.componentId));
		};
		renderer.domElement.addEventListener("pointermove", onPointerMove);
		renderer.domElement.addEventListener("pointerdown", onPointerDown);
		renderer.domElement.addEventListener("pointerup", onPointerUp);
		let lastSizeW = width;
		let lastSizeH = height;
		const onResize = () => {
			if (!container) return;
			const w = container.clientWidth || 800;
			const h = container.clientHeight || 480;
			if (w === lastSizeW && h === lastSizeH) return;
			lastSizeW = w;
			lastSizeH = h;
			const asp = w / h;
			perspCam.aspect = asp;
			perspCam.updateProjectionMatrix();
			const dist = activeCamera.position.distanceTo(controls.target);
			const f = Math.max(12, dist * .72);
			orthoCam.left = -f * asp / 2;
			orthoCam.right = f * asp / 2;
			orthoCam.top = f / 2;
			orthoCam.bottom = -f / 2;
			orthoCam.updateProjectionMatrix();
			renderer.setSize(w, h);
		};
		window.addEventListener("resize", onResize);
		const resizeObserver = typeof ResizeObserver !== "undefined" ? new ResizeObserver(onResize) : null;
		resizeObserver?.observe(container);
		let frameId = 0;
		let disposed = false;
		let isContainerVisible = true;
		let isLoopScheduled = false;
		let simTime = 0;
		const clock = new Clock();
		let lastTelemetryVisualKey = "";
		let avgFrameMs = 16.6;
		let slowFrameStreak = 0;
		let lastTickTs = performance.now();
		const scheduleNextFrame = () => {
			if (disposed || isLoopScheduled) return;
			if (!isContainerVisible || document.hidden) return;
			isLoopScheduled = true;
			if (isSoftwareGl) afterDraw(() => {
				isLoopScheduled = false;
				tick();
			});
			else frameId = requestAnimationFrame(() => {
				isLoopScheduled = false;
				tick();
			});
		};
		const wakeRenderLoop = () => {
			if (disposed) return;
			if (isContainerVisible && !document.hidden && !isLoopScheduled) {
				clock.getDelta();
				lastTickTs = performance.now();
				tick();
			}
		};
		const onVisibilityChange = () => {
			if (!document.hidden) wakeRenderLoop();
		};
		document.addEventListener("visibilitychange", onVisibilityChange);
		const intersectionObserver = typeof IntersectionObserver !== "undefined" ? new IntersectionObserver((entries) => {
			const visible = entries.some((e) => e.isIntersecting);
			isContainerVisible = visible;
			if (visible) wakeRenderLoop();
		}, { threshold: .05 }) : null;
		intersectionObserver?.observe(container);
		function afterDraw(cb: () => void) {
			const gl = renderer.getContext() as any;
			if (!gl || typeof gl.fenceSync !== "function") {
				frameId = window.setTimeout(cb, 80);
				return;
			}
			const sync = gl.fenceSync(gl.SYNC_GPU_COMMANDS_COMPLETE, 0);
			if (!sync) {
				frameId = window.setTimeout(cb, 80);
				return;
			}
			gl.flush();
			const poll = () => {
				if (disposed) return;
				if (gl.getSyncParameter(sync, gl.SYNC_STATUS) === gl.UNSIGNALED) frameId = window.setTimeout(poll, 5);
				else {
					gl.deleteSync(sync);
					frameId = window.setTimeout(cb, 80);
				}
			};
			frameId = window.setTimeout(poll, 5);
		}
		function tick() {
			if (disposed) return;
			if (!isContainerVisible || document.hidden) return;
			const nowTs = performance.now();
			const frameElapsedMs = nowTs - lastTickTs;
			lastTickTs = nowTs;
			if (!isSoftwareGl && frameElapsedMs < 250) {
				avgFrameMs = avgFrameMs * .9 + frameElapsedMs * .1;
				if (avgFrameMs > 38 && currentDpr > 1) {
					slowFrameStreak++;
					if (slowFrameStreak >= 24) {
						currentDpr = Math.max(1, Number((currentDpr - .25).toFixed(2)));
						renderer.setPixelRatio(currentDpr);
						slowFrameStreak = 0;
					}
				} else slowFrameStreak = Math.max(0, slowFrameStreak - 1);
			}
			const rawDelta = Math.min(.1, clock.getDelta());
			const props = livePropsRef.current;
			const delta = props.playbackPaused ? 0 : rawDelta;
			simTime += delta;
			renderer.shadowMap.enabled = !isSoftwareGl && props.shadowsEnabled;
			keyLight.position.x = MathUtils.damp(keyLight.position.x, props.lightX, 8, rawDelta);
			keyLight.position.y = MathUtils.damp(keyLight.position.y, props.lightY, 8, rawDelta);
			keyLight.position.z = MathUtils.damp(keyLight.position.z, props.lightZ, 8, rawDelta);
			keyLight.intensity = MathUtils.damp(keyLight.intensity, props.lightIntensity, 8, rawDelta);
			const isWire = props.bridgeMaterialMode === "wireframe-cad";
			concreteMat.wireframe = isWire;
			steelMat.wireframe = isWire;
			if (props.bridgeMaterialMode === "stress-tint") {
				const azStress = Math.abs(props.readingsMap.get("SEN-06")?.calibrated_value ?? .3);
				const tensionStress = props.readingsMap.get("SEN-07")?.calibrated_value ?? 3100;
				const stressFactor = Math.min(1, Math.max(0, (azStress / 4.5 + (tensionStress - 2400) / 2600) * .55));
				_stressColor.setHex(6583435).lerp(_stressSteelTarget, stressFactor);
				steelMat.color.copy(_stressColor);
				steelMat.roughness = .42;
				steelMat.metalness = .55;
				concreteMat.color.setHex(9741240).lerp(_stressConcreteTarget, stressFactor * .65);
			} else if (props.bridgeMaterialMode === "concrete-matte") {
				steelMat.color.setHex(6583435);
				steelMat.roughness = .85;
				steelMat.metalness = .08;
				concreteMat.color.setHex(0xcbd5e1);
			} else {
				steelMat.color.setHex(3359061);
				steelMat.roughness = .34;
				steelMat.metalness = .78;
				concreteMat.color.setHex(9741240);
			}
			if (props.cameraProjection !== activeProj) {
				const prevCam = activeCamera;
				activeProj = props.cameraProjection;
				if (activeProj === "orthographic") {
					orthoCam.position.copy(prevCam.position);
					const asp = (container?.clientWidth || 800) / (container?.clientHeight || 480);
					const f = Math.max(10, prevCam.position.distanceTo(controls.target)) * .72;
					orthoCam.left = -f * asp / 2;
					orthoCam.right = f * asp / 2;
					orthoCam.top = f / 2;
					orthoCam.bottom = -f / 2;
					orthoCam.zoom = 1;
					orthoCam.updateProjectionMatrix();
					activeCamera = orthoCam;
				} else {
					perspCam.position.copy(prevCam.position);
					perspCam.updateProjectionMatrix();
					activeCamera = perspCam;
				}
				controls.object = activeCamera;
				controls.update();
			}
			const nextAssetId = props.customAsset?.id ?? null;
			if (nextAssetId !== loadedAssetId) {
				loadedAssetId = nextAssetId;
				syncCustomAsset(props.customAsset);
			}
			if (props.placedSensors.length !== renderedPlacedCount) {
				while (customPlacedGroup.children.length > 0) customPlacedGroup.remove(customPlacedGroup.children.pop()!);
				for (const ps of props.placedSensors) {
					const pin = new Mesh(placedPinGeo, placedPinMat);
					pin.position.set(...ps.position);
					customPlacedGroup.add(pin);
				}
				renderedPlacedCount = props.placedSensors.length;
			}
			const targetBg = props.darkMode ? props.weather === "CYCLONE" || props.weather === "HEAVY_RAIN" ? 461848 : 725280 : props.weather === "FOG" ? 0xcbd5e1 : 0xe2e8f0;
			const fogDensity = props.weather === "FOG" ? .036 : props.weather === "CYCLONE" ? .025 : props.weather === "HEAVY_RAIN" ? .02 : .012;
			if ((scene.background as Color).getHex() !== targetBg) {
				(scene.background as Color).setHex(targetBg);
				(scene.fog as FogExp2).color.setHex(targetBg);
			}
			(scene.fog as FogExp2).density = fogDensity;
			if (props.bridgeType !== currentBridgeType) {
				currentBridgeType = props.bridgeType;
				buildSuperstructure(currentBridgeType);
			}
			const exp = props.exploded;
			superGroup.position.y = MathUtils.damp(superGroup.position.y, exp * 2.6, 6, rawDelta);
			pierGroup.position.y = MathUtils.damp(pierGroup.position.y, -exp * 2.2, 6, rawDelta);
			riverGroup.visible = props.showRiver;
			if (props.showRiver) {
				const floodRatio = (props.floodWaterEnabled ? Math.max(45, props.floodLevel) : Math.min(22, props.floodLevel)) / 100;
				const floodRise = floodRatio * 2.25;
				const nextY = MathUtils.damp(waterMesh.position.y, -3.55 + floodRise, 4, rawDelta);
				waterMesh.position.y = nextY;
				waterMat.color.setHex(props.floodWaterEnabled || floodRatio > .55 ? 1461859 : 998231);
				waterMat.opacity = Math.min(.95, .84 + floodRatio * .11);
				if (delta > 0) {
					const flowSpeed = (props.weather === "CYCLONE" ? .52 : props.weather === "HEAVY_RAIN" ? .34 : .14) * (1 + floodRatio * .8);
					waterTex.offset.y -= delta * flowSpeed;
					const posAttr = waterGeo.attributes.position;
					const amp = (props.weather === "CYCLONE" ? .3 : props.weather === "HEAVY_RAIN" ? .2 : .08) + floodRatio * .1;
					for (let i = 0; i < posAttr.count; i++) {
						const x = posAttr.getX(i);
						const z = posAttr.getZ(i);
						const primarySwell = Math.sin(x * .16 + simTime * 2.1) * amp;
						const crossChop = Math.cos(z * .26 - simTime * 1.85) * (amp * .65);
						const windRipple = Math.sin((x + z) * .42 + simTime * 3.1) * (amp * .28);
						const distPierL = Math.hypot(x + 6.5, z);
						const distPierR = Math.hypot(x - 6.5, z);
						const wake = (Math.sin(distPierL * 2.1 - simTime * 4.2) / (1 + distPierL * .45) + Math.sin(distPierR * 2.1 - simTime * 4.2) / (1 + distPierR * .45)) * (amp * .45);
						posAttr.setY(i, waterBaseY[i] + primarySwell + crossChop + windRipple + wake);
					}
					posAttr.needsUpdate = true;
					if (!isSoftwareGl && qualityTier !== "compact" && Math.floor(simTime * 16) % 2 === 0) waterGeo.computeVertexNormals();
					for (let f = 0; f < pierFoamRings.length; f++) {
						const ring = pierFoamRings[f];
						ring.position.y = nextY + .09;
						const pulse = 1 + (simTime * .85 + f * .4) % 1 * (.45 + floodRatio * .55);
						ring.scale.set(pulse, pulse, 1);
					}
				}
			}
			const showRain = props.weather === "RAIN" || props.weather === "HEAVY_RAIN" || props.weather === "CYCLONE";
			rainPoints.visible = showRain;
			if (showRain && delta > 0) {
				const fallSpeed = props.weather === "CYCLONE" ? 24 : props.weather === "HEAVY_RAIN" ? 18 : 12;
				const windDrift = props.weather === "CYCLONE" ? 7.5 : props.weather === "HEAVY_RAIN" ? 2.2 : .6;
				const posArr = rainGeo.attributes.position.array;
				for (let i = 0; i < RAIN_COUNT; i++) {
					posArr[i * 3 + 1] -= fallSpeed * delta * props.playbackSpeed;
					posArr[i * 3] += windDrift * delta * props.playbackSpeed;
					if (posArr[i * 3 + 1] < -4) {
						posArr[i * 3 + 1] = 16;
						posArr[i * 3] = (Math.random() - .5) * 44;
					}
				}
				rainGeo.attributes.position.needsUpdate = true;
			}
			const ax = Math.abs(props.readingsMap.get("SEN-04")?.calibrated_value ?? .1);
			const az = Math.abs(props.readingsMap.get("SEN-06")?.calibrated_value ?? .2);
			const dispMm = props.readingsMap.get("SEN-08")?.calibrated_value ?? 18;
			const tiltDeg = props.readingsMap.get("SEN-09")?.calibrated_value ?? .12;
			const speed = props.playbackPaused ? 0 : props.playbackSpeed;
			const vibAmp = Math.min(.22, (ax + az) * .025);
			deckGroup.position.y = Math.sin(simTime * 6) * vibAmp;
			deckGroup.position.x = Math.cos(simTime * 4.5) * (vibAmp * .45);
			pierGroup.rotation.z = MathUtils.damp(pierGroup.rotation.z, MathUtils.degToRad(tiltDeg * .45), 5, rawDelta);
			const jointShift = Math.min(.35, Math.max(0, (dispMm - 18) * .006));
			westExpJoint.position.x = -13.75 - jointShift;
			eastExpJoint.position.x = 13.75 + jointShift;
			const routing = props.vehicleRouting;
			const routingMode = routing?.mode ?? "ALL_ALLOWED";
			const speedLimitKmh = routing?.speed_limit_kmh ?? 60;
			const activeTopAlert = props.alerts.find((a) => a.status !== "ACKNOWLEDGED" && a.severity === "CRITICAL") || props.alerts.find((a) => a.status !== "ACKNOWLEDGED");
			const nextGantryKey = `${routingMode}|${speedLimitKmh}|${routing?.gantry_headline || ""}|${routing?.reason || ""}|${activeTopAlert?.alert_id || ""}|${props.metrics.vibrationG}|${props.metrics.displacementMm}`;
			if (nextGantryKey !== lastGantryRenderKey) {
				lastGantryRenderKey = nextGantryKey;
				drawGantrySignCanvas(gantryCanvas, routing, activeTopAlert, props.metrics);
				gantryTexture.needsUpdate = true;
			}
			const strobeFlash = Math.floor(simTime * 4.5) % 2 === 0;
			if (routingMode === "NO_VEHICLES_CLOSED") gantryStrobeMat.color.setHex(strobeFlash ? 0xef4444 : 8330525);
			else if (routingMode === "EMERGENCY_ONLY") gantryStrobeMat.color.setHex(strobeFlash ? 0xf97316 : 0xef4444);
			else if (routingMode === "LIGHT_ONLY") gantryStrobeMat.color.setHex(strobeFlash ? 0xf59e0b : 7877903);
			else gantryStrobeMat.color.setHex(1096065);
			const targetBarrierAngle = routingMode === "NO_VEHICLES_CLOSED" ? 0 : routingMode === "EMERGENCY_ONLY" ? .38 : routingMode === "LIGHT_ONLY" ? 1.05 : Math.PI / 2 - .08;
			westBarrierArm.rotation.x = MathUtils.damp(westBarrierArm.rotation.x, targetBarrierAngle, 6, rawDelta);
			eastBarrierArm.rotation.x = MathUtils.damp(eastBarrierArm.rotation.x, targetBarrierAngle, 6, rawDelta);
			const vehiclesVisible = props.showTraffic && !props.hideVehicles;
			trafficFleet.group.visible = vehiclesVisible;
			if (vehiclesVisible) trafficFleet.update(delta, speed, props.trafficDensity, deckGroup.position.y, props.highDetailVehicles, routingMode, speedLimitKmh, simTime);
			syncSensorBeacons(props.sensors);
			const nextVisualKey = `${props.readings[0]?.timestamp || "init"}|${props.heatmapMode}|${props.showZones}|${props.showHeatmap}|${props.bridgeMaterialMode}|${props.selectedSensorId || ""}`;
			const visualColorsDirty = nextVisualKey !== lastTelemetryVisualKey;
			if (visualColorsDirty) lastTelemetryVisualKey = nextVisualKey;
			zonesGroup.visible = props.showZones;
			if (props.showZones && visualColorsDirty) for (const zw of zoneWireMeshes) zw.mat.color.setHex(computeZoneHeatmapColor(zw.zoneId, "health", props.readings, props.readingsMap));
			const heatVisible = props.showHeatmap || props.bridgeMaterialMode === "stress-tint";
			heatmapGroup.visible = heatVisible;
			if (heatVisible && visualColorsDirty) for (const zh of zoneHeatMeshes) zh.mat.color.setHex(computeZoneHeatmapColor(zh.zoneId, props.heatmapMode, props.readings, props.readingsMap));
			loadGroup.visible = props.showLoadVectors;
			if (props.showLoadVectors) {
				const tension = props.readingsMap.get("SEN-07")?.calibrated_value ?? 3100;
				const baseScale = Math.max(.5, Math.min(3.5, tension / 1600));
				for (const lb of loadBars) {
					const h = baseScale * (.6 + (1 - Math.abs(lb.x) / 14) * 1.1) + Math.sin(simTime * 3 + lb.x) * .12;
					lb.mesh.scale.set(1, h, 1);
					lb.mesh.position.y = .8 + h * .5;
				}
			}
			sensorGroup.visible = props.showSensors;
			if (props.showSensors) for (const s of props.sensors) {
				const entry = sensorMeshes[s.sensor_id];
				if (!entry) continue;
				const isSelected = props.selectedSensorId === s.sensor_id;
				if (visualColorsDirty) {
					const r = props.readingsMap.get(s.sensor_id);
					if (r?.status === "CRITICAL") {
						entry.mat.color.setHex(0xef4444);
						entry.mat.emissive.setHex(8330525);
					} else if (r?.status === "WARNING" || r?.status === "STALE") {
						entry.mat.color.setHex(0xf59e0b);
						entry.mat.emissive.setHex(7877903);
					} else {
						entry.mat.color.setHex(1096065);
						entry.mat.emissive.setHex(413243);
					}
				}
				const scaleTarget = isSelected ? 1.45 : 1;
				entry.mesh.scale.setScalar(MathUtils.damp(entry.mesh.scale.x, scaleTarget, 8, rawDelta));
				entry.ring.visible = isSelected;
			}
			if (presetTriggerRef.current) {
				_targetPos.copy(presetTriggerRef.current.pos);
				_targetLook.copy(presetTriggerRef.current.target);
				const alpha = 1 - Math.exp(-5.5 * rawDelta);
				activeCamera.position.lerp(_targetPos, alpha);
				controls.target.lerp(_targetLook, alpha);
				if (_vecTmp.copy(activeCamera.position).distanceTo(_targetPos) < .08) presetTriggerRef.current = null;
			}
			meshController.group.visible = props.showMeshNetwork;
			if (props.showMeshNetwork) {
				meshController.sync(props.meshSnapshot ?? null, props.sensors, props.selectedMeshNodeId, props.darkMode);
				meshController.update(rawDelta, simTime, props.playbackPaused, prefersReducedMotion);
			}
			controls.update();
			renderer.render(scene, activeCamera);
			if (props.showLabels && props.showSensors && container) {
				const w = container.clientWidth || 800;
				const h = container.clientHeight || 480;
				for (const s of props.sensors) {
					const el = labelRefs.current[s.sensor_id];
					if (!el) continue;
					_projVec.set(s.position_3d[0], s.position_3d[1] + .62, s.position_3d[2]);
					_projVec.project(activeCamera);
					if (!(_projVec.z <= 1 && Math.abs(_projVec.x) <= .96 && Math.abs(_projVec.y) <= .92)) {
						el.style.opacity = "0";
						el.style.pointerEvents = "none";
					} else {
						const rawX = (_projVec.x + 1) / 2 * w;
						const rawY = (-_projVec.y + 1) / 2 * h;
						const px = Math.max(46, Math.min(w - 46, rawX));
						const py = Math.max(36, Math.min(h - 24, rawY));
						el.style.opacity = props.showMeshNetwork ? "0.72" : "1";
						el.style.pointerEvents = "auto";
						el.style.transform = `translate3d(${px.toFixed(1)}px, ${py.toFixed(1)}px, 0) translate(-50%, -100%)`;
					}
				}
			}
			if (props.showMeshNetwork && props.showLabels && props.meshSnapshot?.nodes && container) {
				const w = container.clientWidth || 800;
				const h = container.clientHeight || 480;
				for (const node of props.meshSnapshot.nodes) {
					const el = meshLabelRefs.current[node.node_id];
					if (!el) continue;
					if (!meshController.getNodeAnchorPosition(node.node_id, _projVec)) {
						el.style.opacity = "0";
						el.style.pointerEvents = "none";
						continue;
					}
					_projVec.y += node.is_base_station ? .5 : 1.55;
					_projVec.project(activeCamera);
					if (!(_projVec.z <= 1 && Math.abs(_projVec.x) <= .98 && Math.abs(_projVec.y) <= .94)) {
						el.style.opacity = "0";
						el.style.pointerEvents = "none";
					} else {
						const rawX = (_projVec.x + 1) / 2 * w;
						const rawY = (-_projVec.y + 1) / 2 * h;
						const px = Math.max(72, Math.min(w - 84, rawX));
						const py = Math.max(44, Math.min(h - 28, rawY));
						el.style.opacity = "1";
						el.style.pointerEvents = "auto";
						el.style.transform = `translate3d(${px.toFixed(1)}px, ${py.toFixed(1)}px, 0) translate(-50%, -100%)`;
					}
				}
			}
			scheduleNextFrame();
		}
		tick();
		return () => {
			disposed = true;
			cancelAnimationFrame(frameId);
			clearTimeout(frameId);
			resizeObserver?.disconnect();
			intersectionObserver?.disconnect();
			document.removeEventListener("visibilitychange", onVisibilityChange);
			window.removeEventListener("resize", onResize);
			renderer.domElement.removeEventListener("pointermove", onPointerMove);
			renderer.domElement.removeEventListener("pointerdown", onPointerDown);
			renderer.domElement.removeEventListener("pointerup", onPointerUp);
			renderer.domElement.removeEventListener("webglcontextlost", handleContextLost);
			renderer.domElement.removeEventListener("webglcontextrestored", handleContextRestored);
			controls.dispose();
			roadTex.dispose();
			waterTex.dispose();
			envTex.dispose();
			waterGeo.dispose();
			waterMat.dispose();
			foamGeo.dispose();
			foamMat.dispose();
			bankGeo.dispose();
			bankMat.dispose();
			concreteMat.dispose();
			steelMat.dispose();
			cableMat.dispose();
			asphaltMat.dispose();
			girderGeo.dispose();
			roadSurfaceGeo.dispose();
			railGeo.dispose();
			ribGeo.dispose();
			expJointGeo.dispose();
			expJointMat.dispose();
			lampPostGeo.dispose();
			lampBulbGeo.dispose();
			lampBulbMat.dispose();
			gantryTexture.dispose();
			gantryScreenMat.dispose();
			portalPostGeo.dispose();
			portalCrossGeo.dispose();
			portalBoardGeo.dispose();
			faceGeo.dispose();
			centralMastGeo.dispose();
			centralHousingGeo.dispose();
			centralFaceGeo.dispose();
			beaconLampGeo.dispose();
			gantryStrobeMat.dispose();
			supportDropGeo.dispose();
			barrierPostGeo.dispose();
			barrierArmGeo.dispose();
			barrierArmMat.dispose();
			capGeo.dispose();
			colGeo.dispose();
			footingGeo.dispose();
			cutwaterGeo.dispose();
			loadBarGeo.dispose();
			loadMat.dispose();
			beaconGeo.dispose();
			ringGeo.dispose();
			placedPinGeo.dispose();
			placedPinMat.dispose();
			rainGeo.dispose();
			rainMat.dispose();
			zoneWireMeshes.forEach((z) => {
				z.geo.dispose();
				z.mat.dispose();
			});
			zoneHeatMeshes.forEach((z) => {
				z.geo.dispose();
				z.mat.dispose();
			});
			Object.values(sensorMeshes).forEach((sm) => {
				sm.mat.dispose();
				sm.ringMat.dispose();
			});
			disposeObjectSubtree(superGroup);
			disposeObjectSubtree(customModelGroup);
			trafficFleet.dispose();
			meshController.dispose();
			scene.clear();
			renderer.dispose();
		};
	}, []);
	const openAlerts = alerts.filter((a) => a.status !== "ACKNOWLEDGED");
	const meshState = meshSnapshot?.state ?? null;
	const selectedMeshNode = showMeshNetwork && selectedMeshNodeId && meshSnapshot?.nodes ? meshSnapshot.nodes.find((n) => n.node_id === selectedMeshNodeId) ?? null : null;
	const runMeshAction = async (fn: () => Promise<void> | void) => {
		if (!fn || meshActionBusy) return;
		setMeshActionBusy(true);
		try {
			await fn();
		} finally {
			setMeshActionBusy(false);
		}
	};
	return <div className={`relative w-full overflow-hidden rounded-xl border border-slate-200 dark:border-slate-800 bg-slate-100 dark:bg-slate-950 ${compact ? "h-[340px] sm:h-[400px]" : "h-[460px] sm:h-[560px] lg:h-[620px]"}`}>
        <div ref={mountRef} className="w-full h-full" />
        {showLabels && showSensors && !webglError && <div className="pointer-events-none absolute inset-0 overflow-hidden z-[5]">
            {sensors.map((s) => {
					const r = readingsMap.get(s.sensor_id);
					const selected = selectedSensorId === s.sensor_id;
					const tone = r?.status === "CRITICAL" ? "border-rose-500/80 text-rose-600 dark:text-rose-300" : r?.status === "WARNING" || r?.status === "STALE" ? "border-amber-500/80 text-amber-600 dark:text-amber-300" : "border-slate-300/90 dark:border-slate-700/90 text-slate-800 dark:text-slate-100";
					return <button key={s.sensor_id} ref={(el) => {
							labelRefs.current[s.sensor_id] = el;
						}} type="button" onClick={() => onSelectSensor(s.sensor_id)} style={{ opacity: 0 }} className={`absolute top-0 left-0 px-1.5 py-0.5 rounded border text-[10px] font-mono bg-white/95 dark:bg-slate-900/95 shadow-xs transition-opacity whitespace-nowrap cursor-pointer ${tone} ${selected ? "ring-2 ring-sky-500 font-semibold" : ""}`}>
                <span>{getSensorAlias(s)}</span>
                <span className="mx-1 text-slate-400">·</span>
                <span className="tabular-nums">{r ? `${r.calibrated_value}${s.unit}` : "—"}</span>
              </button>;
				})}
          </div>}
        {showMeshNetwork && showLabels && meshSnapshot?.nodes && !webglError && <div className="pointer-events-none absolute inset-0 overflow-hidden z-[7]">
            {meshSnapshot.nodes.map((node) => {
					const isSelected = selectedMeshNodeId === node.node_id;
					const roleTag = node.role === "MASTER" ? "MASTER" : node.role === "SUB_MASTER" ? "SUB-MASTER" : node.role === "OFFLINE" ? "OFFLINE" : "SLAVE";
					const tone = node.role === "MASTER" ? "border-emerald-500 text-emerald-700 dark:text-emerald-300" : node.role === "SUB_MASTER" ? "border-amber-500 text-amber-700 dark:text-amber-300" : node.role === "OFFLINE" ? "border-rose-500 text-rose-700 dark:text-rose-300" : "border-sky-500/80 text-sky-700 dark:text-sky-300";
					return <button key={node.node_id} ref={(el) => {
							meshLabelRefs.current[node.node_id] = el;
						}} type="button" onClick={() => setSelectedMeshNodeId(node.node_id)} style={{ opacity: 0 }} className={`absolute top-0 left-0 px-1.5 py-0.5 rounded border text-[10px] font-mono font-semibold bg-white/95 dark:bg-slate-900/95 shadow-xs transition-opacity whitespace-nowrap cursor-pointer ${tone} ${isSelected ? "ring-2 ring-sky-500" : ""}`}>
                <span>{node.short_label}</span>
                <span className="mx-1 text-slate-400">·</span>
                <span>{roleTag}</span>
                {node.packets_buffered > 0 && <>
                    <span className="mx-1 text-slate-400">·</span>
                    <span className="tabular-nums text-amber-600 dark:text-amber-300">
                      {node.packets_buffered}
                      {" buf"}
                    </span>
                  </>}
              </button>;
				})}
          </div>}
        {webglError && <div className="absolute inset-0 flex items-center justify-center bg-slate-100/95 dark:bg-slate-950/95 p-6 text-center z-20">
            <div>
              <p className="font-display font-semibold text-slate-900 dark:text-slate-100">{webglError}</p>
              <p className="text-sm text-slate-600 dark:text-slate-400 mt-1">
                Sensor telemetry and alert controls remain active across all views.
              </p>
            </div>
          </div>}
        <div className="pointer-events-none absolute top-3 left-3 right-3 z-10 flex flex-wrap items-start justify-between gap-2">
          <div className="pointer-events-auto rounded-lg bg-white/95 dark:bg-slate-900/95 border border-slate-200 dark:border-slate-800 px-3 py-1.5 text-xs flex flex-wrap items-center gap-2">
            <span className="font-semibold text-slate-900 dark:text-slate-100">
              {customAsset ? customAsset.name : bridge.name}
            </span>
            <span className="text-slate-400">·</span>
            <span className="text-slate-600 dark:text-slate-400 font-mono text-[11px]">
              {customAsset ? `Custom ${customAsset.format.toUpperCase()}` : `${bridge.bridge_type} · ${bridge.span_meters}m`}
            </span>
            {sensorPlacementMode && <>
                <span className="text-slate-400">·</span>
                <span className="text-sky-600 dark:text-sky-400 font-semibold">Click bridge deck to place sensor</span>
              </>}
          </div>
          <div className="pointer-events-auto flex items-center gap-2">
            {hoveredSensor && <div className="rounded-lg bg-white/95 dark:bg-slate-900/95 border border-slate-200 dark:border-slate-800 px-3 py-1.5 text-xs shadow-sm">
                <div className="font-semibold text-slate-900 dark:text-slate-100">
                  {hoveredSensor.id}
                  {" · "}
                  {hoveredSensor.label}
                </div>
                <div className="font-mono text-slate-600 dark:text-slate-300">{hoveredSensor.val}</div>
              </div>}
            <button type="button" onClick={() => setScenarioDrawerOpen(!scenarioDrawerOpen)} className={`flex items-center gap-1.5 rounded-lg border px-2.5 py-1.5 text-xs font-medium transition-colors cursor-pointer whitespace-nowrap ${scenarioDrawerOpen ? "border-sky-600 bg-sky-600 text-white" : "border-slate-200 dark:border-slate-700 bg-white/95 dark:bg-slate-900/95 text-slate-800 dark:text-slate-200 hover:bg-slate-100 dark:hover:bg-slate-800"}`}>
              <SlidersVertical className="w-3.5 h-3.5" />
              <span>Scenarios</span>
            </button>
          </div>
        </div>
        {!compact && !webglError && (activeDockPanel === "none" || activeDockPanel === "replay") && (showMeshNetwork && meshState || selectedMeshNode) && <div className="pointer-events-none absolute top-14 left-3 z-10 flex flex-col gap-2 w-64 max-w-[90%]">
            {showMeshNetwork && meshState && <div data-testid="twin-mesh-hud" className="pointer-events-auto rounded-xl border border-slate-200 dark:border-slate-700 bg-white/95 dark:bg-slate-900/95 shadow-md text-xs overflow-hidden">
                <div className="px-3 py-2 flex items-center justify-between gap-2 border-b border-slate-100 dark:border-slate-800">
                  <div className="flex items-center gap-1.5 min-w-0">
                    <Network className={`w-3.5 h-3.5 shrink-0 ${meshState.mode === "FAILOVER" ? "text-amber-500" : meshState.mode === "FLUSHING" ? "text-cyan-500" : "text-emerald-500"}`} />
                    <span className="font-display font-semibold text-slate-900 dark:text-slate-100 truncate">
                      {meshState.mode === "FAILOVER" ? "Failover · Sub-Master" : meshState.mode === "FLUSHING" ? "Flushing · Verifying" : "Normal · Base Master"}
                    </span>
                  </div>
                  <button type="button" onClick={() => setMeshHudExpanded(!meshHudExpanded)} aria-label={meshHudExpanded ? "Collapse LoRa Mesh HUD" : "Expand LoRa Mesh HUD"} className="p-0.5 text-slate-500 hover:text-slate-900 dark:hover:text-slate-100 cursor-pointer">
                    {meshHudExpanded ? <ChevronUp className="w-3.5 h-3.5" /> : <ChevronDown className="w-3.5 h-3.5" />}
                  </button>
                </div>
                {meshHudExpanded && <div className="p-3 space-y-2.5">
                    <div className="grid grid-cols-2 gap-x-2 gap-y-1 font-mono text-[11px]">
                      <span className="text-slate-500 dark:text-slate-400">Active Master</span>
                      <span className="text-right font-semibold text-slate-900 dark:text-slate-100 truncate">
                        {meshState.active_master_id}
                      </span>
                      <span className="text-slate-500 dark:text-slate-400">Buffered</span>
                      <span className={`text-right font-semibold tabular-nums ${meshState.buffered_count > 0 ? "text-amber-600 dark:text-amber-400" : "text-slate-900 dark:text-slate-100"}`}>
                        {meshState.buffered_count}
                      </span>
                      <span className="text-slate-500 dark:text-slate-400">Band</span>
                      <span className="text-right text-slate-700 dark:text-slate-300 whitespace-nowrap">IN865 · 125 kHz</span>
                    </div>
                    {meshState.mode === "FAILOVER" && <div className="text-[11px] leading-snug text-amber-700 dark:text-amber-300 border-t border-slate-100 dark:border-slate-800 pt-2">
                        {"Fault: "}
                        {MESH_FAULT_LABELS[meshState.fault_cause] || meshState.fault_cause}
                      </div>}
                    <div className="flex items-center gap-1.5 pt-0.5">
                      {onMeshSetBaseStation && <button type="button" disabled={meshActionBusy || meshState.mode === "FLUSHING"} onClick={() => void runMeshAction(() => onMeshSetBaseStation(!meshState.base_station_online, "BASE_POWER_LOSS"))} className={`flex-1 inline-flex items-center justify-center gap-1 px-2.5 py-1.5 rounded-lg text-[11px] font-semibold text-white cursor-pointer disabled:opacity-50 whitespace-nowrap ${meshState.base_station_online ? "bg-amber-600 hover:bg-amber-700" : "bg-emerald-600 hover:bg-emerald-700"}`}>
                          {meshState.base_station_online ? <>
                              <WifiOff className="w-3 h-3" />
                              Cut Off Base
                            </> : <>
                              <RefreshCw className="w-3 h-3" />
                              Reconnect
                            </>}
                        </button>}
                      {onOpenMeshTab && <button type="button" onClick={onOpenMeshTab} className="inline-flex items-center gap-1 px-2.5 py-1.5 rounded-lg border border-slate-300 dark:border-slate-700 text-[11px] font-medium text-slate-700 dark:text-slate-200 hover:bg-slate-100 dark:hover:bg-slate-800 cursor-pointer whitespace-nowrap">
                          Details
                          <ExternalLink className="w-3 h-3" />
                        </button>}
                    </div>
                  </div>}
              </div>}
            {selectedMeshNode && <div className="pointer-events-auto rounded-xl border border-slate-200 dark:border-slate-700 bg-white/95 dark:bg-slate-900/95 p-3 shadow-md text-xs space-y-2.5">
                <div className="flex items-start justify-between gap-2 border-b border-slate-100 dark:border-slate-800 pb-1.5">
                  <div className="min-w-0">
                    <div className="font-mono text-[11px] font-semibold text-sky-600 dark:text-sky-400">
                      {selectedMeshNode.node_id}
                    </div>
                    <div className="font-display font-semibold text-slate-900 dark:text-slate-100 truncate">
                      {selectedMeshNode.label}
                    </div>
                  </div>
                  <button type="button" onClick={() => setSelectedMeshNodeId(null)} aria-label="Close node inspector" className="p-0.5 text-slate-400 hover:text-slate-800 dark:hover:text-slate-100 cursor-pointer">
                    <X className="w-3.5 h-3.5" />
                  </button>
                </div>
                <div className="grid grid-cols-2 gap-x-2 gap-y-1 font-mono text-[11px]">
                  <span className="text-slate-500 dark:text-slate-400">Role</span>
                  <span className="text-right font-semibold text-slate-900 dark:text-slate-100">{selectedMeshNode.role}</span>
                  <span className="text-slate-500 dark:text-slate-400">Zone</span>
                  <span className="text-right text-slate-700 dark:text-slate-300">{selectedMeshNode.zone_id}</span>
                  <span className="text-slate-500 dark:text-slate-400">Battery</span>
                  <span className="text-right tabular-nums text-slate-900 dark:text-slate-100">
                    {selectedMeshNode.battery_pct}
                    %
                  </span>
                  <span className="text-slate-500 dark:text-slate-400">RSSI / SNR</span>
                  <span className="text-right tabular-nums text-slate-900 dark:text-slate-100">
                    {selectedMeshNode.rssi_dbm}
                    {" / "}
                    {selectedMeshNode.snr_db}
                  </span>
                  <span className="text-slate-500 dark:text-slate-400">Spreading</span>
                  <span className="text-right tabular-nums text-slate-900 dark:text-slate-100">
                    SF
                    {selectedMeshNode.spreading_factor}
                  </span>
                  <span className="text-slate-500 dark:text-slate-400">Score</span>
                  <span className="text-right tabular-nums font-semibold text-slate-900 dark:text-slate-100">
                    {selectedMeshNode.election_score}
                  </span>
                  <span className="text-slate-500 dark:text-slate-400">Buffered</span>
                  <span className="text-right tabular-nums text-slate-900 dark:text-slate-100">
                    {selectedMeshNode.packets_buffered}
                  </span>
                </div>
                {selectedMeshNode.sensor_ids.length > 0 && <div className="text-[11px] text-slate-600 dark:text-slate-400 font-mono">
                    {"Sensors: "}
                    {selectedMeshNode.sensor_ids.join(", ")}
                  </div>}
                <div className="flex flex-wrap items-center gap-1.5 pt-1 border-t border-slate-100 dark:border-slate-800">
                  {!selectedMeshNode.is_base_station && selectedMeshNode.online && onMeshSetSubMaster && <>
                      <button type="button" disabled={meshActionBusy || meshState?.manual_sub_master_id === selectedMeshNode.node_id} onClick={() => void runMeshAction(() => onMeshSetSubMaster(selectedMeshNode.node_id))} className="flex-1 px-2 py-1 rounded-md bg-amber-600 hover:bg-amber-700 text-white text-[11px] font-semibold cursor-pointer disabled:opacity-45 whitespace-nowrap">
                        Set as Sub-Master
                      </button>
                      {meshState?.election_mode === "MANUAL" && <button type="button" disabled={meshActionBusy} onClick={() => void runMeshAction(() => onMeshSetSubMaster(null))} className="px-2 py-1 rounded-md border border-slate-300 dark:border-slate-700 text-[11px] font-medium text-slate-700 dark:text-slate-200 cursor-pointer disabled:opacity-45 whitespace-nowrap">
                          Reset to Auto
                        </button>}
                    </>}
                  {onMeshSendTestPacket && <button type="button" disabled={meshActionBusy} onClick={() => void runMeshAction(() => onMeshSendTestPacket())} className="inline-flex items-center gap-1 px-2 py-1 rounded-md border border-sky-500 text-sky-600 dark:text-sky-400 text-[11px] font-semibold cursor-pointer disabled:opacity-45 whitespace-nowrap">
                      <Send className="w-3 h-3" />
                      Send Probe
                    </button>}
                </div>
              </div>}
          </div>}
        {showMeshNetwork && meshState && !webglError && compact && <div className="absolute top-14 left-3 z-10 flex items-center gap-2 rounded-lg border border-slate-200 dark:border-slate-700 bg-white/95 dark:bg-slate-900/95 px-2.5 py-1 text-[11px] font-mono">
            <Network className={`w-3 h-3 shrink-0 ${meshState.mode === "FAILOVER" ? "text-amber-500" : meshState.mode === "FLUSHING" ? "text-cyan-500" : "text-emerald-500"}`} />
            <span className="font-semibold text-slate-900 dark:text-slate-100">{meshState.mode}</span>
            <span className="text-slate-400">·</span>
            <span className="text-slate-600 dark:text-slate-300">{meshState.active_master_id}</span>
            {onOpenMeshTab && <button type="button" onClick={onOpenMeshTab} className="text-sky-600 dark:text-sky-400 font-semibold hover:underline cursor-pointer ml-0.5">
                Details
              </button>}
          </div>}
        {!compact && activeDockPanel !== "none" && activeDockPanel !== "replay" && <div className="absolute top-14 left-3 z-10 w-80 max-w-[92%] rounded-xl border border-slate-200 dark:border-slate-700 bg-white/95 dark:bg-slate-900/95 p-3 shadow-md text-xs space-y-2">
            <div className="flex items-center justify-between border-b border-slate-100 dark:border-slate-800 pb-1.5">
              <span className="font-display font-semibold uppercase tracking-wide text-[11px] text-slate-700 dark:text-slate-200">
                {activeDockPanel === "telemetry" ? "Live Telemetry Snapshot" : activeDockPanel === "alerts" ? `Active Alerts (${openAlerts.length})` : "Structural Event Feed"}
              </span>
              <button type="button" onClick={() => setActiveDockPanel("none")} className="text-slate-400 hover:text-slate-700 dark:hover:text-slate-200 cursor-pointer">
                Close
              </button>
            </div>
            {activeDockPanel === "telemetry" && <div className="grid grid-cols-2 gap-2 font-mono">
                <div className="p-2 rounded bg-slate-50 dark:bg-slate-950">
                  <div className="text-[10px] text-slate-500">Vibration</div>
                  <div className="font-bold text-slate-900 dark:text-slate-100">
                    {metrics.vibrationG}
                    {" g"}
                  </div>
                </div>
                <div className="p-2 rounded bg-slate-50 dark:bg-slate-950">
                  <div className="text-[10px] text-slate-500">Strain</div>
                  <div className="font-bold text-slate-900 dark:text-slate-100">
                    {metrics.strainMicro}
                    {" µε"}
                  </div>
                </div>
                <div className="p-2 rounded bg-slate-50 dark:bg-slate-950">
                  <div className="text-[10px] text-slate-500">Displacement</div>
                  <div className="font-bold text-slate-900 dark:text-slate-100">
                    {metrics.displacementMm}
                    {" mm"}
                  </div>
                </div>
                <div className="p-2 rounded bg-slate-50 dark:bg-slate-950">
                  <div className="text-[10px] text-slate-500">Load / Temp</div>
                  <div className="font-bold text-slate-900 dark:text-slate-100">
                    {metrics.loadKn}
                    {" kN · "}
                    {metrics.temperatureC}
                    °C
                  </div>
                </div>
              </div>}
            {activeDockPanel === "alerts" && <div className="space-y-1.5 max-h-44 overflow-y-auto">
                {openAlerts.length === 0 ? <div className="text-slate-500 py-2">No unacknowledged alarms active.</div> : openAlerts.slice(0, 5).map((a) => <div key={a.alert_id} className="p-2 rounded border border-slate-200 dark:border-slate-800 bg-slate-50 dark:bg-slate-950">
                    <div className="flex justify-between font-mono text-[10px]">
                      <span className={a.severity === "CRITICAL" ? "text-rose-500 font-bold" : "text-amber-500 font-bold"}>
                        {a.severity}
                      </span>
                      <span className="text-slate-500">{a.zone_id}</span>
                    </div>
                    <div className="font-medium text-slate-900 dark:text-slate-100 truncate">{a.cause}</div>
                  </div>)}
              </div>}
            {activeDockPanel === "events" && <div className="space-y-1.5 max-h-44 overflow-y-auto font-mono text-[11px]">
                {readings.slice(0, 6).map((r) => <div key={r.sensor_id} className="flex items-center justify-between text-slate-700 dark:text-slate-300">
                    <span>
                      {r.sensor_id}
                      {" ("}
                      {r.zone_id}
                      )
                    </span>
                    <span>
                      {r.calibrated_value}
                      {" "}
                      {r.unit}
                      {" · "}
                      {r.status}
                    </span>
                  </div>)}
              </div>}
          </div>}
        <div className="absolute bottom-2 sm:bottom-3 left-1/2 -translate-x-1/2 z-10 flex flex-col items-center max-w-[96%]">
          <button type="button" onClick={() => setDockCollapsed((v) => !v)} className="mb-1 flex items-center gap-1.5 rounded-t-lg border border-b-0 border-slate-200 dark:border-slate-700 bg-white/95 dark:bg-slate-900/95 px-3 py-1.5 sm:py-1 text-[11px] font-medium text-slate-700 dark:text-slate-300 hover:text-sky-600 dark:hover:text-sky-400 transition-colors cursor-pointer whitespace-nowrap">
            {dockCollapsed ? <ChevronUp className="w-3.5 h-3.5" /> : <ChevronDown className="w-3.5 h-3.5" />}
            {dockCollapsed ? "Show Twin Controls" : "Hide Twin Controls"}
          </button>
          {!dockCollapsed && <div className="flex flex-col items-center gap-1.5 rounded-xl border border-slate-200 dark:border-slate-700 bg-white/95 dark:bg-slate-900/95 px-2.5 sm:px-3 py-2 shadow-sm max-w-full overflow-x-auto">
              <div className="flex flex-nowrap sm:flex-wrap items-center justify-start sm:justify-center gap-1 w-max sm:w-auto">
                <Compass className="w-3.5 h-3.5 text-slate-400 mr-0.5" />
                {Object.keys(CAMERA_PRESETS).map((key) => <button key={key} type="button" onClick={() => handleSelectPreset(key)} className={`px-2 py-1 text-[11px] font-medium rounded-md transition-colors whitespace-nowrap shrink-0 cursor-pointer ${activePreset === key ? "bg-sky-600 text-white" : "text-slate-600 dark:text-slate-300 hover:bg-slate-100 dark:hover:bg-slate-800"}`}>
                    {CAMERA_PRESETS[key].label}
                  </button>)}
                <div className="h-4 w-px bg-slate-200 dark:bg-slate-700 mx-0.5 hidden sm:block" />
                <button type="button" onClick={() => setCameraProjection(cameraProjection === "perspective" ? "orthographic" : "perspective")} className={`px-2 py-1 text-[11px] font-mono font-medium rounded-md border transition-colors whitespace-nowrap shrink-0 cursor-pointer ${cameraProjection === "orthographic" ? "border-sky-500 bg-sky-600 text-white" : "border-slate-300 dark:border-slate-700 text-slate-700 dark:text-slate-300 hover:bg-slate-100 dark:hover:bg-slate-800"}`}>
                  {cameraProjection === "orthographic" ? "Ortho" : "Persp"}
                </button>
                <button type="button" onClick={() => setShowSensors(!showSensors)} className={`flex items-center gap-1 px-2 py-1 text-[11px] font-medium rounded-md cursor-pointer whitespace-nowrap ${showSensors ? "bg-teal-600 text-white" : "text-slate-600 dark:text-slate-300 hover:bg-slate-100 dark:hover:bg-slate-800"}`}>
                  <Radio className="w-3 h-3" />
                  Sensors
                </button>
                <button type="button" onClick={() => setShowMeshNetwork(!showMeshNetwork)} className={`flex items-center gap-1 px-2 py-1 text-[11px] font-medium rounded-md cursor-pointer whitespace-nowrap ${showMeshNetwork ? meshState?.mode === "FAILOVER" ? "bg-amber-600 text-white" : meshState?.mode === "FLUSHING" ? "bg-cyan-600 text-white" : "bg-emerald-600 text-white" : "text-slate-600 dark:text-slate-300 hover:bg-slate-100 dark:hover:bg-slate-800"}`}>
                  <Network className="w-3 h-3" />
                  LoRa Mesh
                </button>
                <button type="button" onClick={() => setShowTraffic(!showTraffic)} className={`flex items-center gap-1 px-2 py-1 text-[11px] font-medium rounded-md cursor-pointer whitespace-nowrap ${showTraffic && !hideVehicles ? "bg-sky-600 text-white" : "text-slate-600 dark:text-slate-300 hover:bg-slate-100 dark:hover:bg-slate-800"}`}>
                  <Car className="w-3 h-3" />
                  Vehicles
                </button>
                <button type="button" onClick={() => setShowZones(!showZones)} className={`flex items-center gap-1 px-2 py-1 text-[11px] font-medium rounded-md cursor-pointer whitespace-nowrap ${showZones ? "bg-indigo-600 text-white" : "text-slate-600 dark:text-slate-300 hover:bg-slate-100 dark:hover:bg-slate-800"}`}>
                  <Box className="w-3 h-3" />
                  Zones
                </button>
                <button type="button" onClick={() => setSensorPlacementMode(!sensorPlacementMode)} className={`flex items-center gap-1 px-2 py-1 text-[11px] font-medium rounded-md cursor-pointer whitespace-nowrap ${sensorPlacementMode ? "bg-sky-600 text-white" : "text-slate-600 dark:text-slate-300 hover:bg-slate-100 dark:hover:bg-slate-800"}`}>
                  <MapPin className="w-3 h-3" />
                  Place
                </button>
                <button type="button" onClick={() => setActiveDockPanel("telemetry")} className={`flex items-center gap-1 px-2 py-1 text-[11px] font-medium rounded-md cursor-pointer whitespace-nowrap ${activeDockPanel === "telemetry" ? "bg-sky-600 text-white" : "text-slate-600 dark:text-slate-300 hover:bg-slate-100 dark:hover:bg-slate-800"}`}>
                  <ChartNoAxesColumn className="w-3 h-3" />
                  Telemetry
                </button>
                <button type="button" onClick={() => setShowLoadVectors(!showLoadVectors)} className={`flex items-center gap-1 px-2 py-1 text-[11px] font-medium rounded-md cursor-pointer whitespace-nowrap ${showLoadVectors ? "bg-emerald-600 text-white" : "text-slate-600 dark:text-slate-300 hover:bg-slate-100 dark:hover:bg-slate-800"}`}>
                  <Activity className="w-3 h-3" />
                  Loading
                </button>
                <button type="button" onClick={() => setActiveDockPanel("alerts")} className={`flex items-center gap-1 px-2 py-1 text-[11px] font-medium rounded-md cursor-pointer whitespace-nowrap ${activeDockPanel === "alerts" ? "bg-rose-600 text-white" : "text-slate-600 dark:text-slate-300 hover:bg-slate-100 dark:hover:bg-slate-800"}`}>
                  <TriangleAlert className="w-3 h-3" />
                  Alerts
                </button>
                <button type="button" onClick={() => setActiveDockPanel("events")} className={`flex items-center gap-1 px-2 py-1 text-[11px] font-medium rounded-md cursor-pointer whitespace-nowrap ${activeDockPanel === "events" ? "bg-amber-600 text-white" : "text-slate-600 dark:text-slate-300 hover:bg-slate-100 dark:hover:bg-slate-800"}`}>
                  <Bell className="w-3 h-3" />
                  Events
                </button>
                <button type="button" onClick={() => setActiveDockPanel("replay")} className={`flex items-center gap-1 px-2 py-1 text-[11px] font-medium rounded-md cursor-pointer whitespace-nowrap ${activeDockPanel === "replay" ? "bg-sky-700 text-white" : "text-slate-600 dark:text-slate-300 hover:bg-slate-100 dark:hover:bg-slate-800"}`}>
                  <Film className="w-3 h-3" />
                  Replay
                </button>
              </div>
              <div className="flex flex-wrap items-center justify-center gap-2 pt-1 border-t border-slate-200/80 dark:border-slate-800 w-full">
                <div className="flex flex-wrap items-center gap-1">
                  <button type="button" onClick={() => setShowLabels(!showLabels)} className={`flex items-center gap-1 px-2 py-0.5 text-[11px] rounded cursor-pointer ${showLabels ? "bg-sky-700 text-white" : "text-slate-600 dark:text-slate-300 hover:bg-slate-100 dark:hover:bg-slate-800"}`}>
                    <Tag className="w-3 h-3" />
                    Labels
                  </button>
                  <button type="button" onClick={() => setShowRiver(!showRiver)} className={`flex items-center gap-1 px-2 py-0.5 text-[11px] rounded cursor-pointer ${showRiver ? "bg-cyan-600 text-white" : "text-slate-600 dark:text-slate-300 hover:bg-slate-100 dark:hover:bg-slate-800"}`}>
                    <Waves className="w-3 h-3" />
                    River
                  </button>
                  <button type="button" onClick={() => setShowHeatmap(!showHeatmap)} className={`flex items-center gap-1 px-2 py-0.5 text-[11px] rounded cursor-pointer ${showHeatmap ? "bg-amber-600 text-white" : "text-slate-600 dark:text-slate-300 hover:bg-slate-100 dark:hover:bg-slate-800"}`}>
                    <Thermometer className="w-3 h-3" />
                    Heatmap
                  </button>
                  {showHeatmap && <select value={heatmapMode} onChange={(e) => setHeatmapMode(e.target.value as HeatmapMode)} className="rounded border border-amber-500/60 bg-slate-50 dark:bg-slate-950 px-1.5 py-0.5 text-[11px] text-slate-900 dark:text-slate-100 cursor-pointer">
                      {HEATMAP_MODES.map((m) => <option key={m.id} value={m.id}>{m.label}</option>)}
                    </select>}
                  <label className="flex items-center gap-1 text-[11px] text-slate-600 dark:text-slate-300 px-1">
                    <Layers className="w-3 h-3 text-slate-400" />
                    <input type="range" min={0} max={1} step={.05} value={exploded} onChange={(e) => setExploded(Number(e.target.value))} className="w-14 accent-sky-600 cursor-pointer" title="Explode structural layers" />
                  </label>
                  <button type="button" onClick={() => setImportModalOpen(true)} className="flex items-center gap-1 px-2 py-0.5 text-[11px] rounded border border-slate-300 dark:border-slate-700 text-slate-700 dark:text-slate-200 hover:bg-slate-100 dark:hover:bg-slate-800 cursor-pointer">
                    <FileBox className="w-3 h-3" />
                    GLB/OBJ
                  </button>
                </div>
                <div className="h-4 w-px bg-slate-200 dark:bg-slate-700 hidden md:block" />
                <div className="flex flex-wrap items-center gap-1">
                  {onChangePlaybackSpeed && SPEEDS.map((sp) => <button key={sp} type="button" onClick={() => onChangePlaybackSpeed(sp)} className={`px-1.5 py-0.5 text-[11px] font-mono rounded cursor-pointer ${playbackSpeed === sp ? "bg-sky-600 text-white" : "text-slate-600 dark:text-slate-400 hover:bg-slate-100 dark:hover:bg-slate-800"}`}>
                      {sp}
                      x
                    </button>)}
                  <button type="button" onClick={() => setPlaybackPaused(!playbackPaused)} className={`flex items-center gap-1 px-2 py-0.5 text-[11px] font-medium rounded border cursor-pointer ${playbackPaused ? "border-amber-500 bg-amber-500/15 text-amber-700 dark:text-amber-300" : "border-slate-300 dark:border-slate-700 text-slate-700 dark:text-slate-200"}`}>
                    {playbackPaused ? <Play className="w-3 h-3" /> : <Pause className="w-3 h-3" />}
                    {playbackPaused ? "Resume" : "Pause"}
                  </button>
                  <span className="px-2 py-0.5 text-[11px] font-mono font-semibold text-emerald-600 dark:text-emerald-400 whitespace-nowrap">
                    {onlineSensorCount}
                    /
                    {sensors.length}
                    {" sensors"}
                  </span>
                  <button type="button" onClick={() => {
											setExploded(0);
											setBridgeMaterialMode("pbr-steel");
											handleSelectPreset("overview");
										}} className="p-1 text-slate-500 hover:text-slate-900 dark:hover:text-slate-100 rounded cursor-pointer" title="Reset view">
                    <RotateCcw className="w-3 h-3" />
                  </button>
                </div>
              </div>
            </div>}
        </div>
        <ImportBridgeModal open={importModalOpen} onClose={() => setImportModalOpen(false)} />
      </div>;
};
