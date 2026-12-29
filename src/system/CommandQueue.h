#pragma once
#include <freertos/FreeRTOS.h>
#include <freertos/queue.h>
#include <stddef.h>

// ============================================================
//  CommandQueue — thread-safe one-way pipe: Web (Core 0) → ECU (Core 1)
//
//  FreeRTOS queue, capacity QUEUE_DEPTH.
//  push() is non-blocking (web task — drops if full).
//  drain() called at top of every ECU loop tick.
//  ECU never blocks waiting for commands.
// ============================================================

enum class OTCommand : uint8_t {
    START,
    START_LIMITED,        // reduced-power restart with eligible feedback loss
    STOP,
    FUEL_PRIME,
    OIL_PRIME,
    IGN_TEST,
    IGN2_TEST,      // fire secondary igniter briefly (STANDBY only)
    START_TEST,
    FUEL_SOL_TEST,
    IDLE_TEST,
    SET_OIL_DEMAND,       // fParam = bar target
    SET_OIL_PCT,          // iParam = percent
    SET_THROTTLE_PCT,     // iParam = percent — drive throttle/fuel-pump ESC in STANDBY (fuel-pump min-spin calibration)
    TOGGLE_LIMP_MODE,
    TOGGLE_DYNAMIC_IDLE,
    TOGGLE_SAFETY_CHECKS, // DEV_MODE only
    TOGGLE_DEV_MODE,      // standby-only toggle; enables live Config edits and bench diagnostics
    SET_LIVE_TUNING,      // RUNNING only, iParam 1/0; ends with the run
    TOGGLE_BENCH_MODE,    // bench/debug: all sequencer waits proceed on timer, safety skipped
    EXTRA_COOLDOWN,       // toggle: run configured cooldown actuators in standby until timeout
    PULSED_STARTER_ASSIST_TEST, // one configured ON pulse; STANDBY only
    CLEAR_LOG,
    CLEAR_FAULT,           // acknowledge a latched fault after every output is safely off
    AB_FIRE,              // manual afterburner ignition (from web UI)
    AB_STOP,              // manual afterburner shutdown (from web UI)
    // ── Actuator test commands (STANDBY only, auto-expire) ─────
    OIL_SCAV_TEST,        // run oil scavenge pump briefly
    COOL_FAN_TEST,        // run cooling fan briefly
    AIRSTARTER_TEST,      // pulse airstarter solenoid
    BLEED_VALVE_TEST,     // pulse bleed valve open
    GLOW_TEST,            // iParam: 0=combined, 1=heater only, 2=wet fuel only; tools.glow_test_ms
    FUEL_PUMP2_TEST,      // run secondary fuel pump using configured test demand
    AB_SOL_TEST,          // pulse AB fuel solenoid
    AB_PUMP_TEST,         // run AB pump using configured test demand
    STARTER_EN_TEST,      // energise starter enable relay briefly
    PROP_PITCH_TEST,      // move prop pitch servo to mid-travel briefly
    REGISTRY_OUTPUT_TEST, // iParam = registry output index, fParam = normalized demand
    RESET_PEAKS,          // clear session peak values (maxN1, maxN2, maxTot, maxP1, maxP2)
    SET_OIL_CAL_PCT,      // fParam = temporary calibration demand in percent, 0 releases it
    SERVO_CAL_PULSE,      // iParam = output index, fParam = pulse in us, 0 releases
    PRESSURE_CAL_PUMP,    // iParam = registry pump index, fParam = normalized demand
};

struct OTPacket {
    OTCommand cmd;
    float     fParam = 0.0f;
    int       iParam = 0;
    uint32_t  requestId = 0;
    bool remote = false; // request requires a core result for the MAVLink operation
    bool switchInput = false; // physical START or STOP input; otherwise the web page
    uint32_t expiresAtMs = 0; // remote queued operations cannot survive a long loop stall
};

// Recorded with each start and normal stop so the Log can say who asked.
inline const char* commandSource(const OTPacket& pkt) {
    return pkt.remote ? "mavlink" : pkt.switchInput ? "switch" : "web";
}

using CommandHandler = void(*)(const OTPacket&);

class CommandQueue {
public:
    static constexpr int QUEUE_DEPTH = 16;

    static bool begin() {
        _queue = xQueueCreate(QUEUE_DEPTH, sizeof(OTPacket));
        return _queue != nullptr;
    }

    static uint32_t nextRequestId();
    static void beginResult(uint32_t requestId);
    static bool claimPendingResult(uint32_t requestId);
    static bool cancelPendingResult(uint32_t requestId);
    static void completeResult(uint32_t requestId, bool accepted, const char* reason);
    static bool waitResult(uint32_t requestId, uint32_t timeoutMs, bool& accepted,
                           char* reason, size_t reasonLen);
    static bool pollResult(uint32_t requestId,bool& accepted,char* reason,size_t reasonLen);
    static bool beginExecution(const OTPacket& packet,uint32_t now);

    // Called from Core 0 (web handler) — non-blocking
    static bool push(const OTPacket& pkt) {
        if (!_queue) return false;
        return xQueueSendToBack(_queue, &pkt, 0) == pdTRUE;
    }

    static bool pushFront(const OTPacket& pkt) {
        if (!_queue) return false;
        return xQueueSendToFront(_queue, &pkt, 0) == pdTRUE;
    }

    // Afterburner STOP supersedes queued requests; engine STOP has its own slot.
    static bool pushEmergencyFront(const OTPacket& pkt) {
        if (!_queue) return false;
        // A cancellation command supersedes everything already pending. This
        // prevents an older AB_FIRE or other energizing request from running
        // immediately after its matching stop command.
        xQueueReset(_queue);
        return pushFront(pkt);
    }

    static bool pushEmergencyStop(const OTPacket& pkt);
    static bool drainEmergencyStop(CommandHandler handler);

    // Bound command processing even if Core 0 keeps refilling the queue.
    static void drain(CommandHandler handler) {
        if (!_queue || !handler) return;
        OTPacket pkt;
        for (int i = 0; i < QUEUE_DEPTH; ++i) {
            if (drainEmergencyStop(handler)) return;
            if (xQueueReceive(_queue, &pkt, 0) != pdTRUE) return;
            if (drainEmergencyStop(handler)) return;
            handler(pkt);
            if (pkt.cmd == OTCommand::STOP) {
                // Close the race with producers that queued work after STOP
                // was inserted but before it reached the ECU-core boundary.
                xQueueReset(_queue);
                return;
            }
        }
        drainEmergencyStop(handler);
    }

private:
    static QueueHandle_t _queue;
};
