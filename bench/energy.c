/*
 * energy: prints the running energy counters of this computer as JSON, in joules.
 * Take one reading before and one after the work and subtract.
 *
 *   cpu   processor package (RAPL), includes integrated graphics
 *   cores, igpu, dram   parts of it as far as the processor reports them
 *   gpu   NVIDIA card (NVML), null without one
 *
 * These are readings for the whole computer, not for one program: measure an idle
 * stretch as well. The screen, drives and voltage converters are not included.
 *
 *   gcc -O2 -o out/bench/energy.exe bench/energy.c -lpdh
 */
#define UNICODE
#include <windows.h>
#include <pdh.h>
#include <pdhmsg.h>
#include <stdio.h>

static double rapl(const wchar_t *part) {
    wchar_t path[128];
    swprintf(path, 128, L"\\Energy Meter(RAPL_Package0_%ls)\\Energy", part);
    PDH_HQUERY q;
    PDH_HCOUNTER c;
    PDH_RAW_COUNTER raw;
    double joules = -1;
    if (PdhOpenQueryW(NULL, 0, &q) != ERROR_SUCCESS) return -1;
    if (PdhAddEnglishCounterW(q, path, 0, &c) == ERROR_SUCCESS && PdhCollectQueryData(q) == ERROR_SUCCESS &&
        PdhGetRawCounterValue(c, NULL, &raw) == ERROR_SUCCESS)
        joules = (double)raw.FirstValue * 3.6e-9; /* picowatt-hours */
    PdhCloseQuery(q);
    return joules;
}

static double nvidia(void) {
    HMODULE m = LoadLibraryW(L"nvml.dll");
    if (!m) return -1;
    int (*init)(void) = (void *)GetProcAddress(m, "nvmlInit_v2");
    int (*get)(unsigned, void **) = (void *)GetProcAddress(m, "nvmlDeviceGetHandleByIndex_v2");
    int (*energy)(void *, unsigned long long *) = (void *)GetProcAddress(m, "nvmlDeviceGetTotalEnergyConsumption");
    void *dev;
    unsigned long long mj;
    if (!init || !get || !energy || init() || get(0, &dev) || energy(dev, &mj)) return -1;
    return mj / 1e3;
}

int main(void) {
    LARGE_INTEGER t, f;
    QueryPerformanceCounter(&t);
    QueryPerformanceFrequency(&f);
    printf("{\"t\":%.3f,\"cpu\":%.3f,\"cores\":%.3f,\"igpu\":%.3f,\"dram\":%.3f,", (double)t.QuadPart / f.QuadPart, rapl(L"PKG"),
           rapl(L"PP0"), rapl(L"PP1"), rapl(L"DRAM"));
    double g = nvidia();
    if (g < 0) printf("\"gpu\":null}\n");
    else printf("\"gpu\":%.3f}\n", g);
    return 0;
}
