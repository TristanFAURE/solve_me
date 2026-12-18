import { normalizeProject } from '../core/normalize/normalizeProject.js';
import { transformEventStaffingProject } from '../core/transform/eventStaffingProject.js';
import { validateProject } from '../core/validate/validateProject.js';
import { migrateEventStaffingProject } from '../pages/eventStaffing/migration.js';
import { validateEventStaffingProject } from '../pages/eventStaffing/validateEventStaffingProject.js';
import { FirstSolverAdapter } from '../solver/adapters/firstSolverAdapter.js';
import { validateSolveOptions } from '../solver/solveOptions.js';
import {
  annotateAdministratorRepairResult, buildAdministratorRepairCandidates,
  createAdministratorRepairModel, getAdministratorOmittableRequirements, getAdministratorRepairDates,
} from '../pages/eventStaffing/administratorRepair.js';

const repairableCodes = new Set([
  'event-staffing-forced-forbidden-conflict', 'event-staffing-forced-unavailable-conflict',
  'event-staffing-insufficient-slot-coverage', 'event-staffing-insufficient-group-coverage',
  'event-staffing-insufficient-simultaneous-coverage', 'event-staffing-insufficient-cooldown-coverage',
]);

export function hasOnlyRepairableValidationErrors(validation) {
  return (validation?.errors?.length ?? 0) > 0 && validation.errors.every((entry) => repairableCodes.has(entry.code));
}

export function prepareStaffingPlan(project, options = {}, { allowRepair = false, capabilities = null } = {}) {
  const invalid = (message) => ({ level: 'error', code: 'invalid-staffing-input', message, path: '' });
  if (!project || typeof project !== 'object' || Array.isArray(project)) {
    return { valid: false, errors: [invalid('A staffing project object is required.')], warnings: [], normalizedProject: null };
  }
  let domainProject;
  let domainValidation;
  try {
    domainProject = migrateEventStaffingProject(project);
    domainValidation = validateEventStaffingProject(domainProject);
  } catch {
    return { valid: false, errors: [invalid('The staffing project has an invalid structure.')], warnings: [], normalizedProject: null };
  }
  const canPrepareRepair = allowRepair && hasOnlyRepairableValidationErrors(domainValidation);
  if (!domainValidation.valid && !canPrepareRepair) {
    return { valid: false, domainValidation, errors: domainValidation.errors, warnings: domainValidation.warnings, normalizedProject: null };
  }
  const adapter = new FirstSolverAdapter();
  const solveOptions = { ...options, equityEligibleItemIds: domainProject.people.map((person) => person.id) };
  const optionValidation = validateSolveOptions(solveOptions, adapter.getCapabilities());
  if (!optionValidation.valid) return {
    valid: false, domainValidation,
    errors: optionValidation.errors.map(invalid), warnings: domainValidation.warnings, normalizedProject: null,
  };
  let transformedProject;
  let normalizedProject;
  let genericValidation;
  let solverValidation;
  try {
    transformedProject = transformEventStaffingProject(domainProject);
    normalizedProject = normalizeProject(transformedProject);
    genericValidation = validateProject(normalizedProject, capabilities ?? adapter.getCapabilities());
    solverValidation = adapter.validateModel(normalizedProject, optionValidation.options);
  } catch {
    return {
      valid: false, domainValidation, errors: [invalid('The staffing project could not be transformed.')],
      warnings: domainValidation.warnings, normalizedProject: null,
    };
  }
  return {
    valid: domainValidation.valid && genericValidation.valid && solverValidation.valid,
    domainProject, domainValidation, transformedProject, normalizedProject,
    genericValidation, options: optionValidation.options,
    errors: [...domainValidation.errors, ...genericValidation.errors,
      ...solverValidation.errors.map(invalid)],
    warnings: [...domainValidation.warnings, ...genericValidation.warnings, ...solverValidation.warnings],
  };
}

function workloadDifference(solution, people) {
  const counts = new Map(people.map((person) => [person.id, 0]));
  (solution?.assignments ?? []).forEach((assignment) => {
    const id = assignment.itemRef?.id;
    if (counts.has(id)) counts.set(id, counts.get(id) + 1);
  });
  const values = [...counts.values()];
  let difference = 0;
  for (let left = 0; left < values.length; left += 1) {
    for (let right = left + 1; right < values.length; right += 1) difference += Math.abs(values[left] - values[right]);
  }
  return difference;
}

export function rankStaffingSolutionsByEquity(project, result) {
  if (!Array.isArray(result?.solutions) || result.solutions.length < 2) return result;
  return {
    ...result, canonicalRankingComplete: false, solutionSelection: 'equity-first',
    solutions: [...result.solutions].sort((left, right) => (
      workloadDifference(left, project.people) - workloadDifference(right, project.people)
      || (right.score ?? Number.NEGATIVE_INFINITY) - (left.score ?? Number.NEGATIVE_INFINITY)
      || String(left.fingerprint ?? '').localeCompare(String(right.fingerprint ?? ''))
    )),
  };
}

export function getStaffingRepairOptions(project, context = {}) {
  const prepared = prepareStaffingPlan(project, context.options ?? {}, { allowRepair: true });
  if (!prepared.normalizedProject || (!hasOnlyRepairableValidationErrors(prepared.domainValidation) && context.previousResult?.status !== 'unsat')) {
    return { valid: false, errors: prepared.errors.length ? prepared.errors : [
      { level: 'error', code: 'repair-not-available', message: 'Repair requires a proven unsatisfiable result or repairable staffing conflicts.', path: '' },
    ], dates: [], candidates: [], omittableRequirements: [] };
  }
  const blockingIds = new Set(prepared.domainValidation.errors.map((entry) => entry.eventId).filter(Boolean));
  const dates = getAdministratorRepairDates(prepared.domainProject).filter(({ dateKey }) => (
    blockingIds.size === 0 || prepared.domainProject.events.some((event) => blockingIds.has(event.id) && (event.dateKey ?? event.date) === dateKey)
  ));
  return {
    valid: true, errors: [], dates,
    candidates: dates.flatMap(({ dateKey }) => buildAdministratorRepairCandidates(
      prepared.domainProject, prepared.normalizedProject, dateKey, prepared.domainValidation.errors,
    )),
    omittableRequirements: dates.flatMap(({ dateKey }) => getAdministratorOmittableRequirements(
      prepared.domainProject, dateKey, prepared.domainValidation.errors,
    )),
  };
}

export function prepareStaffingRepair(project, selection, options = {}) {
  const prepared = prepareStaffingPlan(project, options, { allowRepair: true });
  const available = getStaffingRepairOptions(project, { options, previousResult: selection?.previousResult });
  if (!available.valid || !prepared.genericValidation?.valid) return { ...prepared, valid: false, errors: available.valid ? prepared.errors : available.errors };
  const selectedIds = selection?.selectedCandidateIds ?? [];
  const omittedIds = selection?.omittedDestinationIds ?? [];
  const validCandidates = new Set(available.candidates.map((candidate) => candidate.id));
  const validOmissions = new Set(available.omittableRequirements.map((entry) => entry.destinationId));
  if (!Array.isArray(selectedIds) || !Array.isArray(omittedIds)
    || selectedIds.some((id) => !validCandidates.has(id)) || omittedIds.some((id) => !validOmissions.has(id))
    || selectedIds.length + omittedIds.length === 0) {
    return { ...prepared, valid: false, errors: [{ level: 'error', code: 'invalid-repair-selection', message: 'Select current repair options before solving.', path: 'selection' }] };
  }
  const omittedRequirements = available.omittableRequirements.filter(({ destinationId }) => omittedIds.includes(destinationId));
  const repairModel = createAdministratorRepairModel(prepared.normalizedProject, available.candidates, selectedIds, undefined, omittedIds);
  const repairValidation = new FirstSolverAdapter().validateModel(repairModel, prepared.options);
  if (!repairValidation.valid) return {
    ...prepared, valid: false,
    errors: repairValidation.errors.map((message) => ({ level: 'error', code: 'invalid-repair-model', message, path: 'selection' })),
  };
  const dateKeys = [...new Set([
    ...available.candidates.filter(({ id }) => selectedIds.includes(id)).map(({ dateKey }) => dateKey),
    ...omittedRequirements.map(({ dateKey }) => dateKey),
  ])];
  return { ...prepared, valid: true, normalizedProject: repairModel, candidates: available.candidates, selectedIds, omittedRequirements, dateKeys };
}

export function finishStaffingResult(prepared, result) {
  const annotated = prepared.candidates
    ? annotateAdministratorRepairResult(result, prepared.candidates, prepared.selectedIds, prepared.dateKeys, prepared.omittedRequirements)
    : result;
  return rankStaffingSolutionsByEquity(prepared.domainProject, annotated);
}
