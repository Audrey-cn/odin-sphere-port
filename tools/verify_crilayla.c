// Optional independent decoder for verify_alignment.py. Decode from the end
// directly into the caller's bounded output. No dependency on cpk_extract.
#include <stdint.h>
#include <string.h>

typedef struct {
    const uint8_t *src;
    size_t remaining;
    uint32_t bits;
    unsigned available;
} Reader;

static int next(Reader *r, unsigned count) {
    while (r->available < count) {
        if (!r->remaining) return -1;
        r->bits = (r->bits << 8) | r->src[--r->remaining];
        r->available += 8;
    }
    r->available -= count;
    return (r->bits >> r->available) & ((1u << count) - 1);
}

static uint32_t le32(const uint8_t *s) {
    return s[0] | ((uint32_t)s[1] << 8) | ((uint32_t)s[2] << 16) | ((uint32_t)s[3] << 24);
}

int decode(const uint8_t *src, size_t n, uint8_t *dst, size_t len) {
    if (n < 272 || memcmp(src, "CRILAYLA", 8) || len < 256) return 1;
    uint32_t bytes = le32(src + 8), compressed = le32(src + 12);
    if (bytes != len - 256 || compressed > n - 272) return 2;
    Reader r = {src + 16, compressed, 0, 0};
    memcpy(dst, src + 16 + compressed, 256);
    for (size_t p = len; p > 256;) {
        int back = next(&r, 1);
        if (back < 0) return 3;
        if (!back) {
            int literal = next(&r, 8);
            if (literal < 0) return 4;
            dst[--p] = (uint8_t)literal;
            continue;
        }
        int delta = next(&r, 13);
        if (delta < 0 || (size_t)delta + 3 > len - p) return 5;
        size_t count = 3;
        for (unsigned k = 2;; k = k == 2 ? 3 : k == 3 ? 5 : 8) {
            int value = next(&r, k);
            if (value < 0) return 6;
            count += value;
            if (count > p - 256) return 7;
            if (value != (1 << k) - 1) break;
        }
        while (count--) {
            --p;
            dst[p] = dst[p + delta + 3];
        }
    }
    return 0;
}
