export function createSizeSlider({ input, output, signal, preview, commit, render, onError }) {
  const id = globalThis.crypto?.randomUUID?.() ?? `slider-${Math.random().toString(36).slice(2)}`;
  const requests = [];
  let sequence = 0;
  let generation = 0;
  let draft;
  let state;
  let timer;
  let expiry;
  let active = false;
  let activeRequest;
  let disposed = false;
  let pendingPreview;
  let requestTimeout;
  let cancelRequest;
  const display = (size) => {
    input.value = String(size);
    output.textContent = `${size}px`;
    render?.(size);
  };
  const accept = (next, quiet = false) => {
    if (
      (disposed && !quiet) ||
      !next ||
      !Number.isSafeInteger(next.revision) ||
      !Number.isInteger(next.size) ||
      (state && next.revision < state.revision)
    )
      return;
    state = next;
    if (!quiet && draft === undefined) display(next.size);
  };
  const metadata = () => ({
    id,
    sequence: ++sequence,
    committedRevision: state?.committedRevision ?? 0,
  });
  const drain = async () => {
    if (active) return;
    const request = requests.shift();
    if (!request) return;
    active = true;
    activeRequest = request;
    try {
      const next = await Promise.race([
        request.run(metadata()),
        new Promise((resolve, reject) => {
          cancelRequest = resolve;
          if (!disposed)
            requestTimeout = setTimeout(() => reject(new Error("Size update timed out")), 5000);
        }),
      ]);
      accept(next, disposed);
      if (!disposed && request.final && request.generation === generation) {
        draft = undefined;
        clearTimeout(expiry);
        if (state) display(state.size);
      }
    } catch (error) {
      if (!disposed) {
        onError?.(error);
        if (request.final && request.generation === generation) {
          if (request.cancel) {
            draft = undefined;
            if (state) display(state.committedSize);
          } else cancel();
        }
      }
    } finally {
      clearTimeout(requestTimeout);
      cancelRequest = undefined;
      active = false;
      activeRequest = undefined;
      void drain();
    }
  };
  const flush = () => {
    timer = undefined;
    if (pendingPreview === undefined || disposed) return;
    const size = pendingPreview;
    pendingPreview = undefined;
    const previous = requests.findIndex((request) => request.preview);
    if (previous !== -1) requests.splice(previous, 1);
    requests.push({ preview: true, run: (details) => preview({ ...details, size }) });
    void drain();
  };
  const cancel = () => {
    if (disposed || draft === undefined) return;
    const currentGeneration = ++generation;
    draft = state?.committedSize;
    pendingPreview = undefined;
    clearTimeout(timer);
    timer = undefined;
    clearTimeout(expiry);
    requests.splice(0, requests.length, ...requests.filter((request) => !request.preview));
    requests.push({
      final: true,
      cancel: true,
      generation: currentGeneration,
      run: (details) => preview({ ...details, size: null }),
    });
    if (state) display(state.committedSize);
    void drain();
  };
  input.addEventListener(
    "input",
    () => {
      draft = Number(input.value);
      generation++;
      display(draft);
      pendingPreview = draft;
      clearTimeout(expiry);
      expiry = setTimeout(cancel, 15000);
      if (!timer) timer = setTimeout(flush, 40);
    },
    { signal },
  );
  input.addEventListener(
    "change",
    () => {
      draft = Number(input.value);
      display(draft);
      const size = draft;
      const currentGeneration = ++generation;
      clearTimeout(timer);
      timer = undefined;
      clearTimeout(expiry);
      pendingPreview = undefined;
      requests.splice(0, requests.length, ...requests.filter((request) => !request.preview));
      requests.push({
        final: true,
        generation: currentGeneration,
        run: (details) => commit(size, details),
      });
      void drain();
    },
    { signal },
  );
  input.addEventListener("pointercancel", cancel, { signal });
  input.addEventListener(
    "keydown",
    (event) => {
      if (event.key === "Escape") cancel();
    },
    { signal },
  );
  const dispose = () => {
    if (disposed) return;
    disposed = true;
    clearTimeout(timer);
    clearTimeout(expiry);
    clearTimeout(requestTimeout);
    if (!activeRequest?.final) cancelRequest?.();
    requests.splice(0, requests.length, ...requests.filter((request) => request.final));
    if (draft !== undefined)
      requests.push({
        final: true,
        cancel: true,
        run: (details) => preview({ ...details, size: null }),
      });
    void drain();
  };
  signal.addEventListener("abort", dispose, { once: true });
  return { accept, dispose };
}
