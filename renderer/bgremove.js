// Remove Background / AI Select Subject: a small salient-object model (U²-Net "u2netp", 320 × 320)
// run on the CPU with ONNX Runtime Web, entirely on this computer.
//
// subjectMask(rgba, w, h) -> Promise<Uint8ClampedArray>  (w*h alpha, 0 = background, 255 = subject)
//
// The model sees a 320 × 320 copy; its answer is scaled back up smoothly. The caller sharpens the
// edges against the full-size image (Refine Edge) and turns it into a layer mask or a selection.

const SIZE = 320;
const MEAN = [0.485, 0.456, 0.406];
const STD = [0.229, 0.224, 0.225];

let loading = null;

function load() {
  loading ??= (async () => {
    const ort = await import('./vendor/ort/ort.wasm.min.mjs');
    ort.env.wasm.wasmPaths = new URL('./vendor/ort/', import.meta.url).href;
    const cores = navigator.hardwareConcurrency || 1;
    ort.env.wasm.numThreads = globalThis.crossOriginIsolated ? Math.max(1, Math.min(4, cores - 1)) : 1;
    ort.env.wasm.proxy = false;
    const model = await fetch(new URL('./models/u2netp.onnx', import.meta.url)).then((r) => {
      if (!r.ok) throw new Error('the background model is missing');
      return r.arrayBuffer();
    });
    const session = await ort.InferenceSession.create(model, { executionProviders: ['wasm'], graphOptimizationLevel: 'all' });
    return { ort, session };
  })();
  loading.catch(() => { loading = null; }); // let a later try load again
  return loading;
}

// Start loading in the background (the first run otherwise waits ~1 s for it).
export const preloadSubjectModel = () => load().catch(() => {});

// The model input: the image on white (so transparent areas count as background), squeezed to
// 320 × 320, scaled to 0..1 by its brightest value and normalized like ImageNet.
export function modelInput(rgba, w, h) {
  const src = new OffscreenCanvas(w, h);
  const sctx = src.getContext('2d');
  sctx.putImageData(new ImageData(new Uint8ClampedArray(rgba), w, h), 0, 0);
  const c = new OffscreenCanvas(SIZE, SIZE);
  const ctx = c.getContext('2d', { willReadFrequently: true });
  ctx.fillStyle = '#fff';
  ctx.fillRect(0, 0, SIZE, SIZE);
  ctx.imageSmoothingQuality = 'high';
  ctx.drawImage(src, 0, 0, SIZE, SIZE);
  const d = ctx.getImageData(0, 0, SIZE, SIZE).data;
  let max = 1;
  for (let i = 0; i < d.length; i += 4) max = Math.max(max, d[i], d[i + 1], d[i + 2]);
  const n = SIZE * SIZE, out = new Float32Array(3 * n);
  for (let i = 0; i < n; i++) for (let k = 0; k < 3; k++) out[k * n + i] = (d[i * 4 + k] / max - MEAN[k]) / STD[k];
  return out;
}

// The model's map (any range) -> 0..255, stretched to its own min..max like the reference code,
// then scaled up to w × h.
export function maskFromPrediction(pred, w, h) {
  let mn = Infinity, mx = -Infinity;
  for (const v of pred) { if (v < mn) mn = v; if (v > mx) mx = v; }
  const span = mx - mn || 1;
  const small = new ImageData(SIZE, SIZE);
  for (let i = 0; i < SIZE * SIZE; i++) {
    const v = Math.round(((pred[i] - mn) / span) * 255);
    small.data[i * 4] = small.data[i * 4 + 1] = small.data[i * 4 + 2] = 255;
    small.data[i * 4 + 3] = v;
  }
  const s = new OffscreenCanvas(SIZE, SIZE);
  s.getContext('2d').putImageData(small, 0, 0);
  const big = new OffscreenCanvas(w, h);
  const bctx = big.getContext('2d', { willReadFrequently: true });
  bctx.imageSmoothingQuality = 'high';
  bctx.drawImage(s, 0, 0, w, h);
  const d = bctx.getImageData(0, 0, w, h).data;
  const out = new Uint8ClampedArray(w * h);
  for (let i = 0; i < out.length; i++) out[i] = d[i * 4 + 3];
  return out;
}

export async function subjectMask(rgba, w, h) {
  const { ort, session } = await load();
  const input = new ort.Tensor('float32', modelInput(rgba, w, h), [1, 3, SIZE, SIZE]);
  const out = await session.run({ [session.inputNames[0]]: input });
  const mask = maskFromPrediction(out[session.outputNames[0]].data, w, h);
  // whatever was already transparent stays background
  for (let i = 0; i < mask.length; i++) if (rgba[i * 4 + 3] < 255) mask[i] = (mask[i] * rgba[i * 4 + 3] + 127) / 255;
  return mask;
}
