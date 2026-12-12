#pragma once

/**
 * MQTT command/reply contract (issue #3): parses commands from `aura/<node>/cmd` and
 * builds the replies published on `aura/<node>/evt`.
 *
 * No Arduino or IR dependency, so it runs in `pio test -e native`.
 */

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

/** The three kinds of remote: a decoded code, an AC state frame, or raw timings. */
enum class SignalKind { Code, State, Raw };

/** One IR signal. Only the fields of its `kind` are meaningful. */
struct Signal {
    SignalKind kind = SignalKind::Code;
    std::string protocol;          // code, state
    uint64_t value = 0;            // code
    uint16_t bits = 0;             // code
    std::vector<uint8_t> state;    // state
    uint16_t freqKhz = 0;          // raw
    std::vector<uint16_t> timings; // raw, in microseconds
};

/** One step of a `send` sequence: either a delay or an IR signal. */
struct Step {
    bool isDelay = false;
    uint32_t delayMs = 0;
    Signal signal;
};

/** The command types a node accepts. */
enum class CommandType { Send, Learn };

/** A validated command. `steps` is set for send, `timeoutMs` for learn. */
struct Command {
    std::string id;
    CommandType type = CommandType::Send;
    std::vector<Step> steps;
    uint32_t timeoutMs = 0;
};

/**
 * Asks the IR library whether it can send a protocol.
 *
 * @param protocol IRremoteESP8266 protocol name, e.g. "NEC".
 * @param state    true for a state frame, false for a code.
 * @return whether the protocol can be sent in that form.
 */
using ProtocolCheck = bool (*)(const char* protocol, bool state);

/**
 * Parses and validates a whole command before anything runs.
 *
 * Rejects malformed JSON, trailing data after the object, strings with embedded NULs
 * and anything outside the limits above.
 *
 * @param json          the payload; it does not need to be NUL-terminated.
 * @param length        payload size in bytes.
 * @param out           the parsed command. `out.id` is set whenever the payload has a
 *                      valid id, even on rejection, so the reply can echo it.
 * @param knownProtocol checks protocol names against the IR library; nullptr accepts
 *                      any well-formed name.
 * @return nullptr on success, otherwise the rejection reason, such as "bad_delay".
 */
const char* parseCommand(const char* json, size_t length, Command& out,
                         ProtocolCheck knownProtocol = nullptr);

/**
 * Builds a result reply: `{"id":…,"result":…[,"reason":…]}`.
 *
 * @param id     the request id; an empty id is left out (the request had none).
 * @param result "done", "busy", "invalid", "failed" or "timeout".
 * @param reason why the command was rejected or failed; nullptr leaves it out.
 * @return the JSON reply.
 */
std::string resultReply(const std::string& id, const char* result, const char* reason = nullptr);

/**
 * Builds a learned reply: `{"id":…,"result":"learned","signal":{…}}`.
 *
 * The signal is written in exactly the form `send` accepts, so the backend can store
 * it and send it back unchanged.
 *
 * @param id     the learn request's id.
 * @param signal the captured signal.
 * @return the JSON reply.
 */
std::string learnedReply(const std::string& id, const Signal& signal);

}  // namespace proto
