#include "proto/Messages.h"

#include <ArduinoJson.h>
#include <cctype>
#include <cstring>

namespace proto {
namespace {

int hexDigit(char c) {
    if (c >= '0' && c <= '9') return c - '0';
    if (c >= 'a' && c <= 'f') return c - 'a' + 10;
    if (c >= 'A' && c <= 'F') return c - 'A' + 10;
    return -1;
}

// "0x" followed by hex digits only; returns the digits or nullptr.
const char* hexDigits(JsonVariantConst v) {
    if (!v.is<const char*>()) return nullptr;
    const char* s = v.as<const char*>();
    if (s[0] != '0' || (s[1] != 'x' && s[1] != 'X') || !s[2]) {
        return nullptr;
    }
    for (const char* p = s + 2; *p; ++p) {
        if (hexDigit(*p) < 0) return nullptr;
    }
    return s + 2;
}

bool parseValue(JsonVariantConst v, uint64_t& out) {
    const char* d = hexDigits(v);
    if (!d || strlen(d) > 16) return false;
    out = 0;
    for (; *d; ++d) out = (out << 4) | hexDigit(*d);
    return true;
}

// Two digits per byte, so leading zero bytes are kept.
bool parseState(JsonVariantConst v, std::vector<uint8_t>& out) {
    const char* d = hexDigits(v);
    size_t n = d ? strlen(d) : 0;
    if (!d || n % 2 || n / 2 > MAX_STATE_BYTES) return false;
    out.clear();
    for (; *d; d += 2) out.push_back(hexDigit(d[0]) << 4 | hexDigit(d[1]));
    return true;
}

bool validProtocolName(const char* s) {
    size_t n = strlen(s);
    if (n == 0 || n > MAX_PROTOCOL_LENGTH) return false;
    for (; *s; ++s) {
        if (!isalnum(static_cast<unsigned char>(*s)) && *s != '_') return false;
    }
    return true;
}

template <typename T>
bool readUint(JsonVariantConst v, T min, T max, T& out) {
    if (!v.is<T>()) return false;
    out = v.as<T>();
    return out >= min && out <= max;
}

const char* parseSignal(JsonVariantConst ir, Signal& s, ProtocolCheck knownProtocol) {
    if (!ir.is<JsonObjectConst>()) return "bad_signal";
    const char* kind = ir["kind"] | "";
    if (!strcmp(kind, "raw")) {
        s.kind = SignalKind::Raw;
        if (!readUint<uint16_t>(ir["freq_khz"], MIN_FREQ_KHZ, MAX_FREQ_KHZ, s.freqKhz)) {
            return "bad_freq";
        }
        JsonArrayConst timings = ir["timings"];
        if (timings.isNull() || timings.size() == 0 || timings.size() > MAX_RAW_TIMINGS) {
            return "bad_timings";
        }
        s.timings.clear();
        for (JsonVariantConst t : timings) {
            uint16_t us;
            if (!readUint<uint16_t>(t, 1, UINT16_MAX, us)) return "bad_timings";
            s.timings.push_back(us);
        }
        return nullptr;
    }

    bool state = !strcmp(kind, "state");
    if (!state && strcmp(kind, "code")) return "bad_signal";
    s.kind = state ? SignalKind::State : SignalKind::Code;
    const char* protocol = ir["protocol"] | "";
    if (!validProtocolName(protocol) || (knownProtocol && !knownProtocol(protocol, state))) {
        return "unknown_protocol";
    }
    s.protocol = protocol;
    if (state) return parseState(ir["state"], s.state) ? nullptr : "bad_hex";
    if (!parseValue(ir["value"], s.value)) return "bad_hex";
    return readUint<uint16_t>(ir["bits"], 1, 64, s.bits) ? nullptr : "bad_bits";
}

std::string hex(const uint8_t* bytes, size_t n) {
    static const char digits[] = "0123456789ABCDEF";
    std::string out = "0x";
    for (size_t i = 0; i < n; ++i) {
        out += digits[bytes[i] >> 4];
        out += digits[bytes[i] & 0xF];
    }
    return out;
}

std::string hex(uint64_t v) {
    static const char digits[] = "0123456789ABCDEF";
    std::string d;
    do {
        d.insert(d.begin(), digits[v & 0xF]);
        v >>= 4;
    } while (v);
    return "0x" + d;
}

std::string serialize(const JsonDocument& doc) {
    std::string out;
    serializeJson(doc, out);
    return out;
}

}  // namespace

const char* parseCommand(const char* json, size_t length, Command& out,
                         ProtocolCheck knownProtocol) {
    out = Command();
    if (length > MAX_MESSAGE_BYTES) return "too_large";
    JsonDocument doc;
    if (deserializeJson(doc, json, length) || !doc.is<JsonObjectConst>()) {
        return "malformed_json";
    }

    const char* id = doc["id"] | "";
    if (!*id || strlen(id) > MAX_ID_LENGTH) return "bad_id";
    out.id = id;

    const char* type = doc["type"] | "";
    if (!strcmp(type, "learn")) {
        out.type = CommandType::Learn;
        return readUint<uint32_t>(doc["timeout_ms"], 1, MAX_LEARN_MS, out.timeoutMs)
                   ? nullptr
                   : "bad_timeout";
    }
    if (strcmp(type, "send")) return "unknown_type";

    out.type = CommandType::Send;
    JsonArrayConst steps = doc["steps"];
    if (steps.isNull() || steps.size() == 0) return "no_steps";
    if (steps.size() > MAX_STEPS) return "too_many_steps";
    for (JsonVariantConst s : steps) {
        Step step;
        bool hasDelay = !s["delay_ms"].isNull(), hasIr = !s["ir"].isNull();
        if (hasDelay == hasIr) return "bad_step";
        if (hasDelay) {
            step.isDelay = true;
            if (!readUint<uint32_t>(s["delay_ms"], 0, MAX_DELAY_MS, step.delayMs)) {
                return "bad_delay";
            }
        } else if (const char* reason = parseSignal(s["ir"], step.signal, knownProtocol)) {
            return reason;
        }
        out.steps.push_back(std::move(step));
    }
    return nullptr;
}

std::string resultReply(const std::string& id, const char* result, const char* reason) {
    JsonDocument doc;
    if (!id.empty()) doc["id"] = id;
    doc["result"] = result;
    if (reason) doc["reason"] = reason;
    return serialize(doc);
}

std::string learnedReply(const std::string& id, const Signal& s) {
    JsonDocument doc;
    doc["id"] = id;
    doc["result"] = "learned";
    JsonObject sig = doc["signal"].to<JsonObject>();
    switch (s.kind) {
        case SignalKind::Code:
            sig["kind"] = "code";
            sig["protocol"] = s.protocol;
            sig["value"] = hex(s.value);
            sig["bits"] = s.bits;
            break;
        case SignalKind::State:
            sig["kind"] = "state";
            sig["protocol"] = s.protocol;
            sig["state"] = hex(s.state.data(), s.state.size());
            break;
        case SignalKind::Raw: {
            sig["kind"] = "raw";
            sig["freq_khz"] = s.freqKhz;
            JsonArray timings = sig["timings"].to<JsonArray>();
            for (uint16_t t : s.timings) timings.add(t);
            break;
        }
    }
    return serialize(doc);
}

}  // namespace proto
