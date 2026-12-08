# Fast local development — edit → check, without rebuilding the Docker image

Rebuilding the full image (`deploy/install.sh` local build, or `docker build`
+ recreate) takes several minutes per change. It is only needed for releases.
Day-to-day, pick the fastest tier that covers your edit.

## Tier 1 — Frontend edits (CSS, React, translations, wording): Vite hot reload

The Docker stack keeps serving the hotel; the Vite dev server serves your
screens against it.

```bash
cd frontend
npm install                                   # once
PMS_MASTER_API_TARGET=http://localhost:8080 npm run dev   # localhost:5173
```

Every save reloads instantly. API calls proxy to the running Docker backend
(`localhost:8080`; `localhost:8000` if you run a bare bench instead; the
header `Host: pms-master.localhost` is set for you). No Docker build, no
restart. `http://localhost:5173/pms-master` vs `http://localhost:5173/` —
in dev Vite serves at root; the built app mounts at `/pms-master`.

## Tier 2 — Backend Python edits: mount the repo, restart the container

`deploy/compose.dev.yaml` bind-mounts your checkout over
`apps/pms_master` inside every app container. Code runs from your host
folder; changes apply without touching the image.

```bash
export PMS_MASTER_LOCAL_PATH=/path/to/pms-master   # repo checkout root
cd <frappe_docker checkout>

docker compose -p pms_master \
  -f compose.yaml -f overrides/compose.mariadb.yaml \
  -f overrides/compose.redis.yaml -f overrides/compose.noproxy.yaml \
  -f /path/to/pms-master/deploy/compose.dev.yaml \
  --env-file ../pms_master.env up -d backend queue-short queue-long scheduler websocket frontend
```

Then per edit:

| Change | What you do | Time |
|---|---|---|
| `pms_master/**/*.py` | `docker restart pms_master-backend-1` | ~10s |
| Also background work | `docker restart pms_master-queue-short-1 pms_master-queue-long-1 pms_master-scheduler-1` | ~10s |
| New / edited DocType JSON, patches, hooks, modules, fixtures | `docker exec pms_master-backend-1 bash -lc 'cd /home/frappe/frappe-bench && bench --site pms-master.localhost migrate'` | ~30s |
| `frontend/*` | nothing here — use Tier 1, or re-run `npm run build` to refresh `pms_master/public/frontend` for the Docker-served page | ~10s |
| Locale files, CSS, TSX | Tier 1 hot reload (or `npm run build` then refresh `/pms-master`, hard-refresh cache) | ~10s |

Optional: Docker Compose Watch (`docker compose ... watch`) can sync + restart
automatically on save. Manual restart above is simpler; nothing else is
misconfigured if you prefer it.

## Tier 3 — Release: rebuild the image (only when asked to deploy)

1. Recreate services WITHOUT this override (drop `-f deploy/compose.dev.yaml`
   and `PMS_MASTER_LOCAL_PATH`) so containers run the image's own copy.
2. Full site backup first: `bench --site <site> backup --with-files`.
3. `docker build -t pms-master:<tag> -f deploy/Containerfile.local ...` (or
   `deploy/install.sh` local build; pinned `frappe_docker` checkout).
4. `up -d`, then `bench migrate`, then verify `http://localhost:8080/pms-master`.

## Notes

- With Tier 2 mounts, restarting with this override shadows whatever is in
  the image; always remove it before a release rebuild, or your image test
  will silently run host code.
- `apps/pms_master/pms_master/public/frontend` in your checkout serves the
  production page on `/pms-master` when Vite isn't running; keep it
  committed per repo convention for releases, not for day-to-day edits.
- Ruff checks for changed Python files: `ruff check pms_master/...`.
- Frontend checks: `npm run build` (typecheck + build) must pass.
