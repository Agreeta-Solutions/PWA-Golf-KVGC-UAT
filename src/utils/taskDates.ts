/** Task date helpers. Dates are compared as calendar days on the device clock. */

export function parseTaskDate(dateStr?: string | null): Date | null {
  if (!dateStr || !dateStr.trim()) return null;
  const trimmed = dateStr.trim();

  // 1. dd/MM/yyyy or dd-MM-yyyy (e.g. 10/04/2026 or 11-09-2026)
  const dmyMatch = trimmed.match(/^(\d{1,2})[/-](\d{1,2})[/-](\d{4})/);
  if (dmyMatch) {
    const day = parseInt(dmyMatch[1], 10);
    const month = parseInt(dmyMatch[2], 10) - 1;
    const year = parseInt(dmyMatch[3], 10);
    return new Date(year, month, day);
  }

  // 2. yyyy-MM-dd or ISO 8601 (e.g. 2026-09-28 or 2026-09-28T10:00:00)
  const isoMatch = trimmed.match(/^(\d{4})-(\d{1,2})-(\d{1,2})/);
  if (isoMatch) {
    const year = parseInt(isoMatch[1], 10);
    const month = parseInt(isoMatch[2], 10) - 1;
    const day = parseInt(isoMatch[3], 10);
    return new Date(year, month, day);
  }

  // 3. Fallback to Date.parse
  const parsed = Date.parse(trimmed);
  if (!isNaN(parsed)) {
    const d = new Date(parsed);
    return new Date(d.getFullYear(), d.getMonth(), d.getDate());
  }

  return null;
}

export function isDueDatePassed(dueDateStr?: string | null): boolean {
  if (!dueDateStr || !dueDateStr.trim()) return false;
  const now = new Date();
  const todayStart = new Date(now.getFullYear(), now.getMonth(), now.getDate()).getTime();
  const dateObj = parseTaskDate(dueDateStr);
  if (dateObj) {
    return dateObj.getTime() < todayStart;
  }
  return false;
}

export function isFutureDate(dateStr?: string | null): boolean {
  if (!dateStr || !dateStr.trim()) return false;
  const now = new Date();
  const todayStart = new Date(now.getFullYear(), now.getMonth(), now.getDate()).getTime();
  const dateObj = parseTaskDate(dateStr);
  if (dateObj) {
    return dateObj.getTime() > todayStart;
  }
  return false;
}
