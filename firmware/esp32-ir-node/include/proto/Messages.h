#pragma once

// MQTT command/reply contract (issue #3). No Arduino or IR dependency, so it runs in
// `pio test -e native`.

#include <cstddef>
#include <cstdint>
#include <string>
#include <vector>

namespace proto {

constexpr size_t MAX_MESSAGE_BYTES = 8192;  // the MQTT buffer size
constexpr size_t MAX_ID_LENGTH = 64;
constexpr size_t MAX_STEPS = 32;
constexpr uint32_t MAX_DELAY_MS = 10000;
constexpr uint32_t MAX_LEARN_MS = 30000;
constexpr size_t MAX_RAW_TIMINGS = 1024;
constexpr size_t MAX_STATE_BYTES = 64;  // IRremoteESP8266's largest AC frame is 53
constexpr size_t MAX_PROTOCOL_LENGTH = 32;
constexpr uint16_t MIN_FREQ_KHZ = 30;
constexpr uint16_t MAX_FREQ_KHZ = 60;

enum class SignalKind { Code, State, Raw };

struct Signal {
    SignalKind kind = SignalKind::Code;
    std::string protocol;          // code, state
    uint64_t value = 0;            // code
    uint16_t bits = 0;             // code
    std::vector<uint8_t> state;    // state
    uint16_t freqKhz = 0;          // raw
    std::vector<uint16_t> timings; // raw
};

// A step is either a delay or an IR signal.
struct Step {
    bool isDelay = false;
    uint32_t delayMs = 0;
    Signal signal;
};

enum class CommandType { Send, Learn };

struct Command {
    std::string id;
    CommandType type = CommandType::Send;
    std::vector<Step> steps;  // send
    uint32_t timeoutMs = 0;   // learn
};

// Answers whether the IR library can send `protocol` as a code (state == false) or as
// a state frame (state == true). nullptr accepts any well-formed name.
using ProtocolCheck = bool (*)(const char* protocol, bool state);

// Validates the whole payload. Returns nullptr on success, otherwise the rejection
// reason. out.id is set whenever the payload carries a valid id, even on rejection.
const char* parseCommand(const char* json, size_t length, Command& out,
                         ProtocolCheck knownProtocol = nullptr);

// {"id":…,"result":…[,"reason":…]}; result is done, busy, invalid, failed or timeout.
// An empty id is omitted.
std::string resultReply(const std::string& id, const char* result, const char* reason = nullptr);

// {"id":…,"result":"learned","signal":{…}} in the same form `send` accepts.
std::string learnedReply(const std::string& id, const Signal& signal);

}  // namespace proto
