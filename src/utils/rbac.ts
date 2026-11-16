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
