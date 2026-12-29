/*
 * CUDA cards for lecturiend-helper. Only nvcuda.dll is used, which belongs to the graphics driver. The result therefore shows
 * whether the CUDA component could run before any part of it is present.
 */
typedef struct { unsigned char bytes[16]; } cuda_uuid;

/* Attribute numbers of the driver interface, which never change. */
enum { CUDA_INTEGRATED = 18, CUDA_BUS = 33, CUDA_SLOT = 34, CUDA_CC_MAJOR = 75, CUDA_CC_MINOR = 76 };

static int list_cuda(void) {
    HMODULE lib = LoadLibraryExW(L"nvcuda.dll", NULL, LOAD_LIBRARY_SEARCH_SYSTEM32);
    if (!lib) {
        printf("{\"driver\":null,\"devices\":[]}\n");
        return 0;
    }
#define CUDA_FN(name, symbol, ...) int(WINAPI *name)(__VA_ARGS__) = (int(WINAPI *)(__VA_ARGS__))(void *)GetProcAddress(lib, symbol)
    CUDA_FN(init, "cuInit", unsigned);
    CUDA_FN(version, "cuDriverGetVersion", int *);
    CUDA_FN(count, "cuDeviceGetCount", int *);
    CUDA_FN(get, "cuDeviceGet", int *, int);
    CUDA_FN(name_of, "cuDeviceGetName", char *, int, int);
    CUDA_FN(uuid_of, "cuDeviceGetUuid_v2", cuda_uuid *, int);
    CUDA_FN(attribute, "cuDeviceGetAttribute", int *, int, int);
    CUDA_FN(memory_of, "cuDeviceTotalMem_v2", size_t *, int);
#undef CUDA_FN
    int driver = 0, n = 0, first = 1;
    if (!version || version(&driver)) driver = 0;
    printf("{\"driver\":%d,\"devices\":[", driver);
    if (init && count && get && name_of && uuid_of && attribute && memory_of && !init(0) && !count(&n)) {
        for (int i = 0; i < n; i++) {
            int dev, bus = 0, slot = 0, major = 0, minor = 0, integrated = 0;
            char name[256] = "";
            cuda_uuid id;
            size_t memory = 0;
            if (get(&dev, i) || name_of(name, sizeof name, dev) || uuid_of(&id, dev) || memory_of(&memory, dev) || attribute(&major, CUDA_CC_MAJOR, dev)) continue;
            attribute(&minor, CUDA_CC_MINOR, dev);
            attribute(&bus, CUDA_BUS, dev);
            attribute(&slot, CUDA_SLOT, dev);
            attribute(&integrated, CUDA_INTEGRATED, dev);
            printf("%s{\"name\":", first ? "" : ",");
            print_json_string(name);
            printf(",\"uuid\":\"");
            for (int b = 0; b < 16; b++) printf(b == 4 || b == 6 || b == 8 || b == 10 ? "-%02x" : "%02x", id.bytes[b]);
            printf("\",\"pci\":\"%02x:%02x.0\",\"capability\":\"%d.%d\",\"memory\":%llu,\"integrated\":%s}", bus, slot, major, minor, (unsigned long long)memory, integrated ? "true" : "false");
            first = 0;
        }
    }
    printf("]}\n");
    return 0;
}
