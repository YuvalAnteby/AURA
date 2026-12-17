#include "ir/HwCarrierSend.h"

#include "ir/Carrier.h"

#ifndef TEST
#error "HwCarrierSend needs -DTEST so IRsend::mark() is virtual (see platformio.ini)"
#endif

namespace {

constexpr uint8_t PWM_BITS = 8;  // 80 MHz / 60 kHz leaves room for 10 bits; 8 is plenty
constexpr uint32_t PWM_FULL = 1u << PWM_BITS;

/**
 * IRsend keeps the carrier it computed in enableIROut() private, and the frequency
 * differs per protocol (36, 38, 40, 57.6 kHz…). An explicit template instantiation may
 * name private members (C++ [temp.explicit]), which is how these read them; the types
 * are checked by the compiler, so a library change that renames them stops the build.
 *
 * @tparam Tag    one tag per member; declares `type` and the friend getter.
 * @tparam Member the pointer-to-member to expose.
 */
template <typename Tag, typename Tag::type Member>
struct Expose {
    /** @return the exposed pointer-to-member. */
    friend typename Tag::type member(Tag) { return Member; }
};

/** Tag for IRsend::onTimePeriod: LED-on microseconds per carrier period. */
struct OnTime {
    using type = uint16_t IRsend::*;
    friend type member(OnTime);
};

/** Tag for IRsend::offTimePeriod: LED-off microseconds per carrier period. */
struct OffTime {
    using type = uint16_t IRsend::*;
    friend type member(OffTime);
};

/** Tag for IRsend::periodOffset: the software-timing correction, unused here. */
struct PeriodOffset {
    using type = int8_t IRsend::*;
    friend type member(PeriodOffset);
};

template struct Expose<OnTime, &IRsend::onTimePeriod>;
template struct Expose<OffTime, &IRsend::offTimePeriod>;
template struct Expose<PeriodOffset, &IRsend::periodOffset>;

}  // namespace

/** Modulation stays on so enableIROut() keeps computing the carrier timing. */
HwCarrierSend::HwCarrierSend(gpio_num_t pin) : IRsend(pin), pin_(pin) {
    // The default -5 us offset corrects bit-bang overhead; with a hardware carrier the
    // on/off times must be the exact period instead.
    this->*member(PeriodOffset()) = 0;
}

/** IRsend::begin() sets the pin as GPIO output; LEDC must attach after it. */
bool HwCarrierSend::start() {
    begin();
    if (!ledcAttach(pin_, 38000, PWM_BITS)) return false;
    ledcWrite(pin_, 0);
    hz_ = 38000;
    // Max GPIO drive (~40 mA) for more IR range from the directly driven LED.
    gpio_set_drive_capability(pin_, GPIO_DRIVE_CAP_3);
    return true;
}

/** The PWM runs on its own; the CPU only times the envelope, where µs jitter is harmless. */
uint16_t HwCarrierSend::mark(uint16_t usec) {
    ir::Carrier carrier = ir::carrierFromPeriods(this->*member(OnTime()), this->*member(OffTime()));
    if (carrier.hz && carrier.hz != hz_) {
        ledcChangeFrequency(pin_, carrier.hz, PWM_BITS);
        hz_ = carrier.hz;
    }
    ledcWrite(pin_, PWM_FULL * carrier.dutyPercent / 100);
    _delayMicroseconds(usec);
    ledcWrite(pin_, 0);
    return 1;
}
