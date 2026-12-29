/*
 * lecturiend-helper: native companion process of Lecturiend.
 *
 * list                             Prints capture and loopback devices as JSON.
 * gpus                             Prints graphics adapters with PCI address and system-wide memory usage as JSON.
 * cuda                             Prints the CUDA version of the graphics driver and its cards as JSON. Needs no other component.
 * capture <mic|loopback> [id]      Streams 16 kHz mono s16le PCM to stdout and JSON status lines to stderr.
 *                                  Exits when stdin closes, so it cannot outlive the application.
 * decode <in> <out.wav>            Converts the first audio track of any media file supported by Windows to a 16 kHz
 *                                  mono WAV file. Progress is reported on stderr.
 * energy <interval ms> [gpu uuid]  Prints the energy counters of the computer and the computing time of all processes and
 *                                  of the calling application, as one JSON object per interval until stdin closes. Lines
 *                                  on stdin: "i <ms>" changes the interval, "g <0|1>" reads the graphics
 *                                  card or leaves it alone.
 * system                           Prints processor, memory, power supply and graphics drivers as JSON.
 * modules <pid...>                 Prints the computing libraries loaded by each process as JSON.
 * bandwidth <max threads>          Measures the memory bandwidth in GB/s by number of threads. Takes about one second.
 * supervise <exe> [args...]        Runs a child process inside a kill-on-close job object and terminates it when stdin
 *                                  closes.
 *
 * Exit codes: 0 success, 2 usage, 3 device error, 4 device lost, 5 cannot open file, 6 no audio track or codec missing,
 * 7 write error, 8 cancelled.
 */
#define WIN32_LEAN_AND_MEAN
#define UNICODE
#define _UNICODE
#include <windows.h>
#include <shellapi.h>
#define COBJMACROS
#include <dxgi.h>
#include <pdh.h>
#include <pdhmsg.h>
#include <powrprof.h>
#include <stddef.h>
#include <mfapi.h>
#include <mfidl.h>
#include <mfreadwrite.h>
#include <mferror.h>
#include <propvarutil.h>
#include <fcntl.h>
#include <io.h>
#include <stdio.h>
#include <stdlib.h>
#include <string.h>

#define MA_NO_DECODING
#define MA_NO_ENCODING
#define MA_NO_GENERATION
#define MA_NO_ENGINE
#define MA_NO_NODE_GRAPH
#define MA_NO_RESOURCE_MANAGER
#define MA_ENABLE_ONLY_SPECIFIC_BACKENDS
#define MA_ENABLE_WASAPI
#define MINIAUDIO_IMPLEMENTATION
#include "third_party/miniaudio.h"

#define STB_VORBIS_NO_PUSHDATA_API
#include "third_party/stb_vorbis.c"
#undef L
#undef C
#undef R

#include "ogg.h"

#define SAMPLE_RATE 16000
#define RING_SECONDS 20

static ma_pcm_rb g_ring;
static HANDLE g_wake;
static volatile LONG g_stop;
static volatile LONG g_lost;
static volatile LONG g_rerouted;
static volatile LONG64 g_dropped;
static volatile LONG64 g_captured;

static void status_line(const char *fmt, ...) {
    va_list ap;
    va_start(ap, fmt);
    vfprintf(stderr, fmt, ap);
    va_end(ap);
    fputc('\n', stderr);
    fflush(stderr);
}

static void json_string(FILE *f, const char *s) {
    fputc('"', f);
    for (const unsigned char *p = (const unsigned char *)s; *p; p++) {
        if (*p == '"' || *p == '\\') { fputc('\\', f); fputc(*p, f); }
        else if (*p < 0x20) fprintf(f, "\\u%04x", *p);
        else fputc(*p, f);
    }
    fputc('"', f);
}

static void print_json_string(const char *s) { json_string(stdout, s); }

/* WASAPI device IDs are wide strings and are exposed as UTF-8. */
static void id_to_utf8(const ma_device_id *id, char *out, int cap) {
    if (WideCharToMultiByte(CP_UTF8, 0, (LPCWCH)id->wasapi, -1, out, cap, NULL, NULL) == 0) out[0] = 0;
}

static int list_devices(void) {
    ma_context ctx;
    ma_backend backends[] = { ma_backend_wasapi };
    if (ma_context_init(backends, 1, NULL, &ctx) != MA_SUCCESS) return 3;
    ma_device_info *play, *cap;
    ma_uint32 nplay, ncap;
    if (ma_context_get_devices(&ctx, &play, &nplay, &cap, &ncap) != MA_SUCCESS) {
        ma_context_uninit(&ctx);
        return 3;
    }
    printf("[");
    int first = 1;
    for (int pass = 0; pass < 2; pass++) {
        ma_device_info *list = pass == 0 ? cap : play;
        ma_uint32 n = pass == 0 ? ncap : nplay;
        for (ma_uint32 i = 0; i < n; i++) {
            char id[512];
            id_to_utf8(&list[i].id, id, sizeof id);
            printf("%s{\"kind\":\"%s\",\"id\":", first ? "" : ",", pass == 0 ? "mic" : "loopback");
            print_json_string(id);
            printf(",\"name\":");
            print_json_string(list[i].name);
            printf(",\"isDefault\":%s}", list[i].isDefault ? "true" : "false");
            first = 0;
        }
    }
    printf("]\n");
    ma_context_uninit(&ctx);
    return 0;
}

static void on_data(ma_device *dev, void *out, const void *in, ma_uint32 frames) {
    (void)dev; (void)out;
    const ma_int16 *src = (const ma_int16 *)in;
    InterlockedAdd64(&g_captured, frames);
    while (frames > 0) {
        ma_uint32 n = frames;
        void *dst;
        if (ma_pcm_rb_acquire_write(&g_ring, &n, &dst) != MA_SUCCESS || n == 0) {
            InterlockedAdd64(&g_dropped, frames);
            break;
        }
        if (src) { memcpy(dst, src, n * sizeof(ma_int16)); src += n; }
        else memset(dst, 0, n * sizeof(ma_int16));
        ma_pcm_rb_commit_write(&g_ring, n);
        frames -= n;
    }
    SetEvent(g_wake);
}

static void on_notify(const ma_device_notification *n) {
    if (n->type == ma_device_notification_type_stopped && !g_stop) {
        InterlockedExchange(&g_lost, 1);
        SetEvent(g_wake);
    } else if (n->type == ma_device_notification_type_rerouted) {
        /* The name of the new device must not be requested from within the callback. */
        InterlockedExchange(&g_rerouted, 1);
        SetEvent(g_wake);
    }
}

static DWORD WINAPI stdin_watch(LPVOID arg) {
    char buf[256];
    DWORD n;
    HANDLE h = GetStdHandle(STD_INPUT_HANDLE);
    while (ReadFile(h, buf, sizeof buf, &n, NULL) && n > 0) {}
    InterlockedExchange(&g_stop, 1);
    SetEvent((HANDLE)arg);
    return 0;
}

/* Reports the device in use, which is unknown to the application if it follows the Windows default device. */
static void device_line(ma_device *dev, const char *event) {
    char name[MA_MAX_DEVICE_NAME_LENGTH + 1] = "";
    ma_device_get_name(dev, dev->type, name, sizeof name, NULL);
    fprintf(stderr, "{\"event\":\"%s\",\"nativeRate\":%u,\"nativeChannels\":%u,\"name\":", event, dev->capture.internalSampleRate, dev->capture.internalChannels);
    json_string(stderr, name);
    fputs("}\n", stderr);
    fflush(stderr);
}

static int capture(const wchar_t *kind, const wchar_t *device_id) {
    int loopback = wcscmp(kind, L"loopback") == 0;
    _setmode(_fileno(stdout), _O_BINARY);
    g_wake = CreateEventW(NULL, FALSE, FALSE, NULL);
    if (ma_pcm_rb_init(ma_format_s16, 1, SAMPLE_RATE * RING_SECONDS, NULL, NULL, &g_ring) != MA_SUCCESS) return 3;

    ma_device_id id;
    memset(&id, 0, sizeof id);
    ma_device_config cfg = ma_device_config_init(loopback ? ma_device_type_loopback : ma_device_type_capture);
    if (device_id && device_id[0]) {
        wcsncpy((wchar_t *)id.wasapi, device_id, sizeof(id.wasapi) / sizeof(id.wasapi[0]) - 1);
        cfg.capture.pDeviceID = &id;
    }
    cfg.capture.format = ma_format_s16;
    cfg.capture.channels = 1;
    cfg.sampleRate = SAMPLE_RATE;
    cfg.periodSizeInMilliseconds = 20;
    cfg.resampling.algorithm = ma_resample_algorithm_linear;
    cfg.resampling.linear.lpfOrder = 8; /* strong anti-aliasing before downsampling to 16 kHz */
    cfg.dataCallback = on_data;
    cfg.notificationCallback = on_notify;

    ma_backend backends[] = { ma_backend_wasapi };
    ma_device dev;
    ma_result r = ma_device_init_ex(backends, 1, NULL, &cfg, &dev);
    if (r != MA_SUCCESS) {
        status_line("{\"event\":\"error\",\"stage\":\"open\",\"code\":%d,\"message\":\"%s\"}", r, ma_result_description(r));
        return 3;
    }
    r = ma_device_start(&dev);
    if (r != MA_SUCCESS) {
        status_line("{\"event\":\"error\",\"stage\":\"start\",\"code\":%d,\"message\":\"%s\"}", r, ma_result_description(r));
        ma_device_uninit(&dev);
        return 3;
    }
    CreateThread(NULL, 0, stdin_watch, g_wake, 0, NULL);
    device_line(&dev, "started");

    /*
     * WASAPI loopback delivers no data while the endpoint is idle. Downstream components need a continuous clock, so
     * gaps are filled with silence according to the wall clock.
     */
    LARGE_INTEGER freq, start, now;
    QueryPerformanceFrequency(&freq);
    QueryPerformanceCounter(&start);
    LONG64 written = 0, reported_drop = 0;
    static ma_int16 zeros[1600];
    while (!g_stop && !g_lost) {
        WaitForSingleObject(g_wake, 50);
        if (InterlockedExchange(&g_rerouted, 0)) device_line(&dev, "rerouted");
        for (;;) {
            ma_uint32 n = 1600;
            void *src;
            if (ma_pcm_rb_acquire_read(&g_ring, &n, &src) != MA_SUCCESS || n == 0) break;
            if (fwrite(src, sizeof(ma_int16), n, stdout) != n) { g_stop = 1; break; }
            ma_pcm_rb_commit_read(&g_ring, n);
            written += n;
        }
        if (loopback && !g_stop) {
            QueryPerformanceCounter(&now);
            LONG64 expected = (LONG64)((double)(now.QuadPart - start.QuadPart) / (double)freq.QuadPart * SAMPLE_RATE);
            /*
             * Only short interruptions are filled with silence. Longer ones, such as system sleep or a suspended
             * process, are reported as gaps.
             */
            if (expected - written > (LONG64)SAMPLE_RATE * 10) {
                status_line("{\"event\":\"gap\",\"ms\":%lld}", (long long)((expected - written) / (SAMPLE_RATE / 1000)));
                start = now;
                written = 0;
                expected = 0;
            }
            /* A tolerance of 200 ms prevents scheduling jitter from inserting gaps. */
            while (expected - written > SAMPLE_RATE / 5 && !g_stop) {
                LONG64 gap = expected - written - SAMPLE_RATE / 10;
                size_t n = gap > 1600 ? 1600 : (size_t)gap;
                if (fwrite(zeros, sizeof(ma_int16), n, stdout) != n) { g_stop = 1; break; }
                written += (LONG64)n;
            }
        }
        fflush(stdout);
        LONG64 d = g_dropped;
        if (d != reported_drop) {
            status_line("{\"event\":\"dropped\",\"frames\":%lld}", (long long)d);
            reported_drop = d;
        }
    }
    int lost = g_lost && !g_stop;
    g_stop = 1;
    ma_device_uninit(&dev);
    if (lost) { status_line("{\"event\":\"lost\"}"); return 4; }
    return 0;
}

/* Quotes a single argument according to the CommandLineToArgvW rules. */
static void append_arg(wchar_t *cmd, size_t cap, const wchar_t *arg) {
    size_t n = wcslen(cmd);
    if (n && n + 1 < cap) cmd[n++] = L' ';
    if (n + 1 < cap) cmd[n++] = L'"';
    int slashes = 0;
    for (const wchar_t *p = arg;; p++) {
        if (*p == L'\\') { slashes++; continue; }
        int emit = (*p == L'"' || *p == 0) ? slashes * 2 : slashes;
        while (emit-- > 0 && n + 1 < cap) cmd[n++] = L'\\';
        slashes = 0;
        if (*p == 0) break;
        if (*p == L'"' && n + 1 < cap) cmd[n++] = L'\\';
        if (n + 1 < cap) cmd[n++] = *p;
    }
    if (n + 1 < cap) cmd[n++] = L'"';
    cmd[n < cap ? n : cap - 1] = 0;
}

static int supervise(int argc, wchar_t **argv) {
    static wchar_t cmd[32768];
    for (int i = 0; i < argc; i++) append_arg(cmd, 32768, argv[i]);
    HANDLE job = CreateJobObjectW(NULL, NULL);
    JOBOBJECT_EXTENDED_LIMIT_INFORMATION info;
    memset(&info, 0, sizeof info);
    info.BasicLimitInformation.LimitFlags = JOB_OBJECT_LIMIT_KILL_ON_JOB_CLOSE;
    SetInformationJobObject(job, JobObjectExtendedLimitInformation, &info, sizeof info);

    STARTUPINFOW si;
    PROCESS_INFORMATION pi;
    memset(&si, 0, sizeof si);
    si.cb = sizeof si;
    si.dwFlags = STARTF_USESTDHANDLES;
    si.hStdInput = NULL;
    si.hStdOutput = GetStdHandle(STD_OUTPUT_HANDLE);
    si.hStdError = GetStdHandle(STD_ERROR_HANDLE);
    if (!CreateProcessW(argv[0], cmd, NULL, NULL, TRUE, CREATE_NO_WINDOW | CREATE_SUSPENDED, NULL, NULL, &si, &pi)) {
        status_line("{\"event\":\"error\",\"stage\":\"spawn\",\"code\":%lu}", GetLastError());
        return 3;
    }
    /* A child outside the job object could outlive the application. */
    if (!job || !AssignProcessToJobObject(job, pi.hProcess)) {
        TerminateProcess(pi.hProcess, 3);
        return 3;
    }
    ResumeThread(pi.hThread);
    HANDLE stop = CreateEventW(NULL, TRUE, FALSE, NULL);
    CreateThread(NULL, 0, stdin_watch, stop, 0, NULL);
    HANDLE waits[2] = { pi.hProcess, stop };
    WaitForMultipleObjects(2, waits, FALSE, INFINITE);
    DWORD code = 0;
    if (WaitForSingleObject(pi.hProcess, 0) != WAIT_OBJECT_0) TerminateJobObject(job, 0);
    else GetExitCodeProcess(pi.hProcess, &code);
    return (int)code;
}

/*
 * Vulkan reports only the budget of the calling process and therefore ignores memory held by other programs. The
 * performance counters used here are system-wide.
 */
static LONGLONG dedicated_usage(LUID id) {
    wchar_t path[128];
    swprintf(path, 128, L"\\GPU Adapter Memory(luid_0x%08lX_0x%08lX_phys_0)\\Dedicated Usage",
             (unsigned long)id.HighPart, (unsigned long)id.LowPart);
    PDH_HQUERY query;
    PDH_HCOUNTER counter;
    PDH_FMT_COUNTERVALUE value;
    LONGLONG used = -1;
    if (PdhOpenQueryW(NULL, 0, &query) != ERROR_SUCCESS) return -1;
    if (PdhAddEnglishCounterW(query, path, 0, &counter) == ERROR_SUCCESS && PdhCollectQueryData(query) == ERROR_SUCCESS &&
        PdhGetFormattedCounterValue(counter, PDH_FMT_LARGE, NULL, &value) == ERROR_SUCCESS)
        used = value.largeValue;
    PdhCloseQuery(query);
    return used;
}

/*
 * PCI address of an adapter, the only identifier that DXGI, Vulkan and NVML have in common. Types and constants are
 * those of d3dkmthk.h, which MinGW-w64 does not provide.
 */
typedef struct { LUID luid; UINT adapter; } open_from_luid_t;
typedef struct { UINT adapter; int type; void *data; UINT size; } query_adapter_t;
typedef struct { UINT bus, device, function; } adapter_address_t;

static int pci_address(LUID id, adapter_address_t *out) {
    HMODULE gdi = LoadLibraryW(L"gdi32.dll");
    LONG(WINAPI * open)(open_from_luid_t *) = (void *)GetProcAddress(gdi, "D3DKMTOpenAdapterFromLuid");
    LONG(WINAPI * query)(query_adapter_t *) = (void *)GetProcAddress(gdi, "D3DKMTQueryAdapterInfo");
    LONG(WINAPI * done)(UINT *) = (void *)GetProcAddress(gdi, "D3DKMTCloseAdapter");
    open_from_luid_t a = { id, 0 };
    if (!open || !query || !done || open(&a) < 0) return 0;
    query_adapter_t q = { a.adapter, 6 /* KMTQAITYPE_ADAPTERADDRESS */, out, sizeof *out };
    const int ok = query(&q) >= 0 && out->bus < 256;
    done(&a.adapter);
    return ok;
}

static int list_gpus(void) {
    IDXGIFactory1 *factory;
    if (FAILED(CreateDXGIFactory1(&IID_IDXGIFactory1, (void **)&factory))) return 3;
    IDXGIAdapter1 *adapter;
    int first = 1;
    printf("[");
    for (UINT i = 0; IDXGIFactory1_EnumAdapters1(factory, i, &adapter) == S_OK; i++) {
        DXGI_ADAPTER_DESC1 d;
        if (SUCCEEDED(IDXGIAdapter1_GetDesc1(adapter, &d)) && !(d.Flags & DXGI_ADAPTER_FLAG_SOFTWARE)) {
            char name[512];
            WideCharToMultiByte(CP_UTF8, 0, d.Description, -1, name, sizeof name, NULL, NULL);
            printf("%s{\"name\":", first ? "" : ",");
            print_json_string(name);
            adapter_address_t at;
            if (pci_address(d.AdapterLuid, &at)) printf(",\"pci\":\"%02x:%02x.%x\"", at.bus, at.device, at.function);
            printf(",\"total\":%llu,\"used\":%lld}", (unsigned long long)d.DedicatedVideoMemory, dedicated_usage(d.AdapterLuid));
            first = 0;
        }
        IDXGIAdapter1_Release(adapter);
    }
    printf("]\n");
    IDXGIFactory1_Release(factory);
    return 0;
}

#include "cuda.h"

/* ---- energy ---------------------------------------------------------------------------------------------------- */

static volatile LONG g_interval = 1000;
static volatile LONG g_read_gpu;

static DWORD WINAPI energy_commands(LPVOID arg) {
    char line[64];
    while (fgets(line, sizeof line, stdin)) {
        const int v = atoi(line + 1);
        if (line[0] == 'i' && v >= 250 && v <= 60000) InterlockedExchange(&g_interval, v);
        if (line[0] == 'g') InterlockedExchange(&g_read_gpu, v != 0);
        SetEvent((HANDLE)arg);
    }
    InterlockedExchange(&g_stop, 1);
    SetEvent((HANDLE)arg);
    return 0;
}

/* Energy of all processor packages in joules, or a negative value if the processor or driver does not report it. */
static double package_energy(PDH_HQUERY query, PDH_HCOUNTER counter) {
    static BYTE buf[32768];
    DWORD size = sizeof buf, n = 0;
    double sum = -1;
    if (PdhCollectQueryData(query) != ERROR_SUCCESS || PdhGetRawCounterArrayW(counter, &size, &n, (PDH_RAW_COUNTER_ITEM_W *)buf) != ERROR_SUCCESS) return -1;
    const PDH_RAW_COUNTER_ITEM_W *item = (const PDH_RAW_COUNTER_ITEM_W *)buf;
    for (DWORD i = 0; i < n; i++) {
        const size_t len = wcslen(item[i].szName);
        /* Instances are named RAPL_Package<n>_<part>; PKG covers cores, integrated graphics and caches. */
        if (wcsncmp(item[i].szName, L"RAPL_Package", 12) || len < 4 || wcscmp(item[i].szName + len - 4, L"_PKG")) continue;
        sum = (sum < 0 ? 0 : sum) + (double)item[i].RawValue.FirstValue * 3.6e-9; /* picowatt-hours */
    }
    return sum;
}

typedef struct {
    HMODULE lib;
    int (*init)(void);
    int (*shutdown)(void);
    int (*by_uuid)(const char *, void **);
    int (*by_index)(unsigned, void **);
    int (*power)(void *, unsigned *);
    void *device;
} nvml_t;

static int nvml_open(nvml_t *n, const char *uuid) {
    if (!n->lib) {
        n->lib = LoadLibraryExW(L"nvml.dll", NULL, LOAD_LIBRARY_SEARCH_SYSTEM32);
        if (!n->lib) return 0;
        n->init = (void *)GetProcAddress(n->lib, "nvmlInit_v2");
        n->shutdown = (void *)GetProcAddress(n->lib, "nvmlShutdown");
        n->by_uuid = (void *)GetProcAddress(n->lib, "nvmlDeviceGetHandleByUUID");
        n->by_index = (void *)GetProcAddress(n->lib, "nvmlDeviceGetHandleByIndex_v2");
        n->power = (void *)GetProcAddress(n->lib, "nvmlDeviceGetPowerUsage");
    }
    if (!n->init || !n->shutdown || !n->by_uuid || !n->by_index || n->init()) return 0;
    char id[80];
    snprintf(id, sizeof id, "GPU-%s", uuid);
    if (uuid[0] ? n->by_uuid(id, &n->device) == 0 : n->by_index(0, &n->device) == 0) return 1;
    n->device = NULL;
    n->shutdown();
    return 0;
}

static void nvml_close(nvml_t *n) {
    if (n->device) n->shutdown();
    n->device = NULL;
}

/*
 * Whether reading the NVIDIA card may wake it: it drives no display, and another adapter is present. Such a card is
 * switched off by Windows while it is not in use.
 */
static int card_may_sleep(void) {
    IDXGIFactory1 *factory;
    if (FAILED(CreateDXGIFactory1(&IID_IDXGIFactory1, (void **)&factory))) return 0;
    IDXGIAdapter1 *adapter;
    int others = 0, shown = 0, found = 0;
    for (UINT i = 0; IDXGIFactory1_EnumAdapters1(factory, i, &adapter) == S_OK; i++) {
        DXGI_ADAPTER_DESC1 d;
        if (SUCCEEDED(IDXGIAdapter1_GetDesc1(adapter, &d)) && !(d.Flags & DXGI_ADAPTER_FLAG_SOFTWARE)) {
            IDXGIOutput *out;
            if (d.VendorId != 0x10de) others = 1;
            else {
                found = 1;
                if (IDXGIAdapter1_EnumOutputs(adapter, 0, &out) == S_OK) { shown = 1; IDXGIOutput_Release(out); }
            }
        }
        IDXGIAdapter1_Release(adapter);
    }
    IDXGIFactory1_Release(factory);
    return found && others && !shown;
}

/* Discharge rate of the battery in watts, or a negative value if there is none or it is not discharging. */
static double battery_watts(void) {
    SYSTEM_BATTERY_STATE b;
    if (CallNtPowerInformation(SystemBatteryState, NULL, 0, &b, sizeof b) != 0 || !b.BatteryPresent || b.AcOnLine || !b.Discharging) return -1;
    const LONG rate = (LONG)b.Rate;
    return rate == LONG_MIN || rate == 0 ? -1 : abs(rate) / 1e3;
}

#define TREE_MAX 64
typedef struct { DWORD pid; LONGLONG born, spent; } proc_t;

static ULONGLONG ticks(FILETIME t) { return (ULONGLONG)t.dwHighDateTime << 32 | t.dwLowDateTime; }

/* Entry of the process list. The documented declaration names these fields "reserved", but Windows has used this layout in all
 * 64-bit versions. A single query replaces several system calls per process, which would require more energy. */
typedef struct {
    ULONG next, threads;
    ULONGLONG reserved[3];
    LONGLONG born, user, kernel;
    USHORT name[8];
    LONG priority;
    ULONG_PTR pid, parent;
} entry_t;
_Static_assert(offsetof(entry_t, born) == 32 && offsetof(entry_t, pid) == 80, "layout of the process list");

/* Computing time of the application in core seconds: all processes that descend from the one that started this helper. */
static double own_seconds(void) {
    typedef LONG (WINAPI *query_t)(int, void *, ULONG, ULONG *);
    static query_t query;
    static BYTE *list;
    static ULONG size = 1 << 19;
    static proc_t before[TREE_MAX];
    static int known;
    static LONGLONG total;
    static ULONG_PTR root;
    proc_t now[TREE_MAX];
    int n = 0;
    if (!query) query = (query_t)(void *)GetProcAddress(GetModuleHandleW(L"ntdll.dll"), "NtQuerySystemInformation");
    if (!query) return -1;
    if (!list) list = malloc(size);
    /* 5: list of processes. The required size changes between two calls. */
    LONG status = -1;
    for (int i = 0; list && i < 4 && (status = query(5, list, size, NULL)) == (LONG)0xC0000004; i++) list = realloc(list, size *= 2);
    if (!list || status != 0) return -1;
#define EACH(e) for (entry_t *e = (entry_t *)list; e; e = e->next ? (entry_t *)((BYTE *)e + e->next) : NULL)
    if (!root) EACH(e) if (e->pid == GetCurrentProcessId()) root = e->parent;
    EACH(e) if (e->pid == root && root) now[n++] = (proc_t){ (DWORD)e->pid, e->born, e->kernel + e->user };
    /* Each pass adds the children of one member. A child that is older than its parent belongs to an earlier process with the
     * same number. */
    for (int parent = 0; parent < n; parent++) {
        EACH(e) if (n < TREE_MAX && e->parent == now[parent].pid && e->pid != now[parent].pid && e->born >= now[parent].born)
            now[n++] = (proc_t){ (DWORD)e->pid, e->born, e->kernel + e->user };
    }
#undef EACH
    for (int i = 0; i < n; i++) {
        LONGLONG past = 0;
        for (int k = 0; k < known; k++) if (before[k].pid == now[i].pid && before[k].born == now[i].born) past = before[k].spent;
        total += now[i].spent - past;
    }
    memcpy(before, now, sizeof(proc_t) * n);
    known = n;
    return n ? total / 1e7 : -1;
}

/* Computing time of all processes in core seconds. */
static double busy_seconds(void) {
    FILETIME idle, kernel, user;
    /* The kernel time includes the idle time. */
    return GetSystemTimes(&idle, &kernel, &user) ? (ticks(kernel) + ticks(user) - ticks(idle)) / 1e7 : -1;
}

static void json_number(const char *name, double v) {
    if (v < 0) printf(",\"%s\":null", name);
    else printf(",\"%s\":%.3f", name, v);
}

static int energy(const wchar_t *interval, const wchar_t *gpu) {
    const int ms = _wtoi(interval);
    if (ms >= 250 && ms <= 60000) g_interval = ms;
    char uuid[64] = "";
    if (gpu) WideCharToMultiByte(CP_UTF8, 0, gpu, -1, uuid, sizeof uuid, NULL, NULL);
    /* Measuring must cost as little as possible: prefer efficiency cores and low clock rates. */
    PROCESS_POWER_THROTTLING_STATE eco = { PROCESS_POWER_THROTTLING_CURRENT_VERSION, PROCESS_POWER_THROTTLING_EXECUTION_SPEED, PROCESS_POWER_THROTTLING_EXECUTION_SPEED };
    BOOL(WINAPI * set)(HANDLE, int, LPVOID, DWORD) = (void *)GetProcAddress(GetModuleHandleW(L"kernel32.dll"), "SetProcessInformation");
    if (set) set(GetCurrentProcess(), ProcessPowerThrottling, &eco, sizeof eco);

    PDH_HQUERY query = NULL;
    PDH_HCOUNTER counter = NULL;
    const int pdh = PdhOpenQueryW(NULL, 0, &query) == ERROR_SUCCESS && PdhAddEnglishCounterW(query, L"\\Energy Meter(*)\\Energy", 0, &counter) == ERROR_SUCCESS;
    nvml_t nvml = {0};
    int failed = 0;
    double card_joules = 0, card_at = 0;
    LARGE_INTEGER freq, now;
    QueryPerformanceFrequency(&freq);
    printf("{\"cardMaySleep\":%s}\n", card_may_sleep() ? "true" : "false");
    HANDLE wake = CreateEventW(NULL, FALSE, FALSE, NULL);
    CreateThread(NULL, 0, energy_commands, wake, 0, NULL);
    while (!g_stop) {
        if (g_read_gpu && !nvml.device && !failed) failed = !nvml_open(&nvml, uuid);
        if (!g_read_gpu) { nvml_close(&nvml); failed = 0; }
        double watts = -1;
        unsigned mw;
        if (nvml.device) {
            if (nvml.power && nvml.power(nvml.device, &mw) == 0) watts = mw / 1e3;
            else { nvml_close(&nvml); failed = 1; }
        }
        const double cpu = pdh ? package_energy(query, counter) : -1;
        QueryPerformanceCounter(&now);
        const double t = (double)now.QuadPart / (double)freq.QuadPart;
        /* The driver averages the power over one second. Its energy counter is not used: on some drivers each query adds to
         * it, so that the result depends on the interval. */
        if (watts >= 0) {
            if (card_at > 0) card_joules += watts * (t - card_at);
            card_at = t;
        } else card_at = 0;
        printf("{\"t\":%.1f", t * 1e3);
        json_number("cpu", cpu);
        json_number("gpu", watts < 0 ? -1 : card_joules);
        json_number("gpuW", watts);
        json_number("battery", battery_watts());
        json_number("busy", busy_seconds());
        json_number("own", own_seconds());
        printf("}\n");
        if (fflush(stdout)) break;
        WaitForSingleObject(wake, (DWORD)g_interval);
    }
    nvml_close(&nvml);
    if (query) PdhCloseQuery(query);
    return 0;
}

static void wav_header(FILE *f, LONG64 frames) {
    unsigned char h[44] = "RIFF\0\0\0\0WAVEfmt \x10\0\0\0\x01\0\x01\0\x80\x3e\0\0\0\x7d\0\0\x02\0\x10\0data";
    LONG64 bytes = frames * 2;
    DWORD data = bytes > 0xffffffffLL - 36 ? 0xffffffff : (DWORD)bytes, riff = data > 0xffffffff - 36 ? 0xffffffff : data + 36;
    memcpy(h + 4, &riff, 4);
    memcpy(h + 40, &data, 4);
    _fseeki64(f, 0, SEEK_SET);
    fwrite(h, 1, 44, f);
}

/*
 * Processes the file block by block, so memory usage does not depend on its length. Gaps between timestamps are
 * filled with silence to keep captions aligned with the video.
 */
static int decode_vorbis(FILE *in, const wchar_t *out) {
    int error = 0;
    stb_vorbis *v = stb_vorbis_open_file(in, TRUE, &error, NULL);
    if (!v) {
        status_line("{\"event\":\"error\",\"stage\":\"codec\",\"code\":\"vorbis %d\"}", error);
        return 6;
    }
    stb_vorbis_info info = stb_vorbis_get_info(v);
    LONG64 total = (LONG64)stb_vorbis_stream_length_in_samples(v) * 1000 / info.sample_rate, written = 0;
    ma_data_converter conv;
    ma_data_converter_config cfg = ma_data_converter_config_init(ma_format_f32, ma_format_s16, (ma_uint32)info.channels, 1, info.sample_rate, SAMPLE_RATE);
    cfg.resampling.algorithm = ma_resample_algorithm_linear;
    cfg.resampling.linear.lpfOrder = 8;
    if (ma_data_converter_init(&cfg, NULL, &conv) != MA_SUCCESS) return 6;
    FILE *f = _wfopen(out, L"wb");
    if (!f) return 7;
    wav_header(f, 0);
    g_stop = 0;
    CreateThread(NULL, 0, stdin_watch, CreateEventW(NULL, TRUE, FALSE, NULL), 0, NULL);
    static float pcm[16384];
    static ma_int16 small[16384];
    ULONGLONG said = 0;
    int code = 0, n;
    while (!g_stop && !code && (n = stb_vorbis_get_samples_float_interleaved(v, info.channels, pcm, 16384)) > 0) {
        const float *src = pcm;
        for (ma_uint64 left = (ma_uint64)n; left && !code;) {
            ma_uint64 a = left, b = 16384;
            if (ma_data_converter_process_pcm_frames(&conv, src, &a, small, &b) != MA_SUCCESS || (!a && !b)) break;
            if (fwrite(small, 2, (size_t)b, f) != b) code = 7;
            written += (LONG64)b;
            src += a * (ma_uint64)info.channels;
            left -= a;
        }
        if (GetTickCount64() - said > 200) {
            said = GetTickCount64();
            status_line("{\"event\":\"progress\",\"ms\":%lld,\"total\":%lld}", (long long)(written / 16), (long long)total);
        }
    }
    wav_header(f, written);
    if (fclose(f)) code = 7;
    if (g_stop) code = 8;
    if (!code) status_line("{\"event\":\"done\",\"ms\":%lld}", (long long)(written / 16));
    return code;
}

/* Missing from the MinGW-w64 headers, but exported by its import library. */
STDAPI MFCreateMFByteStreamOnStream(IStream *stream, IMFByteStream **out);

/* Returns a reader for an Ogg Opus file, or NULL if the file has another format. */
static IMFSourceReader *open_opus(FILE *f) {
    IMFSourceReader *reader = NULL;
    bytes_t mkv = {0};
    IStream *mem = NULL;
    IMFByteStream *bs = NULL;
    IMFAttributes *attr = NULL;
    ULONG done;
    if (!opus_to_matroska(f, &mkv) && mkv.n < 0x7fffffff && SUCCEEDED(CreateStreamOnHGlobal(NULL, TRUE, &mem)) &&
        SUCCEEDED(IStream_Write(mem, mkv.p, (ULONG)mkv.n, &done)) && done == mkv.n &&
        SUCCEEDED(IStream_Seek(mem, (LARGE_INTEGER){0}, STREAM_SEEK_SET, NULL)) && SUCCEEDED(MFCreateMFByteStreamOnStream(mem, &bs))) {
        if (SUCCEEDED(IMFByteStream_QueryInterface(bs, &IID_IMFAttributes, (void **)&attr))) {
            IMFAttributes_SetString(attr, &MF_BYTESTREAM_CONTENT_TYPE, L"video/x-matroska");
            IMFAttributes_Release(attr);
        }
        MFCreateSourceReaderFromByteStream(bs, NULL, &reader);
        IMFByteStream_Release(bs);
    }
    if (mem) IStream_Release(mem);
    free(mkv.p);
    return reader;
}

static int decode(const wchar_t *in, const wchar_t *out) {
    CoInitializeEx(NULL, COINIT_MULTITHREADED);
    if (FAILED(MFStartup(MF_VERSION, MFSTARTUP_LITE))) return 3;
    IMFSourceReader *reader = NULL;
    FILE *ogg = _wfopen(in, L"rb");
    if (ogg) {
        char start[64] = {0};
        size_t n = fread(start, 1, sizeof start, ogg);
        rewind(ogg);
        if (n > 35 && !memcmp(start, "OggS", 4)) {
            if (!memcmp(start + 28, "\x01vorbis", 7)) return decode_vorbis(ogg, out);
            reader = open_opus(ogg);
        }
        fclose(ogg);
    }
    HRESULT hr = reader ? S_OK : MFCreateSourceReaderFromURL(in, NULL, &reader);
    if (FAILED(hr)) {
        status_line("{\"event\":\"error\",\"stage\":\"open\",\"code\":\"0x%08lx\"}", (unsigned long)hr);
        return hr == MF_E_UNSUPPORTED_BYTESTREAM_TYPE ? 6 : 5;
    }
    const DWORD audio = (DWORD)MF_SOURCE_READER_FIRST_AUDIO_STREAM;
    IMFSourceReader_SetStreamSelection(reader, (DWORD)MF_SOURCE_READER_ALL_STREAMS, FALSE);
    hr = IMFSourceReader_SetStreamSelection(reader, audio, TRUE);
    IMFMediaType *want = NULL, *got = NULL;
    MFCreateMediaType(&want);
    IMFMediaType_SetGUID(want, &MF_MT_MAJOR_TYPE, &MFMediaType_Audio);
    IMFMediaType_SetGUID(want, &MF_MT_SUBTYPE, &MFAudioFormat_Float);
    if (SUCCEEDED(hr)) hr = IMFSourceReader_SetCurrentMediaType(reader, audio, NULL, want);
    if (SUCCEEDED(hr)) hr = IMFSourceReader_GetCurrentMediaType(reader, audio, &got);
    UINT32 rate = 0, channels = 0;
    if (SUCCEEDED(hr)) {
        IMFMediaType_GetUINT32(got, &MF_MT_AUDIO_SAMPLES_PER_SECOND, &rate);
        IMFMediaType_GetUINT32(got, &MF_MT_AUDIO_NUM_CHANNELS, &channels);
    }
    if (FAILED(hr) || !rate || !channels) {
        status_line("{\"event\":\"error\",\"stage\":\"codec\",\"code\":\"0x%08lx\"}", (unsigned long)hr);
        return 6;
    }
    LONG64 total = 0;
    PROPVARIANT v;
    PropVariantInit(&v);
    if (SUCCEEDED(IMFSourceReader_GetPresentationAttribute(reader, (DWORD)MF_SOURCE_READER_MEDIASOURCE, &MF_PD_DURATION, &v)))
        total = (LONG64)v.uhVal.QuadPart / 10000;

    ma_data_converter conv;
    ma_data_converter_config cfg = ma_data_converter_config_init(ma_format_f32, ma_format_s16, channels, 1, rate, SAMPLE_RATE);
    cfg.resampling.algorithm = ma_resample_algorithm_linear;
    cfg.resampling.linear.lpfOrder = 8;
    if (ma_data_converter_init(&cfg, NULL, &conv) != MA_SUCCESS) return 6;
    FILE *f = _wfopen(out, L"wb");
    if (!f) return 7;
    wav_header(f, 0);
    g_stop = 0;
    CreateThread(NULL, 0, stdin_watch, CreateEventW(NULL, TRUE, FALSE, NULL), 0, NULL);

    static ma_int16 pcm[16384];
    LONG64 written = 0;
    ULONGLONG said = 0;
    int code = 0;
    while (!g_stop) {
        DWORD flags = 0;
        LONGLONG ts = 0;
        IMFSample *sample = NULL;
        hr = IMFSourceReader_ReadSample(reader, audio, 0, NULL, &flags, &ts, &sample);
        /* A damaged file still yields all audio up to the damaged position. */
        if (FAILED(hr) || (flags & MF_SOURCE_READERF_ERROR)) {
            status_line("{\"event\":\"damaged\",\"ms\":%lld}", (long long)(written / 16));
            break;
        }
        if (flags & MF_SOURCE_READERF_ENDOFSTREAM) break;
        if (!sample) continue;
        LONG64 gap = ts / 10000 * 16 - written;
        /* A timestamp beyond the end of the file is invalid and would otherwise be written as hours of silence. */
        if (total && ts / 10000 > total + 10000) gap = 0;
        if (gap > SAMPLE_RATE / 10) {
            memset(pcm, 0, sizeof pcm);
            while (gap > 0 && !g_stop) {
                size_t n = gap > 16384 ? 16384 : (size_t)gap;
                if (fwrite(pcm, 2, n, f) != n) { code = 7; break; }
                written += (LONG64)n;
                gap -= (LONG64)n;
            }
        }
        IMFMediaBuffer *buf = NULL;
        BYTE *data;
        DWORD len;
        if (!code && SUCCEEDED(IMFSample_ConvertToContiguousBuffer(sample, &buf)) && SUCCEEDED(IMFMediaBuffer_Lock(buf, &data, NULL, &len))) {
            ma_uint64 left = len / (4 * channels);
            const float *src = (const float *)data;
            while (left) {
                ma_uint64 a = left, b = 16384;
                if (ma_data_converter_process_pcm_frames(&conv, src, &a, pcm, &b) != MA_SUCCESS || (!a && !b)) break;
                if (fwrite(pcm, 2, (size_t)b, f) != b) { code = 7; break; }
                written += (LONG64)b;
                src += a * channels;
                left -= a;
            }
            IMFMediaBuffer_Unlock(buf);
        }
        if (buf) IMFMediaBuffer_Release(buf);
        IMFSample_Release(sample);
        if (code) break;
        if (GetTickCount64() - said > 200) {
            said = GetTickCount64();
            status_line("{\"event\":\"progress\",\"ms\":%lld,\"total\":%lld}", (long long)(written / 16), (long long)total);
        }
    }
    wav_header(f, written);
    if (fclose(f)) code = 7;
    if (g_stop) code = 8;
    if (!code) status_line("{\"event\":\"done\",\"ms\":%lld}", (long long)(written / 16));
    IMFSourceReader_Release(reader);
    return code;
}

#include "system.h"

int main(void) {
    int argc;
    wchar_t **argv = CommandLineToArgvW(GetCommandLineW(), &argc);
    if (argc >= 2 && wcscmp(argv[1], L"list") == 0) return list_devices();
    if (argc >= 2 && wcscmp(argv[1], L"gpus") == 0) return list_gpus();
    if (argc >= 2 && wcscmp(argv[1], L"cuda") == 0) return list_cuda();
    if (argc >= 2 && wcscmp(argv[1], L"system") == 0) return describe_system();
    if (argc >= 3 && wcscmp(argv[1], L"modules") == 0) return list_modules(argc - 2, argv + 2);
    if (argc >= 3 && wcscmp(argv[1], L"bandwidth") == 0) return measure_bandwidth(_wtoi(argv[2]));
    if (argc >= 3 && wcscmp(argv[1], L"capture") == 0) return capture(argv[2], argc >= 4 ? argv[3] : NULL);
    if (argc >= 4 && wcscmp(argv[1], L"decode") == 0) return decode(argv[2], argv[3]);
    if (argc >= 3 && wcscmp(argv[1], L"energy") == 0) return energy(argv[2], argc >= 4 ? argv[3] : NULL);
    if (argc >= 3 && wcscmp(argv[1], L"supervise") == 0) return supervise(argc - 2, argv + 2);
    fprintf(stderr, "usage: lecturiend-helper list | gpus | system | modules <pid...> | bandwidth <threads> | capture <mic|loopback> [id] | decode <in> <out.wav> | energy <ms> [gpu] | supervise <exe> [args]\n");
    return 2;
}
