#include "RulesEngine.h"
#include "FlightRecorder.h"
#include "ByteRecordRing.h"
#include "EventLogSpace.h"
#include "Config.h"
#include "HardwareConfig.h"
#include "SessionLogger.h"
#include <LittleFS.h>
#include <ArduinoJson.h>
#include <esp_attr.h>
#include <Arduino.h>
#include <esp_efuse.h>
#include <cstdarg>

SemaphoreHandle_t FlightRecorder::_mutex          = nullptr;
static volatile bool s_clearPending = false;
static volatile int  s_activeRawDownloads = 0;
static volatile uint32_t s_droppedEvents = 0;
static volatile uint8_t s_lastError = 0;
static volatile uint32_t s_lastDurableAppendMs = 0;
unsigned long     FlightRecorder::_lastSnapshotMs  = 0;
float             FlightRecorder::_runMaxN1        = 0.0f;
static float      s_runMaxN2                        = 0.0f;
float             FlightRecorder::_runMaxTot       = 0.0f;
float             FlightRecorder::_runMaxTit       = 0.0f;
float             FlightRecorder::_runMinOil       = 9999.0f;
std::atomic<uint32_t> FlightRecorder::_lastRunSeconds{0};
uint32_t          FlightRecorder::_runStartMs = 0;
bool              FlightRecorder::_runActive       = false;
static bool       s_runN1Seen = false, s_runN2Seen = false;
static bool       s_runTotSeen = false, s_runTitSeen = false, s_runOilSeen = false;

// Tracked in-memory line count so we don't re-count the file on every append.
// -1 means not yet initialised (counted on first drain after boot).
static int s_lineCount = -1;

// ── Producer → Core 0 append ring ────────────────────────────
// _append() only queues formatted lines here; Core 0 (runEviction, called
// from the web task only while the ECU is in STANDBY/FAULT) writes them to
// flash so LittleFS never stalls active engine control. Multi-producer:
// Core 1 (ECU loop) plus Core-0
// callers (logConfigChange from the web task, Config::load warnings), so
// slot write + head advance + drop counting are serialized with s_ringMux.
// Core 0 drains normally. While draining is paused, a full active-run queue
// may discard the oldest complete records to preserve newest evidence.
static constexpr size_t RING_SLOT_LEN = 500;   // fits the largest (FAULT) record
#if defined(OT_PLATFORM_ESP32)
// Keep scarce classic DRAM contiguous for the mandatory FreeRTOS timer-task
// stack. RTC slow memory is internal, byte-addressable and always powered in
// normal operation, so it is safe for this low-frequency producer queue. The
// byte budget stays 7500 bytes on Classic and 8000 on S3. Short records
// share unused space; overflow remains explicitly counted.
static constexpr size_t RING_BYTES = 15 * RING_SLOT_LEN;
RTC_NOINIT_ATTR static uint8_t s_ringStorage[RING_BYTES];
#else
static constexpr size_t RING_BYTES = 16 * RING_SLOT_LEN;
static uint8_t s_ringStorage[RING_BYTES];
#endif
static ByteRecordRing s_ring(s_ringStorage, sizeof(s_ringStorage));
static volatile bool    s_drainActive = false;
static portMUX_TYPE     s_ringMux  = portMUX_INITIALIZER_UNLOCKED;
// Overwrites already reported with an EVENTS_DROPPED marker (written by Core 0
// only; s_droppedEvents is only incremented under s_ringMux and snapshotted by
// the drain, so neither counter is racy).
static uint32_t         s_droppedMarked = 0;

static void jsonSafeCopy(char* dst, size_t len, const char* src) {
    if (!dst || len == 0) return;
    size_t out = 0;
    for (size_t i = 0; src && src[i] && out + 1 < len; i++) {
        unsigned char c = (unsigned char)src[i];
        if (c == '"' || c == '\\') dst[out++] = '\'';
        else if (c < 0x20) dst[out++] = ' ';
        else dst[out++] = (char)c;
    }
    dst[out] = '\0';
}

static int appendFormat(char* dst, size_t len, int used, const char* format, ...) {
    if (!dst || used < 0 || (size_t)used >= len) return (int)len - 1;
    va_list args;
    va_start(args, format);
    const int wrote = vsnprintf(dst + used, len - (size_t)used, format, args);
    va_end(args);
    if (wrote < 0 || (size_t)wrote >= len - (size_t)used) {
        // vsnprintf may have written a partial field. Roll back to the last
        // complete JSON boundary so the closing brace and later small fields
        // can still be recorded instead of persisting a malformed event.
        dst[used] = '\0';
        return used;
    }
    return used + wrote;
}

static int appendFittedSensorFields(char* dst, size_t len, int used) {
    const auto& ed = EngineData::instance();
    if (HardwareConfig::hasN1Rpm) used = appendFormat(dst, len, used, ",\"n1Rpm\":%.0f", ed.n1Rpm);
    if (HardwareConfig::hasN2Rpm) used = appendFormat(dst, len, used, ",\"n2Rpm\":%.0f", ed.n2Rpm);
    if (HardwareConfig::hasTot) used = appendFormat(dst, len, used, ",\"totDegC\":%.1f", ed.tot);
    if (HardwareConfig::hasTit) used = appendFormat(dst, len, used, ",\"titDegC\":%.1f", ed.tit);
    if (HardwareConfig::hasOilPress) used = appendFormat(dst, len, used, ",\"oilBar\":%.2f", ed.oilPressure);
    if (HardwareConfig::hasOilTemp) used = appendFormat(dst, len, used, ",\"oilTempC\":%.1f", ed.oilTemp);
    if (HardwareConfig::hasFuelPress) used = appendFormat(dst, len, used, ",\"fuelBar\":%.2f", ed.fuelPressure);
    if (HardwareConfig::hasBattVoltage) used = appendFormat(dst, len, used, ",\"battV\":%.2f", ed.battVoltage);
    return used;
}

void FlightRecorder::begin() {
    if (!LittleFS.exists(PATH) && LittleFS.exists("/logs/events.bak")) {
        LittleFS.rename("/logs/events.bak", PATH);
    }
    if (!LittleFS.exists("/logs")) {
        LittleFS.mkdir("/logs");
    }
    s_lineCount = -1;   // force recount on first drain
    if (!_mutex) _mutex = xSemaphoreCreateMutex();
    if (!_mutex) s_lastError = 1;
}

void FlightRecorder::tick() {
    auto& ed = EngineData::instance();
    auto& hw = HardwareConfig::instance();

    const bool idleMode = ed.mode == SysMode::STANDBY || ed.mode == SysMode::FAULT;
    if (idleMode && !Config::logStandby) return;

    // Run summaries describe the run, not values observed while configuring,
    // faulted, or cooling in another mode.
    if (ed.mode == SysMode::RUNNING) {
        if (hw.hasN1Rpm && ed.n1Healthy) {
            s_runN1Seen = true;
            if (ed.n1Rpm > _runMaxN1) _runMaxN1 = ed.n1Rpm;
        }
        if (hw.hasN2Rpm && ed.n2Healthy) {
            s_runN2Seen = true;
            if (ed.n2Rpm > s_runMaxN2) s_runMaxN2 = ed.n2Rpm;
        }
        if (hw.hasTot && ed.totHealthy) {
            s_runTotSeen = true;
            if (ed.tot > _runMaxTot) _runMaxTot = ed.tot;
        }
        if (hw.hasTit && ed.titHealthy) {
            s_runTitSeen = true;
            if (ed.tit > _runMaxTit) _runMaxTit = ed.tit;
        }
        if (hw.hasOilPress && ed.oilHealthy) {
            s_runOilSeen = true;
            if (ed.oilPressure < _runMinOil) _runMinOil = ed.oilPressure;
        }
    }

    // Compact 10-second SNAP: essential sensors only
    uint32_t intervalMs = Config::snapshotIntervalMs > 0 ? Config::snapshotIntervalMs : 10000;
    unsigned long now = millis();
    if (now - _lastSnapshotMs < intervalMs) return;
    _lastSnapshotMs = now;

    char buf[260];
    int n = snprintf(buf, sizeof(buf),
        "{\"t\":%lu,\"ev\":\"SNAP\"", _uptimeSec());

    if (hw.hasN1Rpm)
        n = appendFormat(buf, sizeof(buf), n, ",\"n1\":%.0f", ed.n1Rpm);
    if (hw.hasTot)
        n = appendFormat(buf, sizeof(buf), n, ",\"tot\":%.0f", ed.tot);
    if (hw.hasThrottle)
        n = appendFormat(buf, sizeof(buf), n, ",\"thr\":%d", (int)(ed.throttleDemand * 100.0f + 0.5f));
    if (hw.hasOilPress)
        n = appendFormat(buf, sizeof(buf), n, ",\"oil\":%.2f,\"oilP\":%d", ed.oilPressure, (int)ed.oilPumpPct);
    if (hw.hasN2Rpm)
        n = appendFormat(buf, sizeof(buf), n, ",\"n2\":%.0f", ed.n2Rpm);
    if (hw.hasTit)
        n = appendFormat(buf, sizeof(buf), n, ",\"tit\":%.0f", ed.tit);
    if (hw.hasPropPitch)
        n = appendFormat(buf, sizeof(buf), n, ",\"prop\":%d", (int)(ed.propPitchDemand * 100.0f + 0.5f));
    if (hw.hasAfterburner)
        n = appendFormat(buf, sizeof(buf), n, ",\"ab\":%d,\"abP\":%d", (int)ed.abMode, (int)(ed.abPumpDemand * 100.0f + 0.5f));

    appendFormat(buf, sizeof(buf), n, "}");
    _append(buf);
}

void FlightRecorder::logBoot() {
    // Include EFUSE chip ID so logs from different boards can be correlated.
    uint64_t chipId = ESP.getEfuseMac();
    char chipHex[17];
    snprintf(chipHex, sizeof(chipHex), "%04X%08X",
             (unsigned)((chipId >> 32) & 0xFFFF),
             (unsigned)(chipId & 0xFFFFFFFF));
    char safeProfile[64];
    jsonSafeCopy(safeProfile, sizeof(safeProfile), HardwareConfig::profileId);
    char buf[160];
    snprintf(buf, sizeof(buf),
        "{\"t\":%lu,\"bc\":%lu,\"ev\":\"BOOT\",\"profile\":\"%s\",\"chip\":\"%s\"}",
        _uptimeSec(), (unsigned long)EngineData::instance().bootCount,
        safeProfile, chipHex);
    _append(buf);
}

void FlightRecorder::logStartAttempt(const char* by) {
    _lastRunSeconds.store(0, std::memory_order_relaxed);
    char buf[256];
    int n = snprintf(buf, sizeof(buf), "{\"t\":%lu,\"ev\":\"START_ATTEMPT\",\"by\":\"%s\"",
                     _uptimeSec(), by);
    n = appendFittedSensorFields(buf, sizeof(buf), n);
    appendFormat(buf, sizeof(buf), n, "}");
    _append(buf);
}

// Keep the stored key stable and capture the label as it was during this run.
static int beginStepEvent(char* buf, size_t size, unsigned long seconds, const char* event, const char* key, const char* command = nullptr) {
    char display[40], safe[48];
    const char* label = command ? command : HardwareConfig::customBlockLabel(key);
    if (!label) RulesEngine::blockDisplayName(key, display, sizeof(display));
    jsonSafeCopy(safe, sizeof(safe), label ? key : display);
    int n = snprintf(buf, size, "{\"t\":%lu,\"ev\":\"%s\",\"block\":\"%s\"", seconds, event, safe);
    if (label) {
        char escaped[64];
        size_t used = 0;
        for (; *label && used + 2 < sizeof(escaped); ++label) {
            if (*label == '"' || *label == '\\') escaped[used++] = '\\';
            escaped[used++] = (unsigned char)*label < 32 ? ' ' : *label;
        }
        escaped[used] = 0;
        n = appendFormat(buf, size, n, ",\"label\":\"%s\"", escaped);
    }
    return n;
}

void FlightRecorder::logBlockEnter(const char* blockName, const char* command) {
    char buf[164];
    int n = beginStepEvent(buf, sizeof(buf), _uptimeSec(), "BLOCK_ENTER", blockName, command);
    appendFormat(buf, sizeof(buf), n, "}");
    _append(buf);
}

void FlightRecorder::logBlockExit(const char* blockName, const char* result, const char* detail) {
    char buf[320], safeResult[40], safeDetail[80];
    int n = beginStepEvent(buf, sizeof(buf), _uptimeSec(), "BLOCK_EXIT", blockName);
    jsonSafeCopy(safeResult, sizeof(safeResult), result);
    if (detail && *detail) {
        jsonSafeCopy(safeDetail, sizeof(safeDetail), detail);
        n = appendFormat(buf, sizeof(buf), n, ",\"detail\":\"%s\"", safeDetail);
    }
    appendFormat(buf, sizeof(buf), n, ",\"res\":\"%s\"}", safeResult);
    _append(buf);
}

void FlightRecorder::logRunningEntry() {
    // Reset run-peak accumulators for the new run
    _runMaxN1    = 0.0f;
    s_runMaxN2   = 0.0f;
    _runMaxTot   = 0.0f;
    _runMaxTit   = 0.0f;
    _runMinOil   = 9999.0f;
    s_runN1Seen = s_runN2Seen = s_runTotSeen = s_runTitSeen = s_runOilSeen = false;
    _runStartMs = millis();
    _runActive = true;

    char buf[256];
    int n = snprintf(buf, sizeof(buf), "{\"t\":%lu,\"ev\":\"RUNNING_ENTRY\"", _uptimeSec());
    n = appendFittedSensorFields(buf, sizeof(buf), n);
    appendFormat(buf, sizeof(buf), n, "}");
    _append(buf);
}

void FlightRecorder::logFault(const char* code) {
    auto& ed = EngineData::instance();
    // Truncate faultDescription to 120 chars to keep the record within the
    // 500-byte snprintf buffer without risking overflow.
    char desc[121];
    jsonSafeCopy(desc, sizeof(desc), ed.faultDescription);
    char safeCode[48];
    jsonSafeCopy(safeCode, sizeof(safeCode), code);
    char buf[500];
    int n = snprintf(buf, sizeof(buf),
        "{\"t\":%lu,\"ev\":\"FAULT\",\"code\":\"%s\"", _uptimeSec(), safeCode);
    n = appendFittedSensorFields(buf, sizeof(buf), n);
    appendFormat(buf, sizeof(buf), n, ",\"desc\":\"%s\"}", desc);
    _append(buf);
}

void FlightRecorder::logRunSummary() {
    // Skip if logRunningEntry() was never called this boot (engine faulted before RUNNING)
    if (!_runActive) return;

    uint32_t runS = uint32_t(millis() - _runStartMs) / 1000;
    _lastRunSeconds.store(runS, std::memory_order_relaxed);
    char buf[220];
    int n = snprintf(buf, sizeof(buf),
        "{\"t\":%lu,\"ev\":\"RUN_SUMMARY\",\"runS\":%lu",
        _uptimeSec(), (unsigned long)runS);

    if (HardwareConfig::hasN1Rpm && s_runN1Seen)
        n = appendFormat(buf, sizeof(buf), n, ",\"maxN1\":%.0f", _runMaxN1);
    if (HardwareConfig::hasTot && s_runTotSeen)
        n = appendFormat(buf, sizeof(buf), n, ",\"maxTot\":%.0f", _runMaxTot);
    if (HardwareConfig::hasTit && s_runTitSeen)
        n = appendFormat(buf, sizeof(buf), n, ",\"maxTit\":%.0f", _runMaxTit);
    if (HardwareConfig::hasN2Rpm && s_runN2Seen)
        n = appendFormat(buf, sizeof(buf), n, ",\"maxN2\":%.0f", s_runMaxN2);
    if (s_runOilSeen)
        n = appendFormat(buf, sizeof(buf), n, ",\"minOil\":%.2f", _runMinOil);
    appendFormat(buf, sizeof(buf), n, "}");
    _append(buf);
    _runActive = false;
}

void FlightRecorder::logNormalShutdown(const char* by, const char* name) {
    logRunSummary();
    char buf[128];
    int n = snprintf(buf, sizeof(buf), "{\"t\":%lu,\"ev\":\"NORMAL_SHUTDOWN\",\"by\":\"%s\"", _uptimeSec(), by);
    if (name && name[0]) {
        char safeName[48];
        jsonSafeCopy(safeName, sizeof(safeName), name);
        n = appendFormat(buf, sizeof(buf), n, ",\"name\":\"%s\"", safeName);
    }
    appendFormat(buf, sizeof(buf), n, "}");
    _append(buf);
}

void FlightRecorder::logFaultShutdown(const char* code) {
    logRunSummary();
    char safeCode[48];
    jsonSafeCopy(safeCode, sizeof(safeCode), code);
    char buf[96];
    snprintf(buf, sizeof(buf), "{\"t\":%lu,\"ev\":\"FAULT_SHUTDOWN\",\"code\":\"%s\"}", _uptimeSec(), safeCode);
    _append(buf);
}

void FlightRecorder::logAbort(const char* blockName, const char* reason) {
    char buf[240], safeReason[64];
    int n = beginStepEvent(buf, sizeof(buf), _uptimeSec(), "ABORT", blockName);
    jsonSafeCopy(safeReason, sizeof(safeReason), reason);
    appendFormat(buf, sizeof(buf), n, ",\"reason\":\"%s\"}", safeReason);
    _append(buf);
}

void FlightRecorder::logConfigChange(const char* field, float oldVal, float newVal) {
    char safeField[64];
    jsonSafeCopy(safeField, sizeof(safeField), field);
    char buf[128];
    snprintf(buf, sizeof(buf),
        "{\"t\":%lu,\"ev\":\"CONFIG_CHANGE\",\"field\":\"%s\",\"old\":%.4f,\"new\":%.4f}",
        _uptimeSec(), safeField, oldVal, newVal);
    _append(buf);
}

void FlightRecorder::logWifiRestart(uint32_t count) {
    char buf[64];
    snprintf(buf, sizeof(buf), "{\"t\":%lu,\"ev\":\"WIFI_RESTARTED\",\"count\":%lu}",
             (unsigned long)_uptimeSec(), (unsigned long)count);
    _append(buf);
}

void FlightRecorder::logRelight(uint8_t attemptNum) {
    char buf[256];
    int n = snprintf(buf, sizeof(buf),
        "{\"t\":%lu,\"ev\":\"RELIGHT_ATTEMPT\",\"attempt\":%u",
        _uptimeSec(), (unsigned)attemptNum);
    n = appendFittedSensorFields(buf, sizeof(buf), n);
    appendFormat(buf, sizeof(buf), n, "}");
    _append(buf);
}

int FlightRecorder::recordCount() {
    return s_lineCount < 0 ? 0 : s_lineCount;
}

uint32_t FlightRecorder::droppedEvents() {
    return s_droppedEvents;
}

uint16_t FlightRecorder::pendingCount() {
    portENTER_CRITICAL(&s_ringMux);
    const uint16_t count = static_cast<uint16_t>(s_ring.count());
    portEXIT_CRITICAL(&s_ringMux);
    return count;
}

uint32_t FlightRecorder::pendingBytes() {
    portENTER_CRITICAL(&s_ringMux);
    const uint32_t bytes = s_ring.used();
    portEXIT_CRITICAL(&s_ringMux);
    return bytes;
}
uint32_t FlightRecorder::capacityBytes() { return RING_BYTES; }

bool FlightRecorder::healthy() { return _mutex != nullptr && s_lastError == 0; }
uint8_t FlightRecorder::errorCode() { return s_lastError; }
uint32_t FlightRecorder::lastDurableAppendMs() { return s_lastDurableAppendMs; }

void FlightRecorder::requestClear() {
    // Establish the clear boundary now: queued pre-clear events are discarded,
    // while events appended after this point remain in the ring and are written
    // after Core 0 removes the old file.
    if (_mutex) xSemaphoreTake(_mutex, portMAX_DELAY);
    portENTER_CRITICAL(&s_ringMux);
    s_ring.clear();
    s_droppedEvents = 0;
    s_droppedMarked = 0;
    s_clearPending = true;
    portEXIT_CRITICAL(&s_ringMux);
    if (_mutex) xSemaphoreGive(_mutex);
}

void FlightRecorder::lockLog() {
    if (_mutex) xSemaphoreTake(_mutex, portMAX_DELAY);
}

void FlightRecorder::unlockLog() {
    if (_mutex) xSemaphoreGive(_mutex);
}

void FlightRecorder::beginRawDownload() {
    if (_mutex) xSemaphoreTake(_mutex, portMAX_DELAY);
    s_activeRawDownloads = s_activeRawDownloads + 1;
    if (_mutex) xSemaphoreGive(_mutex);
}

void FlightRecorder::endRawDownload() {
    if (_mutex) xSemaphoreTake(_mutex, portMAX_DELAY);
    if (s_activeRawDownloads > 0) s_activeRawDownloads = s_activeRawDownloads - 1;
    if (_mutex) xSemaphoreGive(_mutex);
}

// ── Core 0 drain + eviction (offloaded from ECU loop) ─────────

// Mutex held. Rewrite the log keeping only records after the first dropFirst.
// Returns the new record count, or -1 if the copy could not be completed
// (typically flash too full to hold the temporary copy).
static int _copyTailLocked(int dropFirst) {
    // Two default 4 KB file buffers left a Classic too little memory to answer
    // a request for live values during this copy.
    File fr = LittleFS.open(FlightRecorder::PATH, "r");
    if (fr) fr.setBufferSize(512);
    File fw = LittleFS.open("/logs/events.tmp", "w");
    if (fw) fw.setBufferSize(512);
    if (!fr || !fw) {
        if (fr) fr.close();
        if (fw) fw.close();
        LittleFS.remove("/logs/events.tmp");
        return -1;
    }
    int seen = 0;
    int kept = 0;
    bool writeOk = true;
    int yielded = 0;
    while (fr.available()) {
        String line = fr.readStringUntil('\n');
        line.trim();
        if (line.length() == 0 || line[0] != '{') continue;
        seen++;
        if (seen > dropFirst) {
            if (fw.println(line.c_str()) == 0) {
                writeOk = false;
                break;
            }
            kept++;
        }
        if (++yielded >= 32) {
            yielded = 0;
            delay(0);
        }
    }
    fr.close();
    fw.close();
    if (!writeOk) {
        LittleFS.remove("/logs/events.tmp");
        return -1;
    }
    LittleFS.remove("/logs/events.bak");
    bool hadOriginal = LittleFS.exists(FlightRecorder::PATH);
    if (hadOriginal && !LittleFS.rename(FlightRecorder::PATH, "/logs/events.bak")) {
        LittleFS.remove("/logs/events.tmp");
        return -1;
    }
    if (!LittleFS.rename("/logs/events.tmp", FlightRecorder::PATH)) {
        const bool restored = !hadOriginal ||
            LittleFS.rename("/logs/events.bak", FlightRecorder::PATH);
        LittleFS.remove("/logs/events.tmp");
        if (!restored) {
            // begin() will retry this recovery on the next boot.
            Serial.println("[FlightRecorder] rollback failed; preserving events.bak");
        }
        return -1;
    }
    if (hadOriginal) LittleFS.remove("/logs/events.bak");
    return kept;
}

// Mutex held. Make room when the log is full. Tries the normal keep-newest-80%
// eviction first; if flash is too full for that copy (~190 KB), falls back to
// keeping only the newest 10%, and as a last resort starts a fresh log — the
// black box must keep accepting FAULT events rather than dropping them forever.
static void _makeRoomLocked(size_t logBytes, size_t limitBytes) {
    int before = s_lineCount;
    // Drop the oldest fifth of the records actually present. This retains the
    // established 80% policy at MAX_RECORDS and also permits early compaction
    // when filesystem reserve, rather than record count, is the limiting factor.
    // A shared Classic log above its part is brought back in one copy.
    int dropFirst = EventLogSpace::recordsToDrop(before, logBytes, limitBytes);
    int kept = _copyTailLocked(dropFirst);
    bool fallback = false;
    if (kept < 0) {
        fallback = true;
        const int keepNewest = max(1, before / 10);
        dropFirst = max(0, before - keepNewest);
        kept = _copyTailLocked(dropFirst);
    }
    if (kept < 0) {
        LittleFS.remove(FlightRecorder::PATH);
        kept = 0;
    }
    s_lineCount = kept;
    if (fallback) {
        // Leave a visible trace that history was cut harder than usual.
        File fa = LittleFS.open(FlightRecorder::PATH, "a");
        if (fa) {
            char buf[96];
            snprintf(buf, sizeof(buf),
                "{\"t\":%lu,\"ev\":\"LOG_TRUNCATED\",\"kept\":%d}",
                (unsigned long)(millis() / 1000), kept);
            if (fa.println(buf) != 0) s_lineCount++;
            fa.close();
        }
    }
}

static size_t _eventLogBytes() {
    File log = LittleFS.open(FlightRecorder::PATH, "r");
    const size_t bytes = log ? log.size() : 0;
    if (log) log.close();
    return bytes;
}

// Mutex held. Write queued events (and any pending drop marker) to flash.
static void _drainRingLocked() {
    // Lazy-init: count existing lines on first drain after boot
    if (s_lineCount < 0) {
        s_lineCount = 0;
        File fc = LittleFS.open(FlightRecorder::PATH, "r");
        if (fc) {
            int yielded = 0;
            while (fc.available()) {
                String line = fc.readStringUntil('\n');
                line.trim();
                if (line.length() > 0 && line[0] == '{') s_lineCount++;
                if (++yielded >= 64) {
                    yielded = 0;
                    delay(0);
                }
            }
            fc.close();
        }
    }

    while (FlightRecorder::pendingCount() || s_droppedEvents != s_droppedMarked) {
        // Counting used blocks walks the filesystem, so measure once and again
        // only after something was removed.
        size_t freeBytes = SessionLogger::freeBytes();
        const size_t limitBytes = SessionLogger::eventLogLimit();
        const size_t reserveBytes = EventLogSpace::eventReserve(SessionLogger::reserveBytes(), limitBytes);
        size_t logBytes = _eventLogBytes();
        if (s_lineCount >= FlightRecorder::MAX_RECORDS ||
            (s_lineCount > 0 && (logBytes + RING_SLOT_LEN > limitBytes || EventLogSpace::shouldCompact(
                freeBytes, reserveBytes, logBytes, RING_SLOT_LEN)))) {
            _makeRoomLocked(logBytes, limitBytes);
            freeBytes = SessionLogger::freeBytes();
            logBytes = _eventLogBytes();
        }
        if (EventLogSpace::belowReserve(freeBytes, reserveBytes, RING_SLOT_LEN)) {
            SessionLogger::makeRoomForEvents();
            freeBytes = SessionLogger::freeBytes();
        }

        // If other files leave no safe working space at all, keep the newest
        // events in the RAM ring and report the write error instead of
        // consuming the room required for saving and recovering configuration.
        if (!EventLogSpace::canAppend(freeBytes, reserveBytes, logBytes, RING_SLOT_LEN)) {
            s_lastError = 3;
            return;
        }

        File fa = LittleFS.open(FlightRecorder::PATH, "a");
        if (!fa) { s_lastError = 2; return; }   // leave queued and retry
        fa.setBufferSize(512);

        // Record a marker for events dropped while the ring was full, so gaps
        // in the black box are never silent. Snapshot the counter: Core 1 may
        // increment it while we write.
        uint32_t dropped = s_droppedEvents;
        if (dropped != s_droppedMarked) {
            char marker[80];
            snprintf(marker, sizeof(marker),
                "{\"t\":%lu,\"ev\":\"EVENTS_DROPPED\",\"n\":%lu}",
                (unsigned long)(millis() / 1000),
                (unsigned long)(dropped - s_droppedMarked));
            if (fa.println(marker) == 0) { s_lastError = 3; fa.close(); return; }
            s_droppedMarked = dropped;
            s_lineCount++;
            s_lastDurableAppendMs = millis();
        }

        int writtenSinceYield = 0;
        const size_t batchStart = fa.position();
        while (FlightRecorder::pendingCount() && s_lineCount < FlightRecorder::MAX_RECORDS) {
            // One flash block per measurement keeps the limits above accurate.
            const size_t written = fa.position() - batchStart;
            if (written && (written + RING_SLOT_LEN > 4096 || logBytes + written + RING_SLOT_LEN > limitBytes ||
                !EventLogSpace::canAppend(freeBytes - min(freeBytes, written), reserveBytes,
                                          logBytes + written, RING_SLOT_LEN))) break;
            char record[RING_SLOT_LEN];
            portENTER_CRITICAL(&s_ringMux);
            const bool haveRecord = s_ring.peek(record, sizeof(record));
            portEXIT_CRITICAL(&s_ringMux);
            if (!haveRecord) break;
            if (fa.println(record) == 0) {
                s_lastError = 3;
                fa.close();
                return;   // write failed (flash full?) — keep event, retry next tick
            }
            s_lineCount++;
            s_lastDurableAppendMs = millis();
            portENTER_CRITICAL(&s_ringMux);
            s_ring.pop();
            portEXIT_CRITICAL(&s_ringMux);
            if (++writtenSinceYield >= 4) {
                writtenSinceYield = 0;
                delay(0);
            }
        }
        fa.close();
    }
    if (FlightRecorder::pendingCount() == 0) s_lastError = 0;
}

// Core 0 only. A full filesystem must not monopolize the START/save gate.
static uint32_t lastFailedDrainMs;
bool FlightRecorder::hasPendingWrites() {
    if (s_lastError && millis() - lastFailedDrainMs < 5000U) return false;
    return s_activeRawDownloads == 0 && (s_clearPending || pendingCount() || s_droppedEvents != s_droppedMarked);
}

void FlightRecorder::runEviction() {
    if (!hasPendingWrites()) return;
    bool ringPending = pendingCount() || (s_droppedEvents != s_droppedMarked);
    if (!s_clearPending && !ringPending) return;

    // A log download can hold this lock. Try again on the next web tick so
    // the flash-write guard does not block START while waiting for a reader.
    if (_mutex && xSemaphoreTake(_mutex, 0) != pdTRUE) return;
    if (s_activeRawDownloads > 0) {
        if (_mutex) xSemaphoreGive(_mutex);
        return;
    }

    portENTER_CRITICAL(&s_ringMux);
    s_drainActive = true;
    portEXIT_CRITICAL(&s_ringMux);

    if (s_clearPending) {
        const bool removed = !LittleFS.exists(PATH) ||
            (LittleFS.remove(PATH) && !LittleFS.exists(PATH));
        if (!removed) {
            // Keep the clear request pending and preserve post-clear events in
            // RAM. Appending them to the old file would cross the boundary
            // the operator explicitly requested.
            lastFailedDrainMs = millis();
            s_lastError = 4;
            portENTER_CRITICAL(&s_ringMux);
            s_drainActive = false;
            portEXIT_CRITICAL(&s_ringMux);
            if (_mutex) xSemaphoreGive(_mutex);
            return;
        }
        s_lineCount = 0;
        s_clearPending = false;
    }

    _drainRingLocked();
    if (s_lastError) lastFailedDrainMs = millis();
    portENTER_CRITICAL(&s_ringMux);
    s_drainActive = false;
    portEXIT_CRITICAL(&s_ringMux);
    if (_mutex) xSemaphoreGive(_mutex);
}

// ── Private ───────────────────────────────────────────────────

void FlightRecorder::_append(const char* eventJson) {
    // Queue only — no LittleFS access here. Flash writes happen on Core 0 in
    // runEviction(), and only after the ECU reaches STANDBY/FAULT. A flash
    // program/erase suspends both cores and can otherwise delay safety checks.
    // Multiple producers reach this (Core 1 ECU loop, Core-0 config-change /
    // load-warning logging), so slot claim + copy + head advance must be
    // atomic. The bounded <500-byte copy keeps the critical section a few µs.
    portENTER_CRITICAL(&s_ringMux);
    uint32_t overwritten = 0;
    const size_t length = strnlen(eventJson, RING_SLOT_LEN);
    if (length == RING_SLOT_LEN || !s_ring.push(eventJson, length, !s_drainActive, overwritten))
        s_droppedEvents = s_droppedEvents + 1;
    else
        s_droppedEvents = s_droppedEvents + overwritten;
    portEXIT_CRITICAL(&s_ringMux);
}

uint32_t FlightRecorder::_uptimeSec() {
    return (uint32_t)(millis() / 1000);
}
