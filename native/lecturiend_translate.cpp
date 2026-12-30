// lecturiend-translate: incremental translation backend for live captions, built on the unmodified libraries of llama.cpp
// (MIT).
//
// A live caption is translated repeatedly while its sentence grows, and once more when the sentence is final. Most of each
// translation is identical to the previous one, but a general-purpose server generates it again token by token. Here the
// caller supplies the previous translation as a draft, and the model verifies many of its tokens in a single step. Tokens
// the model would have generated itself are accepted. At the first mismatch the model generates freely until its output
// meets the draft again, and verification resumes from there. No part of the draft is accepted without verification.
//
// Usage: lecturiend-translate <model.gguf> <device|cpu> <context> <threads for one token>[,<threads for several>]
//
//        lecturiend-translate --version    prints the engine version as JSON
//
//        The device is a name such as "Vulkan0". Two environment variables select a graphics card more precisely, because the
//        numbers of the devices differ between libraries and interfaces:
//          LECTURIEND_DEVICE   "<interface> <PCI address>", such as "cuda 0000:01:00.0"
//          LECTURIEND_BACKEND  path of an additional ggml library that is not beside this program
//
// Prints "OK <interface> <bytes>\n<chat template>" once the model is loaded. The interface is the one in use: cpu, cuda or
// vulkan.
//
// Requests (stdin):
//   Q <id> <max tokens> <max characters|0> <read> <slack> <prompt bytes> <draft bytes>\n<prompt><draft>
//     read   number of characters at the beginning of the draft that the user has already read. They are only changed for a
//            clear reason, because every change makes the user read the line again. Earlier versions of the application send 0.
//     slack  a draft token is also accepted if its log-probability is at most this many thousandths below the best token.
//            A positive value keeps the text from alternating between equally good wordings.
//   X <id>\n
//     cancels a request
//
// Responses (stdout):
//   R <id> <status> <read> <steps> <checked> <accepted> <written> <microseconds> <bytes>\n<text>
//     status  0 finished, 1 length limit reached, 2 cancelled, 3 error
//
// The process exits when stdin closes, so it cannot outlive the application.
#define WIN32_LEAN_AND_MEAN
#define NOMINMAX
#include <windows.h>
#include <shellapi.h>
#include <fcntl.h>
#include <io.h>
#include <algorithm>
#include <atomic>
#include <condition_variable>
#include <cstdio>
#include <cstdlib>
#include <deque>
#include <mutex>
#include <string>
#include <thread>
#include <vector>
#include "llama.h"
#include "ggml-backend.h"

namespace {

constexpr int   kCheckMax = 24;      // maximum number of draft tokens verified per step
constexpr int   kCheckFirst = 8;
constexpr int   kCheckMin = 3;
// Maximum log-probability deficit of a token that has already been read, and the sum of all deficits of a text. A higher limit
// retains translations that are noticeably worse.
constexpr float kReadSlack = 2.5f;
constexpr float kReadBudget = 6.0f;
// A final translation (without a maximum number of characters) remains in the transcript, so accuracy is more important than steadiness:
// no higher limit per token, and a lower sum.
constexpr float kFinalBudget = 1.4f;
constexpr int   kReach = 12;         // search distance for realignment with the draft

using Tokens = std::vector<llama_token>;

struct Request {
    long long   id = 0;
    int         max = 0;
    int         chars = 0;
    int         firm = 0;
    int         slack = 0;
    std::string prompt, draft;
};

std::mutex              g_lock;
std::condition_variable g_wake;
std::deque<Request>     g_queue;
std::atomic<long long>  g_running{ -1 };
std::atomic<bool>       g_give_up{ false };

bool read_bytes(std::string & out, size_t n) {
    out.resize(n);
    return n == 0 || fread(&out[0], 1, n, stdin) == n;
}

void write_all(const std::string & s) {
    fwrite(s.data(), 1, s.size(), stdout);
    fflush(stdout);
}

void read_requests() {
    char line[256];
    while (fgets(line, sizeof line, stdin)) {
        Request r;
        size_t p = 0, d = 0;
        long long id = 0;
        if (sscanf(line, "Q %lld %d %d %d %d %zu %zu", &r.id, &r.max, &r.chars, &r.firm, &r.slack, &p, &d) == 7) {
            if (p > 1 << 20 || d > 1 << 20 || !read_bytes(r.prompt, p) || !read_bytes(r.draft, d)) break;
            std::lock_guard<std::mutex> l(g_lock);
            g_queue.push_back(std::move(r));
            g_wake.notify_one();
        } else if (sscanf(line, "X %lld", &id) == 1) {
            std::lock_guard<std::mutex> l(g_lock);
            if (g_running == id) g_give_up = true;
            for (auto & q : g_queue) if (q.id == id) q.max = 0;
        }
    }
    ExitProcess(0);
}

Tokens tokenize(const llama_vocab * v, const std::string & s, bool special) {
    Tokens t(s.size() + 8);
    int n = llama_tokenize(v, s.data(), (int) s.size(), t.data(), (int) t.size(), special, special);
    if (n < 0) {
        t.resize(-n);
        n = llama_tokenize(v, s.data(), (int) s.size(), t.data(), (int) t.size(), special, special);
    }
    t.resize(std::max(n, 0));
    return t;
}

std::string interface_of(ggml_backend_dev_t dev) {
    std::string name = ggml_backend_reg_name(ggml_backend_dev_backend_reg(dev));
    std::transform(name.begin(), name.end(), name.begin(), [](unsigned char c) { return (char) tolower(c); });
    return name;
}

// Returns the card with this PCI address, preferably through the requested interface and otherwise through any other one.
// `exact` accepts only the requested interface.
ggml_backend_dev_t find_card(const std::string & wanted, const std::string & pci, bool exact) {
    ggml_backend_dev_t other = nullptr;
    for (size_t i = 0; i < ggml_backend_dev_count(); i++) {
        ggml_backend_dev_t dev = ggml_backend_dev_get(i);
        if (ggml_backend_dev_type(dev) != GGML_BACKEND_DEVICE_TYPE_GPU && ggml_backend_dev_type(dev) != GGML_BACKEND_DEVICE_TYPE_IGPU) continue;
        ggml_backend_dev_props props;
        ggml_backend_dev_get_props(dev, &props);
        if (pci.empty() || !props.device_id || pci != props.device_id) continue;
        if (interface_of(dev) == wanted) return dev;
        other = dev;
    }
    return exact ? nullptr : other;
}

// Loads the libraries and selects the device. `name` is the fallback if no environment variable identifies the card.
bool find_device(const std::string & name, ggml_backend_dev_t & dev) {
    dev = nullptr;
    // Without this, the Vulkan library loads the drivers of all graphics cards, which takes 0.2 s and 40 MB and can wake a
    // card that Windows has switched off.
    const auto without_vulkan = [] { SetEnvironmentVariableA("VK_LOADER_DRIVERS_DISABLE", "*"); };
    if (name == "cpu") {
        without_vulkan();
        ggml_backend_load_all();
        return true;
    }
    const char * d = getenv("LECTURIEND_DEVICE"), * library = getenv("LECTURIEND_BACKEND");
    const std::string card = d ? d : "";
    const size_t space = card.find(' ');
    const std::string wanted = card.substr(0, space), pci = space == std::string::npos ? "" : card.substr(space + 1);
    // Loaded first: if it provides the card, the drivers of the other interface are not needed.
    if (library && *library && ggml_backend_load(library)) dev = find_card(wanted, pci, true);
    if (dev) without_vulkan();
    ggml_backend_load_all();
    if (!dev) dev = find_card(wanted, pci, false);
    if (!dev) dev = ggml_backend_dev_by_name(name.c_str());
    return dev != nullptr;
}

class Translator {
  public:
    // Without a device, the model runs on the processor.
    bool load(const char * path, ggml_backend_dev_t device, int n_ctx, int threads, int threads_batch) {
        llama_model_params mp = llama_model_default_params();
        ggml_backend_dev_t devices[2] = { device, nullptr };
        gpu_ = device != nullptr;
        mp.devices = devices;
        mp.n_gpu_layers = gpu_ ? 99 : 0;
        mp.progress_callback = [](float, void *) { return true; };
        model_ = llama_model_load_from_file(path, mp);
        if (!model_) return false;
        vocab_ = llama_model_get_vocab(model_);
        n_vocab_ = llama_vocab_n_tokens(vocab_);
        llama_context_params cp = llama_context_default_params();
        cp.n_ctx = n_ctx;
        cp.n_batch = 512;
        cp.n_ubatch = 512;
        cp.n_seq_max = 1;
        cp.n_outputs_max = kCheckMax + 1;
        cp.n_threads = threads;
        cp.n_threads_batch = threads_batch;
        cp.abort_callback = [](void *) { return g_give_up.load(std::memory_order_relaxed); };
        ctx_ = llama_init_from_model(model_, cp);
        if (!ctx_) return false;
        batch_ = llama_batch_ext_init(ctx_);
        n_ctx_ = (int) llama_n_ctx(ctx_);
        return true;
    }

    std::string chat_template() const {
        const char * t = llama_model_chat_template(model_, nullptr);
        return t ? t : "";
    }

    void answer(const Request & r) {
        LARGE_INTEGER f, a, b;
        QueryPerformanceFrequency(&f);
        QueryPerformanceCounter(&a);
        read_ = steps_ = checked_ = accepted_ = 0;
        text_.clear();
        written_ = characters_ = 0;
        const int status = r.max > 0 ? run(r) : 2;
        QueryPerformanceCounter(&b);
        char head[256];
        snprintf(head, sizeof head, "R %lld %d %d %d %d %d %d %lld %zu\n", r.id, status, read_, steps_, checked_, accepted_, written_,
                 (long long) ((b.QuadPart - a.QuadPart) * 1000000 / f.QuadPart), text_.size());
        write_all(head + text_);
    }

    // A graphics driver compiles its pipelines when a batch size is used for the first time on a computer, which
    // takes up to 2.5 s. To keep this out of a lecture, all sizes are processed while the backend is idle. Returns
    // false when no size is left.
    bool warm_next() {
        static const int sizes[][2] = { { 1, 1 }, { 2, 2 }, { 3, 3 }, { 5, 5 }, { 9, 9 }, { 17, 17 }, { 25, 25 },
                                        { 3, 1 }, { 5, 1 }, { 9, 1 }, { 17, 1 }, { 33, 1 }, { 65, 1 }, { 129, 1 }, { 257, 1 } };
        if (!gpu_ || warmed_ >= sizeof sizes / sizeof *sizes) return false;
        const int n = sizes[warmed_][0], outputs = sizes[warmed_][1], before = (int) kv_.size();
        warmed_++;
        if (before + n < n_ctx_ && feed(Tokens(n, llama_vocab_nl(vocab_)).data(), n, outputs) == 0) {
            llama_get_logits_ith(ctx_, n - 1);
            forget_from(before);
        }
        return true;
    }

  private:
    // Selects the most likely token. A repetition penalty would also apply to numbers, names and terms that the translation has
    // to copy; without one, translations into English are measurably better and no less stable.
    llama_token pick(const float * logits) const { return (llama_token) (std::max_element(logits, logits + n_vocab_) - logits); }

    bool forget_from(int pos) {
        if (!llama_memory_seq_rm(llama_get_memory(ctx_), 0, pos, -1)) {
            llama_memory_clear(llama_get_memory(ctx_), false);
            kv_.clear();
            return false;
        }
        kv_.resize(pos);
        return true;
    }

    // Decodes `in`; logits are computed for the last `outputs` tokens.
    int feed(const llama_token * in, int n, int outputs) {
        llama_batch_ext_clear(batch_);
        for (int i = 0; i < n; i++) {
            const int at = llama_batch_ext_add_token(batch_, 0, in[i]);
            const llama_pos pos = (llama_pos) kv_.size() + i;
            if (at < 0 || !llama_batch_ext_set_pos(batch_, at, &pos)) return -1;
            llama_batch_ext_set_output_logits(batch_, at, i >= n - outputs);
        }
        steps_++;
        const int before = (int) kv_.size();
        const int rc = llama_process(ctx_, LLAMA_PROCESS_TYPE_DECODE, batch_);
        if (rc != 0) {
            forget_from(before);
            return rc;
        }
        kv_.insert(kv_.end(), in, in + n);
        return 0;
    }

    bool full(const Request & r) const { return written_ >= r.max || (r.chars > 0 && characters_ >= r.chars); }

    int characters(llama_token t, std::string * out = nullptr) const {
        char buf[128];
        const int n = llama_token_to_piece(vocab_, t, buf, sizeof buf, 0, false);
        if (n > 0 && out) out->append(buf, n);
        int count = 0;
        for (int i = 0; i < n; i++) count += (buf[i] & 0xC0) != 0x80;
        return count;
    }

    void append(llama_token t) {
        characters_ += characters(t, &text_);
        written_++;
    }

    int run(const Request & r) {
        Tokens said = tokenize(vocab_, r.prompt, true);
        const Tokens old = r.draft.empty() ? Tokens() : tokenize(vocab_, r.draft, false);
        if (said.empty() || (int) said.size() + r.max + kCheckMax >= n_ctx_) return 3;
        size_t same = 0;
        while (same < kv_.size() && same + 1 < said.size() && kv_[same] == said[same]) same++;
        if (same < kv_.size() && !forget_from((int) same)) same = 0;
        read_ = (int) (said.size() - same);

        // Only the last batch of a long prompt needs logits.
        Tokens next(said.begin() + same, said.end());
        while (next.size() > 400) {
            const int rc = feed(next.data(), 256, 0);
            if (rc) return rc == 2 ? 2 : 3;
            next.erase(next.begin(), next.begin() + 256);
        }

        size_t at = 0;               // position in the draft
        bool   together = !old.empty();
        // Number of draft tokens that begin within the firm part.
        size_t firm = 0;
        for (int c = 0; firm < old.size() && c < r.firm; firm++) c += characters(old[firm]);
        float  spent = 0;
        int    length = kCheckFirst;
        for (;;) {
            if (g_give_up) return 2;
            const int n = together ? std::min<int>({ length, (int) (old.size() - at), r.max - written_ - 1, kCheckMax }) : 0;
            const int check = std::max(n, 0);
            next.insert(next.end(), old.begin() + at, old.begin() + at + check);
            const int rc = feed(next.data(), (int) next.size(), check + 1);
            if (rc) return rc == 2 ? 2 : 3;
            checked_ += check;
            const int first = (int) next.size() - check - 1;
            int agreed = 0;
            llama_token t = 0;
            for (;; agreed++) {
                float * logits = llama_get_logits_ith(ctx_, first + agreed);
                t = pick(logits);
                // An ending is never postponed, otherwise the text could keep parts that its source no longer contains.
                if (llama_vocab_is_eog(vocab_, t)) break;
                if (agreed < check && t != old[at + agreed]) {
                    const float loss = logits[t] - logits[old[at + agreed]];
                    const bool  read = at + agreed < firm;
                    const float limit = read && r.chars ? std::max(kReadSlack, r.slack * 0.001f) : r.slack * 0.001f;
                    if (loss <= limit && (!read || spent + loss <= (r.chars ? kReadBudget : kFinalBudget))) {
                        t = old[at + agreed];
                        spent += loss;
                    }
                }
                append(t);
                said.push_back(t);
                if (agreed == check || t != old[at + agreed]) break;
                if (full(r)) break;
            }
            accepted_ += std::min(agreed, check);
            // Without its preceding context the model would continue unrelated text, so the request fails and the
            // process is replaced.
            if (agreed < check && !forget_from((int) kv_.size() - (check - agreed))) return 3;
            if (llama_vocab_is_eog(vocab_, t)) return 0;
            if (full(r)) return 1;
            at += std::min(agreed, check);
            if (check) length = agreed == check ? std::min(length * 2, kCheckMax) : std::max(length / 2, kCheckMin);
            together = meet(old, at, said, t);
            next.assign(1, t);
        }
    }

    // After the model generated `t`, checks whether the draft continues from here or from a nearby position.
    bool meet(const Tokens & old, size_t & at, const Tokens & said, llama_token t) const {
        for (size_t i = at; i < old.size() && i < at + kReach; i++) {
            if (old[i] != t) continue;
            // A single common token may be a coincidence, so the required match length grows with the distance.
            if (i > at + 3 && !(i > 0 && said.size() > 1 && old[i - 1] == said[said.size() - 2])) continue;
            at = i + 1;
            return at < old.size();
        }
        return false;
    }

    llama_model *       model_ = nullptr;
    const llama_vocab * vocab_ = nullptr;
    llama_context *     ctx_ = nullptr;
    llama_batch_ext *   batch_ = nullptr;
    int                 n_vocab_ = 0, n_ctx_ = 0;
    bool                gpu_ = false;
    size_t              warmed_ = 0;
    Tokens              kv_;     // tokens in the KV cache
    std::string         text_;
    int                 read_ = 0, steps_ = 0, checked_ = 0, accepted_ = 0, written_ = 0, characters_ = 0;
};

} // namespace

int main(int argc, char ** argv) {
    int      n = 0;
    LPWSTR * w = CommandLineToArgvW(GetCommandLineW(), &n);
    if (n == 2 && !wcscmp(w[1], L"--version")) {
        printf("{\"engine\":\"%s\",\"api\":%d,\"llama\":\"%s\"}\n", ENGINE_VERSION, ENGINE_API, LLAMA_BUILD);
        return 0;
    }
    if (n != 5) {
        fprintf(stderr, "usage: lecturiend-translate model device context threads\n");
        return 2;
    }
    (void) argc; (void) argv;
    _setmode(_fileno(stdin), _O_BINARY);
    _setmode(_fileno(stdout), _O_BINARY);
    std::vector<std::string> arg;
    for (int i = 0; i < n; i++) {
        std::string s(WideCharToMultiByte(CP_UTF8, 0, w[i], -1, nullptr, 0, nullptr, nullptr), '\0');
        WideCharToMultiByte(CP_UTF8, 0, w[i], -1, &s[0], (int) s.size(), nullptr, nullptr);
        s.pop_back();
        arg.push_back(s);
    }
    llama_log_set([](ggml_log_level l, const char * t, void *) { if (l == GGML_LOG_LEVEL_ERROR && !g_give_up) fputs(t, stderr); }, nullptr);
    // After each step the OpenMP workers spin while waiting for the next one, 200 ms by default. Requests are short
    // and pauses are long here, so most of that time would be wasted energy.
    if (!getenv("KMP_BLOCKTIME")) _putenv_s("KMP_BLOCKTIME", "1");
    ggml_backend_dev_t device;
    if (!find_device(arg[2], device)) {
        fprintf(stderr, "device %s not found\n", arg[2].c_str());
        return 1;
    }
    llama_backend_init();
    static Translator t;
    const size_t comma = arg[4].find(',');
    const int single = std::max(1, atoi(arg[4].c_str()));
    if (!t.load(arg[1].c_str(), device, atoi(arg[3].c_str()), single, comma == std::string::npos ? single : std::max(1, atoi(arg[4].c_str() + comma + 1)))) {
        fprintf(stderr, "cannot load the model\n");
        return 1;
    }
    const std::string chat = t.chat_template();
    write_all("OK " + (device ? interface_of(device) : "cpu") + " " + std::to_string(chat.size()) + "\n" + chat);
    std::thread(read_requests).detach();
    for (;;) {
        Request r;
        {
            std::unique_lock<std::mutex> l(g_lock);
            g_running = -1;
            while (g_queue.empty()) {
                l.unlock();
                const bool more = t.warm_next();
                l.lock();
                if (!more) g_wake.wait(l, [] { return !g_queue.empty(); });
            }
            r = std::move(g_queue.front());
            g_queue.pop_front();
            g_give_up = false;
            g_running = r.id;
        }
        t.answer(r);
    }
}
