# AURA

AURA controls infrared appliances through ESP32-S3 nodes. The NestJS backend runs on an Orange Pi Zero 3 with 1.5 GB RAM.

## Where to start

Check the current branch and PR base before searching. Stacked branches can contain services that have not reached `dev` or `main` yet.

- `backend/src/` contains the HTTP API, rooms and nodes, MQTT presence, and SQLite persistence and migrations. Look in `backend/test/` for unit and integration coverage.
- `firmware/esp32-ir-node/` contains the PlatformIO project for the IR node:
  - `src/net/` holds Wi-Fi, MQTT and the shared command accept path;
  - `src/job/` runs send and learn jobs;
  - `src/ir/` holds the transmitter (hardware carrier) and the receiver;
  - `src/proto/` holds message parsing and serial line framing;
  - `test/` holds native unit tests.
  
  Board credentials go in the gitignored `include/config/secrets.h`.
- `deploy/` contains production and local Compose configuration, Mosquitto access rules and operational scripts.
- `.github/workflows/` contains shared PR checks, per-service CI and backend publishing. Release Please configuration lives at the repository root.

The frontend and language layer are still in design. Update this map when a service is added or moved.

## Git flow

- Start feature and fix branches from `dev`. For dependent work, target the parent branch first and retarget to `dev` after it lands.
- Use Conventional Commit titles such as `feat(backend): list rooms` or `fix(firmware): debounce input`. Squash feature PRs into `dev` using the title.
- Promote `dev` to `main` by PR with a merge commit to preserve individual versioning inputs. Release Please manages backend version and changelog PRs against `main`. Firmware CI builds the ESP32-S3 image and runs the native unit tests (`pio test -e native`). Board behavior is manual QA.
- Both branches require a PR, resolved conversations and **CI passed**. Block force pushes and deletion. For `dev`, no approval or branch update is required. For `main`, require one approval and an up-to-date branch.
- Run the checks for affected services. Report any unverified hardware, container or integration behavior explicitly.

## Keep the wiki current

Review the [AURA wiki](https://github.com/YuvalAnteby/AURA/wiki) when changing documented behavior. Update the affected pages as part of the change and link them in the PR. Label work that has not landed yet. Wiki edits are published separately from code branches.

- Update [API](https://github.com/YuvalAnteby/AURA/wiki/API) for changes to endpoints, payloads, validation, errors or client setup. Coordinate changes to the approved contract with the frontend team.
- Update [CICD](https://github.com/YuvalAnteby/AURA/wiki/CICD) for changes to checks, Git flow, branch rules, releases, deployment or local verification.
- Update [ESP-protocol](https://github.com/YuvalAnteby/AURA/wiki/ESP-protocol) for changes to MQTT topics, commands, replies, limits, provisioning or the serial console. The backend and firmware must agree on it.
- Update [Architecture](https://github.com/YuvalAnteby/AURA/wiki/Architecture) for changes to component responsibilities, reliability rules or broker security.
- Keep these guides in the wiki. If wiki access is unavailable, report the pending update and provide the proposed text. Never publish credentials or device secrets.

## Firmware

- Keep parsing, job and timing logic free of Arduino and IR includes, and cover it with native tests. Hardware wrappers stay thin.
- Keep `-DTEST` in `platformio.ini`. It makes `IRsend::mark()` virtual, and the hardware carrier depends on that. When bumping IRremoteESP8266, recheck `HwCarrierSend` and the protocol exclusions in `IrTransmitter::knownProtocol`.
- Never commit `secrets.h` or share built firmware, which contains the credentials.
- Record board results in the PR: the board ID, what was sent and what the appliance did. For a local broker, run only the `mosquitto` service from `deploy/` and watch as `monitor`. Logging in as `backend` disconnects the backend.

## General Rules

- Always include a comment block for functions, classes, interfaces and types. Use JSDoc style for TypeScript and Doxygen style for C++, including parameter and return types. Include a description of the function's purpose, any side effects, and any exceptions that may be thrown.
