#pragma once
#include "../GpioInputBias.h"
#include "../actuators/RelayDemand.h"
#include "LossRecheck.h"
#include "../AdcThreshold.h"
#include "../OperatorAdc.h"

#include <Arduino.h>
#include <Wire.h>
#include "../SharedPeripheralBus.h"
#include "../actuators/PcbPowerStage.h"
#include "../../system/ChannelRegistry.h"
#include "../../system/pcb/PcbProfileManager.h"

// One shared, allocation-free I2C bus. Discovery is informational: only
// explicitly assigned registry channels affect control or consume slots.
class I2CDeviceManager {
public:
    enum Type : uint8_t { Unknown=0, Tca9554=1, Tla2528=2, Nau7802=3 };
    // Discovery metadata is diagnostic and low-rate. Packing saves 51 bytes
    // of the Classic ESP32's nearly exhausted static DRAM (17 entries ×
    // three bytes of natural padding); control values remain in aligned arrays.
    struct __attribute__((packed)) Device {
        uint8_t address;
        Type type;
        bool present;
        bool lossActive;
        uint32_t lastSeenMs;
        uint32_t lossSinceMs;
        uint16_t errors;
    };
    static constexpr uint8_t MAX_DEVICES = 17;

    static void begin(bool enabled, int sda, int scl, int interruptPin,
                      uint32_t frequency,
                      const ChannelRegistry& registry) {
        _enabled = enabled && sda >= 0 && scl >= 0 && sda != scl;
        _registry = &registry;
        _serviceIndex = 0;
        _tcaConfigured = 0;
        _scanInputTurn=false;
        _tlaConfigured = _tlaCalibrated = 0;
        _tlaCalibratingAddress = 0;
        _tlaPendingRegistryIndex = 255;
        for (uint8_t i = 0; i < registry.inputCount; ++i) {
            _valid[i] = false;
            _adcDigitalState[i] = !registry.inputs[i].activeHigh;
            _adcConfig[i] = _adcConfigKey(registry.inputs[i]);
            _adcDigitalChannel[i] = ChannelRegistry::isSwitchCondition(registry.inputs[i]) ||
                ChannelRegistry::isAdcThresholdCondition(registry.inputs[i]);
        }
        if (!_enabled) return;
        SharedPeripheralBus::Guard guard;if(!guard){_enabled=false;return;}
        Wire.begin(sda, scl, constrain(frequency, 10000U, 400000U));
        // The I2C manager runs from the control loop. The framework default is
        // 50 ms, which is long enough for a stuck accessory bus to disturb fuel
        // control. All supported transactions are only a few bytes; 5 ms still
        // accommodates the user-selectable 10 kHz minimum bus rate.
        Wire.setTimeOut(5);
        PcbPowerStage::parkControlExpander();
#if defined(OT_PLATFORM_ESP32S3)
        const auto* board=PcbProfileManager::active()?PcbProfileManager::catalog():nullptr;
        if(board && board->hasPowerStage){
            // Known PCB auxiliary expander: LEDs and pull-ups OFF first, even
            // if its separately powered latch survived an ESP reset. Apply
            // the configured pull-ups only after this safe initialization.
            if(!_writeReg(0x20,0x01,0xFF) || !_writeReg(0x20,0x02,0) ||
               !_writeReg(0x20,0x03,0)){
                _markMissing(0x20,Tca9554);_enabled=false;return;
            }
        }
#endif
        _interruptPin = interruptPin;
        if (_interruptPin >= 0) pinMode(_interruptPin, GpioInputBias::safeMode(_interruptPin, INPUT_PULLUP, INPUT));
        // A separately powered expander may retain an active output while the
        // ESP resets. Park configured relay channels before spending time
        // probing every possible accessory address.
        _parkAssignedRelayOutputs();
        _scan();
        _configureAssignedDevices();
    }

    static void requestScan() { if (_enabled) _scanRequested = true; }

    static void tick(bool allowDiscovery = true) {
        if (!_enabled || !_registry) return;
        SharedPeripheralBus::Guard guard;if(!guard)return;
        const uint32_t now = millis();
        if (!allowDiscovery) _scanActive = false;
        if (allowDiscovery && !_scanActive &&
            (_scanRequested || now - _lastScanMs >= 5000UL)) {
            _scanRequested = false;
            _scanActive = true;
            _scanCursor = 0;
            _scanInputTurn=false;
            _lastScanMs = now;
        }
        const bool interruptActive =
            _interruptPin >= 0 && digitalRead(_interruptPin) == LOW;
        if (!interruptActive && now - _lastServiceMs < 2UL) return;
        _lastServiceMs = now;
        if (_scanActive) {
            // Discovery must not suspend operator/pressure feedback for an
            // entire address sweep. Keep each control pass bounded and
            // alternate maintenance work with assigned input sampling.
            if(_scanInputTurn)_serviceOneInput();else _scanStep();
            _scanInputTurn=!_scanInputTurn;
            return;
        }
        _serviceOneInput();
    }

    static uint8_t deviceCount() { return _deviceCount; }
    static const Device& device(uint8_t i) { return _devices[i < _deviceCount ? i : 0]; }
    static bool enabled() { return _enabled; }

    static bool input(uint8_t registryIndex, float& value, int32_t& raw,
                      uint32_t& sequence, uint32_t& sampleMs) {
        if (registryIndex >= ChannelRegistry::MAX_INPUT_CHANNELS) return false;
        value = _values[registryIndex];
        raw = _raw[registryIndex];
        sequence = _sequence[registryIndex];
        sampleMs = _sampleMs[registryIndex];
        const auto& c = _registry->inputs[registryIndex];
        const Device* d = _find(c.i2cAddress, _typeForDriver(c.driver));
        return d && d->present && _valid[registryIndex] &&
               (c.driver != ChannelRegistry::I2cDigital ||
                (_tcaConfigured & (1U << (c.i2cAddress - 0x20)))) &&
               sampleMs && millis() - sampleMs <= _staleMs(c);
    }

    static bool writeOutput(const ChannelRegistry::Channel& c, float demand) {
        return c.driver == ChannelRegistry::I2cRelay &&
               _writeTcaLevel(c.i2cAddress, c.deviceChannel, RelayDemand::physicalLevel(demand, c.inverted));
    }

    static bool writeIndicator(bool fault, bool on) {
#if defined(OT_PLATFORM_ESP32)
        return false; // Expander-backed fixed indicators are an S3 PCB capability.
#else
        const auto* p=PcbProfileManager::catalog();
        if(!PcbProfileManager::active() || !p) return false;
        int index=fault?p->faultLedDeviceIndex:p->statusLedDeviceIndex;
        if(index<0 || index>=p->deviceCount) return false;
        const bool activeHigh = fault ? p->faultLedActiveHigh : p->statusLedActiveHigh;
        return _writeTcaLevel(p->devices[index].address,
                              fault ? p->faultLedChannel : p->statusLedChannel, on == activeHigh);
#endif
    }

    static bool channelAvailable(const ChannelRegistry::Channel& c) {
        return _enabled && _present(c.i2cAddress, _typeForDriver(c.driver)) &&
               (c.driver != ChannelRegistry::I2cRelay ||
                (_tcaConfigured & (1U << (c.i2cAddress - 0x20))));
    }

    static bool channelRechecking(const ChannelRegistry::Channel& c) {
        const Device* d = _find(c.i2cAddress, _typeForDriver(c.driver));
        return d && d->present && d->lossActive;
    }

    static bool assignmentAvailable(uint8_t driver, uint8_t address) {
        if (driver < (uint8_t)ChannelRegistry::I2cDigital ||
            driver > (uint8_t)ChannelRegistry::I2cRelay) return false;
        return _enabled && _present(address, _typeForDriver((ChannelRegistry::Driver)driver));
    }

    static const char* typeName(Type type) {
        switch (type) {
            case Tca9554: return "TCA9554";
            case Tla2528: return "TLA2528";
            case Nau7802: return "NAU7802";
            default: return "Unknown";
        }
    }

private:
    static bool _writeTcaLevel(uint8_t address, uint8_t channel, bool on) {
        if (!_enabled || address < 0x20 || address > 0x27 ||
            channel >= 8 || !_present(address, Tca9554)) return false;
        SharedPeripheralBus::Guard guard;if(!guard)return false;
        if (!_ensureTcaConfiguration(address)) return false;
        const uint8_t bit = (uint8_t)(1U << channel);
        uint8_t& latch = _tcaLatch[address - 0x20];
        uint8_t nextLatch = latch;
        if (on) nextLatch |= bit; else nextLatch &= (uint8_t)~bit;
        // Configuration/readback heartbeat above also verifies device presence
        // while discovery is disabled. Write only changed demands.
        if (nextLatch == latch) return true;
        const bool ok = _writeReg(address, 0x01, nextLatch);
        if (ok) {
            latch = nextLatch;
            // Only direction/polarity/latch verification may advance the
            // heartbeat. Frequent writes would otherwise mask device resets.
            // A successful heartbeat inside the 500 ms grace period fully
            // recovers the device. Leaving lossSinceMs armed here would make a
            // later, unrelated bus glitch fail immediately instead of receiving
            // its own recheck window.
            _record(address, Tca9554, true);
        }
        if (!ok) _markMissing(address, Tca9554);
        return ok;
    }

    inline static bool _enabled = false;
    inline static bool _scanRequested = false;
    inline static const ChannelRegistry* _registry = nullptr;
    inline static Device _devices[MAX_DEVICES] = {};
    inline static uint8_t _deviceCount = 0;
    inline static uint8_t _serviceIndex = 0;
    inline static int8_t _interruptPin = -1;
    inline static uint8_t _scanCursor = 0;
    inline static bool _scanActive = false, _scanInputTurn = false;
    inline static uint32_t _lastScanMs = 0, _lastServiceMs = 0;
    inline static float _values[ChannelRegistry::MAX_INPUT_CHANNELS] = {};
    inline static int32_t _raw[ChannelRegistry::MAX_INPUT_CHANNELS] = {};
    inline static uint32_t _sequence[ChannelRegistry::MAX_INPUT_CHANNELS] = {};
    inline static uint32_t _sampleMs[ChannelRegistry::MAX_INPUT_CHANNELS] = {};
    inline static bool _valid[ChannelRegistry::MAX_INPUT_CHANNELS] = {};
    inline static bool _adcDigitalState[ChannelRegistry::MAX_INPUT_CHANNELS] = {};
    inline static uint16_t _adcConfig[ChannelRegistry::MAX_INPUT_CHANNELS] = {};
    inline static bool _adcDigitalChannel[ChannelRegistry::MAX_INPUT_CHANNELS] = {};
    inline static uint8_t _tcaLatch[8] = {};
    inline static uint8_t _tcaDirection[8] = {255,255,255,255,255,255,255,255};
    inline static uint16_t _tcaVerifiedTick[8] = {};
    inline static uint8_t _tcaConfigured = 0, _tlaConfigured = 0, _tlaCalibrated = 0;
    inline static uint8_t _tlaCalibratingAddress = 0;
    inline static uint32_t _tlaCalibrationMs = 0;
    inline static uint8_t _tlaPendingRegistryIndex = 255;
    inline static uint32_t _tlaPendingMs = 0;
    inline static bool _nauConfigured = false;
    inline static uint8_t _nauInitStage = 0;
    inline static uint8_t _nauSelectedChannel = 255;
    inline static uint8_t _nauPendingRegistryIndex = 255;
    inline static uint8_t _nauCalibratedChannels = 0;
    inline static bool _nauDiscardNextSample = false;
    inline static uint32_t _nauInitMs = 0;
    inline static uint32_t _nauFailureLogMs = 0;
    inline static bool _needsConfigure = false;
    // 16 ms ticks keep eight device timestamps in 16 bytes on the
    // static-DRAM-constrained Classic ESP32. Unsigned subtraction remains
    // correct across the ~17 minute tick wrap.
    static constexpr uint16_t TCA_HEARTBEAT_TICKS = 16; // 256 ms

    static Type _typeForDriver(ChannelRegistry::Driver d) {
        if (d == ChannelRegistry::I2cDigital || d == ChannelRegistry::I2cRelay) return Tca9554;
        if (d == ChannelRegistry::I2cAnalog) return Tla2528;
        if (d == ChannelRegistry::I2cLoadCell) return Nau7802;
        return Unknown;
    }

    static void _logNauFailure(const char* message) {
        const uint32_t now = millis();
        if (_nauFailureLogMs && now - _nauFailureLogMs < 1000UL) return;
        _nauFailureLogMs = now;
        Serial.println(message);
    }

    static uint16_t _adcConfigKey(const ChannelRegistry::Channel& c) {
        return (uint16_t)(c.digitalThresholdRaw | (c.activeHigh ? 0x8000U : 0U));
    }

    static uint32_t _staleMs(const ChannelRegistry::Channel& c) {
        if (c.driver == ChannelRegistry::I2cLoadCell)
            return max<uint32_t>(500UL, 5000UL / max<uint16_t>(c.loadCellRate, 10));
        return 500UL;
    }

    static bool _filterFresh(uint8_t index, const ChannelRegistry::Channel& c) {
        return _valid[index] && _sampleMs[index] &&
               millis() - _sampleMs[index] <= _staleMs(c);
    }

    static bool _readReg(uint8_t address, uint8_t reg, uint8_t& value) {
        Wire.beginTransmission(address);
        Wire.write(reg);
        // Finish the register-pointer write before requesting data. TCA9554
        // and NAU7802 both retain the pointer across STOP, and this form is
        // compatible with simple I2C bridges/slaves that cannot service a
        // repeated-start receive callback before their request callback.
        if (Wire.endTransmission(true) != 0) return false;
        if (Wire.requestFrom(address, (uint8_t)1) != 1) return false;
        value = Wire.read();
        return true;
    }

    static bool _writeReg(uint8_t address, uint8_t reg, uint8_t value) {
        Wire.beginTransmission(address);
        Wire.write(reg);
        Wire.write(value);
        return Wire.endTransmission() == 0;
    }

    static bool _tlaReadReg(uint8_t address, uint8_t reg, uint8_t& value) {
        Wire.beginTransmission(address);
        Wire.write((uint8_t)0x10);
        Wire.write(reg);
        if (Wire.endTransmission(true) != 0) return false;
        if (Wire.requestFrom(address, (uint8_t)1) != 1) return false;
        value = Wire.read();
        return true;
    }

    static bool _tlaWriteReg(uint8_t address, uint8_t reg, uint8_t value) {
        Wire.beginTransmission(address);
        Wire.write((uint8_t)0x08);
        Wire.write(reg);
        Wire.write(value);
        return Wire.endTransmission() == 0;
    }

    static Device* _findMutable(uint8_t address, Type type) {
        for (uint8_t i = 0; i < _deviceCount; ++i)
            if (_devices[i].address == address && _devices[i].type == type) return &_devices[i];
        return nullptr;
    }
    static const Device* _find(uint8_t address, Type type) {
        return _findMutable(address, type);
    }
    static bool _present(uint8_t address, Type type) {
        const Device* d = _find(address, type);
        return d && d->present;
    }
    static void _record(uint8_t address, Type type, bool present) {
        Device* d = _findMutable(address, type);
        if (!d && !present) return;
        if (!d && _deviceCount < MAX_DEVICES) {
            d = &_devices[_deviceCount++];
            d->address = address; d->type = type;
        }
        if (!d) return;
        const bool wasPresent = d->present;
        if (present) {
            if (d->lossActive)
                Serial.printf("[I2C] 0x%02X recovered inside 500 ms recheck window\n", address);
            d->present = true;
            d->lastSeenMs = millis();
            d->lossSinceMs = 0;
            d->lossActive = false;
            if (!wasPresent) _needsConfigure = true;
        } else if (wasPresent) {
            if (!d->lossActive) {
                d->lossSinceMs = millis();
                d->lossActive = true;
                ++d->errors;
            }
            if (LossRecheck::expired(millis(), d->lossSinceMs, d->lossActive)) {
                d->present = false;
                if (type == Nau7802) _nauConfigured = false;
            }
        }
    }

    static void _markMissing(uint8_t address, Type type) {
        Device* d = _findMutable(address, type);
        if (!d) return;
        if (d->present) {
            if (!d->lossActive) {
                d->lossSinceMs = millis();
                d->lossActive = true;
                ++d->errors;
            }
            if (!LossRecheck::expired(millis(), d->lossSinceMs, d->lossActive)) return;
        }
        d->present = false;
        if (type == Nau7802) {
            _nauConfigured = false;
            _nauInitStage = 0;
            _nauSelectedChannel = 255;
            _nauPendingRegistryIndex = 255;
        }
    }

    static void _scan() {
        _lastScanMs = millis();
        for (uint8_t index = 0; index < 17; ++index) _scanAddress(index);
    }

    static void _scanAddress(uint8_t index) {
        // The register read establishes presence. An address-only probe also
        // enters the ESP32-S3 SDK path that can panic during a bus disconnect.
        uint8_t status = 0;
        if (index < 8) {
            const uint8_t address = 0x20 + index;
            _record(address, Tca9554, _readReg(address, 0x03, status));
        } else if (index < 16) {
            const uint8_t address = 0x10 + (index - 8);
            _record(address, Tla2528, _tlaReadReg(address, 0x00, status) && (status & 0x80U));
        } else {
            _record(0x2A, Nau7802, _readReg(0x2A, 0x00, status));
        }
    }

    static void _scanStep() {
        _scanAddress(_scanCursor);
        if (++_scanCursor >= 17) {
            _scanActive = false;
            if (_needsConfigure) _configureAssignedDevices();
        }
    }

    static bool _configureTcaOutputs(uint8_t address, bool requirePresent) {
#if defined(OT_PLATFORM_ESP32S3)
        const auto* board=PcbProfileManager::active()?PcbProfileManager::catalog():nullptr;
        if(board && board->hasPowerStage && address==0x21)return true;
#endif
        if (requirePresent && !_present(address, Tca9554)) return false;
        uint8_t direction = 0xFF, latch = 0;
        bool assigned = false;
        const uint8_t configuredBit = (uint8_t)(1U << (address - 0x20));
#if !defined(OT_PLATFORM_ESP32)
        const auto* pcb=PcbProfileManager::active()?PcbProfileManager::catalog():nullptr;
        auto fixedBit=[&](int index,uint8_t channel,bool high){
            if(!pcb || index<0 || index>=pcb->deviceCount || pcb->devices[index].address!=address || channel>7)return;
            const uint8_t bit=1U<<channel; assigned=true;direction&=~bit;if(high)latch|=bit;
        };
        if(pcb){
            fixedBit(pcb->statusLedDeviceIndex,pcb->statusLedChannel,!pcb->statusLedActiveHigh);
            fixedBit(pcb->faultLedDeviceIndex,pcb->faultLedChannel,!pcb->faultLedActiveHigh);
            for(uint8_t p=0;p<pcb->portCount;p++){
                const auto& port=pcb->ports[p];
                for(uint8_t m=0;m<port.modeCount;m++){
                    const auto& mode=port.modes[m];
                    if(mode.pullDeviceIndex<0)continue;
                    bool enabled=false;
                    for(uint8_t i=0;i<_registry->inputCount;i++){
                        const auto& c=_registry->inputs[i];
                        if(c.installed && c.pin==mode.gpio && c.pullup)enabled=true;
                    }
                    fixedBit(mode.pullDeviceIndex,mode.pullChannel,enabled?mode.pullActiveHigh:!mode.pullActiveHigh);
                }
            }
        }
#endif
        for (uint8_t i = 0; i < _registry->inputCount; ++i) {
            const auto& c = _registry->inputs[i];
            if (c.installed && c.driver == ChannelRegistry::I2cDigital &&
                c.i2cAddress == address) assigned = true;
        }
        for (uint8_t i = 0; i < _registry->outputCount; ++i) {
            const auto& c = _registry->outputs[i];
            if (!c.installed || c.driver != ChannelRegistry::I2cRelay ||
                c.i2cAddress != address || c.deviceChannel >= 8) continue;
            assigned = true;
            const uint8_t bit = (uint8_t)(1U << c.deviceChannel);
            direction &= (uint8_t)~bit;
            const bool safeOn = RelayDemand::physicalLevel(c.safeDemand, c.inverted);
            if (safeOn) latch |= bit;
        }
        if (!assigned) return true;
        _tcaConfigured &= (uint8_t)~configuredBit;

        // Set the safe latch before changing direction: a pin becoming an
        // output must never briefly expose the expander's previous latch.
        const bool ok = _writeReg(address, 0x01, latch) &&
                        _writeReg(address, 0x02, 0) &&
                        _writeReg(address, 0x03, direction);
        if (!ok) {
            _markMissing(address, Tca9554);
            return false;
        }
        _tcaDirection[address - 0x20] = direction;
        _tcaConfigured |= configuredBit;
        _tcaLatch[address - 0x20] = latch;
        _tcaVerifiedTick[address - 0x20] = (uint16_t)(millis() >> 4);
        _record(address, Tca9554, true);
        return true;
    }

    static bool _ensureTcaConfiguration(uint8_t address) {
        const uint8_t index = address - 0x20;
        const uint8_t bit = (uint8_t)(1U << index);
        if (!(_tcaConfigured & bit)) return _configureTcaOutputs(address, true);
        const uint16_t nowTick = (uint16_t)(millis() >> 4);
        if ((uint16_t)(nowTick - _tcaVerifiedTick[index]) < TCA_HEARTBEAT_TICKS)
            return true;
        uint8_t direction = 0, polarity = 0, latch = 0;
        if (!_readReg(address, 0x03, direction) ||
            !_readReg(address, 0x02, polarity) ||
            !_readReg(address, 0x01, latch) ||
            direction != _tcaDirection[index] || polarity != 0 ||
            latch != _tcaLatch[index]) {
            // An ACK is not evidence that the pins are still outputs. A
            // peripheral reset leaves them inputs while latch writes succeed.
            _tcaConfigured &= (uint8_t)~bit;
            _markMissing(address, Tca9554);
            return false;
        }
        _tcaVerifiedTick[index] = nowTick;
        _record(address, Tca9554, true);
        return true;
    }

    static bool _configureTla(uint8_t address) {
        const uint8_t bit = (uint8_t)(1U << (address - 0x10));
        _tlaConfigured &= (uint8_t)~bit;
        if (_tlaCalibratingAddress) {
            if (_tlaCalibratingAddress != address) return false;
            uint8_t general = 0;
            if (!_tlaReadReg(address, 0x01, general) ||
                millis() - _tlaCalibrationMs >= 100UL) {
                _tlaCalibratingAddress = 0;
                _markMissing(address, Tla2528); return false;
            }
            if (general & 0x02) return false; // CAL self-clears; never publish while busy
            _tlaCalibratingAddress = 0;
            _tlaCalibrated |= bit;
        }
        // Explicit manual sequencing, all analog inputs, averaging disabled,
        // normal conversion mode and appended channel ID. Do not inherit the
        // state of a separately powered ADC from an earlier application.
        const bool ok = _tlaWriteReg(address, 0x10, 0) &&
                        _tlaWriteReg(address, 0x05, 0) &&
                        _tlaWriteReg(address, 0x03, 0) &&
                        _tlaWriteReg(address, 0x04, 0) &&
                        _tlaWriteReg(address, 0x02, 0x10);
        if (!ok) {_markMissing(address, Tla2528); return false;}
        if (!(_tlaCalibrated & bit)) {
            // TI SBAS961A section 7.3.4: request internal offset calibration,
            // then poll from later control cycles instead of blocking the loop.
            if (!_tlaWriteReg(address, 0x01, 0x02)) {
                _markMissing(address, Tla2528); return false;
            }
            _tlaCalibratingAddress = address; _tlaCalibrationMs = millis();
            return false;
        }
        _tlaConfigured |= bit;
        return true;
    }

    static void _parkAssignedRelayOutputs() {
        for (uint8_t address = 0x20; address <= 0x27; ++address)
            _configureTcaOutputs(address, false);
    }

    static void _configureAssignedDevices() {
        _needsConfigure = false;
        for (uint8_t a = 0x20; a <= 0x27; ++a) {
            if (!_present(a, Tca9554)) continue;
            _configureTcaOutputs(a, true);
        }
        if (_present(0x2A, Nau7802)) _beginNauConfiguration();
    }

    static uint8_t _gainCode(uint8_t gain) {
        uint8_t code = 0;
        while (gain > 1 && code < 7) { gain >>= 1; ++code; }
        return code;
    }
    static uint8_t _rateCode(uint16_t rate) {
        if (rate == 20) return 1; if (rate == 40) return 2;
        if (rate == 80) return 3; if (rate == 320) return 7;
        return 0;
    }
    static const ChannelRegistry::Channel* _nauChannel() {
        const ChannelRegistry::Channel* chosen = nullptr;
        for (uint8_t i = 0; i < _registry->inputCount; ++i)
            if (_registry->inputs[i].installed &&
                _registry->inputs[i].driver == ChannelRegistry::I2cLoadCell) {
                chosen = &_registry->inputs[i]; break;
            }
        return chosen;
    }

    static void _beginNauConfiguration() {
        if (!_nauChannel()) return;
        _nauConfigured = false;
        _nauInitStage = 0;
        _nauSelectedChannel = 255;
        _nauPendingRegistryIndex = 255;
        _nauCalibratedChannels = 0;
        _nauDiscardNextSample = true;
        for (uint8_t i = 0; i < _registry->inputCount; ++i)
            if (_registry->inputs[i].driver == ChannelRegistry::I2cLoadCell)
                _valid[i] = false;
        // Reset and power-up are intentionally non-blocking. The converter is
        // not considered healthy until power-ready and calibration complete.
        _nauInitMs = millis();
        if (!_writeReg(0x2A, 0x00, 0x01)) {
            Serial.println("[I2C] NAU7802 reset/power-up write failed");
            _markMissing(0x2A, Nau7802);
            return;
        }
        _nauInitStage = 1; // hold reset until a later control-loop tick
    }

    static void _failNauInit(const char* message) {
        _logNauFailure(message);
        _nauConfigured = false;
        _nauInitStage = 0;
        _nauInitMs = millis();
        _markMissing(0x2A, Nau7802);
    }

    static void _serviceNauInit() {
        if (!_present(0x2A, Nau7802)) return;
        const ChannelRegistry::Channel* chosen = _nauChannel();
        if (!chosen) { _nauInitStage = 0; return; }
        if (!_nauInitStage) {
            if (!_nauConfigured && millis() - _nauInitMs >= 100UL)
                _beginNauConfiguration();
            return;
        }
        if (_nauInitStage == 1) {
            if (millis() - _nauInitMs < 1UL) return;
            if (!_writeReg(0x2A, 0x00, 0x02)) {
                _failNauInit("[I2C] NAU7802 reset release failed");
                return;
            }
            _nauInitStage = 2;
            _nauInitMs = millis();
            return;
        }
        if (_nauInitStage == 2) {
            uint8_t pu = 0;
            if (!_readReg(0x2A, 0x00, pu)) {
                _failNauInit("[I2C] NAU7802 power/status read failed");
                return;
            }
            if (!(pu & 0x08U)) {
                if (millis() - _nauInitMs > 250UL) {
                    _failNauInit("[I2C] NAU7802 power-ready timeout");
                }
                return;
            }
            const uint8_t ctrl2 = (uint8_t)((chosen->deviceChannel ? 0x80 : 0) |
                                  (_rateCode(chosen->loadCellRate) << 4));
            // 3.0 V excitation leaves the required 0.3 V LDO headroom on a
            // 3.3 V ESP32 bus. Adafruit #4538 connects E+ to this AVDD output.
            // Configure the ADC chopper clock before starting conversion.
            if (!_writeReg(0x2A, 0x01, (uint8_t)(0x28 | _gainCode(chosen->loadCellGain))) ||
                !_writeReg(0x2A, 0x15, 0x30) ||
                !_writeReg(0x2A, 0x1B, 0x00) ||
                !_writeReg(0x2A, 0x02, ctrl2) ||
                !_writeReg(0x2A, 0x00, 0x96)) {
                _failNauInit("[I2C] NAU7802 analog setup write failed");
                return;
            }
            _nauSelectedChannel = chosen->deviceChannel;
            _nauInitStage = 3;
            _nauInitMs = millis();
            return;
        }
        if (_nauInitStage == 3) {
            // Allow the analog supply, PGA and conversion filter to settle
            // without blocking the engine loop, then calibrate the AFE.
            if (millis() - _nauInitMs < 600UL) return;
            const uint8_t ctrl2 = (uint8_t)((_nauSelectedChannel ? 0x80 : 0) |
                                  (_rateCode(chosen->loadCellRate) << 4) | 0x04);
            if (!_writeReg(0x2A, 0x02, ctrl2)) {
                _failNauInit("[I2C] NAU7802 calibration start failed");
                return;
            }
            _nauInitStage = 4;
            _nauInitMs = millis();
            return;
        }
        uint8_t ctrl2 = 0;
        if (!_readReg(0x2A, 0x02, ctrl2)) {
            _failNauInit("[I2C] NAU7802 calibration status read failed");
            return;
        }
        if (ctrl2 & 0x04U) {
            if (millis() - _nauInitMs > 1000UL)
                _failNauInit("[I2C] NAU7802 calibration timeout");
        } else if (ctrl2 & 0x08U) {
            _failNauInit("[I2C] NAU7802 internal calibration error");
        } else {
            _nauCalibratedChannels |= (uint8_t)(1U << _nauSelectedChannel);
            // Each channel has its own AFE coefficients. Calibrate every
            // assigned bridge once before exposing either as a valid input.
            for (uint8_t i = 0; i < _registry->inputCount; ++i) {
                const auto& c = _registry->inputs[i];
                if (!c.installed || c.driver != ChannelRegistry::I2cLoadCell ||
                    (_nauCalibratedChannels & (1U << c.deviceChannel))) continue;
                const uint8_t next = (uint8_t)((c.deviceChannel ? 0x80 : 0) |
                                     (_rateCode(chosen->loadCellRate) << 4) | 0x04);
                if (!_writeReg(0x2A, 0x02, next)) {
                    _failNauInit("[I2C] NAU7802 second-channel calibration failed");
                    return;
                }
                _nauSelectedChannel = c.deviceChannel;
                _nauInitMs = millis();
                return;
            }
            _nauConfigured = true;
            _nauInitStage = 0;
        }
    }

    static void _serviceOneInput() {
        _serviceNauInit();
        if (_tlaPendingRegistryIndex != 255 && millis() - _tlaPendingMs >= 100UL)
            _tlaPendingRegistryIndex = 255;
        if (!_registry->inputCount) return;
        uint8_t i = 0;
        const ChannelRegistry::Channel* selected = nullptr;
        // Native channels are serviced elsewhere. Skip over them in this tick
        // so a large mixed registry does not unnecessarily reduce I2C sample
        // rate, while still performing at most one device transaction here.
        for (uint8_t attempt = 0; attempt < _registry->inputCount; ++attempt) {
            // Wrap at the inventory boundary. An overflowing byte counter
            // skips the tail of lists whose size does not divide 256.
            if (_serviceIndex >= _registry->inputCount) _serviceIndex = 0;
            i = _serviceIndex++;
            const auto& candidate = _registry->inputs[i];
            if (candidate.installed &&
                candidate.driver >= ChannelRegistry::I2cDigital) {
                selected = &candidate;
                break;
            }
        }
        if (!selected) return;
        const auto& c = *selected;
        if (c.driver == ChannelRegistry::I2cLoadCell &&
            _nauPendingRegistryIndex != 255 && _nauPendingRegistryIndex != i)
            return;
        if (c.driver == ChannelRegistry::I2cAnalog &&
            _tlaPendingRegistryIndex != 255 && _tlaPendingRegistryIndex != i)
            return;
        int32_t raw = 0;
        bool ok = false;
        bool valid = true;
        if (c.driver == ChannelRegistry::I2cDigital && _present(c.i2cAddress, Tca9554)) {
            uint8_t bits = 0;
            ok = _ensureTcaConfiguration(c.i2cAddress) &&
                 _readReg(c.i2cAddress, 0x00, bits);
            if (ok) {
                const bool high = bits & (1U << c.deviceChannel);
                raw = high ? 1 : 0;
                _values[i] = (c.activeHigh ? high : !high) ? 1.0f : 0.0f;
            }
        } else if (c.driver == ChannelRegistry::I2cAnalog &&
                   _present(c.i2cAddress, Tla2528)) {
            if (!(_tlaConfigured & (1U << (c.i2cAddress - 0x10))) &&
                !_configureTla(c.i2cAddress)) { _valid[i] = false; return; }
            ok = _tlaWriteReg(c.i2cAddress, 0x11, c.deviceChannel);
            if (ok && Wire.requestFrom(c.i2cAddress, (uint8_t)2) == 2) {
                const uint16_t frame = ((uint16_t)Wire.read() << 8) | Wire.read();
                if ((frame & 0x0FU) != c.deviceChannel) {
                    // Never assign a latched previous-channel conversion to
                    // another pressure/voltage/switch input. Retry configuration
                    // too, because a reset removes appended channel IDs.
                    _valid[i] = false;
                    _tlaConfigured &= (uint8_t)~(1U << (c.i2cAddress - 0x10));
                    if (_tlaPendingRegistryIndex != i) {
                        _tlaPendingMs = millis();
                        // The mux is still on this channel. Retry once on the
                        // next service turn instead of skipping a full scan.
                        // A second mismatch must let other devices run.
                        _serviceIndex = i;
                    }
                    _tlaPendingRegistryIndex = i;
                    _markMissing(c.i2cAddress, Tla2528);
                    return;
                }
                raw = frame >> 4;
                const float mv = raw * c.i2cReferenceMv / 4095.0f;
                float physical = 0.0f;
                if (_adcDigitalChannel[i]) {
                    const uint16_t configKey = _adcConfigKey(c);
                    if (_adcConfig[i] != configKey) {
                        _adcDigitalState[i] = !c.activeHigh;
                        _adcConfig[i] = configKey;
                    }
                    _adcDigitalState[i] = AdcThreshold::update(
                        raw, c.digitalThresholdRaw, c.digitalHysteresisRaw,
                        _adcDigitalState[i]);
                    physical = AdcThreshold::logicalValue(_adcDigitalState[i], c.activeHigh);
                } else if (c.calibrationPointCount >= 2) {
                    if (!strcmp(c.role, "generic") || !strcmp(c.role, "operator") || !strcmp(c.role, "flame")) {
                        physical = PiecewiseCalibration::applyClamped((float)raw, c.calibrationPointCount,
                                                                      c.calibrationRaw, c.calibrationValue);
                        physical = constrain(physical, 0.0f, 1.0f);
                        if (c.inverted) physical = 1.0f - physical;
                    } else {
                        physical = PiecewiseCalibration::apply((float)raw, c.calibrationPointCount,
                                                               c.calibrationRaw, c.calibrationValue);
                    }
                } else if (!strcmp(c.role, "generic") || !strcmp(c.role, "operator") || !strcmp(c.role, "flame")) {
                    const float span = c.maxValue - c.minValue;
                    float n = span > 0 ? constrain((raw - c.minValue) / span, 0.0f, 1.0f) : 0.0f;
                    physical = c.inverted ? 1.0f - n : n;
                } else if (!strcmp(c.role, "voltage")) {
                    physical = (mv / 1000.0f) * max(c.analogDivider, 1.0f);
                } else {
                    physical = (mv - c.analogZeroMv) / max(c.analogMvPerUnit, 0.001f);
                }
                const float alpha = constrain(c.filterAlpha, 0.01f, 1.0f);
                const bool operatorPot = ChannelRegistry::isOperatorPosition(c);
                valid = isfinite(physical) &&
                    (operatorPot ? OperatorAdc::healthy(raw, c.minValue, c.maxValue)
                                 : raw >= c.minValue && raw <= c.maxValue);
                if (valid) {
                    // Rejected or stale readings must not seed the next healthy
                    // value. Preserve smoothing only across fresh valid samples.
                    _values[i] = _adcDigitalChannel[i] || (operatorPot && physical == 0.0f) ? physical : (_filterFresh(i,c)
                        ? _values[i] + alpha * (physical - _values[i]) : physical);
                    valid = isfinite(_values[i]);
                }
            } else ok = false;
        } else if (c.driver == ChannelRegistry::I2cLoadCell &&
                   _present(c.i2cAddress, Nau7802) && _nauConfigured) {
            if (_nauSelectedChannel != c.deviceChannel) {
                uint8_t ctrl2 = 0;
                if (!_readReg(0x2A, 0x02, ctrl2) ||
                    !_writeReg(0x2A, 0x02, (uint8_t)((ctrl2 & 0x7FU) |
                                                     (c.deviceChannel ? 0x80U : 0)))) {
                    _logNauFailure("[I2C] NAU7802 channel-select transaction failed");
                    _markMissing(0x2A, Nau7802);
                } else {
                    _nauSelectedChannel = c.deviceChannel;
                    _nauPendingRegistryIndex = i;
                    _nauDiscardNextSample = true;
                }
                // The first conversion after switching channels may belong to
                // the previous input. Wait for this channel's next ready sample.
                return;
            }
            uint8_t pu = 0;
            if (!_readReg(0x2A, 0x00, pu)) {
                _logNauFailure("[I2C] NAU7802 conversion-ready read failed");
                _markMissing(0x2A, Nau7802);
                return;
            }
            // The bridge ADC may brown out/reset without the ESP resetting
            // or losing its I2C address. ACK/CR polling alone would then wait
            // forever on an ADC whose power and conversion bits were reset.
            if ((pu & 0x96U) != 0x96U) {
                _logNauFailure("[I2C] NAU7802 configuration lost; reinitializing");
                _beginNauConfiguration();
                return;
            }
            if (!(pu & 0x20U)) {
                return;
            }
            ok = true;
            {
                Wire.beginTransmission(0x2A); Wire.write((uint8_t)0x12);
                ok = Wire.endTransmission(true) == 0 &&
                     Wire.requestFrom((uint8_t)0x2A, (uint8_t)3) == 3;
                if (ok) {
                    // Sequence FIFO reads explicitly: C++ does not specify
                    // operand evaluation order for a chain of bitwise ORs.
                    // Reordered bytes destroy linearity across byte/sign
                    // boundaries even when one reference point is calibrated.
                    const uint32_t msb = (uint8_t)Wire.read();
                    const uint32_t middle = (uint8_t)Wire.read();
                    const uint32_t lsb = (uint8_t)Wire.read();
                    const uint32_t bits = (msb << 16) | (middle << 8) | lsb;
                    raw = (int32_t)bits;
                    if (bits & 0x00800000UL) raw -= 0x01000000L;
                    if (_nauDiscardNextSample) {
                        _nauDiscardNextSample = false;
                        return;
                    }
                    float forceN = (raw - c.loadCellZero) * c.loadCellNPerCount;
                    float physical = !strcmp(c.role, "torque") ? forceN * c.leverArmM : forceN;
                    valid = isfinite(physical) && raw > -8388352L && raw < 8388351L;
                    if (valid) {
                        _values[i] = _filterFresh(i,c)
                            ? _values[i] + c.filterAlpha * (physical - _values[i]) : physical;
                        valid = isfinite(_values[i]);
                    }
                } else {
                    _logNauFailure("[I2C] NAU7802 24-bit sample read failed");
                }
            }
        }
        if (ok) {
            if (valid || !ChannelRegistry::isOperatorPosition(c) ||
                !OperatorAdc::keepLast(_valid[i], millis(), _sampleMs[i])) {
                _raw[i] = raw; _valid[i] = valid;
                _sampleMs[i] = millis(); ++_sequence[i];
            }
            if (c.driver == ChannelRegistry::I2cLoadCell)
                _nauPendingRegistryIndex = 255;
            if (c.driver == ChannelRegistry::I2cAnalog)
                _tlaPendingRegistryIndex = 255;
            // Use the common recovery path so a good sample also clears a
            // pending loss timer. Directly setting present/lastSeen left the
            // old timer armed and shortened every subsequent recheck.
            _record(c.i2cAddress, _typeForDriver(c.driver), true);
        } else if ((c.driver == ChannelRegistry::I2cDigital ||
                    c.driver == ChannelRegistry::I2cAnalog ||
                    (c.driver == ChannelRegistry::I2cLoadCell && _nauConfigured)) &&
                   _present(c.i2cAddress, _typeForDriver(c.driver))) {
            if (_adcDigitalChannel[i]) _adcDigitalState[i] = !c.activeHigh;
            if (c.driver == ChannelRegistry::I2cAnalog) _tlaPendingRegistryIndex = 255;
            _markMissing(c.i2cAddress, _typeForDriver(c.driver));
        }
    }
};
