// Checks a processor library that contains lecturiend_cpu.cpp: every kernel against the implementation of ggml or, where
// ggml rounds the activations, against double precision. Started by scripts/build-cpu.mjs.
//   check <ggml-cpu-*.dll>    exit code 0: correct, 1: wrong results, 3: the processor lacks the required instructions
#include <algorithm>
#include <cmath>
#include <cstdint>
#include <cstdio>
#include <functional>
#include <random>
#include <vector>
#include "ggml-alloc.h"
#include "ggml-backend.h"
#include "ggml-cpu.h"
#include "ggml.h"
#include "lecturiend_cpu.h"

namespace {

ggml_backend_t backend;
void (*set_threads)(ggml_backend_t, int);
void (*set_reference)(ggml_backend_t, bool);
std::mt19937 rng(1);
int checked, failed;

struct Graph {
    ggml_context * ctx = ggml_init({ ggml_tensor_overhead() * 64 + ggml_graph_overhead(), nullptr, true });
    ggml_backend_buffer_t buffer = nullptr;
    ggml_tensor * out = nullptr;
    ggml_cgraph * graph = nullptr;
    ~Graph() { ggml_backend_buffer_free(buffer); ggml_free(ctx); }
    void allocate(ggml_tensor * result) {
        out = result;
        buffer = ggml_backend_alloc_ctx_tensors(ctx, backend);
        graph = ggml_new_graph(ctx);
        ggml_build_forward_expand(graph, out);
    }
    std::vector<float> run(int threads, bool reference) {
        set_threads(backend, threads);
        set_reference(backend, reference);
        ggml_backend_graph_compute(backend, graph);
        std::vector<float> v(ggml_nelements(out));
        ggml_backend_tensor_get(out, v.data(), 0, ggml_nbytes(out));
        return v;
    }
};

std::vector<float> numbers(int64_t n) {
    std::normal_distribution<float> d(0, 1);
    std::vector<float> v(n);
    for (float & x : v) x = d(rng);
    return v;
}

void compare(const char * what, const std::vector<float> & got, const std::vector<float> & want, double limit) {
    double error = 0, size = 0;
    for (size_t i = 0; i < want.size(); i++) {
        error += (got[i] - want[i]) * (double) (got[i] - want[i]);
        size += want[i] * (double) want[i];
    }
    const double e = std::sqrt(error / (size + 1e-30));
    checked++;
    if (e <= limit) return; // false for NaN as well
    failed++;
    printf("WRONG %s: relative error %.2e\n", what, e);
}

void multiply(ggml_type type, int64_t k, int64_t m, int64_t n, int64_t n2, bool exact) {
    Graph g;
    ggml_tensor * w = ggml_new_tensor_2d(g.ctx, type, k, m), * x = ggml_new_tensor_3d(g.ctx, GGML_TYPE_F32, k, n, n2);
    ggml_tensor * y = ggml_mul_mat(g.ctx, w, x);
    if (exact) ggml_mul_mat_set_hint(y, (ggml_op_hint) LECTURIEND_EXACT);
    g.allocate(y);
    const std::vector<float> a = numbers(k * m);
    std::vector<float> b = numbers(k * n * n2);
    for (int64_t i = 0; i < n * n2; i++) {
        if (i % 5 == 4) b[i * k] = 30;                          // an outlier determines the scale
        if (i % 7 == 6) std::fill_n(&b[i * k], k, 0.f);         // silence
    }
    std::vector<char> q(ggml_row_size(type, k) * m);
    ggml_quantize_chunk(type, a.data(), q.data(), 0, m, k, nullptr);
    ggml_backend_tensor_set(w, q.data(), 0, q.size());
    ggml_backend_tensor_set(x, b.data(), 0, b.size() * 4);
    // ggml rounds the activations for F16 weights and ignores the hint.
    std::vector<float> want;
    if (exact || type == GGML_TYPE_F16 || type == GGML_TYPE_F32) {
        std::vector<float> f = a;
        if (type != GGML_TYPE_F32) ggml_get_type_traits(type)->to_float(q.data(), f.data(), k * m);
        for (int64_t c = 0; c < n * n2; c++) for (int64_t r = 0; r < m; r++) {
            double s = 0;
            for (int64_t i = 0; i < k; i++) s += f[r * k + i] * (double) b[c * k + i];
            want.push_back((float) s);
        }
    } else {
        want = g.run(1, true);
    }
    for (int threads : { 1, 3, 8 }) {
        char what[120];
        snprintf(what, sizeof what, "%s%s %lldx%lld with %lldx%lld vectors, %d threads", ggml_type_name(type), exact ? " exact" : "", (long long) k, (long long) m, (long long) n, (long long) n2, threads);
        compare(what, g.run(threads, false), want, 2e-6);
    }
}

/** The result with the kernels must equal that of ggml. */
void same(const char * what, const std::function<ggml_tensor *(ggml_context *, ggml_tensor *, ggml_tensor *)> & make, std::vector<int64_t> a, std::vector<int64_t> b) {
    Graph g;
    ggml_tensor * x = ggml_new_tensor(g.ctx, GGML_TYPE_F32, 4, a.data()), * w = ggml_new_tensor(g.ctx, GGML_TYPE_F32, 4, b.data());
    g.allocate(make(g.ctx, w, x));
    for (ggml_tensor * t : { x, w }) ggml_backend_tensor_set(t, numbers(ggml_nelements(t)).data(), 0, ggml_nbytes(t));
    const std::vector<float> want = g.run(1, true);
    for (int threads : { 1, 3, 8 }) compare(what, g.run(threads, false), want, 2e-6);
}

} // namespace

int main(int argc, char ** argv) {
    ggml_backend_reg_t reg = argc > 1 ? ggml_backend_load(argv[1]) : nullptr;
    if (!reg) return 3;
    const auto active = (bool (*)()) ggml_backend_reg_get_proc_address(reg, LECTURIEND_ACTIVE);
    if (!active || !active()) { puts("the library does not contain the kernels"); return 1; }
    backend = ggml_backend_dev_init(ggml_backend_reg_dev_get(reg, 0), nullptr);
    set_threads = (decltype(set_threads)) ggml_backend_reg_get_proc_address(reg, "ggml_backend_set_n_threads");
    set_reference = (decltype(set_reference)) ggml_backend_reg_get_proc_address(reg, "ggml_backend_cpu_set_use_ref");
    // Every number of vectors up to two bands, the limit of one pass over the weights, and rows that do not fill a tile.
    std::vector<int64_t> columns;
    for (int64_t n = 1; n <= 19; n++) columns.push_back(n);
    for (int64_t n : { 24, 31, 33, 255, 256, 257, 275 }) columns.push_back(n);
    for (ggml_type t : { GGML_TYPE_Q8_0, GGML_TYPE_Q4_K, GGML_TYPE_Q5_K, GGML_TYPE_Q6_K, GGML_TYPE_F16, GGML_TYPE_F32 }) {
        for (int64_t n : columns) multiply(t, 768, 37, n, 1, false);
        for (int64_t m : { 1, 2, 3, 4, 5, 15, 16, 17, 130 }) for (int64_t n : { 1, 10, 20 }) multiply(t, 512, m, n, 1, false);
        for (int64_t k : { 256, 2048, 2304, 6144 }) for (int64_t n : { 1, 9, 21 }) multiply(t, k, 20, n, 1, false);
        multiply(t, 256, 33, 5, 3, false);
    }
    for (int64_t k : { 32, 96, 640, 2080 }) for (int64_t n : { 1, 2, 7, 12, 40 }) { multiply(GGML_TYPE_Q8_0, k, 21, n, 1, false); multiply(GGML_TYPE_Q8_0, k, 21, n, 1, true); }
    for (int64_t k : { 1, 7, 33, 257 }) for (int64_t n : { 1, 8, 11 }) { multiply(GGML_TYPE_F32, k, 21, n, 1, false); multiply(GGML_TYPE_F16, k, 21, n, 1, false); }
    // Convolutions keep their operands in the work memory of the multiplication.
    same("convolution", [](auto * c, auto * w, auto * x) { return ggml_conv_2d_direct(c, w, x, 1, 1, 1, 1, 1, 1); }, { 40, 30, 8, 1 }, { 3, 3, 8, 16 });
    for (int64_t n : { 1, 5, 8, 19 }) for (int64_t m : { 1, 8, 13, 64 }) {
        same("transposed copy", [](auto * c, auto *, auto * x) { return ggml_cont(c, ggml_transpose(c, x)); }, { n, m, 3, 2 }, { 1, 1, 1, 1 });
        same("permuted copy", [](auto * c, auto *, auto * x) { return ggml_cont(c, ggml_permute(c, x, 1, 2, 0, 3)); }, { n, m, 3, 2 }, { 1, 1, 1, 1 });
    }
    printf("%d of %d results are correct\n", checked - failed, checked);
    fflush(stdout);
    return failed ? 1 : 0;
}
