import axios from 'axios';
import type { TaskListApiResponse, HomeTaskUi, TaskType } from '../types/task';
import type { HoleAreaResponse, LatLng, PlotBoundary, SatelliteDatesResponse, SatelliteGridResponse, SatelliteGridItem, ReferenceDataResponse, MowingDirectionDetail } from '../types/hole';
import { parseKMLWithMetadata } from '../utils/kmlParser';
import { clearGeoCache } from '../utils/gridGenerator';
import { compressImage } from '../utils/imageUtils';
import { getStoredSession, clearSession } from './authService';
import { makeBasicAuthHeader } from '../utils/crypto';
import { logSafeError } from '../utils/logger';
import { latestEntryPerSection } from '../utils/mowingPatternResolver';
import {
  fetchFirestoreNotifications,
  markFirestoreNotificationRead,
  storeTaskCompletionNotification
} from './firestoreNotificationService';
export { storeTaskCompletionNotification };

// Always use local proxies to prevent CORS issues
const BASE_URL = '/api';

// Attach target API base header dynamically (supports Kharghar Dev, Pune Dev, RACV Dev per user session or .env switch)
axios.interceptors.request.use((config) => {
  const session = getStoredSession();
  const url = config.url || '';
  const configuredEnvBase = (import.meta.env.VITE_API_BASE_URL as string)?.trim()?.replace(/\/+$/, '')?.replace(/\/api\/?$/i, '')?.replace(/\/+$/, '');
  const targetBase = configuredEnvBase || session?.apiBaseUrl;
  // Only attach X-Target-Api-Base to internal /api calls, NEVER to external third-party APIs
  if (targetBase && (url.startsWith('/api') || (url.startsWith('/') && !url.startsWith('//'))) && !url.startsWith('/api/weather')) {
    config.headers['X-Target-Api-Base'] = targetBase;
  }
  return config;
});

// Handle 401 Unauthorized globally: automatically invalidate stale session and signal UI
axios.interceptors.response.use(
  (response) => response,
  (error) => {
    const status = error?.response?.status;
    const isLoginRequest = error.config?.url?.includes('/api/auth/login');
    if (status === 401 && !isLoginRequest) {
      clearSession();
      if (typeof window !== 'undefined') {
        window.dispatchEvent(new CustomEvent('gs_auth_unauthorized', {
          detail: { message: 'Session unauthorized or expired for this environment. Please sign in.' }
        }));
      }
    }
    return Promise.reject(error);
  }
);

// L1 In-Memory Cache Maps (scoped to active API environment)
const CACHE_VERSION = 'v6_kml_outer_grid_sync';
const l1DatesCache = new Map<string, string[]>();
const l1PointsCache = new Map<string, SatelliteGridItem[]>();
const l1HoleBoundariesCache = new Map<number, PlotBoundary[]>();
const sessionFetchedHoles = new Set<number>();
let hasFetchedReferenceDataThisSession = false;
let activeCacheApiBase = '';

function getActiveApiBaseKey(): string {
  const session = getStoredSession();
  const configuredEnvBase = (import.meta.env.VITE_API_BASE_URL as string)?.trim()?.replace(/\/+$/, '')?.replace(/\/api\/?$/i, '')?.replace(/\/+$/, '');
  return (configuredEnvBase || session?.apiBaseUrl || 'default').toLowerCase();
}

function purgeLegacyStorageCaches(): void {
  if (typeof localStorage === 'undefined') return;
  try {
    const currentBase = getActiveApiBaseKey();
    const storedVer = localStorage.getItem('gs_cache_ver');
    const storedBase = localStorage.getItem('gs_cache_api_base');
    if (storedVer !== CACHE_VERSION || (storedBase && storedBase !== currentBase)) {
      const keysToRemove: string[] = [];
      for (let i = 0; i < localStorage.length; i++) {
        const k = localStorage.key(i);
        if (k && (k === 'gs_reference_data' || k.startsWith('gs_kml_') || k.startsWith('gs_boundaries_') || k.startsWith('gs_ref_'))) {
          keysToRemove.push(k);
        }
      }
      keysToRemove.forEach(k => localStorage.removeItem(k));
      if (typeof sessionStorage !== 'undefined') {
        try {
          sessionStorage.clear();
        } catch {}
      }
      localStorage.setItem('gs_cache_ver', CACHE_VERSION);
      localStorage.setItem('gs_cache_api_base', currentBase);
    } else if (!storedBase) {
      localStorage.setItem('gs_cache_api_base', currentBase);
    }
  } catch {}
}

purgeLegacyStorageCaches();

function ensureEnvironmentCacheSync(): string {
  const currentBase = getActiveApiBaseKey();
  if (activeCacheApiBase && activeCacheApiBase !== currentBase) {
    l1DatesCache.clear();
    l1PointsCache.clear();
    l1HoleBoundariesCache.clear();
    l1KmlCache.clear();
    holeSectionCache.clear();
    kmlTextCache.clear();
    sessionFetchedHoles.clear();
    cachedReferenceData = undefined;
    hasFetchedReferenceDataThisSession = false;
    clearGeoCache();
    purgeLegacyStorageCaches();
  }
  activeCacheApiBase = currentBase;
  return currentBase;
}

export function clearL1GridCache(): void {
  l1DatesCache.clear();
  l1PointsCache.clear();
}

function getAuthHeader(): string {
  const session = getStoredSession();
  if (session && session.username && session.passwordHash) {
    return makeBasicAuthHeader(session.username, session.passwordHash);
  }
  return '';
}

function mapCategoryToTaskType(categoryDesc?: string): TaskType {
  if (!categoryDesc) return 'GENERAL';
  const lower = categoryDesc.toLowerCase();
  if (lower.includes('pest')) return 'PEST';
  if (lower.includes('fertilizer')) return 'FERTILIZER';
  if (lower.includes('veg') || lower.includes('stress') || lower.includes('turf')) return 'VEG_STRESS';
  if (lower.includes('moisture') || lower.includes('irrigation') || lower.includes('water')) return 'MOISTURE';
  if (lower.includes('general')) return 'GENERAL';
  return 'GENERAL';
}

function getStatusLabel(statusId?: number, fallback?: string): string {
  if (statusId === 18) return 'Completed';
  if (statusId === 16) return 'Assigned';
  if (statusId === 17) return 'Delayed';
  if (statusId === 15) return 'Unassigned';
  return fallback || 'Pending';
}

let cachedReferenceData: ReferenceDataResponse['data'] | undefined = (() => {
  if (typeof localStorage !== 'undefined') {
    try {
      const apiBase = getActiveApiBaseKey();
      const raw = localStorage.getItem(`gs_ref_${CACHE_VERSION}:${apiBase}`);
      if (raw) return JSON.parse(raw);
    } catch {}
  }
  return undefined;
})();
let inFlightReferenceDataPromise: Promise<ReferenceDataResponse['data'] | undefined> | null = null;

export function getCachedReferenceData(): ReferenceDataResponse['data'] | undefined {
  const apiBase = ensureEnvironmentCacheSync();
  if (cachedReferenceData) return cachedReferenceData;
  if (typeof localStorage !== 'undefined') {
    try {
      const raw = localStorage.getItem(`gs_ref_${CACHE_VERSION}:${apiBase}`);
      if (raw) {
        cachedReferenceData = JSON.parse(raw);
        return cachedReferenceData;
      }
    } catch {}
  }
  return undefined;
}

export async function fetchReferenceData(): Promise<ReferenceDataResponse['data'] | undefined> {
  const apiBase = ensureEnvironmentCacheSync();
  if (cachedReferenceData && hasFetchedReferenceDataThisSession) {
    return cachedReferenceData;
  }
  if (inFlightReferenceDataPromise) {
    return inFlightReferenceDataPromise;
  }

  inFlightReferenceDataPromise = (async () => {
    try {
      const url = `${BASE_URL}/ReferenceData`;
      const authHeader = getAuthHeader();
      const response = await axios.get<ReferenceDataResponse>(url, {
        headers: {
          'Authorization': authHeader
        }
      });

      const data = response.data?.data;
      if (data) {
        cachedReferenceData = data;
        hasFetchedReferenceDataThisSession = true;
        if (typeof localStorage !== 'undefined') {
          try {
            localStorage.setItem(`gs_ref_${CACHE_VERSION}:${apiBase}`, JSON.stringify(data));
          } catch {}
        }
      }
      return data || cachedReferenceData;
    } catch (err) {
      logSafeError('fetchReferenceData', err);
      return cachedReferenceData;
    } finally {
      inFlightReferenceDataPromise = null;
    }
  })();

  return inFlightReferenceDataPromise;
}

export async function fetchTasks(
  holeId?: number | null,
  sectionId?: number | null,
  scheduledDate?: string | null
): Promise<HomeTaskUi[]> {
  const authHeader = getAuthHeader();
  let url: string;
  if (scheduledDate) {
    const hParam = (holeId !== undefined && holeId !== null) ? String(holeId) : '';
    const sParam = (sectionId !== undefined && sectionId !== null) ? String(sectionId) : '';
    url = `${BASE_URL}/Task?holeId=${hParam}&sectionId=${sParam}&scheduledDate=${encodeURIComponent(scheduledDate)}`;
  } else {
    const hParam = (holeId !== undefined && holeId !== null) ? holeId : 'null';
    const sParam = (sectionId !== undefined && sectionId !== null) ? sectionId : 'null';
    url = `${BASE_URL}/Task?holeId=${hParam}&sectionId=${sParam}`;
  }

  const response = await axios.get<TaskListApiResponse>(url, {
    headers: {
      'Authorization': authHeader,
      'Content-Type': 'application/json'
    }
  });

  const rawData: any = response.data?.data || response.data;
  const items: any[] = Array.isArray(rawData?.taskdataList)
    ? rawData.taskdataList
    : (Array.isArray(rawData) ? rawData : []);

  return items.map((item, idx) => {
    const logs: any[] = item.taskLogs || [];
    const latestLog = logs.length > 0 ? [...logs].sort((a, b) => (b.taskLogId || 0) - (a.taskLogId || 0))[0] : null;
    const taskMedias: any[] = latestLog?.taskMedias || [];
    const imageUrl = taskMedias.length > 0 ? taskMedias[0]?.imageUrl : item.imageUrl;

    const logId = latestLog?.taskLogId || item.taskLogId || (typeof item.id === 'number' ? item.id : parseInt(String(item.id || idx), 10));
    const statusId = latestLog?.statusId;
    const isCompleted = statusId === 18 || !!item.isCompleted;

    const latVal = item.latitude != null ? (typeof item.latitude === 'number' ? item.latitude : parseFloat(String(item.latitude))) : undefined;
    const lngVal = item.longitude != null ? (typeof item.longitude === 'number' ? item.longitude : parseFloat(String(item.longitude))) : undefined;

    const refSecDesc = item.sectionId != null
      ? getCachedReferenceData()?.section?.find(s => s.id === item.sectionId)?.description
      : undefined;

    return {
      id: String(item.id ?? logId ?? idx),
      taskLogId: logId || null,
      holeId: item.holeId,
      holeDescription: item.holeDescription || '',
      sectionId: item.sectionId ?? undefined,
      sectionDescription: item.sectionDescription || refSecDesc || undefined,
      areaId: item.areaId ?? undefined,
      taskCategoryId: item.taskCategoryId,
      taskCategoryDescription: item.taskCategoryDescription || '',
      description: item.description || '',
      recommendation: item.recommendation || '',
      statusDescription: latestLog?.statusDescription || item.statusDescription || getStatusLabel(statusId),
      expectedCompletionDate: item.expectedCompletionDate || undefined,
      scheduledDate: item.scheduledDate || undefined,
      labourHours: item.labourHours ?? 0,
      imageUrl: imageUrl || undefined,
      isCompleted,
      isUrgent: item.isUrgent === true || item.isUrgent === 1,
      type: mapCategoryToTaskType(item.taskCategoryDescription),
      latitude: (latVal && !isNaN(latVal) && latVal !== 0) ? latVal : undefined,
      longitude: (lngVal && !isNaN(lngVal) && lngVal !== 0) ? lngVal : undefined,
      parentTaskId: item.parentTaskId ?? null,
      isRepeat: item.isRepeat ?? null,
      repeatTypeId: item.repeatTypeId ?? null,
      repeatTypeDescription: item.repeatTypeDescription ?? null,
      repeatStartDate: item.repeatStartDate ?? null,
      repeatEndDate: item.repeatEndDate ?? null,
      updateSeries: item.updateSeries ?? false,
      isRecurringSeries: item.isRecurringSeries ?? false,
      canExpand: item.canExpand ?? false,
      childTaskCount: item.childTaskCount ?? 0,
      latestCompletedScheduleDate: item.latestCompletedScheduleDate ?? null,
      createdBy: item.createdBy || item.CreatedBy || item.created_by || item.senderUserId || item.sender_user_id || item.assignedBy || item.AssignedBy || undefined,
      assignedUserMobileNumber:
        latestLog?.userMobileNumber !== undefined && latestLog?.userMobileNumber !== null && String(latestLog.userMobileNumber).trim()
          ? String(latestLog.userMobileNumber).trim()
          : undefined,
      assignedTo: item.assignedTo || item.AssignedTo || item.assigned_to || item.receiverUserId || item.receiver_user_id || item.userId || undefined,
      senderUserId: item.createdBy || item.CreatedBy || item.created_by || item.senderUserId || item.sender_user_id || undefined,
      assignedUserId:
        latestLog?.userId !== undefined && latestLog?.userId !== null && Number.isFinite(Number(latestLog.userId))
          ? Number(latestLog.userId)
          : undefined
    };
  });
}

export async function fetchTasksByScheduledDate(
  scheduledDate: string,
  holeId?: number | null,
  sectionId?: number | null
): Promise<HomeTaskUi[]> {
  return fetchTasks(holeId, sectionId, scheduledDate);
}

export async function completeTaskApi(task: HomeTaskUi): Promise<boolean> {
  const authHeader = getAuthHeader();
  const session = getStoredSession();
  if (!session || !session.userId || session.userPrimaryKey === undefined) {
    throw new Error('Authentication required: user session is invalid.');
  }
  if (!task || !task.id) {
    throw new Error('Task completion error: invalid Task ID.');
  }

  // TaskLogs[].UserId is the user's mobile number. Only the assignee can mark a task done,
  // so the assignee's mobile is the logged-in user's; fall back to a mobile login id.
  const loginId = (session.userId || '').trim();
  const mobile = task.assignedUserMobileNumber || (/^\+?\d{6,15}$/.test(loginId) ? loginId : '');
  const userId = mobile ? Number(mobile.replace(/\D/g, '')) : NaN;
  if (!Number.isFinite(userId) || userId <= 0) {
    throw new Error('Could not find your mobile number for this task. Please refresh and try again.');
  }
  const taskId = parseInt(task.id, 10);
  const taskLogId = task.taskLogId ? (typeof task.taskLogId === 'number' ? task.taskLogId : parseInt(String(task.taskLogId), 10)) : taskId;

  const payload = {
    Id: taskId,
    HoleId: task.holeId,
    SectionId: task.sectionId ?? null,
    LabourHours: task.labourHours ?? 0.0,
    TaskCategoryId: task.taskCategoryId || 1,
    Description: task.description || '',
    Recommendation: task.recommendation || '',
    ExpectedCompletionDate: task.expectedCompletionDate || null,
    ScheduledDate: task.scheduledDate || task.expectedCompletionDate || null,
    IsUrgent: Boolean(task.isUrgent),
    IsUpdate: true,
    Latitude: task.latitude ?? null,
    Longitude: task.longitude ?? null,
    TaskLogs: [
      {
        TaskLogId: taskLogId,
        StatusId: 18, // MARK_AS_DONE = 18
        UserId: userId,
        AssignedByUSerId: userId,
        IsUpdate: true
      }
    ]
  };

  const response = await axios.post(`${BASE_URL}/Task`, payload, {
    headers: {
      'Authorization': authHeader,
      'Content-Type': 'application/json'
    }
  });

  return (
    response.data?.status === 1 ||
    response.data?.data?.status === 200 ||
    response.data?.data?.result?.taskID > 0 ||
    response.status === 200
  );
}

export async function uploadTaskMediaApi(taskLogId: number, imageFile: File): Promise<boolean> {
  const fileToUpload = await compressImage(imageFile).catch(() => imageFile);
  const authHeader = getAuthHeader();
  const session = getStoredSession();
  if (!session || !session.userId) {
    throw new Error('Upload error: user session is invalid.');
  }
  const userId = session.userId;

  const formData = new FormData();
  formData.append('TaskLogId', String(taskLogId));
  formData.append('UserId', userId);
  formData.append('file', fileToUpload);

  const headers: Record<string, string> = {};
  if (authHeader) {
    headers['Authorization'] = authHeader;
  }

  const response = await axios.post(`${BASE_URL}/TaskMedia`, formData, { headers });

  return response.data?.status === 1 || response.data?.data?.isValid === true || response.status === 200;
}

const l1KmlCache = new Map<number, Map<number, LatLng[]>>();
const holeSectionCache = new Map<number, Array<{ id: number; description: string }>>();
const inFlightHoleBoundariesPromises = new Map<number, Promise<PlotBoundary[]>>();
const inFlightHoleSectionsPromises = new Map<number, Promise<Array<{ id: number; description: string }>>>();
const kmlTextCache = new Map<string, string>();

export function getCachedHoleSections(holeId: number): Array<{ id: number; description: string }> | undefined {
  ensureEnvironmentCacheSync();
  return holeSectionCache.get(holeId);
}

export async function fetchHoleSections(holeId: number): Promise<Array<{ id: number; description: string }>> {
  ensureEnvironmentCacheSync();
  if (holeSectionCache.has(holeId)) {
    return holeSectionCache.get(holeId)!;
  }
  if (inFlightHoleSectionsPromises.has(holeId)) {
    return inFlightHoleSectionsPromises.get(holeId)!;
  }

  const promise = (async () => {
    try {
      const url = `${BASE_URL}/HoleArea?holeId=${holeId}`;
      const authHeader = getAuthHeader();
      const response = await axios.get<HoleAreaResponse>(url, {
        headers: { 'Authorization': authHeader }
      });
      if (response.data && response.data.data) {
        const items = response.data.data;
        const holeSections = items
          .map(item => ({ id: item.sectionId, description: item.sectionDescription || '' }))
          .filter(it => it.id != null);
        if (holeSections.length > 0) {
          holeSectionCache.set(holeId, holeSections);
          return holeSections;
        }
      }
    } catch {
      // ignore
    } finally {
      inFlightHoleSectionsPromises.delete(holeId);
    }
    return [];
  })();

  inFlightHoleSectionsPromises.set(holeId, promise);
  return promise;
}

export async function getHoleSectionIds(holeId: number): Promise<number[]> {
  const sections = await fetchHoleSections(holeId);
  return sections.map(s => s.id);
}

const ALLOWED_KML_HOSTS = [
  'golf-course-kharghar-valley.s3.ap-south-1.amazonaws.com',
  'golf-course.s3.ap-south-1.amazonaws.com'
];

function isAllowedKmlHost(urlStr: string): boolean {
  try {
    const u = new URL(urlStr, typeof window !== 'undefined' ? window.location.origin : 'http://localhost');
    if (typeof window !== 'undefined' && u.origin === window.location.origin) return true;
    return (
      ALLOWED_KML_HOSTS.includes(u.hostname) ||
      u.hostname.endsWith('.amazonaws.com') ||
      u.hostname.endsWith('.agreeta.com') ||
      u.hostname.includes('s3')
    );
  } catch {
    return false;
  }
}

function boundariesToPolygonMap(boundaries: PlotBoundary[]): Map<number, LatLng[]> {
  const map = new Map<number, LatLng[]>();
  boundaries.forEach(b => {
    if (!map.has(b.sectionId) && b.paths && b.paths.length > 0) {
      map.set(b.sectionId, b.paths);
    }
  });
  return map;
}

export function getCachedHoleAreaBoundaries(holeId: number): PlotBoundary[] | undefined {
  const apiBase = ensureEnvironmentCacheSync();
  if (l1HoleBoundariesCache.has(holeId)) {
    return l1HoleBoundariesCache.get(holeId)!;
  }

  const storageKey = `gs_boundaries_${CACHE_VERSION}:${apiBase}:${holeId}`;
  if (typeof localStorage !== 'undefined') {
    try {
      const raw = localStorage.getItem(storageKey);
      if (raw) {
        const parsed: PlotBoundary[] = JSON.parse(raw);
        if (Array.isArray(parsed) && parsed.length > 0) {
          l1HoleBoundariesCache.set(holeId, parsed);
          l1KmlCache.set(holeId, boundariesToPolygonMap(parsed));
          return parsed;
        }
      }
    } catch {
      // ignore
    }
  }

  return undefined;
}

export function getCachedHoleAreaPolygons(holeId: number): Map<number, LatLng[]> | undefined {
  ensureEnvironmentCacheSync();
  if (l1KmlCache.has(holeId)) {
    return l1KmlCache.get(holeId)!;
  }
  const boundaries = getCachedHoleAreaBoundaries(holeId);
  if (boundaries && boundaries.length > 0) {
    const map = boundariesToPolygonMap(boundaries);
    l1KmlCache.set(holeId, map);
    return map;
  }
  return undefined;
}

async function downloadKmlText(rawKmlUrl: string): Promise<string | undefined> {
  if (kmlTextCache.has(rawKmlUrl)) {
    return kmlTextCache.get(rawKmlUrl)!;
  }

  const kmlProxyUrl = `/api/kml-proxy?url=${encodeURIComponent(rawKmlUrl)}`;
  let kmlText: string | undefined;

  // Attempt 1: Proxy route (bypasses S3 CORS restrictions consistently across devices)
  try {
    const kmlRes = await fetch(kmlProxyUrl);
    if (kmlRes.ok) {
      kmlText = await kmlRes.text();
    }
  } catch {
    // fallback below
  }

  // Attempt 2: Direct S3 URL fetch (matching GOLF-Master 1 map.js)
  if (!kmlText) {
    try {
      const rawRes = await fetch(rawKmlUrl);
      if (rawRes.ok) {
        kmlText = await rawRes.text();
      }
    } catch {
      // fallback below
    }
  }

  // Attempt 3: Retry proxy once on transient mobile network drop
  if (!kmlText) {
    try {
      await new Promise(r => setTimeout(r, 300));
      const retryRes = await fetch(kmlProxyUrl);
      if (retryRes.ok) {
        kmlText = await retryRes.text();
      }
    } catch (retryErr) {
      logSafeError(`KML download for ${rawKmlUrl}`, retryErr);
    }
  }

  if (kmlText && kmlText.includes('<')) {
    kmlTextCache.set(rawKmlUrl, kmlText);
    return kmlText;
  }
  return undefined;
}

/**
 * Fetches all KML boundaries for a hole, preserving every Placemark polygon per section
 * in deterministic order matching GOLF-Master 1 `loadHoleData` in `static/js/map.js`.
 */
export async function fetchHoleAreaBoundaries(holeId: number): Promise<PlotBoundary[]> {
  const apiBase = ensureEnvironmentCacheSync();
  if (sessionFetchedHoles.has(holeId) && l1HoleBoundariesCache.has(holeId)) {
    return l1HoleBoundariesCache.get(holeId)!;
  }

  if (inFlightHoleBoundariesPromises.has(holeId)) {
    return inFlightHoleBoundariesPromises.get(holeId)!;
  }

  const promise = (async () => {
    const plotBoundaries: PlotBoundary[] = [];
    let allKmlsLoaded = true;

    try {
      const url = `${BASE_URL}/HoleArea?holeId=${holeId}`;
      const authHeader = getAuthHeader();
      const response = await axios.get<HoleAreaResponse>(url, {
        headers: {
          'Authorization': authHeader
        },
        timeout: 30000
      });

      if (response.data && Array.isArray(response.data.data)) {
        const items = response.data.data;
        const holeSections = items
          .map(item => ({ id: Number(item.sectionId), description: item.sectionDescription || '' }))
          .filter(it => !Number.isNaN(it.id));
        if (holeSections.length > 0) {
          holeSectionCache.set(holeId, holeSections);
        }

        const filteredAreas = items.filter(area => area.kmlData && area.kmlData.kmlUrl);

        const areaResults = await Promise.all(
          filteredAreas.map(async (area) => {
            const rawKmlUrl = area.kmlData!.kmlUrl;
            if (!isAllowedKmlHost(rawKmlUrl)) {
              logSafeError('fetchHoleAreaBoundaries', new Error(`Untrusted KML host rejected: ${rawKmlUrl}`));
              allKmlsLoaded = false;
              return null;
            }

            const kmlText = await downloadKmlText(rawKmlUrl);
            if (!kmlText) {
              allKmlsLoaded = false;
              return null;
            }

            const placemarks = parseKMLWithMetadata(kmlText);
            if (placemarks.length === 0) {
              allKmlsLoaded = false;
              return null;
            }

            return {
              sectionId: Number(area.sectionId),
              sectionDescription: area.sectionDescription || '',
              placemarks
            };
          })
        );

        // Assemble boundaries in deterministic order matching filteredAreas
        for (const res of areaResults) {
          if (!res) continue;
          for (const pm of res.placemarks) {
            plotBoundaries.push({
              holeId: Number(holeId),
              sectionId: res.sectionId,
              sectionDescription: res.sectionDescription,
              coords: pm.coordinates,
              paths: pm.paths
            });
          }
        }
      }
    } catch (err) {
      allKmlsLoaded = false;
      logSafeError(`fetchHoleAreaBoundaries (holeId: ${holeId})`, err);
    } finally {
      inFlightHoleBoundariesPromises.delete(holeId);
    }

    if (plotBoundaries.length > 0) {
      l1HoleBoundariesCache.set(holeId, plotBoundaries);
      l1KmlCache.set(holeId, boundariesToPolygonMap(plotBoundaries));

      // Only persist to storage if every KML area loaded cleanly (never cache partial hole KMLs)
      if (allKmlsLoaded) {
        sessionFetchedHoles.add(holeId);
        const storageKey = `gs_boundaries_${CACHE_VERSION}:${apiBase}:${holeId}`;
        const serializable = plotBoundaries.map(b => ({
          holeId: b.holeId,
          sectionId: b.sectionId,
          sectionDescription: b.sectionDescription,
          coords: b.coords,
          paths: b.paths
        }));
        const jsonStr = JSON.stringify(serializable);
        if (typeof localStorage !== 'undefined') {
          try { localStorage.setItem(storageKey, jsonStr); } catch {}
        }
      }
      return plotBoundaries;
    }

    return getCachedHoleAreaBoundaries(holeId) || [];
  })();

  inFlightHoleBoundariesPromises.set(holeId, promise);
  return promise;
}

export async function fetchHoleAreaPolygons(holeId: number): Promise<Map<number, LatLng[]>> {
  const boundaries = await fetchHoleAreaBoundaries(holeId);
  return boundariesToPolygonMap(boundaries);
}

const inFlightDatesPromises = new Map<string, Promise<string[]>>();
const inFlightPointsPromises = new Map<string, Promise<SatelliteGridItem[]>>();

export function getCachedSatelliteDates(
  holeId: number,
  _sectionId: number | number[] | null,
  satelliteAnalysisId: number
): string[] | undefined {
  const apiBase = ensureEnvironmentCacheSync();
  const exactKey = `${apiBase}:dates:${satelliteAnalysisId}:${holeId}`;
  const exact = l1DatesCache.get(exactKey);
  if (exact && exact.length > 0) return exact;

  // Fallback to all-holes prefetch key (holeId=0), matching GOLF-Master 1
  if (holeId !== 0) {
    const prefetchKey = `${apiBase}:dates:${satelliteAnalysisId}:0`;
    const prefetched = l1DatesCache.get(prefetchKey);
    if (prefetched && prefetched.length > 0) return prefetched;
  }
  return undefined;
}

export function getCachedSatelliteGridData(
  holeId: number,
  _sectionId: number | number[] | null,
  dateStr: string,
  satelliteAnalysisId: number
): SatelliteGridItem[] | undefined {
  const apiBase = ensureEnvironmentCacheSync();
  const exactKey = `${apiBase}:points:${satelliteAnalysisId}:${dateStr}:0:${holeId}`;
  const exact = l1PointsCache.get(exactKey);
  if (exact && exact.length > 0) return exact;

  // Fallback to all-holes prefetch key (holeId=0, sectionId=0), matching GOLF-Master 1
  if (holeId !== 0) {
    const prefetchKey = `${apiBase}:points:${satelliteAnalysisId}:${dateStr}:0:0`;
    const prefetched = l1PointsCache.get(prefetchKey);
    if (prefetched && prefetched.length > 0) return prefetched;
  }
  return undefined;
}

/**
 * Fetches available satellite dates for a hole and analysis type using `sectionId=0`,
 * matching GOLF-Master 1 `refreshSatelliteDates()` in `static/js/classification.js`.
 */
export async function fetchSatelliteDates(
  holeId: number,
  _sectionId: number | number[] | null,
  satelliteAnalysisId: number,
  _knownSectionIds?: number[]
): Promise<string[]> {
  if (!satelliteAnalysisId) return [];
  const apiBase = ensureEnvironmentCacheSync();
  const cacheKey = `${apiBase}:dates:${satelliteAnalysisId}:${holeId}`;
  const prefetchKey = `${apiBase}:dates:${satelliteAnalysisId}:0`;

  if (l1DatesCache.has(cacheKey) && l1DatesCache.get(cacheKey)!.length > 0) {
    return l1DatesCache.get(cacheKey)!;
  }
  if (holeId !== 0 && l1DatesCache.has(prefetchKey) && l1DatesCache.get(prefetchKey)!.length > 0) {
    const dates = l1DatesCache.get(prefetchKey)!;
    l1DatesCache.set(cacheKey, dates);
    return dates;
  }

  if (inFlightDatesPromises.has(cacheKey)) {
    return inFlightDatesPromises.get(cacheKey)!;
  }

  const promise = (async () => {
    for (let attempt = 0; attempt < 2; attempt++) {
      try {
        const authHeader = getAuthHeader();
        const url = `${BASE_URL}/HoleArea?holeId=${holeId}&sectionId=0&satelliteAnalysisId=${satelliteAnalysisId}`;
        const response = await axios.get<SatelliteDatesResponse>(url, {
          headers: { 'Authorization': authHeader },
          timeout: 30000
        });

        const rawData: any = response.data?.data || response.data;
        const datesList: any[] =
          rawData?.['satellite Dates'] ||
          rawData?.satelliteDates ||
          (Array.isArray(rawData) ? rawData : []);

        const dates: string[] = [];
        datesList.forEach(item => {
          if (item && item.date) {
            const dStr = String(item.date).split('T')[0];
            if (dStr && !dates.includes(dStr)) {
              dates.push(dStr);
            }
          }
        });

        if (dates.length > 0) {
          l1DatesCache.set(cacheKey, dates);
        }

        return dates;
      } catch (err) {
        if (attempt === 0) {
          await new Promise(r => setTimeout(r, 400));
          continue;
        }
        logSafeError('fetchSatelliteDates', err);
        return [];
      }
    }
    return [];
  })().finally(() => {
    inFlightDatesPromises.delete(cacheKey);
  });

  inFlightDatesPromises.set(cacheKey, promise);
  return promise;
}

/**
 * Fetches satellite analysis point data for a hole, date, and analysis type using `sectionId=0`,
 * matching GOLF-Master 1 `fetchAndDisplaySatelliteData(date, "0")` in `static/js/classification.js`.
 */
export async function fetchSatelliteGridData(
  holeId: number,
  _sectionId: number | number[] | null,
  dateStr: string,
  satelliteAnalysisId: number,
  _knownSectionIds?: number[]
): Promise<SatelliteGridItem[]> {
  if (!satelliteAnalysisId || !dateStr) return [];
  const apiBase = ensureEnvironmentCacheSync();
  const cacheKey = `${apiBase}:points:${satelliteAnalysisId}:${dateStr}:0:${holeId}`;
  const prefetchKey = `${apiBase}:points:${satelliteAnalysisId}:${dateStr}:0:0`;

  if (l1PointsCache.has(cacheKey) && l1PointsCache.get(cacheKey)!.length > 0) {
    return l1PointsCache.get(cacheKey)!;
  }
  if (holeId !== 0 && l1PointsCache.has(prefetchKey) && l1PointsCache.get(prefetchKey)!.length > 0) {
    const pts = l1PointsCache.get(prefetchKey)!;
    l1PointsCache.set(cacheKey, pts);
    return pts;
  }

  if (inFlightPointsPromises.has(cacheKey)) {
    return inFlightPointsPromises.get(cacheKey)!;
  }

  const promise = (async () => {
    for (let attempt = 0; attempt < 2; attempt++) {
      try {
        const authHeader = getAuthHeader();
        const url = `${BASE_URL}/HoleArea?holeId=${holeId}&sectionId=0&SSMADate=${encodeURIComponent(dateStr)}&satelliteAnalysisId=${satelliteAnalysisId}`;
        const response = await axios.get<SatelliteGridResponse>(url, {
          headers: { 'Authorization': authHeader },
          timeout: 30000
        });

        const rawData: any = response.data?.data || response.data;
        const items: any[] =
          rawData?.['satellite Analysis Details'] ||
          rawData?.['satellite Dates'] ||
          rawData?.satellitePoints ||
          (Array.isArray(rawData) ? rawData : []);

        const allPoints: SatelliteGridItem[] = [];
        items.forEach((item: any) => {
          const lat = Number(item.latitude ?? item.Latitude ?? item.lat);
          const lng = Number(item.longitude ?? item.Longitude ?? item.lng);
          if (Number.isFinite(lat) && Number.isFinite(lng) && lat !== 0 && lng !== 0) {
            // Preserve the API's hole_id / section_id exactly as returned — do NOT override with
            // the query holeId. The dashboard stores points verbatim and relies on
            // booleanPointInPolygon (not the section key) as the final arbiter of which
            // boundary a point belongs to. Overriding would prevent the fallback bucket
            // lookups in generateDashboardGrid from finding points that the API tagged as 0.
            const rawHoleId = item.hole_id ?? item.holeId;
            const rawSectionId = item.section_id ?? item.sectionId;
            allPoints.push({
              hole_id: rawHoleId !== undefined && rawHoleId !== null ? Number(rawHoleId) : 0,
              section_id: rawSectionId !== undefined && rawSectionId !== null ? Number(rawSectionId) : 0,
              date: item.date,
              latitude: lat,
              longitude: lng,
              colour_code: item.colour_code ?? item.ColourCode ?? item.colourCode,
              colour_id: item.colour_id ?? item.colourId ?? item.ColourId
            });
          }
        });

        if (allPoints.length > 0) {
          l1PointsCache.set(cacheKey, allPoints);
        }

        return allPoints;
      } catch (err) {
        if (attempt === 0) {
          await new Promise(r => setTimeout(r, 400));
          continue;
        }
        logSafeError('fetchSatelliteGridData', err);
        return [];
      }
    }
    return [];
  })().finally(() => {
    inFlightPointsPromises.delete(cacheKey);
  });

  inFlightPointsPromises.set(cacheKey, promise);
  return promise;
}

/**
 * Background prefetch matching GOLF-Master 1 `prefetchSatelliteData` in `static/js/classification.js`:
 * fetches dates and the most recent date's points for `holeId=0&sectionId=0` so switching holes
 * or layers is instant without per-hole network round-trips.
 */
export async function prefetchSatelliteData(analysisIds: number[]): Promise<void> {
  if (!analysisIds || analysisIds.length === 0) return;
  await Promise.all(
    analysisIds.map(async (analysisId) => {
      if (!analysisId) return;
      try {
        const dates = await fetchSatelliteDates(0, null, analysisId);
        if (dates.length > 0) {
          await fetchSatelliteGridData(0, null, dates[0], analysisId).catch(() => {});
        }
      } catch {
        // silent background prefetch
      }
    })
  );
}

export function prefetchAdjacentHole(currentHoleId: number): void {
  const nextHoleId = (currentHoleId % 18) + 1;
  const schedule = typeof window !== 'undefined' && 'requestIdleCallback' in window
    ? (cb: () => void) => (window as any).requestIdleCallback(cb, { timeout: 3000 })
    : (cb: () => void) => setTimeout(cb, 1000);

  schedule(() => {
    if (!l1HoleBoundariesCache.has(nextHoleId)) {
      fetchHoleAreaBoundaries(nextHoleId).catch(() => {});
    }
  });
}

export interface NotificationItem {
  id: string;
  taskId?: string;
  title: string;
  description: string;
  holeDescription: string;
  operationType: string;
  timestamp: string;
  isHighlighted?: boolean;
  /** Read / unread state (notification_is_read in Firestore). Unread items are shown in green. */
  isRead?: boolean;
}

/** Normalises the API's read flag (true / "true" / 1) whatever casing the field arrives in. */
function parseIsRead(item: any): boolean {
  const raw =
    item?.isRead ?? item?.IsRead ?? item?.notificationIsRead ?? item?.NotificationIsRead ??
    item?.notification_is_read ?? item?.is_read ?? item?.read;
  return raw === true || raw === 1 || String(raw).toLowerCase() === 'true';
}

/** Marks one notification as read in the locally stored list and returns the updated list. */
export function markNotificationRead(id: string): NotificationItem[] {
  const updated = getLocalNotifications().map(n => (n.id === id ? { ...n, isRead: true } : n));
  saveLocalNotifications(updated);
  // Also sync read state to Firestore asynchronously
  markFirestoreNotificationRead(id).catch(() => {});
  return updated;
}

function getNotificationsStorageKey(): string {
  const session = getStoredSession();
  return session?.userId ? `gs:${session.userId}:notifications` : 'gs_pwa_notifications';
}

function getLocalNotifications(): NotificationItem[] {
  try {
    const raw = localStorage.getItem(getNotificationsStorageKey());
    if (raw) {
      const parsed = JSON.parse(raw);
      if (Array.isArray(parsed)) return parsed;
    }
  } catch (e) {
    logSafeError('reading local notifications', e);
  }
  return [];
}

export function saveLocalNotifications(list: NotificationItem[]): void {
  try {
    localStorage.setItem(getNotificationsStorageKey(), JSON.stringify(list));
  } catch (e) {
    logSafeError('saving local notifications', e);
  }
}

export function triggerSystemNotification(title: string, body: string): void {
  if (typeof window !== 'undefined' && 'Notification' in window) {
    if (Notification.permission === 'granted') {
      const options = {
        body,
        icon: '/logo.svg',
        badge: '/logo.svg',
        vibrate: [200, 100, 200]
      };
      if ('serviceWorker' in navigator && navigator.serviceWorker.ready) {
        navigator.serviceWorker.ready.then(reg => {
          reg.showNotification(title, options);
        }).catch(() => {
          try { new Notification(title, options); } catch {}
        });
      } else {
        try { new Notification(title, options); } catch {}
      }
    } else if (Notification.permission === 'default') {
      try { Notification.requestPermission(); } catch {}
    }
  }
}

export function addNewTaskNotification(task: HomeTaskUi): NotificationItem[] {
  const current = getLocalNotifications();
  const nowStr = new Date().toLocaleTimeString([], { hour: '2-digit', minute: '2-digit' }) + ' Today';
  const newNotif: NotificationItem = {
    id: `notif_${Date.now()}_${task.id}`,
    taskId: String(task.id),
    title: `New Task Assigned: ${task.taskCategoryDescription}`,
    description: task.description || task.recommendation || `Inspection task assigned for ${task.holeDescription}`,
    holeDescription: task.holeDescription || 'HOLE',
    operationType: (task.taskCategoryDescription || 'general').toLowerCase(),
    timestamp: nowStr,
    isHighlighted: true,
    isRead: false
  };

  const updated = [newNotif, ...current.map(n => ({ ...n, isHighlighted: false }))];
  saveLocalNotifications(updated);

  triggerSystemNotification(newNotif.title, `${newNotif.holeDescription}: ${newNotif.description}`);

  return updated;
}

export async function fetchNotificationsApi(): Promise<NotificationItem[]> {
  const localItems = getLocalNotifications();
  const session = getStoredSession();

  try {
    // 1. Fetch live notifications from Firestore
    const firestoreItems = await fetchFirestoreNotifications(session?.username);
    if (firestoreItems && firestoreItems.length > 0) {
      // Merge with any local items
      const merged = [...firestoreItems];
      localItems.forEach(local => {
        if (!merged.some(m => m.id === local.id || (m.title === local.title && m.description === local.description))) {
          merged.push({ ...local, isHighlighted: false });
        }
      });
      saveLocalNotifications(merged);
      return merged;
    }
  } catch (err) {
    logSafeError('fetchNotificationsApi (Firestore)', err);
  }

  // 2. Fallback: try upstream API if available
  try {
    const authHeader = getAuthHeader();
    if (session && session.userId) {
      const userId = session.userId;
      const response = await axios.get(`${BASE_URL}/Notification?userId=${userId}&receiverUserId=${userId}`, {
        headers: {
          'Authorization': authHeader
        }
      });

      const rawData: any = response.data?.data || response.data;
      const items: any[] = Array.isArray(rawData) ? rawData : (rawData?.notificationList || rawData?.notifications || []);

      if (items.length > 0) {
        const serverNotifs: NotificationItem[] = items.map((item, idx) => ({
          id: String(item.id || item.Id || idx),
          taskId: item.taskId != null ? String(item.taskId) : undefined,
          title: item.title || item.Title || 'Task Alert',
          description: item.message || item.Message || item.description || '',
          holeDescription: item.holeDescription || item.HoleDescription || 'HOLE',
          operationType: (item.operationType || item.OperationType || 'general').toLowerCase(),
          timestamp: item.createdDate || item.CreatedDate || new Date().toLocaleTimeString([], { hour: '2-digit', minute: '2-digit' }),
          isHighlighted: idx === 0,
          isRead: parseIsRead(item) || localItems.some(l => l.id === String(item.id || item.Id || idx) && l.isRead)
        }));

        const merged = [...serverNotifs];
        localItems.forEach(local => {
          if (!merged.some(m => m.title === local.title && m.description === local.description)) {
            merged.push({ ...local, isHighlighted: false });
          }
        });
        saveLocalNotifications(merged);
        return merged;
      }
    }
  } catch {
    // Upstream fallback endpoint failed or not supported
  }

  return localItems;
}

// Mowing directions can change from the dashboard at any time, so cached results expire.
const MOWING_CACHE_TTL_MS = 2 * 60 * 1000;
const l1MowingCache = new Map<string, { details: MowingDirectionDetail[]; at: number }>();

function readMowingCache(cacheKey: string): MowingDirectionDetail[] | undefined {
  const hit = l1MowingCache.get(cacheKey);
  if (!hit) return undefined;
  if (Date.now() - hit.at > MOWING_CACHE_TTL_MS) {
    l1MowingCache.delete(cacheKey);
    return undefined;
  }
  return hit.details;
}
const inFlightMowingPromises = new Map<string, Promise<MowingDirectionDetail[]>>();

export function getCachedMowingDirections(
  holeId: number,
  sectionId?: number | null,
  mowingDate?: string
): MowingDirectionDetail[] | undefined {
  const dateParam = mowingDate || new Date().toISOString().split('T')[0];
  const cacheKey = `mow_${holeId}_${sectionId ?? 'all'}_${dateParam}`;
  return readMowingCache(cacheKey);
}

/**
 * GET that retries on 429 Too Many Requests (server or Lambda throttling), waiting for
 * Retry-After when given, otherwise 0.5 s then 1.5 s.
 */
async function getWithRetryOn429<T = any>(url: string, config: Record<string, any>, retries = 2): Promise<any> {
  for (let attempt = 0; ; attempt++) {
    try {
      return await axios.get<T>(url, config);
    } catch (err: any) {
      if (err?.response?.status !== 429 || attempt >= retries) throw err;
      const retryAfterSec = Number(err.response.headers?.['retry-after']);
      const waitMs = Number.isFinite(retryAfterSec) && retryAfterSec > 0
        ? Math.min(retryAfterSec * 1000, 5000)
        : 500 * Math.pow(3, attempt);
      await new Promise(resolve => setTimeout(resolve, waitMs));
    }
  }
}

/**
 * Fetches mowing directions for a hole and section on a specific date.
 * Matches Android TaskApiService.kt: @GET("api/Mowing/") query holeId, sectionId, mowingDate.
 */
export async function fetchMowingDirections(
  holeId: number,
  sectionId?: number | null,
  mowingDate?: string
): Promise<MowingDirectionDetail[]> {
  const dateParam = mowingDate || new Date().toISOString().split('T')[0];
  const cacheKey = `mow_${holeId}_${sectionId ?? 'all'}_${dateParam}`;

  const cached = readMowingCache(cacheKey);
  if (cached) {
    return cached;
  }

  if (inFlightMowingPromises.has(cacheKey)) {
    return inFlightMowingPromises.get(cacheKey)!;
  }

  const promise = (async () => {
    try {
      const authHeader = getAuthHeader();

      const params: Record<string, string | number> = {
        holeId,
        mowingDate: dateParam
      };
      if (sectionId !== undefined && sectionId !== null) {
        params.sectionId = sectionId;
      }

      const queryString = Object.entries(params)
        .map(([k, v]) => `${k}=${encodeURIComponent(String(v))}`)
        .join('&');

      let response: any;
      try {
        // Primary: Android TaskApiService.kt uses @GET("api/Mowing/")
        response = await getWithRetryOn429(`${BASE_URL}/Mowing/?${queryString}`, {
          headers: { 'Authorization': authHeader },
          timeout: 8000
        });
      } catch (err: any) {
        if (err?.response?.status === 404 || err?.response?.status === 405 || !err?.response) {
          response = await getWithRetryOn429(`${BASE_URL}/Mowing?${queryString}`, {
            headers: { 'Authorization': authHeader },
            timeout: 8000
          });
        } else {
          throw err;
        }
      }

      const body = response?.data;
      if (!body) return [];

      const isSuccess = body.status === 1 || body.Status === 1 || response.status === 200;
      const rawData = body.data || body.Data || body;

      if (isSuccess && rawData) {
        const rawList =
          rawData.mowingDirectionDetails ||
          rawData.MowingDirectionDetails ||
          rawData.mowingDetails ||
          rawData.MowingDetails ||
          (Array.isArray(rawData) ? rawData : []);

        if (Array.isArray(rawList)) {
          const toNum = (v: any): number | undefined =>
            v !== null && v !== undefined && v !== '' && Number.isFinite(Number(v)) ? Number(v) : undefined;
          const allEntries: MowingDirectionDetail[] = rawList
            .filter((d: any) => d && (d.mowingDirection || d.MowingDirection || d.direction || d.Direction))
            .map((d: any) => ({
              id: toNum(d.id ?? d.Id ?? d.mowingId ?? d.MowingId),
              mowingDetailId: toNum(d.mowingDetailId ?? d.MowingDetailId),
              mowingDate: d.mowingDate || d.MowingDate || d.date || d.Date || '',
              hole: d.hole || d.Hole || d.holeDescription || d.HoleDescription || '',
              section: d.section || d.Section || d.sectionDescription || d.SectionDescription || '',
              mowingType: d.mowingType || d.MowingType || '',
              mowingDirection: d.mowingDirection || d.MowingDirection || d.direction || d.Direction || ''
            }));

          // The API keeps every earlier save; only the newest entry per section is current.
          const details = latestEntryPerSection(allEntries);

          // Cache empty results too, so sections with no mowing entry are not re-requested
          // on every reload (expires with MOWING_CACHE_TTL_MS like any other result).
          l1MowingCache.set(cacheKey, { details, at: Date.now() });
          return details;
        }
      }
      return [];
    } catch (err) {
      logSafeError('fetchMowingDirections', err);
      return [];
    } finally {
      inFlightMowingPromises.delete(cacheKey);
    }
  })();

  inFlightMowingPromises.set(cacheKey, promise);
  return promise;
}

/**
 * Fetches mowing directions in parallel for each section on a hole,
 * returning a map keyed by sectionId, exactly matching Android TaskViewModel.kt.
 */
export async function fetchMowingDirectionsSectionWise(
  holeId: number,
  sectionIds: number[],
  date: string,
  rawSections?: Array<{ id: number; description: string }>
): Promise<Map<number, MowingDirectionDetail[]>> {
  const bySection = new Map<number, MowingDirectionDetail[]>();
  let distinctIds = Array.from(new Set(sectionIds)).filter(id => id != null && !isNaN(id));

  // If sectionIds is empty, dynamically retrieve hole sections from cache or API
  if (distinctIds.length === 0) {
    const holeSecs = await fetchHoleSections(holeId);
    if (holeSecs.length > 0) {
      distinctIds = holeSecs.map(s => s.id);
    }
  }

  // 1. Hole-level mowing directions (sectionId omitted) are only a fallback for when the hole's
  // sections are unknown. The Web API rejects api/Mowing without a sectionId (405 Method Not
  // Allowed), so when we have section ids we go straight to the per-section calls below.
  try {
    const holeWideDetails = distinctIds.length === 0
      ? await fetchMowingDirections(holeId, null, date)
      : [];
    if (holeWideDetails && holeWideDetails.length > 0) {
      const holeSecs = holeSectionCache.get(holeId) || [];
      holeWideDetails.forEach(d => {
        const secDesc = (d.section || '').trim().toLowerCase();
        if (!secDesc) return;

        // A. Match against rawSections
        if (rawSections && rawSections.length > 0) {
          const match = rawSections.find(s => {
            const desc = s.description.trim().toLowerCase();
            return desc === secDesc || desc.startsWith(secDesc) || secDesc.startsWith(desc);
          });
          if (match) {
            const list = bySection.get(match.id) || [];
            if (!list.some(m => m.mowingDirection === d.mowingDirection && m.mowingType === d.mowingType)) {
              list.push(d);
            }
            bySection.set(match.id, list);
          }
        }

        // B. Match against distinctIds (the hole's actual sections and polygon IDs)
        distinctIds.forEach(sId => {
          const sDesc = (holeSecs.find(h => h.id === sId)?.description ||
                         rawSections?.find(r => r.id === sId)?.description || '').trim().toLowerCase();
          if (sDesc && (sDesc === secDesc || sDesc.startsWith(secDesc) || secDesc.startsWith(sDesc))) {
            const list = bySection.get(sId) || [];
            if (!list.some(m => m.mowingDirection === d.mowingDirection && m.mowingType === d.mowingType)) {
              list.push(d);
            }
            bySection.set(sId, list);
          }
        });
      });
    }
  } catch {
    // ignore
  }

  if (distinctIds.length === 0) {
    return bySection;
  }

  // 2. Fetch mowing directions for each section on the hole (matching Android TaskViewModel.kt),
  // at most 2 requests at a time so a hole with many sections does not trigger 429 throttling.
  const MOWING_CONCURRENCY = 2;
  const results: Array<{ secId: number; details: MowingDirectionDetail[] }> = [];
  for (let i = 0; i < distinctIds.length; i += MOWING_CONCURRENCY) {
    const batch = await Promise.all(
      distinctIds.slice(i, i + MOWING_CONCURRENCY).map(async (secId) => {
        try {
          const details = await fetchMowingDirections(holeId, secId, date);
          return { secId, details };
        } catch {
          return { secId, details: [] as MowingDirectionDetail[] };
        }
      })
    );
    results.push(...batch);
  }

  results.forEach(({ secId, details }) => {
    if (details && details.length > 0) {
      const existing = bySection.get(secId) || [];
      const merged = [...existing];
      details.forEach(d => {
        if (!merged.some(m => m.mowingDirection === d.mowingDirection && m.mowingType === d.mowingType)) {
          merged.push(d);
        }
      });
      bySection.set(secId, merged);
    } else if (!bySection.has(secId)) {
      bySection.set(secId, []);
    }
  });

  return bySection;
}

