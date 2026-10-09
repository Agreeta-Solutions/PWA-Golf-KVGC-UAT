import type { MowingDirectionDetail } from '../types/hole';

/**
 * Maps `api/Mowing` rows to the stripe layers to draw per section.
 * A tee section without usable data copies another tee on the hole that has data (Tee1 first);
 * if no tee has any, or for any other section without data, nothing is drawn.
 *
 * Directions are clock positions ("5 to 11"). Opposite positions describe the same stripe line,
 * so each direction collapses to an axis 1..6 (1-7, 2-8, 3-9, 4-10, 5-11, 6-12).
 * - Single cut: one layer.
 * - Double cut: two layers; the second is drawn at half opacity. For the pairs that have a design
 *   file (6+3, 4+1, 5+2) the full-opacity layer is the one with the smaller angle.
 */

const designedDoublePairs = new Set([
  '3,6', '6,3',
  '1,4', '4,1',
  '2,5', '5,2'
]);

/**
 * "5 to 11", "11-5", "12 to 6" -> axis 1..6; null when the text isn't two opposite clock positions.
 */
export function axisOf(direction?: string | null): number | null {
  if (!direction) return null;
  const positions = (direction.match(/\d+/g) || []).map(Number);
  if (positions.length !== 2) return null;
  const [a, b] = positions;
  if (a < 1 || a > 12 || b < 1 || b > 12) return null;
  if ((a - b + 12) % 12 !== 6) return null;
  return ((Math.min(a, b) - 1) % 6) + 1;
}

/**
 * Parses all stripe axes from a direction string (supports multiple pairs like "3-9 and 6-12" or "3-9, 6-12").
 */
export function extractAxesFromDirection(direction?: string | null): number[] {
  if (!direction) return [];
  const digits = (direction.match(/\d+/g) || []).map(Number);
  if (digits.length === 2) {
    const ax = axisOf(direction);
    return ax !== null ? [ax] : [];
  }
  const axes: number[] = [];
  for (let i = 0; i < digits.length - 1; i += 2) {
    const a = digits[i];
    const b = digits[i + 1];
    if (a >= 1 && a <= 12 && b >= 1 && b <= 12 && (a - b + 12) % 12 === 6) {
      const ax = ((Math.min(a, b) - 1) % 6) + 1;
      if (!axes.includes(ax)) {
        axes.push(ax);
      }
    }
  }
  return axes;
}

/**
 * Clockwise rotation from north of the stripes for [axis] (12-6 = 0°, 1-7 = 30°, ... 5-11 = 150°).
 */
export function angleDegrees(axis: number): number {
  return (axis % 6) * 30;
}

/**
 * Reference-data section names "Tee1", "Tee2", "Tee3", ...
 */
export function isTeeSection(sectionDescription?: string | null): boolean {
  return !!sectionDescription && sectionDescription.trim().toLowerCase().startsWith('tee');
}

/**
 * "Tee2" -> 2; names without a number sort last.
 */
function teeNumber(description?: string | null): number {
  if (!description) return Number.MAX_SAFE_INTEGER;
  const digits = description.replace(/\D/g, '');
  return digits ? parseInt(digits, 10) : Number.MAX_SAFE_INTEGER;
}

/**
 * Stripe axes in draw order (first = full opacity, rest = half), or empty if nothing parses.
 */
export function resolveLayers(details: MowingDirectionDetail[]): number[] {
  const axes: number[] = [];
  for (const d of details) {
    const parsed = extractAxesFromDirection(d.mowingDirection);
    for (const ax of parsed) {
      if (!axes.includes(ax)) {
        axes.push(ax);
      }
    }
  }
  if (axes.length === 0) return [];

  const isDouble = details.some(d => (d.mowingType || '').toLowerCase().includes('double')) || axes.length >= 2;
  if (isDouble && axes.length === 1) {
    const companion = ((axes[0] - 1 + 3) % 6) + 1;
    axes.push(companion);
  }
  if (!isDouble || axes.length < 2) return axes.slice(0, 1);

  const pair = axes.slice(0, 2);
  const pairKey1 = `${pair[0]},${pair[1]}`;
  const pairKey2 = `${pair[1]},${pair[0]}`;
  if (designedDoublePairs.has(pairKey1) || designedDoublePairs.has(pairKey2)) {
    return [...pair].sort((x, y) => angleDegrees(x) - angleDegrees(y));
  }
  return pair;
}

export interface SectionMowingInput {
  sectionId: number;
  description?: string;
  details?: MowingDirectionDetail[];
}

/**
 * Layers per section id for one hole. A section uses its own API directions when they resolve to
 * at least one stripe axis. A tee without usable data copies the lowest-numbered
 * tee that has data (Tee1 before Tee2 ...); if no tee has data it gets nothing.
 */
export function layersForSections(sections: SectionMowingInput[]): Map<number, number[]> {
  const ownLayers = new Map<number, number[]>();
  for (const sec of sections) {
    ownLayers.set(sec.sectionId, resolveLayers(sec.details || []));
  }

  // Find lowest-numbered tee with data
  const teeSectionsWithData = sections
    .filter(s => isTeeSection(s.description) && (ownLayers.get(s.sectionId)?.length || 0) > 0)
    .sort((a, b) => {
      const numDiff = teeNumber(a.description) - teeNumber(b.description);
      if (numDiff !== 0) return numDiff;
      return a.sectionId - b.sectionId;
    });

  const teeSourceLayers = teeSectionsWithData.length > 0
    ? ownLayers.get(teeSectionsWithData[0].sectionId) || []
    : [];

  const result = new Map<number, number[]>();
  for (const sec of sections) {
    const own = ownLayers.get(sec.sectionId) || [];
    let layers: number[] = [];
    if (own.length > 0) {
      layers = own;
    } else if (isTeeSection(sec.description) && teeSourceLayers.length > 0) {
      layers = teeSourceLayers;
    }

    if (layers.length > 0) {
      result.set(sec.sectionId, layers);
    }
  }

  return result;
}
