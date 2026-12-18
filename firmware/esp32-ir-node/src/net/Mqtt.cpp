#include "net/Mqtt.h"

#include <algorithm>
#include <atomic>
#include <mutex>
#include <optional>
#include <utility>
#include <vector>

#include <Arduino.h>
#include <PubSubClient.h>
#include <WiFi.h>
#include <esp_mac.h>

#include "ir/IrTransmitter.h"

#if __has_include("config/secrets.h")
#include "config/secrets.h"
#else
#include "config/secrets.example.h"
#endif

namespace net {
namespace {

char node[11], statusTopic[32], commandTopic[32], eventTopic[32];

PubSubClient* client = nullptr;     // owned by networkTask
std::atomic<bool> jobReserved{false};
std::mutex handoff;                  // guards pending and outbox
std::optional<proto::Command> pending;
// Each reply carries the session that was live when its job finished.
std::vector<std::pair<uint32_t, std::string>> outbox;
// 0 while disconnected; every successful connect gets a new number.
std::atomic<uint32_t> liveSession{0};
uint32_t sessionCount = 0;           // network task only

/**
 * Publishes a reply on the event topic at QoS 0, not retained. Network task only:
 * PubSubClient is not thread-safe.
 *
 * @param reply the JSON reply.
 */
void publishReply(const std::string& reply) {
    Serial.printf("Reply: %s\n", reply.c_str());
    if (!client->publish(eventTopic, reply.c_str(), false)) {
        Serial.println("Reply not published (broker disconnected)");
    }
}

/**
 * Handles a message on the command topic. Runs in the network task, inside
 * PubSubClient::loop(). Side effects: publishes `invalid` or `busy` at once, or
 * reserves the job slot and hands the command to the IR loop.
 *
 * @param payload the message; it lives in PubSubClient's buffer, which the reply
 *                reuses, so it is parsed completely before anything is published.
 * @param length  payload size in bytes.
 */
void commandReceived(char*, uint8_t* payload, unsigned int length) {
    proto::Command command;
    std::string reply;
    if (!acceptCommand(reinterpret_cast<const char*>(payload), length, command, reply)) {
        publishReply(reply);
    } else {
        Serial.printf("Command %s accepted\n", command.id.c_str());
        std::lock_guard<std::mutex> lock(handoff);
        pending = std::move(command);
    }
}

/**
 * Publishes the replies of finished jobs. Network task only. A reply is published
 * only in the session that was live when its job finished; one from before or during
 * a reconnect is dropped, never sent late, because the backend has already given up
 * on that command.
 */
void flushReplies() {
    std::vector<std::pair<uint32_t, std::string>> replies;
    {
        std::lock_guard<std::mutex> lock(handoff);
        replies.swap(outbox);
    }
    for (const auto& [session, reply] : replies) {
        if (session != 0 && session == liveSession) {
            publishReply(reply);
        } else {
            Serial.printf("Reply dropped (connection lost since the job ended): %s\n",
                          reply.c_str());
        }
    }
}

/**
 * Keeps Wi-Fi and MQTT connected with backoff, services the client and publishes
 * job results. Never returns. PubSubClient connect and socket reads are synchronous,
 * so they run here, off the IR loop.
 */
void networkTask(void*) {
    WiFiClient socket;
    PubSubClient mqtt(socket);
    client = &mqtt;
    mqtt.setServer(AURA_BROKER_HOST, 1883);
    mqtt.setCallback(commandReceived);
    mqtt.setKeepAlive(12);
    mqtt.setSocketTimeout(2);
    if (!mqtt.setBufferSize(proto::MAX_MESSAGE_BYTES)) {
        Serial.println("Failed to allocate MQTT buffer");
        vTaskDelete(nullptr);
        return;
    }

    WiFi.onEvent([](WiFiEvent_t, WiFiEventInfo_t info) {
        Serial.printf("Wi-Fi disconnected (reason %u)\n", info.wifi_sta_disconnected.reason);
    }, ARDUINO_EVENT_WIFI_STA_DISCONNECTED);
    WiFi.onEvent([](WiFiEvent_t, WiFiEventInfo_t) {
        Serial.printf("Wi-Fi IP %s, mask %s, gateway %s, broker %s:1883\n",
                      WiFi.localIP().toString().c_str(), WiFi.subnetMask().toString().c_str(),
                      WiFi.gatewayIP().toString().c_str(), AURA_BROKER_HOST);
    }, ARDUINO_EVENT_WIFI_STA_GOT_IP);
    WiFi.mode(WIFI_STA);
    WiFi.setAutoReconnect(false);
    uint32_t wifiRetry = 1000, mqttRetry = 1000;
    uint32_t wifiStarted = 0, mqttStarted = 0;
    uint32_t wifiWait = 0, mqttWait = 0;
    for (;;) {
        uint32_t now = millis();
        if (!mqtt.connected()) liveSession = 0;
        if (WiFi.status() != WL_CONNECTED) {
            socket.stop();
            mqttWait = 0;
            mqttRetry = 1000;
            if (now - wifiStarted >= wifiWait) {
                Serial.printf("Starting Wi-Fi connection (status %d)\n", WiFi.status());
                WiFi.begin(AURA_WIFI_SSID, AURA_WIFI_PASSWORD);
                wifiStarted = now;
                // Allow enough time for association and DHCP on the first attempt.
                wifiWait = 8000 + wifiRetry;
                wifiRetry = std::min<uint32_t>(wifiRetry * 2, 24000U);
            }
        } else {
            wifiWait = 0;
            wifiRetry = 1000;
            if (mqtt.connected()) {
                mqtt.loop();
            } else if (now - mqttStarted >= mqttWait) {
                Serial.println("Connecting to MQTT broker");
                if (mqtt.connect(node, node, AURA_NODE_PASSWORD, statusTopic, 0, true,
                                 "offline", true) && mqtt.subscribe(commandTopic, 0) &&
                    mqtt.publish(statusTopic, "online", true)) {
                    liveSession = ++sessionCount;
                    Serial.printf("%s online\n", node);
                    mqttRetry = 1000;
                    mqttWait = 0;
                } else {
                    Serial.printf("MQTT setup failed (client state %d)\n", mqtt.state());
                    socket.stop();
                    mqttWait = mqttRetry;
                    mqttRetry = std::min<uint32_t>(mqttRetry * 2, 32000U);
                }
                mqttStarted = millis();
            }
        }
        flushReplies();
        vTaskDelay(pdMS_TO_TICKS(10));
    }
}

}  // namespace

/** See Mqtt.h. */
void start() {
    uint8_t mac[6];
    if (esp_efuse_mac_get_default(mac) != ESP_OK) {
        Serial.println("Cannot read factory MAC");
        return;
    }
    snprintf(node, sizeof(node), "esp-%02x%02x%02x", mac[3], mac[4], mac[5]);
    Serial.printf("Node ID: %s\n", node);
    snprintf(statusTopic, sizeof(statusTopic), "aura/%s/status", node);
    snprintf(commandTopic, sizeof(commandTopic), "aura/%s/cmd", node);
    snprintf(eventTopic, sizeof(eventTopic), "aura/%s/evt", node);
    // Core 0, next to the Wi-Fi stack: the IR carrier is bit-banged by loop() on core 1,
    // and a task time-sliced onto that core would stretch the carrier mid-frame.
    // The stack has room for JSON parsing in commandReceived.
    if (xTaskCreatePinnedToCore(networkTask, "mqtt", 8192, nullptr, 1, nullptr, 0) != pdPASS) {
        Serial.println("Cannot start network task");
    }
}

/** See Mqtt.h. */
bool takeJob(proto::Command& out) {
    std::lock_guard<std::mutex> lock(handoff);
    if (!pending) return false;
    out = std::move(*pending);
    pending.reset();
    return true;
}

/** See Mqtt.h. Validation first, so an invalid command never takes the slot. */
bool acceptCommand(const char* json, size_t length, proto::Command& out, std::string& reply) {
    if (const char* reason = proto::parseCommand(json, length, out, IrTransmitter::knownProtocol)) {
        reply = proto::resultReply(out.id, "invalid", reason);
        return false;
    }
    if (!reserveJob()) {
        reply = proto::resultReply(out.id, "busy");
        return false;
    }
    return true;
}

/** See Mqtt.h. Atomic, so two sources cannot both win the slot. */
bool reserveJob() {
    bool expected = false;
    return jobReserved.compare_exchange_strong(expected, true);
}

/** See Mqtt.h. The reply is queued before the slot opens, so results stay in order. */
void finishJob(const std::string& reply) {
    if (!reply.empty()) {
        std::lock_guard<std::mutex> lock(handoff);
        outbox.emplace_back(liveSession.load(), reply);
    }
    jobReserved = false;
}

}  // namespace net
