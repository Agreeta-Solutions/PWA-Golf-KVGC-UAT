export const OPERATOR_ROLE_DESCRIPTION = 'Operator';

/**
 * Checks whether the logged-in user's roleDescription matches the hardcoded "Operator" role.
 * Only "Operator" is allowed to enable "Mark as done" and "Add images".
 * Any other roleDescription (e.g. "Superintendent", "Groundstaff", etc.) returns false.
 */
export function isOperatorRole(roleDescription?: string | null, _roleId?: number | null): boolean {
  if (!roleDescription || typeof roleDescription !== 'string') {
    return false;
  }
  return roleDescription.trim().toLowerCase() === OPERATOR_ROLE_DESCRIPTION.toLowerCase();
}

/**
 * True when the task is assigned to the logged-in user.
 * The assignee is the task's latest taskLogs[].userId; the user's id is resolved at login.
 * Applies to every role (Operator, Superintendent, ...): users may act only on their own tasks.
 */
export function isTaskAssignedToUser(
  task: { assignedUserId?: number } | null | undefined,
  userPrimaryKey?: number | null
): boolean {
  if (!task || task.assignedUserId === undefined || userPrimaryKey === undefined || userPrimaryKey === null) {
    return false;
  }
  return task.assignedUserId === userPrimaryKey;
}
