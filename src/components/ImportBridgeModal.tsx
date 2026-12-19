import React, { useRef, useState } from 'react';
import { FileBox, Trash2, Upload, X } from 'lucide-react';
import { useTwinStore } from '../store/twinStore';

interface ImportBridgeModalProps {
  open: boolean;
  onClose: () => void;
}

export const ImportBridgeModal: React.FC<ImportBridgeModalProps> = ({ open, onClose }) => {
  const fileInputRef = useRef<HTMLInputElement | null>(null);
  const { customAsset, setCustomAsset } = useTwinStore();
  const [error, setError] = useState<string | null>(null);

  if (!open) return null;

  const handleFile = async (file: File | undefined) => {
    if (!file) return;
    setError(null);
    const ext = file.name.split('.').pop()?.toLowerCase();
    if (ext !== 'glb' && ext !== 'gltf' && ext !== 'obj') {
      setError('Unsupported format. Please select a .glb, .gltf, or .obj 3D bridge model file.');
      return;
    }
    if (file.size === 0) {
      setError('The selected 3D model file is empty (0 bytes).');
      return;
    }
    if (file.size > 50 * 1024 * 1024) {
      setError('Model exceeds the 50 MB browser memory safety limit. Please export a lighter mesh.');
      return;
    }

    try {
      const headerSlice = await file.slice(0, 2048).arrayBuffer();
      const bytes = new Uint8Array(headerSlice);
      if (ext === 'glb') {
        // Binary glTF magic header: ASCII "glTF" (0x67 0x6C 0x54 0x46)
        if (bytes.length < 12 || bytes[0] !== 0x67 || bytes[1] !== 0x6c || bytes[2] !== 0x54 || bytes[3] !== 0x46) {
          setError('Invalid binary .glb header. Please export a valid glTF 2.0 binary file.');
          return;
        }
      } else {
        const preview = new TextDecoder('utf-8', { fatal: false }).decode(bytes);
        if (preview.includes('\u0000')) {
          setError(`File "${file.name}" appears binary instead of a valid .${ext} text asset.`);
          return;
        }
        if (ext === 'gltf' && !preview.trimStart().startsWith('{')) {
          setError('Invalid .gltf JSON structure.');
          return;
        }
      }
    } catch {
      setError('Unable to read the selected file from browser storage.');
      return;
    }

    if (customAsset?.objectUrl) {
      URL.revokeObjectURL(customAsset.objectUrl);
    }
    const objectUrl = URL.createObjectURL(file);
    setCustomAsset({
      id: `custom-${Date.now()}`,
      name: file.name,
      format: ext,
      objectUrl,
      fileSizeBytes: file.size,
      uploadedAt: new Date().toISOString(),
    });
    onClose();
  };

  return (
    <div className="fixed inset-0 z-50 flex items-center justify-center bg-black/60 p-4">
      <div className="w-full max-w-lg rounded-xl border border-slate-200 dark:border-slate-800 bg-white dark:bg-slate-900 p-5 shadow-xl space-y-4">
        <div className="flex items-center justify-between border-b border-slate-100 dark:border-slate-800 pb-3">
          <div className="flex items-center gap-2">
            <FileBox className="w-5 h-5 text-sky-600" />
            <div>
              <h3 className="text-base font-display font-semibold text-slate-900 dark:text-slate-100">
                Import Custom 3D Bridge Model
              </h3>
              <p className="text-xs text-slate-500 dark:text-slate-400">
                Supports binary glTF (.glb), JSON glTF (.gltf), and Wavefront (.obj) meshes
              </p>
            </div>
          </div>
          <button
            type="button"
            onClick={onClose}
            className="p-1 rounded-md text-slate-500 hover:text-slate-900 dark:hover:text-slate-100 cursor-pointer"
          >
            <X className="w-4 h-4" />
          </button>
        </div>

        <div
          onDragOver={(e) => e.preventDefault()}
          onDrop={(e) => {
            e.preventDefault();
            handleFile(e.dataTransfer.files?.[0]);
          }}
          onClick={() => fileInputRef.current?.click()}
          className="rounded-xl border-2 border-dashed border-slate-300 dark:border-slate-700 hover:border-sky-500 dark:hover:border-sky-500 bg-slate-50 dark:bg-slate-950 p-8 text-center cursor-pointer transition-colors"
        >
          <Upload className="w-7 h-7 text-sky-600 mx-auto mb-2" />
          <div className="text-sm font-medium text-slate-900 dark:text-slate-100">
            Drop bridge geometry file here or click to browse
          </div>
          <div className="text-xs text-slate-500 dark:text-slate-400 mt-1">
            Automatically centered, scaled to the 28m span coordinate system, and overlaid with live sensors
          </div>
          <input
            ref={fileInputRef}
            type="file"
            accept=".glb,.gltf,.obj"
            className="hidden"
            onChange={(e) => handleFile(e.target.files?.[0])}
          />
        </div>

        {error && <p className="text-xs text-rose-600 dark:text-rose-400">{error}</p>}

        {customAsset && (
          <div className="flex items-center justify-between rounded-lg border border-slate-200 dark:border-slate-800 bg-slate-50 dark:bg-slate-950 px-3.5 py-2.5 text-xs">
            <div>
              <div className="font-semibold text-slate-900 dark:text-slate-100">{customAsset.name}</div>
              <div className="font-mono text-slate-500 dark:text-slate-400">
                {customAsset.format.toUpperCase()} · {(customAsset.fileSizeBytes / 1024).toFixed(1)} KB
              </div>
            </div>
            <button
              type="button"
              onClick={() => {
                URL.revokeObjectURL(customAsset.objectUrl);
                setCustomAsset(null);
              }}
              className="flex items-center gap-1 px-2.5 py-1.5 rounded-md border border-rose-300 dark:border-rose-900 text-rose-600 dark:text-rose-400 hover:bg-rose-50 dark:hover:bg-rose-950/40 cursor-pointer"
            >
              <Trash2 className="w-3.5 h-3.5" />
              Revert Procedural
            </button>
          </div>
        )}
      </div>
    </div>
  );
};
