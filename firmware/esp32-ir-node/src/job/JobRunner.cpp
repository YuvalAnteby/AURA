#include "job/JobRunner.h"

#include <utility>

namespace job {

/** Stores the callbacks; no job is active yet. */
JobRunner::JobRunner(Transmit transmit, Clock clock, Listen listen, Flush flush)
    : transmit_(transmit), clock_(clock), listen_(listen), flush_(flush) {}

/** Resets the step position and any delay left from the previous job. */
void JobRunner::start(proto::Command command) {
    command_ = std::move(command);
    active_ = true;
    next_ = 0;
    waitStart_ = clock_();
    wait_ = 0;
    if (command_.type == proto::CommandType::Learn) flush_();
}

/** One step per call, so the caller's loop keeps running between IR signals. */
std::string JobRunner::poll() {
    // Unsigned subtraction keeps the delay correct when the clock wraps around.
    if (!active_) return "";
    if (command_.type == proto::CommandType::Learn) return pollLearn();
    if (clock_() - waitStart_ < wait_) return "";
    // The next step starts when the delay was due, not when this poll noticed it.
    waitStart_ += wait_;
    wait_ = 0;
    if (next_ == command_.steps.size()) return finish("done");

    const proto::Step& step = command_.steps[next_++];
    if (step.isDelay) {
        wait_ = step.delayMs;
        return "";
    }
    if (!transmit_(step.signal)) return finish("failed", "send_failed");
    waitStart_ = clock_();
    return next_ == command_.steps.size() ? finish("done") : "";
}

/** Takes the first frame heard; the timeout counts from start(). */
std::string JobRunner::pollLearn() {
    proto::Signal signal;
    switch (listen_(signal)) {
        case Heard::Signal: {
            std::string reply = proto::learnedReply(command_.id, signal);
            finish("learned");
            return reply;
        }
        case Heard::TooLarge:
            return finish("failed", "capture_too_large");
        case Heard::Nothing:
            break;
    }
    // Unsigned subtraction keeps the timeout correct when the clock wraps around.
    return clock_() - waitStart_ >= command_.timeoutMs ? finish("timeout") : "";
}

/** Marks the runner idle and releases the command's memory. */
std::string JobRunner::finish(const char* result, const char* reason) {
    active_ = false;
    std::string reply = proto::resultReply(command_.id, result, reason);
    command_ = proto::Command();
    return reply;
}

}  // namespace job
