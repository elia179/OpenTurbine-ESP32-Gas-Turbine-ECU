#include "SessionLogger.h"
#include "SessionCapture.h"
#include "SessionMemory.h"
#include "SessionArchivePlan.h"
#include "EventLogSpace.h"
#include "FlightRecorder.h"
#include "ByteRecordRing.h"
#include "../hal/actuators/RelayDemand.h"
#include "SessionFiles.h"
#include "Config.h"
#include "HardwareConfig.h"
#include "../engine/EngineData.h"
#include "../engine/Types.h"
#include <LittleFS.h>
#include <Arduino.h>
#include <atomic>
#include <climits>
#include <cctype>
#include <cstring>
#include <freertos/FreeRTOS.h>
#include <cstdlib>
#include <esp_heap_caps.h>
#if defined(OT_QUAD_PSRAM)
#include <esp_psram.h>
#endif

// ── Row snapshot passed through the inter-core ring ─────────
// Plain-old-data struct — Core 1 fills it, Core 0 writes it.
using SessionRow = SessionCapture::Row<Config::MAX_SESSION_REGISTRY_INPUTS>;
static_assert(Config::MAX_SESSION_REGISTRY_INPUTS < 32, "Registry capture uses a 32-bit layout mask");

static File              _file;
static std::atomic<int>  _writingSession{0};
static volatile bool     _open      = false;
static volatile bool     _acceptRows = false;
static uint32_t          _lastMs    = 0;
static uint32_t          _rowCount  = 0;
static volatile uint32_t _droppedRows = 0;
static volatile bool     _healthy = true;
static volatile uint8_t  _errorCode = 0;
static uint32_t          _evictionCount = 0;
static uint32_t          _lastEvictedSession = 0;
static char              _currentPath[40] = {};
static uint8_t*          _rowStorage = nullptr;
static ByteRecordRing    _rowRing(nullptr, 0);
static portMUX_TYPE      _rowMux = portMUX_INITIALIZER_UNLOCKED;
static constexpr size_t PACKED_ROW_BYTES = 2*sizeof(SessionRow);

static uint32_t _queuedRowCount() {
    portENTER_CRITICAL(&_rowMux);
    const uint32_t count = _rowRing.count();
    portEXIT_CRITICAL(&_rowMux);
    return count;
}
static void _releaseCaptureStorage() {
    portENTER_CRITICAL(&_rowMux);
    uint8_t* storage = _rowStorage;
    _rowStorage = nullptr;
    _rowRing.attach(nullptr, 0);
    portEXIT_CRITICAL(&_rowMux);
    std::free(storage);
}
static volatile bool     _startPending = false;
static volatile bool     _endPending   = false;
#if defined(OT_PLATFORM_ESP32S3)
static constexpr size_t  SESSION_MAX_RESERVE_BYTES = 150 * 1024;
#else
// Full restores release the upload before writing the candidate and only
// stage settings. Keep the space of the largest save (EventLogSpace) plus one
// 4 KiB block, so Classic with a large setup still has room for a run log.
static constexpr size_t  SESSION_MAX_RESERVE_BYTES = EventLogSpace::SAVE_HEADROOM_BYTES + 4 * 1024;
#endif
static constexpr size_t  SESSION_MIN_RESERVE_BYTES = 32 * 1024;
static constexpr uint32_t SESSION_FREE_CHECK_MS = 5000;
static uint32_t          _lastFreeCheckMs = 0;
static bool              _lowSpaceDropActive = false;
static bool              _freeCheckDue = false;
static constexpr uint32_t SESSION_FLUSH_MS = 5000;
static uint32_t          _lastFlushMs = 0;
// Retain the original worst-case byte budget, but spend it only on selected
// fields. This remains the fallback budget on boards without usable PSRAM.
static constexpr size_t SESSION_QUEUE_BYTES = 64 * sizeof(SessionCapture::Row<ChannelRegistry::MAX_INPUT_CHANNELS>);
static size_t _allocatedBytes = 0;
static bool _externalStorage = false;
static SessionArchivePlan _archivePlan;
static bool _archivePlanning = false;
static bool _archivePrepared = false;
static size_t _archiveSpace = 0;
static SessionCapture::Layout _captureLayout;
static uint32_t _captureMask = 0;
static uint32_t _captureIntervalMs = 1000;
static uint32_t _queueCapacity = 0;
static bool _capturedGlowRelay = false;
static uint8_t _registryCaptureSources[Config::MAX_SESSION_REGISTRY_INPUTS];
static uint8_t _registryCaptureCount = 0;

static uint8_t _configuredRegistrySources(uint8_t* handles = nullptr) {
    const auto& registry = HardwareConfig::channelRegistry;
    uint8_t count = 0;
    for (uint8_t selected = 0; selected < Config::sessionRegistryInputCount; ++selected) {
        const char* id = Config::sessionRegistryInputIds[selected];
        const bool current = id[0] == '@';
        const auto* channel = registry.find(id + current, current ? ChannelRegistry::Output : ChannelRegistry::Input);
        if (!channel) continue;
        uint8_t handle;
        if (current) {
            handle = ChannelRegistry::OUTPUT_ACTUATOR_BASE + (channel - registry.outputs);
            if (!registry.outputCurrentSensorAvailable(handle)) continue;
        } else {
            if (!ChannelRegistry::sessionLogUnitSuffix(*channel)) continue;
            handle = ChannelRegistry::INPUT_SENSOR_BASE + (channel - registry.inputs);
        }
        if (handles) handles[count] = handle;
        ++count;
    }
    return count;
}

static bool _prepareCaptureLayout() {
    const bool valid = SessionCapture::configure<Config, Config::MAX_SESSION_REGISTRY_INPUTS>(
        _captureLayout, _captureMask, (1UL << _registryCaptureCount) - 1);
    return valid && _captureLayout.maxBytes() <= PACKED_ROW_BYTES &&
        SESSION_QUEUE_BYTES / _captureLayout.storedBytes() > 0;
}

static bool _receiveRow(SessionRow& row) {
    char packed[PACKED_ROW_BYTES+1];
    portENTER_CRITICAL(&_rowMux);
    const size_t bytes = _rowRing.frontSize();
    const bool received = _rowRing.peek(packed, sizeof(packed));
    if (received) _rowRing.pop();
    portEXIT_CRITICAL(&_rowMux);
    if (!received) return false;
    if (!_captureLayout.unpack(packed, bytes, &row)) {
        _droppedRows = _droppedRows + 1; _healthy = false; _errorCode = 4;
        return false;
    }
    row.mask = _captureMask;
    return true;
}

static void _printCsvHeaderToken(const char* text) {
    if (!text) return;
    for (const char* p = text; *p; ++p) {
        const char c = *p;
        _file.print((isalnum((unsigned char)c) || c == '_') ? c : '_');
    }
}

const char* SessionLogger::currentPath() {
    // Do not advertise a file to the async HTTP task until the STANDBY
    // persistence path has finished writing and closing it.
    return (_acceptRows || _startPending || _endPending || _open) ? "" : _currentPath;
}

bool SessionLogger::isWritingSession(int run) {
    return run > 0 && _writingSession.load() == run;
}

uint32_t SessionLogger::droppedRows() { return _droppedRows; }
uint32_t SessionLogger::queuedRows() {
    return _queuedRowCount();
}
static bool _hasCapturedLayout() { return _acceptRows || _startPending || _endPending || _open; }
uint32_t SessionLogger::sampleBytes() {
    if (_hasCapturedLayout()) return _captureLayout.storedBytes();
    const uint32_t selected = (1UL << _configuredRegistrySources()) - 1;
    if (!Config::sessionLogMask && !selected) return 0;
    SessionCapture::Layout preview;
    return SessionCapture::configure<Config, Config::MAX_SESSION_REGISTRY_INPUTS>(
        preview, Config::sessionLogMask, selected) ? preview.storedBytes() : 0;
}
SessionLogger::FieldStorage SessionLogger::fieldStorage(uint32_t mask) {
    SessionCapture::Layout layout;
    if (!SessionCapture::configure<Config, Config::MAX_SESSION_REGISTRY_INPUTS>(layout,mask,0)) return {};
    return {static_cast<uint16_t>(layout.bytes()-sizeof(uint32_t)),layout.hasScaledFields()};
}
static size_t _externalBudget() {
#if defined(OT_QUAD_PSRAM)
    if (psramFound() && SessionMemory::supportedExternalSize(esp_psram_get_size()))
        return SessionMemory::externalBudget(
        heap_caps_get_free_size(MALLOC_CAP_SPIRAM | MALLOC_CAP_8BIT),
        heap_caps_get_largest_free_block(MALLOC_CAP_SPIRAM | MALLOC_CAP_8BIT),
        SESSION_QUEUE_BYTES);
#endif
    return 0;
}
size_t SessionLogger::storageBudget() {
    if (_hasCapturedLayout()) return _allocatedBytes;
    const size_t external = _externalBudget();
    return external ? external : SESSION_QUEUE_BYTES;
}
bool SessionLogger::externalStorage() {
    return _hasCapturedLayout() ? _externalStorage : _externalBudget() > 0;
}
uint32_t SessionLogger::capacityRows() {
    if (_hasCapturedLayout()) return _queueCapacity;
    const uint32_t bytes = sampleBytes();
    return bytes ? storageBudget() / bytes : 0;
}
uint32_t SessionLogger::captureIntervalMs() {
    return _hasCapturedLayout() ? _captureIntervalMs :
        (Config::sessionLogIntervalMs > 0 ? Config::sessionLogIntervalMs : 500);
}
uint32_t SessionLogger::evictionCount() { return _evictionCount; }
uint32_t SessionLogger::lastEvictedSession() { return _lastEvictedSession; }
size_t SessionLogger::freeBytes() { return LittleFS.totalBytes() - LittleFS.usedBytes(); }
static size_t _sessionReserveBytes() {
    // Keep one eighth where the target has room, bounded to retain useful
    // configuration/restore headroom without disabling the Classic recorder.
    const size_t proportional = LittleFS.totalBytes() / 8U;
    return min(SESSION_MAX_RESERVE_BYTES,
               max(SESSION_MIN_RESERVE_BYTES, proportional));
}

size_t SessionLogger::reserveBytes() { return _sessionReserveBytes(); }
size_t SessionLogger::eventLogLimit() {
#if defined(OT_PLATFORM_ESP32)
    if (Config::sessionLogMask || _configuredRegistrySources()) return EventLogSpace::SHARED_LOG_BYTES;
#endif
    return EventLogSpace::UNLIMITED;
}
// What a run log leaves free besides the reserve: the event log's growth, the
// CSV header already in the file and the filesystem's own bytes per block.
static size_t _sessionOverhead() {
    File events = LittleFS.open(FlightRecorder::PATH, "r");
    const size_t eventBytes = events ? events.size() : 0;
    if (events) events.close();
    return EventLogSpace::growth(SessionLogger::eventLogLimit(), eventBytes) + _file.position() + 256;
}
static size_t _sessionSpace() {
    const size_t free = SessionLogger::freeBytes(), reserved = _sessionReserveBytes() + _sessionOverhead();
    return free > reserved ? free - reserved : 0;
}
bool SessionLogger::healthy() { return _healthy; }
uint8_t SessionLogger::errorCode() { return _errorCode; }
bool SessionLogger::captureActive() { return _acceptRows; }
uint32_t SessionLogger::configuredMask() { return Config::sessionLogMask; }

static void _evictOldSessions(size_t extraBytes=0);
void SessionLogger::makeRoomForEvents(){ _evictOldSessions(500); }

static const char* _modeStr(uint8_t m) {
    switch ((SysMode)m) {
        case SysMode::STANDBY:  return "STANDBY";
        case SysMode::STARTUP:  return "STARTUP";
        case SysMode::RUNNING:  return "RUNNING";
        case SysMode::SHUTDOWN: return "SHUTDOWN";
        case SysMode::FAULT:    return "FAULT";
        default:                return "?";
    }
}

static uint8_t _csvColumnCount(uint32_t mask) {
    uint8_t count = 1; // t_ms
    if (mask & Config::SLOG_MODE)       count += 1;
    if (mask & Config::SLOG_N1)         count += 1;
    if (mask & Config::SLOG_N2)         count += 1;
    if (mask & Config::SLOG_TOT)        count += 1;
    if (mask & Config::SLOG_TIT)        count += 1;
    if (mask & Config::SLOG_OIL_TEMP)   count += 1;
    if (mask & Config::SLOG_OIL)        count += 1;
    if (mask & Config::SLOG_P1)         count += 1;
    if (mask & Config::SLOG_P2)         count += 1;
    if (mask & Config::SLOG_THR)        count += 1;
    if (mask & Config::SLOG_BATT)       count += 1;
    if (mask & Config::SLOG_FUEL_PRESS) count += 1;
    if (mask & Config::SLOG_FUEL_FLOW)  count += 1;
    if (mask & Config::SLOG_GLOW)       count += 1;
    if (mask & Config::SLOG_WET_GLOW)   count += 1;
    if (mask & Config::SLOG_GLOW_CURRENT) count += 1;
    if (mask & Config::SLOG_IGN_CURRENT)  count += 1;
    if (mask & Config::SLOG_IGN2_CURRENT) count += 1;
    if (mask & Config::SLOG_OIL_CURRENT)  count += 1;
    if (mask & Config::SLOG_FP2)        count += 1;
    if (mask & Config::SLOG_AB)         count += 9;
    if (mask & Config::SLOG_PROP)       count += 1;
    if (mask & Config::SLOG_OIL_PCT)    count += 1;
    if (mask & Config::SLOG_LOOP)       count += 5;
    if (mask & Config::SLOG_TORQUE)     count += 2;
    if (mask & Config::SLOG_THRUST)     count += 1;
    if (mask & Config::SLOG_STARTER)    count += 1;
    count += _registryCaptureCount;
    return count;
}

// ── Write one queued row to the open file (Core 0 only) ──────
static char r[768];
static size_t _formatRow(const SessionRow& row) {
    uint32_t mask = row.mask;
    int n = snprintf(r, sizeof(r), "%lu", (unsigned long)row.t_ms);
    bool rowComplete = n >= 0 && n < (int)sizeof(r);

    #define APPEND_ROW_FIELD(...) do { \
        if (rowComplete) { \
            const size_t available = sizeof(r) - (size_t)n; \
            const int wrote = snprintf(r + n, available, __VA_ARGS__); \
            if (wrote < 0 || (size_t)wrote >= available) rowComplete = false; \
            else n += wrote; \
        } \
    } while (0)
    #define APPEND_FINITE_FIELD(format, value) do { \
        if (isfinite(value)) APPEND_ROW_FIELD(format, (double)(value)); \
        else APPEND_ROW_FIELD(","); \
    } while (0)

    if (mask & Config::SLOG_MODE)       APPEND_ROW_FIELD(",%s",  _modeStr(row.sysMode));
    if (mask & Config::SLOG_N1)         APPEND_FINITE_FIELD(",%.0f", row.n1);
    if (mask & Config::SLOG_N2)         APPEND_FINITE_FIELD(",%.0f", row.n2);
    if (mask & Config::SLOG_TOT)        APPEND_FINITE_FIELD(",%.1f", row.tot);
    if (mask & Config::SLOG_TIT)        APPEND_FINITE_FIELD(",%.1f", row.tit);
    if (mask & Config::SLOG_OIL_TEMP)   APPEND_FINITE_FIELD(",%.1f", row.oilTemp);
    if (mask & Config::SLOG_OIL)        APPEND_FINITE_FIELD(",%.2f", row.oilPressure);
    if (mask & Config::SLOG_P1)         APPEND_FINITE_FIELD(",%.2f", row.p1);
    if (mask & Config::SLOG_P2)         APPEND_FINITE_FIELD(",%.2f", row.p2);
    if (mask & Config::SLOG_THR)        APPEND_ROW_FIELD(",%.1f",(double)(row.throttleDemand * 100.0f));
    if (mask & Config::SLOG_BATT)       APPEND_FINITE_FIELD(",%.2f", row.battVoltage);
    if (mask & Config::SLOG_FUEL_PRESS) APPEND_FINITE_FIELD(",%.2f", row.fuelPressure);
    if (mask & Config::SLOG_FUEL_FLOW)  APPEND_FINITE_FIELD(",%.3f", row.fuelFlow);
    if (mask & Config::SLOG_GLOW) {
        const float glowPct = _capturedGlowRelay
            ? (RelayDemand::requested(row.glowPlugDemand) ? 100.0f : 0.0f)
            : (row.glowPlugDemand * 100.0f);
        APPEND_ROW_FIELD(",%.0f", (double)glowPct);
    }
    if (mask & Config::SLOG_WET_GLOW)   APPEND_ROW_FIELD(",%.0f",(double)(row.wetGlowFuelDemand * 100.0f));
    if (mask & Config::SLOG_GLOW_CURRENT) APPEND_FINITE_FIELD(",%.2f", row.glowCurrentAmps);
    if (mask & Config::SLOG_IGN_CURRENT)  APPEND_FINITE_FIELD(",%.2f", row.igniterCurrentAmps);
    if (mask & Config::SLOG_IGN2_CURRENT) APPEND_FINITE_FIELD(",%.2f", row.igniter2CurrentAmps);
    if (mask & Config::SLOG_OIL_CURRENT)  APPEND_FINITE_FIELD(",%.2f", row.oilPumpCurrentAmps);
    if (mask & Config::SLOG_FP2)        APPEND_ROW_FIELD(",%.1f",(double)(row.fuelPump2Demand * 100.0f));
    if (mask & Config::SLOG_AB)         APPEND_ROW_FIELD(",%d,%d,%.1f,%.1f,%d,%d,%d,%d,%lu",
                                                         row.abMode,
                                                         row.abFlameOn ? 1 : 0,
                                                         (double)(row.abPumpDemand * 100.0f),
                                                         (double)(row.abFuelOffset * 100.0f),
                                                         row.abRequest ? 1 : 0,
                                                         row.abPermitted ? 1 : 0,
                                                         row.abExecuting ? 1 : 0,
                                                         row.abEvidence ? 1 : 0,
                                                         (unsigned long)row.abUnconfirmedFuelMs);
    if (mask & Config::SLOG_PROP)       APPEND_ROW_FIELD(",%.1f",(double)(row.propPitchDemand * 100.0f));
    if (mask & Config::SLOG_OIL_PCT)    APPEND_ROW_FIELD(",%.1f",(double)row.oilPumpPct);
    if (mask & Config::SLOG_LOOP)       APPEND_ROW_FIELD(",%.1f,%.3f,%.3f,%.3f,%lu",
                                                         (double)row.loopHz,
                                                         (double)row.loopPeriodMaxMs,
                                                         (double)row.loopExecAvgMs,
                                                         (double)row.loopExecMaxMs,
                                                         (unsigned long)row.loopOverrunCount);
    if (mask & Config::SLOG_TORQUE) {
        APPEND_FINITE_FIELD(",%.2f", row.torque);
        APPEND_FINITE_FIELD(",%.1f", row.shaftPower);
    }
    if (mask & Config::SLOG_THRUST)     APPEND_FINITE_FIELD(",%.2f", row.thrust);
    if (mask & Config::SLOG_STARTER)    APPEND_ROW_FIELD(",%.1f",
                                                         (double)(row.starterDemand * 100.0f));
    for (uint8_t i = 0; i < _registryCaptureCount; ++i)
        APPEND_FINITE_FIELD(",%.4f", row.registryInputs[i]);

    #undef APPEND_FINITE_FIELD
    #undef APPEND_ROW_FIELD

    if (!rowComplete) {
        // Never persist a short CSV row whose values have shifted into the
        // wrong columns. Legal calibration ranges are intentionally broad;
        // if their rendered values exceed this bounded maintenance buffer,
        // report the loss through the existing backlog/degraded health path.
        return 0;
    }
    r[sizeof(r) - 1] = 0;
    return (size_t)n;
}

static size_t _writeRow(const SessionRow& row) {
    const size_t length = _formatRow(row);
    if (!length) {
        _droppedRows = _droppedRows + 1;
        _healthy = false;
        _errorCode = 4;
        return 0;
    }
    const uint32_t nowMs = millis();
    // Each free-space count reads the whole filesystem, about 0.3 s on Classic.
    // Count once per interval, not per row: live values wait for this task.
    if (_freeCheckDue || nowMs - _lastFreeCheckMs >= SESSION_FREE_CHECK_MS) {
        _freeCheckDue = false;
        _lowSpaceDropActive = SessionLogger::freeBytes() < _sessionReserveBytes();
        if (_lowSpaceDropActive) {
            _evictOldSessions();
            _lowSpaceDropActive = SessionLogger::freeBytes() < _sessionReserveBytes();
        }
        _lastFreeCheckMs = millis();
    }
    if (_lowSpaceDropActive) {
        _droppedRows = _droppedRows + 1;
        _healthy = false;
        _errorCode = 5;
        return length + 2;
    }
    if (_file.println(r) != length + 2) {
        _droppedRows = _droppedRows + 1;
        _healthy = false;
        _errorCode = 6;
        // Drop rows until the next interval, when space is counted again.
        _lowSpaceDropActive = true;
        return length + 2;
    }
    _rowCount++;
    return length + 2;
}

// ── One-time init ─────────────────────────────────────────────
bool SessionLogger::begin() {
    if (!LittleFS.exists("/logs")) LittleFS.mkdir("/logs");
    // Most ECUs ship with session capture disabled. Reserving the complete
    // 64-row queue here cost a Classic roughly 14 KiB for the entire uptime,
    // including configuration saves that benefit most from contiguous heap.
    // Allocate only when a selected channel makes a session useful. Logging
    // remains non-interlocking: an allocation failure is reported through its
    // health fields without preventing START or engine control.
    _healthy = true;
    _errorCode = 0;
    return true;
}

// ── Evict oldest session files if flash is low ────────────────
static void _evictOldSessions(size_t extraBytes) {
    while (LittleFS.totalBytes() - LittleFS.usedBytes() < _sessionReserveBytes()+extraBytes) {
        File dir = LittleFS.open("/logs");
        if (!dir) break;

        int  oldest     = INT_MAX;
        char oldestPath[40] = {};
        bool sawCurrent = false;
        File entry = dir.openNextFile();
        while (entry) {
            int num = -1;
            // entry.name() may return the full path or just the basename.
            if (SessionFiles::parseRunNumber(entry.name(), num)) {
                char candidate[40];
                snprintf(candidate, sizeof(candidate), "/logs/session_%d.csv", num);
                if (_open && strcmp(candidate, _currentPath) == 0) {
                    sawCurrent = true;
                } else if (num < oldest) {
                    oldest = num;
                    strncpy(oldestPath, candidate, sizeof(oldestPath) - 1);
                    oldestPath[sizeof(oldestPath) - 1] = '\0';
                }
            }
            entry.close();
            entry = dir.openNextFile();
        }
        dir.close();

        if (oldest == INT_MAX) {
            if (sawCurrent) Serial.println("[Session] Flash low; active log only");
            break;
        }
        if (!LittleFS.remove(oldestPath)) {
            // remove() fails while the file is held open (e.g. an active
            // /api/session/log download) — bail out instead of re-selecting
            // the same file forever; rows are dropped and counted until the
            // next eviction attempt succeeds.
            Serial.printf("[Session] Evict busy %s; retry\n", oldestPath);
            break;
        }
        _evictionCount++;
        _lastEvictedSession = (uint32_t)oldest;
        Serial.printf("[Session] Evicted %s; flash low\n", oldestPath);
    }
}

// ── Core 0 lifecycle work requested by ECU transitions ───────
static void _openSession() {
    if (_open) {
        _acceptRows = false;
        _open = false;
        _file.flush();
        _file.close();
    }

    _evictOldSessions();

    uint32_t highestStored = 0;
    File dir = LittleFS.open("/logs");
    if (dir) {
        File entry = dir.openNextFile();
        while (entry) {
            int num = -1;
            if (SessionFiles::parseRunNumber(entry.name(), num) && num > 0)
                highestStored = max(highestStored, (uint32_t)num);
            entry.close();
            entry = dir.openNextFile();
        }
        dir.close();
    }
    uint32_t run = 0;
    if (!SessionFiles::nextSessionNumber(Config::startAttemptCount,
                                         highestStored, run)) {
        _currentPath[0] = '\0';
        _healthy = false;
        _errorCode = 7;
        Serial.println("[Session] Identity exhausted");
        return;
    }
    snprintf(_currentPath, sizeof(_currentPath), "/logs/session_%lu.csv", (unsigned long)run);

    _writingSession.store(static_cast<int>(run));
    _file = LittleFS.open(_currentPath, "w");
    if (!_file) {
        _writingSession.store(0);
        Serial.printf("[Session] Create failed: %s\n", _currentPath);
        _currentPath[0] = '\0';
        _healthy = false;
        _errorCode = 2;
        return;
    }
    _file.setBufferSize(512);

    uint32_t mask = _captureMask;
    _file.print("t_ms");
    if (mask & Config::SLOG_MODE)       _file.print(",mode");
    if (mask & Config::SLOG_N1)         _file.print(",n1_rpm");
    if (mask & Config::SLOG_N2)         _file.print(",n2_rpm");
    if (mask & Config::SLOG_TOT)        _file.print(",tot_c");
    if (mask & Config::SLOG_TIT)        _file.print(",tit_c");
    if (mask & Config::SLOG_OIL_TEMP)   _file.print(",oil_temp_c");
    if (mask & Config::SLOG_OIL)        _file.print(",oil_bar");
    if (mask & Config::SLOG_P1)         _file.print(",p1_bar");
    if (mask & Config::SLOG_P2)         _file.print(",p2_bar");
    if (mask & Config::SLOG_THR)        _file.print(",thr_pct");
    if (mask & Config::SLOG_BATT)       _file.print(",batt_v");
    if (mask & Config::SLOG_FUEL_PRESS) _file.print(",fuel_press_bar");
    if (mask & Config::SLOG_FUEL_FLOW)  _file.print(",fuel_flow");
    if (mask & Config::SLOG_GLOW)       _file.print(",glow_pct");
    if (mask & Config::SLOG_WET_GLOW)   _file.print(",wet_glow_fuel_pct");
    if (mask & Config::SLOG_GLOW_CURRENT) _file.print(",glow_current_a");
    if (mask & Config::SLOG_IGN_CURRENT)  _file.print(",ign_current_a");
    if (mask & Config::SLOG_IGN2_CURRENT) _file.print(",ign2_current_a");
    if (mask & Config::SLOG_OIL_CURRENT)  _file.print(",oil_current_a");
    if (mask & Config::SLOG_FP2)        _file.print(",fp2_pct");
    if (mask & Config::SLOG_AB)         _file.print(",ab_mode,ab_flame,ab_pump_pct,ab_offset_pct,ab_request,ab_permitted,ab_executing,ab_evidence,ab_unconfirmed_fuel_ms");
    if (mask & Config::SLOG_PROP)       _file.print(",prop_pct");
    if (mask & Config::SLOG_OIL_PCT)    _file.print(",oil_pump_pct");
    if (mask & Config::SLOG_LOOP)       _file.print(",loop_hz,loop_period_max_ms,loop_exec_avg_ms,loop_exec_max_ms,loop_overrun_count");
    if (mask & Config::SLOG_TORQUE)     _file.print(",torque_nm,shaft_power_w");
    if (mask & Config::SLOG_THRUST)     _file.print(",thrust_n");
    if (mask & Config::SLOG_STARTER)    _file.print(",starter_pct");
    for (uint8_t i = 0; i < _registryCaptureCount; ++i) {
        const uint8_t handle = _registryCaptureSources[i];
        const bool current = ChannelRegistry::isOutputCurrentSensor(handle);
        const auto& registry = HardwareConfig::channelRegistry;
        const auto& channel = current ? registry.outputs[ChannelRegistry::outputIndexFromActuator(handle)] :
                                       registry.inputs[ChannelRegistry::inputIndexFromSensor(handle)];
        _file.print(",sensor_");
        _printCsvHeaderToken(channel.name[0] ? channel.name : channel.id);
        if (current) _file.print("_current");
        _file.print("__");
        _printCsvHeaderToken(channel.id);
        _file.print("_");
        const char* unit = current ? "a" : ChannelRegistry::sessionLogUnitSuffix(channel);
        _file.print(unit ? unit : "value");
    }
    if (_file.println() == 0) {
        Serial.printf("[Session] CSV header failed: %s\n", _currentPath);
        _file.close();
        _writingSession.store(0);
        _currentPath[0] = '\0';
        _droppedRows = _droppedRows + 1;
        _healthy = false;
        _errorCode = 3;
        return;
    }
    _healthy = _droppedRows == 0;
    _errorCode = _healthy ? 0 : 4;
    _freeCheckDue = true;
    _lowSpaceDropActive = false;
    _lastFlushMs = millis();
    _open     = true;
    Serial.printf("[Session] Started: %u columns -> %s\n",
        (unsigned)_csvColumnCount(mask), _currentPath);
}

static void _closeSession() {
    if (!_open) {
        // A failed open still leaves the capture queue allocated. Nothing can
        // consume it now, so return that memory to the Classic immediately.
        _releaseCaptureStorage();
        return;
    }
    _acceptRows = false;

    // drainQueue() has already persisted all rows in bounded batches. Never
    // flush a longer packed backlog in one blocking web-task operation.
    _file.flush();
    _file.close();
    _open = false;
    _writingSession.store(0);
    Serial.printf("[Session] Ended: %u rows\n", (unsigned)_rowCount);
    // The queue is useful only while a run is being captured. Keeping its
    // worst-case row storage for the entire uptime cost a Classic about
    // 14 KiB precisely when the UI and configuration saves need heap most.
    _releaseCaptureStorage();
}

// ── Core 1: snapshot sensor state → queue (no file I/O) ──────
void SessionLogger::startSession() {
    _acceptRows = false;
    if (_startPending || _endPending || _open) {
        // A very fast restart can beat the Core-0 standby flush. Never reset
        // the queue and destroy the preceding run's evidence. Logging is not
        // an engine interlock, so preserve the old session and visibly skip
        // only this overlapping capture rather than blocking START.
        _droppedRows = _droppedRows + 1;
        _healthy = false;
        _errorCode = 4;
        return;
    }
    _registryCaptureCount = _configuredRegistrySources(_registryCaptureSources);
    // An empty field selection would otherwise create timestamp-only files and
    // periodically flush LittleFS during every run. Besides wasting flash,
    // those flushes can stall the ESP32 Wi-Fi task for hundreds of
    // milliseconds. Treat "no fields selected" as logging disabled.
    if (Config::sessionLogMask == 0 && _registryCaptureCount == 0) {
        _startPending = false;
        if (_open) _endPending = true;
        return;
    }
    _captureMask = Config::sessionLogMask;
    _capturedGlowRelay = HardwareConfig::glowPlugOutputType == 1;
    _captureIntervalMs = Config::sessionLogIntervalMs > 0 ? Config::sessionLogIntervalMs : 500;
    _currentPath[0] = 0;
    _droppedRows = 0;
    if (!_prepareCaptureLayout()) {
        _healthy = false;
        _errorCode = 8;
        return;
    }
    _releaseCaptureStorage();
    _allocatedBytes = 0;
    _externalStorage = false;
    _archivePlanning = false;
    _archivePrepared = false;
    // Allocate once per run; never resize or touch the heap in tick().
    // Try smaller external blocks if availability changed since the estimate.
    for (size_t bytes = _externalBudget(); bytes >= SESSION_QUEUE_BYTES && bytes; bytes /= 2) {
        _rowStorage = static_cast<uint8_t*>(heap_caps_malloc(bytes, MALLOC_CAP_SPIRAM | MALLOC_CAP_8BIT));
        if (_rowStorage) { _allocatedBytes = bytes; _externalStorage = true; break; }
    }
    if (!_rowStorage) {
        _rowStorage = SessionMemory::allocateInternal(SESSION_QUEUE_BYTES, _allocatedBytes, [](size_t bytes) {
            return static_cast<uint8_t*>(heap_caps_malloc(bytes, MALLOC_CAP_INTERNAL | MALLOC_CAP_8BIT));
        });
    }
    if (!_rowStorage) {
        _startPending = false;
        _healthy = false;
        _errorCode = 1;
        return;
    }
    _queueCapacity = _allocatedBytes / _captureLayout.storedBytes();
    portENTER_CRITICAL(&_rowMux);
    _rowRing.attach(_rowStorage, _allocatedBytes, _captureLayout.hasScaledFields() ? 0 : _captureLayout.bytes());
    portEXIT_CRITICAL(&_rowMux);
    _rowCount = 0;
    _healthy = true;
    _errorCode = 0;
    _lastMs = millis() - _captureIntervalMs; // first tick, even on a short abort
    _startPending = true;
    _endPending = false;
    _acceptRows = true;
}

void SessionLogger::endSession() {
    _acceptRows = false;
    _endPending = true;
}

void SessionLogger::tick() {
    if (!_acceptRows || !_rowStorage) return;

    uint32_t now      = millis();
    uint32_t interval = _captureIntervalMs;
    if (now - _lastMs < interval) return;
    _lastMs = now;

    auto&    ed   = EngineData::instance();
    uint32_t mask = _captureMask;

    SessionRow row{};
    row.t_ms            = now;
    row.mask            = mask;
    row.n1              = HardwareConfig::hasN1Rpm && ed.n1Healthy ? ed.n1Rpm : NAN;
    row.n2              = HardwareConfig::hasN2Rpm && ed.n2Healthy ? ed.n2Rpm : NAN;
    row.tot             = HardwareConfig::hasTot && ed.totHealthy ? ed.tot : NAN;
    row.tit             = HardwareConfig::hasTit && ed.titHealthy ? ed.tit : NAN;
    row.oilTemp         = HardwareConfig::hasOilTemp && ed.oilTempHealthy ? ed.oilTemp : NAN;
    row.oilPressure     = HardwareConfig::hasOilPress && ed.oilHealthy ? ed.oilPressure : NAN;
    row.p1              = HardwareConfig::hasP1 && ed.p1Healthy ? ed.p1 : NAN;
    row.p2              = HardwareConfig::hasP2 && ed.p2Healthy ? ed.p2 : NAN;
    row.throttleDemand  = ed.throttleDemand;
    row.battVoltage     = HardwareConfig::hasBattVoltage && ed.battHealthy ? ed.battVoltage : NAN;
    row.fuelPressure    = HardwareConfig::hasFuelPress && ed.fuelPressHealthy ? ed.fuelPressure : NAN;
    row.fuelFlow        = HardwareConfig::hasFuelFlow && ed.fuelFlowHealthy ? ed.fuelFlow : NAN;
    const bool torqueAvailable = HardwareConfig::hasTorque && ed.torqueHealthy;
    row.torque          = torqueAvailable ? ed.torque : NAN;
    row.shaftPower      = torqueAvailable ? ed.turboPower : NAN;
    row.thrust          = HardwareConfig::hasThrust && ed.thrustHealthy ? ed.thrust : NAN;
    row.starterDemand   = ed.starterDemand;
    row.glowPlugDemand  = ed.glowPlugDemand;
    row.wetGlowFuelDemand = ed.wetGlowFuelDemand;
    row.glowCurrentAmps = ed.glowCurrentHealthy ? ed.glowCurrentAmps : NAN;
    row.igniterCurrentAmps = ed.igniterCurrentHealthy ? ed.igniterCurrentAmps : NAN;
    row.igniter2CurrentAmps = ed.igniter2CurrentHealthy ? ed.igniter2CurrentAmps : NAN;
    row.oilPumpCurrentAmps = ed.oilPumpCurrentHealthy ? ed.oilPumpCurrentAmps : NAN;
    row.fuelPump2Demand = ed.fuelPump2Demand;
    row.propPitchDemand = ed.propPitchDemand;
    row.oilPumpPct      = ed.oilPumpPct;
    row.abPumpDemand    = ed.abPumpDemand;
    row.abFuelOffset    = ed.abFuelOffset;
    row.loopHz          = ed.loopHz;
    row.loopPeriodMaxMs = ed.loopPeriodMaxMs;
    row.loopExecAvgMs   = ed.loopExecAvgMs;
    row.loopExecMaxMs   = ed.loopExecMaxMs;
    row.loopOverrunCount = ed.loopOverrunCount;
    row.abMode          = (int)ed.abMode;
    row.abFlameOn       = ed.abFlameOn;
    row.abRequest       = ed.abTriggerActive;
    row.abPermitted     = ed.abPermitted;
    row.abExecuting     = ed.abExecutionActive;
    row.abEvidence      = ed.abEvidenceValid;
    row.abUnconfirmedFuelMs = ed.abFirstFuelMs && !ed.abConfirmedMs ? millis() - ed.abFirstFuelMs : 0;
    row.sysMode         = (uint8_t)ed.mode;
    for (uint8_t i = 0; i < _registryCaptureCount; ++i) {
        const uint8_t handle = _registryCaptureSources[i];
        if (ChannelRegistry::isOutputCurrentSensor(handle)) {
            const uint8_t index = ChannelRegistry::outputIndexFromActuator(handle);
            row.registryInputs[i] = ed.registryOutputCurrentHealthy[index] ? ed.registryOutputCurrentAmps[index] : NAN;
        } else {
            const uint8_t index = ChannelRegistry::inputIndexFromSensor(handle);
            row.registryInputs[i] = ed.registryInputHealthy[index] ? ed.registryInputValue[index] : NAN;
        }
    }

    // Active-engine flash writes are forbidden, so retain a bounded tail in
    // RAM. If a long/high-rate run fills the queue, discard the oldest row and
    // keep the newest shutdown/fault context. Telemetry reports the loss.
    uint8_t packed[PACKED_ROW_BYTES];
    const size_t bytes = _captureLayout.pack(&row, packed, sizeof(packed));
    uint32_t overwritten = 0;
    portENTER_CRITICAL(&_rowMux);
    const bool queued = bytes && _rowRing.push(reinterpret_cast<const char*>(packed), bytes, true, overwritten);
    portEXIT_CRITICAL(&_rowMux);
    if (!queued || overwritten) {
        _droppedRows = _droppedRows + (queued ? overwritten : 1);
        _healthy = false;
        _errorCode = 4;
    }
}

// ── Core 0: persist queued rows once engine outputs are safe ───
bool SessionLogger::hasPendingWrites() {
    return _startPending || _endPending || (_open && queuedRows());
}

void SessionLogger::drainQueue() {
    // Both flags are normally observed together after a run because this
    // function is deliberately not called while engine control is active.
    if (_startPending) {
        _startPending = false;
        _openSession();
    }
    if (_endPending && !_open) {
        _closeSession();
        _endPending = false;
        return;
    }
    if (!_open || !_rowStorage) return;
    // The queue can hold more binary samples than flash can hold rendered CSV.
    // Measure without consuming the original queue, evict older sessions,
    // then discard only the oldest excess rows. Keep the shutdown/fault tail.
    // Never scan while capture is still writing to this shared buffer.
    if (_endPending && !_archivePrepared && !_archivePlanning) {
        portENTER_CRITICAL(&_rowMux);
        _archivePlan.begin(_rowRing);
        portEXIT_CRITICAL(&_rowMux);
        _archivePlanning = true;
    }
    if (_archivePlanning) {
        char packed[PACKED_ROW_BYTES+1];
        SessionRow row;
        const uint32_t started = millis();
        for (uint8_t i=0; i<64 && !_archivePlan.ready(); ++i) {
            _archivePlan.scanOne(packed, sizeof(packed), [&](const char* data, size_t bytes) -> size_t {
                if (!_captureLayout.unpack(data, bytes, &row)) return 0;
                row.mask = _captureMask;
                const size_t length = _formatRow(row);
                return length ? length + 2 : 0; // Print::println uses CRLF.
            });
            if (millis() - started >= 10) break;
        }
        if (_archivePlan.ready()) {
            _evictOldSessions(_archivePlan.bytes() + _sessionOverhead());
            _archivePlanning = false;
            _archivePrepared = true;
            _archiveSpace = _sessionSpace();
        }
        return;
    }
    if (_archivePrepared) {
        const uint32_t started = millis();
        uint8_t trimmed = 0;
        while (_archivePlan.bytes() > _archiveSpace && _queuedRowCount() && trimmed < 64) {
            SessionRow row;
            if (_receiveRow(row)) {
                const size_t length = _formatRow(row);
                _archivePlan.consumed(length ? length + 2 : 0);
                _droppedRows = _droppedRows + 1;
            }
            _healthy = false;
            _errorCode = 5;
            ++trimmed;
            if (millis() - started >= 10) break;
        }
        if (trimmed) return;
    }
    SessionRow row;
    const uint8_t MAX_ROWS_PER_DRAIN = _externalStorage ? 64 : 8;
    const uint32_t started = millis();
    uint8_t drained = 0;
    while (_open && drained < MAX_ROWS_PER_DRAIN && _receiveRow(row)) {
        const size_t consumed = _writeRow(row);
        if (_archivePrepared) _archivePlan.consumed(consumed);
        ++drained;
        if (millis() - started >= 10) break;
    }
    if (_endPending && _queuedRowCount() == 0) {
        _closeSession();
        _endPending = false;
        return;
    }
    // This path also supports a session opened while already safe (for tests
    // and recovery). Active-engine calls are blocked by WebServer::tick().
    if (_open && millis() - _lastFlushMs >= SESSION_FLUSH_MS) {
        _lastFlushMs = millis();
        _file.flush();
    }
}
