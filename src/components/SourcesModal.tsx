import { useCallback, useEffect, useState } from 'react';
import {
  Activity,
  AlertTriangle,
  CheckCircle2,
  Copy,
  Download,
  RefreshCw,
  Shield,
  Trash2,
  Upload,
  X,
  XCircle,
} from 'lucide-react';
import { apiUrl } from '../lib/api.ts';
import type {
  DiagnosticsLogResponse,
  HealthReportResponse,
  MediaItem,
  ScraperJobStatus,
  ScraperStatusResponse,
  SourceHealth,
} from '../types.ts';

interface SourcesModalProps {
  sources: SourceHealth[];
  totalBlockedAds: number;
  clientPopupsBlocked: number;
  onRefresh: () => void;
  refreshing: boolean;
  onImportedWebSeries: (items: MediaItem[]) => void;
  onClearLocalData?: () => void;
  onClose: () => void;
}

export function SourcesModal({
  sources,
  totalBlockedAds,
  clientPopupsBlocked,
  onRefresh,
  refreshing,
  onImportedWebSeries,
  onClearLocalData,
  onClose,
}: SourcesModalProps) {
  const [htmlInput, setHtmlInput] = useState('');
  const [importing, setImporting] = useState(false);
  const [importFeedback, setImportFeedback] = useState<string | null>(null);

  const [healthReport, setHealthReport] = useState<HealthReportResponse | null>(null);
  const [runningHealth, setRunningHealth] = useState(false);
  const [healthError, setHealthError] = useState<string | null>(null);

  const [logData, setLogData] = useState<DiagnosticsLogResponse | null>(null);
  const [loadingLog, setLoadingLog] = useState(false);
  const [logFeedback, setLogFeedback] = useState<string | null>(null);

  const [scraperStatus, setScraperStatus] = useState<ScraperStatusResponse | null>(null);
  const [runningJobId, setRunningJobId] = useState<string | null>(null);
  const [lowGpuMode, setLowGpuMode] = useState<boolean>(() =>
    typeof document !== 'undefined' && document.documentElement.classList.contains('tv-low-gpu')
  );
  const [localCleared, setLocalCleared] = useState(false);

  const toggleLowGpuMode = () => {
    const next = !lowGpuMode;
    setLowGpuMode(next);
    document.documentElement.classList.toggle('tv-low-gpu', next);
    try {
      localStorage.setItem('comitv_low_gpu_v1', String(next));
    } catch {
      // Ignore storage errors
    }
  };

  const fetchScraperStatus = useCallback(async () => {
    try {
      const res = await fetch(apiUrl('/api/scraper/status'));
      if (res.ok) {
        const data = (await res.json()) as ScraperStatusResponse;
        setScraperStatus(data);
      }
    } catch {
      // Non-fatal
    }
  }, []);

  const handleRunScraperJob = async (jobId: ScraperJobStatus['id']) => {
    setRunningJobId(jobId);
    try {
      const res = await fetch(apiUrl('/api/scraper/run'), {
        method: 'POST',
        headers: { 'Content-Type': 'application/json' },
        body: JSON.stringify({ jobId }),
      });
      if (res.ok) {
        const data = (await res.json()) as { status?: ScraperStatusResponse };
        if (data.status) setScraperStatus(data.status);
        onRefresh();
      }
    } catch {
      // Non-fatal
    } finally {
      setRunningJobId(null);
    }
  };

  const fetchDiagnosticsLog = useCallback(async () => {
    setLoadingLog(true);
    try {
      const res = await fetch(apiUrl('/api/diagnostics/log'));
      if (res.ok) {
        const data = (await res.json()) as DiagnosticsLogResponse;
        setLogData(data);
      }
    } catch {
      // Non-fatal if log read fails
    } finally {
      setLoadingLog(false);
    }
  }, []);

  useEffect(() => {
    fetchDiagnosticsLog();
    fetchScraperStatus();
  }, [fetchDiagnosticsLog, fetchScraperStatus]);

  const handleRunHealthCheck = async () => {
    setRunningHealth(true);
    setHealthError(null);
    setLogFeedback(null);

    try {
      const res = await fetch(apiUrl('/api/health'));
      const data = (await res.json()) as HealthReportResponse;
      if (data && Array.isArray(data.checks)) {
        setHealthReport(data);
      } else {
        setHealthError('Unexpected health check response.');
      }
      await fetchDiagnosticsLog();
    } catch {
      setHealthError('Network error while running pipeline health check.');
    } finally {
      setRunningHealth(false);
    }
  };

  const handleCopyLog = async () => {
    if (!logData?.rawText) return;
    try {
      await navigator.clipboard.writeText(logData.rawText);
      setLogFeedback('Diagnostic log copied to clipboard.');
    } catch {
      setLogFeedback('Clipboard copy blocked — use Download .log instead.');
    }
  };

  const handleDownloadLog = () => {
    if (!logData?.rawText) return;
    const blob = new Blob([logData.rawText], { type: 'text/plain;charset=utf-8' });
    const url = URL.createObjectURL(blob);
    const link = document.createElement('a');
    link.href = url;
    link.download = 'scraper-diagnostics.log';
    document.body.appendChild(link);
    link.click();
    link.remove();
    URL.revokeObjectURL(url);
    setLogFeedback('Downloaded scraper-diagnostics.log.');
  };

  const handleClearLog = async () => {
    setLogFeedback(null);
    try {
      const res = await fetch(apiUrl('/api/diagnostics/log'), { method: 'DELETE' });
      if (res.ok) {
        await fetchDiagnosticsLog();
        setLogFeedback('Cleared diagnostic log.');
      }
    } catch {
      setLogFeedback('Unable to clear diagnostic log.');
    }
  };

  const handleImportHtml = async () => {
    if (!htmlInput.trim()) return;
    setImporting(true);
    setImportFeedback(null);

    try {
      const res = await fetch(apiUrl('/api/import-webseries-html'), {
        method: 'POST',
        headers: { 'Content-Type': 'application/json' },
        body: JSON.stringify({ html: htmlInput }),
      });
      const data = await res.json();
      if (!res.ok) {
        setImportFeedback(data.error || 'Import failed');
      } else {
        setImportFeedback(
          `Imported ${data.importedCount} web series (stripped ${data.blockedAdsCount} ad elements).`
        );
        onImportedWebSeries(data.webSeries);
        setHtmlInput('');
      }
    } catch {
      setImportFeedback('Network error while importing HTML.');
    } finally {
      setImporting(false);
    }
  };

  return (
    <div
      data-tv-modal="true"
      role="dialog"
      aria-modal="true"
      aria-label="Settings and Ad-Guard"
      className="fixed inset-0 z-50 flex items-center justify-center bg-black/80 p-4 backdrop-blur-md sm:p-6"
      onClick={(e) => {
        if (e.target === e.currentTarget) onClose();
      }}
    >
      <div className="relative flex max-h-[90vh] w-full max-w-3xl flex-col overflow-hidden rounded-2xl border border-white/10 bg-[#11131B] shadow-2xl">
        <div className="flex items-center justify-between border-b border-white/10 px-6 py-4">
          <div className="flex items-center gap-3">
            <Shield className="h-5 w-5 text-emerald-400" aria-hidden="true" />
            <h2 className="font-display text-lg font-semibold text-white">
              Settings &amp; Ad-Guard
            </h2>
          </div>
          <button
            type="button"
            onClick={onClose}
            aria-label="Close Settings panel"
            autoFocus
            className="tv-focusable flex h-9 w-9 shrink-0 items-center justify-center rounded-full bg-white/5 text-zinc-300 transition-colors hover:bg-white hover:text-black"
          >
            <X className="h-4 w-4" aria-hidden="true" />
          </button>
        </div>

        <div className="space-y-6 overflow-y-auto p-6">
          <div className="grid grid-cols-2 gap-4">
            <div className="rounded-xl border border-white/10 bg-[#171A25] p-4">
              <p className="text-xs text-zinc-400">Ad Scripts & Trackers Stripped</p>
              <p className="mt-1 font-display text-2xl font-bold text-white tabular-nums">
                {totalBlockedAds}
              </p>
            </div>
            <div className="rounded-xl border border-white/10 bg-[#171A25] p-4">
              <p className="text-xs text-zinc-400">Popup Windows Intercepted</p>
              <p className="mt-1 font-display text-2xl font-bold text-white tabular-nums">
                {clientPopupsBlocked}
              </p>
            </div>
          </div>

          <div className="flex items-center justify-between gap-4 rounded-xl border border-white/10 bg-[#171A25] p-4">
            <div className="space-y-0.5">
              <p className="text-sm font-semibold text-white">TV / Low-GPU Performance Mode</p>
              <p className="text-xs text-zinc-400">
                Disables expensive backdrop-blur and focus transitions for smoother scrolling on Android TV.
              </p>
            </div>
            <button
              type="button"
              role="switch"
              aria-checked={lowGpuMode}
              onClick={toggleLowGpuMode}
              className={`tv-focusable shrink-0 rounded-lg px-4 py-2 text-xs font-semibold transition-colors ${
                lowGpuMode
                  ? 'bg-emerald-500/25 text-emerald-200 border border-emerald-400/40'
                  : 'bg-white/10 text-zinc-300 border border-white/15 hover:text-white'
              }`}
            >
              {lowGpuMode ? 'Enabled' : 'Disabled'}
            </button>
          </div>

          {onClearLocalData && (
            <div className="flex items-center justify-between gap-4 rounded-xl border border-white/10 bg-[#171A25] p-4">
              <div className="space-y-0.5">
                <p className="text-sm font-semibold text-white">Privacy &amp; Device-Only Storage</p>
                <p className="text-xs text-zinc-400">
                  Watch history, My List, and preferences stay strictly on this device and are never uploaded.
                </p>
              </div>
              <button
                type="button"
                onClick={() => {
                  onClearLocalData();
                  setLocalCleared(true);
                }}
                className="tv-focusable shrink-0 rounded-lg border border-white/15 bg-white/5 px-4 py-2 text-xs font-semibold text-zinc-200 transition-colors hover:border-red-500/40 hover:bg-red-500/15 hover:text-red-200"
              >
                {localCleared ? 'Cleared' : 'Clear Local Data'}
              </button>
            </div>
          )}

          <div className="space-y-3">
            <div className="flex items-center justify-between gap-3">
              <h3 className="font-display text-sm font-semibold text-zinc-200">
                Connected Scraper Sources
              </h3>
              <button
                type="button"
                onClick={onRefresh}
                disabled={refreshing}
                className="tv-focusable inline-flex shrink-0 items-center gap-2 whitespace-nowrap rounded-lg border border-white/15 bg-white/5 px-3 py-1.5 text-xs font-medium text-zinc-200 transition-colors hover:bg-white/10 disabled:opacity-50"
              >
                <RefreshCw
                  className={`h-3.5 w-3.5 ${refreshing ? 'animate-spin' : ''}`}
                  aria-hidden="true"
                />
                <span>{refreshing ? 'Refreshing...' : 'Refresh All'}</span>
              </button>
            </div>

            <div className="space-y-2.5">
              {sources.map((src) => {
                const isOk = src.status === 'ok';
                return (
                  <div
                    key={src.id}
                    className="flex flex-col gap-1.5 rounded-xl border border-white/10 bg-[#171A25] p-4 sm:flex-row sm:items-center sm:justify-between"
                  >
                    <div className="space-y-0.5">
                      <div className="flex items-center gap-2">
                        {isOk ? (
                          <CheckCircle2 className="h-4 w-4 text-emerald-400" aria-hidden="true" />
                        ) : (
                          <AlertTriangle className="h-4 w-4 text-amber-400" aria-hidden="true" />
                        )}
                        <span className="text-sm font-semibold text-white">{src.name}</span>
                        <span className="text-xs text-zinc-400">· {src.domain}</span>
                      </div>
                      <p className="text-xs text-zinc-400">{src.message}</p>
                    </div>
                    <div className="shrink-0 text-xs text-zinc-300 tabular-nums">
                      {src.itemCount} items · {src.blockedAdsCount} ads stripped
                    </div>
                  </div>
                );
              })}
            </div>
          </div>

          {scraperStatus && (
            <div className="space-y-3 border-t border-white/10 pt-5">
              <div>
                <h3 className="font-display text-sm font-semibold text-zinc-200">
                  Polite Scraper Jobs &amp; Anti-Detection
                </h3>
                <p className="mt-0.5 text-xs text-zinc-400">
                  {scraperStatus.rateLimitInfo}
                </p>
              </div>
              <div className="space-y-2">
                {scraperStatus.jobs.map((job) => {
                  const isRunning = runningJobId === job.id || job.status === 'running';
                  const badgeColor =
                    job.status === 'ok'
                      ? 'bg-emerald-500/20 text-emerald-300 border-emerald-500/30'
                      : job.status === 'cooldown' || job.status === 'degraded'
                        ? 'bg-amber-500/20 text-amber-300 border-amber-500/30'
                        : 'bg-white/10 text-zinc-300 border-white/15';
                  return (
                    <div
                      key={job.id}
                      className="flex flex-col gap-2 rounded-xl border border-white/10 bg-[#171A25] p-3.5 sm:flex-row sm:items-center sm:justify-between"
                    >
                      <div className="min-w-0 space-y-0.5">
                        <div className="flex flex-wrap items-center gap-2">
                          <span className="text-xs font-semibold text-white">{job.label}</span>
                          <span className={`rounded border px-1.5 py-0.5 text-[10px] font-semibold uppercase ${badgeColor}`}>
                            {job.status}
                          </span>
                        </div>
                        <p className="text-[11px] text-zinc-400">
                          {job.cadenceLabel} · {job.lastMessage}
                          {job.durationMs !== null ? ` (${job.durationMs}ms)` : ''}
                        </p>
                      </div>
                      <button
                        type="button"
                        disabled={isRunning}
                        onClick={() => handleRunScraperJob(job.id)}
                        className="tv-focusable inline-flex shrink-0 items-center gap-1.5 rounded-lg border border-white/15 bg-white/5 px-3 py-1.5 text-xs font-medium text-zinc-200 hover:bg-white/15 disabled:opacity-50"
                      >
                        <RefreshCw className={`h-3 w-3 ${isRunning ? 'animate-spin' : ''}`} aria-hidden="true" />
                        <span>{isRunning ? 'Running...' : 'Run Now'}</span>
                      </button>
                    </div>
                  );
                })}
              </div>
            </div>
          )}

          <div className="space-y-4 border-t border-white/10 pt-5">
            <div className="flex flex-wrap items-start justify-between gap-3">
              <div>
                <h3 className="font-display text-sm font-semibold text-zinc-200">
                  Pipeline Health & Diagnostic Log
                </h3>
                <p className="mt-1 text-xs leading-relaxed text-zinc-400">
                  Probes live catalogs, show pages, mirror chains, and CDN streams. Selector failures and DOM hints are saved to{' '}
                  <span className="font-mono text-zinc-300">logs/scraper-diagnostics.log</span> so broken selectors can be updated quickly.
                </p>
              </div>
              <button
                type="button"
                onClick={handleRunHealthCheck}
                disabled={runningHealth}
                className="tv-focusable inline-flex shrink-0 items-center gap-2 whitespace-nowrap rounded-lg bg-[#E50914] px-3.5 py-2 text-xs font-semibold text-white transition-colors hover:bg-[#F42432] disabled:opacity-50"
              >
                <Activity
                  className={`h-3.5 w-3.5 ${runningHealth ? 'animate-pulse' : ''}`}
                  aria-hidden="true"
                />
                <span>{runningHealth ? 'Probing Live Sites...' : 'Run Health Check'}</span>
              </button>
            </div>

            {healthError && (
              <p className="text-xs text-red-400">{healthError}</p>
            )}

            {healthReport && (
              <div className="space-y-2 rounded-xl border border-white/10 bg-[#171A25] p-4">
                <div className="flex flex-wrap items-center justify-between gap-2 border-b border-white/10 pb-2.5">
                  <span className="text-xs font-semibold text-white">
                    Overall Status:{' '}
                    <span
                      className={
                        healthReport.status === 'healthy'
                          ? 'text-emerald-400'
                          : healthReport.status === 'degraded'
                            ? 'text-amber-400'
                            : 'text-red-400'
                      }
                    >
                      {healthReport.status.toUpperCase()}
                    </span>
                  </span>
                  <span className="text-[11px] text-zinc-400 tabular-nums">
                    Checked {new Date(healthReport.checkedAt).toLocaleTimeString()}
                  </span>
                </div>

                <div className="divide-y divide-white/5">
                  {healthReport.checks.map((check) => (
                    <div
                      key={check.id}
                      className="flex flex-col gap-1 py-2 sm:flex-row sm:items-center sm:justify-between"
                    >
                      <div className="flex items-start gap-2.5">
                        {check.status === 'pass' ? (
                          <CheckCircle2 className="mt-0.5 h-4 w-4 shrink-0 text-emerald-400" aria-hidden="true" />
                        ) : check.status === 'warn' ? (
                          <AlertTriangle className="mt-0.5 h-4 w-4 shrink-0 text-amber-400" aria-hidden="true" />
                        ) : (
                          <XCircle className="mt-0.5 h-4 w-4 shrink-0 text-red-400" aria-hidden="true" />
                        )}
                        <div>
                          <p className="text-xs font-semibold text-white">{check.label}</p>
                          <p className="text-[11px] text-zinc-400">{check.summary}</p>
                        </div>
                      </div>
                      <span className="shrink-0 pl-6 text-[11px] text-zinc-400 tabular-nums sm:pl-0">
                        {check.durationMs} ms
                      </span>
                    </div>
                  ))}
                </div>
              </div>
            )}

            <div className="space-y-2.5 rounded-xl border border-white/10 bg-[#0C0E14] p-4">
              <div className="flex flex-wrap items-center justify-between gap-2">
                <span className="text-xs font-medium text-zinc-300 tabular-nums">
                  {logData ? `${logData.entryCount} diagnostic entries` : 'Diagnostic log'}
                </span>
                <div className="flex flex-wrap items-center gap-2">
                  <button
                    type="button"
                    onClick={fetchDiagnosticsLog}
                    disabled={loadingLog}
                    className="tv-focusable inline-flex shrink-0 items-center gap-1.5 whitespace-nowrap rounded-lg border border-white/15 bg-white/5 px-2.5 py-1.5 text-xs font-medium text-zinc-200 transition-colors hover:bg-white/10 disabled:opacity-50"
                  >
                    <RefreshCw className={`h-3 w-3 ${loadingLog ? 'animate-spin' : ''}`} aria-hidden="true" />
                    <span>Reload</span>
                  </button>
                  <button
                    type="button"
                    onClick={handleCopyLog}
                    disabled={!logData?.rawText}
                    className="tv-focusable inline-flex shrink-0 items-center gap-1.5 whitespace-nowrap rounded-lg border border-white/15 bg-white/5 px-2.5 py-1.5 text-xs font-medium text-zinc-200 transition-colors hover:bg-white/10 disabled:opacity-40"
                  >
                    <Copy className="h-3 w-3" aria-hidden="true" />
                    <span>Copy Log</span>
                  </button>
                  <button
                    type="button"
                    onClick={handleDownloadLog}
                    disabled={!logData?.rawText}
                    className="tv-focusable inline-flex shrink-0 items-center gap-1.5 whitespace-nowrap rounded-lg border border-white/15 bg-white/5 px-2.5 py-1.5 text-xs font-medium text-zinc-200 transition-colors hover:bg-white/10 disabled:opacity-40"
                  >
                    <Download className="h-3 w-3" aria-hidden="true" />
                    <span>Download .log</span>
                  </button>
                  <button
                    type="button"
                    onClick={handleClearLog}
                    disabled={!logData?.rawText}
                    className="tv-focusable inline-flex shrink-0 items-center gap-1.5 whitespace-nowrap rounded-lg border border-white/15 bg-white/5 px-2.5 py-1.5 text-xs font-medium text-zinc-300 transition-colors hover:bg-white/10 disabled:opacity-40"
                  >
                    <Trash2 className="h-3 w-3" aria-hidden="true" />
                    <span>Clear</span>
                  </button>
                </div>
              </div>

              {logFeedback && (
                <p className="text-[11px] text-emerald-400">{logFeedback}</p>
              )}

              <pre className="max-h-48 overflow-auto rounded-lg border border-white/5 bg-[#07080D] p-3 font-mono text-[11px] leading-relaxed text-zinc-300 whitespace-pre-wrap break-words">
                {logData?.rawText
                  ? logData.rawText
                  : 'No scraper failures logged yet. Failures or health check runs will appear here.'}
              </pre>
            </div>
          </div>

          <div className="space-y-3 border-t border-white/10 pt-5">
            <div>
              <h3 className="font-display text-sm font-semibold text-zinc-200">
                Manual HTML Import (watchapne.biz Cloudflare Fallback)
              </h3>
              <p className="mt-1 text-xs leading-relaxed text-zinc-400">
                If Cloudflare blocks server-side scraping for watchapne.biz/web-series from this cloud IP, open it in a local browser, copy Page Source, and paste it below. All scripts and popup ads are stripped before parsing.
              </p>
            </div>

            <textarea
              id="webseries-html-import"
              name="webseriesHtml"
              value={htmlInput}
              onChange={(e) => setHtmlInput(e.target.value)}
              rows={4}
              placeholder="Paste watchapne.biz/web-series HTML source here..."
              className="w-full rounded-xl border border-white/10 bg-[#0C0E14] p-3 text-xs text-zinc-200 placeholder:text-zinc-500 focus:border-white/40 focus:outline-none"
            />

            {importFeedback && (
              <p className="text-xs text-zinc-300">{importFeedback}</p>
            )}

            <button
              type="button"
              onClick={handleImportHtml}
              disabled={importing || !htmlInput.trim()}
              className="tv-focusable inline-flex items-center gap-2 rounded-lg bg-[#E50914] px-4 py-2 text-xs font-semibold text-white transition-colors hover:bg-[#F42432] disabled:opacity-40"
            >
              <Upload className="h-3.5 w-3.5" aria-hidden="true" />
              <span>{importing ? 'Parsing & Stripping Ads...' : 'Parse Web Series HTML'}</span>
            </button>
          </div>
        </div>
      </div>
    </div>
  );
}
