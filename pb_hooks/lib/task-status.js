// pb_hooks/lib/task-status.js
// The one task status vocabulary. tasks.status is a select with exactly
// these values. Before this file each route kept its own list and they had
// drifted: /api/agent/tasks rejected 'backlog' and accepted 'cancelled'
// (which never matches anything), the agent dispatch silently turned any
// unknown status into 'todo' on create and wrote it unvalidated on update
// (#232). 'in_progress' became a real stored status in migration 074.
//
// Pure JS, no PocketBase globals - unit-tested by tests/task-status.test.mjs.

var TASK_STATUSES = ['backlog', 'todo', 'in_progress', 'done'];

// Trimmed input; '' when nothing was given.
function normalizeTaskStatus(value) {
  return String(value === null || value === undefined ? '' : value).trim();
}

function isTaskStatus(value) {
  return TASK_STATUSES.indexOf(value) !== -1;
}

module.exports = { TASK_STATUSES: TASK_STATUSES, normalizeTaskStatus: normalizeTaskStatus, isTaskStatus: isTaskStatus };
