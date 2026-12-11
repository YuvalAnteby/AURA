#!/usr/bin/env bash
# Use disposable credentials, a dedicated project and a fresh SQLite volume.
set -euo pipefail
version=$(jq -er .version backend/package.json)
work=$(mktemp -d)
cp deploy/compose*.yaml "$work/"
mkdir "$work/mosquitto"
cp deploy/mosquitto/mosquitto.conf "$work/mosquitto/"
# Before PR #10 is integrated, the parent branch still tracks the ACL directly.
acl=deploy/mosquitto/acl.example
if [[ ! -f "$acl" ]]; then acl=deploy/mosquitto/acl; fi
cp "$acl" "$work/mosquitto/acl"
cd "$work"
export COMPOSE_PROJECT_NAME="aura-ci-$$"
password=$(openssl rand -hex 24)
printf 'MQTT_PASSWORD=%s\n' "$password" > .env
cat > ci.yaml <<'YAML'
services:
  backend:
    image: aura-backend:ci
    pull_policy: never
YAML
compose() { docker compose -f compose.yaml -f ci.yaml "$@"; }
cleanup() {
  compose down --volumes || true
  rm -rf "$work" || echo "Could not remove temporary broker files"
}
trap cleanup EXIT
docker compose -f compose.yaml config --quiet
docker compose -f compose.yaml -f compose.build.yaml config --quiet
docker run --rm --entrypoint sh -v "$work/mosquitto:/mosquitto/config" eclipse-mosquitto:2 -ec '
  cd /mosquitto/config
  mosquitto_passwd -c -b passwd backend "$1"
  chown mosquitto:mosquitto passwd
  chmod 600 passwd
' sh "$password"
compose up -d --no-build
for attempt in {1..30}; do
  if curl -fsS --max-time 2 http://127.0.0.1:3000/health |
    jq -e --arg version "$version" '.status == "ok" and .mqtt == "connected" and .version == $version'; then
    exit 0
  fi
  sleep 2
done
compose logs --tail 50
exit 1
