# Free single-service deployment (Render Free)

## What runs

One free Render Web Service runs the Node app and the auxiliary ONNX inference
service as a local child process:

```
Render container
  node server.ts  (port $PORT)
    └── python -m ml_engine.real_data_http --host 127.0.0.1 --port 8101
          └── ONNX models in ml_service/models/exported
```

The app proxy defaults to `http://127.0.0.1:8101` when `AUXILIARY_ML_URL` is not
set, so no second URL, token, or external service is needed. The child process is
started by `server.ts` when `ml_service/ml_engine/real_data_http.py` exists and
`INFRAGUARD_AUX_LOCAL` is not `0`.

## Render settings for the existing free service

Use the service settings (not the repository `render.yaml`, which still describes
the old starter+disk layout):

- Branch: `real-data-integration`
- Plan: **Free** (no disk)
- Build command:
  `npm install --include=dev && npm run build && pip install -r ml_service/requirements.txt`
- Start command: `node server.ts`
- Environment:
  - `FEATURE_FLAGS={"real_data_aux_models":true}`
  - `INFRAGUARD_AUX_LOCAL=1` (default; set to `0` to disable the child process)
  - `AUXILIARY_ML_URL` leave empty to use the local child process
- Root directory: empty (repository root)

The free service has no persistent disk. The repository includes
`data/infraguard.db` with the 414-row snapshot, so a fresh container starts from
that snapshot. Live rows appended after a deploy/spin-down are lost with the
ephemeral filesystem. If preserving every live row matters, the app must move to
an external database (for example a free Postgres instance) before this deploy.

## Why not a separate ML service

A second Render service would need its own free plan and a public URL/token. The
child-process design keeps one free service, one URL, and no cross-service
networking or secret sharing. It costs one extra local process and ~100 MB of
memory, which fits the free instance.

## Local verification performed

- `npm run lint` — clean
- `npm run test:platform` — 8/8 pass (proxy disabled by default, admin-gated,
  bounded input, upstream passthrough)
- `npm run build` — passes
- App start with the bundled `ml_service/` spawns the Python child:
  `[aux-ml] local inference service starting on 127.0.0.1:8101`
  `[aux-ml] Auxiliary ML API listening at http://127.0.0.1:8101; enabled=True`
- `GET /api/health` — 200, 414 rows
- `GET /api/admin/auxiliary-ml/status` without auth — 401 (route exists and is admin-gated)
- Earlier isolated full chain with an admin session: enabled flag, POST
  `/api/auxiliary-ml/network` returned a real Passive LoRaWAN prediction;
  invalid feature width returned 400; flag reset off afterward

## Not claimed live

The new branch is committed and pushed, but the existing Render service is still
on the old build until the settings above are saved and a manual deploy is run.
The old service remains the rollback target.