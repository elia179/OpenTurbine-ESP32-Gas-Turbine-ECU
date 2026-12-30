// The few C library functions that littlefs needs, and its checksum.
#include <stddef.h>
#include <stdint.h>

void *memcpy(void *to, const void *from, size_t size) {
  uint8_t *d = to; const uint8_t *s = from;
  while (size--) *d++ = *s++;
  return to;
}
void *memset(void *to, int value, size_t size) {
  uint8_t *d = to;
  while (size--) *d++ = (uint8_t)value;
  return to;
}
int memcmp(const void *a, const void *b, size_t size) {
  const uint8_t *x = a, *y = b;
  for (; size--; x++, y++) if (*x != *y) return *x - *y;
  return 0;
}
size_t strlen(const char *text) { size_t n = 0; while (text[n]) n++; return n; }
char *strchr(const char *text, int c) {
  for (;; text++) { if (*text == (char)c) return (char *)text; if (!*text) return NULL; }
}
size_t strspn(const char *text, const char *accept) { size_t n = 0; while (text[n] && strchr(accept, text[n])) n++; return n; }
size_t strcspn(const char *text, const char *reject) { size_t n = 0; while (text[n] && !strchr(reject, text[n])) n++; return n; }
char *strcpy(char *to, const char *from) { char *d = to; while ((*d++ = *from++)) {} return to; }
uint32_t lfs_crc(uint32_t crc, const void *buffer, size_t size) {
  const uint8_t *data = buffer;
  while (size--) {
    crc ^= *data++;
    for (int bit = 0; bit < 8; bit++) crc = (crc >> 1) ^ (0xedb88320u & (0u - (crc & 1)));
  }
  return crc;
}
