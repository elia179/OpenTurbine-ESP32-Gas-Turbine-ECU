#pragma once
#include <ArduinoJson.h>
#include <math.h>
#include <stdint.h>
#include <string.h>
#include "../engine/Types.h"

// Internal values are expressed in the configured engineering units. A
// controller output uses the same normalized demand as a physical output,
// mapped over the variable's declared range. No pin or peripheral is owned.
class ControlVariables {
public:
    static constexpr uint8_t Capacity = 5;
    static constexpr uint8_t Base = 104;
    static constexpr uint8_t DefaultResetModes = 1u << uint8_t(SysMode::STARTUP);
    static constexpr uint8_t ResetModeMask = (1u << uint8_t(SysMode::FAULT)) - 1;
    struct Definition {
        char id[20] = {};
        char name[24] = {};
        float minimum = 0;
        float maximum = 1;
        float initial = 0;
        float value = 0;
        char displayUnit = 0; // derived at configuration apply, never persisted
        uint8_t resetModes = DefaultResetModes;
    };

    static bool isHandle(uint8_t handle) {
        return handle >= Base && handle < Base + Capacity;
    }
    bool available(uint8_t handle) const {
        return isHandle(handle) && handle - Base < count;
    }
    int8_t resolve(const char* id) const {
        if (!id || id[0] != '$') return -1;
        for (uint8_t i = 0; i < count; ++i)
            if (!strcmp(entries[i].id, id)) return Base + i;
        return -1;
    }
    const Definition* definition(uint8_t handle) const {
        return available(handle) ? &entries[handle - Base] : nullptr;
    }
    float read(uint8_t handle) const {
        const auto* entry = definition(handle);
        return entry ? entry->value : NAN;
    }
    float bounded(uint8_t handle,float fixed,float lo,float hi) const {
        const float x=read(handle);
        return x>=lo && x<=hi ? x : fixed;
    }
    float command(uint8_t source,uint8_t target,float fixed) const {
        if (!source) return fixed;
        const auto* v=definition(target);
        const float x=read(source);
        if (v) return x>=v->minimum && x<=v->maximum ?
            (x-v->minimum)/(v->maximum-v->minimum) : fixed;
        return x>=0 && x<=100 ? x/100 : fixed;
    }
    // Zero denotes a literal. Compact indices never leave the running ECU.
    uint8_t slot(JsonVariantConst id) const {
        int handle=resolve(id | "");
        return handle<0 ? 0 : handle-Base+1;
    }
    void saveLink(JsonObject dest,const char* key,uint8_t index) const {
        if (index && index<=count) dest[key]=entries[index-1].id;
    }
    static uint8_t handle(uint8_t index) { return index ? Base+index-1 : 0; }
    float demand(uint8_t handle) const {
        const auto* entry = definition(handle);
        return entry ? (entry->value - entry->minimum) / (entry->maximum - entry->minimum) : 0;
    }
    bool writeDemand(uint8_t handle, float demand) {
        if (!available(handle) || !isfinite(demand)) return false;
        auto& entry = entries[handle - Base];
        demand = fmaxf(0, fminf(1, demand));
        entry.value = entry.minimum + demand * (entry.maximum - entry.minimum);
        return true;
    }
    void resetForMode(SysMode mode) {
        const uint8_t bit = 1u << uint8_t(mode);
        for (uint8_t i = 0; i < count; ++i)
            if (entries[i].resetModes & bit) entries[i].value = entries[i].initial;
    }
    void clear() { count = 0; }
    void resetUnits() { for(unsigned i=0;i<count;++i) entries[i].displayUnit=0; }
    void noteUnit(int handle, char unit) {
        if(handle<Base || handle>=Base+count)return;
        auto& current=entries[handle-Base].displayUnit;
        current=!current || current==unit ? unit : '?';
    }

    static bool valid(JsonVariantConst source) {
        if (source.isNull()) return true;
        if (!source.is<JsonArrayConst>() || source.size() > Capacity) return false;
        JsonArrayConst array = source.as<JsonArrayConst>();
        for (size_t i = 0; i < array.size(); ++i) {
            if (!array[i].is<JsonObjectConst>()) return false;
            const auto row = array[i].as<JsonObjectConst>();
            const char* id = row["id"] | "";
            const char* name = row["name"] | "";
            if (id[0] != '$' || !id[1] || strlen(id) >= sizeof(Definition::id) ||
                !name[0] || strlen(name) >= sizeof(Definition::name)) return false;
            for (const char* c = id + 1; *c; ++c)
                if (!((*c >= 'a' && *c <= 'z') || (*c >= '0' && *c <= '9') || *c == '_')) return false;
            for (size_t j = 0; j < i; ++j)
                if (!strcmp(array[j]["id"] | "", id)) return false;
            if (!row["minimum"].is<float>() || !row["maximum"].is<float>() ||
                !row["initial"].is<float>()) return false;
            if (!row["reset_modes"].isNull() &&
                (!row["reset_modes"].is<uint8_t>() || row["reset_modes"].as<uint8_t>() > ResetModeMask)) return false;
            const float lo = row["minimum"], hi = row["maximum"], initial = row["initial"];
            if (!isfinite(lo) || !isfinite(hi) || !isfinite(initial) ||
                lo < -10000000 || hi > 10000000 || hi <= lo ||
                initial < lo || initial > hi) return false;
        }
        return true;
    }
    bool load(JsonVariantConst source) {
        if (!valid(source)) return false;
        clear();
        for (JsonObjectConst row : source.as<JsonArrayConst>()) {
            auto& entry = entries[count++];
            entry.displayUnit=0;
            strcpy(entry.id, row["id"] | "");
            strcpy(entry.name, row["name"] | "");
            entry.minimum = row["minimum"];
            entry.maximum = row["maximum"];
            entry.initial = row["initial"];
            entry.resetModes = row["reset_modes"] | DefaultResetModes;
            entry.value = entry.initial;
        }
        return true;
    }
    void save(JsonObject destination) const {
        if (!count) return;
        auto rows = destination["variables"].to<JsonArray>();
        for (uint8_t i = 0; i < count; ++i) {
            const auto& entry = entries[i];
            auto row = rows.add<JsonObject>();
            row["id"] = entry.id;
            row["name"] = entry.name;
            row["minimum"] = entry.minimum;
            row["maximum"] = entry.maximum;
            row["initial"] = entry.initial;
            row["reset_modes"] = entry.resetModes;
        }
    }

private:
    uint8_t count = 0;
    Definition entries[Capacity] = {};
};
