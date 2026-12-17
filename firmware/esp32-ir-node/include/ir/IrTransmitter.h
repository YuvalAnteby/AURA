#pragma once

#include <Arduino.h>

#include "ir/HwCarrierSend.h"

#include "proto/Messages.h"

/** Sends proto::Signal values through IRremoteESP8266 on one GPIO. */
class IrTransmitter {
public:
    /** @param pin the GPIO driving the IR LED. */
    explicit IrTransmitter(gpio_num_t pin);

    /**
     * Prepares the LED pin. Side effects: attaches the hardware PWM carrier to the pin
     * (LED off) and sets the pin to maximum drive strength.
     *
     * @return false if the PWM could not be attached; sends then emit nothing.
     */
    bool begin();

    /**
     * Sends one signal. Blocks while the frame is emitted (up to about a second for
     * long AC frames). Side effect: emits IR.
     *
     * @param signal a signal accepted by knownProtocol (via proto::parseCommand).
     * @return false if the library has no sender for the protocol in that kind.
     */
    bool send(const proto::Signal& signal);

    /**
     * Tells proto::parseCommand which protocols this library can send, so an
     * unsupported one is rejected before any step of a sequence emits IR.
     *
     * @param protocol an IRremoteESP8266 protocol name, any letter case. Numeric
     *                 protocol ids are not accepted.
     * @param state    true for a state frame, false for a code.
     * @return whether the protocol can be sent in that form.
     */
    static bool knownProtocol(const char* protocol, bool state);

private:
    HwCarrierSend sender_;
};
