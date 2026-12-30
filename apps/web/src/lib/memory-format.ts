/** 记忆管理界面的展示辅助函数（纯函数，便于单测）。 */

export function formatBytes(bytes: number): string {
  if (!Number.isFinite(bytes) || bytes < 0) return '0 B';
  if (bytes < 1024) return `${Math.round(bytes)} B`;
  if (bytes < 1024 * 1024) return `${(bytes / 1024).toFixed(1)} KB`;
  return `${(bytes / (1024 * 1024)).toFixed(1)} MB`;
}

/** 把逗号/顿号/换行分隔的输入拆成去重标签数组（中英文逗号与顿号均可）。 */
export function splitTags(input: string): string[] {
  const seen = new Set<string>();
  for (const part of input.split(/[,，、\n]+/)) {
    const value = part.trim();
    if (value.length > 0) seen.add(value);
  }
  return [...seen];
}

/** 导出整包 JSON 的下载文件名：`omnilife-memory-export-YYYYMMDD-HHmmss.json`。 */
export function exportFilename(generatedAt: string): string {
  const match = /^(\d{4})-(\d{2})-(\d{2})T(\d{2}):(\d{2}):(\d{2})/.exec(generatedAt);
  if (!match) return 'omnilife-memory-export.json';
  return `omnilife-memory-export-${match[1]}${match[2]}${match[3]}-${match[4]}${match[5]}${match[6]}.json`;
}

/** 导出文件列表里单个文件的下载名：取路径最后一段，去掉不安全字符。 */
export function fileDownloadName(relPath: string): string {
  const base = relPath.split('/').filter(Boolean).pop() ?? '';
  const cleaned = base.replace(/[\\/:*?"<>|]/g, '_').trim();
  return cleaned.length > 0 ? cleaned : 'memory.md';
}

/** 把 ISO 时间格式化为 Asia/Shanghai 的 `YYYY-MM-DD HH:mm`；非法输入原样返回。 */
export function formatDateTime(iso: string): string {
  const time = Date.parse(iso);
  if (Number.isNaN(time)) return iso;
  const shifted = new Date(time + 8 * 60 * 60 * 1000);
  const pad = (value: number): string => String(value).padStart(2, '0');
  return `${shifted.getUTCFullYear()}-${pad(shifted.getUTCMonth() + 1)}-${pad(shifted.getUTCDate())} ${pad(
    shifted.getUTCHours(),
  )}:${pad(shifted.getUTCMinutes())}`;
}

/** 列表里截断长正文预览，避免一次渲染超大文档。 */
export function previewText(content: string, maxChars: number): string {
  if (content.length <= maxChars) return content;
  return `${content.slice(0, maxChars)}…`;
}
