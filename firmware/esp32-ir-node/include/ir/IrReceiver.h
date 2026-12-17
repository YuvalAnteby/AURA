#pragma once

#include <IRrecv.h>
#include <IRutils.h>

#include "job/JobRunner.h"
#include "proto/Messages.h"

/**
 * Captures IR frames on one GPIO and turns them into signals in the form `send`
 * accepts, so a learned button can be replayed unchanged.
 */
class IrReceiver {
public:
    /**
     * Carrier assumed for raw captures: the VS1838B demodulates the signal, so the real
     * carrier is not measured. 38 kHz suits most consumer remotes.
     */
    static constexpr uint16_t RAW_FREQ_KHZ = 38;

    /** @param pin the GPIO the receiver's output is wired to. */
    explicit IrReceiver(uint16_t pin);

    /** Starts capturing. Side effect: attaches the receiver's pin interrupt and timer. */
    void begin();

    /**
     * Stops capturing while this node transmits, so it never learns its own LED. Also
     * keeps the receiver's pin interrupt off the core that bit-bangs the carrier (#56).
     */
    void pause();

    /** Starts capturing again after pause(), with an empty buffer. */
    void resume();

    /** Discards any frame captured so far and keeps capturing. */
    void flush();

    /**
     * Takes the next complete frame, if any. Never blocks. NEC repeat frames are skipped.
     *
     * Decoded protocols the transmitter can send become `code` (or `state` for AC
     * frames). Anything else becomes `raw` timings at RAW_FREQ_KHZ.
     *
     * @param out the captured signal; set only when Heard::Signal is returned.
     * @return Heard::Signal, Heard::Nothing, or Heard::TooLarge when the capture
     *         overflowed or has more than proto::MAX_RAW_TIMINGS timings.
     */
    job::Heard take(proto::Signal& out);

private:
    /**
     * Converts the decoded frame in results_ into a signal.
     *
     * @param out the signal.
     * @return Heard::Signal, or Heard::TooLarge if a raw capture does not fit a reply.
     */
    job::Heard toSignal(proto::Signal& out);

    IRrecv receiver_;
    decode_results results_;
};
