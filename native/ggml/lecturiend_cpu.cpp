// Matrix multiplication for x86 processors with AVX2 or AVX-VNNI. scripts/build-cpu.mjs compiles this file into the
// processor libraries of llama.cpp and transcribe.cpp (ggml, MIT).
//
// ggml multiplies one row of weights with one or a few activation vectors and then adds the lanes of each result. Here
// the activations are transposed: four consecutive values of eight vectors form one register, and four weights are
// broadcast to all of its lanes. Each lane then belongs to one result, which removes the horizontal additions, the
// transfer of signs between the operands and most conversions to floating point. The weights stay as they are in the
// model file and need no additional memory.
//
// The integer sums are exactly those of ggml. Only the order of the additions in floating point differs.
#include "lecturiend_cpu.h"
#include "ggml-cpu-impl.h"
#include "ggml-cpu.h"
#include "ggml-impl.h"
#include "simd-mappings.h"
#define GGML_COMMON_DECL_CPP
#include "ggml-common.h"
#include <algorithm>
#include <cstdint>
#include <cstring>
#include <type_traits>

#if defined(__AVX2__) && defined(__FMA__) && defined(__F16C__) && !defined(__AVX512F__)
#include <immintrin.h>

namespace {

constexpr int kLanes = 8;    // activation vectors per band
constexpr int kTile = 4;     // rows per kernel
constexpr int kRows = 16;    // rows of weights unpacked at a time
constexpr int kSingle = 2;   // up to this number of vectors beyond a multiple of eight are computed one by one
constexpr int kNarrow = 4;   // rows unpacked at a time if there are at most two bands
constexpr int kColumns = 256; // activation vectors processed per pass over the weights

#define INLINE inline __attribute__((always_inline))

// ---- layouts --------------------------------------------------------------

/** 32 values of eight activation vectors for Q8_0 weights. */
struct alignas(32) Act8 {
    int8_t  q[8][32];
    int32_t bias[kLanes];   // -128 * sum of the values: the weights are shifted to unsigned bytes
    float   d[kLanes];
};

/** 256 values of eight activation vectors for K-quant weights. */
struct alignas(32) ActK {
    int8_t  q[64][32];
    int16_t sums[8][2 * kLanes]; // sums per sub-block, as pairs of neighboring sub-blocks
    float   d[kLanes];
};

/** 32 values of one activation vector for Q8_0 weights. */
struct alignas(32) Vec8 {
    int8_t  q[32];
    int32_t bias[8];        // -128 * sum of the values, in the first lane
    float   d;
};

/** 256 values of one activation vector for K-quant weights. */
struct alignas(32) VecK {
    int8_t  q[QK_K];
    int16_t sums[16];       // of 16 values each, or of 32 in the first half
    float   d;
};

struct alignas(32) Wgt8 {
    uint8_t q[32];
#if !defined(__AVXVNNI__)
    int8_t  s[32];
#endif
};

struct alignas(32) WgtK {
    uint8_t q[QK_K];
    int32_t scale[16];
    int32_t min[8];         // pairs of 16-bit factors for ActK::sums
    float   d, dmin;
};

INLINE __m256 half8(const ggml_half * x) { return _mm256_cvtph_ps(_mm_loadu_si128((const __m128i *) x)); }

/** Half-precision value. The table of ggml is faster for single values than the conversion instruction. */
INLINE float wide(ggml_half x) { return GGML_CPU_FP16_TO_FP32(x); }

INLINE void transpose8(__m256i v[8]) {
    __m256i a[8], b[8];
    for (int i = 0; i < 4; i++) {
        a[2 * i]     = _mm256_unpacklo_epi32(v[2 * i], v[2 * i + 1]);
        a[2 * i + 1] = _mm256_unpackhi_epi32(v[2 * i], v[2 * i + 1]);
    }
    for (int i = 0; i < 2; i++) {
        b[4 * i]     = _mm256_unpacklo_epi64(a[4 * i], a[4 * i + 2]);
        b[4 * i + 1] = _mm256_unpackhi_epi64(a[4 * i], a[4 * i + 2]);
        b[4 * i + 2] = _mm256_unpacklo_epi64(a[4 * i + 1], a[4 * i + 3]);
        b[4 * i + 3] = _mm256_unpackhi_epi64(a[4 * i + 1], a[4 * i + 3]);
    }
    for (int i = 0; i < 4; i++) {
        v[i]     = _mm256_permute2x128_si256(b[i], b[i + 4], 0x20);
        v[i + 4] = _mm256_permute2x128_si256(b[i], b[i + 4], 0x31);
    }
}

// ---- activations ----------------------------------------------------------

/** Rounds 32 values to bytes. Same rounding as ggml: nearest, ties to even. */
INLINE __m256i bytes32(const float * x, __m256 scale) {
    __m256i i[4];
    for (int k = 0; k < 4; k++) i[k] = _mm256_cvtps_epi32(_mm256_mul_ps(_mm256_loadu_ps(x + 8 * k), scale));
    const __m256i p = _mm256_packs_epi16(_mm256_packs_epi32(i[0], i[1]), _mm256_packs_epi32(i[2], i[3]));
    return _mm256_permutevar8x32_epi32(p, _mm256_setr_epi32(0, 4, 1, 5, 2, 6, 3, 7));
}

INLINE float highest(__m256 v) {
    __m128 m = _mm_max_ps(_mm256_castps256_ps128(v), _mm256_extractf128_ps(v, 1));
    m = _mm_max_ps(m, _mm_movehl_ps(m, m));
    return _mm_cvtss_f32(_mm_max_ss(m, _mm_shuffle_ps(m, m, 1)));
}

/** One block of up to eight vectors, as quantize_row_q8_0 for x86, which divides differently from the reference. */
void pack8(const float * const * x, int n, Act8 & out) {
    const __m256 sign = _mm256_set1_ps(-0.0f);
    __m256i v[8];
    alignas(16) ggml_half h[8];
    for (int c = 0; c < kLanes; c++) {
        if (c >= n) { v[c] = _mm256_setzero_si256(); out.d[c] = 0; continue; }
        __m256 m = _mm256_setzero_ps();
        for (int k = 0; k < 4; k++) m = _mm256_max_ps(m, _mm256_andnot_ps(sign, _mm256_loadu_ps(x[c] + 8 * k)));
        const float top = highest(m);
        v[c] = bytes32(x[c], _mm256_set1_ps(top != 0.f ? 127.f / top : 0.f));
        out.d[c] = top / 127.f;
    }
    // ggml stores the scale in half precision.
    _mm_store_si128((__m128i *) h, _mm256_cvtps_ph(_mm256_load_ps(out.d), _MM_FROUND_TO_NEAREST_INT));
    _mm256_store_ps(out.d, half8(h));
    transpose8(v);
    __m256i sum = _mm256_setzero_si256();
    const __m256i one = _mm256_set1_epi8(1), one16 = _mm256_set1_epi16(1);
    for (int g = 0; g < 8; g++) {
        _mm256_store_si256((__m256i *) out.q[g], v[g]);
        sum = _mm256_add_epi32(sum, _mm256_madd_epi16(_mm256_maddubs_epi16(one, v[g]), one16));
    }
    _mm256_store_si256((__m256i *) out.bias, _mm256_sub_epi32(_mm256_setzero_si256(), _mm256_slli_epi32(sum, 7)));
}

/** The value of largest magnitude; the first one if several are equal, as in ggml. */
INLINE float extreme(const float * x) {
    const __m256 sign = _mm256_set1_ps(-0.0f);
    __m256 m = _mm256_setzero_ps();
    for (int k = 0; k < QK_K; k += 8) m = _mm256_max_ps(m, _mm256_andnot_ps(sign, _mm256_loadu_ps(x + k)));
    const float a = highest(m);
    if (a == 0) return 0;
    const __m256 t = _mm256_set1_ps(a);
    for (int k = 0; k < QK_K; k += 8) {
        const int hit = _mm256_movemask_ps(_mm256_cmp_ps(_mm256_andnot_ps(sign, _mm256_loadu_ps(x + k)), t, _CMP_EQ_OQ));
        if (hit) return x[k + __builtin_ctz(hit)];
    }
    return 0; // not a number
}

/** One super-block of up to eight vectors, as quantize_row_q8_K. */
void packK(const float * const * x, int n, int width, ActK & out) {
    float f[kLanes];
    int16_t part[kLanes][16];
    for (int c = 0; c < kLanes; c++) {
        const float top = c < n ? extreme(x[c]) : 0;
        f[c] = top != 0 ? -127.f / top : 0;
        out.d[c] = top != 0 ? 1 / f[c] : 0;
    }
    const __m256i one = _mm256_set1_epi8(1), one16 = _mm256_set1_epi16(1);
    memset(part, 0, sizeof part);
    for (int s = 0; s < 8; s++) {
        __m256i v[8];
        for (int c = 0; c < kLanes; c++) {
            if (c >= n || f[c] == 0) { v[c] = _mm256_setzero_si256(); continue; }
            v[c] = bytes32(x[c] + 32 * s, _mm256_set1_ps(f[c]));
            const __m256i p = _mm256_madd_epi16(_mm256_maddubs_epi16(one, v[c]), one16);
            const __m128i a = _mm256_castsi256_si128(p), b = _mm256_extracti128_si256(p, 1);
            const __m128i h = _mm_hadd_epi32(_mm_hadd_epi32(a, b), _mm_setzero_si128());
            part[c][2 * s] = (int16_t) _mm_extract_epi32(h, 0);
            part[c][2 * s + 1] = (int16_t) _mm_extract_epi32(h, 1);
        }
        transpose8(v);
        for (int g = 0; g < 8; g++) _mm256_store_si256((__m256i *) out.q[8 * s + g], v[g]);
    }
    for (int c = 0; c < kLanes; c++) {
        if (width == 16) for (int p = 0; p < 16; p++) out.sums[p / 2][2 * c + p % 2] = part[c][p];
        else for (int p = 0; p < 8; p++) out.sums[p / 2][2 * c + p % 2] = (int16_t) (part[c][2 * p] + part[c][2 * p + 1]);
    }
}

INLINE float total(__m256 v) {
    __m128 s = _mm_add_ps(_mm256_castps256_ps128(v), _mm256_extractf128_ps(v, 1));
    s = _mm_add_ps(s, _mm_movehl_ps(s, s));
    return _mm_cvtss_f32(_mm_add_ss(s, _mm_movehdup_ps(s)));
}

/** One block of one vector. */
void pack(const float * x, Vec8 & out) {
    const __m256 sign = _mm256_set1_ps(-0.0f);
    __m256 m = _mm256_setzero_ps();
    for (int k = 0; k < 32; k += 8) m = _mm256_max_ps(m, _mm256_andnot_ps(sign, _mm256_loadu_ps(x + k)));
    const float top = highest(m);
    const __m256i v = bytes32(x, _mm256_set1_ps(top != 0.f ? 127.f / top : 0.f));
    _mm256_store_si256((__m256i *) out.q, v);
    const __m256i p = _mm256_madd_epi16(_mm256_maddubs_epi16(_mm256_set1_epi8(1), v), _mm256_set1_epi16(1));
    const __m128i h = _mm_add_epi32(_mm256_castsi256_si128(p), _mm256_extracti128_si256(p, 1));
    _mm256_store_si256((__m256i *) out.bias, _mm256_setr_epi32(-128 * _mm_extract_epi32(_mm_hadd_epi32(_mm_hadd_epi32(h, h), h), 0), 0, 0, 0, 0, 0, 0, 0));
    out.d = _mm_cvtss_f32(_mm_cvtph_ps(_mm_cvtps_ph(_mm_set_ss(top / 127.f), _MM_FROUND_TO_NEAREST_INT)));
}

/** One super-block of one vector. */
void pack(const float * x, int width, VecK & out) {
    const float top = extreme(x), f = top != 0 ? -127.f / top : 0;
    out.d = top != 0 ? 1 / f : 0;
    for (int s = 0; s < 8; s++) {
        const __m256i v = bytes32(x + 32 * s, _mm256_set1_ps(f));
        _mm256_store_si256((__m256i *) (out.q + 32 * s), v);
        const __m256i p = _mm256_madd_epi16(_mm256_maddubs_epi16(_mm256_set1_epi8(1), v), _mm256_set1_epi16(1));
        const __m128i h = _mm_hadd_epi32(_mm_hadd_epi32(_mm256_castsi256_si128(p), _mm256_extracti128_si256(p, 1)), _mm_setzero_si128());
        const int first = _mm_extract_epi32(h, 0), second = _mm_extract_epi32(h, 1);
        if (width == 32) out.sums[s] = (int16_t) (first + second);
        else { out.sums[2 * s] = (int16_t) first; out.sums[2 * s + 1] = (int16_t) second; }
    }
}

/** Eight vectors of floating-point values, interleaved. */
void packF(const float * const * x, int n, int64_t k, float * out) {
    static const float zero[8] = {};
    int64_t i = 0;
    for (; i + 8 <= k; i += 8) {
        __m256i v[8];
        for (int c = 0; c < kLanes; c++) v[c] = _mm256_loadu_si256((const __m256i *) (c < n ? x[c] + i : zero));
        transpose8(v);
        for (int j = 0; j < 8; j++) _mm256_storeu_si256((__m256i *) (out + 8 * (i + j)), v[j]);
    }
    for (; i < k; i++) for (int c = 0; c < kLanes; c++) out[8 * i + c] = c < n ? x[c][i] : 0;
}

// ---- weights --------------------------------------------------------------

INLINE void nibbles(const uint8_t * src, uint8_t * low, uint8_t * high) {
    const __m256i m = _mm256_set1_epi8(15), v = _mm256_loadu_si256((const __m256i *) src);
    _mm256_store_si256((__m256i *) low, _mm256_and_si256(v, m));
    _mm256_store_si256((__m256i *) high, _mm256_and_si256(_mm256_srli_epi16(v, 4), m));
}

/** Twelve bytes of Q4_K and Q5_K blocks hold eight scales and eight minima of six bits. */
INLINE __m128i factors(const uint8_t * packed) {
    uint32_t u[3];
    memcpy(u, packed, 12);
    return _mm_set_epi32(((u[2] >> 4) & 0x0f0f0f0f) | (((u[1] >> 6) & 0x03030303) << 4), u[1] & 0x3f3f3f3f,
                         (u[2] & 0x0f0f0f0f) | (((u[0] >> 6) & 0x03030303) << 4), u[0] & 0x3f3f3f3f);
}

INLINE void factors(const uint8_t * packed, WgtK & w) {
    const __m128i v = factors(packed);
    _mm256_store_si256((__m256i *) w.scale, _mm256_cvtepu8_epi32(v));
    _mm_store_si128((__m128i *) w.min, _mm_cvtepu8_epi16(_mm_unpackhi_epi64(v, v)));
}

INLINE void unpack(const block_q4_K & b, WgtK & w) {
    w.d = wide(b.data.data.d);
    w.dmin = wide(b.data.data.dmin);
    factors(b.scales, w);
    for (int j = 0; j < 4; j++) nibbles(b.qs + 32 * j, w.q + 64 * j, w.q + 64 * j + 32);
}

INLINE void unpack(const block_q5_K & b, WgtK & w) {
    w.d = wide(b.data.data.d);
    w.dmin = wide(b.data.data.dmin);
    factors(b.scales, w);
    const __m256i m = _mm256_set1_epi8(15), bit = _mm256_set1_epi8(16);
    __m256i high = _mm256_loadu_si256((const __m256i *) b.qh);
    for (int j = 0; j < 4; j++) {
        const __m256i v = _mm256_loadu_si256((const __m256i *) (b.qs + 32 * j));
        // Bits 2j and 2j+1 of `high` are the fifth bits of the two halves.
        const __m256i h0 = _mm256_and_si256(_mm256_slli_epi16(high, 4), bit), h1 = _mm256_and_si256(_mm256_slli_epi16(high, 3), bit);
        high = _mm256_srli_epi16(high, 2);
        _mm256_store_si256((__m256i *) (w.q + 64 * j), _mm256_or_si256(_mm256_and_si256(v, m), h0));
        _mm256_store_si256((__m256i *) (w.q + 64 * j + 32), _mm256_or_si256(_mm256_and_si256(_mm256_srli_epi16(v, 4), m), h1));
    }
}

INLINE void unpack(const block_q6_K & b, WgtK & w) {
    w.d = wide(b.d);
    w.dmin = 32 * w.d; // the codes are stored with an offset of 32
    const __m128i s = _mm_loadu_si128((const __m128i *) b.scales);
    _mm256_store_si256((__m256i *) w.scale, _mm256_cvtepi8_epi32(s));
    _mm256_store_si256((__m256i *) (w.scale + 8), _mm256_cvtepi8_epi32(_mm_unpackhi_epi64(s, s)));
    _mm256_store_si256((__m256i *) w.min, _mm256_cvtepi8_epi16(s));
    const __m256i m = _mm256_set1_epi8(15), two = _mm256_set1_epi8(48);
    for (int j = 0; j < 2; j++) {
        const __m256i v0 = _mm256_loadu_si256((const __m256i *) (b.ql + 64 * j)), v1 = _mm256_loadu_si256((const __m256i *) (b.ql + 64 * j + 32));
        const __m256i h = _mm256_loadu_si256((const __m256i *) (b.qh + 32 * j));
        uint8_t * o = w.q + 128 * j;
        _mm256_store_si256((__m256i *) o, _mm256_or_si256(_mm256_and_si256(v0, m), _mm256_and_si256(_mm256_slli_epi16(h, 4), two)));
        _mm256_store_si256((__m256i *) (o + 32), _mm256_or_si256(_mm256_and_si256(v1, m), _mm256_and_si256(_mm256_slli_epi16(h, 2), two)));
        _mm256_store_si256((__m256i *) (o + 64), _mm256_or_si256(_mm256_and_si256(_mm256_srli_epi16(v0, 4), m), _mm256_and_si256(h, two)));
        _mm256_store_si256((__m256i *) (o + 96), _mm256_or_si256(_mm256_and_si256(_mm256_srli_epi16(v1, 4), m), _mm256_and_si256(_mm256_srli_epi16(h, 2), two)));
    }
}

// ---- kernels --------------------------------------------------------------

/** Sum of four products per lane. */
INLINE __m256i dot4(__m256i acc, __m256i u, __m256i s) {
#if defined(__AVXVNNI__)
    return _mm256_dpbusd_avx_epi32(acc, u, s);
#else
    return _mm256_add_epi32(acc, _mm256_madd_epi16(_mm256_maddubs_epi16(u, s), _mm256_set1_epi16(1)));
#endif
}

INLINE __m256i dot2(__m256i acc, __m256i a, __m256i b) {
#if defined(__AVXVNNI__)
    return _mm256_dpwssd_avx_epi32(acc, a, b);
#else
    return _mm256_add_epi32(acc, _mm256_madd_epi16(a, b));
#endif
}

INLINE __m256i all4(const void * p) {
    int32_t v;
    memcpy(&v, p, 4);
    return _mm256_set1_epi32(v);
}

/**
 * R rows of Q8_0 weights with N bands of activations. Several rows at a time keep both multiplication ports busy
 * despite the latency of the instruction, and use every loaded activation register R times.
 */
template <int R, int N>
void tile8(const Wgt8 (* w)[64], const float (* dw)[64], const Act8 * const * act, int nb, float * out, size_t stride) {
    for (int b = 0; b < nb; b++) {
        __m256i a[R][N];
        #pragma GCC unroll 8
        for (int i = 0; i < N; i++) {
#if defined(__AVXVNNI__)
            const __m256i start = _mm256_load_si256((const __m256i *) act[i][b].bias);
#else
            const __m256i start = _mm256_setzero_si256();
#endif
            #pragma GCC unroll 8
            for (int r = 0; r < R; r++) a[r][i] = start;
        }
        #pragma GCC unroll 8
        for (int g = 0; g < 8; g++) {
            __m256i x[N];
            #pragma GCC unroll 8
            for (int i = 0; i < N; i++) x[i] = _mm256_load_si256((const __m256i *) act[i][b].q[g]);
            #pragma GCC unroll 8
            for (int r = 0; r < R; r++) {
                const __m256i u = all4(w[r][b].q + 4 * g);
#if !defined(__AVXVNNI__)
                // Sums of two products must fit into 16 bits here, which requires factors of at most 127.
                const __m256i s = all4(w[r][b].s + 4 * g);
#endif
                #pragma GCC unroll 8
                for (int i = 0; i < N; i++)
#if defined(__AVXVNNI__)
                    a[r][i] = dot4(a[r][i], u, x[i]);
#else
                    a[r][i] = dot4(a[r][i], u, _mm256_sign_epi8(x[i], s));
#endif
            }
        }
        #pragma GCC unroll 8
        for (int i = 0; i < N; i++) {
            const __m256 d = _mm256_load_ps(act[i][b].d);
            #pragma GCC unroll 8
            for (int r = 0; r < R; r++) {
                float * o = out + stride * r + kLanes * i;
                _mm256_storeu_ps(o, _mm256_fmadd_ps(_mm256_cvtepi32_ps(a[r][i]), _mm256_mul_ps(_mm256_broadcast_ss(dw[r] + b), d), _mm256_loadu_ps(o)));
            }
        }
    }
}

/** The same for K-quants. WIDTH: size of a sub-block, BITS: size of a code. */
template <int R, int N, int WIDTH, int BITS>
void tileK(const WgtK (* w)[8], const ActK * const * act, int nb, float * out, size_t stride) {
    constexpr int G = WIDTH / 4;
    for (int b = 0; b < nb; b++) {
        __m256i total[R][N];
        #pragma GCC unroll 8
        for (int r = 0; r < R; r++)
            #pragma GCC unroll 8
            for (int i = 0; i < N; i++) total[r][i] = _mm256_setzero_si256();
        for (int s = 0; s < QK_K / WIDTH; s++) {
#if defined(__AVXVNNI__)
            constexpr int STEP = G;
#else
            // Sums of pairs stay in 16 bits as long as they fit, so that one multiplication by the scale serves several.
            constexpr int STEP = BITS == 4 ? 8 : BITS == 5 ? 4 : 2;
#endif
            for (int g0 = 0; g0 < G; g0 += STEP) {
                __m256i a[R][N];
                #pragma GCC unroll 8
                for (int r = 0; r < R; r++)
                    #pragma GCC unroll 8
                    for (int i = 0; i < N; i++) a[r][i] = _mm256_setzero_si256();
                #pragma GCC unroll 8
                for (int g = g0; g < g0 + STEP; g++) {
                    __m256i x[N];
                    #pragma GCC unroll 8
                    for (int i = 0; i < N; i++) x[i] = _mm256_load_si256((const __m256i *) act[i][b].q[G * s + g]);
                    #pragma GCC unroll 8
                    for (int r = 0; r < R; r++) {
                        const __m256i u = all4(w[r][b].q + WIDTH * s + 4 * g);
                        #pragma GCC unroll 8
                        for (int i = 0; i < N; i++)
#if defined(__AVXVNNI__)
                            a[r][i] = dot4(a[r][i], u, x[i]);
#else
                            a[r][i] = _mm256_add_epi16(a[r][i], _mm256_maddubs_epi16(u, x[i]));
#endif
                    }
                }
                #pragma GCC unroll 8
                for (int r = 0; r < R; r++)
                    #pragma GCC unroll 8
                    for (int i = 0; i < N; i++)
#if defined(__AVXVNNI__)
                        total[r][i] = _mm256_add_epi32(total[r][i], _mm256_mullo_epi32(a[r][i], _mm256_set1_epi32(w[r][b].scale[s])));
#else
                        total[r][i] = _mm256_add_epi32(total[r][i], _mm256_madd_epi16(a[r][i], _mm256_set1_epi16((int16_t) w[r][b].scale[s])));
#endif
            }
        }
        for (int r = 0; r < R; r++) {
            __m256i low[N];
            for (int i = 0; i < N; i++) low[i] = _mm256_setzero_si256();
            #pragma GCC unroll 8
            for (int p = 0; p < QK_K / WIDTH / 2; p++) {
                const __m256i m = _mm256_set1_epi32(w[r][b].min[p]);
                #pragma GCC unroll 8
                for (int i = 0; i < N; i++) low[i] = dot2(low[i], m, _mm256_load_si256((const __m256i *) act[i][b].sums[p]));
            }
            const __m256 d = _mm256_set1_ps(w[r][b].d), dmin = _mm256_set1_ps(w[r][b].dmin);
            for (int i = 0; i < N; i++) {
                float * o = out + stride * r + kLanes * i;
                const __m256 v = _mm256_fnmadd_ps(dmin, _mm256_cvtepi32_ps(low[i]), _mm256_mul_ps(d, _mm256_cvtepi32_ps(total[r][i])));
                _mm256_storeu_ps(o, _mm256_fmadd_ps(v, _mm256_load_ps(act[i][b].d), _mm256_loadu_ps(o)));
            }
        }
    }
}

/** Distance of the software prefetch. The hardware stops at page boundaries, which costs a fifth of the bandwidth. */
constexpr int kAhead = 2048;

template <typename T> INLINE void ahead(const T * p) {
    for (size_t o = 0; o < sizeof(T); o += 64) _mm_prefetch((const char *) p + kAhead + o, _MM_HINT_T0);
}

/**
 * One row of Q4_K or Q5_K weights with one vector. The codes stay in registers, and multiplying by the scale and adding
 * is one instruction. This is as fast as the memory allows.
 */
template <typename Block> float dotK(const Block * w, const VecK * x, int64_t nb) {
    constexpr bool five = std::is_same_v<Block, block_q5_K>;
    const __m256i m4 = _mm256_set1_epi8(15), bit = _mm256_set1_epi8(16);
    __m256 sum = _mm256_setzero_ps();
    __m128 low = _mm_setzero_ps();
    for (int64_t b = 0; b < nb; b++) {
        const Block & k = w[b];
        ahead(w + b);
        alignas(32) uint32_t f[8];
        const __m128i v = factors(k.scales);
        const __m256i pairs = _mm256_cvtepu8_epi32(v);
        _mm256_store_si256((__m256i *) f, _mm256_or_si256(pairs, _mm256_slli_epi32(pairs, 16)));
        __m256i high = m4;
        if constexpr (five) high = _mm256_loadu_si256((const __m256i *) k.qh);
        __m256i a = _mm256_setzero_si256();
        #pragma GCC unroll 8
        for (int j = 0; j < 4; j++) {
            const __m256i q = _mm256_loadu_si256((const __m256i *) (k.qs + 32 * j));
            __m256i q0 = _mm256_and_si256(q, m4), q1 = _mm256_and_si256(_mm256_srli_epi16(q, 4), m4);
            if constexpr (five) {
                q0 = _mm256_or_si256(q0, _mm256_and_si256(_mm256_slli_epi16(high, 4), bit));
                q1 = _mm256_or_si256(q1, _mm256_and_si256(_mm256_slli_epi16(high, 3), bit));
                high = _mm256_srli_epi16(high, 2);
            }
            a = dot2(a, _mm256_maddubs_epi16(q0, _mm256_load_si256((const __m256i *) (x[b].q + 64 * j))), all4(f + 2 * j));
            a = dot2(a, _mm256_maddubs_epi16(q1, _mm256_load_si256((const __m256i *) (x[b].q + 64 * j + 32))), all4(f + 2 * j + 1));
        }
        sum = _mm256_fmadd_ps(_mm256_cvtepi32_ps(a), _mm256_set1_ps(wide(k.data.data.d) * x[b].d), sum);
        const __m128i l = _mm_madd_epi16(_mm_cvtepu8_epi16(_mm_unpackhi_epi64(v, v)), _mm_load_si128((const __m128i *) x[b].sums));
        low = _mm_fmadd_ps(_mm_cvtepi32_ps(l), _mm_set1_ps(wide(k.data.data.dmin) * x[b].d), low);
    }
    return total(sum) - total(_mm256_zextps128_ps256(low));
}

float dotK(const block_q6_K * w, const VecK * x, int64_t nb) {
    const __m256i m4 = _mm256_set1_epi8(15), two = _mm256_set1_epi8(48);
    __m256 sum = _mm256_setzero_ps();
    for (int64_t b = 0; b < nb; b++) {
        const block_q6_K & k = w[b];
        ahead(w + b);
        const __m256i s16 = _mm256_cvtepi8_epi16(_mm_loadu_si128((const __m128i *) k.scales));
        // The scales of two neighboring sub-blocks, each as pairs of 16 bits in one half of the register.
        const __m256i even = _mm256_permute4x64_epi64(s16, 0xd8), lo = _mm256_unpacklo_epi16(even, even), hi = _mm256_unpackhi_epi16(even, even);
        __m256i a = _mm256_slli_epi32(_mm256_sub_epi32(_mm256_setzero_si256(), _mm256_madd_epi16(s16, _mm256_load_si256((const __m256i *) x[b].sums))), 5);
        #pragma GCC unroll 8
        for (int j = 0; j < 2; j++) {
            const __m256i v0 = _mm256_loadu_si256((const __m256i *) (k.ql + 64 * j)), v1 = _mm256_loadu_si256((const __m256i *) (k.ql + 64 * j + 32));
            const __m256i h = _mm256_loadu_si256((const __m256i *) (k.qh + 32 * j)), f = j ? hi : lo;
            const __m256i * q = (const __m256i *) (x[b].q + 128 * j);
            const __m256i c0 = _mm256_or_si256(_mm256_and_si256(v0, m4), _mm256_and_si256(_mm256_slli_epi16(h, 4), two));
            const __m256i c1 = _mm256_or_si256(_mm256_and_si256(v1, m4), _mm256_and_si256(_mm256_slli_epi16(h, 2), two));
            const __m256i c2 = _mm256_or_si256(_mm256_and_si256(_mm256_srli_epi16(v0, 4), m4), _mm256_and_si256(h, two));
            const __m256i c3 = _mm256_or_si256(_mm256_and_si256(_mm256_srli_epi16(v1, 4), m4), _mm256_and_si256(_mm256_srli_epi16(h, 2), two));
            a = dot2(a, _mm256_maddubs_epi16(c0, _mm256_load_si256(q)), _mm256_permutevar8x32_epi32(f, _mm256_setr_epi32(0, 0, 0, 0, 1, 1, 1, 1)));
            a = dot2(a, _mm256_maddubs_epi16(c1, _mm256_load_si256(q + 1)), _mm256_permutevar8x32_epi32(f, _mm256_setr_epi32(2, 2, 2, 2, 3, 3, 3, 3)));
            a = dot2(a, _mm256_maddubs_epi16(c2, _mm256_load_si256(q + 2)), _mm256_permutevar8x32_epi32(f, _mm256_setr_epi32(4, 4, 4, 4, 5, 5, 5, 5)));
            a = dot2(a, _mm256_maddubs_epi16(c3, _mm256_load_si256(q + 3)), _mm256_permutevar8x32_epi32(f, _mm256_setr_epi32(6, 6, 6, 6, 7, 7, 7, 7)));
        }
        sum = _mm256_fmadd_ps(_mm256_cvtepi32_ps(a), _mm256_set1_ps(wide(k.d) * x[b].d), sum);
    }
    return total(sum);
}

/** One row of Q8_0 weights with one vector. */
float dot8(const block_q8_0 * w, const Vec8 * x, int64_t nb) {
    const __m256i top = _mm256_set1_epi8((char) 0x80);
    __m256 sum[2] = { _mm256_setzero_ps(), _mm256_setzero_ps() };
    for (int64_t b = 0; b < nb; b++) {
        ahead(w + b);
        const __m256i v = _mm256_loadu_si256((const __m256i *) w[b].qs), q = _mm256_load_si256((const __m256i *) x[b].q);
#if defined(__AVXVNNI__)
        const __m256i a = dot4(_mm256_load_si256((const __m256i *) x[b].bias), _mm256_xor_si256(v, top), q);
#else
        const __m256i a = dot4(_mm256_setzero_si256(), _mm256_sign_epi8(v, v), _mm256_sign_epi8(q, v));
#endif
        sum[b % 2] = _mm256_fmadd_ps(_mm256_cvtepi32_ps(a), _mm256_set1_ps(wide(w[b].d) * x[b].d), sum[b % 2]);
    }
    (void) top;
    return total(_mm256_add_ps(sum[0], sum[1]));
}

/**
 * One row of Q8_0 weights with one vector of floating-point values, which are not rounded. The result is that of the
 * weights converted to F32, but only a quarter of the memory is read.
 */
float dotF(const block_q8_0 * w, const float * x, int64_t nb) {
    __m256 sum = _mm256_setzero_ps();
    for (int64_t b = 0; b < nb; b++, x += 32) {
        if (b % 2 == 0) ahead(w + b);
        __m256 a = _mm256_setzero_ps();
        #pragma GCC unroll 8
        for (int i = 0; i < 4; i++) {
            const __m256 v = _mm256_cvtepi32_ps(_mm256_cvtepi8_epi32(_mm_loadl_epi64((const __m128i *) (w[b].qs + 8 * i))));
            a = _mm256_fmadd_ps(v, _mm256_loadu_ps(x + 8 * i), a);
        }
        sum = _mm256_fmadd_ps(a, _mm256_set1_ps(wide(w[b].d)), sum);
    }
    return total(sum);
}

/** One row of F16 weights with N vectors of floating-point values. */
template <int N> void half(const ggml_half * w, const float * const * x, int64_t k, float * const * out, int64_t row) {
    constexpr int U = N == 1 ? 4 : N < 8 ? 2 : 1; // independent sums per vector
    __m256 a[N][U];
    for (auto & v : a) for (auto & u : v) u = _mm256_setzero_ps();
    int64_t i = 0;
    for (; i + 8 * U <= k; i += 8 * U) {
        if (i % 32 == 0) ahead(w + i);
        #pragma GCC unroll 8
        for (int u = 0; u < U; u++) {
            const __m256 v = half8(w + i + 8 * u);
            #pragma GCC unroll 8
            for (int c = 0; c < N; c++) a[c][u] = _mm256_fmadd_ps(v, _mm256_loadu_ps(x[c] + i + 8 * u), a[c][u]);
        }
    }
    for (int c = 0; c < N; c++) {
        for (int u = 1; u < U; u++) a[c][0] = _mm256_add_ps(a[c][0], a[c][u]);
        float t = total(a[c][0]);
        for (int64_t j = i; j < k; j++) t += wide(w[j]) * x[c][j];
        out[c][row] = t;
    }
}

/** R rows of F32 weights with N bands of interleaved vectors. */
template <int R, int N> void tileF(const char * w, size_t stride, const float * const * act, int64_t k, float * out) {
    __m256 a[R][N];
    #pragma GCC unroll 8
    for (int r = 0; r < R; r++)
        #pragma GCC unroll 8
        for (int i = 0; i < N; i++) a[r][i] = _mm256_loadu_ps(out + kColumns * r + kLanes * i);
    for (int64_t j = 0; j < k; j++) {
        __m256 x[N];
        #pragma GCC unroll 8
        for (int i = 0; i < N; i++) x[i] = _mm256_loadu_ps(act[i] + kLanes * j);
        #pragma GCC unroll 8
        for (int r = 0; r < R; r++) {
            const __m256 v = _mm256_broadcast_ss((const float *) (w + stride * r) + j);
            #pragma GCC unroll 8
            for (int i = 0; i < N; i++) a[r][i] = _mm256_fmadd_ps(v, x[i], a[r][i]);
        }
    }
    #pragma GCC unroll 8
    for (int r = 0; r < R; r++)
        #pragma GCC unroll 8
        for (int i = 0; i < N; i++) _mm256_storeu_ps(out + kColumns * r + kLanes * i, a[r][i]);
}

// ---- driver ---------------------------------------------------------------

enum class Way {
    None,
    Bytes,  // quantized weights, activations rounded to bytes
    Exact,  // Q8_0 or F16 weights, activations in floating point
    Floats, // F32 weights, activations in floating point
};

/** The activation formats that belong to a weight format. */
template <typename Block> struct Formats { using Act = ActK; using Vec = VecK; };
template <> struct Formats<block_q8_0>   { using Act = Act8; using Vec = Vec8; };

struct Shape {
    Way     way;
    int64_t k, rows, columns, bands, blocks; // blocks: number of activation blocks per band or vector
    int     size, width;                     // values per block and per sub-block
    int     single;                          // last vectors, which are not part of a band
    size_t  act, vec;                        // bytes per activation block of a band and of a single vector

    int64_t interleaved() const { return columns - single; }
    size_t packed() const { return bands * blocks * act + single * blocks * vec; }
};

bool shape(const ggml_tensor * dst, Shape & s) {
    const ggml_tensor * w = dst->src[0], * x = dst->src[1];
    if (dst->type != GGML_TYPE_F32 || x->type != GGML_TYPE_F32 || w->extra || w->ne[2] != 1 || w->ne[3] != 1 || x->nb[0] != 4 || dst->nb[0] != 4) return false;
    if (w->nb[0] != ggml_type_size(w->type)) return false;
    s = {};
    s.k = w->ne[0];
    s.rows = w->ne[1];
    s.columns = x->ne[1] * x->ne[2] * x->ne[3];
    s.size = s.width = 1;
    switch (w->type) {
        case GGML_TYPE_F16: s.way = Way::Exact; break;
        case GGML_TYPE_F32:
            if (s.columns < kLanes) return false;
            s.way = Way::Floats;
            s.act = kLanes * sizeof(float);
            break;
        case GGML_TYPE_Q8_0:
            s.size = s.width = 32;
            s.way = ggml_get_op_params_i32(dst, 1) == LECTURIEND_EXACT ? Way::Exact : Way::Bytes;
            s.act = sizeof(Act8);
            s.vec = sizeof(Vec8);
            break;
        case GGML_TYPE_Q4_K:
        case GGML_TYPE_Q5_K:
        case GGML_TYPE_Q6_K:
            s.size = QK_K;
            s.width = w->type == GGML_TYPE_Q6_K ? 16 : 32;
            s.way = Way::Bytes;
            s.act = sizeof(ActK);
            s.vec = sizeof(VecK);
            break;
        default: return false;
    }
    // A band costs as much as about four single vectors, no matter how many of its lanes are used.
    if (s.way == Way::Bytes && s.columns % kLanes <= kSingle) s.single = (int) (s.columns % kLanes);
    s.bands = s.way == Way::Exact ? 0 : (s.interleaved() + kLanes - 1) / kLanes;
    s.blocks = s.k / s.size;
    return s.k % s.size == 0;
}

/** Private memory of a thread. */
struct alignas(64) Room {
    union {
        struct { Wgt8 q[kRows][64]; float d[kRows][64]; } w8;  // 2048 values per row
        WgtK wk[kRows][8];
    };
    float out[kRows][kColumns];
};

size_t need(const Shape & s, int threads) { return s.way == Way::Exact ? 0 : 128 + s.packed() + threads * sizeof(Room); }

INLINE char * align64(void * p) { return (char *) (((uintptr_t) p + 63) & ~(uintptr_t) 63); }

const float * vector(const ggml_tensor * x, int64_t c) {
    if (c < x->ne[1]) return (const float *) ((const char *) x->data + c * x->nb[1]); // usual case, without divisions
    const int64_t i1 = c % x->ne[1], i2 = c / x->ne[1] % x->ne[2], i3 = c / x->ne[1] / x->ne[2];
    return (const float *) ((const char *) x->data + i1 * x->nb[1] + i2 * x->nb[2] + i3 * x->nb[3]);
}

template <typename Block> void unpack_rows(const Block * b, size_t stride, int rows, int nb, Room & m) {
    for (int r = 0; r < rows; r++) {
        const Block * p = (const Block *) ((const char *) b + stride * r);
        for (int i = 0; i < nb; i++) {
            _mm_prefetch((const char *) (p + i) + 1024, _MM_HINT_T0);
            _mm_prefetch((const char *) (p + i) + 1088, _MM_HINT_T0);
            unpack(p[i], m.wk[r][i]);
        }
    }
}

void unpack_rows(const block_q8_0 * b, size_t stride, int rows, int nb, Room & m) {
    const __m256i top = _mm256_set1_epi8((char) 0x80);
    for (int r = 0; r < rows; r++) {
        const block_q8_0 * p = (const block_q8_0 *) ((const char *) b + stride * r);
        alignas(16) ggml_half h[64];
        for (int i = 0; i < nb; i++) {
            _mm_prefetch((const char *) (p + i) + 768, _MM_HINT_T0);
            const __m256i v = _mm256_loadu_si256((const __m256i *) p[i].qs);
#if defined(__AVXVNNI__)
            _mm256_store_si256((__m256i *) m.w8.q[r][i].q, _mm256_xor_si256(v, top));
#else
            _mm256_store_si256((__m256i *) m.w8.q[r][i].q, _mm256_sign_epi8(v, v));
            _mm256_store_si256((__m256i *) m.w8.q[r][i].s, v);
#endif
            h[i] = p[i].d;
        }
        for (int i = 0; i < nb; i += 8) _mm256_storeu_ps(m.w8.d[r] + i, half8(h + i));
    }
    (void) top;
}

/** Stores the results of up to 16 rows, which are contiguous per vector in the output. */
void scatter(const ggml_tensor * dst, const Room & m, int64_t r0, int rows, int64_t c0, int columns) {
    for (int c = 0; c < columns; c += kLanes) {
        const int n = std::min(kLanes, columns - c);
        float * o[kLanes];
        for (int i = 0; i < n; i++) o[i] = const_cast<float *>(vector(dst, c0 + c + i)) + r0;
        int r = 0;
        for (; r + 8 <= rows; r += 8) {
            __m256i v[8];
            for (int i = 0; i < 8; i++) v[i] = _mm256_loadu_si256((const __m256i *) (m.out[r + i] + c));
            transpose8(v);
            for (int i = 0; i < n; i++) _mm256_storeu_si256((__m256i *) (o[i] + r), v[i]);
        }
        for (; r < rows; r++) for (int i = 0; i < n; i++) o[i][r] = m.out[r][c + i];
    }
}

template <int R, int N> INLINE void tile(const Room & m, int r, const Act8 * const * act, int nb, float * out, const block_q8_0 *) {
    tile8<R, N>(m.w8.q + r, m.w8.d + r, act, nb, out, kColumns);
}
template <int R, int N> INLINE void tile(const Room & m, int r, const ActK * const * act, int nb, float * out, const block_q4_K *) {
    tileK<R, N, 32, 4>(m.wk + r, act, nb, out, kColumns);
}
template <int R, int N> INLINE void tile(const Room & m, int r, const ActK * const * act, int nb, float * out, const block_q5_K *) {
    tileK<R, N, 32, 5>(m.wk + r, act, nb, out, kColumns);
}
template <int R, int N> INLINE void tile(const Room & m, int r, const ActK * const * act, int nb, float * out, const block_q6_K *) {
    tileK<R, N, 16, 6>(m.wk + r, act, nb, out, kColumns);
}

INLINE float dot(const block_q8_0 * w, const Vec8 * x, int64_t nb) { return dot8(w, x, nb); }
template <typename Block> INLINE float dot(const Block * w, const VecK * x, int64_t nb) { return dotK(w, x, nb); }

template <typename Block> void multiply(const Shape & s, const ggml_tensor * dst, const char * packed, Room & m, int64_t from, int64_t to) {
    using Act = typename Formats<Block>::Act;
    const ggml_tensor * w = dst->src[0];
    const Act * act = (const Act *) packed;
    const auto * vec = (const typename Formats<Block>::Vec *) (act + s.bands * s.blocks);
    for (int i = 0; i < s.single; i++) {
        float * out = const_cast<float *>(vector(dst, s.interleaved() + i));
        for (int64_t r = from; r < to; r++) out[r] = dot((const Block *) ((const char *) w->data + r * w->nb[1]), vec + i * s.blocks, s.blocks);
    }
    // Vectors per pass and values per step are chosen so that two bands stay in the first-level cache.
    const bool narrow = s.bands <= 2;
    const int step = narrow ? (s.size == 32 ? 64 : 8) : (s.size == 32 ? 32 : 4), height = narrow ? kNarrow : kRows;
    for (int64_t r0 = from; r0 < to; r0 += height) {
        const int rows = (int) std::min<int64_t>(height, to - r0);
        const Block * base = (const Block *) ((const char *) w->data + r0 * w->nb[1]);
        for (int64_t c0 = 0; c0 < s.interleaved(); c0 += kColumns) {
            const int columns = (int) std::min<int64_t>(kColumns, s.interleaved() - c0), bands = (columns + kLanes - 1) / kLanes;
            for (int r = 0; r < rows; r++) std::fill_n(m.out[r], kLanes * bands, 0.f);
            for (int64_t b0 = 0; b0 < s.blocks; b0 += step) {
                const int nb = (int) std::min<int64_t>(step, s.blocks - b0);
                unpack_rows(base + b0, w->nb[1], rows, nb, m);
                for (int j = 0; j < bands; j += 2) {
                    const int n = std::min(2, bands - j);
                    const Act * a[2];
                    for (int i = 0; i < n; i++) a[i] = act + (c0 / kLanes + j + i) * s.blocks + b0;
                    const Block * const kind = nullptr;
                    int r = 0;
                    for (; r + kTile <= rows; r += kTile) {
                        if (n == 2) tile<kTile, 2>(m, r, a, nb, m.out[r] + kLanes * j, kind);
                        else tile<kTile, 1>(m, r, a, nb, m.out[r] + kLanes * j, kind);
                    }
                    for (; r < rows; r++) {
                        if (n == 2) tile<1, 2>(m, r, a, nb, m.out[r] + kLanes * j, kind);
                        else tile<1, 1>(m, r, a, nb, m.out[r] + kLanes * j, kind);
                    }
                }
            }
            scatter(dst, m, r0, rows, c0, columns);
        }
    }
}

void exact(const Shape & s, const ggml_tensor * dst, int64_t from, int64_t to) {
    const ggml_tensor * w = dst->src[0], * x = dst->src[1];
    for (int64_t c0 = 0; c0 < s.columns; c0 += kLanes) {
        const int n = (int) std::min<int64_t>(kLanes, s.columns - c0);
        const float * in[kLanes];
        float * out[kLanes];
        for (int c = 0; c < n; c++) {
            in[c] = vector(x, c0 + c);
            out[c] = const_cast<float *>(vector(dst, c0 + c));
        }
        for (int64_t r = from; r < to; r++) {
            const void * p = (const char *) w->data + r * w->nb[1];
            if (w->type == GGML_TYPE_Q8_0) {
                for (int c = 0; c < n; c++) out[c][r] = dotF((const block_q8_0 *) p, in[c], s.blocks);
                continue;
            }
            const ggml_half * h = (const ggml_half *) p;
            switch (n) {
                case 8: half<8>(h, in, s.k, out, r); break;
                case 7: half<7>(h, in, s.k, out, r); break;
                case 6: half<6>(h, in, s.k, out, r); break;
                case 5: half<5>(h, in, s.k, out, r); break;
                case 4: half<4>(h, in, s.k, out, r); break;
                case 3: half<3>(h, in, s.k, out, r); break;
                case 2: half<2>(h, in, s.k, out, r); break;
                default: half<1>(h, in, s.k, out, r);
            }
        }
    }
}

void floats(const Shape & s, const ggml_tensor * dst, const float * act, Room & m, int64_t from, int64_t to) {
    const ggml_tensor * w = dst->src[0];
    constexpr int64_t step = 256;
    for (int64_t r0 = from; r0 < to; r0 += kRows) {
        const int rows = (int) std::min<int64_t>(kRows, to - r0);
        for (int64_t c0 = 0; c0 < s.columns; c0 += kColumns) {
            const int columns = (int) std::min<int64_t>(kColumns, s.columns - c0), bands = (columns + kLanes - 1) / kLanes;
            for (int r = 0; r < rows; r++) std::fill_n(m.out[r], kLanes * bands, 0.f);
            for (int64_t k0 = 0; k0 < s.k; k0 += step) {
                const int64_t k = std::min(step, s.k - k0);
                for (int j = 0; j < bands; j += 2) {
                    const int n = std::min(2, bands - j);
                    const float * a[2];
                    for (int i = 0; i < n; i++) a[i] = act + ((c0 / kLanes + j + i) * s.k + k0) * kLanes;
                    for (int r = 0; r < rows;) {
                        const char * p = (const char *) w->data + (r0 + r) * w->nb[1] + k0 * sizeof(float);
                        float * o = m.out[r] + kLanes * j;
                        const int t = rows - r >= kTile ? kTile : 1;
                        if (t == 1) n == 2 ? tileF<1, 2>(p, w->nb[1], a, k, o) : tileF<1, 1>(p, w->nb[1], a, k, o);
                        else n == 2 ? tileF<kTile, 2>(p, w->nb[1], a, k, o) : tileF<kTile, 1>(p, w->nb[1], a, k, o);
                        r += t;
                    }
                }
            }
            scatter(dst, m, r0, rows, c0, columns);
        }
    }
}

/** Copies a matrix whose first two dimensions are exchanged. */
void transpose(const ggml_tensor * x, const ggml_tensor * dst, int64_t from, int64_t to) {
    const int64_t n0 = x->ne[0], n1 = x->ne[1], per = (n1 + 7) / 8; // groups of eight output rows
    for (int64_t g = from; g < to; g++) {
        const int64_t i1 = g % per * 8, m = g / per, i2 = m % x->ne[2], i3 = m / x->ne[2];
        const int n = (int) std::min<int64_t>(8, n1 - i1);
        const char * in = (const char *) x->data + i1 * 4 + i2 * x->nb[2] + i3 * x->nb[3];
        float * out = (float *) dst->data + (m * n1 + i1) * n0;
        int64_t i = 0;
        if (n == 8) for (; i + 8 <= n0; i += 8) {
            __m256i v[8];
            for (int j = 0; j < 8; j++) v[j] = _mm256_loadu_si256((const __m256i *) (in + (i + j) * x->nb[0]));
            transpose8(v);
            for (int j = 0; j < 8; j++) _mm256_storeu_si256((__m256i *) (out + j * n0 + i), v[j]);
        }
        for (; i < n0; i++) for (int j = 0; j < n; j++) memcpy(out + j * n0 + i, in + i * x->nb[0] + j * 4, 4);
    }
}

} // namespace

extern "C" bool lecturiend_active(void) { return true; }

extern "C" bool lecturiend_dup(const struct ggml_compute_params * params, struct ggml_tensor * dst) {
    const ggml_tensor * x = dst->src[0];
    if (params->use_ref || x->type != GGML_TYPE_F32 || dst->type != GGML_TYPE_F32 || x->nb[0] == 4 || x->nb[1] != 4 || !ggml_is_contiguous(dst)) return false;
    const int64_t groups = (x->ne[1] + 7) / 8 * x->ne[2] * x->ne[3];
    transpose(x, dst, groups * params->ith / params->nth, groups * (params->ith + 1) / params->nth);
    return true;
}

extern "C" size_t lecturiend_wdata_size(const struct ggml_tensor * dst, int threads) {
    Shape s;
    return shape(dst, s) ? need(s, threads) : 0;
}

extern "C" bool lecturiend_mul_mat(const struct ggml_compute_params * params, struct ggml_tensor * dst) {
    Shape s;
    if (params->use_ref || !shape(dst, s)) return false;
    // Convolutions call the multiplication with operands that they keep in the same work memory.
    const auto inside = [&](const ggml_tensor * t) { return t->data >= params->wdata && t->data < (const char *) params->wdata + params->wsize; };
    if (s.way != Way::Exact && (inside(dst) || inside(dst->src[0]) || inside(dst->src[1]) || params->wsize < need(s, params->nth))) return false;
    const int ith = params->ith, nth = params->nth;
    char * act = align64(params->wdata);
    Room & room = ((Room *) align64(act + s.packed()))[ith];
    const ggml_tensor * x = dst->src[1];

    // The activations are divided by blocks, because there are often fewer bands than threads.
    if (s.way == Way::Floats) {
        for (int64_t band = s.bands * ith / nth; band < s.bands * (ith + 1) / nth; band++) {
            const int n = (int) std::min<int64_t>(kLanes, s.columns - band * kLanes);
            const float * p[kLanes];
            for (int c = 0; c < n; c++) p[c] = vector(x, band * kLanes + c);
            packF(p, n, s.k, (float *) act + band * s.k * kLanes);
        }
    } else if (s.way == Way::Bytes) {
        const int64_t all = (s.bands + s.single) * s.blocks, first = all * ith / nth, last = all * (ith + 1) / nth;
        for (int64_t i = first; i < last; i++) {
            const int64_t band = i / s.blocks, b = i % s.blocks;
            if (band >= s.bands) {
                const int64_t v = i - s.bands * s.blocks;
                const float * p = vector(x, s.interleaved() + band - s.bands) + b * s.size;
                char * vec = act + s.bands * s.blocks * s.act;
                if (s.size == 32) pack(p, ((Vec8 *) vec)[v]);
                else pack(p, s.width, ((VecK *) vec)[v]);
                continue;
            }
            const int n = (int) std::min<int64_t>(kLanes, s.interleaved() - band * kLanes);
            const float * p[kLanes];
            for (int c = 0; c < n; c++) p[c] = vector(x, band * kLanes + c) + b * s.size;
            if (s.size == 32) pack8(p, n, ((Act8 *) act)[i]);
            else packK(p, n, s.width, ((ActK *) act)[i]);
        }
    }

    // Rows are handed out on demand: the cores of hybrid processors differ in speed.
    const int64_t chunk = std::max<int64_t>(kRows, std::min<int64_t>(64, s.rows / (nth * 8) / kRows * kRows));
    const int64_t chunks = (s.rows + chunk - 1) / chunk;
    if (ith == 0) ggml_threadpool_chunk_set(params->threadpool, nth);
    ggml_barrier(params->threadpool);
    for (int64_t c = ith; c < chunks; c = ggml_threadpool_chunk_add(params->threadpool, 1)) {
        const int64_t from = c * chunk, to = std::min(s.rows, from + chunk);
        const ggml_type type = dst->src[0]->type;
        if (s.way == Way::Exact) exact(s, dst, from, to);
        else if (s.way == Way::Floats) floats(s, dst, (const float *) act, room, from, to);
        else switch (type) {
            case GGML_TYPE_Q8_0: multiply<block_q8_0>(s, dst, act, room, from, to); break;
            case GGML_TYPE_Q4_K: multiply<block_q4_K>(s, dst, act, room, from, to); break;
            case GGML_TYPE_Q5_K: multiply<block_q5_K>(s, dst, act, room, from, to); break;
            default: multiply<block_q6_K>(s, dst, act, room, from, to);
        }
    }
    return true;
}

#else

extern "C" size_t lecturiend_wdata_size(const struct ggml_tensor *, int) { return 0; }
extern "C" bool lecturiend_mul_mat(const struct ggml_compute_params *, struct ggml_tensor *) { return false; }
extern "C" bool lecturiend_dup(const struct ggml_compute_params *, struct ggml_tensor *) { return false; }
extern "C" bool lecturiend_active(void) { return false; }

#endif
