# Running AURA on the Pi

Docker Compose runs two services: `mosquitto` (the MQTT broker, port 1883 on the LAN) and `backend` (port 3000 on localhost only, published to your tailnet with `tailscale serve`; the ESP never talks to it). The SQLite file lives in the `aura-data` volume.

## First-time setup

Install Docker Engine with the Compose plugin (Armbian / Debian: follow Docker's "Install Docker Engine on Debian" guide).

```bash
cd deploy
cp .env.example .env

# Fresh installation only. Keep the existing ACL and password file on upgrades.
cp -n mosquitto/acl.example mosquitto/acl
mqtt_passwd() { docker run --rm -it -v "$PWD/mosquitto:/mosquitto/config" eclipse-mosquitto:2 mosquitto_passwd "$@"; }
mqtt_passwd -c /mosquitto/config/passwd backend
# Set MQTT_PASSWORD in deploy/.env to the same backend password before starting Compose.

mqtt_passwd /mosquitto/config/passwd monitor

# Repeat for each board using its own node ID and unique password.
./scripts/add-node.sh esp-a1b2c3

docker compose up -d --build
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
