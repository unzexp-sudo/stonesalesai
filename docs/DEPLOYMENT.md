# Deployment and operations

## Prerequisites

- Node.js **22.5+** (built-in `node:sqlite`; the `npm start` script passes `--experimental-sqlite` so releases where it is still gated work unchanged).
- A writable data directory (default `./var`) on a persistent volume.
- A TLS-terminating reverse proxy or direct HTTPS termination for production.
- Optional: `unzip` (Office extraction), ClamAV (malware scanning), OCR tooling (not included; flagged as unavailable).

No `npm install` is required. Keep Node pinned; `node:sqlite` is experimental.

## First boot

```bash
cd "Stone Sales AI"
export NODE_ENV=production
export HOST=127.0.0.1
export PORT=4310
export APP_URL=https://sales.example.com
export DATA_DIR=/srv/stone/data
export ADMIN_EMAIL=owner@example.com
export ADMIN_PASSWORD='a-long-unique-initial-password'
node --disable-warning=ExperimentalWarning server.js
```

If `ADMIN_PASSWORD` is unset, a random one-time password is written to `$DATA_DIR/initial-admin.txt` with mode 0600. Sign in, change it, then delete the file.

Set `TRUST_PROXY=1` only when a trusted reverse proxy is in front; the current build does not rely on forwarded IPs for auth, but document your topology.

## Environment

| Variable | Meaning | Default |
|---|---|---|
| `NODE_ENV` | `production`/`development`/`test` | `production` |
| `HOST` / `PORT` | HTTP bind | `0.0.0.0` / platform `PORT` when hosted; otherwise `127.0.0.1` / `4310` |
| `APP_URL` | public base URL used in unsubscribe/quote links and secure-cookie decisions | `https://$RAILWAY_PUBLIC_DOMAIN` when served by Railway; otherwise loopback |
| `DATA_DIR` | SQLite, uploads, backups, logs, master key | `./var` |
| `ADMIN_EMAIL` / `ADMIN_PASSWORD` | first-boot admin only; the password must be **12+ characters** or startup aborts with a fatal error | generated |
| `STONE_MASTER_KEY` | 32-byte base64/hex encryption key; otherwise generated file | generated |
| `SESSION_HOURS` | session lifetime | `12` |
| `UPLOAD_MAX_MB` | per-file upload cap | `50` |
| `WORKER_ENABLED` | in-process worker | on except tests |
| `WORKER_INTERVAL_MS` | queue poll interval | `1500` |
| `STONE_TEST_ALLOW_PRIVATE_FETCH` | **test-only** localhost fetch allowance; never set in production | off |

## Railway (and other managed platforms)

Railway terminates TLS at its edge and forwards to the container, so the process must
listen on **all interfaces** and on the port Railway injects as `PORT`. Bare-metal
deployments behind nginx should keep `HOST=127.0.0.1`; platform deployments must not.

```bash
# In the Railway service variables
HOST=0.0.0.0                      # required: edge router cannot reach 127.0.0.1
DATA_DIR=/data                    # mount a volume here, see below
ADMIN_EMAIL=owner@example.com
ADMIN_PASSWORD='a-long-unique-initial-password'
APP_URL=https://<your-domain>     # optional; defaults to https://$RAILWAY_PUBLIC_DOMAIN
```

Notes:

- If `HOST` is unset the server now binds `0.0.0.0` automatically whenever `PORT` is
  provided by the platform, and `127.0.0.1` otherwise.
- `railway.json` sets the start command (`npm start`) and a `/healthz` health check, so a
  container that cannot serve traffic is reported as a failed deploy instead of a live
  service returning `502 Bad Gateway`.
- Attach a **persistent volume** at `DATA_DIR` (`/data`). Container storage is
  ephemeral: without a volume the SQLite database, uploads and master key are lost on
  every redeploy.
- The generated first-boot administrator password is written to
  `$DATA_DIR/initial-admin.txt`. Set `ADMIN_PASSWORD` instead if you cannot read the
  filesystem, then delete the file after the first login.
- The platform's public hostname is picked up from `RAILWAY_PUBLIC_DOMAIN`; with it the
  session cookie is issued `Secure`, which is correct behind the edge's HTTPS.

### Gateway/502 quick checklist

1. `railway logs` — confirm the process reached `Stone Intelligence AI listening`.
2. The log line must read `http://0.0.0.0:<port>`, not `127.0.0.1`.
3. The listening port must equal Railway's injected `PORT` and the domain's target port.
4. `GET /healthz` should return `200` on the public domain once the above are correct.

## Reverse proxy

Example nginx location:

```nginx
location / {
  proxy_pass http://127.0.0.1:4310;
  proxy_set_header Host $host;
  proxy_set_header X-Forwarded-Proto $scheme;
  proxy_set_header X-Forwarded-For $proxy_add_x_forwarded_for;
  client_max_body_size 60m;
  proxy_read_timeout 120s;
}
```

Use TLS, HSTS at the proxy, and restrict the admin UI by VPN/IP allowlist where possible. Set `APP_URL` to the HTTPS URL so cookies become `Secure`.

## Service supervision (systemd example)

```ini
[Unit]
Description=Stone Intelligence AI
After=network.target

[Service]
Type=simple
User=stone
WorkingDirectory=/srv/stone/app
Environment=NODE_ENV=production
Environment=HOST=127.0.0.1
Environment=PORT=4310
Environment=APP_URL=https://sales.example.com
Environment=DATA_DIR=/srv/stone/data
ExecStart=/usr/bin/node --disable-warning=ExperimentalWarning server.js
Restart=on-failure
RestartSec=5
NoNewPrivileges=true
PrivateTmp=true
ProtectSystem=strict
ReadWritePaths=/srv/stone/data
UMask=0077

[Install]
WantedBy=multi-user.target
```

For a single macOS host, a `launchd` plist with the same environment/working directory is equivalent. Run exactly one worker process per database.

## Backups

Online SQLite backup:

```bash
npm run backup
# or: node scripts/backup.js
```

- Writes `DATA_DIR/backups/stone-<UTC>.sqlite` mode 0600.
- Records size/SHA-256 in `backup_runs`, retains the latest 14.
- Verify: `POST /api/backups/verify` or inspect with `scripts/integrity.js`.
- Restore (with the server stopped):

```bash
node scripts/restore.js /srv/stone/data/backups/stone-....sqlite --confirm
```

A safety copy of the current database is created before replacement. Test restoration on a copy, not the live database.

## Upgrades

1. Stop the service.
2. Back up.
3. Replace application files, preserving `DATA_DIR`.
4. Start the service; migrations apply automatically in a transaction.
5. Run `node scripts/integrity.js` and the test suite in staging.
6. Confirm integration statuses; credential-dependent services may need re-tests.

## Health and monitoring

- `GET /healthz` — process liveness/version only.
- `/api/system/status` — counts, DB size, migrations (authenticated).
- `/api/jobs` — queue/dead jobs; retry controls.
- `/api/alerts` — integration/job/agent alerts.
- Logs: `$DATA_DIR/logs/app.log` JSON lines.

## Test-only mode

Tests use temporary data directories, a local company website, and a local fake SMTP server. `STONE_TEST_ALLOW_PRIVATE_FETCH=1` is enforced only when `NODE_ENV=test`; never set it in production. Test fixtures are synthetic and are not seeded into production.
