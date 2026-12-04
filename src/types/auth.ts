export interface SaltData {
  id?: number;
  salt?: string;
}

export interface SaltApiResponse {
  status: number;
  message?: string;
  data?: SaltData;
}

export interface UserDto {
  firstName?: string;
  lastName?: string;
  roleId?: number;
  roleDescription?: string;
  role?: string;
  userId?: number;
  id?: number;
}

export interface LoginData {
  userId?: string;
  UserId?: string;
  isValid?: boolean;
  /** Numeric user primary key (matches taskLogs[].userId on tasks). */
  userPrimaryKey?: number;
  messages?: string;
  roleId?: number;
  roleDescription?: string;
  role?: string;
  userDto?: UserDto;
  apiBaseUrl?: string;
}

export interface LoginApiResponse {
  status: number;
  message?: string;
  data?: LoginData;
}

export interface UserSession {
  username: string;
  passwordHash: string;
  firstName?: string;
  userId?: string;
  /** Numeric user primary key resolved at login (matches taskLogs[].userId on tasks). */
  userPrimaryKey?: number;
  roleId?: number;
  roleDescription?: string;
  role?: string;
  loginTimestamp?: number;
  isAuthenticated: boolean;
  apiBaseUrl?: string;
}
