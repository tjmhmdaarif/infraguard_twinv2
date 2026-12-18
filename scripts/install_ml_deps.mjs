#!/usr/bin/env node
// Creates a lightweight Python venv (.venv) containing ONLY what the window
// inference service needs (numpy, onnxruntime, pandas) -- no torch/lightgbm/
// onnxmltools/pyarrow/sklearn. Tolerant: if Python/venv/pip is unavailable it
// logs a clear warning and exits 0 so the Node service still deploys (ML falls
// back to heuristic; the web service stays up). Also tries the system interpreter.
import { spawnSync } from 'node:child_process';
import { existsSync } from 'node:fs';
import path from 'node:path';

const ROOT = process.cwd();
const VENV = path.join(ROOT, '.venv');
const LIGHT_DEPS = ['numpy', 'onnxruntime', 'pandas'];
const isWin = process.platform === 'win32';
const log = (...a) => console.log('[ml-deps]', ...a);

function run(cmd, args) {
  const r = spawnSync(cmd, args, { encoding: 'utf8' });
  return { ok: r.status === 0, out: `${r.stdout || ''}${r.stderr || ''}` };
}

const pyCandidates = isWin ? ['python', 'py', 'python3'] : ['python3', 'python'];
let py = null;
for (const c of pyCandidates) if (run(c, ['--version']).ok) { py = c; break; }
if (!py) {
  log('WARNING: no Python interpreter found; skipping ML venv (ML falls back, service stays up)');
  process.exit(0);
}

const venvBin = path.join(VENV, isWin ? 'Scripts' : 'bin');
if (!existsSync(path.join(venvBin, isWin ? 'python.exe' : 'python'))) {
  log('creating venv .venv ...');
  const r = run(py, ['-m', 'venv', '.venv']);
  if (!r.ok) { log('WARNING: venv creation failed:', r.out.trim().slice(0, 300)); process.exit(0); }
}

const pip = path.join(venvBin, isWin ? 'pip.exe' : 'pip');
log('installing light ML deps into venv (numpy, onnxruntime, pandas) ...');
const r = run(pip, ['install', '--quiet', '--disable-pip-version-check', ...LIGHT_DEPS]);
if (!r.ok) { log('WARNING: venv pip install failed:', r.out.trim().slice(0, 500)); process.exit(0); }
log('OK: venv ready at .venv with ' + LIGHT_DEPS.join(', '));

const sys = run(py, ['-m', 'pip', 'install', '--quiet', '--disable-pip-version-check', ...LIGHT_DEPS]);
log(sys.ok ? 'OK: system interpreter also has light ML deps' : 'note: system interpreter install skipped/unavailable (venv is used)');
process.exit(0);
