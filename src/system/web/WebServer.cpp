#include "LargeReadBudget.h"
#include "../UnifiedSection.h"
#include "StreamedJsonResponse.h"
#include "JsonSnapshot.h"
#include "JsonWorkspaceAllocator.h"
#include "../RecentEventLog.h"
#include "WebServer.h"
#include "../../hal/actuators/PcbPowerStage.h"
#include "../../hal/i2c/I2CDeviceManager.h"
#include "hardware_profile.h"
#include "../version.h"
#include "../Config.h"
#include "../ConfigFileTransaction.h"
#include "../HardwareConfig.h"
#include "../LiveValues.h"
#include "../DigitalInputMirror.h"
#include "../HardwareCapabilities.h"
#include "../ConfigApplyGate.h"
#include "../FeedbackRequirements.h"
#include "../pcb/PcbProfileManager.h"
#include "../OutputActivity.h"
#include "../FlightRecorder.h"
#include "../SessionLogger.h"
#include "../SessionFiles.h"
#include "../../engine/EngineData.h"
#include "../../hal/sensors/AnalogSensor.h"

// Forward-declare the specific sensor globals needed for raw-ADC telemetry.
// Defined in main.cpp via OT_DECLARE_HARDWARE — including Hardware.h here would
// drag in every sequencer/controller header and cause ODR violations.
extern AnalogLinearSensor g_sensorP1;
extern AnalogLinearSensor g_sensorP2;
extern AnalogLinearSensor g_sensorBattVolt;
extern AnalogLinearSensor g_sensorGlowCurrent;
extern AnalogLinearSensor g_sensorIgniterCurrent;
extern AnalogLinearSensor g_sensorIgniter2Current;
extern AnalogLinearSensor g_sensorOilPumpCurrent;
extern AnalogLinearSensor g_sensorFuelFlow;
#include <ESPAsyncWebServer.h>
#include <AsyncJson.h>
#include <LittleFS.h>
#include <ArduinoJson.h>
#include <WiFi.h>
#include <esp_wifi.h>
#include <esp_heap_caps.h>
#include <esp_app_desc.h>
#include <esp_system.h>
#include <ESPmDNS.h>
#include "ApTransmitGuard.h"
#include "CaptiveDns.h"
#include "PortalPage.h"
#include <Arduino.h>
#include <Update.h>
#include <lwip/tcpip.h>
#include <lwip/priv/tcp_priv.h>
#include <mbedtls/sha256.h>
#include <new>
#include <optional>

// Share the async server's default template callback setup across JSON replies.
static void sendJsonReply(AsyncWebServerRequest* req, int status, const char* body) {
    req->send(status, "application/json", body);
}

static void _sendCommandReject(AsyncWebServerRequest* req, int status, const char* reason) {
    // The shared transmit buffer is lent out during a hardware save on Classic.
    char reply[384];
    snprintf(reply, sizeof(reply),
             "{\"ok\":false,\"error\":\"%s\"}", reason ? reason : "Command rejected");
    sendJsonReply(req, status, reply);
}

static volatile bool _otaPendingRestart      = false;
static volatile bool _otaInProgress          = false;
static bool          _otaError               = false;
static AsyncWebServerRequest* _otaUploadOwner = nullptr;
static unsigned long _otaUploadLastMs        = 0;
static size_t        _otaChunkReceived       = 0;
static size_t        _otaFinalChunkOffset    = 0;
static volatile bool _assetUploadInProgress  = false;
static bool          _assetUploadError       = false;
static AsyncWebServerRequest* _assetUploadOwner = nullptr;
static File          _assetTempFile;
static uint16_t      _assetUploadMask        = 0;
static unsigned long _assetUploadLastMs      = 0;
static int8_t        _assetChunkAsset        = -1;
static size_t        _assetChunkReceived     = 0;
static int8_t        _assetLastComplete      = -1;
static size_t        _assetLastCompleteSize  = 0;
static bool          _webAssetsComplete      = false;
static AsyncWebServerRequest* _configUploadOwner = nullptr;
static File          _configUploadFile;
static bool          _configUploadError     = false;
static bool          _configUploadOwnsApplyGate = false;
static size_t        _configUploadBytes     = 0;
static unsigned long _configUploadLastMs    = 0;
static constexpr const char* CONFIG_UPLOAD_PATH = "/ecu_config.restore.tmp";
static constexpr size_t CONFIG_UPLOAD_MAX = 196608UL; // matches the boot engine-file limit
static volatile bool _hwRebootPending        = false;
static unsigned long _hwRebootScheduledMs    = 0;
static char _pendingRestartBlocker[80] = {};
static const char*   _pendingRestartReason   = nullptr;
static void _endMaintenanceWriteWindow();

static JsonDocument s_restTelemetryDoc;
// Keep each live response below a conservative Classic TCP payload. Optional
// channel groups rotate between requests so the dashboard remains complete
// without large allocations or multipart transport state.
// Leave room for the complete actionable faultDescription (up to 319 bytes).
// The former 1100-byte cap made /api/telemetry return HTTP 500 whenever a
// normal detailed startup-abort reason was present. 1400 remains below the
// usual TCP MSS while keeping the response and its allocation tightly bounded.
static constexpr size_t COMPACT_TELEMETRY_MAX = 1400;

// Observe HTTP TIME_WAIT pressure from the lwIP thread for diagnostics. Never
// abort or unlink a TIME_WAIT PCB: a delayed packet can still be in tcp_input,
// and recycling that tuple caused tcp_receive "wrong state" panics on Classic.
// Connection reuse and peer-side close policy must control pressure instead.
static volatile uint16_t s_httpTimeWaitPcbs = 0;
static volatile bool s_tcpMaintenancePending = false;

static void _maintainHttpTimeWait(void*) {
    uint16_t count = 0;
    for (tcp_pcb* pcb = tcp_tw_pcbs; pcb; pcb = pcb->next)
        if (pcb->local_port == 80) ++count;
    s_httpTimeWaitPcbs = count;
    s_tcpMaintenancePending = false;
}

static void _releaseLiveTelemetryWorkspace() {
    s_restTelemetryDoc.clear();
    s_restTelemetryDoc.shrinkToFit();
}

// LittleFS usage stats — cached by tick() every 10 s so _buildTelemetry
// is never called with a blocking filesystem operation while running inside
// the async_tcp task (would cause priority-inversion against webTask writes).
static uint32_t      s_fsTotal = 0;
static uint32_t      s_fsUsed  = 0;
static constexpr const char* FACTORY_CONFIG_PATH = "/factory_config.json";

static bool _keyInList(const char* key, const char* const* allowed, size_t count) {
    for (size_t i = 0; i < count; ++i) if (!strcmp(key, allowed[i])) return true;
    return false;
}

static bool _runtimeTuningPatchAllowed(JsonObjectConst patch) {
    static const char* const throttleKeys[] = {"ramp_up_ms", "ramp_down_ms", "idle_max_pct"};
    static const char* const limpKeys[] = {"max_throttle_pct"};
    static const char* const liveKeys[] = {"rules", "oil_loops", "calibration"};
    // Temperature limits of the afterburner stay locked with the other limits.
    static const char* const afterburnerKeys[] = {
        "torch_spike_pct", "torch_duration_ms", "lightup_pump_pct", "tot_rise_deg_c", "tot_rise_window_ms",
        "assume_ignited_ms", "flame_timeout_ms", "stabilize_ms", "pump_min_pct", "pump_max_pct",
        "main_fuel_offset_pct"
    };
    static const char* const governorKeys[] = {
        "target_rpm", "band_rpm", "kp", "pitch_kp", "pitch_ramp_sec"
    };
    static const char* const idleKeys[] = {
        "fixed_fuel_pct", "target_rpm", "target_pressure_bar", "ramp_up_ms", "ramp_down_ms",
        "deadband_rpm", "rpm_limit", "pressure_deadband_bar", "pressure_limit_bar",
        "max_multiplier", "i_gain", "i_max", "decel_enter_rpm", "decel_drop_pct",
        "lookahead_ms", "settle_band_rpm", "full_response_rpm", "trim_up_pct_s",
        "trim_down_pct_s", "learn_rate", "learn_accel_max",
        "pressure_decel_enter_bar", "pressure_settle_band_bar",
        "pressure_full_response_bar", "pressure_learn_rate_max_bar_s"
    };
    for (JsonPairConst section : patch) {
        const char* name = section.key().c_str();
        if (!section.value().is<JsonObjectConst>()) return false;
        const char* const* keys = nullptr;
        size_t count = 0;
        if (!strcmp(name, "throttle")) {
            keys = throttleKeys; count = sizeof(throttleKeys) / sizeof(throttleKeys[0]);
        } else if (!strcmp(name, "limp_mode")) {
            keys = limpKeys; count = 1;
        } else if (!strcmp(name, "afterburner")) {
            keys = afterburnerKeys; count = sizeof(afterburnerKeys) / sizeof(afterburnerKeys[0]);
        } else if (!strcmp(name, "live")) {
            keys = liveKeys; count = sizeof(liveKeys) / sizeof(liveKeys[0]);
        } else if (!strcmp(name, "governor")) {
            keys = governorKeys; count = sizeof(governorKeys) / sizeof(governorKeys[0]);
        } else if (!strcmp(name, "dynamic_idle")) {
            keys = idleKeys; count = sizeof(idleKeys) / sizeof(idleKeys[0]);
        } else return false;
        for (JsonPairConst value : section.value().as<JsonObjectConst>())
            if (!_keyInList(value.key().c_str(), keys, count) ||
                (keys != liveKeys && (value.value().is<JsonObjectConst>() || value.value().is<JsonArrayConst>())))
                return false;
    }
    return patch.size() > 0;
}

// Settings may change in RUNNING only after the user allowed it for this run,
// or with Developer Mode.
// Accepted live changes of one run, comma separated (network task only).
static String s_liveChanges;
static uint32_t s_liveChangesRun = 0;

static bool _liveTuningOpen(const EngineData& ed) {
    return ed.mode == SysMode::RUNNING && (ed.devMode || ed.liveTuning);
}

static bool _runtimeGovernorAuthorityPreserved(JsonObjectConst patch) {
    JsonVariantConst requested = patch["governor"]["pitch_kp"];
    if (requested.isNull()) return true;
    const auto& hw = HardwareConfig::instance();
    const bool twoPositionPitch = hw.hasPropPitch && hw.propPitchType == 2;
    const bool oldUsesPitch = hw.hasPropPitch &&
                              (twoPositionPitch || Config::governorPitchKp > 0.0f);
    const bool newUsesPitch = hw.hasPropPitch &&
                              (twoPositionPitch || requested.as<float>() > 0.0f);
    return oldUsesPitch == newUsesPitch;
}

// TX is reserved before Wi-Fi starts. Classic also reserves its 16 KiB RX
// workspace so saves do not depend on a large late allocation. On S3, a large
// registry's JSON tree can otherwise coexist with an idle 24 KiB RX buffer and
// consume the Wi-Fi reserve. S3 claims RX only for an actual transfer and frees
// it after that owner's final copy/parse; failed claims remain explicit 503s.
#if defined(CONFIG_IDF_TARGET_ESP32S3)
// S3 registry capacity is 24 inputs. A legal all-analog layout with six-point
// calibration tables can exceed 16 KiB on upload. Keep that receive capacity,
// but do not permanently reserve the same oversized transmit buffer: ordinary
// API documents fit 16 KiB and GET /api/hardware already has a chunked
// ArduinoJson fallback for exceptional legal profiles. The recovered 8 KiB is
// internal DRAM needed by Wi-Fi/AsyncTCP after long navigation and HIL runs.
using WebRxBuffer = char[24576];
using WebTxBuffer = char[16384];
#else
using WebRxBuffer = char[16384];
// Classic's legal upload envelope still needs 16 KiB, but its ordinary API
// documents fit 12 KiB. Oversized Hardware GETs already use the chunked JSON
// fallback. Returning this 4 KiB to internal DRAM keeps a valid hardware POST
// parseable after normal navigation/config activity instead of making success
// depend on a freshly rebooted heap.
using WebTxBuffer = char[12288];
#endif
static WebRxBuffer* g_webRxStorage = nullptr;
static WebTxBuffer* g_webTxStorage = nullptr;
#define g_webRxBuf (*g_webRxStorage)
#define g_webTxBuf (*g_webTxStorage)
static size_t g_webRxLen     = 0;
// Usually the whole buffer. Smaller only while a Classic request had to accept
// a reduced block because no full one was free.
static size_t g_webRxCapacity = sizeof(WebRxBuffer);
static bool   g_webRxOverflow = false;
static AsyncWebServerRequest* g_webRxOwner = nullptr;
static unsigned long g_webRxClaimMs = 0;
// A large read-only response may borrow this otherwise-idle request buffer.
// Do not let the normal stale-upload timeout reclaim it mid-response.
static bool g_webRxResponseLease = false;
static portMUX_TYPE s_webRxMux = portMUX_INITIALIZER_UNLOCKED;
#if defined(OT_PLATFORM_ESP32)
static bool s_backgroundRxLoan = false;
#endif

static WebRxBuffer* _allocateWebRxStorage(size_t bytes = sizeof(WebRxBuffer)) {
    return static_cast<WebRxBuffer*>(
        heap_caps_malloc(bytes, MALLOC_CAP_8BIT | MALLOC_CAP_INTERNAL));
}

// ESP.getFreeHeap() and ESP.getMaxAllocHeap() also count Classic instruction
// RAM, about 39 KB that cannot hold a buffer. Limits that protect data memory
// must use these figures.
static size_t _freeDataHeap() {
    return heap_caps_get_free_size(MALLOC_CAP_8BIT | MALLOC_CAP_INTERNAL);
}
static size_t _largestDataBlock() {
    return heap_caps_get_largest_free_block(MALLOC_CAP_8BIT | MALLOC_CAP_INTERNAL);
}

// Flash-backed log responses are intentionally single-reader. Several clients
// building heap-backed history responses at once can exhaust async_tcp buffers
// and trip the web-task watchdog. Telemetry remains fully multi-client.
static portMUX_TYPE s_logReadMux = portMUX_INITIALIZER_UNLOCKED;
static AsyncWebServerRequest* s_logReadOwner = nullptr;
static unsigned long s_logReadClaimMs = 0;

static bool _claimLogRead(AsyncWebServerRequest* req) {
    bool claimed = false;
    portENTER_CRITICAL(&s_logReadMux);
    if (!s_logReadOwner || millis() - s_logReadClaimMs > 30000UL) {
        s_logReadOwner = req;
        s_logReadClaimMs = millis();
        claimed = true;
    }
    portEXIT_CRITICAL(&s_logReadMux);
    return claimed;
}

static void _releaseLogRead(AsyncWebServerRequest* req) {
    portENTER_CRITICAL(&s_logReadMux);
    if (s_logReadOwner == req) s_logReadOwner = nullptr;
    portEXIT_CRITICAL(&s_logReadMux);
}

static bool _gateLogRead(AsyncWebServerRequest* req) {
    if (_claimLogRead(req)) return true;
    _sendCommandReject(req, 429, "Another log view or download is in progress; retry shortly");
    return false;
}

// Use the reserved buffer for CSV generation and detect every short write.
class BoundedCsvPrint final : public Print {
public:
    BoundedCsvPrint(char* data, size_t capacity) : data_(data), capacity_(capacity) {}
    size_t write(uint8_t value) override {
        if (size_ >= capacity_) { failed_ = true; return 0; }
        data_[size_++] = static_cast<char>(value);
        return 1;
    }
    size_t size() const { return size_; }
    bool failed() const { return failed_; }
private:
    char* data_;
    size_t capacity_;
    size_t size_ = 0;
    bool failed_ = false;
};

static void _printCsvField(Print& out, const char* value) {
    const char* p = value ? value : "";
    out.print('"');
    if (*p == '=' || *p == '+' || *p == '-' || *p == '@') out.print('\'');
    for (; *p; ++p) {
        if (*p == '"') out.print("\"\"");
        else if (*p == '\r' || *p == '\n') out.print(' ');
        else out.print(*p);
    }
    out.print('"');
}

static void _mergeJsonObject(JsonObject dst, JsonObjectConst patch, const char* excludedKey = nullptr) {
    for (JsonPairConst kv : patch) {
        if (excludedKey && strcmp(kv.key().c_str(), excludedKey) == 0) continue;
        JsonVariantConst src = kv.value();
        if (src.is<JsonObjectConst>()) {
            JsonVariant nestedVariant = dst[kv.key()];
            JsonObject nested = nestedVariant.is<JsonObject>()
                ? nestedVariant.as<JsonObject>()
                : nestedVariant.to<JsonObject>();
            _mergeJsonObject(nested, src.as<JsonObjectConst>());
        } else if (src.is<JsonArrayConst>()) {
            // Arrays are replacement values, including an explicitly empty
            // array. Assigning a collection variant over an existing array can
            // retain the old collection in ArduinoJson; remove the destination
            // member first so PATCH {"rules":[]} reliably clears all rules.
            dst.remove(kv.key());
            dst[kv.key()].set(src);
        } else {
            dst[kv.key()] = src;
        }
    }
}

// `needed` is the most the caller will store. On Classic a save lends the
// buffer to the heap, and a small allocation can then settle in the gap and
// keep a full 16 KiB block from forming again. An ordinary save must still
// work, so fall back to a block of the size this request needs.
static bool _claimWebRx(AsyncWebServerRequest* req, size_t index,
                        bool reportConflict = true,
                        size_t needed = sizeof(WebRxBuffer)) {
    WebRxBuffer* candidate = nullptr;
    size_t candidateCapacity = sizeof(WebRxBuffer);
    if (index == 0) {
        portENTER_CRITICAL(&s_webRxMux);
#if defined(OT_PLATFORM_ESP32)
        const bool needsStorage = !g_webRxStorage && !s_backgroundRxLoan;
#else
        const bool needsStorage = !g_webRxStorage;
#endif
        portEXIT_CRITICAL(&s_webRxMux);
        if (needsStorage) candidate = _allocateWebRxStorage();
#if defined(OT_PLATFORM_ESP32)
        if (needsStorage && !candidate && needed < sizeof(WebRxBuffer)) {
            candidateCapacity = max(needed, size_t(1024));   // also holds error replies
            candidate = _allocateWebRxStorage(candidateCapacity);
        }
#endif
    }
    bool claimed = false;
    portENTER_CRITICAL(&s_webRxMux);
    if (index == 0) {
        // Page navigation can abandon a large read response before its final
        // fill/destructor. A new same-tab read must supersede that response
        // immediately; otherwise the destination page receives a conflict and
        // remains at Loading even though the ECU is healthy. The old response
        // observes the owner change and terminates, while its late destructor
        // cannot release the newer claimant. Multi-chunk writes retain their
        // bounded 10 s ownership window and may never be pre-empted.
        const bool uploadInProgress = g_webRxOwner && !g_webRxResponseLease &&
            (millis() - g_webRxClaimMs) < 10000UL;
#if defined(OT_PLATFORM_ESP32)
        if (s_backgroundRxLoan || uploadInProgress) {
#else
        if (uploadInProgress) {
#endif
            portEXIT_CRITICAL(&s_webRxMux);
            if (candidate) heap_caps_free(candidate);
            if (reportConflict) {
                _sendCommandReject(req, 409, "Another configuration transfer is in progress");
            }
            return false;
        }
        if (!g_webRxStorage && candidate) {
            g_webRxStorage = candidate;
            g_webRxCapacity = candidateCapacity;
            candidate = nullptr;
        }
        if (!g_webRxStorage) {
            portEXIT_CRITICAL(&s_webRxMux);
            if (candidate) heap_caps_free(candidate);
            if (reportConflict) {
                _sendCommandReject(req, 503, "Not enough free memory for this transfer. Close other ECU pages and retry. If it fails again, restart the ECU.");
            }
            return false;
        }
        g_webRxOwner = req;
        g_webRxClaimMs = millis();
        g_webRxLen = 0;
        g_webRxOverflow = false;
        g_webRxResponseLease = false;
    }
    claimed = g_webRxOwner == req;
    portEXIT_CRITICAL(&s_webRxMux);
    if (candidate) heap_caps_free(candidate);
    return claimed;
}

static bool _appendWebRx(AsyncWebServerRequest* req, const uint8_t* data,
                         size_t len, size_t index, size_t total) {
    if (!_claimWebRx(req, index, true, total < sizeof(WebRxBuffer) ? total + 1 : sizeof(WebRxBuffer)))
        return false;
    portENTER_CRITICAL(&s_webRxMux);
    if (g_webRxLen + len < g_webRxCapacity) {
        memcpy(g_webRxBuf + g_webRxLen, data, len);
        g_webRxLen += len;
    } else {
        g_webRxOverflow = true;
    }
    g_webRxClaimMs = millis();
    portEXIT_CRITICAL(&s_webRxMux);
    return true;
}

// Commands never use the shared transfer buffer. Classic lends that buffer to a
// running save, and an output OFF command must not be refused meanwhile. A
// command normally arrives in one piece and is read in place. A split one is
// collected in the request itself, which frees it with the request.
static const char* _collectCommandBody(AsyncWebServerRequest* req, const uint8_t* data,
                                       size_t len, size_t index, size_t total) {
    static constexpr size_t MAX_COMMAND_BYTES = 1024;
    if (total > MAX_COMMAND_BYTES || len > total || index > total - len) {
        if (index == 0) _sendCommandReject(req, 400, "request too large");
        return nullptr;
    }
    if (index == 0 && len == total) return reinterpret_cast<const char*>(data);
    if (index == 0) {
        req->_tempObject = malloc(total);
        if (!req->_tempObject)
            _sendCommandReject(req, 503, "Not enough memory for this command. Try again.");
    }
    if (!req->_tempObject) return nullptr;
    char* body = static_cast<char*>(req->_tempObject);
    memcpy(body + index, data, len);
    return index + len == total ? body : nullptr;
}

static void _releaseWebRx(AsyncWebServerRequest* req) {
    WebRxBuffer* released = nullptr;
    portENTER_CRITICAL(&s_webRxMux);
    if (g_webRxOwner == req) {
        g_webRxOwner = nullptr;
        g_webRxResponseLease = false;
        g_webRxLen = 0;
        g_webRxOverflow = false;
        // S3 never keeps the buffer between requests. Classic keeps a full one
        // and returns a reduced one so that a full block can form again.
#if !defined(OT_PLATFORM_ESP32S3)
        if (g_webRxCapacity < sizeof(WebRxBuffer))
#endif
        {
            released = g_webRxStorage;
            g_webRxStorage = nullptr;
            g_webRxCapacity = sizeof(WebRxBuffer);
        }
    }
    portEXIT_CRITICAL(&s_webRxMux);
    if (released) heap_caps_free(released);
}

#if defined(OT_PLATFORM_ESP32)
// Give the idle buffer to the network when page loads use up the heap. Saves
// allocate it again when they need it.
static void _lendIdleWebRx() {
    WebRxBuffer* storage = nullptr;
    portENTER_CRITICAL(&s_webRxMux);
    if (g_webRxStorage && !g_webRxOwner && !s_backgroundRxLoan) {
        storage = g_webRxStorage;
        g_webRxStorage = nullptr;
        g_webRxCapacity = sizeof(WebRxBuffer);
    }
    portEXIT_CRITICAL(&s_webRxMux);
    if (storage) heap_caps_free(storage);
}

// Take the full buffer back as soon as the heap allows it again.
static void _restoreIdleWebRx() {
    portENTER_CRITICAL(&s_webRxMux);
    const bool missing = !g_webRxStorage && !g_webRxOwner && !s_backgroundRxLoan;
    portEXIT_CRITICAL(&s_webRxMux);
    if (!missing) return;
    WebRxBuffer* storage = _allocateWebRxStorage();
    if (!storage) return;
    portENTER_CRITICAL(&s_webRxMux);
    if (!g_webRxStorage && !g_webRxOwner && !s_backgroundRxLoan) {
        g_webRxStorage = storage;
        g_webRxCapacity = sizeof(WebRxBuffer);
        storage = nullptr;
    }
    portEXIT_CRITICAL(&s_webRxMux);
    if (storage) heap_caps_free(storage);
}
#endif

static bool _outputsActiveForOta() {
    return OutputActivity::anyPhysicalDemand(false);
}

static const char* const WEB_ASSETS[] = {
    "app.js.gz", "calibration.html.gz", "controllers.html.gz", "hardware.html.gz",
    "index.html.gz", "log.html.gz", "sequence.html.gz", "style.css.gz",
    "system.html.gz", "tools.html.gz", "theme.js.gz", "ui_dialog.js.gz"
};
static constexpr uint16_t WEB_ASSET_COUNT = sizeof(WEB_ASSETS) / sizeof(WEB_ASSETS[0]);
static constexpr uint16_t WEB_ASSET_ALL = (1u << WEB_ASSET_COUNT) - 1u;
static constexpr const char* WEB_ASSET_MARKER = "/.assets_complete";
static constexpr const char* WEB_ASSET_MARKER_BACKUP = "/.assets_complete.backup";

static bool _webAssetDigest(char hex[65]) {
    mbedtls_sha256_context ctx;
    mbedtls_sha256_init(&ctx);
    if (mbedtls_sha256_starts(&ctx, 0) != 0) { mbedtls_sha256_free(&ctx); return false; }
    uint8_t buffer[512];
    for (uint16_t i = 0; i < WEB_ASSET_COUNT; ++i) {
        String path = "/";
        path += WEB_ASSETS[i];
        File file = LittleFS.open(path, "r");
        if (!file || file.size() < 2) { if (file) file.close(); mbedtls_sha256_free(&ctx); return false; }
        mbedtls_sha256_update(&ctx, reinterpret_cast<const uint8_t*>(WEB_ASSETS[i]), strlen(WEB_ASSETS[i]));
        size_t read = 0;
        uint8_t slices = 0;
        while ((read = file.read(buffer, sizeof(buffer))) > 0) {
            mbedtls_sha256_update(&ctx, buffer, read);
            // This function also runs after a maintenance upload, on the
            // async-network task. Verifying a full Classic page generation is
            // hundreds of KiB; yield periodically instead of monopolising the
            // core through every flash read and SHA update.
            if (++slices >= 16) {
                slices = 0;
                vTaskDelay(1);
            }
        }
        file.close();
    }
    uint8_t digest[32];
    if (mbedtls_sha256_finish(&ctx, digest) != 0) { mbedtls_sha256_free(&ctx); return false; }
    mbedtls_sha256_free(&ctx);
    for (size_t i = 0; i < sizeof(digest); ++i) snprintf(hex + i * 2, 3, "%02x", digest[i]);
    hex[64] = '\0';
    return true;
}

static bool _writeWebAssetMarker() {
    char digest[65];
    if (!_webAssetDigest(digest)) return false;
    File marker = LittleFS.open(WEB_ASSET_MARKER, "w");
    const bool ok = marker && marker.print(digest) == 64;
    if (marker) marker.close();
    return ok;
}

static bool _verifyWebAssetMarker(const char* path = WEB_ASSET_MARKER) {
    File marker = LittleFS.open(path, "r");
    if (!marker) return false;
    String expected = marker.readStringUntil('\n');
    marker.close();
    expected.trim();
    char actual[65];
    return expected.length() == 64 && _webAssetDigest(actual) && expected.equals(actual);
}

static bool _maintenanceUploadInProgress() {
    return _otaInProgress || _assetUploadInProgress || (_configUploadOwner != nullptr);
}

static bool _rejectMaintenanceConflict(AsyncWebServerRequest* req, bool commandEnvelope = false) {
    if (!_maintenanceUploadInProgress()) return false;
    sendJsonReply(req, 423, commandEnvelope
        ? "{\"ok\":false,\"error\":\"Maintenance upload in progress\"}"
        : "{\"error\":\"maintenance upload in progress\"}");
    return true;
}

// FAULT is the boot-time config-integrity state (profile mismatch / config load
// failure): a light lockout where only START is blocked. Every other STANDBY
// gate treats FAULT as standby-like so the user can repair the ECU — mirrors
// handleCommand()'s standbyLike in main.cpp.
static bool _isStandbyLike(SysMode mode) {
    return mode == SysMode::STANDBY || mode == SysMode::FAULT;
}

static uint16_t _activeAssetResponses();

// Read by the patched ESPAsyncWebServer response loop (pio_s3_dynconfig.py).
// Several pages at once each hold their segments, so they slow down earlier.
bool openTurbinePacePages() {
    if (!_isStandbyLike(EngineData::instance().mode)) return true;
    const size_t freeHeap = _freeDataHeap();
    return freeHeap < 16384 || (freeHeap < 24576 && _activeAssetResponses() > 2);
}

// Establish maintenance ownership under the same gate used by START.
static bool _claimIdleMaintenance() {
    if (!ConfigApplyGate::tryBeginWebWrite()) return false;
    if (_isStandbyLike(EngineData::instance().mode) && !_outputsActiveForOta() && !_hwRebootPending)
        return true;
    ConfigApplyGate::release();
    return false;
}

static bool _awaitConfigApply(uint32_t generation, bool& succeeded) {
    const uint32_t started = millis();
    while (millis() - started < 500UL) {
        if (ConfigApplyGate::completion(generation, succeeded)) return true;
        delay(1);
    }
    return ConfigApplyGate::completion(generation, succeeded);
}

static void _sendApplyAcknowledgement(AsyncWebServerRequest* req, uint32_t generation,
                                      bool deferred = false) {
    char reply[170];
    snprintf(reply, sizeof(reply), deferred
        ? "{\"ok\":true,\"saved\":false,\"persist\":\"deferred_until_safe\",\"applying\":true,\"live_now\":false,\"apply_generation\":%lu,\"apply_boot\":%lu}"
        : "{\"ok\":true,\"saved\":true,\"applying\":true,\"apply_generation\":%lu,\"apply_boot\":%lu}",
        (unsigned long)generation, (unsigned long)EngineData::instance().bootCount);
    sendJsonReply(req, 200, reply);
}

static bool _isStandbyToolCommand(OTCommand cmd) {
    switch (cmd) {
        case OTCommand::FUEL_PRIME:
        case OTCommand::OIL_PRIME:
        case OTCommand::IGN_TEST:
        case OTCommand::IGN2_TEST:
        case OTCommand::START_TEST:
        case OTCommand::PULSED_STARTER_ASSIST_TEST:
        case OTCommand::FUEL_SOL_TEST:
        case OTCommand::IDLE_TEST:
        case OTCommand::SET_OIL_DEMAND:
        case OTCommand::SET_OIL_PCT:
        case OTCommand::SET_OIL_CAL_PCT:
        case OTCommand::PRESSURE_CAL_PUMP:
        case OTCommand::SET_THROTTLE_PCT:
        case OTCommand::EXTRA_COOLDOWN:
        case OTCommand::CLEAR_LOG:
        case OTCommand::CLEAR_FAULT:
        case OTCommand::OIL_SCAV_TEST:
        case OTCommand::COOL_FAN_TEST:
        case OTCommand::AIRSTARTER_TEST:
        case OTCommand::BLEED_VALVE_TEST:
        case OTCommand::GLOW_TEST:
        case OTCommand::FUEL_PUMP2_TEST:
        case OTCommand::AB_SOL_TEST:
        case OTCommand::AB_PUMP_TEST:
        case OTCommand::STARTER_EN_TEST:
        case OTCommand::PROP_PITCH_TEST:
        case OTCommand::REGISTRY_OUTPUT_TEST:
            return true;
        default:
            return false;
    }
}

static bool _startsTimedActuatorTest(const OTPacket& pkt) {
    switch (pkt.cmd) {
        case OTCommand::FUEL_PRIME:
        case OTCommand::OIL_PRIME:
        case OTCommand::IGN_TEST:
        case OTCommand::IGN2_TEST:
        case OTCommand::START_TEST:
        case OTCommand::PULSED_STARTER_ASSIST_TEST:
        case OTCommand::FUEL_SOL_TEST:
        case OTCommand::IDLE_TEST:
        case OTCommand::OIL_SCAV_TEST:
        case OTCommand::COOL_FAN_TEST:
        case OTCommand::AIRSTARTER_TEST:
        case OTCommand::BLEED_VALVE_TEST:
        case OTCommand::GLOW_TEST:
        case OTCommand::FUEL_PUMP2_TEST:
        case OTCommand::AB_SOL_TEST:
        case OTCommand::AB_PUMP_TEST:
        case OTCommand::STARTER_EN_TEST:
        case OTCommand::PROP_PITCH_TEST:
        case OTCommand::REGISTRY_OUTPUT_TEST:
            return true;
        case OTCommand::EXTRA_COOLDOWN:
            return pkt.iParam > 0;
        default:
            return false;
    }
}

static bool _mayEnergizeOutput(const OTPacket& pkt) {
    switch (pkt.cmd) {
        case OTCommand::SERVO_CAL_PULSE:
        case OTCommand::SET_OIL_DEMAND:
        case OTCommand::SET_OIL_CAL_PCT:
        case OTCommand::PRESSURE_CAL_PUMP: return pkt.fParam > 0.0f;
        case OTCommand::SET_OIL_PCT:
        case OTCommand::SET_THROTTLE_PCT:
            return (pkt.fParam != 0.0f ? pkt.fParam : float(pkt.iParam)) > 0.0f;
        case OTCommand::FUEL_PRIME:
        case OTCommand::OIL_PRIME:
        case OTCommand::IGN_TEST:
        case OTCommand::IGN2_TEST:
        case OTCommand::START_TEST:
        case OTCommand::PULSED_STARTER_ASSIST_TEST:
        case OTCommand::FUEL_SOL_TEST:
        case OTCommand::IDLE_TEST:
        case OTCommand::AB_FIRE:
        case OTCommand::OIL_SCAV_TEST:
        case OTCommand::COOL_FAN_TEST:
        case OTCommand::AIRSTARTER_TEST:
        case OTCommand::BLEED_VALVE_TEST:
        case OTCommand::GLOW_TEST:
        case OTCommand::FUEL_PUMP2_TEST:
        case OTCommand::AB_SOL_TEST:
        case OTCommand::AB_PUMP_TEST:
        case OTCommand::STARTER_EN_TEST:
        case OTCommand::PROP_PITCH_TEST:
        case OTCommand::REGISTRY_OUTPUT_TEST:
            return true;
        case OTCommand::EXTRA_COOLDOWN:
            return pkt.iParam > 0;
        default:
            return false;
    }
}

static const char* _missingHardwareForCommand(const OTPacket& pkt) {
    switch (pkt.cmd) {
        case OTCommand::FUEL_PRIME:
        case OTCommand::FUEL_SOL_TEST: return HardwareConfig::hasFuelSol ? nullptr : "Fuel solenoid is not configured";
        case OTCommand::OIL_PRIME:
        case OTCommand::SET_OIL_PCT:
        case OTCommand::SET_OIL_CAL_PCT:
        case OTCommand::SET_OIL_DEMAND: return HardwareConfig::hasOilPump ? nullptr : "Oil pump is not configured";
        case OTCommand::SET_THROTTLE_PCT: return HardwareConfig::hasThrottle ? nullptr : "Throttle output is not configured";
        case OTCommand::PRESSURE_CAL_PUMP: {
            const auto& registry = HardwareConfig::channelRegistry;
            if (pkt.iParam < 0 || pkt.iParam >= registry.outputCount ||
                !ChannelRegistry::isPressureCalibrationPump(registry.outputs[pkt.iParam]))
                return "Select a configured pump output";
            const auto& pump = registry.outputs[pkt.iParam];
            if (pkt.fParam > 0.0f && pump.driver == ChannelRegistry::I2cRelay &&
                !I2CDeviceManager::channelAvailable(pump))
                return "Selected pump output is unavailable";
            return nullptr;
        }
        case OTCommand::IGN_TEST: return HardwareConfig::hasIgniter ? nullptr : "Igniter 1 is not configured";
        case OTCommand::IGN2_TEST: return HardwareConfig::hasIgniter2 ? nullptr : "secondary igniter is not configured";
        case OTCommand::START_TEST: return HardwareConfig::hasStarter ? nullptr : "Starter is not configured";
        case OTCommand::IDLE_TEST: return HardwareConfig::hasThrottle ? nullptr : "Throttle output is not configured";
        case OTCommand::OIL_SCAV_TEST: return HardwareConfig::hasOilScavengePump ? nullptr : "Oil scavenge pump is not configured";
        case OTCommand::COOL_FAN_TEST: return HardwareConfig::hasCoolFan ? nullptr : "Cooling fan is not configured";
        case OTCommand::AIRSTARTER_TEST: return HardwareConfig::hasAirstarterSol ? nullptr : "Airstarter solenoid is not configured";
        case OTCommand::BLEED_VALVE_TEST: return HardwareConfig::hasBleedValve ? nullptr : "Bleed valve is not configured";
        case OTCommand::GLOW_TEST:
            if (pkt.iParam < 0 || pkt.iParam > 2) return "Invalid glow-test selection";
            if (!HardwareConfig::hasGlowPlug) return "Glow plug is not configured";
            return pkt.iParam == 2 && (HardwareConfig::glowPlugType != 2 || HardwareConfig::wetGlowFuelPin < 0)
                ? "Wet-glow fuel output is not configured" : nullptr;
        case OTCommand::FUEL_PUMP2_TEST: return HardwareConfig::hasFuelPump2 ? nullptr : "Secondary / auxiliary fuel pump is not configured";
        case OTCommand::AB_SOL_TEST:
            return (HardwareConfig::hasAfterburner && HardwareConfig::hasAbSol) ? nullptr : "Afterburner solenoid is not configured";
        case OTCommand::AB_PUMP_TEST:
            return (HardwareConfig::hasAfterburner && HardwareConfig::hasAbPump) ? nullptr : "Afterburner pump is not configured";
        case OTCommand::STARTER_EN_TEST: return HardwareConfig::hasStarterEn ? nullptr : "Starter enable output is not configured";
        case OTCommand::PROP_PITCH_TEST: return HardwareConfig::hasPropPitch ? nullptr : "Prop pitch actuator is not configured";
        case OTCommand::REGISTRY_OUTPUT_TEST: {
            if (pkt.iParam < 0 || pkt.iParam >= HardwareConfig::channelRegistry.outputCount)
                return "Output is not configured";
            const auto& c = HardwareConfig::channelRegistry.outputs[pkt.iParam];
            const bool physicalEndpoint =
                c.driver == ChannelRegistry::I2cRelay
                    ? I2CDeviceManager::channelAvailable(c)
                    : c.pin >= 0;
            if (!c.installed || !physicalEndpoint ||
                HardwareConfig::channelRegistry.ownsCoreOutput(c) ||
                HardwareConfig::channelRegistry.boundToCoreOutput(c))
                return "Output is not testable";
            return nullptr;
        }
        case OTCommand::TOGGLE_DYNAMIC_IDLE:
            return HardwareConfig::hasDynamicIdle ? nullptr : "Dynamic Idle is not enabled in hardware";
        case OTCommand::TOGGLE_LIMP_MODE:
            return HardwareConfig::hasThrottle ? nullptr : "Limp Mode requires a throttle output";
        case OTCommand::PULSED_STARTER_ASSIST_TEST:
            return (Config::starterAssistEnabled && HardwareConfig::hasStarter &&
                    HardwareConfig::starterType != 2 && HardwareConfig::hasN1Rpm)
                ? nullptr : "Pulsed Starter Assist requires its Config enable, a proportional starter, and N1 feedback";
        case OTCommand::AB_FIRE:
        case OTCommand::AB_STOP:
            return HardwareConfig::hasAfterburner ? nullptr : "Afterburner is not configured";
        default:
            return nullptr;
    }
}

static const char* _commandPreflightRejectReason(const OTPacket& pkt) {
    const auto& ed = EngineData::instance();
    // tick() will call ESP.restart() unconditionally once the window elapses —
    // never begin a new actuator action that a reboot would interrupt mid-stream.
    // AB_STOP stays allowed: it only de-energizes outputs.
    if (_hwRebootPending && pkt.cmd != OTCommand::AB_STOP) {
        return "ECU is rebooting to apply a saved configuration. Reconnect and retry.";
    }
    const bool servoPulse = pkt.cmd == OTCommand::SERVO_CAL_PULSE;
    if (servoPulse && pkt.fParam == 0) return nullptr;
    if (servoPulse && (ed.mode != SysMode::STANDBY ||
        (ed.servoCalibrationOutput != pkt.iParam && _outputsActiveForOta())))
        return "ESC calibration needs idle outputs in STANDBY.";
    const bool energizing = _mayEnergizeOutput(pkt);
    if (pkt.cmd == OTCommand::PRESSURE_CAL_PUMP && energizing && ed.mode != SysMode::STANDBY)
        return "Pump-assisted pressure calibration requires STANDBY";
    if (pkt.cmd == OTCommand::PRESSURE_CAL_PUMP && energizing &&
        (ed.standbyOilFeedActive || ed.dryOilStopActive || ed.recoveryLockout))
        return "A protection is active. Wait until it releases the outputs.";
    if (energizing && (!Config::profileMatch || ed.configLocked || ed.configStorageFault))
        return "Cannot energize tools until the ECU configuration is repaired.";
    if (const char* hw = _missingHardwareForCommand(pkt)) return hw;
    if (energizing && ed.stopSwitchActive)
        return "Cannot energize tools while the STOP input is active. Release STOP first.";
    if (energizing && ed.stopSwitchConfigured && !ed.stopSwitchHealthy)
        return "Cannot energize tools because the configured STOP input is unavailable. Check its wiring or device.";
    // The ECU core drops output commands while settings or records are being
    // written. Say so here instead of accepting a command that will not run.
    if (energizing && _isStandbyLike(ed.mode) && ConfigApplyGate::busy())
        return "ECU is saving. Try again in a moment.";
    if (_isStandbyToolCommand(pkt.cmd) && !_isStandbyLike(ed.mode)) {
        return "Command is only available in STANDBY or FAULT";
    }
    if (_startsTimedActuatorTest(pkt) && _outputsActiveForOta()) {
        return "Another actuator output is already active";
    }
    if (pkt.cmd == OTCommand::CLEAR_FAULT && ed.dryOilStopActive)
        return "The protected oil-pump coast window is still active";
    if (pkt.cmd == OTCommand::EXTRA_COOLDOWN && pkt.iParam > 0) {
        const bool ecUseStarter = HardwareConfig::hasStarter && Config::extraStarterPct > 0;
        const bool ecUseOil = HardwareConfig::hasOilPump && Config::extraOilPct > 0;
        const bool ecUseScavenge = HardwareConfig::hasOilScavengePump && Config::extraScavengePct > 0;
        const bool ecUseFan = HardwareConfig::hasCoolFan && Config::extraFanPct > 0;
        if (!ecUseStarter && !ecUseOil && !ecUseScavenge && !ecUseFan) {
            return "No fitted cooldown actuator is enabled";
        }
    }
    if (pkt.cmd == OTCommand::TOGGLE_DEV_MODE && !_isStandbyLike(ed.mode)) {
        return "Developer Mode can only be changed in STANDBY or FAULT";
    }
    if (pkt.cmd == OTCommand::SET_LIVE_TUNING && ed.mode != SysMode::RUNNING) {
        return "Live tuning is available only while the engine is running";
    }
    if (pkt.cmd == OTCommand::TOGGLE_BENCH_MODE) {
        if (!_isStandbyLike(ed.mode)) return "Bench Mode can only be changed in STANDBY or FAULT";
        if (!ed.devMode) return "Enable Developer Mode before Bench Mode";
    }
    if (pkt.cmd == OTCommand::TOGGLE_SAFETY_CHECKS) {
        if (!_isStandbyLike(ed.mode)) return "Safety bypass can only be changed in STANDBY or FAULT";
        if (!ed.devMode || !ed.benchMode) return "Enable Developer Mode and Bench Mode before safety bypass";
    }
    if ((pkt.cmd == OTCommand::TOGGLE_DYNAMIC_IDLE || pkt.cmd == OTCommand::TOGGLE_LIMP_MODE)
        && !(_isStandbyLike(ed.mode) || ed.mode == SysMode::RUNNING)) {
        return "Command is only available in STANDBY or RUNNING";
    }
    if (pkt.cmd == OTCommand::AB_FIRE) {
        if (ed.mode != SysMode::RUNNING) return "Afterburner can only be fired while RUNNING";
        if (ed.limpMode)
            return "Afterburner is disabled while reduced-power mode is active";
        if (HardwareConfig::abTriggerSource != 0) {
            return "Manual FIRE is only available when AB trigger source is Manual command only";
        }
        if (HardwareConfig::abRequiresArmSwitch && !ed.abArmSwitchOn) {
            return "Afterburner arm switch is not active";
        }
        if (!HardwareConfig::hasAbSol && !HardwareConfig::hasAbPump) {
            return "Afterburner fuel output is not configured";
        }
        if (!(ed.abMode == ABMode::Off || ed.abMode == ABMode::Fault)) {
            return "Afterburner is already active or shutting down";
        }
    }
    return nullptr;
}

struct CommandName {
    const char* text;
    OTCommand command;
};

static bool _parseCommandName(const char* text, OTCommand& command) {
    static constexpr CommandName names[] = {
        {"FUEL_PRIME", OTCommand::FUEL_PRIME},
        {"OIL_PRIME", OTCommand::OIL_PRIME},
        {"IGN_TEST", OTCommand::IGN_TEST},
        {"IGN2_TEST", OTCommand::IGN2_TEST},
        {"START_TEST", OTCommand::START_TEST},
        {"FUEL_SOL_TEST", OTCommand::FUEL_SOL_TEST},
        {"IDLE_TEST", OTCommand::IDLE_TEST},
        {"TOGGLE_DYNAMIC_IDLE", OTCommand::TOGGLE_DYNAMIC_IDLE},
        {"TOGGLE_LIMP_MODE", OTCommand::TOGGLE_LIMP_MODE},
        {"TOGGLE_DEV_MODE", OTCommand::TOGGLE_DEV_MODE},
        {"SET_LIVE_TUNING", OTCommand::SET_LIVE_TUNING},
        {"TOGGLE_SAFETY_CHECKS", OTCommand::TOGGLE_SAFETY_CHECKS},
        {"TOGGLE_BENCH_MODE", OTCommand::TOGGLE_BENCH_MODE},
        {"SET_OIL_PCT", OTCommand::SET_OIL_PCT},
        {"SET_OIL_CAL_PCT", OTCommand::SET_OIL_CAL_PCT},
        {"PRESSURE_CAL_PUMP", OTCommand::PRESSURE_CAL_PUMP},
        {"SERVO_CAL_PULSE", OTCommand::SERVO_CAL_PULSE},
        {"SET_THROTTLE_PCT", OTCommand::SET_THROTTLE_PCT},
        {"SET_OIL_DEMAND", OTCommand::SET_OIL_DEMAND},
        {"EXTRA_COOLDOWN", OTCommand::EXTRA_COOLDOWN},
        {"PULSED_STARTER_ASSIST_TEST", OTCommand::PULSED_STARTER_ASSIST_TEST},
        {"CLEAR_LOG", OTCommand::CLEAR_LOG},
        {"CLEAR_FAULT", OTCommand::CLEAR_FAULT},
        {"AB_FIRE", OTCommand::AB_FIRE},
        {"AB_STOP", OTCommand::AB_STOP},
        {"OIL_SCAV_TEST", OTCommand::OIL_SCAV_TEST},
        {"COOL_FAN_TEST", OTCommand::COOL_FAN_TEST},
        {"AIRSTARTER_TEST", OTCommand::AIRSTARTER_TEST},
        {"BLEED_VALVE_TEST", OTCommand::BLEED_VALVE_TEST},
        {"GLOW_TEST", OTCommand::GLOW_TEST},
        {"FUEL_PUMP2_TEST", OTCommand::FUEL_PUMP2_TEST},
        {"AB_SOL_TEST", OTCommand::AB_SOL_TEST},
        {"AB_PUMP_TEST", OTCommand::AB_PUMP_TEST},
        {"STARTER_EN_TEST", OTCommand::STARTER_EN_TEST},
        {"PROP_PITCH_TEST", OTCommand::PROP_PITCH_TEST},
        {"REGISTRY_OUTPUT_TEST", OTCommand::REGISTRY_OUTPUT_TEST},
        {"RESET_PEAKS", OTCommand::RESET_PEAKS},
    };
    for (const auto& name : names) {
        if (!strcmp(text, name.text)) {
            command = name.command;
            return true;
        }
    }
    return false;
}

static bool _outputActiveBlocksStart() {
    return OutputActivity::anyPhysicalDemand(true);
}

static bool _startInhibitActive() {
    const auto& ed = EngineData::instance();
    auto& hw = HardwareConfig::instance();
    for (int i = 0; i < HardwareConfig::MAX_DI; i++) {
        const char* role = hw.diCh[i].role;
        if (hw.diCh[i].pin >= 0 &&
            (hw.diCh[i].activeModes & (1u << (int)SysMode::STARTUP)) &&
            PressureSafety::blocksStart(role, true, ed.diState[i], hw.safetyLowOil)) return true;
    }
    for (uint8_t i = 0; i < hw.channelRegistry.inputCount; ++i) {
        const auto& channel = hw.channelRegistry.inputs[i];
        const char* role = strcmp(channel.purpose, "generic") ? channel.purpose : channel.role;
        if (channel.installed && PressureSafety::blocksStart(role,
            ed.registryInputHealthy[i], ed.registryInputValue[i] >= 0.5f, hw.safetyLowOil)) return true;
    }
    return false;
}

static const char* _startPreflightRejectReason(bool allowEligibleSensorOverride = false) {
    const auto& ed = EngineData::instance();
    // A reboot scheduled by hardware save / factory reset / config restore fires
    // unconditionally in tick() — starting now would reboot mid-startup with the
    // fuel solenoid and igniter energized.
    if (_hwRebootPending) {
        return "ECU is rebooting to apply a saved configuration. Reconnect and retry.";
    }
    if (ed.mode == SysMode::FAULT) {
        if (ed.faultLatched) {
            return "ECU has a latched run fault. Correct the cause, make sure every output is off, "
                   "then use Clear fault before attempting another start.";
        }
        if (!ed.hardwareReady || !ed.watchdogReady || !Config::profileMatch || ed.configLocked) {
            return "ECU is in FAULT mode because hardware readiness, watchdog, configuration lock, "
                   "or profile validation failed. Review the dashboard diagnosis, correct the setup, and save it.";
        }
        return "ECU is in FAULT mode. Review the dashboard diagnosis and clear the fault before starting.";
    }
    if (ed.mode != SysMode::STANDBY) {
        return "Engine is not in STANDBY or FAULT";
    }
    if (!Config::profileMatch || ed.configLocked) {
        return "Configuration is locked or profile ID does not match";
    }
    if (ConfigApplyGate::busy()) {
        return ConfigApplyGate::state() == ConfigApplyGate::BackgroundStorage
            ? "ECU is saving to flash. Try START again."
            : "Configuration update is still being applied";
    }
    if (ed.startSwitchConfigured && (!ed.startSwitchHealthy || !ed.startSwitchReady)) {
        return !ed.startSwitchHealthy
            ? "Physical START input is unavailable"
            : "Release the physical START input before starting";
    }
    if (ed.stopSwitchConfigured && !ed.stopSwitchHealthy) {
        return "Physical STOP input is unavailable; restore the required stop path before starting";
    }
    if (ed.recoveryLockout && !ed.skipSafetyChecks) {
        return "Abnormal-reset recovery is locked: release START, verify the engine is safe, then press STOP to acknowledge";
    }
    if ((!ed.hardwareReady || !ed.watchdogReady) && !ed.skipSafetyChecks) {
        return !ed.watchdogReady ? "Control-loop watchdog is not ready"
                                 : (ed.hardwareFault[0] ? ed.hardwareFault : "Configured hardware failed to initialize");
    }
    if (ed.stopSwitchActive) {
        return "STOP switch is active. Release STOP before pressing START.";
    }
    if (_startInhibitActive()) {
        return "A configured start/safety interlock is active or unavailable";
    }
    if (!ed.skipSafetyChecks && !ed.benchMode) {
        const uint32_t now = millis();
        if (!FeedbackRequirements::allRequiredStartFeedbackHealthy(ed, now) &&
            !(allowEligibleSensorOverride &&
              FeedbackRequirements::eligibleStartOverride(ed, now) != FeedbackRequirements::NONE))
            return "Feedback used by configured control, safety, or startup logic is unhealthy or stale";
    }
    if (const char* feature = HardwareCapabilities::enabledFeatureRejectReason()) {
        return feature;
    }
    if (ed.extraCooldownActive) {
        return "Extra Cooldown is running. Stop it on the Tools page or wait for it to finish.";
    }
    if (_outputActiveBlocksStart()) {
        return "An actuator test or prime output is still active. Wait for Tools actions to finish.";
    }
    if (ed.seqHasStructuralErrors) {
        return "Sequence setup needs repair. Open Sequence and resolve its errors.";
    }
    if (ed.seqHasErrors && !ed.benchMode) {
        return "Startup sequence requires hardware that is not configured. Check Sequence, or enable Bench Mode for dry testing.";
    }
    return nullptr;
}

static int _assetIndex(String filename) {
    int slash = max(filename.lastIndexOf('/'), filename.lastIndexOf('\\'));
    if (slash >= 0) filename = filename.substring(slash + 1);
    for (uint16_t i = 0; i < WEB_ASSET_COUNT; i++) {
        if (filename == WEB_ASSETS[i]) return (int)i;
    }
    return -1;
}

static String _assetPath(uint16_t i, bool temp) {
    String path = "/";
    path += WEB_ASSETS[i];
    if (temp) path += ".upload";
    return path;
}

static String _assetBackupPath(uint16_t i) {
    String path = "/";
    path += WEB_ASSETS[i];
    path += ".backup";
    return path;
}

static void _discardAssetTemps() {
    if (_assetTempFile) _assetTempFile.close();
    for (uint16_t i = 0; i < WEB_ASSET_COUNT; i++) {
        String temp = _assetPath(i, true);
        if (LittleFS.exists(temp)) LittleFS.remove(temp);
    }
}

#if defined(OT_PLATFORM_ESP32S3)
static void _discardWebAssetBackups() {
    for (uint16_t i = 0; i < WEB_ASSET_COUNT; ++i) {
        const String backup = _assetBackupPath(i);
        if (LittleFS.exists(backup)) LittleFS.remove(backup);
    }
    LittleFS.remove(WEB_ASSET_MARKER_BACKUP);
}

static bool _restoreWebAssetGeneration() {
    bool restored = true;
    for (uint16_t i = 0; i < WEB_ASSET_COUNT; ++i) {
        const String backup = _assetBackupPath(i);
        if (!LittleFS.exists(backup)) continue;
        const String target = _assetPath(i, false);
        if ((LittleFS.exists(target) && !LittleFS.remove(target)) ||
            !LittleFS.rename(backup, target)) restored = false;
    }
    if (!restored || !_verifyWebAssetMarker(WEB_ASSET_MARKER_BACKUP)) return false;
    if (LittleFS.exists(WEB_ASSET_MARKER) && !LittleFS.remove(WEB_ASSET_MARKER)) return false;
    return LittleFS.rename(WEB_ASSET_MARKER_BACKUP, WEB_ASSET_MARKER);
}
#endif

static void _finishAssetUpload() {
#if defined(OT_PLATFORM_ESP32S3)
    if (!_webAssetsComplete && LittleFS.exists(WEB_ASSET_MARKER_BACKUP))
        _webAssetsComplete = _restoreWebAssetGeneration();
#endif
    _discardAssetTemps();
    _assetUploadOwner = nullptr;
    _assetUploadMask = 0;
    _assetChunkAsset = -1;
    _assetChunkReceived = 0;
    _assetLastComplete = -1;
    _assetLastCompleteSize = 0;
    _assetUploadInProgress = false;
    _endMaintenanceWriteWindow();
}

static bool _commitWebAssetGeneration() {
    bool ok = _assetUploadMask == WEB_ASSET_ALL;
#if defined(OT_PLATFORM_ESP32S3)
    if (ok) {
        for (uint16_t i = 0; i < WEB_ASSET_COUNT; i++) {
            String target = _assetPath(i, false);
            String temp = _assetPath(i, true);
            String backup = _assetBackupPath(i);
            if (LittleFS.exists(backup)) LittleFS.remove(backup);
            if (LittleFS.exists(target) && !LittleFS.rename(target, backup)) { ok = false; break; }
            if (!LittleFS.rename(temp, target)) { ok = false; break; }
        }
    }
#endif
    // A valid completion marker commits the generation. Keep rollback files
    // until the marker can be read back and matches the installed pages.
    if (ok) ok = _writeWebAssetMarker() && _verifyWebAssetMarker();
    _webAssetsComplete = ok;
#if defined(OT_PLATFORM_ESP32S3)
    if (ok) _discardWebAssetBackups();
#else
    if (ok) LittleFS.remove(WEB_ASSET_MARKER_BACKUP);
#endif
    return ok;
}

static const char* _limitedStartRejectReason() {
    const auto& ed = EngineData::instance();
    if (const char* reject = _startPreflightRejectReason(true)) return reject;
    if (FeedbackRequirements::eligibleStartOverride(ed, millis()) == FeedbackRequirements::NONE)
        return "No supported reduced-power fallback";
    return nullptr;
}

// Both START surfaces use the same acknowledged Core-1 transaction. Keep one
// implementation so timeout cancellation and definitive-result handling cannot
// drift apart as safety checks evolve.
static void __attribute__((noinline)) _handleStartRequest(
    AsyncWebServerRequest* req, bool reducedPower) {
    if (_rejectMaintenanceConflict(req, true)) return;
    const char* reject = reducedPower
        ? _limitedStartRejectReason() : _startPreflightRejectReason();
    if (reject) {
        _sendCommandReject(req, 409, reject);
        return;
    }

    const uint32_t requestId = CommandQueue::nextRequestId();
    CommandQueue::beginResult(requestId);
    OTPacket packet{reducedPower ? OTCommand::START_LIMITED : OTCommand::START};
    // Keep the reviewed input attached to the request through the core handoff.
    if (reducedPower) packet.iParam = req->arg("feedback").toInt();
    packet.requestId = requestId;
    if (!CommandQueue::push(packet)) {
        _sendCommandReject(req, 503, "Command queue full");
        return;
    }

    bool accepted = false;
    char reason[120] = {};
    if (!CommandQueue::waitResult(requestId, 150, accepted, reason, sizeof(reason))) {
        if (CommandQueue::cancelPendingResult(requestId)) {
            sendJsonReply(req, 504, reducedPower
                ? "{\"ok\":false,\"error\":\"ECU core did not claim reduced-power START in time; request canceled\"}"
                : "{\"ok\":false,\"error\":\"ECU core did not claim START in time; request canceled\"}");
            return;
        }
        // The ECU atomically claimed the request before cancellation. Its
        // decision path is synchronous; wait for that definitive result.
        if (!CommandQueue::waitResult(requestId, 1000, accepted, reason, sizeof(reason))) {
            sendJsonReply(req, 504, reducedPower
                ? "{\"ok\":false,\"error\":\"ECU reset or became unavailable while deciding reduced-power START; verify ECU state before retrying\"}"
                : "{\"ok\":false,\"error\":\"ECU reset or became unavailable while deciding START; verify ECU state before retrying\"}");
            return;
        }
    }
    if (!accepted) {
        _sendCommandReject(req, 409, reason);
        return;
    }

    if (reducedPower) {
        snprintf(g_webTxBuf, sizeof(g_webTxBuf),
                 "{\"ok\":true,\"started\":true,\"mode\":\"reduced_power\",\"request_id\":%lu}",
                 (unsigned long)requestId);
    } else {
        snprintf(g_webTxBuf, sizeof(g_webTxBuf),
                 "{\"ok\":true,\"started\":true,\"request_id\":%lu}",
                 (unsigned long)requestId);
    }
    sendJsonReply(req, 200, g_webTxBuf);
}

static void _recoverInterruptedAssetUpdate() {
#if defined(OT_PLATFORM_ESP32S3)
    bool hasBackup = LittleFS.exists(WEB_ASSET_MARKER_BACKUP);
    for (uint16_t i = 0; i < WEB_ASSET_COUNT && !hasBackup; ++i)
        hasBackup = LittleFS.exists(_assetBackupPath(i));
    if (hasBackup) {
        if (_verifyWebAssetMarker()) {
            // Power may fail after commit and before cleanup finishes.
            _discardWebAssetBackups();
        } else {
            Serial.println("[WebAssets] Interrupted swap detected - restoring previous pages");
            _restoreWebAssetGeneration();
        }
    }
#endif
    _discardAssetTemps();
}

static void _finishConfigUpload() {
    if (_configUploadFile) _configUploadFile.close();
    LittleFS.remove(CONFIG_UPLOAD_PATH);
    LittleFS.remove("/ecu_config.section.tmp");
    LittleFS.remove("/ecu_config.settings.tmp");
    LittleFS.remove("/ecu_config.hardware.tmp");
    LittleFS.remove("/config_apply.tmp");
    _configUploadOwner = nullptr;
    _configUploadError = false;
    // A successful restore keeps all flash-backed traffic excluded until its
    // scheduled reboot. Error/timeout paths release the lease so the current
    // UI can continue normally.
    if (!_hwRebootPending) _endMaintenanceWriteWindow();
    if (_configUploadOwnsApplyGate) {
        _configUploadOwnsApplyGate = false;
        ConfigApplyGate::release();
    }
}

// Load one top-level object without ever holding the complete unified engine
// file and a copied section in RAM at the same time. ArduinoJson's filtered
// parse retains the top-level wrapper, so stage the selected object briefly,
// release that document, then parse the object as the destination root.
// A failed copy puts its reply in fault, which stays null for malformed input.
static bool _stageUnifiedConfigSection(const char* section, const char* path,
                                       const char*& fault) {
    LittleFS.remove(path);
    File source = LittleFS.open(CONFIG_UPLOAD_PATH, "r");
    if (!source) return false;

    // Locate a named object at depth one without building the complete selected
    // ArduinoJson tree while AsyncTCP still owns the upload buffers. This tiny
    // streaming scanner understands JSON strings and escapes, so braces or the
    // word "settings" inside labels/descriptions cannot confuse it.
    int depth = 0;
    bool inString = false;
    bool escaped = false;
    bool expectingKey = false;
    bool capturingKey = false;
    char key[24] = {};
    size_t keyLen = 0;
    bool found = false;
    while (source.available()) {
        const char ch = static_cast<char>(source.read());
        if (inString) {
            if (escaped) {
                escaped = false;
                if (capturingKey && keyLen + 1 < sizeof(key)) key[keyLen++] = ch;
            } else if (ch == '\\') {
                escaped = true;
            } else if (ch == '"') {
                inString = false;
                if (capturingKey) {
                    key[keyLen] = '\0';
                    found = strcmp(key, section) == 0;
                    capturingKey = false;
                    expectingKey = false;
                    if (found) break;
                }
            } else if (capturingKey && keyLen + 1 < sizeof(key)) {
                key[keyLen++] = ch;
            }
            continue;
        }
        if (ch == '"') {
            inString = true;
            escaped = false;
            capturingKey = depth == 1 && expectingKey;
            keyLen = 0;
        } else if (ch == '{') {
            ++depth;
            if (depth == 1) expectingKey = true;
        } else if (ch == '}') {
            --depth;
        } else if (ch == ',' && depth == 1) {
            expectingKey = true;
        }
    }
    if (!found) {
        source.close();
        return false;
    }

    int next = -1;
    do { next = source.read(); } while (next >= 0 && isspace(next));
    if (next != ':') { source.close(); return false; }
    do { next = source.read(); } while (next >= 0 && isspace(next));
    if (next != '{') { source.close(); return false; }

    static constexpr const char* STORAGE_FULL =
        "{\"error\":\"settings section rejected\",\"detail\":\"the ECU has too little free storage. Delete saved sessions on the Log page and retry\"}";
    File staged = LittleFS.open(path, "w");
    if (!staged) {
        source.close();
        fault = STORAGE_FULL;
        return false;
    }
    bool ok = staged.write(static_cast<uint8_t>('{')) == 1;
    size_t stagedLen = 1;
    int objectDepth = 1;
    inString = false;
    escaped = false;
    while (ok && objectDepth > 0 && source.available()) {
        // Refuse an oversized section before it fills the storage.
        if (++stagedLen > Config::MAX_SETTINGS_BYTES) break;
        const char ch = static_cast<char>(source.read());
        ok = staged.write(static_cast<uint8_t>(ch)) == 1;
        if (inString) {
            if (escaped) escaped = false;
            else if (ch == '\\') escaped = true;
            else if (ch == '"') inString = false;
        } else if (ch == '"') {
            inString = true;
        } else if (ch == '{') {
            ++objectDepth;
        } else if (ch == '}') {
            --objectDepth;
        }
    }
    source.close();
    staged.close();
    const bool tooLarge = stagedLen > Config::MAX_SETTINGS_BYTES;
    if (ok && !tooLarge) {
        // Buffered bytes reach flash only on close, so confirm the stored size.
        File written = LittleFS.open(path, "r");
        ok = written && written.size() == stagedLen;
        if (written) written.close();
    }
    if (tooLarge) fault = "{\"error\":\"settings section rejected\",\"detail\":\"the settings section is larger than 32 KB\"}";
    else if (!ok) fault = STORAGE_FULL;
    ok = ok && !tooLarge && objectDepth == 0 && !inString;
    if (!ok) LittleFS.remove(path);
    return ok;
}

// Locate a top-level object in the authoritative unified file without copying
// or parsing it. Classic uses this for settings reads so a long UI session
// never needs a second complete ArduinoJson tree merely to return bytes which
// are already stored contiguously in LittleFS.
static bool _locateUnifiedConfigSection(const char* section,
                                        size_t& objectStart, size_t& objectLen) {
    File source = LittleFS.open(Config::PATH, "r");
    return locateUnifiedSection(source, section, objectStart, objectLen);
}

// Keep only offsets and a version in the response. Retaining a LittleFS
// handle for the lifetime of a large HTTP response can starve Classic ESP32.
static AsyncWebServerResponse* _beginEngineFileRead(AsyncWebServerRequest* req,
                                                   size_t offset, size_t length,
                                                   uint32_t version) {
    return req->beginResponse("application/json", length,
        [req, offset, length, version](uint8_t* buffer, size_t maxLen, size_t index) -> size_t {
            if (index >= length) return 0;
            // A changed version must fail the fixed-length response rather
            // than spill bytes from a new file into the old file's offsets.
            const auto failRead = [req]() -> size_t {
                if (auto* client = req->client()) client->setRxTimeout(1);
                return 0;
            };
            if (ConfigFileTransaction::readVersion() != version) return failRead();
            File source = LittleFS.open(Config::PATH, "r");
            if (!source || !source.seek(offset + index)) {
                source.close();
                return failRead();
            }
            const size_t wanted = min(maxLen, length - index);
            const size_t count = source.read(buffer, wanted);
            source.close();
            if (ConfigFileTransaction::readVersion() != version || count != wanted) return failRead();
            return count;
        });
}

static bool _copyLittleFsFile(const char* from, const char* to) {
    File src = LittleFS.open(from, "r");
    if (!src) return false;
    File dst = LittleFS.open(to, "w");
    if (!dst) {
        src.close();
        return false;
    }
    uint8_t buf[256];
    const size_t expected = src.size();
    size_t remaining = expected;
    bool ok = expected > 0;
    while (ok && remaining > 0) {
        const size_t requested = min(remaining, sizeof(buf));
        const size_t n = src.read(buf, requested);
        if (n != requested || dst.write(buf, n) != n) {
            ok = false;
            break;
        }
        remaining -= n;
    }
    src.close();
    dst.close();
    if (ok) {
        File staged = LittleFS.open(to, "r");
        ok = staged && staged.size() == expected;
    }
    if (!ok) LittleFS.remove(to);
    return ok;
}

static bool _validFactoryConfigFile(const char* path) {
    File file = LittleFS.open(path, "r");
    if (!file || file.size() > CONFIG_UPLOAD_MAX) return false;

    // Match the boot parser without keeping both configuration trees in
    // memory. The factory file may supply Hardware alone and let boot seed
    // default Settings. If it supplies both, they must identify one engine.
    JsonDocument filter;
    filter[HardwareConfig::SECTION]["profile_id"] = true;
    filter[Config::SECTION]["profile_id"] = true;
    JsonDocument identities;
    if (deserializeJson(identities, file, DeserializationOption::Filter(filter)) ||
        identities.overflowed()) return false;
    const char* hardwareId = identities[HardwareConfig::SECTION]["profile_id"] | "";
    if (!hardwareId[0] || strlen(hardwareId) >= sizeof(HardwareConfig::profileId)) return false;
    const auto settings = identities[Config::SECTION].as<JsonObjectConst>();
    return settings.isNull() || strcmp(hardwareId, settings["profile_id"] | "") == 0;
}

// Remove session files one at a time, closing directory iteration before each
// unlink. LittleFS directory iterators are not guaranteed to remain stable when
// their contents change. The bounded pass count also prevents a corrupt
// directory from trapping an HTTP callback indefinitely.
static bool _removeAllSessionFiles() {
    static constexpr uint16_t MAX_REMOVALS = 256;
    for (uint16_t removed = 0; removed <= MAX_REMOVALS; ++removed) {
        File dir = LittleFS.open("/logs");
        if (!dir) return !LittleFS.exists("/logs");

        char path[40] = {};
        File entry = dir.openNextFile();
        while (entry) {
            int runNumber = -1;
            if (SessionFiles::parseRunNumber(entry.name(), runNumber)) {
                snprintf(path, sizeof(path), "/logs/session_%d.csv", runNumber);
                entry.close();
                break;
            }
            entry.close();
            entry = dir.openNextFile();
        }
        dir.close();

        if (!path[0]) return true;
        if (removed == MAX_REMOVALS) return false;
        if (!LittleFS.remove(path) || LittleFS.exists(path)) return false;
        delay(0);
    }
    return false;
}

class WebRxRelease {
public:
    explicit WebRxRelease(AsyncWebServerRequest* req) : _req(req) {}
    ~WebRxRelease() { _releaseWebRx(_req); }
private:
    AsyncWebServerRequest* _req;
};

#if defined(OT_PLATFORM_ESP32)
static void _scheduleRestart(const char* reason, uint32_t delayMs);
// A complete Settings document needs a larger ArduinoJson allocation than the
// Classic ESP32 can find while both permanent web transfer workspaces are
// resident. Body handlers use this only after their small request has been
// parsed into owned storage. The RX owner remains claimed, so no concurrent
// upload can observe the temporarily lent workspace.
class ClassicRxWorkspaceLoan {
public:
    explicit ClassicRxWorkspaceLoan(bool background = false) {
        if (background) {
            portENTER_CRITICAL(&s_webRxMux);
            if (!g_webRxOwner && !s_backgroundRxLoan) {
                s_backgroundRxLoan = true;
                _background = true;
            }
            WebRxBuffer* released = _background ? g_webRxStorage : nullptr;
            if (_background) g_webRxStorage = nullptr;
            portEXIT_CRITICAL(&s_webRxMux);
            if (released) heap_caps_free(released);
            return;
        }
        if (g_webRxStorage) {
            heap_caps_free(g_webRxStorage);
            g_webRxStorage = nullptr;
            g_webRxCapacity = sizeof(WebRxBuffer);
            _loaned = true;
        }
    }
    ~ClassicRxWorkspaceLoan() {
        if (_background) {
            auto* replacement = _allocateWebRxStorage();
            portENTER_CRITICAL(&s_webRxMux);
            g_webRxStorage = replacement;
            s_backgroundRxLoan = false;
            portEXIT_CRITICAL(&s_webRxMux);
            return;
        }
        // If no full block is free, the next request uses a smaller one and
        // the web task takes the full one back later. No restart is needed.
        if (_loaned && !g_webRxStorage) g_webRxStorage = _allocateWebRxStorage();
    }
    bool loaned() const { return _loaned; }
    bool ownsBackgroundWorkspace() const { return _background; }
private:
    bool _loaned = false;
    bool _background = false;
};
#endif

// Serializes maintenance-upload state (Update handle, _assetTempFile,
// _configUploadFile and their owner/flag variables) between the async_tcp
// upload handlers and the webTask tick() idle-timeout cleanup.  Without it a
// chunk arriving exactly at the 30 s timeout boundary can write a File object
// that tick() is concurrently closing.  Statically allocated in begin().
static StaticSemaphore_t _uploadMuxBuf;
static SemaphoreHandle_t _uploadMux = nullptr;

class UploadLock {
public:
    explicit UploadLock(bool active = true) : _held(active && _uploadMux) {
        if (_held) xSemaphoreTake(_uploadMux, portMAX_DELAY);
    }
    ~UploadLock() { if (_held) xSemaphoreGive(_uploadMux); }
private:
    bool _held;
};

static bool _readUploadOffset(AsyncWebServerRequest* req, size_t& offset) {
    const String arg = req->arg("offset");
    if (arg.isEmpty() || arg[0] < '0' || arg[0] > '9') return false;
    char* end = nullptr;
    offset = (size_t)strtoul(arg.c_str(), &end, 10);
    return *end == '\0';
}

static void _abortFirmwareUpload() {
    if (Update.isRunning()) Update.abort();
    _otaUploadOwner = nullptr;
    _otaInProgress = false;
}

// Called while UploadLock is held, after the maintenance storage window has
// been acquired. Both restore and oversized PATCH use the same scratch file.
static void _openConfigUpload(AsyncWebServerRequest* req, size_t total, bool ownsApplyGate = false) {
    _releaseLiveTelemetryWorkspace();
    _configUploadOwner = req;
    _configUploadOwnsApplyGate = ownsApplyGate;
    _configUploadLastMs = millis();
    _configUploadBytes = 0;
    _configUploadError = total > CONFIG_UPLOAD_MAX;
    LittleFS.remove(CONFIG_UPLOAD_PATH);
    if (!_configUploadError) {
        _configUploadFile = LittleFS.open(CONFIG_UPLOAD_PATH, "w");
        _configUploadError = !_configUploadFile;
    }
    req->onDisconnect([req]() {
        UploadLock lock;
        if (_configUploadOwner == req) _finishConfigUpload();
    });
}

static bool _appendConfigUpload(AsyncWebServerRequest* req, const uint8_t* data,
                                size_t len, size_t index, size_t total) {
    if (_configUploadOwner != req) return false;
    _configUploadLastMs = millis();
    if (index != _configUploadBytes || index > total || len > total - index)
        _configUploadError = true;
    if (!_configUploadError && _configUploadFile.write(data, len) == len) {
        _configUploadBytes += len;
        if (_configUploadBytes < total) return false;
        _configUploadFile.close();
        return true;
    }
    _finishConfigUpload();
    _sendCommandReject(req, 400, "configuration upload is too large or could not be staged");
    return false;
}

// Once a PATCH claims the apply gate, release it on early validation errors.
// Successful writes transfer it to the ECU core or hold it through reboot.
class HardwarePatchApplyLease {
public:
    bool claim(bool staged) {
        _held = staged || ConfigApplyGate::tryBeginWebWrite();
        if (staged) _configUploadOwnsApplyGate = false;
        return _held;
    }
    void handoff() { _held = false; }
    ~HardwarePatchApplyLease() { if (_held) ConfigApplyGate::release(); }
private:
    bool _held = false;
};

// Replacement arrays must keep the same rows, in the same order, with
// every field except the display label unchanged.
static bool _onlyRowLabelsChanged(JsonVariantConst previous, JsonVariantConst proposed, const char* label) {
    const auto before = previous.as<JsonArrayConst>();
    const auto after = proposed.as<JsonArrayConst>();
    if (before.isNull() || after.isNull() || before.size() != after.size()) return false;
    size_t index = 0;
    for (JsonObjectConst row : after) {
        const auto oldRow = before[index++].as<JsonObjectConst>();
        if (row == oldRow) continue;
        if (row.isNull() || oldRow.isNull() || row.size() != oldRow.size() ||
            !row[label].is<const char*>()) return false;
        for (JsonPairConst field : row) {
            if (strcmp(field.key().c_str(), label) &&
                (oldRow[field.key()].isUnbound() || field.value() != oldRow[field.key()]))
                return false;
        }
    }
    return true;
}

static bool _isHardwareDisplayPatch(JsonObjectConst patch, JsonObjectConst current) {
    for (JsonPairConst top : patch) {
        const char* key = top.key().c_str();
        if (!strcmp(key, "profile_desc") && top.value().is<const char*>()) continue;
        if (top.value() == current[key]) continue;
        if (!strcmp(key, "labels") && top.value().is<JsonObjectConst>()) {
            for (JsonPairConst label : top.value().as<JsonObjectConst>())
                if (!label.value().is<const char*>()) return false;
            continue;
        }
        if (!strcmp(key, "di_channels") && _onlyRowLabelsChanged(current[key], top.value(), "label"))
            continue;
        if (strcmp(key, "channel_registry") || !top.value().is<JsonObjectConst>()) return false;
        for (JsonPairConst section : top.value().as<JsonObjectConst>()) {
            const char* list = section.key().c_str();
            const JsonVariantConst previous = current[key][list];
            if (section.value() == previous) continue;
            if (strcmp(list, "inputs") && strcmp(list, "outputs")) return false;
            if (!_onlyRowLabelsChanged(previous, section.value(), "name")) return false;
        }
    }
    return true;
}

static AsyncWebServer  _server(80);
static char s_setupEcuId[13] = {};

static bool _configReadBusy() {
    const auto state = ConfigApplyGate::state();
    return state != ConfigApplyGate::Idle && state != ConfigApplyGate::BackgroundStorage;
}

static bool _rejectWrongConfigEcu(AsyncWebServerRequest* req, size_t index) {
    const auto* expected = req->getParam("ecu_id");
    if (expected && expected->value() != s_setupEcuId) {
        if (index == 0)
            _sendCommandReject(req, 409, "The connected ECU changed. Reload before saving.");
        return true;
    }
    if (const auto* boot = req->getParam("boot_count")) {
        char current[11];
        snprintf(current, sizeof(current), "%lu", (unsigned long)EngineData::instance().bootCount);
        if (boot->value() != current) {
            if (index == 0)
                _sendCommandReject(req, 409, "The ECU restarted. Capture both endpoints again.");
            return true;
        }
    }
    return false;
}

// ESPAsyncWebServer builds every response header in throwing STL containers.
// An allocation failure can therefore abort the process instead of
// becoming a retryable HTTP error. Stop disposable browser traffic before a
// handler constructs any response during a genuinely low-heap instant. This
// middleware is static and allocation-free per request; clients naturally
// retry after configuration/telemetry memory is released.
class LowHeapRequestGuard final : public AsyncMiddleware {
public:
    void run(AsyncWebServerRequest* request, ArMiddlewareNext next) override {
#if defined(OT_PLATFORM_ESP32) || defined(OT_PLATFORM_ESP32S3)
        // A staged configuration candidate deliberately owns a large JSON
        // buffer until the core can parse and atomically publish it. Do not
        // admit unrelated browser polls during that short window: even a tiny
        // AsyncBasicResponse builds several throwing STL header nodes, and a
        // status request could otherwise reboot a fragmented Classic ECU.
        // ESPAsyncWebServer runs this middleware after a POST/PATCH body
        // handler has already consumed the payload and prepared its response.
        // Never abort that owner request's acknowledgement. Only disposable
        // GET/page polling is rejected here; write routes have their own
        // transaction gates for competing state changes.
        const bool apiRead = request && request->url().startsWith("/api/");
        const bool snapshotRead = request &&
            (request->url() == "/api/data" || request->url() == "/api/config" ||
             request->url() == "/api/hardware" || request->url() == "/api/ecu_config");
        const bool largeReplyBusy = snapshotRead && LargeReadBudget::busy();
        // Even file-backed traffic needs network receive/ACK headroom while
        // an earlier large response is still draining.
#if defined(OT_PLATFORM_ESP32S3)
        const uint32_t minimumHeap = apiRead ? 24576 : 8192;
        const uint32_t minimumBlock = apiRead ? 8192 : 2048;
#else
        const uint32_t minimumHeap = 24576;
        const uint32_t minimumBlock = 8192;
#endif
        // Pages and reads stop first. What remains is for STOP, OFF and the
        // network itself, which AsyncTCP accepts down to 3 KB.
#if defined(OT_PLATFORM_ESP32S3)
        constexpr size_t minimumData = 8192, minimumDataBlock = 2048;
#else
        constexpr size_t minimumData = 10240, minimumDataBlock = 3072;
#endif
        if (request && request->method() == HTTP_GET &&
            (_configReadBusy() || _maintenanceUploadInProgress() ||
             !g_webTxStorage || _freeDataHeap() < minimumData || _largestDataBlock() < minimumDataBlock ||
             ESP.getFreeHeap() < minimumHeap || ESP.getMaxAllocHeap() < minimumBlock)) {
            // The parser and AsyncTCP still own this request on the receive stack.
            // Defer the disconnect so both can return before the request is freed.
            request->dropResponseAfterReceive();
            return;
        }
        if (request && request->method() == HTTP_GET && largeReplyBusy) {
            // Contention is not an allocation failure. Preserve the browser's
            // connection and give its bounded retry an explicit response.
            // Small live reads and device discovery do not need this budget.
            auto* response = request->beginResponse(503, "application/json",
                "{\"error\":\"Another snapshot is being sent; retry shortly\"}");
            response->addHeader("Retry-After", "1");
            response->addHeader("Cache-Control", "no-store");
            request->send(response);
            return;
        }
#endif
        next();
        if (!request) return;
        const auto method = request->method();
        const String& path = request->url();
        const bool setupRead = method == HTTP_GET &&
            (path == "/api/data" || path == "/api/telemetry" ||
             path == "/api/hardware" || path == "/api/config" || path == "/api/session/status" ||
             path == "/api/status" || path == "/api/device_info" || path == "/api/ecu_config");
        const bool setupWrite = (method == HTTP_PATCH &&
            (path == "/api/hardware" || path == "/api/config")) ||
            (method == HTTP_POST && (path == "/api/command" ||
             path == "/api/factory_reset" || path == "/api/ecu_config" ||
             path == "/api/firmware_chunk" || path == "/api/web_asset_chunk"));
        if (setupRead || setupWrite) {
            auto* response = request->getResponse();
            if (response && response->code() >= 200 && response->code() < 300)
                response->addHeader("X-OpenTurbine-ECU", s_setupEcuId);
        }
    }
};
static LowHeapRequestGuard s_lowHeapRequestGuard;

static portMUX_TYPE s_assetResponseMux = portMUX_INITIALIZER_UNLOCKED;
static uint16_t s_activeAssetResponses = 0;
static bool s_storageWriteActive = false;
static volatile bool s_maintenanceWriteActive = false;
static uint32_t s_lastAssetRequestMs = 0;

static uint16_t _activeAssetResponses() {
    portENTER_CRITICAL(&s_assetResponseMux);
    const uint16_t active = s_activeAssetResponses;
    portEXIT_CRITICAL(&s_assetResponseMux);
    return active;
}

static bool _acquireAssetResponseLease() {
    // A background flash operation is normally only a few milliseconds. If an
    // asset arrives during one, wait for that bounded operation to finish
    // instead of returning a transient 503 that turns into a broken page. The
    // writer runs in webTask, so delaying the async_tcp callback yields Core 0.
    const uint32_t deadline = millis() + 2000UL;
    for (;;) {
        bool acquired = false;
        portENTER_CRITICAL(&s_assetResponseMux);
        s_lastAssetRequestMs = millis();
        if (!s_storageWriteActive && !s_maintenanceWriteActive) {
            ++s_activeAssetResponses;
            acquired = true;
        }
        portEXIT_CRITICAL(&s_assetResponseMux);
        if (acquired) return true;
        if ((int32_t)(millis() - deadline) >= 0) return false;
        vTaskDelay(1);
    }
}

static void _releaseAssetResponseLease() {
    portENTER_CRITICAL(&s_assetResponseMux);
    if (s_activeAssetResponses) --s_activeAssetResponses;
    portEXIT_CRITICAL(&s_assetResponseMux);
}

static bool _beginStorageWriteWindow() {
    bool acquired = false;
    const uint32_t now = millis();
    portENTER_CRITICAL(&s_assetResponseMux);
    // Let a newly loading page claim all of its flash-backed files before
    // deferred persistence resumes. This also prevents writer starvation from
    // the small gaps between a page's concurrent asset requests.
    if (!s_storageWriteActive && !s_maintenanceWriteActive &&
        s_activeAssetResponses == 0 &&
        (uint32_t)(now - s_lastAssetRequestMs) >= 500UL) {
        s_storageWriteActive = true;
        acquired = true;
    }
    portEXIT_CRITICAL(&s_assetResponseMux);
    return acquired;
}

// A full engine-file restore spans several asynchronous request callbacks and
// performs multiple staged LittleFS reads, writes, and renames. Claim the same
// cross-task domain used by deferred log/config writers for the entire
// transaction. Without this lease a pending theme/statistics save could start
// between restore chunks and rewrite ecu_config.json from the old runtime.
static bool _beginMaintenanceWriteWindow() {
    const uint32_t deadline = millis() + 2000UL;
    for (;;) {
        bool acquired = false;
        portENTER_CRITICAL(&s_assetResponseMux);
        if (!s_storageWriteActive && !s_maintenanceWriteActive &&
            s_activeAssetResponses == 0) {
            s_maintenanceWriteActive = true;
            acquired = true;
        }
        portEXIT_CRITICAL(&s_assetResponseMux);
        if (acquired) return true;
        if ((int32_t)(millis() - deadline) >= 0) return false;
        vTaskDelay(1);
    }
}

static void _endMaintenanceWriteWindow() {
    portENTER_CRITICAL(&s_assetResponseMux);
    s_maintenanceWriteActive = false;
    portEXIT_CRITICAL(&s_assetResponseMux);
}

static bool _beginIdleMaintenanceWriteWindow() {
    if (!_beginMaintenanceWriteWindow()) return false;
    if (_claimIdleMaintenance()) return true;
    _endMaintenanceWriteWindow();
    return false;
}

static void _endStorageWriteWindow() {
    portENTER_CRITICAL(&s_assetResponseMux);
    s_storageWriteActive = false;
    portEXIT_CRITICAL(&s_assetResponseMux);
}

//
// Each open file also needs a descriptor, a flash cache and network segments.
// On Classic several pages at once would use all data memory that way, so only
// a few files are open together. The others send their headers and wait for a
// turn; AsyncTCP asks them again on every idle poll. Only the async_tcp task
// creates, fills and destroys responses, so the count needs no lock.
static volatile uint8_t s_openAssetFiles = 0;   // the web task reads it

static bool _assetTurnAvailable() {
#if defined(OT_PLATFORM_ESP32S3)
    return true;
#else
    if (s_openAssetFiles == 0) return true;   // one file always makes progress
    if (ConfigApplyGate::busy()) return false;   // a save needs the memory now
    if (s_openAssetFiles >= 4) return false;
    return _freeDataHeap() >= (s_openAssetFiles == 1 ? 12288 : 20480);
#endif
}

static File _openAsset(const char* path) {
    File file = LittleFS.open(path, "r");
    // Arduino gives a file a 4 KB stream buffer. Responses read 1 KB or more
    // at a time, so a small one is as fast.
    if (file) file.setBufferSize(512);
    return file;
}

class LeasedAssetResponse final : public AsyncAbstractResponse {
public:
    // path must stay valid for the whole response; every caller passes a literal.
    LeasedAssetResponse(const char* path, const char* contentType)
        : AsyncAbstractResponse(nullptr), _path(path) {
        _code = 200;
        _contentType = contentType;
        File source = _openAsset(path);
        _valid = (bool)source;
        _contentLength = source ? source.size() : 0;
        if (source && _assetTurnAvailable()) {
            _source = source;
            s_openAssetFiles = s_openAssetFiles + 1;
        } else if (source) {
            source.close();
        }
    }
    ~LeasedAssetResponse() override { _releaseSource(); }
    bool _sourceValid() const override { return _valid; }
    size_t _fillBuffer(uint8_t* buffer, size_t maxLen) override {
        if (!_leaseHeld) return 0;
        if (!_source) {
            if (!_assetTurnAvailable()) return RESPONSE_TRY_AGAIN;
            _source = _openAsset(_path);
            if (!_source) return RESPONSE_TRY_AGAIN;
            s_openAssetFiles = s_openAssetFiles + 1;
        }
        const size_t count = _source.read(buffer, maxLen);
        // After the last byte is copied, remaining TCP work uses RAM only.
        // A peer that never closes its connection must not keep flash locked.
        if (_source.position() == _contentLength) _releaseSource();
        return count;
    }
private:
    void _releaseSource() {
        if (!_leaseHeld) return;
        if (_source) {
            _source.close();
            s_openAssetFiles = s_openAssetFiles - 1;
        }
        _leaseHeld = false;
        _releaseAssetResponseLease();
    }
    const char* _path;
    fs::File _source;
    bool _valid = false;
    bool _leaseHeld = true;
};

static void _sendGzipAsset(AsyncWebServerRequest* req, const char* path,
                           const char* contentType, const char* cacheControl) {
    if (!_webAssetsComplete) {
        if (strcmp(contentType, "text/html") == 0) {
            const char* page = "<!doctype html><meta name=viewport content='width=device-width,initial-scale=1'>"
                "<title>OpenTurbine recovery</title><body style='font:16px system-ui;max-width:42rem;margin:4rem auto;padding:1rem'>"
                "<h1>Web interface recovery required</h1><p>The ECU detected an incomplete or changed web-asset set. Physical engine control remains independent of the browser interface.</p>"
                "<p>Use OpenTurbine Setup Tool to upload the complete matching web assets, or reflash the filesystem over USB. Configuration and logs are not erased.</p></body>";
            AsyncWebServerResponse* resp = req->beginResponse(503, "text/html", page);
            resp->addHeader("Cache-Control", "no-store");
            req->send(resp);
        } else {
            req->send(503, "text/plain", "Web UI recovery required");
        }
        return;
    }
    if (!LittleFS.exists(path)) {
        AsyncWebServerResponse* resp = req->beginResponse(
            503, "text/plain", "Web UI asset missing - re-upload web assets or reflash filesystem");
        resp->addHeader("Cache-Control", "no-store");
        req->send(resp);
        return;
    }
    if (!_acquireAssetResponseLease()) {
        AsyncWebServerResponse* busy = req->beginResponse(
            503, "text/plain", "Web storage is busy; reload this page");
        busy->addHeader("Cache-Control", "no-store");
        busy->addHeader("Retry-After", "1");
        req->send(busy);
        return;
    }
    // Keep one descriptor until all file bytes have been read. Reopening LittleFS on
    // every TCP fill is both slower and can exhaust descriptors on a Classic
    // while a large PCB catalog is resident.
    LeasedAssetResponse* resp = new (std::nothrow) LeasedAssetResponse(path, contentType);
    if (!resp || !resp->_sourceValid()) {
        if (!resp) _releaseAssetResponseLease();
        delete resp;
        req->send(503, "text/plain", "Web UI asset is temporarily unavailable");
        return;
    }
    resp->addHeader("Content-Encoding", "gzip");
    // Menu links carry the installed web-release token. Those exact page URLs
    // are immutable and should be transferred only once; a later web update
    // changes the token. Keep direct/unversioned entry URLs short-cached so a
    // manually refreshed root can still discover a newly installed release.
    const bool versionedPage = strcmp(contentType, "text/html") == 0 && req->hasParam("v");
    resp->addHeader("Cache-Control", versionedPage
        ? "public, max-age=31536000, immutable"
        : cacheControl);
    // ESPAsyncWebServer owns one request per accepted connection and retires
    // that request after the response. Advertising keep-alive made Chromium
    // immediately send the page's first API request on a transport the server
    // was already closing. Large Classic pages then loaded their HTML but
    // wedged at "Loading...". State the actual one-response lifecycle so the
    // browser opens a clean connection for the next request.
    resp->addHeader("Connection", "close");
    req->send(resp);
}

// Shared asset filenames stay stable for the maintenance updater, while every
// HTML page supplies a release-specific ?v= token. Cache that exact version
// permanently: revalidating four large flash-backed assets on every page change
// can occupy all browser/TCP slots and leave the next page stuck in "loading".
// A web update changes the token, so the browser still fetches the new files.
static constexpr const char* SHARED_ASSET_CACHE =
    "public, max-age=31536000, immutable";
// Page documents change only during a maintenance asset update, which reboots
// the ECU. A short cache keeps repeated back-and-forth navigation off the
// Classic's Wi-Fi/TCP path while still aging out quickly after an update.
static constexpr const char* PAGE_ASSET_CACHE =
    "private, max-age=60";

static void _finalizeJsonResponse(AsyncWebServerResponse* resp) {
    if (!resp) return;
    resp->addHeader("Cache-Control", "no-store");
    // The pinned server retires its request after each response; do not invite
    // the browser to reuse that closing transport for the next serialized API
    // read. This is especially important for Hardware -> config and
    // Controllers config -> hardware startup chains on Classic.
    resp->addHeader("Connection", "close");
}

// ArduinoJson reports bytes actually written, not bytes required. A truncated
// buffer therefore normally returns capacity - 1 and can otherwise masquerade
// as a valid rollback snapshot or telemetry document.
static size_t _serializeJsonBounded(const JsonDocument& doc, char* buf, size_t len) {
    const size_t required = measureJson(doc);
    if (!buf || len == 0 || required >= len) {
        if (buf && len) buf[0] = '\0';
        return len;
    }
    return serializeJson(doc, buf, len);
}

// Keep the response snapshot in the response object itself. This avoids both
// AsyncBasicResponse's unchecked String copy and the much larger shared_ptr /
// std::function machinery on the flash-constrained Classic ESP32 target.
class OwnedPayloadResponse final : public AsyncAbstractResponse {
public:
    OwnedPayloadResponse(const char* json, size_t len, int status = 200, const char* contentType = "application/json")
        : _budget(len > 4096), _data(new (std::nothrow) uint8_t[len]), _index(0), _released(false) {
        _code = status;
        _contentType = contentType;
        _contentLength = len;
        if (_data && len) memcpy(_data, json, len);
    }

    OwnedPayloadResponse(const JsonDocument& doc, size_t len)
        : _budget(len > 4096), _data(new (std::nothrow) uint8_t[len]), _index(0), _released(false) {
        _code = 200;
        _contentType = "application/json";
        _contentLength = len;
        if (_data && serializeJson(doc, reinterpret_cast<char*>(_data), len) != len) {
            delete[] _data;
            _data = nullptr;
        }
    }

    ~OwnedPayloadResponse() override { delete[] _data; }
    bool _sourceValid() const override { return _released || _data != nullptr; }

    size_t _fillBuffer(uint8_t* out, size_t maxLen) override {
        if (!_data || _index >= _contentLength) return 0;
        size_t count = _contentLength - _index;
        if (count > maxLen) count = maxLen;
        memcpy(out, _data + _index, count);
        _index += count;
        // The payload no longer needs to live for the duration of a reused
        // HTTP connection once AsyncTCP has copied its final bytes.
        if (_index >= _contentLength) {
            delete[] _data;
            _data = nullptr;
            _released = true;
            _budget.release();
        }
        return count;
    }

private:
    LargeReadBudget::Lease _budget;
    uint8_t* _data;
    size_t _index;
    bool _released;
};

// The hardware document is assembled in the reserved request buffer. Borrow
// that storage until transmission completes instead of retaining a second
// 10-16 KB heap allocation on Classic ESP32.
class BorrowedWebRxPayloadResponse final : public AsyncAbstractResponse {
public:
    BorrowedWebRxPayloadResponse(AsyncWebServerRequest* owner, size_t len, int status, const char* contentType)
        : _budget(len > 4096), _owner(owner), _index(0), _released(false) {
        _code = status;
        _contentType = contentType;
        _contentLength = len;
    }

    ~BorrowedWebRxPayloadResponse() override { _releaseWebRx(_owner); }
    bool _sourceValid() const override {
        return _released || (_owner && g_webRxStorage && g_webRxOwner == _owner);
    }

    size_t _fillBuffer(uint8_t* out, size_t maxLen) override {
        if (_released || !_sourceValid() || _index >= _contentLength) return 0;
        size_t count = _contentLength - _index;
        if (count > maxLen) count = maxLen;
        memcpy(out, g_webRxBuf + _index, count);
        _index += count;
        // The shared source is no longer needed once its final bytes have been
        // copied into TCP's send buffers. Release it here instead of blocking
        // every later configuration transfer until request teardown finishes.
        if (_index >= _contentLength) {
            _releaseWebRx(_owner);
            _owner = nullptr;
            _released = true;
            _budget.release();
        }
        return count;
    }

private:
    LargeReadBudget::Lease _budget;
    AsyncWebServerRequest* _owner;
    size_t _index;
    bool _released;
};

// Large read-only JSON documents cannot afford a second 7-16 KB heap-backed
// snapshot on Classic ESP32. Reserve the bounded request buffer and lend it to
// the response until AsyncTCP has transmitted the declared Content-Length.
// Request-body handlers must not use this helper because they already own that
// buffer through WebRxRelease.
static void _sendBorrowedWebRxJson(AsyncWebServerRequest* req, const char* json,
                                   size_t len, int status = 200,
                                   bool allowDeferredSnapshot = false,
                                   const char* contentType = "application/json",
                                   const char* filename = nullptr) {
    if (!req || !json || len >= sizeof(g_webRxBuf)) {
        if (req) {
            AsyncWebServerResponse* error = req->beginResponse(
                500, "application/json", "{\"error\":\"JSON response too large\"}");
            _finalizeJsonResponse(error);
            req->send(error);
        }
        return;
    }
    if (!_claimWebRx(req, 0, !allowDeferredSnapshot)) {
        if (allowDeferredSnapshot) {
            AsyncWebServerResponse* deferred = req->beginResponse(
                200, "application/json", "{\"_snapshot_deferred\":true}");
            deferred->addHeader("Cache-Control", "no-store");
            _finalizeJsonResponse(deferred);
            req->send(deferred);
        }
        return;
    }
    portENTER_CRITICAL(&s_webRxMux);
    g_webRxResponseLease = true;
    portEXIT_CRITICAL(&s_webRxMux);
    memcpy(g_webRxBuf, json, len);

    BorrowedWebRxPayloadResponse* resp =
        new (std::nothrow) BorrowedWebRxPayloadResponse(req, len, status, contentType);
    if (!resp || !resp->_sourceValid()) {
        delete resp;
        _releaseWebRx(req);
        AsyncWebServerResponse* error = req->beginResponse(
            503, "application/json", "{\"error\":\"ECU is busy; retry shortly\"}");
        error->addHeader("Retry-After", "1");
        _finalizeJsonResponse(error);
        req->send(error);
        return;
    }
    if(filename)resp->addHeader("Content-Disposition",String("attachment; filename=\"")+filename+"\"");
    _finalizeJsonResponse(resp);
    req->send(resp);
}

// AsyncBasicResponse copies a const char* into an Arduino String. Under several
// simultaneous large requests that allocation can fail silently, producing a
// misleading HTTP 200 with an empty body. Own one checked snapshot per response
// and stream it with a fixed length so memory pressure becomes a retryable error.
static void _sendOwnedJson(AsyncWebServerRequest* req, const char* json, size_t len, int status = 200) {
    OwnedPayloadResponse* resp = new (std::nothrow) OwnedPayloadResponse(json, len, status);
    if (!resp || !resp->_sourceValid()) {
        delete resp;
        AsyncWebServerResponse* resp = req->beginResponse(
            503, "application/json", "{\"error\":\"ECU is busy; retry shortly\"}");
        resp->addHeader("Retry-After", "1");
        _finalizeJsonResponse(resp);
        req->send(resp);
        return;
    }
    _finalizeJsonResponse(resp);
    req->send(resp);
}

// Read responses own only the bytes they actually transmit. The receive
// workspace is sized for the largest legal import (16-24 KiB); borrowing that
// whole workspace for an ordinary 5-8 KiB page document made first navigation
// compete unnecessarily with Wi-Fi and flash-backed asset delivery on Classic.
// OwnedPayloadResponse releases its payload as soon as the final bytes have been
// copied into TCP, so this remains bounded without retaining page data.
static void _sendLargeReadJson(AsyncWebServerRequest* req, const char* json,
                               size_t len, int status = 200) {
    if (!req || !json) return;
    OwnedPayloadResponse* resp = new (std::nothrow) OwnedPayloadResponse(json, len, status);
    if (!resp || !resp->_sourceValid()) {
        delete resp;
        // A fragmented Classic heap can reject the page snapshot even though
        // its boot-reserved receive workspace is free. Borrow that workspace
        // for this response; its lease still excludes configuration writes.
        Serial.printf("[WebServer] Large JSON response using reserved workspace (%u bytes)\n",
                      (unsigned)len);
        _sendBorrowedWebRxJson(req, json, len, status);
        return;
    }
    _finalizeJsonResponse(resp);
    req->send(resp);
}



// ── WiFi AP setup ─────────────────────────────────────────────
static void _startWiFi() {
    // begin() is called once on a freshly booted runtime.  Do not stop and
    // immediately restart the WiFi driver here: on current IDF builds the stop
    // is asynchronous, and starting AP mode while it is still stopping fails
    // netstack registration with ESP_ERR_WIFI_STOP_STATE (0x3014).  That leaves
    // ICMP alive but HTTP unavailable for roughly a TCP timeout after warm boot.
    MDNS.end();
    WiFi.persistent(false);
    WiFi.mode(WIFI_AP);
    const IPAddress apIP(192, 168, 4, 1);
    const IPAddress apGateway(192, 168, 4, 1);
    const IPAddress apSubnet(255, 255, 255, 0);
    // The ECU forgets its address leases at a restart, while phones and PCs
    // often keep theirs. Giving out the same first addresses again made two
    // devices share one, and Windows then dropped its address. Each boot uses
    // the next block of 11 addresses (.2 to .243).
    const uint8_t firstLease = 2 + (EngineData::instance().bootCount % 22) * 11;
    WiFi.softAPConfig(apIP, apGateway, apSubnet, IPAddress(192, 168, 4, firstLease));
    const char* ssidFull = HardwareConfig::profileId[0] ? HardwareConfig::profileId : "OpenTurbine";
    // IEEE 802.11 SSID max is 32 bytes — clamp an over-long profile_id at
    // use only (the stored profile_id keeps its full value; the Hardware
    // page warns above 32 bytes but never blocks the save).
    char ssid[33];
    strncpy(ssid, ssidFull, sizeof(ssid) - 1);
    ssid[sizeof(ssid) - 1] = '\0';
    if (strlen(ssidFull) > 32) {
        // don't end on a UTF-8 character split by the byte clamp
        int i = 31;
        while (i > 0 && ((unsigned char)ssid[i] & 0xC0) == 0x80) i--;
        unsigned char lead = (unsigned char)ssid[i];
        int expect = lead >= 0xF0 ? 4 : (lead >= 0xE0 ? 3 : (lead >= 0xC0 ? 2 : 1));
        if (i + expect > 32) ssid[i] = '\0';
    }
    const char* pwd  = HardwareConfig::wifiPassword[0] ? HardwareConfig::wifiPassword : nullptr;
    bool apOk = WiFi.softAP(ssid, pwd);  // SSID = hardware profile_id; password optional
    int8_t txPowerQdbm = (int8_t)constrain(HardwareConfig::wifiTxPowerDbm, 2, 20) * 4;
    esp_wifi_set_max_tx_power(txPowerQdbm);
    // Minimize WiFi power-save latency.  WIFI_PS_NONE keeps the ESP32 radio
    // always-on; DTIM=1 tells connected stations to wake at every beacon (~100 ms)
    // instead of the default every 3rd, preventing multi-second TCP stalls caused
    // by Windows/mobile WiFi adapters sleeping between beacons.
    esp_wifi_set_ps(WIFI_PS_NONE);
    {
        wifi_config_t ap_cfg;
        esp_wifi_get_config(WIFI_IF_AP, &ap_cfg);
        ap_cfg.ap.dtim_period = 1;
        esp_wifi_set_config(WIFI_IF_AP, &ap_cfg);
    }
    IPAddress activeIp = WiFi.softAPIP();
    Serial.printf("[WiFi] AP: %s  IP: %s  %s  TX=%d dBm %s\n", ssid, activeIp.toString().c_str(),
                  pwd ? "(password protected)" : "(open network)",
                  (int)HardwareConfig::wifiTxPowerDbm,
                  apOk ? "" : "(softAP start reported failure)");

    // Captive portal DNS — answers all DNS queries with our IP so phones
    // open the dashboard automatically when joining the AP.
    Serial.println(CaptiveDns::start(activeIp) ? "[WiFi] Captive portal DNS started"
                                               : "[WiFi] Captive portal DNS unavailable");

    // mDNS is convenience only. A Classic carrying a named PCB profile needs
    // that heap for deterministic page/config streaming; the captive portal
    // and fixed 192.168.4.1 address remain available. Generic Classic and S3
    // targets keep the friendly ot.local alias.
#if defined(OT_PLATFORM_ESP32S3)
    constexpr bool enableMdns = true;
#else
    const bool enableMdns = !PcbProfileManager::active();
#endif
    if (enableMdns && MDNS.begin("ot")) {
        MDNS.addService("http", "tcp", 80);
        Serial.println("[WiFi] mDNS: http://ot.local");
    }
}

static void _scheduleRestart(const char* reason, uint32_t delayMs = 5000) {
    _pendingRestartReason = reason;
    _hwRebootScheduledMs = millis() + delayMs;
    _hwRebootPending = true;
}

static void _restartCleanly(const char* reason) {
    Serial.printf("[WebServer] Restarting: %s\n", reason ? reason : "requested");
    // The response has already had the scheduled restart delay to flush.  Do
    // not tear down AsyncTCP, DNS, or the AP from webTask: active request PCBs
    // are owned by lwIP's tcpip task and a concurrent Wi-Fi/server teardown can
    // move one to CLOSED while tcp_receive is still processing its final ACK.
    // ESP.restart() performs the platform shutdown in the correct context.
    ESP.restart();
}

// ── Telemetry JSON builder ────────────────────────────────────
// The boot snapshot owns static metadata; compact v2 carries every live value
// and binary state on each REST response.
static bool _registryOutputAvailable(const ChannelRegistry::Channel& channel) {
    if (!channel.installed) return false;
    if (channel.driver == ChannelRegistry::I2cRelay)
        return I2CDeviceManager::channelAvailable(channel) &&
               !I2CDeviceManager::channelRechecking(channel);
    if (PcbPowerStage::ownsPin(channel.pin)) return PcbPowerStage::ready();
    return channel.pin >= 0;
}

// Raw ADC calibration can use a recent conversion outside the old validity
// window. A cached conversion from a missing ADC must not count as a sample.
static bool _freshCalibrationAdc(const EngineData& ed, uint8_t input, uint32_t now) {
    return ed.registryInputSampleSeq[input] != 0 &&
           uint32_t(now - ed.registryInputSampleMs[input]) <= 500;
}

static bool _restartForFullSettingsSave() {
#if defined(OT_PLATFORM_ESP32)
    return true;
#else
    // Do not stream and rebuild a complete settings tree in the loop that
    // services the physical output-enable heartbeat.
    return PcbPowerStage::active();
#endif
}

static size_t _buildCompactTelemetry(char* buf, size_t len, JsonDocument& doc) {
    alignas(EngineData) uint8_t snapshotStorage[sizeof(EngineData)];
    const uint32_t snapshotVersion = EngineData::readPublishedSnapshot(
        snapshotStorage, sizeof(snapshotStorage));
    const auto& ed = *reinterpret_cast<const EngineData*>(snapshotStorage);
    doc.clear();

    // Compact telemetry v2. The boot-time /api/data document owns labels,
    // capabilities, units, limits and registry IDs. This frame carries only
    // live values, flags and short changing status strings. Fixed-position
    // arrays avoid repeating dozens of JSON keys and let every numerical and
    // binary dashboard value travel at 3 Hz without exceeding one TCP MSS.
    doc["cv"] = 2;
    doc["s"] = snapshotVersion;
    doc["m"] = (uint8_t)ed.mode;

    float inputNorm = 0.0f;
    if (HardwareConfig::throttleInputRcPwm) {
        inputNorm = ed.rcThrottleValid ? ed.rcThrottleNorm : 0.0f;
    } else {
        const int range = Config::throttleMaxRaw - Config::throttleMinRaw;
        if (range != 0) inputNorm = constrain(
            (ed.throttleInputRaw - Config::throttleMinRaw) / (float)range, 0.0f, 1.0f);
    }
    const long remainingMs = (long)(ed.extraCooldownUntilMs - millis());
    const int cooldownS = (ed.extraCooldownActive && remainingMs > 0)
        ? (int)(remainingMs / 1000L) : 0;
    auto q = doc["v"].to<JsonArray>();
    // RPM and temperatures use whole units; pressure uses centibar so the
    // browser can display either 0.1 bar or 0.1 psi without coarse steps.
    // Demands use tenths of a percent and electrical currents are deciamps.
    q.add((int)lroundf(ed.n1Rpm));                         // 0
    q.add((int)lroundf(ed.n2Rpm));                         // 1
    q.add((int)lroundf(ed.n1RpmAccel));                    // 2
    q.add((int)lroundf(ed.n2RpmAccel));                    // 3
    q.add((int)lroundf(ed.tot));                           // 4
    q.add((int)lroundf(ed.tit));                           // 5
    q.add((int)lroundf(ed.oilPressure * 100.0f));          // 6
    q.add((int)lroundf(ed.p1 * 100.0f));                   // 7
    q.add((int)lroundf(ed.p2 * 100.0f));                   // 8
    q.add((int)lroundf(ed.fuelPressure * 100.0f));         // 9
    q.add((int)lroundf(ed.fuelFlow * 10.0f));              // 10
    q.add((int)lroundf(ed.oilTemp));                       // 11
    q.add((int)lroundf(ed.battVoltage * 10.0f));           // 12
    q.add((int)lroundf(ed.torque * 10.0f));                // 13
    q.add((int)lroundf(ed.thrust * 10.0f));                // 14
    q.add(ed.throttleInputRaw);                            // 15
    q.add(ed.idleInputRaw);                                // 16
    q.add((int)lroundf(inputNorm * 1000.0f));              // 17
    q.add((int)lroundf(ed.rcThrottleNorm * 1000.0f));      // 18
    q.add((int)lroundf(ed.throttleDemand * 1000.0f));      // 19
    q.add((int)lroundf(ed.mainFuelAppliedDemand * 1000.0f));// 20
    q.add((int)lroundf(ed.oilPumpPct * 10.0f));            // 21
    q.add((int)lroundf(ed.oilTargetBar * 100.0f));         // 22
    q.add((int)lroundf(ed.propPitchDemand * 1000.0f));     // 23
    q.add((int)lroundf(ed.abFuelOffset * 1000.0f));        // 24
    q.add((int)lroundf(ed.starterDemand * 1000.0f));       // 25
    q.add((int)lroundf(ed.abPumpDemand * 1000.0f));        // 26
    q.add((int)lroundf(ed.fuelPump2Demand * 1000.0f));     // 27
    q.add((int)lroundf(ed.glowPlugDemand * 1000.0f));      // 28
    q.add((int)lroundf(ed.wetGlowFuelDemand * 1000.0f));   // 29
    q.add((int)lroundf(ed.coolFanDemand * 1000.0f));       // 30
    q.add((int)lroundf(ed.oilScavengeDemand * 1000.0f));   // 31
    q.add((int)lroundf(ed.bleedValveDemand * 1000.0f));    // 32
    q.add((int)lroundf(ed.glowCurrentAmps * 10.0f));       // 33
    q.add((int)lroundf(ed.igniterCurrentAmps * 10.0f));    // 34
    q.add((int)lroundf(ed.igniter2CurrentAmps * 10.0f));   // 35
    q.add((int)lroundf(ed.oilPumpCurrentAmps * 10.0f));    // 36
    q.add((int)lroundf(ed.maxN1));                         // 37
    q.add((int)lroundf(ed.maxN2));                         // 38
    q.add((int)lroundf(ed.maxTot));                        // 39
    q.add((int)lroundf(ed.maxTit));                        // 40
    q.add((int)lroundf(ed.maxP1 * 100.0f));                // 41
    q.add((int)lroundf(ed.maxP2 * 100.0f));                // 42
    q.add((int)lroundf(ed.maxOilTemp));                    // 43
    q.add((int)lroundf(ed.maxBattVoltage * 10.0f));        // 44
    q.add((int)lroundf(ed.maxFuelPressure * 100.0f));      // 45
    q.add((int)lroundf(ed.totRiseRate));                   // 46
    if (HardwareConfig::hasTorque && isfinite(ed.turboPower)) q.add((int)lroundf(ed.turboPower)); // 47
    else q.add(nullptr);
    q.add(cooldownS);                                      // 48
    q.add((int)ed.relightAttempts);                        // 49
    q.add(ed.flameSensorRaw);                              // 50
    q.add(ed.oilPressureRaw);                              // 51
    q.add(ed.p1Raw);                                       // 52
    q.add(ed.p2Raw);                                       // 53
    q.add(ed.fuelPressRaw);                                // 54
    q.add(ed.oilTempRaw);                                  // 55
    q.add(ed.battVoltageRaw);                              // 56
    q.add(ed.torqueRaw);                                   // 57
    q.add(ed.thrustRaw);                                   // 58
    q.add(ed.fuelFlowRaw);                                 // 59
    q.add(g_sensorGlowCurrent.rawCounts());                 // 60
    q.add(g_sensorIgniterCurrent.rawCounts());              // 61
    q.add(g_sensorIgniter2Current.rawCounts());             // 62
    q.add(g_sensorOilPumpCurrent.rawCounts());              // 63
    q.add((int)lroundf(ed.lastRunFlameAvg * 10.0f));        // 64
    q.add((uint32_t)ed.lastRunFlameSamples);                // 65
    q.add(ed.minOilPressure >= 0.0f
        ? (int)lroundf(ed.minOilPressure * 100.0f) : -1);    // 66
    uint32_t liveRunSeconds = Config::totalRunSeconds;
    if (ed.mode == SysMode::RUNNING && !ed.benchMode && !ed.devMode)
        liveRunSeconds += (millis() - ed.runStartMs) / 1000;
    q.add(liveRunSeconds);                                  // 67
    q.add(Config::runCount);                                // 68
    q.add(Config::startAttemptCount);                       // 69
    q.add((int)ed.abSeqBlockIdx);                           // 70
    q.add((int)ed.abSeqBlockTotal);                         // 71
    q.add(ed.abFlameRaw);                                   // 72
    q.add(lroundf(ed.mainFuelMappingMinimum * 1000.0f));      // 73
    q.add(ed.mainFuelMappingControllerId);                   // 74

    auto setFlag = [](uint32_t& mask, uint8_t bit, bool on) {
        if (on) mask |= (1UL << bit);
    };
    uint32_t f = 0, f2 = 0, f3 = 0;
    const bool faultClearAllowed = ed.faultLatched && !ed.dryOilStopActive &&
        ed.hardwareReady && ed.watchdogReady && Config::profileMatch && !ed.configLocked &&
        !OutputActivity::anyPhysicalDemand(false);
    setFlag(f, 0, ed.faultLatched); setFlag(f, 1, ed.dryOilStopActive);
    setFlag(f, 2, faultClearAllowed); setFlag(f, 3, ed.n1Healthy);
    setFlag(f, 4, ed.n2Healthy); setFlag(f, 5, ed.totHealthy);
    setFlag(f, 6, ed.titHealthy); setFlag(f, 7, ed.oilHealthy);
    setFlag(f, 8, ed.p1Healthy); setFlag(f, 9, ed.p2Healthy);
    setFlag(f,10, ed.fuelPressHealthy); setFlag(f,11, ed.fuelFlowHealthy);
    setFlag(f,12, ed.oilTempHealthy); setFlag(f,13, ed.battHealthy);
    setFlag(f,14, ed.torqueHealthy); setFlag(f,15, ed.thrustHealthy);
    setFlag(f,16, ed.flameHealthy); setFlag(f,17, ed.flameDetected);
    setFlag(f,18, ed.starterEnabled); setFlag(f,19, ed.fuelSolOpen);
    setFlag(f,20, ed.igniterOn); setFlag(f,21, ed.igniter2On);
    setFlag(f,22, ed.stopSwitchActive); setFlag(f,23, ed.startSwitchActive);
    setFlag(f,24, ed.startSwitchHealthy); setFlag(f,25, ed.startSwitchReady);
    setFlag(f,26, ed.limpMode); setFlag(f,27, ed.dynamicIdleEnabled);
    setFlag(f,28, ed.manualRelightActive); setFlag(f,29, ed.oilFailsafeActive);
    setFlag(f,30, ed.standbyOilFeedActive); setFlag(f,31, ed.surgeDetected);

    setFlag(f2, 0, ed.devMode); setFlag(f2, 1, ed.benchMode);
    setFlag(f2, 2, ed.relightArmed); setFlag(f2, 3, ed.extraCooldownActive);
    setFlag(f2, 4, ed.abTriggerActive); setFlag(f2, 5, ed.abFlameOn);
    setFlag(f2, 6, ed.abFlameHealthy); setFlag(f2, 7, ed.abPermitted);
    setFlag(f2, 8, ed.abExecutionActive); setFlag(f2, 9, ed.abSolOpen);
    setFlag(f2,10, ed.glowPlugHot); setFlag(f2,11, ed.glowCurrentHealthy);
    setFlag(f2,12, ed.igniterCurrentHealthy); setFlag(f2,13, ed.igniter2CurrentHealthy);
    setFlag(f2,14, ed.oilPumpCurrentHealthy); setFlag(f2,15, ed.oilPumpOvercurrent);
    setFlag(f2,16, ed.oilFlowWarningActive); setFlag(f2,17, ed.airstarterOpen);
    setFlag(f2,18, ed.mainFuelProtectionActive); setFlag(f2,19, ed.configVersionMismatch);
    setFlag(f2,20, ed.throttleInputValid); setFlag(f2,21, ed.idleInputValid);
    setFlag(f2,22, ed.rcThrottleValid); setFlag(f2,23, ed.rcIdleValid);
    setFlag(f2,24, ed.abArmSwitchOn); setFlag(f2,25, ed.configStorageFault);
    setFlag(f2,26, ed.hardwareReady); setFlag(f2,27, ed.watchdogReady);
    setFlag(f2,28, ed.recoveryLockout); setFlag(f2,29, SessionLogger::healthy());
    setFlag(f2,30, SessionLogger::captureActive());
    setFlag(f2,31, _limitedStartRejectReason() == nullptr);
    setFlag(f3, 0, ed.stopSwitchConfigured);
    setFlag(f3, 1, ed.stopSwitchHealthy);
    setFlag(f3, 2, ed.throttleFeedbackInhibited);
    setFlag(f3, 3, ed.automaticLimpLatched);
    setFlag(f3, 4, ed.runningFeedbackLost);
    doc["f"] = f; doc["g"] = f2; doc["h"] = f3;

    uint32_t inputOnMask = 0;
    uint32_t inputHealthyMask = 0;
    uint32_t calibrationAdcMask = 0;
    const uint32_t calibrationNow = millis();
    uint32_t outputOnMask = 0;
    uint32_t outputAvailableMask = 0;
    for (uint8_t i = 0; i < HardwareConfig::channelRegistry.inputCount && i < 32; ++i) {
        if (ed.registryInputValue[i] >= 0.5f) inputOnMask |= (1UL << i);
        if (ed.registryInputHealthy[i]) inputHealthyMask |= (1UL << i);
        if (HardwareConfig::channelRegistry.inputs[i].driver == ChannelRegistry::I2cAnalog &&
            _freshCalibrationAdc(ed, i, calibrationNow)) calibrationAdcMask |= (1UL << i);
    }
    for (uint8_t i = 0; i < HardwareConfig::channelRegistry.outputCount && i < 32; ++i) {
        if (_registryOutputAvailable(HardwareConfig::channelRegistry.outputs[i])) outputAvailableMask |= (1UL << i);
        if (RelayDemand::requested(ed.registryOutputDemand[i])) outputOnMask |= (1UL << i);
    }
    uint32_t diOnMask = 0;
    for (uint8_t i = 0; i < HardwareConfig::MAX_DI && i < 32; ++i)
        if (ed.diState[i]) diOnMask |= (1UL << i);
    uint32_t outputCurrentHealthyMask = 0;
    for (uint8_t i = 0; i < HardwareConfig::channelRegistry.outputCount && i < 32; ++i)
        if (ed.registryOutputCurrentHealthy[i]) outputCurrentHealthyMask |= (1UL << i);
    doc["io"] = inputOnMask; doc["ih"] = inputHealthyMask;
    doc["ia"] = calibrationAdcMask;  // bit per fresh I2C ADC conversion
    doc["pr"] = (int)lroundf(ed.phaseTorqueRpm);
    doc["oa"] = outputAvailableMask;
    doc["oo"] = outputOnMask; doc["oh"] = outputCurrentHealthyMask;
    doc["di"] = diOnMask;
    if (ed.battVoltageAdcMv > 0) {
        auto supplyVoltage = doc["bv"].to<JsonArray>();
        supplyVoltage.add(ed.battVoltageAdcMv);
        supplyVoltage.add((int)lroundf(ed.battVoltage * 100.0f));
    }

    if (HardwareConfig::variables.available(ControlVariables::Base)) {
        auto values = doc["vv"].to<JsonArray>();
        for (uint8_t i = 0; HardwareConfig::variables.available(ControlVariables::Base + i); ++i)
            values.add(float(ed.internalVariableValues[i]));
    }
    auto iv = doc["iv"].to<JsonArray>();
    auto ir = doc["ir"].to<JsonArray>();
    for (uint8_t i = 0; i < HardwareConfig::channelRegistry.inputCount; ++i) {
        iv.add((float)lroundf(ed.registryInputValue[i] * 1000.0f) / 1000.0f);
        const auto& channel = HardwareConfig::channelRegistry.inputs[i];
        const bool flowPulse = channel.driver == ChannelRegistry::Pulse && !strcmp(channel.role, "flow");
        ir.add(flowPulse ? 0 : ed.registryInputRaw[i]);
    }
    auto ov = doc["ov"].to<JsonArray>();
    auto oc = doc["oc"].to<JsonArray>();
    for (uint8_t i = 0; i < HardwareConfig::channelRegistry.outputCount; ++i) {
        ov.add((int)lroundf(OutputActivity::logicalDemand(HardwareConfig::channelRegistry.outputs[i], i, ed) * 1000.0f));
        oc.add((int)lroundf(ed.registryOutputCurrentAmps[i] * 10.0f));
    }

    doc["am"] = (uint8_t)ed.abMode;
    auto sq = doc["sq"].to<JsonArray>();
    sq.add((int)ed.seqBlockIdx);
    sq.add((int)ed.seqBlockTotal);
    if (ed.currentBlock[0]) sq.add(uint32_t(millis() - ed.seqStepStartedMs) / 100 / 10.0);
    doc["rs"] = FlightRecorder::lastRunSeconds();
    doc["u"] = ed.uptimeMs / 1000;
    doc["bc"] = ed.bootCount;
    doc["rr"] = ed.resetReason;
    if (PcbPowerStage::resetRequired()) doc["pbr"] = true;
    if (_liveTuningOpen(ed)) doc["lt"] = true;
    if (ed.mode == SysMode::STANDBY || ed.limpOverrideSensor)
        doc["sf"] = FeedbackRequirements::requiredStartFailureMask(ed, millis());
    const uint32_t eligible = FeedbackRequirements::eligibleStartOverride(ed, millis());
    doc["lg"] = SessionLogger::droppedRows();
    doc["lq"] = SessionLogger::queuedRows();
    doc["lc"] = SessionLogger::errorCode();
    uint32_t textRevision = 2166136261UL;
    auto hashText = [&textRevision](const char* text) {
        if (!text) text = "";
        while (*text) {
            textRevision ^= (uint8_t)*text++;
            textRevision *= 16777619UL;
        }
        textRevision ^= 0xffu;
        textRevision *= 16777619UL;
    };
    hashText(ed.lastEvent); hashText(ed.faultDescription); hashText(ed.currentBlock);
    hashText(ed.seqWaitReason); hashText(ed.seqLastResult); hashText(ed.seqFaultBlock);
    hashText(ed.idleControllerState);
    hashText(ed.abInhibitReason); hashText(ed.abFaultReason);
    hashText(ed.abCurrentBlock); hashText(ed.abSeqWaitReason);
    hashText(ed.throttleCommandOwner); hashText(ed.propPitchCommandOwner);
    hashText(ed.oilCommandOwner); hashText(ed.governorControllerState);
    hashText(eligible != FeedbackRequirements::NONE
        ? FeedbackRequirements::sensorName(eligible) : "");
    textRevision ^= ed.limpOverrideSensor;
    hashText(SessionLogger::currentPath());
    doc["tr"] = textRevision;

    const size_t measured = measureJson(doc);
    if (measured + 1 > len || measured > COMPACT_TELEMETRY_MAX) {
        Serial.printf("[Web] Compact telemetry v2 overflow (%u bytes)\n",
                      (unsigned)measured);
        return len;
    }
    return serializeJson(doc, buf, len);
}

static size_t _buildTelemetryText(char* buf, size_t len, JsonDocument& doc) {
    alignas(EngineData) uint8_t snapshotStorage[sizeof(EngineData)];
    EngineData::readPublishedSnapshot(snapshotStorage, sizeof(snapshotStorage));
    const auto& ed = *reinterpret_cast<const EngineData*>(snapshotStorage);
    doc.clear();
    doc["last_event"] = ed.lastEvent;
    doc["fault_description"] = ed.faultDescription;
    doc["current_block"] = ed.currentBlock;
    doc["block_label"] = HardwareConfig::customBlockLabel(ed.currentBlock);
    doc["seq_wait_reason"] = ed.seqWaitReason[0] ? ed.seqWaitReason : nullptr;
    doc["seq_last_result"] = ed.seqLastResult[0] ? ed.seqLastResult : nullptr;
    doc["seq_fault_block"] = ed.seqFaultBlock[0] ? ed.seqFaultBlock : nullptr;
    doc["idle_controller_state"] = ed.idleControllerState;
    doc["ab_inhibit_reason"] = ed.abInhibitReason;
    doc["ab_fault_reason"] = ed.abFaultReason;
    doc["ab_current_block"] = ed.abCurrentBlock;
    doc["ab_block_label"] = HardwareConfig::customBlockLabel(ed.abCurrentBlock);
    doc["ab_seq_wait_reason"] = ed.abSeqWaitReason[0] ? ed.abSeqWaitReason : nullptr;
    doc["throttle_command_owner"] = ed.throttleCommandOwner;
    doc["prop_pitch_command_owner"] = ed.propPitchCommandOwner;
    doc["oil_command_owner"] = ed.oilCommandOwner;
    doc["governor_controller_state"] = ed.limpMode
        ? "Reduced-power mode" : ed.governorControllerState;
    const uint32_t eligible = FeedbackRequirements::eligibleStartOverride(ed, millis());
    doc["limited_start_sensor"] = eligible != FeedbackRequirements::NONE
        ? FeedbackRequirements::sensorName(eligible) : nullptr;
    doc["limp_override_sensor"] = ed.limpOverrideSensor ?
        FeedbackRequirements::sensorName(ed.limpOverrideSensor) : nullptr;
    doc["session_log_path"] = SessionLogger::currentPath();
    return _serializeJsonBounded(doc, buf, len);
}

#if defined(OT_PLATFORM_ESP32S3)
static void _sendWorkspaceSnapshot(AsyncWebServerRequest* req, JsonDocument& doc);
#endif

// Shorter numbers keep the snapshot within the response buffer.
static __attribute__((noinline)) float _rounded(float value, int scale) {
    return (float)(int)(value * scale) / scale;
}

static void _sendTelemetrySnapshot(AsyncWebServerRequest* req, JsonDocument& doc) {
    alignas(EngineData) uint8_t snapshotStorage[sizeof(EngineData)];
    const uint32_t snapshotVersion = EngineData::readPublishedSnapshot(snapshotStorage, sizeof(snapshotStorage));
    const auto& ed = *reinterpret_cast<const EngineData*>(snapshotStorage);
    doc.clear();
    doc["_full_snapshot"] = true;
    doc["snapshot_id"] = snapshotVersion;
    const float p1Bar = ed.p1;
    const float p2Bar = ed.p2;
    const float maxP1Bar = ed.maxP1;
    const float maxP2Bar = ed.maxP2;

    // ── Fast fields — sent every pull cycle (~500 ms) ─────────────────────
    doc["mode"]                  = sysModeStr(ed.mode);
    doc["fault_clear_allowed"]   = ed.faultLatched && !ed.dryOilStopActive &&
                                      ed.hardwareReady && ed.watchdogReady &&
                                      Config::profileMatch && !ed.configLocked &&
                                      !OutputActivity::anyPhysicalDemand(false);
    doc["n1"]                    = (int)ed.n1Rpm;
    doc["n2"]                    = (int)ed.n2Rpm;
    doc["n1_rpm_accel"]          = (int)ed.n1RpmAccel;   // RPM/s — predictive limiter / advanced idle
    doc["n2_rpm_accel"]          = (int)ed.n2RpmAccel;
    doc["tot"]                   = _rounded(ed.tot, 10);
    doc["tit"]                   = _rounded(ed.tit, 10);
    static constexpr struct { const char* key; volatile bool EngineData::*member; } flags[] = {
        {"fault_latched", &EngineData::faultLatched},
        {"dry_oil_stop_active", &EngineData::dryOilStopActive},
        {"flame", &EngineData::flameDetected},
        {"p1_healthy", &EngineData::p1Healthy},
        {"p2_healthy", &EngineData::p2Healthy},
        {"flame_healthy", &EngineData::flameHealthy},
        {"fuel_press_healthy", &EngineData::fuelPressHealthy},
        {"fuel_flow_healthy", &EngineData::fuelFlowHealthy},
        {"starter_enabled", &EngineData::starterEnabled},
        {"fuel_sol_open", &EngineData::fuelSolOpen},
        {"igniter_on", &EngineData::igniterOn},
        {"igniter2_on", &EngineData::igniter2On},
        {"mavlink_throttle_valid", &EngineData::mavlinkThrottleValid},
        {"n1_healthy", &EngineData::n1Healthy},
        {"n2_healthy", &EngineData::n2Healthy},
        {"tot_healthy", &EngineData::totHealthy},
        {"tit_healthy", &EngineData::titHealthy},
        {"oil_healthy", &EngineData::oilHealthy},
        {"dynamic_idle_enabled", &EngineData::dynamicIdleEnabled},
        {"limp_mode", &EngineData::limpMode},
        {"stop_switch_active", &EngineData::stopSwitchActive},
        {"stop_switch_configured", &EngineData::stopSwitchConfigured},
        {"stop_switch_healthy", &EngineData::stopSwitchHealthy},
        {"start_switch_active", &EngineData::startSwitchActive},
        {"start_switch_healthy", &EngineData::startSwitchHealthy},
        {"start_switch_ready", &EngineData::startSwitchReady},
        {"manual_relight_active", &EngineData::manualRelightActive},
        {"oil_failsafe_active", &EngineData::oilFailsafeActive},
        {"standby_oil_feed_active", &EngineData::standbyOilFeedActive},
        {"dev_mode", &EngineData::devMode},
        {"skip_safety_checks", &EngineData::skipSafetyChecks},
        {"bench_mode", &EngineData::benchMode},
        {"relight_armed", &EngineData::relightArmed},
        {"extra_cooldown_active", &EngineData::extraCooldownActive},
        {"config_version_mismatch", &EngineData::configVersionMismatch},
        {"surge_detected", &EngineData::surgeDetected},
        {"ab_arm_switch_on", &EngineData::abArmSwitchOn},
        {"ab_flame_on", &EngineData::abFlameOn},
        {"ab_flame_healthy", &EngineData::abFlameHealthy},
        {"ab_permitted", &EngineData::abPermitted},
        {"ab_execution_active", &EngineData::abExecutionActive},
        {"main_fuel_protection_active", &EngineData::mainFuelProtectionActive},
        {"throttle_feedback_inhibited", &EngineData::throttleFeedbackInhibited},
        {"ab_sol_open", &EngineData::abSolOpen},
        {"auto_limp", &EngineData::automaticLimpLatched},
        {"feedback_lost", &EngineData::runningFeedbackLost},
        {"oil_temp_healthy", &EngineData::oilTempHealthy},
        {"batt_healthy", &EngineData::battHealthy},
        {"torque_healthy", &EngineData::torqueHealthy},
        {"thrust_healthy", &EngineData::thrustHealthy},
        {"glow_plug_hot", &EngineData::glowPlugHot},
        {"glow_current_healthy", &EngineData::glowCurrentHealthy},
        {"igniter_current_healthy", &EngineData::igniterCurrentHealthy},
        {"igniter2_current_healthy", &EngineData::igniter2CurrentHealthy},
        {"oil_pump_current_healthy", &EngineData::oilPumpCurrentHealthy},
        {"oil_pump_overcurrent", &EngineData::oilPumpOvercurrent},
        {"oil_flow_warning", &EngineData::oilFlowWarningActive},
        {"airstarter_open", &EngineData::airstarterOpen},
        {"config_storage_fault", &EngineData::configStorageFault},
        {"hardware_ready", &EngineData::hardwareReady},
        {"watchdog_ready", &EngineData::watchdogReady},
        {"recovery_lockout", &EngineData::recoveryLockout},
    };
    for (const auto& flag : flags) doc[flag.key] = (bool)(ed.*(flag.member));
    doc["oil"]                   = _rounded(ed.oilPressure, 100);
    doc["oil_raw"]               = ed.oilPressureRaw;
    doc["oil_demand"]            = _rounded(ed.oilTargetBar, 100);
    doc["flame_raw"]             = ed.flameSensorRaw;
    doc["last_run_flame_avg"]    = _rounded(ed.lastRunFlameAvg, 10);
    doc["last_run_flame_samples"] = ed.lastRunFlameSamples;
    doc["torque_raw"]            = ed.torqueRaw;
    doc["torque_phase_rpm"]     = (int)lroundf(ed.phaseTorqueRpm);
    doc["p1"]                    = _rounded(std::max(0.0f, p1Bar), 100);
    doc["p2"]                    = _rounded(std::max(0.0f, p2Bar), 100);
    doc["p1_raw"]                = ed.p1Raw;
    doc["p2_raw"]                = ed.p2Raw;
    doc["max_p1"]                = _rounded(maxP1Bar, 100);
    doc["max_p2"]                = _rounded(maxP2Bar, 100);
    float fuelPressBar           = _rounded(ed.fuelPressure, 100);
    doc["fuel_press"]            = fuelPressBar;
    doc["fuel_press_raw"]        = ed.fuelPressRaw;
    doc["max_fuel_press"]        = _rounded(ed.maxFuelPressure, 100);
    doc["fuel_flow"]             = _rounded(ed.fuelFlow, 100);
    doc["fuel_flow_type"]        = HardwareConfig::fuelFlowType;
    doc["fuel_flow_raw"]         = ed.fuelFlowRaw;
    doc["batt_voltage_raw"]      = ed.battVoltageRaw;
    if (ed.battVoltageAdcMv > 0) doc["batt_voltage_adc_mv"] = ed.battVoltageAdcMv;
    doc["glow_current_raw"]      = g_sensorGlowCurrent.rawCounts();
    doc["igniter_current_raw"]   = g_sensorIgniterCurrent.rawCounts();
    doc["igniter2_current_raw"]  = g_sensorIgniter2Current.rawCounts();
    doc["oil_pump_current_raw"]  = g_sensorOilPumpCurrent.rawCounts();
    // ── Throttle / idle demand ─────────────────────────────────────────────
    doc["throttle_input_raw"]    = ed.throttleInputRaw;
    {
        float inputNorm = 0.0f;
        if (HardwareConfig::throttleInputRcPwm) {
            inputNorm = ed.rcThrottleValid ? ed.rcThrottleNorm : 0.0f;
        } else {
            int range = Config::throttleMaxRaw - Config::throttleMinRaw;
            if (range != 0) inputNorm = constrain((ed.throttleInputRaw - Config::throttleMinRaw) /
                                                  (float)range, 0.0f, 1.0f);
        }
        doc["throttle_input_norm"] = _rounded(inputNorm, 1000);
    }
    doc["throttle_demand"]       = _rounded(ed.throttleDemand, 1000);
    // Report the command actually written at the actuator boundary. Computing
    // it again here can race the control loop between its per-tick demand reset
    // and controller passes, briefly displaying zero while fuel is physically
    // being commanded.
    float throttleEffective = ed.mainFuelAppliedDemand;
    doc["throttle_effective"]    = _rounded(throttleEffective, 1000);
    doc["ab_fuel_offset"]        = _rounded(ed.abFuelOffset, 1000);
    doc["starter_demand"]        = _rounded(ed.starterDemand, 1000);
    doc["idle_input_raw"]        = ed.idleInputRaw;
    doc["throttle_input_type"]   = !HardwareConfig::hasThrottleInput ? "none" :
                                   (HardwareConfig::throttleInputRcPwm ? "servo" : "adc");
    doc["idle_input_type"]       = !HardwareConfig::hasIdleInput ? "none" :
                                   (HardwareConfig::idleInputRcPwm ? "servo" : "adc");
    if (HardwareConfig::throttleInputRcPwm) doc["throttle_input_us"] = ed.throttleInputRaw;
    if (HardwareConfig::idleInputRcPwm)     doc["idle_input_us"]     = ed.idleInputRaw;
    doc["rc_throttle_norm"]      = _rounded(ed.rcThrottleNorm, 1000);
    doc["mavlink_throttle"]=(float)ed.mavlinkThrottleDemand;
    doc["mavlink_throttle_age_ms"]=(uint32_t)ed.mavlinkThrottleAgeMs;
    // ── Health, actuators, switches ───────────────────────────────────────
    doc["oil_pct"]               = (int)ed.oilPumpPct;
    const bool idlePressureSource = Config::idleSource >= 2;
    doc["idle_target"]           = idlePressureSource ? HardwareConfig::idleTarget(1,Config::idleTargetPressure)
                                                       : HardwareConfig::idleTarget(0,Config::idleTargetRpm);
    doc["idle_target_unit"]      = idlePressureSource ? "bar" : "rpm";
    doc["idle_controller_state"] = ed.idleControllerState;
    doc["throttle_command_owner"] = ed.throttleCommandOwner;
    doc["prop_pitch_command_owner"] = ed.propPitchCommandOwner;
    doc["oil_command_owner"] = ed.oilCommandOwner;
    doc["last_event"]            = ed.lastEvent;
    doc["live_tuning"]           = _liveTuningOpen(ed);
    if (_liveTuningOpen(ed)) {
        // Channels that may be calibrated now; @ marks the current of an output.
        const auto& reg = HardwareConfig::channelRegistry;
        JsonArray open = doc["live_calibration"].to<JsonArray>();
        for (uint8_t i = 0; i < reg.inputCount; ++i)
            if (!LiveValues::calibrationBlocked(reg.inputs[i])) open.add(reg.inputs[i].id);
        for (uint8_t i = 0; i < reg.outputCount; ++i)
            if (!LiveValues::calibrationBlocked(reg.outputs[i])) open.add(String("@") + reg.outputs[i].id);
    }
    doc["relight_attempts"]      = (int)ed.relightAttempts;
    {
        unsigned long now = millis();
        long remainingMs = (long)(ed.extraCooldownUntilMs - now);
        int remS = (ed.extraCooldownActive && remainingMs > 0)
                   ? (int)((unsigned long)remainingMs / 1000UL) : 0;
        doc["extra_cooldown_remaining_s"] = remS;
    }
    doc["profile_match"]         = Config::profileMatch;
    doc["limp_throttle_cap"]     = Config::limpMaxThrottlePct;
    doc["fw_version"]            = OT_VERSION;
    doc["uptime_s"]              = ed.uptimeMs / 1000;
    doc["boot_count"]            = ed.bootCount;
    doc["loop_hz"]               = ed.loopHz;
    doc["loop_period_ms"]        = ed.loopPeriodMs;
    doc["loop_period_max_ms"]    = ed.loopPeriodMaxMs;
    doc["loop_exec_avg_ms"]      = ed.loopExecAvgMs;
    doc["loop_exec_max_ms"]      = ed.loopExecMaxMs;
    doc["loop_overrun_count"]    = ed.loopOverrunCount;
    doc["loop_sensors_ms"]       = ed.loopSensorsMs;
    doc["loop_sequencer_ms"]     = ed.loopSequencerMs;
    doc["loop_controllers_ms"]   = ed.loopControllersMs;
    doc["loop_actuators_ms"]     = ed.loopActuatorsMs;
    doc["loop_logging_ms"]       = ed.loopLoggingMs;
    doc["loop_led_ms"]           = ed.loopLedMs;
    doc["session_dropped_rows"]  = SessionLogger::droppedRows();
    doc["session_queued_rows"]   = SessionLogger::queuedRows();
    doc["session_capacity_rows"] = SessionLogger::capacityRows();
    doc["session_external_memory"] = SessionLogger::externalStorage();
    doc["session_memory_bytes"] = SessionLogger::storageBudget();
    doc["session_sample_bytes"] = SessionLogger::sampleBytes();
    doc["session_capture_interval_ms"] = SessionLogger::captureIntervalMs();
    doc["session_logger_healthy"] = SessionLogger::healthy();
    doc["session_logger_error"]   = SessionLogger::errorCode();
    doc["session_capture_active"] = SessionLogger::captureActive();
    doc["session_log_path"]       = SessionLogger::currentPath();
    doc["session_eviction_count"] = SessionLogger::evictionCount();
    doc["session_last_evicted"]   = SessionLogger::lastEvictedSession();
    doc["session_free_bytes"]     = SessionLogger::freeBytes();
    doc["session_reserve_bytes"]  = SessionLogger::reserveBytes();
    doc["event_dropped_events"]  = FlightRecorder::droppedEvents();
    doc["event_pending_count"]    = FlightRecorder::pendingCount();
    doc["event_pending_bytes"] = FlightRecorder::pendingBytes();
    doc["event_capacity_bytes"] = FlightRecorder::capacityBytes();
    doc["event_recorder_healthy"] = FlightRecorder::healthy();
    doc["event_recorder_error"]   = FlightRecorder::errorCode();
    doc["event_last_append_ms"]   = FlightRecorder::lastDurableAppendMs();
    doc["runtime_stats_pending"]  = Config::runtimeStatsPending();
    doc["runtime_stats_healthy"]  = Config::runtimeStatsHealthy();
    doc["runtime_stats_error"]    = Config::runtimeStatsError();
    doc["log_records"]           = FlightRecorder::recordCount();
    doc["max_n1"]                = (int)ed.maxN1;
    doc["max_n2"]                = (int)ed.maxN2;
    doc["max_tot"]               = _rounded(ed.maxTot, 10);
    doc["tot_rise_rate"]         = _rounded(ed.totRiseRate, 10);
    doc["egt_rise_rate"]         = _rounded(ed.totRiseRate, 10);
    // ── Afterburner runtime state ──────────────────────────────────────────
    {
        const char* abStr = "Off";
        switch (ed.abMode) {
            case ABMode::Off:         abStr = "Off";          break;
            case ABMode::Arming:      abStr = "Arming";       break;
            case ABMode::Igniting:    abStr = "Igniting";     break;
            case ABMode::Running:     abStr = "Running";      break;
            case ABMode::ShuttingDown:abStr = "ShuttingDown"; break;
            case ABMode::Fault:       abStr = "Fault";        break;
        }
        doc["ab_mode"]           = abStr;
    }
    doc["ab_trigger_source"]     = HardwareConfig::abTriggerSource;
    doc["ab_inhibit_reason"]     = ed.abInhibitReason;
    doc["ab_fault_reason"]       = ed.abFaultReason;
    doc["ab_flame_raw"]          = ed.abFlameRaw;
    doc["ab_pump_demand"]        = _rounded(ed.abPumpDemand, 1000);
    // ── Sequence progress + fault ─────────────────────────────────────────
    doc["current_block"]         = ed.currentBlock;
    doc["block_label"] = HardwareConfig::customBlockLabel(ed.currentBlock);
    doc["seq_block_idx"]         = (int)ed.seqBlockIdx;
    doc["seq_block_total"]       = (int)ed.seqBlockTotal;
    if (ed.currentBlock[0]) doc["seq_elapsed_s"] = uint32_t(millis() - ed.seqStepStartedMs) / 100 / 10.0;
    doc["last_run_seconds"] = FlightRecorder::lastRunSeconds();
    doc["seq_wait_reason"]       = ed.seqWaitReason[0] ? ed.seqWaitReason : nullptr;
    doc["ab_current_block"]      = ed.abCurrentBlock;
    doc["ab_block_label"] = HardwareConfig::customBlockLabel(ed.abCurrentBlock);
    doc["ab_seq_block_idx"]      = (int)ed.abSeqBlockIdx;
    doc["ab_seq_block_total"]    = (int)ed.abSeqBlockTotal;
    doc["ab_seq_wait_reason"]    = ed.abSeqWaitReason[0] ? ed.abSeqWaitReason : nullptr;
    doc["fault_description"]     = ed.faultDescription;
    doc["oil_fault_loop"] = nullptr;
    if (!strncmp(ed.faultDescription, "OIL_PRESSURE_LOW:", 17) ||
        !strncmp(ed.faultDescription, "OIL_FEEDBACK_LOST:", 18)) {
        for (uint8_t i = 0; i < HardwareConfig::oilLoopCount; ++i) {
            if (HardwareConfig::oilLoops[i].pumpOutputIndex == ed.dryOilPumpIndex) {
                doc["oil_fault_loop"] = i;
                break;
            }
        }
    }
    doc["limp_override_sensor"]  =
        ed.limpOverrideSensor != FeedbackRequirements::NONE
            ? FeedbackRequirements::sensorName(ed.limpOverrideSensor) : nullptr;
    if (ed.mode == SysMode::STANDBY || ed.limpOverrideSensor)
        doc["start_feedback"] = FeedbackRequirements::requiredStartFailureMask(ed, millis());
    doc["limited_start_allowed"] = _limitedStartRejectReason() == nullptr;
    {
        const uint32_t eligible =
            FeedbackRequirements::eligibleStartOverride(ed, millis());
        doc["limited_start_sensor"] =
            eligible != FeedbackRequirements::NONE
                ? FeedbackRequirements::sensorName(eligible) : nullptr;
    }
    // ── Extended sensor values (has_* flags are in the slow section) ───────
    doc["oil_temp"]              = _rounded(ed.oilTemp, 10);
    doc["oil_temp_raw"]          = ed.oilTempRaw;
    doc["max_oil_temp"]          = _rounded(ed.maxOilTemp, 10);
    if (ed.minOilPressure >= 0.0f)
        doc["min_oil"] = _rounded(ed.minOilPressure, 100);
    else
        doc["min_oil"] = nullptr;
    doc["batt_voltage"]          = _rounded(ed.battVoltage, 100);
    doc["max_batt_voltage"]      = _rounded(ed.maxBattVoltage, 100);
    doc["torque"]                = _rounded(ed.torque, 10);
    if (HardwareConfig::hasTorque && isfinite(ed.turboPower)) {
        doc["turbo_power_w"]     = (int)ed.turboPower;
    } else {
        doc["turbo_power_w"]     = nullptr;
    }
    doc["thrust"]                = _rounded(ed.thrust, 10);
    doc["thrust_raw"]            = ed.thrustRaw;
    doc["fuel_press"]            = _rounded(ed.fuelPressure, 100);
    doc["max_fuel_press"]        = _rounded(ed.maxFuelPressure, 100);
    doc["glow_plug_pct"]         = (int)(ed.glowPlugDemand * 100.0f);
    doc["wet_glow_fuel_pct"]     = (int)(ed.wetGlowFuelDemand * 100.0f);
    doc["glow_current_amps"]     = _rounded(ed.glowCurrentAmps, 10);
    doc["igniter_current_amps"]  = _rounded(ed.igniterCurrentAmps , 10);
    doc["igniter2_current_amps"] = _rounded(ed.igniter2CurrentAmps, 10);
    doc["oil_pump_current_amps"] = _rounded(ed.oilPumpCurrentAmps , 10);
    doc["bleed_valve_open"]      = RelayDemand::requested(ed.bleedValveDemand);
    doc["bleed_valve_demand"]    = _rounded(ed.bleedValveDemand, 1000);
    doc["prop_pitch_demand"]     = _rounded(ed.propPitchDemand, 1000);
    doc["fuel_pump2_demand"]     = _rounded(ed.fuelPump2Demand, 1000);
    doc["cool_fan_on"]           = RelayDemand::requested(ed.coolFanDemand);
    doc["cool_fan_demand"]       = _rounded(ed.coolFanDemand, 1000);
    doc["oil_scavenge_on"]       = RelayDemand::requested(ed.oilScavengeDemand);
    doc["oil_scavenge_demand"]   = _rounded(ed.oilScavengeDemand, 1000);
    doc["governor_target_rpm"]   = (int)Config::governorTargetRpm;
    doc["governor_controller_state"] = ed.limpMode ? "Reduced-power mode" :
                                                      ed.governorControllerState;
    // Which governor axis is live (same selection as Hardware runControllers): prop-pitch
    // mode holds N2 with pitch/load and leaves the throttle to the operator; throttle-driven
    // mode winds fuel/throttle to hold N2. Lets the dashboard show the active mode.
    doc["governor_mode"]         = (HardwareConfig::hasPropPitch &&
                                    Config::governorPitchKp > 0.0f)
                                    ? (HardwareConfig::propPitchType == 2 ? "two_position_pitch" : "pitch")
                                    : "throttle";
    doc["max_tit"]               = _rounded(ed.maxTit, 10);
    // Use the actual running controller and its own protection. Legacy
    // map_min/running_min values may be dormant after migration.
    auto oilConflicts = doc["oil_config_conflicts"].to<JsonArray>();
    for (uint8_t i = 0; HardwareConfig::hasOilLoop && i < HardwareConfig::oilLoopCount; ++i) {
        const auto& loop = HardwareConfig::oilLoops[i];
        if (!loop.enabled || loop.lowPressureResponse == HardwareConfig::OilFaultDisabled ||
            !loop.lowPressureCentiBar ||
            loop.pumpOutputIndex >= HardwareConfig::channelRegistry.outputCount ||
            loop.pressureInputIndex >= HardwareConfig::channelRegistry.inputCount) continue;
        const auto& pump = HardwareConfig::channelRegistry.outputs[loop.pumpOutputIndex];
        const auto& pressure = HardwareConfig::channelRegistry.inputs[loop.pressureInputIndex];
        if (!pump.installed || pump.mirrorOf[0] || strcmp(pump.purpose, "oil_pump") ||
            !pressure.installed || strcmp(pressure.purpose, "oil_pressure")) continue;
        const uint16_t minimumTarget = loop.targetSource == 0 ? loop.targetCentiBar :
            min(loop.targetCentiBar, loop.targetHighCentiBar);
        if (minimumTarget >= loop.lowPressureCentiBar) continue;
        auto warning = oilConflicts.add<JsonObject>();
        warning["loop"] = i;
        warning["pump"] = pump.name[0] ? pump.name : pump.id;
        warning["target_bar"] = minimumTarget / 100.0f;
        warning["limit_bar"] = loop.lowPressureCentiBar / 100.0f;
        warning["shutdown"] = loop.lowPressureResponse >= HardwareConfig::OilFaultShutdown;
    }

    // ── Slow fields — sent on connect + every ~30 s ───────────────────────
    // Hardware config flags, safety limits, labels, calibration raw values,
    // boot/session stats.  These never change during normal engine operation.
    {
        // Lets Dashboard report an empty startup sequence without opening a
        // second large /api/hardware transfer alongside this full snapshot.
        doc["startup_seq_count"]      = HardwareConfig::startupSeqLen;
        doc["has_fuel_flow"]         = HardwareConfig::hasFuelFlow;
        int flameThreshold = 0;
        bool hasFlameThreshold = false;
        for (uint8_t i = 0; i < HardwareConfig::channelRegistry.inputCount; ++i) {
            const auto& input = HardwareConfig::channelRegistry.inputs[i];
            if (!strcmp(input.purpose, "flame") &&
                (input.driver == ChannelRegistry::Analog ||
                 input.driver == ChannelRegistry::I2cAnalog)) {
                flameThreshold = input.digitalThresholdRaw;
                hasFlameThreshold = true;
                break;
            }
        }
        if (hasFlameThreshold) doc["flame_threshold"] = flameThreshold;
        // Input type strings (hardware topology — doesn't change at runtime)
        bool rcPwmActive =
            (HardwareConfig::hasThrottleInput && HardwareConfig::throttleInputRcPwm &&
             HardwareConfig::throttleInputPin >= 0) ||
            (HardwareConfig::hasIdleInput && HardwareConfig::idleInputRcPwm &&
             HardwareConfig::idleInputPin >= 0) ||
            (HardwareConfig::hasAfterburner && HardwareConfig::abInputRcPwm &&
             HardwareConfig::abInputPin >= 0);
        for (uint8_t i = 0; i < HardwareConfig::channelRegistry.inputCount && !rcPwmActive; ++i) {
            const auto& input = HardwareConfig::channelRegistry.inputs[i];
            rcPwmActive = ChannelRegistry::channelAddressable(input) &&
                          (input.driver == ChannelRegistry::RcPwm ||
                           input.driver == ChannelRegistry::PwmDuty);
        }
        doc["rc_pwm_active"]         = rcPwmActive;
        doc["fuel_pump_min_pct"]     = Config::fuelPumpMinPct;
        doc["has_throttle"]          = HardwareConfig::hasThrottle;
        doc["has_starter"]           = HardwareConfig::hasStarter;
        doc["starter_type"]          = HardwareConfig::starterType;
        doc["has_starter_en"]        = HardwareConfig::hasStarterEn;
        doc["has_fuel_sol"]          = HardwareConfig::hasFuelSol;
        doc["has_igniter"]           = HardwareConfig::hasIgniter;
        doc["has_igniter2"]          = HardwareConfig::hasIgniter2;
        doc["has_ab_sol"]            = HardwareConfig::hasAbSol;
        doc["has_ab_pump"]           = HardwareConfig::hasAbPump;
        doc["has_oil_pump"]          = HardwareConfig::hasOilPump;
        bool relightIgnitionOk = false;
        switch (Config::relightIgnitionTarget) {
            case 1: relightIgnitionOk = HardwareConfig::hasIgniter2; break;
            case 2: relightIgnitionOk = HardwareConfig::hasGlowPlug; break;
            default: relightIgnitionOk = HardwareConfig::hasIgniter; break;
        }
        doc["relight_enabled"]       = Config::relightEnabled
                                       && HardwareConfig::hasN1Rpm
                                       && relightIgnitionOk;
        doc["flameout_source"]       = Config::flameoutSource;
        doc["flameout_n1_min_rpm"]   = Config::flameoutN1MinRpm;
        doc["flameout_egt_below_c"]  = Config::flameoutEgtBelowC;
        doc["flameout_egt_fall_rate_c_s"] = Config::flameoutEgtFallRateCPerSec;
        doc["config_locked"]         = Config::isLocked();
    doc["hardware_fault"]        = ed.hardwareFault;
        // Boot-load accept+warn notice (out-of-cap safety limits etc.)
        doc["config_load_warning"]   = Config::loadWarning[0] ? Config::loadWarning : nullptr;
        doc["profile_id"]            = HardwareConfig::profileId;
        doc["ui_theme"]              = Config::uiTheme;
        doc["dashboard_accents"]     = Config::dashboardAccents;
        // Session / boot stats
        doc["run_count"]             = Config::runCount;   // persisted lifetime count
        doc["start_attempt_count"]   = Config::startAttemptCount;
        doc["reset_reason"]          = ed.resetReason;
        if (PcbPowerStage::resetRequired()) doc["pcb_reset_required"] = true;
        // Live hour meter: the persisted total only bumps on stop, so add the
        // in-progress run's elapsed time (real runs only — bench/dev don't count)
        // so the dashboard ticks up during a run instead of looking frozen.
        {
            uint32_t liveTotal = Config::totalRunSeconds;
            if (ed.mode == SysMode::RUNNING && !ed.benchMode && !ed.devMode)
                liveTotal += (millis() - ed.runStartMs) / 1000;
            doc["total_run_seconds"] = liveTotal;
        }
        // Flash usage (cached by tick() — never call LittleFS from async_tcp context)
        doc["log_max_records"]       = FlightRecorder::MAX_RECORDS;
        doc["flash_total_kb"]        = (int)s_fsTotal;
        doc["flash_used_kb"]         = (int)s_fsUsed;
        doc["flash_free_kb"]         = (int)(s_fsTotal - s_fsUsed);
        doc["max_p1"]                = _rounded(maxP1Bar, 100);
        doc["max_p2"]                = _rounded(maxP2Bar, 100);
        // Configured thresholds may be used as display scales even while
        // their protection is OFF. Explicit active flags are the sole source
        // of dashboard trip markers and shutdown-approach coloring.
        doc["rpm_limit"]             = (int)Config::rpmLimit;
        doc["rpm_limit_active"]      = HardwareConfig::safetyOverspeed && HardwareConfig::hasN1Rpm
                                         && Config::rpmLimit > 0.0f;
        // Independent hard N2 threshold; pullback points are not trip limits.
        doc["n2_limit"]              = (int)Config::n2RpmLimit;
        doc["n2_limit_active"]       = HardwareConfig::safetyN2Overspeed && HardwareConfig::hasN2Rpm
                                         && Config::n2RpmLimit > 0.0f;
        const int dashboardEgtSource = Config::effectiveEgtSource();
        doc["tot_limit"]             = dashboardEgtSource == 1 ? Config::totLimit : 0;
        doc["tot_limit_active"]      = HardwareConfig::safetyOvertemp && dashboardEgtSource == 1
                                         && Config::totLimit > 0.0f;
        doc["egt_source"]            = Config::effectiveEgtSource();
        doc["egt_limit"]             = Config::primaryEgtLimitC();
        doc["startup_egt_limit"]     = Config::startupEgtGuardEnabled ?
            (Config::startupEgtImmediateEnabled && Config::startupEgtLimitC>0 ? Config::startupEgtLimitC :
             Config::startupEgtDwellEnabled ? Config::startupEgtDwellC : 0) : 0;
        doc["startup_egt_guard_enabled"] = Config::startupEgtGuardEnabled;
        doc["egt_limit_active"] = dashboardEgtSource != 0 &&
            (ed.mode==SysMode::STARTUP && Config::startupEgtGuardEnabled ? true : HardwareConfig::safetyOvertemp);
        // A dedicated oil loop has its own per-loop pressure response; the
        // legacy global minimum is not its dashboard reference.
        doc["oil_running_min"]       = HardwareConfig::hasOilLoop ? 0 : Config::oilRunningMin;
        doc["oil_running_min_active"] = HardwareConfig::safetyLowOil && HardwareConfig::hasOilPress
                                          && !HardwareConfig::hasOilLoop && Config::oilRunningMin > 0.0f;
        doc["oil_running_min_modes"] = Config::oilSafetyModes;
        doc["p1_trip_bar"] = Config::p1TripLimit;
        doc["p2_trip_bar"] = Config::p2TripLimit;
        doc["torque_trip_nm"] = Config::torqueTripLimit;
        doc["trip_enabled"] = (Config::p1TripEnabled ? 1 : 0) |
                              (Config::p2TripEnabled ? 2 : 0) |
                              (Config::torqueTripEnabled ? 4 : 0);
        doc["oil_temp_limit"]        = Config::oilTempLimit;
        doc["oil_temp_limit_active"] = HardwareConfig::safetyOilTempHigh && HardwareConfig::hasOilTemp
                                         && Config::oilTempLimit > 0.0f;
        doc["tit_limit"]             = dashboardEgtSource == 2 ? Config::titLimit : 0;
        doc["tit_limit_active"]      = HardwareConfig::safetyOvertemp && dashboardEgtSource == 2
                                         && Config::titLimit > 0.0f;
        doc["batt_volt_min"]         = Config::battVoltMin;
        doc["batt_volt_min_active"]  = HardwareConfig::safetyBattLow && HardwareConfig::hasBattVoltage
                                         && Config::battVoltMin > 0.0f;
        doc["fuel_press_min"]        = Config::fuelPressMin;
        doc["fuel_press_min_active"] = HardwareConfig::safetyFuelPressLow && HardwareConfig::hasFuelPress
                                         && Config::fuelPressMin > 0.0f;
        doc["fuel_press_min_modes"]  = Config::fuelPressureSafetyModes;
        // has_* capability flags
        doc["has_ab_flame"]          = HardwareConfig::hasAfterburner && HardwareConfig::hasAbFlame;
        if (HardwareConfig::hasAbFlame) {
            for (uint8_t i = 0; i < HardwareConfig::channelRegistry.inputCount; ++i) {
                const auto& input = HardwareConfig::channelRegistry.inputs[i];
                if (input.installed && !strcmp(input.purpose, "ab_flame") &&
                    ChannelRegistry::isAdcThresholdCondition(input)) {
                    doc["ab_flame_threshold"] = input.digitalThresholdRaw;
                    break;
                }
            }
        }
        doc["has_n1"]                = HardwareConfig::hasN1Rpm;
        doc["has_n2"]                = HardwareConfig::hasN2Rpm;
        doc["has_tot"]               = HardwareConfig::hasTot;
        doc["has_oil_press"]         = HardwareConfig::hasOilPress;
        doc["has_flame"]             = HardwareConfig::hasFlame;
        doc["has_p1"]                = HardwareConfig::hasP1;
        doc["has_p2"]                = HardwareConfig::hasP2;
        doc["has_oil_temp"]          = HardwareConfig::hasOilTemp;
        doc["has_batt_voltage"]      = HardwareConfig::hasBattVoltage;
        doc["pcb_profile_active"] = PcbProfileManager::active();
#if defined(OT_PLATFORM_ESP32S3)
        doc["pcb_power_stage_state"] = PcbPowerStage::stateName();
        doc["pcb_power_stage_fault"] = PcbPowerStage::faultReason();
#endif
        doc["has_torque"]            = HardwareConfig::hasTorque;
        doc["has_thrust"]            = HardwareConfig::hasThrust;
        doc["has_fuel_press"]        = HardwareConfig::hasFuelPress;
        doc["has_governor"]          = HardwareConfig::hasGovernor;
        doc["has_glow_plug"]         = HardwareConfig::hasGlowPlug;
        doc["glow_plug_output_type"] = HardwareConfig::glowPlugOutputType;
        doc["has_wet_glow"]          = HardwareConfig::hasGlowPlug && HardwareConfig::glowPlugType == 2;
        doc["wet_glow_fuel_type"]    = HardwareConfig::wetGlowFuelType;
        doc["has_glow_current"]      = HardwareConfig::hasGlowPlug && HardwareConfig::hasGlowCurrentSensor;
        doc["has_igniter_current"]   = HardwareConfig::hasIgniter && HardwareConfig::hasIgniterCurrentSensor;
        doc["has_igniter2_current"]  = HardwareConfig::hasIgniter2 && HardwareConfig::hasIgniter2CurrentSensor;
        doc["has_oil_pump_current"]  = HardwareConfig::hasOilPump && HardwareConfig::hasOilPumpCurrentSensor;
        doc["has_bleed_valve"]       = HardwareConfig::hasBleedValve;
        doc["has_prop_pitch"]        = HardwareConfig::hasPropPitch;
        doc["prop_pitch_type"]       = HardwareConfig::propPitchType;
        doc["has_fuel_pump2"]        = HardwareConfig::hasFuelPump2;
        doc["fuel_pump2_type"]       = HardwareConfig::fuelPump2Type;
        doc["has_cool_fan"]          = HardwareConfig::hasCoolFan;
        doc["has_airstarter"]        = HardwareConfig::hasAirstarterSol;
        doc["has_oil_scavenge"]      = HardwareConfig::hasOilScavengePump;
        doc["has_tit"]               = HardwareConfig::hasTit;
        doc["has_pulsed_starter_assist"] = HardwareConfig::hasStarter &&
                                             HardwareConfig::starterType != 2 &&
                                             HardwareConfig::hasN1Rpm;
        // ── Channel labels ────────────────────────────────────────────────
        auto tlbl = doc["labels"].to<JsonObject>();
        tlbl["tot"]        = HardwareConfig::labelTot;
        tlbl["tit"]        = HardwareConfig::labelTit;
        tlbl["n1"]         = HardwareConfig::labelN1;
        tlbl["n2"]         = HardwareConfig::labelN2;
        tlbl["oil_press"]  = HardwareConfig::labelOilPress;
        tlbl["oil_temp"]   = HardwareConfig::labelOilTemp;
        tlbl["p1"]         = HardwareConfig::labelP1;
        tlbl["p2"]         = HardwareConfig::labelP2;
        tlbl["fuel_press"] = HardwareConfig::labelFuelPress;
        tlbl["fuel_flow"]  = HardwareConfig::labelFuelFlow;
        tlbl["stop"]       = HardwareConfig::labelStop;
        tlbl["start"]      = HardwareConfig::labelStart;
        tlbl["ab_arm"]     = HardwareConfig::labelAbArm;
        // ── Sequence validation issues ────────────────────────────────────
        doc["seq_has_errors"] = ed.seqHasErrors;
        doc["seq_has_structural_errors"] = ed.seqHasStructuralErrors;
        doc["controller_inhibit_mask"] = ed.controllerInhibitMask;
        auto issArr = doc["seq_issues"].to<JsonArray>();
        for (int i = 0; i < ed.seqIssueCount; i++) {
            auto obj = issArr.add<JsonObject>();
            obj["block"] = ed.seqIssues[i].blockName;
            obj["msg"]   = ed.seqIssues[i].reason;
            obj["error"] = ed.seqIssues[i].isError();
        }
        // This full snapshot carries both live values and channel metadata.
        auto diArr = doc["di_channels"].to<JsonArray>();
        for (int i = 0; i < HardwareConfig::MAX_DI; i++) {
            auto ch = diArr.add<JsonObject>();
            ch["state"] = ed.diState[i];
            ch["pin"]   = HardwareConfig::diCh[i].pin;
            if (HardwareConfig::diCh[i].label[0]) {
                ch["label"] = HardwareConfig::diCh[i].label;
            } else {
                char lbuf[8];
                snprintf(lbuf, sizeof(lbuf), "DI-%d", i + 1);
                ch["label"] = lbuf;  // ArduinoJson copies char* (non-const ptr)
            }
            ch["role"] = HardwareConfig::diCh[i].role;
        }
        {
            auto values = doc["internal_variables"].to<JsonArray>();
            for (uint8_t i = 0; const auto* variable = HardwareConfig::variables.definition(ControlVariables::Base + i); ++i) {
                auto row = values.add<JsonObject>();
                row["id"] = variable->id;
                row["name"] = variable->name;
                row["value"] = float(ed.internalVariableValues[i]);
                if(variable->displayUnit && variable->displayUnit!='?'){
                    char unit[]={variable->displayUnit,0};
                    row["unit"]=unit;
                }
            }
        }
        auto rin = doc["registry_inputs"].to<JsonArray>();
        const uint32_t calibrationNow = millis();
        for (uint8_t i = 0; i < HardwareConfig::channelRegistry.inputCount; i++) {
            const auto& c = HardwareConfig::channelRegistry.inputs[i];
            auto ch = rin.add<JsonObject>();
            ch["id"] = c.id;
            ch["name"] = c.name;
            ch["role"] = c.role;
            ch["purpose"] = c.purpose;
            if (c.mirrorOf[0]) ch["mirror_of"] = c.mirrorOf;
            if (c.torqueInterface == 2) ch["phase_speed_source"] = c.phaseSpeedSource;
            ch["driver"] = (uint8_t)c.driver;
            ch["pin"] = c.pin;
            ch["min"] = c.minValue;
            ch["max"] = c.maxValue;
            ch["active_high"] = c.activeHigh;
            ch["pullup"] = c.pullup;
            ch["pulldown"] = c.pulldown;
            ch["invert"] = c.inverted;
            ch["raw"] = ed.registryInputRaw[i];
            if (c.driver == ChannelRegistry::I2cAnalog)
                ch["raw_fresh"] = _freshCalibrationAdc(ed, i, calibrationNow);
            if (c.usesCalibrationPoints() && strcmp(c.role, "generic") &&
                strcmp(c.role, "operator") && strcmp(c.role, "flame")) {
                auto range = ch["cal_range"].to<JsonArray>();
                range.add(c.calibrationRaw[0]);
                range.add(c.calibrationRaw[c.calibrationPointCount - 1]);
            }
            ch["value"] = _rounded(ed.registryInputValue[i], 1000);
            ch["healthy"] = ed.registryInputHealthy[i];
        }
        auto rout = doc["registry_outputs"].to<JsonArray>();
        const auto* currentCalibrationOutput = req->getParam("current_calibration_output");
        for (uint8_t i = 0; i < HardwareConfig::channelRegistry.outputCount; i++) {
            const auto& c = HardwareConfig::channelRegistry.outputs[i];
            auto ch = rout.add<JsonObject>();
            ch["id"] = c.id;
            ch["name"] = c.name;
            ch["role"] = c.role;
            ch["purpose"] = c.purpose;
            ch["driver"] = (uint8_t)c.driver;
            ch["pin"] = c.pin;
            ch["min"] = c.minValue;
            ch["max"] = c.maxValue;
            ch["safe_demand"] = c.safeDemand;
            ch["force_safe_on_fault"] = c.forceSafeOnFault;
            ch["min_run_demand"] = c.minimumRunDemand;
            ch["invert"] = c.inverted;
            ch["has_current"] = c.hasCurrent;
            ch["current_pin"] = c.currentPin;
            ch["current_mv_a"] = c.currentMvPerA;
            ch["current_zero_v"] = c.currentZeroV;
            ch["current_max_a"] = c.currentMaxAmps;
            if (!c.installed) ch["installed"] = false;
            if (ChannelRegistry::isCoreManagedOutputPurpose(c.purpose))
                ch["core"] = c.installed && HardwareConfig::channelRegistry.ownsCoreOutput(c);
            ch["has_flow_monitor"] = c.hasFlowMonitor;
            ch["minimum_flow_l_min"] = c.minimumFlow;
            ch["available"] = _registryOutputAvailable(HardwareConfig::channelRegistry.outputs[i]);
            ch["demand"] = _rounded(OutputActivity::logicalDemand(c, i, ed), 1000);
            ch["current_amps"] = _rounded(ed.registryOutputCurrentAmps[i], 100);
            ch["current_healthy"] = ed.registryOutputCurrentHealthy[i];
            if (currentCalibrationOutput && currentCalibrationOutput->value() == c.id &&
                c.hasCurrent && c.currentPin >= 0)
                ch["current_raw"] = ed.registryOutputCurrentRaw[i];
        }
    }
#if defined(OT_PLATFORM_ESP32S3)
    // The response serializes now, while the snapshot's linked strings are
    // still in scope. Only Classic's asynchronous tree fallback needs copies.
    _sendWorkspaceSnapshot(req, doc);
#else
    const size_t size = doc.overflowed() ? 0 : measureJson(doc);
    if (size >= sizeof(g_webTxBuf)) {
        _ownLinkedJsonValues(doc.as<JsonVariant>());
        if (!doc.overflowed()) {
            auto* response = new (std::nothrow) StreamedJsonResponse(std::move(doc));
            if (response) {
                _finalizeJsonResponse(response);
                req->send(response);
                return;
            }
        }
    } else if (size) {
        const size_t written = serializeJson(doc, g_webTxBuf, sizeof(g_webTxBuf));
        doc.clear();
        doc.shrinkToFit();
        if (written == size) {
            _sendBorrowedWebRxJson(req, g_webTxBuf, written, 200, true);
            return;
        }
    }
    doc.clear();
    doc.shrinkToFit();
    _sendCommandReject(req, 503, "Not enough memory for a complete telemetry snapshot; retry");
#endif
}

#if defined(OT_PLATFORM_ESP32S3)
static bool _allowSnapshotAllocation(size_t bytes) {
    return bytes < ESP.getFreeHeap() &&
           ESP.getFreeHeap() - bytes >= 8192 && ESP.getMaxAllocHeap() >= bytes;
}

static void _sendWorkspaceSnapshot(AsyncWebServerRequest* req, JsonDocument& doc) {
    const size_t len = measureJson(doc);
    OwnedPayloadResponse* response = !doc.overflowed() && _allowSnapshotAllocation(len)
        ? new (std::nothrow) OwnedPayloadResponse(doc, len) : nullptr;
    // The response owns serialized bytes now. Return every fallback JSON pool
    // allocation before TCP can retain a snapshot for a slow receiver.
    doc.clear();
    doc.shrinkToFit();
    if (!response || !response->_sourceValid()) {
        delete response;
        _sendCommandReject(req, 503, "Not enough memory for a complete snapshot; retry shortly");
        return;
    }
    _finalizeJsonResponse(response);
    req->send(response);
}
#endif


// ── Route setup ───────────────────────────────────────────────
void WebServer::_setupRoutes() {
    // ── Captive portal redirect ───────────────────────────────
    // Phones check connectivity by fetching well-known URLs (generate_204,
    // hotspot-detect.html, etc.).  Any request whose Host header is not our
    // IP or "ot.local" gets a 302 → dashboard so the OS pops up the captive
    // portal browser automatically.
    auto isCaptive = [](AsyncWebServerRequest* req) -> bool {
        String host = req->host();
        // allow direct IP and our mDNS hostname
        if (host == WiFi.softAPIP().toString()) return false;
        if (host == "ot.local")                 return false;
        return true;
    };
    auto redirectCaptiveToIp = [isCaptive](AsyncWebServerRequest* req) -> bool {
        if (!isCaptive(req)) return false;
        String target = "http://";
        target += WiFi.softAPIP().toString();
        target += req->url();
        req->redirect(target);
        return true;
    };

    // ── Captive portal landing ─────────────────────────────────
    // Serve a small, self-contained landing page to OS captive probes instead
    // of the full dashboard. This keeps captive mini-browsers from generating
    // live telemetry traffic and gives a clearer "open in your browser" prompt.
    //
    // iOS shows the page in its own sign-in window. Leaving that window with
    // Cancel drops the Wi-Fi. Once a phone has seen the page, its next probe is
    // answered with what Apple expects: Cancel becomes Done, or a check mark on
    // newer versions, and the Wi-Fi stays.
    // The probe itself follows the redirect too, so only the window counts.
    static uint32_t s_portalSeen = 0;   // last address byte of four clients
    static auto isAppleProbe = [](AsyncWebServerRequest* req) {
        return req->header("User-Agent").startsWith("CaptiveNetworkSupport");
    };
    auto sendPortalPage = [](AsyncWebServerRequest* req) {
        if (!isAppleProbe(req)) s_portalSeen = (s_portalSeen << 8) | req->client()->remoteIP()[3];
        auto* resp = req->beginResponse(200, "text/html",
            reinterpret_cast<const uint8_t*>(PORTAL_PAGE), sizeof(PORTAL_PAGE) - 1);
        resp->addHeader("Cache-Control", "no-store");
        req->send(resp);
    };
    // Redirect the OS connectivity probes to the portal with a 302 + Location header.
    auto redirectToPortal = [](AsyncWebServerRequest* req) {
        auto* resp = req->beginResponse(302, "text/plain", "");
        resp->addHeader("Location", String("http://") + WiFi.softAPIP().toString() + "/portal");
        resp->addHeader("Cache-Control", "no-store");
        req->send(resp);
    };
    auto answerApple = [redirectToPortal](AsyncWebServerRequest* req) {
        // The sign-in window loads the same address and must get the real page.
        const uint8_t client = req->client()->remoteIP()[3];
        for (uint8_t shift = 0; shift < 32 && isAppleProbe(req); shift += 8) {
            if (uint8_t(s_portalSeen >> shift) != client) continue;
            req->send(200, "text/html", "<HTML><HEAD><TITLE>Success</TITLE></HEAD><BODY>Success</BODY></HTML>");
            return;
        }
        redirectToPortal(req);
    };
    _server.on("/portal", HTTP_GET, sendPortalPage);
    _server.on("/generate_204", HTTP_GET, redirectToPortal);
    _server.on("/gen_204", HTTP_GET, redirectToPortal);          // some Android builds
    _server.on("/hotspot-detect.html", HTTP_GET, answerApple);
    _server.on("/library/test/success.html", HTTP_GET, answerApple);
    _server.on("/canonical.html", HTTP_GET, redirectToPortal);
    // Windows gets the exact answers of its own check. After a redirect it opens a page in
    // the browser, which is msn.com on a PC with a second connection. Without a good answer
    // it leaves the ECU Wi-Fi after about 30 s.
    _server.on("/connecttest.txt", HTTP_GET, [](AsyncWebServerRequest* req) { req->send(200, "text/plain", "Microsoft Connect Test"); });
    _server.on("/ncsi.txt", HTTP_GET, [](AsyncWebServerRequest* req) { req->send(200, "text/plain", "Microsoft NCSI"); });

    // Shared assets are versioned by the ?v= token in each HTML page. Let the
    // browser reuse them while navigating; repeatedly streaming CSS/JS in
    // parallel with large HTML pages can overrun the ESP AP/LittleFS path and
    // produce truncated responses in Chrome.
    // Register repeated static-file handlers from one lambda expression. Each
    // route still owns its immutable path/MIME pointers, but the compiler now
    // emits one std::function invoker instead of a distinct template body for
    // every asset and page.
    auto registerSharedAsset = [](const char* route, const char* asset, const char* mime) {
        _server.on(route, HTTP_GET, [asset, mime](AsyncWebServerRequest* req) {
            _sendGzipAsset(req, asset, mime, SHARED_ASSET_CACHE);
        });
    };
    registerSharedAsset("/app.js", "/app.js.gz", "application/javascript");
    registerSharedAsset("/style.css", "/style.css.gz", "text/css");
    registerSharedAsset("/theme.js", "/theme.js.gz", "application/javascript");
    registerSharedAsset("/ui_dialog.js", "/ui_dialog.js.gz", "application/javascript");

    auto registerPage = [redirectCaptiveToIp](const char* route, const char* asset) {
        _server.on(route, HTTP_GET, [redirectCaptiveToIp, asset](AsyncWebServerRequest* req) {
            if (redirectCaptiveToIp(req)) return;
            _sendGzipAsset(req, asset, "text/html", PAGE_ASSET_CACHE);
        });
    };
    registerPage("/", "/index.html.gz");
    registerPage("/index.html", "/index.html.gz");
    registerPage("/hardware.html", "/hardware.html.gz");
    registerPage("/calibration.html", "/calibration.html.gz");
    _server.on("/config.html", HTTP_GET, [redirectCaptiveToIp](AsyncWebServerRequest* req) {
        if (redirectCaptiveToIp(req)) return;
        req->redirect("/controllers.html");
    });
    registerPage("/controllers.html", "/controllers.html.gz");
    // Separate documents and saves, one compressed editor on flash.
    registerPage("/safety.html", "/controllers.html.gz");
    registerPage("/system.html", "/system.html.gz");
    registerPage("/sequence.html", "/sequence.html.gz");
    registerPage("/log.html", "/log.html.gz");
    registerPage("/tools.html", "/tools.html.gz");

    auto forbidPrivateFile = [](AsyncWebServerRequest* req) {
        req->send(403, "text/plain", "Forbidden");
    };
    _server.on("/ecu_config.json", HTTP_GET, forbidPrivateFile);
    _server.on("/hardware.json", HTTP_GET, forbidPrivateFile);

    // GET /api/data — live snapshot. Uses g_webTxBuf (static) to avoid a 6 KB stack
    // allocation inside the async TCP task callback (task stack is ~8 KB).
    _server.on("/api/data", HTTP_GET, [](AsyncWebServerRequest* req) {
#if defined(OT_PLATFORM_ESP32S3)
        JsonWorkspaceAllocator workspace(g_webTxBuf, sizeof(g_webTxBuf), _allowSnapshotAllocation);
        JsonDocument doc(&workspace);
#else
        JsonDocument doc;   // freed after every reply so it cannot split the heap
#endif
        _sendTelemetrySnapshot(req, doc);
    });

    // GET /api/status
    _server.on("/api/status", HTTP_GET, [](AsyncWebServerRequest* req) {
        // A maximum Classic configuration can briefly consume the last useful
        // contiguous block while Core 1 is applying the just-persisted tree.
        // ESPAsyncWebServer's basic response constructor uses throwing STL
        // allocation for its header list; attempting even this small status
        // reply in that window terminates the process instead of returning an
        // allocation error.  Drop this disposable poll before constructing a
        // response.  The browser already retries status requests, while the
        // configuration gate remains authoritative and START stays blocked.
        if (_configReadBusy()) {
            req->dropResponseAfterReceive();
            return;
        }
        auto& ed = EngineData::instance();
        const char* applyResult = "";
        if (const auto* generation = req->getParam("apply_generation")) {
            bool applied = false;
            if (ConfigApplyGate::completion(strtoul(generation->value().c_str(), nullptr, 10), applied))
                applyResult = applied ? "applied" : "failed";
        }
        char buf[512];
        snprintf(buf, sizeof(buf),
            "{\"mode\":\"%s\",\"locked\":%s,\"dev_mode\":%s,\"live_tuning\":%s,\"profile_match\":%s,\"config_apply_busy\":%s,"
            "\"free_heap\":%u,\"max_alloc_heap\":%u,\"free_data_heap\":%u,\"max_data_block\":%u,"
            "\"http_time_wait\":%u,\"boot_count\":%lu,\"config_storage_fault\":%s,\"restart_pending\":%s,"
            "\"fw_version\":\"" OT_VERSION "\",\"uptime_s\":%lu,\"apply_result\":\"%s\",\"pcb_reset_required\":%s}",
            sysModeStr(ed.mode),
            Config::isLocked() ? "true" : "false",
            ed.devMode ? "true" : "false", _liveTuningOpen(ed) ? "true" : "false",
            Config::profileMatch ? "true" : "false",
            _configReadBusy() ? "true" : "false",
            static_cast<unsigned>(ESP.getFreeHeap()),
            static_cast<unsigned>(ESP.getMaxAllocHeap()),
            static_cast<unsigned>(_freeDataHeap()), static_cast<unsigned>(_largestDataBlock()),
            static_cast<unsigned>(s_httpTimeWaitPcbs), (unsigned long)ed.bootCount,
            ed.configStorageFault ? "true" : "false", _hwRebootPending ? "true" : "false",
            (unsigned long)(ed.uptimeMs / 1000), applyResult,
            PcbPowerStage::resetRequired() ? "true" : "false");
        AsyncWebServerResponse* resp = req->beginResponse(200, "application/json", buf);
        _finalizeJsonResponse(resp);
        req->send(resp);
    });

    // GET /api/session/status - compact Session Data page bootstrap.
    //
    // The log page used to fetch /api/config, /api/hardware and the full
    // /api/data snapshot at the same time as it enumerated and previewed log
    // files. On Classic ESP32 that burst retained several large response
    // buffers and made the hardware request retry for many seconds. Keep the
    // page bootstrap proportional to what it displays: logging settings,
    // fitted-source availability and recorder health only.
    _server.on("/api/session/status", HTTP_GET, [](AsyncWebServerRequest* req) {
        JsonDocument doc;
        doc["locked"] = Config::isLocked();
        doc["settings_save_restarts"] = _restartForFullSettingsSave();
        doc["logging_intervals_apply_live"] = true;

        JsonObject sl = doc["session_log"].to<JsonObject>();
        const uint32_t mask = Config::sessionLogMask;
        static const struct { const char* name; uint32_t flag; } fields[] = {
            {"n1",Config::SLOG_N1},
            {"n2",Config::SLOG_N2},
            {"tot",Config::SLOG_TOT},
            {"oil",Config::SLOG_OIL},
            {"p1",Config::SLOG_P1},
            {"p2",Config::SLOG_P2},
            {"throttle",Config::SLOG_THR},
            {"mode",Config::SLOG_MODE},
            {"tit",Config::SLOG_TIT},
            {"batt",Config::SLOG_BATT},
            {"fuel_press",Config::SLOG_FUEL_PRESS},
            {"fuel_flow",Config::SLOG_FUEL_FLOW},
            {"glow",Config::SLOG_GLOW},
            {"fp2",Config::SLOG_FP2},
            {"ab",Config::SLOG_AB},
            {"prop",Config::SLOG_PROP},
            {"oil_pct",Config::SLOG_OIL_PCT},
            {"loop",Config::SLOG_LOOP},
            {"glow_current",Config::SLOG_GLOW_CURRENT},
            {"ign_current",Config::SLOG_IGN_CURRENT},
            {"ign2_current",Config::SLOG_IGN2_CURRENT},
            {"oil_current",Config::SLOG_OIL_CURRENT},
            {"wet_glow",Config::SLOG_WET_GLOW},
            {"oil_temp",Config::SLOG_OIL_TEMP},
            {"torque",Config::SLOG_TORQUE},
            {"starter",Config::SLOG_STARTER},
            {"thrust",Config::SLOG_THRUST},
        };
        JsonObject capture=doc["capture"].to<JsonObject>();
        capture["budget_bytes"]=SessionLogger::storageBudget();
        capture["external_memory"]=SessionLogger::externalStorage();
        capture["timestamp_bytes"]=sizeof(uint32_t);
        capture["prefix_bytes"]=2;
        capture["registry_value_bytes"]=sizeof(float);
        JsonObject sizes=capture["fields"].to<JsonObject>();
        for(const auto& field:fields) {
            sl[field.name]=bool(mask&field.flag);
            const auto info=SessionLogger::fieldStorage(field.flag);
            JsonArray size=sizes[field.name].to<JsonArray>();
            size.add(info.bytes);size.add(info.compact);
        }
        sl["interval_ms"]  = Config::sessionLogIntervalMs;
        JsonArray selected = sl["registry_inputs"].to<JsonArray>();
        for (uint8_t i = 0; i < Config::sessionRegistryInputCount; ++i)
            selected.add(Config::sessionRegistryInputIds[i]);

        JsonObject telemetry = doc["telemetry"].to<JsonObject>();
        telemetry["log_standby"] = Config::logStandby;
        telemetry["snapshot_interval_ms"] = Config::snapshotIntervalMs;

        JsonObject available = doc["available"].to<JsonObject>();
        available["n1"] = HardwareConfig::hasN1Rpm;
        available["n2"] = HardwareConfig::hasN2Rpm;
        available["tot"] = HardwareConfig::hasTot;
        available["tit"] = HardwareConfig::hasTit;
        available["oil_temp"] = HardwareConfig::hasOilTemp;
        available["oil"] = HardwareConfig::hasOilPress;
        available["p1"] = HardwareConfig::hasP1;
        available["p2"] = HardwareConfig::hasP2;
        available["torque"] = HardwareConfig::hasTorque;
        available["thrust"] = HardwareConfig::hasThrust;
        available["throttle"] = HardwareConfig::hasThrottleInput;
        available["starter"] = HardwareConfig::hasStarter;
        available["oil_pct"] = HardwareConfig::hasOilPump;
        available["batt"] = HardwareConfig::hasBattVoltage;
        available["fuel_press"] = HardwareConfig::hasFuelPress;
        available["fuel_flow"] = HardwareConfig::hasFuelFlow;
        available["glow"] = HardwareConfig::hasGlowPlug;
        available["wet_glow"] = HardwareConfig::hasGlowPlug &&
                                  HardwareConfig::glowPlugType == 2 &&
                                  HardwareConfig::wetGlowFuelPin >= 0;
        available["glow_current"] = HardwareConfig::hasGlowPlug && HardwareConfig::hasGlowCurrentSensor;
        available["ign_current"] = HardwareConfig::hasIgniter && HardwareConfig::hasIgniterCurrentSensor;
        available["ign2_current"] = HardwareConfig::hasIgniter2 && HardwareConfig::hasIgniter2CurrentSensor;
        available["oil_current"] = HardwareConfig::hasOilPump && HardwareConfig::hasOilPumpCurrentSensor;
        available["fp2"] = HardwareConfig::hasFuelPump2;
        available["ab"] = HardwareConfig::hasAfterburner;
        available["prop"] = HardwareConfig::hasPropPitch;
        available["mode"] = true;
        available["loop"] = true;

        const char* p1Name = "Pressure 1";
        const char* p2Name = "Pressure 2";
        JsonArray channels = doc["registry_inputs"].to<JsonArray>();
        for (uint8_t i = 0; i < HardwareConfig::channelRegistry.inputCount; ++i) {
            const auto& channel = HardwareConfig::channelRegistry.inputs[i];
            if (!channel.installed) continue;
            if (!strcmp(channel.purpose, "p1_pressure")) p1Name = channel.name;
            if (!strcmp(channel.purpose, "p2_pressure")) p2Name = channel.name;
            const char* unit = ChannelRegistry::sessionLogUnitSuffix(channel);
            if (!unit) continue;
            JsonObject item = channels.add<JsonObject>();
            item["id"] = channel.id;
            item["name"] = channel.name;
            item["purpose"] = channel.purpose;
            item["unit"] = unit;
        }
        const auto& registry = HardwareConfig::channelRegistry;
        for (uint8_t i = 0; i < registry.outputCount; ++i) {
            if (!registry.outputCurrentSensorAvailable(ChannelRegistry::OUTPUT_ACTUATOR_BASE + i)) continue;
            const auto& output = registry.outputs[i];
            // Dedicated fields already show these same physical readings.
            if (registry.ownsCoreOutput(output) &&
                ((!strcmp(output.purpose, "oil_pump") && available["oil_current"].as<bool>()) ||
                 (!strcmp(output.purpose, "glow_plug") && available["glow_current"].as<bool>()) ||
                 (!strcmp(output.purpose, "igniter") && available["ign_current"].as<bool>()) ||
                 (!strcmp(output.purpose, "ab_igniter") && available["ign2_current"].as<bool>()))) continue;
            char id[sizeof(output.id) + 1];
            id[0] = '@';
            strlcpy(id + 1, output.id, sizeof(id) - 1);
            JsonObject item = channels.add<JsonObject>();
            item["id"] = JsonString(id);
            item["name"] = output.name[0] ? output.name : output.id;
            item["unit"] = "a";
        }
        capture["registry_limit"] = Config::MAX_SESSION_REGISTRY_INPUTS;
        // Names needed by Log, without a second full hardware response.
        JsonObject names=doc["channel_registry"].to<JsonObject>();
        auto addNames=[&](const char* direction,const ChannelRegistry::Channel* rows,uint8_t count){
            JsonArray list=names[direction].to<JsonArray>();
            for(uint8_t i=0;i<count;++i) {
                if(!rows[i].installed || rows[i].mirrorOf[0])continue;
                JsonObject item=list.add<JsonObject>();
                item["name"]=rows[i].name;item["purpose"]=rows[i].purpose;
            }
        };
        addNames("inputs",HardwareConfig::channelRegistry.inputs,HardwareConfig::channelRegistry.inputCount);
        addNames("outputs",HardwareConfig::channelRegistry.outputs,HardwareConfig::channelRegistry.outputCount);
        JsonObject labels = doc["labels"].to<JsonObject>();
        labels["p1"] = p1Name;
        labels["p2"] = p2Name;

        doc["session_capacity_rows"]=SessionLogger::capacityRows();
        doc["session_external_memory"]=SessionLogger::externalStorage();
        doc["session_memory_bytes"]=SessionLogger::storageBudget();
        doc["session_queued_rows"]=SessionLogger::queuedRows();
        doc["session_capture_interval_ms"]=SessionLogger::captureIntervalMs();
        doc["session_capture_active"]=SessionLogger::captureActive();
        doc["session_dropped_rows"]=SessionLogger::droppedRows();
        doc["session_logger_healthy"] = SessionLogger::healthy();
        doc["session_logger_error"] = SessionLogger::errorCode();
        doc["session_log_path"] = SessionLogger::currentPath();
        doc["session_eviction_count"] = SessionLogger::evictionCount();
        doc["session_last_evicted"] = SessionLogger::lastEvictedSession();
        doc["session_free_bytes"] = SessionLogger::freeBytes();
        doc["session_reserve_bytes"] = SessionLogger::reserveBytes();
        doc["event_dropped_events"] = FlightRecorder::droppedEvents();
        doc["event_pending_count"] = FlightRecorder::pendingCount();
        doc["event_recorder_healthy"] = FlightRecorder::healthy();
        doc["event_recorder_error"] = FlightRecorder::errorCode();
        doc["event_last_append_ms"] = FlightRecorder::lastDurableAppendMs();
        doc["runtime_stats_pending"] = Config::runtimeStatsPending();
        doc["runtime_stats_healthy"] = Config::runtimeStatsHealthy();
        doc["runtime_stats_error"] = Config::runtimeStatsError();

        const size_t needed = measureJson(doc);
        if (needed + 1 > sizeof(g_webTxBuf)) {
            _sendCommandReject(req, 500, "session status response too large");
            return;
        }
        const size_t n = serializeJson(doc, g_webTxBuf, sizeof(g_webTxBuf));
        doc.clear();
        doc.shrinkToFit();
        _sendLargeReadJson(req, g_webTxBuf, n);
    });

    // GET /api/device_info - updater-friendly board identity and maintenance state.
    _server.on("/api/device_info", HTTP_GET, [](AsyncWebServerRequest* req) {
        auto& ed = EngineData::instance();
#if defined(OT_PLATFORM_ESP32S3)
#if defined(OT_QUAD_PSRAM)
        const char* target = "esp32s3n8r2";
#else
        const char* target = "esp32s3dev";
#endif
        const char* chip = "ESP32-S3";
#else
        const char* target = "esp32dev";
        const char* chip = "ESP32";
#endif
        const bool standbyLike = _isStandbyLike(ed.mode);
        const bool outputsActive = _outputsActiveForOta();
        const bool otaAllowed = standbyLike && !outputsActive && !_maintenanceUploadInProgress() &&
                                !_hwRebootPending && !ConfigApplyGate::busy();

        JsonDocument doc;
        char buildId[17] = {};
        static constexpr char HEX_DIGITS[] = "0123456789abcdef";
        const uint8_t* elfSha = esp_app_get_description()->app_elf_sha256;
        for (uint8_t i = 0; i < 8; ++i) {
            buildId[i * 2] = HEX_DIGITS[elfSha[i] >> 4];
            buildId[i * 2 + 1] = HEX_DIGITS[elfSha[i] & 0x0F];
        }
        doc["project"] = "OpenTurbine";
        doc["firmware_version"] = OT_VERSION;
        doc["build_id"] = buildId;
        doc["target"] = target;
        doc["chip"] = chip;
        doc["state"] = sysModeStr(ed.mode);
        doc["outputs_active"] = outputsActive;
        doc["ota_allowed"] = otaAllowed;
        JsonObject pcb = doc["pcb_profile"].to<JsonObject>();
        PcbProfileManager::toJson(pcb, false);
        size_t n = serializeJson(doc, g_webTxBuf, sizeof(g_webTxBuf));
        _sendLargeReadJson(req, g_webTxBuf, n);
    });

    // GET /api/config — expose the settings section for page editors.
    // Classic streams the stored section. S3 serializes the current settings
    // into the TX buffer. Both serve a fixed Content-Length. AsyncResponseStream silently
    // truncates a large JSON under AP heap pressure — serializeJson ignores
    // the stream's short writes — which the editor pages saw as
    // "Unterminated string in JSON".
    // ?changes lists the live changes of this run. They reach the settings
    // file only after the stop, and Classic reads the settings from that file.
    _server.on("/api/config", HTTP_GET, [](AsyncWebServerRequest* req) {
        if (req->hasParam("changes")) {
            const auto& ed = EngineData::instance();
            const bool current = !_isStandbyLike(ed.mode) && s_liveChangesRun == ed.runStartMs && s_liveChanges.length();
            sendJsonReply(req, 200, current ? ("[" + s_liveChanges + "]").c_str() : "[]");
            return;
        }
#if defined(OT_PLATFORM_ESP32)
        size_t sectionOffset = 0;
        size_t sectionLen = 0;
        const uint32_t version = ConfigFileTransaction::readVersion();
        if (!ConfigFileTransaction::isStable(version) ||
            !_locateUnifiedConfigSection(Config::SECTION, sectionOffset, sectionLen) ||
            ConfigFileTransaction::readVersion() != version) {
            _sendCommandReject(req, 503, "settings file is temporarily unavailable");
            return;
        }
        auto* resp = _beginEngineFileRead(req, sectionOffset, sectionLen, version);
        if (!resp) {
            _sendCommandReject(req, 503, "not enough memory to read settings");
            return;
        }
        _finalizeJsonResponse(resp);
        resp->addHeader("Connection", "close");
        req->send(resp);
#else
        JsonDocument doc;
        Config::toJson(doc);
        if (measureJson(doc) + 1 > sizeof(g_webTxBuf)) {
            AsyncWebServerResponse* resp = req->beginResponse(
                500, "application/json", "{\"error\":\"config response too large\"}");
            _finalizeJsonResponse(resp);
            req->send(resp);
            return;
        }
        size_t n = serializeJson(doc, g_webTxBuf, sizeof(g_webTxBuf));
        doc.clear();
        doc.shrinkToFit();
        // Config reads commonly precede a save. Classic keeps an independent
        // response snapshot so a late TCP callback cannot collide with the
        // following PATCH body. On S3, long browser sessions can fragment the
        // largest free heap block below the config size even while aggregate
        // free heap remains healthy. Borrow the reserved transfer workspace on
        // S3 instead; it is released as soon as the final response bytes enter
        // TCP, before fetch() resolves and the editor can issue its save.
        // Settings can exceed 7 KB. Borrow the preallocated transfer workspace
        // on both targets instead of allocating an owned copy plus the async
        // response's send buffer while the JsonDocument is still unwinding.
        _sendLargeReadJson(req, g_webTxBuf, n);
#endif
    });

    // POST /api/config — replace only the settings section in ecu_config.json.
    // Body is accumulated across chunks before parsing — this section is ~2-3 KB
    // and may arrive in multiple TCP segments.
    _server.on("/api/config", HTTP_POST,
        [](AsyncWebServerRequest* req) {},
        nullptr,
        [](AsyncWebServerRequest* req, uint8_t* data, size_t len, size_t index, size_t total) {
            if (index == 0 && _rejectMaintenanceConflict(req)) return;
            if (!_appendWebRx(req, data, len, index, total)) return;
            if (index + len < total) return;   // wait for more chunks
            WebRxRelease release(req);
            if (g_webRxOverflow) {
                _sendCommandReject(req, 400, "request body too large");
                return;
            }
            auto& patchEdBeforeGate = EngineData::instance();
            const bool liveWindowBeforeGate =
                _liveTuningOpen(patchEdBeforeGate);
            if (Config::isLocked() && !liveWindowBeforeGate) {
                _sendCommandReject(req, 423, "Settings are read-only while the engine is active. In RUNNING, allow live tuning on the Controllers page to change fuel, idle and governor values.");
                return;
            }
            if (!_isStandbyLike(EngineData::instance().mode)) {
                _sendCommandReject(req, 423, "full settings replacement is available only while not running; use PATCH for fields marked Applies live");
                return;
            }
            if (!ConfigApplyGate::tryBeginWebWrite()) {
                _sendCommandReject(req, 409, "START transition or another configuration update is in progress");
                return;
            }
            auto& patchEdAfterGate = EngineData::instance();
            if (patchEdAfterGate.servoCalibrationOutput != 255) {
                ConfigApplyGate::release();
                _sendCommandReject(req, 409, "End ESC calibration before saving.");
                return;
            }
            const bool liveWindowAfterGate =
                _liveTuningOpen(patchEdAfterGate);
            if (Config::isLocked() && !liveWindowAfterGate) {
                ConfigApplyGate::release();
                _sendCommandReject(req, 409, "configuration became locked before it could be applied");
                return;
            }
            if (!_isStandbyLike(EngineData::instance().mode)) {
                ConfigApplyGate::release();
                _sendCommandReject(req, 409, "engine became active before full settings replacement");
                return;
            }
            // A settings transaction temporarily needs one complete validated
            // tree and then one core-side apply tree. Retire the disposable
            // browser telemetry workspace first so Classic can perform that
            // handoff live instead of rebooting into the persisted file.
            _releaseLiveTelemetryWorkspace();
            JsonDocument incoming;
            if (deserializeJson(incoming, g_webRxBuf, g_webRxLen) !=
                    DeserializationError::Ok ||
                !Config::validateJson(incoming)) {
                ConfigApplyGate::release();
                _sendCommandReject(req, 400, "settings rejected - check JSON and loaded engine profile_id");
                return;
            }
            char* candidateJson = nullptr;
            size_t candidateLen = 0;
            const bool restart = _restartForFullSettingsSave();
            bool ok = Config::persistJsonCandidateReleasing(
                incoming, candidateJson, candidateLen, g_webTxBuf, sizeof(g_webTxBuf), !restart);
            if (!ok) {
                ConfigApplyGate::release();
                _sendCommandReject(req, 500, "settings were valid but could not be written to storage");
                return;
            }
            if (restart) {
                free(candidateJson);
                // Retain WebWriting until boot loads the committed settings.
                _scheduleRestart("complete settings replacement", 2000);
                sendJsonReply(req, 200, "{\"ok\":true,\"saved\":true,\"reboot\":true,\"applying\":false}");
                return;
            }
            // Release HTTP request/response memory before Core 1 constructs
            // the complete runtime tree. The gate keeps START and another save
            // blocked until this exact persisted generation has been applied.
            // Give the small HTTP acknowledgement time to leave AsyncTCP
            // before the ECU core parses and applies the staged settings. On
            // Classic after a long UI session, 250 ms could overlap the apply
            // allocation with the response and reset an otherwise successful
            // browser save.
            const uint32_t generation = ConfigApplyGate::publishCandidate(candidateJson, candidateLen, 1000);
            _sendApplyAcknowledgement(req, generation);
        });

    // PATCH /api/config — partial update to the settings section.
    // Merges incoming JSON over the current settings and saves the unified engine file.
    _server.on("/api/config", HTTP_PATCH,
        [](AsyncWebServerRequest* req) {},
        nullptr,
        [](AsyncWebServerRequest* req, uint8_t* data, size_t len, size_t index, size_t total) {
            if (_rejectWrongConfigEcu(req, index)) return;
            if (index == 0 && _rejectMaintenanceConflict(req)) return;
            if (!_appendWebRx(req, data, len, index, total)) return;
            if (index + len < total) return;   // wait for more chunks
            WebRxRelease release(req);
            if (g_webRxOverflow) {
                _sendCommandReject(req, 400, "request body too large");
                return;
            }
            auto& patchEdBeforeGate = EngineData::instance();
            const bool liveWindowBeforeGate =
                _liveTuningOpen(patchEdBeforeGate);
            if (Config::isLocked() && !liveWindowBeforeGate) {
                _sendCommandReject(req, 423, "Settings are read-only while the engine is active. In RUNNING, allow live tuning on the Controllers page to change fuel, idle and governor values.");
                return;
            }
            if (!ConfigApplyGate::tryBeginWebWrite()) {
                _sendCommandReject(req, 409, "START transition or another configuration update is in progress");
                return;
            }
            auto& patchEdAfterGate = EngineData::instance();
            if (patchEdAfterGate.servoCalibrationOutput != 255) {
                ConfigApplyGate::release();
                _sendCommandReject(req, 409, "End ESC calibration before saving.");
                return;
            }
            const bool liveWindowAfterGate =
                _liveTuningOpen(patchEdAfterGate);
            if (Config::isLocked() && !liveWindowAfterGate) {
                ConfigApplyGate::release();
                _sendCommandReject(req, 409, "configuration became locked before it could be applied");
                return;
            }
            // See the full settings replacement above. The browser reconnects
            // telemetry after the atomic apply gate returns to idle.
            _releaseLiveTelemetryWorkspace();
            JsonDocument patch;
#if defined(OT_PLATFORM_ESP32)
            // Own the small patch strings, so that the RX workspace can be
            // returned to the heap while the settings are merged.
            const DeserializationError patchError = deserializeJson(
                patch, static_cast<const char*>(g_webRxBuf), g_webRxLen);
#else
            const DeserializationError patchError = deserializeJson(
                patch, g_webRxBuf, g_webRxLen);
#endif
            if (patchError != DeserializationError::Ok) {
                ConfigApplyGate::release();
                _sendCommandReject(req, 400, "bad json");
                return;
            }
            const SysMode patchMode = EngineData::instance().mode;
            const bool activePatch = !_isStandbyLike(patchMode);
            if (activePatch &&
                (!_liveTuningOpen(EngineData::instance()) ||
                 !_runtimeTuningPatchAllowed(patch.as<JsonObjectConst>()))) {
                ConfigApplyGate::release();
                _sendCommandReject(req, 423, "while running, only fields marked Applies live may be changed; stop the engine for all other settings");
                return;
            }
            if (activePatch && !_runtimeGovernorAuthorityPreserved(patch.as<JsonObjectConst>())) {
                ConfigApplyGate::release();
                _sendCommandReject(req, 423, "Pitch Gain cannot cross zero while running because that would transfer governor authority between fuel and propeller pitch; stop the turbine to change control mode");
                return;
            }
            // With reduced power and lost feedback, idle keeps the startup fuel only
            // while it fits below this ceiling. Lowering it could stop the engine.
            if (activePatch && EngineData::instance().limpMode &&
                (!patch["throttle"]["idle_max_pct"].isNull() || !patch["limp_mode"].isNull())) {
                ConfigApplyGate::release();
                _sendCommandReject(req, 423, "This fuel limit cannot change in Reduced-Power Mode while the engine runs.");
                return;
            }
            // Oil and calibration values are kept with the hardware settings, which
            // this route does not write in STANDBY.
            const JsonObjectConst liveValues = patch["live"];
            const char* refused = !activePatch && (!liveValues["oil_loops"].isNull() || !liveValues["calibration"].isNull())
                ? "The engine stopped. Save again." : LiveValues::apply(liveValues, false);
            if (refused) {
                ConfigApplyGate::release();
                _sendCommandReject(req, 409, refused);
                return;
            }
            // Load current config into a document, merge patch on top, re-apply.
            // Recursive merge keeps sibling fields inside nested sections.
            // Tuning values also need no restart in STANDBY: they are stored first
            // and then copied to the controllers.
            const bool standbyPatch = !activePatch &&
                (Config::isStandbySettingsPatch(patch.as<JsonObjectConst>()) ||
                 (_runtimeTuningPatchAllowed(patch.as<JsonObjectConst>()) &&
                  _runtimeGovernorAuthorityPreserved(patch.as<JsonObjectConst>())));
            const bool restart = !activePatch && !standbyPatch && _restartForFullSettingsSave();
#if defined(OT_PLATFORM_ESP32)
            ClassicRxWorkspaceLoan rxWorkspaceLoan;
            // The merged settings need far more memory than their text. Build
            // them in the idle TX workspace first, and take the rest from the
            // heap only while the network keeps enough for STOP and OFF.
            JsonWorkspaceAllocator settingsWorkspace(g_webTxBuf, sizeof(g_webTxBuf), [](size_t bytes) {
                return _largestDataBlock() >= bytes && _freeDataHeap() >= bytes + 6144;
            });
            JsonDocument current(&settingsWorkspace);
#else
            JsonDocument current;
#endif
#if defined(OT_PLATFORM_ESP32)
            size_t currentOffset = 0;
            size_t currentLen = 0;
            const bool locatedCurrent = _locateUnifiedConfigSection(
                Config::SECTION, currentOffset, currentLen);
            File currentFile = locatedCurrent ? LittleFS.open(Config::PATH, "r") : File();
            const bool readCurrent = currentFile && currentLen > 0 &&
                currentFile.setBufferSize(512) && currentFile.seek(currentOffset);
            // ArduinoJson copies every string, so read from the file directly.
            // The parser stops at the end of the settings object.
            const DeserializationError currentError = readCurrent
                ? deserializeJson(current, currentFile)
                : DeserializationError::InvalidInput;
            if (currentFile) currentFile.close();
            if (currentError != DeserializationError::Ok || current.overflowed()) {
                Serial.printf("[Web] Settings PATCH current read failed: located=%d read=%d len=%u parse=%s overflow=%d heap=%u max=%u\n",
                              locatedCurrent, readCurrent, static_cast<unsigned>(currentLen),
                              currentError.c_str(), current.overflowed(),
                              static_cast<unsigned>(ESP.getFreeHeap()),
                              static_cast<unsigned>(ESP.getMaxAllocHeap()));
                ConfigApplyGate::release();
                sendJsonReply(req, 503, currentError == DeserializationError::NoMemory || current.overflowed()
                    ? "{\"ok\":false,\"error\":\"Not enough memory to save these settings. Close other ECU pages and retry. No changes were saved.\"}"
                    : "{\"ok\":false,\"error\":\"stored settings could not be read completely; retry after the page reconnects\"}");
                return;
            }
#else
            Config::toJson(current);
#endif
            if (!LiveValues::mergeRules(current, liveValues)) {
                ConfigApplyGate::release();
                _sendCommandReject(req, 409, "The stored controllers changed. Reload Controllers and try again.");
                return;
            }
            _mergeJsonObject(current.as<JsonObject>(), patch.as<JsonObjectConst>(), "live");
            if (current.overflowed()) {
                // A merge that ran out of memory may miss a changed value.
                ConfigApplyGate::release();
                _sendCommandReject(req, 503, "Not enough memory to save these settings. Close other ECU pages and retry. No changes were saved.");
                return;
            }
            if (!Config::validateJson(current)) {
                ConfigApplyGate::release();
                _sendCommandReject(req, 400, "settings validation failed; reload Config and review invalid values");
                return;
            }
            if (strcmp(current["profile_id"] | "", HardwareConfig::profileId) != 0) {
                ConfigApplyGate::release();
                _sendCommandReject(req, 409, "engine profile mismatch");
                return;
            }
            char* candidateJson = nullptr;
            size_t candidateLen = 0;
            size_t standbyPatchLen = 0;
            bool ok = false;
            if (activePatch) {
                // Live tuning must never program or read flash while the ECU
                // controls an engine. The complete merged document above has
                // already proven the patch valid; pass only the small approved
                // patch to Core 1 and defer Config::save() until STANDBY.
                candidateLen = measureJson(patch);
                current.clear();
                current.shrinkToFit();
                if (candidateLen > 0 && candidateLen < sizeof(g_webTxBuf))
                    candidateJson = static_cast<char*>(malloc(candidateLen + 1));
                ok = candidateJson && serializeJson(patch, candidateJson, candidateLen + 1) == candidateLen;
                patch.clear();
                patch.shrinkToFit();
            } else {
                // Reserve the small runtime candidate before committing.
                // A failed reservation leaves the saved file untouched.
                if (standbyPatch) {
                    standbyPatchLen = measureJson(patch);
                    candidateJson = static_cast<char*>(malloc(standbyPatchLen + 1));
                    if (!candidateJson ||
                        serializeJson(patch, candidateJson, standbyPatchLen + 1) != standbyPatchLen) {
                        free(candidateJson);
                        current.clear();
                        current.shrinkToFit();
                        patch.clear();
                        patch.shrinkToFit();
                        ConfigApplyGate::release();
                        _sendCommandReject(req, 503, "Not enough memory to apply these settings. Close other ECU pages and retry. No changes were saved.");
                        return;
                    }
                }
#if defined(OT_PLATFORM_ESP32)
                // Serialize the validated merge straight to the existing
                // apply-stage file. This avoids needing a second 16 KiB RAM
                // buffer beside the large Settings tree. The unified writer
                // consumes the stage only after that tree has been released.
                candidateLen = measureJson(current);
                File staged = LittleFS.open("/config_apply.tmp", "w");
                const bool stagedOk = staged && candidateLen > 0 &&
                    serializeJson(current, staged) == candidateLen;
                if (staged) staged.close();
                current.clear();
                current.shrinkToFit();
                ok = stagedOk && Config::saveStagedJsonCandidate(candidateLen, false);
                if (!ok) LittleFS.remove("/config_apply.tmp");
#else
                char* fullCandidate = nullptr;
                ok = Config::persistJsonCandidateReleasing(
                    current, fullCandidate, candidateLen, g_webTxBuf, sizeof(g_webTxBuf),
                    !standbyPatch && !restart);
                if (standbyPatch) free(fullCandidate);
                else candidateJson = fullCandidate;
                if (ok && standbyPatch) Config::clearStagedJsonCandidate();
#endif
                patch.clear();
                patch.shrinkToFit();
            }
            if (!ok) {
                if (candidateJson) free(candidateJson);
                ConfigApplyGate::release();
                sendJsonReply(req, 500,
                    activePatch
                        ? "{\"ok\":false,\"error\":\"live tuning could not be queued safely; stop the turbine and save again\"}"
                        : "{\"ok\":false,\"error\":\"settings were valid but could not be written to storage\"}");
                return;
            }
            if (activePatch) {
                const uint32_t run = EngineData::instance().runStartMs;
                if (s_liveChangesRun != run) s_liveChanges = String();
                s_liveChangesRun = run;
                // Newest last; the oldest changes make room when it is full.
                while (s_liveChanges.length() && s_liveChanges.length() + candidateLen > 2048) {
                    const int end = s_liveChanges.indexOf('\n');
                    s_liveChanges = end < 0 ? String() : s_liveChanges.substring(end + 1);
                }
                if (s_liveChanges.length()) s_liveChanges += ",\n";
                s_liveChanges += candidateJson;
            }
            FlightRecorder::logConfigChange("config.patch", 0, 0);
            if (restart) {
                free(candidateJson);
                Config::clearStagedJsonCandidate();
                // Keep START locked until boot applies the committed values.
                _scheduleRestart("full settings save", 2000);
                sendJsonReply(req, 200, "{\"ok\":true,\"saved\":true,\"reboot\":true,\"applying\":false}");
                return;
            }
            // A marked live patch is a tiny scalar-only document and the
            // complete merge trees have already been released. Apply it soon
            // after the acknowledgement instead of keeping the browser in a
            // one-second polling window while an engine is running. Full
            // stopped-mode candidates retain the conservative settle time.
            const auto candidateKind = standbyPatch ? ConfigApplyGate::SavedStandbySettings :
                activePatch ? ConfigApplyGate::DeveloperTuning : ConfigApplyGate::FullSettings;
            const uint32_t generation = ConfigApplyGate::publishCandidate(
                candidateJson, standbyPatch ? standbyPatchLen : candidateLen,
                (activePatch || standbyPatch) ? 100 : 1000, candidateKind);
            // Config::toJson() builds a comparatively large temporary tree.
            // Release it before AsyncWebServer allocates the tiny success
            // response; retaining the tree until the callback returned could
            // exhaust a fragmented Classic heap after normal page browsing.
            current.clear();
            current.shrinkToFit();
            _sendApplyAcknowledgement(req, generation, activePatch);
        });

    // GET /api/theme — tiny first-visit bootstrap. Avoid downloading the full
    // telemetry/config snapshot merely to adopt the ECU's saved appearance.
    _server.on("/api/theme", HTTP_GET, [](AsyncWebServerRequest* req) {
        char body[80];
        snprintf(body, sizeof(body), "{\"theme\":\"%s\",\"dashboard_accents\":%s}",
                 Config::uiTheme, Config::dashboardAccents ? "true" : "false");
        sendJsonReply(req, 200, body);
    });

    // POST /api/theme?t=<key>&a=<0|1> — persist appearance into ecu_config.json so
    // it travels with the engine file. Either field may be updated independently.
    // Cosmetic: not mode-gated and no event log.
    _server.on("/api/theme", HTTP_POST, [](AsyncWebServerRequest* req) {
        const auto& ed = EngineData::instance();
        if (ed.configStorageFault || ed.configLocked || !Config::profileMatch) {
            _sendCommandReject(req, 409, "Restore or repair the saved engine file in System before saving appearance settings");
            return;
        }
        if (!req->hasParam("t") && !req->hasParam("a")) {
            _sendCommandReject(req, 400, "missing appearance field");
            return;
        }
        // Validate both fields before changing either. Re-selecting the active
        // appearance must not queue a full flash transaction on the PCB.
        const char* theme = Config::uiTheme;
        bool accents = Config::dashboardAccents;
        if (req->hasParam("t")) {
            const String& t = req->getParam("t")->value();
            static const char* const VALID[] = { "carbon", "ember", "slate", "midnight", "contrast", "daylight" };
            theme = nullptr;
            for (const char* v : VALID) if (t == v) { theme = v; break; }
            if (!theme) {
                _sendCommandReject(req, 400, "unknown theme");
                return;
            }
        }
        if (req->hasParam("a")) {
            String a = req->getParam("a")->value();
            if (a != "0" && a != "1") {
                _sendCommandReject(req, 400, "unknown dashboard accent value");
                return;
            }
            accents = a == "1";
        }
        if (!strcmp(theme, Config::uiTheme) && accents == Config::dashboardAccents) {
            sendJsonReply(req, 200, "{\"ok\":true,\"unchanged\":true}");
            return;
        }
        if (theme != Config::uiTheme) strlcpy(Config::uiTheme, theme, sizeof(Config::uiTheme));
        Config::dashboardAccents = accents;
        Config::requestSave();
        sendJsonReply(req, 200, "{\"ok\":true,\"persist\":\"deferred_until_safe\"}");
    });

    // GET /api/log/raw — full event log download as NDJSON (one JSON object per line).
    // Uses AsyncFileResponse: reads LittleFS in 1460-byte TCP chunks without heap buffering.
    _server.on("/api/log/raw", HTTP_GET, [](AsyncWebServerRequest* req) {
        if (!_isStandbyLike(EngineData::instance().mode) || Config::logStandby) {
            _sendCommandReject(req, 423, "Raw log download requires STANDBY with standby logging disabled");
            return;
        }
        if (!LittleFS.exists(FlightRecorder::PATH)) {
            req->send(404, "text/plain", "No log");
            return;
        }
        if (!_gateLogRead(req)) return;
        FlightRecorder::beginRawDownload();
        // The filesystem/path response treats an empty file as missing and
        // tries a .gz alternative. An opened File preserves a valid empty
        // event log as a zero-byte NDJSON download.
        File log = LittleFS.open(FlightRecorder::PATH, "r");
        if (!log) {
            FlightRecorder::endRawDownload();
            _releaseLogRead(req);
            _sendCommandReject(req, 500, "Event log could not be opened; retry the download");
            return;
        }
        AsyncWebServerResponse* resp = req->beginResponse(
            log, String(FlightRecorder::PATH), "application/x-ndjson", false, nullptr);
        req->onDisconnect([req]() {
            FlightRecorder::endRawDownload();
            _releaseLogRead(req);
        });
        resp->addHeader("Content-Disposition", "attachment; filename=\"event_log.ndjson\"");
        resp->addHeader("Cache-Control", "no-store");
        resp->addHeader("Connection", "close");
        req->send(resp);
    });

    // GET /api/log/csv — spreadsheet-friendly recent event export.
    // Keep complete recent records within the same fixed budget as /api/log.
    // Use /api/log/raw for the complete zero-copy NDJSON download.
    _server.on("/api/log/csv", HTTP_GET, [](AsyncWebServerRequest* req) {
        if (!_isStandbyLike(EngineData::instance().mode) || Config::logStandby) {
            _sendCommandReject(req, 423, "Log download requires STANDBY with standby logging disabled");
            return;
        }
        if (!_gateLogRead(req)) return;
        BoundedCsvPrint output(g_webTxBuf, sizeof(g_webTxBuf));
        output.print("t,ev,details\r\n");
        FlightRecorder::lockLog();
        File f = LittleFS.open(FlightRecorder::PATH, "r");
        if(f)RecentEventLog::seekTail(f, sizeof(g_webTxBuf) - 64);
        if (f) {
            JsonDocument doc;   // declared once outside the loop — avoids 2200× heap alloc/free
            char lineBuf[640];
            while (RecentEventLog::next(f,lineBuf,sizeof(lineBuf))) {
                doc.clear();
                if (deserializeJson(doc, lineBuf)) continue;
                unsigned long t  = doc["t"] | 0UL;
                const char*   ev = doc["ev"] | "";
                char detail[220] = {};
                int  dpos = 0;
                for (JsonPair kv : doc.as<JsonObject>()) {
                    if (strcmp(kv.key().c_str(), "t")  == 0) continue;
                    if (strcmp(kv.key().c_str(), "ev") == 0) continue;
                    if (dpos > 0 && dpos < (int)sizeof(detail) - 1) detail[dpos++] = ' ';
                    dpos += snprintf(detail + dpos, sizeof(detail) - dpos,
                                     "%s=%s", kv.key().c_str(),
                                     kv.value().as<const char*>() ? kv.value().as<const char*>()
                                                                   : kv.value().as<String>().c_str());
                    if (dpos >= (int)sizeof(detail) - 1) break;
                }
                output.print(t);
                output.print(',');
                _printCsvField(output, ev);
                output.print(',');
                _printCsvField(output, detail);
                output.print("\r\n");
            }
            f.close();
        }
        FlightRecorder::unlockLog();
        OwnedPayloadResponse* resp = output.failed() ? nullptr :
            new (std::nothrow) OwnedPayloadResponse(g_webTxBuf, output.size(), 200, "text/csv");
        if (!resp || !resp->_sourceValid()) {
            delete resp;
            if(output.failed())_sendCommandReject(req, 500, "Event CSV exceeds the export buffer; use Event NDJSON");
            else _sendBorrowedWebRxJson(req,g_webTxBuf,output.size(),200,false,"text/csv","event_log.csv");
        } else {
            resp->addHeader("Content-Disposition", "attachment; filename=\"event_log.csv\"");
            _finalizeJsonResponse(resp);
            req->send(resp);
        }
        _releaseLogRead(req);
    });

    // Frequent dynamic data only. Static labels, limits, capabilities and
    // registry metadata remain in the one-time /api/data boot snapshot. Use
    // the same conservative single-packet compact document so
    // the Classic can sustain a 3 Hz HTTP request path without large
    // transient response allocations.
    _server.on("/api/telemetry", HTTP_GET, [](AsyncWebServerRequest* req) {
        size_t n = _buildCompactTelemetry(
            g_webTxBuf, sizeof(g_webTxBuf), s_restTelemetryDoc);
        if (n >= sizeof(g_webTxBuf)) {
            _sendCommandReject(req, 500, "telemetry response too large");
            return;
        }
        _sendOwnedJson(req, g_webTxBuf, n);
    });

    // Descriptive strings change rarely and can be hundreds of bytes long.
    // Compact telemetry carries only their revision; browsers fetch this
    // document once on connection and again only when that revision changes.
    _server.on("/api/telemetry_text", HTTP_GET, [](AsyncWebServerRequest* req) {
        JsonDocument doc;
        const size_t n = _buildTelemetryText(g_webTxBuf, sizeof(g_webTxBuf), doc);
        if (n >= sizeof(g_webTxBuf)) {
            _sendCommandReject(req, 500, "telemetry text too large");
            return;
        }
        _sendOwnedJson(req, g_webTxBuf, n);
    });

    // Small, page-specific diagnostics document. Keeping loop timing out of
    // compact dashboard telemetry avoids spending Classic RAM and airtime on
    // values that are only viewed from System, while still allowing a useful
    // live display without repeatedly rebuilding the large /api/data snapshot.
    _server.on("/api/loop_diagnostics", HTTP_GET, [](AsyncWebServerRequest* req) {
        const EngineData& ed = EngineData::instance();
        const int n = snprintf(g_webTxBuf, sizeof(g_webTxBuf),
            "{\"mode\":\"%s\",\"loop_counter\":%lu,\"loop_hz\":%.3f,\"loop_period_ms\":%.3f,"
            "\"loop_period_max_ms\":%.3f,\"loop_exec_avg_ms\":%.3f,"
            "\"loop_exec_max_ms\":%.3f,\"loop_overrun_count\":%lu,"
            "\"loop_sensors_ms\":%.3f,\"loop_sequencer_ms\":%.3f,"
            "\"loop_controllers_ms\":%.3f,\"loop_actuators_ms\":%.3f,"
            "\"loop_logging_ms\":%.3f,\"loop_led_ms\":%.3f}",
            sysModeStr(ed.mode), (unsigned long)ed.loopCounter,
            ed.loopHz, ed.loopPeriodMs,
            ed.loopPeriodMaxMs, ed.loopExecAvgMs, ed.loopExecMaxMs,
            (unsigned long)ed.loopOverrunCount, ed.loopSensorsMs,
            ed.loopSequencerMs, ed.loopControllersMs, ed.loopActuatorsMs,
            ed.loopLoggingMs, ed.loopLedMs);
        if (n <= 0 || (size_t)n >= sizeof(g_webTxBuf)) {
            _sendCommandReject(req, 500, "diagnostics response too large");
            return;
        }
        _sendOwnedJson(req, g_webTxBuf, (size_t)n);
    });

    // Register the base route after /raw and /csv. ESPAsyncWebServer matches
    // path prefixes, so placing /api/log first would steal both download routes.
    // The display response is capped so AsyncResponseStream stays bounded.
    _server.on("/api/log", HTTP_GET, [](AsyncWebServerRequest* req) {
        if (!_isStandbyLike(EngineData::instance().mode) || Config::logStandby) {
            _sendCommandReject(req, 423, "Log viewing requires STANDBY with standby logging disabled");
            return;
        }
        if (!_gateLogRead(req)) return;
        // Keep the newest complete records that fit. Stream short writes can
        // silently drop the closing bracket under AP heap pressure.
        FlightRecorder::lockLog();
        File f = LittleFS.open(FlightRecorder::PATH, "r");
        if (f) RecentEventLog::seekTail(f, sizeof(g_webTxBuf) - 3);
        size_t used = 0;
        g_webTxBuf[used++] = '[';
        bool first = true;
        if (f) {
            JsonDocument doc;
            char lineBuf[640];
            while (RecentEventLog::next(f, lineBuf, sizeof(lineBuf))) {
                doc.clear();
                if (deserializeJson(doc, lineBuf) || !doc["ev"].is<const char*>()) continue;
                const size_t length = strlen(lineBuf);
                if (used + length + (first ? 0 : 1) + 2 > sizeof(g_webTxBuf)) break;
                if (!first) g_webTxBuf[used++] = ',';
                memcpy(g_webTxBuf + used, lineBuf, length);
                used += length;
                first = false;
            }
            f.close();
        }
        g_webTxBuf[used++] = ']';
        g_webTxBuf[used] = '\0';
        FlightRecorder::unlockLog();
        _sendLargeReadJson(req, g_webTxBuf, used);
        _releaseLogRead(req);
    });

    // POST /api/start
    _server.on("/api/start", HTTP_POST, [](AsyncWebServerRequest* req) {
        if (_rejectWrongConfigEcu(req, 0)) return;
        _handleStartRequest(req, false);
    });

    // POST /api/stop
    _server.on("/api/stop", HTTP_POST, [](AsyncWebServerRequest* req) {
        // The pages repeat an unconfirmed STOP by themselves. A marked repeat stops
        // a running engine, but does not count as a second press in SHUTDOWN.
        if (CommandQueue::pushEmergencyStop({ OTCommand::STOP, 0.0f, req->hasParam("repeat") })) {
            sendJsonReply(req, 200, "{\"ok\":true}");
        } else {
            _sendCommandReject(req, 503, "STOP could not be queued");
        }
    });

    // STOP paths do not need the configuration/upload receive workspace.
    _server.on("/api/ab-stop", HTTP_POST, [](AsyncWebServerRequest* req) {
        const OTPacket packet{ OTCommand::AB_STOP };
        if (const char* reject = _commandPreflightRejectReason(packet)) {
            _sendCommandReject(req, 409, reject);
        } else if (CommandQueue::pushEmergencyFront(packet)) {
            sendJsonReply(req, 200, "{\"ok\":true}");
        } else {
            _sendCommandReject(req, 503, "Afterburner STOP could not be queued");
        }
    });

    // POST /api/command — generic command dispatch
    _server.on("/api/command", HTTP_POST,
        [](AsyncWebServerRequest* req) {},
        nullptr,
        [](AsyncWebServerRequest* req, uint8_t* data, size_t len, size_t index, size_t total) {
            const char* body = _collectCommandBody(req, data, len, index, total);
            if (!body) return;
            // Not static: a command can arrive while a save lends out memory,
            // and must not leave an allocation behind in that gap.
            JsonDocument doc;
            if (deserializeJson(doc, body, total)) {
                req->send(400); return;
            }
            const char* cmdStr = doc["cmd"] | "";
            OTPacket pkt;
            if (!_parseCommandName(cmdStr, pkt.cmd)) { req->send(400); return; }
            if (pkt.cmd == OTCommand::CLEAR_LOG && _rejectWrongConfigEcu(req, 0)) return;
            pkt.fParam = doc["fParam"] | 0.0f;
            pkt.iParam = doc["iParam"] | 0;
            const bool servoPulse = pkt.cmd == OTCommand::SERVO_CAL_PULSE;
            if (servoPulse || pkt.cmd == OTCommand::PRESSURE_CAL_PUMP) {
                if (strcmp(doc["ecu_id"] | "", s_setupEcuId) != 0) {
                    _sendCommandReject(req, 409, "The connected ECU changed. Reload Calibration.");
                    return;
                }
                if (!doc["boot_count"].is<uint32_t>() ||
                    doc["boot_count"].as<uint32_t>() != EngineData::instance().bootCount) {
                    _sendCommandReject(req, 409, "The ECU restarted. Reload Calibration.");
                    return;
                }
                const char* pumpId = doc[servoPulse ? "output_id" : "pump_id"] | "";
                if (servoPulse && (!doc["fParam"].is<uint16_t>() ||
                    (pkt.fParam != 0 && (pkt.fParam < 500 || pkt.fParam > 2500)))) {
                    _sendCommandReject(req, 400, "Use a whole pulse width (500-2500 us).");
                    return;
                }
                const auto& registry = HardwareConfig::channelRegistry;
                pkt.iParam = -1;
                for (uint8_t i = 0; i < registry.outputCount; ++i) {
                    if (*pumpId && strcmp(pumpId, registry.outputs[i].id) == 0) {
                        pkt.iParam = i;
                        break;
                    }
                }
            }
            if (servoPulse && (pkt.iParam < 0 || !ChannelRegistry::isServoCalibrationOutput(
                HardwareConfig::channelRegistry.outputs[pkt.iParam]))) {
                _sendCommandReject(req, 409, "Select a fitted servo output.");
                return;
            }
            if (pkt.cmd != OTCommand::AB_STOP && _rejectMaintenanceConflict(req, true)) return;
            if (const char* reject = _commandPreflightRejectReason(pkt)) {
                _sendCommandReject(req, 409, reject);
                return;
            }
            if (servoPulse) {
                pkt.remote = true;
                pkt.requestId = CommandQueue::nextRequestId();
                pkt.expiresAtMs = millis() + 500;
                CommandQueue::beginResult(pkt.requestId);
                bool accepted = false;
                if (CommandQueue::push(pkt) &&
                    CommandQueue::waitResult(pkt.requestId, 500, accepted, nullptr, 0) && accepted) {
                    sendJsonReply(req, 200, "{\"ok\":true}");
                } else {
                    CommandQueue::cancelPendingResult(pkt.requestId);
                    _sendCommandReject(req, 409, "Pulse unconfirmed. Wait for the test to end.");
                }
                return;
            }
            bool queued = pkt.cmd == OTCommand::AB_STOP
                        ? CommandQueue::pushEmergencyFront(pkt) : CommandQueue::push(pkt);
            if (queued) {
                sendJsonReply(req, 200, "{\"ok\":true}");
            } else {
                _sendCommandReject(req, 503, "Command queue full");
            }
        });

    // DELETE /api/session/all — wipe every session_N.csv file from /logs
    _server.on("/api/session/all", HTTP_DELETE, [](AsyncWebServerRequest* req) {
        if (_rejectWrongConfigEcu(req, 0)) return;
        if (_rejectMaintenanceConflict(req)) return;
        if (!_isStandbyLike(EngineData::instance().mode)) {
            _sendCommandReject(req, 423, "Engine must be in STANDBY or FAULT to delete session logs");
            return;
        }
        if (SessionLogger::captureActive() || SessionLogger::queuedRows() > 0) {
            _sendCommandReject(req, 409, "Session recording is still finalizing; retry in a moment");
            return;
        }
        if (!_removeAllSessionFiles()) {
            _sendCommandReject(req, 500, "One or more session files could not be deleted");
            return;
        }
        sendJsonReply(req, 200, "{\"ok\":true}");
    });

    // POST /api/factory_reset - reset to defaults, erase logs, reboot.
    // Removes ecu_config.json so the next boot regenerates from the compiled
    // hardware_profile.h defaults (identical to a fresh device). If an optional
    // /factory_config.json override is present it is restored instead; none
    // ships by default, so factory reset == first boot.
    _server.on("/api/factory_reset", HTTP_POST, [](AsyncWebServerRequest* req) {
        if (_rejectMaintenanceConflict(req)) return;
        if (!_isStandbyLike(EngineData::instance().mode)) {
            _sendCommandReject(req, 423, "Engine must be in STANDBY or FAULT to perform factory reset");
            return;
        }
        // Same idle-outputs rule as OTA/restore: this path reboots, and a
        // standby tool (glow, oil prime, starter test, extra cooldown) must
        // not be left mid-action when ESP.restart() fires.
        if (_outputsActiveForOta()) {
            _sendCommandReject(req, 423, "Stop active actuator tools/cooldown before factory reset");
            return;
        }
        if (SessionLogger::captureActive() || SessionLogger::queuedRows() > 0) {
            _sendCommandReject(req, 409, "Session recording is still finalizing; retry factory reset in a moment");
            return;
        }
        if (!ConfigApplyGate::tryBeginWebWrite()) {
            _sendCommandReject(req, 409, "Another configuration update or START is in progress");
            return;
        }
        if (!_isStandbyLike(EngineData::instance().mode) || _hwRebootPending || _outputsActiveForOta()) {
            ConfigApplyGate::release();
            _sendCommandReject(req, 409, "ECU must be idle and available to reset");
            return;
        }
        bool wipeOk = true;
        auto removeAndVerify = [&](const char* path) {
            if (LittleFS.exists(path) && !LittleFS.remove(path)) wipeOk = false;
            if (LittleFS.exists(path)) wipeOk = false;
        };
        if (LittleFS.exists(FACTORY_CONFIG_PATH)) {
            static constexpr const char* stage = "/ecu_config.factory.tmp";
            if (!_copyLittleFsFile(FACTORY_CONFIG_PATH, stage)) {
                ConfigApplyGate::release();
                _sendCommandReject(req, 500, "Could not stage the factory configuration. Current configuration retained.");
                return;
            }
            if (!_validFactoryConfigFile(stage)) {
                LittleFS.remove(stage);
                ConfigApplyGate::release();
                _sendCommandReject(req, 400, "Factory configuration is malformed or its engine identities do not match. Current configuration retained.");
                return;
            }
            const auto result = ConfigFileTransaction::install(LittleFS, stage, Config::PATH);
            LittleFS.remove(stage);
            if (result != ConfigFileTransaction::InstallResult::Saved &&
                result != ConfigFileTransaction::InstallResult::RollbackFailed) {
                ConfigApplyGate::release();
                _sendCommandReject(req, 500, "Could not install the factory configuration. Current configuration retained.");
                return;
            }
            wipeOk = result == ConfigFileTransaction::InstallResult::Saved;
            // If install could not roll back, leave its backup for recovery.
            if (wipeOk) removeAndVerify(ConfigFileTransaction::backupPath);
        } else {
            // The next boot seeds compiled defaults. Remove the backup first
            // so it cannot repopulate the primary after a successful reset.
            removeAndVerify(ConfigFileTransaction::backupPath);
            if (!wipeOk) {
                ConfigApplyGate::release();
                _sendCommandReject(req, 500, "Could not remove the configuration backup. Current configuration retained.");
                return;
            }
            const ConfigFileTransaction::Mutation mutation;
            removeAndVerify(Config::PATH);
        }
        Config::discardPendingSave();
        if (wipeOk) {
            removeAndVerify(FlightRecorder::PATH);
            if (!Config::clearRuntimeStats()) wipeOk = false;
            if (!_removeAllSessionFiles()) wipeOk = false;
        }
        if (!wipeOk) {
            auto& ed = EngineData::instance();
            ed.configLocked = true;
            ed.configStorageFault = true;
            strlcpy(ed.faultDescription, "Cannot start: factory reset incomplete. Retry factory reset or restore an engine file.",
                    sizeof(ed.faultDescription));
            ConfigApplyGate::release();
            Serial.println("[WebServer] Factory reset incomplete - reboot cancelled; retry is safe");
            _sendCommandReject(req, 500, "Factory reset incomplete; one or more files or runtime counters remain. Retry after stopping downloads.");
            return;
        }
        _scheduleRestart("factory reset");
        Serial.println("[WebServer] Factory reset - regenerating defaults, erased logs, rebooting");
        sendJsonReply(req, 200, "{\"ok\":true}");
        // Reboot was already scheduled at the top of the handler (see note there).
    });

    // GET /api/session/list — JSON array of available run numbers, newest first
    _server.on("/api/session/list", HTTP_GET, [](AsyncWebServerRequest* req) {
        int runs[64];
        int count = 0;
        const uint32_t started = millis();
        uint16_t checked = 0;
        // Enumerate actual files: restored counters and oldest-first eviction
        // intentionally allow gaps, so probing a presumed contiguous range can
        // hide valid evidence. Bound both entries and wall time for the network task.
        File dir = LittleFS.open("/logs");
        File entry = dir ? dir.openNextFile() : File();
        while (entry && checked < 4096 && millis() - started < 500) {
            int run = -1;
            if (SessionFiles::parseRunNumber(entry.name(), run) && run > 0 && !SessionLogger::isWritingSession(run)) {
                if (count < 64) {
                    runs[count++] = run;
                } else {
                    // Retain only the newest 64 durable identities.
                    int oldestAt = 0;
                    for (int i = 1; i < count; ++i)
                        if (runs[i] < runs[oldestAt]) oldestAt = i;
                    if (run > runs[oldestAt]) runs[oldestAt] = run;
                }
            }
            entry.close();
            entry = dir.openNextFile();
            checked++;
        }
        if (entry) entry.close();
        if (dir) dir.close();
        // Sort descending (simple insertion sort — at most 64 entries)
        for (int i = 1; i < count; i++) {
            int v = runs[i], j = i - 1;
            while (j >= 0 && runs[j] < v) { runs[j+1] = runs[j]; j--; }
            runs[j+1] = v;
        }
        AsyncResponseStream* resp = req->beginResponseStream("application/json");
        resp->print('[');
        for (int i = 0; i < count; i++) {
            if (i) resp->print(',');
            resp->print(runs[i]);
        }
        resp->print(']');
        _finalizeJsonResponse(resp);
        req->send(resp);
    });

    // GET /api/session/log?run=N — download a specific session CSV
    // Without ?run=N serves the most recent (current) session.
    _server.on("/api/session/log", HTTP_GET, [](AsyncWebServerRequest* req) {
        if (!_isStandbyLike(EngineData::instance().mode)) {
            _sendCommandReject(req, 423, "Session logs are available after the engine returns to STANDBY");
            return;
        }
        char path[40];
        int run = 0;
        if (req->hasParam("run")) {
            run = req->getParam("run")->value().toInt();
            snprintf(path, sizeof(path), "/logs/session_%d.csv", run);
        } else {
            const char* cur = SessionLogger::currentPath();
            if (!cur || cur[0] == '\0') {
                req->send(404, "text/plain", "No session log");
                return;
            }
            strncpy(path, cur, sizeof(path) - 1);
            path[sizeof(path) - 1] = '\0';
        }
        if (!LittleFS.exists(path)) {
            req->send(404, "text/plain", "Session not found");
            return;
        }
        if (SessionLogger::isWritingSession(run)) {
            _sendCommandReject(req, 409, "The ECU is still saving this session. Retry shortly.");
            return;
        }
        // Extract filename from path for Content-Disposition
        const char* fname = strrchr(path, '/');
        fname = fname ? fname + 1 : path;
        char disp[64];
        snprintf(disp, sizeof(disp), "attachment; filename=\"%s\"", fname);
        File session = LittleFS.open(path, "r");
        if (!session) {
            _sendCommandReject(req, 500, "Session log could not be opened; retry the download");
            return;
        }
        AsyncWebServerResponse* resp = req->beginResponse(
            session, String(path), "text/csv", false, nullptr);
        resp->addHeader("Content-Disposition", disp);
        resp->addHeader("Cache-Control", "no-store");
        resp->addHeader("Connection", "close");
        req->send(resp);
    });

    // POST /api/firmware_chunk — bounded OTA transport. Flash programming can
    // pause Classic long enough to destabilize one multi-megabyte AsyncTCP
    // request, so every client uses short raw requests and retains Update state
    // between them.
    _server.on("/api/firmware_chunk", HTTP_POST,
        [](AsyncWebServerRequest* req) {},
        nullptr,
        [](AsyncWebServerRequest* req, uint8_t* data, size_t len, size_t index, size_t total) {
            if (_rejectWrongConfigEcu(req, index)) return;
            UploadLock lock;
            size_t offset = 0;
            const bool validOffset = _readUploadOffset(req, offset);
            const bool finalChunk = req->arg("final") == "1";
            // A response can be lost after flash accepted the whole request.
            // Treat a completely committed range as an idempotent replay so
            // clients may safely retry without writing it twice or aborting.
            const bool replayed = _otaInProgress && offset < _otaChunkReceived &&
                                  total <= _otaChunkReceived - offset;
            if (index == 0) {
                if (_otaUploadOwner && _otaUploadOwner != req) {
                    _sendCommandReject(req, 409, "Another firmware chunk is in progress");
                    return;
                }
                if (!validOffset) {
                    _sendCommandReject(req, 400, "Invalid firmware chunk offset");
                    return;
                }
                if (replayed && finalChunk && (!_otaPendingRestart || offset != _otaFinalChunkOffset ||
                    total != _otaChunkReceived - offset)) {
                    _sendCommandReject(req, 409, "This firmware chunk did not commit the update");
                    return;
                }
                if (!replayed && (_otaPendingRestart || offset != (_otaInProgress ? _otaChunkReceived : 0))) {
                    _sendCommandReject(req, 409, "Unexpected firmware chunk offset");
                    return;
                }
                if (!_otaInProgress) {
                    if (_assetUploadInProgress || _configUploadOwner || !_claimIdleMaintenance()) {
                        _sendCommandReject(req, 409, "Engine must be idle to upload firmware");
                        return;
                    }
                    _otaInProgress = true;
                    ConfigApplyGate::release();
                    _otaError = false;
                    _otaChunkReceived = 0;
                    _releaseLiveTelemetryWorkspace();
                    if (!Update.begin(UPDATE_SIZE_UNKNOWN, U_FLASH)) {
                        _abortFirmwareUpload();
                        _sendCommandReject(req, 400, "Could not begin firmware update");
                        return;
                    }
                }
                _otaUploadOwner = req;
                req->onDisconnect([req]() {
                    UploadLock lock;
                    if (_otaUploadOwner == req) _abortFirmwareUpload();
                });
            }
            if (_otaUploadOwner != req) return;
            _otaUploadLastMs = millis();
            if (!_otaError && !replayed) {
                if (Update.write(data, len) != len) _otaError = true;
                else _otaChunkReceived += len;
            }
            if (index + len < total) return;
            if (_otaError) {
                char errorBody[224];
                snprintf(errorBody, sizeof(errorBody),
                    "{\"ok\":false,\"error\":\"Firmware chunk rejected: %s; offset %lu, received %lu\"}",
                    Update.hasError() ? Update.errorString() : "upload state or offset mismatch",
                    (unsigned long)offset, (unsigned long)_otaChunkReceived);
                Serial.printf("[OTA] %s (body %u/%u)\n", errorBody,
                    (unsigned)(index + len), (unsigned)total);
                _abortFirmwareUpload();
                sendJsonReply(req, 400, errorBody);
                return;
            }
            _otaUploadOwner = nullptr;
            if (replayed) {
                sendJsonReply(req, finalChunk ? 200 : 202,
                    finalChunk ? "{\"ok\":true,\"reboot\":true}" :
                                 "{\"ok\":true,\"continue\":true,\"replayed\":true}");
                return;
            }
            if (!finalChunk) {
                sendJsonReply(req, 202, "{\"ok\":true,\"continue\":true}");
                return;
            }
            const bool ok = Update.end(true);
            if (ok) {
                _otaFinalChunkOffset = offset;
                _otaPendingRestart = true;
                _scheduleRestart("firmware OTA", 3000);
            } else {
                _otaInProgress = false;
            }
            sendJsonReply(req, ok ? 200 : 400,
                ok ? "{\"ok\":true,\"reboot\":true}" : "{\"ok\":false,\"error\":\"Firmware verification failed\"}");
        });

    // POST /api/web_asset_chunk - bounded raw chunks used by the setup tool
    // and Tools page. Short requests keep Classic AsyncTCP responsive while
    // LittleFS programs the larger dashboard files.
    _server.on("/api/web_asset_chunk", HTTP_POST,
        [](AsyncWebServerRequest* req) {},
        nullptr,
        [](AsyncWebServerRequest* req, uint8_t* data, size_t len, size_t index, size_t total) {
            if (_rejectWrongConfigEcu(req, index)) return;
            UploadLock lock;
            const String filename = req->arg("name");
            const int asset = _assetIndex(filename);
            size_t offset = 0;
            const bool validOffset = _readUploadOffset(req, offset);
            const bool fileFinal = req->arg("final") == "1";
            // Compute from the complete HTTP-body range so the decision stays
            // stable if AsyncTCP delivers one request in several callbacks.
            const bool replayed = asset >= 0 && (
                ((_assetUploadMask & (1u << asset)) &&
                 asset == _assetLastComplete && offset < _assetLastCompleteSize &&
                 total <= _assetLastCompleteSize - offset) ||
                (!(_assetUploadMask & (1u << asset)) &&
                 _assetChunkAsset == asset && offset < _assetChunkReceived &&
                 total <= _assetChunkReceived - offset));
            if (index == 0) {
                if (_assetUploadOwner && _assetUploadOwner != req) {
                    _sendCommandReject(req, 409, "Another web asset chunk is in progress");
                    return;
                }
                if (asset < 0 || !validOffset) {
                    _sendCommandReject(req, 400, "Invalid web asset name or offset");
                    return;
                }
                if (!_assetUploadInProgress && req->hasParam("resume")) {
                    sendJsonReply(req, 409, "{\"ok\":false,\"restart\":true}");
                    return;
                }
                if (!replayed && ((_assetUploadMask & (1u << asset)) ||
                    (_assetChunkAsset < 0 ? offset != 0
                                          : _assetChunkAsset != asset || offset != _assetChunkReceived))) {
                    _sendCommandReject(req, 409, "Unexpected web asset chunk or offset");
                    return;
                }
                if (!_assetUploadInProgress) {
                    if (!_isStandbyLike(EngineData::instance().mode) || _otaInProgress ||
                        _configUploadOwner || _outputsActiveForOta() || !_beginIdleMaintenanceWriteWindow()) {
                        _sendCommandReject(req, 409, "Engine must be idle and ECU storage available to update web assets");
                        return;
                    }
                    _assetUploadError = false;
                    _assetUploadMask = 0;
                    _assetChunkAsset = -1;
                    _assetChunkReceived = 0;
                    _assetLastComplete = -1;
                    _assetLastCompleteSize = 0;
                    _assetUploadInProgress = true;
                    ConfigApplyGate::release();
                    if (LittleFS.exists(WEB_ASSET_MARKER)) {
                        if (LittleFS.exists(WEB_ASSET_MARKER_BACKUP))
                            LittleFS.remove(WEB_ASSET_MARKER_BACKUP);
                        if (!LittleFS.rename(WEB_ASSET_MARKER, WEB_ASSET_MARKER_BACKUP))
                            _assetUploadError = true;
                    }
                    if (!_assetUploadError) _webAssetsComplete = false;
                }
                _assetUploadOwner = req;
                req->onDisconnect([req]() {
                    UploadLock lock;
                    if (_assetUploadOwner == req) _finishAssetUpload();
                });
                _assetUploadLastMs = millis();
                if (!_assetUploadError && !replayed) {
                    if (_assetChunkAsset < 0) _assetChunkAsset = (int8_t)asset;
#if defined(OT_PLATFORM_ESP32S3)
                    String writePath = _assetPath((uint16_t)asset, true);
#else
                    String writePath = _assetPath((uint16_t)asset, false);
#endif
                    if (offset == 0 && LittleFS.exists(writePath)) LittleFS.remove(writePath);
                    _assetTempFile = LittleFS.open(writePath, offset == 0 ? "w" : "a");
                    if (!_assetTempFile || (offset > 0 && _assetTempFile.size() != offset))
                        _assetUploadError = true;
                }
            }
            // Only the admitted request can write, abort, or release this
            // transaction. Rejected requests may have more body callbacks.
            if (_assetUploadOwner != req) return;
            _assetUploadLastMs = millis();
            if (!_assetUploadError && !replayed) {
                if (!_assetTempFile || _assetTempFile.write(data, len) != len)
                    _assetUploadError = true;
                else
                    _assetChunkReceived += len;
            }
            if (index + len < total) return;
            if (_assetTempFile) _assetTempFile.close();
            if (_assetUploadError) {
                _sendCommandReject(req, 400, "Web asset chunk rejected; upload the complete set again");
                _finishAssetUpload();
                return;
            }
            if (fileFinal && !replayed) {
                _assetUploadMask |= (1u << asset);
                _assetLastComplete = (int8_t)asset;
                _assetLastCompleteSize = _assetChunkReceived;
                _assetChunkAsset = -1;
                _assetChunkReceived = 0;
            }
            _assetUploadOwner = nullptr;
            _assetUploadLastMs = millis();
            if (_assetUploadMask != WEB_ASSET_ALL) {
                sendJsonReply(req, 202, replayed
                    ? "{\"ok\":true,\"continue\":true,\"replayed\":true}"
                    : "{\"ok\":true,\"continue\":true}");
                return;
            }
            if (replayed) {
                // Keep the completed generation state until the scheduled
                // reboot, just like firmware OTA, so a lost final response is
                // also safe to retry without recommitting renamed S3 files.
                sendJsonReply(req, 200, "{\"ok\":true,\"reboot\":true,\"replayed\":true}");
                return;
            }
            const bool ok = _commitWebAssetGeneration();
            sendJsonReply(req, ok ? 200 : 400,
                ok ? "{\"ok\":true,\"reboot\":true}"
                   : "{\"ok\":false,\"error\":\"Web asset verification failed\"}");
            if (ok) {
                _scheduleRestart("web asset update");
            } else {
                _finishAssetUpload();
            }
        });

    // GET /api/hardware — return the hardware section of ecu_config.json.
    // AsyncJsonResponse owns the document and serializes it in response-sized
    // chunks. A legal sequence can contain hundreds of side actions, so the
    // hardware document must not be constrained by the small general-purpose
    // web scratch buffers.
    _server.on("/api/hardware", HTTP_GET, [](AsyncWebServerRequest* req) {
#if defined(OT_PLATFORM_ESP32S3)
        JsonWorkspaceAllocator workspace(g_webTxBuf, sizeof(g_webTxBuf), _allowSnapshotAllocation);
        JsonDocument doc(&workspace);
        HardwareConfig::toJson(doc, true);
        _sendWorkspaceSnapshot(req, doc);
        return;
#else
        // Normal configurations fit the static buffers. Finish and destroy
        // ArduinoJson's temporary pool before AsyncTCP starts transmitting;
        // retaining that pool for the response lifetime fragments heap across
        // repeated Hardware-page visits. Very large legal sequences retain the
        // chunked fallback below.
        // Compact telemetry owns a separate JSON pool between polls. The
        // AsyncTCP task has already copied its response before this handler.
        _releaseLiveTelemetryWorkspace();
        size_t n = HardwareConfig::toJson(g_webTxBuf, sizeof(g_webTxBuf), true);
        if (n < sizeof(g_webTxBuf)) {
            _sendLargeReadJson(req, g_webTxBuf, n);
            return;
        }
        AsyncJsonResponse* resp = new (std::nothrow) StreamedJsonResponse();
        if (!resp) {
            _sendCommandReject(req, 503, "insufficient memory for hardware response");
            return;
        }
        JsonObject doc = resp->getRoot().as<JsonObject>();
        HardwareConfig::toJson(doc, true);
        resp->setLength();
        if (resp->overflowed() || !resp->_sourceValid()) {
            delete resp;
            _sendCommandReject(req, 503, "could not build complete hardware response");
            return;
        }
        _finalizeJsonResponse(resp);
        req->send(resp);
#endif
    });

    // Lightweight live view for the Hardware page. Discovery changes at
    // runtime, but returning the complete hardware/profile document every few
    // seconds wastes heap and can starve AsyncTCP while telemetry is active.
    _server.on("/api/i2c_discovery", HTTP_GET, [](AsyncWebServerRequest* req) {
        JsonDocument doc;
        I2CDeviceManager::requestScan();
        JsonObject discovery = doc.to<JsonObject>();
        discovery["bus_active"] = I2CDeviceManager::enabled();
        JsonArray devices = discovery["devices"].to<JsonArray>();
        for (uint8_t i = 0; i < I2CDeviceManager::deviceCount(); ++i) {
            const auto& device = I2CDeviceManager::device(i);
            JsonObject item = devices.add<JsonObject>();
            item["address"] = device.address;
            item["type"] = I2CDeviceManager::typeName(device.type);
            item["present"] = device.present;
            item["rechecking"] = device.present && device.lossActive;
            item["state"] = !device.present ? "FAULTED" :
                            device.lossActive ? "UNAVAILABLE_RECHECKING" : "AVAILABLE";
            item["last_seen_ms"] = device.lastSeenMs;
            item["errors"] = device.errors;
        }
        const auto* board = PcbProfileManager::active() ? PcbProfileManager::catalog() : nullptr;
        if (board) {
            JsonArray fitted = discovery["pcb_devices"].to<JsonArray>();
            for (uint8_t i = 0; i < board->deviceCount; ++i) {
                const auto& device = board->devices[i];
                const auto* bus = PcbProfileManager::findBus(device.busId);
                if (!bus) continue;
                JsonObject item = fitted.add<JsonObject>();
                item["id"] = device.id;
                item["type"] = device.driver;
                item["bus"] = bus->kind;
                item["address"] = device.address;
                item["cs_gpio"] = device.selectGpio;
                item["state"] = "Not checked";
                item["description"] = "Built into the PCB. Bus wiring is defined by the profile.";
                if (!strcmp(device.driver, "tla2528"))
                    item["description"] = "Built-in ADC for the analogue input connectors. Assign its channels on input cards; bus wiring and address are fixed.";
#if defined(OT_PLATFORM_ESP32S3)
                if (board->hasPowerStage && i == board->powerControlDevice)
                    item["description"] = "Built-in MOSFET driver control: output enables and chip selects. Managed automatically by the ECU.";
                else {
                    bool controlsPullups = false;
                    for (uint8_t port = 0; port < board->portCount; ++port)
                        for (uint8_t mode = 0; mode < board->ports[port].modeCount; ++mode)
                            controlsPullups |= board->ports[port].modes[mode].pullDeviceIndex == i;
                    if (controlsPullups)
                        item["description"] = "Built-in input pull-up and LED driver. Use each input's pull-up setting and the Status/Fault LED cards; chip wiring and address are fixed.";
                }
#endif
                if (!strcmp(bus->kind, "spi") && device.selectGpio >= 0) {
                    const auto& registry = HardwareConfig::channelRegistry;
                    for (uint8_t j = 0; j < registry.inputCount; ++j) {
                        const auto& input = registry.inputs[j];
                        if (!input.installed || !input.temperatureInterface ||
                            input.spiCs != device.selectGpio) continue;
                        item["state"] = EngineData::instance().registryInputHealthy[j] ?
                            "Input healthy" : "Input fault";
                    }
                }
                if (!strcmp(bus->kind, "i2c")) {
                    item["state"] = "Not responding";
                    for (uint8_t j = 0; j < I2CDeviceManager::deviceCount(); ++j) {
                        const auto& live = I2CDeviceManager::device(j);
                        if (live.address != device.address) continue;
                        item["state"] = !live.present ? "Not responding" :
                            live.lossActive ? "Rechecking" : "Connected";
                    }
                }
            }
#if defined(OT_PLATFORM_ESP32S3)
            if (board->hasPowerStage) {
                for (uint8_t chip = 0; chip < 2; ++chip) {
                    JsonObject power = fitted.add<JsonObject>();
                    power["id"] = chip == 0 ? "power_stage_1" : "power_stage_2";
                    power["kind"] = "power_stage";
                    power["type"] = board->powerUsesDrv8353s ? "DRV8353S" : "DRV8350S";
                    power["bus"] = "spi";
                    power["output_first"] = chip * 3 + 1;
                    power["output_last"] = chip * 3 + 3;
                    power["state"] = PcbPowerStage::driverState(chip);
                    power["description"] = "Built-in MOSFET driver. Configuration and faults are checked automatically once per second.";
                    power["detail"] = PcbPowerStage::ready() ? "" : PcbPowerStage::faultReason();
                }
            }
#endif
        }
        if (measureJson(doc) + 1 > sizeof(g_webTxBuf)) {
            _sendCommandReject(req, 500, "I2C discovery response too large");
            return;
        }
        size_t n = serializeJson(doc, g_webTxBuf, sizeof(g_webTxBuf));
        _sendOwnedJson(req, g_webTxBuf, n);
    });

    // Explicitly accepts eligible feedback loss and runs the normal
    // sequence with every unrelated interlock active and the reduced-power
    // fuel cap enforced in both STARTUP and RUNNING.
    _server.on("/api/start-limited", HTTP_POST, [](AsyncWebServerRequest* req) {
        if (_rejectWrongConfigEcu(req, 0)) return;
        _handleStartRequest(req, true);
    });

    // Read-only immutable PCB catalog, paged so even a maximum custom profile
    // stays inside the bounded web response buffer.
    _server.on("/api/pcb_profile", HTTP_GET, [](AsyncWebServerRequest* req) {
        int offset = req->hasParam("offset") ? req->getParam("offset")->value().toInt() : 0;
        int limit = req->hasParam("limit") ? req->getParam("limit")->value().toInt() : 12;
        offset = constrain(offset, 0, PcbProfileManager::MAX_PORTS);
        limit = constrain(limit, 1, 12);
        JsonDocument doc;
        PcbProfileManager::toJson(doc.to<JsonObject>(), true,
                                  static_cast<uint8_t>(offset), static_cast<uint8_t>(limit));
        // The immutable profile describes fitted topology; live discovery says
        // whether a soldered I2C device is actually responding right now.
        for (JsonObject port : doc["ports"].as<JsonArray>()) {
            for (JsonObject modeJson : port["modes"].as<JsonArray>()) {
                const char* portId = port["id"] | "";
                const char* modeId = modeJson["id"] | "";
                const auto* profilePort = PcbProfileManager::findPort(portId);
                const auto* mode = profilePort
                    ? PcbProfileManager::findMode(*profilePort, modeId) : nullptr;
                if (!mode) {
                    modeJson["available"] = mode != nullptr;
                    if (!mode) modeJson["status"] = "Profile entry is invalid";
                    continue;
                }
                const auto* device = PcbProfileManager::deviceForMode(*mode);
                if (!device) {
                    modeJson["available"] = true;
                    continue;
                }
                const char* adapter = PcbProfileManager::adapterName(mode->adapter);
                uint8_t driver = 255;
                if (!strcmp(adapter, "i2c_digital_input")) driver = ChannelRegistry::I2cDigital;
                else if (!strcmp(adapter, "i2c_adc_input") || !strcmp(adapter, "i2c_adc_digital_input")) driver = ChannelRegistry::I2cAnalog;
                else if (!strcmp(adapter, "i2c_load_cell")) driver = ChannelRegistry::I2cLoadCell;
                else if (!strcmp(adapter, "i2c_digital_output")) driver = ChannelRegistry::I2cRelay;
                if (device && driver != 255) {
                    const bool available =
                        I2CDeviceManager::assignmentAvailable(driver, device->address);
                    modeJson["available"] = available;
                    if (!available)
                        modeJson["status"] = "Fitted I2C device is not responding";
                } else {
                    // SPI and OneWire health is checked by their runtime
                    // drivers after assignment; unsupported adapters stay
                    // unavailable instead of silently becoming generic GPIO.
                    modeJson["available"] = driver == 255 &&
                        strncmp(adapter, "i2c_", 4) != 0;
                    if (strncmp(adapter, "i2c_", 4) == 0)
                        modeJson["status"] = "Requires newer firmware support";
                }
            }
        }
        if (measureJson(doc) + 1 > sizeof(g_webTxBuf)) {
            _sendCommandReject(req, 500, "PCB profile page is too large");
            return;
        }
        size_t n = serializeJson(doc, g_webTxBuf, sizeof(g_webTxBuf));
        // Profile pages are fetched back-to-back during Hardware-page load.
        // Give each page its own bounded response snapshot so one response
        // cannot hold the shared request buffer and hide the next catalog page.
        _sendOwnedJson(req, g_webTxBuf, n);
    });

    // POST /api/hardware — validate + replace the hardware section, schedule reboot
    // Engine must be in STANDBY (or FAULT). Changes take effect after reboot.
    _server.on("/api/hardware", HTTP_POST,
        [](AsyncWebServerRequest* req) {},
        nullptr,
        [](AsyncWebServerRequest* req, uint8_t* data, size_t len, size_t index, size_t total) {
            if (index == 0 && _rejectMaintenanceConflict(req)) return;
            if (!_appendWebRx(req, data, len, index, total)) return;
            if (index + len < total) return;   // wait for more chunks
            WebRxRelease release(req);
            if (g_webRxOverflow) {
                _sendCommandReject(req, 400, "request body too large");
                return;
            }

            // Only allow hardware changes in STANDBY (or FAULT — the repair path)
            if (!_isStandbyLike(EngineData::instance().mode)) {
                _sendCommandReject(req, 423, "Engine must be in STANDBY or FAULT to change hardware config");
                return;
            }
            // Hardware save schedules a reboot — same idle-outputs rule as
            // OTA/restore so a running standby tool isn't cut mid-action.
            if (_outputsActiveForOta()) {
                _sendCommandReject(req, 423, "Stop active actuator tools/cooldown before saving hardware config");
                return;
            }
            // A complete hardware map takes effect only after reboot. Keep the
            // transaction gate claimed until then so START cannot observe a
            // partly replaced map while the old peripherals are still live.
            if (!ConfigApplyGate::tryBeginWebWrite()) {
                _sendCommandReject(req, 409, "START transition or another configuration update is in progress");
                return;
            }
            if (!_isStandbyLike(EngineData::instance().mode)) {
                ConfigApplyGate::release();
                _sendCommandReject(req, 409, "engine left STANDBY before hardware update");
                return;
            }
            // Hardware JSON is compact on the wire but expands into a large
            // ArduinoJson tree. Retire the disposable telemetry document first
            // so Classic has one contiguous allocation for validation/apply.
            _releaseLiveTelemetryWorkspace();
#if defined(CONFIG_IDF_TARGET_ESP32S3)
            // Keep the current section for an in-place rollback when it fits. A
            // larger one uses the same guarded reboot as Classic: its size must
            // never stop the user from replacing it.
            const size_t previousLen = HardwareConfig::toJson(g_webTxBuf, sizeof(g_webTxBuf));
            const bool rollbackReady = previousLen > 0 && previousLen < sizeof(g_webTxBuf);
#endif
            // Hardware inventory is physical truth. Permit an unchanged saved
            // assignment to remain when its device is temporarily missing, but
            // do not accept a new/changed device or channel unless that exact
            // chip type is responding on the live bus now.
            {
                JsonDocument proposed;
                JsonDocument registryFilter;
                registryFilter["channel_registry"]["inputs"] = true;
                registryFilter["channel_registry"]["outputs"] = true;
                if (deserializeJson(proposed, g_webRxBuf, g_webRxLen,
                                    DeserializationOption::Filter(registryFilter)) ==
                        DeserializationError::Ok) {
                    bool unavailableAssignment = false;
                    const char* unavailableId = nullptr;
                    for (const char* listName : {"inputs", "outputs"}) {
                        JsonArrayConst proposedList =
                            proposed["channel_registry"][listName].as<JsonArrayConst>();
                        const bool outputs = !strcmp(listName, "outputs");
                        const auto& live = HardwareConfig::channelRegistry;
                        const uint8_t liveCount = outputs ? live.outputCount : live.inputCount;
                        for (JsonObjectConst row : proposedList) {
                            // Registry presence means installed; its parser does not honor an installed:false bypass.
                            uint8_t driver = row["driver"] | 255;
                            uint8_t address = row["i2c_address"] | 0;
                            uint8_t channel = row["device_channel"] | 255;
                            const char* physicalPort = row["physical_port"] | "";
                            const char* physicalMode = row["physical_mode"] | "";
                            if (PcbProfileManager::active()) {
                                const auto* port = PcbProfileManager::findPort(physicalPort);
                                const auto* mode = port
                                    ? PcbProfileManager::findMode(*port, physicalMode) : nullptr;
                                const auto* device = mode
                                    ? PcbProfileManager::deviceForMode(*mode) : nullptr;
                                if (!mode || !device) continue;
                                const char* adapter = PcbProfileManager::adapterName(mode->adapter);
                                if (!strcmp(adapter, "i2c_digital_input")) driver = ChannelRegistry::I2cDigital;
                                else if (!strcmp(adapter, "i2c_adc_input") || !strcmp(adapter, "i2c_adc_digital_input")) driver = ChannelRegistry::I2cAnalog;
                                else if (!strcmp(adapter, "i2c_load_cell")) driver = ChannelRegistry::I2cLoadCell;
                                else if (!strcmp(adapter, "i2c_digital_output")) driver = ChannelRegistry::I2cRelay;
                                else continue;
                                address = device->address;
                                channel = mode->channel;
                            }
                            if (driver < (uint8_t)ChannelRegistry::I2cDigital ||
                                driver > (uint8_t)ChannelRegistry::I2cRelay) continue;
                            const char* id = row["id"] | "";
                            bool unchanged = false;
                            for (uint8_t i = 0; i < liveCount; ++i) {
                                const auto& old = outputs ? live.outputs[i] : live.inputs[i];
                                if (strcmp(old.id, id) != 0) continue;
                                const bool sameProfilePort = PcbProfileManager::active() &&
                                    !strcmp(old.physicalPortId, physicalPort) &&
                                    !strcmp(old.physicalModeId, physicalMode);
                                const bool sameGenericDevice = !PcbProfileManager::active() &&
                                    (uint8_t)old.driver == driver &&
                                    old.i2cAddress == address &&
                                    old.deviceChannel == channel;
                                if (sameProfilePort || sameGenericDevice) {
                                    unchanged = true;
                                    break;
                                }
                            }
                            // Optional PCB indicators may be configured while their
                            // expander is offline; availability remains visible. This
                            // exception never permits an unavailable engine actuator.
                            const char* purpose=row["purpose"] | "";
                            const bool optionalIndicator=PcbProfileManager::active() &&
                                !strcmp(listName,"outputs") && driver==ChannelRegistry::I2cRelay &&
                                (!strcmp(purpose,"status_led") || !strcmp(purpose,"fault_led"));
                            if (!unchanged && !optionalIndicator &&
                                !I2CDeviceManager::assignmentAvailable(driver, address)) {
                                unavailableAssignment = true;
                                unavailableId = id;
                                break;
                            }
                        }
                        if (unavailableAssignment) break;
                    }
                    if (unavailableAssignment) {
                        ConfigApplyGate::release();
                        JsonDocument errorDoc;
                        errorDoc["ok"] = false;
                        errorDoc["error"] = "I2C device is not connected";
                        errorDoc["detail"] =
                            "New I2C assignments can only use a device detected on the live bus.";
                        errorDoc["channel"] = unavailableId ? unavailableId : "";
                        size_t errorLen =
                            serializeJson(errorDoc, g_webTxBuf, sizeof(g_webTxBuf));
                        _sendOwnedJson(req, g_webTxBuf, errorLen, 409);
                        return;
                    }
                }
            }
            // Snapshot threshold-based safety enable flags before applying,
            // so we can auto-fill a default threshold for any newly-enabled one.
            bool prevSafOilT = HardwareConfig::safetyOilTempHigh;
            bool prevSafFP   = HardwareConfig::safetyFuelPressLow;
            bool prevSafBatt = HardwareConfig::safetyBattLow;
            bool prevSafSurge= HardwareConfig::safetySurge;
            bool prevSafHot  = HardwareConfig::safetyHotStart;
#if !defined(CONFIG_IDF_TARGET_ESP32S3)
            // Lend Classic's idle 12 KiB transmit workspace to ArduinoJson.
            // Every successful hardware save reboots, and a rejected save can
            // reload the still-committed engine file on the same guarded reboot.
            if (g_webTxStorage) {
                heap_caps_free(g_webTxStorage);
                g_webTxStorage = nullptr;
            }
#endif
            bool ok = HardwareConfig::fromJson(
                g_webRxBuf, g_webRxLen, &HardwareConfig::channelRegistry);
            if (!ok) {
                char rejection[160];
                strlcpy(rejection, HardwareConfig::lastValidationError(), sizeof(rejection));
#if defined(CONFIG_IDF_TARGET_ESP32S3)
                const bool restored = rollbackReady && HardwareConfig::fromJson(
                    g_webTxBuf, previousLen, &HardwareConfig::channelRegistry);
#else
                const bool restored = false;
#endif
                ConfigApplyGate::release();
                if (!restored) {
                    _scheduleRestart("hardware validation rollback");
                }
                snprintf(g_webRxBuf, sizeof(g_webRxBuf),
                    "{\"ok\":false,\"error\":\"Hardware setup was rejected\",\"detail\":\"%s\",\"rebooting\":%s}",
                    rejection, restored ? "false" : "true");
                sendJsonReply(req, 400, g_webRxBuf);
                return;
            }
            // fromJson has copied all retained hardware strings and released
            // its zero-copy parse tree. Lend the now-unused RX workspace while
            // serializing Settings, just as bounded settings PATCH already does.
            // Ownership remains claimed until the existing guarded reboot.
#if defined(OT_PLATFORM_ESP32)
            ClassicRxWorkspaceLoan hardwareSaveRxLoan;
#endif
            Config::sanitizeForHardware();
            // Auto-fill a sane threshold for any safety just enabled (and still
            // active after sanitize) whose threshold is 0, so it isn't silently off.
            Config::autoFillNewlyEnabledSafety(prevSafOilT, prevSafFP,
                                               prevSafBatt, prevSafSurge, prevSafHot);
            if (!HardwareConfig::saveUnified()) {
#if defined(CONFIG_IDF_TARGET_ESP32S3)
                if (rollbackReady) {
                    HardwareConfig::fromJson(
                        g_webTxBuf, previousLen, &HardwareConfig::channelRegistry);
                    Config::load();
                } else {
                    _scheduleRestart("hardware save rollback");
                }
#else
                _scheduleRestart("hardware save rollback");
#endif
                ConfigApplyGate::release();
                _sendCommandReject(req, 500, "Failed to atomically save hardware and settings");
                return;
            }
            // HardwareConfig is now the new, persisted map, but physical
            // actuator objects still belong to the old map until reboot.
            // Align only the semantic pitch state with the newly configured
            // parked position. Otherwise adding/removing pitch can leave an
            // old non-parked value blocking the very reboot required to
            // initialize its new driver, while maintenance commands are
            // intentionally locked by the pending transaction.
            float parkedPitch = HardwareConfig::hasPropPitch ? 1.0f : 0.0f;
            for (uint8_t i = 0; i < HardwareConfig::channelRegistry.outputCount; ++i) {
                const auto& output = HardwareConfig::channelRegistry.outputs[i];
                if (output.installed && (!strcmp(output.purpose, "prop_pitch") ||
                                         !strcmp(output.role, "prop_pitch"))) {
                    parkedPitch = constrain(output.safeDemand, 0.0f, 1.0f);
                    break;
                }
            }
            EngineData::instance().propPitchDemand = parkedPitch;
            Serial.printf("[WebServer] POST /api/hardware: saved (%u bytes) - reboot in 1s\n",
                          (unsigned)g_webRxLen);
            sendJsonReply(req, 200, "{\"ok\":true,\"reboot\":true}");
            _scheduleRestart("hardware config save");
        });

    // PATCH /api/hardware — bounded page-owned hardware updates. A hardware
    // patch may include a Settings patch in the same durable transaction.
    _server.on("/api/hardware", HTTP_PATCH,
        [](AsyncWebServerRequest* req) {},
        nullptr,
        [](AsyncWebServerRequest* req, uint8_t* data, size_t len, size_t index, size_t total) {
            if (_rejectWrongConfigEcu(req, index)) return;
            const bool staged = total >= sizeof(WebRxBuffer);
            UploadLock uploadLock(staged);
            if (index == 0 && _rejectMaintenanceConflict(req)) return;
            // Hardware config changes take effect immediately on the live control loop
            // (HardwareConfig static fields are read every tick).  Reject unless
            // STANDBY (or FAULT — the control loop is equally idle there).
            // Gate on index == 0 so a multi-chunk body cannot req->send(409) once per
            // chunk (double send corrupts ESPAsyncWebServer response state).
            if (index == 0 && !_isStandbyLike(EngineData::instance().mode)) {
                _sendCommandReject(req, 409, "engine not in STANDBY or FAULT");
                return;
            }
            if (staged) {
                if (index == 0) {
                    if (!ConfigApplyGate::tryBeginWebWrite()) {
                        _sendCommandReject(req, 409, "START transition or another configuration update is in progress");
                        return;
                    }
                    if (!_isStandbyLike(EngineData::instance().mode) || _hwRebootPending ||
                        !_beginMaintenanceWriteWindow()) {
                        ConfigApplyGate::release();
                        _sendCommandReject(req, 409, "engine must be idle and ECU storage available to save this configuration");
                        return;
                    }
                    _openConfigUpload(req, total, true);
                }
                if (!_appendConfigUpload(req, data, len, index, total)) return;
            } else {
                if (!_appendWebRx(req, data, len, index, total)) return;
                if (index + len < total) return;
            }
            struct StagedUploadRelease {
                bool staged;
                ~StagedUploadRelease() { if (staged) _finishConfigUpload(); }
            } uploadRelease{staged};
            WebRxRelease release(req);
            if (!staged && g_webRxOverflow) {
                _sendCommandReject(req, 400, "request body too large");
                return;
            }
            // Re-check on completion: the engine may have left STANDBY between chunks.
            if (!_isStandbyLike(EngineData::instance().mode)) {
                _sendCommandReject(req, 409, "engine not in STANDBY or FAULT");
                return;
            }
#if defined(OT_PLATFORM_ESP32)
            // Large requests never need the receive buffer. Claim it before
            // lending it so no simultaneous response can still refer to it.
            _releaseLiveTelemetryWorkspace();
            std::optional<ClassicRxWorkspaceLoan> rxWorkspaceLoan;
            if (staged) {
                if (!_claimWebRx(req, 0)) return;
                rxWorkspaceLoan.emplace();
            }
#endif
            JsonDocument patch;
            DeserializationError patchError = DeserializationError::InvalidInput;
            if (staged) {
                File body = LittleFS.open(CONFIG_UPLOAD_PATH, "r");
                if (body) patchError = deserializeJson(patch, body);
            } else {
                patchError = deserializeJson(patch, g_webRxBuf, g_webRxLen);
            }
            if (patchError != DeserializationError::Ok) {
                const bool outOfMemory = patchError == DeserializationError::NoMemory;
                sendJsonReply(req, outOfMemory ? 503 : 400, outOfMemory
                    ? "{\"error\":\"not enough memory to read the hardware patch; previous configuration retained\"}"
                    : "{\"error\":\"hardware patch could not be read as JSON\"}");
                return;
            }
#if defined(OT_PLATFORM_ESP32)
            // The ordinary path owns its parsed strings and no longer needs RX.
            if (!staged) rxWorkspaceLoan.emplace();
#endif
            bool patchAllowed = true;
            bool systemPatch = false;
            bool controllerPatch = false;
            bool sequencePatch = false;
            bool profileRenamePatch = false;
            const String source = req->hasParam("source") ? req->getParam("source")->value() : "";
            const JsonVariantConst settingsPatch = patch.as<JsonObjectConst>()["_settings_patch"];
            const bool combined = !settingsPatch.isUnbound();
            const bool hardwarePagePatch = req->hasParam("source") &&
                req->getParam("source")->value() == "hardware";
            if (combined && ((source != "system" && source != "controllers" &&
                              source != "sequence" && source != "calibration") ||
                             !settingsPatch.is<JsonObjectConst>() ||
                             settingsPatch.size() == 0 ||
                             !settingsPatch["profile_id"].isUnbound())) {
                _sendCommandReject(req, 400, "invalid combined configuration patch");
                return;
            }
            for (JsonPair top : patch.as<JsonObject>()) {
                const char* topKey = top.key().c_str();
                if (combined && strcmp(topKey, "_settings_patch") == 0) continue;
                if (hardwarePagePatch) {
                    // The Hardware page may patch any validated hardware field,
                    // but never browser-only capability/discovery metadata.
                    patchAllowed = strcmp(topKey, "_platform") != 0 &&
                                   strcmp(topKey, "_capabilities") != 0 &&
                                   strcmp(topKey, "_i2c_discovery") != 0;
                    if (!patchAllowed) break;
                    continue;
                }
                const bool stringSystemField = strcmp(topKey, "profile_id") == 0 ||
                                               strcmp(topKey, "profile_desc") == 0 ||
                                               strcmp(topKey, "wifi_password") == 0;
                if (stringSystemField) {
                    patchAllowed = top.value().is<const char*>();
                    systemPatch = patchAllowed;
                    if (patchAllowed && strcmp(topKey, "profile_id") == 0)
                        profileRenamePatch = true;
                } else if (strcmp(topKey, "wifi_tx_power_dbm") == 0) {
                    patchAllowed = top.value().is<int>() || top.value().is<float>();
                    systemPatch = patchAllowed;
                } else if (strcmp(topKey, "mavlink") == 0 &&
                           top.value().is<JsonObject>()) {
                    systemPatch = true;
                    for (JsonPair field : top.value().as<JsonObject>()) {
                        const char* key = field.key().c_str();
                        if (strcmp(key, "enabled") != 0 && strcmp(key, "baud") != 0 &&
                            strcmp(key, "interval_ms") != 0 && strcmp(key,"system_id") != 0 &&
                            strcmp(key,"component_id") != 0 && strcmp(key,"allow_commands") != 0 &&
                            strcmp(key,"controller_system") != 0 && strcmp(key,"controller_component") != 0 &&
                            strcmp(key,"input_timeout_ms") != 0) {
                            patchAllowed = false;
                            break;
                        }
                    }
                } else if ((strcmp(topKey, "controllers") == 0 || strcmp(topKey, "safety") == 0) &&
                           top.value().is<JsonObject>()) {
                    controllerPatch = true;
                } else if ((strcmp(topKey, "oil_loops") == 0 || strcmp(topKey, "variables") == 0) && top.value().is<JsonArray>()) {
                    controllerPatch = true;
                } else if ((strcmp(topKey, "startup_seq") == 0 || strcmp(topKey, "shutdown_seq") == 0 ||
                            strcmp(topKey, "ab_seq") == 0 || strcmp(topKey, "ab_shut_seq") == 0 ||
                            strcmp(topKey, "startup_delay_ms") == 0 || strcmp(topKey, "shutdown_delay_ms") == 0 ||
                            strcmp(topKey, "ab_delay_ms") == 0 || strcmp(topKey, "ab_shut_delay_ms") == 0 ||
                            strcmp(topKey, "startup_ignition_target") == 0 || strcmp(topKey, "shutdown_ignition_target") == 0 ||
                            strcmp(topKey, "ab_ignition_target") == 0 || strcmp(topKey, "ab_shut_ignition_target") == 0 ||
                            strcmp(topKey, "startup_device_target") == 0 || strcmp(topKey, "shutdown_device_target") == 0 ||
                            strcmp(topKey, "ab_device_target") == 0 || strcmp(topKey, "ab_shut_device_target") == 0 ||
                            strcmp(topKey, "startup_wait_inputs") == 0 || strcmp(topKey, "shutdown_wait_inputs") == 0 ||
                            strcmp(topKey, "ab_wait_inputs") == 0 || strcmp(topKey, "ab_shut_wait_inputs") == 0 ||
                            strcmp(topKey, "startup_enter_actions") == 0 || strcmp(topKey, "startup_exit_actions") == 0 ||
                            strcmp(topKey, "shutdown_enter_actions") == 0 || strcmp(topKey, "shutdown_exit_actions") == 0 ||
                            strcmp(topKey, "ab_enter_actions") == 0 || strcmp(topKey, "ab_exit_actions") == 0 ||
                            strcmp(topKey, "ab_shut_enter_actions") == 0 || strcmp(topKey, "ab_shut_exit_actions") == 0) &&
                           top.value().is<JsonArray>()) {
                    sequencePatch = true;
                } else if ((strcmp(topKey, "custom_blocks") == 0 || strcmp(topKey, "ab_trigger") == 0) &&
                           top.value().is<JsonObject>()) {
                    sequencePatch = true;
                } else if (strcmp(topKey, "sensors") == 0 && top.value().is<JsonObject>()) {
                    for (JsonPair sensor : top.value().as<JsonObject>()) {
                        const char* sensorKey = sensor.key().c_str();
                        if (!sensor.value().is<JsonObject>()) { patchAllowed = false; break; }
                        for (JsonPair field : sensor.value().as<JsonObject>()) {
                            const char* fieldKey = field.key().c_str();
                            bool allowed = (strcmp(sensorKey, "oil_temp") == 0 &&
                                            (strcmp(fieldKey, "ntc_beta") == 0 ||
                                             strcmp(fieldKey, "ntc_r0") == 0 ||
                                             strcmp(fieldKey, "ntc_r_fixed") == 0 ||
                                             strcmp(fieldKey, "use_raw_poly") == 0 ||
                                             strcmp(fieldKey, "poly_a") == 0 || strcmp(fieldKey, "poly_b") == 0 ||
                                             strcmp(fieldKey, "poly_c") == 0 || strcmp(fieldKey, "poly_d") == 0 ||
                                             strcmp(fieldKey, "poly_x_min") == 0 || strcmp(fieldKey, "poly_x_max") == 0))
                                        || (strcmp(sensorKey, "batt_voltage") == 0 &&
                                            strcmp(fieldKey, "divider") == 0)
                                        || (strcmp(sensorKey, "torque") == 0 &&
                                            (strcmp(fieldKey, "scale") == 0 ||
                                             strcmp(fieldKey, "offset") == 0));
                            if (!allowed) { patchAllowed = false; break; }
                        }
                        if (!patchAllowed) break;
                    }
                } else if (strcmp(topKey, "actuators") == 0 && top.value().is<JsonObject>()) {
                    for (JsonPair actuator : top.value().as<JsonObject>()) {
                        const char* actuatorKey = actuator.key().c_str();
                        bool validActuator = strcmp(actuatorKey, "oil_pump") == 0 ||
                                             strcmp(actuatorKey, "glow_plug") == 0 ||
                                             strcmp(actuatorKey, "igniter") == 0 ||
                                             strcmp(actuatorKey, "igniter2") == 0;
                        if (!validActuator || !actuator.value().is<JsonObject>()) {
                            patchAllowed = false;
                            break;
                        }
                        for (JsonPair field : actuator.value().as<JsonObject>()) {
                            const char* fieldKey = field.key().c_str();
                            if (strcmp(fieldKey, "current_zero_v") != 0 &&
                                strcmp(fieldKey, "current_mv_a") != 0) {
                                patchAllowed = false;
                                break;
                            }
                        }
                        if (!patchAllowed) break;
                    }
                } else if (strcmp(topKey, "ab_flame") == 0 && top.value().is<JsonObject>()) {
                    for (JsonPair field : top.value().as<JsonObject>()) {
                        if (strcmp(field.key().c_str(), "threshold") != 0) {
                            patchAllowed = false;
                            break;
                        }
                    }
                } else if (strcmp(topKey, "channel_registry_calibration") == 0 && top.value().is<JsonObject>()) {
                    // Calibration updates never replace a registry or change its wiring.
                    const auto calibration = top.value().as<JsonObjectConst>();
                    const bool servo = strcmp(calibration["direction"] | "", "servo") == 0;
                    const bool output = servo || strcmp(calibration["direction"] | "", "output") == 0;
                    bool hasId = false;
                    for (JsonPair field : top.value().as<JsonObject>()) {
                        const char* key = field.key().c_str();
                        if (strcmp(key, "id") == 0) hasId = true;
                        else if (strcmp(key, "_capture") == 0) {
                            const auto capture = field.value().as<JsonObjectConst>();
                            if (strcmp(capture["ecu_id"] | "", s_setupEcuId) != 0 ||
                                !capture["boot_count"].is<uint32_t>() ||
                                capture["boot_count"].as<uint32_t>() != EngineData::instance().bootCount) {
                                _sendCommandReject(req, 409, "The ECU changed or restarted. Reload Calibration and capture again.");
                                return;
                            }
                        }
                        else if (strcmp(key, "direction") == 0) patchAllowed = output;
                        else if (servo) {
                            const int pulse = field.value().as<int>();
                            patchAllowed = ((!strcmp(key, "min") || !strcmp(key, "max")) &&
                                            field.value().is<int>() && pulse >= 500 && pulse <= 2500) ||
                                           (!strcmp(key, "invert") && field.value().is<bool>());
                        }
                        else if (output) {
                            const float value = field.value().as<float>();
                            patchAllowed = field.value().is<float>() &&
                                ((strcmp(key, "current_zero_v") == 0 && value >= 0.0f && value <= 3.3f) ||
                                 (strcmp(key, "current_mv_a") == 0 && value >= 0.001f && value <= 10000.0f));
                        }
                        else if (strcmp(key, "invert") == 0 || strcmp(key, "ntc_use_point_table") == 0) {
                            if (!field.value().is<bool>()) patchAllowed = false;
                        }
                        else if (strcmp(key, "hx711_zero") == 0) {
                            const int32_t zero = field.value().as<int32_t>();
                            patchAllowed = field.value().is<int32_t>() && zero >= -8388608L && zero <= 8388607L;
                        }
                        else if (strcmp(key, "hx711_scale") == 0) {
                            patchAllowed = field.value().is<float>() &&
                                ChannelRegistry::hx711ScaleValid(field.value().as<float>());
                        }
                        else if (strcmp(key, "analog_zero_mv") != 0 &&
                                 strcmp(key, "min") != 0 &&
                                 strcmp(key, "max") != 0 &&
                                 strcmp(key, "analog_mv_per_unit") != 0 &&
                                 strcmp(key, "analog_divider") != 0 &&
                                 strcmp(key, "calibration_points") != 0 &&
                                 strcmp(key, "pulses_per_unit") != 0 &&
                                 strcmp(key, "ntc_beta") != 0 &&
                                 strcmp(key, "ntc_r0") != 0 &&
                                 strcmp(key, "ntc_r_fixed") != 0 &&
                                 strcmp(key, "temp_resolution") != 0 &&
                                 strcmp(key, "loadcell_zero") != 0 &&
                                 strcmp(key, "loadcell_n_per_count") != 0 &&
                                 strcmp(key, "phase_zero_deg") != 0 &&
                                 strcmp(key, "phase_deg_per_nm") != 0 &&
                                 strcmp(key, "lever_arm_m") != 0 &&
                                  strcmp(key, "digital_threshold_raw") != 0 &&
                                  strcmp(key, "filter_alpha") != 0) {
                            patchAllowed = false;
                        }
                        if (!patchAllowed) break;
                    }
                    if (!hasId) patchAllowed = false;
                } else {
                    patchAllowed = false;
                }
                if (!patchAllowed) break;
            }
            if (!patchAllowed || patch.as<JsonObject>().size() <= (combined ? 1U : 0U)) {
                _sendCommandReject(req, 400, "hardware PATCH contains unsupported fields; use Hardware Save for topology changes");
                return;
            }
            const auto* pcb = PcbProfileManager::active() ? PcbProfileManager::catalog() : nullptr;
            if (!hardwarePagePatch && pcb && pcb->hasSupplyVoltage) {
                const JsonVariantConst legacyDivider = patch["sensors"]["batt_voltage"]["divider"];
                const JsonObjectConst calibration = patch["channel_registry_calibration"].as<JsonObjectConst>();
                const bool supplyCalibration = !strcmp(calibration["id"] | "", "battery_voltage") &&
                    !calibration["analog_divider"].isUnbound();
                if (supplyCalibration || !legacyDivider.isUnbound()) {
                    // The pinned supply input uses the calibrated ADC millivolts.
                    // A cached page can derive a materially different ratio from raw counts.
                    const auto capture = calibration["_capture"].as<JsonObjectConst>();
                    const float reference = capture["reference_v"] | 0.0f;
                    const int capturedMv = capture["adc_mv"] | 0;
                    const auto& ed = EngineData::instance();
                    const int liveMv = ed.battVoltageAdcMv;
                    const float divider = calibration["analog_divider"] | 0.0f;
                    const float expected = capturedMv >= 10 ? roundf(reference * 100000.0f / capturedMv) / 100.0f : 0.0f;
                    if (!supplyCalibration || !ed.battHealthy || liveMv < 10 ||
                        capturedMv < 10 || capturedMv > 4095 ||
                        fabsf(float(capturedMv - liveMv)) > fmaxf(5.0f, liveMv * 0.04f) ||
                        !(expected >= 1.0f && expected <= 100.0f) ||
                        !(fabsf(divider - expected) < 0.005f) ||
                        (!legacyDivider.isUnbound() && !(fabsf((legacyDivider | 0.0f) - expected) < 0.005f))) {
                        _sendCommandReject(req, 409, "Supply voltage capture is missing or out of date. Reload Calibration and capture the measured voltage again.");
                        return;
                    }
                }
            }
            HardwarePatchApplyLease applyLease;
            if (!applyLease.claim(staged)) {
                _sendCommandReject(req, 409, "START transition or another configuration update is in progress");
                return;
            }
            if (!_isStandbyLike(EngineData::instance().mode) || _hwRebootPending) {
                _sendCommandReject(req, 409, "ECU is restarting or left STANDBY before configuration update");
                return;
            }
            if (EngineData::instance().servoCalibrationOutput != 255) {
                _sendCommandReject(req, 409, "End ESC calibration before saving.");
                return;
            }
            // Merge directly in the ArduinoJson tree. A legal hardware section
            // may exceed the small general-purpose web scratch buffers.
            JsonDocument current;
            HardwareConfig::toJson(current);
            auto completeRegistrySnapshot = [&current]() {
                JsonObjectConst registry = current["channel_registry"].as<JsonObjectConst>();
                return !current.overflowed() && !registry.isNull() &&
                    registry["inputs"].as<JsonArrayConst>().size() == HardwareConfig::channelRegistry.inputCount &&
                    registry["outputs"].as<JsonArrayConst>().size() == HardwareConfig::channelRegistry.outputCount &&
                    registry["bindings"].as<JsonArrayConst>().size() == HardwareConfig::channelRegistry.bindingCount;
            };
            // A failed ArduinoJson allocation can leave a valid-looking prefix.
            // Calibration/system/controller/sequence PATCHes do not own channel
            // topology, so a complete registry snapshot is a transaction
            // invariant. Reject before validateJson() can use the live registry
            // as its bounded Classic validation workspace.
            const bool registrySnapshotComplete = completeRegistrySnapshot();
            if (!hardwarePagePatch && !registrySnapshotComplete) {
                _sendCommandReject(req, 503, "Not enough memory to build a complete hardware update; no changes were saved");
                return;
            }
            const bool displayOnly = registrySnapshotComplete && hardwarePagePatch &&
                _isHardwareDisplayPatch(patch.as<JsonObjectConst>(), current.as<JsonObjectConst>());
            // The serial service reads the packet interval each tick. Unlike
            // enable, baud or sender IDs, it does not depend on begin().
            const auto mavlinkPatch = patch["mavlink"].as<JsonObjectConst>();
            const bool hasDescription = patch["profile_desc"].is<const char*>();
            const bool hasPacketInterval = mavlinkPatch.size() == 1 && mavlinkPatch["interval_ms"].is<int>();
            const bool liveSystemPatch = systemPatch && !combined && !controllerPatch && !sequencePatch &&
                patch.size() == size_t(hasDescription) + size_t(hasPacketInterval);
            // Afterburner trigger changes can remap physical inputs. A combined
            // settings transaction also still uses its existing boot-time apply.
            const bool rebuildSequence = sequencePatch && !combined && !systemPatch &&
                !controllerPatch && patch["ab_trigger"].isUnbound() &&
                EngineData::instance().mode == SysMode::STANDBY && !_outputsActiveForOta();
            const bool prevSafOilT = HardwareConfig::safetyOilTempHigh;
            const bool prevSafFP = HardwareConfig::safetyFuelPressLow;
            const bool prevSafBatt = HardwareConfig::safetyBattLow;
            const bool prevSafSurge = HardwareConfig::safetySurge;
            const bool prevSafHot = HardwareConfig::safetyHotStart;
            char previousHardwareProfile[sizeof(HardwareConfig::profileId)];
            strlcpy(previousHardwareProfile, HardwareConfig::profileId,
                    sizeof(previousHardwareProfile));
            const bool servoCalibration = !strcmp(patch["channel_registry_calibration"]["direction"] | "", "servo");
            if (patch["channel_registry_calibration"].is<JsonObject>()) {
                JsonObjectConst cal = patch["channel_registry_calibration"].as<JsonObjectConst>();
                const char* id = cal["id"] | "";
                bool applied = false;
                const bool output = servoCalibration || !strcmp(cal["direction"] | "", "output");
                const bool hx711 = !cal["hx711_zero"].isUnbound() || !cal["hx711_scale"].isUnbound();
                JsonArray channels = current["channel_registry"][output ? "outputs" : "inputs"].as<JsonArray>();
                for (JsonObject ch : channels) {
                    if (strcmp(ch["id"] | "", id) != 0) continue;
                    if (output && !(ch["installed"] | true)) break;
                    if (servoCalibration && ((ch["driver"] | -1) != ChannelRegistry::Servo ||
                        (ch["pin"] | -1) < 0 || (ch["mirror_of"] | "")[0])) break;
                    if (output && !servoCalibration && (!(ch["has_current"] | false) || (ch["current_pin"] | -1) < 0)) break;
                    if (hx711 && (!(ch["installed"] | true) || (ch["torque_interface"] | 0) != 1)) break;
                    for (JsonPairConst field : cal) {
                        if (strcmp(field.key().c_str(), "id") != 0 &&
                            strcmp(field.key().c_str(), "direction") != 0 &&
                            strcmp(field.key().c_str(), "_capture") != 0)
                            ch[field.key()] = field.value();
                    }
                    applied = true;
                    break;
                }
                if (!applied) {
                    _sendCommandReject(req, 400, "the input or output to calibrate was not found");
                    return;
                }
                patch.remove("channel_registry_calibration");
            }
            // Sequence sends the complete definition map, including empty
            // when the last block was deleted. Replace the map atomically.
            if (patch["custom_blocks"].is<JsonObjectConst>()) {
                current.remove("custom_blocks");
                current["custom_blocks"].set(patch["custom_blocks"].as<JsonObjectConst>());
                patch.remove("custom_blocks");
            }
            _mergeJsonObject(current.as<JsonObject>(), patch.as<JsonObjectConst>(),
                             combined ? "_settings_patch" : nullptr);
            if (current.overflowed() || (!hardwarePagePatch && !completeRegistrySnapshot())) {
                _sendCommandReject(req, 503, "Not enough memory to build a complete hardware update; no changes were saved");
                return;
            }
            reconcileRegistryDigitalInputs(current);
            if (current.overflowed()) {
                _sendCommandReject(req, 503, "Not enough memory to build a complete hardware update; no changes were saved");
                return;
            }
            if (!combined) {
                patch.clear();
                patch.shrinkToFit();
            }
            // Validate away from the live registry when heap permits. Keep
            // the bounded workspace path on memory-constrained ECUs.
            std::unique_ptr<ChannelRegistry> candidate(new (std::nothrow) ChannelRegistry());
            const bool borrowsLiveRegistry = !candidate;
            if (borrowsLiveRegistry) applyLease.handoff();
            auto* registry = candidate ? candidate.get() : &HardwareConfig::channelRegistry;
            const bool valid = HardwareConfig::validateJson(current, registry);
            candidate.reset();
            if (!valid) {
                char rejection[160];
                strlcpy(rejection, HardwareConfig::lastValidationError(), sizeof(rejection));
                current.clear();
                current.shrinkToFit();
                patch.clear();
                patch.shrinkToFit();
                // Only the fallback overwrites the active registry. Reload it
                // from the committed file with START locked through recovery.
                if (borrowsLiveRegistry) _scheduleRestart("hardware validation rollback");
                // ClassicRxWorkspaceLoan may have returned the large receive
                // workspace to the heap, so it is invalid here. The bounded
                // transmit workspace remains owned for this small reply.
                snprintf(g_webTxBuf, sizeof(g_webTxBuf),
                    "{\"ok\":false,\"error\":\"hardware patch rejected\",\"detail\":\"%s\",\"rebooting\":%s}",
                    rejection, borrowsLiveRegistry ? "true" : "false");
                sendJsonReply(req, 400, g_webTxBuf);
                return;
            }
            applyLease.handoff();
            HardwareConfig::applyValidatedJsonRuntimeOnly(current);
            // fromJson has copied the merged values into HardwareConfig. Release
            // both temporary JSON trees before save() allocates its full unified
            // config document.
            current.clear();
            current.shrinkToFit();
            bool settingsChangedByHardware = false;
            const bool hardwareProfileChanged =
                strcmp(previousHardwareProfile, HardwareConfig::profileId) != 0;
            if (hardwareProfileChanged) {
                // The user-visible engine name is also the AP name and unified
                // file identity. A field edit is an atomic rename, never a
                // hardware/settings mismatch requiring a new engine upload.
                strlcpy(Config::profileId, HardwareConfig::profileId,
                        sizeof(Config::profileId));
                settingsChangedByHardware = true;
            }
            if (controllerPatch || (hardwarePagePatch && !displayOnly)) {
                settingsChangedByHardware |= Config::sanitizeForHardware();
                const float previousOilTempLimit = Config::oilTempLimit;
                const float previousFuelPressMin = Config::fuelPressMin;
                const float previousBattVoltMin = Config::battVoltMin;
                const float previousSurgeVariance = Config::surgeDetectRpmVariance;
                const float previousHotStartLimit = Config::preStartEgtLimitC;
                Config::autoFillNewlyEnabledSafety(prevSafOilT, prevSafFP,
                                                   prevSafBatt, prevSafSurge, prevSafHot);
                settingsChangedByHardware |=
                    Config::oilTempLimit != previousOilTempLimit ||
                    Config::fuelPressMin != previousFuelPressMin ||
                    Config::battVoltMin != previousBattVoltMin ||
                    Config::surgeDetectRpmVariance != previousSurgeVariance ||
                    Config::preStartEgtLimitC != previousHotStartLimit;
            }
            // Every page-owned hardware edit is made while STANDBY and the
            // runtime settings are authoritative. Stream the two sections one
            // at a time so Classic never has to allocate the complete unified
            // engine file merely to preserve its settings section.
            // A display/Wi-Fi rename is one identity change, not an engine-file
            // replacement. Serialize the live Settings section in that case so
            // its profile_id follows the validated Hardware profile atomically.
            // Full uploaded engine files keep their strict cross-profile check.
            const bool preserveStoredSettings =
                ((systemPatch || sequencePatch) && !profileRenamePatch) ||
                (hardwarePagePatch && !settingsChangedByHardware);
            // Stream hardware and settings separately for every bounded PATCH.
            // The removed monolithic writer assembled both sections in one
            // JsonDocument and could exhaust a Classic ESP32 heap. This writer
            // has explicit overflow checks and installs the file atomically.
            size_t stagedSettingsLen = 0;
            if (combined) {
                Config::toJson(current);
                _mergeJsonObject(current.as<JsonObject>(), settingsPatch.as<JsonObjectConst>());
                if (current.overflowed() || !Config::validateJson(current)) {
                    const bool outOfMemory = current.overflowed();
                    current.clear();
                    current.shrinkToFit();
                    patch.clear();
                    patch.shrinkToFit();
                    _scheduleRestart("combined settings validation rollback");
                    sendJsonReply(req, outOfMemory ? 503 : 400, outOfMemory
                        ? "{\"ok\":false,\"error\":\"not enough memory to validate settings; previous configuration retained\",\"rebooting\":true}"
                        : "{\"ok\":false,\"error\":\"settings do not match the proposed hardware or sequence; previous configuration retained\",\"rebooting\":true}");
                    return;
                }
                const size_t expected = measureJson(current);
                File staged = LittleFS.open("/config_apply.tmp", "w");
                if (staged && expected && serializeJson(current, staged) == expected)
                    stagedSettingsLen = expected;
                if (staged) staged.close();
                current.clear();
                current.shrinkToFit();
            }
            patch.clear();
            patch.shrinkToFit();
            const bool saved = combined
                ? stagedSettingsLen && Config::saveStagedJsonCandidate(stagedSettingsLen, true)
                : HardwareConfig::saveUnified(preserveStoredSettings);
            if (combined) Config::clearStagedJsonCandidate();
            if (!saved) {
                // The failed writer has already demonstrated that
                // this request no longer has a safe contiguous JSON workspace.
                // Reloading here can fail and replace the live map with defaults.
                // Keep START locked and boot the still-authoritative committed
                // file instead; atomic save never replaced it on failure.
                _scheduleRestart("hardware save rollback");
                sendJsonReply(req, 500,
                    "{\"ok\":false,\"error\":\"failed to write hardware config; restoring the previous setup\",\"rebooting\":true}"
                );
                return;
            }
            FlightRecorder::logConfigChange(systemPatch ? "hardware.system" :
                                            (controllerPatch ? "hardware.controllers" :
                                             (sequencePatch ? "hardware.sequence" :
                                              (hardwarePagePatch ? "hardware.page" : "hardware.patch"))), 0, 0);
            if (servoCalibration || combined || (systemPatch && !liveSystemPatch) || controllerPatch || (sequencePatch && !rebuildSequence) ||
                (hardwarePagePatch && !displayOnly)) {
                // Boot applies the saved topology. Keep START locked through
                // the acknowledgement delay instead of exposing a startable
                // interval immediately before a scheduled reset.
                static constexpr const char* savedReply =
                    "{\"ok\":true,\"saved\":true,\"reboot\":true}";
                _scheduleRestart(servoCalibration ? "ESC endpoints save" : combined ? "combined configuration save" :
                                 (systemPatch ? "system settings save" :
                                 (controllerPatch ? "controller hardware save" :
                                  (sequencePatch ? "sequence save" : "hardware page save"))),
                                 combined && source == "calibration" ? 2000 : 8000);
                _sendOwnedJson(req, savedReply, strlen(savedReply));
            } else {
                const uint32_t generation = ConfigApplyGate::markReadyForCore(0, rebuildSequence);
                if (displayOnly || liveSystemPatch) {
                    bool applied = false;
                    if (_awaitConfigApply(generation, applied) && applied) {
                        sendJsonReply(req, 200, "{\"ok\":true,\"saved\":true}");
                        return;
                    }
                }
                _sendApplyAcknowledgement(req, generation);
            }
        });

    // GET /api/ecu_config — download full unified config (hardware + settings)
    // Deliberately serves the file verbatim incl. plaintext wifi_password: the JSON
    // must restore 1:1 on another ESP32 (portability by design — do not redact here).
    _server.on("/api/ecu_config", HTTP_GET, [](AsyncWebServerRequest* req) {
        const uint32_t version = ConfigFileTransaction::readVersion();
        if (!ConfigFileTransaction::isStable(version)) {
            _sendCommandReject(req, 503, "Engine file is being updated; retry the download");
            return;
        }
        if (!LittleFS.exists(Config::PATH)) {
            _sendCommandReject(req, 404, "ecu_config.json not found");
            return;
        }
        File probe = LittleFS.open(Config::PATH, "r");
        const size_t fileSize = probe ? probe.size() : 0;
        probe.close();
        if (ConfigFileTransaction::readVersion() != version) {
            _sendCommandReject(req, 503, "Engine file is being updated; retry the download");
            return;
        }
        if (fileSize == 0) {
            _sendCommandReject(req, 503, "ecu_config.json is temporarily unavailable");
            return;
        }
        auto* resp = _beginEngineFileRead(req, 0, fileSize, version);
        if (!resp) {
            _sendCommandReject(req, 503, "not enough memory to download configuration");
            return;
        }
        resp->addHeader("Content-Disposition", "attachment; filename=\"ecu_config.json\"");
        resp->addHeader("Cache-Control", "no-store");
        // Controllers, Hardware and System all read this unified file. Match
        // the same explicit one-response connection lifecycle as the other
        // configuration endpoints.
        resp->addHeader("Connection", "close");
        req->send(resp);
    });

    // POST /api/ecu_config — upload full unified config, apply all sections, reboot
    _server.on("/api/ecu_config", HTTP_POST,
        [](AsyncWebServerRequest* req) {},
        nullptr,
        [](AsyncWebServerRequest* req, uint8_t* data, size_t len, size_t index, size_t total) {
            UploadLock lock;
            if (_rejectWrongConfigEcu(req, index)) return;
            if (index == 0) {
                if (_configUploadOwner) {
                    _sendCommandReject(req, 409, "Another full configuration restore is in progress");
                    return;
                }
                if (_otaInProgress || _assetUploadInProgress) {
                    _sendCommandReject(req, 409, "Another maintenance upload is in progress");
                    return;
                }
                if (!_isStandbyLike(EngineData::instance().mode) || _outputsActiveForOta()) {
                    _sendCommandReject(req, 423, "Engine must be idle in STANDBY or FAULT to upload config");
                    return;
                }
                // Claim both storage and configuration before accepting any bytes.
                // Routine flash work can be holding the gate between page visits.
                // A run that is still being saved also holds the capture memory
                // this restore needs on Classic.
                if (SessionLogger::hasPendingWrites() || !_beginIdleMaintenanceWriteWindow()) {
                    sendJsonReply(req, 503, "{\"error\":\"ECU storage is busy; retry the restore shortly\",\"retryable\":true}");
                    return;
                }
                _openConfigUpload(req, total, true);
            }
            if (!_appendConfigUpload(req, data, len, index, total)) return;

            if (!_isStandbyLike(EngineData::instance().mode)) {
                _sendCommandReject(req, 423, "Engine must be in STANDBY or FAULT to upload config");
                _finishConfigUpload();
                return;
            }
            // Extract settings while the restore starts with maximum free
            // contiguous heap. After hardware validation/runtime staging, the
            // Classic registry owns additional allocations and a second
            // filtered parse of the complete engine file can fail even though
            // the uploaded JSON is valid. The staged root is small, temporary,
            // and parsed only after the hardware document has been released.
            static constexpr const char* SETTINGS_STAGE = "/config_apply.tmp";
            // Keep hardware in the upload until parsed. A second copy can
            // exhaust Classic flash before the atomic replacement is written.
            size_t hardwareOffset, hardwareLength;
            const char* stageFault = nullptr;
            if (!_stageUnifiedConfigSection(Config::SECTION, SETTINGS_STAGE, stageFault)) {
                sendJsonReply(req, 400, stageFault ? stageFault
                    : "{\"error\":\"bad json or missing settings section\"}");
                _finishConfigUpload();
                return;
            }
            File upload = LittleFS.open(CONFIG_UPLOAD_PATH, "r");
            const bool hardwareLocated = locateUnifiedSection(upload, HardwareConfig::SECTION,
                                                              hardwareOffset, hardwareLength);
            if (upload) upload.close();
            if (!hardwareLocated) {
                _sendCommandReject(req, 400, "bad json or missing hardware section");
                _finishConfigUpload();
                return;
            }

            bool previousConfigMismatch = EngineData::instance().configVersionMismatch;
            auto restoreRuntime = [&]() {
                // The committed engine file is unchanged until Config::save()
                // succeeds, so it remains the authoritative rollback image.
                HardwareConfig::load();
                Config::load();
                EngineData::instance().configVersionMismatch = previousConfigMismatch;
            };

            // Parse and apply settings before rebuilding the uploaded hardware
            // registry. Low-memory boards cannot allocate this document after that larger
            // registry is resident. Temporarily align only the profile string;
            // dependency cleanup still runs after the validated hardware apply.
            // ArduinoJson 7 owns its strings even when parsing a mutable input.
            // A complete legal settings tree can therefore need more than the
            // largest free block after normal page navigation, including S3 without
            // PSRAM when many PCB connectors are configured. The
            // transmit workspace is idle while this body callback runs and all
            // unrelated GETs are blocked by the maintenance middleware, so lend
            // the response buffer to both section parsers and restore it before any
            // response.
            if (g_webTxStorage) {
                heap_caps_free(g_webTxStorage);
                g_webTxStorage = nullptr;
            }
            auto restoreTxWorkspace = []() -> bool {
                if (!g_webTxStorage) {
                    g_webTxStorage = static_cast<WebTxBuffer*>(heap_caps_malloc(
                        sizeof(WebTxBuffer), MALLOC_CAP_8BIT | MALLOC_CAP_INTERNAL));
                }
                return g_webTxStorage != nullptr;
            };
            std::unique_ptr<JsonDocument> uploadedSettings(
                new (std::nothrow) JsonDocument());
            File stagedSettings = LittleFS.open(SETTINGS_STAGE, "r");
            const size_t uploadedSettingsLen = stagedSettings ? stagedSettings.size() : 0;
            const bool settingsRead = stagedSettings && uploadedSettingsLen > 0;
            // Parse directly from the staged file so the idle 16 KiB receive
            // workspace can be released before ArduinoJson allocates its tree.
            // Reading into that workspace first left too little contiguous heap
            // after a long Classic hardware/safety session.
            if (g_webRxStorage) {
                heap_caps_free(g_webRxStorage);
                g_webRxStorage = nullptr;
                g_webRxCapacity = sizeof(WebRxBuffer);
            }
            DeserializationError settingsError = settingsRead && uploadedSettings
                ? deserializeJson(*uploadedSettings, stagedSettings)
                : DeserializationError::NoMemory;
            if (stagedSettings) stagedSettings.close();
            const bool settingsOverflowed = !uploadedSettings || uploadedSettings->overflowed();
            const bool settingsValuesValid = settingsError == DeserializationError::Ok &&
                !settingsOverflowed && Config::validateJsonValues(*uploadedSettings);
            if (!settingsValuesValid) {
                Serial.printf("[Web] Settings restore rejected: read=%d len=%u parse=%s overflow=%d heap=%u max=%u json=%u\n",
                              settingsRead ? 1 : 0, (unsigned)uploadedSettingsLen,
                              settingsError.c_str(), settingsOverflowed ? 1 : 0,
                              (unsigned)ESP.getFreeHeap(), (unsigned)ESP.getMaxAllocHeap(),
                              uploadedSettings ? (unsigned)measureJson(*uploadedSettings) : 0U);
                const bool tooManyControllers = uploadedSettings &&
                    (*uploadedSettings)["rules"].size() > Config::MAX_RULES;
                uploadedSettings.reset();
                if (!restoreTxWorkspace()) {
                    _scheduleRestart("web workspace recovery", 1000);
                    _sendCommandReject(req, 503, "The ECU ran short of memory; restart it and retry");
                    _finishConfigUpload();
                    return;
                }
                JsonDocument errorDoc;
                errorDoc["error"] = "settings section rejected";
                if (!settingsRead) errorDoc["detail"] = "the uploaded settings could not be read";
                else if (settingsError != DeserializationError::Ok) errorDoc["detail"] = settingsError.c_str();
                else if (settingsOverflowed) errorDoc["detail"] = "settings parser ran out of memory";
                else if (tooManyControllers) errorDoc["detail"] = "the file has more than 16 controllers";
                else errorDoc["detail"] = "one or more settings values are invalid";
                size_t errorLen = serializeJson(errorDoc, g_webTxBuf, sizeof(g_webTxBuf));
                _sendOwnedJson(req, g_webTxBuf, errorLen, 400);
                _scheduleRestart("web workspace recovery", 1000);
                _finishConfigUpload();
                return;
            }
            char uploadedSettingsProfile[65];
            char liveHardwareProfile[65];
            strlcpy(uploadedSettingsProfile, (*uploadedSettings)["profile_id"] | "",
                    sizeof(uploadedSettingsProfile));
            strlcpy(liveHardwareProfile, HardwareConfig::profileId, sizeof(liveHardwareProfile));
            strlcpy(HardwareConfig::profileId, uploadedSettingsProfile,
                    sizeof(HardwareConfig::profileId));
            const bool settingsApplied = Config::applyJsonRuntimeOnly(
                *uploadedSettings, false, false);
            strlcpy(HardwareConfig::profileId, liveHardwareProfile,
                    sizeof(HardwareConfig::profileId));
            uploadedSettings.reset();
            if (!settingsApplied) {
                if (!restoreTxWorkspace()) {
                    _scheduleRestart("web workspace recovery", 1000);
                    _sendCommandReject(req, 503, "The ECU ran short of memory; restart it and retry");
                    _finishConfigUpload();
                    return;
                }
                restoreRuntime();
                _sendCommandReject(req, 400, "uploaded settings cleanup failed");
                _scheduleRestart("web workspace recovery", 1000);
                _finishConfigUpload();
                return;
            }

            std::unique_ptr<JsonDocument> hwDoc(new (std::nothrow) JsonDocument());
            File stagedHardware = LittleFS.open(CONFIG_UPLOAD_PATH, "r");
            const DeserializationError hardwareError = hwDoc && stagedHardware && stagedHardware.seek(hardwareOffset)
                ? deserializeJson(*hwDoc, stagedHardware)
                : DeserializationError::NoMemory;
            if (stagedHardware) stagedHardware.close();
            // The document owns its strings. Release the upload before commit.
            LittleFS.remove(CONFIG_UPLOAD_PATH);
            if (!hwDoc || hardwareError != DeserializationError::Ok || hwDoc->overflowed()) {
                const bool hardwareNoMemory = !hwDoc ||
                    hardwareError == DeserializationError::NoMemory || hwDoc->overflowed();
                Serial.printf("[Web] Hardware restore rejected: parse=%s heap=%u max=%u\n",
                              hardwareError.c_str(), (unsigned)ESP.getFreeHeap(),
                              (unsigned)ESP.getMaxAllocHeap());
                hwDoc.reset();
                if (!restoreTxWorkspace()) {
                    _scheduleRestart("web workspace recovery", 1000);
                    _sendCommandReject(req, 503, "The ECU ran short of memory; restart it and retry");
                    _finishConfigUpload();
                    return;
                }
                restoreRuntime();
                sendJsonReply(req, hardwareNoMemory ? 503 : 400,
                    hardwareNoMemory
                        ? "{\"error\":\"Not enough free memory to restore this engine file; reboot and retry\"}"
                        : "{\"error\":\"invalid hardware section JSON\"}");
                _scheduleRestart("web workspace recovery", 1000);
                _finishConfigUpload();
                return;
            }
            if (strcmp((*hwDoc)["wifi_password"] | "", "__KEEP_PASSWORD__") == 0) {
                (*hwDoc)["wifi_password"] = HardwareConfig::wifiPassword;
            }
            const bool configurationEditorSave = req->hasParam("source") &&
                (req->getParam("source")->value() == "hardware" ||
                 req->getParam("source")->value() == "controllers");
            const bool prevSafOilT = HardwareConfig::safetyOilTempHigh;
            const bool prevSafFP = HardwareConfig::safetyFuelPressLow;
            const bool prevSafBatt = HardwareConfig::safetyBattLow;
            const bool prevSafSurge = HardwareConfig::safetySurge;
            const bool prevSafHot = HardwareConfig::safetyHotStart;
            // Validation may safely use the live registry as bounded scratch:
            // restore is STANDBY-only, all physical demands are zero, and the
            // committed engine file remains the rollback image until the final
            // atomic rename. This avoids a second large contiguous allocation.
            reconcileRegistryDigitalInputs(*hwDoc);
            if (!HardwareConfig::validateJson(*hwDoc, &HardwareConfig::channelRegistry)) {
                char rejection[160];
                strlcpy(rejection, HardwareConfig::lastValidationError(), sizeof(rejection));
                hwDoc.reset();
                if (!restoreTxWorkspace()) {
                    _scheduleRestart("web workspace recovery", 1000);
                    _sendCommandReject(req, 503, "The ECU ran short of memory; restart it and retry");
                    _finishConfigUpload();
                    return;
                }
                restoreRuntime();
                JsonDocument errorDoc;
                errorDoc["error"] = "hardware section rejected";
                errorDoc["detail"] = rejection;
                size_t errorLen = serializeJson(errorDoc, g_webTxBuf, sizeof(g_webTxBuf));
                _sendOwnedJson(req, g_webTxBuf, errorLen, 400);
                _scheduleRestart("web workspace recovery", 1000);
                _finishConfigUpload();
                return;
            }

            char uploadedProfile[65];
            strlcpy(uploadedProfile, (*hwDoc)["profile_id"] | "", sizeof(uploadedProfile));
            if (strcmp(uploadedProfile, uploadedSettingsProfile) != 0) {
                hwDoc.reset();
                if (!restoreTxWorkspace()) {
                    _scheduleRestart("web workspace recovery", 1000);
                    _sendCommandReject(req, 503, "The ECU ran short of memory; restart it and retry");
                    _finishConfigUpload();
                    return;
                }
                restoreRuntime();
                _sendCommandReject(req, 400, "hardware and settings profile_id must identify the same engine");
                _scheduleRestart("web workspace recovery", 1000);
                _finishConfigUpload();
                return;
            }
            // Reclaim the permanent response workspace before replacing the
            // live registry, the same allocation order as boot. A fragmented
            // heap may have no 12 KiB block left. That is no reason to refuse
            // a valid file: nothing below needs the workspace, reads stay
            // blocked without it, and every path without it ends in a restart.
            restoreTxWorkspace();
            HardwareConfig::applyValidatedJsonRuntimeOnly(*hwDoc);
            hwDoc.reset();
            if (!Config::resolveRuleHandlesForHardware() ||
                !Config::validateRuntimeHardwareDependencies()) {
                restoreRuntime();
                _sendCommandReject(req, 400, "settings do not match uploaded hardware or sequence");
                _scheduleRestart("web workspace recovery", 1000);
                _finishConfigUpload();
                return;
            }
            Config::sanitizeForHardware();
            if (configurationEditorSave) {
                Config::autoFillNewlyEnabledSafety(prevSafOilT, prevSafFP,
                                                   prevSafBatt, prevSafSurge,
                                                   prevSafHot);
            }
            // Config::save(true) is the canonical Classic-safe full-restore
            // writer: it serializes the newly applied runtime hardware rather
            // than copying the still-authoritative old hardware section, then
            // streams settings separately and commits both atomically.
            if (!Config::saveStagedJsonCandidate(uploadedSettingsLen, true)) {
                restoreRuntime();
                _sendCommandReject(req, 500, "failed to atomically save ecu_config.json");
                if (!g_webTxStorage) _scheduleRestart("web workspace recovery", 1000);
                _finishConfigUpload();
                return;
            }

            Serial.printf("[WebServer] POST /api/ecu_config: %u bytes - reboot in 1s\n", (unsigned)total);
            // Publish the reboot guard before releasing the restore owner. START
            // must never observe a gap between these two cross-core guards while
            // the committed hardware and the initialized drivers differ.
            sendJsonReply(req, 200, "{\"ok\":true,\"reboot\":true}");
            // Queue the small success reply before publishing the restart.
            // ESPAsyncWebServer does not transmit synchronously from send();
            // scheduling first could let the clean-restart path stop the AP
            // before the response was attached to this completed upload.
            _scheduleRestart("engine config restore");
            _finishConfigUpload();
        });

    // 404
    _server.onNotFound([isCaptive](AsyncWebServerRequest* req) {
        if (isCaptive(req)) {
            // Send captive clients to the lightweight portal page rather than
            // starting a full dashboard telemetry session.
            String target = "http://";
            target += WiFi.softAPIP().toString();
            target += "/portal";
            req->redirect(target);
            return;
        }
        req->send(404);
    });

}

// ── Public API ────────────────────────────────────────────────
bool WebServer::begin() {
    if (!prepare()) return false;
    startNetworking();
    return true;
}

bool WebServer::prepare() {
#if !defined(OT_PLATFORM_ESP32S3)
    g_webRxStorage = _allocateWebRxStorage();
#endif
    g_webTxStorage = static_cast<WebTxBuffer*>(
        heap_caps_malloc(sizeof(WebTxBuffer), MALLOC_CAP_8BIT | MALLOC_CAP_INTERNAL));
    if (!g_webTxStorage
#if !defined(OT_PLATFORM_ESP32S3)
        || !g_webRxStorage
#endif
    ) {
        if (g_webRxStorage) heap_caps_free(g_webRxStorage);
        if (g_webTxStorage) heap_caps_free(g_webTxStorage);
        g_webRxStorage = nullptr;
        g_webTxStorage = nullptr;
        Serial.printf("[WebServer] unavailable: workspace allocation failed (free=%u max=%u)\n",
                      (unsigned)ESP.getFreeHeap(), (unsigned)ESP.getMaxAllocHeap());
        return false;
    }
    _uploadMux = xSemaphoreCreateMutexStatic(&_uploadMuxBuf);
    // An interrupted upload never becomes the committed engine file.
    LittleFS.remove(CONFIG_UPLOAD_PATH);
    _recoverInterruptedAssetUpdate();
    return true;
}

void WebServer::startNetworking() {
    // The full read-only digest can run after control startup, provided it
    // finishes before any web routes are exposed.
    _webAssetsComplete = _verifyWebAssetMarker();
    if (!_webAssetsComplete)
        Serial.println("[WebAssets] Complete-generation marker missing or hash mismatch; recovery page only");
    _startWiFi();
    const uint64_t chipId = ESP.getEfuseMac();
    snprintf(s_setupEcuId, sizeof(s_setupEcuId), "%04x%08x",
             unsigned((chipId >> 32) & 0xffff), unsigned(chipId & 0xffffffff));
    _server.addMiddleware(&s_lowHeapRequestGuard);
    _setupRoutes();
    _server.begin();
    Serial.println("[WebServer] Started on port 80");
}

// Network memory rescue. Without free data memory lwIP cannot even receive the
// packet that would end a page load, so nothing frees memory again. This runs on
// the web task and allocates nothing.
static void _closeQuietestHttpConnection(uint32_t minimumQuietMs) {
    LOCK_TCPIP_CORE();
    tcp_pcb* quietest = nullptr;
    uint32_t quietTicks = 0;
    for (tcp_pcb* pcb = tcp_active_pcbs; pcb; pcb = pcb->next) {
        if (pcb->local_port != 80) continue;
        const uint32_t ticks = tcp_ticks - pcb->tmr;
        if (!quietest || ticks > quietTicks) {
            quietest = pcb;
            quietTicks = ticks;
        }
    }
    // The error callback uses the event that AsyncTCP reserved at accept.
    if (quietest && quietTicks * TCP_SLOW_INTERVAL >= minimumQuietMs) tcp_abort(quietest);
    UNLOCK_TCPIP_CORE();
}

static void _rescueNetworkMemory(uint32_t now) {
    static uint32_t lastCheck = 0, lastSufficient = 0, lastClose = 0;
    if (now - lastCheck < 100) return;
    lastCheck = now;
    const size_t freeHeap = _freeDataHeap();
    // A restore or a save runs low on purpose and must keep its connection.
    const bool transfer = _maintenanceUploadInProgress() || ConfigApplyGate::busy();
#if defined(OT_PLATFORM_ESP32)
    // Page files that wait for their turn need it as well.
    const uint16_t pageFiles = _activeAssetResponses();
    if (!transfer && pageFiles > 0 && (freeHeap < 10240 || pageFiles > s_openAssetFiles)) _lendIdleWebRx();
#endif
    if (transfer || freeHeap >= 10240 || (freeHeap >= 6144 && _largestDataBlock() >= 1600)) lastSufficient = now;
    if (now - lastClose < 1000) return;
    // Short of memory for 3 s: end one connection each second. Otherwise only
    // one that has been silent for a minute, which no page or transfer is.
    if (now - lastSufficient >= 3000) {
        lastClose = now;
        _closeQuietestHttpConnection(0);
    } else if (!transfer) {
        lastClose = now;
        _closeQuietestHttpConnection(60000);
    }
}

void WebServer::tick() {
    _rescueNetworkMemory(millis());
    if (!_hwRebootPending) ApTransmitGuard::tick(millis());
    {
        static unsigned long lastTcpMaintenanceMs = 0;
        const unsigned long now = millis();
        if (!s_tcpMaintenancePending && now - lastTcpMaintenanceMs >= 1000) {
            lastTcpMaintenanceMs = now;
            s_tcpMaintenancePending = true;
            if (tcpip_try_callback(_maintainHttpTimeWait, nullptr) != ERR_OK)
                s_tcpMaintenancePending = false;
        }
    }
    // Flash programming can pause both cores. Claim the START/configuration
    // gate and then recheck the mode before entering a real storage window.
    // Keep idle web ticks out of this gate so START ordinarily proceeds freely.
    static bool fsStatsReady = false;
    static uint32_t lastFsStats = 0;
    const uint32_t now = millis();
#if defined(OT_PLATFORM_ESP32)
    static uint32_t lastRxRestore = 0;
    // Never during a restore or a configuration apply: both free this buffer
    // because they need the memory themselves.
    if (now - lastRxRestore >= 1000 && !_maintenanceUploadInProgress() &&
        !ConfigApplyGate::busy()) {
        lastRxRestore = now;
        if (_activeAssetResponses() == 0) _restoreIdleWebRx();
    }
#endif
    if (_isStandbyLike(EngineData::instance().mode) && !_hwRebootPending &&
        !_maintenanceUploadInProgress() &&
        (FlightRecorder::hasPendingWrites() || SessionLogger::hasPendingWrites() ||
         Config::deferredSaveDue() || Config::runtimeStatsSaveDue()) &&
        ConfigApplyGate::tryBeginBackgroundStorage()) {
        if (_isStandbyLike(EngineData::instance().mode) && !_hwRebootPending &&
            !_maintenanceUploadInProgress() && !_outputsActiveForOta() &&
            _beginStorageWriteWindow()) {
            // One log per turn. After a run both are due, and together they
            // would keep the network waiting for more than two seconds.
            static bool eventsTurn = false;
            eventsTurn = !eventsTurn;
            if (eventsTurn || !SessionLogger::hasPendingWrites()) FlightRecorder::runEviction();
            if (!eventsTurn || !FlightRecorder::hasPendingWrites()) SessionLogger::drainQueue();
            if (Config::deferredSaveDue()) {
#if defined(OT_PLATFORM_ESP32)
                // Lend the idle receive workspace on Classic so a slow
                // engine-file reader cannot starve the deferred save.
                ClassicRxWorkspaceLoan workspace(true);
                if (workspace.ownsBackgroundWorkspace()) Config::flushPendingSave();
#else
                Config::flushPendingSave();
#endif
            }
            Config::flushPendingRuntimeStats();
            _endStorageWriteWindow();
        }
        ConfigApplyGate::release();
    }
    // Counting used blocks walks the whole filesystem, which takes over 200 ms
    // on a full one. It is a display figure and only reads, so it must never
    // hold the START gate: a START or bench command would be refused as "saving".
    if ((!fsStatsReady || now - lastFsStats >= 30000) &&
        _isStandbyLike(EngineData::instance().mode) && !_hwRebootPending &&
        !_maintenanceUploadInProgress() && !ConfigApplyGate::busy() &&
        _beginStorageWriteWindow()) {
        s_fsTotal = LittleFS.totalBytes() / 1024;
        s_fsUsed = LittleFS.usedBytes() / 1024;
        lastFsStats = now;
        fsStatsReady = true;
        _endStorageWriteWindow();
    }

    // Successful OTA uses the normal delayed restart scheduler below. Keeping
    // _otaPendingRestart asserted excludes its completed upload from the
    // interrupted-upload timeout until that restart occurs.
    // Interrupted OTA upload: if the client disconnects mid-upload no further
    // chunk or completion callback ever runs. Between acknowledged chunks the
    // request owner is deliberately null while the upload remains active;
    // expiry must follow the session flag, not the current request pointer.
    // Otherwise the maintenance lock persists until power cycle. Match the asset and
    // config-restore cleanups below; re-check under the lock closes the race
    // against a chunk arriving exactly at the boundary.
    if (_otaInProgress && !_otaPendingRestart && (millis() - _otaUploadLastMs) > 30000) {
        UploadLock lock;
        if (_otaInProgress && !_otaPendingRestart && (millis() - _otaUploadLastMs) > 30000) {
            Serial.println("[OTA] Timed out - aborting interrupted firmware upload");
            _abortFirmwareUpload();
        }
    }
    if (_assetUploadInProgress && (millis() - _assetUploadLastMs) > 30000) {
        UploadLock lock;
        if (_assetUploadInProgress && (millis() - _assetUploadLastMs) > 30000) {
            Serial.println("[WebAssets] Timed out - discarding staged upload");
            _assetUploadError = true;
            _finishAssetUpload();
        }
    }
    if (_configUploadOwner && (millis() - _configUploadLastMs) > 30000) {
        UploadLock lock;
        if (_configUploadOwner && (millis() - _configUploadLastMs) > 30000) {
            Serial.println("[Config] Timed out - discarding staged upload");
            _finishConfigUpload();
        }
    }
    // Reboot only after the HTTP response has had time to leave and network
    // clients have seen the AP disappear cleanly.
    if (_hwRebootPending && (long)(millis() - _hwRebootScheduledMs) >= 0) {
        const char* blocker = OutputActivity::firstPhysicalDemand(false);
        if (blocker || !_isStandbyLike(EngineData::instance().mode)) {
            snprintf(_pendingRestartBlocker, sizeof(_pendingRestartBlocker), "%s",
                     blocker ? blocker : "engine is not in a safe mode");
            _hwRebootScheduledMs = millis() + 1000UL;
            Serial.printf("[WebServer] Restart postponed: %s remains active\n", _pendingRestartBlocker);
        } else {
            _pendingRestartBlocker[0] = '\0';
            _restartCleanly(_pendingRestartReason);
        }
    }
}

bool WebServer::otaInProgress() {
    return _maintenanceUploadInProgress();
}

bool WebServer::rebootPending() {
    return _hwRebootPending;
}

const char* WebServer::startRejectReason() {
    if(otaInProgress())return "Maintenance upload is in progress";
    if(const char* reason=_startPreflightRejectReason())return reason;
    const auto& ed=EngineData::instance();
    if(!ed.skipSafetyChecks&&!ed.benchMode&&HardwareConfig::safetyHotStart&&
       Config::preStartEgtLimitC>0&&Config::primaryEgtHealthy(ed)&&
       Config::primaryEgtC(ed)>Config::preStartEgtLimitC)return "Engine temperature is above the pre-start limit";
    return nullptr;
}
