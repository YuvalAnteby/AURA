/**
 * Host tests for job::JobRunner: step order, delay timing, failures and the one-job
 * lifecycle, with a fake transmitter and clock. Run with `pio test -e native`.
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
}

/** Unity hook; nothing to clean up. */
void tearDown() {}

/** A single IR step is sent once and the job ends with a correlated "done". */
void test_single_step_sends_once_and_replies_done() {
    job::JobRunner runner(fakeTransmit, fakeClock);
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
    job::JobRunner runner(fakeTransmit, fakeClock);
    runner.start(sendOf({ir(1), pause(3000), ir(2)}));
    TEST_ASSERT_EQUAL_STRING(R"({"id":"a1","result":"done"})", runToEnd(runner).c_str());
    TEST_ASSERT_EQUAL(2, sent.size());
    TEST_ASSERT_TRUE(sent[0] == 1 && sent[1] == 2);
    TEST_ASSERT_EQUAL(3000, sentAt[1] - (sentAt[0] + sendDuration));
}

/** Nothing is sent while a delay is pending, and each poll returns at once. */
void test_poll_does_not_block_during_a_delay() {
    job::JobRunner runner(fakeTransmit, fakeClock);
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
    job::JobRunner runner(fakeTransmit, fakeClock);
    runner.start(sendOf({ir(1), pause(500)}));
    uint32_t started = now;
    runToEnd(runner);
    TEST_ASSERT_EQUAL(500, now - started);
}

/** Delays still work when the millisecond clock wraps around. */
void test_delay_across_clock_wraparound() {
    now = UINT32_MAX - 100;
    job::JobRunner runner(fakeTransmit, fakeClock);
    runner.start(sendOf({pause(1000), ir(7)}));
    uint32_t started = now;
    TEST_ASSERT_EQUAL_STRING(R"({"id":"a1","result":"done"})", runToEnd(runner).c_str());
    TEST_ASSERT_EQUAL(1000, sentAt[0] - started);
}

/** A failed send ends the job with a reason and skips the remaining steps. */
void test_failed_send_stops_the_sequence() {
    sendSucceeds = false;
    job::JobRunner runner(fakeTransmit, fakeClock);
    runner.start(sendOf({ir(1), pause(10), ir(2)}));
    TEST_ASSERT_EQUAL_STRING(R"({"id":"a1","result":"failed","reason":"send_failed"})",
                             runner.poll().c_str());
    TEST_ASSERT_FALSE(runner.active());
    TEST_ASSERT_EQUAL(1, sent.size());
}

/** Learn is not available yet: it fails without sending anything. */
void test_learn_fails_until_capture_exists() {
    job::JobRunner runner(fakeTransmit, fakeClock);
    Command learn;
    learn.id = "b7";
    learn.type = CommandType::Learn;
    learn.timeoutMs = 1000;
    runner.start(learn);
    TEST_ASSERT_EQUAL_STRING(R"({"id":"b7","result":"failed","reason":"learn_unsupported"})",
                             runner.poll().c_str());
    TEST_ASSERT_EQUAL(0, sent.size());
}

/** After a job ends the runner takes the next one, with no delay left over. */
void test_runner_is_reusable_after_a_job() {
    job::JobRunner runner(fakeTransmit, fakeClock);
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
    RUN_TEST(test_learn_fails_until_capture_exists);
    RUN_TEST(test_runner_is_reusable_after_a_job);
    return UNITY_END();
}
