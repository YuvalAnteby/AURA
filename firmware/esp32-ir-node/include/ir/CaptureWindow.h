#pragma once

/**
 * Decides whether a captured IR frame began after the receiver was last cleared.
 * No Arduino or IR dependency, so it runs in `pio test -e native`.
 */

#include <cstdint>

namespace ir {

/**
 * Frames that seem to start within this long after a clear count as partial. It covers
 * the delay between a frame ending and the loop taking it, which makes the start look
 * later than it was. A real button press this close to a learn starting is unlikely.
 */
constexpr uint32_t CLEAR_MARGIN_MS = 5;

/**
 * A receiver cleared in the middle of a frame measures the frame's first pulse from a
 * stale timestamp and reports a damaged frame. This tells such a frame apart by
 * estimating when it started: it ended `gapMs` before `nowMs` (the receiver waits that
 * long to see the frame is over) and lasted `frameUs`.
 *
 * @param nowMs      the time the frame was taken from the receiver, in milliseconds.
 * @param gapMs      the receiver's end-of-frame silence, in milliseconds.
 * @param frameUs    the sum of the frame's mark and space durations, in microseconds.
 * @param clearedMs  when the receiver was last cleared, in milliseconds.
 * @return true if the frame started more than CLEAR_MARGIN_MS after `clearedMs`, so it
 *         is complete. All times may wrap around.
 */
inline bool startedAfterClear(uint32_t nowMs, uint32_t gapMs, uint32_t frameUs,
                              uint32_t clearedMs) {
    // Round the frame length up: an estimate that errs early only rejects more.
    uint32_t startMs = nowMs - gapMs - (frameUs + 999) / 1000;
    // Signed difference so the comparison survives the clock wrapping around.
    return static_cast<int32_t>(startMs - clearedMs) > static_cast<int32_t>(CLEAR_MARGIN_MS);
}

}  // namespace ir
