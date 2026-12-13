/*
 * Strata engine — the image-processing core, compiled to WebAssembly.
 *
 * Design:
 *  - The document is cut into 256x256 tiles. Each layer holds one pointer per
 *    tile; a NULL pointer means "fully transparent", so empty areas cost no memory.
 *  - Layer pixels are stored as straight-alpha RGBA8.
 *  - The selection is a tiled 8-bit mask (NULL tile = not selected). Painting,
 *    fills, adjustments and filters are limited to it when one exists.
 *  - Compositing runs per tile in float, premultiplied, using the W3C
 *    Compositing & Blending formulas for all 18 blend modes.
 *  - Only tiles marked dirty are recomposited into the RGBA8 output buffer,
 *    which the UI shows directly.
 *  - Undo is tile-based copy-on-write: the first time an edit touches a tile
 *    (layer or selection), the old tile goes into a "patch". Applying a patch
 *    swaps the saved tiles with the live ones, so one patch does undo AND redo.
 *  - A layer can carry a temporary pixel offset (used while dragging with the
 *    Move tool); the compositor shifts it on the fly until it is committed.
 *
 * Built freestanding (no libc): it brings its own tiny allocator.
 */

typedef unsigned char u8;
typedef unsigned short u16;
typedef unsigned int u32;
typedef unsigned long long u64;
typedef unsigned long usize; /* 32-bit on wasm32 */

#define API(n) __attribute__((export_name(#n)))

#define TILE 256
#define TILE_PX (TILE * TILE)
#define TILE_BYTES (TILE_PX * 4)
#define MTILE_BYTES TILE_PX
#define MAX_LAYERS 256
#define MASK_ID (-1)              /* undo entries: the selection */
#define LMID(id) (-2 - (id))       /* undo entries: layer id's mask */
#define LM_LAYER(code) (-2 - (code))

static inline int imin(int a, int b) { return a < b ? a : b; }
static inline int imax(int a, int b) { return a > b ? a : b; }
static inline int floordiv(int a, int b) { return a >= 0 ? a / b : -((-a + b - 1) / b); }
static inline float clampf(float v, float lo, float hi) { return v < lo ? lo : (v > hi ? hi : v); }
static inline float xmin(float a, float b) { return a < b ? a : b; }
static inline float xmax(float a, float b) { return a > b ? a : b; }
static inline u8 to8(float v) { return (u8)(clampf(v, 0.0f, 1.0f) * 255.0f + 0.5f); }
static inline u8 clamp8(int v) { return (u8)(v < 0 ? 0 : (v > 255 ? 255 : v)); }

/* ------------------------------------------------------------------ */
/* Memory                                                              */
/* ------------------------------------------------------------------ */

extern unsigned char __heap_base;

static usize heap_top;
static void *small_free[32];
static void *tile_free_list, *mtile_free_list;
static u32 tiles_in_use, mtiles_in_use;

static int grow_to(u64 end) {
  u64 cur = (u64)__builtin_wasm_memory_size(0) * 65536ull;
  if (end <= cur) return 1;
  if (end > 0xFFFF0000ull) return 0;
  u64 pages = (end - cur + 65535ull) / 65536ull;
  return __builtin_wasm_memory_grow(0, (usize)pages) != (usize)-1;
}

static void *bump(u64 n, usize align) {
  u64 p = ((u64)heap_top + align - 1) & ~((u64)align - 1);
  u64 e = p + n;
  if (!grow_to(e)) return 0;
  heap_top = (usize)e;
  return (void *)(usize)p;
}

/* Power-of-two size classes with a 16-byte header holding the class. */
static void *xalloc(usize n) {
  u64 need = (u64)n + 16;
  int k = 4;
  while ((1ull << k) < need) k++;
  if (k > 31) return 0;
  u8 *b;
  if (small_free[k]) {
    b = small_free[k];
    small_free[k] = *(void **)b;
  } else {
    b = bump(1ull << k, 16);
    if (!b) return 0;
  }
  *(u32 *)b = (u32)k;
  return b + 16;
}

static void *xcalloc(usize n) {
  u8 *p = xalloc(n);
  if (p) __builtin_memset(p, 0, n);
  return p;
}

static void xfree(void *p) {
  if (!p) return;
  u8 *b = (u8 *)p - 16;
  u32 k = *(u32 *)b;
  *(void **)b = small_free[k];
  small_free[k] = b;
}

static u8 *pool_alloc(void **list, usize bytes, u32 *count) {
  u8 *t;
  if (*list) {
    t = *list;
    *list = *(void **)t;
  } else {
    t = bump(bytes, 16);
    if (!t) return 0;
  }
  (*count)++;
  return t;
}

static void pool_release(void **list, u8 *t, u32 *count) {
  if (!t) return;
  *(void **)t = *list;
  *list = t;
  (*count)--;
}

static u8 *tile_alloc(void) { return pool_alloc(&tile_free_list, TILE_BYTES, &tiles_in_use); }
static u8 *tile_alloc_zero(void) {
  u8 *t = tile_alloc();
  if (t) __builtin_memset(t, 0, TILE_BYTES);
  return t;
}
static void tile_release(u8 *t) { pool_release(&tile_free_list, t, &tiles_in_use); }

static u8 *mtile_alloc(void) { return pool_alloc(&mtile_free_list, MTILE_BYTES, &mtiles_in_use); }
static u8 *mtile_alloc_zero(void) {
  u8 *t = mtile_alloc();
  if (t) __builtin_memset(t, 0, MTILE_BYTES);
  return t;
}
static void mtile_release(u8 *t) { pool_release(&mtile_free_list, t, &mtiles_in_use); }

static void release_any(int id, u8 *t) {
  if (id < 0) mtile_release(t); /* selection and layer-mask tiles are 8-bit */
  else tile_release(t);
}

API(alloc) void *js_alloc(usize n) { return xalloc(n); }
API(free) void js_free(void *p) { xfree(p); }
API(memory_used) u32 memory_used(void) { return (u32)heap_top; }
API(tiles_used) u32 tiles_used(void) { return tiles_in_use; }
API(mask_tiles_used) u32 mask_tiles_used(void) { return mtiles_in_use; }

/* ------------------------------------------------------------------ */
/* Document & layers                                                   */
/* ------------------------------------------------------------------ */

typedef struct {
  int alive;
  int visible;
  int blend;
  float opacity;
  int ox, oy; /* temporary offset while moving */
  u8 **tiles;
  u32 *touched; /* history generation that last snapshotted each tile */
  /* layer mask: 8-bit tiles, NULL tile = lm_fill (255 reveal / 0 hide) */
  u8 **lm;
  u32 *lmt;
  int lm_has, lm_on;
  u8 lm_fill;
  /* layer effects: derived RGBA tiles drawn under / over the layer (not part of undo) */
  u8 **fxu, **fxo;
  int fx_on;
  u32 ver; /* bumps whenever the layer's pixels or mask change (UI re-renders effects) */
  /* kind: 0 pixels, 1 group (composited between ORD_BEGIN/ORD_END markers), 2 adjustment */
  int kind;
  int adj_type;   /* adjustment: 1 lookup table, 2 hue/saturation */
  u8 *adj_lut;    /* 768 bytes (r, g, b tables) */
  float adj_p[3]; /* hue, saturation, lightness */
  u8 *adj_lut3;   /* type 3: a color cube, n*n*n RGB entries (r fastest) */
  int adj_n;
  int scratch;    /* a temporary working layer: never recorded for undo */
} Layer;

enum { K_PIXELS, K_GROUP, K_ADJUST };
#define ORD_BEGIN 0x10000 /* order code: start of group (| id) */
#define ORD_END 0x20000   /* order code: end of group (| id) */
#define MAX_DEPTH 8

static int doc_w, doc_h, tiles_x, tiles_y, tile_count;
static u8 *out;
static u8 *dirty;
static float *acc;
static float *accs[MAX_DEPTH]; /* accumulators for nested isolated groups (accs[0] = acc) */

/* Scratch the compositor needs. The main thread uses main_ctx; each worker thread gets its own. */
typedef struct {
  float *accs[MAX_DEPTH];
  u8 *g, *gm, *g2;
} Ctx;
static Ctx main_ctx;
static u8 *gtmp;     /* one RGBA tile of scratch for gathering shifted pixels */
static u8 *gmtmp;    /* one 8-bit tile of scratch for gathering shifted masks */
static u8 *gtmp2;    /* second RGBA gather tile (effects while moving) */
static int view_mask_id = -1; /* show this layer's mask instead of the image */
static void xf_reset(void); /* forget transform buffers when the heap is reset */
static u8 *scratch;  /* doc-sized 8-bit plane for selections and flood fills */
static float *rowf;  /* doc-width float row */
static Layer layers[MAX_LAYERS];
static int order[MAX_LAYERS];
static int order_n;
static int rect[4];

static u8 **mask;          /* selection tiles */
static u32 *mask_touched;
static int mask_live;      /* number of non-NULL selection tiles */
static u32 sel_ver;        /* bumps whenever the selection changes */
static int *ol;            /* selection outline segments */
static int ol_n, ol_cap;

static int doc_owned;      /* document buffers came from xalloc (derived docs) and can be freed */
static void smudge_reset(void);

typedef struct Patch Patch;
static Patch *rec; /* patch being recorded, if any */

API(doc_create) int doc_create(int w, int h) {
  if (w < 1 || h < 1 || w > 30000 || h > 30000) return 0;
  if ((u64)w * (u64)h * 4ull > 1600000000ull) return 0;

  /* A new document resets the whole heap. */
  heap_top = ((usize)&__heap_base + 15) & ~(usize)15;
  for (int i = 0; i < 32; i++) small_free[i] = 0;
  tile_free_list = mtile_free_list = 0;
  tiles_in_use = mtiles_in_use = 0;
  for (int i = 0; i < MAX_LAYERS; i++) layers[i].alive = 0;
  order_n = 0;
  rec = 0; /* any old patches belonged to the previous heap */
  mask_live = 0;
  sel_ver++;
  ol = 0;
  ol_n = ol_cap = 0;
  doc_owned = 0;
  smudge_reset();
  xf_reset();

  doc_w = w;
  doc_h = h;
  tiles_x = (w + TILE - 1) / TILE;
  tiles_y = (h + TILE - 1) / TILE;
  tile_count = tiles_x * tiles_y;

  out = bump((u64)w * (u64)h * 4ull, 16);
  acc = bump((u64)TILE_PX * 4ull * sizeof(float), 16);
  accs[0] = acc;
  for (int i = 1; i < MAX_DEPTH; i++) {
    accs[i] = bump((u64)TILE_PX * 4ull * sizeof(float), 16);
    if (!accs[i]) return 0;
  }
  dirty = bump((u64)tile_count, 16);
  gtmp = bump(TILE_BYTES, 16);
  gmtmp = bump(MTILE_BYTES, 16);
  gtmp2 = bump(TILE_BYTES, 16);
  for (int i = 0; i < MAX_DEPTH; i++) main_ctx.accs[i] = accs[i];
  main_ctx.g = gtmp; main_ctx.gm = gmtmp; main_ctx.g2 = gtmp2;
  view_mask_id = -1;
  scratch = bump((u64)w * (u64)h, 16);
  rowf = bump((u64)(w + 2) * sizeof(float), 16);
  mask = bump((u64)tile_count * sizeof(u8 *), 16);
  mask_touched = bump((u64)tile_count * sizeof(u32), 16);
  if (!out || !acc || !dirty || !gtmp || !gmtmp || !gtmp2 || !scratch || !rowf || !mask || !mask_touched) return 0;
  __builtin_memset(out, 0, (usize)w * (usize)h * 4);
  __builtin_memset(dirty, 1, (usize)tile_count);
  __builtin_memset(mask, 0, (usize)tile_count * sizeof(u8 *));
  __builtin_memset(mask_touched, 0, (usize)tile_count * sizeof(u32));
  return 1;
}

API(doc_width) int doc_width(void) { return doc_w; }
API(doc_height) int doc_height(void) { return doc_h; }
API(out_ptr) u8 *out_ptr(void) { return out; }
API(rect_ptr) int *rect_ptr(void) { return rect; }
API(tile_size) int tile_size(void) { return TILE; }
API(tile_total) int tile_total(void) { return tile_count; }

static Layer *get_layer(int id) {
  if (id < 0 || id >= MAX_LAYERS || !layers[id].alive) return 0;
  return &layers[id];
}

static void mark_all_dirty(void) { __builtin_memset(dirty, 1, (usize)tile_count); }

/* Mark every tile overlapping the pixel rect [x0,x1) x [y0,y1). */
static void mark_rect_dirty(int x0, int y0, int x1, int y1) {
  x0 = imax(x0, 0); y0 = imax(y0, 0);
  x1 = imin(x1, doc_w); y1 = imin(y1, doc_h);
  if (x0 >= x1 || y0 >= y1) return;
  for (int ty = y0 / TILE; ty <= (y1 - 1) / TILE; ty++)
    for (int tx = x0 / TILE; tx <= (x1 - 1) / TILE; tx++) dirty[ty * tiles_x + tx] = 1;
}

/* Mark the area a layer covers on screen, including its current offset. */
static void mark_layer_dirty(Layer *L) {
  for (int t = 0; t < tile_count; t++) {
    if (!L->tiles[t]) continue;
    int x = (t % tiles_x) * TILE + L->ox, y = (t / tiles_x) * TILE + L->oy;
    mark_rect_dirty(x, y, x + TILE, y + TILE);
  }
}

API(layer_create) int layer_create(void) {
  for (int id = 0; id < MAX_LAYERS; id++) {
    if (layers[id].alive) continue;
    Layer *L = &layers[id];
    L->tiles = xcalloc((usize)tile_count * sizeof(u8 *));
    L->touched = xcalloc((usize)tile_count * sizeof(u32));
    L->lm = xcalloc((usize)tile_count * sizeof(u8 *));
    L->lmt = xcalloc((usize)tile_count * sizeof(u32));
    if (!L->tiles || !L->touched || !L->lm || !L->lmt) {
      xfree(L->tiles);
      xfree(L->touched);
      xfree(L->lm);
      xfree(L->lmt);
      return -1;
    }
    L->lm_has = L->lm_on = 0;
    L->lm_fill = 255;
    L->fxu = xcalloc((usize)tile_count * sizeof(u8 *));
    L->fxo = xcalloc((usize)tile_count * sizeof(u8 *));
    L->fx_on = 0;
    L->ver = 1;
    L->kind = K_PIXELS;
    L->adj_type = 0;
    L->adj_lut = 0;
    L->adj_lut3 = 0;
    L->adj_n = 0;
    L->scratch = 0;
    L->alive = 1;
    L->visible = 1;
    L->blend = 0;
    L->opacity = 1.0f;
    L->ox = L->oy = 0;
    return id;
  }
  return -1;
}

/* Permanently frees a layer. Only call once nothing (history) refers to it. */
API(layer_destroy) void layer_destroy(int id) {
  Layer *L = get_layer(id);
  if (!L) return;
  mark_layer_dirty(L);
  for (int t = 0; t < tile_count; t++) {
    tile_release(L->tiles[t]);
    mtile_release(L->lm[t]);
    if (L->fxu) tile_release(L->fxu[t]);
    if (L->fxo) tile_release(L->fxo[t]);
  }
  xfree(L->fxu);
  xfree(L->fxo);
  xfree(L->tiles);
  xfree(L->touched);
  xfree(L->lm);
  xfree(L->lmt);
  xfree(L->adj_lut);
  L->adj_lut = 0;
  xfree(L->adj_lut3);
  L->adj_lut3 = 0;
  L->alive = 0;
  if (view_mask_id == id) view_mask_id = -1;
}

API(layer_duplicate) int layer_duplicate(int src) {
  Layer *S = get_layer(src);
  if (!S) return -1;
  int id = layer_create();
  if (id < 0) return -1;
  Layer *D = &layers[id];
  for (int t = 0; t < tile_count; t++) {
    if (!S->tiles[t]) continue;
    D->tiles[t] = tile_alloc();
    if (!D->tiles[t]) return id; /* out of memory: partial copy */
    __builtin_memcpy(D->tiles[t], S->tiles[t], TILE_BYTES);
  }
  for (int t = 0; t < tile_count; t++) {
    if (!S->lm[t]) continue;
    D->lm[t] = mtile_alloc();
    if (!D->lm[t]) break;
    __builtin_memcpy(D->lm[t], S->lm[t], MTILE_BYTES);
  }
  D->visible = S->visible;
  D->blend = S->blend;
  D->opacity = S->opacity;
  D->lm_has = S->lm_has;
  D->lm_on = S->lm_on;
  D->lm_fill = S->lm_fill;
  D->kind = S->kind;
  D->adj_type = S->adj_type;
  for (int i = 0; i < 3; i++) D->adj_p[i] = S->adj_p[i];
  if (S->adj_lut && (D->adj_lut = xalloc(768))) __builtin_memcpy(D->adj_lut, S->adj_lut, 768);
  D->adj_n = S->adj_n;
  if (S->adj_lut3 && (D->adj_lut3 = xalloc((usize)S->adj_n * S->adj_n * S->adj_n * 3)))
    __builtin_memcpy(D->adj_lut3, S->adj_lut3, (usize)S->adj_n * S->adj_n * S->adj_n * 3);
  return id;
}

/* Layer stacking order, bottom first. The UI owns the order and pushes it here. */
API(order_set) void order_set(int index, int id) {
  if (index >= 0 && index < MAX_LAYERS) order[index] = id;
}
API(order_set_count) void order_set_count(int n) {
  order_n = n < 0 ? 0 : (n > MAX_LAYERS ? MAX_LAYERS : n);
  mark_all_dirty();
}

static void mark_layer_changed(Layer *L) {
  if (L->kind != K_PIXELS) mark_all_dirty();
  else mark_layer_dirty(L);
}

API(layer_set_visible) void layer_set_visible(int id, int v) {
  Layer *L = get_layer(id);
  if (!L || L->visible == !!v) return;
  L->visible = !!v;
  mark_layer_changed(L);
}
API(layer_set_opacity) void layer_set_opacity(int id, float o) {
  Layer *L = get_layer(id);
  if (!L) return;
  o = clampf(o, 0.0f, 1.0f);
  if (L->opacity == o) return;
  L->opacity = o;
  mark_layer_changed(L);
}
API(layer_set_blend) void layer_set_blend(int id, int mode) {
  Layer *L = get_layer(id);
  if (!L || L->blend == mode) return;
  L->blend = mode;
  mark_layer_changed(L);
}

API(layer_set_kind) void layer_set_kind(int id, int kind) {
  Layer *L = get_layer(id);
  if (!L || L->kind == kind) return;
  L->kind = kind;
  mark_all_dirty();
}
/* Adjustment layer settings: a lookup table (768 bytes: r, g, b) ... */
API(layer_adjust_lut) void layer_adjust_lut(int id, const u8 *lut) {
  Layer *L = get_layer(id);
  if (!L) return;
  if (!L->adj_lut && !(L->adj_lut = xalloc(768))) return;
  __builtin_memcpy(L->adj_lut, lut, 768);
  L->adj_type = 1;
  mark_all_dirty();
}
/* Make a layer a plain scratch layer for building effects: full opacity, Normal,
   no mask or style, and its edits are not recorded (it's destroyed afterwards). */
API(layer_make_scratch) void layer_make_scratch(int id) {
  Layer *L = get_layer(id);
  if (!L) return;
  L->scratch = 1;
  L->visible = 1; L->opacity = 1.0f; L->blend = 0; /* Normal */
  L->lm_on = 0; L->fx_on = 0; L->ox = L->oy = 0;
  L->kind = K_PIXELS;
}

/* ... or any color transform, as a color cube (n = 2..65 points per axis, RGB bytes, red fastest). */
API(layer_adjust_lut3) void layer_adjust_lut3(int id, const u8 *lut, int n) {
  Layer *L = get_layer(id);
  if (!L || n < 2 || n > 65) return;
  usize sz = (usize)n * n * n * 3;
  if (L->adj_lut3 && L->adj_n != n) { xfree(L->adj_lut3); L->adj_lut3 = 0; }
  if (!L->adj_lut3 && !(L->adj_lut3 = xalloc(sz))) return;
  __builtin_memcpy(L->adj_lut3, lut, sz);
  L->adj_n = n;
  L->adj_type = 3;
  mark_all_dirty();
}

/* Trilinear lookup in a color cube; rgb in 0..1, out in 0..1. */
static inline void lut3_sample(const u8 *lut, int n, float r, float g, float b, float *o) {
  float fr = clampf(r, 0, 1) * (n - 1), fg = clampf(g, 0, 1) * (n - 1), fb = clampf(b, 0, 1) * (n - 1);
  int r0 = (int)fr, g0 = (int)fg, b0 = (int)fb;
  if (r0 > n - 2) r0 = n - 2;
  if (g0 > n - 2) g0 = n - 2;
  if (b0 > n - 2) b0 = n - 2;
  float tr = fr - r0, tg = fg - g0, tb = fb - b0;
  const u8 *p = lut + (((usize)b0 * n + g0) * n + r0) * 3;
  usize dr = 3, dg = (usize)n * 3, db = (usize)n * n * 3;
  for (int k = 0; k < 3; k++) {
    float c00 = p[k] + (p[dr + k] - p[k]) * tr;
    float c10 = p[dg + k] + (p[dg + dr + k] - p[dg + k]) * tr;
    float c01 = p[db + k] + (p[db + dr + k] - p[db + k]) * tr;
    float c11 = p[db + dg + k] + (p[db + dg + dr + k] - p[db + dg + k]) * tr;
    float c0 = c00 + (c10 - c00) * tg, c1 = c01 + (c11 - c01) * tg;
    o[k] = (c0 + (c1 - c0) * tb) * (1.0f / 255.0f);
  }
}

/* ... or hue / saturation / lightness. */
API(layer_adjust_huesat) void layer_adjust_huesat(int id, float h, float sa, float l) {
  Layer *L = get_layer(id);
  if (!L) return;
  L->adj_type = 2;
  L->adj_p[0] = h; L->adj_p[1] = sa; L->adj_p[2] = l;
  mark_all_dirty();
}

/* Raw tile access, used for saving and loading project files. */
API(layer_tile_ptr) u8 *layer_tile_ptr(int id, int t) {
  Layer *L = get_layer(id);
  return L && t >= 0 && t < tile_count ? L->tiles[t] : 0;
}
API(layer_set_tile) int layer_set_tile(int id, int t, const u8 *src) {
  Layer *L = get_layer(id);
  if (!L || t < 0 || t >= tile_count) return 0;
  L->ver++;
  if (!L->tiles[t]) L->tiles[t] = tile_alloc();
  if (!L->tiles[t]) return 0;
  __builtin_memcpy(L->tiles[t], src, TILE_BYTES);
  dirty[t] = 1;
  return 1;
}

/* ------------------------------------------------------------------ */
/* History (tile copy-on-write patches)                                */
/* ------------------------------------------------------------------ */

typedef struct {
  int layer; /* MASK_ID for selection tiles */
  int tile;
  u8 *data;  /* NULL = tile was empty */
} Entry;

struct Patch {
  Entry *e;
  int n, cap;
};

static u32 gen = 1;

API(history_begin) void history_begin(void) {
  if (rec) return;
  gen++;
  rec = xcalloc(sizeof(Patch));
}

static int push_entry(int id, int t, u8 *data) {
  if (rec->n == rec->cap) {
    int nc = rec->cap ? rec->cap * 2 : 16;
    Entry *ne = xalloc((usize)nc * sizeof(Entry));
    if (!ne) return 0;
    if (rec->n) __builtin_memcpy(ne, rec->e, (usize)rec->n * sizeof(Entry));
    xfree(rec->e);
    rec->e = ne;
    rec->cap = nc;
  }
  rec->e[rec->n].layer = id;
  rec->e[rec->n].tile = t;
  rec->e[rec->n].data = data;
  rec->n++;
  return 1;
}

static u8 **tiles_of(int id) {
  return id >= 0 ? layers[id].tiles : id == MASK_ID ? mask : layers[LM_LAYER(id)].lm;
}
static u32 *touched_of(int id) {
  return id >= 0 ? layers[id].touched : id == MASK_ID ? mask_touched : layers[LM_LAYER(id)].lmt;
}

/* Snapshot a tile into the current patch before it is modified in place. */
static void record(int id, int t) {
  if (!rec) return;
  u32 *touched = touched_of(id);
  if (touched[t] == gen) return;
  u8 *cur = tiles_of(id)[t];
  u8 *copy = 0;
  if (cur) {
    usize bytes = id < 0 ? MTILE_BYTES : TILE_BYTES;
    copy = id < 0 ? mtile_alloc() : tile_alloc();
    if (!copy) return;
    __builtin_memcpy(copy, cur, bytes);
  }
  if (!push_entry(id, t, copy)) {
    release_any(id, copy);
    return;
  }
  touched[t] = gen;
}

/* A tile pointer is being replaced wholesale: hand the old one to the patch
   (no copy needed) or free it if the patch already holds an older snapshot. */
static void touch_code(int id) {
  if (id >= 0) layers[id].ver++;
  else if (id != MASK_ID) layers[LM_LAYER(id)].ver++;
}

static void retire(int id, int t, u8 *old) {
  touch_code(id);
  if (rec && touched_of(id)[t] != gen) {
    if (push_entry(id, t, old)) {
      touched_of(id)[t] = gen;
      return;
    }
  }
  release_any(id, old);
}

static void set_mask(int t, u8 *p) {
  mask_live += (p != 0) - (mask[t] != 0);
  mask[t] = p;
}

/* Returns a patch handle, or 0 if nothing changed. */
API(history_end) Patch *history_end(void) {
  Patch *p = rec;
  rec = 0;
  if (!p) return 0;
  if (p->n == 0) {
    xfree(p->e);
    xfree(p);
    return 0;
  }
  return p;
}

/* Swap saved tiles with live ones. Calling it again reverses it (undo <-> redo). */
API(patch_apply) void patch_apply(Patch *p) {
  if (!p) return;
  for (int i = 0; i < p->n; i++) {
    Entry *e = &p->e[i];
    if (e->layer == MASK_ID) {
      u8 *live = mask[e->tile];
      set_mask(e->tile, e->data);
      e->data = live;
      sel_ver++;
      continue;
    }
    if (e->layer < 0) { /* layer mask */
      Layer *L = &layers[LM_LAYER(e->layer)];
      if (!L->alive) continue;
      L->ver++;
      u8 *live = L->lm[e->tile];
      L->lm[e->tile] = e->data;
      e->data = live;
      dirty[e->tile] = 1;
      continue;
    }
    Layer *L = &layers[e->layer];
    if (!L->alive) continue;
    L->ver++;
    u8 *live = L->tiles[e->tile];
    L->tiles[e->tile] = e->data;
    e->data = live;
    dirty[e->tile] = 1;
  }
}

API(patch_free) void patch_free(Patch *p) {
  if (!p) return;
  for (int i = 0; i < p->n; i++) release_any(p->e[i].layer, p->e[i].data);
  xfree(p->e);
  xfree(p);
}

/* Get a layer tile ready for writing: snapshot it for undo, allocate if needed. */
static u8 *writable(int id, int t, int alloc) {
  Layer *L = &layers[id];
  L->ver++;
  if (!L->scratch) record(id, t);
  if (!L->tiles[t] && alloc) L->tiles[t] = tile_alloc_zero();
  return L->tiles[t];
}

static u8 *mask_writable(int t) {
  record(MASK_ID, t);
  if (!mask[t]) set_mask(t, mtile_alloc_zero());
  return mask[t];
}

/* Pixel extent of tile t clipped to the document. */
static inline void tile_extent(int t, int *x0, int *y0, int *w, int *h) {
  *x0 = (t % tiles_x) * TILE;
  *y0 = (t / tiles_x) * TILE;
  *w = imin(TILE, doc_w - *x0);
  *h = imin(TILE, doc_h - *y0);
}

/*
 * Copy the content that lands on destination tile t when the source tile set
 * is shifted by (ox, oy). Source pixels outside the document are ignored.
 * Returns 0 (and leaves dst untouched) if no source tile overlaps.
 */
static int gather_ex(u8 **tiles, int bpp, int t, int ox, int oy, u8 *dst, int prefilled);
static int gather(u8 **tiles, int bpp, int t, int ox, int oy, u8 *dst) { return gather_ex(tiles, bpp, t, ox, oy, dst, 0); }

/* 8-bit mask gather where missing tiles / outside the canvas read as `fill`. */
static void gather_fill(u8 **tiles, int t, int ox, int oy, u8 *dst, u8 fill) {
  __builtin_memset(dst, fill, MTILE_BYTES);
  gather_ex(tiles, 1, t, ox, oy, dst, 1);
}

static int gather_ex(u8 **tiles, int bpp, int t, int ox, int oy, u8 *dst, int prefilled) {
  int dx0 = (t % tiles_x) * TILE, dy0 = (t / tiles_x) * TILE;
  int sx0 = dx0 - ox, sy0 = dy0 - oy; /* source origin of this dest tile */
  int any = 0;
  for (int sty = floordiv(sy0, TILE); sty <= floordiv(sy0 + TILE - 1, TILE); sty++) {
    if (sty < 0 || sty >= tiles_y) continue;
    for (int stx = floordiv(sx0, TILE); stx <= floordiv(sx0 + TILE - 1, TILE); stx++) {
      if (stx < 0 || stx >= tiles_x) continue;
      const u8 *src = tiles[sty * tiles_x + stx];
      if (!src) continue;
      int ax = imax(sx0, stx * TILE), bx = imin(imin(sx0 + TILE, (stx + 1) * TILE), doc_w);
      int ay = imax(sy0, sty * TILE), by = imin(imin(sy0 + TILE, (sty + 1) * TILE), doc_h);
      if (ax >= bx || ay >= by) continue;
      if (!any) {
        if (!prefilled) __builtin_memset(dst, 0, (usize)TILE_PX * bpp);
        any = 1;
      }
      for (int y = ay; y < by; y++)
        __builtin_memcpy(dst + ((y - sy0) * TILE + (ax - sx0)) * bpp,
                         src + ((y - sty * TILE) * TILE + (ax - stx * TILE)) * bpp, (usize)(bx - ax) * bpp);
    }
  }
  return any;
}

static int tile_is_empty(const u8 *p, usize bytes, int stride) {
  for (usize i = stride - 1; i < bytes; i += stride)
    if (p[i]) return 0;
  return 1;
}

/* ------------------------------------------------------------------ */
/* Blur helpers (box blur x3 ≈ gaussian)                               */
/* ------------------------------------------------------------------ */

static void gauss_boxes(float sigma, int r[3]) {
  float wi = __builtin_sqrtf(12.0f * sigma * sigma / 3.0f + 1.0f);
  int wl = (int)wi;
  if (wl % 2 == 0) wl--;
  if (wl < 1) wl = 1;
  int wu = wl + 2;
  float mf = (12.0f * sigma * sigma - 3.0f * wl * wl - 12.0f * wl - 9.0f) / (-4.0f * wl - 4.0f);
  int m = (int)(mf + 0.5f);
  for (int i = 0; i < 3; i++) r[i] = ((i < m ? wl : wu) - 1) / 2;
}

/* One box pass over `lines` lines of `len` pixels with C channels (u16), edges clamped. */
static void box16(u16 *d, int C, int lines, int len, int px_step, int line_step, int r, u32 *tmp) {
  if (r <= 0) return;
  u32 div = (u32)(2 * r + 1);
  for (int l = 0; l < lines; l++) {
    u16 *base = d + (usize)l * line_step * C;
    for (int i = 0; i < len; i++)
      for (int c = 0; c < C; c++) tmp[i * C + c] = base[(usize)i * px_step * C + c];
    for (int c = 0; c < C; c++) {
      u32 sum = tmp[c] * (u32)(r + 1);
      for (int i = 1; i <= r; i++) sum += tmp[imin(i, len - 1) * C + c];
      for (int i = 0; i < len; i++) {
        base[(usize)i * px_step * C + c] = (u16)((sum + div / 2) / div);
        sum += tmp[imin(i + r + 1, len - 1) * C + c];
        sum -= tmp[imax(i - r, 0) * C + c];
      }
    }
  }
}

static void box8(u8 *d, int lines, int len, int px_step, int line_step, int r, u32 *tmp) {
  if (r <= 0) return;
  u32 div = (u32)(2 * r + 1);
  for (int l = 0; l < lines; l++) {
    u8 *base = d + (usize)l * line_step;
    for (int i = 0; i < len; i++) tmp[i] = base[(usize)i * px_step];
    u32 sum = tmp[0] * (u32)(r + 1);
    for (int i = 1; i <= r; i++) sum += tmp[imin(i, len - 1)];
    for (int i = 0; i < len; i++) {
      base[(usize)i * px_step] = (u8)((sum + div / 2) / div);
      sum += tmp[imin(i + r + 1, len - 1)];
      sum -= tmp[imax(i - r, 0)];
    }
  }
}

/* Gaussian-ish blur of a w*h 8-bit plane, in place. */
static int blur_plane8(u8 *p, int w, int h, float sigma) {
  if (sigma <= 0.0f) return 1;
  u32 *tmp = xalloc((usize)imax(w, h) * sizeof(u32));
  if (!tmp) return 0;
  int r[3];
  gauss_boxes(sigma, r);
  for (int i = 0; i < 3; i++) {
    box8(p, h, w, 1, w, r[i], tmp);
    box8(p, w, h, w, 1, r[i], tmp);
  }
  xfree(tmp);
  return 1;
}

/* ------------------------------------------------------------------ */
/* Selection                                                           */
/* ------------------------------------------------------------------ */

enum { SEL_REPLACE, SEL_ADD, SEL_SUBTRACT, SEL_INTERSECT };

API(sel_version) u32 sel_version(void) { return sel_ver; }
API(sel_exists) int sel_exists(void) { return mask_live > 0; }

/* Merge the doc-sized coverage plane in `scratch` into the selection. */
static void sel_combine(int mode) {
  for (int t = 0; t < tile_count; t++) {
    int x0, y0, w, h;
    tile_extent(t, &x0, &y0, &w, &h);
    u8 *mt = mask[t];
    int anycov = 0;
    for (int y = 0; y < h && !anycov; y++) {
      const u8 *c = scratch + (usize)(y0 + y) * doc_w + x0;
      for (int x = 0; x < w; x++)
        if (c[x]) { anycov = 1; break; }
    }
    if (!mt && (!anycov || mode == SEL_SUBTRACT || mode == SEL_INTERSECT)) continue;
    if (mt && !anycov) {
      if (mode == SEL_ADD || mode == SEL_SUBTRACT) continue;
      retire(MASK_ID, t, mt); /* replace / intersect with nothing: empty */
      set_mask(t, 0);
      continue;
    }
    mt = mask_writable(t);
    if (!mt) continue;
    int nz = 0;
    for (int y = 0; y < h; y++) {
      u8 *m = mt + y * TILE;
      const u8 *c = scratch + (usize)(y0 + y) * doc_w + x0;
      for (int x = 0; x < w; x++) {
        int v;
        switch (mode) {
          case SEL_ADD: v = m[x] > c[x] ? m[x] : c[x]; break;
          case SEL_SUBTRACT: v = (m[x] * (255 - c[x]) + 127) / 255; break;
          case SEL_INTERSECT: v = (m[x] * c[x] + 127) / 255; break;
          default: v = c[x]; break;
        }
        m[x] = (u8)v;
        nz |= v;
      }
    }
    if (!nz) {
      mtile_release(mt);
      set_mask(t, 0);
    }
  }
  sel_ver++;
}

/* Anti-aliased even-odd polygon fill into `scratch` (4 sub-scanlines per pixel). */
/* Rasterize closed contours (even-odd) into scratch, anti-aliased. counts[c] = points in contour c. */
static void raster_contours(const float *pts, const int *counts, int nc) {
  __builtin_memset(scratch, 0, (usize)doc_w * (usize)doc_h);
  int n = 0;
  for (int c = 0; c < nc; c++) n += counts[c];
  if (n < 3) return;
  float minx = pts[0], maxx = pts[0], miny = pts[1], maxy = pts[1];
  for (int i = 1; i < n; i++) {
    float x = pts[i * 2], y = pts[i * 2 + 1];
    if (x < minx) minx = x;
    if (x > maxx) maxx = x;
    if (y < miny) miny = y;
    if (y > maxy) maxy = y;
  }
  int bx0 = imax(0, (int)minx - 1), bx1 = imin(doc_w, (int)maxx + 2);
  int by0 = imax(0, (int)miny - 1), by1 = imin(doc_h, (int)maxy + 2);
  if (bx0 >= bx1 || by0 >= by1) return;
  float *xs = xalloc((usize)(n + 2) * sizeof(float));
  if (!xs) return;
  const int SS = 4;
  const float wgt = 1.0f / SS;
  for (int y = by0; y < by1; y++) {
    for (int x = bx0; x <= bx1 && x < doc_w + 1; x++) rowf[x] = 0.0f;
    for (int s = 0; s < SS; s++) {
      float sy = y + (s + 0.5f) / SS;
      int k = 0, base = 0;
      for (int c = 0; c < nc; base += counts[c], c++)
        for (int i = 0; i < counts[c]; i++) {
          int a = base + i, j = base + (i + 1 == counts[c] ? 0 : i + 1);
          float ax = pts[a * 2], ay = pts[a * 2 + 1];
          float bx = pts[j * 2], by = pts[j * 2 + 1];
          if ((ay <= sy && by > sy) || (by <= sy && ay > sy)) xs[k++] = ax + (sy - ay) * (bx - ax) / (by - ay);
        }
      for (int i = 1; i < k; i++) { /* insertion sort */
        float v = xs[i];
        int j = i - 1;
        while (j >= 0 && xs[j] > v) { xs[j + 1] = xs[j]; j--; }
        xs[j + 1] = v;
      }
      for (int i = 0; i + 1 < k; i += 2) {
        float xa = clampf(xs[i], 0.0f, (float)doc_w), xb = clampf(xs[i + 1], 0.0f, (float)doc_w);
        if (xb <= xa) continue;
        int ia = (int)xa, ib = (int)xb;
        if (ia == ib) {
          rowf[ia] += (xb - xa) * wgt;
        } else {
          rowf[ia] += (ia + 1 - xa) * wgt;
          for (int p = ia + 1; p < ib; p++) rowf[p] += wgt;
          if (ib < doc_w) rowf[ib] += (xb - ib) * wgt;
        }
      }
    }
    u8 *row = scratch + (usize)y * doc_w;
    for (int x = bx0; x < bx1; x++) row[x] = to8(rowf[x]);
  }
  xfree(xs);
}

static void raster_polygon(const float *pts, int n) { raster_contours(pts, &n, 1); }
static inline void paint_over(u8 *p, float cr, float cg, float cb, float a);

/* Selection from several contours (a path's subpaths), even-odd. */
API(sel_paths) void sel_paths(const float *pts, const int *counts, int nc, int mode, float feather) {
  raster_contours(pts, counts, nc);
  if (feather > 0.0f) blur_plane8(scratch, doc_w, doc_h, feather);
  sel_combine(mode);
}

/* Fill contours with a color on layer id (inside the selection, if any). */
API(fill_paths) void fill_paths(int id, const float *pts, const int *counts, int nc, int r, int g, int b, float alpha) {
  Layer *L = get_layer(id);
  if (!L) return;
  raster_contours(pts, counts, nc);
  for (int t = 0; t < tile_count; t++) {
    int x0, y0, w, h;
    tile_extent(t, &x0, &y0, &w, &h);
    const u8 *mt = mask[t];
    if (mask_live && !mt) continue;
    u8 *tile = 0;
    for (int y = 0; y < h; y++)
      for (int x = 0; x < w; x++) {
        float a = scratch[(usize)(y0 + y) * doc_w + x0 + x] * (1.0f / 255.0f) * alpha;
        if (mt) a *= mt[y * TILE + x] * (1.0f / 255.0f);
        if (a <= 0) continue;
        if (!tile && !(tile = writable(id, t, 1))) return;
        paint_over(tile + (y * TILE + x) * 4, r / 255.0f, g / 255.0f, b / 255.0f, a);
      }
    if (tile) dirty[t] = 1;
  }
}

/* Polygon selection (rect and ellipse are sent as polygons too). pts = x,y pairs. */
API(sel_polygon) void sel_polygon(const float *pts, int n, int mode, float feather) {
  raster_polygon(pts, n);
  if (feather > 0.0f) blur_plane8(scratch, doc_w, doc_h, feather);
  sel_combine(mode);
}

API(sel_all) void sel_all(void) {
  __builtin_memset(scratch, 255, (usize)doc_w * (usize)doc_h);
  sel_combine(SEL_REPLACE);
}

API(sel_clear) void sel_clear(void) {
  if (!mask_live) return;
  for (int t = 0; t < tile_count; t++) {
    if (!mask[t]) continue;
    retire(MASK_ID, t, mask[t]);
    set_mask(t, 0);
  }
  sel_ver++;
}

API(sel_invert) void sel_invert(void) {
  for (int t = 0; t < tile_count; t++) {
    int x0, y0, w, h;
    tile_extent(t, &x0, &y0, &w, &h);
    u8 *m = mask_writable(t);
    if (!m) continue;
    int nz = 0;
    for (int y = 0; y < h; y++)
      for (int x = 0; x < w; x++) {
        u8 v = (u8)(255 - m[y * TILE + x]);
        m[y * TILE + x] = v;
        nz |= v;
      }
    if (!nz) {
      mtile_release(m);
      set_mask(t, 0);
    }
  }
  sel_ver++;
}

static void mask_to_scratch(void) {
  for (int y = 0; y < doc_h; y++) {
    u8 *row = scratch + (usize)y * doc_w;
    for (int tx = 0; tx < tiles_x; tx++) {
      const u8 *m = mask[(y / TILE) * tiles_x + tx];
      int x0 = tx * TILE, w = imin(TILE, doc_w - x0);
      if (m) __builtin_memcpy(row + x0, m + (y % TILE) * TILE, (usize)w);
      else __builtin_memset(row + x0, 0, (usize)w);
    }
  }
}

API(sel_feather) void sel_feather(float radius) {
  if (!mask_live || radius <= 0.0f) return;
  mask_to_scratch();
  blur_plane8(scratch, doc_w, doc_h, radius);
  sel_combine(SEL_REPLACE);
}

/* Grow (amount > 0) or shrink (amount < 0) the selection by blurring and re-thresholding. */
API(sel_modify) void sel_modify(int amount) {
  if (!mask_live || !amount) return;
  mask_to_scratch();
  int r = amount < 0 ? -amount : amount;
  blur_plane8(scratch, doc_w, doc_h, r * 0.5f);
  int thr = amount > 0 ? 8 : 247;
  usize n = (usize)doc_w * (usize)doc_h;
  for (usize i = 0; i < n; i++) scratch[i] = scratch[i] >= thr ? 255 : 0;
  sel_combine(SEL_REPLACE);
}

/* Shift the selection by (dx, dy), e.g. after moving selected pixels. */
API(sel_offset) void sel_offset(int dx, int dy) {
  if (!mask_live || (!dx && !dy)) return;
  u8 **next = xcalloc((usize)tile_count * sizeof(u8 *));
  if (!next) return;
  u8 *tmp = xalloc(MTILE_BYTES);
  for (int t = 0; t < tile_count; t++) {
    if (!tmp || !gather(mask, 1, t, dx, dy, tmp)) continue;
    if (tile_is_empty(tmp, MTILE_BYTES, 1)) continue;
    next[t] = mtile_alloc();
    if (next[t]) __builtin_memcpy(next[t], tmp, MTILE_BYTES);
  }
  for (int t = 0; t < tile_count; t++) {
    if (!mask[t] && !next[t]) continue;
    u8 *old = mask[t];
    set_mask(t, next[t]);
    if (old) retire(MASK_ID, t, old);
    else if (rec && mask_touched[t] != gen && push_entry(MASK_ID, t, 0)) mask_touched[t] = gen;
  }
  xfree(tmp);
  xfree(next);
  sel_ver++;
}

/* Selection outline as merged axis-aligned segments (x0,y0,x1,y1 ints) on pixel edges. */

static void emit(int x0, int y0, int x1, int y1) {
  if (ol_n == ol_cap) {
    int nc = ol_cap ? ol_cap * 2 : 1024;
    int *nb = xalloc((usize)nc * 4 * sizeof(int));
    if (!nb) return;
    if (ol_n) __builtin_memcpy(nb, ol, (usize)ol_n * 4 * sizeof(int));
    xfree(ol);
    ol = nb;
    ol_cap = nc;
  }
  int *s = ol + ol_n * 4;
  s[0] = x0; s[1] = y0; s[2] = x1; s[3] = y1;
  ol_n++;
}

static void fill_sel_row(u8 *row, int y) {
  if (y < 0 || y >= doc_h) {
    __builtin_memset(row, 0, (usize)doc_w);
    return;
  }
  for (int tx = 0; tx < tiles_x; tx++) {
    const u8 *m = mask[(y / TILE) * tiles_x + tx];
    int x0 = tx * TILE, w = imin(TILE, doc_w - x0);
    if (!m) {
      __builtin_memset(row + x0, 0, (usize)w);
      continue;
    }
    const u8 *src = m + (y % TILE) * TILE;
    for (int x = 0; x < w; x++) row[x0 + x] = src[x] >= 128;
  }
}

static void outline_free(void) {
  xfree(ol);
  ol = 0;
  ol_n = ol_cap = 0;
}

API(sel_outline) int sel_outline(void) {
  outline_free();
  if (!mask_live) return 0;
  u8 *a = xalloc((usize)doc_w), *b = xalloc((usize)doc_w);
  int *vs = xalloc((usize)(doc_w + 1) * sizeof(int));
  if (!a || !b || !vs) return 0;
  for (int x = 0; x <= doc_w; x++) vs[x] = -1;
  fill_sel_row(a, -1);
  for (int y = 0; y <= doc_h; y++) {
    fill_sel_row(b, y); /* a = row y-1, b = row y */
    int run = -1;
    for (int x = 0; x < doc_w; x++) {
      int e = a[x] != b[x];
      if (e && run < 0) run = x;
      if (!e && run >= 0) { emit(run, y, x, y); run = -1; }
    }
    if (run >= 0) emit(run, y, doc_w, y);
    if (y < doc_h) {
      for (int x = 0; x <= doc_w; x++) {
        int l = x > 0 ? b[x - 1] : 0, r = x < doc_w ? b[x] : 0;
        int e = l != r;
        if (e && vs[x] < 0) vs[x] = y;
        if (!e && vs[x] >= 0) { emit(x, vs[x], x, y); vs[x] = -1; }
      }
    }
    u8 *t = a; a = b; b = t;
  }
  for (int x = 0; x <= doc_w; x++)
    if (vs[x] >= 0) emit(x, vs[x], x, doc_h);
  xfree(a);
  xfree(b);
  xfree(vs);
  return ol_n;
}
API(sel_outline_ptr) int *sel_outline_ptr(void) { return ol; }
API(sel_outline_free) void sel_outline_free(void) { outline_free(); }

/* ------------------------------------------------------------------ */
/* Flood fill (magic wand + paint bucket)                              */
/* ------------------------------------------------------------------ */

static const u8 ZERO_PX[4];
static int f_minx, f_miny, f_maxx, f_maxy;

static inline const u8 *layer_px(Layer *L, int x, int y) {
  const u8 *tile = L->tiles[(y / TILE) * tiles_x + x / TILE];
  return tile ? tile + ((y % TILE) * TILE + (x % TILE)) * 4 : ZERO_PX;
}

static inline const u8 *sample_px(Layer *L, int x, int y) {
  return L ? layer_px(L, x, y) : out + ((usize)y * doc_w + x) * 4;
}

static inline int color_match(const u8 *p, const u8 *s, int tol) {
  if (!p[3] && !s[3]) return 1;
  int d = p[0] > s[0] ? p[0] - s[0] : s[0] - p[0];
  int e = p[1] > s[1] ? p[1] - s[1] : s[1] - p[1];
  int f = p[2] > s[2] ? p[2] - s[2] : s[2] - p[2];
  int g = p[3] > s[3] ? p[3] - s[3] : s[3] - p[3];
  int m = d > e ? d : e;
  m = m > f ? m : f;
  m = m > g ? m : g;
  return m <= tol;
}

/* Marks matching pixels 255 in `scratch`. L == NULL samples the composite. */
static int flood_region(Layer *L, int sx, int sy, int tol, int contiguous) {
  __builtin_memset(scratch, 0, (usize)doc_w * (usize)doc_h);
  f_minx = doc_w; f_miny = doc_h; f_maxx = -1; f_maxy = -1;
  if (sx < 0 || sy < 0 || sx >= doc_w || sy >= doc_h) return 0;
  u8 seed[4];
  __builtin_memcpy(seed, sample_px(L, sx, sy), 4);

  if (!contiguous) {
    for (int y = 0; y < doc_h; y++)
      for (int x = 0; x < doc_w; x++)
        if (color_match(sample_px(L, x, y), seed, tol)) {
          scratch[(usize)y * doc_w + x] = 255;
          if (x < f_minx) f_minx = x;
          if (x > f_maxx) f_maxx = x;
          if (y < f_miny) f_miny = y;
          if (y > f_maxy) f_maxy = y;
        }
    return 1;
  }

  int cap = 4096, n = 0;
  int *st = xalloc((usize)cap * 2 * sizeof(int));
  if (!st) return 0;
  st[n * 2] = sx; st[n * 2 + 1] = sy; n++;
#define FREE_AT(x, y) (!scratch[(usize)(y) * doc_w + (x)] && color_match(sample_px(L, (x), (y)), seed, tol))
  while (n) {
    n--;
    int x = st[n * 2], y = st[n * 2 + 1];
    if (!FREE_AT(x, y)) continue;
    int lx = x, rx = x;
    while (lx > 0 && FREE_AT(lx - 1, y)) lx--;
    while (rx < doc_w - 1 && FREE_AT(rx + 1, y)) rx++;
    __builtin_memset(scratch + (usize)y * doc_w + lx, 255, (usize)(rx - lx + 1));
    if (lx < f_minx) f_minx = lx;
    if (rx > f_maxx) f_maxx = rx;
    if (y < f_miny) f_miny = y;
    if (y > f_maxy) f_maxy = y;
    for (int ny = y - 1; ny <= y + 1; ny += 2) {
      if (ny < 0 || ny >= doc_h) continue;
      int prev = 0;
      for (int i = lx; i <= rx; i++) {
        int f = FREE_AT(i, ny);
        if (f && !prev) {
          if (n == cap) {
            int *ns = xalloc((usize)cap * 4 * sizeof(int));
            if (!ns) { xfree(st); return 1; }
            __builtin_memcpy(ns, st, (usize)n * 2 * sizeof(int));
            xfree(st);
            st = ns;
            cap *= 2;
          }
          st[n * 2] = i; st[n * 2 + 1] = ny; n++;
        }
        prev = f;
      }
    }
  }
#undef FREE_AT
  xfree(st);
  return 1;
}

/* merged != 0 samples all visible layers (call after compositing). */
API(sel_wand) void sel_wand(int x, int y, int tol, int contiguous, int merged, int id, int mode) {
  Layer *L = merged ? 0 : get_layer(id);
  if (!merged && !L) return;
  if (!flood_region(L, x, y, tol, contiguous)) return;
  sel_combine(mode);
}

/* ------------------------------------------------------------------ */
/* Painting                                                            */
/* ------------------------------------------------------------------ */

/* Composite a straight-alpha color with coverage a (0..1) over pixel p. */
static inline void paint_over(u8 *p, float cr, float cg, float cb, float a) {
  float da = p[3] * (1.0f / 255.0f);
  float oa = a + da * (1.0f - a);
  if (oa <= 0.0f) return;
  float k = da * (1.0f - a);
  p[0] = to8((cr * a + (p[0] / 255.0f) * k) / oa);
  p[1] = to8((cg * a + (p[1] / 255.0f) * k) / oa);
  p[2] = to8((cb * a + (p[2] / 255.0f) * k) / oa);
  p[3] = to8(oa);
}

/*
 * Sampled brush tips (presets, imported .abr brushes): a grayscale picture stamped instead of a
 * circle. brush_tip_set copies the tip (255 = full paint); tip_dab stamps it centered on (cx, cy),
 * `size` px across its longer side, turned by `angle` radians and squashed to `roundness` (0..1)
 * across, sampled bilinearly. Same color / erase / selection rules as brush_dab.
 */
static float fsin(float x); /* below, with the other libm-free math */
static u8 *tip_px;
static int tip_w, tip_h;

API(brush_tip_set)
int brush_tip_set(const u8 *data, int w, int h) {
  if (tip_px) { xfree(tip_px); tip_px = 0; tip_w = tip_h = 0; }
  if (!data || w <= 0 || h <= 0) return 1;
  tip_px = xalloc((usize)w * h);
  if (!tip_px) return 0;
  __builtin_memcpy(tip_px, data, (usize)w * h);
  tip_w = w; tip_h = h;
  return 1;
}

static inline float tip_sample(float u, float v) { /* u, v in tip pixels; 0 outside */
  u -= 0.5f; v -= 0.5f;
  int x0 = (int)__builtin_floorf(u), y0 = (int)__builtin_floorf(v);
  float fx = u - x0, fy = v - y0, acc = 0.0f;
  for (int j = 0; j < 2; j++) for (int i = 0; i < 2; i++) {
    int x = x0 + i, y = y0 + j;
    if (x < 0 || y < 0 || x >= tip_w || y >= tip_h) continue;
    float wgt = (i ? fx : 1.0f - fx) * (j ? fy : 1.0f - fy);
    acc += wgt * tip_px[(usize)y * tip_w + x];
  }
  return acc * (1.0f / 255.0f);
}

API(tip_dab)
void tip_dab(int id, float cx, float cy, float size, float angle, float roundness, int r, int g, int b,
             float alpha, int erase) {
  Layer *L = get_layer(id);
  if (!L || !tip_px || alpha <= 0 || size < 0.5f) return;
  alpha = clampf(alpha, 0.0f, 1.0f);
  roundness = clampf(roundness, 0.05f, 1.0f);
  float scale = size / (float)imax(tip_w, tip_h);         /* doc px per tip px (along the tip's x) */
  float hw = tip_w * scale * 0.5f, hh = tip_h * scale * roundness * 0.5f;
  float reach = __builtin_sqrtf(hw * hw + hh * hh) + 1.0f;
  int x0 = imax((int)(cx - reach), 0), y0 = imax((int)(cy - reach), 0);
  int x1 = imin((int)(cx + reach) + 1, doc_w), y1 = imin((int)(cy + reach) + 1, doc_h);
  if (x0 >= x1 || y0 >= y1) return;
  float ca = fsin(angle + 1.57079632f), sa = fsin(angle);
  float inv = 1.0f / scale, invr = 1.0f / (scale * roundness);
  float cr = r / 255.0f, cg = g / 255.0f, cb = b / 255.0f;

  for (int ty = y0 / TILE; ty <= (y1 - 1) / TILE; ty++) {
    for (int tx = x0 / TILE; tx <= (x1 - 1) / TILE; tx++) {
      int t = ty * tiles_x + tx;
      const u8 *mt = mask[t];
      if (mask_live && !mt) continue;
      if (erase && !L->tiles[t]) continue;
      u8 *tile = writable(id, t, !erase);
      if (!tile) continue;
      dirty[t] = 1;
      int px0 = tx * TILE, py0 = ty * TILE;
      int ax = imax(x0, px0), ay = imax(y0, py0);
      int bx = imin(x1, px0 + TILE), by = imin(y1, py0 + TILE);
      for (int y = ay; y < by; y++) {
        float dy = y + 0.5f - cy;
        u8 *row = tile + ((y - py0) * TILE) * 4;
        const u8 *mrow = mt ? mt + (y - py0) * TILE : 0;
        for (int x = ax; x < bx; x++) {
          float dx = x + 0.5f - cx;
          /* into the tip's own frame: turn back by the angle, undo the squash and the scale */
          float u = (dx * ca + dy * sa) * inv + tip_w * 0.5f;
          float v = (-dx * sa + dy * ca) * invr + tip_h * 0.5f;
          if (u < -1 || v < -1 || u > tip_w + 1 || v > tip_h + 1) continue;
          float a = alpha * tip_sample(u, v);
          if (mrow) a *= mrow[x - px0] * (1.0f / 255.0f);
          if (a <= 0.002f) continue;
          u8 *p = row + (x - px0) * 4;
          if (erase) p[3] = to8(p[3] / 255.0f * (1.0f - a));
          else paint_over(p, cr, cg, cb, a);
        }
      }
    }
  }
}

/*
 * One round brush dab. hardness 0..1, alpha 0..1 (flow).
 * erase != 0 removes alpha instead of painting color. Respects the selection.
 */
API(brush_dab)
void brush_dab(int id, float cx, float cy, float radius, float hardness, int r, int g, int b,
               float alpha, int erase) {
  Layer *L = get_layer(id);
  if (!L || alpha <= 0) return;
  if (radius < 0.5f) radius = 0.5f;
  hardness = clampf(hardness, 0.0f, 1.0f);
  alpha = clampf(alpha, 0.0f, 1.0f);

  int x0 = (int)(cx - radius - 1), y0 = (int)(cy - radius - 1);
  int x1 = (int)(cx + radius + 2), y1 = (int)(cy + radius + 2);
  x0 = imax(x0, 0); y0 = imax(y0, 0);
  x1 = imin(x1, doc_w); y1 = imin(y1, doc_h);
  if (x0 >= x1 || y0 >= y1) return;

  float inner = radius * hardness;
  float ring = radius - inner;
  float cr = r / 255.0f, cg = g / 255.0f, cb = b / 255.0f;

  for (int ty = y0 / TILE; ty <= (y1 - 1) / TILE; ty++) {
    for (int tx = x0 / TILE; tx <= (x1 - 1) / TILE; tx++) {
      int t = ty * tiles_x + tx;
      const u8 *mt = mask[t];
      if (mask_live && !mt) continue;
      if (erase && !L->tiles[t]) continue;
      u8 *tile = writable(id, t, !erase);
      if (!tile) continue;
      dirty[t] = 1;

      int px0 = tx * TILE, py0 = ty * TILE;
      int ax = imax(x0, px0), ay = imax(y0, py0);
      int bx = imin(x1, px0 + TILE), by = imin(y1, py0 + TILE);

      for (int y = ay; y < by; y++) {
        float dy = y + 0.5f - cy;
        u8 *row = tile + ((y - py0) * TILE) * 4;
        const u8 *mrow = mt ? mt + (y - py0) * TILE : 0;
        for (int x = ax; x < bx; x++) {
          float dx = x + 0.5f - cx;
          float d = __builtin_sqrtf(dx * dx + dy * dy);
          float edge = clampf(radius + 0.5f - d, 0.0f, 1.0f); /* anti-aliased rim */
          if (edge <= 0) continue;
          float f = 1.0f;
          if (ring > 0.0001f && d > inner) {
            float u = clampf((d - inner) / ring, 0.0f, 1.0f);
            f = 1.0f - u * u * (3.0f - 2.0f * u);
          }
          float a = alpha * f * edge;
          if (mrow) a *= mrow[x - px0] * (1.0f / 255.0f);
          if (a <= 0.0f) continue;

          u8 *p = row + (x - px0) * 4;
          if (erase) p[3] = to8(p[3] / 255.0f * (1.0f - a));
          else paint_over(p, cr, cg, cb, a);
        }
      }
    }
  }
}

/*
 * Blur tool dab: softens pixels under a round brush. Each dab blends the pixels
 * toward a small box blur of their neighbourhood (premultiplied, so soft edges
 * against transparency don't go dark). strength 0..1. Respects the selection.
 */
API(blur_dab)
void blur_dab(int id, float cx, float cy, float radius, float hardness, float strength) {
  Layer *L = get_layer(id);
  if (!L || strength <= 0.0f) return;
  if (radius < 0.5f) radius = 0.5f;
  hardness = clampf(hardness, 0.0f, 1.0f);
  strength = clampf(strength, 0.0f, 1.0f);
  int kr = (int)(radius / 10.0f + 0.5f); /* kernel radius grows a little with brush size */
  kr = kr < 1 ? 1 : (kr > 4 ? 4 : kr);

  int x0 = imax((int)(cx - radius - 1), 0), y0 = imax((int)(cy - radius - 1), 0);
  int x1 = imin((int)(cx + radius + 2), doc_w), y1 = imin((int)(cy + radius + 2), doc_h);
  if (x0 >= x1 || y0 >= y1) return;

  /* Snapshot the neighbourhood (dab box + kernel apron) as premultiplied floats. */
  int sx0 = imax(x0 - kr, 0), sy0 = imax(y0 - kr, 0);
  int sx1 = imin(x1 + kr, doc_w), sy1 = imin(y1 + kr, doc_h);
  int sw = sx1 - sx0, sh = sy1 - sy0;
  float *A = xalloc((usize)sw * sh * 4 * sizeof(float));
  float *B = xalloc((usize)sw * sh * 4 * sizeof(float));
  if (!A || !B) { xfree(A); xfree(B); return; }
  int any = 0;
  for (int y = 0; y < sh; y++)
    for (int x = 0; x < sw; x++) {
      const u8 *p = layer_px(L, sx0 + x, sy0 + y);
      float a = p[3] * (1.0f / 255.0f);
      float *q = A + ((usize)y * sw + x) * 4;
      q[0] = p[0] * a; q[1] = p[1] * a; q[2] = p[2] * a; q[3] = p[3];
      any |= p[3];
    }
  if (!any) { xfree(A); xfree(B); return; }

  /* Separable box blur A -> B (horizontal) -> A (vertical), edges clamped. */
  float inv = 1.0f / (2 * kr + 1);
  for (int y = 0; y < sh; y++)
    for (int x = 0; x < sw; x++)
      for (int c = 0; c < 4; c++) {
        float s = 0;
        for (int k = -kr; k <= kr; k++) s += A[((usize)y * sw + imin(imax(x + k, 0), sw - 1)) * 4 + c];
        B[((usize)y * sw + x) * 4 + c] = s * inv;
      }
  for (int y = 0; y < sh; y++)
    for (int x = 0; x < sw; x++)
      for (int c = 0; c < 4; c++) {
        float s = 0;
        for (int k = -kr; k <= kr; k++) s += B[((usize)imin(imax(y + k, 0), sh - 1) * sw + x) * 4 + c];
        A[((usize)y * sw + x) * 4 + c] = s * inv;
      }

  float inner = radius * hardness, ring = radius - inner;
  for (int ty = y0 / TILE; ty <= (y1 - 1) / TILE; ty++)
    for (int tx = x0 / TILE; tx <= (x1 - 1) / TILE; tx++) {
      int t = ty * tiles_x + tx;
      const u8 *mt = mask[t];
      if (mask_live && !mt) continue;
      int px0 = tx * TILE, py0 = ty * TILE;
      int ax = imax(x0, px0), ay = imax(y0, py0), bx = imin(x1, px0 + TILE), by = imin(y1, py0 + TILE);
      if (!L->tiles[t]) { /* only allocate if the blur actually spreads into this empty tile */
        int spread = 0;
        for (int y = ay; y < by && !spread; y++)
          for (int x = ax; x < bx; x++)
            if (A[((usize)(y - sy0) * sw + (x - sx0)) * 4 + 3] >= 0.5f) { spread = 1; break; }
        if (!spread) continue;
      }
      u8 *tile = writable(id, t, 1);
      if (!tile) break;
      dirty[t] = 1;
      for (int y = ay; y < by; y++) {
        float dy = y + 0.5f - cy;
        for (int x = ax; x < bx; x++) {
          float dx = x + 0.5f - cx;
          float d = __builtin_sqrtf(dx * dx + dy * dy);
          float f = clampf(radius + 0.5f - d, 0.0f, 1.0f);
          if (f <= 0.0f) continue;
          if (ring > 0.0001f && d > inner) {
            float u = clampf((d - inner) / ring, 0.0f, 1.0f);
            f *= 1.0f - u * u * (3.0f - 2.0f * u);
          }
          int li = (y - py0) * TILE + (x - px0);
          if (mt) f *= mt[li] * (1.0f / 255.0f);
          f *= strength;
          if (f <= 0.0f) continue;
          u8 *p = tile + li * 4;
          const float *b = A + ((usize)(y - sy0) * sw + (x - sx0)) * 4;
          float oa = p[3] * (1.0f / 255.0f);
          float na = p[3] + (b[3] - p[3]) * f; /* 0..255 */
          if (na < 0.5f) { p[3] = 0; continue; }
          for (int c = 0; c < 3; c++) {
            float pm = p[c] * oa + (b[c] - p[c] * oa) * f; /* premultiplied, 0..255 */
            p[c] = clamp8((int)(pm * 255.0f / na + 0.5f));
          }
          p[3] = clamp8((int)(na + 0.5f));
        }
      }
    }
  xfree(A);
  xfree(B);
}

/* Fill the layer (or just the selection) with a color. */
API(layer_fill) void layer_fill(int id, int r, int g, int b, int a) {
  Layer *L = get_layer(id);
  if (!L) return;
  float cr = r / 255.0f, cg = g / 255.0f, cb = b / 255.0f, ca = a / 255.0f;
  for (int t = 0; t < tile_count; t++) {
    const u8 *mt = mask[t];
    if (mask_live && !mt) continue;
    u8 *tile = writable(id, t, 1);
    if (!tile) return;
    int x0, y0, w, h;
    tile_extent(t, &x0, &y0, &w, &h);
    for (int y = 0; y < h; y++) {
      u8 *p = tile + y * TILE * 4;
      for (int x = 0; x < w; x++, p += 4) {
        if (!mask_live) {
          p[0] = (u8)r; p[1] = (u8)g; p[2] = (u8)b; p[3] = (u8)a;
        } else {
          float m = mt[y * TILE + x] * (1.0f / 255.0f);
          if (m > 0.0f) paint_over(p, cr, cg, cb, ca * m);
        }
      }
    }
    dirty[t] = 1;
  }
}

/* Clear the layer (or just the selection) to transparent. */
API(layer_clear) void layer_clear(int id) {
  Layer *L = get_layer(id);
  if (!L) return;
  for (int t = 0; t < tile_count; t++) {
    if (!L->tiles[t]) continue;
    if (!mask_live) {
      retire(id, t, L->tiles[t]);
      L->tiles[t] = 0;
      dirty[t] = 1;
      continue;
    }
    const u8 *mt = mask[t];
    if (!mt) continue;
    u8 *tile = writable(id, t, 0);
    int x0, y0, w, h;
    tile_extent(t, &x0, &y0, &w, &h);
    for (int y = 0; y < h; y++)
      for (int x = 0; x < w; x++) {
        u8 *p = tile + (y * TILE + x) * 4;
        p[3] = (u8)((p[3] * (255 - mt[y * TILE + x]) + 127) / 255);
      }
    dirty[t] = 1;
  }
}

/* Paint bucket: flood from (x, y) and fill the matching area with a color. */
/* Premultiplied distance between two straight RGBA pixels (0..~510). */
static inline float pm_dist(const u8 *p, const u8 *q) {
  float pa = p[3] * (1.0f / 255.0f), qa = q[3] * (1.0f / 255.0f), s = 0;
  for (int c = 0; c < 3; c++) { float d = p[c] * pa - q[c] * qa; s += d * d; }
  float d = (float)p[3] - q[3];
  return __builtin_sqrtf(s + d * d);
}

/*
 * Anti-aliased edge of a bucket fill. The soft rim of an outline is a mix of the
 * color that was clicked (S) and the outline color: p = S(1-a) + O a (premultiplied).
 * Stepping outward from the fill, each rim pixel's share of S, 1-a = 1 - |p-S| / |O-S|,
 * is swapped for the fill color, so the fill meets the line with no light seam.
 * scratch: 255 = filled; rim pixels get ring numbers 1..AA_RINGS.
 */
#define AA_RINGS 4
static void bucket_aa_edge(int id, Layer *src, const u8 *seed, int merged, float cr, float cg, float cb, float alpha) {
  int x0 = imax(0, f_minx - AA_RINGS), y0 = imax(0, f_miny - AA_RINGS);
  int x1 = imin(doc_w - 1, f_maxx + AA_RINGS), y1 = imin(doc_h - 1, f_maxy + AA_RINGS);
  int bw = x1 - x0 + 1, bh = y1 - y0 + 1;
  float *dist = xalloc((usize)bw * bh * sizeof(float));
  if (!dist) return;
  /* how far each pixel is from the clicked color */
  for (int y = y0; y <= y1; y++)
    for (int x = x0; x <= x1; x++) dist[(usize)(y - y0) * bw + (x - x0)] = pm_dist(sample_px(src, x, y), seed);
  float spm[4] = {seed[0] * seed[3] / 255.0f, seed[1] * seed[3] / 255.0f, seed[2] * seed[3] / 255.0f, (float)seed[3]};
  /* the fill color painted over the seed color at the fill opacity, premultiplied */
  float fpm[4] = {cr * 255.0f * alpha + spm[0] * (1 - alpha), cg * 255.0f * alpha + spm[1] * (1 - alpha),
                  cb * 255.0f * alpha + spm[2] * (1 - alpha), 255.0f * alpha + spm[3] * (1 - alpha)};
  for (int ring = 1; ring <= AA_RINGS; ring++) {
    int added = 0;
    for (int y = y0; y <= y1; y++)
      for (int x = x0; x <= x1; x++) {
        usize si = (usize)y * doc_w + x;
        if (scratch[si]) continue;
        float dp = dist[(usize)(y - y0) * bw + (x - x0)];
        /* next to the fill (or the previous ring), and getting further from S: still on the rim */
        float from = 1e30f;
        for (int j = -1; j <= 1; j++)
          for (int i = -1; i <= 1; i++) {
            int X = x + i, Y = y + j;
            if ((!i && !j) || X < x0 || Y < y0 || X > x1 || Y > y1) continue;
            u8 v = scratch[(usize)Y * doc_w + X];
            if (v == 255 || (ring > 1 && v == ring - 1)) {
              float dn = v == 255 ? 0.0f : dist[(usize)(Y - y0) * bw + (X - x0)];
              if (dn < from) from = dn;
            }
          }
        if (from > 1e29f || dp + 1.0f < from) continue;
        /* the outline color: the pixel farthest from S nearby (not filled) */
        float dO = 0;
        for (int j = -3; j <= 3; j++)
          for (int i = -3; i <= 3; i++) {
            int X = x + i, Y = y + j;
            if (X < x0 || Y < y0 || X > x1 || Y > y1 || scratch[(usize)Y * doc_w + X] == 255) continue;
            float d = dist[(usize)(Y - y0) * bw + (X - x0)];
            if (d > dO) dO = d;
          }
        if (dO < 8.0f) continue;
        float c = 1.0f - dp / dO; /* share of the clicked color in this pixel */
        if (c <= 0.01f) continue;
        scratch[si] = (u8)ring;
        added++;
        int t = (y / TILE) * tiles_x + x / TILE;
        const u8 *mt = mask[t];
        int li = (y % TILE) * TILE + (x % TILE);
        if (mask_live && !mt) continue;
        if (mt) c *= mt[li] * (1.0f / 255.0f);
        if (c <= 0) continue;
        u8 *tile = writable(id, t, 1);
        if (!tile) { xfree(dist); return; }
        u8 *q = tile + li * 4;
        if (merged) { /* sampled from the image, painted on a layer: blend the fill in by coverage */
          paint_over(q, cr, cg, cb, c * alpha);
        } else {      /* swap exactly the clicked color's share for the fill color */
          float qa = q[3] / 255.0f;
          float o[4] = {q[0] * qa, q[1] * qa, q[2] * qa, (float)q[3]};
          for (int k = 0; k < 4; k++) o[k] += c * (fpm[k] - spm[k]);
          float na = clampf(o[3], 0, 255);
          if (na < 0.5f) { q[0] = q[1] = q[2] = q[3] = 0; }
          else {
            for (int k = 0; k < 3; k++) q[k] = clamp8((int)(o[k] * 255.0f / na + 0.5f));
            q[3] = clamp8((int)(na + 0.5f));
          }
        }
        dirty[t] = 1;
      }
    if (!added) break;
  }
  xfree(dist);
}

API(bucket_fill)
void bucket_fill(int id, int x, int y, int tol, int contiguous, int merged, int r, int g, int b, float alpha, int aa) {
  Layer *L = get_layer(id);
  if (!L) return;
  u8 seed[4] = {0, 0, 0, 0};
  if (x >= 0 && y >= 0 && x < doc_w && y < doc_h) __builtin_memcpy(seed, sample_px(merged ? 0 : L, x, y), 4);
  if (!flood_region(merged ? 0 : L, x, y, tol, contiguous) || f_maxx < 0) return;
  float cr = r / 255.0f, cg = g / 255.0f, cb = b / 255.0f;
  alpha = clampf(alpha, 0.0f, 1.0f);
  for (int ty = f_miny / TILE; ty <= f_maxy / TILE; ty++)
    for (int tx = f_minx / TILE; tx <= f_maxx / TILE; tx++) {
      int t = ty * tiles_x + tx;
      const u8 *mt = mask[t];
      if (mask_live && !mt) continue;
      int x0, y0, w, h;
      tile_extent(t, &x0, &y0, &w, &h);
      int any = 0;
      for (int yy = 0; yy < h && !any; yy++) {
        const u8 *s = scratch + (usize)(y0 + yy) * doc_w + x0;
        for (int xx = 0; xx < w; xx++)
          if (s[xx]) { any = 1; break; }
      }
      if (!any) continue;
      u8 *tile = writable(id, t, 1);
      if (!tile) return;
      for (int yy = 0; yy < h; yy++) {
        const u8 *s = scratch + (usize)(y0 + yy) * doc_w + x0;
        for (int xx = 0; xx < w; xx++) {
          if (!s[xx]) continue;
          float a = alpha;
          if (mt) a *= mt[yy * TILE + xx] * (1.0f / 255.0f);
          if (a > 0.0f) paint_over(tile + (yy * TILE + xx) * 4, cr, cg, cb, a);
        }
      }
      dirty[t] = 1;
    }
  if (aa) bucket_aa_edge(id, merged ? 0 : L, seed, merged, cr, cg, cb, alpha);
}

/* Copy straight RGBA8 pixels (w*h*4 at src) into a layer at (x, y). */
API(layer_write_rect) void layer_write_rect(int id, int x, int y, int w, int h, const u8 *src) {
  Layer *L = get_layer(id);
  if (!L) return;
  int x0 = imax(x, 0), y0 = imax(y, 0);
  int x1 = imin(x + w, doc_w), y1 = imin(y + h, doc_h);
  if (x0 >= x1 || y0 >= y1) return;
  for (int ty = y0 / TILE; ty <= (y1 - 1) / TILE; ty++) {
    for (int tx = x0 / TILE; tx <= (x1 - 1) / TILE; tx++) {
      int t = ty * tiles_x + tx;
      int px0 = tx * TILE, py0 = ty * TILE;
      int ax = imax(x0, px0), ay = imax(y0, py0);
      int bx = imin(x1, px0 + TILE), by = imin(y1, py0 + TILE);

      /* Don't allocate tiles for fully transparent source regions. */
      if (!L->tiles[t]) {
        int any = 0;
        for (int yy = ay; yy < by && !any; yy++)
          for (int xx = ax; xx < bx; xx++)
            if (src[((yy - y) * w + (xx - x)) * 4 + 3]) { any = 1; break; }
        if (!any) continue;
      }
      u8 *tile = writable(id, t, 1);
      if (!tile) return;
      for (int yy = ay; yy < by; yy++)
        __builtin_memcpy(tile + ((yy - py0) * TILE + (ax - px0)) * 4,
                         src + ((yy - y) * w + (ax - x)) * 4, (usize)(bx - ax) * 4);
      dirty[t] = 1;
    }
  }
}

/* Downscaled thumbnail of one layer into dst (tw*th*4): averages a 4x4 grid of
   samples per output pixel (premultiplied), so thin strokes still show up. */
API(layer_thumb) void layer_thumb(int id, u8 *dst, int tw, int th) {
  Layer *L = get_layer(id);
  if (!L || tw < 1 || th < 1) return;
  const int S = 4;
  for (int y = 0; y < th; y++) {
    for (int x = 0; x < tw; x++) {
      float r = 0, g = 0, b = 0, a = 0;
      for (int j = 0; j < S; j++) {
        int sy = (int)((((u64)y * S + j) * 2 + 1) * (u64)doc_h / ((u64)th * S * 2));
        for (int i = 0; i < S; i++) {
          int sx = (int)((((u64)x * S + i) * 2 + 1) * (u64)doc_w / ((u64)tw * S * 2));
          const u8 *p = layer_px(L, sx, sy);
          if (!p[3]) continue;
          float pa = p[3];
          r += p[0] * pa; g += p[1] * pa; b += p[2] * pa; a += pa;
        }
      }
      u8 *o = dst + (y * tw + x) * 4;
      if (a <= 0) { o[0] = o[1] = o[2] = o[3] = 0; continue; }
      o[0] = (u8)(r / a + 0.5f); o[1] = (u8)(g / a + 0.5f); o[2] = (u8)(b / a + 0.5f);
      o[3] = (u8)(a / (S * S) + 0.5f);
    }
  }
}

/* ------------------------------------------------------------------ */
/* Moving pixels                                                       */
/* ------------------------------------------------------------------ */

/* Preview offset while dragging; only the affected tiles get recomposited. */
API(layer_set_offset) void layer_set_offset(int id, int ox, int oy) {
  Layer *L = get_layer(id);
  if (!L || (L->ox == ox && L->oy == oy)) return;
  mark_layer_dirty(L);
  L->ox = ox;
  L->oy = oy;
  mark_layer_dirty(L);
}

/* Shift a layer's mask by (dx, dy); uncovered areas take the fill value. */
static void shift_layer_mask(int id, int dx, int dy) {
  Layer *L = &layers[id];
  u8 **next = xcalloc((usize)tile_count * sizeof(u8 *));
  if (!next) return;
  for (int t = 0; t < tile_count; t++) {
    gather_fill(L->lm, t, dx, dy, gmtmp, L->lm_fill);
    int same = 1;
    for (int i = 0; i < MTILE_BYTES && same; i++) same = gmtmp[i] == L->lm_fill;
    if (same) continue;
    next[t] = mtile_alloc();
    if (next[t]) __builtin_memcpy(next[t], gmtmp, MTILE_BYTES);
  }
  for (int t = 0; t < tile_count; t++) {
    u8 *old = L->lm[t];
    if (!old && !next[t]) continue;
    L->lm[t] = next[t];
    if (old) retire(LMID(id), t, old);
    else if (rec && L->lmt[t] != gen && push_entry(LMID(id), t, 0)) L->lmt[t] = gen;
    dirty[t] = 1;
  }
  xfree(next);
}

/* Bake the offset into the layer's tiles (recorded for undo). Pixels pushed
   outside the canvas are cropped. */
API(layer_commit_offset) void layer_commit_offset(int id) {
  Layer *L = get_layer(id);
  if (!L || (!L->ox && !L->oy)) return;
  mark_layer_dirty(L);
  u8 **next = xcalloc((usize)tile_count * sizeof(u8 *));
  if (!next) return;
  for (int t = 0; t < tile_count; t++) {
    if (!gather(L->tiles, 4, t, L->ox, L->oy, gtmp)) continue;
    if (tile_is_empty(gtmp, TILE_BYTES, 4)) continue;
    next[t] = tile_alloc();
    if (next[t]) __builtin_memcpy(next[t], gtmp, TILE_BYTES);
  }
  for (int t = 0; t < tile_count; t++) {
    u8 *old = L->tiles[t];
    if (!old && !next[t]) continue;
    L->tiles[t] = next[t];
    if (old) retire(id, t, old);
    else if (rec && L->touched[t] != gen && push_entry(id, t, 0)) L->touched[t] = gen;
  }
  xfree(next);
  if (L->lm_has) shift_layer_mask(id, L->ox, L->oy);
  L->ox = L->oy = 0;
  mark_layer_dirty(L);
}

/*
 * Copy the selected pixels of `src` onto the (empty) layer `dst`. With cut != 0
 * they are also removed from src (recorded for undo). dst is written directly:
 * it's either a temporary float layer or a brand-new layer whose existence is
 * tracked by the UI's layer history.
 */
API(sel_extract) void sel_extract(int src, int dst, int cut) {
  Layer *S = get_layer(src), *F = get_layer(dst);
  if (!S || !F || !mask_live) return;
  F->ver++;
  for (int t = 0; t < tile_count; t++) {
    const u8 *mt = mask[t];
    if (!mt || !S->tiles[t]) continue;
    u8 *s = cut ? writable(src, t, 0) : S->tiles[t];
    u8 *f = F->tiles[t] ? F->tiles[t] : (F->tiles[t] = tile_alloc_zero());
    if (!s || !f) return;
    int x0, y0, w, h;
    tile_extent(t, &x0, &y0, &w, &h);
    for (int y = 0; y < h; y++)
      for (int x = 0; x < w; x++) {
        int i = y * TILE + x;
        int m = mt[i];
        if (!m) continue;
        u8 *sp = s + i * 4, *fp = f + i * 4;
        fp[0] = sp[0]; fp[1] = sp[1]; fp[2] = sp[2];
        fp[3] = (u8)((sp[3] * m + 127) / 255);
        if (cut) sp[3] = (u8)((sp[3] * (255 - m) + 127) / 255);
      }
    dirty[t] = 1;
  }
}

/* Move the selected pixels of `src` onto the empty layer F (cut). */
API(float_cut) void float_cut(int src, int fid) { sel_extract(src, fid, 1); }

/* ------------------------------------------------------------------ */
/* Bounds, reading pixels, transforms                                  */
/* ------------------------------------------------------------------ */

static int bounds_out[4];
API(bounds_ptr) int *bounds_ptr(void) { return bounds_out; }

/* Bounding box of non-zero bytes at stride `bpp` (alpha / mask) across a tile set. */
static int tiles_bounds(u8 **tiles, int bpp) {
  int minx = doc_w, miny = doc_h, maxx = -1, maxy = -1;
  for (int t = 0; t < tile_count; t++) {
    const u8 *tile = tiles[t];
    if (!tile) continue;
    int x0, y0, w, h;
    tile_extent(t, &x0, &y0, &w, &h);
    for (int y = 0; y < h; y++) {
      const u8 *row = tile + (usize)y * TILE * bpp + (bpp - 1);
      int first = -1, last = -1;
      for (int x = 0; x < w; x++)
        if (row[x * bpp]) { if (first < 0) first = x; last = x; }
      if (first < 0) continue;
      minx = imin(minx, x0 + first); maxx = imax(maxx, x0 + last);
      miny = imin(miny, y0 + y); maxy = imax(maxy, y0 + y);
    }
  }
  if (maxx < 0) return 0;
  bounds_out[0] = minx; bounds_out[1] = miny;
  bounds_out[2] = maxx - minx + 1; bounds_out[3] = maxy - miny + 1;
  return 1;
}

API(layer_bounds) int layer_bounds(int id) {
  Layer *L = get_layer(id);
  return L ? tiles_bounds(L->tiles, 4) : 0;
}
API(sel_bounds) int sel_bounds(void) { return mask_live ? tiles_bounds(mask, 1) : 0; }

/* Copy straight RGBA from a layer (id >= 0) or the composite (id < 0) into dst.
   masked != 0 multiplies alpha by the selection. Outside the canvas reads as transparent. */
API(read_rect) void read_rect(int id, int x, int y, int w, int h, u8 *dst, int masked) {
  Layer *L = id >= 0 ? get_layer(id) : 0;
  if (id >= 0 && !L) return;
  for (int yy = 0; yy < h; yy++)
    for (int xx = 0; xx < w; xx++) {
      int X = x + xx, Y = y + yy;
      u8 *o = dst + ((usize)yy * w + xx) * 4;
      if (X < 0 || Y < 0 || X >= doc_w || Y >= doc_h) { o[0] = o[1] = o[2] = o[3] = 0; continue; }
      const u8 *p = L ? layer_px(L, X, Y) : out + ((usize)Y * doc_w + X) * 4;
      o[0] = p[0]; o[1] = p[1]; o[2] = p[2]; o[3] = p[3];
      if (masked && mask_live) {
        const u8 *mt = mask[(Y / TILE) * tiles_x + X / TILE];
        int m = mt ? mt[(Y % TILE) * TILE + (X % TILE)] : 0;
        o[3] = (u8)((o[3] * m + 127) / 255);
      }
    }
}

/* Bilinear sample (pixel centers at +0.5), premultiplied result in o[0..3] (alpha 0..255). */
static inline void sample_bilinear(Layer *L, float x, float y, float *o) {
  x -= 0.5f;
  y -= 0.5f;
  float flx = __builtin_floorf(x), fly = __builtin_floorf(y);
  int x0 = (int)flx, y0 = (int)fly;
  float fx = x - flx, fy = y - fly;
  o[0] = o[1] = o[2] = o[3] = 0.0f;
  for (int j = 0; j < 2; j++) {
    int Y = y0 + j;
    if (Y < 0 || Y >= doc_h) continue;
    float wy = j ? fy : 1.0f - fy;
    for (int i = 0; i < 2; i++) {
      int X = x0 + i;
      if (X < 0 || X >= doc_w) continue;
      const u8 *p = layer_px(L, X, Y);
      if (!p[3]) continue;
      float a = p[3] * wy * (i ? fx : 1.0f - fx);
      o[0] += p[0] * a; o[1] += p[1] * a; o[2] += p[2] * a; o[3] += a;
    }
  }
}

/*
 * General transforms. Every resampling transform below maps each destination sample back to
 * the source through the current mapping, set beforehand with one of:
 *   xf_matrix(m)   3x3 inverse (document -> source), row-major:
 *                  sx = (m0 x + m1 y + m2) / w, sy = (m3 x + m4 y + m5) / w, w = m6 x + m7 y + m8
 *                  (affine when m6 = m7 = 0, m8 = 1; perspective / distort otherwise)
 *   xf_mesh(p, n)  a warp: (n+1)^2 destination points of an n x n grid laid evenly over the
 *                  source box; each grid cell is two triangles mapped affinely.
 */
#define XF_NONE (-1e30f)
static float xf_m[9] = {1, 0, 0, 0, 1, 0, 0, 0, 1};
static int xf_n = 0;               /* mesh cells per side; 0 = matrix mode */
static float *xf_pts = 0;          /* (n+1)^2 destination points, x y */
static float xf_sb[4];             /* source box of the mesh: x, y, w, h */
static int *xf_bin_start = 0, *xf_bin = 0; /* triangles touching each tile (CSR) */

static void xf_free_mesh(void) {
  if (xf_pts) xfree(xf_pts);
  if (xf_bin_start) xfree(xf_bin_start);
  if (xf_bin) xfree(xf_bin);
  xf_pts = 0; xf_bin_start = 0; xf_bin = 0; xf_n = 0;
}

API(xf_matrix) void xf_matrix(const float *m) {
  xf_free_mesh();
  for (int i = 0; i < 9; i++) xf_m[i] = m[i];
}

/* Triangle k of the mesh: its three grid vertex indices. */
static inline void xf_tri(int k, int *a, int *b, int *c) {
  int n = xf_n, cell = k >> 1, cx = cell % n, cy = cell / n, w = n + 1;
  int v00 = cy * w + cx, v10 = v00 + 1, v01 = v00 + w, v11 = v01 + 1;
  if (k & 1) { *a = v10; *b = v11; *c = v01; } else { *a = v00; *b = v10; *c = v01; }
}

API(xf_mesh) int xf_mesh(const float *pts, int n, const int *sbox) {
  xf_free_mesh();
  if (n < 1 || n > 256) return 0;
  usize np = (usize)(n + 1) * (n + 1);
  xf_pts = xalloc(np * 2 * sizeof(float));
  xf_bin_start = xcalloc((usize)(tile_count + 1) * sizeof(int));
  if (!xf_pts || !xf_bin_start) { xf_free_mesh(); return 0; }
  __builtin_memcpy(xf_pts, pts, np * 2 * sizeof(float));
  xf_n = n;
  for (int i = 0; i < 4; i++) xf_sb[i] = (float)sbox[i];
  int ntri = 2 * n * n, total = 0;
  for (int pass = 0; pass < 2; pass++) {
    int *fill = 0;
    if (pass) {
      for (int t = 0, run = 0; t <= tile_count; t++) { int c = xf_bin_start[t]; xf_bin_start[t] = run; run += c; }
      xf_bin = xalloc((usize)(total ? total : 1) * sizeof(int));
      fill = xcalloc((usize)tile_count * sizeof(int));
      if (!xf_bin || !fill) { if (fill) xfree(fill); xf_free_mesh(); return 0; }
    }
    for (int k = 0; k < ntri; k++) {
      int a, b, c;
      xf_tri(k, &a, &b, &c);
      float x0 = xmin(xf_pts[a * 2], xmin(xf_pts[b * 2], xf_pts[c * 2]));
      float x1 = xmax(xf_pts[a * 2], xmax(xf_pts[b * 2], xf_pts[c * 2]));
      float y0 = xmin(xf_pts[a * 2 + 1], xmin(xf_pts[b * 2 + 1], xf_pts[c * 2 + 1]));
      float y1 = xmax(xf_pts[a * 2 + 1], xmax(xf_pts[b * 2 + 1], xf_pts[c * 2 + 1]));
      if (x1 < 0 || y1 < 0 || x0 >= doc_w || y0 >= doc_h) continue;
      int tx0 = imax(0, (int)x0 / TILE), tx1 = imin(tiles_x - 1, (int)x1 / TILE);
      int ty0 = imax(0, (int)y0 / TILE), ty1 = imin(tiles_y - 1, (int)y1 / TILE);
      for (int ty = ty0; ty <= ty1; ty++)
        for (int tx = tx0; tx <= tx1; tx++) {
          int t = ty * tiles_x + tx;
          if (!pass) { xf_bin_start[t]++; total++; }
          else xf_bin[xf_bin_start[t] + fill[t]++] = k;
        }
    }
    if (pass) xfree(fill);
  }
  return 1;
}

/* Source coordinates of the ss x ss samples of every pixel in [ax,ex) x [ay,ey) (inside one tile).
   Sample (x, y, i, j) is at index ((y-ay)*ss + j) * W + (x-ax)*ss + i, W = (ex-ax)*ss. XF_NONE = no source. */
static void xf_coords(int ax, int ay, int ex, int ey, int ss, float *CX, float *CY) {
  int W = (ex - ax) * ss, H = (ey - ay) * ss;
  if (!xf_n) {
    const float *m = xf_m;
    for (int r = 0; r < H; r++) {
      float dy = ay + (r + 0.5f) / ss;
      for (int c = 0; c < W; c++) {
        float dx = ax + (c + 0.5f) / ss;
        float w = m[6] * dx + m[7] * dy + m[8];
        int i = r * W + c;
        if (w <= 1e-6f) { CX[i] = CY[i] = XF_NONE; continue; }
        float iw = 1.0f / w;
        CX[i] = (m[0] * dx + m[1] * dy + m[2]) * iw;
        CY[i] = (m[3] * dx + m[4] * dy + m[5]) * iw;
      }
    }
    return;
  }
  for (int i = 0; i < W * H; i++) CX[i] = CY[i] = XF_NONE;
  int t = (ay / TILE) * tiles_x + ax / TILE;
  float cw = xf_sb[2] / xf_n, ch = xf_sb[3] / xf_n;
  for (int q = xf_bin_start[t]; q < xf_bin_start[t + 1]; q++) {
    int k = xf_bin[q], a, b, c;
    xf_tri(k, &a, &b, &c);
    float px0 = xf_pts[a * 2], py0 = xf_pts[a * 2 + 1];
    float e1x = xf_pts[b * 2] - px0, e1y = xf_pts[b * 2 + 1] - py0;
    float e2x = xf_pts[c * 2] - px0, e2y = xf_pts[c * 2 + 1] - py0;
    float det = e1x * e2y - e1y * e2x;
    if (__builtin_fabsf(det) < 1e-9f) continue;
    float idet = 1.0f / det;
    int w1 = xf_n + 1;
    float s0x = xf_sb[0] + (a % w1) * cw, s0y = xf_sb[1] + (a / w1) * ch;
    float s1x = xf_sb[0] + (b % w1) * cw - s0x, s1y = xf_sb[1] + (b / w1) * ch - s0y;
    float s2x = xf_sb[0] + (c % w1) * cw - s0x, s2y = xf_sb[1] + (c / w1) * ch - s0y;
    float bx0 = xmin(px0, xmin(px0 + e1x, px0 + e2x)), bx1 = xmax(px0, xmax(px0 + e1x, px0 + e2x));
    float by0 = xmin(py0, xmin(py0 + e1y, py0 + e2y)), by1 = xmax(py0, xmax(py0 + e1y, py0 + e2y));
    int c0 = imax(0, (int)__builtin_floorf((bx0 - ax) * ss - 0.5f)), c1 = imin(W - 1, (int)__builtin_ceilf((bx1 - ax) * ss));
    int r0 = imax(0, (int)__builtin_floorf((by0 - ay) * ss - 0.5f)), r1 = imin(H - 1, (int)__builtin_ceilf((by1 - ay) * ss));
    for (int r = r0; r <= r1; r++) {
      float dy = ay + (r + 0.5f) / ss - py0;
      for (int cc = c0; cc <= c1; cc++) {
        float dx = ax + (cc + 0.5f) / ss - px0;
        float l1 = (dx * e2y - dy * e2x) * idet, l2 = (e1x * dy - e1y * dx) * idet;
        const float eps = -1e-5f;
        if (l1 < eps || l2 < eps || l1 + l2 > 1.0f - eps) continue;
        int i = r * W + cc;
        CX[i] = s0x + l1 * s1x + l2 * s2x;
        CY[i] = s0y + l1 * s1y + l2 * s2y;
      }
    }
  }
}

static float *xf_cx, *xf_cy; /* coordinate buffers, TILE*TILE*16 floats each, allocated on first use */
static void xf_reset(void) { xf_cx = xf_cy = 0; xf_pts = 0; xf_bin_start = xf_bin = 0; xf_n = 0; }
static int xf_buffers(void) {
  if (xf_cx) return 1;
  xf_cx = xalloc((usize)TILE_PX * 16 * sizeof(float));
  xf_cy = xalloc((usize)TILE_PX * 16 * sizeof(float));
  if (!xf_cx || !xf_cy) { if (xf_cx) xfree(xf_cx); if (xf_cy) xfree(xf_cy); xf_cx = xf_cy = 0; return 0; }
  return 1;
}

/*
 * Resample `src` through the current mapping (xf_matrix / xf_mesh) into `dst`.
 * sbox = source box: samples outside it are transparent, samples inside are clamped to it,
 * so box edges stay crisp when scaling and get anti-aliased by supersampling.
 * Only the destination box [bx0,bx1) x [by0,by1) is processed. ss = supersamples per axis
 * (use 2-4 when shrinking). over != 0 composites onto dst (recorded for undo);
 * over == 0 writes into an empty temporary dst directly.
 */
API(layer_transform)
void layer_transform(int src, int dst, const int *sbox, int bx0, int by0, int bx1, int by1, int over, int ss) {
  Layer *S = get_layer(src), *D = get_layer(dst);
  if (!S || !D || src == dst) return;
  bx0 = imax(bx0, 0); by0 = imax(by0, 0); bx1 = imin(bx1, doc_w); by1 = imin(by1, doc_h);
  if (bx0 >= bx1 || by0 >= by1) return;
  if (!xf_buffers()) return;
  ss = ss < 1 ? 1 : (ss > 4 ? 4 : ss);
  float inv_n = 1.0f / (ss * ss);
  float lx0 = (float)sbox[0], ly0 = (float)sbox[1];
  float lx1 = (float)(sbox[0] + sbox[2]), ly1 = (float)(sbox[1] + sbox[3]);
  for (int ty = by0 / TILE; ty <= (by1 - 1) / TILE; ty++)
    for (int tx = bx0 / TILE; tx <= (bx1 - 1) / TILE; tx++) {
      int t = ty * tiles_x + tx;
      int px0 = tx * TILE, py0 = ty * TILE;
      int ax = imax(bx0, px0), ay = imax(by0, py0), ex = imin(bx1, px0 + TILE), ey = imin(by1, py0 + TILE);
      if (xf_n && xf_bin_start[t] == xf_bin_start[t + 1]) continue;
      xf_coords(ax, ay, ex, ey, ss, xf_cx, xf_cy);
      int W = (ex - ax) * ss;
      __builtin_memset(gtmp, 0, TILE_BYTES);
      int any = 0;
      for (int y = ay; y < ey; y++)
        for (int x = ax; x < ex; x++) {
          float acc4[4] = {0, 0, 0, 0}, o[4];
          for (int j = 0; j < ss; j++)
            for (int i = 0; i < ss; i++) {
              int k = ((y - ay) * ss + j) * W + (x - ax) * ss + i;
              float sx = xf_cx[k], sy = xf_cy[k];
              if (sx < lx0 || sy < ly0 || sx >= lx1 || sy >= ly1) continue;
              sx = clampf(sx, lx0 + 0.5f, lx1 - 0.5f);
              sy = clampf(sy, ly0 + 0.5f, ly1 - 0.5f);
              sample_bilinear(S, sx, sy, o);
              acc4[0] += o[0]; acc4[1] += o[1]; acc4[2] += o[2]; acc4[3] += o[3];
            }
          float a = acc4[3] * inv_n;
          if (a < 0.5f) continue;
          u8 *p = gtmp + ((y - py0) * TILE + (x - px0)) * 4;
          float ia = 1.0f / acc4[3];
          p[0] = clamp8((int)(acc4[0] * ia + 0.5f));
          p[1] = clamp8((int)(acc4[1] * ia + 0.5f));
          p[2] = clamp8((int)(acc4[2] * ia + 0.5f));
          p[3] = clamp8((int)(a + 0.5f));
          any = 1;
        }
      if (!any) continue;
      if (over) {
        u8 *d = writable(dst, t, 1);
        if (!d) return;
        for (int y = ay; y < ey; y++)
          for (int x = ax; x < ex; x++) {
            int li = (y - py0) * TILE + (x - px0);
            const u8 *s = gtmp + li * 4;
            if (s[3]) paint_over(d + li * 4, s[0] / 255.0f, s[1] / 255.0f, s[2] / 255.0f, s[3] / 255.0f);
          }
      } else {
        if (!D->tiles[t]) D->tiles[t] = tile_alloc_zero();
        if (!D->tiles[t]) return;
        for (int y = ay; y < ey; y++)
          __builtin_memcpy(D->tiles[t] + ((y - py0) * TILE + (ax - px0)) * 4,
                           gtmp + ((y - py0) * TILE + (ax - px0)) * 4, (usize)(ex - ax) * 4);
      }
      dirty[t] = 1;
    }
}

/* Resample a doc-sized 8-bit plane through the current mapping (one sample per pixel).
   Samples with no source, or outside `sbox` when it's given, read as `outside`. */
static void xf_plane(const u8 *P, u8 *T, const int *sbox, int outside) {
  float lx0 = 0, ly0 = 0, lx1 = (float)doc_w, ly1 = (float)doc_h;
  if (sbox) { lx0 = (float)sbox[0]; ly0 = (float)sbox[1]; lx1 = (float)(sbox[0] + sbox[2]); ly1 = (float)(sbox[1] + sbox[3]); }
  for (int ty = 0; ty < tiles_y; ty++)
    for (int tx = 0; tx < tiles_x; tx++) {
      int ax = tx * TILE, ay = ty * TILE, ex = imin(doc_w, ax + TILE), ey = imin(doc_h, ay + TILE);
      xf_coords(ax, ay, ex, ey, 1, xf_cx, xf_cy);
      int W = ex - ax;
      for (int y = ay; y < ey; y++)
        for (int x = ax; x < ex; x++) {
          float sx = xf_cx[(y - ay) * W + (x - ax)], sy = xf_cy[(y - ay) * W + (x - ax)];
          u8 *o = T + (usize)y * doc_w + x;
          if (sx == XF_NONE || (sbox && (sx < lx0 || sy < ly0 || sx >= lx1 || sy >= ly1))) { *o = (u8)outside; continue; }
          if (sbox) { sx = clampf(sx, lx0 + 0.5f, lx1 - 0.5f); sy = clampf(sy, ly0 + 0.5f, ly1 - 0.5f); }
          sx -= 0.5f; sy -= 0.5f;
          float flx = __builtin_floorf(sx), fly = __builtin_floorf(sy);
          int ix = (int)flx, iy = (int)fly;
          float fx = sx - flx, fy = sy - fly, v = 0;
          for (int j = 0; j < 2; j++)
            for (int i = 0; i < 2; i++) {
              int X = ix + i, Y = iy + j;
              float s = (X < 0 || Y < 0 || X >= doc_w || Y >= doc_h) ? (float)outside : P[(usize)Y * doc_w + X];
              v += s * (j ? fy : 1 - fy) * (i ? fx : 1 - fx);
            }
          *o = clamp8((int)(v + 0.5f));
        }
    }
}

/* Replace dst's pixels with src's (src is left empty). Recorded for undo on dst. */
API(layer_take) void layer_take(int dst, int src) {
  Layer *D = get_layer(dst), *S = get_layer(src);
  if (!D || !S || dst == src) return;
  D->ver++;
  for (int t = 0; t < tile_count; t++) {
    u8 *old = D->tiles[t], *nu = S->tiles[t];
    if (!old && !nu) continue;
    D->tiles[t] = nu;
    S->tiles[t] = 0;
    if (old) retire(dst, t, old);
    else if (rec && D->touched[t] != gen && push_entry(dst, t, 0)) D->touched[t] = gen;
    dirty[t] = 1;
  }
}

/* Transform the selection through the current mapping (see layer_transform). */
API(sel_transform) void sel_transform(const int *sbox) {
  if (!mask_live || !xf_buffers()) return;
  mask_to_scratch();
  u8 *T = xalloc((usize)doc_w * (usize)doc_h);
  if (!T) return;
  xf_plane(scratch, T, sbox, 0);
  __builtin_memcpy(scratch, T, (usize)doc_w * (usize)doc_h);
  xfree(T);
  sel_combine(SEL_REPLACE);
}

/* ------------------------------------------------------------------ */
/* Background removal helpers                                          */
/* ------------------------------------------------------------------ */

/* Magic Eraser: erase the color region under (x, y). soft != 0 anti-aliases the edge. */
API(magic_erase) void magic_erase(int id, int x, int y, int tol, int contiguous, int merged, int soft) {
  Layer *L = get_layer(id);
  if (!L) return;
  if (!flood_region(merged ? 0 : L, x, y, tol, contiguous) || f_maxx < 0) return;
  int pad = 0;
  if (soft) {
    blur_plane8(scratch, doc_w, doc_h, 0.6f);
    pad = 3;
  }
  int bx0 = imax(f_minx - pad, 0), by0 = imax(f_miny - pad, 0);
  int bx1 = imin(f_maxx + pad + 1, doc_w), by1 = imin(f_maxy + pad + 1, doc_h);
  for (int ty = by0 / TILE; ty <= (by1 - 1) / TILE; ty++)
    for (int tx = bx0 / TILE; tx <= (bx1 - 1) / TILE; tx++) {
      int t = ty * tiles_x + tx;
      if (!L->tiles[t]) continue;
      const u8 *mt = mask[t];
      if (mask_live && !mt) continue;
      int x0, y0, w, h;
      tile_extent(t, &x0, &y0, &w, &h);
      int any = 0;
      for (int yy = 0; yy < h && !any; yy++) {
        const u8 *s = scratch + (usize)(y0 + yy) * doc_w + x0;
        for (int xx = 0; xx < w; xx++)
          if (s[xx]) { any = 1; break; }
      }
      if (!any) continue;
      u8 *tile = writable(id, t, 0);
      for (int yy = 0; yy < h; yy++) {
        const u8 *s = scratch + (usize)(y0 + yy) * doc_w + x0;
        for (int xx = 0; xx < w; xx++) {
          int e = s[xx];
          if (!e) continue;
          if (mt) e = (e * mt[yy * TILE + xx] + 127) / 255;
          u8 *p = tile + (yy * TILE + xx) * 4;
          p[3] = (u8)((p[3] * (255 - e) + 127) / 255);
        }
      }
      dirty[t] = 1;
    }
}

enum { MATTE_BLACK, MATTE_WHITE, MATTE_DEFRINGE };

/*
 * Clean up cut-out edges.
 *  MATTE_BLACK / MATTE_WHITE: undo colour that semi-transparent edge pixels picked up
 *    from a black / white background.
 *  MATTE_DEFRINGE: replace the colour of edge pixels (partly transparent, or touching
 *    transparency) with the colour of solid pixels within `radius`.
 * Alpha is never changed. Respects the selection.
 */
API(layer_matte) void layer_matte(int id, int kind, int radius) {
  Layer *L = get_layer(id);
  if (!L) return;
  if (kind == MATTE_DEFRINGE) {
    radius = radius < 1 ? 1 : (radius > 32 ? 32 : radius);
    /* pass 1: scratch = 1 where (nearly) transparent */
    for (int y = 0; y < doc_h; y++)
      for (int x = 0; x < doc_w; x++) scratch[(usize)y * doc_w + x] = layer_px(L, x, y)[3] < 128;
    /* pass 2: dilate by `radius` (square window, separable) -> pixels near transparency */
    u8 *tmp = xalloc((usize)imax(doc_w, doc_h));
    if (!tmp) return;
    for (int y = 0; y < doc_h; y++) {
      u8 *row = scratch + (usize)y * doc_w;
      __builtin_memcpy(tmp, row, (usize)doc_w);
      for (int x = 0; x < doc_w; x++) {
        u8 v = 0;
        for (int k = imax(0, x - radius); k <= imin(doc_w - 1, x + radius) && !v; k++) v = tmp[k];
        row[x] = v;
      }
    }
    for (int x = 0; x < doc_w; x++) {
      for (int y = 0; y < doc_h; y++) tmp[y] = scratch[(usize)y * doc_w + x];
      for (int y = 0; y < doc_h; y++) {
        u8 v = 0;
        for (int k = imax(0, y - radius); k <= imin(doc_h - 1, y + radius) && !v; k++) v = tmp[k];
        scratch[(usize)y * doc_w + x] = v;
      }
    }
    xfree(tmp);
    /* partly transparent pixels always count as fringe */
    for (int y = 0; y < doc_h; y++)
      for (int x = 0; x < doc_w; x++) {
        int a = layer_px(L, x, y)[3];
        if (a && a < 255) scratch[(usize)y * doc_w + x] = 1;
      }
  }
  for (int t = 0; t < tile_count; t++) {
    if (!L->tiles[t]) continue;
    const u8 *mt = mask[t];
    if (mask_live && !mt) continue;
    int x0, y0, w, h;
    tile_extent(t, &x0, &y0, &w, &h);
    u8 *tile = 0;
    for (int y = 0; y < h; y++)
      for (int x = 0; x < w; x++) {
        int li = y * TILE + x;
        const u8 *p = L->tiles[t] + li * 4;
        int a = p[3];
        if (!a) continue;
        int m = mt ? mt[li] : 255;
        if (!m) continue;
        int n[3];
        if (kind == MATTE_DEFRINGE) {
          int X = x0 + x, Y = y0 + y;
          if (!scratch[(usize)Y * doc_w + X]) continue;
          float acc3[3] = {0, 0, 0}, wsum = 0;
          int sr = radius * 2 + 2;
          for (int j = -sr; j <= sr; j++) {
            int YY = Y + j;
            if (YY < 0 || YY >= doc_h) continue;
            for (int i = -sr; i <= sr; i++) {
              int XX = X + i;
              if (XX < 0 || XX >= doc_w || scratch[(usize)YY * doc_w + XX]) continue;
              const u8 *q = layer_px(L, XX, YY);
              if (q[3] < 250) continue;
              float wgt = 1.0f / (1.0f + i * i + j * j);
              acc3[0] += q[0] * wgt; acc3[1] += q[1] * wgt; acc3[2] += q[2] * wgt; wsum += wgt;
            }
          }
          if (wsum <= 0) continue;
          for (int c = 0; c < 3; c++) n[c] = (int)(acc3[c] / wsum + 0.5f);
        } else {
          if (a == 255) continue;
          for (int c = 0; c < 3; c++)
            n[c] = kind == MATTE_BLACK ? clamp8((p[c] * 255 + a / 2) / a)
                                       : clamp8(((p[c] - (255 - a)) * 255 + a / 2) / a);
        }
        if (!tile) tile = writable(id, t, 0);
        u8 *d = tile + li * 4;
        for (int c = 0; c < 3; c++) d[c] = (u8)(d[c] + ((n[c] - d[c]) * m + (n[c] >= d[c] ? 127 : -127)) / 255);
      }
    if (tile) dirty[t] = 1;
  }
}

/* Composite the floating layer F (at its offset) onto dst. */
API(float_drop) void float_drop(int fid, int dst) {
  Layer *F = get_layer(fid), *D = get_layer(dst);
  if (!F || !D) return;
  mark_layer_dirty(F);
  for (int t = 0; t < tile_count; t++) {
    if (!gather(F->tiles, 4, t, F->ox, F->oy, gtmp)) continue;
    if (tile_is_empty(gtmp, TILE_BYTES, 4)) continue;
    u8 *d = writable(dst, t, 1);
    if (!d) return;
    int x0, y0, w, h;
    tile_extent(t, &x0, &y0, &w, &h);
    for (int y = 0; y < h; y++)
      for (int x = 0; x < w; x++) {
        const u8 *s = gtmp + (y * TILE + x) * 4;
        if (!s[3]) continue;
        paint_over(d + (y * TILE + x) * 4, s[0] / 255.0f, s[1] / 255.0f, s[2] / 255.0f, s[3] / 255.0f);
      }
    dirty[t] = 1;
  }
}

/* ------------------------------------------------------------------ */
/* Adjustments & filters                                               */
/* ------------------------------------------------------------------ */

static void rgb_to_hsl(float r, float g, float b, float *h, float *s, float *l) {
  float mx = r > g ? (r > b ? r : b) : (g > b ? g : b);
  float mn = r < g ? (r < b ? r : b) : (g < b ? g : b);
  float d = mx - mn;
  *l = (mx + mn) * 0.5f;
  if (d <= 0.0f) { *h = *s = 0.0f; return; }
  *s = *l > 0.5f ? d / (2.0f - mx - mn) : d / (mx + mn);
  float hh;
  if (mx == r) hh = (g - b) / d + (g < b ? 6.0f : 0.0f);
  else if (mx == g) hh = (b - r) / d + 2.0f;
  else hh = (r - g) / d + 4.0f;
  *h = hh / 6.0f;
}

static float hue2rgb(float p, float q, float t) {
  if (t < 0) t += 1;
  if (t > 1) t -= 1;
  if (t < 1.0f / 6) return p + (q - p) * 6 * t;
  if (t < 0.5f) return q;
  if (t < 2.0f / 3) return p + (q - p) * (2.0f / 3 - t) * 6;
  return p;
}

static void hsl_to_rgb(float h, float s, float l, float *r, float *g, float *b) {
  if (s <= 0.0f) { *r = *g = *b = l; return; }
  float q = l < 0.5f ? l * (1 + s) : l + s - l * s;
  float p = 2 * l - q;
  *r = hue2rgb(p, q, h + 1.0f / 3);
  *g = hue2rgb(p, q, h);
  *b = hue2rgb(p, q, h - 1.0f / 3);
}

enum { ADJ_LUT, ADJ_HUESAT, ADJ_LUT3 };
static int adj_lut3_n;

/*
 * Per-pixel color adjustment of a layer, limited to the selection.
 * ADJ_LUT: lut = 3*256 bytes (r, g, b tables).
 * ADJ_HUESAT: hue -180..180, sat -100..100, light -100..100.
 */
static void adjust(int id, int kind, const u8 *lut, float hue, float sat, float light) {
  Layer *L = get_layer(id);
  if (!L) return;
  float hs = hue / 360.0f, sf = sat / 100.0f, lf = light / 100.0f;
  for (int t = 0; t < tile_count; t++) {
    if (!L->tiles[t]) continue;
    const u8 *mt = mask[t];
    if (mask_live && !mt) continue;
    u8 *tile = writable(id, t, 0);
    if (!tile) return;
    int x0, y0, w, h;
    tile_extent(t, &x0, &y0, &w, &h);
    for (int y = 0; y < h; y++)
      for (int x = 0; x < w; x++) {
        u8 *p = tile + (y * TILE + x) * 4;
        if (!p[3]) continue;
        int m = mt ? mt[y * TILE + x] : 255;
        if (!m) continue;
        int nr, ng, nb;
        if (kind == ADJ_LUT) {
          nr = lut[p[0]]; ng = lut[256 + p[1]]; nb = lut[512 + p[2]];
        } else if (kind == ADJ_LUT3) {
          float o[3];
          lut3_sample(lut, adj_lut3_n, p[0] / 255.0f, p[1] / 255.0f, p[2] / 255.0f, o);
          nr = to8(o[0]); ng = to8(o[1]); nb = to8(o[2]);
        } else {
          float H, S, Lh, r, g, b;
          rgb_to_hsl(p[0] / 255.0f, p[1] / 255.0f, p[2] / 255.0f, &H, &S, &Lh);
          H += hs;
          H -= (float)(int)H;
          if (H < 0) H += 1.0f;
          S = clampf(sf < 0 ? S * (1.0f + sf) : S + (1.0f - S) * sf * S, 0.0f, 1.0f);
          Lh = lf < 0 ? Lh * (1.0f + lf) : Lh + (1.0f - Lh) * lf;
          hsl_to_rgb(H, S, Lh, &r, &g, &b);
          nr = to8(r); ng = to8(g); nb = to8(b);
        }
        if (m == 255) {
          p[0] = (u8)nr; p[1] = (u8)ng; p[2] = (u8)nb;
        } else {
          p[0] = (u8)(p[0] + ((nr - p[0]) * m + 127) / 255);
          p[1] = (u8)(p[1] + ((ng - p[1]) * m + 127) / 255);
          p[2] = (u8)(p[2] + ((nb - p[2]) * m + 127) / 255);
        }
      }
    dirty[t] = 1;
  }
}

API(layer_apply_lut) void layer_apply_lut(int id, const u8 *lut) { adjust(id, ADJ_LUT, lut, 0, 0, 0); }
API(layer_apply_lut3) void layer_apply_lut3(int id, const u8 *lut, int n) {
  if (n < 2 || n > 65) return;
  adj_lut3_n = n;
  adjust(id, ADJ_LUT3, lut, 0, 0, 0);
}
API(layer_hue_sat) void layer_hue_sat(int id, float hue, float sat, float light) {
  adjust(id, ADJ_HUESAT, 0, hue, sat, light);
}

/* Histogram of visible pixels (in the selection if any): 4 x 256 counts = R, G, B, luminosity. */
API(layer_histogram) void layer_histogram(int id, u32 *hist) {
  __builtin_memset(hist, 0, 4 * 256 * sizeof(u32));
  if (id < 0) { /* the composite image */
    usize n = (usize)doc_w * doc_h;
    for (usize i = 0; i < n; i++) {
      const u8 *p = out + i * 4;
      if (p[3] < 128) continue;
      hist[p[0]]++;
      hist[256 + p[1]]++;
      hist[512 + p[2]]++;
      hist[768 + (p[0] * 77 + p[1] * 150 + p[2] * 29 + 128) / 256]++;
    }
    return;
  }
  Layer *L = get_layer(id);
  if (!L) return;
  for (int t = 0; t < tile_count; t++) {
    const u8 *tile = L->tiles[t];
    if (!tile) continue;
    const u8 *mt = mask[t];
    if (mask_live && !mt) continue;
    int x0, y0, w, h;
    tile_extent(t, &x0, &y0, &w, &h);
    for (int y = 0; y < h; y++)
      for (int x = 0; x < w; x++) {
        const u8 *p = tile + (y * TILE + x) * 4;
        if (p[3] < 128 || (mt && mt[y * TILE + x] < 128)) continue;
        hist[p[0]]++;
        hist[256 + p[1]]++;
        hist[512 + p[2]]++;
        hist[768 + (p[0] * 77 + p[1] * 150 + p[2] * 29 + 128) / 256]++;
      }
  }
}

/*
 * Gaussian blur (amount == 0) or unsharp mask (amount > 0, e.g. 1.0 = 100%)
 * of a layer, limited to the selection. Works in premultiplied 16-bit.
 *
 * Split in three so worker threads can share the heavy middle part:
 *   blur_prepare  (main thread)  copy the layer into a padded 16-bit buffer
 *   blur_pass     (any thread)   one box pass over a band of rows or columns
 *   blur_finish   (main thread)  write back through the undo system
 * Bands never overlap within a pass, so threaded results are bit-identical.
 */
static struct {
  u16 *P;
  int bx0, by0, bx1, by1, bw, bh, r[3];
} BL;

#define BLUR_COLS 16 /* columns per block in the vertical pass */

/* Scratch one thread needs for blur_pass (u32 count). */
API(blur_tmp_size) int blur_tmp_size(void) { return imax(BL.bw * 4, BL.bh * BLUR_COLS * 4); }

/* Returns 0 = out of memory, 1 = nothing to do, 2 = ready (blur_info() has the bands). */
/* box != 0: a single box pass of radius `sigma` (Box Blur) instead of a Gaussian. */
API(blur_prepare_ex) int blur_prepare_ex(int id, float sigma, int box) {
  Layer *L = get_layer(id);
  BL.P = 0;
  if (!L || sigma <= 0.0f) return 1;
  int tx0 = tiles_x, ty0 = tiles_y, tx1 = -1, ty1 = -1;
  for (int t = 0; t < tile_count; t++) {
    if (!L->tiles[t]) continue;
    int tx = t % tiles_x, ty = t / tiles_x;
    tx0 = imin(tx0, tx); ty0 = imin(ty0, ty); tx1 = imax(tx1, tx); ty1 = imax(ty1, ty);
  }
  if (tx1 < 0) return 1;
  int pad = box ? (int)sigma + 2 : (int)(sigma * 3.0f) + 2;
  BL.bx0 = imax(0, tx0 * TILE - pad); BL.by0 = imax(0, ty0 * TILE - pad);
  BL.bx1 = imin(doc_w, (tx1 + 1) * TILE + pad); BL.by1 = imin(doc_h, (ty1 + 1) * TILE + pad);
  int bw = BL.bw = BL.bx1 - BL.bx0, bh = BL.bh = BL.by1 - BL.by0;
  u16 *P = BL.P = xalloc((usize)bw * (usize)bh * 4 * sizeof(u16));
  if (!P) return 0;
  /* tile by tile, so empty tiles cost a memset */
  for (int ty = BL.by0 / TILE; ty <= (BL.by1 - 1) / TILE; ty++)
    for (int tx = BL.bx0 / TILE; tx <= (BL.bx1 - 1) / TILE; tx++) {
      const u8 *tile = L->tiles[ty * tiles_x + tx];
      int ax = imax(BL.bx0, tx * TILE), ay = imax(BL.by0, ty * TILE);
      int ex = imin(BL.bx1, tx * TILE + TILE), ey = imin(BL.by1, ty * TILE + TILE);
      for (int y = ay; y < ey; y++) {
        u16 *q = P + ((usize)(y - BL.by0) * bw + (ax - BL.bx0)) * 4;
        if (!tile) { __builtin_memset(q, 0, (usize)(ex - ax) * 8); continue; }
        const u8 *p = tile + ((y - ty * TILE) * TILE + (ax - tx * TILE)) * 4;
        for (int x = ax; x < ex; x++, p += 4, q += 4) {
          q[0] = (u16)(p[0] * p[3]); q[1] = (u16)(p[1] * p[3]); q[2] = (u16)(p[2] * p[3]); q[3] = (u16)(p[3] * 255);
        }
      }
    }
  if (box) { BL.r[0] = (int)(sigma + 0.5f); BL.r[1] = BL.r[2] = 0; }
  else gauss_boxes(sigma, BL.r);
  return 2;
}
API(blur_prepare) int blur_prepare(int id, float sigma) { return blur_prepare_ex(id, sigma, 0); }

/* Rows (horizontal) or columns (vertical) in the current blur buffer. */
API(blur_lines) int blur_lines(int vertical) { return vertical ? BL.bw : BL.bh; }

/*
 * Box pass `i` (0..2) over lines [a, b). Horizontal: rows. Vertical: columns,
 * BLUR_COLS at a time, gathered into tmp so memory is read row-contiguously.
 */
API(blur_pass) void blur_pass(int i, int vertical, int a, int b, u32 *tmp) {
  u16 *P = BL.P;
  int bw = BL.bw, bh = BL.bh, r = BL.r[i];
  if (!P || r <= 0) return;
  if (!vertical) {
    box16(P + (usize)a * bw * 4, 4, b - a, bw, 1, bw, r, tmp);
    return;
  }
  u32 div = (u32)(2 * r + 1);
  for (int x0 = a; x0 < b; x0 += BLUR_COLS) {
    int nc = imin(BLUR_COLS, b - x0), C = nc * 4;
    for (int y = 0; y < bh; y++) { /* gather the block: tmp[y][col*4+c] */
      const u16 *q = P + ((usize)y * bw + x0) * 4;
      u32 *o = tmp + (usize)y * C;
      for (int k = 0; k < C; k++) o[k] = q[k];
    }
    u32 sum[BLUR_COLS * 4];
    for (int k = 0; k < C; k++) {
      u32 s0 = tmp[k] * (u32)(r + 1);
      for (int j = 1; j <= r; j++) s0 += tmp[(usize)imin(j, bh - 1) * C + k];
      sum[k] = s0;
    }
    for (int y = 0; y < bh; y++) {
      u16 *q = P + ((usize)y * bw + x0) * 4;
      const u32 *add = tmp + (usize)imin(y + r + 1, bh - 1) * C;
      const u32 *sub = tmp + (usize)imax(y - r, 0) * C;
      for (int k = 0; k < C; k++) {
        q[k] = (u16)((sum[k] + div / 2) / div);
        sum[k] += add[k];
        sum[k] -= sub[k];
      }
    }
  }
}

/* Write the blurred buffer back into layer id. Returns 0 if out of memory.
   mode 0: blur (amount 0) or unsharp mask; mode 1: High Pass (detail around mid gray). */
API(blur_finish_ex) int blur_finish_ex(int id, float amount, int threshold, int mode) {
  Layer *L = get_layer(id);
  u16 *P = BL.P;
  if (!L || !P) return 1;
  int bx0 = BL.bx0, by0 = BL.by0, bx1 = BL.bx1, by1 = BL.by1, bw = BL.bw;
  int ok = 1;
  for (int ty = by0 / TILE; ty <= (by1 - 1) / TILE && ok; ty++)
    for (int tx = bx0 / TILE; tx <= (bx1 - 1) / TILE; tx++) {
      int t = ty * tiles_x + tx;
      const u8 *mt = mask[t];
      if (mask_live && !mt) continue;
      int px0 = tx * TILE, py0 = ty * TILE;
      int ax = imax(bx0, px0), ay = imax(by0, py0);
      int ex = imin(bx1, px0 + TILE), ey = imin(by1, py0 + TILE);
      if (!L->tiles[t]) {
        if (amount > 0.0f || mode) continue;
        int any = 0;
        for (int y = ay; y < ey && !any; y++)
          for (int x = ax; x < ex; x++)
            if (P[((usize)(y - by0) * bw + (x - bx0)) * 4 + 3] >= 128) { any = 1; break; }
        if (!any) continue;
      }
      u8 *tile = writable(id, t, 1);
      if (!tile) { ok = 0; break; }
      for (int y = ay; y < ey; y++)
        for (int x = ax; x < ex; x++) {
          int li = (y - py0) * TILE + (x - px0);
          int m = mt ? mt[li] : 255;
          if (!m) continue;
          u8 *p = tile + li * 4;
          const u16 *q = P + ((usize)(y - by0) * bw + (x - bx0)) * 4;
          int n[4];
          if (mode == 1) {
            if (!p[3]) continue;
            u32 pa = q[3];
            n[3] = p[3];
            for (int c = 0; c < 3; c++) n[c] = p[c] - (pa ? (int)(((u32)q[c] * 255 + pa / 2) / pa) : p[c]) + 128;
          } else if (amount <= 0.0f) {
            u32 pa = q[3];
            n[3] = (int)((pa + 127) / 255);
            for (int c = 0; c < 3; c++) n[c] = pa ? (int)(((u32)q[c] * 255 + pa / 2) / pa) : 0;
          } else {
            if (!p[3]) continue;
            u32 pa = q[3];
            n[3] = p[3];
            for (int c = 0; c < 3; c++) {
              int bl = pa ? (int)(((u32)q[c] * 255 + pa / 2) / pa) : p[c];
              int diff = p[c] - bl;
              int ad = diff < 0 ? -diff : diff;
              n[c] = ad >= threshold ? clamp8((int)(p[c] + amount * diff + (diff >= 0 ? 0.5f : -0.5f))) : p[c];
            }
          }
          for (int c = 0; c < 4; c++) {
            n[c] = clamp8(n[c]);
            p[c] = m == 255 ? (u8)n[c] : (u8)(p[c] + ((n[c] - p[c]) * m + (n[c] >= p[c] ? 127 : -127)) / 255);
          }
        }
      dirty[t] = 1;
    }
  xfree(P);
  BL.P = 0;
  return ok;
}
API(blur_finish) int blur_finish(int id, float amount, int threshold) { return blur_finish_ex(id, amount, threshold, 0); }

API(blur_cancel) void blur_cancel(void) { xfree(BL.P); BL.P = 0; }

/* Work sharing for one blur pass: lines are handed out in chunks off a shared counter. */
API(blur_work) void blur_work(int i, int vertical, int *counter, u32 *tmp) {
  int total = vertical ? BL.bw : BL.bh, chunk = vertical ? BLUR_COLS : 16;
  for (;;) {
    int a = __atomic_fetch_add(counter, chunk, __ATOMIC_RELAXED);
    if (a >= total) break;
    blur_pass(i, vertical, a, imin(a + chunk, total), tmp);
  }
}

/* Single-threaded blur: the three parts in sequence. */
API(layer_blur) int layer_blur(int id, float sigma, float amount, int threshold) {
  int st = blur_prepare(id, sigma);
  if (st != 2) return st;
  u32 *tmp = xalloc((usize)blur_tmp_size() * sizeof(u32));
  if (!tmp) { xfree(BL.P); BL.P = 0; return 0; }
  for (int i = 0; i < 3; i++) {
    blur_pass(i, 0, 0, BL.bh, tmp);
    blur_pass(i, 1, 0, BL.bw, tmp);
  }
  xfree(tmp);
  return blur_finish(id, amount, threshold);
}

/* ------------------------------------------------------------------ */
/* Layer masks                                                         */
/* ------------------------------------------------------------------ */

/* The UI owns mask state: has = the layer has a mask, on = it's enabled,
   fill = value of untouched mask areas (255 reveal all, 0 hide all). */
API(layer_mask_set) void layer_mask_set(int id, int has, int on, int fill) {
  Layer *L = get_layer(id);
  if (!L) return;
  int active = has && on;
  if (L->lm_has == !!has && L->lm_on == active && L->lm_fill == (u8)fill) return;
  L->lm_has = !!has;
  L->lm_on = active;
  L->lm_fill = (u8)fill;
  L->ver++;
  mark_layer_changed(L);
  if (view_mask_id == id) mark_all_dirty();
}

API(layer_view_mask) void layer_view_mask(int id) {
  view_mask_id = id;
  mark_all_dirty();
}

static u8 *lm_writable(int id, int t) {
  Layer *L = &layers[id];
  L->ver++;
  record(LMID(id), t);
  if (!L->lm[t]) {
    L->lm[t] = mtile_alloc();
    if (L->lm[t]) __builtin_memset(L->lm[t], L->lm_fill, MTILE_BYTES);
  }
  return L->lm[t];
}

/* Drop a mask tile that has gone back to the fill value everywhere (it was already recorded). */
static void lm_compact(int id, int t) {
  Layer *L = &layers[id];
  u8 *m = L->lm[t];
  if (!m) return;
  for (int i = 0; i < MTILE_BYTES; i++)
    if (m[i] != L->lm_fill) return;
  mtile_release(m);
  L->lm[t] = 0;
}

static void lm_touched_tile(int id, int t) {
  dirty[t] = 1;
  if (view_mask_id == id) dirty[t] = 1;
}

/* Copy a layer's mask into `scratch` (fill where there are no tiles). */
static void lm_to_scratch(Layer *L) {
  for (int y = 0; y < doc_h; y++) {
    u8 *row = scratch + (usize)y * doc_w;
    for (int tx = 0; tx < tiles_x; tx++) {
      const u8 *m = L->lm[(y / TILE) * tiles_x + tx];
      int x0 = tx * TILE, w = imin(TILE, doc_w - x0);
      if (m) __builtin_memcpy(row + x0, m + (y % TILE) * TILE, (usize)w);
      else __builtin_memset(row + x0, L->lm_fill, (usize)w);
    }
  }
}

/*
 * Write `scratch` into the mask. respect_sel != 0 blends by the selection
 * (only selected areas change); otherwise the whole mask is replaced.
 */
static void lm_from_scratch(int id, int respect_sel) {
  Layer *L = &layers[id];
  for (int t = 0; t < tile_count; t++) {
    const u8 *st = mask[t];
    if (respect_sel && mask_live && !st) continue;
    int x0, y0, w, h;
    tile_extent(t, &x0, &y0, &w, &h);
    int differs = 0;
    for (int y = 0; y < h && !differs; y++) {
      const u8 *row = scratch + (usize)(y0 + y) * doc_w + x0;
      const u8 *m = L->lm[t] ? L->lm[t] + y * TILE : 0;
      for (int x = 0; x < w; x++)
        if (row[x] != (m ? m[x] : L->lm_fill)) { differs = 1; break; }
    }
    if (!differs) continue;
    u8 *m = lm_writable(id, t);
    if (!m) return;
    for (int y = 0; y < h; y++) {
      const u8 *row = scratch + (usize)(y0 + y) * doc_w + x0;
      for (int x = 0; x < w; x++) {
        int v = row[x];
        if (respect_sel && st) {
          int k = st[y * TILE + x];
          int cur = m[y * TILE + x];
          v = cur + ((v - cur) * k + (v >= cur ? 127 : -127)) / 255;
        }
        m[y * TILE + x] = (u8)v;
      }
    }
    lm_compact(id, t);
    lm_touched_tile(id, t);
  }
}

/* Clear all mask tiles back to the fill value (Reveal All / Hide All / Delete). */
API(mask_reset) void mask_reset(int id) {
  Layer *L = get_layer(id);
  if (!L) return;
  for (int t = 0; t < tile_count; t++) {
    if (!L->lm[t]) continue;
    retire(LMID(id), t, L->lm[t]);
    L->lm[t] = 0;
    dirty[t] = 1;
  }
}

/* Build the mask from the selection: reveal it (hide = 0) or hide it (hide = 1).
   The UI sets the fill first (0 for reveal, 255 for hide). */
API(mask_from_selection) void mask_from_selection(int id, int hide) {
  Layer *L = get_layer(id);
  if (!L) return;
  mask_to_scratch();
  if (hide) {
    usize n = (usize)doc_w * (usize)doc_h;
    for (usize i = 0; i < n; i++) scratch[i] = (u8)(255 - scratch[i]);
  }
  lm_from_scratch(id, 0);
}

/* Brush dab on the mask: moves values toward `value` (0 hide .. 255 reveal). */
API(mask_dab)
void mask_dab(int id, float cx, float cy, float radius, float hardness, int value, float alpha) {
  Layer *L = get_layer(id);
  if (!L || alpha <= 0) return;
  if (radius < 0.5f) radius = 0.5f;
  hardness = clampf(hardness, 0.0f, 1.0f);
  alpha = clampf(alpha, 0.0f, 1.0f);
  int x0 = imax((int)(cx - radius - 1), 0), y0 = imax((int)(cy - radius - 1), 0);
  int x1 = imin((int)(cx + radius + 2), doc_w), y1 = imin((int)(cy + radius + 2), doc_h);
  if (x0 >= x1 || y0 >= y1) return;
  float inner = radius * hardness, ring = radius - inner;
  for (int ty = y0 / TILE; ty <= (y1 - 1) / TILE; ty++)
    for (int tx = x0 / TILE; tx <= (x1 - 1) / TILE; tx++) {
      int t = ty * tiles_x + tx;
      const u8 *st = mask[t];
      if (mask_live && !st) continue;
      if (!L->lm[t] && L->lm_fill == value) continue; /* already that value */
      u8 *m = lm_writable(id, t);
      if (!m) return;
      int px0 = tx * TILE, py0 = ty * TILE;
      int ax = imax(x0, px0), ay = imax(y0, py0), bx = imin(x1, px0 + TILE), by = imin(y1, py0 + TILE);
      for (int y = ay; y < by; y++) {
        float dy = y + 0.5f - cy;
        for (int x = ax; x < bx; x++) {
          float dx = x + 0.5f - cx;
          float d = __builtin_sqrtf(dx * dx + dy * dy);
          float f = clampf(radius + 0.5f - d, 0.0f, 1.0f);
          if (f <= 0) continue;
          if (ring > 0.0001f && d > inner) {
            float u = clampf((d - inner) / ring, 0.0f, 1.0f);
            f *= 1.0f - u * u * (3.0f - 2.0f * u);
          }
          int li = (y - py0) * TILE + (x - px0);
          if (st) f *= st[li] * (1.0f / 255.0f);
          float a = alpha * f;
          if (a <= 0) continue;
          m[li] = clamp8((int)(m[li] + (value - m[li]) * a + 0.5f));
        }
      }
      lm_compact(id, t);
      lm_touched_tile(id, t);
    }
}

/* Blur tool on the mask. */
API(mask_blur_dab)
void mask_blur_dab(int id, float cx, float cy, float radius, float hardness, float strength) {
  Layer *L = get_layer(id);
  if (!L || strength <= 0.0f) return;
  if (radius < 0.5f) radius = 0.5f;
  int kr = (int)(radius / 10.0f + 0.5f);
  kr = kr < 1 ? 1 : (kr > 4 ? 4 : kr);
  int x0 = imax((int)(cx - radius - 1), 0), y0 = imax((int)(cy - radius - 1), 0);
  int x1 = imin((int)(cx + radius + 2), doc_w), y1 = imin((int)(cy + radius + 2), doc_h);
  if (x0 >= x1 || y0 >= y1) return;
  int sx0 = imax(x0 - kr, 0), sy0 = imax(y0 - kr, 0), sx1 = imin(x1 + kr, doc_w), sy1 = imin(y1 + kr, doc_h);
  int sw = sx1 - sx0, sh = sy1 - sy0;
  float *A = xalloc((usize)sw * sh * sizeof(float)), *B = xalloc((usize)sw * sh * sizeof(float));
  if (!A || !B) { xfree(A); xfree(B); return; }
  for (int y = 0; y < sh; y++)
    for (int x = 0; x < sw; x++) {
      int X = sx0 + x, Y = sy0 + y;
      const u8 *m = L->lm[(Y / TILE) * tiles_x + X / TILE];
      A[y * sw + x] = m ? m[(Y % TILE) * TILE + (X % TILE)] : L->lm_fill;
    }
  float inv = 1.0f / (2 * kr + 1);
  for (int y = 0; y < sh; y++)
    for (int x = 0; x < sw; x++) {
      float acc1 = 0;
      for (int k = -kr; k <= kr; k++) acc1 += A[y * sw + imin(imax(x + k, 0), sw - 1)];
      B[y * sw + x] = acc1 * inv;
    }
  for (int y = 0; y < sh; y++)
    for (int x = 0; x < sw; x++) {
      float acc1 = 0;
      for (int k = -kr; k <= kr; k++) acc1 += B[imin(imax(y + k, 0), sh - 1) * sw + x];
      A[y * sw + x] = acc1 * inv;
    }
  float inner = radius * clampf(hardness, 0, 1), ring = radius - inner;
  strength = clampf(strength, 0, 1);
  for (int ty = y0 / TILE; ty <= (y1 - 1) / TILE; ty++)
    for (int tx = x0 / TILE; tx <= (x1 - 1) / TILE; tx++) {
      int t = ty * tiles_x + tx;
      const u8 *st = mask[t];
      if (mask_live && !st) continue;
      u8 *m = 0;
      int px0 = tx * TILE, py0 = ty * TILE;
      int ax = imax(x0, px0), ay = imax(y0, py0), bx = imin(x1, px0 + TILE), by = imin(y1, py0 + TILE);
      for (int y = ay; y < by; y++) {
        float dy = y + 0.5f - cy;
        for (int x = ax; x < bx; x++) {
          float dx = x + 0.5f - cx;
          float d = __builtin_sqrtf(dx * dx + dy * dy);
          float f = clampf(radius + 0.5f - d, 0.0f, 1.0f);
          if (f <= 0) continue;
          if (ring > 0.0001f && d > inner) {
            float u = clampf((d - inner) / ring, 0.0f, 1.0f);
            f *= 1.0f - u * u * (3.0f - 2.0f * u);
          }
          int li = (y - py0) * TILE + (x - px0);
          if (st) f *= st[li] * (1.0f / 255.0f);
          f *= strength;
          if (f <= 0) continue;
          float b = A[(y - sy0) * sw + (x - sx0)];
          int cur = L->lm[t] ? L->lm[t][li] : L->lm_fill;
          int nv = clamp8((int)(cur + (b - cur) * f + 0.5f));
          if (nv == cur) continue;
          if (!m) { m = lm_writable(id, t); if (!m) break; }
          m[li] = (u8)nv;
        }
      }
      if (m) { lm_compact(id, t); lm_touched_tile(id, t); }
    }
  xfree(A);
  xfree(B);
}

/* Fill the mask (or the selected part) with a value. */
API(mask_fill) void mask_fill(int id, int value) {
  Layer *L = get_layer(id);
  if (!L) return;
  usize n = (usize)doc_w * (usize)doc_h;
  if (!mask_live) {
    __builtin_memset(scratch, value, n);
    lm_from_scratch(id, 0);
    return;
  }
  lm_to_scratch(L);
  __builtin_memset(scratch, value, n);
  lm_from_scratch(id, 1);
}

/* Invert the mask (or the selected part). */
API(mask_invert) void mask_invert(int id) {
  Layer *L = get_layer(id);
  if (!L) return;
  lm_to_scratch(L);
  usize n = (usize)doc_w * (usize)doc_h;
  for (usize i = 0; i < n; i++) scratch[i] = (u8)(255 - scratch[i]);
  lm_from_scratch(id, 1);
}

/* Gaussian blur of the mask (softens / feathers its edges). */
API(mask_gaussian) void mask_gaussian(int id, float sigma) {
  Layer *L = get_layer(id);
  if (!L) return;
  lm_to_scratch(L);
  blur_plane8(scratch, doc_w, doc_h, sigma);
  lm_from_scratch(id, 1);
}

/* Multiply the layer's alpha by its mask, then clear the mask (Apply Layer Mask). */
API(mask_apply) void mask_apply(int id) {
  Layer *L = get_layer(id);
  if (!L) return;
  for (int t = 0; t < tile_count; t++) {
    u8 *tile = L->tiles[t];
    if (!tile) continue;
    const u8 *m = L->lm[t];
    if (!m && L->lm_fill == 255) continue;
    if (!m && L->lm_fill == 0) {
      retire(id, t, tile);
      L->tiles[t] = 0;
      dirty[t] = 1;
      continue;
    }
    tile = writable(id, t, 0);
    int x0, y0, w, h;
    tile_extent(t, &x0, &y0, &w, &h);
    for (int y = 0; y < h; y++)
      for (int x = 0; x < w; x++) {
        u8 *p = tile + (y * TILE + x) * 4;
        p[3] = (u8)((p[3] * m[y * TILE + x] + 127) / 255);
      }
    dirty[t] = 1;
  }
  mask_reset(id);
}

/* Make the selection from a layer's mask. */
API(sel_from_mask) void sel_from_mask(int id) {
  Layer *L = get_layer(id);
  if (!L) return;
  lm_to_scratch(L);
  sel_combine(SEL_REPLACE);
}

/* Load a layer's transparency as a selection (Ctrl-click a layer thumbnail). mode = SEL_*. */
API(sel_from_alpha) void sel_from_alpha(int id, int mode) {
  Layer *L = get_layer(id);
  if (!L) return;
  for (int y = 0; y < doc_h; y++) {
    u8 *row = scratch + (usize)y * doc_w;
    for (int x = 0; x < doc_w; x++) {
      const u8 *t = L->tiles[(y / TILE) * tiles_x + x / TILE];
      row[x] = t ? t[((y % TILE) * TILE + (x % TILE)) * 4 + 3] : 0;
    }
  }
  sel_combine(mode);
}

/* Transform the mask in place through the current mapping; outside reads as the mask's fill. */
API(mask_transform) void mask_transform(int id) {
  Layer *L = get_layer(id);
  if (!L || !xf_buffers()) return;
  lm_to_scratch(L);
  u8 *T = xalloc((usize)doc_w * (usize)doc_h);
  if (!T) return;
  xf_plane(scratch, T, 0, L->lm_fill);
  __builtin_memcpy(scratch, T, (usize)doc_w * (usize)doc_h);
  xfree(T);
  lm_from_scratch(id, 0);
}

/* Grayscale thumbnail of a mask (opaque RGBA). */
API(mask_thumb) void mask_thumb(int id, u8 *dst, int tw, int th) {
  Layer *L = get_layer(id);
  if (!L || tw < 1 || th < 1) return;
  const int S = 4;
  for (int y = 0; y < th; y++)
    for (int x = 0; x < tw; x++) {
      int sum = 0;
      for (int j = 0; j < S; j++) {
        int sy = (int)((((u64)y * S + j) * 2 + 1) * (u64)doc_h / ((u64)th * S * 2));
        for (int i = 0; i < S; i++) {
          int sx = (int)((((u64)x * S + i) * 2 + 1) * (u64)doc_w / ((u64)tw * S * 2));
          const u8 *m = L->lm[(sy / TILE) * tiles_x + sx / TILE];
          sum += m ? m[(sy % TILE) * TILE + (sx % TILE)] : L->lm_fill;
        }
      }
      u8 v = (u8)((sum + S * S / 2) / (S * S));
      u8 *o = dst + (y * tw + x) * 4;
      o[0] = o[1] = o[2] = v;
      o[3] = 255;
    }
}

/* Raw mask tiles for project files. */
API(mask_tile_ptr) u8 *mask_tile_ptr(int id, int t) {
  Layer *L = get_layer(id);
  return L && t >= 0 && t < tile_count ? L->lm[t] : 0;
}
API(mask_set_tile) int mask_set_tile(int id, int t, const u8 *src) {
  Layer *L = get_layer(id);
  if (!L || t < 0 || t >= tile_count) return 0;
  L->ver++;
  if (!L->lm[t]) L->lm[t] = mtile_alloc();
  if (!L->lm[t]) return 0;
  __builtin_memcpy(L->lm[t], src, MTILE_BYTES);
  dirty[t] = 1;
  return 1;
}

/* ------------------------------------------------------------------ */
/* Gradients                                                           */
/* ------------------------------------------------------------------ */

enum { GRAD_LINEAR, GRAD_RADIAL, GRAD_ANGLE, GRAD_REFLECTED, GRAD_DIAMOND };

/* atan2 without libm (max error ~0.005 rad, plenty for gradients). */
static float fast_atan2(float y, float x) {
  float ax = x < 0 ? -x : x, ay = y < 0 ? -y : y;
  if (ax == 0 && ay == 0) return 0;
  float a = ax > ay ? ay / ax : ax / ay;
  float s = a * a;
  float r = ((-0.0464964749f * s + 0.15931422f) * s - 0.327622764f) * s * a + a;
  if (ay > ax) r = 1.57079637f - r;
  if (x < 0) r = 3.14159274f - r;
  if (y < 0) r = -r;
  return r;
}

static inline float grad_pos(int type, float vx, float vy, float dx, float dy, float len) {
  float t;
  switch (type) {
    case GRAD_RADIAL: t = __builtin_sqrtf(vx * vx + vy * vy) / len; break;
    case GRAD_ANGLE: {
      float a = fast_atan2(vy, vx) - fast_atan2(dy, dx);
      t = a / 6.28318531f;
      t -= (float)(int)t;
      if (t < 0) t += 1.0f;
      return t;
    }
    case GRAD_REFLECTED: t = (vx * dx + vy * dy) / (len * len); if (t < 0) t = -t; break;
    case GRAD_DIAMOND: {
      float u = (vx * dx + vy * dy) / len, w = (-vx * dy + vy * dx) / len;
      t = ((u < 0 ? -u : u) + (w < 0 ? -w : w)) / len;
      break;
    }
    default: t = (vx * dx + vy * dy) / (len * len); break;
  }
  return clampf(t, 0.0f, 1.0f);
}

/* Small ordered-ish noise in -0.5..0.5 to hide 8-bit banding. */
static inline float dither_at(int x, int y) {
  u32 h = (u32)x * 374761393u + (u32)y * 668265263u;
  h = (h ^ (h >> 13)) * 1274126177u;
  return ((h >> 24) & 255) / 255.0f - 0.5f;
}

/*
 * Draw a gradient from (x0,y0) to (x1,y1) on a layer (target 0) or its mask (target 1).
 * Colors are straight RGBA 0..255, interpolated premultiplied (so fades to transparent stay clean).
 * On a mask the colors' gray values are used. opacity 0..1. Respects the selection.
 */
API(gradient_fill)
void gradient_fill(int id, int target, float x0, float y0, float x1, float y1, int type,
                   int r0, int g0, int b0, int a0, int r1, int g1, int b1, int a1, float opacity, int dither) {
  Layer *L = get_layer(id);
  if (!L || opacity <= 0) return;
  float dx = x1 - x0, dy = y1 - y0, len = __builtin_sqrtf(dx * dx + dy * dy);
  if (len < 0.5f) return;
  opacity = clampf(opacity, 0, 1);
  float pa0 = a0 / 255.0f, pa1 = a1 / 255.0f;
  float c0[3] = {r0 * pa0, g0 * pa0, b0 * pa0}, c1[3] = {r1 * pa1, g1 * pa1, b1 * pa1};
  float v0 = 0.299f * r0 + 0.587f * g0 + 0.114f * b0, v1 = 0.299f * r1 + 0.587f * g1 + 0.114f * b1;
  for (int t = 0; t < tile_count; t++) {
    const u8 *st = mask[t];
    if (mask_live && !st) continue;
    u8 *tile = target ? lm_writable(id, t) : writable(id, t, 1);
    if (!tile) return;
    int tx0, ty0, w, h;
    tile_extent(t, &tx0, &ty0, &w, &h);
    for (int y = 0; y < h; y++)
      for (int x = 0; x < w; x++) {
        int li = y * TILE + x;
        float k = opacity * (st ? st[li] * (1.0f / 255.0f) : 1.0f);
        if (k <= 0) continue;
        float X = tx0 + x + 0.5f, Y = ty0 + y + 0.5f;
        float g = grad_pos(type, X - x0, Y - y0, dx, dy, len);
        float n = dither ? dither_at(tx0 + x, ty0 + y) : 0.0f;
        if (target) {
          float v = v0 + (v1 - v0) * g + n;
          int cur = tile[li];
          tile[li] = clamp8((int)(cur + (v - cur) * k + 0.5f));
        } else {
          float a = pa0 + (pa1 - pa0) * g;
          if (a <= 0.0f) continue;
          float cr = (c0[0] + (c1[0] - c0[0]) * g) / a + n, cg = (c0[1] + (c1[1] - c0[1]) * g) / a + n;
          float cb = (c0[2] + (c1[2] - c0[2]) * g) / a + n;
          float aa = clampf((a * 255.0f + n) / 255.0f, 0, 1) * k;
          paint_over(tile + li * 4, clampf(cr / 255.0f, 0, 1), clampf(cg / 255.0f, 0, 1), clampf(cb / 255.0f, 0, 1), aa);
        }
      }
    if (target) lm_compact(id, t);
    dirty[t] = 1;
  }
}

/* Clear every pixel of a layer, ignoring the selection (used when re-rendering text). */
API(layer_clear_all) void layer_clear_all(int id) {
  Layer *L = get_layer(id);
  if (!L) return;
  for (int t = 0; t < tile_count; t++) {
    if (!L->tiles[t]) continue;
    retire(id, t, L->tiles[t]);
    L->tiles[t] = 0;
    dirty[t] = 1;
  }
}

/* ------------------------------------------------------------------ */
/* Layer effects                                                       */
/* ------------------------------------------------------------------ */

API(layer_version) u32 layer_version(int id) {
  Layer *L = get_layer(id);
  return L ? L->ver : 0;
}

static void fx_free(Layer *L) {
  for (int t = 0; t < tile_count; t++) {
    if (L->fxu[t] || L->fxo[t]) dirty[t] = 1;
    tile_release(L->fxu[t]);
    tile_release(L->fxo[t]);
    L->fxu[t] = L->fxo[t] = 0;
  }
}

API(layer_fx_clear) void layer_fx_clear(int id) {
  Layer *L = get_layer(id);
  if (!L) return;
  fx_free(L);
  L->fx_on = 0;
}

/* 1-D squared distance transform (Felzenszwalb & Huttenlocher). */
static void edt1d(const float *f, int n, float *d, int *v, float *z) {
  int k = 0;
  v[0] = 0;
  z[0] = -1e20f;
  z[1] = 1e20f;
  for (int q = 1; q < n; q++) {
    float sv;
    for (;;) {
      int p = v[k];
      sv = ((f[q] + (float)q * q) - (f[p] + (float)p * p)) / (2.0f * q - 2.0f * p);
      if (sv <= z[k] && k > 0) k--;
      else break;
    }
    if (sv <= z[k]) { /* k == 0 */
      v[0] = q;
      z[0] = -1e20f;
      z[1] = 1e20f;
      continue;
    }
    k++;
    v[k] = q;
    z[k] = sv;
    z[k + 1] = 1e20f;
  }
  k = 0;
  for (int q = 0; q < n; q++) {
    while (z[k + 1] < q) k++;
    float dq = (float)(q - v[k]);
    d[q] = dq * dq + f[v[k]];
  }
}

/* In-place 2-D Euclidean distance: grid = 0 at features, 1e20 elsewhere -> distance (not squared). */
static int edt2d(float *g, int w, int h) {
  int n = imax(w, h);
  float *f = xalloc((usize)n * sizeof(float)), *d = xalloc((usize)n * sizeof(float));
  float *z = xalloc((usize)(n + 1) * sizeof(float));
  int *v = xalloc((usize)n * sizeof(int));
  if (!f || !d || !z || !v) { xfree(f); xfree(d); xfree(z); xfree(v); return 0; }
  for (int x = 0; x < w; x++) {
    for (int y = 0; y < h; y++) f[y] = g[(usize)y * w + x];
    edt1d(f, h, d, v, z);
    for (int y = 0; y < h; y++) g[(usize)y * w + x] = d[y];
  }
  for (int y = 0; y < h; y++) {
    float *row = g + (usize)y * w;
    for (int x = 0; x < w; x++) f[x] = row[x];
    edt1d(f, w, d, v, z);
    for (int x = 0; x < w; x++) row[x] = __builtin_sqrtf(d[x]);
  }
  xfree(f); xfree(d); xfree(z); xfree(v);
  return 1;
}

/* Composite straight color (0..255) with coverage a (0..1) over a straight RGBA float pixel. */
static inline void over_f(float *o, float r, float g, float b, float a) {
  if (a <= 0) return;
  float da = o[3], oa = a + da * (1 - a);
  if (oa <= 0) return;
  float k = da * (1 - a);
  o[0] = (r * a + o[0] * k) / oa;
  o[1] = (g * a + o[1] * k) / oa;
  o[2] = (b * a + o[2] * k) / oa;
  o[3] = oa;
}

enum {
  FX_SH_ON, FX_SH_R, FX_SH_G, FX_SH_B, FX_SH_OP, FX_SH_DX, FX_SH_DY, FX_SH_SIZE, FX_SH_SPREAD,
  FX_GL_ON, FX_GL_R, FX_GL_G, FX_GL_B, FX_GL_OP, FX_GL_SIZE, FX_GL_SPREAD,
  FX_ST_ON, FX_ST_R, FX_ST_G, FX_ST_B, FX_ST_OP, FX_ST_SIZE, FX_ST_POS,
  FX_OV_ON, FX_OV_R, FX_OV_G, FX_OV_B, FX_OV_OP,
  FX_COUNT
};

/*
 * Render a layer's effects from its masked alpha. P = FX_COUNT floats (see enum).
 * Opacities 0..1, sizes/distances in pixels, spread 0..1, stroke position 0 outside, 1 center, 2 inside.
 * Returns 0 if out of memory.
 */
API(layer_fx_render) int layer_fx_render(int id, const float *P) {
  Layer *L = get_layer(id);
  if (!L) return 1;
  fx_free(L);
  int sh = P[FX_SH_ON] > 0, gl = P[FX_GL_ON] > 0, st = P[FX_ST_ON] > 0 && P[FX_ST_SIZE] > 0, ov = P[FX_OV_ON] > 0;
  L->fx_on = sh || gl || st || ov;
  if (!L->fx_on) return 1;
  if (!tiles_bounds(L->tiles, 4)) return 1;
  int bx = bounds_out[0], by = bounds_out[1], bw = bounds_out[2], bh = bounds_out[3];

  float sdx = P[FX_SH_DX], sdy = P[FX_SH_DY];
  int pad = 2;
  if (sh) pad = imax(pad, (int)(__builtin_sqrtf(sdx * sdx + sdy * sdy) + P[FX_SH_SIZE] * 1.5f) + 3);
  if (gl) pad = imax(pad, (int)(P[FX_GL_SIZE] * 1.5f) + 3);
  if (st) pad = imax(pad, (int)P[FX_ST_SIZE] + 3);
  int rx0 = imax(bx - pad, 0), ry0 = imax(by - pad, 0);
  int rx1 = imin(bx + bw + pad, doc_w), ry1 = imin(by + bh + pad, doc_h);
  int rw = rx1 - rx0, rh = ry1 - ry0;
  usize n = (usize)rw * rh;

  u8 *A = xalloc(n), *S = sh ? xalloc(n) : 0, *G = gl ? xalloc(n) : 0;
  float *DO = st ? xalloc(n * sizeof(float)) : 0, *DI = st ? xalloc(n * sizeof(float)) : 0;
  if (!A || (sh && !S) || (gl && !G) || (st && (!DO || !DI))) { xfree(A); xfree(S); xfree(G); xfree(DO); xfree(DI); return 0; }

  /* masked alpha */
  for (int y = 0; y < rh; y++)
    for (int x = 0; x < rw; x++) {
      int X = rx0 + x, Y = ry0 + y;
      int a = layer_px(L, X, Y)[3];
      if (L->lm_on && a) {
        const u8 *m = L->lm[(Y / TILE) * tiles_x + X / TILE];
        a = (a * (m ? m[(Y % TILE) * TILE + (X % TILE)] : L->lm_fill) + 127) / 255;
      }
      A[(usize)y * rw + x] = (u8)a;
    }

  if (sh) {
    int ox = (int)(sdx + (sdx >= 0 ? 0.5f : -0.5f)), oy = (int)(sdy + (sdy >= 0 ? 0.5f : -0.5f));
    float sp = clampf(P[FX_SH_SPREAD], 0, 0.99f);
    for (int y = 0; y < rh; y++)
      for (int x = 0; x < rw; x++) {
        int sx = x - ox, sy = y - oy;
        int v = (sx < 0 || sy < 0 || sx >= rw || sy >= rh) ? 0 : A[(usize)sy * rw + sx];
        S[(usize)y * rw + x] = clamp8((int)(v / (1.0f - sp) + 0.5f));
      }
    blur_plane8(S, rw, rh, P[FX_SH_SIZE] * 0.5f);
  }
  if (gl) {
    float sp = clampf(P[FX_GL_SPREAD], 0, 0.99f);
    for (usize i = 0; i < n; i++) G[i] = clamp8((int)(A[i] / (1.0f - sp) + 0.5f));
    blur_plane8(G, rw, rh, P[FX_GL_SIZE] * 0.5f);
    for (usize i = 0; i < n; i++) G[i] = clamp8(G[i] * 3 / 2); /* a glow should read as a halo */
  }
  if (st) {
    for (usize i = 0; i < n; i++) {
      DO[i] = A[i] >= 128 ? 0.0f : 1e20f; /* distance to the shape */
      DI[i] = A[i] >= 128 ? 1e20f : 0.0f; /* distance to the outside */
    }
    if (!edt2d(DO, rw, rh) || !edt2d(DI, rw, rh)) { xfree(A); xfree(S); xfree(G); xfree(DO); xfree(DI); return 0; }
  }

  float size = P[FX_ST_SIZE];
  int pos = (int)P[FX_ST_POS];
  float ro = pos == 0 ? size : pos == 1 ? size * 0.5f : 0.0f;
  float ri = pos == 2 ? size : pos == 1 ? size * 0.5f : 0.0f;

  for (int ty = ry0 / TILE; ty <= (ry1 - 1) / TILE; ty++)
    for (int tx = rx0 / TILE; tx <= (rx1 - 1) / TILE; tx++) {
      int t = ty * tiles_x + tx;
      int px0 = tx * TILE, py0 = ty * TILE;
      int ax = imax(rx0, px0), ay = imax(ry0, py0), ex = imin(rx1, px0 + TILE), ey = imin(ry1, py0 + TILE);
      u8 *U = 0, *O = 0;
      for (int y = ay; y < ey; y++)
        for (int x = ax; x < ex; x++) {
          usize i = (usize)(y - ry0) * rw + (x - rx0);
          float a = A[i] * (1.0f / 255.0f);
          float u[4] = {0, 0, 0, 0}, o[4] = {0, 0, 0, 0};
          if (sh) over_f(u, P[FX_SH_R], P[FX_SH_G], P[FX_SH_B], S[i] * (1.0f / 255.0f) * P[FX_SH_OP]);
          if (gl) over_f(u, P[FX_GL_R], P[FX_GL_G], P[FX_GL_B], G[i] * (1.0f / 255.0f) * P[FX_GL_OP]);
          if (st && ro > 0) over_f(u, P[FX_ST_R], P[FX_ST_G], P[FX_ST_B], clampf(ro + 0.5f - DO[i], 0, 1) * P[FX_ST_OP]);
          if (ov) over_f(o, P[FX_OV_R], P[FX_OV_G], P[FX_OV_B], a * P[FX_OV_OP]);
          if (st && ri > 0) over_f(o, P[FX_ST_R], P[FX_ST_G], P[FX_ST_B], clampf(ri + 0.5f - DI[i], 0, 1) * a * P[FX_ST_OP]);
          int li = ((y - py0) * TILE + (x - px0)) * 4;
          if (u[3] > 0.002f) {
            if (!U && !(U = L->fxu[t] = tile_alloc_zero())) goto oom;
            U[li] = clamp8((int)(u[0] + 0.5f)); U[li + 1] = clamp8((int)(u[1] + 0.5f));
            U[li + 2] = clamp8((int)(u[2] + 0.5f)); U[li + 3] = to8(u[3]);
          }
          if (o[3] > 0.002f) {
            if (!O && !(O = L->fxo[t] = tile_alloc_zero())) goto oom;
            O[li] = clamp8((int)(o[0] + 0.5f)); O[li + 1] = clamp8((int)(o[1] + 0.5f));
            O[li + 2] = clamp8((int)(o[2] + 0.5f)); O[li + 3] = to8(o[3]);
          }
        }
      dirty[t] = 1;
    }
  xfree(A); xfree(S); xfree(G); xfree(DO); xfree(DI);
  return 1;
oom:
  xfree(A); xfree(S); xfree(G); xfree(DO); xfree(DI);
  return 0;
}

/* ------------------------------------------------------------------ */
/* Whole-document changes: crop, canvas size, image size, rotate, flip */
/* ------------------------------------------------------------------ */
/*
 * A size change builds a brand-new document from the current one. The old
 * document is kept alive in a DocState, so undo is just swapping the two
 * (older undo patches still refer to the old document's tiles, which is
 * exactly the one that's current again after the swap).
 */

typedef struct {
  int w, h, tx, ty, tc;
  u8 *out, *dirty, *scratch;
  float *rowf;
  u8 **mask;
  u32 *mask_touched;
  int mask_live, owned, view_mask_id;
  Layer layers[MAX_LAYERS];
  int order[MAX_LAYERS];
  int order_n;
} DocState;

static void doc_stash(DocState *S) {
  S->w = doc_w; S->h = doc_h; S->tx = tiles_x; S->ty = tiles_y; S->tc = tile_count;
  S->out = out; S->dirty = dirty; S->scratch = scratch; S->rowf = rowf;
  S->mask = mask; S->mask_touched = mask_touched; S->mask_live = mask_live;
  S->owned = doc_owned; S->view_mask_id = view_mask_id;
  __builtin_memcpy(S->layers, layers, sizeof(layers));
  __builtin_memcpy(S->order, order, sizeof(order));
  S->order_n = order_n;
}

static void doc_unstash(const DocState *S) {
  doc_w = S->w; doc_h = S->h; tiles_x = S->tx; tiles_y = S->ty; tile_count = S->tc;
  out = S->out; dirty = S->dirty; scratch = S->scratch; rowf = S->rowf;
  mask = S->mask; mask_touched = S->mask_touched; mask_live = S->mask_live;
  doc_owned = S->owned; view_mask_id = S->view_mask_id;
  __builtin_memcpy(layers, S->layers, sizeof(layers));
  __builtin_memcpy(order, S->order, sizeof(order));
  order_n = S->order_n;
  outline_free();
  sel_ver++;
  __builtin_memset(dirty, 1, (usize)tile_count);
}

/* Sample a pixel of a stashed document (NULL outside it). */
static inline const u8 *st_px(const DocState *S, const Layer *L, int x, int y) {
  if (x < 0 || y < 0 || x >= S->w || y >= S->h) return 0;
  const u8 *t = L->tiles[(y / TILE) * S->tx + x / TILE];
  return t ? t + ((y % TILE) * TILE + (x % TILE)) * 4 : ZERO_PX;
}
static inline int st_m8(const DocState *S, u8 **tiles, int fill, int x, int y) {
  if (x < 0 || y < 0 || x >= S->w || y >= S->h) return fill;
  const u8 *t = tiles[(y / TILE) * S->tx + x / TILE];
  return t ? t[(y % TILE) * TILE + (x % TILE)] : fill;
}

/* Edge-clamped premultiplied bilinear sample of a stashed layer. */
static void st_bilinear(const DocState *S, const Layer *L, float x, float y, float *o) {
  x = clampf(x, 0.5f, S->w - 0.5f) - 0.5f;
  y = clampf(y, 0.5f, S->h - 0.5f) - 0.5f;
  int x0 = (int)x, y0 = (int)y;
  float fx = x - x0, fy = y - y0;
  o[0] = o[1] = o[2] = o[3] = 0;
  for (int j = 0; j < 2; j++)
    for (int i = 0; i < 2; i++) {
      const u8 *p = st_px(S, L, imin(x0 + i, S->w - 1), imin(y0 + j, S->h - 1));
      float wgt = (i ? fx : 1 - fx) * (j ? fy : 1 - fy) * p[3];
      o[0] += p[0] * wgt; o[1] += p[1] * wgt; o[2] += p[2] * wgt; o[3] += wgt;
    }
}
static float st_bilinear8(const DocState *S, u8 **tiles, int fill, float x, float y) {
  x = clampf(x, 0.5f, S->w - 0.5f) - 0.5f;
  y = clampf(y, 0.5f, S->h - 0.5f) - 0.5f;
  int x0 = (int)x, y0 = (int)y;
  float fx = x - x0, fy = y - y0, v = 0;
  for (int j = 0; j < 2; j++)
    for (int i = 0; i < 2; i++)
      v += st_m8(S, tiles, fill, imin(x0 + i, S->w - 1), imin(y0 + j, S->h - 1)) * (i ? fx : 1 - fx) * (j ? fy : 1 - fy);
  return v;
}

static void free_layer_arrays(Layer *L) {
  for (int t = 0; t < tile_count; t++) {
    if (L->tiles) tile_release(L->tiles[t]);
    if (L->lm) mtile_release(L->lm[t]);
    if (L->fxu) tile_release(L->fxu[t]);
    if (L->fxo) tile_release(L->fxo[t]);
  }
  xfree(L->tiles); xfree(L->touched); xfree(L->lm); xfree(L->lmt); xfree(L->fxu); xfree(L->fxo);
  xfree(L->adj_lut);
  xfree(L->adj_lut3);
}

/* Free everything the *current* globals point to (used on a stashed doc after unstashing it). */
static void free_current_doc(void) {
  for (int i = 0; i < MAX_LAYERS; i++)
    if (layers[i].alive) free_layer_arrays(&layers[i]);
  for (int t = 0; t < tile_count; t++) mtile_release(mask[t]);
  if (doc_owned) {
    xfree(out); xfree(dirty); xfree(scratch); xfree(rowf); xfree(mask); xfree(mask_touched);
  }
}

/*
 * Build a new w x h document. m = inverse map (new -> old): oldX = m0*x + m1*y + m2, oldY = m3*x + m4*y + m5.
 * resample = 0: exact pixel mapping (crop, canvas size, rotate, flip); areas outside the old canvas are
 *   transparent, except on layer ext_layer which gets the color ext (RGBA).
 * resample > 0: smooth resampling with that many supersamples per axis (image size).
 * Returns a handle to the old document (for doc_swap / doc_free), or 0 on failure.
 */
API(doc_derive)
int doc_derive(int w, int h, const float *m, int resample, int ext_layer, int er, int eg, int eb, int ea) {
  if (rec || w < 1 || h < 1 || w > 30000 || h > 30000) return 0;
  if ((u64)w * (u64)h * 4ull > 1600000000ull) return 0;
  DocState *old = xalloc(sizeof(DocState));
  if (!old) return 0;
  doc_stash(old);

  int tx = (w + TILE - 1) / TILE, ty = (h + TILE - 1) / TILE, tc = tx * ty;
  u8 *nout = xcalloc((usize)w * h * 4), *ndirty = xalloc((usize)tc), *nscratch = xalloc((usize)w * h);
  float *nrow = xalloc((usize)(w + 2) * sizeof(float));
  u8 **nmask = xcalloc((usize)tc * sizeof(u8 *));
  u32 *nmt = xcalloc((usize)tc * sizeof(u32));
  if (!nout || !ndirty || !nscratch || !nrow || !nmask || !nmt) {
    xfree(nout); xfree(ndirty); xfree(nscratch); xfree(nrow); xfree(nmask); xfree(nmt); xfree(old);
    return 0;
  }
  doc_w = w; doc_h = h; tiles_x = tx; tiles_y = ty; tile_count = tc;
  out = nout; dirty = ndirty; scratch = nscratch; rowf = nrow; mask = nmask; mask_touched = nmt;
  mask_live = 0; doc_owned = 1; view_mask_id = -1;
  __builtin_memset(dirty, 1, (usize)tc);
  outline_free();

  int ss = resample < 1 ? 1 : (resample > 4 ? 4 : resample);
  float inv_n = 1.0f / (ss * ss);
  __builtin_memset(layers, 0, sizeof(layers)); /* the old ones live on in `old` */
  for (int id = 0; id < MAX_LAYERS; id++) {
    Layer *O = &old->layers[id], *L = &layers[id];
    __builtin_memset(L, 0, sizeof(Layer));
    if (!O->alive) continue;
    L->visible = O->visible; L->blend = O->blend; L->opacity = O->opacity;
    L->lm_has = O->lm_has; L->lm_on = O->lm_on; L->lm_fill = O->lm_fill;
    L->ver = O->ver + 1;
    L->kind = O->kind; L->adj_type = O->adj_type;
    for (int i = 0; i < 3; i++) L->adj_p[i] = O->adj_p[i];
    if (O->adj_lut && (L->adj_lut = xalloc(768))) __builtin_memcpy(L->adj_lut, O->adj_lut, 768);
    L->adj_n = O->adj_n;
    L->adj_lut3 = 0;
    if (O->adj_lut3 && (L->adj_lut3 = xalloc((usize)O->adj_n * O->adj_n * O->adj_n * 3)))
      __builtin_memcpy(L->adj_lut3, O->adj_lut3, (usize)O->adj_n * O->adj_n * O->adj_n * 3);
    L->tiles = xcalloc((usize)tc * sizeof(u8 *)); L->touched = xcalloc((usize)tc * sizeof(u32));
    L->lm = xcalloc((usize)tc * sizeof(u8 *)); L->lmt = xcalloc((usize)tc * sizeof(u32));
    L->fxu = xcalloc((usize)tc * sizeof(u8 *)); L->fxo = xcalloc((usize)tc * sizeof(u8 *));
    if (!L->tiles || !L->touched || !L->lm || !L->lmt || !L->fxu || !L->fxo) goto fail;
    L->alive = 1;
    int has_mask = O->lm_has;
    for (int t = 0; t < tc; t++) {
      int x0, y0, tw, th;
      tile_extent(t, &x0, &y0, &tw, &th);
      int any = 0, mdiff = 0;
      __builtin_memset(gtmp, 0, TILE_BYTES);
      if (has_mask) __builtin_memset(gmtmp, O->lm_fill, MTILE_BYTES);
      for (int y = 0; y < th; y++)
        for (int x = 0; x < tw; x++) {
          u8 *d = gtmp + (y * TILE + x) * 4;
          float cx = x0 + x + 0.5f, cy = y0 + y + 0.5f;
          if (!resample) {
            float sx = m[0] * cx + m[1] * cy + m[2], sy = m[3] * cx + m[4] * cy + m[5];
            int ix = (int)__builtin_floorf(sx), iy = (int)__builtin_floorf(sy);
            const u8 *p = st_px(old, O, ix, iy);
            if (p) { d[0] = p[0]; d[1] = p[1]; d[2] = p[2]; d[3] = p[3]; }
            else if (id == ext_layer) { d[0] = (u8)er; d[1] = (u8)eg; d[2] = (u8)eb; d[3] = (u8)ea; }
            if (has_mask) gmtmp[y * TILE + x] = (u8)st_m8(old, O->lm, O->lm_fill, ix, iy);
          } else {
            float acc4[4] = {0, 0, 0, 0}, o[4], mv = 0;
            for (int j = 0; j < ss; j++)
              for (int i = 0; i < ss; i++) {
                float px = x0 + x + (i + 0.5f) / ss, py = y0 + y + (j + 0.5f) / ss;
                float sx = m[0] * px + m[1] * py + m[2], sy = m[3] * px + m[4] * py + m[5];
                st_bilinear(old, O, sx, sy, o);
                acc4[0] += o[0]; acc4[1] += o[1]; acc4[2] += o[2]; acc4[3] += o[3];
                if (has_mask) mv += st_bilinear8(old, O->lm, O->lm_fill, sx, sy);
              }
            if (acc4[3] > 0.0f) {
              float ia = 1.0f / acc4[3];
              d[0] = clamp8((int)(acc4[0] * ia + 0.5f)); d[1] = clamp8((int)(acc4[1] * ia + 0.5f));
              d[2] = clamp8((int)(acc4[2] * ia + 0.5f)); d[3] = clamp8((int)(acc4[3] * inv_n + 0.5f));
            }
            if (has_mask) gmtmp[y * TILE + x] = clamp8((int)(mv * inv_n + 0.5f));
          }
          any |= d[3];
          if (has_mask) mdiff |= gmtmp[y * TILE + x] != O->lm_fill;
        }
      if (any) {
        if (!(L->tiles[t] = tile_alloc())) goto fail;
        __builtin_memcpy(L->tiles[t], gtmp, TILE_BYTES);
      }
      if (mdiff) {
        if (!(L->lm[t] = mtile_alloc())) goto fail;
        __builtin_memcpy(L->lm[t], gmtmp, MTILE_BYTES);
      }
    }
  }
  /* the selection follows the same mapping */
  if (old->mask_live) {
    for (int t = 0; t < tc; t++) {
      int x0, y0, tw, th, nz = 0;
      tile_extent(t, &x0, &y0, &tw, &th);
      __builtin_memset(gmtmp, 0, MTILE_BYTES);
      for (int y = 0; y < th; y++)
        for (int x = 0; x < tw; x++) {
          float cx = x0 + x + 0.5f, cy = y0 + y + 0.5f;
          float sx = m[0] * cx + m[1] * cy + m[2], sy = m[3] * cx + m[4] * cy + m[5];
          int v = resample ? clamp8((int)(st_bilinear8(old, old->mask, 0, sx, sy) + 0.5f))
                           : st_m8(old, old->mask, 0, (int)__builtin_floorf(sx), (int)__builtin_floorf(sy));
          gmtmp[y * TILE + x] = (u8)v;
          nz |= v;
        }
      if (!nz) continue;
      u8 *mt = mtile_alloc();
      if (!mt) goto fail;
      __builtin_memcpy(mt, gmtmp, MTILE_BYTES);
      set_mask(t, mt);
    }
  }
  __builtin_memcpy(order, old->order, sizeof(order));
  order_n = old->order_n;
  sel_ver++;
  return (int)(usize)old;

fail: /* out of memory: throw the half-built document away and go back */
  free_current_doc();
  doc_unstash(old);
  xfree(old);
  return 0;
}

/* Swap the current document with a stashed one; the handle then holds the other. */
API(doc_swap) void doc_swap(int handle) {
  DocState *other = (DocState *)(usize)handle;
  if (!other || rec) return;
  DocState *tmp = xalloc(sizeof(DocState));
  if (!tmp) return;
  doc_stash(tmp);
  doc_unstash(other);
  __builtin_memcpy(other, tmp, sizeof(DocState));
  xfree(tmp);
}

/* Free a stashed (inactive) document. */
API(doc_free) void doc_free(int handle) {
  DocState *S = (DocState *)(usize)handle;
  if (!S) return;
  DocState *cur = xalloc(sizeof(DocState));
  if (!cur) return;
  doc_stash(cur);
  doc_unstash(S);
  free_current_doc();
  doc_unstash(cur);
  xfree(cur);
  xfree(S);
}

/* Write an 8-bit mask rectangle (w*h bytes) into a layer's mask at (x, y). */
API(mask_write_rect) void mask_write_rect(int id, int x, int y, int w, int h, const u8 *src) {
  Layer *L = get_layer(id);
  if (!L) return;
  int x0 = imax(x, 0), y0 = imax(y, 0), x1 = imin(x + w, doc_w), y1 = imin(y + h, doc_h);
  if (x0 >= x1 || y0 >= y1) return;
  for (int ty = y0 / TILE; ty <= (y1 - 1) / TILE; ty++)
    for (int tx = x0 / TILE; tx <= (x1 - 1) / TILE; tx++) {
      int t = ty * tiles_x + tx;
      u8 *m = lm_writable(id, t);
      if (!m) return;
      int px0 = tx * TILE, py0 = ty * TILE;
      for (int yy = imax(y0, py0); yy < imin(y1, py0 + TILE); yy++)
        for (int xx = imax(x0, px0); xx < imin(x1, px0 + TILE); xx++)
          m[(yy - py0) * TILE + (xx - px0)] = src[(usize)(yy - y) * w + (xx - x)];
      lm_compact(id, t);
      dirty[t] = 1;
    }
}

/* Read a layer's whole mask as an 8-bit plane (doc_w * doc_h). */
API(mask_read_plane) void mask_read_plane(int id, u8 *dst) {
  Layer *L = get_layer(id);
  if (!L) return;
  lm_to_scratch(L);
  __builtin_memcpy(dst, scratch, (usize)doc_w * doc_h);
}

/* ------------------------------------------------------------------ */
/* Retouching: Sharpen, Dodge/Burn, Smudge                             */
/* ------------------------------------------------------------------ */

/* Shared falloff for round brushes; returns 0..1 coverage of pixel (x, y). */
static inline float dab_falloff(float cx, float cy, float radius, float inner, float ring, int x, int y) {
  float dx = x + 0.5f - cx, dy = y + 0.5f - cy;
  float d = __builtin_sqrtf(dx * dx + dy * dy);
  float f = clampf(radius + 0.5f - d, 0.0f, 1.0f);
  if (f > 0 && ring > 0.0001f && d > inner) {
    float u = clampf((d - inner) / ring, 0.0f, 1.0f);
    f *= 1.0f - u * u * (3.0f - 2.0f * u);
  }
  return f;
}

/* Sharpen tool dab: pushes pixels away from their local average (alpha unchanged). */
API(sharpen_dab)
void sharpen_dab(int id, float cx, float cy, float radius, float hardness, float strength) {
  Layer *L = get_layer(id);
  if (!L || strength <= 0.0f) return;
  if (radius < 0.5f) radius = 0.5f;
  int x0 = imax((int)(cx - radius - 1), 0), y0 = imax((int)(cy - radius - 1), 0);
  int x1 = imin((int)(cx + radius + 2), doc_w), y1 = imin((int)(cy + radius + 2), doc_h);
  if (x0 >= x1 || y0 >= y1) return;
  int sx0 = imax(x0 - 1, 0), sy0 = imax(y0 - 1, 0), sx1 = imin(x1 + 1, doc_w), sy1 = imin(y1 + 1, doc_h);
  int sw = sx1 - sx0, sh = sy1 - sy0;
  float *A = xalloc((usize)sw * sh * 4 * sizeof(float));
  if (!A) return;
  for (int y = 0; y < sh; y++)
    for (int x = 0; x < sw; x++) {
      const u8 *p = layer_px(L, sx0 + x, sy0 + y);
      float a = p[3] * (1.0f / 255.0f), *q = A + ((usize)y * sw + x) * 4;
      q[0] = p[0] * a; q[1] = p[1] * a; q[2] = p[2] * a; q[3] = p[3];
    }
  float inner = radius * clampf(hardness, 0, 1), ring = radius - inner;
  strength = clampf(strength, 0, 1) * 0.5f;
  for (int ty = y0 / TILE; ty <= (y1 - 1) / TILE; ty++)
    for (int tx = x0 / TILE; tx <= (x1 - 1) / TILE; tx++) {
      int t = ty * tiles_x + tx;
      const u8 *st = mask[t];
      if ((mask_live && !st) || !L->tiles[t]) continue;
      u8 *tile = writable(id, t, 0);
      dirty[t] = 1;
      int px0 = tx * TILE, py0 = ty * TILE;
      for (int y = imax(y0, py0); y < imin(y1, py0 + TILE); y++)
        for (int x = imax(x0, px0); x < imin(x1, px0 + TILE); x++) {
          int li = (y - py0) * TILE + (x - px0);
          u8 *p = tile + li * 4;
          if (!p[3]) continue;
          float f = dab_falloff(cx, cy, radius, inner, ring, x, y) * strength;
          if (st) f *= st[li] * (1.0f / 255.0f);
          if (f <= 0) continue;
          /* 3x3 average from the snapshot */
          float avg[3] = {0, 0, 0};
          int cnt = 0;
          for (int j = -1; j <= 1; j++)
            for (int i = -1; i <= 1; i++) {
              int X = imin(imax(x + i, sx0), sx1 - 1) - sx0, Y = imin(imax(y + j, sy0), sy1 - 1) - sy0;
              const float *q = A + ((usize)Y * sw + X) * 4;
              avg[0] += q[0]; avg[1] += q[1]; avg[2] += q[2];
              cnt++;
            }
          const float *me = A + ((usize)(y - sy0) * sw + (x - sx0)) * 4;
          float a = me[3] * (1.0f / 255.0f);
          for (int c = 0; c < 3; c++) {
            float pm = me[c] + (me[c] - avg[c] / cnt) * f * 2.0f;
            p[c] = clamp8((int)(pm / a + 0.5f));
          }
        }
    }
  xfree(A);
}

/* Dodge (mode 0) lightens, Burn (mode 1) darkens. range: 0 shadows, 1 midtones, 2 highlights. */
API(tone_dab)
void tone_dab(int id, float cx, float cy, float radius, float hardness, int mode, int range, float exposure) {
  Layer *L = get_layer(id);
  if (!L || exposure <= 0) return;
  if (radius < 0.5f) radius = 0.5f;
  int x0 = imax((int)(cx - radius - 1), 0), y0 = imax((int)(cy - radius - 1), 0);
  int x1 = imin((int)(cx + radius + 2), doc_w), y1 = imin((int)(cy + radius + 2), doc_h);
  if (x0 >= x1 || y0 >= y1) return;
  float inner = radius * clampf(hardness, 0, 1), ring = radius - inner;
  exposure = clampf(exposure, 0, 1) * 0.35f; /* per dab; strokes build up */
  for (int ty = y0 / TILE; ty <= (y1 - 1) / TILE; ty++)
    for (int tx = x0 / TILE; tx <= (x1 - 1) / TILE; tx++) {
      int t = ty * tiles_x + tx;
      const u8 *st = mask[t];
      if ((mask_live && !st) || !L->tiles[t]) continue;
      u8 *tile = writable(id, t, 0);
      dirty[t] = 1;
      int px0 = tx * TILE, py0 = ty * TILE;
      for (int y = imax(y0, py0); y < imin(y1, py0 + TILE); y++)
        for (int x = imax(x0, px0); x < imin(x1, px0 + TILE); x++) {
          int li = (y - py0) * TILE + (x - px0);
          u8 *p = tile + li * 4;
          if (!p[3]) continue;
          float f = dab_falloff(cx, cy, radius, inner, ring, x, y) * exposure;
          if (st) f *= st[li] * (1.0f / 255.0f);
          if (f <= 0) continue;
          float l = (0.299f * p[0] + 0.587f * p[1] + 0.114f * p[2]) / 255.0f;
          float w = range == 0 ? (1 - l) * (1 - l) : range == 2 ? l * l : 1 - (2 * l - 1) * (2 * l - 1);
          float k = f * clampf(w * 1.6f, 0, 1);
          for (int c = 0; c < 3; c++)
            p[c] = clamp8((int)(mode == 0 ? p[c] + (255 - p[c]) * k + 0.5f : p[c] - p[c] * k + 0.5f));
        }
    }
}

/* Smudge: a buffer of picked-up paint is carried along the stroke. */
static float *smudge_buf;
static int smudge_r;

static void smudge_pick(Layer *L, int ix, int iy, float keep) {
  int n = 2 * smudge_r + 1;
  for (int j = 0; j < n; j++)
    for (int i = 0; i < n; i++) {
      int X = imin(imax(ix - smudge_r + i, 0), doc_w - 1), Y = imin(imax(iy - smudge_r + j, 0), doc_h - 1);
      const u8 *p = layer_px(L, X, Y);
      float a = p[3] / 255.0f, *b = smudge_buf + ((usize)j * n + i) * 4;
      float v[4] = {p[0] * a, p[1] * a, p[2] * a, (float)p[3]};
      for (int c = 0; c < 4; c++) b[c] = keep >= 0 ? b[c] * keep + v[c] * (1 - keep) : v[c];
    }
}

API(smudge_begin) void smudge_begin(int id, float cx, float cy, float radius) {
  Layer *L = get_layer(id);
  xfree(smudge_buf);
  smudge_buf = 0;
  if (!L) return;
  smudge_r = imax(1, (int)(radius + 1.5f));
  int n = 2 * smudge_r + 1;
  smudge_buf = xalloc((usize)n * n * 4 * sizeof(float));
  if (smudge_buf) smudge_pick(L, (int)cx, (int)cy, -1);
}

API(smudge_dab) void smudge_dab(int id, float cx, float cy, float radius, float hardness, float strength) {
  Layer *L = get_layer(id);
  if (!L || !smudge_buf) return;
  strength = clampf(strength, 0, 1);
  int ix = (int)cx, iy = (int)cy, R = smudge_r, n = 2 * R + 1;
  if (radius > R - 0.5f) radius = R - 0.5f;
  float inner = radius * clampf(hardness, 0, 1), ring = radius - inner;
  int x0 = imax(ix - R, 0), y0 = imax(iy - R, 0), x1 = imin(ix + R + 1, doc_w), y1 = imin(iy + R + 1, doc_h);
  if (x0 >= x1 || y0 >= y1) return;
  for (int ty = y0 / TILE; ty <= (y1 - 1) / TILE; ty++)
    for (int tx = x0 / TILE; tx <= (x1 - 1) / TILE; tx++) {
      int t = ty * tiles_x + tx;
      const u8 *st = mask[t];
      if (mask_live && !st) continue;
      u8 *tile = writable(id, t, 1);
      if (!tile) return;
      dirty[t] = 1;
      int px0 = tx * TILE, py0 = ty * TILE;
      for (int y = imax(y0, py0); y < imin(y1, py0 + TILE); y++)
        for (int x = imax(x0, px0); x < imin(x1, px0 + TILE); x++) {
          int li = (y - py0) * TILE + (x - px0);
          float f = dab_falloff((float)ix + 0.5f, (float)iy + 0.5f, radius, inner, ring, x, y) * strength;
          if (st) f *= st[li] * (1.0f / 255.0f);
          if (f <= 0) continue;
          u8 *p = tile + li * 4;
          const float *b = smudge_buf + ((usize)(y - iy + R) * n + (x - ix + R)) * 4;
          float a = p[3] / 255.0f;
          float pm[4] = {p[0] * a, p[1] * a, p[2] * a, (float)p[3]};
          for (int c = 0; c < 4; c++) pm[c] += (b[c] - pm[c]) * f;
          if (pm[3] < 0.5f) { p[3] = 0; continue; }
          for (int c = 0; c < 3; c++) p[c] = clamp8((int)(pm[c] * 255.0f / pm[3] + 0.5f));
          p[3] = clamp8((int)(pm[3] + 0.5f));
        }
    }
  /* pick up some of what's under the brush now */
  smudge_pick(L, ix, iy, strength);
}

static void smudge_reset(void) { smudge_buf = 0; }

API(smudge_end) void smudge_end(void) {
  xfree(smudge_buf);
  smudge_buf = 0;
}

/* ------------------------------------------------------------------ */
/* Blend modes (W3C Compositing and Blending Level 1)                  */
/* ------------------------------------------------------------------ */

enum {
  B_NORMAL, B_MULTIPLY, B_SCREEN, B_OVERLAY, B_DARKEN, B_LIGHTEN, B_DODGE, B_BURN,
  B_HARD, B_SOFT, B_DIFF, B_EXCL, B_ADD, B_SUB, B_HUE, B_SAT, B_COLOR, B_LUM, B_PASS
};

static inline float bm_screen(float b, float s) { return b + s - b * s; }
static inline float bm_hard(float b, float s) {
  return s <= 0.5f ? b * 2.0f * s : bm_screen(b, 2.0f * s - 1.0f);
}
static inline float bm_soft(float b, float s) {
  if (s <= 0.5f) return b - (1.0f - 2.0f * s) * b * (1.0f - b);
  float d = b <= 0.25f ? ((16.0f * b - 12.0f) * b + 4.0f) * b : __builtin_sqrtf(b);
  return b + (2.0f * s - 1.0f) * (d - b);
}
static inline float bm_dodge(float b, float s) {
  if (b <= 0.0f) return 0.0f;
  if (s >= 1.0f) return 1.0f;
  float v = b / (1.0f - s);
  return v > 1.0f ? 1.0f : v;
}
static inline float bm_burn(float b, float s) {
  if (b >= 1.0f) return 1.0f;
  if (s <= 0.0f) return 0.0f;
  float v = (1.0f - b) / s;
  return 1.0f - (v > 1.0f ? 1.0f : v);
}

static inline float sep(int m, float b, float s) {
  switch (m) {
    case B_MULTIPLY: return b * s;
    case B_SCREEN: return bm_screen(b, s);
    case B_OVERLAY: return bm_hard(s, b);
    case B_DARKEN: return b < s ? b : s;
    case B_LIGHTEN: return b > s ? b : s;
    case B_DODGE: return bm_dodge(b, s);
    case B_BURN: return bm_burn(b, s);
    case B_HARD: return bm_hard(b, s);
    case B_SOFT: return bm_soft(b, s);
    case B_DIFF: return b > s ? b - s : s - b;
    case B_EXCL: return b + s - 2.0f * b * s;
    case B_ADD: return b + s > 1.0f ? 1.0f : b + s;
    case B_SUB: return b - s < 0.0f ? 0.0f : b - s;
    default: return s;
  }
}

static inline float lum(const float *c) { return 0.3f * c[0] + 0.59f * c[1] + 0.11f * c[2]; }
static inline float mn3(const float *c) { float m = c[0] < c[1] ? c[0] : c[1]; return m < c[2] ? m : c[2]; }
static inline float mx3(const float *c) { float m = c[0] > c[1] ? c[0] : c[1]; return m > c[2] ? m : c[2]; }

static void clip_color(float *c) {
  float l = lum(c), n = mn3(c), x = mx3(c);
  if (n < 0.0f) for (int i = 0; i < 3; i++) c[i] = l + (c[i] - l) * l / (l - n);
  if (x > 1.0f) for (int i = 0; i < 3; i++) c[i] = l + (c[i] - l) * (1.0f - l) / (x - l);
}
static void set_lum(float *c, float l) {
  float d = l - lum(c);
  for (int i = 0; i < 3; i++) c[i] += d;
  clip_color(c);
}
static void set_sat(float *c, float s) {
  float n = mn3(c), x = mx3(c);
  for (int i = 0; i < 3; i++) c[i] = x > n ? (c[i] - n) * s / (x - n) : 0.0f;
}

static void nonsep(int m, const float *b, const float *s, float *o) {
  float t[3];
  switch (m) {
    case B_HUE:
      t[0] = s[0]; t[1] = s[1]; t[2] = s[2];
      set_sat(t, mx3(b) - mn3(b));
      set_lum(t, lum(b));
      break;
    case B_SAT:
      t[0] = b[0]; t[1] = b[1]; t[2] = b[2];
      set_sat(t, mx3(s) - mn3(s));
      set_lum(t, lum(b));
      break;
    case B_COLOR:
      t[0] = s[0]; t[1] = s[1]; t[2] = s[2];
      set_lum(t, lum(b));
      break;
    default: /* B_LUM */
      t[0] = b[0]; t[1] = b[1]; t[2] = b[2];
      set_lum(t, lum(s));
      break;
  }
  o[0] = t[0]; o[1] = t[1]; o[2] = t[2];
}

/* Blend one straight-colour source pixel s (0..1) with coverage as onto premultiplied a. */
static inline void blend_px(float *a, const float *s, float as, int mode) {
  {
    float ab = a[3];
    float k = 1.0f - as;

    if (mode == B_NORMAL || ab <= 0.0f) {
      a[0] = s[0] * as + a[0] * k;
      a[1] = s[1] * as + a[1] * k;
      a[2] = s[2] * as + a[2] * k;
    } else {
      float ib = 1.0f / ab;
      float b[3] = {a[0] * ib, a[1] * ib, a[2] * ib};
      float m[3];
      if (mode >= B_HUE) {
        nonsep(mode, b, s, m);
      } else {
        m[0] = sep(mode, b[0], s[0]);
        m[1] = sep(mode, b[1], s[1]);
        m[2] = sep(mode, b[2], s[2]);
      }
      for (int c = 0; c < 3; c++) {
        float mixed = (1.0f - ab) * s[c] + ab * m[c];
        a[c] = as * mixed + k * a[c];
      }
    }
    a[3] = as + ab * k;
  }
}

/* Blend one layer tile onto the premultiplied float accumulator. */
static void blend_tile(float *A, const u8 *src, float opacity, int mode, const u8 *lmask) {
  const float inv = 1.0f / 255.0f;
  for (int i = 0; i < TILE_PX; i++) {
    const u8 *p = src + i * 4;
    if (!p[3]) continue;
    float as = p[3] * inv * opacity;
    if (lmask) {
      if (!lmask[i]) continue;
      as *= lmask[i] * inv;
    }
    float s[3] = {p[0] * inv, p[1] * inv, p[2] * inv};
    blend_px(A + i * 4, s, as, mode);
  }
}

/* Blend an isolated group's premultiplied accumulator S onto D. */
static void blend_acc(float *D, const float *S, float opacity, int mode, const u8 *lmask) {
  for (int i = 0; i < TILE_PX; i++) {
    const float *p = S + i * 4;
    float pa = p[3];
    if (pa <= 0.0f) continue;
    float as = pa * opacity;
    if (lmask) {
      if (!lmask[i]) continue;
      as *= lmask[i] * (1.0f / 255.0f);
    }
    float ip = 1.0f / pa;
    float s[3] = {clampf(p[0] * ip, 0, 1), clampf(p[1] * ip, 0, 1), clampf(p[2] * ip, 0, 1)};
    blend_px(D + i * 4, s, as, mode);
  }
}

/* Apply an adjustment layer to everything already in the accumulator. */
static void apply_adjust(float *A, const Layer *L, const u8 *lmask, float opacity) {
  float hs = L->adj_p[0] / 360.0f, sf = L->adj_p[1] / 100.0f, lf = L->adj_p[2] / 100.0f;
  for (int i = 0; i < TILE_PX; i++) {
    float *a = A + i * 4;
    float al = a[3];
    if (al <= 0.0f) continue;
    float w = opacity * (lmask ? lmask[i] * (1.0f / 255.0f) : 1.0f);
    if (w <= 0.0f) continue;
    float ia = 1.0f / al;
    float c[3] = {clampf(a[0] * ia, 0, 1), clampf(a[1] * ia, 0, 1), clampf(a[2] * ia, 0, 1)}, n[3];
    if (L->adj_type == 1 && L->adj_lut) {
      for (int k = 0; k < 3; k++) n[k] = L->adj_lut[k * 256 + (int)(c[k] * 255.0f + 0.5f)] * (1.0f / 255.0f);
    } else if (L->adj_type == 3 && L->adj_lut3) {
      lut3_sample(L->adj_lut3, L->adj_n, c[0], c[1], c[2], n);
    } else if (L->adj_type == 2) {
      float H, S, Lh;
      rgb_to_hsl(c[0], c[1], c[2], &H, &S, &Lh);
      H += hs;
      H -= (float)(int)H;
      if (H < 0) H += 1.0f;
      S = clampf(sf < 0 ? S * (1.0f + sf) : S + (1.0f - S) * sf * S, 0.0f, 1.0f);
      Lh = lf < 0 ? Lh * (1.0f + lf) : Lh + (1.0f - Lh) * lf;
      hsl_to_rgb(H, S, Lh, &n[0], &n[1], &n[2]);
    } else {
      continue;
    }
    for (int k = 0; k < 3; k++) a[k] = (c[k] + (n[k] - c[k]) * w) * al;
  }
}

/* ------------------------------------------------------------------ */
/* Compositing                                                         */
/* ------------------------------------------------------------------ */

static void write_out(int t, const float *A);

/* Composite the layers named by `codes` for tile t into C->accs[0] (premultiplied float). */
static void composite_acc(int t, Ctx *C, const int *codes, int ncodes) {
  float *acc = C->accs[0];
  u8 *gtmp = C->g, *gmtmp = C->gm, *gtmp2 = C->g2;
  float *A = acc, *stack[MAX_DEPTH], mult[MAX_DEPTH];
  int iso[MAX_DEPTH], gids[MAX_DEPTH], d = 0, skip = 0;
  stack[0] = acc;
  mult[0] = 1.0f;
  __builtin_memset(acc, 0, (usize)TILE_PX * 4 * sizeof(float));
  for (int i = 0; i < ncodes; i++) {
    int code = codes[i];
    if (code & ORD_BEGIN) {
      if (skip) { skip++; continue; }
      Layer *G = get_layer(code & 0xFFFF);
      if (!G || !G->visible || G->opacity <= 0.0f || d + 1 >= MAX_DEPTH) { skip = 1; continue; }
      d++;
      gids[d] = code & 0xFFFF;
      iso[d] = !(G->blend == B_PASS && !G->lm_on);
      if (iso[d]) {
        stack[d] = C->accs[d];
        mult[d] = 1.0f;
        __builtin_memset(stack[d], 0, (usize)TILE_PX * 4 * sizeof(float));
      } else {
        stack[d] = stack[d - 1];
        mult[d] = mult[d - 1] * G->opacity;
      }
      A = stack[d];
      continue;
    }
    if (code & ORD_END) {
      if (skip) { skip--; continue; }
      if (d == 0) continue;
      if (iso[d]) {
        Layer *G = get_layer(gids[d]);
        const u8 *gm = 0;
        int hidden = 0;
        if (G->lm_on) {
          gm = G->lm[t];
          if (!gm && G->lm_fill == 0) hidden = 1;
        }
        if (!hidden) blend_acc(stack[d - 1], stack[d], G->opacity * mult[d - 1], G->blend == B_PASS ? B_NORMAL : G->blend, gm);
      }
      d--;
      A = stack[d];
      continue;
    }
    if (skip) continue;
    Layer *L = get_layer(code);
    if (!L || !L->visible || L->opacity <= 0.0f) continue;
    float op = L->opacity * mult[d];
    if (L->kind == K_ADJUST) {
      const u8 *lmask = 0;
      if (L->lm_on) {
        lmask = L->lm[t];
        if (!lmask && L->lm_fill == 0) continue;
      }
      apply_adjust(A, L, lmask, op);
      continue;
    }
    if (L->kind != K_PIXELS) continue;
    int moved = L->ox || L->oy;
    if (L->fx_on) { /* shadow / glow / outside stroke go underneath */
      const u8 *u = L->fxu[t];
      if (moved) u = gather(L->fxu, 4, t, L->ox, L->oy, gtmp2) ? gtmp2 : 0;
      if (u) blend_tile(A, u, op, B_NORMAL, 0);
    }
    const u8 *src = L->tiles[t];
    if (moved) src = gather(L->tiles, 4, t, L->ox, L->oy, gtmp) ? gtmp : 0;
    if (!src) continue;
    const u8 *lmask = 0;
    if (L->lm_on) {
      if (moved) {
        gather_fill(L->lm, t, L->ox, L->oy, gmtmp, L->lm_fill);
        lmask = gmtmp;
      } else {
        lmask = L->lm[t];
        if (!lmask && L->lm_fill == 0) continue; /* fully hidden here */
      }
    }
    blend_tile(A, src, op, L->blend == B_PASS ? B_NORMAL : L->blend, lmask);
    if (L->fx_on) { /* color overlay / inside stroke go on top */
      const u8 *o = L->fxo[t];
      if (moved) o = gather(L->fxo, 4, t, L->ox, L->oy, gtmp2) ? gtmp2 : 0;
      if (o) blend_tile(A, o, op, B_NORMAL, 0);
    }
  }
  while (d > 0) { /* unbalanced order (shouldn't happen): fold open groups */
    if (iso[d]) blend_acc(stack[d - 1], stack[d], 1.0f, B_NORMAL, 0);
    d--;
  }
}

static void composite_tile_ctx(int t, Ctx *C) {
  int tx = t % tiles_x, ty = t / tiles_x;
  int x0 = tx * TILE, y0 = ty * TILE;
  int w = imin(TILE, doc_w - x0);
  int h = imin(TILE, doc_h - y0);

  Layer *V = view_mask_id >= 0 ? get_layer(view_mask_id) : 0;
  if (V) { /* show the mask itself as a grayscale image */
    const u8 *m = V->lm[t];
    for (int y = 0; y < h; y++) {
      u8 *o = out + ((usize)(y0 + y) * (usize)doc_w + (usize)x0) * 4;
      for (int x = 0; x < w; x++, o += 4) {
        u8 v = m ? m[y * TILE + x] : V->lm_fill;
        o[0] = o[1] = o[2] = v;
        o[3] = 255;
      }
    }
    return;
  }

  composite_acc(t, C, order, order_n);
  write_out(t, C->accs[0]);
}

static void write_out(int t, const float *acc) {
  int tx = t % tiles_x, ty = t / tiles_x;
  int x0 = tx * TILE, y0 = ty * TILE;
  int w = imin(TILE, doc_w - x0);
  int h = imin(TILE, doc_h - y0);
  for (int y = 0; y < h; y++) {
    const float *a = acc + (y * TILE) * 4;
    u8 *o = out + ((usize)(y0 + y) * (usize)doc_w + (usize)x0) * 4;
    for (int x = 0; x < w; x++, a += 4, o += 4) {
      float al = a[3];
      if (al <= 0.0f) {
        o[0] = o[1] = o[2] = o[3] = 0;
      } else {
        float ia = 1.0f / al;
        o[0] = to8(a[0] * ia);
        o[1] = to8(a[1] * ia);
        o[2] = to8(a[2] * ia);
        o[3] = to8(al);
      }
    }
  }
}

static void composite_tile(int t) { composite_tile_ctx(t, &main_ctx); }

/* ---- threaded compositing: the main thread collects dirty tiles, workers composite slices ---- */

/* Clear the dirty flags into `list` (tile indices); rect_ptr() gets the bounding box. Returns the count. */
API(dirty_collect) int dirty_collect(int *list) {
  int n = 0, minx = tiles_x, miny = tiles_y, maxx = -1, maxy = -1;
  for (int t = 0; t < tile_count; t++) {
    if (!dirty[t]) continue;
    dirty[t] = 0;
    list[n++] = t;
    int tx = t % tiles_x, ty = t / tiles_x;
    minx = imin(minx, tx); miny = imin(miny, ty);
    maxx = imax(maxx, tx); maxy = imax(maxy, ty);
  }
  if (!n) { rect[0] = rect[1] = rect[2] = rect[3] = 0; return 0; }
  rect[0] = minx * TILE;
  rect[1] = miny * TILE;
  rect[2] = imin((maxx + 1) * TILE, doc_w) - rect[0];
  rect[3] = imin((maxy + 1) * TILE, doc_h) - rect[1];
  return n;
}

/* Composite list[a..b) with the given context (0 = the main thread's). Safe to run on several threads at once. */
API(composite_list) void composite_list(const int *list, int a, int b, Ctx *C) {
  if (!C) C = &main_ctx;
  for (int k = a; k < b; k++) composite_tile_ctx(list[k], C);
}

/* Work sharing: every thread pulls the next item off a shared counter until the list runs out. */
/* done (optional) counts finished tiles, so the main thread can tell when every thread is through. */
API(composite_work) void composite_work(const int *list, int n, int *counter, int *done, Ctx *C) {
  if (!C) C = &main_ctx;
  for (;;) {
    int k = __atomic_fetch_add(counter, 1, __ATOMIC_RELAXED);
    if (k >= n) break;
    composite_tile_ctx(list[k], C);
    if (done) __atomic_fetch_add(done, 1, __ATOMIC_RELEASE);
  }
}

/* A compositor context for a worker thread; group levels are added by ctx_reserve. */
API(ctx_create) Ctx *ctx_create(void) {
  Ctx *C = xalloc(sizeof(Ctx));
  if (!C) return 0;
  __builtin_memset(C, 0, sizeof(Ctx));
  C->accs[0] = xalloc((usize)TILE_PX * 4 * sizeof(float));
  C->g = xalloc(TILE_BYTES); C->gm = xalloc(MTILE_BYTES); C->g2 = xalloc(TILE_BYTES);
  return C->accs[0] && C->g && C->gm && C->g2 ? C : 0;
}

/* Deepest group nesting in the current layer order. */
static int order_depth(void) {
  int d = 0, m = 0;
  for (int i = 0; i < order_n; i++) {
    if (order[i] & ORD_BEGIN) m = imax(m, ++d);
    else if (order[i] & ORD_END) d--;
  }
  return imin(m, MAX_DEPTH - 1);
}

/* Make sure C has an accumulator for every group level the order needs (main thread only). */
API(ctx_reserve) int ctx_reserve(Ctx *C) {
  int need = order_depth();
  for (int i = 1; i <= need; i++)
    if (!C->accs[i] && !(C->accs[i] = xalloc((usize)TILE_PX * 4 * sizeof(float)))) return 0;
  return 1;
}

/* Worker threads run with their own stack. */
API(thread_set_stack) void thread_set_stack(void *top) {
  __asm__ volatile("local.get %0\n\tglobal.set __stack_pointer" : : "r"(top));
}

/* ------------------------------------------------------------------ */
/* Merging                                                             */
/* ------------------------------------------------------------------ */

/*
 * Flatten the layers named by `codes` (same format as the order) into layer dst,
 * baking blend modes, opacity, masks, effects and adjustments. dst may be one of
 * them. bg_a > 0 puts a solid background color underneath (Flatten Image).
 * Recorded for undo.
 */
API(layer_merge) void layer_merge(int dst, const int *codes, int n, int br, int bgc, int bb, int ba) {
  Layer *D = get_layer(dst);
  if (!D) return;
  float bga = ba / 255.0f, bg[3] = {br / 255.0f * bga, bgc / 255.0f * bga, bb / 255.0f * bga};
  for (int t = 0; t < tile_count; t++) {
    composite_acc(t, &main_ctx, codes, n);
    float *acc = main_ctx.accs[0];
    int x0, y0, w, h, any = 0;
    tile_extent(t, &x0, &y0, &w, &h);
    for (int y = 0; y < h; y++)
      for (int x = 0; x < w; x++) {
        float *a = acc + (y * TILE + x) * 4;
        if (bga > 0) {
          float k = 1.0f - a[3];
          a[0] += bg[0] * k; a[1] += bg[1] * k; a[2] += bg[2] * k; a[3] += bga * k;
        }
        if (a[3] > 0.002f) any = 1;
      }
    if (!any) {
      if (D->tiles[t]) {
        retire(dst, t, D->tiles[t]);
        D->tiles[t] = 0;
        dirty[t] = 1;
      }
      continue;
    }
    u8 *tile = writable(dst, t, 1);
    if (!tile) return;
    __builtin_memset(tile, 0, TILE_BYTES);
    for (int y = 0; y < h; y++)
      for (int x = 0; x < w; x++) {
        const float *a = acc + (y * TILE + x) * 4;
        u8 *p = tile + (y * TILE + x) * 4;
        if (a[3] <= 0.0f) continue;
        float ia = 1.0f / a[3];
        p[0] = to8(a[0] * ia); p[1] = to8(a[1] * ia); p[2] = to8(a[2] * ia); p[3] = to8(a[3]);
      }
    dirty[t] = 1;
  }
}

/* Recomposite dirty tiles. Returns how many; rect_ptr() holds x, y, w, h. */
API(composite_dirty) int composite_dirty(void) {
  int n = 0, minx = tiles_x, miny = tiles_y, maxx = -1, maxy = -1;
  for (int t = 0; t < tile_count; t++) {
    if (!dirty[t]) continue;
    dirty[t] = 0;
    composite_tile(t);
    n++;
    int tx = t % tiles_x, ty = t / tiles_x;
    minx = imin(minx, tx); miny = imin(miny, ty);
    maxx = imax(maxx, tx); maxy = imax(maxy, ty);
  }
  if (!n) {
    rect[0] = rect[1] = rect[2] = rect[3] = 0;
    return 0;
  }
  rect[0] = minx * TILE;
  rect[1] = miny * TILE;
  rect[2] = imin((maxx + 1) * TILE, doc_w) - rect[0];
  rect[3] = imin((maxy + 1) * TILE, doc_h) - rect[1];
  return n;
}

API(mark_dirty_all) void mark_dirty_all(void) { mark_all_dirty(); }

API(composite_all) int composite_all(void) {
  mark_all_dirty();
  return composite_dirty();
}

/* ================================================================== */
/* Math without libm (filters need sin, pow, atan2 with real accuracy)  */
/* ================================================================== */

#define PI_F 3.14159265f

static float fsin(float x) {
  float k = x * (1.0f / (2.0f * PI_F));
  k = __builtin_floorf(k + 0.5f);
  x -= k * 2.0f * PI_F;
  if (x > PI_F * 0.5f) x = PI_F - x;
  else if (x < -PI_F * 0.5f) x = -PI_F - x;
  float s = x * x;
  return x * (1.0f + s * (-1.0f / 6 + s * (1.0f / 120 + s * (-1.0f / 5040 + s * (1.0f / 362880)))));
}
static inline float fcos(float x) { return fsin(x + PI_F * 0.5f); }

/* atan2 accurate to ~1e-5 rad. */
static float fatan2(float y, float x) {
  float ax = __builtin_fabsf(x), ay = __builtin_fabsf(y);
  if (ax == 0 && ay == 0) return 0;
  float a = ax > ay ? ay / ax : ax / ay, s = a * a;
  float r = a * (0.99997726f + s * (-0.33262347f + s * (0.19354346f + s * (-0.11643287f + s * (0.05265332f + s * -0.01172120f)))));
  if (ay > ax) r = PI_F * 0.5f - r;
  if (x < 0) r = PI_F - r;
  return y < 0 ? -r : r;
}
static inline float fasin(float v) {
  v = clampf(v, -1.0f, 1.0f);
  return fatan2(v, __builtin_sqrtf(1.0f - v * v));
}
static float fexp2(float x) {
  if (x < -126.0f) return 0.0f;
  if (x > 127.0f) x = 127.0f;
  float fl = __builtin_floorf(x), f = x - fl;
  float p = 1.0f + f * (0.6931472f + f * (0.2402265f + f * (0.0555041f + f * (0.0096181f + f * 0.0013333f))));
  union { float f; u32 u; } v;
  v.u = (u32)((int)fl + 127) << 23;
  return p * v.f;
}
static float flog2(float x) {
  if (x <= 0.0f) return -126.0f;
  union { float f; u32 u; } v = {x};
  int e = (int)((v.u >> 23) & 255) - 127;
  v.u = (v.u & 0x7FFFFFu) | (127u << 23);
  float m = v.f, t = (m - 1.0f) / (m + 1.0f), s = t * t;
  float ln = 2.0f * t * (1.0f + s * (1.0f / 3 + s * (1.0f / 5 + s * (1.0f / 7 + s * (1.0f / 9)))));
  return (float)e + ln * 1.44269504f;
}
static inline float fpow(float a, float b) { return a <= 0.0f ? 0.0f : fexp2(b * flog2(a)); }

static inline u32 hash3(u32 x, u32 y, u32 z) {
  u32 h = x * 0x8da6b343u ^ y * 0xd8163841u ^ z * 0xcb1ab31fu;
  h ^= h >> 16; h *= 0x7feb352du; h ^= h >> 15; h *= 0x846ca68bu; h ^= h >> 16;
  return h;
}
static inline float hashf(u32 x, u32 y, u32 z) { return (hash3(x, y, z) >> 8) * (1.0f / 16777216.0f); }

/* ================================================================== */
/* Filters                                                             */
/* ================================================================== */
/*
 * Every filter reads a straight-RGBA copy of the layer (S, the output region plus
 * whatever margin it samples) and writes the output region (D). Work is split into
 * phases of independent rows or columns so any number of threads can share it;
 * filter_end writes D back through the undo system, inside the selection.
 */

enum {
  FT_MOTION = 1, FT_RADIAL, FT_SURFACE, FT_NOISE, FT_MEDIAN, FT_DUST, FT_MAXIMUM, FT_MINIMUM,
  FT_SHARPEN, FT_EMBOSS, FT_EDGES, FT_MOSAIC, FT_CRYSTAL, FT_HALFTONE, FT_TWIRL, FT_PINCH,
  FT_SPHERIZE, FT_WAVE, FT_POLAR, FT_OFFSET, FT_CLOUDS, FT_VIGNETTE, FT_OIL, FT_RGBSPLIT,
};
#define FT_PARAMS 12

static struct {
  int type, id;
  float p[FT_PARAMS];
  int rx0, ry0, rx1, ry1, rw, rh;      /* output region R */
  int sx0, sy0, sx1, sy1, sw, sh;      /* source region S */
  u8 *S, *D, *T;
  int ncx, ncy, cx0, cy0;              /* mosaic cell grid */
} F;

static int filter_whole(int type) {
  switch (type) {
    case FT_RADIAL: case FT_TWIRL: case FT_PINCH: case FT_SPHERIZE: case FT_WAVE:
    case FT_POLAR: case FT_OFFSET: case FT_CLOUDS: case FT_VIGNETTE: return 1;
    default: return 0;
  }
}

static int filter_pad(int type, const float *p) {
  switch (type) {
    case FT_MOTION: return (int)(p[1] * 0.5f) + 2;
    case FT_SURFACE: case FT_MEDIAN: case FT_DUST: case FT_MAXIMUM: case FT_MINIMUM: return (int)p[0] + 1;
    case FT_SHARPEN: case FT_EDGES: return 1;
    case FT_EMBOSS: return (int)p[1] + 2;
    case FT_MOSAIC: return (int)p[0];
    case FT_CRYSTAL: return (int)p[0] * 2 + 2;
    case FT_HALFTONE: return (int)(p[0] * 3.0f) + 4;
    case FT_OIL: return (int)p[0] + 2;
    case FT_RGBSPLIT: return (int)(__builtin_fabsf(p[0]) + __builtin_fabsf(p[1]) + p[2] * 0.6f) + 2;
    default: return 0;
  }
}

static void filter_free(void) {
  xfree(F.S); xfree(F.D); xfree(F.T);
  F.S = F.D = F.T = 0;
}
API(filter_cancel) void filter_cancel(void) { filter_free(); }

/* Returns 0 = out of memory, 1 = nothing to do, 2 = ready. */
API(filter_begin) int filter_begin(int id, int type, const float *params) {
  filter_free();
  Layer *L = get_layer(id);
  if (!L) return 1;
  F.type = type;
  F.id = id;
  for (int i = 0; i < FT_PARAMS; i++) F.p[i] = params[i];
  int pad = filter_pad(type, F.p), whole = filter_whole(type);
  int x0, y0, x1, y1;
  if (mask_live) {
    if (!sel_bounds()) return 1;
    x0 = bounds_out[0]; y0 = bounds_out[1]; x1 = x0 + bounds_out[2]; y1 = y0 + bounds_out[3];
  } else if (whole || type == FT_CLOUDS) {
    x0 = 0; y0 = 0; x1 = doc_w; y1 = doc_h;
  } else {
    if (!tiles_bounds(L->tiles, 4)) return 1;
    x0 = imax(0, bounds_out[0] - pad); y0 = imax(0, bounds_out[1] - pad);
    x1 = imin(doc_w, bounds_out[0] + bounds_out[2] + pad); y1 = imin(doc_h, bounds_out[1] + bounds_out[3] + pad);
  }
  if (x0 >= x1 || y0 >= y1) return 1;
  F.rx0 = x0; F.ry0 = y0; F.rx1 = x1; F.ry1 = y1; F.rw = x1 - x0; F.rh = y1 - y0;
  if (whole) {
    F.sx0 = 0; F.sy0 = 0; F.sx1 = doc_w; F.sy1 = doc_h;
  } else if (type == FT_MOSAIC) { /* whole cells, aligned to the canvas */
    int c = imax(1, (int)F.p[0]);
    F.cx0 = x0 / c; F.cy0 = y0 / c;
    F.ncx = (x1 - 1) / c - F.cx0 + 1; F.ncy = (y1 - 1) / c - F.cy0 + 1;
    F.sx0 = F.cx0 * c; F.sy0 = F.cy0 * c;
    F.sx1 = imin(doc_w, (F.cx0 + F.ncx) * c); F.sy1 = imin(doc_h, (F.cy0 + F.ncy) * c);
  } else {
    F.sx0 = imax(0, x0 - pad); F.sy0 = imax(0, y0 - pad);
    F.sx1 = imin(doc_w, x1 + pad); F.sy1 = imin(doc_h, y1 + pad);
  }
  F.sw = F.sx1 - F.sx0; F.sh = F.sy1 - F.sy0;
  F.S = xalloc((usize)F.sw * F.sh * 4);
  F.D = xalloc((usize)F.rw * F.rh * 4);
  if (type == FT_MOSAIC) F.T = xalloc((usize)F.ncx * F.ncy * 4);
  if (type == FT_MAXIMUM || type == FT_MINIMUM) F.T = xalloc((usize)F.rw * F.sh * 4);
  if (type == FT_OIL) F.T = xalloc((usize)F.sw * F.sh * 5 * sizeof(float));
  if (!F.S || !F.D || ((type == FT_MOSAIC || type == FT_MAXIMUM || type == FT_MINIMUM || type == FT_OIL) && !F.T)) {
    filter_free();
    return 0;
  }
  for (int ty = F.sy0 / TILE; ty <= (F.sy1 - 1) / TILE; ty++)
    for (int tx = F.sx0 / TILE; tx <= (F.sx1 - 1) / TILE; tx++) {
      const u8 *tile = L->tiles[ty * tiles_x + tx];
      int ax = imax(F.sx0, tx * TILE), ay = imax(F.sy0, ty * TILE);
      int ex = imin(F.sx1, tx * TILE + TILE), ey = imin(F.sy1, ty * TILE + TILE);
      for (int y = ay; y < ey; y++) {
        u8 *q = F.S + ((usize)(y - F.sy0) * F.sw + (ax - F.sx0)) * 4;
        if (!tile) __builtin_memset(q, 0, (usize)(ex - ax) * 4);
        else __builtin_memcpy(q, tile + ((y - ty * TILE) * TILE + (ax - tx * TILE)) * 4, (usize)(ex - ax) * 4);
      }
    }
  return 2;
}

API(filter_phases) int filter_phases(void) {
  if (F.type == FT_OIL) return 3;
  return F.type == FT_MOSAIC || F.type == FT_MAXIMUM || F.type == FT_MINIMUM ? 2 : 1;
}
/* Work items in a phase: rows, columns or (mosaic) rows of cells. */
API(filter_items) int filter_items(int phase) {
  if (F.type == FT_MOSAIC) return phase ? F.rh : F.ncy;
  if (F.type == FT_MAXIMUM || F.type == FT_MINIMUM) return phase ? F.rw : F.sh;
  if (F.type == FT_OIL) return phase == 0 ? F.sh : phase == 1 ? F.sw : F.rh;
  return F.rh;
}
API(filter_chunk) int filter_chunk(int phase) {
  if (F.type == FT_MOSAIC && !phase) return 1;
  if (F.type == FT_OIL && phase == 1) return 4;
  return 8;
}
/* Scratch bytes one thread needs. */
API(filter_tmp_size) int filter_tmp_size(void) {
  if (F.type == FT_MAXIMUM || F.type == FT_MINIMUM) return (imax(F.sw, F.sh) + 1024 + 4 * (int)F.p[0] + 16) * 4;
  if (F.type == FT_OIL) return (F.sh + 8) * 5 * (int)sizeof(float);
  return 16;
}

/* ---- sampling helpers over S ---- */
static inline const u8 *SP(int x, int y) {
  x = x < F.sx0 ? F.sx0 : (x >= F.sx1 ? F.sx1 - 1 : x);
  y = y < F.sy0 ? F.sy0 : (y >= F.sy1 ? F.sy1 - 1 : y);
  return F.S + ((usize)(y - F.sy0) * F.sw + (x - F.sx0)) * 4;
}
static inline u8 *DP(int x, int y) { return F.D + ((usize)(y - F.ry0) * F.rw + (x - F.rx0)) * 4; }

/* Bilinear, premultiplied (colors and alpha 0..255), pixel centers at +0.5. */
static inline void bil(float x, float y, float *o) {
  x -= 0.5f; y -= 0.5f;
  float fx0 = __builtin_floorf(x), fy0 = __builtin_floorf(y);
  int ix = (int)fx0, iy = (int)fy0;
  float fx = x - fx0, fy = y - fy0;
  const u8 *a = SP(ix, iy), *b = SP(ix + 1, iy), *c = SP(ix, iy + 1), *d = SP(ix + 1, iy + 1);
  float wa = (1 - fx) * (1 - fy) * a[3], wb = fx * (1 - fy) * b[3], wc = (1 - fx) * fy * c[3], wd = fx * fy * d[3];
  for (int k = 0; k < 3; k++) o[k] = (a[k] * wa + b[k] * wb + c[k] * wc + d[k] * wd) * (1.0f / 255.0f);
  o[3] = wa + wb + wc + wd;
}
static inline void put_pm(u8 *d, const float *o) { /* premultiplied float -> straight u8 */
  float a = o[3];
  if (a <= 0.004f) { d[0] = d[1] = d[2] = d[3] = 0; return; }
  float k = 255.0f / a;
  for (int c = 0; c < 3; c++) d[c] = clamp8((int)(o[c] * k + 0.5f));
  d[3] = clamp8((int)(a + 0.5f));
}
static inline void copy4(u8 *d, const u8 *s) { d[0] = s[0]; d[1] = s[1]; d[2] = s[2]; d[3] = s[3]; }

/* ---- per-row filters ---- */

/* Every pixel samples the same offsets, so the bilinear weights are worked out once. */
static void f_motion(int y) {
  float ang = F.p[0] * (PI_F / 180.0f), dist = F.p[1];
  float dx = fcos(ang), dy = -fsin(ang);
  int n = imin(512, imax(1, (int)dist)) + 1;
  int ox[513], oy[513];
  float wt[513][4];
  for (int k = 0; k < n; k++) {
    float t = ((float)k / (n - 1) - 0.5f) * dist, fx = dx * t, fy = dy * t;
    float x0 = __builtin_floorf(fx), y0 = __builtin_floorf(fy), ax = fx - x0, ay = fy - y0;
    ox[k] = (int)x0; oy[k] = (int)y0;
    wt[k][0] = (1 - ax) * (1 - ay); wt[k][1] = ax * (1 - ay); wt[k][2] = (1 - ax) * ay; wt[k][3] = ax * ay;
  }
  for (int x = F.rx0; x < F.rx1; x++) {
    float acc[4] = {0, 0, 0, 0};
    for (int k = 0; k < n; k++) {
      const u8 *q[4] = {SP(x + ox[k], y + oy[k]), SP(x + ox[k] + 1, y + oy[k]), SP(x + ox[k], y + oy[k] + 1), SP(x + ox[k] + 1, y + oy[k] + 1)};
      for (int j = 0; j < 4; j++) {
        float w = wt[k][j];
        if (w <= 0) continue;
        float wa = w * q[j][3];
        acc[0] += q[j][0] * wa; acc[1] += q[j][1] * wa; acc[2] += q[j][2] * wa; acc[3] += wa;
      }
    }
    float inv = 1.0f / n;
    acc[0] *= inv / 255.0f; acc[1] *= inv / 255.0f; acc[2] *= inv / 255.0f; acc[3] *= inv;
    put_pm(DP(x, y), acc);
  }
}

static void f_radial(int y) {
  float amount = F.p[0];
  int zoom = (int)F.p[1];
  float cx = F.rx0 + F.p[2] * F.rw, cy = F.ry0 + F.p[3] * F.rh;
  for (int x = F.rx0; x < F.rx1; x++) {
    float vx = x + 0.5f - cx, vy = y + 0.5f - cy, r = __builtin_sqrtf(vx * vx + vy * vy);
    float acc[4] = {0, 0, 0, 0}, o[4];
    int n;
    if (!zoom) {
      float A = amount * (PI_F / 180.0f);
      n = imin(160, imax(1, (int)(r * A) + 1));
      for (int k = 0; k < n; k++) {
        float th = n > 1 ? ((float)k / (n - 1) - 0.5f) * A : 0, s = fsin(th), c = fcos(th);
        bil(cx + vx * c - vy * s, cy + vx * s + vy * c, o);
        for (int q = 0; q < 4; q++) acc[q] += o[q];
      }
    } else {
      float kz = amount / 100.0f * 0.6f;
      n = imin(160, imax(1, (int)(r * kz) + 1));
      for (int k = 0; k < n; k++) {
        float s = 1.0f - (n > 1 ? kz * k / (n - 1) : 0);
        bil(cx + vx * s, cy + vy * s, o);
        for (int q = 0; q < 4; q++) acc[q] += o[q];
      }
    }
    for (int q = 0; q < 4; q++) acc[q] /= n;
    put_pm(DP(x, y), acc);
  }
}

static inline int abs_i(int v) { return v < 0 ? -v : v; }
static void f_surface(int y) {
  int r = (int)F.p[0];
  float thr = imax(1, (int)F.p[1]) * 2.5f, wl[256];
  for (int i = 0; i < 256; i++) wl[i] = i < thr ? 1.0f - i / thr : 0.0f;
  for (int x = F.rx0; x < F.rx1; x++) {
    const u8 *c = SP(x, y);
    u8 *d = DP(x, y);
    if (!c[3]) { copy4(d, c); continue; }
    float sw0 = 0, sw1 = 0, sw2 = 0, sv0 = 0, sv1 = 0, sv2 = 0;
    int c0 = c[0], c1 = c[1], c2 = c[2];
    int inside = x - r >= F.sx0 && x + r < F.sx1 && y - r >= F.sy0 && y + r < F.sy1;
    for (int j = -r; j <= r; j++) {
      const u8 *row = inside ? SP(x - r, y + j) : 0;
      for (int i = -r; i <= r; i++) {
        const u8 *q = inside ? row + (i + r) * 4 : SP(x + i, y + j);
        if (!q[3]) continue;
        float a = q[3];
        float w0 = wl[abs_i(q[0] - c0)] * a, w1 = wl[abs_i(q[1] - c1)] * a, w2 = wl[abs_i(q[2] - c2)] * a;
        sw0 += w0; sv0 += w0 * q[0];
        sw1 += w1; sv1 += w1 * q[1];
        sw2 += w2; sv2 += w2 * q[2];
      }
    }
    d[0] = sw0 > 0 ? clamp8((int)(sv0 / sw0 + 0.5f)) : c[0];
    d[1] = sw1 > 0 ? clamp8((int)(sv1 / sw1 + 0.5f)) : c[1];
    d[2] = sw2 > 0 ? clamp8((int)(sv2 / sw2 + 0.5f)) : c[2];
    d[3] = c[3];
  }
}

static void f_noise(int y) {
  float amt = F.p[0];
  int gauss = (int)F.p[1], mono = (int)F.p[2];
  u32 seed = (u32)F.p[3];
  for (int x = F.rx0; x < F.rx1; x++) {
    const u8 *c = SP(x, y);
    u8 *d = DP(x, y);
    copy4(d, c);
    if (!c[3]) continue;
    float n0 = 0;
    for (int k = 0; k < 3; k++) {
      if (k == 0 || !mono) {
        u32 ch = mono ? 7 : (u32)k;
        if (gauss) {
          float u = hashf(x, y, seed * 4 + ch * 1013) + hashf(x, y, seed * 4 + ch * 1013 + 1) +
                    hashf(x, y, seed * 4 + ch * 1013 + 2) + hashf(x, y, seed * 4 + ch * 1013 + 3) - 2.0f;
          n0 = u * 1.7320508f * amt * 0.64f;
        } else {
          n0 = (hashf(x, y, seed * 4 + ch * 1013) * 2.0f - 1.0f) * amt * 1.28f;
        }
      }
      d[k] = clamp8((int)(c[k] + n0 + (n0 >= 0 ? 0.5f : -0.5f)));
    }
  }
}

/* Median (and Dust & Scratches) with a sliding histogram per channel, premultiplied. */
static inline int pm(const u8 *p, int k) { return k == 3 ? p[3] : (p[k] * p[3] + 127) / 255; }
static void f_median(int y, int dust) {
  int r = (int)F.p[0], thr = dust ? (int)F.p[1] : 0;
  int hist[4][256], med[4], lt[4];
  int N = (2 * r + 1) * (2 * r + 1), half = N / 2;
  __builtin_memset(hist, 0, sizeof hist);
  for (int j = -r; j <= r; j++)
    for (int i = -r; i <= r; i++) {
      const u8 *q = SP(F.rx0 + i, y + j);
      for (int k = 0; k < 4; k++) hist[k][pm(q, k)]++;
    }
  for (int k = 0; k < 4; k++) {
    int cum = 0, m = 0;
    while (cum + hist[k][m] <= half) cum += hist[k][m++];
    med[k] = m; lt[k] = cum;
  }
  for (int x = F.rx0; x < F.rx1; x++) {
    float o[4];
    for (int k = 0; k < 4; k++) o[k] = (float)med[k];
    const u8 *c = SP(x, y);
    u8 *d = DP(x, y);
    put_pm(d, o);
    if (dust) { /* keep pixels that are close to their median: only specks change */
      int far = 0;
      for (int k = 0; k < 4; k++) if (abs_i(pm(c, k) - med[k]) > thr) far = 1;
      if (!far) copy4(d, c);
    }
    if (x + 1 >= F.rx1) break;
    for (int j = -r; j <= r; j++) {
      const u8 *out_ = SP(x - r, y + j), *in_ = SP(x + r + 1, y + j);
      for (int k = 0; k < 4; k++) {
        int vo = pm(out_, k), vi = pm(in_, k);
        hist[k][vo]--; if (vo < med[k]) lt[k]--;
        hist[k][vi]++; if (vi < med[k]) lt[k]++;
      }
    }
    for (int k = 0; k < 4; k++) {
      int *h = hist[k], m = med[k], l = lt[k];
      while (l > half) { m--; l -= h[m]; }
      while (l + h[m] <= half) { l += h[m]; m++; }
      med[k] = m; lt[k] = l;
    }
  }
}

/* Maximum / Minimum: separable running max with a monotonic deque, premultiplied. */
static void run_max(const int *v, int n_out, int win, int *out, int *dq) {
  int h = 0, t = 0, total = n_out + win - 1;
  for (int i = 0; i < total; i++) {
    while (t > h && v[dq[t - 1]] <= v[i]) t--;
    dq[t++] = i;
    if (dq[h] <= i - win) h++;
    if (i >= win - 1) out[i - win + 1] = v[dq[h]];
  }
}
static void f_maxmin(int phase, int idx, u8 *tmp) {
  int r = (int)F.p[0], win = 2 * r + 1, mn = F.type == FT_MINIMUM;
  int len = phase ? F.rh : F.rw;
  int *v = (int *)tmp, *dq = v + len + 2 * r + 2; /* see filter_tmp_size */
  int res[1024]; /* output in pieces to keep the stack small */
  for (int k = 0; k < 4; k++) {
    for (int i = 0; i < len + 2 * r; i++) {
      int val;
      if (!phase) {
        const u8 *q = SP(F.rx0 - r + i, F.sy0 + idx);
        val = pm(q, k);
      } else {
        int yy = F.ry0 - r + i;
        yy = yy < F.sy0 ? F.sy0 : (yy >= F.sy1 ? F.sy1 - 1 : yy);
        val = F.T[((usize)(yy - F.sy0) * F.rw + idx) * 4 + k];
      }
      v[i] = mn ? 255 - val : val;
    }
    /* sliding max in pieces of up to 1024 outputs */
    for (int s0 = 0; s0 < len; s0 += 1024) {
      int n = imin(1024, len - s0);
      run_max(v + s0, n, win, res, dq);
      for (int i = 0; i < n; i++) {
        int val = mn ? 255 - res[i] : res[i];
        if (!phase) F.T[((usize)idx * F.rw + s0 + i) * 4 + k] = (u8)val;
        else F.D[((usize)(s0 + i) * F.rw + idx) * 4 + k] = (u8)val;
      }
    }
  }
  if (phase) /* back to straight color */
    for (int i = 0; i < len; i++) {
      u8 *d = F.D + ((usize)i * F.rw + idx) * 4;
      float o[4] = {d[0], d[1], d[2], d[3]};
      put_pm(d, o);
    }
}

static void f_sharpen(int y) {
  float k = F.p[0];
  for (int x = F.rx0; x < F.rx1; x++) {
    const u8 *c = SP(x, y);
    u8 *d = DP(x, y);
    copy4(d, c);
    if (!c[3]) continue;
    float sum[3] = {0, 0, 0};
    for (int j = -1; j <= 1; j++)
      for (int i = -1; i <= 1; i++) {
        if (!i && !j) continue;
        const u8 *q = SP(x + i, y + j);
        if (!q[3]) q = c;
        for (int ch = 0; ch < 3; ch++) sum[ch] += q[ch];
      }
    for (int ch = 0; ch < 3; ch++) d[ch] = clamp8((int)(c[ch] * (1 + 8 * k) - k * sum[ch] + 0.5f));
  }
}

static inline float lum_at(float x, float y) {
  float o[4];
  bil(x, y, o);
  if (o[3] <= 0) return 0;
  return (0.299f * o[0] + 0.587f * o[1] + 0.114f * o[2]) * 255.0f / o[3];
}
static void f_emboss(int y) {
  float ang = F.p[0] * (PI_F / 180.0f), h = F.p[1], amt = F.p[2] / 100.0f;
  float dx = fcos(ang) * h, dy = -fsin(ang) * h;
  for (int x = F.rx0; x < F.rx1; x++) {
    const u8 *c = SP(x, y);
    u8 *d = DP(x, y);
    float px = x + 0.5f, py = y + 0.5f;
    int g = clamp8((int)(128.0f + (lum_at(px + dx, py + dy) - lum_at(px - dx, py - dy)) * amt * 0.5f + 0.5f));
    d[0] = d[1] = d[2] = (u8)g;
    d[3] = c[3];
  }
}

static void f_edges(int y) {
  for (int x = F.rx0; x < F.rx1; x++) {
    const u8 *c = SP(x, y);
    u8 *d = DP(x, y);
    const u8 *n[9];
    for (int j = -1, i9 = 0; j <= 1; j++)
      for (int i = -1; i <= 1; i++, i9++) {
        const u8 *q = SP(x + i, y + j);
        n[i9] = q[3] ? q : c;
      }
    for (int k = 0; k < 3; k++) {
      float gx = (n[2][k] + 2 * n[5][k] + n[8][k]) - (n[0][k] + 2 * n[3][k] + n[6][k]);
      float gy = (n[6][k] + 2 * n[7][k] + n[8][k]) - (n[0][k] + 2 * n[1][k] + n[2][k]);
      d[k] = clamp8(255 - (int)(__builtin_sqrtf(gx * gx + gy * gy) * 0.25f + 0.5f));
    }
    d[3] = c[3];
  }
}

static void f_mosaic_cells(int j) {
  int c = imax(1, (int)F.p[0]);
  int cy = F.cy0 + j, y0 = imax(F.sy0, cy * c), y1 = imin(F.sy1, cy * c + c);
  for (int i = 0; i < F.ncx; i++) {
    int cx = F.cx0 + i, x0 = imax(F.sx0, cx * c), x1 = imin(F.sx1, cx * c + c);
    float acc[4] = {0, 0, 0, 0};
    int n = 0;
    for (int y = y0; y < y1; y++)
      for (int x = x0; x < x1; x++, n++) {
        const u8 *q = SP(x, y);
        for (int k = 0; k < 3; k++) acc[k] += q[k] * q[3] * (1.0f / 255.0f);
        acc[3] += q[3];
      }
    if (n) for (int k = 0; k < 4; k++) acc[k] /= n;
    put_pm(F.T + ((usize)j * F.ncx + i) * 4, acc);
  }
}
static void f_mosaic(int y) {
  int c = imax(1, (int)F.p[0]);
  const u8 *row = F.T + (usize)(y / c - F.cy0) * F.ncx * 4;
  for (int x = F.rx0; x < F.rx1; x++) copy4(DP(x, y), row + (x / c - F.cx0) * 4);
}

static void f_crystal(int y) {
  float c = F.p[0] < 2 ? 2 : F.p[0];
  u32 seed = (u32)F.p[1];
  for (int x = F.rx0; x < F.rx1; x++) {
    int gx = (int)__builtin_floorf(x / c), gy = (int)__builtin_floorf(y / c);
    float best = 1e30f, bx = x, by = y;
    for (int j = -1; j <= 1; j++)
      for (int i = -1; i <= 1; i++) {
        u32 X = (u32)(gx + i + 100000), Y = (u32)(gy + j + 100000);
        float sx = (gx + i + 0.1f + 0.8f * hashf(X, Y, seed)) * c, sy = (gy + j + 0.1f + 0.8f * hashf(X, Y, seed + 77)) * c;
        float dd = (sx - x - 0.5f) * (sx - x - 0.5f) + (sy - y - 0.5f) * (sy - y - 0.5f);
        if (dd < best) { best = dd; bx = sx; by = sy; }
      }
    copy4(DP(x, y), SP((int)bx, (int)by));
  }
}

static void f_halftone(int y) {
  float rm = F.p[0] < 2 ? 2 : F.p[0], g = rm * 1.41421356f;
  for (int x = F.rx0; x < F.rx1; x++) {
    const u8 *c = SP(x, y);
    u8 *d = DP(x, y);
    float px = x + 0.5f, py = y + 0.5f;
    for (int k = 0; k < 3; k++) {
      float a = F.p[1 + k] * (PI_F / 180.0f), ca = fcos(a), sa = fsin(a);
      float u = px * ca + py * sa, v = -px * sa + py * ca;
      int iu = (int)__builtin_floorf(u / g), iv = (int)__builtin_floorf(v / g);
      float cov = 0;
      for (int dv = -1; dv <= 1; dv++)
        for (int du = -1; du <= 1; du++) {
          float cu = (iu + du + 0.5f) * g, cv = (iv + dv + 0.5f) * g;
          float X = cu * ca - cv * sa, Y = cu * sa + cv * ca;
          const u8 *q = SP((int)__builtin_floorf(X), (int)__builtin_floorf(Y));
          float dark = 1.0f - q[k] / 255.0f;
          if (dark <= 0) continue;
          float rd = rm * __builtin_sqrtf(dark);
          float dist = __builtin_sqrtf((u - cu) * (u - cu) + (v - cv) * (v - cv));
          float cv2 = clampf(rd - dist + 0.5f, 0.0f, 1.0f);
          if (cv2 > cov) cov = cv2;
        }
      d[k] = clamp8((int)(255.0f * (1.0f - cov) + 0.5f));
    }
    d[3] = c[3];
  }
}

/* Distortions: map each output pixel to a source position inside R's ellipse. */
static void f_distort(int y) {
  float cx = (F.rx0 + F.rx1) * 0.5f, cy = (F.ry0 + F.ry1) * 0.5f;
  float ex = F.rw * 0.5f, ey = F.rh * 0.5f, rr = (ex < ey ? ex : ey);
  for (int x = F.rx0; x < F.rx1; x++) {
    float px = x + 0.5f, py = y + 0.5f, sx = px, sy = py;
    switch (F.type) {
      case FT_TWIRL: {
        float vx = px - cx, vy = py - cy, dd = __builtin_sqrtf(vx * vx + vy * vy) / rr;
        if (dd < 1) {
          float ang = F.p[0] * (PI_F / 180.0f) * (1 - dd) * (1 - dd), s = fsin(ang), c = fcos(ang);
          sx = cx + vx * c - vy * s;
          sy = cy + vx * s + vy * c;
        }
        break;
      }
      case FT_PINCH: case FT_SPHERIZE: {
        float nx = (px - cx) / ex, ny = (py - cy) / ey;
        int mode = F.type == FT_SPHERIZE ? (int)F.p[1] : 0;
        float dd = mode == 1 ? __builtin_fabsf(nx) : mode == 2 ? __builtin_fabsf(ny) : __builtin_sqrtf(nx * nx + ny * ny);
        if (dd >= 1 || dd <= 0) break;
        float a = clampf(F.p[0] / 100.0f, -1, 1), t;
        if (F.type == FT_PINCH) t = a >= 0 ? fpow(dd, 1.0f / (1.0f + a)) : fpow(dd, 1.0f - a);
        else t = a >= 0 ? dd + a * (fasin(dd) * (2.0f / PI_F) - dd) : dd - a * (fsin(dd * PI_F * 0.5f) - dd);
        float k = t / dd;
        if (mode != 2) nx *= k;
        if (mode != 1) ny *= k;
        sx = cx + nx * ex;
        sy = cy + ny * ey;
        break;
      }
      case FT_WAVE: {
        float A = F.p[0], L = F.p[1] < 2 ? 2 : F.p[1];
        sx = px + A * fsin(2 * PI_F * py / L);
        sy = py + A * fsin(2 * PI_F * px / L);
        break;
      }
      case FT_POLAR: {
        if ((int)F.p[0] == 0) { /* rectangular -> polar: top edge to the center */
          float vx = (px - cx) / ex, vy = (py - cy) / ey;
          float r = __builtin_sqrtf(vx * vx + vy * vy);
          float th = fatan2(vx, -vy);
          if (th < 0) th += 2 * PI_F;
          sx = F.rx0 + th / (2 * PI_F) * F.rw;
          sy = F.ry0 + r * F.rh;
        } else {
          float th = (px - F.rx0) / F.rw * 2 * PI_F, r = (py - F.ry0) / F.rh;
          sx = cx + r * ex * fsin(th);
          sy = cy - r * ey * fcos(th);
        }
        break;
      }
    }
    float o[4];
    if (sx == px && sy == py) { copy4(DP(x, y), SP(x, y)); continue; }
    sx = clampf(sx, (float)F.rx0, (float)F.rx1); /* undefined areas repeat the region's edge */
    sy = clampf(sy, (float)F.ry0, (float)F.ry1);
    bil(sx, sy, o);
    put_pm(DP(x, y), o);
  }
}

static void f_offset(int y) {
  int dx = (int)F.p[0], dy = (int)F.p[1], mode = (int)F.p[2];
  for (int x = F.rx0; x < F.rx1; x++) {
    int sx = x - dx, sy = y - dy;
    u8 *d = DP(x, y);
    if (mode == 2) {
      sx = F.rx0 + ((sx - F.rx0) % F.rw + F.rw) % F.rw;
      sy = F.ry0 + ((sy - F.ry0) % F.rh + F.rh) % F.rh;
    } else if (sx < F.rx0 || sx >= F.rx1 || sy < F.ry0 || sy >= F.ry1) {
      if (mode == 0) { d[0] = d[1] = d[2] = d[3] = 0; continue; }
      sx = imax(F.rx0, imin(F.rx1 - 1, sx));
      sy = imax(F.ry0, imin(F.ry1 - 1, sy));
    }
    copy4(d, SP(sx, sy));
  }
}

static float vnoise(float x, float y, u32 seed) {
  float fx = __builtin_floorf(x), fy = __builtin_floorf(y);
  u32 ix = (u32)((int)fx + 1000000), iy = (u32)((int)fy + 1000000);
  float tx = x - fx, ty = y - fy;
  tx = tx * tx * (3 - 2 * tx);
  ty = ty * ty * (3 - 2 * ty);
  float a = hashf(ix, iy, seed), b = hashf(ix + 1, iy, seed), c = hashf(ix, iy + 1, seed), d = hashf(ix + 1, iy + 1, seed);
  return a + (b - a) * tx + (c - a) * ty + (a - b - c + d) * tx * ty;
}
static void f_clouds(int y) {
  u32 seed = (u32)F.p[0];
  int diff = (int)F.p[1];
  for (int x = F.rx0; x < F.rx1; x++) {
    float v = 0, amp = 0.5f, period = 256.0f, norm = 0;
    for (int o = 0; o < 8; o++, amp *= 0.5f, period *= 0.5f) {
      v += amp * vnoise((x + 0.5f) / period, (y + 0.5f) / period, seed + o * 131);
      norm += amp;
    }
    v = clampf((v / norm - 0.5f) * 1.8f + 0.5f, 0, 1);
    u8 *d = DP(x, y);
    const u8 *c = SP(x, y);
    for (int k = 0; k < 3; k++) {
      int cl = (int)(F.p[2 + k] + (F.p[5 + k] - F.p[2 + k]) * v + 0.5f);
      d[k] = diff ? (u8)abs_i(c[k] - cl) : clamp8(cl);
    }
    d[3] = diff ? c[3] : 255;
  }
}

/* Vignette: darken (amount > 0) or lighten the edges, as an ellipse fitted to the region. */
static void f_vignette(int y) {
  float amt = clampf(F.p[0] / 100.0f, -1, 1), mid = clampf(F.p[1] / 100.0f, 0, 1), soft = clampf(F.p[2] / 100.0f, 0.01f, 1);
  float cx = (F.rx0 + F.rx1) * 0.5f, cy = (F.ry0 + F.ry1) * 0.5f, ex = F.rw * 0.5f, ey = F.rh * 0.5f;
  float start = 0.25f + mid * 0.95f, end = start + 0.05f + soft * 1.0f;
  for (int x = F.rx0; x < F.rx1; x++) {
    const u8 *c = SP(x, y);
    u8 *d = DP(x, y);
    float nx = (x + 0.5f - cx) / ex, ny = (y + 0.5f - cy) / ey;
    float r = __builtin_sqrtf(nx * nx + ny * ny) * 0.7071f * 1.4142f;
    float t = clampf((r - start) / (end - start), 0, 1);
    t = t * t * (3 - 2 * t);
    float k = t * __builtin_fabsf(amt);
    for (int q = 0; q < 3; q++) d[q] = clamp8((int)(amt >= 0 ? c[q] * (1 - k) + 0.5f : c[q] + (255 - c[q]) * k + 0.5f));
    d[3] = c[3];
  }
}

/* Oil Paint (Kuwahara): each pixel takes the mean of whichever of its four
   neighboring squares is smoothest. Phases: box sums along rows, then columns
   (in place), then the per-pixel choice. T holds r, g, b, lum, lum² per pixel. */
static void f_oil_rows(int row) {
  int r = imax(1, (int)F.p[0]), win = r + 1;
  float *T = (float *)F.T + (usize)row * F.sw * 5;
  float s[5] = {0, 0, 0, 0, 0};
  int y = F.sy0 + row;
  #define OILV(x, v) do { const u8 *q = SP((x), y); float l = 0.299f * q[0] + 0.587f * q[1] + 0.114f * q[2]; \
    v[0] = q[0]; v[1] = q[1]; v[2] = q[2]; v[3] = l; v[4] = l * l; } while (0)
  float v[5];
  for (int x = 0; x < win; x++) { OILV(F.sx0 + x, v); for (int k = 0; k < 5; k++) s[k] += v[k]; }
  for (int x = 0; x < F.sw; x++) { /* window [x, x + r], clamped at the right edge */
    for (int k = 0; k < 5; k++) T[x * 5 + k] = s[k];
    OILV(F.sx0 + x, v); for (int k = 0; k < 5; k++) s[k] -= v[k];
    OILV(F.sx0 + x + win, v); for (int k = 0; k < 5; k++) s[k] += v[k];
  }
  #undef OILV
}
static void f_oil_cols(int col, float *tmp) {
  int r = imax(1, (int)F.p[0]), win = r + 1;
  float *T = (float *)F.T;
  for (int y = 0; y < F.sh; y++) for (int k = 0; k < 5; k++) tmp[y * 5 + k] = T[((usize)y * F.sw + col) * 5 + k];
  float s[5] = {0, 0, 0, 0, 0};
  for (int y = 0; y < win; y++) for (int k = 0; k < 5; k++) s[k] += tmp[imin(y, F.sh - 1) * 5 + k];
  float inv = 1.0f / (win * win);
  for (int y = 0; y < F.sh; y++) {
    for (int k = 0; k < 5; k++) T[((usize)y * F.sw + col) * 5 + k] = s[k] * inv;
    for (int k = 0; k < 5; k++) s[k] += tmp[imin(y + win, F.sh - 1) * 5 + k] - tmp[y * 5 + k];
  }
}
static void f_oil(int y) {
  int r = imax(1, (int)F.p[0]);
  const float *T = (const float *)F.T;
  for (int x = F.rx0; x < F.rx1; x++) {
    const u8 *c = SP(x, y);
    u8 *d = DP(x, y);
    float best = 1e30f;
    const float *pick = 0;
    for (int q = 0; q < 4; q++) {
      int wx = x - ((q & 1) ? 0 : r), wy = y - ((q & 2) ? 0 : r);
      wx = imax(F.sx0, imin(F.sx1 - 1, wx)) - F.sx0;
      wy = imax(F.sy0, imin(F.sy1 - 1, wy)) - F.sy0;
      const float *m = T + ((usize)wy * F.sw + wx) * 5;
      float var = m[4] - m[3] * m[3];
      if (var < best) { best = var; pick = m; }
    }
    for (int k = 0; k < 3; k++) d[k] = clamp8((int)(pick[k] + 0.5f));
    d[3] = c[3];
  }
}

/* RGB split + glitch: red and blue pulled apart, bands of rows shifted sideways. */
static void f_rgbsplit(int y) {
  int dx = (int)F.p[0], dy = (int)F.p[1];
  float glitch = clampf(F.p[2] / 100.0f, 0, 1);
  u32 seed = (u32)F.p[3];
  int band = 6 + (int)(hashf((u32)y / 24, seed, 5) * 30.0f);
  u32 bi = (u32)(y / band);
  int off = 0;
  if (glitch > 0 && hashf(bi, seed, 9) < glitch * 0.5f) off = (int)((hashf(bi, seed, 13) - 0.5f) * glitch * 160.0f);
  for (int x = F.rx0; x < F.rx1; x++) {
    const u8 *a = SP(x - dx + off, y - dy), *g = SP(x + off, y), *b = SP(x + dx + off, y + dy);
    u8 *d = DP(x, y);
    d[0] = a[0]; d[1] = g[1]; d[2] = b[2];
    d[3] = imax(g[3], imax(a[3], b[3]));
  }
}

/* Run work items [a, b) of a phase. Any thread. */
API(filter_run) void filter_run(int phase, int a, int b, u8 *tmp) {
  for (int i = a; i < b; i++) {
    int y = F.ry0 + i;
    switch (F.type) {
      case FT_MOTION: f_motion(y); break;
      case FT_RADIAL: f_radial(y); break;
      case FT_SURFACE: f_surface(y); break;
      case FT_NOISE: f_noise(y); break;
      case FT_MEDIAN: f_median(y, 0); break;
      case FT_DUST: f_median(y, 1); break;
      case FT_MAXIMUM: case FT_MINIMUM: f_maxmin(phase, i, tmp); break;
      case FT_SHARPEN: f_sharpen(y); break;
      case FT_EMBOSS: f_emboss(y); break;
      case FT_EDGES: f_edges(y); break;
      case FT_MOSAIC: if (phase) f_mosaic(y); else f_mosaic_cells(i); break;
      case FT_CRYSTAL: f_crystal(y); break;
      case FT_HALFTONE: f_halftone(y); break;
      case FT_TWIRL: case FT_PINCH: case FT_SPHERIZE: case FT_WAVE: case FT_POLAR: f_distort(y); break;
      case FT_OFFSET: f_offset(y); break;
      case FT_CLOUDS: f_clouds(y); break;
      case FT_VIGNETTE: f_vignette(y); break;
      case FT_RGBSPLIT: f_rgbsplit(y); break;
      case FT_OIL:
        if (phase == 0) f_oil_rows(i);
        else if (phase == 1) f_oil_cols(i, (float *)tmp);
        else f_oil(y);
        break;
    }
  }
}

API(filter_work) void filter_work(int phase, int *counter, u8 *tmp) {
  int total = filter_items(phase), chunk = filter_chunk(phase);
  for (;;) {
    int a = __atomic_fetch_add(counter, chunk, __ATOMIC_RELAXED);
    if (a >= total) break;
    filter_run(phase, a, imin(a + chunk, total), tmp);
  }
}

/* Write D back into the layer inside the selection. Returns 0 if out of memory. */
API(filter_end) int filter_end(void) {
  Layer *L = get_layer(F.id);
  if (!L || !F.D) { filter_free(); return 1; }
  int ok = 1;
  for (int ty = F.ry0 / TILE; ty <= (F.ry1 - 1) / TILE && ok; ty++)
    for (int tx = F.rx0 / TILE; tx <= (F.rx1 - 1) / TILE; tx++) {
      int t = ty * tiles_x + tx;
      const u8 *mt = mask[t];
      if (mask_live && !mt) continue;
      int px0 = tx * TILE, py0 = ty * TILE;
      int ax = imax(F.rx0, px0), ay = imax(F.ry0, py0), ex = imin(F.rx1, px0 + TILE), ey = imin(F.ry1, py0 + TILE);
      if (!L->tiles[t]) {
        int any = 0;
        for (int y = ay; y < ey && !any; y++)
          for (int x = ax; x < ex; x++)
            if (DP(x, y)[3] && (!mt || mt[(y - py0) * TILE + (x - px0)])) { any = 1; break; }
        if (!any) continue;
      }
      u8 *tile = writable(F.id, t, 1);
      if (!tile) { ok = 0; break; }
      for (int y = ay; y < ey; y++)
        for (int x = ax; x < ex; x++) {
          int li = (y - py0) * TILE + (x - px0);
          int m = mt ? mt[li] : 255;
          if (!m) continue;
          u8 *p = tile + li * 4;
          const u8 *n = DP(x, y);
          if (m == 255) { copy4(p, n); continue; }
          for (int c = 0; c < 4; c++) p[c] = (u8)(p[c] + ((n[c] - p[c]) * m + (n[c] >= p[c] ? 127 : -127)) / 255);
        }
      dirty[t] = 1;
    }
  filter_free();
  return ok;
}

/* Single-threaded: all phases in sequence. Returns 0 = out of memory, 1 = done. */
API(layer_filter) int layer_filter(int id, int type, const float *params) {
  int st = filter_begin(id, type, params);
  if (st != 2) return st;
  u8 *tmp = xalloc((usize)filter_tmp_size());
  if (!tmp) { filter_free(); return 0; }
  for (int ph = 0; ph < filter_phases(); ph++) filter_run(ph, 0, filter_items(ph), tmp);
  xfree(tmp);
  return filter_end();
}

/* ================================================================== */
/* Clone Stamp, Healing Brush, Spot Healing, Patch, Red Eye            */
/* ================================================================== */
/*
 * Sources are read as they were when the stroke began: from the undo patch for
 * tiles the stroke has already changed, or from a snapshot of the composite when
 * sampling all layers. So cloning onto the layer you sample from never feeds back.
 */

static u8 *rt_snap;   /* composite at stroke start (Sample: All Layers) */
static u8 *rt_mask;   /* healing: where the stroke went, doc-sized 8-bit */
static int rt_x0, rt_y0, rt_x1, rt_y1;
static u8 *rt_buf;
static usize rt_buf_cap;
static struct { int id, t; const u8 *p; } otc[8];
static int otc_n;

/* Tile t of layer id as it was when the current edit began. */
static const u8 *orig_tile(int id, int t) {
  for (int i = 0; i < otc_n; i++) if (otc[i].id == id && otc[i].t == t) return otc[i].p;
  const u8 *p = layers[id].tiles[t];
  if (rec && layers[id].touched[t] == gen)
    for (int i = rec->n - 1; i >= 0; i--)
      if (rec->e[i].layer == id && rec->e[i].tile == t) { p = rec->e[i].data; break; }
  int slot = otc_n < 8 ? otc_n++ : (t & 7);
  otc[slot].id = id; otc[slot].t = t; otc[slot].p = p;
  return p;
}
static inline const u8 *src_px(int id, int x, int y) {
  if (x < 0 || y < 0 || x >= doc_w || y >= doc_h) return ZERO_PX;
  if (rt_snap) return rt_snap + ((usize)y * doc_w + x) * 4;
  const u8 *tile = orig_tile(id, (y / TILE) * tiles_x + x / TILE);
  return tile ? tile + ((y % TILE) * TILE + (x % TILE)) * 4 : ZERO_PX;
}
static int rt_reserve(usize n) {
  if (n <= rt_buf_cap) return 1;
  xfree(rt_buf);
  rt_buf = xalloc(n);
  rt_buf_cap = rt_buf ? n : 0;
  return rt_buf != 0;
}

API(retouch_end) void retouch_end(void) {
  xfree(rt_snap); xfree(rt_mask); xfree(rt_buf);
  rt_snap = rt_mask = rt_buf = 0;
  rt_buf_cap = 0;
  otc_n = 0;
}

/* Start a clone / heal stroke. all_layers: sample the composite. heal: track the stroke shape. */
API(retouch_begin) int retouch_begin(int all_layers, int heal) {
  retouch_end();
  if (all_layers) {
    rt_snap = xalloc((usize)doc_w * doc_h * 4);
    if (!rt_snap) return 0;
    __builtin_memcpy(rt_snap, out, (usize)doc_w * doc_h * 4);
  }
  if (heal) {
    rt_mask = xcalloc((usize)doc_w * doc_h);
    if (!rt_mask) { retouch_end(); return 0; }
  }
  rt_x0 = doc_w; rt_y0 = doc_h; rt_x1 = rt_y1 = 0;
  return 1;
}

/* Paint the source at (x + dx, y + dy) through a round brush. */
API(clone_dab) void clone_dab(int id, float cx, float cy, int dx, int dy, float radius, float hardness, float alpha) {
  Layer *L = get_layer(id);
  if (!L || alpha <= 0) return;
  if (radius < 0.5f) radius = 0.5f;
  hardness = clampf(hardness, 0, 1);
  int x0 = imax(0, (int)(cx - radius - 1)), y0 = imax(0, (int)(cy - radius - 1));
  int x1 = imin(doc_w, (int)(cx + radius + 2)), y1 = imin(doc_h, (int)(cy + radius + 2));
  if (x0 >= x1 || y0 >= y1) return;
  int bw = x1 - x0, bh = y1 - y0;
  if (!rt_reserve((usize)bw * bh * 4)) return;
  otc_n = 0;
  for (int y = y0; y < y1; y++) /* read the whole source first: writes below may hit the same tiles */
    for (int x = x0; x < x1; x++) copy4(rt_buf + ((usize)(y - y0) * bw + (x - x0)) * 4, src_px(id, x + dx, y + dy));
  float inner = radius * hardness, ring = radius - inner;
  for (int ty = y0 / TILE; ty <= (y1 - 1) / TILE; ty++)
    for (int tx = x0 / TILE; tx <= (x1 - 1) / TILE; tx++) {
      int t = ty * tiles_x + tx;
      const u8 *mt = mask[t];
      if (mask_live && !mt && !rt_mask) continue;
      int px0 = tx * TILE, py0 = ty * TILE;
      int ax = imax(x0, px0), ay = imax(y0, py0), bx = imin(x1, px0 + TILE), by = imin(y1, py0 + TILE);
      u8 *tile = 0;
      for (int y = ay; y < by; y++)
        for (int x = ax; x < bx; x++) {
          float f = dab_falloff(cx, cy, radius, inner, ring, x, y);
          if (f <= 0) continue;
          if (rt_mask) {
            u8 *mm = rt_mask + (usize)y * doc_w + x, v = to8(f);
            if (v > *mm) *mm = v;
            rt_x0 = imin(rt_x0, x); rt_y0 = imin(rt_y0, y); rt_x1 = imax(rt_x1, x + 1); rt_y1 = imax(rt_y1, y + 1);
          }
          float a = alpha * f;
          if (mt) a *= mt[(y - py0) * TILE + (x - px0)] * (1.0f / 255.0f);
          else if (mask_live) continue;
          const u8 *s = rt_buf + ((usize)(y - y0) * bw + (x - x0)) * 4;
          a *= s[3] * (1.0f / 255.0f);
          if (a <= 0) continue;
          if (!tile && !(tile = writable(id, t, 1))) return;
          paint_over(tile + ((y - py0) * TILE + (x - px0)) * 4, s[0] / 255.0f, s[1] / 255.0f, s[2] / 255.0f, a);
        }
      if (tile) dirty[t] = 1;
    }
}

/*
 * Healing: inside the mask, take the source's texture and the destination's color
 * and light. The difference destination - source is known just outside the mask;
 * it is spread smoothly across the inside (pull-push fill, then relaxation, which
 * approximates a membrane / Poisson solve) and added to the source.
 */
static void pull_push(float *v, float *w, int W, int H) {
  if (W <= 1 && H <= 1) {
    if (w[0] <= 0) v[0] = v[1] = v[2] = v[3] = 0;
    return;
  }
  int cw = (W + 1) / 2, ch = (H + 1) / 2;
  float *cv = xcalloc((usize)cw * ch * 4 * sizeof(float)), *cwt = xcalloc((usize)cw * ch * sizeof(float));
  if (!cv || !cwt) { xfree(cv); xfree(cwt); return; }
  for (int y = 0; y < ch; y++)
    for (int x = 0; x < cw; x++) {
      float ws = 0, vs[4] = {0, 0, 0, 0};
      for (int j = 0; j < 2; j++)
        for (int i = 0; i < 2; i++) {
          int X = 2 * x + i, Y = 2 * y + j;
          if (X >= W || Y >= H) continue;
          float ww = w[Y * W + X];
          ws += ww;
          for (int k = 0; k < 4; k++) vs[k] += ww * v[(Y * W + X) * 4 + k];
        }
      cwt[y * cw + x] = ws > 1 ? 1 : ws;
      for (int k = 0; k < 4; k++) cv[(y * cw + x) * 4 + k] = ws > 0 ? vs[k] / ws : 0;
    }
  pull_push(cv, cwt, cw, ch);
  for (int y = 0; y < H; y++)
    for (int x = 0; x < W; x++) {
      float ww = w[y * W + x];
      if (ww >= 1) continue;
      float fx = (x + 0.5f) * 0.5f - 0.5f, fy = (y + 0.5f) * 0.5f - 0.5f;
      int ix = (int)__builtin_floorf(fx), iy = (int)__builtin_floorf(fy);
      float tx = fx - ix, ty = fy - iy;
      for (int k = 0; k < 4; k++) {
        float s = 0;
        for (int j = 0; j < 2; j++)
          for (int i = 0; i < 2; i++) {
            int X = imax(0, imin(cw - 1, ix + i)), Y = imax(0, imin(ch - 1, iy + j));
            s += cv[(Y * cw + X) * 4 + k] * (i ? tx : 1 - tx) * (j ? ty : 1 - ty);
          }
        float *p = v + (y * W + x) * 4 + k;
        *p = ww * *p + (1 - ww) * s;
      }
    }
  xfree(cv); xfree(cwt);
}

/* Heal rt_mask's area from (x + dx, y + dy). use_sel: also limit to the selection. */
static int heal_apply(int id, int dx, int dy, int use_sel) {
  if (rt_x1 <= rt_x0 || !rt_mask) return 1;
  int M = 3;
  int x0 = imax(0, rt_x0 - M), y0 = imax(0, rt_y0 - M), x1 = imin(doc_w, rt_x1 + M), y1 = imin(doc_h, rt_y1 + M);
  int W = x1 - x0, H = y1 - y0;
  usize n = (usize)W * H;
  float *O = xalloc(n * 4 * sizeof(float)), *S = xalloc(n * 4 * sizeof(float));
  float *C = xalloc(n * 4 * sizeof(float)), *Wt = xalloc(n * sizeof(float));
  if (!O || !S || !C || !Wt) { xfree(O); xfree(S); xfree(C); xfree(Wt); return 0; }
  otc_n = 0;
  int known = 0;
  for (int y = 0; y < H; y++)
    for (int x = 0; x < W; x++) {
      usize i = (usize)y * W + x;
      const u8 *o = src_px(id, x0 + x, y0 + y), *s = src_px(id, x0 + x + dx, y0 + y + dy);
      if (rt_snap) { /* the destination is always this layer's own pixels */
        int t = ((y0 + y) / TILE) * tiles_x + (x0 + x) / TILE;
        const u8 *tile = orig_tile(id, t);
        o = tile ? tile + (((y0 + y) % TILE) * TILE + ((x0 + x) % TILE)) * 4 : ZERO_PX;
      }
      for (int k = 0; k < 4; k++) { O[i * 4 + k] = o[k]; S[i * 4 + k] = s[k]; }
      int inside = rt_mask[(usize)(y0 + y) * doc_w + x0 + x] != 0;
      Wt[i] = inside ? 0.0f : 1.0f;
      known += !inside;
      for (int k = 0; k < 4; k++) C[i * 4 + k] = inside ? 0.0f : O[i * 4 + k] - S[i * 4 + k];
    }
  if (known) {
    pull_push(C, Wt, W, H);
    u32 *idx = xalloc((n - (usize)known) * sizeof(u32) + 4);
    if (idx) {
      usize m = 0;
      for (usize i = 0; i < n; i++) if (Wt[i] <= 0) idx[m++] = (u32)i;
      int iters = imin(400, imax(W, H) * 2);
      for (int it = 0; it < iters; it++) /* Gauss-Seidel relaxation inside the mask */
        for (usize q = 0; q < m; q++) {
          usize i = idx[q];
          int x = (int)(i % (usize)W), y = (int)(i / (usize)W);
          usize l = x > 0 ? i - 1 : i, r = x < W - 1 ? i + 1 : i, u = y > 0 ? i - W : i, d = y < H - 1 ? i + W : i;
          for (int k = 0; k < 4; k++) C[i * 4 + k] = 0.25f * (C[l * 4 + k] + C[r * 4 + k] + C[u * 4 + k] + C[d * 4 + k]);
        }
      xfree(idx);
    }
  }
  int ok = 1;
  for (int ty = y0 / TILE; ty <= (y1 - 1) / TILE && ok; ty++)
    for (int tx = x0 / TILE; tx <= (x1 - 1) / TILE; tx++) {
      int t = ty * tiles_x + tx;
      const u8 *mt = use_sel ? mask[t] : 0;
      if (use_sel && mask_live && !mt) continue;
      int px0 = tx * TILE, py0 = ty * TILE;
      int ax = imax(x0, px0), ay = imax(y0, py0), bx = imin(x1, px0 + TILE), by = imin(y1, py0 + TILE);
      u8 *tile = 0;
      for (int y = ay; y < by; y++)
        for (int x = ax; x < bx; x++) {
          float m = rt_mask[(usize)y * doc_w + x] * (1.0f / 255.0f);
          if (mt) m *= mt[(y - py0) * TILE + (x - px0)] * (1.0f / 255.0f);
          if (m <= 0) continue;
          if (!tile && !(tile = writable(id, t, 1))) { ok = 0; break; }
          usize i = (usize)(y - y0) * W + (x - x0);
          u8 *p = tile + ((y - py0) * TILE + (x - px0)) * 4;
          for (int k = 0; k < 4; k++) {
            float hv = clampf(S[i * 4 + k] + C[i * 4 + k], 0, 255);
            p[k] = clamp8((int)(O[i * 4 + k] + (hv - O[i * 4 + k]) * m + 0.5f));
          }
        }
      if (tile) dirty[t] = 1;
    }
  xfree(O); xfree(S); xfree(C); xfree(Wt);
  return ok;
}

/* Healing Brush, at the end of the stroke. */
API(heal_end) int heal_end(int id, int dx, int dy) {
  int ok = get_layer(id) ? heal_apply(id, dx, dy, 1) : 1;
  retouch_end();
  return ok;
}

/*
 * Spot Healing: no source is given, so look around the spot for the patch whose
 * surroundings best match the spot's surroundings (Proximity Match), then heal from it.
 * Returns the chosen offset packed as (dx + 32768) | (dy + 32768) << 16, or -1.
 */
API(spot_heal_end) int spot_heal_end(int id) {
  if (!get_layer(id) || rt_x1 <= rt_x0) { retouch_end(); return -1; }
  int bw = rt_x1 - rt_x0, bh = rt_y1 - rt_y0, size = imax(bw, bh);
  int ring = imax(3, size / 4), step = imax(1, (size + 2 * ring) / 28);
  int ex0 = rt_x0 - ring, ey0 = rt_y0 - ring, ex1 = rt_x1 + ring, ey1 = rt_y1 + ring;
  float best = 1e30f;
  int bdx = 0, bdy = 0, found = 0;
  otc_n = 0;
  static const float dists[4] = {1.15f, 1.6f, 2.2f, 3.0f};
  for (int di = 0; di < 4; di++)
    for (int ai = 0; ai < 32; ai++) {
      float ang = ai * (2 * PI_F / 32) + di * 0.1f;
      float dd = dists[di] * (size + ring);
      int dx = (int)(fcos(ang) * dd), dy = (int)(fsin(ang) * dd);
      if (ex0 + dx < 0 || ey0 + dy < 0 || ex1 + dx > doc_w || ey1 + dy > doc_h) continue;
      if (rt_x0 + dx < rt_x1 && rt_x1 + dx > rt_x0 && rt_y0 + dy < rt_y1 && rt_y1 + dy > rt_y0) continue;
      float cost = 0;
      int cnt = 0;
      for (int y = imax(0, ey0); y < imin(doc_h, ey1); y += step)
        for (int x = imax(0, ex0); x < imin(doc_w, ex1); x += step) {
          if (rt_mask[(usize)y * doc_w + x]) continue;
          const u8 *a = src_px(id, x, y), *b = src_px(id, x + dx, y + dy);
          for (int k = 0; k < 4; k++) { float e = (float)a[k] - b[k]; cost += e * e; }
          cnt++;
          /* the source's own spot area shouldn't be a blemish either: penalize strong detail there */
        }
      if (!cnt) continue;
      float var = 0;
      int vc = 0;
      for (int y = rt_y0; y < rt_y1; y += step)
        for (int x = rt_x0; x < rt_x1; x += step) {
          const u8 *b = src_px(id, x + dx, y + dy), *a = src_px(id, x, y);
          if (!rt_mask[(usize)y * doc_w + x]) continue;
          (void)a;
          const u8 *bn = src_px(id, x + dx + step, y + dy);
          for (int k = 0; k < 3; k++) { float e = (float)b[k] - bn[k]; var += e * e; }
          vc++;
        }
      cost = cost / cnt + (vc ? 0.5f * var / vc : 0);
      cost *= 1.0f + 0.08f * di;
      if (cost < best) { best = cost; bdx = dx; bdy = dy; found = 1; }
    }
  if (!found) { bdx = size + ring; bdy = 0; if (rt_x1 + bdx > doc_w) bdx = -bdx; }
  heal_apply(id, bdx, bdy, 1);
  retouch_end();
  return (bdx + 32768) | ((bdy + 32768) << 16);
}

/* Patch: heal the selection with the area (dx, dy) away from it. */
API(patch_heal) int patch_heal(int id, int dx, int dy, int all_layers) {
  if (!get_layer(id) || !mask_live || !sel_bounds()) return 1;
  if (!retouch_begin(all_layers, 1)) return 0;
  int x0 = bounds_out[0], y0 = bounds_out[1], x1 = x0 + bounds_out[2], y1 = y0 + bounds_out[3];
  for (int y = y0; y < y1; y++)
    for (int x = x0; x < x1; x++) {
      const u8 *mt = mask[(y / TILE) * tiles_x + x / TILE];
      if (mt) rt_mask[(usize)y * doc_w + x] = mt[(y % TILE) * TILE + (x % TILE)];
    }
  rt_x0 = x0; rt_y0 = y0; rt_x1 = x1; rt_y1 = y1;
  int ok = heal_apply(id, dx, dy, 0);
  retouch_end();
  return ok;
}

/* Red Eye: take the red out of reddish pixels within radius of (cx, cy) and darken them. */
API(red_eye) void red_eye(int id, float cx, float cy, float radius, float darken) {
  Layer *L = get_layer(id);
  if (!L) return;
  int x0 = imax(0, (int)(cx - radius - 1)), y0 = imax(0, (int)(cy - radius - 1));
  int x1 = imin(doc_w, (int)(cx + radius + 2)), y1 = imin(doc_h, (int)(cy + radius + 2));
  for (int ty = y0 / TILE; ty <= (y1 - 1) / TILE; ty++)
    for (int tx = x0 / TILE; tx <= (x1 - 1) / TILE; tx++) {
      int t = ty * tiles_x + tx;
      const u8 *mt = mask[t];
      if ((mask_live && !mt) || !L->tiles[t]) continue;
      int px0 = tx * TILE, py0 = ty * TILE;
      u8 *tile = 0;
      for (int y = imax(y0, py0); y < imin(y1, py0 + TILE); y++)
        for (int x = imax(x0, px0); x < imin(x1, px0 + TILE); x++) {
          const u8 *p0 = L->tiles[t] + ((y - py0) * TILE + (x - px0)) * 4;
          int r = p0[0], g = p0[1], b = p0[2];
          float ratio = r / ((g + b) * 0.5f + 8.0f); /* skin ~1.2, red pupils 2..6 */
          float w = clampf((ratio - 1.5f) / 0.8f, 0, 1) * clampf((r / 255.0f - 0.12f) / 0.2f, 0, 1);
          float dx = x + 0.5f - cx, dy = y + 0.5f - cy, d = __builtin_sqrtf(dx * dx + dy * dy);
          w *= clampf((radius - d) / (radius * 0.25f + 0.5f), 0, 1);
          if (mt) w *= mt[(y - py0) * TILE + (x - px0)] * (1.0f / 255.0f);
          if (w <= 0) continue;
          if (!tile && !(tile = writable(id, t, 1))) return;
          u8 *p = tile + ((y - py0) * TILE + (x - px0)) * 4;
          float k = 1.0f - clampf(darken, 0, 1) * 0.85f;
          float nr = ((g + b) * 0.5f) * k, ng = g * k, nb = b * k;
          p[0] = clamp8((int)(r + (nr - r) * w + 0.5f));
          p[1] = clamp8((int)(g + (ng - g) * w + 0.5f));
          p[2] = clamp8((int)(b + (nb - b) * w + 0.5f));
        }
      if (tile) dirty[t] = 1;
    }
}

/* Selection value 0..255 at a pixel (255 everywhere when nothing is selected). */
API(sel_at) int sel_at(int x, int y) {
  if (!mask_live) return 255;
  if (x < 0 || y < 0 || x >= doc_w || y >= doc_h) return 0;
  const u8 *mt = mask[(y / TILE) * tiles_x + x / TILE];
  return mt ? mt[(y % TILE) * TILE + (x % TILE)] : 0;
}

/* ================================================================== */
/* Smart selections: Quick Selection, Select Subject, Refine Edge      */
/* ================================================================== */

/* Color of the image the selection tools look at: a layer, or the composite (id < 0), over white. */
static inline void see_px(Layer *L, int x, int y, float *c) {
  const u8 *p = L ? layer_px(L, x, y) : out + ((usize)y * doc_w + x) * 4;
  float a = p[3] * (1.0f / 255.0f);
  c[0] = p[0] * a + 255.0f * (1 - a);
  c[1] = p[1] * a + 255.0f * (1 - a);
  c[2] = p[2] * a + 255.0f * (1 - a);
}

/* Combine scratch (valid inside the rect) into the selection, touching only those tiles. */
static void sel_combine_rect(int mode, int x0, int y0, int x1, int y1) {
  for (int ty = y0 / TILE; ty <= (y1 - 1) / TILE; ty++)
    for (int tx = x0 / TILE; tx <= (x1 - 1) / TILE; tx++) {
      int t = ty * tiles_x + tx;
      int px0 = tx * TILE, py0 = ty * TILE;
      int ax = imax(x0, px0), ay = imax(y0, py0), bx = imin(x1, px0 + TILE), by = imin(y1, py0 + TILE);
      int any = 0;
      for (int y = ay; y < by && !any; y++)
        for (int x = ax; x < bx; x++) if (scratch[(usize)y * doc_w + x]) { any = 1; break; }
      if (!any || (mode == SEL_SUBTRACT && !mask[t])) continue;
      u8 *mt = mask_writable(t);
      if (!mt) continue;
      for (int y = ay; y < by; y++)
        for (int x = ax; x < bx; x++) {
          u8 *m = mt + (y - py0) * TILE + (x - px0);
          int c = scratch[(usize)y * doc_w + x];
          *m = mode == SEL_SUBTRACT ? (u8)((*m * (255 - c) + 127) / 255) : (*m > c ? *m : (u8)c);
        }
      int nz = 0;
      for (int i = 0; i < TILE_PX && !nz; i++) nz = mt[i];
      if (!nz) { mtile_release(mt); set_mask(t, 0); }
    }
  sel_ver++;
}

/*
 * Quick Selection dab: grow from the pixels under the brush to the surrounding
 * area along paths that don't cross edges (a geodesic distance where stepping
 * over a color change costs more than the local noise level), then add it to
 * (or subtract it from) the selection.
 */
API(quick_select) int quick_select(int id, float cx, float cy, float r, int subtract) {
  Layer *L = id >= 0 ? get_layer(id) : 0;
  if (id >= 0 && !L) return 0;
  if (r < 1) r = 1;
  int R = (int)(r * 3.0f) + 24;
  int x0 = imax(0, (int)cx - R), y0 = imax(0, (int)cy - R), x1 = imin(doc_w, (int)cx + R + 1), y1 = imin(doc_h, (int)cy + R + 1);
  if (x0 >= x1 || y0 >= y1) return 1;
  int W = x1 - x0, H = y1 - y0;
  usize n = (usize)W * H;
  float *C = xalloc(n * 3 * sizeof(float)), *D = xalloc(n * sizeof(float));
  if (!C || !D) { xfree(C); xfree(D); return 0; }
  for (int y = 0; y < H; y++) for (int x = 0; x < W; x++) see_px(L, x0 + x, y0 + y, C + ((usize)y * W + x) * 3);
  /* seeds, their mean color and the noise level under the brush */
  float mean[3] = {0, 0, 0}, noise = 0, spread = 0;
  int ns = 0, nn = 0;
  for (int y = 0; y < H; y++)
    for (int x = 0; x < W; x++) {
      float dx = x0 + x + 0.5f - cx, dy = y0 + y + 0.5f - cy;
      usize i = (usize)y * W + x;
      int seed = dx * dx + dy * dy <= r * r;
      D[i] = seed ? 0.0f : 1e30f;
      if (!seed) continue;
      for (int k = 0; k < 3; k++) mean[k] += C[i * 3 + k];
      ns++;
      if (x + 1 < W) {
        const float *a = C + i * 3, *b = a + 3;
        noise += __builtin_fabsf(a[0] - b[0]) + __builtin_fabsf(a[1] - b[1]) + __builtin_fabsf(a[2] - b[2]);
        nn++;
      }
    }
  if (!ns) { xfree(C); xfree(D); return 1; }
  for (int k = 0; k < 3; k++) mean[k] /= ns;
  noise = clampf(nn ? noise / nn * 0.6f : 6.0f, 2.0f, 30.0f);
  for (usize i = 0; i < n; i++)
    if (D[i] == 0.0f) {
      float e0 = C[i * 3] - mean[0], e1 = C[i * 3 + 1] - mean[1], e2 = C[i * 3 + 2] - mean[2];
      spread += __builtin_sqrtf(e0 * e0 + e1 * e1 + e2 * e2);
    }
  spread = spread / ns;
  /* distance costs a little too, so growth in flat areas ends in a circle inside the window */
  const float T = 30.0f, far = spread * 2.0f + 30.0f, lenc = T / (R * 0.85f);
  #define QS_STEP(q, len) do { \
      const float *b = C + (q) * 3; \
      float d0 = a[0] - b[0], d1 = a[1] - b[1], d2 = a[2] - b[2]; \
      float d = __builtin_sqrtf(d0 * d0 + d1 * d1 + d2 * d2); \
      float nd = D[q] + (d > noise * 1.5f ? (d - noise * 1.5f) * 3.0f : 0.0f) + (len) * lenc + fa; \
      if (nd < best) best = nd; \
    } while (0)
  for (int it = 0; it < 3; it++) {
    for (int pass = 0; pass < 2; pass++) {
      int ys = pass ? H - 1 : 0, ye = pass ? -1 : H, s = pass ? -1 : 1;
      for (int y = ys; y != ye; y += s)
        for (int x = pass ? W - 1 : 0; x != (pass ? -1 : W); x += s) {
          usize i = (usize)y * W + x;
          if (D[i] == 0.0f) continue;
          const float *a = C + i * 3;
          float e0 = a[0] - mean[0], e1 = a[1] - mean[1], e2 = a[2] - mean[2];
          float dm = __builtin_sqrtf(e0 * e0 + e1 * e1 + e2 * e2);
          float fa = dm > far ? (dm - far) * 0.5f : 0.0f;
          float best = D[i];
          int px = x - s, py = y - s;
          if (px >= 0 && px < W) QS_STEP(i - s, 1.0f);
          if (py >= 0 && py < H) {
            QS_STEP((usize)py * W + x, 1.0f);
            if (px >= 0 && px < W) QS_STEP((usize)py * W + px, 1.41421f);
            if (x + s >= 0 && x + s < W) QS_STEP((usize)py * W + x + s, 1.41421f);
          }
          D[i] = best;
        }
    }
  }
  #undef QS_STEP
  /* soft edge: a short ramp around the threshold, then a 3x3 box */
  u8 *M = (u8 *)C; /* reuse: W*H bytes */
  for (usize i = 0; i < n; i++) M[i] = to8(clampf((T - D[i]) / (T * 0.2f), 0, 1));
  for (int y = 0; y < H; y++)
    for (int x = 0; x < W; x++) {
      int s = 0, c = 0;
      for (int j = -1; j <= 1; j++)
        for (int i = -1; i <= 1; i++) {
          int X = x + i, Y = y + j;
          if (X < 0 || Y < 0 || X >= W || Y >= H) continue;
          s += M[Y * W + X]; c++;
        }
      scratch[(usize)(y0 + y) * doc_w + x0 + x] = (u8)((s + c / 2) / c);
    }
  sel_combine_rect(subtract ? SEL_SUBTRACT : SEL_ADD, x0, y0, x1, y1);
  for (int y = y0; y < y1; y++) __builtin_memset(scratch + (usize)y * doc_w + x0, 0, (usize)W);
  xfree(C); xfree(D);
  return 1;
}

/* ---- guided filter (edge-aware smoothing of a mask, guided by the image) ---- */

static void box_mean(const float *src, float *dst, int W, int H, int r, float *tmp) {
  for (int y = 0; y < H; y++) { /* horizontal, normalized by the samples that exist */
    const float *s = src + (usize)y * W;
    float *t = tmp + (usize)y * W;
    float sum = 0;
    int cnt = 0;
    for (int x = 0; x <= r && x < W; x++) { sum += s[x]; cnt++; }
    for (int x = 0; x < W; x++) {
      t[x] = sum / cnt;
      if (x + r + 1 < W) { sum += s[x + r + 1]; cnt++; }
      if (x - r >= 0) { sum -= s[x - r]; cnt--; }
    }
  }
  for (int x = 0; x < W; x++) {
    float sum = 0;
    int cnt = 0;
    for (int y = 0; y <= r && y < H; y++) { sum += tmp[(usize)y * W + x]; cnt++; }
    for (int y = 0; y < H; y++) {
      dst[(usize)y * W + x] = sum / cnt;
      if (y + r + 1 < H) { sum += tmp[(usize)(y + r + 1) * W + x]; cnt++; }
      if (y - r >= 0) { sum -= tmp[(usize)(y - r) * W + x]; cnt--; }
    }
  }
}

/* q = guided_filter(I, p) over a W*H rect; p is replaced by q. Returns 0 if out of memory. */
static int guided_filter(const float *I, float *p, int W, int H, int r, float eps) {
  usize n = (usize)W * H;
  float *mI = xalloc(n * 4), *mp = xalloc(n * 4), *mIp = xalloc(n * 4), *mII = xalloc(n * 4), *tmp = xalloc(n * 4);
  if (!mI || !mp || !mIp || !mII || !tmp) { xfree(mI); xfree(mp); xfree(mIp); xfree(mII); xfree(tmp); return 0; }
  box_mean(I, mI, W, H, r, tmp);
  box_mean(p, mp, W, H, r, tmp);
  for (usize i = 0; i < n; i++) { mIp[i] = I[i] * p[i]; mII[i] = I[i] * I[i]; }
  box_mean(mIp, mIp, W, H, r, tmp);
  box_mean(mII, mII, W, H, r, tmp);
  for (usize i = 0; i < n; i++) {
    float var = mII[i] - mI[i] * mI[i], cov = mIp[i] - mI[i] * mp[i];
    float a = cov / (var + eps);
    mIp[i] = a;                 /* a */
    mII[i] = mp[i] - a * mI[i]; /* b */
  }
  box_mean(mIp, mI, W, H, r, tmp);
  box_mean(mII, mp, W, H, r, tmp);
  for (usize i = 0; i < n; i++) p[i] = mI[i] * I[i] + mp[i];
  xfree(mI); xfree(mp); xfree(mIp); xfree(mII); xfree(tmp);
  return 1;
}

/* Luminance 0..1 of the image over a rect. */
static float *guide_plane(Layer *L, int x0, int y0, int W, int H) {
  float *I = xalloc((usize)W * H * sizeof(float)), c[3];
  if (!I) return 0;
  for (int y = 0; y < H; y++)
    for (int x = 0; x < W; x++) {
      see_px(L, x0 + x, y0 + y, c);
      I[(usize)y * W + x] = (0.299f * c[0] + 0.587f * c[1] + 0.114f * c[2]) * (1.0f / 255.0f);
    }
  return I;
}

/*
 * Refine Edge: snap the selection's edge to edges in the image (hair, fur, soft
 * outlines). radius = how far from the edge to look; contrast sharpens the result;
 * shift moves the edge in (-) or out (+), -100..100.
 */
API(sel_refine) int sel_refine(int id, float radius, float contrast, float shift) {
  Layer *L = id >= 0 ? get_layer(id) : 0;
  if (!mask_live || !sel_bounds()) return 1;
  int r = imax(1, (int)radius);
  int x0 = imax(0, bounds_out[0] - r * 2), y0 = imax(0, bounds_out[1] - r * 2);
  int x1 = imin(doc_w, bounds_out[0] + bounds_out[2] + r * 2), y1 = imin(doc_h, bounds_out[1] + bounds_out[3] + r * 2);
  int W = x1 - x0, H = y1 - y0;
  float *I = guide_plane(L, x0, y0, W, H), *p = xalloc((usize)W * H * sizeof(float));
  if (!I || !p) { xfree(I); xfree(p); return 0; }
  for (int y = 0; y < H; y++)
    for (int x = 0; x < W; x++) {
      int X = x0 + x, Y = y0 + y;
      const u8 *mt = mask[(Y / TILE) * tiles_x + X / TILE];
      p[(usize)y * W + x] = mt ? mt[(Y % TILE) * TILE + X % TILE] * (1.0f / 255.0f) : 0.0f;
    }
  int ok = guided_filter(I, p, W, H, r, 0.0008f);
  if (ok) {
    float k = 1.0f + contrast / 25.0f, sh = shift / 200.0f;
    __builtin_memset(scratch, 0, (usize)doc_w * doc_h);
    for (int y = 0; y < H; y++)
      for (int x = 0; x < W; x++)
        scratch[(usize)(y0 + y) * doc_w + x0 + x] = to8(clampf((p[(usize)y * W + x] - 0.5f + sh) * k + 0.5f, 0, 1));
    sel_combine(SEL_REPLACE);
  }
  xfree(I); xfree(p);
  return ok;
}

/* ---- Select Subject: GrabCut on a small copy, then edge-aware upsampling ---- */

typedef struct { float w, mu[3], ic[9], ldet; } Gauss;

static void gmm_fit(Gauss *G, int K, const float *X, const u8 *comp, const u8 *use, int n) {
  double s[8][3], ss[8][9];
  int cnt[8];
  __builtin_memset(s, 0, sizeof s); __builtin_memset(ss, 0, sizeof ss); __builtin_memset(cnt, 0, sizeof cnt);
  int total = 0;
  for (int i = 0; i < n; i++) {
    if (!use[i]) continue;
    int k = comp[i];
    const float *x = X + i * 3;
    for (int a = 0; a < 3; a++) {
      s[k][a] += x[a];
      for (int b = 0; b < 3; b++) ss[k][a * 3 + b] += (double)x[a] * x[b];
    }
    cnt[k]++; total++;
  }
  for (int k = 0; k < K; k++) {
    Gauss *g = &G[k];
    if (cnt[k] < 2) { g->w = 0; continue; }
    double c[9];
    for (int a = 0; a < 3; a++) g->mu[a] = (float)(s[k][a] / cnt[k]);
    for (int a = 0; a < 3; a++)
      for (int b = 0; b < 3; b++) c[a * 3 + b] = ss[k][a * 3 + b] / cnt[k] - (double)g->mu[a] * g->mu[b];
    for (int a = 0; a < 3; a++) c[a * 4] += 0.0004; /* keep it invertible */
    double det = c[0] * (c[4] * c[8] - c[5] * c[7]) - c[1] * (c[3] * c[8] - c[5] * c[6]) + c[2] * (c[3] * c[7] - c[4] * c[6]);
    if (det < 1e-12) det = 1e-12;
    double iv[9] = {
      (c[4] * c[8] - c[5] * c[7]) / det, (c[2] * c[7] - c[1] * c[8]) / det, (c[1] * c[5] - c[2] * c[4]) / det,
      (c[5] * c[6] - c[3] * c[8]) / det, (c[0] * c[8] - c[2] * c[6]) / det, (c[2] * c[3] - c[0] * c[5]) / det,
      (c[3] * c[7] - c[4] * c[6]) / det, (c[1] * c[6] - c[0] * c[7]) / det, (c[0] * c[4] - c[1] * c[3]) / det,
    };
    for (int q = 0; q < 9; q++) g->ic[q] = (float)iv[q];
    g->ldet = flog2((float)det) * 0.6931472f;
    g->w = (float)cnt[k] / total;
  }
}
static inline float gauss_nll(const Gauss *g, const float *x) { /* -log(w N(x)) without constants */
  float d0 = x[0] - g->mu[0], d1 = x[1] - g->mu[1], d2 = x[2] - g->mu[2];
  float m = d0 * (g->ic[0] * d0 + g->ic[1] * d1 + g->ic[2] * d2) + d1 * (g->ic[3] * d0 + g->ic[4] * d1 + g->ic[5] * d2) +
            d2 * (g->ic[6] * d0 + g->ic[7] * d1 + g->ic[8] * d2);
  return 0.5f * m + 0.5f * g->ldet - flog2(g->w) * 0.6931472f;
}
static float gmm_nll(const Gauss *G, int K, const float *x, int *best) {
  /* -log sum_k w_k N_k(x), via the log-sum-exp of the components */
  float m = 1e30f, v[8];
  for (int k = 0; k < K; k++) {
    v[k] = G[k].w > 0 ? gauss_nll(&G[k], x) : 1e30f;
    if (v[k] < m) { m = v[k]; if (best) *best = k; }
  }
  float s = 0;
  for (int k = 0; k < K; k++) if (v[k] < 1e29f) s += fexp2(-(v[k] - m) * 1.4426950f);
  return m - flog2(s) * 0.6931472f;
}

/* Simple k-means to start the components. */
static void kmeans_init(const float *X, const u8 *use, u8 *comp, int n, int K) {
  float c[8][3];
  int idx = 0, have = 0;
  for (int i = 0; i < n && have < K; i++) { /* spread starting centers over the data */
    if (!use[i]) continue;
    if (idx++ % 97 == 0 || have == 0) { for (int a = 0; a < 3; a++) c[have][a] = X[i * 3 + a]; have++; }
  }
  for (int k = have; k < K; k++) for (int a = 0; a < 3; a++) c[k][a] = c[k % (have ? have : 1)][a] + k * 0.01f;
  for (int it = 0; it < 6; it++) {
    double s[8][3];
    int cnt[8];
    __builtin_memset(s, 0, sizeof s); __builtin_memset(cnt, 0, sizeof cnt);
    for (int i = 0; i < n; i++) {
      if (!use[i]) continue;
      const float *x = X + i * 3;
      int b = 0;
      float bd = 1e30f;
      for (int k = 0; k < K; k++) {
        float d = (x[0] - c[k][0]) * (x[0] - c[k][0]) + (x[1] - c[k][1]) * (x[1] - c[k][1]) + (x[2] - c[k][2]) * (x[2] - c[k][2]);
        if (d < bd) { bd = d; b = k; }
      }
      comp[i] = (u8)b;
      for (int a = 0; a < 3; a++) s[b][a] += x[a];
      cnt[b]++;
    }
    for (int k = 0; k < K; k++) if (cnt[k]) for (int a = 0; a < 3; a++) c[k][a] = (float)(s[k][a] / cnt[k]);
  }
}

/*
 * Max-flow / min-cut on a 4-connected grid (Dinic). cs/ct: capacities from the
 * source / to the sink; res: residual capacities of the 4 grid edges per pixel
 * (0 right, 1 left, 2 down, 3 up). On return, side[i] = 1 for the source side.
 */
static int grid_maxflow(int W, int H, int *cs, int *ct, int *res, u8 *side) {
  int n = W * H;
  int *level = xalloc((usize)n * 4), *queue = xalloc((usize)n * 4), *path = xalloc((usize)n * 4);
  u8 *arc = xalloc((usize)n);
  if (!level || !queue || !path || !arc) { xfree(level); xfree(queue); xfree(path); xfree(arc); return 0; }
  for (int i = 0; i < n; i++) { int m = cs[i] < ct[i] ? cs[i] : ct[i]; cs[i] -= m; ct[i] -= m; }
  static const int ddx[4] = {1, -1, 0, 0}, ddy[4] = {0, 0, 1, -1};
  for (int phase = 0; phase < 100000; phase++) {
    int qh = 0, qt = 0, reach = 0;
    for (int i = 0; i < n; i++) { level[i] = -1; if (cs[i] > 0) { level[i] = 0; queue[qt++] = i; } }
    while (qh < qt) {
      int u = queue[qh++];
      if (ct[u] > 0) reach = 1;
      int ux = u % W, uy = u / W;
      for (int d = 0; d < 4; d++) {
        int vx = ux + ddx[d], vy = uy + ddy[d];
        if (vx < 0 || vy < 0 || vx >= W || vy >= H || res[u * 4 + d] <= 0) continue;
        int v = vy * W + vx;
        if (level[v] < 0) { level[v] = level[u] + 1; queue[qt++] = v; }
      }
    }
    if (!reach) break;
    __builtin_memset(arc, 0, (usize)n);
    for (int s0 = 0; s0 < n; s0++) {
      while (cs[s0] > 0 && level[s0] == 0) {
        int len = 0, u = s0;
        path[len++] = u;
        int done = 0;
        while (len > 0) {
          u = path[len - 1];
          if (ct[u] > 0) { /* augment along path */
            int f = cs[path[0]] < ct[u] ? cs[path[0]] : ct[u];
            for (int i = 0; i + 1 < len; i++) { int e = path[i] * 4 + arc[path[i]]; if (res[e] < f) f = res[e]; }
            cs[path[0]] -= f; ct[u] -= f;
            for (int i = 0; i + 1 < len; i++) {
              int a = path[i], d = arc[a], e = a * 4 + d;
              res[e] -= f;
              int b = path[i + 1];
              res[b * 4 + (d ^ 1)] += f; /* reverse edge: right<->left, down<->up */
            }
            done = 1;
            break;
          }
          int ux = u % W, uy = u / W, moved = 0;
          while (arc[u] < 4) {
            int d = arc[u], vx = ux + ddx[d], vy = uy + ddy[d];
            if (vx >= 0 && vy >= 0 && vx < W && vy < H && res[u * 4 + d] > 0) {
              int v = vy * W + vx;
              if (level[v] == level[u] + 1) { path[len++] = v; moved = 1; break; }
            }
            arc[u]++;
          }
          if (!moved) { level[u] = -2; len--; } /* dead end */
        }
        if (!done) break;
      }
    }
  }
  /* source side = reachable from the source in the residual graph */
  int qh = 0, qt = 0;
  __builtin_memset(side, 0, (usize)n);
  for (int i = 0; i < n; i++) if (cs[i] > 0) { side[i] = 1; queue[qt++] = i; }
  while (qh < qt) {
    int u = queue[qh++], ux = u % W, uy = u / W;
    for (int d = 0; d < 4; d++) {
      int vx = ux + ddx[d], vy = uy + ddy[d];
      if (vx < 0 || vy < 0 || vx >= W || vy >= H || res[u * 4 + d] <= 0) continue;
      int v = vy * W + vx;
      if (!side[v]) { side[v] = 1; queue[qt++] = v; }
    }
  }
  xfree(level); xfree(queue); xfree(path); xfree(arc);
  return 1;
}

/*
 * Select Subject: assumes the subject is inside the frame and the background
 * reaches the edges. Color models of subject and background are learned and the
 * best boundary between them found with a graph cut (GrabCut), on a copy about
 * 320 px across; the mask is then scaled up and snapped to edges in the full image.
 * Returns 0 out of memory, 1 nothing found, 2 done.
 */
API(select_subject) int select_subject(int id, int mode) {
  Layer *L = id >= 0 ? get_layer(id) : 0;
  if (id >= 0 && !L) return 1;
  float sc = (float)imax(doc_w, doc_h) / 320.0f;
  if (sc < 1) sc = 1;
  int W = imax(8, (int)(doc_w / sc + 0.5f)), H = imax(8, (int)(doc_h / sc + 0.5f));
  int n = W * H, K = 5;
  float *X = xalloc((usize)n * 3 * sizeof(float));
  u8 *fixed = xcalloc((usize)n), *lab = xalloc((usize)n), *comp = xalloc((usize)n), *use = xalloc((usize)n), *side = xalloc((usize)n);
  int *cs = xalloc((usize)n * 4), *ct = xalloc((usize)n * 4), *res = xalloc((usize)n * 16);
  float *ew = xalloc((usize)n * 2 * sizeof(float));
  if (!X || !fixed || !lab || !comp || !use || !side || !cs || !ct || !res || !ew) {
    xfree(X); xfree(fixed); xfree(lab); xfree(comp); xfree(use); xfree(side); xfree(cs); xfree(ct); xfree(res); xfree(ew);
    return 0;
  }
  /* area-averaged small copy; transparent pixels count as background */
  for (int y = 0; y < H; y++)
    for (int x = 0; x < W; x++) {
      int sx0 = (int)(x * sc), sy0 = (int)(y * sc), sx1 = imax(sx0 + 1, imin(doc_w, (int)((x + 1) * sc))), sy1 = imax(sy0 + 1, imin(doc_h, (int)((y + 1) * sc)));
      float acc[3] = {0, 0, 0}, alpha = 0, c[3];
      int cnt = 0, step = imax(1, (sx1 - sx0) / 4);
      for (int yy = sy0; yy < sy1; yy += step)
        for (int xx = sx0; xx < sx1; xx += step) {
          see_px(L, xx, yy, c);
          const u8 *p = L ? layer_px(L, xx, yy) : out + ((usize)yy * doc_w + xx) * 4;
          alpha += p[3];
          for (int k = 0; k < 3; k++) acc[k] += c[k];
          cnt++;
        }
      int i = y * W + x;
      for (int k = 0; k < 3; k++) X[i * 3 + k] = acc[k] / cnt / 255.0f;
      if (alpha / cnt < 64) fixed[i] = 1; /* see-through: background for sure */
    }
  /* The frame's edge starts out as background. After the first pass it is only
     biased that way, so a subject the frame cuts off (arms, shoulders) can reach it. */
  int margin = imax(2, (int)(0.03f * (W < H ? W : H)));
  u8 *edge = xcalloc((usize)n);
  if (!edge) { xfree(X); xfree(fixed); xfree(lab); xfree(comp); xfree(use); xfree(side); xfree(cs); xfree(ct); xfree(res); xfree(ew); return 0; }
  for (int y = 0; y < H; y++)
    for (int x = 0; x < W; x++)
      if (x < margin || y < margin || x >= W - margin || y >= H - margin) edge[y * W + x] = 1;
  /* contrast-sensitive smoothness */
  double sum = 0;
  int cntd = 0;
  for (int y = 0; y < H; y++)
    for (int x = 0; x < W; x++) {
      const float *a = X + (y * W + x) * 3;
      if (x + 1 < W) { const float *b = a + 3; sum += (a[0]-b[0])*(a[0]-b[0]) + (a[1]-b[1])*(a[1]-b[1]) + (a[2]-b[2])*(a[2]-b[2]); cntd++; }
      if (y + 1 < H) { const float *b = a + W * 3; sum += (a[0]-b[0])*(a[0]-b[0]) + (a[1]-b[1])*(a[1]-b[1]) + (a[2]-b[2])*(a[2]-b[2]); cntd++; }
    }
  float beta = (float)(cntd && sum > 0 ? cntd / (2.0 * sum) : 1.0), gamma = 50.0f;
  for (int y = 0; y < H; y++)
    for (int x = 0; x < W; x++) {
      int i = y * W + x;
      const float *a = X + i * 3;
      ew[i * 2] = ew[i * 2 + 1] = 0;
      if (x + 1 < W) { const float *b = a + 3; float d = (a[0]-b[0])*(a[0]-b[0]) + (a[1]-b[1])*(a[1]-b[1]) + (a[2]-b[2])*(a[2]-b[2]); ew[i * 2] = gamma * fexp2(-beta * d * 1.4426950f); }
      if (y + 1 < H) { const float *b = a + W * 3; float d = (a[0]-b[0])*(a[0]-b[0]) + (a[1]-b[1])*(a[1]-b[1]) + (a[2]-b[2])*(a[2]-b[2]); ew[i * 2 + 1] = gamma * fexp2(-beta * d * 1.4426950f); }
    }
  for (int i = 0; i < n; i++) lab[i] = !fixed[i] && !edge[i];
  Gauss fg[8], bg[8];
  int fgn = 0;
  for (int i = 0; i < n; i++) fgn += lab[i];
  int ok = fgn > 0;
  for (int iter = 0; iter < 5 && ok; iter++) {
    for (int i = 0; i < n; i++) use[i] = lab[i];
    if (iter == 0) kmeans_init(X, use, comp, n, K);
    else for (int i = 0; i < n; i++) if (use[i]) { int b = 0; gmm_nll(fg, K, X + i * 3, &b); comp[i] = (u8)b; }
    gmm_fit(fg, K, X, comp, use, n);
    for (int i = 0; i < n; i++) use[i] = !lab[i];
    if (iter == 0) kmeans_init(X, use, comp, n, K);
    else for (int i = 0; i < n; i++) if (use[i]) { int b = 0; gmm_nll(bg, K, X + i * 3, &b); comp[i] = (u8)b; }
    gmm_fit(bg, K, X, comp, use, n);
    for (int i = 0; i < n; i++) {
      if (fixed[i] || (edge[i] && iter == 0)) { cs[i] = 0; ct[i] = 1 << 28; }
      else {
        float dfg = gmm_nll(fg, K, X + i * 3, 0) + (edge[i] ? 3.0f : 0.0f), dbg = gmm_nll(bg, K, X + i * 3, 0);
        float lo = dfg < dbg ? dfg : dbg; /* only the difference matters */
        cs[i] = (int)((dbg - lo) * 100.0f + 0.5f);
        ct[i] = (int)((dfg - lo) * 100.0f + 0.5f);
      }
    }
    for (int y = 0; y < H; y++)
      for (int x = 0; x < W; x++) {
        int i = y * W + x;
        int r0 = x + 1 < W ? (int)(ew[i * 2] * 100.0f + 0.5f) : 0, d0 = y + 1 < H ? (int)(ew[i * 2 + 1] * 100.0f + 0.5f) : 0;
        res[i * 4 + 0] = r0;
        res[i * 4 + 2] = d0;
        if (x + 1 < W) res[(i + 1) * 4 + 1] = r0;
        if (y + 1 < H) res[(i + W) * 4 + 3] = d0;
      }
    for (int x = 0; x < W; x++) res[x * 4 + 3] = 0;
    for (int y = 0; y < H; y++) res[(y * W) * 4 + 1] = 0;
    if (!grid_maxflow(W, H, cs, ct, res, side)) { ok = 0; break; }
    int changed = 0, cntfg = 0;
    for (int i = 0; i < n; i++) { u8 v = !fixed[i] && side[i]; changed += v != lab[i]; lab[i] = v; cntfg += v; }
    if (iter == 0) changed = n; /* the edge is released after the first pass: always go again */
    if (!cntfg) { ok = 0; break; }
    if (iter > 0 && changed < n / 1000) break;
  }
  int result = ok ? 2 : 1;
  if (ok) {
    /* keep the largest piece; fill small holes */
    int *q = cs, *compid = ct;
    for (int i = 0; i < n; i++) compid[i] = -1;
    int best = -1, bestsz = 0, nc = 0;
    for (int pass = 0; pass < 2; pass++) /* pass 0: foreground pieces; pass 1: holes */
      for (int s0 = 0; s0 < n; s0++) {
        if (compid[s0] != -1 || lab[s0] != (pass == 0)) continue;
        int qh = 0, qt = 0, border = 0;
        q[qt++] = s0; compid[s0] = nc;
        while (qh < qt) {
          int u = q[qh++], ux = u % W, uy = u / W;
          if (ux == 0 || uy == 0 || ux == W - 1 || uy == H - 1) border = 1;
          int nb[4] = {ux > 0 ? u - 1 : -1, ux < W - 1 ? u + 1 : -1, uy > 0 ? u - W : -1, uy < H - 1 ? u + W : -1};
          for (int k = 0; k < 4; k++) if (nb[k] >= 0 && compid[nb[k]] == -1 && lab[nb[k]] == (pass == 0)) { compid[nb[k]] = nc; q[qt++] = nb[k]; }
        }
        if (pass == 0 && qt > bestsz) { bestsz = qt; best = nc; }
        if (pass == 1 && !border && qt < n / 200) for (int k = 0; k < qt; k++) lab[q[k]] = 2; /* a small hole */
        nc++;
      }
    for (int i = 0; i < n; i++) lab[i] = lab[i] == 2 || (lab[i] == 1 && compid[i] == best);
    /* scale up into the subject's box and snap to the image's edges */
    int bx0 = W, by0 = H, bx1 = -1, by1 = -1;
    for (int y = 0; y < H; y++) for (int x = 0; x < W; x++) if (lab[y * W + x]) { bx0 = imin(bx0, x); by0 = imin(by0, y); bx1 = imax(bx1, x); by1 = imax(by1, y); }
    int r = imax(2, (int)(sc * 1.5f));
    int X0 = imax(0, (int)((bx0 - 2) * sc) - r), Y0 = imax(0, (int)((by0 - 2) * sc) - r);
    int X1 = imin(doc_w, (int)((bx1 + 3) * sc) + r), Y1 = imin(doc_h, (int)((by1 + 3) * sc) + r);
    int FW = X1 - X0, FH = Y1 - Y0;
    float *I = guide_plane(L, X0, Y0, FW, FH), *p = xalloc((usize)FW * FH * sizeof(float));
    if (!I || !p) { xfree(I); xfree(p); result = 0; }
    else {
      for (int y = 0; y < FH; y++)
        for (int x = 0; x < FW; x++) {
          float fx = (X0 + x + 0.5f) / sc - 0.5f, fy = (Y0 + y + 0.5f) / sc - 0.5f;
          int ix = (int)__builtin_floorf(fx), iy = (int)__builtin_floorf(fy);
          float tx = fx - ix, ty = fy - iy, v = 0;
          for (int j = 0; j < 2; j++)
            for (int i = 0; i < 2; i++) {
              int xx = imax(0, imin(W - 1, ix + i)), yy = imax(0, imin(H - 1, iy + j));
              v += lab[yy * W + xx] * (i ? tx : 1 - tx) * (j ? ty : 1 - ty);
            }
          p[(usize)y * FW + x] = v;
        }
      if (!guided_filter(I, p, FW, FH, r, 0.0015f)) result = 0;
      else {
        __builtin_memset(scratch, 0, (usize)doc_w * doc_h);
        for (int y = 0; y < FH; y++)
          for (int x = 0; x < FW; x++)
            scratch[(usize)(Y0 + y) * doc_w + X0 + x] = to8(clampf((p[(usize)y * FW + x] - 0.5f) * 1.8f + 0.5f, 0, 1));
        sel_combine(mode);
      }
      xfree(I); xfree(p);
    }
  }
  xfree(edge);
  xfree(X); xfree(fixed); xfree(lab); xfree(comp); xfree(use); xfree(side); xfree(cs); xfree(ct); xfree(res); xfree(ew);
  return result;
}

/*
 * Blend layer src into layer dst by `amount`, through a soft shape:
 *   mode 0: everywhere
 *   mode 1: band (tilt-shift): p0 = center y, p1 = half height of the sharp band, p2 = feather, p3 = angle°
 *   mode 2: ellipse: p0, p1 = center, p2, p3 = radii of the sharp area, p4 = feather (fraction)
 * In modes 1 and 2, src shows outside the shape. Limited to the selection. Recorded for undo.
 */
API(layer_blend_from) void layer_blend_from(int dst, int src, float amount, int mode, float p0, float p1, float p2, float p3, float p4) {
  Layer *D = get_layer(dst), *S = get_layer(src);
  if (!D || !S || amount <= 0) return;
  float ang = p3 * (PI_F / 180.0f), ca = fcos(ang), sa = fsin(ang);
  for (int t = 0; t < tile_count; t++) {
    if (!D->tiles[t] && !S->tiles[t]) continue;
    const u8 *mt = mask[t];
    if (mask_live && !mt) continue;
    int x0, y0, w, h;
    tile_extent(t, &x0, &y0, &w, &h);
    u8 *tile = 0;
    const u8 *st = S->tiles[t];
    for (int y = 0; y < h; y++)
      for (int x = 0; x < w; x++) {
        float m = amount;
        if (mode == 1) {
          float px = x0 + x + 0.5f - doc_w * 0.5f, py = y0 + y + 0.5f - p0;
          float dd = __builtin_fabsf(-px * sa + py * ca);
          float tt = clampf((dd - p1) / (p2 > 1 ? p2 : 1), 0, 1);
          m *= tt * tt * (3 - 2 * tt);
        } else if (mode == 2) {
          float nx = (x0 + x + 0.5f - p0) / (p2 > 1 ? p2 : 1), ny = (y0 + y + 0.5f - p1) / (p3 > 1 ? p3 : 1);
          float tt = clampf((__builtin_sqrtf(nx * nx + ny * ny) - 1.0f) / (p4 > 0.01f ? p4 : 0.01f), 0, 1);
          m *= tt * tt * (3 - 2 * tt);
        }
        if (mt) m *= mt[y * TILE + x] * (1.0f / 255.0f);
        if (m <= 0.002f) continue;
        const u8 *sp = st ? st + (y * TILE + x) * 4 : ZERO_PX;
        if (!tile && !(tile = writable(dst, t, 1))) return;
        u8 *dp = tile + (y * TILE + x) * 4;
        float da = dp[3] / 255.0f, sa2 = sp[3] / 255.0f;
        float na = da + (sa2 - da) * m;
        if (na <= 0.002f) { dp[0] = dp[1] = dp[2] = dp[3] = 0; continue; }
        for (int k = 0; k < 3; k++) dp[k] = clamp8((int)(((dp[k] * da) + (sp[k] * sa2 - dp[k] * da) * m) / na + 0.5f));
        dp[3] = to8(na);
      }
    if (tile) dirty[t] = 1;
  }
}

/* ------------------------------------------------------------------ */
/* Fill with blending, Content-Aware Fill                              */
/* ------------------------------------------------------------------ */

/*
 * Composite layer src onto dst inside the selection with a blend mode and opacity
 * (Edit > Fill). preserve != 0 keeps dst's transparency (only its colors change).
 */
API(layer_paint_from) void layer_paint_from(int dst, int src, float opacity, int mode, int preserve, int use_sel) {
  Layer *D = get_layer(dst), *S = get_layer(src);
  if (!D || !S) return;
  const float inv = 1.0f / 255.0f;
  for (int t = 0; t < tile_count; t++) {
    const u8 *st = S->tiles[t];
    int msk = use_sel && mask_live;
    if (!st || (msk && !mask[t])) continue;
    if (preserve && !D->tiles[t]) continue;
    u8 *tile = 0;
    int x0, y0, w, h;
    tile_extent(t, &x0, &y0, &w, &h);
    for (int y = 0; y < h; y++)
      for (int x = 0; x < w; x++) {
        int i = y * TILE + x;
        const u8 *sp = st + i * 4;
        float as = sp[3] * inv * opacity;
        if (msk) as *= mask[t][i] * inv;
        if (as <= 0.002f) continue;
        if (!tile && !(tile = writable(dst, t, 1))) return;
        u8 *dp = tile + i * 4;
        if (preserve && !dp[3]) continue;
        float da = dp[3] * inv;
        float a[4] = {dp[0] * inv * da, dp[1] * inv * da, dp[2] * inv * da, da};
        float s[3] = {sp[0] * inv, sp[1] * inv, sp[2] * inv};
        blend_px(a, s, as, mode);
        if (a[3] <= 0.0005f) { dp[0] = dp[1] = dp[2] = dp[3] = 0; continue; }
        float ia = 1.0f / a[3];
        dp[0] = to8(a[0] * ia); dp[1] = to8(a[1] * ia); dp[2] = to8(a[2] * ia);
        if (!preserve) dp[3] = to8(a[3]);
      }
    if (tile) dirty[t] = 1;
  }
}

/*
 * Content-Aware Fill: replace the selected area of layer `id` with texture synthesized from
 * the rest of the image, so it blends in as if the selected thing was never there.
 *
 * Multi-scale PatchMatch with EM voting (Wexler, Shechtman & Irani; Barnes et al.):
 *  - work on a crop around the hole (large enough to offer plenty of texture)
 *  - build an image pyramid; at the coarsest level the hole is a few dozen pixels across
 *  - per level: find, for every patch that touches the hole, the most similar patch made
 *    only of known pixels (PatchMatch: propagation + random search), then rebuild each hole
 *    pixel as the weighted average of what those patches say it should be; repeat
 *  - carry the matches up to the next level and refine
 * merged != 0 samples the composite image instead of the layer. Returns 0 when there is
 * no selection or nothing to sample from.
 */
typedef struct {
  int w, h;
  float *img;   /* premultiplied RGBA 0..1 */
  u8 *hole;     /* 1 = unknown */
  u8 *valid;    /* 1 = a patch centered here is made only of known pixels */
  int *nnf;     /* best source index for each pixel (only meaningful near the hole) */
  float *dist;
} CafLevel;

#define CAF_R 3                 /* patch radius: 7x7 */
#define CAF_MAX_LEVELS 12

static u32 caf_seed = 0x9e3779b9u;
static inline u32 caf_rand(void) { caf_seed ^= caf_seed << 13; caf_seed ^= caf_seed >> 17; caf_seed ^= caf_seed << 5; return caf_seed; }

static void caf_free(CafLevel *L) {
  if (L->img) xfree(L->img);
  if (L->hole) xfree(L->hole);
  if (L->valid) xfree(L->valid);
  if (L->nnf) xfree(L->nnf);
  if (L->dist) xfree(L->dist);
  __builtin_memset(L, 0, sizeof *L);
}

static int caf_alloc(CafLevel *L, int w, int h) {
  usize n = (usize)w * h;
  L->w = w; L->h = h;
  L->img = xalloc(n * 4 * sizeof(float));
  L->hole = xcalloc(n);
  L->valid = xcalloc(n);
  L->nnf = xalloc(n * sizeof(int));
  L->dist = xalloc(n * sizeof(float));
  return L->img && L->hole && L->valid && L->nnf && L->dist;
}

/* valid[p]: the patch around p is inside the level and contains no hole pixel. */
static int caf_valid(CafLevel *L) {
  int w = L->w, h = L->h, any = 0;
  int *S = xalloc((usize)(w + 1) * (h + 1) * sizeof(int)); /* summed-area table of the hole */
  if (!S) return 0;
  for (int x = 0; x <= w; x++) S[x] = 0;
  for (int y = 1; y <= h; y++) {
    int run = 0;
    S[y * (w + 1)] = 0;
    for (int x = 1; x <= w; x++) {
      run += L->hole[(y - 1) * w + x - 1];
      S[y * (w + 1) + x] = S[(y - 1) * (w + 1) + x] + run;
    }
  }
  for (int y = 0; y < h; y++)
    for (int x = 0; x < w; x++) {
      int ok = 0;
      if (x >= CAF_R && y >= CAF_R && x < w - CAF_R && y < h - CAF_R) {
        int x0 = x - CAF_R, y0 = y - CAF_R, x1 = x + CAF_R + 1, y1 = y + CAF_R + 1;
        int sum = S[y1 * (w + 1) + x1] - S[y0 * (w + 1) + x1] - S[y1 * (w + 1) + x0] + S[y0 * (w + 1) + x0];
        ok = sum == 0;
      }
      L->valid[y * w + x] = (u8)ok;
      any |= ok;
    }
  xfree(S);
  return any;
}

/* Squared patch distance between target p and source q (current image estimate), early-out above `best`. */
static float caf_dist(const CafLevel *L, int px, int py, int qx, int qy, float best) {
  int w = L->w, h = L->h;
  float d = 0;
  int n = 0;
  for (int dy = -CAF_R; dy <= CAF_R; dy++) {
    int ty = py + dy;
    if (ty < 0 || ty >= h) continue;
    const float *trow = L->img + (usize)ty * w * 4, *srow = L->img + (usize)(qy + dy) * w * 4;
    for (int dx = -CAF_R; dx <= CAF_R; dx++) {
      int tx = px + dx;
      if (tx < 0 || tx >= w) continue;
      const float *a = trow + tx * 4, *b = srow + (qx + dx) * 4;
      float e0 = a[0] - b[0], e1 = a[1] - b[1], e2 = a[2] - b[2], e3 = a[3] - b[3];
      d += e0 * e0 + e1 * e1 + e2 * e2 + e3 * e3;
      n++;
    }
    if (d > best * ((2 * CAF_R + 1) * (2 * CAF_R + 1))) return 1e30f; /* already worse */
  }
  return n ? d / n : 1e30f;
}

/* A random valid source pixel. */
static int caf_random_valid(const CafLevel *L) {
  int n = L->w * L->h;
  for (int tries = 0; tries < 200; tries++) {
    int q = (int)(caf_rand() % (u32)n);
    if (L->valid[q]) return q;
  }
  for (int q = 0; q < n; q++) if (L->valid[q]) return q;
  return 0;
}

/* Target pixels: every pixel whose patch overlaps the hole. */
static u8 *caf_targets(const CafLevel *L) {
  int w = L->w, h = L->h;
  u8 *T = xcalloc((usize)w * h);
  if (!T) return 0;
  for (int y = 0; y < h; y++)
    for (int x = 0; x < w; x++) {
      if (!L->hole[y * w + x]) continue;
      for (int dy = -CAF_R; dy <= CAF_R; dy++) {
        int yy = y + dy;
        if (yy < 0 || yy >= h) continue;
        for (int dx = -CAF_R; dx <= CAF_R; dx++) {
          int xx = x + dx;
          if (xx >= 0 && xx < w) T[yy * w + xx] = 1;
        }
      }
    }
  return T;
}

static void caf_patchmatch(CafLevel *L, const u8 *T, int iters) {
  int w = L->w, h = L->h;
  for (int p = 0; p < w * h; p++)
    if (T[p]) L->dist[p] = caf_dist(L, p % w, p / w, L->nnf[p] % w, L->nnf[p] / w, 1e30f);
  for (int it = 0; it < iters; it++) {
    int fwd = !(it & 1), step = fwd ? 1 : -1;
    int ys = fwd ? 0 : h - 1, ye = fwd ? h : -1, xs = fwd ? 0 : w - 1, xe = fwd ? w : -1;
    for (int y = ys; y != ye; y += step)
      for (int x = xs; x != xe; x += step) {
        int p = y * w + x;
        if (!T[p]) continue;
        int best = L->nnf[p];
        float bd = L->dist[p];
        /* propagation: the neighbours' matches, shifted */
        int nx = x - step, ny = y - step;
        if (nx >= 0 && nx < w && T[y * w + nx]) {
          int q = L->nnf[y * w + nx] + step;
          if (q >= 0 && q < w * h && L->valid[q] && q != best) {
            float d = caf_dist(L, x, y, q % w, q / w, bd);
            if (d < bd) { bd = d; best = q; }
          }
        }
        if (ny >= 0 && ny < h && T[ny * w + x]) {
          int q = L->nnf[ny * w + x] + step * w;
          if (q >= 0 && q < w * h && L->valid[q] && q != best) {
            float d = caf_dist(L, x, y, q % w, q / w, bd);
            if (d < bd) { bd = d; best = q; }
          }
        }
        /* random search around the current best, shrinking */
        int bx = best % w, by = best / w;
        for (int r = w > h ? w : h; r >= 1; r >>= 1) {
          int qx = bx + (int)(caf_rand() % (u32)(2 * r + 1)) - r;
          int qy = by + (int)(caf_rand() % (u32)(2 * r + 1)) - r;
          if (qx < 0 || qy < 0 || qx >= w || qy >= h) continue;
          int q = qy * w + qx;
          if (!L->valid[q]) continue;
          float d = caf_dist(L, x, y, qx, qy, bd);
          if (d < bd) { bd = d; best = q; }
        }
        L->nnf[p] = best;
        L->dist[p] = bd;
      }
  }
}

/* Rebuild hole pixels from the patches that cover them. */
static void caf_vote(CafLevel *L, const u8 *T) {
  int w = L->w, h = L->h;
  usize n = (usize)w * h;
  float *acc = xcalloc(n * 5 * sizeof(float));
  if (!acc) return;
  /* weights from patch similarity, scaled by a typical distance so they stay meaningful */
  float sum = 0;
  int cnt = 0;
  for (usize p = 0; p < n; p++) if (T[p]) { sum += L->dist[p]; cnt++; }
  float sigma2 = cnt ? (sum / cnt) * 1.0f + 1e-5f : 1.0f;
  /* patches close to the known border are more trustworthy (Wexler et al.): weight 1.3^-distance */
  float *conf = xalloc(n * sizeof(float));
  if (!conf) { xfree(acc); return; }
  for (usize p = 0; p < n; p++) conf[p] = L->hole[p] ? 1e9f : 0.0f;
  for (int pass = 0; pass < 2; pass++) /* two-pass chamfer distance */
    for (int yy = 0; yy < h; yy++) {
      int y = pass ? h - 1 - yy : yy;
      for (int xx = 0; xx < w; xx++) {
        int x = pass ? w - 1 - xx : xx;
        float *c = conf + (usize)y * w + x;
        int s = pass ? 1 : -1;
        if (x + s >= 0 && x + s < w) *c = xmin(*c, conf[(usize)y * w + x + s] + 1.0f);
        if (y + s >= 0 && y + s < h) *c = xmin(*c, conf[(usize)(y + s) * w + x] + 1.0f);
        if (x + s >= 0 && x + s < w && y + s >= 0 && y + s < h) *c = xmin(*c, conf[(usize)(y + s) * w + x + s] + 1.4142f);
      }
    }
  for (usize p = 0; p < n; p++) conf[p] = fexp2(-conf[p] * 0.3785f); /* log2(1.3) */
  for (int y = 0; y < h; y++)
    for (int x = 0; x < w; x++) {
      int p = y * w + x;
      if (!T[p]) continue;
      int q = L->nnf[p], qx = q % w, qy = q / w;
      float wgt = (fexp2(-L->dist[p] / sigma2 * 1.442695f) + 1e-6f) * (conf[p] + 1e-4f);
      for (int dy = -CAF_R; dy <= CAF_R; dy++) {
        int ty = y + dy;
        if (ty < 0 || ty >= h) continue;
        for (int dx = -CAF_R; dx <= CAF_R; dx++) {
          int tx = x + dx;
          if (tx < 0 || tx >= w || !L->hole[ty * w + tx]) continue;
          const float *s = L->img + ((usize)(qy + dy) * w + (qx + dx)) * 4;
          float *a = acc + ((usize)ty * w + tx) * 5;
          a[0] += s[0] * wgt; a[1] += s[1] * wgt; a[2] += s[2] * wgt; a[3] += s[3] * wgt; a[4] += wgt;
        }
      }
    }
  for (usize p = 0; p < n; p++) {
    if (!L->hole[p] || acc[p * 5 + 4] <= 0) continue;
    float k = 1.0f / acc[p * 5 + 4];
    for (int c = 0; c < 4; c++) L->img[p * 4 + c] = acc[p * 5 + c] * k;
  }
  xfree(conf);
  xfree(acc);
}

/* Coarsest level: grow the known pixels inward (onion peel) as a first guess. */
static void caf_onion(CafLevel *L) {
  int w = L->w, h = L->h;
  u8 *known = xalloc((usize)w * h);
  if (!known) return;
  for (int p = 0; p < w * h; p++) known[p] = !L->hole[p];
  for (int pass = 0, changed = 1; changed && pass < 4096; pass++) {
    changed = 0;
    u8 *next = xalloc((usize)w * h);
    if (!next) break;
    __builtin_memcpy(next, known, (usize)w * h);
    for (int y = 0; y < h; y++)
      for (int x = 0; x < w; x++) {
        int p = y * w + x;
        if (known[p]) continue;
        float s[4] = {0, 0, 0, 0};
        int k = 0;
        for (int dy = -1; dy <= 1; dy++)
          for (int dx = -1; dx <= 1; dx++) {
            int xx = x + dx, yy = y + dy;
            if (xx < 0 || yy < 0 || xx >= w || yy >= h || !known[yy * w + xx]) continue;
            for (int c = 0; c < 4; c++) s[c] += L->img[((usize)yy * w + xx) * 4 + c];
            k++;
          }
        if (!k) continue;
        for (int c = 0; c < 4; c++) L->img[(usize)p * 4 + c] = s[c] / k;
        next[p] = 1;
        changed = 1;
      }
    xfree(known);
    known = next;
  }
  xfree(known);
}

API(content_aware_fill) int content_aware_fill(int id, int merged) {
  Layer *D = get_layer(id);
  if (!D || !mask_live || !tiles_bounds(mask, 1)) return 0;
  int hx = bounds_out[0], hy = bounds_out[1], hw = bounds_out[2], hh = bounds_out[3];
  /* the crop: the hole plus a generous margin of surroundings */
  int m = (int)((hw > hh ? hw : hh) * 1.5f) + 48;
  int cx0 = imax(0, hx - m), cy0 = imax(0, hy - m), cx1 = imin(doc_w, hx + hw + m), cy1 = imin(doc_h, hy + hh + m);
  int W = cx1 - cx0, H = cy1 - cy0;
  if (W < 2 * CAF_R + 3 || H < 2 * CAF_R + 3) return 0;

  CafLevel lv[CAF_MAX_LEVELS];
  __builtin_memset(lv, 0, sizeof lv);
  int nl = 0, ok = 0;
  u8 *T = 0;
  if (!caf_alloc(&lv[0], W, H)) goto done;
  for (int y = 0; y < H; y++)
    for (int x = 0; x < W; x++) {
      int X = cx0 + x, Y = cy0 + y;
      const u8 *px = merged ? out + ((usize)Y * doc_w + X) * 4 : layer_px(D, X, Y);
      float a = px[3] * (1.0f / 255.0f), *o = lv[0].img + ((usize)y * W + x) * 4;
      o[0] = px[0] * (1.0f / 255.0f) * a; o[1] = px[1] * (1.0f / 255.0f) * a; o[2] = px[2] * (1.0f / 255.0f) * a; o[3] = a;
      const u8 *mt = mask[(Y / TILE) * tiles_x + X / TILE];
      lv[0].hole[y * W + x] = mt && mt[(Y % TILE) * TILE + (X % TILE)] > 0;
    }
  nl = 1;
  /* pyramid: halve until the hole is small (box filter over known pixels; any hole child -> hole) */
  while (nl < CAF_MAX_LEVELS) {
    CafLevel *P = &lv[nl - 1];
    int bigger = (hw >> (nl - 1)) > 16 || (hh >> (nl - 1)) > 16;
    if (!bigger || P->w / 2 < 6 * CAF_R || P->h / 2 < 6 * CAF_R) break;
    CafLevel *C = &lv[nl];
    if (!caf_alloc(C, P->w / 2, P->h / 2)) goto done;
    for (int y = 0; y < C->h; y++)
      for (int x = 0; x < C->w; x++) {
        float s[4] = {0, 0, 0, 0};
        int k = 0, hole = 0;
        for (int j = 0; j < 2; j++)
          for (int i = 0; i < 2; i++) {
            int p = (2 * y + j) * P->w + 2 * x + i;
            if (P->hole[p]) { hole = 1; continue; }
            for (int c = 0; c < 4; c++) s[c] += P->img[(usize)p * 4 + c];
            k++;
          }
        float *o = C->img + ((usize)y * C->w + x) * 4;
        for (int c = 0; c < 4; c++) o[c] = k ? s[c] / k : 0;
        C->hole[y * C->w + x] = (u8)hole;
      }
    nl++;
  }

  for (int l = nl - 1; l >= 0; l--) {
    CafLevel *L = &lv[l];
    int w = L->w, h = L->h;
    if (!caf_valid(L)) { if (l == nl - 1) goto done; continue; }
    T = caf_targets(L);
    if (!T) goto done;
    if (l == nl - 1) {
      caf_onion(L);
      for (int p = 0; p < w * h; p++) L->nnf[p] = L->valid[p] ? p : caf_random_valid(L);
    } else {
      /* matches from the level below, doubled */
      CafLevel *C = &lv[l + 1];
      for (int y = 0; y < h; y++)
        for (int x = 0; x < w; x++) {
          int p = y * w + x;
          if (!T[p]) continue;
          int cx = imin(x / 2, C->w - 1), cy = imin(y / 2, C->h - 1);
          int q = C->nnf[cy * C->w + cx];
          int qx = (q % C->w) * 2 + (x & 1), qy = (q / C->w) * 2 + (y & 1);
          int qq = (qx < w && qy < h) ? qy * w + qx : -1;
          L->nnf[p] = qq >= 0 && L->valid[qq] ? qq : caf_random_valid(L);
        }
      for (int p = 0; p < w * h; p++) L->dist[p] = 1e30f;
      caf_vote(L, T); /* first guess at this level from the carried-over matches */
    }
    int em = l == 0 ? 2 : (l == nl - 1 ? 6 : 4);
    for (int e = 0; e < em; e++) {
      caf_patchmatch(L, T, l == 0 ? 3 : 4);
      caf_vote(L, T);
    }
    xfree(T);
    T = 0;
  }

  /* write back, blended by the selection (soft edges stay soft) */
  for (int ty = cy0 / TILE; ty <= (cy1 - 1) / TILE; ty++)
    for (int tx = cx0 / TILE; tx <= (cx1 - 1) / TILE; tx++) {
      int t = ty * tiles_x + tx;
      const u8 *mt = mask[t];
      if (!mt) continue;
      u8 *tile = 0;
      int px0 = tx * TILE, py0 = ty * TILE;
      for (int y = imax(cy0, py0); y < imin(cy1, py0 + TILE); y++)
        for (int x = imax(cx0, px0); x < imin(cx1, px0 + TILE); x++) {
          int i = (y - py0) * TILE + (x - px0);
          float k = mt[i] * (1.0f / 255.0f);
          if (k <= 0) continue;
          if (!tile && !(tile = writable(id, t, 1))) goto done;
          const float *s = lv[0].img + ((usize)(y - cy0) * W + (x - cx0)) * 4;
          u8 *d = tile + i * 4;
          float da = d[3] * (1.0f / 255.0f);
          float r[4] = {d[0] * (1.0f / 255.0f) * da, d[1] * (1.0f / 255.0f) * da, d[2] * (1.0f / 255.0f) * da, da};
          for (int c = 0; c < 4; c++) r[c] += (s[c] - r[c]) * k;
          if (r[3] <= 0.002f) { d[0] = d[1] = d[2] = d[3] = 0; continue; }
          float ia = 1.0f / r[3];
          d[0] = to8(r[0] * ia); d[1] = to8(r[1] * ia); d[2] = to8(r[2] * ia); d[3] = to8(r[3]);
        }
      if (tile) dirty[t] = 1;
    }
  ok = 1;
done:
  if (T) xfree(T);
  for (int l = 0; l < CAF_MAX_LEVELS; l++) if (lv[l].img || lv[l].hole) caf_free(&lv[l]);
  return ok;
}

/*
 * Edit > Stroke: paint a band of `width` px along the selection's edge into layer id (normally an
 * empty scratch layer). pos: 0 inside, 1 center, 2 outside. Anti-aliased from signed distances.
 */
API(sel_stroke) int sel_stroke(int id, float width, int pos, int r, int g, int b) {
  Layer *L = get_layer(id);
  if (!L || !mask_live || width <= 0 || !tiles_bounds(mask, 1)) return 0;
  int pad = (int)width + 3;
  int x0 = imax(0, bounds_out[0] - pad), y0 = imax(0, bounds_out[1] - pad);
  int x1 = imin(doc_w, bounds_out[0] + bounds_out[2] + pad), y1 = imin(doc_h, bounds_out[1] + bounds_out[3] + pad);
  /* one extra pixel all round that always counts as outside, so edges at the canvas border get stroked too */
  int w = x1 - x0 + 2, h = y1 - y0 + 2;
  usize n = (usize)w * h;
  float *din = xalloc(n * sizeof(float)), *dout = xalloc(n * sizeof(float));
  if (!din || !dout) { xfree(din); xfree(dout); return 0; }
  for (int y = 0; y < h; y++)
    for (int x = 0; x < w; x++) {
      int X = x0 + x - 1, Y = y0 + y - 1, in = 0;
      if (X >= 0 && Y >= 0 && X < doc_w && Y < doc_h && x > 0 && y > 0 && x < w - 1 && y < h - 1) {
        const u8 *mt = mask[(Y / TILE) * tiles_x + X / TILE];
        in = mt && mt[(Y % TILE) * TILE + (X % TILE)] >= 128;
      }
      din[(usize)y * w + x] = in ? 1e20f : 0.0f;   /* distance to the nearest outside pixel */
      dout[(usize)y * w + x] = in ? 0.0f : 1e20f;  /* distance to the nearest inside pixel */
    }
  int ok = edt2d(din, w, h) && edt2d(dout, w, h);
  if (ok) {
    float a = pos == 0 ? 0.0f : (pos == 1 ? -width * 0.5f : -width), bnd = a + width;
    float cr = r / 255.0f, cg = g / 255.0f, cb = b / 255.0f;
    for (int y = 1; y < h - 1; y++)
      for (int x = 1; x < w - 1; x++) {
        int X = x0 + x - 1, Y = y0 + y - 1;
        if (X >= doc_w || Y >= doc_h) continue;
        usize i = (usize)y * w + x;
        float sd = din[i] > 0 ? din[i] - 0.5f : -(dout[i] - 0.5f); /* + inside, - outside */
        float cov = clampf(xmin(sd - a, bnd - sd) + 0.5f, 0.0f, 1.0f);
        if (cov <= 0.002f) continue;
        int t = (Y / TILE) * tiles_x + X / TILE;
        u8 *tile = writable(id, t, 1);
        if (!tile) { ok = 0; goto out; }
        paint_over(tile + ((Y % TILE) * TILE + (X % TILE)) * 4, cr, cg, cb, cov);
        dirty[t] = 1;
      }
  }
out:
  xfree(din);
  xfree(dout);
  return ok;
}
