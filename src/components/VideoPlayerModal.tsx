import { useCallback, useEffect, useRef, useState } from 'react';
import Hls from 'hls.js';
import {
  Airplay,
  AlertCircle,
  ArrowLeft,
  ChevronLeft,
  ChevronRight,
  Loader2,
  Maximize,
  Minimize,
  Pause,
  Play,
  RotateCcw,
  RotateCw,
  Volume2,
  VolumeX,
} from 'lucide-react';
import { apiUrl, resolveMediaUrl } from '../lib/api.ts';
import type { EpisodeEntry, PlayResolveResponse } from '../types.ts';

interface AppleVideoElement extends HTMLVideoElement {
  webkitShowPlaybackTargetPicker?: () => void;
  webkitEnterFullscreen?: () => void;
}

interface WebkitElement extends HTMLElement {
  webkitRequestFullscreen?: () => Promise<void> | void;
}

interface WebkitDocument extends Document {
  webkitFullscreenElement?: Element | null;
  webkitExitFullscreen?: () => Promise<void> | void;
}

interface VideoPlayerModalProps {
  targetUrl: string;
  targetTitle: string;
  episodes?: EpisodeEntry[];
  activeEpisodeIndex?: number;
  initialTimeSeconds?: number;
  onProgress?: (url: string, positionSeconds: number, durationSeconds: number) => void;
  onSelectEpisode?: (index: number) => void;
  onClose: () => void;
}

function formatDuration(seconds: number): string {
  if (!Number.isFinite(seconds) || seconds < 0) return '0:00';
  const total = Math.floor(seconds);
  const hrs = Math.floor(total / 3600);
  const mins = Math.floor((total % 3600) / 60);
  const secs = total % 60;
  if (hrs > 0) {
    return `${hrs}:${String(mins).padStart(2, '0')}:${String(secs).padStart(2, '0')}`;
  }
  return `${mins}:${String(secs).padStart(2, '0')}`;
}

export function VideoPlayerModal({
  targetUrl,
  targetTitle,
  episodes = [],
  activeEpisodeIndex = -1,
  initialTimeSeconds = 0,
  onProgress,
  onSelectEpisode,
  onClose,
}: VideoPlayerModalProps) {
  const [mirrorIndex, setMirrorIndex] = useState(0);
  const [streamData, setStreamData] = useState<PlayResolveResponse | null>(null);
  const [loading, setLoading] = useState(true);
  const [error, setError] = useState<string | null>(null);
  const [useMp4Fallback, setUseMp4Fallback] = useState(false);
  const [useStreamProxy, setUseStreamProxy] = useState(false);

  const [isPlaying, setIsPlaying] = useState(false);
  const [isMuted, setIsMuted] = useState(false);
  const [volume, setVolume] = useState(1);
  const [currentTime, setCurrentTime] = useState(0);
  const [duration, setDuration] = useState(0);
  const [isFullscreen, setIsFullscreen] = useState(false);
  const [controlsVisible, setControlsVisible] = useState(true);
  const [hudText, setHudText] = useState<string | null>(null);
  const [airplaySupported, setAirplaySupported] = useState(false);

  const containerRef = useRef<HTMLDivElement>(null);
  const stageRef = useRef<HTMLDivElement>(null);
  const seekBarRef = useRef<HTMLDivElement>(null);
  const videoRef = useRef<HTMLVideoElement>(null);
  const playBtnRef = useRef<HTMLButtonElement>(null);
  const hlsRef = useRef<Hls | null>(null);
  const lastProgressSyncRef = useRef(0);
  const appliedInitialSeekRef = useRef(false);
  const hideTimerRef = useRef<ReturnType<typeof setTimeout> | null>(null);
  const hudTimerRef = useRef<ReturnType<typeof setTimeout> | null>(null);
  const isScrubbingRef = useRef(false);

  const scrubToClientX = useCallback(
    (clientX: number, barEl: HTMLElement) => {
      const video = videoRef.current;
      if (!video || !Number.isFinite(duration) || duration <= 0) return;
      const rect = barEl.getBoundingClientRect();
      if (rect.width <= 0) return;
      const ratio = Math.max(0, Math.min(1, (clientX - rect.left) / rect.width));
      video.currentTime = ratio * duration;
      setCurrentTime(video.currentTime);
    },
    [duration]
  );

  const showHud = useCallback((label: string) => {
    setHudText(label);
    if (hudTimerRef.current) clearTimeout(hudTimerRef.current);
    hudTimerRef.current = setTimeout(() => setHudText(null), 900);
  }, []);

  const revealControls = useCallback(() => {
    setControlsVisible(true);
    if (hideTimerRef.current) clearTimeout(hideTimerRef.current);
    if (isFullscreen && isPlaying) {
      hideTimerRef.current = setTimeout(() => {
        setControlsVisible(false);
      }, 3500);
    }
  }, [isFullscreen, isPlaying]);

  // Reset mirror index when target episode/movie changes
  useEffect(() => {
    setMirrorIndex(0);
    setUseMp4Fallback(false);
    setUseStreamProxy(false);
    setCurrentTime(0);
    setDuration(0);
    appliedInitialSeekRef.current = false;
    lastProgressSyncRef.current = 0;
  }, [targetUrl]);

  const fetchPlayLink = useCallback(async (url: string, mirror: number) => {
    setLoading(true);
    setError(null);
    setUseMp4Fallback(false);
    setUseStreamProxy(false);

    try {
      const res = await fetch(
        apiUrl(`/api/play?url=${encodeURIComponent(url)}&mirror=${mirror}`)
      );
      const data = await res.json();
      if (!res.ok) {
        throw new Error(data.error || `Playback link failed (HTTP ${res.status})`);
      }
      setStreamData(data as PlayResolveResponse);
    } catch (err) {
      setError(
        err instanceof Error ? err.message : 'Unable to extract video link'
      );
      setStreamData(null);
    } finally {
      setLoading(false);
    }
  }, []);

  useEffect(() => {
    fetchPlayLink(targetUrl, mirrorIndex);
  }, [targetUrl, mirrorIndex, fetchPlayLink]);

  // Attach HLS or MP4 stream to <video>
  useEffect(() => {
    const video = videoRef.current;
    if (loading || !video || !streamData) return;

    if (hlsRef.current) {
      hlsRef.current.destroy();
      hlsRef.current = null;
    }

    const rawHlsUrl = !useMp4Fallback ? streamData.hlsUrl : null;
    const hlsUrl =
      rawHlsUrl && useStreamProxy
        ? apiUrl(`/api/stream-proxy?url=${encodeURIComponent(rawHlsUrl)}`)
        : rawHlsUrl;
    const mp4Url = streamData.mp4Url;

    // Prefer native HLS on Safari / iOS first so hardware AirPlay receives the real .m3u8 URL
    const supportsNativeHls = Boolean(
      !useStreamProxy && video.canPlayType('application/vnd.apple.mpegurl')
    );

    if (hlsUrl) {
      if (supportsNativeHls) {
        video.src = hlsUrl;
        video.play().catch(() => {});
      } else if (Hls.isSupported()) {
        const hls = new Hls({
          enableWorker: false,
          lowLatencyMode: false,
        });
        hlsRef.current = hls;
        hls.loadSource(hlsUrl);
        hls.attachMedia(video);
        hls.on(Hls.Events.MANIFEST_PARSED, () => {
          video.play().catch(() => {
            // Autoplay may be blocked until user interaction
          });
        });
        hls.on(Hls.Events.ERROR, (_event, data) => {
          if (data.fatal) {
            hls.destroy();
            hlsRef.current = null;
            if (!useStreamProxy && data.type === Hls.ErrorTypes.NETWORK_ERROR) {
              setUseStreamProxy(true);
            } else if (mp4Url) {
              setUseMp4Fallback(true);
            } else {
              setError('HLS stream failed to load. Try switching server below.');
            }
          }
        });
      } else if (mp4Url) {
        setUseMp4Fallback(true);
      }
    } else if (mp4Url) {
      video.src = mp4Url;
      video.play().catch(() => {});
    }

    const appleVideo = video as AppleVideoElement;
    if (typeof appleVideo.webkitShowPlaybackTargetPicker === 'function') {
      setAirplaySupported(true);
    }

    return () => {
      if (hlsRef.current) {
        hlsRef.current.destroy();
        hlsRef.current = null;
      }
    };
  }, [loading, streamData, useMp4Fallback, useStreamProxy]);

  const togglePlay = useCallback(() => {
    const video = videoRef.current;
    if (!video) return;
    if (video.paused) {
      video.play().catch(() => {});
    } else {
      video.pause();
    }
  }, []);

  const seekBy = useCallback((deltaSeconds: number) => {
    const video = videoRef.current;
    if (!video || !Number.isFinite(video.duration)) return;
    video.currentTime = Math.max(
      0,
      Math.min(video.duration, video.currentTime + deltaSeconds)
    );
  }, []);

  const toggleMute = useCallback(() => {
    const video = videoRef.current;
    if (!video) return;
    video.muted = !video.muted;
    setIsMuted(video.muted);
  }, []);

  const handleVolumeChange = useCallback((nextVol: number) => {
    const clamped = Math.max(0, Math.min(1, nextVol));
    setVolume(clamped);
    const video = videoRef.current;
    if (!video) return;
    video.volume = clamped;
    video.muted = clamped === 0;
    setIsMuted(video.muted);
  }, []);

  const toggleFullscreen = useCallback(() => {
    const video = videoRef.current as AppleVideoElement | null;
    const target = (stageRef.current || video || containerRef.current) as WebkitElement | null;
    const doc = document as WebkitDocument;
    if (!target) return;

    const activeFs = doc.fullscreenElement || doc.webkitFullscreenElement;
    if (activeFs) {
      if (typeof doc.exitFullscreen === 'function') {
        doc.exitFullscreen().catch(() => {});
      } else if (typeof doc.webkitExitFullscreen === 'function') {
        doc.webkitExitFullscreen();
      }
      return;
    }

    if (typeof target.requestFullscreen === 'function') {
      target.requestFullscreen().catch(() => {
        if (typeof target.webkitRequestFullscreen === 'function') {
          target.webkitRequestFullscreen();
        } else {
          video?.webkitEnterFullscreen?.();
        }
      });
    } else if (typeof target.webkitRequestFullscreen === 'function') {
      target.webkitRequestFullscreen();
    } else {
      video?.webkitEnterFullscreen?.();
    }
  }, []);

  useEffect(() => {
    const doc = document as WebkitDocument;
    const video = videoRef.current;
    const syncFs = () => {
      setIsFullscreen(Boolean(doc.fullscreenElement || doc.webkitFullscreenElement));
    };
    const onWebkitBegin = () => setIsFullscreen(true);
    const onWebkitEnd = () => setIsFullscreen(false);

    document.addEventListener('fullscreenchange', syncFs);
    document.addEventListener('webkitfullscreenchange', syncFs);
    video?.addEventListener('webkitbeginfullscreen', onWebkitBegin);
    video?.addEventListener('webkitendfullscreen', onWebkitEnd);
    return () => {
      document.removeEventListener('fullscreenchange', syncFs);
      document.removeEventListener('webkitfullscreenchange', syncFs);
      video?.removeEventListener('webkitbeginfullscreen', onWebkitBegin);
      video?.removeEventListener('webkitendfullscreen', onWebkitEnd);
    };
  }, [streamData]);

  // Auto-hide controls in fullscreen after 3.5s of inactivity while playing
  useEffect(() => {
    if (!isFullscreen || !isPlaying) {
      setControlsVisible(true);
      if (hideTimerRef.current) clearTimeout(hideTimerRef.current);
      return;
    }
    revealControls();
    return () => {
      if (hideTimerRef.current) clearTimeout(hideTimerRef.current);
    };
  }, [isFullscreen, isPlaying, revealControls]);

  // Auto-focus video stage (or Play button) once stream resolves so D-pad Left/Right seeks and OK plays/pauses
  useEffect(() => {
    if (!loading && !error && streamData) {
      requestAnimationFrame(() => {
        if (!streamData.embedUrl && stageRef.current) {
          stageRef.current.focus({ preventScroll: true });
        } else {
          playBtnRef.current?.focus({ preventScroll: true });
        }
      });
    }
  }, [loading, error, streamData]);

  const openAirPlayPicker = useCallback(() => {
    const video = videoRef.current as AppleVideoElement | null;
    video?.webkitShowPlaybackTargetPicker?.();
  }, []);

  // Media-specific keyboard & TV D-pad shortcuts while watching
  useEffect(() => {
    const onKey = (e: KeyboardEvent) => {
      revealControls();
      const target = e.target as HTMLElement | null;
      const isStageFocused =
        target === stageRef.current ||
        target === videoRef.current ||
        target === seekBarRef.current ||
        (isFullscreen && !controlsVisible);

      if (isStageFocused && !streamData?.embedUrl && !loading && !error) {
        if (e.key === 'ArrowLeft') {
          e.preventDefault();
          e.stopPropagation();
          seekBy(-15);
          showHud('-15s');
          return;
        }
        if (e.key === 'ArrowRight') {
          e.preventDefault();
          e.stopPropagation();
          seekBy(15);
          showHud('+15s');
          return;
        }
        if (e.key === 'Enter' || e.key === ' ') {
          e.preventDefault();
          e.stopPropagation();
          togglePlay();
          showHud(videoRef.current?.paused ? 'Playing' : 'Paused');
          return;
        }
      }

      if (e.key === ' ' && target?.tagName !== 'BUTTON') {
        e.preventDefault();
        togglePlay();
        showHud(videoRef.current?.paused ? 'Playing' : 'Paused');
      } else if (e.key.toLowerCase() === 'k') {
        e.preventDefault();
        togglePlay();
        showHud(videoRef.current?.paused ? 'Playing' : 'Paused');
      } else if (e.key.toLowerCase() === 'm') {
        e.preventDefault();
        toggleMute();
      } else if (e.key.toLowerCase() === 'f') {
        e.preventDefault();
        toggleFullscreen();
      }
    };
    window.addEventListener('keydown', onKey, { capture: true });
    return () => window.removeEventListener('keydown', onKey, { capture: true });
  }, [
    togglePlay,
    toggleMute,
    toggleFullscreen,
    seekBy,
    revealControls,
    showHud,
    isFullscreen,
    controlsVisible,
    streamData?.embedUrl,
    loading,
    error,
  ]);

  const hasPrevEpisode =
    episodes.length > 0 &&
    activeEpisodeIndex >= 0 &&
    activeEpisodeIndex < episodes.length - 1;
  const hasNextEpisode =
    episodes.length > 0 && activeEpisodeIndex > 0;

  const activeFormat = streamData
    ? !useMp4Fallback && streamData.hlsUrl
      ? 'HLS Stream'
      : streamData.mp4Url
        ? 'Direct MP4'
        : 'Embed Player'
    : '';

  return (
    <div
      ref={containerRef}
      data-tv-modal="true"
      role="dialog"
      aria-modal="true"
      aria-label={`Playing ${streamData?.title || targetTitle}`}
      onMouseMove={revealControls}
      onPointerDown={revealControls}
      className={`fixed inset-0 z-50 flex flex-col bg-[#050608] text-zinc-100 ${
        isFullscreen && !controlsVisible ? 'cursor-none' : ''
      }`}
    >
      {/* Top Player Bar */}
      <header
        className={`flex items-center justify-between gap-4 border-b border-white/10 bg-[#090A0F]/95 px-5 py-3.5 transition-opacity duration-200 sm:px-8 ${
          isFullscreen && !controlsVisible ? 'pointer-events-none opacity-0' : 'opacity-100'
        }`}
      >
        <div className="flex min-w-0 items-center gap-4">
          <button
            type="button"
            onClick={onClose}
            autoFocus
            className="tv-focusable inline-flex items-center gap-2 rounded-lg border border-white/15 bg-white/5 px-3.5 py-2 text-xs font-medium text-zinc-100 transition-colors hover:bg-white/15 whitespace-nowrap shrink-0"
          >
            <ArrowLeft className="h-4 w-4" aria-hidden="true" />
            <span>Back</span>
          </button>
          <div className="min-w-0">
            <h2 className="truncate font-display text-base font-semibold text-white sm:text-lg">
              {streamData?.title || targetTitle}
            </h2>
            {streamData && (
              <p className="truncate text-xs text-zinc-400 tabular-nums">
                {activeFormat} · D-Pad Left/Right: ±15s · OK: Play/Pause · Down: Controls · F: Fullscreen
              </p>
            )}
          </div>
        </div>
      </header>

      {/* Main Video Stage */}
      <div
        ref={stageRef}
        tabIndex={!streamData?.embedUrl && !loading && !error ? 0 : undefined}
        aria-label="Video player stage — Left/Right to seek 15 seconds, Enter to play or pause, Down for controls"
        className={`tv-video-stage relative flex min-h-0 flex-1 items-center justify-center overflow-hidden bg-black focus:outline-none ${
          !streamData?.embedUrl && !loading && !error ? 'tv-focusable' : ''
        }`}
      >
        {hudText && (
          <div className="pointer-events-none absolute z-30 rounded-xl border border-white/20 bg-black/80 px-5 py-2.5 font-display text-lg font-bold text-white shadow-2xl backdrop-blur-sm">
            {hudText}
          </div>
        )}
        {loading ? (
          <div className="flex flex-col items-center gap-4 p-8 text-center">
            <Loader2 className="h-10 w-10 animate-spin text-[#E50914]" aria-hidden="true" />
            <div className="space-y-1">
              <p className="font-display text-base font-semibold text-white">
                Resolving clean video link...
              </p>
              <p className="text-xs text-zinc-400">
                Bypassing ad redirects and extracting direct stream
              </p>
            </div>
          </div>
        ) : error ? (
          <div className="flex max-w-md flex-col items-center gap-4 rounded-2xl border border-red-500/30 bg-[#13151E] p-7 text-center">
            <AlertCircle className="h-10 w-10 text-red-400" aria-hidden="true" />
            <div className="space-y-1.5">
              <h3 className="font-display text-lg font-semibold text-white">
                Stream Unavailable
              </h3>
              <p className="text-xs leading-relaxed text-zinc-300">{error}</p>
            </div>
            <div className="flex items-center gap-3">
              <button
                type="button"
                onClick={() => fetchPlayLink(targetUrl, mirrorIndex)}
                className="tv-focusable rounded-lg bg-[#E50914] px-4 py-2 text-xs font-semibold text-white hover:bg-[#F42432]"
              >
                Retry Stream
              </button>
              <button
                type="button"
                onClick={onClose}
                className="tv-focusable rounded-lg border border-white/15 bg-white/5 px-4 py-2 text-xs font-medium text-zinc-200 hover:bg-white/10"
              >
                Close
              </button>
            </div>
          </div>
        ) : streamData?.embedUrl && !streamData.hlsUrl && !streamData.mp4Url ? (
          <iframe
            src={streamData.embedUrl}
            title={streamData.title}
            sandbox="allow-scripts allow-same-origin allow-presentation"
            allow="autoplay; fullscreen; picture-in-picture"
            allowFullScreen
            className="h-full w-full border-0"
          />
        ) : (
          <>
            <video
              ref={videoRef}
              poster={resolveMediaUrl(streamData?.posterUrl) || undefined}
              playsInline
              onClick={togglePlay}
              {...({ 'x-webkit-airplay': 'allow' } as Record<string, string>)}
              onPlay={() => setIsPlaying(true)}
              onPause={() => setIsPlaying(false)}
              onDurationChange={(e) => {
                const d = e.currentTarget.duration;
                if (Number.isFinite(d) && d > 0) setDuration(d);
              }}
              onLoadedMetadata={(e) => {
                const video = e.currentTarget;
                if (Number.isFinite(video.duration) && video.duration > 0) {
                  setDuration(video.duration);
                }
                if (
                  !appliedInitialSeekRef.current &&
                  initialTimeSeconds > 5 &&
                  Number.isFinite(video.duration) &&
                  initialTimeSeconds < video.duration - 5
                ) {
                  appliedInitialSeekRef.current = true;
                  video.currentTime = initialTimeSeconds;
                  setCurrentTime(initialTimeSeconds);
                }
              }}
              onTimeUpdate={(e) => {
                const video = e.currentTarget;
                setCurrentTime(video.currentTime);
                if (Number.isFinite(video.duration) && video.duration > 0) {
                  setDuration(video.duration);
                }
                if (!onProgress) return;
                const now = Date.now();
                if (now - lastProgressSyncRef.current < 3000) return;
                if (video.currentTime > 0 && Number.isFinite(video.duration) && video.duration > 0) {
                  lastProgressSyncRef.current = now;
                  onProgress(targetUrl, video.currentTime, video.duration);
                }
              }}
              onVolumeChange={(e) => {
                setIsMuted(e.currentTarget.muted);
                setVolume(e.currentTarget.volume);
              }}
              onError={() => {
                if (!useMp4Fallback && streamData?.mp4Url) {
                  setUseMp4Fallback(true);
                } else {
                  setError('Video playback error. Try switching to another server below.');
                }
              }}
              className="h-full max-h-full w-full cursor-pointer object-contain"
            />
            {!isPlaying && !hudText && (
              <button
                type="button"
                onClick={togglePlay}
                aria-label="Play video"
                className="absolute z-20 flex h-16 w-16 items-center justify-center rounded-full border border-white/25 bg-black/75 text-white shadow-2xl transition-transform hover:scale-110 hover:bg-[#E50914]"
              >
                <Play className="ml-0.5 h-7 w-7 fill-current" aria-hidden="true" />
              </button>
            )}
          </>
        )}
      </div>

      {/* TV Remote Playback Controls & Server Switcher Footer */}
      <footer
        className={`flex flex-col gap-3 border-t border-white/10 bg-[#090A0F]/95 px-5 py-3.5 transition-opacity duration-200 sm:px-8 ${
          isFullscreen && !controlsVisible ? 'pointer-events-none opacity-0' : 'opacity-100'
        }`}
      >
        {/* Custom D-Pad-Accessible Progress / Seek Bar */}
        {!streamData?.embedUrl && !loading && !error && (
          <div className="flex items-center gap-3">
            <span className="w-12 text-right text-xs text-zinc-400 tabular-nums">
              {formatDuration(currentTime)}
            </span>
            <div
              ref={seekBarRef}
              role="slider"
              tabIndex={0}
              aria-label="Seek timeline — Left/Right to scrub 15 seconds"
              aria-valuemin={0}
              aria-valuemax={Math.floor(duration)}
              aria-valuenow={Math.floor(currentTime)}
              onPointerDown={(e) => {
                isScrubbingRef.current = true;
                e.currentTarget.setPointerCapture?.(e.pointerId);
                scrubToClientX(e.clientX, e.currentTarget);
              }}
              onPointerMove={(e) => {
                if (!isScrubbingRef.current) return;
                scrubToClientX(e.clientX, e.currentTarget);
              }}
              onPointerUp={(e) => {
                if (!isScrubbingRef.current) return;
                isScrubbingRef.current = false;
                e.currentTarget.releasePointerCapture?.(e.pointerId);
              }}
              onPointerCancel={() => {
                isScrubbingRef.current = false;
              }}
              className="tv-focusable group relative flex h-6 flex-1 cursor-pointer touch-none items-center rounded-full px-1"
            >
              <div className="relative h-1.5 w-full overflow-hidden rounded-full bg-white/15 group-hover:h-2">
                <div
                  className="h-full rounded-full bg-[#E50914] transition-[width] duration-150"
                  style={{
                    width: `${duration > 0 ? Math.min(100, (currentTime / duration) * 100) : 0}%`,
                  }}
                />
              </div>
            </div>
            <span className="w-12 text-xs text-zinc-400 tabular-nums">
              {formatDuration(duration)}
            </span>
          </div>
        )}

        <div className="flex flex-wrap items-center justify-between gap-4">
        {/* Playback Transport Controls */}
        <div className="flex flex-wrap items-center gap-2">
          {!streamData?.embedUrl && (
            <>
              <button
                type="button"
                onClick={() => seekBy(-15)}
                aria-label="Rewind 15 seconds"
                className="tv-focusable inline-flex items-center gap-1.5 rounded-lg border border-white/10 bg-[#13151E] px-3 py-2 text-xs font-medium text-zinc-200 hover:border-white/30 hover:text-white"
              >
                <RotateCcw className="h-3.5 w-3.5" aria-hidden="true" />
                <span className="tabular-nums">-15s</span>
              </button>
              <button
                ref={playBtnRef}
                type="button"
                onClick={togglePlay}
                className="tv-focusable inline-flex items-center gap-2 rounded-lg bg-[#E50914] px-4 py-2 text-xs font-semibold text-white hover:bg-[#F42432]"
              >
                {isPlaying ? (
                  <>
                    <Pause className="h-3.5 w-3.5 fill-current" aria-hidden="true" />
                    <span>Pause</span>
                  </>
                ) : (
                  <>
                    <Play className="h-3.5 w-3.5 fill-current" aria-hidden="true" />
                    <span>Play</span>
                  </>
                )}
              </button>
              <button
                type="button"
                onClick={() => seekBy(15)}
                aria-label="Forward 15 seconds"
                className="tv-focusable inline-flex items-center gap-1.5 rounded-lg border border-white/10 bg-[#13151E] px-3 py-2 text-xs font-medium text-zinc-200 hover:border-white/30 hover:text-white"
              >
                <span className="tabular-nums">+15s</span>
                <RotateCw className="h-3.5 w-3.5" aria-hidden="true" />
              </button>
              <button
                type="button"
                onClick={toggleMute}
                aria-label={isMuted ? 'Unmute' : 'Mute'}
                className="tv-focusable inline-flex items-center gap-1.5 rounded-lg border border-white/10 bg-[#13151E] px-3 py-2 text-xs font-medium text-zinc-200 hover:border-white/30 hover:text-white"
              >
                {isMuted || volume === 0 ? (
                  <VolumeX className="h-3.5 w-3.5" aria-hidden="true" />
                ) : (
                  <Volume2 className="h-3.5 w-3.5" aria-hidden="true" />
                )}
              </button>
              <input
                id="player-volume-slider"
                name="volume"
                type="range"
                min={0}
                max={1}
                step={0.05}
                value={isMuted ? 0 : volume}
                onChange={(e) => handleVolumeChange(Number.parseFloat(e.target.value))}
                aria-label="Volume"
                className="tv-focusable hidden h-1.5 w-20 cursor-pointer accent-[#E50914] sm:block"
              />
            </>
          )}

          <button
            type="button"
            onClick={toggleFullscreen}
            aria-label={isFullscreen ? 'Exit fullscreen' : 'Toggle fullscreen'}
            className="tv-focusable inline-flex items-center gap-1.5 rounded-lg border border-white/10 bg-[#13151E] px-3 py-2 text-xs font-medium text-zinc-200 hover:border-white/30 hover:text-white"
          >
            {isFullscreen ? (
              <Minimize className="h-3.5 w-3.5" aria-hidden="true" />
            ) : (
              <Maximize className="h-3.5 w-3.5" aria-hidden="true" />
            )}
            <span className="hidden sm:inline">{isFullscreen ? 'Exit Fullscreen' : 'Fullscreen'}</span>
          </button>

          {airplaySupported && !streamData?.embedUrl && (
            <button
              type="button"
              onClick={openAirPlayPicker}
              aria-label="AirPlay to TV"
              className="tv-focusable inline-flex items-center gap-1.5 rounded-lg border border-white/10 bg-[#13151E] px-3 py-2 text-xs font-medium text-zinc-200 hover:border-white/30 hover:text-white"
            >
              <Airplay className="h-3.5 w-3.5" aria-hidden="true" />
              <span>AirPlay</span>
            </button>
          )}

          {/* Previous / Next Episode Navigation */}
          {onSelectEpisode && episodes.length > 1 && (
            <div className="flex items-center gap-2 pl-2">
              <button
                type="button"
                disabled={!hasPrevEpisode}
                onClick={() => hasPrevEpisode && onSelectEpisode(activeEpisodeIndex + 1)}
                className="tv-focusable inline-flex items-center gap-1 rounded-lg border border-white/10 bg-[#13151E] px-3 py-2 text-xs font-medium text-zinc-200 hover:border-white/30 disabled:opacity-35"
              >
                <ChevronLeft className="h-3.5 w-3.5" aria-hidden="true" />
                <span>Older Ep</span>
              </button>
              <button
                type="button"
                disabled={!hasNextEpisode}
                onClick={() => hasNextEpisode && onSelectEpisode(activeEpisodeIndex - 1)}
                className="tv-focusable inline-flex items-center gap-1 rounded-lg border border-white/10 bg-[#13151E] px-3 py-2 text-xs font-medium text-zinc-200 hover:border-white/30 disabled:opacity-35"
              >
                <span>Newer Ep</span>
                <ChevronRight className="h-3.5 w-3.5" aria-hidden="true" />
              </button>
            </div>
          )}
        </div>

        {/* Server / Mirror Switcher */}
        {streamData && streamData.mirrors.length > 0 && (
          <div className="flex flex-wrap items-center gap-2">
            <span className="text-xs text-zinc-400">Server:</span>
            {streamData.mirrors.map((m) => {
              const active = m.index === streamData.activeMirrorIndex;
              return (
                <button
                  key={m.index}
                  type="button"
                  onClick={() => setMirrorIndex(m.index)}
                  className={`tv-focusable rounded-lg px-3 py-1.5 text-xs font-medium transition-colors whitespace-nowrap shrink-0 ${
                    active
                      ? 'bg-white text-black'
                      : 'border border-white/10 bg-[#13151E] text-zinc-300 hover:border-white/30 hover:text-white'
                  }`}
                >
                  {m.label}
                </button>
              );
            })}
          </div>
        )}
        </div>
      </footer>
    </div>
  );
}
