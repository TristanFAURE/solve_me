import { isProject } from '../core/model/project.js';
import { validateProject } from '../core/validate/validateProject.js';
import { normalizeProject } from '../core/normalize/normalizeProject.js';
import { FirstSolverAdapter } from '../solver/adapters/firstSolverAdapter.js';
import { validateSolveOptions } from '../solver/solveOptions.js';
import { SolveWorkerClient } from '../solver/solveWorkerClient.js';
import { runSolveService, withBrowserSolveDefaults } from '../solver/solveService.js';
import { observeJob } from './jobEvents.js';

const issue = (code, message) => ({ level: 'error', code, message, path: '' });

export function prepareGenericProject(project, options = {}) {
  if (!isProject(project)) return { valid: false, errors: [issue('invalid-project-shape', 'A complete generic project is required.')], warnings: [], normalizedProject: null };
  const adapter = new FirstSolverAdapter();
  const optionValidation = validateSolveOptions(options, adapter.getCapabilities());
  let validation;
  try {
    validation = validateProject(project, adapter.getCapabilities());
  } catch {
    return { valid: false, errors: [issue('invalid-project-shape', 'The generic project has an invalid structure.')], warnings: [], normalizedProject: null };
  }
  const errors = [...validation.errors, ...optionValidation.errors.map((message) => issue('invalid-solve-options', message))];
  if (errors.length) return { valid: false, errors, warnings: validation.warnings, normalizedProject: null };
  let normalizedProject;
  let solverValidation;
  try {
    normalizedProject = normalizeProject(project);
    solverValidation = adapter.validateModel(normalizedProject, optionValidation.options);
  } catch {
    return { valid: false, errors: [issue('invalid-project-shape', 'The generic project cannot be normalized.')], warnings: validation.warnings, normalizedProject: null };
  }
  return {
    valid: solverValidation.valid,
    errors: solverValidation.errors.map((message) => issue('unsupported-solver-model', message)),
    warnings: [...validation.warnings, ...solverValidation.warnings],
    normalizedProject: solverValidation.valid ? normalizedProject : null,
  };
}

export function solveGenericProject(project, options = {}, { onEvent } = {}) {
  const effectiveOptions = typeof window !== 'undefined' && typeof Worker !== 'undefined'
    ? withBrowserSolveDefaults(options) : options;
  return observeJob((progress) => {
    const prepared = prepareGenericProject(project, effectiveOptions);
    if (!prepared.valid) return {
      promise: Promise.resolve({ status: 'validation-error', solutions: [], validation: prepared, warnings: prepared.warnings }),
      cancel: () => false,
    };
    if (typeof Worker === 'undefined' && effectiveOptions.engine === 'highs') return {
      promise: Promise.resolve({ status: 'validation-error', solutions: [], warnings: ['HiGHS requires a browser Worker in this API.'] }),
      cancel: () => false,
    };
    progress({ phase: 'searching', elapsedMs: 0 });
    if (typeof Worker !== 'undefined') return new SolveWorkerClient().solve(prepared.normalizedProject, effectiveOptions, { onProgress: progress });
    return { promise: Promise.resolve(runSolveService(prepared.normalizedProject, effectiveOptions, { onProgress: progress })), cancel: () => false };
  }, onEvent, effectiveOptions.timeLimitMs ?? null);
}
