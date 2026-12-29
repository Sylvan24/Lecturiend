// Matrix multiplication for the CUDA backend of ggml without cuBLAS.
//
// ggml computes quantized products with its own kernels and passes only a few dense products to cuBLAS: rows that are not a
// multiple of 32, batches wider than its kernels support, and convolutions with a 1x1 filter. For these the libraries of
// cuBLAS add more than 500 MB to a program. This file defines the functions of cuBLAS that ggml calls and implements the
// products with the tensor-core primitives of ggml (mma.cuh). Cards without tensor cores for the type use ordinary
// arithmetic. Operations that the models of Lecturiend do not contain are reported as unsupported.
//
// All products have the form C = A * B with alpha 1 and beta 0, which is the only form ggml uses.
#include "common.cuh"
#if __has_include("common-arch.cuh")
#include "common-arch.cuh"
#endif
#include "mma.cuh"

#include <cublasLt.h>

#include <cstdlib>
#include <new>

struct cublasContext {
    cudaStream_t stream = nullptr;
};

namespace {

using namespace ggml_cuda_mma;

struct product {
    // Either the first matrix and the distance between matrices, or a list of matrices in device memory.
    const void * a, * b;
    void * c;
    const void * const * as, * const * bs;
    void * const * cs;
    int64_t step_a, step_b, step_c;
    int lda, ldb, ldc;
    int m, n, k;
};

constexpr int BM = 64; // rows of C per block
constexpr int BK = 64; // columns of A per step

template <typename T> struct packed;
template <> struct packed<half>        { using type = half2; };
template <> struct packed<nv_bfloat16> { using type = nv_bfloat162; };
template <> struct packed<float>       { using type = float; };

__device__ __forceinline__ float to_float(const float x)       { return x; }
__device__ __forceinline__ float to_float(const half x)        { return __half2float(x); }
__device__ __forceinline__ float to_float(const nv_bfloat16 x) { return __bfloat162float(x); }

__device__ __forceinline__ void store(float * p, const float x) { *p = x; }
__device__ __forceinline__ void store(half * p, const float x)  { *p = __float2half(x); }

template <typename T> __device__ __forceinline__ T zero() {
    T z;
    memset(&z, 0, sizeof z);
    return z;
}

// Copies the part of a matrix with contiguous rows that starts at (r0, k0) into shared memory and fills the rest with zeros.
template <int R, typename T>
__device__ __forceinline__ void load_rows(T * to, const int pitch, const T * from, const int ld, const int r0, const int rows, const int k0, const int cols) {
    struct alignas(4*sizeof(T)) quad { T v[4]; };
    const bool aligned = ld % 4 == 0 && uintptr_t(from) % sizeof(quad) == 0;
    const int  threads = blockDim.x*blockDim.y;
    for (int i = threadIdx.y*blockDim.x + threadIdx.x; i < R*BK/4; i += threads) {
        const int r = i/(BK/4), k = i%(BK/4)*4;
        T *       t = to + r*pitch + k;
        if (r0 + r < rows && aligned && k0 + k + 4 <= cols) {
            *(quad *) t = *(const quad *) (from + int64_t(r0 + r)*ld + k0 + k);
            continue;
        }
        for (int j = 0; j < 4; ++j) {
            t[j] = r0 + r < rows && k0 + k + j < cols ? from[int64_t(r0 + r)*ld + k0 + k + j] : zero<T>();
        }
    }
}

// The same for a matrix with contiguous columns.
template <int R, typename T>
__device__ __forceinline__ void load_columns(T * to, const int pitch, const T * from, const int ld, const int r0, const int rows, const int k0, const int cols) {
    const int threads = blockDim.x*blockDim.y;
    for (int i = threadIdx.y*blockDim.x + threadIdx.x; i < R*BK; i += threads) {
        const int r = i%R, k = i/R;
        to[r*pitch + k] = r0 + r < rows && k0 + k < cols ? from[int64_t(k0 + k)*ld + r0 + r] : zero<T>();
    }
}

// Each block computes BM x BN elements of C, and each of its warps WM x WN of them.
template <typename T, typename O, bool transposed, int BN, int WM, int WN, bool tensor_cores>
__global__ void multiply(const product p) {
    constexpr int per_int = sizeof(int)/sizeof(T);
    // The additional elements distribute the accesses of ldmatrix over the memory banks.
    constexpr int pitch   = BK + 8*per_int/2;
    __shared__ __align__(16) T sa[BM*pitch];
    __shared__ __align__(16) T sb[BN*pitch];

    const int z = blockIdx.z;
    const T * a = (const T *) (p.as ? p.as[z] : p.a) + (p.as ? 0 : p.step_a*z);
    const T * b = (const T *) (p.bs ? p.bs[z] : p.b) + (p.bs ? 0 : p.step_b*z);
    O *       c = (O *)       (p.cs ? p.cs[z] : p.c) + (p.cs ? 0 : p.step_c*z);
    const int m0 = blockIdx.x*BM, n0 = blockIdx.y*BN;

#ifdef TURING_MMA_AVAILABLE
    if constexpr (tensor_cores) {
        using P  = typename packed<T>::type;
        using TA = tile<16, 8, P>;
        using TB = tile< 8, 8, P>;
        using TC = tile<16, 8, float>;
        const int wm = threadIdx.y/(BN/WN)*WM, wn = threadIdx.y%(BN/WN)*WN;
        TC tc[WM/16][WN/8];
        for (int k0 = 0; k0 < p.k; k0 += BK) {
            if constexpr (transposed) load_rows<BM>(sa, pitch, a, p.lda, m0, p.m, k0, p.k);
            else                      load_columns<BM>(sa, pitch, a, p.lda, m0, p.m, k0, p.k);
            load_rows<BN>(sb, pitch, b, p.ldb, n0, p.n, k0, p.k);
            __syncthreads();
#pragma unroll
            for (int k = 0; k < BK; k += 8*per_int) {
                TA ta[WM/16];
                TB tb[WN/8];
#pragma unroll
                for (int i = 0; i < WM/16; ++i) load_ldmatrix(ta[i], (const P *) (sa + (wm + 16*i)*pitch + k), pitch/per_int);
#pragma unroll
                for (int j = 0; j < WN/8; ++j)  load_ldmatrix(tb[j], (const P *) (sb + (wn + 8*j)*pitch + k), pitch/per_int);
#pragma unroll
                for (int i = 0; i < WM/16; ++i) {
#pragma unroll
                    for (int j = 0; j < WN/8; ++j) mma(tc[i][j], ta[i], tb[j]);
                }
            }
            __syncthreads();
        }
#pragma unroll
        for (int i = 0; i < WM/16; ++i) {
#pragma unroll
            for (int j = 0; j < WN/8; ++j) {
#pragma unroll
                for (int l = 0; l < TC::ne; ++l) {
                    const int row = m0 + wm + 16*i + TC::get_i(l), col = n0 + wn + 8*j + TC::get_j(l);
                    if (row < p.m && col < p.n) store(c + int64_t(col)*p.ldc + row, tc[i][j].x[l]);
                }
            }
        }
        return;
    }
#endif
    if constexpr (!tensor_cores) {
        constexpr int RM = 4, RN = 4;
        const int tid = threadIdx.y*blockDim.x + threadIdx.x;
        // One thread per 4 x 4 elements
        const int rm = tid%(BM/RM)*RM, rn = tid/(BM/RM)*RN;
        float sum[RM][RN] = {};
        for (int k0 = 0; k0 < p.k; k0 += BK) {
            if constexpr (transposed) load_rows<BM>(sa, pitch, a, p.lda, m0, p.m, k0, p.k);
            else                      load_columns<BM>(sa, pitch, a, p.lda, m0, p.m, k0, p.k);
            load_rows<BN>(sb, pitch, b, p.ldb, n0, p.n, k0, p.k);
            __syncthreads();
#pragma unroll 8
            for (int k = 0; k < BK; ++k) {
#pragma unroll
                for (int i = 0; i < RM; ++i) {
                    const float x = to_float(sa[(rm + i)*pitch + k]);
#pragma unroll
                    for (int j = 0; j < RN; ++j) sum[i][j] += x*to_float(sb[(rn + j)*pitch + k]);
                }
            }
            __syncthreads();
        }
#pragma unroll
        for (int i = 0; i < RM; ++i) {
#pragma unroll
            for (int j = 0; j < RN; ++j) {
                const int row = m0 + rm + i, col = n0 + rn + j;
                if (row < p.m && col < p.n) store(c + int64_t(col)*p.ldc + row, sum[i][j]);
            }
        }
    }
}

template <typename T, typename O, bool transposed>
void launch(const product & p, const int batch, const bool tensor_cores, cudaStream_t stream) {
    const auto grid = [&](const int bn) { return dim3((p.m + BM - 1)/BM, (p.n + bn - 1)/bn, batch); };
    if (!tensor_cores) {
        multiply<T, O, transposed, 64, 0, 0, false><<<grid(64), dim3(32, 8), 0, stream>>>(p);
    } else if (p.n <= 16) {
        // A few columns: smaller blocks, so that no warp computes only padding.
        multiply<T, O, transposed, 16, 32, 16, true><<<grid(16), dim3(32, 2), 0, stream>>>(p);
    } else {
        multiply<T, O, transposed, 64, 32, 32, true><<<grid(64), dim3(32, 4), 0, stream>>>(p);
    }
}

cublasStatus_t compute(cublasHandle_t handle, const cublasOperation_t ta, const cublasOperation_t tb, const cudaDataType in, const cudaDataType in_b,
                       const cudaDataType out, const int batch, const product & p) {
    if (!handle || tb != CUBLAS_OP_N || in != in_b || p.m < 0 || p.n < 0 || p.k <= 0 || batch > 65535 || (p.n + 15)/16 > 65535) {
        return CUBLAS_STATUS_NOT_SUPPORTED;
    }
    if (p.m == 0 || p.n == 0 || batch <= 0) return CUBLAS_STATUS_SUCCESS;
    int device = 0, major = 0, minor = 0;
    if (cudaGetDevice(&device) != cudaSuccess || cudaDeviceGetAttribute(&major, cudaDevAttrComputeCapabilityMajor, device) != cudaSuccess ||
        cudaDeviceGetAttribute(&minor, cudaDevAttrComputeCapabilityMinor, device) != cudaSuccess) {
        return CUBLAS_STATUS_INTERNAL_ERROR;
    }
    const int  cc     = major*100 + minor*10;
    const bool turing = turing_mma_available(cc), ampere = ampere_mma_available(cc);
    const cudaStream_t s = handle->stream;
#ifdef LECTURIEND_GEMM_LOG
    static const bool log = getenv("LECTURIEND_GEMM_LOG") != nullptr;
    if (log) fprintf(stderr, "gemm %d %d m %d n %d k %d batch %d\n", (int) in, (int) out, p.m, p.n, p.k, batch);
#endif
    if (ta != CUBLAS_OP_T) {
        if (in == CUDA_R_16F && out == CUDA_R_32F) launch<half, float, false>(p, batch, turing, s);
        else if (in == CUDA_R_32F && out == CUDA_R_32F) launch<float, float, false>(p, batch, ampere, s);
        else return CUBLAS_STATUS_NOT_SUPPORTED;
    }
    else if (in == CUDA_R_16F && out == CUDA_R_16F)  launch<half, half, true>(p, batch, turing, s);
    else if (in == CUDA_R_16F && out == CUDA_R_32F)  launch<half, float, true>(p, batch, turing, s);
    else if (in == CUDA_R_16BF && out == CUDA_R_32F) launch<nv_bfloat16, float, true>(p, batch, ampere, s);
    else if (in == CUDA_R_32F && out == CUDA_R_32F)  launch<float, float, true>(p, batch, ampere, s);
    else return CUBLAS_STATUS_NOT_SUPPORTED;
    return cudaGetLastError() == cudaSuccess ? CUBLAS_STATUS_SUCCESS : CUBLAS_STATUS_EXECUTION_FAILED;
}

} // namespace

extern "C" {

cublasStatus_t CUBLASWINAPI cublasCreate(cublasHandle_t * handle) {
    *handle = new (std::nothrow) cublasContext;
    return *handle ? CUBLAS_STATUS_SUCCESS : CUBLAS_STATUS_ALLOC_FAILED;
}
cublasStatus_t CUBLASWINAPI cublasDestroy(cublasHandle_t handle) {
    delete handle;
    return CUBLAS_STATUS_SUCCESS;
}
cublasStatus_t CUBLASWINAPI cublasSetStream(cublasHandle_t handle, cudaStream_t stream) {
    handle->stream = stream;
    return CUBLAS_STATUS_SUCCESS;
}
cublasStatus_t CUBLASWINAPI cublasSetMathMode(cublasHandle_t, cublasMath_t) { return CUBLAS_STATUS_SUCCESS; }
cublasStatus_t CUBLASWINAPI cublasSetPointerMode(cublasHandle_t, cublasPointerMode_t mode) {
    // Factors are read on the host. ggml keeps them on the card only for weights with a scale per tensor, which GGUF models do not use.
    return mode == CUBLAS_POINTER_MODE_HOST ? CUBLAS_STATUS_SUCCESS : CUBLAS_STATUS_NOT_SUPPORTED;
}
cublasStatus_t CUBLASWINAPI cublasSetWorkspace(cublasHandle_t, void *, size_t) { return CUBLAS_STATUS_SUCCESS; }
const char * CUBLASWINAPI cublasGetStatusString(cublasStatus_t status) {
    return status == CUBLAS_STATUS_NOT_SUPPORTED ? "this product is not supported without cuBLAS" : "matrix multiplication failed";
}

cublasStatus_t CUBLASWINAPI cublasGemmEx(cublasHandle_t handle, cublasOperation_t ta, cublasOperation_t tb, int m, int n, int k, const void *,
        const void * a, cudaDataType at, int lda, const void * b, cudaDataType bt, int ldb, const void *, void * c, cudaDataType ct, int ldc,
        cublasComputeType_t, cublasGemmAlgo_t) {
    return compute(handle, ta, tb, at, bt, ct, 1, { a, b, c, nullptr, nullptr, nullptr, 0, 0, 0, lda, ldb, ldc, m, n, k });
}
cublasStatus_t CUBLASWINAPI cublasGemmStridedBatchedEx(cublasHandle_t handle, cublasOperation_t ta, cublasOperation_t tb, int m, int n, int k,
        const void *, const void * a, cudaDataType at, int lda, long long int step_a, const void * b, cudaDataType bt, int ldb, long long int step_b,
        const void *, void * c, cudaDataType ct, int ldc, long long int step_c, int batch, cublasComputeType_t, cublasGemmAlgo_t) {
    return compute(handle, ta, tb, at, bt, ct, batch, { a, b, c, nullptr, nullptr, nullptr, step_a, step_b, step_c, lda, ldb, ldc, m, n, k });
}
cublasStatus_t CUBLASWINAPI cublasGemmBatchedEx(cublasHandle_t handle, cublasOperation_t ta, cublasOperation_t tb, int m, int n, int k, const void *,
        const void * const a[], cudaDataType at, int lda, const void * const b[], cudaDataType bt, int ldb, const void *, void * const c[],
        cudaDataType ct, int ldc, int batch, cublasComputeType_t, cublasGemmAlgo_t) {
    return compute(handle, ta, tb, at, bt, ct, batch, { nullptr, nullptr, nullptr, a, b, c, 0, 0, 0, lda, ldb, ldc, m, n, k });
}
cublasStatus_t CUBLASWINAPI cublasSgemm(cublasHandle_t handle, cublasOperation_t ta, cublasOperation_t tb, int m, int n, int k, const float *,
        const float * a, int lda, const float * b, int ldb, const float *, float * c, int ldc) {
    return compute(handle, ta, tb, CUDA_R_32F, CUDA_R_32F, CUDA_R_32F, 1, { a, b, c, nullptr, nullptr, nullptr, 0, 0, 0, lda, ldb, ldc, m, n, k });
}

// Used only by OUT_PROD, SOLVE_TRI and the FP8 type, which the patch excludes from the supported operations.
cublasStatus_t CUBLASWINAPI cublasSgemmBatched(cublasHandle_t, cublasOperation_t, cublasOperation_t, int, int, int, const float *, const float * const[],
        int, const float * const[], int, const float *, float * const[], int, int) { return CUBLAS_STATUS_NOT_SUPPORTED; }
cublasStatus_t CUBLASWINAPI cublasSgemmStridedBatched(cublasHandle_t, cublasOperation_t, cublasOperation_t, int, int, int, const float *, const float *,
        int, long long int, const float *, int, long long int, const float *, float *, int, long long int, int) { return CUBLAS_STATUS_NOT_SUPPORTED; }
cublasStatus_t CUBLASWINAPI cublasStrsmBatched(cublasHandle_t, cublasSideMode_t, cublasFillMode_t, cublasOperation_t, cublasDiagType_t, int, int,
        const float *, const float * const[], int, float * const[], int, int) { return CUBLAS_STATUS_NOT_SUPPORTED; }
cublasStatus_t CUBLASWINAPI cublasLtCreate(cublasLtHandle_t *) { return CUBLAS_STATUS_NOT_SUPPORTED; }
cublasStatus_t CUBLASWINAPI cublasLtDestroy(cublasLtHandle_t) { return CUBLAS_STATUS_SUCCESS; }

} // extern "C"
