#include "ApTransmitGuard.h"
#include "ApTransmitWatch.h"
#include "../FlightRecorder.h"

#include <esp_netif.h>
#include <esp_netif_net_stack.h>
#include <esp_wifi.h>
#include <lwip/netif.h>
#include <lwip/tcpip.h>

// The Arduino core lets the driver take 32 receive and 32 transmit buffers of
// 1.6 KB each from the heap. Under heavy traffic that leaves almost nothing for
// the rest of the ECU, and a driver that runs out of memory can stop sending.
extern "C" esp_err_t __real_esp_wifi_init(const wifi_init_config_t* config);
extern "C" esp_err_t __wrap_esp_wifi_init(const wifi_init_config_t* config) {
    wifi_init_config_t bounded = *config;
    if (bounded.dynamic_rx_buf_num > 12) bounded.dynamic_rx_buf_num = 12;
    if (bounded.dynamic_tx_buf_num > 16) bounded.dynamic_tx_buf_num = 16;
    return __real_esp_wifi_init(&bounded);
}

// Changed by the network task under the lwIP lock, read by the web task.
static volatile uint32_t s_accepted = 0;
static volatile uint32_t s_refused = 0;
static netif_linkoutput_fn s_send = nullptr;
static uint32_t s_restarts = 0;

static err_t _countedSend(netif* interface, pbuf* frame) {
    const err_t result = s_send(interface, frame);
    if (result == ERR_OK) s_accepted = s_accepted + 1;
    else if (result == ERR_MEM) s_refused = s_refused + 1;
    return result;
}

// Starting the interface can install the driver's own function again.
static void _attach() {
    esp_netif_t* ap = esp_netif_get_handle_from_ifkey("WIFI_AP_DEF");
    netif* interface = ap ? static_cast<netif*>(esp_netif_get_netif_impl(ap)) : nullptr;
    if (!interface || interface->linkoutput == _countedSend) return;
    LOCK_TCPIP_CORE();
    if (interface->linkoutput && interface->linkoutput != _countedSend) {
        s_send = interface->linkoutput;
        interface->linkoutput = _countedSend;
    }
    UNLOCK_TCPIP_CORE();
}

void ApTransmitGuard::tick(uint32_t now) {
    static ApTransmitWatch watch;
    static uint32_t lastCheck = 0;
    if (now - lastCheck < 1000) return;
    lastCheck = now;
    _attach();
    if (!watch.stuck(now, s_accepted, s_refused)) return;

    int8_t power = 0;
    const bool havePower = esp_wifi_get_max_tx_power(&power) == ESP_OK;
    const esp_err_t stopped = esp_wifi_stop();
    const esp_err_t started = esp_wifi_start();
    if (havePower) esp_wifi_set_max_tx_power(power);
    esp_wifi_set_ps(WIFI_PS_NONE);
    FlightRecorder::logWifiRestart(++s_restarts);
    Serial.printf("[WiFi] Sending had stopped; access point restarted (%d/%d)\n", (int)stopped, (int)started);
}
