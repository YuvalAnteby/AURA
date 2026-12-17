#pragma once

/**
 * Runs one validated command at a time, a step per poll, so the caller's loop keeps
 * running during delays. No Arduino or IR dependency, so it runs in `pio test -e native`.
 */

#include <cstdint>
#include <string>

#include "proto/Messages.h"

namespace job {

/**
 * Emits one IR signal.
 *
 * @param signal a signal that passed proto::parseCommand.
 * @return false if the IR library could not send it.
 */
using Transmit = bool (*)(const proto::Signal& signal);

/**
 * @return the current time in milliseconds; it may wrap around.
 */
using Clock = uint32_t (*)();

/** What the receiver has captured since the last Listen call. */
enum class Heard {
    Nothing,   // no complete frame yet (repeat frames do not count)
    Signal,    // a complete frame, written to `out`
    TooLarge,  // a frame that does not fit a reply; it was discarded
};

/**
 * Takes the next complete frame from the receiver, if any. Never blocks.
 *
 * @param out the captured signal, in the form `send` accepts; set only for Heard::Signal.
 * @return what was captured.
 */
using Listen = Heard (*)(proto::Signal& out);

/** Discards anything the receiver captured before a learn job started. */
using Flush = void (*)();

/** Executes the steps of one command in order and builds its result reply. */
class JobRunner {
public:
    /**
     * @param transmit sends IR signals.
     * @param clock    measures delays and learn timeouts.
     * @param listen   polls the receiver during a learn job.
     * @param flush    clears the receiver when a learn job starts.
     */
    JobRunner(Transmit transmit, Clock clock, Listen listen, Flush flush);

    /** @return whether a job is running. */
    bool active() const { return active_; }

    /**
     * Starts a job. The caller ensures no job is active (see active()). Side effect: a
     * learn job flushes the receiver, so only frames sent after this call count.
     *
     * @param command a command that passed proto::parseCommand.
     */
    void start(proto::Command command);

    /**
     * Advances the job without blocking. A send job runs its next step if it is due;
     * side effect: may emit IR through `transmit`. Delays are timed from the end of the
     * previous step. A learn job polls `listen` once.
     *
     * @return the reply when the job ends, otherwise "". Send: "done", or "failed" with
     *         a reason. Learn: "learned" with the signal, "timeout", or "failed" with
     *         reason "capture_too_large".
     */
    std::string poll();

private:
    /**
     * Ends the job.
     *
     * @param result the reply's result.
     * @param reason why it failed; nullptr for none.
     * @return the result reply.
     */
    std::string finish(const char* result, const char* reason = nullptr);

    /**
     * Advances a learn job.
     *
     * @return the reply when it ends, otherwise "".
     */
    std::string pollLearn();

    Transmit transmit_;
    Clock clock_;
    Listen listen_;
    Flush flush_;
    proto::Command command_;
    bool active_ = false;
    size_t next_ = 0;         // index of the next step
    uint32_t waitStart_ = 0;  // when the previous step ended (send) or the job started (learn)
    uint32_t wait_ = 0;       // length of the current delay
};

}  // namespace job
