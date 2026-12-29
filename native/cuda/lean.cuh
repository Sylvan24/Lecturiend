#pragma once

// Limits the CUDA backend of ggml to the operations and types of the models that Lecturiend uses. ggml contains kernels for
// about 25 weight types; the unused ones would triple the size of the library and the time for building it. Everything
// excluded here is reported as unsupported, so that ggml computes it on another device.
#include "ggml.h"

// Weight types for which the kernels for products with a matrix or vector are compiled.
constexpr bool ggml_cuda_lean_type(const ggml_type type) {
    return type == GGML_TYPE_Q8_0 || type == GGML_TYPE_Q6_K || type == GGML_TYPE_Q5_K || type == GGML_TYPE_Q4_K;
}

inline bool ggml_cuda_lean_supports(const ggml_tensor * op) {
    const auto dense = [](const ggml_tensor * t) { return t->type == GGML_TYPE_F32 || t->type == GGML_TYPE_F16; };
    switch (op->op) {
        // Their kernels need functions of cuBLAS that gemm.cu does not contain, or belong to mixtures of experts.
        case GGML_OP_OUT_PROD:
        case GGML_OP_SSM_SCAN:
        case GGML_OP_SOLVE_TRI:
        case GGML_OP_MUL_MAT_ID:
            return false;
        case GGML_OP_MUL_MAT:
            return (dense(op->src[0]) || ggml_cuda_lean_type(op->src[0]->type)) && dense(op->src[1]) && op->type == GGML_TYPE_F32;
        case GGML_OP_FLASH_ATTN_EXT:
            return dense(op->src[1]) && dense(op->src[2]);
        default:
            return true;
    }
}
