export interface HoleIdOption {
  id: number;
  holeName: string;
}

export const HOLE_OPTIONS: HoleIdOption[] = Array.from({ length: 18 }, (_, i) => ({
  id: i + 1,
  holeName: `Hole_${String(i + 1).padStart(2, '0')}`
}));

export interface GolfSectionOption {
  id: number;
  description: string;
}

export const GOLF_SECTIONS: GolfSectionOption[] = [
  { id: 3, description: 'Fairway1' },
  { id: 4, description: 'Green' },
  { id: 2, description: 'Rough1' },
  { id: 1, description: 'Tee1' },
  { id: 5, description: 'Tee2' }
];

export interface KmlData {
  kmlId: number;
  areaId: number;
  kmlFileName: string;
  kmlUrl: string;
}

export interface HoleAreaItem {
  holeId: number;
  holeDescription: string;
  sectionId: number;
  sectionDescription: string;
  kmlData?: KmlData;
}

export interface HoleAreaResponse {
  status: number;
  message: string;
  data: HoleAreaItem[];
}

export type HoleViewLayer = 'SATELLITE' | 'MOISTURE' | 'VEG_STRESS' | 'LANDSCAPE';

export interface MowingDirectionDetail {
  mowingDate: string;
  hole: string;
  section: string;
  mowingType: string;
  mowingDirection: string;
}

export interface MowingResponse {
  status: number;
  message: string;
  data?: {
    mowingDirectionDetails?: MowingDirectionDetail[];
  };
}

export interface LatLng {
  lat: number;
  lng: number;
}

export interface SatelliteDateItem {
  date: string;
}

export interface SatelliteDatesResponse {
  status: number;
  message: string;
  data?: {
    'satellite Dates'?: SatelliteDateItem[];
  };
}

export interface SatelliteGridItem {
  hole_id?: number;
  section_id?: number;
  date?: string;
  latitude: number;
  longitude: number;
  colour_code?: string;
  colour_id?: number;
}

export interface SatelliteGridResponse {
  status: number;
  message: string;
  data?: {
    'satellite Analysis Details'?: SatelliteGridItem[];
    'satellite Dates'?: SatelliteGridItem[];
  };
}

export interface ReferenceDataSection {
  id: number;
  categoryId: number;
  description: string;
  parentId?: number;
  parentDescription?: string;
}

export interface ReferenceDataAnalysis {
  id: number;
  categoryId: number;
  description: string;
}

export interface ReferenceDataHole {
  id: number;
  name: string;
}

export interface ReferenceDataResponse {
  status: number;
  message: string;
  data?: {
    section?: ReferenceDataSection[];
    'satellite Analysis'?: ReferenceDataAnalysis[];
    holes?: ReferenceDataHole[];
  };
}

export interface GridSquare {
  bounds: LatLng[];
  center: LatLng;
  color: string;
}
