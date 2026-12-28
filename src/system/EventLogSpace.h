#pragma once
#include <stddef.h>

// Decides how the event log shares a nearly full filesystem.
//
// Web assets and a large engine setup can leave a 4 MB Classic with less free
// space than the general reserve. Requiring the full reserve there stopped
// event recording completely, and compacting the log on every retry erased its
// history without freeing enough. A small log is therefore always allowed, as
// long as a complete configuration save still fits beside it.
namespace EventLogSpace {
inline constexpr size_t GUARANTEED_LOG_BYTES = 8 * 1024;
// A save needs a new engine file (up to 32 KiB) and a settings stage (16 KiB)
// next to the current file, plus one block for metadata.
inline constexpr size_t SAVE_HEADROOM_BYTES = 52 * 1024;

// With run logging on, a Classic shares about 28 KiB between events and run
// logs. Events used to grow until every run log was evicted, so they get a
// fixed part there and the newest run log keeps the rest.
inline constexpr size_t SHARED_LOG_BYTES = 12 * 1024;
inline constexpr size_t UNLIMITED = static_cast<size_t>(-1);

// A limited event log has its part set aside by the run log, so it only has to
// leave the largest save. Otherwise a full part would evict the newest run log.
inline size_t eventReserve(size_t reserveBytes, size_t limitBytes) {
    return limitBytes == UNLIMITED || reserveBytes < SAVE_HEADROOM_BYTES ? reserveBytes : SAVE_HEADROOM_BYTES;
}
// Space the event log may still take from the filesystem, in whole blocks.
inline size_t growth(size_t limitBytes, size_t logBytes) {
    if (limitBytes == UNLIMITED) return 4096;
    const size_t allocated = (logBytes + 4095) / 4096 * 4096;
    return limitBytes > allocated ? limitBytes - allocated : 0;
}
// Records to drop: one fifth, or as many as it takes to be a quarter below the limit.
inline int recordsToDrop(int records, size_t logBytes, size_t limitBytes) {
    int drop = records / 5;
    if (limitBytes != UNLIMITED && logBytes > limitBytes / 4 * 3) {
        const int excess = static_cast<int>(
            static_cast<unsigned long long>(records) * (logBytes - limitBytes / 4 * 3) / logBytes) + 1;
        if (excess > drop) drop = excess;
    }
    return drop > 1 ? drop : 1;
}

inline bool belowReserve(size_t freeBytes, size_t reserveBytes, size_t recordBytes) {
    return freeBytes < reserveBytes + recordBytes;
}
inline bool withinGuarantee(size_t logBytes, size_t recordBytes) {
    return logBytes + recordBytes <= GUARANTEED_LOG_BYTES;
}
// Trimming a log that is already small cannot restore the reserve.
inline bool shouldCompact(size_t freeBytes, size_t reserveBytes,
                          size_t logBytes, size_t recordBytes) {
    return belowReserve(freeBytes, reserveBytes, recordBytes) &&
           !withinGuarantee(logBytes, recordBytes);
}
inline bool canAppend(size_t freeBytes, size_t reserveBytes,
                      size_t logBytes, size_t recordBytes) {
    return !belowReserve(freeBytes, reserveBytes, recordBytes) ||
           (withinGuarantee(logBytes, recordBytes) && freeBytes >= SAVE_HEADROOM_BYTES);
}
}  // namespace EventLogSpace
