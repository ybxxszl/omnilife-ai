export interface AuthenticatedUser {
  id: string;
  username: string;
}

export interface WorkspaceInfo {
  id: string;
  name: string;
}

export interface AppRequest {
  method: string;
  url?: string;
  headers: Record<string, string | string[] | undefined>;
  socket?: { remoteAddress?: string };
  ip?: string;
  /** 请求 ID（REQ-20270101-observability）：由入口中间件分配或沿用，日志与响应头共用。 */
  requestId?: string;
  user?: AuthenticatedUser;
  workspace?: WorkspaceInfo;
  authSessionId?: string;
}
