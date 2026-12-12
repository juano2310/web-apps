/* Runs the tracing pipeline off the main thread so the page stays responsive. */
importScripts("potrace.bundle.js", "pipe.js");
self.onmessage = function (e) {
  var m = e.data;
  try {
    var t0 = Date.now();
    var result = Vectorize.run(
      { width: m.width, height: m.height, data: new Uint8ClampedArray(m.buffer) },
      m.opts, PotraceLib,
      function (text) { self.postMessage({ id: m.id, progress: text }); }
    );
    result.ms = Date.now() - t0;
    self.postMessage({ id: m.id, result: result });
  } catch (err) {
    self.postMessage({ id: m.id, error: String(err && err.message ? err.message : err) });
  }
};
