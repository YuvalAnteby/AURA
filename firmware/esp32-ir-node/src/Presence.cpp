#include <algorithm>
#include <Arduino.h>
#include <WiFi.h>
#include <PubSubClient.h>
#include <esp_mac.h>

#if __has_include("config/secrets.h")
#include "config/secrets.h"
#else
#include "config/secrets.example.h"
#endif

namespace {
char node[11], statusTopic[32], commandTopic[32];

void commandReceived(char*, uint8_t*, unsigned int length) {
    Serial.printf("MQTT command received (%u bytes)\n", length);
}

// PubSubClient connect and socket reads are synchronous. Keep them off the IR loop.
void networkTask(void*) {
    WiFiClient socket;
    PubSubClient mqtt(socket);
    mqtt.setServer(AURA_BROKER_HOST, 1883);
    mqtt.setCallback(commandReceived);
    mqtt.setKeepAlive(12);
    mqtt.setSocketTimeout(2);
    if (!mqtt.setBufferSize(8192)) {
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
        vTaskDelay(pdMS_TO_TICKS(10));
    }
}
}

void startPresence() {
    uint8_t mac[6];
    if (esp_efuse_mac_get_default(mac) != ESP_OK) {
        Serial.println("Cannot read factory MAC");
        return;
    }
    snprintf(node, sizeof(node), "esp-%02x%02x%02x", mac[3], mac[4], mac[5]);
    Serial.printf("Node ID: %s\n", node);
    snprintf(statusTopic, sizeof(statusTopic), "aura/%s/status", node);
    snprintf(commandTopic, sizeof(commandTopic), "aura/%s/cmd", node);
    if (xTaskCreate(networkTask, "presence", 6144, nullptr, 1, nullptr) != pdPASS) {
        Serial.println("Cannot start presence task");
    }
}
