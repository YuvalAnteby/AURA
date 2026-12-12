#include <unity.h>

#include <cstring>
#include <string>

#include "proto/Messages.h"

using namespace proto;

namespace {

bool fakeProtocols(const char* name, bool state) {
    return state ? !strcmp(name, "GREE") : (!strcmp(name, "NEC") || !strcmp(name, "SONY"));
}

const char* parse(const std::string& json, Command& c) {
    return parseCommand(json.data(), json.size(), c, fakeProtocols);
}

const char* parse(const std::string& json) {
    Command c;
    return parse(json, c);
}

std::string sendOf(const std::string& step) {
    return R"({"id":"a1","type":"send","steps":[)" + step + "]}";
}

std::string irOf(const std::string& signal) { return sendOf(R"({"ir":)" + signal + "}"); }

std::string repeat(const std::string& item, size_t n) {
    std::string out;
    for (size_t i = 0; i < n; ++i) out += (i ? "," : "") + item;
    return out;
}

const char* NEC_MUTE = R"({"kind":"code","protocol":"NEC","value":"0x8E700FF","bits":32})";

#define ASSERT_REJECTS(reason, json) TEST_ASSERT_EQUAL_STRING(reason, parse(json))

}  // namespace

void setUp() {}
void tearDown() {}

void test_valid_send_sequence() {
    Command c;
    TEST_ASSERT_NULL(parse(R"({"id":"a1","type":"send","steps":[
        {"ir":{"kind":"code","protocol":"NEC","value":"0x8E700FF","bits":32}},
        {"delay_ms":3000},
        {"ir":{"kind":"state","protocol":"GREE","state":"0x0950204000204050"}},
        {"ir":{"kind":"raw","freq_khz":38,"timings":[9000,4500,560,560]}}]})", c));
    TEST_ASSERT_EQUAL_STRING("a1", c.id.c_str());
    TEST_ASSERT_TRUE(c.type == CommandType::Send);
    TEST_ASSERT_EQUAL(4, c.steps.size());

    const Signal& code = c.steps[0].signal;
    TEST_ASSERT_FALSE(c.steps[0].isDelay);
    TEST_ASSERT_TRUE(code.kind == SignalKind::Code);
    TEST_ASSERT_EQUAL_STRING("NEC", code.protocol.c_str());
    TEST_ASSERT_TRUE(code.value == 0x8E700FFULL);
    TEST_ASSERT_EQUAL(32, code.bits);

    TEST_ASSERT_TRUE(c.steps[1].isDelay);
    TEST_ASSERT_EQUAL(3000, c.steps[1].delayMs);

    const Signal& state = c.steps[2].signal;
    TEST_ASSERT_TRUE(state.kind == SignalKind::State);
    const uint8_t gree[] = {0x09, 0x50, 0x20, 0x40, 0x00, 0x20, 0x40, 0x50};
    TEST_ASSERT_EQUAL(8, state.state.size());
    TEST_ASSERT_EQUAL_UINT8_ARRAY(gree, state.state.data(), 8);

    const Signal& raw = c.steps[3].signal;
    TEST_ASSERT_TRUE(raw.kind == SignalKind::Raw);
    TEST_ASSERT_EQUAL(38, raw.freqKhz);
    const uint16_t timings[] = {9000, 4500, 560, 560};
    TEST_ASSERT_EQUAL(4, raw.timings.size());
    TEST_ASSERT_EQUAL_UINT16_ARRAY(timings, raw.timings.data(), 4);
}

void test_valid_learn() {
    Command c;
    TEST_ASSERT_NULL(parse(R"({"id":"b7","type":"learn","timeout_ms":15000})", c));
    TEST_ASSERT_EQUAL_STRING("b7", c.id.c_str());
    TEST_ASSERT_TRUE(c.type == CommandType::Learn);
    TEST_ASSERT_EQUAL(15000, c.timeoutMs);
}

void test_any_protocol_name_without_check() {
    std::string json = irOf(R"({"kind":"code","protocol":"SAMSUNG","value":"0x1","bits":32})");
    Command c;
    TEST_ASSERT_NULL(parseCommand(json.data(), json.size(), c));
}

void test_limits_accept_the_boundary() {
    TEST_ASSERT_NULL(parse(sendOf(repeat(R"({"delay_ms":0})", MAX_STEPS))));
    TEST_ASSERT_NULL(parse(sendOf(R"({"delay_ms":10000})")));
    TEST_ASSERT_NULL(parse(R"({"id":"b","type":"learn","timeout_ms":30000})"));
    TEST_ASSERT_NULL(parse(R"({"id":"b","type":"learn","timeout_ms":1})"));
    TEST_ASSERT_NULL(parse(irOf(R"({"kind":"raw","freq_khz":30,"timings":[)" +
                                repeat("65535", MAX_RAW_TIMINGS) + "]}")));
    TEST_ASSERT_NULL(parse(irOf(R"({"kind":"raw","freq_khz":60,"timings":[1]})")));
    TEST_ASSERT_NULL(parse(irOf(R"({"kind":"code","protocol":"NEC","value":"0x1","bits":64})")));
    TEST_ASSERT_NULL(parse(irOf(R"({"kind":"state","protocol":"GREE","state":"0x)" +
                                std::string(2 * MAX_STATE_BYTES, '0') + "\"}")));
}

void test_limits_reject_one_past() {
    ASSERT_REJECTS("too_many_steps", sendOf(repeat(R"({"delay_ms":0})", MAX_STEPS + 1)));
    ASSERT_REJECTS("bad_delay", sendOf(R"({"delay_ms":10001})"));
    ASSERT_REJECTS("bad_timeout", R"({"id":"b","type":"learn","timeout_ms":30001})");
    ASSERT_REJECTS("bad_timings", irOf(R"({"kind":"raw","freq_khz":38,"timings":[)" +
                                       repeat("500", MAX_RAW_TIMINGS + 1) + "]}"));
    ASSERT_REJECTS("bad_freq", irOf(R"({"kind":"raw","freq_khz":29,"timings":[1]})"));
    ASSERT_REJECTS("bad_freq", irOf(R"({"kind":"raw","freq_khz":61,"timings":[1]})"));
    ASSERT_REJECTS("bad_bits", irOf(R"({"kind":"code","protocol":"NEC","value":"0x1","bits":65})"));
    ASSERT_REJECTS("bad_hex", irOf(R"({"kind":"state","protocol":"GREE","state":"0x)" +
                                   std::string(2 * MAX_STATE_BYTES + 2, '0') + "\"}"));
}

void test_rejects_oversized_message() {
    std::string json = R"({"id":"a1","type":"learn","timeout_ms":1000,"pad":")";
    json += std::string(MAX_MESSAGE_BYTES - json.size() - 1, 'x') + "\"}";
    ASSERT_REJECTS("too_large", json);
    json.erase(json.size() - 3, 1);
    TEST_ASSERT_EQUAL(MAX_MESSAGE_BYTES, json.size());
    TEST_ASSERT_NULL(parse(json));
}

void test_rejects_malformed_json() {
    ASSERT_REJECTS("malformed_json", "");
    ASSERT_REJECTS("malformed_json", "not json");
    ASSERT_REJECTS("malformed_json", R"({"id":"a1","type":"send")");
    ASSERT_REJECTS("malformed_json", R"(["send"])");
    ASSERT_REJECTS("malformed_json", "42");
}

void test_rejects_trailing_data() {
    ASSERT_REJECTS("malformed_json", R"({"id":"a1","type":"learn","timeout_ms":1000}garbage)");
    ASSERT_REJECTS("malformed_json", R"({"id":"a1","type":"learn","timeout_ms":1000}{"id":"a2"})");
    ASSERT_REJECTS("malformed_json", R"({"id":"a1","type":"learn","timeout_ms":1000} x)");
    TEST_ASSERT_NULL(parse(std::string(R"({"id":"a1","type":"learn","timeout_ms":1000})") + " \r\n\t"));
    // Only `length` bytes count: what follows in memory is not part of the message.
    const char* buffer = R"({"id":"a1","type":"learn","timeout_ms":1000}garbage)";
    Command c;
    TEST_ASSERT_NULL(parseCommand(buffer, strchr(buffer, 'g') - buffer, c));
}

// "\u0000" decodes to a NUL that would silently truncate the string.
void test_rejects_embedded_nul_in_strings() {
    ASSERT_REJECTS("bad_id", R"({"id":"a\u0000b","type":"learn","timeout_ms":1000})");
    ASSERT_REJECTS("unknown_type", R"({"id":"a1","type":"learn\u0000x","timeout_ms":1000})");
    ASSERT_REJECTS("bad_signal", irOf(R"({"kind":"raw\u0000","freq_khz":38,"timings":[1]})"));
    ASSERT_REJECTS("unknown_protocol",
                   irOf(R"({"kind":"code","protocol":"NEC\u0000X","value":"0x1","bits":32})"));
    ASSERT_REJECTS("bad_hex",
                   irOf(R"({"kind":"code","protocol":"NEC","value":"0x1\u00002","bits":32})"));
}

void test_rejects_bad_id() {
    ASSERT_REJECTS("bad_id", R"({"type":"learn","timeout_ms":1000})");
    ASSERT_REJECTS("bad_id", R"({"id":"","type":"learn","timeout_ms":1000})");
    ASSERT_REJECTS("bad_id", R"({"id":7,"type":"learn","timeout_ms":1000})");
    ASSERT_REJECTS("bad_id", R"({"id":")" + std::string(MAX_ID_LENGTH + 1, 'a') +
                                 R"(","type":"learn","timeout_ms":1000})");
    TEST_ASSERT_NULL(parse(R"({"id":")" + std::string(MAX_ID_LENGTH, 'a') +
                           R"(","type":"learn","timeout_ms":1000})"));
}

void test_rejects_unknown_type() {
    ASSERT_REJECTS("unknown_type", R"({"id":"a1"})");
    ASSERT_REJECTS("unknown_type", R"({"id":"a1","type":"cancel"})");
    ASSERT_REJECTS("unknown_type", R"({"id":"a1","type":1})");
}

void test_rejects_bad_timeout() {
    ASSERT_REJECTS("bad_timeout", R"({"id":"b","type":"learn"})");
    ASSERT_REJECTS("bad_timeout", R"({"id":"b","type":"learn","timeout_ms":0})");
    ASSERT_REJECTS("bad_timeout", R"({"id":"b","type":"learn","timeout_ms":-5})");
    ASSERT_REJECTS("bad_timeout", R"({"id":"b","type":"learn","timeout_ms":1.5})");
    ASSERT_REJECTS("bad_timeout", R"({"id":"b","type":"learn","timeout_ms":"1000"})");
}

void test_rejects_bad_steps() {
    ASSERT_REJECTS("no_steps", R"({"id":"a1","type":"send"})");
    ASSERT_REJECTS("no_steps", R"({"id":"a1","type":"send","steps":[]})");
    ASSERT_REJECTS("no_steps", R"({"id":"a1","type":"send","steps":{}})");
    ASSERT_REJECTS("bad_step", sendOf("{}"));
    ASSERT_REJECTS("bad_step", sendOf("3"));
    ASSERT_REJECTS("bad_step", sendOf(std::string(R"({"delay_ms":5,"ir":)") + NEC_MUTE + "}"));
    ASSERT_REJECTS("bad_delay", sendOf(R"({"delay_ms":-1})"));
    ASSERT_REJECTS("bad_delay", sendOf(R"({"delay_ms":2.5})"));
    ASSERT_REJECTS("bad_delay", sendOf(R"({"delay_ms":"100"})"));
}

void test_rejects_bad_signal() {
    ASSERT_REJECTS("bad_signal", sendOf(R"({"ir":"NEC"})"));
    ASSERT_REJECTS("bad_signal", irOf(R"({"protocol":"NEC","value":"0x1","bits":32})"));
    ASSERT_REJECTS("bad_signal", irOf(R"({"kind":"pronto"})"));
}

void test_rejects_unknown_protocol() {
    ASSERT_REJECTS("unknown_protocol", irOf(R"({"kind":"code","value":"0x1","bits":32})"));
    ASSERT_REJECTS("unknown_protocol", irOf(R"({"kind":"code","protocol":"","value":"0x1","bits":32})"));
    ASSERT_REJECTS("unknown_protocol", irOf(R"({"kind":"code","protocol":"NE C","value":"0x1","bits":32})"));
    ASSERT_REJECTS("unknown_protocol", irOf(R"({"kind":"code","protocol":"RC5","value":"0x1","bits":32})"));
    // A state protocol sent as a code, and the other way round.
    ASSERT_REJECTS("unknown_protocol", irOf(R"({"kind":"code","protocol":"GREE","value":"0x1","bits":32})"));
    ASSERT_REJECTS("unknown_protocol", irOf(R"({"kind":"state","protocol":"NEC","state":"0x00"})"));
}

void test_rejects_bad_hex() {
    ASSERT_REJECTS("bad_hex", irOf(R"({"kind":"code","protocol":"NEC","bits":32})"));
    ASSERT_REJECTS("bad_hex", irOf(R"({"kind":"code","protocol":"NEC","value":"8E700FF","bits":32})"));
    ASSERT_REJECTS("bad_hex", irOf(R"({"kind":"code","protocol":"NEC","value":"0x","bits":32})"));
    ASSERT_REJECTS("bad_hex", irOf(R"({"kind":"code","protocol":"NEC","value":"0x8G","bits":32})"));
    ASSERT_REJECTS("bad_hex", irOf(R"({"kind":"code","protocol":"NEC","value":149356799,"bits":32})"));
    ASSERT_REJECTS("bad_hex", irOf(R"({"kind":"code","protocol":"NEC","value":"0x10000000000000000","bits":64})"));
    ASSERT_REJECTS("bad_hex", irOf(R"({"kind":"state","protocol":"GREE","state":"0x095"})"));
    ASSERT_REJECTS("bad_hex", irOf(R"({"kind":"state","protocol":"GREE"})"));
}

void test_rejects_bad_bits() {
    ASSERT_REJECTS("bad_bits", irOf(R"({"kind":"code","protocol":"NEC","value":"0x1"})"));
    ASSERT_REJECTS("bad_bits", irOf(R"({"kind":"code","protocol":"NEC","value":"0x1","bits":0})"));
    ASSERT_REJECTS("bad_bits", irOf(R"({"kind":"code","protocol":"NEC","value":"0x1","bits":"32"})"));
}

void test_rejects_bad_raw() {
    ASSERT_REJECTS("bad_freq", irOf(R"({"kind":"raw","timings":[1]})"));
    ASSERT_REJECTS("bad_freq", irOf(R"({"kind":"raw","freq_khz":38.5,"timings":[1]})"));
    ASSERT_REJECTS("bad_timings", irOf(R"({"kind":"raw","freq_khz":38})"));
    ASSERT_REJECTS("bad_timings", irOf(R"({"kind":"raw","freq_khz":38,"timings":[]})"));
    ASSERT_REJECTS("bad_timings", irOf(R"({"kind":"raw","freq_khz":38,"timings":[0]})"));
    ASSERT_REJECTS("bad_timings", irOf(R"({"kind":"raw","freq_khz":38,"timings":[65536]})"));
    ASSERT_REJECTS("bad_timings", irOf(R"({"kind":"raw","freq_khz":38,"timings":[-1]})"));
    ASSERT_REJECTS("bad_timings", irOf(R"({"kind":"raw","freq_khz":38,"timings":["9000"]})"));
}

void test_rejection_keeps_the_id_and_stops_at_the_first_bad_step() {
    Command c;
    TEST_ASSERT_EQUAL_STRING("bad_delay",
                             parse(sendOf(std::string(R"({"ir":)") + NEC_MUTE +
                                          R"(},{"delay_ms":99999})"),
                                   c));
    TEST_ASSERT_EQUAL_STRING("a1", c.id.c_str());
}

void test_keeps_64_bit_values_and_leading_zero_bytes() {
    Command c;
    TEST_ASSERT_NULL(parse(irOf(R"({"kind":"code","protocol":"SONY","value":"0xffffffffffffffff","bits":64})"), c));
    TEST_ASSERT_TRUE(c.steps[0].signal.value == UINT64_MAX);
    TEST_ASSERT_NULL(parse(irOf(R"({"kind":"state","protocol":"GREE","state":"0x0000FF"})"), c));
    const uint8_t expected[] = {0x00, 0x00, 0xFF};
    TEST_ASSERT_EQUAL(3, c.steps[0].signal.state.size());
    TEST_ASSERT_EQUAL_UINT8_ARRAY(expected, c.steps[0].signal.state.data(), 3);
}

void test_result_replies() {
    TEST_ASSERT_EQUAL_STRING(R"({"id":"a1","result":"done"})", resultReply("a1", "done").c_str());
    TEST_ASSERT_EQUAL_STRING(R"({"id":"a1","result":"busy"})", resultReply("a1", "busy").c_str());
    TEST_ASSERT_EQUAL_STRING(R"({"id":"a1","result":"invalid","reason":"bad_delay"})",
                             resultReply("a1", "invalid", "bad_delay").c_str());
    TEST_ASSERT_EQUAL_STRING(R"({"id":"a1","result":"failed","reason":"send_failed"})",
                             resultReply("a1", "failed", "send_failed").c_str());
    TEST_ASSERT_EQUAL_STRING(R"({"id":"b7","result":"timeout"})", resultReply("b7", "timeout").c_str());
    TEST_ASSERT_EQUAL_STRING(R"({"result":"invalid","reason":"malformed_json"})",
                             resultReply("", "invalid", "malformed_json").c_str());
}

void test_id_is_escaped_in_replies() {
    Command c;
    TEST_ASSERT_NULL(parse(R"({"id":"q\"1","type":"learn","timeout_ms":5})", c));
    TEST_ASSERT_EQUAL_STRING(R"({"id":"q\"1","result":"done"})", resultReply(c.id, "done").c_str());
}

// What learn returns is exactly what send accepts: parse a signal, reply with it as
// learned, and the reply carries the same JSON, which parses to the same signal again.
void assertRoundTrip(const std::string& signal) {
    Command first, second;
    TEST_ASSERT_NULL(parse(irOf(signal), first));
    std::string reply = learnedReply("b7", first.steps[0].signal);
    TEST_ASSERT_EQUAL_STRING((R"({"id":"b7","result":"learned","signal":)" + signal + "}").c_str(),
                             reply.c_str());
    TEST_ASSERT_NULL(parse(irOf(signal), second));
    const Signal &a = first.steps[0].signal, &b = second.steps[0].signal;
    TEST_ASSERT_TRUE(a.kind == b.kind && a.protocol == b.protocol && a.value == b.value &&
                     a.bits == b.bits && a.state == b.state && a.freqKhz == b.freqKhz &&
                     a.timings == b.timings);
}

void test_round_trips() {
    assertRoundTrip(NEC_MUTE);
    assertRoundTrip(R"({"kind":"code","protocol":"SONY","value":"0xFFFFFFFFFFFFFFFF","bits":64})");
    assertRoundTrip(R"({"kind":"code","protocol":"NEC","value":"0x0","bits":32})");
    assertRoundTrip(R"({"kind":"state","protocol":"GREE","state":"0x0950204000204050"})");
    assertRoundTrip(R"({"kind":"state","protocol":"GREE","state":"0x0000FF"})");
    assertRoundTrip(R"({"kind":"raw","freq_khz":38,"timings":[9000,4500,560,560,65535,1]})");
}

void test_largest_learned_raw_fits_the_message_limit() {
    Signal s;
    s.kind = SignalKind::Raw;
    s.freqKhz = 38;
    s.timings.assign(MAX_RAW_TIMINGS, 65535);
    std::string reply = learnedReply(std::string(MAX_ID_LENGTH, 'a'), s);
    TEST_ASSERT_TRUE(reply.size() <= MAX_MESSAGE_BYTES);
}

int main() {
    UNITY_BEGIN();
    RUN_TEST(test_valid_send_sequence);
    RUN_TEST(test_valid_learn);
    RUN_TEST(test_any_protocol_name_without_check);
    RUN_TEST(test_limits_accept_the_boundary);
    RUN_TEST(test_limits_reject_one_past);
    RUN_TEST(test_rejects_oversized_message);
    RUN_TEST(test_rejects_malformed_json);
    RUN_TEST(test_rejects_trailing_data);
    RUN_TEST(test_rejects_embedded_nul_in_strings);
    RUN_TEST(test_rejects_bad_id);
    RUN_TEST(test_rejects_unknown_type);
    RUN_TEST(test_rejects_bad_timeout);
    RUN_TEST(test_rejects_bad_steps);
    RUN_TEST(test_rejects_bad_signal);
    RUN_TEST(test_rejects_unknown_protocol);
    RUN_TEST(test_rejects_bad_hex);
    RUN_TEST(test_rejects_bad_bits);
    RUN_TEST(test_rejects_bad_raw);
    RUN_TEST(test_rejection_keeps_the_id_and_stops_at_the_first_bad_step);
    RUN_TEST(test_keeps_64_bit_values_and_leading_zero_bytes);
    RUN_TEST(test_result_replies);
    RUN_TEST(test_id_is_escaped_in_replies);
    RUN_TEST(test_round_trips);
    RUN_TEST(test_largest_learned_raw_fits_the_message_limit);
    return UNITY_END();
}
