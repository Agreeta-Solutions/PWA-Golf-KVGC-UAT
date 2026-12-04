declare const turf: {
  polygon(coordinates: number[][][], properties?: Record<string, any>): any;
  point(coordinates: number[], properties?: Record<string, any>): any;
  featureCollection(features: any[]): { type: 'FeatureCollection'; features: any[] };
  cleanCoords(geojson: any, options?: { mutate?: boolean }): any;
  truncate(geojson: any, options?: { precision?: number; coordinates?: number; mutate?: boolean }): any;
  buffer(geojson: any, radius: number, options?: { units?: string; steps?: number }): any;
  bbox(geojson: any): [number, number, number, number];
  squareGrid(bbox: [number, number, number, number], cellSide: number, options?: { units?: string; mask?: any; properties?: Record<string, any> }): { type: 'FeatureCollection'; features: any[] };
  booleanIntersects(feature1: any, feature2: any): boolean;
  booleanPointInPolygon(point: any, polygon: any, options?: { ignoreBoundary?: boolean }): boolean;
  center(geojson: any, options?: { properties?: Record<string, any> }): { type: 'Feature'; geometry: { type: 'Point'; coordinates: [number, number] } };
  intersect(poly1: any, poly2: any, options?: { properties?: Record<string, any> }): any;
  [key: string]: any;
};

export default turf;
