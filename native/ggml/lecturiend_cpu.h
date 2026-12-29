#pragma once
#include <stdbool.h>
#include <stddef.h>
#include "ggml.h"

#ifdef __cplusplus
extern "C" {
#endif

struct ggml_compute_params;

/**
 * Hint of a matrix multiplication (ggml_mul_mat_set_hint): Q8_0 weights are multiplied with the activations in floating
 * point instead of rounding these to bytes.
 */
#define LECTURIEND_EXACT 0x4c45

/** Work memory required by lecturiend_mul_mat, or 0 if the operation is not supported. */
size_t lecturiend_wdata_size(const struct ggml_tensor * dst, int threads);

/** Computes a matrix multiplication together with the other threads. Returns false if ggml has to compute it. */
bool lecturiend_mul_mat(const struct ggml_compute_params * params, struct ggml_tensor * dst);

/** Copies a transposed matrix. Returns false if ggml has to do it. */
bool lecturiend_dup(const struct ggml_compute_params * params, struct ggml_tensor * dst);

/** Whether this library was compiled for a processor that the functions above support. */
bool lecturiend_active(void);

/** Name under which the backend registry returns lecturiend_active. */
#define LECTURIEND_ACTIVE "lecturiend_active"

/** Polling level of the thread pool that a backend keeps for itself: number of pauses before a thread sleeps. */
#define LECTURIEND_POLL 4096

#ifdef __cplusplus
}
#endif
