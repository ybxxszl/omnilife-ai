import { unauthenticated } from '../errors';
import { AppRequest, WorkspaceInfo } from '../types';

/** 取当前登录身份的个人空间：全局鉴权守卫保证存在，缺失时按未登录处理（防御性兜底）。 */
export function requireWorkspace(req: AppRequest): WorkspaceInfo {
  if (!req.workspace) throw unauthenticated();
  return req.workspace;
}
