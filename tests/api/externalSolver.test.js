import { afterEach, describe, expect, it } from 'vitest';
import { scenario } from '../helpers/projectBuilder.js';
import { prepareGenericProject, solveGenericProject } from '../../src/api/generic.js';
import { prepareStaffingPlan, solveStaffingPlan, getStaffingRepairOptions, solveStaffingRepair } from '../../src/api/eventStaffing.js';
import { solveStaffingWorkerRequest } from '../../src/api/eventStaffingWorker.js';

const staffing = () => ({
  title: 'External API test',
  events: [{ id: 'S1', label: 'Morning', date: '2026-10-14', dateKey: '2026-10-14', slotLabel: 'Morning', orderIndex: 0 }],
  groupTypes: [{ id: 'C1', label: 'Welcome' }],
  requirements: [{ eventId: 'S1', groupTypeId: 'C1', min: 1, max: 1 }],
  people: [{ id: 'P1', name: 'Alex' }],
  preferences: [], forcedAssignments: [], forbiddenAssignments: [], cooldownRules: [], globalLimits: {},
});

const jsOptions = { engine: 'js', mode: 'first', maxSolutions: 1, scoreWeights: { equity: 0 } };

afterEach(() => { delete globalThis.Worker; });

describe('external solver facade', () => {
  it('validates generic projects before solving and returns observable results', async () => {
    const project = scenario().items('A').containers({ T1: 1 }).build();
    expect(prepareGenericProject(project).valid).toBe(true);
    const events = [];
    const job = solveGenericProject(project, jsOptions, { onEvent: (event) => events.push(event) });
    expect(job.requestId).toBeGreaterThan(0);
    expect((await job.promise).solutions[0].assignments).toHaveLength(1);
    expect(events.map(({ type }) => type)).toEqual(['start', 'progress', 'progress', 'incumbent', 'result']);
    expect(new Set(events.map(({ requestId }) => requestId)).size).toBe(1);
    expect((await solveGenericProject({}, jsOptions).promise).status).toBe('validation-error');
  });

  it('prepares staffing models and retries without modifying the authored plan', async () => {
    const plan = staffing();
    expect(prepareStaffingPlan(plan, jsOptions).valid).toBe(true);
    const initial = await solveStaffingPlan(plan, jsOptions).promise;
    expect(initial.solutions[0].assignments).toHaveLength(1);
    const impossible = { ...plan, people: plan.people.map((person) => ({ ...person, allowedGroupTypeIds: [] })),
      preferences: [{ personId: 'P1', dayPreferences: { '2026-10-14': 'unavailable' } }] };
    expect(prepareStaffingPlan(impossible, jsOptions).valid).toBe(false);
    expect((await solveStaffingPlan(impossible, jsOptions).promise).status).toBe('validation-error');
    expect((await solveStaffingPlan(plan, jsOptions).promise).solutions[0].assignments).toHaveLength(1);
    expect(plan.preferences).toEqual([]);
    expect((await solveStaffingPlan(plan, { ...jsOptions, engine: 'highs' }).promise).status).toBe('validation-error');
  });

  it('rejects stale repair selections and returns explicit, nonpersistent exceptions', async () => {
    const plan = staffing();
    plan.preferences = [{ personId: 'P1', dayPreferences: { '2026-10-14': 'unavailable' } }];
    const choices = getStaffingRepairOptions(plan);
    expect(choices.valid).toBe(true);
    expect(choices.candidates.length).toBeGreaterThan(0);
    const stale = await solveStaffingRepair(plan, { selectedCandidateIds: ['unknown'] }, jsOptions).promise;
    expect(stale.status).toBe('validation-error');
    const outcome = await solveStaffingRepair(plan, {
      selectedCandidateIds: choices.candidates.map(({ id }) => id),
    }, jsOptions).promise;
    expect(outcome.solutions[0].assignments).toHaveLength(1);
    expect(outcome.repairedModel).toBe(true);
    expect(outcome.solutions[0].administratorExceptionsUsed).toBeDefined();
    expect(plan.preferences[0].dayPreferences['2026-10-14']).toBe('unavailable');
  });

  it('emits preparation and search phases from the staffing worker', async () => {
    const phases = [];
    const result = await solveStaffingWorkerRequest({ model: { project: staffing() }, options: jsOptions }, (progress) => phases.push(progress.phase));
    expect(result.solutions[0].assignments).toHaveLength(1);
    expect(result.validation.domainValidation.valid).toBe(true);
    expect(phases).toContain('validating');
    expect(phases).toContain('normalized');
    const invalid = staffing();
    invalid.people = [];
    const blocked = await solveStaffingWorkerRequest({ model: { project: invalid }, options: jsOptions });
    expect(blocked.status).toBe('validation-error');
    expect(blocked.validation.domainValidation.valid).toBe(false);
  });

  it('delivers ordered events and settles cancellation once for browser jobs', async () => {
    const instances = [];
    globalThis.Worker = class {
      constructor() { instances.push(this); }
      postMessage(message) { this.request = message; }
      terminate() { this.terminated = true; }
    };
    const events = [];
    const job = solveStaffingPlan(staffing(), jsOptions, { onEvent: (event) => events.push(event) });
    const worker = instances[0];
    worker.onmessage({ data: { type: 'progress', requestId: worker.request.requestId,
      progress: { phase: 'preparing-incumbent', elapsedMs: 3, bestSolution: { fingerprint: 'one', score: 1, assignments: [] } } } });
    expect(job.cancel()).toBe(true);
    worker.onmessage({ data: { type: 'progress', requestId: worker.request.requestId, progress: { phase: 'late' } } });
    const result = await job.promise;
    expect(result.status).toBe('cancelled');
    expect(result.solutions).toHaveLength(1);
    expect(result.cancelled).toBe(true);
    expect(events.map(({ type }) => type)).toEqual(['start', 'progress', 'incumbent', 'result']);
    expect(worker.terminated).toBe(true);
    expect(job.cancel()).toBe(false);
  });
});
