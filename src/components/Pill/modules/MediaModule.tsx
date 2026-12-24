import { motion, AnimatePresence } from "motion/react";
import { useState, useCallback, useRef, useMemo, useEffect, useLayoutEffect, useId } from "react";
import type { MediaInfo, MediaTimeline, MediaPlaybackInfo } from "../../../hooks/useMediaSession";
import { microInteractions, gpuLayerHints, prefersReducedMotion } from "../animations";

// =============================================================================
// Media Playing Indicator (animated bars for idle/hover)
// =============================================================================

interface MediaIndicatorProps {
  isPlaying: boolean;
}

export function MediaIndicator({ isPlaying }: MediaIndicatorProps) {
  return (
    <div className="flex items-end gap-0.5 h-3 ml-1" style={gpuLayerHints.transform}>
      {[0, 1, 2].map(i => (
        <motion.div
          key={i}
          className="w-0.5 bg-blue-400 rounded-full"
          animate={{
            height: isPlaying
              ? ["4px", "12px", "6px", "10px", "4px"]
              : "4px",
          }}
          transition={{
            duration: 0.8,
            repeat: isPlaying ? Infinity : 0,
            delay: i * 0.15,
            ease: "easeInOut",
          }}
          style={gpuLayerHints.transform}
        />
      ))}
    </div>
  );
}

// =============================================================================
// Media Compact View (for idle/hover state)
// =============================================================================

interface MediaCompactProps {
  media: MediaInfo;
  onPlayPause?: () => void;
}

export function MediaCompact({ media, onPlayPause }: MediaCompactProps) {
  return (
    <div
      className="flex items-center gap-2 px-1 cursor-pointer"
      onClick={onPlayPause}
    >
      <MediaIndicator isPlaying={media.isPlaying} />
      <span className="text-[12px] text-white/90 truncate max-w-[80px]">
        {media.title || "Unknown"}
      </span>
    </div>
  );
}

// =============================================================================
// Seekbar Component
// =============================================================================

// Cache for formatted times to avoid repeated calculations
const timeCache = new Map<number, string>();
const MAX_TIME_CACHE_SIZE = 100;

function formatTime(ms: number): string {
  const cached = timeCache.get(ms);
  if (cached) return cached;
  
  const totalSeconds = Math.floor(ms / 1000);
  const minutes = Math.floor(totalSeconds / 60);
  const seconds = totalSeconds % 60;
  const result = `${minutes}:${seconds.toString().padStart(2, "0")}`;
  
  // Limit cache size
  if (timeCache.size > MAX_TIME_CACHE_SIZE) {
    timeCache.clear();
  }
  timeCache.set(ms, result);
  
  return result;
}

interface SeekBarProps {
  timeline: MediaTimeline;
  accentColor?: string;
  isPlaying?: boolean;
  onSeek: (positionMs: number) => void;
}

// Wave seek bar geometry (px)
const BAR_HEIGHT = 18;
const WAVE_LENGTH = 20;      // distance between crests
const WAVE_AMPLITUDE = 3.2;  // crest height while playing (flattens to 0 when paused)
const WAVE_SPEED_HZ = 1.1;   // crests per second travelling toward the thumb
const THUMB_GAP = 5;         // space between the lines and the thumb
const STROKE = 3;

/**
 * Seek bar whose played portion is a travelling sine wave. While playing the wave
 * flows toward the thumb; on pause it eases flat into a straight line. Progress is
 * interpolated between polls (~600ms apart) so the thumb glides instead of jumping.
 *
 * Drawing happens in a requestAnimationFrame loop that writes SVG attributes via refs
 * (no React re-render per frame), and the loop stops once paused and settled.
 */
function SeekBar({ timeline, accentColor, isPlaying = false, onSeek }: SeekBarProps) {
  const accent = accentColor || "#3B82F6";
  const gradientId = useId().replace(/:/g, "");
  const [isDragging, setIsDragging] = useState(false);
  const [dragPosition, setDragPosition] = useState(0);
  const [width, setWidth] = useState(0);
  const barRef = useRef<HTMLDivElement>(null);
  const playedRef = useRef<SVGPathElement>(null);
  const restRef = useRef<SVGLineElement>(null);
  const thumbRef = useRef<SVGGElement>(null);

  // Track the bar's pixel width (the wave is drawn in real pixels so it never stretches).
  useLayoutEffect(() => {
    const el = barRef.current;
    if (!el) return;
    const update = () => setWidth(el.getBoundingClientRect().width);
    update();
    const ro = new ResizeObserver(update);
    ro.observe(el);
    return () => ro.disconnect();
  }, []);

  // Everything the animation loop reads, refreshed every render.
  const receivedAtRef = useRef(performance.now());
  useEffect(() => {
    receivedAtRef.current = performance.now();
  }, [timeline.positionMs]);
  const liveRef = useRef({ positionMs: 0, durationMs: 0, isPlaying, isDragging, dragPosition, width });
  liveRef.current = {
    positionMs: timeline.positionMs,
    durationMs: timeline.durationMs,
    isPlaying,
    isDragging,
    dragPosition,
    width,
  };

  const anim = useRef({ raf: 0, amp: isPlaying ? WAVE_AMPLITUDE : 0, phase: 0, last: 0 });

  const draw = useCallback((now: number) => {
    const L = liveRef.current;
    const a = anim.current;
    const dt = a.last ? Math.min(0.1, (now - a.last) / 1000) : 0;
    a.last = now;

    // Amplitude eases toward its target; phase advances only while playing.
    const targetAmp = L.isPlaying ? WAVE_AMPLITUDE : 0;
    a.amp = prefersReducedMotion ? targetAmp : a.amp + (targetAmp - a.amp) * Math.min(1, dt * 7);
    if (L.isPlaying && !prefersReducedMotion) {
      a.phase -= dt * WAVE_SPEED_HZ * Math.PI * 2;
    }

    const w = L.width;
    if (w > 0) {
      let p: number;
      if (L.isDragging) p = L.dragPosition;
      else if (L.durationMs > 0) {
        const elapsed = L.isPlaying ? now - receivedAtRef.current : 0;
        p = (L.positionMs + elapsed) / L.durationMs;
      } else p = 0;
      p = Math.max(0, Math.min(1, p));

      const mid = BAR_HEIGHT / 2;
      const start = STROKE / 2;
      const endX = w - STROKE / 2;
      const thumbX = start + p * (endX - start);

      // Played wave: tapers to the centre line at both ends so it meets the
      // start cap and the thumb cleanly.
      const waveEnd = thumbX - THUMB_GAP;
      let d = "";
      if (waveEnd > start + 1) {
        const k = (Math.PI * 2) / WAVE_LENGTH;
        for (let x = start; x <= waveEnd; x += 1.5) {
          const taper = Math.min(1, (x - start) / 8, (waveEnd - x) / 10);
          const y = mid + a.amp * taper * Math.sin(x * k + a.phase);
          d += (d ? "L" : "M") + x.toFixed(1) + " " + y.toFixed(2);
        }
        d += "L" + waveEnd.toFixed(1) + " " + mid;
      }
      playedRef.current?.setAttribute("d", d);

      // Remaining track: plain line from just after the thumb to the end.
      const restStart = thumbX + THUMB_GAP;
      if (restRef.current) {
        const visible = restStart < endX;
        restRef.current.setAttribute("x1", String(visible ? restStart : endX));
        restRef.current.setAttribute("x2", String(endX));
        restRef.current.style.opacity = visible ? "1" : "0";
      }
      thumbRef.current?.setAttribute("transform", "translate(" + thumbX.toFixed(1) + " " + mid + ")");
    }

    // Keep animating while playing or still easing flat; otherwise rest.
    const settled = !L.isPlaying && Math.abs(a.amp - targetAmp) < 0.02;
    a.raf = settled ? 0 : requestAnimationFrame(draw);
  }, []);

  // (Re)start the loop whenever anything visual changes.
  useEffect(() => {
    if (anim.current.raf) return;
    anim.current.last = 0;
    anim.current.raf = requestAnimationFrame(draw);
  }, [draw, isPlaying, isDragging, dragPosition, width, timeline.positionMs, timeline.durationMs]);

  useEffect(() => {
    const a = anim.current;
    return () => {
      cancelAnimationFrame(a.raf);
      a.raf = 0;
    };
  }, []);

  const handlePointerDown = useCallback(
    (e: React.PointerEvent) => {
      if (!timeline.canSeek || !barRef.current) return;
      e.preventDefault();
      (e.currentTarget as HTMLElement).setPointerCapture(e.pointerId);
      const rect = barRef.current.getBoundingClientRect();
      const pos = Math.max(0, Math.min(1, (e.clientX - rect.left) / rect.width));
      setDragPosition(pos);
      setIsDragging(true);
    },
    [timeline.canSeek]
  );

  const handlePointerMove = useCallback(
    (e: React.PointerEvent) => {
      if (!isDragging || !barRef.current) return;
      const rect = barRef.current.getBoundingClientRect();
      const pos = Math.max(0, Math.min(1, (e.clientX - rect.left) / rect.width));
      setDragPosition(pos);
    },
    [isDragging]
  );

  const handlePointerUp = useCallback(() => {
    if (!isDragging) return;
    setIsDragging(false);
    onSeek(dragPosition * timeline.durationMs);
  }, [isDragging, dragPosition, timeline.durationMs, onSeek]);

  const displayPosition = isDragging
    ? dragPosition * timeline.durationMs
    : timeline.positionMs;

  const handleKeyDown = useCallback(
    (e: React.KeyboardEvent) => {
      if (!timeline.canSeek) return;
      let next: number | null = null;
      switch (e.key) {
        case "ArrowRight":
        case "ArrowUp":
          next = timeline.positionMs + 5000;
          break;
        case "ArrowLeft":
        case "ArrowDown":
          next = timeline.positionMs - 5000;
          break;
        case "Home":
          next = 0;
          break;
        case "End":
          next = timeline.durationMs;
          break;
        default:
          return;
      }
      e.preventDefault();
      onSeek(Math.max(0, Math.min(timeline.durationMs, next)));
    },
    [timeline.canSeek, timeline.positionMs, timeline.durationMs, onSeek]
  );

  return (
    <div className="flex flex-col gap-0.5 w-full px-1">
      <div
        ref={barRef}
        className={`relative w-full group ${timeline.canSeek ? "cursor-pointer" : ""}`}
        style={{ height: BAR_HEIGHT }}
        role="slider"
        aria-label="Seek"
        aria-valuemin={0}
        aria-valuemax={timeline.durationMs}
        aria-valuenow={displayPosition}
        aria-valuetext={formatTime(displayPosition)}
        tabIndex={timeline.canSeek ? 0 : -1}
        onPointerDown={handlePointerDown}
        onPointerMove={handlePointerMove}
        onPointerUp={handlePointerUp}
        onKeyDown={handleKeyDown}
      >
        <svg width="100%" height={BAR_HEIGHT} className="absolute inset-0 overflow-visible pointer-events-none" aria-hidden="true">
          <defs>
            <linearGradient id={`${gradientId}-played`} x1="0" y1="0" x2="1" y2="0">
              <stop offset="0%" stopColor={accent} stopOpacity={0.55} />
              <stop offset="100%" stopColor={accent} stopOpacity={1} />
            </linearGradient>
          </defs>
          {/* Remaining (unplayed) track */}
          <line
            ref={restRef}
            x1={0} y1={BAR_HEIGHT / 2} x2={0} y2={BAR_HEIGHT / 2}
            stroke="rgba(255,255,255,0.18)"
            strokeWidth={STROKE}
            strokeLinecap="round"
          />
          {/* Played wave */}
          <path
            ref={playedRef}
            fill="none"
            stroke={`url(#${gradientId}-played)`}
            strokeWidth={STROKE}
            strokeLinecap="round"
            strokeLinejoin="round"
            style={{ filter: `drop-shadow(0 0 3px ${accent}66)` }}
          />
          {/* Thumb: a rounded vertical pill */}
          <g ref={thumbRef}>
            <rect
              x={-2.5} y={-7.5} width={5} height={15} rx={2.5}
              fill={accent}
              className={`transition-transform duration-150 ${isDragging ? "scale-125" : "group-hover:scale-110"}`}
              style={{ transformBox: "fill-box", transformOrigin: "center", filter: `drop-shadow(0 0 4px ${accent}88)` }}
            />
          </g>
        </svg>
      </div>
      <div className="flex justify-between text-[10px] text-white/50 tabular-nums">
        <span>{formatTime(displayPosition)}</span>
        <span>{formatTime(timeline.durationMs)}</span>
      </div>
    </div>
  );
}

// =============================================================================
// Repeat & Shuffle Icons
// =============================================================================

function RepeatIcon({ mode }: { mode: "none" | "track" | "list" }) {
  if (mode === "track") {
    return (
      <svg width="14" height="14" viewBox="0 0 24 24" fill="currentColor">
        <path d="M7 7h10v3l4-4-4-4v3H5v6h2V7zm10 10H7v-3l-4 4 4 4v-3h12v-6h-2v4z"/>
        <text x="12" y="15" textAnchor="middle" fontSize="8" fill="currentColor">1</text>
      </svg>
    );
  }
  return (
    <svg width="14" height="14" viewBox="0 0 24 24" fill="currentColor">
      <path d="M7 7h10v3l4-4-4-4v3H5v6h2V7zm10 10H7v-3l-4 4 4 4v-3h12v-6h-2v4z"/>
    </svg>
  );
}

function ShuffleIcon() {
  return (
    <svg width="14" height="14" viewBox="0 0 24 24" fill="currentColor">
      <path d="M10.59 9.17L5.41 4 4 5.41l5.17 5.17 1.42-1.41zM14.5 4l2.04 2.04L4 18.59 5.41 20 17.96 7.46 20 9.5V4h-5.5zm.33 9.41l-1.41 1.41 3.13 3.13L14.5 20H20v-5.5l-2.04 2.04-3.13-3.13z"/>
    </svg>
  );
}

// =============================================================================
// Media Expanded View (full controls)
// =============================================================================

// Cache for source labels to avoid repeated string operations
const sourceLabelCache = new Map<string, string | null>();
const MAX_SOURCE_CACHE_SIZE = 50;

/** Derive a short source label from raw app/source ID to avoid wrapping long strings */
function getSourceLabel(appName: string | undefined): string | null {
  if (!appName?.trim()) return null;
  
  const cached = sourceLabelCache.get(appName);
  if (cached !== undefined) return cached;
  
  const lower = appName.toLowerCase();
  let result: string | null;
  
  if (lower.includes("youtube")) result = "YouTube";
  else if (lower.includes("spotify")) result = "Spotify";
  else if (lower.includes("chrome")) result = "Chrome";
  else if (lower.includes("firefox")) result = "Firefox";
  else if (lower.includes("edge")) result = "Edge";
  else if (lower.includes("vlc")) result = "VLC";
  else result = appName.length > 18 ? `${appName.slice(0, 18)}…` : appName;
  
  // Limit cache size
  if (sourceLabelCache.size > MAX_SOURCE_CACHE_SIZE) {
    sourceLabelCache.clear();
  }
  sourceLabelCache.set(appName, result);
  
  return result;
}

interface MediaExpandedProps {
  media: MediaInfo | null;
  recentSources?: string[];
  timeline?: MediaTimeline | null;
  playbackInfo?: MediaPlaybackInfo | null;
  accentColor?: string;
  onPlayPause: () => void;
  onNext: () => void;
  onPrevious: () => void;
  onToggleRepeat?: () => void;
  onToggleShuffle?: () => void;
  onPauseOthers?: () => void;
  onSeek?: (positionMs: number) => void;
}

export function MediaExpanded({
  media,
  recentSources = [],
  timeline,
  playbackInfo,
  accentColor,
  onPlayPause,
  onNext,
  onPrevious,
  onToggleRepeat,
  onToggleShuffle,
  onPauseOthers,
  onSeek,
}: MediaExpandedProps) {
  // Memoize source label to avoid recalculation
  const sourceLabel = useMemo(() => {
    if (!media) return null;
    return getSourceLabel(media.appName);
  }, [media?.appName]);

  if (!media) {
    return (
      <div className="flex flex-col items-center justify-center gap-2 py-4">
        <div className="w-12 h-12 rounded-full bg-white/10 flex items-center justify-center">
          <span className="text-2xl opacity-50">🎵</span>
        </div>
        <span className="text-white/80 text-[13px]">No media playing</span>
        <span className="text-white/60 text-[12px]">
          Play something in Spotify, YouTube, etc.
        </span>
      </div>
    );
  }

  return (
    <div className="flex flex-col gap-3 py-1">
      {/* Now Playing Info */}
      <div className="flex items-center gap-3">
        {/* Album art. Shrinks slightly while paused; a blurred copy behind it gives
            a soft coloured glow. Falls back to a placeholder when the player
            provides no artwork. */}
        <motion.div
          className="relative w-14 h-14 flex-shrink-0"
          animate={{ scale: media.isPlaying ? 1 : 0.9 }}
          transition={{ type: "spring", stiffness: 300, damping: 24 }}
        >
          <AnimatePresence mode="popLayout" initial={false}>
            {media.artworkUrl ? (
              <motion.div
                key={media.artworkUrl}
                className="absolute inset-0"
                initial={{ opacity: 0, scale: 0.92 }}
                animate={{ opacity: 1, scale: 1 }}
                exit={{ opacity: 0 }}
                transition={{ duration: 0.25 }}
              >
                <img
                  src={media.artworkUrl}
                  alt=""
                  aria-hidden="true"
                  className="absolute inset-0 w-full h-full rounded-xl object-cover pointer-events-none"
                  style={{ filter: "blur(10px) saturate(1.4)", opacity: media.isPlaying ? 0.55 : 0.25, transform: "translateY(3px) scale(0.92)" }}
                  draggable={false}
                />
                <img
                  src={media.artworkUrl}
                  alt={media.album ? `Album art: ${media.album}` : "Album art"}
                  className="absolute inset-0 w-full h-full rounded-xl object-cover ring-1 ring-white/10"
                  draggable={false}
                />
              </motion.div>
            ) : (
              <motion.div
                key="placeholder"
                className="absolute inset-0 rounded-xl flex items-center justify-center ring-1 ring-white/10"
                style={{ background: `linear-gradient(135deg, ${accentColor ?? "#3B82F6"}55, #8B5CF633)` }}
                initial={{ opacity: 0 }}
                animate={{ opacity: 1 }}
                exit={{ opacity: 0 }}
              >
                <span className="text-xl" aria-hidden="true">🎵</span>
              </motion.div>
            )}
          </AnimatePresence>
        </motion.div>

        {/* Track info - single line each, source one line */}
        <div className="flex flex-col min-w-0 flex-1">
          <span
            className="text-white font-medium truncate text-pill-md"
            title={media.title || undefined}
          >
            {media.title || "Unknown Track"}
          </span>
          <span
            className="text-pill-muted text-pill-base truncate"
            title={media.artist || undefined}
          >
            {media.artist || "Unknown Artist"}
          </span>
          {sourceLabel && (
            <span
              className="text-white/70 text-pill-base truncate mt-pill-xs"
              title={sourceLabel}
            >
              via {sourceLabel}
            </span>
          )}
        </div>

        {/* Playing indicator */}
        <MediaIndicator isPlaying={media.isPlaying} />
      </div>

      {/* Seekbar */}
      {timeline && timeline.durationMs > 0 && onSeek && (
        <SeekBar
          timeline={timeline}
          accentColor={accentColor}
          isPlaying={media.isPlaying}
          onSeek={onSeek}
        />
      )}

      {/* Controls */}
      <div className="flex items-center justify-center gap-2" role="group" aria-label="Media playback controls">
        {/* Shuffle */}
        {onToggleShuffle && (
          <motion.button
            className="w-7 h-7 rounded-full flex items-center justify-center"
            aria-label={playbackInfo?.isShuffle ? "Disable shuffle" : "Enable shuffle"}
            style={{
              color: playbackInfo?.isShuffle ? (accentColor || "#3B82F6") : "rgba(255,255,255,0.5)",
            }}
            whileHover={microInteractions.icon.whileHover}
            whileTap={microInteractions.icon.whileTap}
            transition={microInteractions.icon.transition}
            onClick={onToggleShuffle}
          >
            <ShuffleIcon />
          </motion.button>
        )}

        {/* Previous */}
        <motion.button
          className="w-9 h-9 rounded-full bg-white/10 flex items-center justify-center text-white"
          aria-label="Previous track"
          whileHover={microInteractions.icon.whileHover}
          whileTap={microInteractions.icon.whileTap}
          style={{ backgroundColor: "rgba(255, 255, 255, 0.1)" }}
          transition={microInteractions.icon.transition}
          onClick={onPrevious}
          onKeyDown={(e) => {
            if (e.key === "Enter" || e.key === " ") {
              e.preventDefault();
              onPrevious();
            }
          }}
        >
          <svg width="16" height="16" viewBox="0 0 24 24" fill="currentColor" aria-hidden="true">
            <path d="M6 6h2v12H6V6zm3.5 6 8.5 6V6l-8.5 6z"/>
          </svg>
        </motion.button>

        {/* Play/Pause */}
        <motion.button
          className="w-12 h-12 rounded-full flex items-center justify-center text-white"
          aria-label={media.isPlaying ? "Pause playback" : "Play playback"}
          style={{ backgroundColor: accentColor ? `${accentColor}40` : "rgba(255, 255, 255, 0.2)" }}
          whileHover={{ scale: 1.05 }}
          whileTap={{ scale: 0.95 }}
          onClick={onPlayPause}
          onKeyDown={(e) => {
            if (e.key === "Enter" || e.key === " ") {
              e.preventDefault();
              onPlayPause();
            }
          }}
        >
          {media.isPlaying ? (
            <svg width="24" height="24" viewBox="0 0 24 24" fill="currentColor" aria-hidden="true">
              <path d="M6 4h4v16H6V4zm8 0h4v16h-4V4z"/>
            </svg>
          ) : (
            <svg width="24" height="24" viewBox="0 0 24 24" fill="currentColor" aria-hidden="true">
              <path d="M8 5v14l11-7L8 5z"/>
            </svg>
          )}
        </motion.button>

        {/* Next */}
        <motion.button
          className="w-9 h-9 rounded-full bg-white/10 flex items-center justify-center text-white"
          aria-label="Next track"
          whileHover={microInteractions.icon.whileHover}
          whileTap={microInteractions.icon.whileTap}
          style={{ backgroundColor: "rgba(255, 255, 255, 0.1)" }}
          transition={microInteractions.icon.transition}
          onClick={onNext}
          onKeyDown={(e) => {
            if (e.key === "Enter" || e.key === " ") {
              e.preventDefault();
              onNext();
            }
          }}
        >
          <svg width="16" height="16" viewBox="0 0 24 24" fill="currentColor" aria-hidden="true">
            <path d="M6 18l8.5-6L6 6v12zm8.5 0h2V6h-2v12z"/>
          </svg>
        </motion.button>

        {/* Repeat */}
        {onToggleRepeat && (
          <motion.button
            className="w-7 h-7 rounded-full flex items-center justify-center"
            aria-label={`Repeat: ${playbackInfo?.repeatMode || "none"}`}
            style={{
              color: playbackInfo?.repeatMode !== "none" ? (accentColor || "#3B82F6") : "rgba(255,255,255,0.5)",
            }}
            whileHover={microInteractions.icon.whileHover}
            whileTap={microInteractions.icon.whileTap}
            transition={microInteractions.icon.transition}
            onClick={onToggleRepeat}
          >
            <RepeatIcon mode={playbackInfo?.repeatMode || "none"} />
          </motion.button>
        )}
      </div>

      {(recentSources.length > 0 || onPauseOthers) && (
        <div className="flex flex-col gap-1.5 mt-1">
          {onPauseOthers && (
            <button
              type="button"
              className="self-center px-2 py-1 rounded text-[10px] bg-white/10 text-white/75 hover:text-white hover:bg-white/15 transition-colors"
              aria-label="Pause audio in other apps"
              onClick={onPauseOthers}
            >
              Pause other sessions
            </button>
          )}
          {recentSources.length > 0 && (
            <div className="flex flex-wrap gap-1 justify-center">
              {recentSources.slice(0, 5).map((source) => (
                <span
                  key={source}
                  className={`text-[10px] px-1.5 py-0.5 rounded border ${
                    source === media?.appName
                      ? "bg-white/15 text-white border-white/20"
                      : "bg-white/5 text-white/60 border-white/10"
                  }`}
                  aria-label={`Recent media source ${source}`}
                >
                  {source}
                </span>
              ))}
            </div>
          )}
        </div>
      )}
    </div>
  );
}
