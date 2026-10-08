import axios from 'axios';
import type { TaskListApiResponse, HomeTaskUi, TaskType } from '../types/task';
import type { HoleAreaResponse, LatLng, SatelliteDatesResponse, SatelliteGridResponse, SatelliteGridItem, ReferenceDataResponse, MowingDirectionDetail } from '../types/hole';
import { parseKMLCoordinates } from '../utils/kmlParser';
import { compressImage } from '../utils/imageUtils';
import { getStoredSession } from './authService';
import { makeBasicAuthHeader } from '../utils/crypto';
import { logSafeError } from '../utils/logger';

// Always use local proxies to prevent CORS issues
const BASE_URL = '/api';

// Attach target API base header dynamically (supports Kharghar Dev & Pune Dev per user session)
axios.interceptors.request.use((config) => {
  const session = getStoredSession();
  const url = config.url || '';
  // Only attach X-Target-Api-Base to internal /api calls, NEVER to external third-party APIs
  if (session?.apiBaseUrl && (url.startsWith('/api') || (url.startsWith('/') && !url.startsWith('//'))) && !url.startsWith('/api/weather')) {
    config.headers['X-Target-Api-Base'] = session.apiBaseUrl;
  }
  return config;
});

// L1 In-Memory Cache Maps
const l1DatesCache = new Map<string, string[]>();
const l1PointsCache = new Map<string, SatelliteGridItem[]>();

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

export async function fetchReferenceData(): Promise<ReferenceDataResponse['data'] | undefined> {
  try {
    const url = `${BASE_URL}/ReferenceData`;
    const authHeader = getAuthHeader();
    const response = await axios.get<ReferenceDataResponse>(url, {
      headers: {
        'Authorization': authHeader
      }
    });

    return response.data?.data;
  } catch (err) {
    logSafeError('fetchReferenceData', err);
    return undefined;
  }
}

export async function fetchTasks(holeId?: number | null, sectionId?: number | null): Promise<HomeTaskUi[]> {
  const authHeader = getAuthHeader();
  const hParam = (holeId !== undefined && holeId !== null) ? holeId : 'null';
  const sParam = (sectionId !== undefined && sectionId !== null) ? sectionId : 'null';
  const response = await axios.get<TaskListApiResponse>(`${BASE_URL}/Task?holeId=${hParam}&sectionId=${sParam}`, {
    headers: {
      'Authorization': authHeader,
      'Content-Type': 'application/json'
    }
  });

  const rawData: any = response.data?.data || response.data;
  const items: any[] = rawData?.taskdataList || (Array.isArray(rawData) ? rawData : []);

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

    return {
      id: String(item.id || logId || idx),
      taskLogId: logId || null,
      holeId: item.holeId || 1,
      holeDescription: item.holeDescription || `Hole_${String(item.holeId || 1).padStart(2, '0')}`,
      sectionId: item.sectionId || undefined,
      sectionDescription: item.sectionDescription || undefined,
      taskCategoryId: item.taskCategoryId || 1,
      taskCategoryDescription: item.taskCategoryDescription || 'Task',
      description: item.description || item.taskCategoryDescription || 'Task Item',
      recommendation: item.recommendation || 'No recommendation provided.',
      statusDescription: getStatusLabel(statusId, item.statusDescription),
      expectedCompletionDate: item.expectedCompletionDate,
      scheduledDate: item.scheduledDate || undefined,
      labourHours: item.labourHours || 0,
      imageUrl: imageUrl || undefined,
      isCompleted,
      isUrgent: item.isUrgent === true || item.isUrgent === 1,
      type: mapCategoryToTaskType(item.taskCategoryDescription),
      latitude: (latVal && !isNaN(latVal) && latVal !== 0) ? latVal : undefined,
      longitude: (lngVal && !isNaN(lngVal) && lngVal !== 0) ? lngVal : undefined
    };
  });
}

export async function completeTaskApi(task: HomeTaskUi): Promise<boolean> {
  const authHeader = getAuthHeader();
  const session = getStoredSession();
  if (!session || !session.userId) {
    throw new Error('Authentication required: user session is invalid.');
  }
  if (!task || !task.id) {
    throw new Error('Task completion error: invalid Task ID.');
  }

  const userId = parseInt(session.userId, 10);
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
    ScheduledDate: task.scheduledDate || null,
    IsUrgent: task.isUrgent ? 1 : 0,
    IsUpdate: 1,
    TaskLogs: [
      {
        TaskLogId: taskLogId,
        StatusId: 18, // MARK_AS_DONE = 18
        UserId: userId,
        IsUpdate: 1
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
      u.hostname.endsWith('.agreeta.com')
    );
  } catch {
    return false;
  }
}

export async function fetchHoleAreaPolygons(holeId: number): Promise<Map<number, LatLng[]>> {
  if (l1KmlCache.has(holeId)) {
    return l1KmlCache.get(holeId)!;
  }

  const polygonMap = new Map<number, LatLng[]>();
  
  try {
    const url = `${BASE_URL}/HoleArea?holeId=${holeId}`;
    const authHeader = getAuthHeader();
    const response = await axios.get<HoleAreaResponse>(url, {
      headers: {
        'Authorization': authHeader
      }
    });

    if (response.data && response.data.data) {
      const items = response.data.data;
      await Promise.all(items.map(async (item) => {
        if (item.kmlData?.kmlUrl) {
          try {
            const rawKmlUrl = item.kmlData.kmlUrl;
            if (!isAllowedKmlHost(rawKmlUrl)) {
              logSafeError('fetchHoleAreaPolygons', new Error(`Untrusted KML host rejected: ${rawKmlUrl}`));
              return;
            }

            // Universal server proxy route (bypasses browser CORS across all S3 buckets)
            const kmlProxyUrl = `/api/kml-proxy?url=${encodeURIComponent(rawKmlUrl)}`;

            let kmlText = '';
            try {
              const kmlRes = await axios.get<string>(kmlProxyUrl, { responseType: 'text' });
              kmlText = kmlRes.data;
            } catch (proxyErr) {
              try {
                const rawRes = await axios.get<string>(rawKmlUrl, { responseType: 'text' });
                kmlText = rawRes.data;
              } catch (rawErr) {
                logSafeError(`KML download for section ${item.sectionId}`, rawErr);
              }
            }

            if (kmlText) {
              const points = parseKMLCoordinates(kmlText);
              if (points.length > 0) {
                polygonMap.set(item.sectionId, points);
              }
            }
          } catch (e) {
            logSafeError(`parseKML (section: ${item.sectionId})`, e);
          }
        }
      }));
    }
  } catch (err) {
    logSafeError(`fetchHoleAreaPolygons (holeId: ${holeId})`, err);
  }

  if (polygonMap.size > 0) {
    l1KmlCache.set(holeId, polygonMap);
  }

  return polygonMap;
}

export async function fetchSatelliteDates(
  holeId: number,
  sectionId: number | number[] | null,
  satelliteAnalysisId: number = 19,
  knownSectionIds?: number[]
): Promise<string[]> {
  const secIdStr = sectionId !== null ? (Array.isArray(sectionId) ? sectionId.join('-') : String(sectionId)) : 'all';
  const cacheKey = `dates_${holeId}_${secIdStr}_${satelliteAnalysisId}`;

  // 1. L1 Runtime Cache (only if non-empty data was cached)
  if (l1DatesCache.has(cacheKey) && l1DatesCache.get(cacheKey)!.length > 0) {
    return l1DatesCache.get(cacheKey)!;
  }

  // 2. Fast Dynamic REST API (resilient section querying)
  try {
    const authHeader = getAuthHeader();
    const defaultSections = [1, 2, 3, 4, 5, 6, 7, 8, 9, 10, 37];
    let sectionIdsToQuery: number[] = [];
    if (sectionId !== null) {
      sectionIdsToQuery = Array.isArray(sectionId) ? sectionId : [sectionId];
    } else {
      sectionIdsToQuery = knownSectionIds && knownSectionIds.length > 0
        ? Array.from(new Set([...knownSectionIds, ...defaultSections]))
        : defaultSections;
    }

    const allDatesSet = new Set<string>();

    await Promise.all(
      sectionIdsToQuery.map(async (sId) => {
        try {
          const url = `${BASE_URL}/HoleArea?holeId=${holeId}&sectionId=${sId}&satelliteAnalysisId=${satelliteAnalysisId}`;
          const response = await axios.get<SatelliteDatesResponse>(url, {
            headers: { 'Authorization': authHeader },
            timeout: 6000
          });

          const rawData: any = response.data?.data || response.data;
          const datesList: any[] = rawData?.['satellite Dates'] || rawData?.satelliteDates || (Array.isArray(rawData) ? rawData : []);

          datesList.forEach(item => {
            if (item && item.date) {
              const dStr = String(item.date).split('T')[0];
              if (dStr) allDatesSet.add(dStr);
            }
          });
        } catch (e) {
          // Ignore individual section date errors
        }
      })
    );

    const dates = Array.from(allDatesSet).sort((a, b) => b.localeCompare(a));

    if (dates.length > 0) {
      l1DatesCache.set(cacheKey, dates);
    }

    return dates;
  } catch (err) {
    logSafeError('fetchSatelliteDates', err);
    return [];
  }
}

export async function fetchSatelliteGridData(
  holeId: number,
  sectionId: number | number[] | null,
  dateStr: string,
  satelliteAnalysisId: number = 19,
  knownSectionIds?: number[]
): Promise<SatelliteGridItem[]> {
  const secIdStr = sectionId !== null ? (Array.isArray(sectionId) ? sectionId.join('-') : String(sectionId)) : 'all';
  const cacheKey = `points_${holeId}_${secIdStr}_${dateStr}_${satelliteAnalysisId}`;

  // 1. L1 Runtime Cache (only if non-empty data was cached)
  if (l1PointsCache.has(cacheKey) && l1PointsCache.get(cacheKey)!.length > 0) {
    return l1PointsCache.get(cacheKey)!;
  }

  // 2. Fast Dynamic REST API (strictly querying actual sections)
  try {
    const authHeader = getAuthHeader();
    const defaultSections = [1, 2, 3, 4, 5, 6, 7, 8, 9, 10, 37];
    let sectionIdsToQuery: number[] = [];
    if (sectionId !== null) {
      sectionIdsToQuery = Array.isArray(sectionId) ? sectionId : [sectionId];
    } else {
      sectionIdsToQuery = knownSectionIds && knownSectionIds.length > 0
        ? Array.from(new Set([...knownSectionIds, ...defaultSections]))
        : defaultSections;
    }
    
    const allPoints: SatelliteGridItem[] = [];

    await Promise.all(
      sectionIdsToQuery.map(async (sId) => {
        try {
          const url = `${BASE_URL}/HoleArea?holeId=${holeId}&sectionId=${sId}&SSMADate=${dateStr}&satelliteAnalysisId=${satelliteAnalysisId}`;
          const response = await axios.get<SatelliteGridResponse>(url, {
            headers: { 'Authorization': authHeader },
            timeout: 6000
          });

          const rawData: any = response.data?.data || response.data;
          const items: any[] = 
            rawData?.satellitePoints || 
            rawData?.['satellitePoints'] || 
            rawData?.['satellite Analysis Details'] || 
            rawData?.['satellite Dates'] || 
            (Array.isArray(rawData) ? rawData : []);

          items.forEach((item: any) => {
            const lat = Number(item.latitude || item.Latitude || item.lat || 0);
            const lng = Number(item.longitude || item.Longitude || item.lng || 0);
            const cc = String(item.colour_code || item.ColourCode || item.colourCode || item.colourId || item.colour_id || item.color || '');
            if (lat !== 0 && lng !== 0 && cc !== '') {
              allPoints.push({
                hole_id: holeId,
                section_id: sId,
                latitude: lat,
                longitude: lng,
                colour_code: cc
              });
            }
          });
        } catch (e) {
          // Ignore individual section point errors
        }
      })
    );

    if (allPoints.length > 0) {
      l1PointsCache.set(cacheKey, allPoints);
    }

    return allPoints;
  } catch (err) {
    logSafeError('fetchSatelliteGridData', err);
    return [];
  }
}

export async function prefetchSatelliteData(holeId: number = 1, sectionId?: number | null): Promise<void> {
  // 1. Parallel pre-warm KML outlines for all 18 holes in background
  const holeIds = [1, 2, 3, 4, 5, 6, 7, 8, 9, 10, 11, 12, 13, 14, 15, 16, 17, 18];
  Promise.all(holeIds.map(hId => fetchHoleAreaPolygons(hId))).catch(() => {});

  // 2. Prefetch satellite dates & latest grid data for target hole
  const analysisIds = [19, 20];
  for (const aId of analysisIds) {
    fetchSatelliteDates(holeId, sectionId ?? null, aId).then(async (dates) => {
      if (dates.length > 0) {
        await fetchSatelliteGridData(holeId, sectionId ?? null, dates[0], aId);
      }
    }).catch(() => {});
  }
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
          try { new Notification(title, options); } catch (e) {}
        });
      } else {
        try { new Notification(title, options); } catch (e) {}
      }
    } else if (Notification.permission === 'default') {
      try { Notification.requestPermission(); } catch (e) {}
    }
  }
}

export function addNewTaskNotification(task: HomeTaskUi): NotificationItem[] {
  const current = getLocalNotifications();
  const nowStr = new Date().toLocaleTimeString([], { hour: '2-digit', minute: '2-digit' }) + ' Today';
  const newNotif: NotificationItem = {
    id: `notif_${Date.now()}_${task.id}`,
    title: `New Task Assigned: ${task.taskCategoryDescription}`,
    description: task.description || task.recommendation || `Inspection task assigned for ${task.holeDescription}`,
    holeDescription: task.holeDescription || 'HOLE',
    operationType: (task.taskCategoryDescription || 'general').toLowerCase(),
    timestamp: nowStr,
    isHighlighted: true
  };

  const updated = [newNotif, ...current.map(n => ({ ...n, isHighlighted: false }))];
  saveLocalNotifications(updated);

  triggerSystemNotification(newNotif.title, `${newNotif.holeDescription}: ${newNotif.description}`);

  return updated;
}

export async function fetchNotificationsApi(): Promise<NotificationItem[]> {
  const localItems = getLocalNotifications();
  try {
    const authHeader = getAuthHeader();
    const session = getStoredSession();
    if (!session || !session.userId) {
      return localItems;
    }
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
        title: item.title || item.Title || 'Task Alert',
        description: item.message || item.Message || item.description || '',
        holeDescription: item.holeDescription || item.HoleDescription || 'HOLE',
        operationType: (item.operationType || item.OperationType || 'general').toLowerCase(),
        timestamp: item.createdDate || item.CreatedDate || new Date().toLocaleTimeString([], { hour: '2-digit', minute: '2-digit' }),
        isHighlighted: idx === 0
      }));

      // Merge server notifications with local items avoiding duplicates by title/description
      const merged = [...serverNotifs];
      localItems.forEach(local => {
        if (!merged.some(m => m.title === local.title && m.description === local.description)) {
          merged.push({ ...local, isHighlighted: false });
        }
      });
      saveLocalNotifications(merged);
      return merged;
    }
  } catch (err) {
    logSafeError('fetchNotificationsApi', err);
  }

  return localItems;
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
  try {
    const authHeader = getAuthHeader();
    const dateParam = mowingDate || new Date().toISOString().split('T')[0];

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

    // Matches Android Retrofit @GET("api/Mowing/") with fallback to /Mowing
    const urlWithSlash = `${BASE_URL}/Mowing/?${queryString}`;
    let response: any;
    try {
      response = await axios.get<any>(urlWithSlash, {
        headers: { 'Authorization': authHeader },
        timeout: 8000
      });
    } catch (err: any) {
      if (err?.response?.status === 404 || err?.response?.status === 405) {
        response = await axios.get<any>(`${BASE_URL}/Mowing?${queryString}`, {
          headers: { 'Authorization': authHeader },
          timeout: 8000
        });
      } else {
        throw err;
      }
    }

    const body = response?.data;
    if (!body) return [];

    const isSuccess = body.status === 1 || body.Status === 1;
    const rawData = body.data || body.Data || body;

    if (isSuccess && rawData) {
      const rawList =
        rawData.mowingDirectionDetails ||
        rawData.MowingDirectionDetails ||
        rawData.mowingDetails ||
        rawData.MowingDetails ||
        (Array.isArray(rawData) ? rawData : []);

      if (Array.isArray(rawList)) {
        return rawList
          .filter((d: any) => d && (d.mowingDirection || d.MowingDirection))
          .map((d: any) => ({
            mowingDate: d.mowingDate || d.MowingDate || '',
            hole: d.hole || d.Hole || '',
            section: d.section || d.Section || '',
            mowingType: d.mowingType || d.MowingType || '',
            mowingDirection: d.mowingDirection || d.MowingDirection || ''
          }));
      }
    }
    return [];
  } catch (err) {
    logSafeError('fetchMowingDirections', err);
    return [];
  }
}

/**
 * Fetches mowing directions in parallel for each section on a hole,
 * returning a map keyed by sectionId, exactly matching Android TaskViewModel.kt.
 */
export async function fetchMowingDirectionsSectionWise(
  holeId: number,
  sectionIds: number[],
  date: string
): Promise<Map<number, MowingDirectionDetail[]>> {
  const bySection = new Map<number, MowingDirectionDetail[]>();
  const distinctIds = Array.from(new Set(sectionIds)).filter(id => id != null && !isNaN(id));

  if (distinctIds.length === 0) {
    return bySection;
  }

  // Exactly matching Android TaskViewModel.kt:
  // sectionIds.distinct().map { secId -> async { getMowingDirections(holeId, secId, date) } }
  // .filter { (_, details) -> details.isNotEmpty() }.toMap()
  const results = await Promise.all(
    distinctIds.map(async (secId) => {
      try {
        const details = await fetchMowingDirections(holeId, secId, date);
        return { secId, details };
      } catch (e) {
        return { secId, details: [] };
      }
    })
  );

  results.forEach(({ secId, details }) => {
    if (details && details.length > 0) {
      bySection.set(secId, details);
    }
  });

  return bySection;
}

