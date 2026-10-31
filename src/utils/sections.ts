import { getCachedReferenceData } from '../services/apiService';

/** Section label without its trailing number, e.g. "Fairway 3" -> "Fairway". */
export function getSectionDisplayName(secId?: number, secDesc?: string): string {
  const resolvedDesc = secDesc || (secId != null ? getCachedReferenceData()?.section?.find(s => s.id === secId)?.description : undefined);
  if (resolvedDesc && resolvedDesc.trim()) {
    const cleaned = resolvedDesc.replace(/\d+$/, '').trim();
    if (cleaned) return cleaned;
  }
  return '';
}

/**
 * Resolves the canonical parent category for any golf course section description.
 * Normalizes all variations (e.g. "Tee 1", "Tee I", "Tee-2", "Fairway 1", "Approach 1", "Green 1")
 * into their canonical parent category ("Tee", "Fairway", "Approach", "Green", "Rough").
 */
export function getCanonicalParentCategory(rawName?: string | null): string {
  if (!rawName) return '';
  const s = rawName.trim().toLowerCase();
  if (s.includes('approach')) return 'Approach';
  if (s.includes('fairway')) return 'Fairway';
  if (s.includes('tee')) return 'Tee';
  if (s.includes('green')) return 'Green';
  if (s.includes('rough')) return 'Rough';
  const cleaned = s
    .replace(/[\d]+.*$/, '')
    .replace(/[\s\-_]+[ivx]+$/i, '')
    .trim();
  return cleaned ? cleaned.charAt(0).toUpperCase() + cleaned.slice(1).toLowerCase() : rawName.trim();
}
