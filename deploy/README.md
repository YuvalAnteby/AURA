# Running AURA on the Pi

Docker Compose runs two services: `mosquitto` (the MQTT broker, port 1883 on the LAN) and `backend` (port 3000 on localhost only, published to your tailnet with `tailscale serve`; the ESP never talks to it). The SQLite file lives in the `aura-data` volume.

## First-time setup

Install Docker Engine with the Compose plugin (Armbian / Debian: follow Docker's "Install Docker Engine on Debian" guide).

```bash
cd deploy
cp .env.example .env

# One MQTT user per client (issue #3). Choose the passwords; they never go into git.
passwd() { docker run --rm -v "$PWD/mosquitto:/mosquitto/config" eclipse-mosquitto:2 mosquitto_passwd "$@"; }
passwd -c -b /mosquitto/config/passwd backend '<backend password>'
passwd -b /mosquitto/config/passwd monitor '<monitor password>'
# One user per ESP, named by its node ID (printed on the ESP's serial at boot):
passwd -b /mosquitto/config/passwd esp-a1b2c3 '<password for this node>'

docker compose up -d --build
sudo tailscale serve --bg 3000   # HTTPS on the tailnet -> localhost:3000
```

Put the `backend` password in `.env` as `MQTT_PASSWORD`. Each ESP's password goes into that board's `secrets.h`; its username is its node ID, which the firmware derives from the MAC. To add a node later, run the `passwd -b ...` line for it, then `docker compose restart mosquitto`.

## Day to day

```bash
docker compose ps                          # both should be running, backend "healthy"
docker compose logs -f backend
git pull && docker compose up -d --build   # update
docker compose exec mosquitto mosquitto_sub -u monitor -P '<monitor password>' -v -t 'aura/#'   # watch traffic
```

## Access rules

- Anonymous clients are refused.
- `backend` can read and write all of `aura/#`; `monitor` can only read it.
- Every ESP has its own user named by its node ID and only reaches `aura/<its username>/#`. Access follows the authenticated username, not the client ID (which any client can choose).
- The broker forces each client ID to its username (`use_username_as_clientid`), so nobody can take over a node's session by reusing its client ID. The flip side: two connections with the same username replace each other. Use `monitor` for debugging, never `backend` while the app runs.
- No broker persistence: commands are never queued for an offline ESP (issue #3).
