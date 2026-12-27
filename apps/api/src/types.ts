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
  user?: AuthenticatedUser;
  workspace?: WorkspaceInfo;
  authSessionId?: string;
}
