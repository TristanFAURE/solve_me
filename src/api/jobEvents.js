let nextJobId = 1;

export function observeJob(start, onEvent, timeLimitMs = null) {
  const requestId = nextJobId++;
  let finished = false;
  let lastIncumbent = null;
  const emit = (event) => {
    if (finished) return;
    try { onEvent?.({ requestId, ...event }); } catch { /* Observers cannot change solver behavior. */ }
  };
  emit({ type: 'start', phase: 'preparing', elapsedMs: 0, timeLimitMs });
  const progress = (snapshot) => {
    emit({ type: 'progress', ...snapshot, timeLimitMs });
    if (snapshot.bestSolution && snapshot.bestSolution.fingerprint !== lastIncumbent) {
      lastIncumbent = snapshot.bestSolution.fingerprint;
      emit({ type: 'incumbent', solution: snapshot.bestSolution, elapsedMs: snapshot.elapsedMs, timeLimitMs });
    }
  };
  let handle;
  try {
    handle = start(progress);
  } catch (error) {
    const result = { status: 'error', solutions: [], warnings: [error instanceof Error ? error.message : 'Solve could not start.'] };
    handle = { promise: Promise.resolve(result), cancel: () => false };
  }
  const promise = Promise.resolve(handle.promise).catch((error) => ({
    status: 'error', solutions: [], warnings: [error instanceof Error ? error.message : 'Solve failed.'],
  })).then((result) => {
    emit({ type: 'result', result });
    finished = true;
    return result;
  });
  return { requestId, promise, cancel: () => handle.cancel?.() ?? false };
}
