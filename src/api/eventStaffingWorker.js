import { isSolveRequest, SOLVE_MESSAGE_TYPES } from '../solver/solveProtocol.js';
import { createInterruptedResult, runSolveService, shouldUseHighs } from '../solver/solveService.js';
import { prepareStaffingPlan, prepareStaffingRepair, finishStaffingResult } from './eventStaffingCore.js';

export async function solveStaffingWorkerRequest(request, onProgress = () => {}) {
  const startedAt = performance.now();
  onProgress({ phase: 'validating', elapsedMs: 0 });
  const { project, selection } = request.model;
  const prepared = selection
    ? prepareStaffingRepair(project, selection, request.options)
    : prepareStaffingPlan(project, request.options);
  if (!prepared.valid) return {
    status: 'validation-error', solutions: [],
    validation: { valid: false, errors: prepared.errors, warnings: prepared.warnings,
      domainValidation: prepared.domainValidation, genericValidation: prepared.genericValidation },
    warnings: prepared.warnings,
  };
  onProgress({ phase: 'normalized', elapsedMs: Math.round(performance.now() - startedAt) });
  const preparationMs = Math.ceil(performance.now() - startedAt);
  const options = { ...prepared.options };
  if (options.timeLimitMs != null) {
    options.timeLimitMs -= preparationMs;
    if (options.timeLimitMs <= 0) return createInterruptedResult('timeout', null, 'Staffing preparation consumed the solve time limit.');
  }
  const hooks = { onProgress(snapshot) {
    onProgress({ ...snapshot, elapsedMs: preparationMs + (snapshot.elapsedMs ?? 0) });
  } };
  const result = shouldUseHighs(prepared.normalizedProject, options)
    ? await import('../solver/highsWorkerRequest.js').then(({ solveHighsWorkerRequest }) => (
      solveHighsWorkerRequest({ model: prepared.normalizedProject, options }, { hooks })
    ))
    : runSolveService(prepared.normalizedProject, options, hooks);
  return { ...finishStaffingResult(prepared, result),
    validation: { valid: true, errors: [], warnings: prepared.warnings,
      domainValidation: prepared.domainValidation, genericValidation: prepared.genericValidation } };
}

if (typeof self !== 'undefined') self.onmessage = async (event) => {
  const request = event.data;
  if (!isSolveRequest(request)) return;
  const post = (type, payload) => self.postMessage({ type, requestId: request.requestId, ...payload });
  try {
    const result = await solveStaffingWorkerRequest(request, (progress) => post(SOLVE_MESSAGE_TYPES.PROGRESS, { progress }));
    post(SOLVE_MESSAGE_TYPES.RESULT, { result });
  } catch (error) {
    post(SOLVE_MESSAGE_TYPES.ERROR, { error: error instanceof Error ? error.message : 'Staffing solve failed.' });
  }
};
