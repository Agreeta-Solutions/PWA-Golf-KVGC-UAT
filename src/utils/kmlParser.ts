import type { LatLng } from '../types/hole';
import { logSafeError } from './logger';

export interface ParsedKmlPlacemark {
  /** Closed [lng, lat] coordinate ring for Turf.js polygon([coordinates]) */
  coordinates: Array<[number, number]>;
  /** Google Maps { lat, lng } coordinates */
  paths: LatLng[];
}

function parseCoordsBlock(coordsBlock: string): ParsedKmlPlacemark | null {
  const trimmed = coordsBlock.trim();
  if (!trimmed) return null;

  const coords: Array<[number, number]> = [];
  const rawTokens = trimmed.split(/\s+/);
  for (const coordString of rawTokens) {
    if (!coordString) continue;
    const parts = coordString.split(',');
    if (parts.length >= 2) {
      const lng = Number(parts[0]);
      const lat = Number(parts[1]);
      if (!Number.isNaN(lng) && !Number.isNaN(lat)) {
        coords.push([lng, lat]);
      }
    }
  }

  if (coords.length < 3) return null;

  const lastCoord = coords[coords.length - 1];
  const firstCoord = coords[0];
  if (lastCoord[0] !== firstCoord[0] || lastCoord[1] !== firstCoord[1]) {
    coords.push([firstCoord[0], firstCoord[1]]);
  }

  const paths: LatLng[] = coords.map(c => ({ lat: c[1], lng: c[0] }));
  return { coordinates: coords, paths };
}

/**
 * Exact dashboard KML parser (`parseKMLWithMetadata` from GOLF-Master 1 `static/js/map.js`).
 * Extracts all Placemark polygons from a KML document and ensures each ring is closed for Turf.js.
 */
export function parseKMLWithMetadata(kmlText: string): ParsedKmlPlacemark[] {
  try {
    const results: ParsedKmlPlacemark[] = [];

    if (typeof DOMParser !== 'undefined') {
      const parser = new DOMParser();
      const xmlDoc = parser.parseFromString(kmlText, 'text/xml');

      let placemarks = Array.from(xmlDoc.querySelectorAll('Placemark'));
      if (placemarks.length === 0) {
        placemarks = Array.from(xmlDoc.getElementsByTagNameNS('*', 'Placemark'));
      }

      if (placemarks.length > 0) {
        placemarks.forEach(pm => {
          // Match GOLF-Master 1 `parseKMLWithMetadata` (static/js/map.js line 467):
          // Only extract outer boundary coordinates per Polygon/Placemark — never treat
          // <innerBoundaryIs> (bunkers/cutouts) as separate PlotBoundary polygons.
          let polygons = Array.from(pm.querySelectorAll('Polygon'));
          if (polygons.length === 0) {
            polygons = Array.from(pm.getElementsByTagNameNS('*', 'Polygon'));
          }

          if (polygons.length > 0) {
            polygons.forEach(poly => {
              let outerNode = poly.querySelector('outerBoundaryIs coordinates') || poly.querySelector('coordinates');
              if (!outerNode) {
                const outerBoundary = poly.getElementsByTagNameNS('*', 'outerBoundaryIs')[0];
                outerNode = outerBoundary
                  ? (outerBoundary.getElementsByTagNameNS('*', 'coordinates')[0] ?? null)
                  : (poly.getElementsByTagNameNS('*', 'coordinates')[0] ?? null);
              }
              if (outerNode) {
                const parsed = parseCoordsBlock(outerNode.textContent || '');
                if (parsed) {
                  results.push(parsed);
                }
              }
            });
          } else {
            let coordsNode = pm.querySelector('coordinates');
            if (!coordsNode) {
              coordsNode = pm.getElementsByTagNameNS('*', 'coordinates')[0] ?? null;
            }
            if (coordsNode) {
              const parsed = parseCoordsBlock(coordsNode.textContent || '');
              if (parsed) {
                results.push(parsed);
              }
            }
          }
        });
      } else {
        let coordsNodes = Array.from(xmlDoc.querySelectorAll('coordinates'));
        if (coordsNodes.length === 0) {
          coordsNodes = Array.from(xmlDoc.getElementsByTagNameNS('*', 'coordinates'));
        }
        coordsNodes.forEach(coordsNode => {
          const parsed = parseCoordsBlock(coordsNode.textContent || '');
          if (parsed) {
            results.push(parsed);
          }
        });
      }
    }

    if (results.length === 0) {
      const regex = /<(?:\w+:)?coordinates>([\s\S]*?)<\/(?:\w+:)?coordinates>/gi;
      let match: RegExpExecArray | null;
      while ((match = regex.exec(kmlText)) !== null) {
        const parsed = parseCoordsBlock(match[1]);
        if (parsed) {
          results.push(parsed);
        }
      }
    }

    return results;
  } catch (err) {
    logSafeError('parseKMLWithMetadata', err);
    return [];
  }
}

/**
 * Parses KML XML text and returns the first polygon's LatLng coordinates.
 */
export function parseKMLCoordinates(kmlText: string): LatLng[] {
  const placemarks = parseKMLWithMetadata(kmlText);
  return placemarks.length > 0 ? placemarks[0].paths : [];
}
