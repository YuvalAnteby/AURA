#include <Arduino.h>

#include "config/Pins.h"
#include "ir/IrReceiver.h"
#include "ir/IrTransmitter.h"
#include "job/JobRunner.h"
#include "net/Mqtt.h"

// Edifier mute, as captured by the VS1838B receiver.
constexpr uint64_t EDIFIER_MUTE = 0x8E700FF;

// Mute is a TOGGLE on the speaker: send it exactly once per request.
// (Sending it repeatedly from loop() mutes/unmutes the speaker over and over.)
constexpr gpio_num_t TRIGGER_BUTTON = GPIO_NUM_0;  // BOOT button on the DevKitC
constexpr uint32_t DEBOUNCE_MS = 300;

IrTransmitter irTransmitter(Pins::IR_TRANSMITTER);
// Loopback self-test: the receiver sits next to the LED, so every send should
// also be printed as "Protocol: NEC ... Value: 0x8E700FF". If it is not, the
// LED is not emitting (wiring, polarity, or wrong pin).
IrReceiver irReceiver(Pins::IR_RECEIVER);

/**
 * JobRunner's transmit callback. Side effect: emits IR.
 *
 * @param signal the signal to send.
 * @return false if the IR library cannot send it.
 */
bool transmit(const proto::Signal& signal) {
    return irTransmitter.send(signal);
}

/**
 * JobRunner's clock.
 *
 * @return milliseconds since boot.
 */
uint32_t nowMs() {
    return millis();
}

job::JobRunner runner(transmit, nowMs);

/**
 * Sends Edifier mute once, unless an MQTT job holds the IR slot. Side effect: emits IR.
 */
void sendMute() {
    if (!net::reserveJob()) {
        Serial.println("IR busy, mute ignored.");
        return;
    }
    proto::Signal mute;
    mute.protocol = "NEC";
    mute.value = EDIFIER_MUTE;
    mute.bits = kNECBits;
    irTransmitter.send(mute);
    net::finishJob("");
    Serial.println("Mute command sent.");
}

/** Arduino entry point: starts the network task, then sets up IR. */
void setup() {
    Serial.begin(115200);
    delay(1000);
    net::start();

    Serial.println();
    Serial.println("AURA - IR node");
    Serial.printf("IR transmitter on GPIO%d, receiver on GPIO%d\n",
                  (int)Pins::IR_TRANSMITTER, (int)Pins::IR_RECEIVER);
    Serial.println("Press BOOT or send 'm' to toggle mute.");

    int8_t offset = irTransmitter.begin();
    Serial.printf("IR carrier calibrated: period offset %d us\n", offset);

    pinMode(TRIGGER_BUTTON, INPUT_PULLUP);
    irReceiver.begin();
}

/**
 * Arduino main loop on core 1: runs MQTT jobs a step at a time, the mute demo and the
 * loopback receiver. Never blocks for a delay step, so it keeps polling all three.
 */
void loop() {
    static uint32_t lastTrigger = 0;

    bool requested = false;
    if (digitalRead(TRIGGER_BUTTON) == LOW && millis() - lastTrigger > DEBOUNCE_MS) {
        requested = true;
    }
    while (Serial.available()) {
        char c = Serial.read();
        if (c == 'm' || c == 'M') {
            requested = true;
        }
    }

    if (requested) {
        lastTrigger = millis();
        sendMute();
        // Wait for button release so holding it does not re-toggle.
        while (digitalRead(TRIGGER_BUTTON) == LOW) {
            delay(10);
        }
    }

    proto::Command command;
    if (!runner.active() && net::takeJob(command)) runner.start(std::move(command));
    std::string reply = runner.poll();
    if (!reply.empty()) net::finishJob(reply);

    irReceiver.update();
}
