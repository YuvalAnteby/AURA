#include <Arduino.h>

#include "config/Pins.h"
#include "ir/IrReceiver.h"
#include "ir/IrTransmitter.h"
#include "job/JobRunner.h"
#include "net/Mqtt.h"
#include "proto/LineReader.h"

IrTransmitter irTransmitter(Pins::IR_TRANSMITTER);
IrReceiver irReceiver(Pins::IR_RECEIVER);

/**
 * JobRunner's transmit callback. Side effects: emits IR, with the receiver paused so
 * the node never captures its own LED.
 *
 * @param signal the signal to send.
 * @return false if the IR library cannot send it.
 */
bool transmit(const proto::Signal& signal) {
    irReceiver.pause();
    bool sent = irTransmitter.send(signal);
    irReceiver.resume();
    return sent;
}

/**
 * JobRunner's listen callback.
 *
 * @param out the captured signal.
 * @return what the receiver captured since the last call.
 */
job::Heard listen(proto::Signal& out) {
    return irReceiver.take(out);
}

/** JobRunner's flush callback: drops frames captured before a learn job. */
void flushReceiver() {
    irReceiver.flush();
}

/**
 * JobRunner's clock.
 *
 * @return milliseconds since boot.
 */
uint32_t nowMs() {
    return millis();
}

job::JobRunner runner(transmit, nowMs, listen, flushReceiver);

proto::LineReader serialLines;
bool serialJob = false;  // the running job came from serial, so its reply goes there

/**
 * Prints a reply as one JSON line on serial. One printf call, so lines from the
 * network task cannot interleave with it.
 *
 * @param reply the JSON reply.
 */
void printReply(const std::string& reply) {
    Serial.printf("%s\n", reply.c_str());
}

/**
 * Handles one JSON command line from the serial console through the same accept path
 * as MQTT. Side effects: prints `invalid` or `busy` at once, or starts the job.
 *
 * @param line the command, without its line ending.
 */
void handleSerialLine(const std::string& line) {
    proto::Command command;
    std::string reply;
    if (!net::acceptCommand(line.data(), line.size(), command, reply)) {
        printReply(reply);
        return;
    }
    Serial.printf("Serial command %s accepted\n", command.id.c_str());
    runner.start(std::move(command));
    serialJob = true;
}

/**
 * Most serial bytes read per loop pass. With at most one line handled per pass, this
 * keeps a stream of serial input from starving the job runner; the 16 KB receive queue
 * holds what is left for the next pass.
 */
constexpr int SERIAL_BYTES_PER_PASS = 1024;

/**
 * Reads serial bytes that have arrived, without blocking, and handles at most one
 * complete line. Side effects: may start a job or print a reply.
 */
void pollSerial() {
    for (int i = 0; i < SERIAL_BYTES_PER_PASS && Serial.available(); ++i) {
        switch (serialLines.feed(static_cast<char>(Serial.read()))) {
            case proto::LineReader::Event::Line:
                handleSerialLine(serialLines.line());
                return;
            case proto::LineReader::Event::TooLong:
                printReply(proto::resultReply("", "invalid", "too_large"));
                return;
            case proto::LineReader::Event::None:
                break;
        }
    }
}

/** Arduino entry point: starts the network task, then sets up IR. */
void setup() {
    // The USB serial driver drops bytes that arrive while its receive queue is full
    // (256 bytes by default) and USB does not slow the sender down, so a pasted command
    // lost bytes and merged with the next line. Room for two full-size commands.
    Serial.setRxBufferSize(2 * proto::MAX_MESSAGE_BYTES);
    Serial.begin(115200);
    delay(1000);
    net::start();

    Serial.println();
    Serial.println("AURA - IR node");
    Serial.printf("IR transmitter on GPIO%d, receiver on GPIO%d\n",
                  (int)Pins::IR_TRANSMITTER, (int)Pins::IR_RECEIVER);
    Serial.println("Send one JSON command per line (see the ESP protocol page in the wiki).");

    Serial.println(irTransmitter.begin() ? "IR carrier: hardware PWM ready"
                                         : "IR carrier: PWM attach FAILED, IR disabled");

    irReceiver.begin();
}

/**
 * Arduino main loop on core 1: runs jobs from MQTT and the serial console (send and
 * learn) a step at a time. Never blocks for a delay step, so a running job keeps its
 * timing. It emits IR only for a command; nothing is sent at boot or while idle.
 */
void loop() {
    pollSerial();

    proto::Command command;
    if (!runner.active() && net::takeJob(command)) runner.start(std::move(command));
    std::string reply = runner.poll();
    if (reply.empty()) return;
    if (serialJob) {
        printReply(reply);
        net::finishJob("");
        serialJob = false;
    } else {
        net::finishJob(reply);
    }
}
