// Temporary measuring code. Never part of a release.
#include <Arduino.h>
#include <esp_debug_helpers.h>
#include <esp_wifi.h>
#include <lwip/netif.h>
#include <lwip/tcpip.h>
#include <lwip/priv/tcp_priv.h>
#include <freertos/semphr.h>

RTC_NOINIT_ATTR static uint32_t s_variant, s_variantCheck;
uint32_t probeVariant() { return s_variantCheck == (s_variant ^ 0x5A5AA5A5U) ? s_variant : 0; }
void probeRestartAp();
extern "C" esp_err_t __real_esp_wifi_init(const wifi_init_config_t* config);
extern "C" esp_err_t __wrap_esp_wifi_init(const wifi_init_config_t* config) {
    wifi_init_config_t c = *config;
    const uint32_t v = probeVariant();
    if (v & 1) c.ampdu_tx_enable = 0;
    if (v & 2) { c.tx_buf_type = 0; c.static_tx_buf_num = 16; c.dynamic_tx_buf_num = 0; c.cache_tx_buf_num = 16; }
    if (v & 16) c.cache_tx_buf_num = 32;
    if (v & 32) c.ampdu_rx_enable = 0;
    Serial.printf("[N] variant=%lu type=%d static=%d dynamic=%d cache=%d rx=%d/%d ampdu=%d/%d\n", (unsigned long)v, c.tx_buf_type,
        c.static_tx_buf_num, c.dynamic_tx_buf_num, c.cache_tx_buf_num, c.static_rx_buf_num, c.dynamic_rx_buf_num, c.ampdu_rx_enable, c.ampdu_tx_enable);
    return __real_esp_wifi_init(&c);
}
static volatile uint32_t s_tick, s_rx, s_rxErr, s_tx, s_txErr;
static volatile int s_lastTxErr;
static netif_linkoutput_fn s_out;
static netif_input_fn s_in;
static err_t _out(netif* n, pbuf* p) {
    const err_t e = s_out(n, p);
    s_tx = s_tx + 1;
    if (e != ERR_OK) { s_txErr = s_txErr + 1; s_lastTxErr = e; }
    return e;
}
static err_t _in(pbuf* p, netif* n) {
    const err_t e = s_in(p, n);
    s_rx = s_rx + 1;
    if (e != ERR_OK) s_rxErr = s_rxErr + 1;
    return e;
}
static void _alive(void*) { s_tick = s_tick + 1; }
static void _dump(const char* why) {
    TaskHandle_t holder = xSemaphoreGetMutexHolder(lock_tcpip_core);
    Serial.printf("\n[N] DUMP %s holder=%s\n", why, holder ? pcTaskGetName(holder) : "none");
    static TaskStatus_t t[32];
    const UBaseType_t n = uxTaskGetSystemState(t, 32, nullptr);
    for (UBaseType_t i = 0; i < n; ++i)
        Serial.printf("[N] task %-16s state=%d prio=%u base=%u stack=%u\n", t[i].pcTaskName, (int)t[i].eCurrentState,
                      (unsigned)t[i].uxCurrentPriority, (unsigned)t[i].uxBasePriority, (unsigned)t[i].usStackHighWaterMark);
    Serial.flush();
    esp_backtrace_print_all_tasks(24);
    Serial.println("[N] DUMP END");
}
static void _hook() {
    LOCK_TCPIP_CORE();
    for (netif* n = netif_list; n; n = n->next)
        if (n->name[0] == 'a' && n->name[1] == 'p' && n->linkoutput != _out) { s_out = n->linkoutput; s_in = n->input; n->linkoutput = _out; n->input = _in; }
    UNLOCK_TCPIP_CORE();
    Serial.printf("[N] hooked=%d\n", s_out != nullptr);
}
static void _probe(void*) {
    delay(3000);
    _hook();
    uint32_t last = 0, stalled = 0, line = 0;
    for (;;) {
        tcpip_try_callback(_alive, nullptr);
        delay(1000);
        const uint32_t now = s_tick;
        stalled = now == last ? stalled + 1 : 0;
        last = now;
        if (++line) {
            unsigned active = 0, tw = 0;
            if (!stalled) {
                LOCK_TCPIP_CORE();
                for (tcp_pcb* p = tcp_active_pcbs; p && active < 99; p = p->next) ++active;
                for (tcp_pcb* p = tcp_tw_pcbs; p && tw < 99; p = p->next) ++tw;
                UNLOCK_TCPIP_CORE();
            }
            wifi_sta_list_t sta{};
            if (!stalled) esp_wifi_ap_get_sta_list(&sta);
            Serial.printf("[N] %lu tick=%lu stall=%lu rx=%lu/%lu tx=%lu/%lu txerr=%d pcb=%u tw=%u sta=%d heap=%u block=%u\n", millis(),
                (unsigned long)now, (unsigned long)stalled, (unsigned long)s_rx, (unsigned long)s_rxErr, (unsigned long)s_tx,
                (unsigned long)s_txErr, s_lastTxErr, active, tw, sta.num, (unsigned)heap_caps_get_free_size(MALLOC_CAP_8BIT),
                (unsigned)heap_caps_get_largest_free_block(MALLOC_CAP_8BIT));
        }
        if (stalled == 5 || stalled == 30) _dump("stalled");
        static int number = -1;
        while (Serial.available()) {
            const int c = Serial.read();
            if (c == 'd') _dump("asked");
            else if (c == 's') Serial.printf("[N] stats %d\n", esp_wifi_statis_dump(0xFFFFFFFF));
            else if (c == 'r') { const int a = esp_wifi_stop(); delay(300); const int b = esp_wifi_start(); Serial.printf("[N] stop/start %d %d\n", a, b); }
            else if (c == 'R') { probeRestartAp(); _hook(); Serial.println("[N] driver restarted"); }
            else if (c == 'v') number = 0;
            else if (c >= '0' && c <= '9' && number >= 0) number = number * 10 + c - '0';
            else if (c == '\n' && number >= 0) {
                s_variant = number; s_variantCheck = s_variant ^ 0x5A5AA5A5U;
                Serial.printf("[N] restarting with variant %d\n", number); Serial.flush(); esp_restart();
            }
        }
    }
}
void startNetProbe() { xTaskCreatePinnedToCore(_probe, "probe", 6144, nullptr, 20, nullptr, 1); }
