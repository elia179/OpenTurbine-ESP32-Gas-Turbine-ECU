#pragma once
#include "../../system/CommandQueue.h"

// ============================================================
//  WebServer — ESPAsyncWebServer + compact REST telemetry
//
//  Runs on Core 0 (AsyncWebServer is FreeRTOS-native).
//  Static files served from LittleFS (/index.html, etc.)
//  /api/telemetry serves bounded live EngineData snapshots.
//
//  REST endpoints:
//    GET  /              → index.html
//    GET  /api/data      → live EngineData JSON snapshot
//    GET  /api/config    → current settings section from ecu_config.json
//    POST /api/config    → replace settings section in ecu_config.json
//    PATCH /api/config   → merge settings patch into ecu_config.json
//    GET  /api/hardware  → current hardware section from ecu_config.json
//    POST /api/hardware  → replace hardware section, validate, reboot
//    PATCH /api/hardware → bounded calibration or System-owned hardware patch
//    GET  /api/ecu_config  → download full hardware+settings engine file
//    POST /api/ecu_config → restore full hardware+settings engine file, reboot
//    GET  /api/log       → full event recorder log
//    GET  /api/session/list, /api/session/log, /api/session/all
//    POST /api/command   → queue OTCommand
//    POST /api/start     → queue START
//    POST /api/stop      → queue STOP (high priority)
//    POST /api/factory_reset
//    POST /api/firmware_chunk → bounded OTA firmware upload
//    POST /api/web_asset_chunk → bounded gzipped web UI asset upload
//    GET  /api/status    → mode + health summary
//    GET  /api/telemetry → compact live telemetry snapshot
// ============================================================

class WebServer {
public:
    // Prepare the workspace and recover interrupted storage updates before
    // exposing routes. A web workspace failure leaves physical control available.
    static bool begin();
    static bool prepare();
    static void startNetworking();
    static void probeStartAp();
    static void tick();
    static bool otaInProgress();
    // True while a hardware/config save has scheduled the apply-reboot.
    // Core-1 command handling must reject START in this window too — the
    // physical button and cluster serial bypass the web preflight.
    static bool rebootPending();
    static const char* startRejectReason(); // shared read-only dashboard/remote preflight

private:
    static void _setupRoutes();
};
