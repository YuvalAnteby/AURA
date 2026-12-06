# Running AURA on the Pi

Docker Compose runs two services: `mosquitto` (the MQTT broker, port 1883 on the LAN) and `backend` (port 3000 on localhost only, published to your tailnet with `tailscale serve`; the ESP never talks to it). The SQLite file lives in the `aura-data` volume.

## First-time setup

Install Docker Engine with the Compose plugin (Armbian / Debian: follow Docker's "Install Docker Engine on Debian" guide).

```bash
cd deploy
cp .env.example .env

# One MQTT user per client (issue #3). Choose the passwords; they never go into git.
docker run --rm -v "$PWD/mosquitto:/mosquitto/config" eclipse-mosquitto:2 \
  mosquitto_passwd -c -b /mosquitto/config/passwd backend '<backend password>'
docker run --rm -v "$PWD/mosquitto:/mosquitto/config" eclipse-mosquitto:2 \
  mosquitto_passwd -b /mosquitto/config/passwd esp '<esp password>'

docker compose up -d --build
sudo tailscale serve --bg 3000   # HTTPS on the tailnet -> localhost:3000
```

The `esp` password goes into the firmware's `secrets.h`.

## Day to day

```bash
docker compose ps                          # both should be running, backend "healthy"
docker compose logs -f backend
git pull && docker compose up -d --build   # update
docker compose exec mosquitto mosquitto_sub -u backend -P '<backend password>' -v -t 'aura/#'
```

## Access rules

- Anonymous clients are refused.
- `backend` can read and write all of `aura/#`.
- Every other user (the ESP) only reaches `aura/<its MQTT client ID>/#`. The ESP's client ID is its node ID, so a node can't touch another node's topics.
- No broker persistence: commands are never queued for an offline ESP (issue #3).
