import turf from './turf.min.js';
import type { LatLng, PlotBoundary, SatelliteGridItem, GridSquare, ReferenceDataSection } from '../types/hole';

export const CELL_DEG = 0.00009; // ≈ 10 m in lat/lng degrees — point hash spacing (GOLF-Master 1 classification.js)

// Grid cell (pixel) side length in kilometres — 0.015 km = 15 m (GOLF-Master 1 classification.js GRID_CELL_SIZE_KM)
export const GRID_CELL_SIZE_KM = 0.015;

export interface GeoCell {
  cLng: number;
  cLat: number;
  paths: LatLng[];
}

export interface BoundaryGeo {
  cleanBoundary: any;
  basePaths: LatLng[][];
  hId: number;
  cells: GeoCell[];
}

export interface BaseGridCell {
  bounds: LatLng[];
  center: LatLng;
  holeId?: number;
  sectionId: number;
  ix: number;
  iy: number;
}

/**
 * Classify a data point based on its colour_code/colour_id value.
 * Exact port of `classifyDataPoint` from GOLF-Master 1 `static/js/classification-helpers.js`.
 *
 * The API returns hex color strings — these are passed through directly.
 * All other cases (null, unrecognised strings) return null so the
 * neighbour-pixel fill logic can take over.
 */
export function classifyDataPoint(valueOrText: unknown): { color: string; status: string } | null {
  if (typeof valueOrText === 'string' && valueOrText.startsWith('#')) {
    return { color: valueOrText, status: 'Analysis Data (Hex)' };
  }
  return null;
}

/**
 * Build a spatial hash of points.
 * Exact port of `_buildPointHash` from GOLF-Master 1 `static/js/classification-helpers.js`.
 * Supports both Turf GeoJSON Feature objects and raw API point objects.
 */
export function _buildPointHash(points: any[], cellDeg: number = CELL_DEG): Map<string, string> {
  const hash = new Map<string, string>();
  for (const p of points) {
    const lng = parseFloat(p.longitude || (p.geometry && p.geometry.coordinates[0]));
    const lat = parseFloat(p.latitude || (p.geometry && p.geometry.coordinates[1]));
    if (!Number.isFinite(lng) || !Number.isFinite(lat)) continue;

    const props = p.properties || p;
    const hId = props.hole_id ? parseInt(String(props.hole_id), 10) : 0;
    const ix = Math.round(lng / cellDeg);
    const iy = Math.round(lat / cellDeg);
    const key = `${hId},${ix},${iy}`;

    if (!hash.has(key)) {
      const code = props.colour_code || props.colour_id;
      const result = classifyDataPoint(code);
      if (result) {
        hash.set(key, result.color);
      }
    }
  }
  return hash;
}

/**
 * Prioritized Euclidean distance-based hash lookup.
 * Exact port of `_hashLookup` from GOLF-Master 1 `static/js/classification-helpers.js`.
 */
export function _hashLookup(
  hash: Map<string, string>,
  holeId: number,
  lng: number,
  lat: number,
  cellDeg: number = CELL_DEG
): string | null {
  const ix = Math.round(lng / cellDeg);
  const iy = Math.round(lat / cellDeg);

  // Ordered by Euclidean distance from center (up to 2 cells / ~20 meters, matching GOLF-Master 1 classification-helpers.js)
  const offsets: Array<[number, number]> = [
    [0, 0],
    [-1, 0], [1, 0], [0, -1], [0, 1],
    [-1, -1], [-1, 1], [1, -1], [1, 1],
    [-2, 0], [2, 0], [0, -2], [0, 2]
  ];

  for (const [dx, dy] of offsets) {
    const c = hash.get(`${holeId},${ix + dx},${iy + dy}`)
           || hash.get(`0,${ix + dx},${iy + dy}`);
    if (c) return c;
  }

  return null;
}

/**
 * Nearest classified point to (lng, lat) — equirectangular distance, first point wins ties.
 * Exact port of `_nearestPointColor` from GOLF-Master 1 `static/js/classification.js`.
 */
export function _nearestPointColor(points: any[], lng: number, lat: number): string | null {
  const kx = Math.cos(lat * Math.PI / 180);
  let best: string | null = null;
  let bestD = Infinity;
  for (const p of points) {
    const pLng = parseFloat(p.longitude || (p.geometry && p.geometry.coordinates[0]));
    const pLat = parseFloat(p.latitude || (p.geometry && p.geometry.coordinates[1]));
    if (!Number.isFinite(pLng) || !Number.isFinite(pLat)) continue;
    const props = p.properties || p;
    const result = classifyDataPoint(props.colour_code || props.colour_id);
    if (!result) continue;
    const dx = (pLng - lng) * kx;
    const dy = pLat - lat;
    const d = dx * dx + dy * dy;
    if (d < bestD) {
      bestD = d;
      best = result.color;
    }
  }
  return best;
}

/**
 * True when the section is a tee (from reference data).
 * Exact port of `_isTeeSection` from GOLF-Master 1 `static/js/classification.js`.
 */
export function _isTeeSection(sections: ReferenceDataSection[] | undefined, sectionId: number): boolean {
  const sect = (sections || []).find(s => Number(s.id) === Number(sectionId));
  if (!sect) return false;
  const pDesc = (sect.parentDescription || sect.description || '').toLowerCase();
  return pDesc.includes('tee');
}

/**
 * Reconstruct a turf FeatureCollection from raw API points array.
 * Exact port of `_pointsToFC` from GOLF-Master 1 `static/js/classification.js`.
 */
export function _pointsToFC(points: SatelliteGridItem[]) {
  return turf.featureCollection(
    points.map(p =>
      turf.point([Number(p.longitude), Number(p.latitude)], {
        colour_code: p.colour_code,
        colour_id: p.colour_id,
        hole_id: p.hole_id,
        section_id: p.section_id
      })
    )
  );
}

// Geometry Computation Cache matching GOLF-Master 1 classification.js
const _geoWeakCache = new WeakMap<object, BoundaryGeo>();
const _geoKeyCache = new Map<string, BoundaryGeo>();
const _GEO_VER = 'gc2'; // gc2: grid cell size changed to 15 m

function _geoBoundaryKey(item: PlotBoundary): string | null {
  if (item.holeId == null || item.sectionId == null) return null;
  const ring = item.coords || item.boundary?.geometry?.coordinates?.[0];
  if (!ring || ring.length === 0) return null;
  const fp = `${ring[0][0].toFixed(5)},${ring[0][1].toFixed(5)}:${ring.length}`;
  return `geo:${item.holeId}:${item.sectionId}:${fp}:${_GEO_VER}`;
}

export function clearGeoCache(): void {
  _geoKeyCache.clear();
}

/**
 * Exact port of `_getOrBuildGeo` from GOLF-Master 1 `static/js/classification.js`.
 * Cleans and truncates the KML boundary polygon, buffers by 10m, generates a GRID_CELL_SIZE_KM (15m)
 * Turf squareGrid, filters intersecting cells, and clips each cell to the boundary.
 */
export function _getOrBuildGeo(item: PlotBoundary): BoundaryGeo {
  if (item.boundary && typeof item.boundary === 'object' && _geoWeakCache.has(item.boundary)) {
    return _geoWeakCache.get(item.boundary)!;
  }
  const key = _geoBoundaryKey(item);
  if (key && _geoKeyCache.has(key)) {
    return _geoKeyCache.get(key)!;
  }

  let turfBoundary = item.boundary;
  if (!turfBoundary) {
    let coords = item.coords ? [...item.coords] : [];
    if (coords.length >= 3) {
      const first = coords[0];
      const last = coords[coords.length - 1];
      if (first[0] !== last[0] || first[1] !== last[1]) {
        coords.push([first[0], first[1]]);
      }
    }
    turfBoundary = turf.polygon([coords]);
    item.boundary = turfBoundary;
  }

  let cleanBoundary: any;
  try {
    cleanBoundary = turf.truncate(turf.cleanCoords(turfBoundary), { precision: 7 });
  } catch {
    cleanBoundary = turfBoundary;
  }

  const basePaths: LatLng[][] = [];
  const coordsSets = cleanBoundary.geometry.type === 'Polygon'
    ? [cleanBoundary.geometry.coordinates]
    : cleanBoundary.geometry.coordinates;
  coordsSets.forEach((ring: any) =>
    basePaths.push(ring[0].map((c: number[]) => ({ lat: c[1], lng: c[0] })))
  );

  const bboxBuffered = turf.buffer(cleanBoundary, 10, { units: 'meters' });
  const grid = turf.squareGrid(turf.bbox(bboxBuffered), GRID_CELL_SIZE_KM, { units: 'kilometers' });
  const cells: GeoCell[] = [];

  grid.features.forEach((sq: any) => {
    try {
      if (!turf.booleanIntersects(sq, cleanBoundary)) return;
      const [cLng, cLat] = turf.center(sq).geometry.coordinates;
      const clipped = turf.intersect(sq, cleanBoundary);
      if (!clipped) return;
      const cSets = clipped.geometry.type === 'Polygon'
        ? [clipped.geometry.coordinates]
        : clipped.geometry.coordinates;
      cSets.forEach((ring: any) =>
        cells.push({
          cLng,
          cLat,
          paths: ring[0].map((c: number[]) => ({ lat: c[1], lng: c[0] }))
        })
      );
    } catch {
      // Ignore individual cell intersection edge case
    }
  });

  const hId = item.holeId != null ? parseInt(String(item.holeId), 10) : 0;
  const geo: BoundaryGeo = { cleanBoundary, basePaths, hId, cells };

  if (item.boundary && typeof item.boundary === 'object') {
    _geoWeakCache.set(item.boundary, geo);
  }
  if (key) {
    _geoKeyCache.set(key, geo);
  }
  return geo;
}

/**
 * Exact port of the `analyzeSelected` satellite grid generation loop from
 * GOLF-Master 1 `static/js/classification.js`.
 *
 * - Point features are grouped by `${hole_id},${section_id}`.
 * - Boundaries are processed in their original order (same as dashboard `plotBoundaries.forEach`).
 * - Each boundary only uses points from its exact `${holeId},${sectionId}` bucket,
 *   strictly filtered by booleanPointInPolygon against the cleaned boundary.
 * - A spatial hash is built from those points and every pre-clipped 15 m cell is
 *   coloured via `_hashLookup`; if no point is within the ring, the nearest point of
 *   the same section is used (`_nearestPointColor`).
 * - A section with no points of its own is coloured from the nearest point on the same
 *   hole, except tee sections (`_isTeeSection`), which stay empty.
 */
export function generateDashboardGrid(
  plotBoundaries: PlotBoundary[],
  satellitePoints: SatelliteGridItem[],
  activeSectionIds?: number[],
  sections?: ReferenceDataSection[]
): GridSquare[] {
  if (!plotBoundaries || plotBoundaries.length === 0 || !satellitePoints || satellitePoints.length === 0) {
    return [];
  }

  const pointFeatures = _pointsToFC(satellitePoints);
  if (!pointFeatures.features || pointFeatures.features.length === 0) {
    return [];
  }

  // Group point features by hole_id and section_id to quickly narrow down candidates
  const pointsByBoundary = new Map<string, any[]>();
  pointFeatures.features.forEach((f: any) => {
    const hId = f.properties.hole_id ? parseInt(String(f.properties.hole_id), 10) : 0;
    const sId = f.properties.section_id ? parseInt(String(f.properties.section_id), 10) : 0;
    const key = `${hId},${sId}`;
    if (!pointsByBoundary.has(key)) {
      pointsByBoundary.set(key, []);
    }
    pointsByBoundary.get(key)!.push(f);
  });

  const activeIds = activeSectionIds || [];
  const gridSquares: GridSquare[] = [];

  plotBoundaries.forEach(item => {
    // Filter by section if selected — support parent-group multi-ID filter
    if (activeIds.length > 0 && item.sectionId && !activeIds.includes(parseInt(String(item.sectionId), 10))) {
      return;
    }

    // Get (or build) stable geometry for this boundary
    const geo = _getOrBuildGeo(item);

    const targetHoleId = parseInt(String(item.holeId), 10) || 0;
    const targetSectionId = parseInt(String(item.sectionId), 10) || 0;
    const candidatePoints = pointsByBoundary.get(`${targetHoleId},${targetSectionId}`) || [];

    // Strictly filter candidate points to only those that are inside the boundary geometry
    const boundaryPoints = candidatePoints.filter((f: any) => turf.booleanPointInPolygon(f, geo.cleanBoundary));

    if (boundaryPoints.length > 0) {
      const localHash = _buildPointHash(boundaryPoints, CELL_DEG);
      geo.cells.forEach(cell => {
        // Ring lookup first; if no point is close enough, nearest point in this section
        const color = _hashLookup(localHash, geo.hId, cell.cLng, cell.cLat, CELL_DEG)
          || _nearestPointColor(boundaryPoints, cell.cLng, cell.cLat);
        if (!color) return;
        gridSquares.push({
          bounds: cell.paths,
          center: { lat: cell.cLat, lng: cell.cLng },
          color
        });
      });
    } else if (!_isTeeSection(sections, targetSectionId)) {
      // Section has no points of its own (tees stay empty): nearest point on the same hole
      const holePoints = pointFeatures.features.filter((f: any) =>
        (f.properties.hole_id ? parseInt(String(f.properties.hole_id), 10) : 0) === targetHoleId);
      if (holePoints.length > 0) {
        geo.cells.forEach(cell => {
          const color = _nearestPointColor(holePoints, cell.cLng, cell.cLat);
          if (!color) return;
          gridSquares.push({
            bounds: cell.paths,
            center: { lat: cell.cLat, lng: cell.cLng },
            color
          });
        });
      }
    }
  });

  return gridSquares;
}
