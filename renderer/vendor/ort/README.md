# ONNX Runtime Web 1.31.1 (wasm build)

Runs the background-removal model (renderer/models/u2netp.onnx) on the CPU, on several threads.
Copied unchanged from the `onnxruntime-web@1.31.1` npm package (`dist/`), MIT licensed (see LICENSE).
To update: `npm i onnxruntime-web@<version>` somewhere, then copy `ort.wasm.min.mjs`,
`ort-wasm-simd-threaded.mjs` and `ort-wasm-simd-threaded.wasm` from its `dist/` folder.
