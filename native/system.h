/*
 * Description of the computer for lecturiend-helper: processor, memory, power supply and graphics drivers. Values that Windows
 * does not provide are omitted. Serial numbers and other identifiers, which the same tables contain, are never read.
 */
#include <process.h>
#include <psapi.h>

#ifdef _MSC_VER
#include <intrin.h>
static unsigned __get_cpuid_max(unsigned from, void *unused) { int r[4]; (void)unused; __cpuid(r, (int)from); return (unsigned)r[0]; }
#undef __cpuid
#define __cpuid_count(leaf, sub, a, b, c, d) do { int r_[4]; __cpuidex(r_, (int)(leaf), (int)(sub)); (a) = r_[0], (b) = r_[1], (c) = r_[2], (d) = r_[3]; } while (0)
#define __cpuid(leaf, a, b, c, d) __cpuid_count(leaf, 0, a, b, c, d)
#define __builtin_popcountll(m) ((int)__popcnt64(m))
static unsigned long long enabled_state(void) { return _xgetbv(0); }
#else
#include <cpuid.h>
static unsigned long long enabled_state(void) {
    unsigned a, d;
    __asm__ volatile("xgetbv" : "=a"(a), "=d"(d) : "c"(0));
    return (unsigned long long)d << 32 | a;
}
#endif

#define FIRMWARE_TABLES 0x52534D42 /* RSMB */

/* Instruction sets that both the processor and the operating system support. */
static void print_instruction_sets(void) {
    unsigned a = 0, b = 0, c = 0, d = 0, b7 = 0, c7 = 0, d7 = 0, a71 = 0, x;
    __cpuid(1, a, b, c, d);
    if (__get_cpuid_max(0, NULL) >= 7) {
        unsigned sub;
        __cpuid_count(7, 0, sub, b7, c7, d7);
        if (sub >= 1) __cpuid_count(7, 1, a71, x, x, x);
    }
    const unsigned long long state = c >> 27 & 1 ? enabled_state() : 0;
    const int ymm = (state & 0x6) == 0x6, zmm = ymm && (state & 0xe0) == 0xe0, tiles = (state & 0x60000) == 0x60000;
    const struct { const char *name; int on; } sets[] = {
        { "SSE4.2", c >> 20 & 1 }, { "AVX", ymm && c >> 28 & 1 }, { "F16C", ymm && c >> 29 & 1 }, { "FMA", ymm && c >> 12 & 1 },
        { "BMI2", b7 >> 8 & 1 }, { "AVX2", ymm && b7 >> 5 & 1 }, { "AVX-VNNI", ymm && a71 >> 4 & 1 }, { "AVX-512", zmm && b7 >> 16 & 1 },
        { "AVX-512 VNNI", zmm && c7 >> 11 & 1 }, { "AMX", tiles && d7 >> 24 & 1 && d7 >> 25 & 1 },
    };
    int first = 1;
    printf("\"instructions\":[");
    for (size_t i = 0; i < sizeof sets / sizeof *sets; i++) if (sets[i].on) printf("%s\"%s\"", first ? "" : ",", sets[i].name), first = 0;
    printf("]");
}

static void print_processor(void) {
    unsigned a = 0, b = 0, c = 0, d = 0;
    char vendor[13] = { 0 }, brand[49] = { 0 };
    __cpuid(0, a, b, c, d);
    memcpy(vendor, &b, 4), memcpy(vendor + 4, &d, 4), memcpy(vendor + 8, &c, 4);
    if (__get_cpuid_max(0x80000000, NULL) >= 0x80000004)
        for (unsigned i = 0; i < 3; i++) __cpuid(0x80000002 + i, ((unsigned *)brand)[i * 4], ((unsigned *)brand)[i * 4 + 1], ((unsigned *)brand)[i * 4 + 2], ((unsigned *)brand)[i * 4 + 3]);
    __cpuid(1, a, b, c, d);
    const unsigned family = a >> 8 & 15, model = a >> 4 & 15;
    char *name = brand;
    while (*name == ' ') name++;
    for (size_t n = strlen(name); n && name[n - 1] == ' ';) name[--n] = 0;
    printf("\"vendor\":"), print_json_string(vendor);
    printf(",\"brand\":"), print_json_string(name);
    printf(",\"family\":%u,\"model\":%u,\"stepping\":%u,", family == 15 ? family + (a >> 20 & 255) : family,
           family == 6 || family == 15 ? model | (a >> 12 & 0xf0) : model, a & 15);
    print_instruction_sets();
}

#define EACH_RELATION(i, buf, len) \
    for (PSYSTEM_LOGICAL_PROCESSOR_INFORMATION_EX i = (void *)(buf); (BYTE *)i < (buf) + (len); i = (void *)((BYTE *)i + i->Size))

static int count_bits(KAFFINITY m) { return __builtin_popcountll(m); }

/* Physical cores with their logical processors, efficiency class and the groups that share a cache or memory controller. */
static void print_topology(void) {
    DWORD len = 0;
    DWORD_PTR own = 0, all = 0;
    GetLogicalProcessorInformationEx(RelationAll, NULL, &len);
    BYTE *buf = malloc(len);
    if (!buf || !GetLogicalProcessorInformationEx(RelationAll, (void *)buf, &len)) { free(buf); return; }
    PROCESSOR_NUMBER here;
    GetCurrentProcessorNumberEx(&here);
    /* Zero if the process has threads in several processor groups; all processors are usable in that case. */
    GetProcessAffinityMask(GetCurrentProcess(), &own, &all);
    int first = 1, packages = 0, nodes = 0;
    printf(",\"cores\":[");
    EACH_RELATION(i, buf, len) {
        if (i->Relationship == RelationProcessorPackage) packages++;
        if (i->Relationship == RelationNumaNode) nodes++;
        if (i->Relationship != RelationProcessorCore) continue;
        const GROUP_AFFINITY g = i->Processor.GroupMask[0];
        int l2 = 0, l3 = 0, at = 0;
        EACH_RELATION(k, buf, len) {
            if (k->Relationship != RelationCache) continue;
            at++;
            if (k->Cache.GroupMask.Group != g.Group || !(k->Cache.GroupMask.Mask & g.Mask)) continue;
            if (k->Cache.Level == 2) l2 = at;
            if (k->Cache.Level == 3) l3 = at;
        }
        const int usable = !own || g.Group != here.Group ? count_bits(g.Mask) : count_bits(g.Mask & own);
        printf("%s{\"kind\":%d,\"threads\":%d,\"usable\":%d,\"l2\":%d,\"l3\":%d}", first ? "" : ",", i->Processor.EfficiencyClass, count_bits(g.Mask), usable, l2, l3);
        first = 0;
    }
    printf("],\"packages\":%d,\"numaNodes\":%d,\"caches\":[", packages, nodes);
    first = 1;
    EACH_RELATION(i, buf, len) {
        if (i->Relationship != RelationCache || i->Cache.Type == CacheInstruction) continue;
        printf("%s{\"level\":%d,\"kib\":%lu,\"threads\":%d}", first ? "" : ",", i->Cache.Level, (unsigned long)(i->Cache.CacheSize / 1024), count_bits(i->Cache.GroupMask.Mask));
        first = 0;
    }
    printf("]");
    free(buf);
}

/* Memory type and speed as well as the form of the case, from the tables of the firmware. */
static int print_firmware(void) {
    const DWORD size = GetSystemFirmwareTable(FIRMWARE_TABLES, 0, NULL, 0);
    BYTE *raw = size > 8 ? malloc(size) : NULL;
    int portable = -1, modules = 0;
    unsigned speed = 0, type = 0;
    if (raw && GetSystemFirmwareTable(FIRMWARE_TABLES, 0, raw, size) == size) {
        const BYTE *p = raw + 8, *end = raw + size;
        while (p + 4 <= end && p[1] >= 4 && p + p[1] <= end) {
            const unsigned n = p[1];
            if (p[0] == 3 && n > 5) {
                const unsigned form = p[5] & 0x7f;
                if (form > 2) portable = (form >= 8 && form <= 11) || form == 14 || (form >= 30 && form <= 32);
            }
            if (p[0] == 17 && n > 0x16 && (p[0x0c] | p[0x0d] << 8)) {
                const unsigned rated = p[0x15] | p[0x16] << 8, actual = n > 0x21 ? p[0x20] | p[0x21] << 8 : 0;
                modules++;
                type = p[0x12];
                speed = actual && actual != 0xffff ? actual : rated != 0xffff ? rated : 0;
            }
            /* The strings of an entry follow it and end with two zero bytes. */
            for (p += n; p + 1 < end && (p[0] || p[1]); p++) {}
            p += 2;
        }
    }
    free(raw);
    const char *name = type == 0x18 ? "DDR3" : type == 0x1a ? "DDR4" : type == 0x1e ? "LPDDR4" : type == 0x22 ? "DDR5" : type == 0x23 ? "LPDDR5" : NULL;
    if (name) printf(",\"type\":\"%s\"", name);
    if (speed) printf(",\"mts\":%u", speed);
    if (modules) printf(",\"modules\":%d", modules);
    return portable;
}

static volatile LONG g_power_mode = -1;
static void WINAPI on_power_mode(int mode, void *context) { (void)context; InterlockedExchange(&g_power_mode, mode); }

static void print_power(int portable) {
    SYSTEM_POWER_STATUS s;
    const int known = GetSystemPowerStatus(&s);
    const int battery = known && s.BatteryFlag != 255 ? !(s.BatteryFlag & 128) : -1;
    if (portable < 0) portable = battery;
    printf(",\"power\":{\"source\":\"%s\"", !known || s.ACLineStatus > 1 ? "unknown" : s.ACLineStatus ? "mains" : "battery");
    /* Available since Windows 10 1809. The present mode is reported at once. */
    typedef HRESULT (WINAPI *subscribe_t)(ULONG, void *, void *, void **);
    typedef HRESULT (WINAPI *release_t)(void *);
    HMODULE lib = GetModuleHandleW(L"powrprof.dll");
    const subscribe_t subscribe = (subscribe_t)(void *)GetProcAddress(lib, "PowerRegisterForEffectivePowerModeNotifications");
    const release_t release = (release_t)(void *)GetProcAddress(lib, "PowerUnregisterFromEffectivePowerModeNotifications");
    void *handle = NULL;
    if (subscribe && release && SUCCEEDED(subscribe(2, (void *)on_power_mode, NULL, &handle))) {
        for (int i = 0; i < 50 && g_power_mode < 0; i++) Sleep(2);
        release(handle);
    }
    static const char *const names[] = { "battery-saver", "efficiency", "balanced", "performance", "best-performance", "game", "mixed-reality" };
    if (g_power_mode >= 0 && g_power_mode < 7) printf(",\"mode\":\"%s\"", names[g_power_mode]);
    printf("}");
    if (portable >= 0) printf(",\"portable\":%s", portable ? "true" : "false");
}

static void print_drivers(void) {
    IDXGIFactory1 *factory;
    IDXGIAdapter1 *adapter;
    int first = 1;
    printf(",\"graphics\":[");
    if (SUCCEEDED(CreateDXGIFactory1(&IID_IDXGIFactory1, (void **)&factory))) {
        for (UINT i = 0; IDXGIFactory1_EnumAdapters1(factory, i, &adapter) == S_OK; i++) {
            DXGI_ADAPTER_DESC1 d;
            LARGE_INTEGER v;
            if (SUCCEEDED(IDXGIAdapter1_GetDesc1(adapter, &d)) && !(d.Flags & DXGI_ADAPTER_FLAG_SOFTWARE)) {
                char name[512];
                WideCharToMultiByte(CP_UTF8, 0, d.Description, -1, name, sizeof name, NULL, NULL);
                printf("%s{\"name\":", first ? "" : ","), print_json_string(name);
                if (SUCCEEDED(IDXGIAdapter1_CheckInterfaceSupport(adapter, &IID_IDXGIDevice, &v)))
                    printf(",\"driver\":\"%d.%d.%d.%d\"", HIWORD(v.HighPart), LOWORD(v.HighPart), HIWORD(v.LowPart), LOWORD(v.LowPart));
                printf("}");
                first = 0;
            }
            IDXGIAdapter1_Release(adapter);
        }
        IDXGIFactory1_Release(factory);
    }
    printf("]");
}

static int describe_system(void) {
    printf("{");
    print_processor();
    print_topology();
    MEMORYSTATUSEX m = { .dwLength = sizeof m };
    GlobalMemoryStatusEx(&m);
    printf(",\"memory\":{\"total\":%llu,\"free\":%llu", m.ullTotalPhys, m.ullAvailPhys);
    const int portable = print_firmware();
    printf("}");
    print_power(portable);
    print_drivers();
    printf("}\n");
    return 0;
}

/* ---- loaded libraries -------------------------------------------------------------------------------------------- */

/*
 * Names of the computing libraries that a process has actually loaded. ggml examines several variants of its processor
 * library at the start and keeps only the one it uses.
 */
static int list_modules(int argc, wchar_t **argv) {
    printf("[");
    for (int i = 0; i < argc; i++) {
        HMODULE m[512];
        DWORD needed = 0;
        int first = 1;
        HANDLE p = OpenProcess(PROCESS_QUERY_INFORMATION | PROCESS_VM_READ, FALSE, (DWORD)_wtoi(argv[i]));
        printf("%s[", i ? "," : "");
        if (p && K32EnumProcessModules(p, m, sizeof m, &needed)) {
            for (DWORD k = 0; k < needed / sizeof *m && k < 512; k++) {
                wchar_t name[MAX_PATH];
                char utf8[MAX_PATH * 3];
                if (!K32GetModuleBaseNameW(p, m[k], name, MAX_PATH) || _wcsnicmp(name, L"ggml", 4)) continue;
                WideCharToMultiByte(CP_UTF8, 0, name, -1, utf8, sizeof utf8, NULL, NULL);
                printf("%s", first ? "" : ","), print_json_string(utf8);
                first = 0;
            }
        }
        if (p) CloseHandle(p);
        printf("]");
    }
    printf("]\n");
    return 0;
}

/* ---- memory bandwidth ------------------------------------------------------------------------------------------- */

#define READERS_MAX 16
#define MEASURE_MS 40

typedef struct {
    const unsigned long long *data;
    size_t words;
    unsigned long long sum, bytes;
} reader_t;
static HANDLE g_go;
static volatile LONG g_done;

static unsigned __stdcall read_memory(void *arg) {
    reader_t *r = arg;
    unsigned long long s = 0;
    WaitForSingleObject(g_go, INFINITE);
    while (!g_done) {
        /* Blocks are short, so that all threads stop almost at the same time. */
        for (size_t at = 0; at + 65536 <= r->words && !g_done; at += 65536) {
            for (size_t i = at; i < at + 65536; i += 8) s += r->data[i];
            r->bytes += 65536 * 8;
        }
    }
    r->sum = s;
    return 0;
}

static double read_rate(const unsigned long long *data, size_t words, int threads) {
    HANDLE t[READERS_MAX];
    reader_t r[READERS_MAX] = { 0 };
    LARGE_INTEGER f, a, b;
    ResetEvent(g_go);
    g_done = 0;
    for (int i = 0; i < threads; i++) {
        r[i] = (reader_t){ data + words / threads * i, words / threads, 0, 0 };
        t[i] = (HANDLE)_beginthreadex(NULL, 0, read_memory, &r[i], 0, NULL);
        if (!t[i]) threads = i;
    }
    QueryPerformanceFrequency(&f);
    QueryPerformanceCounter(&a);
    SetEvent(g_go);
    Sleep(MEASURE_MS);
    InterlockedExchange(&g_done, 1);
    QueryPerformanceCounter(&b);
    double bytes = 0;
    if (threads) WaitForMultipleObjects(threads, t, TRUE, INFINITE);
    for (int i = 0; i < threads; i++) CloseHandle(t[i]), bytes += (double)r[i].bytes;
    return bytes / 1e9 / ((double)(b.QuadPart - a.QuadPart) / f.QuadPart);
}

/*
 * Memory bandwidth in GB/s by number of threads. Writing a translation is limited by it, so additional threads beyond the
 * saturation point only consume energy. Takes about half a second. Every value is the best of three, because other
 * programs can only reduce it.
 */
static int measure_bandwidth(int limit) {
    MEMORYSTATUSEX m = { .dwLength = sizeof m };
    GlobalMemoryStatusEx(&m);
    /* Must exceed the largest caches. */
    const size_t size = (size_t)256 << 20;
    if (m.ullAvailPhys < size * 4) return 7;
    unsigned long long *data = VirtualAlloc(NULL, size, MEM_COMMIT | MEM_RESERVE, PAGE_READWRITE);
    if (!data) return 7;
    for (size_t i = 0; i < size / 8; i += 512) data[i] = i;
    g_go = CreateEventW(NULL, TRUE, FALSE, NULL);
    double best[READERS_MAX + 1] = { 0 };
    static const int counts[] = { 1, 2, 3, 4, 5, 6, 8 };
    for (int round = 0; round < 3; round++)
        for (size_t i = 0; i < sizeof counts / sizeof *counts; i++) {
            const int n = counts[i];
            if (n > limit) break;
            const double v = read_rate(data, size / 8, n);
            if (v > best[n]) best[n] = v;
        }
    printf("{");
    for (int n = 1, first = 1; n <= READERS_MAX; n++) if (best[n] > 0) printf("%s\"%d\":%.1f", first ? "" : ",", n, best[n]), first = 0;
    printf("}\n");
    VirtualFree(data, 0, MEM_RELEASE);
    return 0;
}
