/**
 * True when the task is assigned to the logged-in user.
 * The assignee is the userId on the task's latest taskLogs[] entry (numeric id, e.g. 26);
 * the logged-in user's numeric id (userPrimaryKey) is resolved at login.
 * Applies to every role: a user may mark as done / add images only on tasks assigned to them.
 */
export function isTaskAssignedToUser(
  task: { assignedUserId?: number } | null | undefined,
  userPrimaryKey?: number | null
): boolean {
  if (!task || task.assignedUserId === undefined || task.assignedUserId === null) return false;
  if (userPrimaryKey === undefined || userPrimaryKey === null) return false;
  return Number(task.assignedUserId) === Number(userPrimaryKey);
}
