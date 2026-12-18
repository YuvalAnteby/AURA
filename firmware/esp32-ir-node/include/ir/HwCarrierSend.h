#pragma once

#include <Arduino.h>
#include <IRsend.h>

/**
 * IRsend with a hardware carrier (#56). IRremoteESP8266 still produces every protocol's
 * marks and spaces, but each mark switches the ESP32's LEDC PWM on the LED pin instead
 * of bit-banging the carrier in software, where any interrupt on the core stretched it
 * and appliances rejected the frame.
 *
 * Needs the build flag `-DTEST`, which makes IRsend's mark(), ledOn() and ledOff()
 * virtual. Nothing else in the library, its dependencies or the framework reads TEST.
 */
class HwCarrierSend : public IRsend {
public:
    /** @param pin the GPIO driving the IR LED. */
    explicit HwCarrierSend(gpio_num_t pin);

    /**
     * Attaches the LEDC PWM to the LED pin with the LED off. Side effects: claims an
     * LEDC channel and timer, and sets the pin to maximum drive strength. Call once,
     * instead of IRsend::begin().
     *
     * @return false if LEDC could not be attached to the pin.
     */
    bool start();

    /**
     * Emits the carrier for `usec` microseconds, at the frequency and duty cycle the
     * protocol last set with enableIROut(). Blocks for the mark's length.
     *
     * @param usec mark length in microseconds.
     * @return 1; the library only uses the count in calibrate(), which is not needed.
     */
    uint16_t mark(uint16_t usec) override;

protected:
    /** The library's per-cycle LED switching is replaced by the PWM; nothing to do. */
    void ledOn() override {}

    /** The PWM is already off between marks; nothing to do. */
    void ledOff() override {}

private:
    gpio_num_t pin_;
    uint32_t hz_ = 0;  // frequency the PWM is currently set to
};
