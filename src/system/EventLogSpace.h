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
