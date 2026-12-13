// A Strata engine thread. It instantiates the shared-memory build of the engine on the
// same memory as the main thread and runs slices of composites and blurs on request.
// Runs as a browser module worker or a Node worker_thread.

const port = typeof self !== 'undefined' && typeof self.postMessage === 'function'
  ? { on: (fn) => { self.onmessage = (e) => fn(e.data); }, post: (m) => self.postMessage(m) }
  : await (async () => {
    const { parentPort } = await import('node:worker_threads');
    return { on: (fn) => parentPort.on('message', fn), post: (m) => parentPort.postMessage(m) };
  })();

let x = null;
let ctx = 0;

// Handle messages strictly in order (init is async).
let chain = Promise.resolve();
port.on((m) => { chain = chain.then(() => handle(m)); });

async function handle(m) {
  try {
    switch (m.op) {
      case 'init': {
        const instance = await WebAssembly.instantiate(m.module, { env: { memory: m.memory } });
        x = instance.exports;
        break;
      }
      case 'setup': // after a new document reset the heap: fresh stack and compositor context
        x.thread_set_stack(m.stackTop);
        ctx = m.ctx;
        break;
      case 'composite':
        x.composite_work(m.list, m.n, m.counter, m.done, ctx);
        break;
      case 'blur':
        x.blur_work(m.pass, m.vertical ? 1 : 0, m.counter, m.tmp);
        break;
      case 'filter':
        x.filter_work(m.phase, m.counter, m.tmp);
        break;
    }
    port.post({ seq: m.seq });
  } catch (err) {
    port.post({ seq: m.seq, error: String(err?.stack || err) });
  }
}
