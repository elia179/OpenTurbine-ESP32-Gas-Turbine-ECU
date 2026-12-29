// Temporary measuring code. Never part of a release.
#include <Arduino.h>
#include <esp_debug_helpers.h>
#include <esp_wifi.h>
#include <lwip/netif.h>
#include <lwip/tcpip.h>
#include <lwip/priv/tcp_priv.h>
#include <freertos/semphr.h>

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
static void _probe(void*) {
    delay(8000);
    LOCK_TCPIP_CORE();
    for (netif* n = netif_list; n; n = n->next)
        if (n->name[0] == 'a' && n->name[1] == 'p') { s_out = n->linkoutput; s_in = n->input; n->linkoutput = _out; n->input = _in; }
    UNLOCK_TCPIP_CORE();
    Serial.printf("[N] hooked=%d\n", s_out != nullptr);
    uint32_t last = 0, stalled = 0, line = 0;
    for (;;) {
        tcpip_try_callback(_alive, nullptr);
        delay(1000);
        const uint32_t now = s_tick;
        stalled = now == last ? stalled + 1 : 0;
        last = now;
        if (++line % 5 == 0) {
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
        while (Serial.available()) if (Serial.read() == 'd') _dump("asked");
    }
}
void startNetProbe() { xTaskCreatePinnedToCore(_probe, "probe", 6144, nullptr, 20, nullptr, 1); }
