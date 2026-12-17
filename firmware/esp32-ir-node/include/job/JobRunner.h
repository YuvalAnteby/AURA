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

/** Executes the steps of one command in order and builds its result reply. */
class JobRunner {
public:
    /**
     * @param transmit sends IR signals.
     * @param clock    measures delays.
     */
    JobRunner(Transmit transmit, Clock clock);

    /** @return whether a job is running. */
    bool active() const { return active_; }

    /**
     * Starts a job. The caller ensures no job is active (see active()).
     *
     * @param command a command that passed proto::parseCommand.
     */
    void start(proto::Command command);

    /**
     * Runs the next step if it is due. Side effect: may emit IR through `transmit`.
     * Delays are timed from the end of the previous step.
     *
     * @return the result reply when the job ends ("done", or "failed" with a reason),
     *         otherwise "".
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

    Transmit transmit_;
    Clock clock_;
    proto::Command command_;
    bool active_ = false;
    size_t next_ = 0;         // index of the next step
    uint32_t waitStart_ = 0;  // when the previous step ended; the current delay counts from here
    uint32_t wait_ = 0;       // length of the current delay
};

}  // namespace job
