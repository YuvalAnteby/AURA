#include <Arduino.h>
#include <IRsend.h>

#include "config/Pins.h"
#include "ir/IrReceiver.h"

// Edifier mute, as captured by the VS1838B receiver.
constexpr uint64_t EDIFIER_MUTE = 0x8E700FF;

// Mute is a TOGGLE on the speaker: send it exactly once per request.
// (Sending it repeatedly from loop() mutes/unmutes the speaker over and over.)
constexpr gpio_num_t TRIGGER_BUTTON = GPIO_NUM_0;  // BOOT button on the DevKitC
constexpr uint32_t DEBOUNCE_MS = 300;

IRsend irSender(Pins::IR_TRANSMITTER);
// Loopback self-test: the receiver sits next to the LED, so every send should
// also be printed as "Protocol: NEC ... Value: 0x8E700FF". If it is not, the
// LED is not emitting (wiring, polarity, or wrong pin).
IrReceiver irReceiver(Pins::IR_RECEIVER);

void sendMute() {
    irSender.sendNEC(EDIFIER_MUTE, kNECBits);
    Serial.println("Mute command sent.");
}

void startPresence();

void setup() {
    Serial.begin(115200);
    delay(1000);
    startPresence();

    Serial.println();
    Serial.println("AURA - NEC replay test");
    Serial.printf("IR transmitter on GPIO%d, receiver on GPIO%d\n",
                  (int)Pins::IR_TRANSMITTER, (int)Pins::IR_RECEIVER);
    Serial.println("Press BOOT or send 'm' to toggle mute.");

    irSender.begin();
    // The 38 kHz carrier is bit-banged with digitalWrite + delayMicroseconds.
    // On newer Arduino-ESP32 cores those calls are slower than the library's
    // hard-coded -5 us correction assumes, so the carrier drifts to ~34 kHz and
    // receivers (the speaker and the VS1838B) ignore it. Measure the real
    // overhead on this board and correct for it.
    int8_t offset = irSender.calibrate();
    Serial.printf("IR carrier calibrated: period offset %d us\n", offset);
    // Max GPIO drive (~40 mA) for more IR range from the directly driven LED.
    gpio_set_drive_capability(Pins::IR_TRANSMITTER, GPIO_DRIVE_CAP_3);

    pinMode(TRIGGER_BUTTON, INPUT_PULLUP);
    irReceiver.begin();
}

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

    irReceiver.update();
}
