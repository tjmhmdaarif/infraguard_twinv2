import React from 'react';
import { Layers, MapPin, Radio, X } from 'lucide-react';
import { getSensorAlias } from '../lib/sensorMapping';
import { SensorDefinition, TelemetryReading } from '../types/infraguard';

export interface StructuralComponentMeta {
  id: string;
  name: string;
  zone_id: string;
  material: string;
  designLoad: string;
}

export const STRUCTURAL_COMPONENTS: Record<string, StructuralComponentMeta> = {
  'deck-girder': {
    id: 'deck-girder',
    name: 'Composite Box Girder Deck',
    zone_id: 'Z3-MIDSPAN',
    material: 'Prestressed Concrete & Orthotropic Steel',
    designLoad: 'HL-93 + Dynamic Impact',
  },
  'superstructure-pylons': {
    id: 'superstructure-pylons',
    name: 'Primary Pylons & Stay Array',
    zone_id: 'Z4-PYLON-WEST',
    material: 'Grade 50 Structural Steel + Strand Cables',
    designLoad: '5,200 kN Axial Stay Capacity',
  },
  'substructure-piers': {
    id: 'substructure-piers',
    name: 'Riverbed Caisson Piers & Footings',
    zone_id: 'Z6-PIER-SOUTH',
    material: 'Reinforced Marine Concrete',
    designLoad: '180 T Foundation Bearing',
  },
  'scupper-drainage': {
    id: 'scupper-drainage',
    name: 'Deck Scupper Drainage Channel',
    zone_id: 'Z2-DRAINAGE',
    material: 'Galvanized Deck Runoff Trough',
    designLoad: '140 mm/hr Monsoon Flow',
  },
  'abutment-east': {
    id: 'abutment-east',
    name: 'East Abutment & Expansion Joint',
    zone_id: 'Z5-ABUTMENT-EAST',
    material: 'Modular Elastomeric Steel Joint',
    designLoad: '±55 mm Thermal Travel',
  },
};

interface ComponentInspectorPanelProps {
  componentId: string;
  sensors: SensorDefinition[];
  readings: TelemetryReading[];
  onSelectSensor: (sensorId: string) => void;
  onClose: () => void;
}

export const ComponentInspectorPanel: React.FC<ComponentInspectorPanelProps> = ({
  componentId,
  sensors,
  readings,
  onSelectSensor,
  onClose,
}) => {
  const meta = STRUCTURAL_COMPONENTS[componentId] || STRUCTURAL_COMPONENTS['deck-girder'];
  const linkedSensors = sensors.filter((s) => s.zone_id === meta.zone_id);
  const linkedReadings = linkedSensors.map((s) => ({
    def: s,
    reading: readings.find((r) => r.sensor_id === s.sensor_id),
  }));

  const avgHealth =
    linkedReadings.length > 0
      ? Math.round(
          linkedReadings.reduce((acc, item) => acc + (item.reading?.health_score ?? 96), 0) /
            linkedReadings.length
        )
      : 96;

  return (
    <div className="rounded-xl border border-slate-200 dark:border-slate-800 bg-white dark:bg-slate-900 p-4 space-y-3">
      <div className="flex items-start justify-between gap-3 border-b border-slate-100 dark:border-slate-800 pb-2.5">
        <div>
          <div className="flex items-center gap-1.5 text-[11px] font-mono text-sky-600 dark:text-sky-400">
            <Layers className="w-3.5 h-3.5" />
            <span>COMPONENT INSPECTOR · {meta.zone_id}</span>
          </div>
          <h4 className="text-sm font-display font-semibold text-slate-900 dark:text-slate-100 mt-0.5">
            {meta.name}
          </h4>
        </div>
        <button
          type="button"
          onClick={onClose}
          className="p-1 text-slate-400 hover:text-slate-700 dark:hover:text-slate-200 cursor-pointer"
          aria-label="Close component inspector"
        >
          <X className="w-4 h-4" />
        </button>
      </div>

      <div className="grid grid-cols-3 gap-2 text-xs">
        <div>
          <div className="text-slate-500 dark:text-slate-400">Component Health</div>
          <div
            className={`font-mono font-bold tabular-nums mt-0.5 ${
              avgHealth < 70
                ? 'text-rose-600 dark:text-rose-400'
                : avgHealth < 85
                ? 'text-amber-600 dark:text-amber-400'
                : 'text-emerald-600 dark:text-emerald-400'
            }`}
          >
            {avgHealth}/100
          </div>
        </div>
        <div>
          <div className="text-slate-500 dark:text-slate-400">Material</div>
          <div className="text-slate-800 dark:text-slate-200 font-medium truncate mt-0.5">{meta.material}</div>
        </div>
        <div>
          <div className="text-slate-500 dark:text-slate-400">Design Rating</div>
          <div className="font-mono text-slate-800 dark:text-slate-200 truncate mt-0.5">{meta.designLoad}</div>
        </div>
      </div>

      <div className="space-y-1.5 pt-1">
        <div className="text-[11px] font-medium text-slate-500 dark:text-slate-400 flex items-center gap-1">
          <MapPin className="w-3 h-3" />
          Linked Zone Telemetry Nodes ({linkedReadings.length})
        </div>
        {linkedReadings.map(({ def, reading }) => (
          <button
            key={def.sensor_id}
            type="button"
            onClick={() => onSelectSensor(def.sensor_id)}
            className="w-full flex items-center justify-between rounded-lg border border-slate-200 dark:border-slate-800 bg-slate-50 dark:bg-slate-950/60 px-3 py-2 text-xs hover:border-sky-500 transition-colors cursor-pointer"
          >
            <span className="flex items-center gap-2 font-medium text-slate-800 dark:text-slate-200">
              <Radio className="w-3.5 h-3.5 text-sky-600" />
              <span className="font-mono font-semibold">{getSensorAlias(def)}</span>
              <span className="font-mono text-sky-600 dark:text-sky-400">{def.sensor_id}</span>
              <span>{def.label}</span>
            </span>
            <span className="font-mono font-semibold tabular-nums text-slate-900 dark:text-slate-100">
              {reading ? `${reading.calibrated_value} ${def.unit}` : '—'}
            </span>
          </button>
        ))}
      </div>
    </div>
  );
};
