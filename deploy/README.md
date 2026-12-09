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

# One MQTT user per client (issue #3). Choose the passwords; they never go into git.
passwd() { docker run --rm -v "$PWD/mosquitto:/mosquitto/config" eclipse-mosquitto:2 mosquitto_passwd "$@"; }
passwd -c -b /mosquitto/config/passwd backend '<backend password>'
passwd -b /mosquitto/config/passwd monitor '<monitor password>'
# One user per ESP, named by its node ID (printed on the ESP's serial at boot):
passwd -b /mosquitto/config/passwd esp-a1b2c3 '<password for this node>'

docker compose pull && docker compose up -d
sudo tailscale serve --bg 3000   # HTTPS on the tailnet -> localhost:3000
```

Put the `backend` password in `.env` as `MQTT_PASSWORD`. Each ESP's password goes into that board's `secrets.h`; its username is its node ID, which the firmware derives from the MAC. To add a node later, run the `passwd -b ...` line for it, then `docker compose restart mosquitto`.

## Pi: update and roll back

```bash
docker compose pull && docker compose up -d   # the image AURA_TAG names (latest = newest release)
git pull && docker compose up -d              # after a change to compose.yaml or mosquitto/
docker compose restart mosquitto              # after a change to mosquitto/acl or mosquitto.conf
```

To pin or roll back, set `AURA_TAG=<version>` (e.g. `0.1.0`) in `.env` and run `docker compose pull && docker compose up -d`. Versions are on the GitHub releases page; every tag is on the package page. Before the first release there's no `latest` yet: use `AURA_TAG=main`.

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
