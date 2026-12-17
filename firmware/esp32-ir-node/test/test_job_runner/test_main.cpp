/**
 * Host tests for job::JobRunner: step order, delay timing, failures, learning and the
 * one-job lifecycle, with a fake transmitter, receiver and clock. Run with `pio test -e native`.
 */

#include <unity.h>

#include <string>
#include <vector>

#include "job/JobRunner.h"

using namespace proto;

namespace {

uint32_t now = 0;              // the fake clock
uint32_t sendDuration = 0;     // how far each send advances the clock
bool sendSucceeds = true;
std::vector<uint64_t> sent;    // values of the code signals sent
std::vector<uint32_t> sentAt;  // clock reading when each send began
// What the fake receiver reports once the clock reaches heardAt.
job::Heard heard = job::Heard::Nothing;
uint32_t heardAt = 0;
int flushes = 0;               // how often the receiver was flushed
int listens = 0;               // how often the receiver was polled

/**
 * Fake transmit: records the signal and advances the clock like a real frame would.
 *
 * @param signal the signal.
 * @return sendSucceeds.
 */
bool fakeTransmit(const Signal& signal) {
    sent.push_back(signal.value);
    sentAt.push_back(now);
    now += sendDuration;
    return sendSucceeds;
}

/**
 * Fake listen: reports `heard` (a NEC code for Heard::Signal) from `heardAt` on.
 *
 * @param out the captured signal.
 * @return Heard::Nothing before heardAt, otherwise `heard`.
 */
job::Heard fakeListen(Signal& out) {
    ++listens;
    if (heard == job::Heard::Nothing || now < heardAt) return job::Heard::Nothing;
    if (heard == job::Heard::Signal) {
        out.protocol = "NEC";
        out.value = 0x8E700FF;
        out.bits = 32;
    }
    return heard;
}

/** Fake flush: counts calls. */
void fakeFlush() { ++flushes; }

/**
 * @param timeoutMs the learn timeout.
 * @return a learn command with id "b7".
 */
Command learnOf(uint32_t timeoutMs) {
    Command command;
    command.id = "b7";
    command.type = CommandType::Learn;
    command.timeoutMs = timeoutMs;
    return command;
}

/** @return the fake clock. */
uint32_t fakeClock() { return now; }

/**
 * @param value the code value, to tell steps apart.
 * @return an IR step sending a NEC code.
 */
Step ir(uint64_t value) {
    Step step;
    step.signal.protocol = "NEC";
    step.signal.value = value;
    step.signal.bits = 32;
    return step;
}

/**
 * @param ms the delay.
 * @return a delay step.
 */
Step pause(uint32_t ms) {
    Step step;
    step.isDelay = true;
    step.delayMs = ms;
    return step;
}

/**
 * @param steps the sequence.
 * @return a send command with id "a1".
 */
Command sendOf(std::vector<Step> steps) {
    Command command;
    command.id = "a1";
    command.steps = std::move(steps);
    return command;
}

/**
 * Polls until the runner replies, advancing the clock 1 ms per poll.
 *
 * @param runner the runner.
 * @param limit  the most polls to try.
 * @return the reply, or "" if none came within `limit` polls.
 */
std::string runToEnd(job::JobRunner& runner, int limit = 100000) {
    for (int i = 0; i < limit; ++i) {
        std::string reply = runner.poll();
        if (!reply.empty()) return reply;
        ++now;
    }
    return "";
}

}  // namespace

/** Resets the fakes before each test. */
void setUp() {
    now = 1000;
    sendDuration = 0;
    sendSucceeds = true;
    sent.clear();
    sentAt.clear();
    heard = job::Heard::Nothing;
    heardAt = 0;
    flushes = 0;
    listens = 0;
}

/** Unity hook; nothing to clean up. */
void tearDown() {}

/** A single IR step is sent once and the job ends with a correlated "done". */
void test_single_step_sends_once_and_replies_done() {
    job::JobRunner runner(fakeTransmit, fakeClock, fakeListen, fakeFlush);
    TEST_ASSERT_FALSE(runner.active());
    runner.start(sendOf({ir(0x8E700FF)}));
    TEST_ASSERT_TRUE(runner.active());
    TEST_ASSERT_EQUAL_STRING(R"({"id":"a1","result":"done"})", runner.poll().c_str());
    TEST_ASSERT_FALSE(runner.active());
    TEST_ASSERT_EQUAL(1, sent.size());
    TEST_ASSERT_TRUE(sent[0] == 0x8E700FF);
    TEST_ASSERT_EQUAL_STRING("", runner.poll().c_str());
    TEST_ASSERT_EQUAL(1, sent.size());
}

/** Steps run in order, and a delay is timed from the end of the previous send. */
void test_delay_is_timed_from_the_end_of_the_previous_send() {
    sendDuration = 70;
    job::JobRunner runner(fakeTransmit, fakeClock, fakeListen, fakeFlush);
    runner.start(sendOf({ir(1), pause(3000), ir(2)}));
    TEST_ASSERT_EQUAL_STRING(R"({"id":"a1","result":"done"})", runToEnd(runner).c_str());
    TEST_ASSERT_EQUAL(2, sent.size());
    TEST_ASSERT_TRUE(sent[0] == 1 && sent[1] == 2);
    TEST_ASSERT_EQUAL(3000, sentAt[1] - (sentAt[0] + sendDuration));
}

/** Nothing is sent while a delay is pending, and each poll returns at once. */
void test_poll_does_not_block_during_a_delay() {
    job::JobRunner runner(fakeTransmit, fakeClock, fakeListen, fakeFlush);
    runner.start(sendOf({pause(10000), ir(1)}));
    TEST_ASSERT_EQUAL_STRING("", runner.poll().c_str());
    now += 9999;
    TEST_ASSERT_EQUAL_STRING("", runner.poll().c_str());
    TEST_ASSERT_EQUAL(0, sent.size());
    TEST_ASSERT_TRUE(runner.active());
    now += 1;
    TEST_ASSERT_EQUAL_STRING(R"({"id":"a1","result":"done"})", runner.poll().c_str());
    TEST_ASSERT_EQUAL(1, sent.size());
}

/** A sequence ending in a delay replies only after the delay. */
void test_trailing_delay_finishes_after_it_elapses() {
    job::JobRunner runner(fakeTransmit, fakeClock, fakeListen, fakeFlush);
    runner.start(sendOf({ir(1), pause(500)}));
    uint32_t started = now;
    runToEnd(runner);
    TEST_ASSERT_EQUAL(500, now - started);
}

/** Delays still work when the millisecond clock wraps around. */
void test_delay_across_clock_wraparound() {
    now = UINT32_MAX - 100;
    job::JobRunner runner(fakeTransmit, fakeClock, fakeListen, fakeFlush);
    runner.start(sendOf({pause(1000), ir(7)}));
    uint32_t started = now;
    TEST_ASSERT_EQUAL_STRING(R"({"id":"a1","result":"done"})", runToEnd(runner).c_str());
    TEST_ASSERT_EQUAL(1000, sentAt[0] - started);
}

/** A failed send ends the job with a reason and skips the remaining steps. */
void test_failed_send_stops_the_sequence() {
    sendSucceeds = false;
    job::JobRunner runner(fakeTransmit, fakeClock, fakeListen, fakeFlush);
    runner.start(sendOf({ir(1), pause(10), ir(2)}));
    TEST_ASSERT_EQUAL_STRING(R"({"id":"a1","result":"failed","reason":"send_failed"})",
                             runner.poll().c_str());
    TEST_ASSERT_FALSE(runner.active());
    TEST_ASSERT_EQUAL(1, sent.size());
}

/** Learn flushes the receiver and replies with the first frame heard, unchanged. */
void test_learn_replies_with_the_first_frame() {
    heard = job::Heard::Signal;
    heardAt = now + 2500;
    job::JobRunner runner(fakeTransmit, fakeClock, fakeListen, fakeFlush);
    runner.start(learnOf(15000));
    TEST_ASSERT_EQUAL(1, flushes);
    TEST_ASSERT_EQUAL_STRING(
        R"({"id":"b7","result":"learned","signal":{"kind":"code","protocol":"NEC","value":"0x8E700FF","bits":32}})",
        runToEnd(runner).c_str());
    TEST_ASSERT_FALSE(runner.active());
    TEST_ASSERT_EQUAL(0, sent.size());
}

/** Polling the receiver never blocks: each poll listens once and returns. */
void test_learn_polls_without_blocking() {
    job::JobRunner runner(fakeTransmit, fakeClock, fakeListen, fakeFlush);
    runner.start(learnOf(1000));
    TEST_ASSERT_EQUAL_STRING("", runner.poll().c_str());
    TEST_ASSERT_EQUAL_STRING("", runner.poll().c_str());
    TEST_ASSERT_EQUAL(2, listens);
    TEST_ASSERT_TRUE(runner.active());
}

/** With no frame before timeout_ms, learn replies "timeout" exactly at the deadline. */
void test_learn_times_out() {
    job::JobRunner runner(fakeTransmit, fakeClock, fakeListen, fakeFlush);
    runner.start(learnOf(1000));
    uint32_t started = now;
    TEST_ASSERT_EQUAL_STRING(R"({"id":"b7","result":"timeout"})", runToEnd(runner).c_str());
    TEST_ASSERT_EQUAL(1000, now - started);
}

/** A capture too large for a reply fails the job safely instead of being sent. */
void test_learn_rejects_oversized_capture() {
    heard = job::Heard::TooLarge;
    job::JobRunner runner(fakeTransmit, fakeClock, fakeListen, fakeFlush);
    runner.start(learnOf(5000));
    TEST_ASSERT_EQUAL_STRING(R"({"id":"b7","result":"failed","reason":"capture_too_large"})",
                             runner.poll().c_str());
    TEST_ASSERT_FALSE(runner.active());
}

/** The learn timeout still works when the clock wraps around. */
void test_learn_timeout_across_clock_wraparound() {
    now = UINT32_MAX - 100;
    job::JobRunner runner(fakeTransmit, fakeClock, fakeListen, fakeFlush);
    runner.start(learnOf(1000));
    uint32_t started = now;
    TEST_ASSERT_EQUAL_STRING(R"({"id":"b7","result":"timeout"})", runToEnd(runner).c_str());
    TEST_ASSERT_EQUAL(1000, now - started);
}

/** After a learn times out, the next job runs normally (issue #19). */
void test_send_works_after_a_learn_timeout() {
    job::JobRunner runner(fakeTransmit, fakeClock, fakeListen, fakeFlush);
    runner.start(learnOf(500));
    runToEnd(runner);
    runner.start(sendOf({ir(1)}));
    TEST_ASSERT_EQUAL_STRING(R"({"id":"a1","result":"done"})", runner.poll().c_str());
    TEST_ASSERT_EQUAL(1, sent.size());
}

/** A send job never flushes or polls the receiver. */
void test_send_does_not_touch_the_receiver() {
    job::JobRunner runner(fakeTransmit, fakeClock, fakeListen, fakeFlush);
    runner.start(sendOf({ir(1), pause(10), ir(2)}));
    runToEnd(runner);
    TEST_ASSERT_EQUAL(0, flushes);
    TEST_ASSERT_EQUAL(0, listens);
}

/** After a job ends the runner takes the next one, with no delay left over. */
void test_runner_is_reusable_after_a_job() {
    job::JobRunner runner(fakeTransmit, fakeClock, fakeListen, fakeFlush);
    runner.start(sendOf({pause(5000), ir(1)}));
    runToEnd(runner);
    Command second = sendOf({ir(2)});
    second.id = "a2";
    runner.start(second);
    TEST_ASSERT_EQUAL_STRING(R"({"id":"a2","result":"done"})", runner.poll().c_str());
    TEST_ASSERT_EQUAL(2, sent.size());
}

/** Runs every test case; Unity reports the results. */
int main() {
    UNITY_BEGIN();
    RUN_TEST(test_single_step_sends_once_and_replies_done);
    RUN_TEST(test_delay_is_timed_from_the_end_of_the_previous_send);
    RUN_TEST(test_poll_does_not_block_during_a_delay);
    RUN_TEST(test_trailing_delay_finishes_after_it_elapses);
    RUN_TEST(test_delay_across_clock_wraparound);
    RUN_TEST(test_failed_send_stops_the_sequence);
    RUN_TEST(test_learn_replies_with_the_first_frame);
    RUN_TEST(test_learn_polls_without_blocking);
    RUN_TEST(test_learn_times_out);
    RUN_TEST(test_learn_rejects_oversized_capture);
    RUN_TEST(test_learn_timeout_across_clock_wraparound);
    RUN_TEST(test_send_works_after_a_learn_timeout);
    RUN_TEST(test_send_does_not_touch_the_receiver);
    RUN_TEST(test_runner_is_reusable_after_a_job);
    return UNITY_END();
}
