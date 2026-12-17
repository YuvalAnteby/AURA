#include "ir/IrReceiver.h"

#include <algorithm>

#include "ir/CaptureWindow.h"
#include "ir/IrTransmitter.h"

/**
 * 1024-entry capture buffer, FRAME_GAP_MS end-of-frame gap and a second buffer so a
 * new frame can arrive while one is being decoded.
 */
IrReceiver::IrReceiver(uint16_t pin) : receiver_(pin, 1024, FRAME_GAP_MS, true) {}

/** Must run once at boot. */
void IrReceiver::begin() {
    receiver_.enableIRIn();
}

/** Detaches the interrupt and timer; anything half-captured is lost. */
void IrReceiver::pause() {
    receiver_.disableIRIn();
}

/** Re-attaches the interrupt and timer; capture starts from scratch. */
void IrReceiver::resume() {
    receiver_.enableIRIn();
    clearedMs_ = millis();
}

/** resume() drops the captured frame and restarts capture. */
void IrReceiver::flush() {
    receiver_.resume();
    clearedMs_ = millis();
}

/** Decodes at most one frame per call and always re-arms the receiver. */
job::Heard IrReceiver::take(proto::Signal& out) {
    if (!receiver_.decode(&results_)) return job::Heard::Nothing;
    job::Heard heard = job::Heard::Nothing;
    if (results_.overflow) {
        heard = job::Heard::TooLarge;
    } else if (!results_.repeat &&  // NEC repeat frames carry no button
               ir::startedAfterClear(millis(), FRAME_GAP_MS, frameUs(), clearedMs_)) {
        heard = toSignal(out);
    }
    receiver_.resume();
    return heard;
}

/** Sums the raw intervals; rawbuf[0] is the silence before the frame, so it is skipped. */
uint32_t IrReceiver::frameUs() const {
    uint32_t total = 0;
    for (uint16_t i = 1; i < results_.rawlen; ++i) total += results_.rawbuf[i] * kRawTick;
    return total;
}

/** Prefers the decoded form; falls back to raw when it could not be sent back. */
job::Heard IrReceiver::toSignal(proto::Signal& out) {
    out = proto::Signal();
    decode_type_t type = results_.decode_type;
    bool state = hasACState(type);
    String name = typeToString(type);
    if (type > decode_type_t::UNKNOWN && IrTransmitter::knownProtocol(name.c_str(), state)) {
        out.protocol = name.c_str();
        if (state) {
            out.kind = proto::SignalKind::State;
            out.state.assign(results_.state, results_.state + results_.bits / 8);
        } else {
            out.kind = proto::SignalKind::Code;
            out.value = results_.value;
            out.bits = results_.bits;
        }
        return job::Heard::Signal;
    }

    uint16_t length = getCorrectedRawLength(&results_);
    if (length == 0 || length > proto::MAX_RAW_TIMINGS) return job::Heard::TooLarge;
    uint16_t* timings = resultToRawArray(&results_);
    if (!timings) return job::Heard::TooLarge;
    out.kind = proto::SignalKind::Raw;
    out.freqKhz = RAW_FREQ_KHZ;
    // send rejects 0 us timings, so the shortest possible pulse stands in for one.
    for (uint16_t i = 0; i < length; ++i) out.timings.push_back(std::max<uint16_t>(timings[i], 1));
    delete[] timings;
    return job::Heard::Signal;
}
