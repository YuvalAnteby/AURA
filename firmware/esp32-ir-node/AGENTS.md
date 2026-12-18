# ESP32-S3 IR node

PlatformIO firmware for one AURA node: Wi-Fi and MQTT presence, IR send and learn jobs, and a USB serial console. The messages are specified on the [ESP-protocol](https://github.com/YuvalAnteby/AURA/wiki/ESP-protocol) wiki page, and the design on [Architecture](https://github.com/YuvalAnteby/AURA/wiki/Architecture).

## Layout

- `src/net/` keeps Wi-Fi and MQTT connected in their own task on core 0. It also holds `acceptCommand()`, the one validate-and-reserve path shared by MQTT and serial.
- `src/job/` runs one send or learn job at a time, a step per `loop()` pass, so delays never block.
- `src/ir/` holds the transmitter, with the hardware PWM carrier in `HwCarrierSend`, and the receiver.
- `src/proto/` holds message parsing, validation and replies, plus serial line framing.
- `src/main.cpp` wires these together on core 1.
- `test/` holds the native unit tests. Run them with `pio test -e native`; build the board with `pio run -e esp32-s3-devkitc-1`.
- `include/config/secrets.h` holds the board credentials. Git ignores it; copy `secrets.example.h`.

## Rules

- Keep parsing, job and timing logic free of Arduino and IR includes, and cover it with native tests. Hardware wrappers stay thin.
- Keep `-DTEST` in `platformio.ini`. It makes `IRsend::mark()` virtual, and the hardware carrier depends on that. When bumping IRremoteESP8266, recheck `HwCarrierSend` and the protocol exclusions in `IrTransmitter::knownProtocol`.
- Never commit `secrets.h` or share built firmware, which contains the credentials.
- Record board results in the PR: the board ID, what was sent and what the appliance did. For a local broker, run only the `mosquitto` service from `deploy/` and watch as `monitor`. Logging in as `backend` disconnects the backend.
