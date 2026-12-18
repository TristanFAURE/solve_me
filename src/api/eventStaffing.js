import { SolveWorkerClient } from '../solver/solveWorkerClient.js';
import { runSolveService, withBrowserSolveDefaults } from '../solver/solveService.js';
import { observeJob } from './jobEvents.js';
import {
  finishStaffingResult, getStaffingRepairOptions, prepareStaffingPlan, prepareStaffingRepair,
} from './eventStaffingCore.js';

export { getStaffingRepairOptions, prepareStaffingPlan } from './eventStaffingCore.js';

function startStaffingJob(project, selection, options, onEvent) {
  const browser = typeof Worker !== 'undefined';
  const effectiveOptions = browser ? withBrowserSolveDefaults(options) : options;
  return observeJob((progress) => {
    if (browser) {
      const client = new SolveWorkerClient({
        workerFactory: () => new Worker(new URL('./eventStaffingWorker.js', import.meta.url), { type: 'module' }),
      });
      return client.solve({ project, selection }, effectiveOptions, { onProgress: progress });
    }
    const prepared = selection
      ? prepareStaffingRepair(project, selection, effectiveOptions)
      : prepareStaffingPlan(project, effectiveOptions);
    if (!prepared.valid) return {
      promise: Promise.resolve({ status: 'validation-error', solutions: [], validation: prepared, warnings: prepared.warnings }),
      cancel: () => false,
    };
    if (effectiveOptions.engine === 'highs') return {
      promise: Promise.resolve({ status: 'validation-error', solutions: [], warnings: ['HiGHS requires a browser Worker in this API.'] }),
      cancel: () => false,
    };
    progress({ phase: 'searching', elapsedMs: 0 });
    const result = runSolveService(prepared.normalizedProject, prepared.options, { onProgress: progress });
    return { promise: Promise.resolve(finishStaffingResult(prepared, result)), cancel: () => false };
  }, onEvent, effectiveOptions.timeLimitMs ?? null);
}

export function solveStaffingPlan(project, options = {}, { onEvent } = {}) {
  return startStaffingJob(project, null, options, onEvent);
}

export function solveStaffingRepair(project, selection, options = {}, { onEvent } = {}) {
  return startStaffingJob(project, selection, options, onEvent);
}
