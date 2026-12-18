#pragma once

/**
 * Turns IRremoteESP8266's carrier timing into a PWM frequency and duty cycle. No Arduino
 * or IR dependency, so it runs in `pio test -e native`.
 */

#include <cstdint>

namespace ir {

/** A PWM carrier setting. */
struct Carrier {
    uint32_t hz = 0;          // carrier frequency
    uint8_t dutyPercent = 0;  // share of each period the LED is on, 0 to 100
};

/**
 * IRsend::enableIROut() stores the carrier as whole-microsecond on and off times per
 * period. This recovers the frequency and duty cycle it asked for.
 *
 * @param onUs  LED-on time per carrier period, in microseconds.
 * @param offUs LED-off time per carrier period, in microseconds; 0 means unmodulated.
 * @return the rounded frequency and duty cycle; {0, 0} if both times are 0.
 */
inline Carrier carrierFromPeriods(uint16_t onUs, uint16_t offUs) {
    uint32_t period = static_cast<uint32_t>(onUs) + offUs;
    if (period == 0) return {};
    Carrier carrier;
    carrier.hz = (1000000u + period / 2) / period;
    carrier.dutyPercent = static_cast<uint8_t>((onUs * 100u + period / 2) / period);
    return carrier;
}

}  // namespace ir
