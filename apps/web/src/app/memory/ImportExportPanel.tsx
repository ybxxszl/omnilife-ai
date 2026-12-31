'use client';

import { useState } from 'react';
import type { FormEvent } from 'react';

import { errorMessage, memoryRequest } from '@/lib/memory-client';
import { exportFilename, fileDownloadName, formatBytes, formatDateTime } from '@/lib/memory-format';
import {
  IMPORT_ACTION_LABELS,
  IMPORT_IGNORE_REASON_LABELS,
  IMPORT_TYPE_LABELS,
  type ExportPayload,
  type ImportReport,
} from '@/lib/memory-types';

const REPORT_ITEMS_PREVIEW = 100;

const PROFILE_ACTION_LABELS: Record<string, string> = {
  update: '将更新 / 已更新',
  unchanged: '无变化',
  missing: '未找到 USER.md',
};

function triggerDownload(filename: string, content: string, type: string): void {
  const blob = new Blob([content], { type });
  const url = URL.createObjectURL(blob);
  const link = document.createElement('a');
  link.href = url;
  link.download = filename;
  document.body.appendChild(link);
  link.click();
  link.remove();
  setTimeout(() => URL.revokeObjectURL(url), 1000);
}

export function ImportExportPanel() {
  const [sourceDir, setSourceDir] = useState('');
  const [overwrite, setOverwrite] = useState(false);
  const [report, setReport] = useState<ImportReport | null>(null);
  const [importError, setImportError] = useState<string | null>(null);
  const [importing, setImporting] = useState(false);
  const [exportData, setExportData] = useState<ExportPayload | null>(null);
  const [exportError, setExportError] = useState<string | null>(null);
  const [exporting, setExporting] = useState(false);

  async function runImport(dryRun: boolean): Promise<void> {
    const dir = sourceDir.trim();
    if (!dir) {
      setImportError('先填服务器上 openclaw-workspace 的绝对路径。');
      return;
    }
    if (!dir.startsWith('/') || dir.length > 1024) {
      setImportError('源目录要填服务器上的绝对路径，例如 /Users/you/openclaw-workspace。');
      return;
    }
    if (!dryRun) {
      const confirmed = window.confirm(
        overwrite
          ? `确定从 ${dir} 导入并覆盖更新吗？\n已存在的记忆文档分段和知识页会按源文件覆盖更新，源文件变短时多余的旧分段会被删除；每日日记仍只增不改。`
          : `确定从 ${dir} 导入吗？\n已存在的记忆文档、日记和知识页会跳过，不会覆盖你手动改过的内容。`,
      );
      if (!confirmed) return;
    }
    setImporting(true);
    setImportError(null);
    try {
      const data = await memoryRequest<ImportReport>(dryRun ? '/api/memory/import/dry-run' : '/api/memory/import', {
        method: 'POST',
        body: JSON.stringify({ sourceDir: dir, overwrite }),
      });
      setReport(data);
    } catch (caught) {
      setImportError(errorMessage(caught));
    } finally {
      setImporting(false);
    }
  }

  function submitImportForm(event: FormEvent<HTMLFormElement>): void {
    event.preventDefault();
    void runImport(true);
  }

  async function runExport(): Promise<void> {
    setExporting(true);
    setExportError(null);
    try {
      const data = await memoryRequest<ExportPayload>('/api/memory/export');
      setExportData(data);
    } catch (caught) {
      setExportError(errorMessage(caught));
    } finally {
      setExporting(false);
    }
  }

  function downloadAll(): void {
    if (!exportData) return;
    triggerDownload(
      exportFilename(exportData.generatedAt),
      JSON.stringify(exportData, null, 2),
      'application/json;charset=utf-8',
    );
  }

  const summary = report?.summary;
  const previewItems = report ? report.items.slice(0, REPORT_ITEMS_PREVIEW) : [];

  return (
    <div className="memory-panel">
      <section className="mem-section" aria-labelledby="memory-import-title">
        <div className="mem-section-head">
          <div>
            <h3 id="memory-import-title">从 openclaw-workspace 导入</h3>
            <p className="mem-hint">
              填服务器上的绝对路径。先预览只会读文件、出报告，不会写数据库；确认后再执行导入。默认跳过已存在项；勾选覆盖更新会按源文件覆盖更新已存在的记忆文档分段与知识页（每日日记仍只增不改）。
            </p>
          </div>
        </div>
        <form className="mem-filters" onSubmit={submitImportForm}>
          <label className="mem-field mem-field--grow">
            <span>源目录（服务器绝对路径）</span>
            <input
              className="mem-input"
              value={sourceDir}
              maxLength={1024}
              placeholder="/Users/you/openclaw-workspace"
              onChange={(event) => setSourceDir(event.target.value)}
            />
          </label>
          <button type="submit" className="btn btn--small" disabled={importing || !sourceDir.trim()}>
            {importing ? '正在处理…' : '预览导入'}
          </button>
          <button
            type="button"
            className="btn btn--ghost btn--small"
            disabled={importing || !sourceDir.trim()}
            onClick={() => void runImport(false)}
          >
            开始导入
          </button>
        </form>
        <div className="mem-import-options">
          <label className="mem-check">
            <input
              type="checkbox"
              data-import-overwrite="memory"
              checked={overwrite}
              onChange={(event) => setOverwrite(event.target.checked)}
            />
            <span>覆盖更新已存在的记忆文档与知识页（每日日记仍只增不改）</span>
          </label>
        </div>
        {importError ? (
          <div className="notice notice--error" role="alert">
            {importError}
          </div>
        ) : null}

        {report && summary ? (
          <div className="mem-report">
            <div className="mem-report-head">
              <h4>{report.dryRun ? '预览结果（未写入数据库）' : '导入结果（已写入）'}</h4>
              <span className="mem-hint">源目录：{report.sourceDir}</span>
            </div>
            <dl className="mem-stats">
              <div className="mem-stat">
                <dt>读取文件</dt>
                <dd>{summary.sourceFiles}</dd>
              </div>
              <div className="mem-stat">
                <dt>记忆文档</dt>
                <dd>
                  创建 {summary.documentsCreated} · 更新 {summary.documentsUpdated} · 删除 {summary.documentsDeleted} · 跳过{' '}
                  {summary.documentsSkipped}
                </dd>
              </div>
              <div className="mem-stat">
                <dt>每日日记</dt>
                <dd>
                  创建 {summary.dailyNotesCreated} · 跳过 {summary.dailyNotesSkipped}
                </dd>
              </div>
              <div className="mem-stat">
                <dt>知识库页面</dt>
                <dd>
                  创建 {summary.knowledgePagesCreated} · 更新 {summary.knowledgePagesUpdated} · 跳过{' '}
                  {summary.knowledgePagesSkipped}
                </dd>
              </div>
              <div className="mem-stat">
                <dt>用户画像</dt>
                <dd>{PROFILE_ACTION_LABELS[summary.userProfile] ?? summary.userProfile}</dd>
              </div>
              <div className="mem-stat">
                <dt>忽略 / 失败</dt>
                <dd>
                  {summary.ignored} / {summary.errors}
                </dd>
              </div>
            </dl>
            {report.warnings.length > 0 ? (
              <div className="notice" role="status">
                <strong>有 {report.warnings.length} 条截断提醒：</strong>
                <ul className="mem-warning-list">
                  {report.warnings.map((warning, index) => (
                    <li key={`${warning.source}-${index}`}>
                      {warning.source}：{warning.detail}
                    </li>
                  ))}
                </ul>
              </div>
            ) : null}
            {report.items.length > 0 ? (
              <div className="mem-table-wrap">
                <table className="mem-table">
                  <caption className="mem-hint">
                    逐项明细（共 {report.items.length} 项
                    {report.itemsTruncated ? '，报告已截断为前 2000 项' : ''}
                    {report.items.length > REPORT_ITEMS_PREVIEW ? `，这里只显示前 ${REPORT_ITEMS_PREVIEW} 项` : ''}）
                  </caption>
                  <thead>
                    <tr>
                      <th>类型</th>
                      <th>动作</th>
                      <th>来源 / 目标</th>
                      <th>说明</th>
                    </tr>
                  </thead>
                  <tbody>
                    {previewItems.map((item, index) => (
                      <tr key={`${item.source}-${item.action}-${index}`}>
                        <td>{IMPORT_TYPE_LABELS[item.type] ?? item.type}</td>
                        <td>{IMPORT_ACTION_LABELS[item.action] ?? item.action}</td>
                        <td className="mem-table-path">
                          {item.source}
                          {item.target ? ` → ${item.target}` : ''}
                        </td>
                        <td>
                          {item.reason ? IMPORT_IGNORE_REASON_LABELS[item.reason] ?? item.reason : item.detail ?? ''}
                        </td>
                      </tr>
                    ))}
                  </tbody>
                </table>
              </div>
            ) : null}
          </div>
        ) : null}
      </section>

      <section className="mem-section" aria-labelledby="memory-export-title">
        <div className="mem-section-head">
          <div>
            <h3 id="memory-export-title">导出 Markdown 备份</h3>
            <p className="mem-hint">
              从数据库只读重建 openclaw 兼容的 Markdown 文件列表，不改动任何数据。导出内容可能包含敏感信息，只保存在你自己的设备上，不会自动外发。
            </p>
          </div>
          <button type="button" className="btn btn--small" onClick={() => void runExport()} disabled={exporting}>
            {exporting ? '正在导出…' : exportData ? '重新导出' : '导出 Markdown 备份'}
          </button>
        </div>
        {exportError ? (
          <div className="notice notice--error" role="alert">
            {exportError}
          </div>
        ) : null}
        {exportData ? (
          <div className="mem-report">
            <div className="mem-report-head">
              <h4>导出文件列表</h4>
              <span className="mem-hint">生成于 {formatDateTime(exportData.generatedAt)}</span>
            </div>
            <dl className="mem-stats">
              <div className="mem-stat">
                <dt>助手</dt>
                <dd>{exportData.summary.agents}</dd>
              </div>
              <div className="mem-stat">
                <dt>记忆文档</dt>
                <dd>{exportData.summary.documents}</dd>
              </div>
              <div className="mem-stat">
                <dt>每日日记</dt>
                <dd>{exportData.summary.dailyNotes}</dd>
              </div>
              <div className="mem-stat">
                <dt>知识库页面</dt>
                <dd>{exportData.summary.knowledgePages}</dd>
              </div>
              <div className="mem-stat">
                <dt>文件数</dt>
                <dd>{exportData.summary.files}</dd>
              </div>
            </dl>
            {exportData.files.length === 0 ? (
              <p className="mem-empty">当前空间还没有可导出的记忆内容。</p>
            ) : (
              <>
                <div className="mem-form-actions">
                  <button type="button" className="btn btn--small" onClick={downloadAll}>
                    下载整包（JSON）
                  </button>
                </div>
                <ul className="mem-file-list">
                  {exportData.files.map((file) => (
                    <li key={file.path}>
                      <span className="mem-file-path">{file.path}</span>
                      <span className="mem-file-meta">{formatBytes(file.bytes)}</span>
                      <button
                        type="button"
                        className="icon-btn"
                        aria-label={`下载文件：${file.path}`}
                        onClick={() =>
                          triggerDownload(fileDownloadName(file.path), file.content, 'text/markdown;charset=utf-8')
                        }
                      >
                        下载
                      </button>
                    </li>
                  ))}
                </ul>
              </>
            )}
          </div>
        ) : null}
      </section>
    </div>
  );
}
