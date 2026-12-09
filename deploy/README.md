# Running AURA

Docker Compose runs two services: `mosquitto` (the MQTT broker, port 1883 on the LAN) and `backend` (port 3000 on localhost only, published to your tailnet with `tailscale serve`; the ESP never talks to it). The SQLite file lives in the `aura-data` volume.

| Where | Backend image | Command |
|---|---|---|
| Pi (production) | pulled from `ghcr.io/yuvalanteby/aura-backend`, published by CI | `docker compose up -d` |
| Your Mac (development) | built from `../backend` | `docker compose -f compose.yaml -f compose.build.yaml up -d --build` |

Both are `linux/arm64`, so what runs on an Apple Silicon Mac runs on the Pi.

## How the image gets published

Two workflows, with a hard split between checking and shipping:

- **`.github/workflows/ci.yml` (CI)** runs every check, on every PR into `dev`/`main` and every push to `main`. Each job only runs when its own files change (a skipped job counts as passed):

  | Job | Runs when | Does |
  |---|---|---|
  | Scan for secrets | always | gitleaks over the whole git history |
  | Check backend | `backend/` changed | format, lint, typecheck, tests, migration check, build |
  | Build and scan backend image | `backend/` changed | arm64 image build; Trivy fails on HIGH/CRITICAL CVEs that have a fix, or any secret in the image |
  | Compile firmware | `firmware/esp32-ir-node/` changed | PlatformIO compile |

  A change to `ci.yml` itself runs every job.

- **`.github/workflows/cd.yml` (CD)** runs only after CI passed on a push to `main`. It checks nothing and builds nothing: it pushes the image CI already built and scanned, and on a release adds the version tags to that same image. What ships is exactly what was scanned.

| Tag | Published when | Use it for |
|---|---|---|
| `X.Y.Z` (e.g. `0.1.0`) | a release (below) | **the Pi**: pin it in `.env` |
| `latest` | a release: always the newest one | the Pi, if you want every release automatically |
| `main` | every merge to `main` that touches `backend/` | trying unreleased work |
| `sha-<7-char commit>` | both of the above | pinning an exact build |

The image contains no passwords: those live only in `.env` and `mosquitto/passwd` on the machine that runs it.

### Releases (release-please)

After each merge to `main`, release-please keeps one **release PR** open. It bumps `backend/package.json` from the conventional commits since the last release (`fix:` → patch, `feat:` → minor; below 1.0 a breaking change is a minor too) and updates `backend/CHANGELOG.md`. Merging it tags `backend-vX.Y.Z`, creates the GitHub release, and CD tags the image CI verified for that commit as `X.Y.Z` and `latest` (no rebuild). `/health` and Swagger report the running version.

Commit messages are the input, so keep the `type(scope): summary` format. Only `feat`, `fix` and breaking changes (`feat!:` or a `BREAKING CHANGE:` footer) bump the version; `ci`, `test`, `docs` and `chore` don't.

One-time repo setting, or release-please can't open its PR: GitHub → Settings → Actions → General → Workflow permissions → tick **Allow GitHub Actions to create and approve pull requests**. PRs opened by the workflow's token don't trigger CI, so the release PR shows no checks. That's safe: merging it is a push to `main`, CI runs on it, and CD only tags a release image that passed.

After the first publish, make the package public once (GitHub → your profile → Packages → `aura-backend` → Package settings → Change visibility), so the Pi can pull without logging in. The repo is public and the image holds no secrets, so that exposes nothing new.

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

Everything in the code is covered by CI and by running the stack on a Mac. These depend on the Pi itself, so check them once after setting it up:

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
