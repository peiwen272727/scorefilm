/** Transfer a 22,050 Hz mono signal to a single short-lived analysis worker. */
export function analyze(pcm, duration, { title, parts = 'auto', bpm, beats = 4, tonic, progress, signal } = {}) {
  return new Promise((resolve, reject) => {
    const cancelled = () => new DOMException('已取消分析', 'AbortError');
    if (signal?.aborted) return reject(cancelled());
    const worker = new Worker(new URL('./analysis-worker.js', import.meta.url), { type: 'module' });
    function close() {
      worker.terminate();
      signal?.removeEventListener('abort', abort);
    }
    function abort() {
      close();
      reject(cancelled());
    }
    signal?.addEventListener('abort', abort, { once: true });
    worker.onerror = worker.onmessageerror = () => {
      close();
      reject(new Error('音高分析模块未能正常运行。请刷新页面并重试。'));
    };
    worker.onmessage = ({ data }) => {
      if (data.progress != null) {
        progress?.(data.progress);
        return;
      }
      close();
      if (data.error) reject(new Error(data.error));
      else resolve(data.score);
    };
    try {
      worker.postMessage({ pcm, duration, options: { title, parts, bpm, beats, tonic } }, [pcm.buffer]);
    } catch (err) {
      close();
      reject(err);
    }
  });
}
