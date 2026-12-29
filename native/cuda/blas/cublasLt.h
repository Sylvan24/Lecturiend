// See cublas_v2.h. ggml uses cuBLASLt only for the FP8 type, which this build excludes.
#pragma once

#include "cublas_v2.h"

typedef struct cublasLtContext * cublasLtHandle_t;

extern "C" {
cublasStatus_t cublasLtCreate(cublasLtHandle_t * handle);
cublasStatus_t cublasLtDestroy(cublasLtHandle_t handle);
}
