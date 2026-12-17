#include "ir/IrTransmitter.h"

#include <IRutils.h>

/** Builds the sender; nothing touches the pin until begin(). */
IrTransmitter::IrTransmitter(gpio_num_t pin) : sender_(pin) {}

/** Must run once at boot, before the first send. */
bool IrTransmitter::begin() {
    // The carrier comes from the LEDC PWM, so there is no software timing to
    // calibrate any more (#56).
    return sender_.start();
}

/** Maps each signal kind to the matching IRsend call. */
bool IrTransmitter::send(const proto::Signal& signal) {
    switch (signal.kind) {
        case proto::SignalKind::Code:
            return sender_.send(strToDecodeType(signal.protocol.c_str()), signal.value,
                                signal.bits);
        case proto::SignalKind::State:
            return sender_.send(strToDecodeType(signal.protocol.c_str()),
                                signal.state.data(), signal.state.size());
        case proto::SignalKind::Raw:
            // freq_khz is at most 60, so the Hz value fits sendRaw's uint16_t.
            sender_.sendRaw(signal.timings.data(), signal.timings.size(),
                            signal.freqKhz * 1000);
            return true;
    }
    return false;
}

/**
 * Mirrors the cases of IRsend::send in IRremoteESP8266 2.9.0: every protocol with
 * hasACState() is sent as a state frame, every other one as a code, and GREE as
 * either. Recheck the exclusions when the pinned library version changes.
 */
bool IrTransmitter::knownProtocol(const char* protocol, bool state) {
    decode_type_t type = strToDecodeType(protocol);
    // strToDecodeType also takes numeric ids such as "3"; only names are part of the contract.
    if (type <= decode_type_t::UNUSED || strcasecmp(typeToString(type).c_str(), protocol)) {
        return false;
    }
    if (state) return hasACState(type);
    switch (type) {
        case decode_type_t::SANYO:        // receive only
        case decode_type_t::PRONTO:       // separate senders, not part of the contract
        case decode_type_t::RAW:
        case decode_type_t::GLOBALCACHE:
            return false;
        default:
            return !hasACState(type) || type == decode_type_t::GREE;
    }
}
