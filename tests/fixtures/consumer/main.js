import * as generic from 'constraint-management';
import * as eventStaffing from 'constraint-management/event-staffing';

window.packagedSolver = { generic, eventStaffing };
window.smokeStaffingProject = {
  title: 'Package smoke',
  events: [{ id: 'S1', label: 'Morning', date: '2026-10-14', dateKey: '2026-10-14', slotLabel: 'Morning', orderIndex: 0 }],
  groupTypes: [{ id: 'C1', label: 'Welcome' }],
  requirements: [{ eventId: 'S1', slotId: 'S1', groupTypeId: 'C1', min: 1, max: 1 }],
  people: [{ id: 'P1', name: 'Alex' }],
  preferences: [], forcedAssignments: [], forbiddenAssignments: [], cooldownRules: [], globalLimits: {},
};
