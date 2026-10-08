/**
 * Role-Based Access Control (RBAC) Client Capabilities.
 * Mirrors server-side role capability matrix.
 */
export const ROLE_CAPABILITIES: Record<number, string[]> = {
  1: [ // Admin / Superintendent
    'task.view', 'task.complete', 'task.upload_photo', 'task.assign',
    'map.view_satellite', 'map.view_analysis',
    'history.view', 'ai_summary.view', 'settings.manage'
  ],
  2: [ // Assistant / Supervisor
    'task.view', 'task.complete', 'task.upload_photo', 'task.assign',
    'map.view_satellite', 'map.view_analysis',
    'history.view', 'ai_summary.view'
  ],
  3: [ // Agronomist / Specialist
    'task.view', 'task.complete', 'task.upload_photo', 'task.assign',
    'map.view_satellite', 'map.view_analysis',
    'history.view', 'ai_summary.view'
  ],
  4: [ // General Field Staff
    'task.view', 'task.complete', 'task.upload_photo',
    'map.view_satellite', 'map.view_analysis',
    'history.view', 'ai_summary.view'
  ],
  5: [ // External Contractor / Groundskeeper
    'task.view', 'task.complete', 'task.upload_photo',
    'map.view_satellite',
    'history.view'
  ]
};

/**
 * Checks if a user role has a required capability.
 * Defaults to permissive in dev/unassigned for UI display, but enforces role restrictions when roleId is set.
 */
export function hasCapability(roleId: number | undefined | null, capability: string): boolean {
  // If role is unassigned, permit basic operations to prevent lockouts
  if (roleId === undefined || roleId === null) {
    return true;
  }
  const capabilities = ROLE_CAPABILITIES[roleId];
  if (!capabilities) {
    return true;
  }
  return capabilities.includes(capability);
}
