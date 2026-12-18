import { runSolveService, shouldUseHighs, withBrowserSolveDefaults } from './solveService.js';
import { SolveWorkerClient } from './solveWorkerClient.js';

export function createSolveExecutionState() {
  return { status: 'idle', progress: null, handle: null, elapsedMs: 0, timeLimitMs: null };
}

export function isBrowserRuntime() {
  return typeof window !== 'undefined' && typeof document !== 'undefined';
}

export function startSolveExecution({ execution, model, options = {}, startJob, onResult, onChange, onProgressChange }) {
  execution.handle?.cancel();
  execution.progress = null;
  execution.elapsedMs = 0;

  if (!isBrowserRuntime() && !startJob) {
    execution.status = 'solving';
    const result = runSolveService(model, options);
    execution.status = 'complete';
    onResult(result);
    onChange?.();
    return result;
  }

  const browserOptions = withBrowserSolveDefaults(options);
  execution.status = 'solving';
  execution.timeLimitMs = browserOptions.timeLimitMs;
  execution.progress = {
    phase: startJob ? 'validating' : (shouldUseHighs(model, browserOptions) ? 'loading-wasm' : 'searching'),
    elapsedMs: 0,
    exploredNodes: 0,
    prunedNodes: 0,
    solutionCount: 0,
    bestSolution: null,
  };
  const startedAt = Date.now();
  onChange?.();
  const onProgress = (progress) => {
    execution.progress = progress;
    execution.elapsedMs = Math.max(execution.elapsedMs, progress.elapsedMs ?? 0);
    if (onProgressChange) onProgressChange();
    else onChange?.();
  };
  const handle = startJob
    ? startJob(browserOptions, { onEvent(event) { if (event.type === 'progress') onProgress(event); } })
    : new SolveWorkerClient().solve(model, browserOptions, { onProgress });
  execution.handle = handle;
  handle.promise.then((result) => {
    if (execution.handle?.requestId !== handle.requestId) return;
    execution.elapsedMs = Date.now() - startedAt;
    execution.handle = null;
    execution.status = result.status === 'cancelled' ? 'cancelled' : 'complete';
    onResult(result, browserOptions);
    onChange?.();
  });
  return handle;
}

export function cancelSolveExecution(execution) {
  if (!execution) return false;
  return execution.handle?.cancel() ?? false;
}

export function discardSolveExecution(execution) {
  if (!execution?.handle) return false;
  const cancelled = execution.handle.cancel();
  execution.handle = null;
  execution.status = 'idle';
  execution.progress = null;
  return cancelled;
}
