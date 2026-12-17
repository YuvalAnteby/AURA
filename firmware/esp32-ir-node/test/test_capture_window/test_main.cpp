/**
 * Host tests for ir::startedAfterClear, which drops IR frames the receiver mismeasured
 * because it was cleared mid-frame. Run with `pio test -e native`.
 */

#include <unity.h>

#include <cstdint>

#include "ir/CaptureWindow.h"

using ir::CLEAR_MARGIN_MS;
using ir::startedAfterClear;

namespace {

constexpr uint32_t GAP_MS = 50;  // the receiver's end-of-frame silence

/**
 * Builds the time a frame is taken from the receiver.
 *
 * @param startMs when the frame started.
 * @param frameUs how long it lasted.
 * @return when it is taken: its end plus the end-of-frame silence.
 */
uint32_t takenAt(uint32_t startMs, uint32_t frameUs) {
    return startMs + frameUs / 1000 + GAP_MS;
}

}  // namespace

/** Unity hooks; the tests share no state. */
void setUp() {}
void tearDown() {}

/** A frame that starts well after the clear is complete. */
void test_frame_after_clear_is_complete() {
    TEST_ASSERT_TRUE(startedAfterClear(takenAt(2000, 67500), GAP_MS, 67500, 1000));
}

/**
 * The capture from the board: cleared during the remote's first frame, so the leading
 * pulse was measured as 13738 us instead of 9000 us and the frame began before the clear.
 */
void test_frame_cut_by_the_clear_is_partial() {
    uint32_t clearedMs = 10000;
    uint32_t frameUs = 13738 + 4490 + 32 * 1120 + 560;  // NEC with the stretched leader
    uint32_t endMs = clearedMs + 60;                      // ended 60 ms after the clear
    TEST_ASSERT_FALSE(startedAfterClear(endMs + GAP_MS, GAP_MS, frameUs, clearedMs));
}

/** A frame that seems to start right at the clear is treated as partial. */
void test_frame_starting_at_the_clear_is_partial() {
    TEST_ASSERT_FALSE(startedAfterClear(takenAt(1000, 67000), GAP_MS, 67000, 1000));
}

/** The margin: exactly CLEAR_MARGIN_MS after is still partial, one ms more is complete. */
void test_margin_boundary() {
    uint32_t cleared = 1000;
    TEST_ASSERT_FALSE(startedAfterClear(takenAt(cleared + CLEAR_MARGIN_MS, 67000), GAP_MS,
                                        67000, cleared));
    TEST_ASSERT_TRUE(startedAfterClear(takenAt(cleared + CLEAR_MARGIN_MS + 1, 67000), GAP_MS,
                                       67000, cleared));
}

/** A frame length that is not a whole number of ms rounds up, judging the frame earlier. */
void test_partial_milliseconds_round_toward_partial() {
    uint32_t cleared = 1000;
    // Started 6 ms after the clear by whole ms, but 67.4 ms rounds up to 68.
    TEST_ASSERT_FALSE(startedAfterClear(cleared + 6 + 67 + GAP_MS, GAP_MS, 67400, cleared));
}

/** The check survives millis() wrapping around between the clear and the frame. */
void test_clock_wraparound() {
    uint32_t cleared = UINT32_MAX - 20;
    TEST_ASSERT_TRUE(startedAfterClear(takenAt(cleared + 100, 67000), GAP_MS, 67000, cleared));
    TEST_ASSERT_FALSE(startedAfterClear(takenAt(cleared - 30, 67000), GAP_MS, 67000, cleared));
}

/** Runs every test case; Unity reports the results. */
int main() {
    UNITY_BEGIN();
    RUN_TEST(test_frame_after_clear_is_complete);
    RUN_TEST(test_frame_cut_by_the_clear_is_partial);
    RUN_TEST(test_frame_starting_at_the_clear_is_partial);
    RUN_TEST(test_margin_boundary);
    RUN_TEST(test_partial_milliseconds_round_toward_partial);
    RUN_TEST(test_clock_wraparound);
    return UNITY_END();
}
