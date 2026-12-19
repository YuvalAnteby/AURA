# Running AURA

Docker Compose runs two services: `mosquitto` (the MQTT broker, port 1883 on the LAN) and `backend` (port 3000 on localhost only, published to your tailnet with `tailscale serve`; the ESP never talks to it). The SQLite file lives in the `aura-data` volume.

| Where | Backend image | Command |
|---|---|---|
| Pi (production) | pulled from `ghcr.io/yuvalanteby/aura-backend`, published by CI | `docker compose up -d` |
| Your Mac (development) | built from `../backend` | `docker compose -f compose.yaml -f compose.build.yaml up -d --build` |

Use a 64-bit Linux OS on the Orange Pi. The published image targets Linux ARM64.

## How the image gets published

[CI and release setup](https://github.com/YuvalAnteby/AURA/wiki/CICD) covers required checks and repository settings.
After a green backend push to `main`, the same run publishes the ARM64 image tested with Mosquitto.
Deployment stays manual. The Pi pulls a prebuilt image and keeps its database in a named volume.

| Image tag | Use |
|---|---|
| `X.Y.Z` | Pin a release on the Pi |
| `latest` | Most recently promoted release |
| `main` | Test an unreleased backend build |
| `sha-<full commit SHA>` | Select a specific build |

### Releases (release-please)

Release Please opens a version and changelog PR for the backend. Review it and let CI pass before merging.
The release creates a `backend-vX.Y.Z` Git tag and a GitHub release. CD promotes the verified image for that commit to `X.Y.Z` and `latest`.
Check that the package is accessible from the Pi. For a private package, log in to GHCR with read access before pulling.

## Pi: first-time setup

Needs Docker Engine with the Compose plugin (Armbian / Debian: Docker's "Install Docker Engine on Debian" guide) and Tailscale. Nothing is built on the Pi: it only needs this `deploy/` folder.

```bash
git clone https://github.com/YuvalAnteby/AURA.git && cd AURA/deploy
cp .env.example .env

# Fresh installation only. Keep the existing ACL and password file on upgrades.
cp -n mosquitto/acl.example mosquitto/acl
mqtt_passwd() { docker run --rm -it -v "$PWD/mosquitto:/mosquitto/config" eclipse-mosquitto:2 mosquitto_passwd "$@"; }
mqtt_passwd -c /mosquitto/config/passwd backend
# Set MQTT_PASSWORD in deploy/.env to the same backend password before starting Compose.

mqtt_passwd /mosquitto/config/passwd monitor

# Repeat for each board using its own node ID and unique password.
./scripts/add-node.sh esp-a1b2c3

docker compose pull && docker compose up -d
sudo tailscale serve --bg 3000   # HTTPS on the tailnet -> localhost:3000
```

## Add an ESP

From the repository root, run `./deploy/scripts/add-node.sh esp-a1b2c3` with the board's ID.
Use `esp-` followed by six lowercase hexadecimal digits. Enter a unique password twice at the prompt.
Set the same username and password in that board's local firmware configuration.

The script refuses duplicates, grants access only to the board's own topics and sends SIGHUP
if the Compose broker is running. A stopped broker reads the files on startup.
Keep `mosquitto/passwd` and `mosquitto/acl` together when backing up the installation.
Git tracks only the service rules in `acl.example`. Never add a global read/write pattern,
which would also grant the monitor permission to publish.

When upgrading from the earlier wildcard ACL, keep the password file. Initialize the local ACL
from the template, then add a separate block for each existing ESP before restarting Mosquitto.
For example, an existing account named `esp-a1b2c3` needs these two lines in `mosquitto/acl`.

```text
user esp-a1b2c3
topic readwrite aura/esp-a1b2c3/#
```

## Pi: update and roll back

```bash
docker compose pull && docker compose up -d   # the image AURA_TAG names (latest = newest release)
git pull && docker compose up -d              # after a change to compose.yaml or mosquitto/
docker compose restart mosquitto              # after a change to mosquitto/acl or mosquitto.conf
```

To pin or roll back, set `AURA_TAG=<version>` (e.g. `0.1.0`) in `.env` and run `docker compose pull && docker compose up -d`. Versions are on the GitHub releases page; every tag is on the package page. Before the first release there's no `latest` yet: use `AURA_TAG=main`.

## Optional web client

Download the `aura-frontend` artifact from a trusted, successful CI run matching the
backend version. Extract it into `deploy/web/` so `web/index.html` exists, or copy the
contents of a local [frontend build](../frontend/README.md) there. No frontend build
or npm install is needed on the Pi.

From `deploy/`, after configuring the existing backend and broker:

```bash
docker compose -f compose.yaml -f compose.frontend.yaml up -d
curl -f http://127.0.0.1:8080/api/health
sudo tailscale serve --bg --https=8443 8080
```

Visit `https://<pi-name>.<tailnet>.ts.net:8443/` from a phone or computer on the tailnet.
The separate HTTPS port preserves the existing API on 443. Caddy serves the SPA and
forwards `/api/*` to the backend with the prefix removed. Keep port 8080 on loopback:
the app has no public authentication. Do not enable Funnel or forward router ports.
Verify a room detail link can be refreshed directly. To upgrade or roll back, replace
the static files with a matching artifact and recreate the frontend container with
`docker compose -f compose.yaml -f compose.frontend.yaml up -d --force-recreate --no-deps frontend`.

## Pi: checks only the Pi can do

Verify these on the Pi after setup or a deployment change:

- [ ] Docker starts at boot, and after `sudo reboot` both containers come back (`docker compose ps`: backend `healthy`).
- [ ] An ESP (or `mosquitto_sub` from a laptop on the same Wi-Fi) reaches the Pi on port 1883: no host firewall in the way.
- [ ] `tailscale serve` reaches the backend from another device on the tailnet: `https://<pi-name>.<tailnet>.ts.net/health` returns `{"status":"ok",...}`.
- [ ] The backend turns `healthy` within the healthcheck's 20 s start period on the Pi's slower CPU.
- [ ] Enough free space on the SD card for the image (~530 MB) plus logs (capped at 3 × 10 MB per container): `df -h /`.

## Your Mac: run the stack

Same `.env` and `mosquitto/passwd` setup as above (they're gitignored), then:

```bash
docker compose -f compose.yaml -f compose.build.yaml up -d --build
```

To try the real ESP against it, put your Mac's LAN IP in the firmware's broker host: Docker Desktop publishes port 1883 on it.

## Day to day

```bash
docker compose ps                          # both should be running, backend "healthy"
docker compose logs -f backend
docker compose exec mosquitto mosquitto_sub -u monitor -P '<monitor password>' -v -t 'aura/#'   # watch traffic
```

## Access rules

- Anonymous clients are refused.
- `backend` can read and write all of `aura/#`; `monitor` can only read it.
- Every ESP has its own user named by its node ID and only reaches `aura/<its username>/#`. Access follows the authenticated username, not the client ID (which any client can choose).
- The broker forces each client ID to its username (`use_username_as_clientid`), so nobody can take over a node's session by reusing its client ID. The flip side: two connections with the same username replace each other. Use `monitor` for debugging, never `backend` while the app runs.
- No broker persistence: commands are never queued for an offline ESP (issue #3).
