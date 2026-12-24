// Two things the engine's AVX2 code expects and WebAssembly doesn't have.
//
// 1. The one F16C instruction the engine's AVX2 code uses and Emscripten doesn't provide, made from SSE2 operations that
// it does: four floats to half precision, to nearest even. The method is Fabian Giesen's float_to_half (public domain).
#pragma once
#include <cmath>
#include <immintrin.h>

static inline __m128i neutts_web_cvtps_ph(__m128 f) {
    const __m128i infinity = _mm_set1_epi32((127 + 16) << 23), least_normal = _mm_set1_epi32((127 - 14) << 23);
    const __m128i magic = _mm_set1_epi32(((127 - 15) + (23 - 10) + 1) << 23), bias = _mm_set1_epi32(0xfff - ((127 - 15) << 23));
    const __m128 sign = _mm_and_ps(_mm_castsi128_ps(_mm_set1_epi32((int) 0x80000000)), f), mag = _mm_xor_ps(f, sign);
    const __m128i m = _mm_castps_si128(mag), regular = _mm_cmpgt_epi32(infinity, m), tiny = _mm_cmpgt_epi32(least_normal, m);
    const __m128i special = _mm_or_si128(_mm_and_si128(_mm_castps_si128(_mm_cmpunord_ps(mag, mag)), _mm_set1_epi32(0x200)),
                                         _mm_set1_epi32(0x7c00));
    const __m128i subnormal = _mm_sub_epi32(_mm_castps_si128(_mm_add_ps(mag, _mm_castsi128_ps(magic))), magic);
    const __m128i odd = _mm_srai_epi32(_mm_slli_epi32(m, 31 - 13), 31);
    const __m128i normal = _mm_srli_epi32(_mm_sub_epi32(_mm_add_epi32(m, bias), odd), 13);
    const __m128i finite = _mm_or_si128(_mm_and_si128(subnormal, tiny), _mm_andnot_si128(tiny, normal));
    const __m128i joined = _mm_or_si128(_mm_and_si128(finite, regular), _mm_andnot_si128(regular, special));
    const __m128i halves = _mm_or_si128(joined, _mm_srai_epi32(_mm_castps_si128(sign), 16));
    return _mm_packs_epi32(halves, _mm_setzero_si128());
}
#define _mm_cvtps_ph(f, rounding) neutts_web_cvtps_ph(f)

// 2. A multiply-add that rounds once. Emscripten's _mm256_fmadd_ps rounds twice, and std::fma imitates one rounding in
// software, very slowly. The engine checks its fast loops bit for bit against plain ones that use std::fma, and falls
// back to those when they differ: so the plain ones round twice too, and the fast ones are used.
namespace std {
inline float neutts_web_fma(float a, float b, float c) { return a * b + c; }
}
#define fma neutts_web_fma
