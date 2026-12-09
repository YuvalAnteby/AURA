#!/bin/sh
set -eu
cd "$(dirname "$0")/.."

if [ "$#" -ne 1 ] || ! printf '%s\n' "$1" | LC_ALL=C grep -Eq '^esp-[0-9a-f]{6}$' || [ "${#1}" -ne 10 ]; then
  echo 'Usage: add-node.sh esp-a1b2c3 (six lowercase hex digits)' >&2
  exit 2
fi

# Run beside the password file so Linux host permissions and ownership are preserved.
docker run --rm -it -v "$PWD/mosquitto:/mosquitto/config" \
  --entrypoint sh eclipse-mosquitto:2 -ec '
  cd /mosquitto/config
  umask 077
  mkdir .provision || { echo "Provisioning locked" >&2; exit 1; }
  trap "rm -rf .provision" EXIT
  test -s passwd && test -s acl || { echo "Complete first-time setup in deploy/README.md" >&2; exit 1; }
  if grep -q "^$1:" passwd || grep -qx "user $1" acl; then
    echo "Node $1 already exists" >&2
    exit 1
  fi
  cp -p passwd .provision/passwd
  cp -p acl .provision/acl
  mosquitto_passwd .provision/passwd "$1"
  printf "\nuser %s\ntopic readwrite aura/%s/#\n" "$1" "$1" >> .provision/acl
  chown mosquitto:mosquitto .provision/passwd .provision/acl
  cp -p acl .provision/previous
  mv .provision/acl acl
  mv .provision/passwd passwd || { mv .provision/previous acl; exit 1; }
' sh "$1"

echo "Provisioned $1. If reload fails, restart Mosquitto before connecting."
broker=$(docker compose ps -q --status running mosquitto)
if [ -n "$broker" ]; then
  docker compose kill -s SIGHUP mosquitto
fi
