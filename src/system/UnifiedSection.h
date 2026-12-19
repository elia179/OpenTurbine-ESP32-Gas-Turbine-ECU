#pragma once
#include <stddef.h>
#include <ctype.h>
#include <string.h>

// The caller opens the unified file at offset zero. Locate an object without
// a second JSON tree. After success seek explicitly to the returned offset.
template<class Reader>
bool locateUnifiedSection(Reader& source, const char* section,
                          size_t& objectStart, size_t& objectLen) {
    objectStart = 0;
    objectLen = 0;
    if (!source || !section || !*section) return false;
    int depth = 0;
    bool inString = false;
    bool escaped = false;
    bool expectingKey = false;
    bool capturingKey = false;
    char key[24] = {};
    size_t keyLen = 0;
    bool found = false;
    // Keep filesystem calls out of the byte scanner on the AsyncTCP task.
    // The logical offset excludes bytes prefetched beyond the closing brace.
    uint8_t bytes[128];
    size_t cursor = 0, filled = 0, consumed = 0;
    auto nextByte = [&]() -> int {
        if (cursor == filled) {
            filled = source.read(bytes, sizeof(bytes));
            if (!filled || filled > sizeof(bytes)) return -1;
            cursor = 0;
        }
        ++consumed;
        return bytes[cursor++];
    };
    int byteRead;
    while ((byteRead = nextByte()) >= 0) {
        const char ch = static_cast<char>(byteRead);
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
    if (!found) return false;
    int next = -1;
    do { next = nextByte(); } while (next >= 0 && isspace(next));
    if (next != ':') return false;
    do { next = nextByte(); } while (next >= 0 && isspace(next));
    if (next != '{') return false;
    objectStart = consumed - 1;
    int objectDepth = 1;
    inString = false;
    escaped = false;
    while (objectDepth > 0 && (byteRead = nextByte()) >= 0) {
        const char ch = static_cast<char>(byteRead);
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
    const size_t objectEnd = consumed;
    if (objectDepth != 0 || inString || objectEnd <= objectStart) return false;
    objectLen = objectEnd - objectStart;
    return true;
}
