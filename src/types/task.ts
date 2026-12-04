export type TaskType = 'PEST' | 'FERTILIZER' | 'VEG_STRESS' | 'MOISTURE' | 'GENERAL' | 'IRRIGATION';

export interface TaskLogMediaApiItem {
  imageUrl?: string;
  [key: string]: unknown;
}

export interface TaskLogApiItem {
  taskId?: number;
  taskLogId?: number;
  statusId?: number;
  statusDescription?: string;
  userId?: number;
  userMobileNumber?: number | string;
  userFirstName?: string;
  userLastName?: string;
  taskMedias?: TaskLogMediaApiItem[];
  assignedByUserId?: number;
  assignedByUserMobileNumber?: number | string;
  assignedByUserFirstName?: string;
  assignedByUserLastName?: string;
}

export interface TaskSummaryDto {
  totalCompleted: number;
  totalAssigned: number;
  totalUnassigned: number;
  totalIncomplete: number;
  averageCompletionTime: number;
  urgentJobs: number;
}

export interface TaskApiItem {
  taskLogId?: number;
  id?: string | number;
  holeId?: number;
  holeDescription?: string;
  sectionId?: number;
  sectionDescription?: string;
  areaId?: number;
  taskCategoryId?: number;
  taskCategoryDescription?: string;
  description?: string;
  recommendation?: string;
  expectedCompletionDate?: string;
  scheduledDate?: string;
  labourHours?: number;
  taskLogs?: TaskLogApiItem[];
  statusDescription?: string;
  imageUrl?: string;
  isCompleted?: boolean;
  isUrgent?: boolean;
  userID?: string;
  userFCMTocken?: string | null;
  parentTaskId?: number | null;
  isRepeat?: boolean | null;
  repeatTypeId?: number | null;
  repeatTypeDescription?: string | null;
  repeatStartDate?: string | null;
  repeatEndDate?: string | null;
  updateSeries?: boolean;
  latitude?: number;
  longitude?: number;
  isRecurringSeries?: boolean;
  canExpand?: boolean;
  childTaskCount?: number;
  latestCompletedScheduleDate?: string | null;
}

export interface TaskListApiResponse {
  status: number;
  message: string;
  data:
    | TaskApiItem[]
    | {
        summaryDto?: TaskSummaryDto;
        taskdataList?: TaskApiItem[];
      };
}

export interface TaskUpdateRequest {
  taskLogId: number;
  isCompleted: boolean;
  userId: number;
  holeId: number;
  taskCategoryId: number;
}

export interface HomeTaskUi {
  id: string;
  taskLogId: number | null;
  holeId: number;
  holeDescription: string;
  sectionId?: number;
  sectionDescription?: string;
  areaId?: number;
  taskCategoryId: number;
  taskCategoryDescription: string;
  description: string;
  recommendation: string;
  statusDescription: string;
  expectedCompletionDate?: string;
  scheduledDate?: string;
  labourHours?: number;
  imageUrl?: string;
  isCompleted: boolean;
  isUrgent: boolean;
  type: TaskType;
  latitude?: number;
  longitude?: number;
  parentTaskId?: number | null;
  isRepeat?: boolean | null;
  repeatTypeId?: number | null;
  repeatTypeDescription?: string | null;
  repeatStartDate?: string | null;
  repeatEndDate?: string | null;
  updateSeries?: boolean;
  isRecurringSeries?: boolean;
  canExpand?: boolean;
  childTaskCount?: number;
  latestCompletedScheduleDate?: string | null;
  createdBy?: string;
  assignedTo?: string;
  /** Mobile number of the assigned user (latest taskLogs[].userMobileNumber) — the Task API's UserId. */
  assignedUserMobileNumber?: string;
  senderUserId?: string;
  /** Numeric user id the task is assigned to (latest taskLogs[].userId). */
  assignedUserId?: number;
}

export type FilterType = 'ALL' | 'PEST' | 'FERTILIZER' | 'VEG_STRESS' | 'MOISTURE' | 'GENERAL';

export interface FilterOption {
  id: FilterType;
  displayName: string;
  categoryDescription: string;
}

export type HomeSortMode = 'All' | 'MyTasks' | 'Latest' | 'Urgent' | 'Oldest' | 'Date';
export type HomeTaskTab = 'Active' | 'Completed';
