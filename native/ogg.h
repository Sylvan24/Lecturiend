/*
 * Ogg support. Windows provides an Opus decoder but no Ogg demuxer, and no Vorbis decoder. Opus packets are therefore
 * remuxed without re-encoding into an in-memory Matroska file that Media Foundation can read. Vorbis is decoded with
 * stb_vorbis.
 */
typedef struct {
    unsigned char *p;
    size_t n, cap;
    int failed;
} bytes_t;

static void put(bytes_t *b, const void *data, size_t n) {
    if (b->failed) return;
    if (b->n + n > b->cap) {
        size_t cap = (b->n + n) * 2 + 4096;
        unsigned char *p = realloc(b->p, cap);
        if (!p) { b->failed = 1; return; }
        b->p = p;
        b->cap = cap;
    }
    memcpy(b->p + b->n, data, n);
    b->n += n;
}

static void put_be(bytes_t *b, unsigned long long v, int size) {
    unsigned char d[8];
    for (int i = 0; i < size; i++) d[i] = (unsigned char)(v >> (8 * (size - 1 - i)));
    put(b, d, (size_t)size);
}

/* Writes a Matroska element: ID, 8-byte length, content. */
static void element(bytes_t *b, unsigned id, const void *data, size_t n) {
    put_be(b, id, id > 0xffffff ? 4 : id > 0xffff ? 3 : id > 0xff ? 2 : 1);
    put_be(b, 0x0100000000000000ULL | n, 8);
    put(b, data, n);
}

static void number(bytes_t *b, unsigned id, unsigned long long v) {
    unsigned char d[8];
    for (int i = 0; i < 8; i++) d[i] = (unsigned char)(v >> (8 * (7 - i)));
    element(b, id, d, 8);
}

static void real(bytes_t *b, unsigned id, double v) {
    unsigned long long u;
    memcpy(&u, &v, 8);
    number(b, id, u);
}

/* Number of 48 kHz samples in an Opus packet (RFC 6716, section 3.1). */
static int opus_samples(const unsigned char *p, size_t n) {
    if (!n) return 0;
    int c = p[0] >> 3, frame;
    if (c < 12) frame = (int[]){480, 960, 1920, 2880}[c & 3];
    else if (c < 16) frame = (int[]){480, 960}[c & 1];
    else frame = (int[]){120, 240, 480, 960}[c & 3];
    int count = (p[0] & 3) == 0 ? 1 : (p[0] & 3) < 3 ? 2 : n > 1 ? p[1] & 63 : 0;
    return frame * count <= 5760 ? frame * count : 0;
}

/* Reads one page of the file; returns 0 at the end. Damaged regions are skipped. */
typedef struct {
    unsigned char head[27], lace[255], data[255 * 255];
    size_t n;
} ogg_page;

static unsigned ogg_crc(unsigned crc, const unsigned char *p, size_t n) {
    static unsigned table[256];
    if (!table[1])
        for (unsigned i = 0; i < 256; i++) {
            unsigned c = i << 24;
            for (int k = 0; k < 8; k++) c = c << 1 ^ (c & 0x80000000u ? 0x04c11db7u : 0);
            table[i] = c;
        }
    while (n--) crc = crc << 8 ^ table[(crc >> 24 ^ *p++) & 255];
    return crc;
}

static int read_page(FILE *f, ogg_page *g) {
    size_t have;
again:
    have = 0;
    for (;;) {
        have += fread(g->head + have, 1, 27 - have, f);
        if (have < 27) return 0;
        if (!memcmp(g->head, "OggS", 4) && g->head[4] == 0) break;
        const unsigned char *o = memchr(g->head + 1, 'O', 26);
        have = o ? (size_t)(g->head + 27 - o) : 0;
        if (o) memmove(g->head, o, have);
    }
    LONG64 after = _ftelli64(f);
    size_t segments = g->head[26], got = fread(g->lace, 1, segments, f);
    g->n = 0;
    for (size_t i = 0; i < got; i++) g->n += g->lace[i];
    got = got == segments && fread(g->data, 1, g->n, f) == g->n;
    unsigned said;
    memcpy(&said, g->head + 22, 4);
    memset(g->head + 22, 0, 4);
    if (!got || said != ogg_crc(ogg_crc(ogg_crc(0, g->head, 27), g->lace, segments), g->data, g->n)) {
        /* Damaged page: the next one may begin inside the range attributed to this one. */
        _fseeki64(f, after, SEEK_SET);
        goto again;
    }
    return 1;
}

/* Remuxes an Ogg Opus file. Returns 0 on success. */
static int opus_to_matroska(FILE *f, bytes_t *out) {
    static ogg_page g;
    bytes_t packet = {0}, body = {0}, cluster = {0}, head = {0};
    unsigned serial = 0, next = 0;
    int headers = 0, following = 0, partial = 0; /* partial: the beginning of the current packet was lost */
    LONG64 at = 0, origin = -1, cluster_at = 0; /* in 48 kHz samples */
    while (read_page(f, &g)) {
        unsigned id, page;
        LONG64 granule;
        memcpy(&granule, g.head + 6, 8);
        memcpy(&id, g.head + 14, 4);
        memcpy(&page, g.head + 18, 4);
        if (g.head[5] & 2) { /* start of a logical stream; chained streams occur in radio recordings */
            if (g.n < 19 || memcmp(g.data, "OpusHead", 8)) continue;
            if (following && headers < 2) continue;
            if (!following) put(&head, g.data, g.n);
            following = 1;
            serial = id;
            headers = 0;
            origin = -1;
            next = page;
        }
        if (!following || id != serial) continue;
        if (page != next || !(g.head[5] & 1)) packet.n = 0;
        partial = (g.head[5] & 1) && !packet.n;
        next = page + 1;
        size_t p = 0;
        LONG64 began = at;
        for (int i = 0; i < g.head[26]; i++) {
            put(&packet, g.data + p, g.lace[i]);
            p += g.lace[i];
            if (g.lace[i] == 255) continue;
            if (partial) partial = 0;
            else if (headers < 2) headers++;
            else if (packet.n) {
                if (cluster.n && at - cluster_at > 48000 * 4) {
                    bytes_t c = {0};
                    number(&c, 0xE7, (unsigned long long)(cluster_at / 48));
                    put(&c, cluster.p, cluster.n);
                    element(&body, 0x1F43B675, c.p, c.n);
                    body.failed |= c.failed;
                    free(c.p);
                    cluster.n = 0;
                }
                if (!cluster.n) cluster_at = at;
                int ms = (int)((at - cluster_at) / 48);
                unsigned char h[4] = {0x81, (unsigned char)(ms >> 8), (unsigned char)ms, 0x80};
                put_be(&cluster, 0xA3, 1);
                put_be(&cluster, 0x0100000000000000ULL | (packet.n + 4), 8);
                put(&cluster, h, 4);
                put(&cluster, packet.p, packet.n);
                at += opus_samples(packet.p, packet.n);
            }
            packet.n = 0;
        }
        /* The granule position is authoritative. After lost pages it is ahead of the sum of the packet durations. */
        if (granule > 0 && at > began) {
            if (origin < 0) origin = granule - at;
            else if (granule - origin > at + 4800) at = granule - origin;
        }
        if (body.failed || cluster.failed || packet.failed) break;
    }
    int code = !following || !(body.n + cluster.n);
    if (cluster.n) {
        bytes_t c = {0};
        number(&c, 0xE7, (unsigned long long)(cluster_at / 48));
        put(&c, cluster.p, cluster.n);
        element(&body, 0x1F43B675, c.p, c.n);
        body.failed |= c.failed;
        free(c.p);
    }
    if (!code) {
        bytes_t e = {0}, info = {0}, audio = {0}, entry = {0}, tracks = {0}, segment = {0};
        number(&e, 0x4286, 1); /* EBML version, maximum ID length and maximum size length */
        number(&e, 0x42F7, 1);
        number(&e, 0x42F2, 4);
        number(&e, 0x42F3, 8);
        element(&e, 0x4282, "matroska", 8);
        number(&e, 0x4287, 4);
        number(&e, 0x4285, 2);
        number(&info, 0x2AD7B1, 1000000);
        real(&info, 0x4489, (double)at / 48);
        element(&info, 0x4D80, "Lecturiend", 10);
        element(&info, 0x5741, "Lecturiend", 10);
        real(&audio, 0xB5, 48000);
        number(&audio, 0x9F, head.p[9]);
        number(&entry, 0xD7, 1);
        number(&entry, 0x73C5, 1);
        number(&entry, 0x83, 2);
        element(&entry, 0x86, "A_OPUS", 6);
        element(&entry, 0x63A2, head.p, head.n);
        element(&entry, 0xE1, audio.p, audio.n);
        element(&tracks, 0xAE, entry.p, entry.n);
        element(&segment, 0x1549A966, info.p, info.n);
        element(&segment, 0x1654AE6B, tracks.p, tracks.n);
        put(&segment, body.p, body.n);
        element(out, 0x1A45DFA3, e.p, e.n);
        element(out, 0x18538067, segment.p, segment.n);
        code = out->failed || segment.failed || body.failed || tracks.failed;
        free(e.p); free(info.p); free(audio.p); free(entry.p); free(tracks.p); free(segment.p);
    }
    free(packet.p); free(body.p); free(cluster.p); free(head.p);
    return code;
}
