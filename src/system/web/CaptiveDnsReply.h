#pragma once

#include <stddef.h>
#include <stdint.h>
#include <string.h>

// Builds the reply to one captive portal DNS question: every name resolves to
// the ECU, except those of the Windows connection check. Pure code without allocation, so host tests cover it.
namespace CaptiveDnsReply {

constexpr size_t HEADER_BYTES = 12;
constexpr size_t MAX_NAME_BYTES = 255;
constexpr size_t MAX_BYTES = HEADER_BYTES + MAX_NAME_BYTES + 4 + 34;

// Room that a reply to a packet of this length can need.
constexpr size_t capacity(size_t length) { return length + 34 < MAX_BYTES ? length + 34 : MAX_BYTES; }

// Windows looks these names up on every network. Any answer from the ECU counts as
// a sign-in network, and Windows then opens its own page in the browser. On a PC
// with a second connection that page comes from the internet (msn.com). Without
// the names Windows only notes that this Wi-Fi has no internet.
// `name` is the question's name with its closing zero, `length` bytes in all.
inline bool isWindowsCheck(const uint8_t* name, size_t length) {
    static constexpr char zones[2][22] = {"\x0Fmsftconnecttest\x03" "com", "\x08msftncsi\x03" "com"};
    for (const char* zone : zones) {
        const size_t size = strlen(zone) + 1;
        if (length < size) continue;
        size_t at = 0;
        while (at < size) {
            uint8_t byte = name[length - size + at];
            if (byte >= 'A' && byte <= 'Z') byte += 32;
            if (byte != uint8_t(zone[at])) break;
            ++at;
        }
        if (at == size) return true;
    }
    return false;
}

// Returns the reply length, or 0 when the packet deserves no reply.
// `reply` must hold capacity(length). `address` is the IPv4 address in network order.
inline size_t build(const uint8_t* query, size_t length, const uint8_t address[4], uint8_t* reply) {
    if (length < HEADER_BYTES + 5 || (query[2] & 0x80)) return 0; // Too short, or a response.
    memcpy(reply, query, HEADER_BYTES);
    reply[2] |= 0x80;
    memset(reply + 6, 0, 6); // No answer, authority or additional records yet.
    if ((query[2] & 0x78) || query[4] || query[5] != 1) {
        reply[3] = (reply[3] & 0xF0) | 3;
        reply[4] = reply[5] = 0;
        return HEADER_BYTES;
    }

    size_t at = HEADER_BYTES;
    while (at < length && query[at]) {
        if (query[at] > 63) return 0; // A question never uses compression.
        at += query[at] + 1U;
    }
    if (++at + 4 > length || at - HEADER_BYTES > MAX_NAME_BYTES) return 0;
    const bool windowsCheck = isWindowsCheck(query + HEADER_BYTES, at - HEADER_BYTES);
    const uint16_t type = (query[at] << 8) | query[at + 1];
    at += 4;
    memcpy(reply + HEADER_BYTES, query + HEADER_BYTES, at - HEADER_BYTES);

    if (windowsCheck) {
        reply[3] = (reply[3] & 0xF0) | 3; // No such name.
    } else if (type == 1 || type == 255) {
        // Name of the question, A, IN, 60 s, four address bytes.
        static constexpr uint8_t answer[] = {0xC0, 0x0C, 0, 1, 0, 1, 0, 0, 0, 60, 0, 4};
        memcpy(reply + at, answer, sizeof(answer));
        memcpy(reply + at + sizeof(answer), address, 4);
        reply[7] = 1;
        return at + sizeof(answer) + 4;
    }
    // Other record types do not exist. The SOA record lets a client keep that
    // answer for 5 s instead of asking again at once.
    static constexpr uint8_t none[] = {
        0xC0, 0x0C, 0, 6, 0, 1, 0, 0, 0, 5, 0, 22, 0, 0,
        0, 0, 0, 1, 0, 1, 0x86, 0xA0, 0, 0, 0x27, 0x10, 0, 0x0F, 0x42, 0x40, 0, 0, 0, 5};
    memcpy(reply + at, none, sizeof(none));
    reply[9] = 1;
    return at + sizeof(none);
}

} // namespace CaptiveDnsReply
