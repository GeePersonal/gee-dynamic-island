import { useCallback, useEffect, useMemo, useRef, useState, type MouseEvent as ReactMouseEvent } from "react";
import { createPortal } from "react-dom";
import { motion, useSpring, useTransform, AnimatePresence } from "motion/react";
import { usePillState } from "../../hooks/usePillState";
import { useTimer } from "../../hooks/useTimer";
import { useMediaSession } from "../../hooks/useMediaSession";
import { useVolume } from "../../hooks/useVolume";
import { useAutoStart } from "../../hooks/useAutoStart";
import { useBrightness } from "../../hooks/useBrightness";
import { useAudioDevices } from "../../hooks/useAudioDevices";
import { usePerAppMixer } from "../../hooks/usePerAppMixer";
import { useNotifications } from "../../hooks/useNotifications";
import { useBattery } from "../../hooks/useBattery";
import { useConnectivityEvents } from "../../hooks/useConnectivityEvents";
import { usePrismAI } from "../../hooks/usePrismAI";
import { useProductivity } from "../../hooks/useProductivity";
import { useAppearance, hexToRgba } from "../../hooks/useAppearance";
import { useSettings } from "../../hooks/useSettings";
import { useAdaptivePolling } from "../../hooks/useAdaptivePolling";
import { useScreenReader, useAnnounceListChange, ScreenReaderLiveRegions } from "../../hooks/useScreenReader";
import { useDesktopGestures } from "../../hooks/useDesktopGestures";
import { useWorkflowEvents } from "../../hooks/useWorkflowEvents";
import { NotificationToast, NotificationsList } from "./modules/NotificationModule";
import { ConnectivityMoment } from "./modules/ConnectivityModule";
import { BatteryRing, ChargerCable, PLUG_IMPACT_MS, PLUG_ACT_MS, batteryLevelColor } from "./modules/BatteryModule";

/** At or below this battery percentage (unplugged), Gee reminds you to plug in. */
const GEE_CHARGE_THRESHOLD = 40;
/** How often the "plug in your charger" reminder repeats while the battery stays low. */
const GEE_CHARGE_REPEAT_MS = 30 * 1000;
import { springConfig, pillDimensions, bootAnimationDuration, idleSlotAnimations, getPillTargetStyle, type PillVisualState, PILL_DURATION_FAST, microInteractions, PILL_TOP_GAP, PILL_WINDOW_MARGIN_X, PILL_WINDOW_MARGIN_BOTTOM } from "./animations";
import { TimerExpanded } from "./modules/TimerModule";
import { MediaExpanded, MediaIndicator } from "./modules/MediaModule";
import { QuickSettings } from "./modules/VolumeModule";
import { PrismModule } from "./modules/PrismModule";
import { ProductivityModule } from "./modules/ProductivityModule";
import { SystemMonitor } from "./modules/SystemMonitor";
import { StateIndicators, TimerMiniProgress } from "./indicators/StateIndicators";
import { createFocusTrap } from "../../utils/focusTrap";
import { tauriInvoke } from "../../lib/tauri";
import { listen } from "@tauri-apps/api/event";
import { accentFromArtwork } from "../../lib/artworkColor";
import { fireAndForget } from "../../lib/fireAndForget";
import { platformApi } from "../../lib/platform";
import { isSameLinkedTask } from "../../lib/productivity/store";
import { requiresApproval, type PrismAction } from "../../types/prism";
import type { WorkflowActionEnvelope } from "../../types/workflows";
import { createPillThemeTokens, resolveReducedMotion } from "./themeTokens";
import { MaterialLayer, getMaterialSurface } from "./materials";
import { PillBot } from "./mascot/PillBot";
import { useBotMood, type BotMood } from "./mascot/useBotMood";

const TIMER_NOTIFICATION_TITLE = "GEE Timer Complete";

// Right-click menu sizing. CONTEXT_MENU_ROOM is the space reserved below the
// collapsed pill while the menu is open (6px gap + up to 3 rows + padding + shadow).
const CONTEXT_MENU_WIDTH = 168;
const CONTEXT_MENU_ROOM = 112;

// Tab type for expanded view
const DUPLICATE_TASK_PREFIX = "Already on your list:";

type ExpandedTab = "timer" | "media" | "notifications" | "settings" | "prism" | "productivity";
const EXPANDED_TAB_CONFIG: Array<{ id: ExpandedTab; label: string; icon: string; ariaLabel: string; hasBadge?: boolean }> = [
  { id: "timer", label: "Timer", icon: "⏱", ariaLabel: "Timer module" },
  { id: "media", label: "Media", icon: "🎵", ariaLabel: "Media controls" },
  { id: "notifications", label: "Notifs", icon: "🔔", ariaLabel: "Notifications", hasBadge: true },
  { id: "settings", label: "Settings", icon: "⚙", ariaLabel: "Settings" },
  { id: "productivity", label: "Focus", icon: "✓", ariaLabel: "Productivity module" },
  { id: "prism", label: "Prism", icon: "AI", ariaLabel: "Prism AI assistant" },
];

// Helper to get current time string
const getTimeString = () => {
  const now = new Date();
  return now.toLocaleTimeString(undefined, { hour: "2-digit", minute: "2-digit", hour12: false });
};

const getDateString = () => {
  return new Date().toLocaleDateString(undefined, { weekday: "short", month: "short", day: "numeric" });
};

const getSecondsString = () => {
  return new Date().getSeconds().toString().padStart(2, "0");
};

// Summarize backup/import conflicts into an actionable sentence (count + first
// human-readable reason) instead of a dead-end "needs attention" message.
function describeBackupConflicts(
  result: { conflicts?: Array<{ message?: string }> } | null | undefined
): string {
  const conflicts = result?.conflicts ?? [];
  if (conflicts.length === 0) return " Check your network or storage and try again.";
  const first = conflicts[0]?.message;
  return ` ${conflicts.length} conflict${conflicts.length === 1 ? "" : "s"}.${first ? ` ${first}` : ""} Review before applying.`;
}

// True when focus is on an editable field inside the panel that holds unsaved
// (non-empty) text. Used to avoid collapsing the panel mid-edit, which would
// unmount the module and silently discard the user's typed task/note/event.
// Robot-only mode. In the idle pill Gee's centre sits 17px in from the pill's left
// edge (9px flank inset, -4px margin, half of 24px), so a 34px-wide box centres Gee
// exactly where it was. The pad leaves room for Gee's hops and waving arms.
const BOT_ONLY_BOX_WIDTH = 34;
const BOT_ONLY_WINDOW_PAD = 8;

/** How long the window must stay unfocused before the expanded panel collapses. */
const BLUR_COLLAPSE_DELAY_MS = 150;

function panelHasUnsavedDraft(container: HTMLElement | null): boolean {
  const el = document.activeElement as HTMLElement | null;
  if (!el || !container || !container.contains(el)) return false;
  const editable =
    el.tagName === "INPUT" || el.tagName === "TEXTAREA" || el.isContentEditable;
  if (!editable) return false;
  const value = (el as HTMLInputElement).value ?? el.textContent ?? "";
  return value.trim().length > 0;
}

export function Pill() {
  const {
    isBooting,
    isIdle,
    isHovering,
    isExpanded,
    handleMouseEnter,
    handleMouseLeave,
    handleClick,
    handleClickOutside,
    expand: expandPill,
    completeBootAnimation,
    // Content state API
    backgroundStates,
    setTimerState,
    setTimerAlert,
  } = usePillState();
  
  // Adaptive polling for reduced CPU usage
  const { triggerActivity } = useAdaptivePolling({
    baseInterval: 5000,
    activeInterval: 1000,
    idleThreshold: 30000,
    deepSleepInterval: 15000,
    deepSleepThreshold: 300000,
  });

  // Screen reader support. The live regions are rendered by THIS component (see
  // the top of the return) so they reflect the same instance that announce() drives.
  // (Previously App.tsx rendered the regions against a separate, never-announced instance.)
  const { announce, politeAnnouncement, assertiveAnnouncement } = useScreenReader({
    defaultPriority: "polite",
    announcementDelay: 100,
    deduplicate: true,
    deduplicationWindow: 5000,
  });
  const announceListChange = useAnnounceListChange(announce);

  // Timer hook
  const {
    timer,
    stats: timerStats,
    categories: timerCategories,
    selectedCategory: selectedTimerCategory,
    setSelectedCategory: setSelectedTimerCategory,
    presets,
    startTimer,
    pauseTimer,
    resumeTimer,
    stopTimer,
    dismissAlert,
    formatTime,
    progress: timerProgress,
  } = useTimer(
    // On timer update - sync to content state
    (timerState) => {
      if (timerState.isActive) {
        setTimerState({
          label: timerState.label,
          totalSeconds: timerState.totalSeconds,
          remainingSeconds: timerState.remainingSeconds,
          isPaused: timerState.isPaused,
        });
      } else if (!timerState.isComplete) {
        setTimerState(null);
      }
    },
    // On timer complete - show alert
    (label) => {
      setTimerState(null);
      setTimerAlert({ label, completedAt: Date.now() });
      void sendTimerCompletionNotification(label);
    }
  );

  const ensureTimerNotificationPermission = useCallback(async (): Promise<NotificationPermission | "unsupported"> => {
    if (typeof window === "undefined" || typeof Notification === "undefined") {
      return "unsupported";
    }
    if (Notification.permission === "granted" || Notification.permission === "denied") {
      return Notification.permission;
    }
    try {
      return await Notification.requestPermission();
    } catch {
      return "denied";
    }
  }, []);

  const sendTimerCompletionNotification = useCallback(
    async (label: string) => {
      const permission = await ensureTimerNotificationPermission();
      if (permission !== "granted") return;

      const desktopNotification = new Notification(TIMER_NOTIFICATION_TITLE, {
        body: `${label} finished. Time's up.`,
        tag: `pillar-timer-${label.toLowerCase().replace(/\s+/g, "-")}`,
        requireInteraction: true,
      });

      desktopNotification.onclick = () => {
        window.focus();
        desktopNotification.close();
      };

      window.setTimeout(() => {
        desktopNotification.close();
      }, 15000);
    },
    [ensureTimerNotificationPermission]
  );

  const startTimerWithNotification = useCallback(
    (preset: Parameters<typeof startTimer>[0]) => {
      // Don't request OS notification permission here — popping the permission
      // dialog the instant a timer starts is intrusive. It's requested lazily on
      // first completion (sendTimerCompletionNotification). The in-app "Done!"
      // alert fires regardless, so denying notifications never loses the signal.
      startTimer(preset);
    },
    [startTimer]
  );

  // Dismiss timer alert
  const handleDismissAlert = () => {
    dismissAlert();
    setTimerAlert(null);
  };

  // Media session hook
  const {
    media,
    recentSources,
    timeline,
    playbackInfo,
    playPause,
    next: mediaNext,
    previous: mediaPrevious,
    toggleRepeat,
    toggleShuffle,
    seekTo,
    pauseOtherSessions,
  } = useMediaSession(1500); // Poll every 1.5s (reduced from 600ms to avoid saturating backend)

  // Volume hook
  const {
    volume,
    setVolume,
    toggleMute,
  } = useVolume(5000); // Poll every 5 seconds

  // Auto-start hook
  const {
    isEnabled: autoStartEnabled,
    setEnabled: setAutoStartEnabled,
  } = useAutoStart();

  // Brightness hook
  const {
    brightness,
    setBrightness,
  } = useBrightness(10000); // Poll every 10 seconds

  // Audio devices hook
  const {
    devices: audioDevices,
    defaultDevice: defaultAudioDevice,
  } = useAudioDevices(15000); // Poll every 15s (devices rarely change; reduced from 5s)

  // Per-app mixer hook
  const {
    sessions: audioSessions,
    setSessionVolume,
    setSessionMute,
  } = usePerAppMixer(8000); // Poll every 8s (heavy COM operation; reduced from 3s)

  // Notifications hook
  const {
    notifications,
    history: notificationHistory,
    hasAccess: hasNotificationAccess,
    latestNotification,
    notificationPhase,
    isNewNotification,
    dismissNotification,
    clearLatest: clearLatestNotification,
    clearHistory: clearNotificationHistory,
  } = useNotifications(); // Real-time via Windows NotificationChanged event; fallback poll every 30s

  // Battery hook (not shown in the pill; still feeds Prism context)
  const { battery, isCritical: isBatteryCritical, refresh: refreshBattery } = useBattery(60000); // Poll every 60s (battery changes slowly)

  const {
    state: productivity,
    addTask,
    toggleTask,
    removeTask,
    addNote,
    updateNote,
    removeNote,
    addAgendaEvent,
    clearCompletedTasks,
    exportBackup,
    importBackup,
  } = useProductivity();

  // Appearance settings (mode, opacity, accent color)
  const appearance = useAppearance();
  const isNotch = appearance.active.mode === "notch";

  // Centralized settings (motion, behavior, timer persistence)
  const { settings: appSettings, update: updateSettings } = useSettings();

  // Album art accent colour, computed from the decoded artwork (see lib/artworkColor).
  const artworkUrl = media?.artworkUrl;
  const [albumAccentColor, setAlbumAccentColor] = useState<string | null>(null);
  useEffect(() => {
    if (!appearance.active.useAlbumAccent || !artworkUrl) {
      setAlbumAccentColor(null);
      return;
    }
    let cancelled = false;
    accentFromArtwork(artworkUrl).then((hex) => {
      if (!cancelled) setAlbumAccentColor(hex);
    });
    return () => { cancelled = true; };
  }, [appearance.active.useAlbumAccent, artworkUrl]);

  // Effective accent color: album art override or user setting
  const effectiveAccentColor = (appearance.active.useAlbumAccent && albumAccentColor) ? albumAccentColor : appearance.active.accentColor;

  // Auto-pause other sessions when a new session starts playing
  const prevMediaTitleRef = useRef<string | null>(null);
  useEffect(() => {
    if (!appSettings.behavior.pause_other_sessions || !media?.isPlaying) return;
    const currentTitle = media.title;
    if (prevMediaTitleRef.current !== null && prevMediaTitleRef.current !== currentTitle) {
      platformApi.pauseOtherSessions().catch(() => {});
    }
    prevMediaTitleRef.current = currentTitle;
  }, [media?.title, media?.isPlaying, appSettings.behavior.pause_other_sessions]);

  // Active-app awareness for Prism — Pilly-style "knows what you're working on",
  // done privately: active window title + exe name only, opt-in, persisted locally.
  // Default on; resolved on demand at send time (no background polling).
  const [activeAppContext, setActiveAppContext] = useState<boolean>(() => {
    try {
      return localStorage.getItem("pillar_prism_active_app") !== "off";
    } catch {
      return true;
    }
  });
  const toggleActiveAppContext = useCallback((enabled: boolean) => {
    setActiveAppContext(enabled);
    try {
      localStorage.setItem("pillar_prism_active_app", enabled ? "on" : "off");
    } catch {
      /* ignore storage errors */
    }
  }, []);

  const {
    messages: prismMessages,
    actions: prismActions,
    actionMode: prismActionMode,
    usage: prismUsage,
    isLoading: prismLoading,
    error: prismError,
    setActionMode: setPrismActionMode,
    setActions: setPrismActions,
    clearChat: clearPrismChatBase,
    appendAssistantMessage: appendPrismNote,
    sendMessage: sendPrismMessage,
  } = usePrismAI({
    timer,
    media,
    volume,
    brightness,
    notifications,
    audioSessions,
    autoStartEnabled,
    battery,
    productivitySummary: {
      taskCount: productivity.tasks.length,
      completedTaskCount: productivity.tasks.filter((task) => task.completed).length,
      noteCount: productivity.notes.length,
      upcomingEventCount: productivity.calendarEvents.filter((event) => event.startsAt >= Date.now()).length,
    },
    includeActiveApp: activeAppContext,
    activeApp: null,
  });

  const themeTokens = createPillThemeTokens({ ...appearance.active, accentColor: effectiveAccentColor });
  const reducedMotion = resolveReducedMotion(appSettings.motion.reduced_motion_override);
  const visibleTabs = EXPANDED_TAB_CONFIG.filter((tab) => appSettings.layout.visible_tabs[tab.id]);
  const safeTabs = visibleTabs.length > 0 ? visibleTabs : EXPANDED_TAB_CONFIG;
  // Tabs not currently in the strip — offered by the "+" add-tab menu.
  const hiddenTabs = EXPANDED_TAB_CONFIG.filter((tab) => !safeTabs.includes(tab));
  const [addTabMenuOpen, setAddTabMenuOpen] = useState(false);

  const containerRef = useRef<HTMLDivElement>(null);
  const expandedContentRef = useRef<HTMLDivElement>(null);
  const pillToggleRef = useRef<HTMLDivElement>(null);
  const [bootPhase, setBootPhase] = useState<"dot" | "morph" | "complete">("dot");
  const [activeTab, setActiveTab] = useState<ExpandedTab>("timer");
  const [notificationsView, setNotificationsView] = useState<"live" | "history">("live");
  const [time, setTime] = useState(getTimeString);
  const [dateStr, setDateStr] = useState(getDateString);
  const [seconds, setSeconds] = useState(getSecondsString);
  const panelTransitionDuration = reducedMotion ? 0.08 : PILL_DURATION_FAST;

  useEffect(() => {
    const root = document.documentElement;
    root.style.setProperty("--pillar-surface-primary", themeTokens.surfacePrimary);
    root.style.setProperty("--pillar-surface-secondary", themeTokens.surfaceSecondary);
    root.style.setProperty("--pillar-border", themeTokens.borderColor);
    root.style.setProperty("--pillar-text", themeTokens.textPrimary);
    root.style.setProperty("--pillar-text-muted", themeTokens.textMuted);
    root.style.setProperty("--pillar-accent", themeTokens.accent);
    root.style.setProperty("--pillar-shadow", themeTokens.shadow);
  }, [themeTokens]);

  // Clock ticks whenever pill is shown (after boot) so time is always correct
  // Pause only when document is hidden (window minimized) to save CPU
  const shouldTickClock = !isBooting;

  useEffect(() => {
    if (!shouldTickClock) return;

    const tick = () => {
      // setTime/setDateStr are no-ops via React's same-value bailout when the
      // minute/day hasn't changed, so collapsed ticks don't re-render. Seconds,
      // however, change every tick AND are only shown in the expanded header — so
      // only update them while expanded. This stops a full per-second re-render of
      // the whole Pill while it sits collapsed (the common state).
      setTime(getTimeString());
      setDateStr(getDateString());
      if (isExpanded) setSeconds(getSecondsString());
    };

    // Initial sync
    tick();

    const id = setInterval(tick, 1000);
    return () => clearInterval(id);
  }, [shouldTickClock, isExpanded]);

  // When app becomes visible again, sync time immediately
  useEffect(() => {
    if (!shouldTickClock) return;
    const onVisibilityChange = () => {
      if (!document.hidden) {
        setTime(getTimeString());
        setDateStr(getDateString());
        setSeconds(getSecondsString());
      }
    };
    document.addEventListener("visibilitychange", onVisibilityChange);
    return () => document.removeEventListener("visibilitychange", onVisibilityChange);
  }, [shouldTickClock]);

  // Determine what to show based on active content state
  const hasTimerActive = timer.isActive || timer.isComplete;
  const hasTimerAlert = timer.isComplete;
  const hasMediaPlaying = media?.isPlaying ?? false;
  const showTimerInIdle = hasTimerActive && !isExpanded;
  const showMediaInIdle = hasMediaPlaying && !isExpanded && appSettings.layout.idle_indicators.media;

  // Gee the robot lives on the left flank. When it's on, it dances to music
  // instead of the separate media bars.
  const mascotEnabled = appearance.active.mascot;

  // Robot-only mode: double-clicking Gee hides the pill (surface, clock, indicators,
  // toasts) and leaves just Gee in place; double-clicking Gee again brings it back.
  // A single click on Gee still expands the pill, after a short wait so a double-click
  // can cancel it.
  const [botOnly, setBotOnly] = useState(false);
  const wasBotOnlyRef = useRef(false);
  const botOnlyRef = useRef(botOnly);
  botOnlyRef.current = botOnly;
  const botClickTimerRef = useRef<ReturnType<typeof setTimeout> | null>(null);
  useEffect(() => () => {
    if (botClickTimerRef.current) clearTimeout(botClickTimerRef.current);
  }, []);
  // Anything that opens the panel (tray, hotkey) or turns Gee off ends robot-only mode,
  // so the pill can never be left invisible with no robot to double-click.
  useEffect(() => {
    if (botOnly && (isExpanded || !mascotEnabled)) setBotOnly(false);
  }, [botOnly, isExpanded, mascotEnabled]);
  const toggleBotOnly = useCallback(() => {
    const next = !botOnlyRef.current;
    setBotOnly(next);
    if (next) handleMouseLeave();
    else handleMouseEnter();
    announce(next ? "Pill hidden. Double-click Gee to bring it back." : "Pill shown.");
  }, [handleMouseEnter, handleMouseLeave, announce]);
  const handleBotClick = useCallback((e: ReactMouseEvent) => {
    e.stopPropagation();
    if (botClickTimerRef.current) {
      clearTimeout(botClickTimerRef.current);
      botClickTimerRef.current = null;
      toggleBotOnly();
      return;
    }
    botClickTimerRef.current = setTimeout(() => {
      botClickTimerRef.current = null;
      if (botOnlyRef.current) return;
      handleClick();
      triggerActivity();
    }, 300);
  }, [toggleBotOnly, handleClick, triggerActivity]);

  const showMediaBars = showMediaInIdle && !mascotEnabled;
  // Battery ring on the right flank. Yields to the background-state dots, which share that edge.
  const showBatteryRing = appSettings.layout.idle_indicators.battery && battery.hasBattery && backgroundStates.length === 0;

  // Connect / disconnect moments (charger cable, Wi-Fi, Bluetooth): the pill widens,
  // the clock steps aside and an animated glyph + label plays in the centre.
  const { event: connectivityEvent } = useConnectivityEvents({ suppress: isExpanded || isBooting });
  const hasActivity = !!connectivityEvent && !isExpanded && !isBooting;
  const hasActivityRef = useRef(hasActivity);
  hasActivityRef.current = hasActivity;
  useEffect(() => {
    if (!connectivityEvent) return;
    if (connectivityEvent.kind === "power") refreshBattery();
    const what = connectivityEvent.kind === "power" ? "" : ` ${connectivityEvent.detail ?? ""}`;
    announce(`${connectivityEvent.label}${what}`.trim());
    // eslint-disable-next-line react-hooks/exhaustive-deps
  }, [connectivityEvent?.id]);
  // Keep the window wide a little after the moment ends so the pill's shrink isn't clipped.
  const [activityWindowWide, setActivityWindowWide] = useState(false);
  useEffect(() => {
    if (hasActivity) {
      setActivityWindowWide(true);
      return;
    }
    const t = setTimeout(() => setActivityWindowWide(false), 700);
    return () => clearTimeout(t);
  }, [hasActivity]);
  const geeReaction: BotMood | null = hasActivity && connectivityEvent
    ? connectivityEvent.connected ? "happy" : "surprised"
    : null;

  // "Plug in your charger" reminder: once the battery is at or below GEE_CHARGE_THRESHOLD
  // and unplugged, Gee carries a charger plug along a cable into the battery ring, which
  // flashes a blinking bolt — on reaching the threshold, then every GEE_CHARGE_REPEAT_MS.
  const [chargeAct, setChargeAct] = useState(0); // bumps per act; keys the beam
  const [geeCharging, setGeeCharging] = useState(false);
  const [ringPulse, setRingPulse] = useState(0);
  const geeCanCharge =
    mascotEnabled && showBatteryRing && !battery.isCharging && battery.percent <= GEE_CHARGE_THRESHOLD;
  const isExpandedRef = useRef(isExpanded);
  isExpandedRef.current = isExpanded;
  useEffect(() => {
    if (!geeCanCharge) return;
    const play = () => {
      if (document.hidden || isExpandedRef.current || hasActivityRef.current) return;
      setChargeAct((n) => n + 1);
    };
    const first = setTimeout(play, 800);
    const again = setInterval(play, GEE_CHARGE_REPEAT_MS);
    return () => {
      clearTimeout(first);
      clearInterval(again);
    };
  }, [geeCanCharge]);
  useEffect(() => {
    if (chargeAct === 0) return;
    setGeeCharging(true);
    // Under reduced motion there's no cable; the ring prompt plays straight away.
    const impact = setTimeout(() => setRingPulse((n) => n + 1), reducedMotion ? 0 : PLUG_IMPACT_MS);
    const done = setTimeout(() => setGeeCharging(false), reducedMotion ? 1500 : PLUG_ACT_MS);
    return () => {
      clearTimeout(impact);
      clearTimeout(done);
      setGeeCharging(false);
    };
    // eslint-disable-next-line react-hooks/exhaustive-deps
  }, [chargeAct]);

  // The cable is drawn (and the clock steps aside) only with motion allowed.
  const plugActVisible = geeCharging && mascotEnabled && showBatteryRing && !reducedMotion && !hasActivity;

  const botMood = useBotMood({
    enabled: mascotEnabled,
    isHovering,
    isExpanded,
    isMediaPlaying: showMediaInIdle,
    isTimerDone: hasTimerAlert,
    hasNewNotification: isNewNotification,
    isChargingBattery: geeCharging,
    reaction: geeReaction,
  });

  // Surface texture (glass, matte, carbon, …) for the pill container.
  const surface = getMaterialSurface(appearance.active.material, appearance.active.opacity / 100, effectiveAccentColor);

  // Short date shown beside the clock while hovering, e.g. "Wed 4".
  // dateStr changes once a day, so recompute with it.
  const shortDate = useMemo(
    () => new Date().toLocaleDateString(undefined, { weekday: "short", day: "numeric" }),
    // eslint-disable-next-line react-hooks/exhaustive-deps
    [dateStr]
  );

  // Accessible name for the COLLAPSED pill. The visual idle content (clock, timer
  // countdown, "Done!", notification count) is otherwise invisible to AT,
  // which would only hear a static "GEE Dynamic Island, button". Composed on
  // focus via aria-label (not a live region) so the clock doesn't spam SR every second.
  const collapsedAriaLabel = useMemo(() => {
    const parts = [`GEE. ${time}.`];
    if (timer.isComplete) parts.push("Timer finished.");
    else if (timer.isActive) parts.push(`Timer ${formatTime(timer.remainingSeconds)} remaining.`);
    if (notifications.length > 0) parts.push(`${notifications.length} notification${notifications.length === 1 ? "" : "s"}.`);
    if (battery.hasBattery) parts.push(`Battery ${battery.percent}%${battery.isCharging ? ", charging" : ""}.`);
    return parts.join(" ");
  }, [time, timer.isComplete, timer.isActive, timer.remainingSeconds, formatTime, notifications.length, battery.hasBattery, battery.percent, battery.isCharging]);

  useEffect(() => {
    if (!safeTabs.some((t) => t.id === activeTab)) {
      setActiveTab(safeTabs[0].id);
    }
  }, [activeTab, safeTabs]);

  const goToTab = useCallback((direction: -1 | 1) => {
    const ids = safeTabs.map((tab) => tab.id);
    const currentIndex = ids.indexOf(activeTab);
    const startIndex = currentIndex >= 0 ? currentIndex : 0;
    const nextIndex = direction === 1
      ? (startIndex + 1) % ids.length
      : (startIndex - 1 + ids.length) % ids.length;
    setActiveTab(ids[nextIndex]);
  }, [activeTab, safeTabs]);

  // Re-show a hidden tab and jump straight to it.
  const restoreTab = useCallback((tabId: ExpandedTab) => {
    setAddTabMenuOpen(false);
    setActiveTab(tabId);
    fireAndForget(updateSettings({ layout: { visible_tabs: { [tabId]: true } } }), "restore tab");
  }, [updateSettings]);

  const restoreAllTabs = useCallback(() => {
    setAddTabMenuOpen(false);
    const allVisible = Object.fromEntries(EXPANDED_TAB_CONFIG.map((tab) => [tab.id, true])) as Record<ExpandedTab, boolean>;
    fireAndForget(updateSettings({ layout: { visible_tabs: allVisible } }), "restore all tabs");
  }, [updateSettings]);

  // Don't leave the add-tab menu open across collapse/expand.
  useEffect(() => {
    if (!isExpanded) setAddTabMenuOpen(false);
  }, [isExpanded]);

  const { handlers: gestureHandlers, contextMenu, closeContextMenu } = useDesktopGestures({
    enabled: true,
    reducedMotion,
    onSwipeLeft: () => {
      if (isExpanded) goToTab(1);
    },
    onSwipeRight: () => {
      if (isExpanded) goToTab(-1);
    },
    onLongPress: () => {
      if (!isExpanded && (isHovering || isIdle)) {
        handleClick();
      }
    },
  });

  // Snappy spring so hover-in and unhover-out feel the same. When reduced motion is
  // requested, use a near-instant spring so the pill resize snaps without a bouncy morph.
  const pillSpring = reducedMotion ? { stiffness: 1000, damping: 100, mass: 0.1 } : springConfig.snappy;
  const width = useSpring(pillDimensions.boot.width, pillSpring);
  const height = useSpring(pillDimensions.boot.height, pillSpring);
  const borderRadiusTop = useSpring(pillDimensions.boot.borderRadius, pillSpring);
  const borderRadiusBottom = useSpring(pillDimensions.boot.borderRadius, pillSpring);
  const shadowOpacity = useSpring(0.2, pillSpring);

  // Combined borderRadius: top-left top-right bottom-right bottom-left
  const borderRadius = useTransform(
    [borderRadiusTop, borderRadiusBottom],
    ([t, b]: number[]) => `${t}px ${t}px ${b}px ${b}px`
  );

  // Static blur: animating the backdrop-filter radius forced a full-rect Gaussian
  // blur recompute every spring frame on the always-on-top layered window. The
  // idle↔hover delta (10↔14px) is imperceptible, so a constant blur is used.
  const backdropFilter = surface.backdropFilter;
  // Tight shadow that fits inside the window margins (PILL_TOP_GAP above,
  // PILL_WINDOW_MARGIN_X at the sides, PILL_WINDOW_MARGIN_BOTTOM below). Extents:
  // ~6px up, ~12px sideways, ~18px down. The old 48px-blur shadow overflowed
  // the window and was clipped into a visible box around the pill.
  const boxShadow = useTransform(
    shadowOpacity,
    (v) =>
      `0 6px 16px -4px rgba(0, 0, 0, ${Math.min(1, v * 2.2)}), 0 0 0 0.5px rgba(0, 0, 0, 0.6), inset 0 1px 0 rgba(255, 255, 255, 0.07)`
  );
  // Inset for the flank indicators (18px tall) so they sit concentric with the
  // pill's rounded ends: 9px at idle (36px tall), 11px on hover (40px tall).
  const flankInset = useTransform(height, (h) => Math.max(6, (h - 18) / 2));
  // Charger cable anchors: Gee's hand (left flank) → the battery ring's left edge (right flank).
  const beamFromLeft = useTransform(flankInset, (v) => v + 18);
  const beamToRight = useTransform(flankInset, (v) => v + 17);

  // Boot animation sequence
  useEffect(() => {
    if (!isBooting) return;

    // Reduced motion: skip the ~1.15s dot→morph→zoom flourish that gates all
    // interaction at launch. Snap straight to idle so the pill is usable immediately.
    if (reducedMotion) {
      width.set(pillDimensions.idle.width);
      height.set(pillDimensions.idle.height);
      borderRadiusBottom.set(pillDimensions.idle.borderRadius);
      borderRadiusTop.set(isNotch ? 0 : pillDimensions.idle.borderRadius);
      setBootPhase("complete");
      completeBootAnimation();
      return;
    }

    const sequence = async () => {
      // Phase 1: Dot appears
      await new Promise((r) => setTimeout(r, bootAnimationDuration.dotAppear));

      // Phase 2: Morph to pill (idle size)
      setBootPhase("morph");
      width.set(pillDimensions.idle.width);
      height.set(pillDimensions.idle.height);
      borderRadiusBottom.set(pillDimensions.idle.borderRadius);
      borderRadiusTop.set(isNotch ? 0 : pillDimensions.idle.borderRadius);

      await new Promise((r) => setTimeout(r, bootAnimationDuration.morphToPill));

      // Phase 3: Zoom in like hover, then back out
      width.set(pillDimensions.hover.width);
      height.set(pillDimensions.hover.height);
      borderRadiusBottom.set(pillDimensions.hover.borderRadius);
      borderRadiusTop.set(isNotch ? 0 : pillDimensions.hover.borderRadius);
      shadowOpacity.set(0.25);

      await new Promise((r) => setTimeout(r, 350));

      // Complete → settles back to idle size
      setBootPhase("complete");
      completeBootAnimation();
    };

    sequence();
  }, [isBooting, width, height, borderRadiusTop, borderRadiusBottom, isNotch, shadowOpacity, completeBootAnimation, reducedMotion]);

  // Single place for hover/expanded/unhover: one visual state → one target style
  const visualState: PillVisualState = isExpanded ? "expanded" : isHovering ? "hover" : "idle";

  // Update dimensions from current visual state (keeps animations smooth, logic simple)
  useEffect(() => {
    if (isBooting) return;
    // Robot-only mode: the (invisible) pill shrinks to a box just big enough for Gee,
    // which the shrunken window centres on Gee's usual spot. Jump rather than spring,
    // so Gee doesn't slide while the window moves under it.
    if (botOnly) {
      wasBotOnlyRef.current = true;
      width.jump(BOT_ONLY_BOX_WIDTH);
      height.jump(pillDimensions.idle.height);
      return;
    }
    const opts = {
      hasMedia: showMediaBars,
      hasMascot: mascotEnabled,
      hasBattery: showBatteryRing,
      hasActivity,
    };
    if (wasBotOnlyRef.current) {
      wasBotOnlyRef.current = false;
      const idle = getPillTargetStyle("idle", opts);
      width.jump(idle.width);
      height.jump(idle.height);
    }
    const target = getPillTargetStyle(visualState, opts);
    width.set(target.width);
    height.set(target.height);
    borderRadiusBottom.set(target.borderRadius);
    borderRadiusTop.set(isNotch ? 0 : target.borderRadius);
    shadowOpacity.set(target.shadow);
  }, [isBooting, botOnly, visualState, isNotch, showMediaBars, mascotEnabled, showBatteryRing, hasActivity, width, height, borderRadiusTop, borderRadiusBottom, shadowOpacity]);

  // Keep window always receiving clicks so the pill is clickable.
  // (Enabling click-through when idle would block mouseenter, so we'd never get hover/click.)
  useEffect(() => {
    const setClickThrough = async (ignore: boolean) => {
      const ok = await tauriInvoke("set_click_through", { ignore });
      if (ok === null) {
        console.error("Failed to set click through");
      }
    };
    setClickThrough(false);
  }, []);

  // Resize and re-center window when expanded or when notification toast is showing (so toast isn't clipped)
  const showNotificationToast = !isExpanded && (notificationPhase === "incoming" || notificationPhase === "absorbing") && !!latestNotification;
  // Compute actual idle pill width based on active indicators (matches getPillTargetStyle logic)
  const idlePillWidth = isExpanded
    ? pillDimensions.expanded.width
    : getPillTargetStyle("idle", {
        hasMedia: showMediaBars,
        hasMascot: mascotEnabled,
        hasBattery: showBatteryRing,
        hasActivity: activityWindowWide,
      }).width;
  // The collapsed window is sized for the HOVER pill, not the idle one: hover grows the
  // pill (taller and wider), and sizing for idle clipped it on every hover.
  const hoverPillWidth = getPillTargetStyle("hover", {
    hasMedia: showMediaBars,
    hasMascot: mascotEnabled,
    hasBattery: showBatteryRing,
    hasActivity: activityWindowWide,
  }).width;
  const topGap = isNotch ? 0 : PILL_TOP_GAP;
  useEffect(() => {
    const resizeAndCenter = async () => {
      // Robot-only mode: a window just around Gee, so clicks everywhere else reach
      // whatever is underneath. Its centre is shifted to where Gee sits in the idle pill.
      if (botOnly) {
        const ok = await tauriInvoke("resize_and_center", {
          width: BOT_ONLY_BOX_WIDTH + BOT_ONLY_WINDOW_PAD * 2,
          height: topGap + pillDimensions.idle.height + BOT_ONLY_WINDOW_PAD,
          offsetX: -idlePillWidth / 2 + BOT_ONLY_BOX_WIDTH / 2,
        });
        if (ok === null) console.error("Failed to resize/position window");
        return;
      }
      const pillWidth = isExpanded
        ? pillDimensions.expanded.width
        : Math.max(idlePillWidth, hoverPillWidth);
      const pillHeight = isExpanded
        ? pillDimensions.expanded.height
        : Math.max(pillDimensions.idle.height, pillDimensions.hover.height);
      // Toast is 300-380px wide, so the window must be wide enough to contain it
      let w = showNotificationToast
        ? Math.max(pillWidth + PILL_WINDOW_MARGIN_X * 2, 420)
        : pillWidth + PILL_WINDOW_MARGIN_X * 2;
      // Toast needs: 10px gap + ~120px toast height + 20px breathing room = ~150px below pill.
      // Otherwise keep just enough room below for the shadow, so the transparent
      // window blocks as few clicks as possible.
      let extraHeight = isExpanded ? 100 : (showNotificationToast ? 160 : PILL_WINDOW_MARGIN_BOTTOM);
      // Right-click menu on the collapsed pill opens BELOW it, so the window must grow
      // to hold it — otherwise the menu is clipped by the window edge.
      if (contextMenu.isOpen && !isExpanded) {
        w = Math.max(w, CONTEXT_MENU_WIDTH + 16);
        extraHeight = Math.max(extraHeight, CONTEXT_MENU_ROOM);
      }
      const h = topGap + pillHeight + extraHeight;
      const ok = await tauriInvoke("resize_and_center", { width: w, height: h });
      if (ok === null) {
        console.error("Failed to resize/position window");
      }
    };

    resizeAndCenter();
  }, [botOnly, isExpanded, showNotificationToast, idlePillWidth, hoverPillWidth, topGap, contextMenu.isOpen]);

  // Close the right-click menu when the user clicks anywhere outside the window
  // (the in-window overlay only catches clicks inside our own bounds).
  useEffect(() => {
    if (!contextMenu.isOpen) return;
    window.addEventListener("blur", closeContextMenu);
    return () => window.removeEventListener("blur", closeContextMenu);
  }, [contextMenu.isOpen, closeContextMenu]);

  // Focus trap for expanded state
  useEffect(() => {
    if (!isExpanded || !expandedContentRef.current) return;

    const cleanup = createFocusTrap({
      container: expandedContentRef.current,
      restoreFocus: pillToggleRef.current,
      initialFocus: true,
    });

    return cleanup;
  }, [isExpanded]);

  // Keyboard shortcuts
  useEffect(() => {
    const handleKeyDown = (e: KeyboardEvent) => {
      // Escape: close expanded view — but if the user is mid-edit with unsaved
      // text, first blur the field (which would lose nothing) instead of collapsing
      // and discarding their draft. A second Escape then closes.
      if (e.key === "Escape" && isExpanded) {
        if (panelHasUnsavedDraft(containerRef.current)) {
          (document.activeElement as HTMLElement | null)?.blur();
        } else {
          handleClickOutside();
        }
        return;
      }

      // Ctrl+Shift+Space: toggle expand/collapse. Use force-expand (expandPill),
      // NOT handleClick — handleClick only expands from the mouse-set "hover" state
      // and no-ops from idle, so the shortcut was previously dead from a resting pill.
      if (e.key === " " && e.ctrlKey && e.shiftKey) {
        e.preventDefault();
        if (isExpanded) {
          handleClickOutside();
        } else {
          expandPill();
        }
        triggerActivity(); // Mark user as active
        return;
      }

      // Tab-strip navigation keys must NOT hijack caret movement inside text fields
      // (Prism chat, productivity inputs). If focus is in an editable element, let
      // the browser handle Arrow/Home/End natively.
      const target = e.target as HTMLElement | null;
      const isEditingText = !!target?.closest("input, textarea, [contenteditable]");

      // Arrow keys: navigate the tab strip (only when expanded, not while editing text)
      if (isExpanded && !isEditingText && (e.key === "ArrowLeft" || e.key === "ArrowRight")) {
        e.preventDefault();
        const tabs = safeTabs.map((tab) => tab.id);
        const currentIndex = tabs.indexOf(activeTab);
        const nextIndex =
          e.key === "ArrowLeft"
            ? (currentIndex > 0 ? currentIndex - 1 : tabs.length - 1)
            : (currentIndex < tabs.length - 1 ? currentIndex + 1 : 0);
        setActiveTab(tabs[nextIndex]);
        triggerActivity();
        return;
      }

      // Home/End: jump to first/last tab (only when expanded, not while editing text)
      if (isExpanded && !isEditingText && (e.key === "Home" || e.key === "End")) {
        e.preventDefault();
        const tabs = safeTabs.map((tab) => tab.id);
        setActiveTab(e.key === "Home" ? tabs[0] : tabs[tabs.length - 1]);
        triggerActivity();
        return;
      }

      // NOTE: Tab / Shift+Tab is intentionally NOT handled here. It must perform
      // normal DOM focus traversal so keyboard users can reach the controls inside
      // the active panel (Start/Pause/Stop, sliders, Prism input, productivity
      // fields). The tab STRIP is reachable via Arrow + Home/End above plus its
      // roving tabindex, per the WAI-ARIA tabs pattern. A previous Tab branch here
      // preventDefault'd every Tab and trapped focus on the tab strip.
    };

    document.addEventListener("keydown", handleKeyDown);
    return () => document.removeEventListener("keydown", handleKeyDown);
  }, [isExpanded, activeTab, handleClickOutside, expandPill, safeTabs, triggerActivity]);

  // Screen reader announcements for key state changes
  const prevTimerStateRef = useRef(timer);
  const prevMediaStateRef = useRef(media);
  const prevNotificationsRef = useRef(notifications);
  const prevActiveTabRef = useRef(activeTab);
  const prevVolumeRef = useRef(volume);

  // Announce timer state changes
  useEffect(() => {
    const prev = prevTimerStateRef.current;
    if (prev.isActive !== timer.isActive) {
      if (timer.isActive) {
        announce(`Timer started: ${timer.label}`);
      } else if (timer.isComplete) {
        announce(`Timer completed: ${timer.label}`, "assertive");
      } else if (prev.isActive && !timer.isActive && !timer.isPaused) {
        announce("Timer stopped");
      }
    }
    if (prev.isPaused !== timer.isPaused && timer.isPaused) {
      announce("Timer paused");
    }
    if (prev.isPaused !== timer.isPaused && !timer.isPaused && timer.isActive) {
      announce("Timer resumed");
    }
    prevTimerStateRef.current = timer;
  }, [timer, announce]);

  // Announce media state changes
  useEffect(() => {
    const prev = prevMediaStateRef.current;
    if (prev?.title !== media?.title && media?.title) {
      announce(`Now playing: ${media.title} by ${media.artist || "Unknown Artist"}`);
    }
    if (prev?.isPlaying !== media?.isPlaying) {
      if (media?.isPlaying) {
        announce("Media playing");
      } else {
        announce("Media paused");
      }
    }
    prevMediaStateRef.current = media;
  }, [media, announce]);

  // Announce notification changes
  useEffect(() => {
    const prev = prevNotificationsRef.current;
    announceListChange(notifications, prev, "notification", "notifications", "notifications");
    prevNotificationsRef.current = notifications;
  }, [notifications, announceListChange]);

  // Announce tab changes
  useEffect(() => {
    const prev = prevActiveTabRef.current;
    if (prev !== activeTab) {
      const tabNames: Record<ExpandedTab, string> = {
        timer: "Timer",
        media: "Media",
        notifications: "Notifications",
        settings: "Settings",
        productivity: "Productivity",
        prism: "Prism AI",
      };
      announce(`Switched to ${tabNames[activeTab]} tab`);
    }
    prevActiveTabRef.current = activeTab;
  }, [activeTab, announce]);

  // Announce volume changes
  useEffect(() => {
    const prev = prevVolumeRef.current;
    if (prev?.level !== volume?.level && volume?.level !== undefined) {
      announce(`Volume: ${Math.round(volume.level * 100)}%`);
    }
    if (prev?.isMuted !== volume?.isMuted) {
      announce(volume?.isMuted ? "Muted" : "Unmuted");
    }
    prevVolumeRef.current = volume;
  }, [volume, announce]);

  // Latest tasks, so Prism's add_task can skip issues that are already on the list.
  const productivityTasksRef = useRef(productivity.tasks);
  productivityTasksRef.current = productivity.tasks;

  const runPrismAction = useCallback(
    async (action: PrismAction): Promise<string> => {
      const args = action.args ?? {};

      switch (action.type) {
        case "start_timer": {
          const minutesValue = Number(args.minutes);
          if (!Number.isFinite(minutesValue) || minutesValue <= 0) {
            throw new Error("Invalid minutes for start_timer.");
          }
          const minutes = Math.max(1, Math.min(720, Math.round(minutesValue)));
          const label =
            typeof args.label === "string" && args.label.trim()
              ? args.label.trim().slice(0, 40)
              : `Prism ${minutes}m`;
          startTimerWithNotification({ label, minutes });
          return `Timer started: ${label} (${minutes}m).`;
        }
        case "pause_timer":
          pauseTimer();
          return "Timer paused.";
        case "resume_timer":
          resumeTimer();
          return "Timer resumed.";
        case "stop_timer":
          stopTimer();
          return "Timer stopped.";
        case "set_volume": {
          const levelValue = Number(args.level);
          if (!Number.isFinite(levelValue)) {
            throw new Error("Invalid level for set_volume.");
          }
          const level = Math.max(0, Math.min(100, Math.round(levelValue)));
          await setVolume(level);
          return `Volume set to ${level}%.`;
        }
        case "toggle_mute":
          await toggleMute();
          return "Mute toggled.";
        case "set_brightness": {
          const levelValue = Number(args.level);
          if (!Number.isFinite(levelValue)) {
            throw new Error("Invalid level for set_brightness.");
          }
          const level = Math.max(0, Math.min(100, Math.round(levelValue)));
          await setBrightness(level);
          return `Brightness set to ${level}%.`;
        }
        case "media_play_pause":
          await playPause();
          return "Media play/pause sent.";
        case "media_next":
          await mediaNext();
          return "Media next sent.";
        case "media_previous":
          await mediaPrevious();
          return "Media previous sent.";
        case "add_task": {
          const title =
            typeof args.title === "string" && args.title.trim()
              ? args.title.trim().slice(0, 120)
              : "";
          if (!title) {
            throw new Error("Invalid title for add_task.");
          }
          const url = typeof args.url === "string" ? args.url : "";
          const link = url.startsWith("https://github.com/")
            ? {
                url,
                label: typeof args.linkLabel === "string" && args.linkLabel ? args.linkLabel : "GitHub",
              }
            : undefined;
          if (link && productivityTasksRef.current.some((task) => isSameLinkedTask(task, { title, link }))) {
            return `${DUPLICATE_TASK_PREFIX} ${title}`;
          }
          addTask(title, undefined, link);
          return `Task added: ${title}`;
        }
        case "add_note": {
          const title =
            typeof args.title === "string" && args.title.trim()
              ? args.title.trim().slice(0, 120)
              : "Quick note";
          const content = typeof args.content === "string" ? args.content.slice(0, 2000) : "";
          addNote(title, content);
          return `Note added: ${title}`;
        }
        default:
          if (requiresApproval(action)) {
            const result = await tauriInvoke<string>(
              "github_execute_action",
              { action },
              { timeoutMs: 30_000 }
            );
            if (result == null) throw new Error("GitHub actions need the desktop app.");
            return result;
          }
          throw new Error(`Unsupported action type: ${action.type}`);
      }
    },
    [
      mediaNext,
      mediaPrevious,
      addNote,
      addTask,
      pauseTimer,
      playPause,
      resumeTimer,
      setBrightness,
      setVolume,
      startTimer,
      stopTimer,
      toggleMute,
    ]
  );

  // GitHub changes Prism proposed, waiting for an explicit Approve tap.
  const [pendingPrismActions, setPendingPrismActions] = useState<PrismAction[]>([]);
  const [runningPrismActionId, setRunningPrismActionId] = useState<string | null>(null);

  const clearPrismChat = useCallback(() => {
    setPendingPrismActions([]);
    clearPrismChatBase();
  }, [clearPrismChatBase]);

  // When Actions mode is on and Prism returns actions, run local ones directly.
  // Anything that changes an external account (GitHub) is held for approval instead.
  useEffect(() => {
    if (!prismActionMode || prismActions.length === 0) return;
    const toRun = [...prismActions];
    setPrismActions([]);
    const needsApproval = toRun.filter(requiresApproval);
    if (needsApproval.length > 0) setPendingPrismActions(needsApproval);
    const local = toRun.filter((action) => !requiresApproval(action));
    void Promise.all(local.map((action) => runPrismAction(action).catch(() => ""))).then((results) => {
      const skipped = results.filter((result) => result.startsWith(DUPLICATE_TASK_PREFIX)).length;
      if (skipped > 0) {
        appendPrismNote(`Skipped ${skipped} task${skipped === 1 ? "" : "s"} already on your list.`);
      }
    });
  }, [prismActionMode, prismActions, setPrismActions, runPrismAction, appendPrismNote]);

  const openTaskLink = useCallback((url: string) => {
    tauriInvoke("open_external_url", { url }).catch(() => {});
  }, []);

  const approvePrismAction = useCallback(
    async (action: PrismAction) => {
      if (runningPrismActionId) return;
      setRunningPrismActionId(action.id ?? action.type);
      try {
        const result = await runPrismAction(action);
        appendPrismNote(`✓ ${result}`);
      } catch (e) {
        const message = e instanceof Error ? e.message : String(e);
        appendPrismNote(`✗ ${action.label ?? action.type} failed: ${message}`);
      } finally {
        setPendingPrismActions((prev) => prev.filter((item) => item !== action));
        setRunningPrismActionId(null);
      }
    },
    [appendPrismNote, runPrismAction, runningPrismActionId]
  );

  const dismissPrismAction = useCallback((action: PrismAction) => {
    setPendingPrismActions((prev) => prev.filter((item) => item !== action));
  }, []);

  const executeWorkflowAction = useCallback((action: WorkflowActionEnvelope) => {
    const tabActionMap: Record<string, ExpandedTab> = {
      open_timer_tab: "timer",
      open_media_tab: "media",
      open_notifications_tab: "notifications",
      open_settings_tab: "settings",
      open_prism_tab: "prism",
      open_productivity_tab: "productivity",
    };

    // Tray / global-shortcut / workflow callers don't pass through hover, so we
    // must use expandPill() (force expand) instead of handleClick() which is
    // hover-gated and would silently no-op from idle.
    if (action.id === "toggle_expand") {
      if (isExpanded) {
        handleClickOutside();
      } else {
        expandPill();
      }
      return;
    }

    if (action.id === "quick_add_task") {
      const rawTitle = typeof action.args?.title === "string" ? action.args.title : "Quick task";
      const title = rawTitle.trim().slice(0, 120);
      if (title) addTask(title);
      expandPill();
      setActiveTab("productivity");
      return;
    }

    const targetTab = tabActionMap[action.id];
    if (!targetTab) return;
    expandPill();
    setActiveTab(targetTab);
  }, [addTask, expandPill, handleClickOutside, isExpanded]);

  useWorkflowEvents(executeWorkflowAction);

  const triggerWorkflowAction = useCallback(async (id: WorkflowActionEnvelope["id"], args?: Record<string, unknown>) => {
    const envelope: WorkflowActionEnvelope = {
      id,
      args,
      source: "ui",
      timestamp: Date.now(),
    };
    try {
      const dispatched = await platformApi.dispatchWorkflowAction(id, args);
      if (dispatched === null) {
        executeWorkflowAction(envelope);
      }
    } catch {
      executeWorkflowAction(envelope);
    }
  }, [executeWorkflowAction]);

  // Handle click outside
  useEffect(() => {
    if (!isExpanded) return;

    const handleGlobalClick = (e: MouseEvent) => {
      if (containerRef.current && !containerRef.current.contains(e.target as Node)) {
        // Don't collapse (and unmount the module, losing the draft) while the user
        // is mid-edit with unsaved text in a panel field.
        if (panelHasUnsavedDraft(containerRef.current)) return;
        handleClickOutside();
      }
    };

    // Add slight delay to prevent immediate close
    const timeoutId = setTimeout(() => {
      document.addEventListener("click", handleGlobalClick);
    }, 100);

    return () => {
      clearTimeout(timeoutId);
      document.removeEventListener("click", handleGlobalClick);
    };
  }, [isExpanded, handleClickOutside]);

  // Opening the panel (click, tray, hotkey) takes keyboard focus, so typing works
  // and so the blur-collapse below fires when the user goes back to their work.
  useEffect(() => {
    if (!isExpanded || document.hasFocus()) return;
    void tauriInvoke("focus_pill_window", undefined, { silent: true });
  }, [isExpanded]);

  // Collapse when the user switches to another app (browser, VS Code, ...). The
  // document "click outside" handler above only sees clicks inside this window,
  // so clicking into another app used to leave the panel open over their work.
  // Short delay so a focus bounce (e.g. a native dialog) doesn't collapse it.
  useEffect(() => {
    if (!isExpanded) return;
    let timer: ReturnType<typeof setTimeout> | null = null;
    const cancel = () => {
      if (timer) clearTimeout(timer);
      timer = null;
    };
    const onBlur = () => {
      cancel();
      timer = setTimeout(() => {
        timer = null;
        if (document.hasFocus()) return;
        // Keep an unsaved draft rather than unmounting the panel and losing it.
        // (Alt+Shift+H still hides the pill without losing the draft.)
        if (panelHasUnsavedDraft(containerRef.current)) return;
        handleClickOutside();
      }, BLUR_COLLAPSE_DELAY_MS);
    };
    window.addEventListener("blur", onBlur);
    window.addEventListener("focus", cancel);
    return () => {
      cancel();
      window.removeEventListener("blur", onBlur);
      window.removeEventListener("focus", cancel);
    };
  }, [isExpanded, handleClickOutside]);

  // Hide / show (Alt+Shift+H, tray, right-click menu). Hiding the OS window keeps
  // React state alive, so drafts survive; otherwise come back as the resting pill.
  const visibilityStateRef = useRef({ isExpanded, handleClickOutside, handleMouseLeave, closeContextMenu });
  visibilityStateRef.current = { isExpanded, handleClickOutside, handleMouseLeave, closeContextMenu };
  useEffect(() => {
    let unlisten: (() => void) | null = null;
    let disposed = false;
    listen<boolean>("pill-visibility", (event) => {
      if (disposed) return;
      const s = visibilityStateRef.current;
      if (event.payload) {
        // Monitor layout may have changed while hidden.
        void tauriInvoke("position_window", undefined, { silent: true });
        return;
      }
      s.closeContextMenu();
      s.handleMouseLeave(); // no mouseleave fires on a hidden window
      if (s.isExpanded && !panelHasUnsavedDraft(containerRef.current)) {
        s.handleClickOutside();
      }
    })
      .then((fn) => {
        if (disposed) fn();
        else unlisten = fn;
      })
      .catch(() => {
        // not running under Tauri
      });
    return () => {
      disposed = true;
      unlisten?.();
    };
  }, []);

  const hidePill = useCallback(() => {
    void tauriInvoke("set_pill_hidden", { hidden: true });
  }, []);

  return (
    <>
      {/* Live regions render here (Pill's own useScreenReader instance) so every
          announce() call below is actually spoken. Kept outside the pill body so
          they stay mounted whether collapsed or expanded. */}
      <ScreenReaderLiveRegions polite={politeAnnouncement} assertive={assertiveAnnouncement} />
    <motion.div
      ref={containerRef}
      className={botOnly ? "relative" : "relative cursor-pointer"}
      role={isExpanded ? "dialog" : "button"}
      aria-label={isExpanded ? "GEE Dynamic Island - Expanded" : collapsedAriaLabel}
      aria-modal={isExpanded ? "true" : undefined}
      aria-expanded={isExpanded ? "true" : "false"}
      tabIndex={isExpanded ? -1 : 0}
      style={{
        width,
        height,
        borderRadius,
        backdropFilter: botOnly ? "none" : backdropFilter,
        WebkitBackdropFilter: botOnly ? "none" : backdropFilter,
        boxShadow: botOnly ? "none" : boxShadow,
        overflow: "visible",
        marginTop: topGap,
        background: botOnly
          ? "transparent"
          : isBooting && bootPhase === "dot"
          ? "radial-gradient(circle, rgba(255,255,255,0.8) 0%, rgba(200,200,200,0.6) 100%)"
          : surface.background,
        border: botOnly ? "none" : surface.border,
      }}
      // Tactile press on the collapsed pill.
      whileTap={!isExpanded && !reducedMotion && !botOnly ? { scale: 0.96 } : undefined}
      initial={{ opacity: 0, scale: 0 }}
      animate={{ 
        opacity: 1, 
        scale: 1,
      }}
      transition={reducedMotion ? { duration: 0.1, ease: "easeOut" } : springConfig.bouncy}
      onMouseEnter={botOnly ? undefined : handleMouseEnter}
      onMouseLeave={handleMouseLeave}
      onPointerDown={gestureHandlers.onPointerDown}
      onPointerMove={gestureHandlers.onPointerMove}
      onPointerUp={gestureHandlers.onPointerUp}
      onContextMenu={botOnly ? (e) => e.preventDefault() : gestureHandlers.onContextMenu}
      onClick={() => {
        if (botOnly) return; // only a double-click on Gee brings the pill back
        handleClick();
        triggerActivity(); // Mark user as active
      }}
      onKeyDown={(e) => {
        if (!isExpanded && (e.key === "Enter" || e.key === " ")) {
          e.preventDefault();
          // Force-expand: handleClick only expands from the mouse-set "hover" state,
          // so a keyboard user who Tab-focuses the idle pill could not open it.
          expandPill();
          triggerActivity(); // Mark user as active
        }
      }}
    >
      {/* Surface texture + lighting for the chosen material (see materials.tsx). */}
      {!(isBooting && bootPhase === "dot") && !botOnly && (
        <MaterialLayer
          material={appearance.active.material}
          accent={effectiveAccentColor}
          borderRadius={borderRadius}
          sweep={isHovering && !isExpanded}
          reducedMotion={reducedMotion}
        />
      )}

      {/* Timer progress ring around pill (when timer active in idle/hover) */}
      {showTimerInIdle && !botOnly && (
        <TimerMiniProgress 
          progress={timerProgress} 
          width={width}
          height={height}
        />
      )}

      {/* Background state indicators */}
      {backgroundStates.length > 0 && !isExpanded && !botOnly && (
        <StateIndicators states={backgroundStates} position="right" />
      )}

      {/* Notification toast (appears BELOW pill, then animates into badge).
          Body click → activate via NotificationToast's internal onActivate;
          X button → dismiss only. Do NOT add an onClick(Capture) on this wrapper:
          a capture-phase handler swallows the X button's stopPropagation and
          ends up activating the app every time the user tries to dismiss. */}
      {!isExpanded && !botOnly && (notificationPhase === "incoming" || notificationPhase === "absorbing") && latestNotification && (
        <div
          className="absolute left-1/2 -translate-x-1/2 z-[100]"
          style={{ top: "calc(100% + 10px)" }}
        >
          <NotificationToast
            notification={latestNotification}
            onDismiss={clearLatestNotification}
            onActivate={async (id) => {
              try {
                const caps = await platformApi.getCapabilities();
                if (!caps.notifications) return;
                const notif = notifications.find(n => n.id === id);
                if (notif?.aumid) {
                  await platformApi.activateAppByAumid(notif.aumid);
                } else {
                  await platformApi.activateNotification(id);
                }
              } catch {
                // Best-effort activation; ignore failures so the toast still dismisses cleanly.
              }
            }}
            phase={notificationPhase}
          />
        </div>
      )}

      {/* Idle/Hover Content.
          Layout: clock pinned to the exact centre of the pill; Gee / media bars on
          the left flank and the battery ring on the right, inset to sit concentric with the
          pill's rounded ends. The pill grows symmetrically (getPillTargetStyle), so
          the clock never drifts off-centre when an indicator appears. */}
      {!isBooting && !isExpanded && (
        <div
          ref={pillToggleRef}
          className="absolute inset-0 pointer-events-none select-none"
        >
          {/* Left flank: Gee the robot, or media playing bars when Gee is off */}
          <motion.div
            className="absolute inset-y-0 flex items-center"
            style={{ left: flankInset }}
          >
            <AnimatePresence>
              {mascotEnabled && (
                <motion.div
                  key="gee"
                  className="flex items-center pointer-events-auto cursor-pointer"
                  style={{ marginLeft: -4 }}
                  title={botOnly ? "Double-click to bring the pill back" : "Double-click to hide the pill"}
                  onClick={handleBotClick}
                  initial={idleSlotAnimations.left.initial}
                  animate={idleSlotAnimations.left.animate}
                  exit={idleSlotAnimations.left.exit}
                  transition={idleSlotAnimations.transition}
                >
                  <PillBot mood={botMood} accent={effectiveAccentColor} size={24} reducedMotion={reducedMotion} />
                </motion.div>
              )}
              {showMediaBars && (
                <motion.div
                  key="media"
                  className="flex items-center"
                  initial={idleSlotAnimations.left.initial}
                  animate={idleSlotAnimations.left.animate}
                  exit={idleSlotAnimations.left.exit}
                  transition={idleSlotAnimations.transition}
                >
                  <MediaIndicator isPlaying={true} />
                </motion.div>
              )}
            </AnimatePresence>
          </motion.div>

          {!botOnly && (<>
          {/* Centre: clock / timer countdown / timer done.
              Steps aside while Gee runs the charger cable across the pill, and for
              connect / disconnect moments. */}
          <motion.div
            className="absolute inset-0 flex items-center justify-center"
            animate={plugActVisible || hasActivity ? { opacity: 0, scale: 0.9, filter: "blur(2px)" } : { opacity: 1, scale: 1, filter: "blur(0px)" }}
            transition={{ duration: 0.25, ease: "easeOut" }}
            style={{
              fontFamily: '"Segoe UI Variable Display", "Segoe UI", system-ui, sans-serif',
              fontVariantNumeric: "tabular-nums",
              fontSize: "15px",
              fontWeight: 600,
              letterSpacing: "0.03em",
              lineHeight: 1,
            }}
          >
            <AnimatePresence mode="wait" initial={false}>
              {hasTimerActive && !hasTimerAlert && (
                <motion.span
                  key="timer"
                  className="text-green-400"
                  initial={idleSlotAnimations.center.initial}
                  animate={idleSlotAnimations.center.animate}
                  exit={idleSlotAnimations.center.exit}
                  transition={idleSlotAnimations.transition}
                >
                  {formatTime(timer.remainingSeconds)}
                </motion.span>
              )}
              {hasTimerAlert && (
                <motion.span
                  key="alert"
                  className="text-red-400"
                  initial={idleSlotAnimations.center.initial}
                  animate={{
                    ...idleSlotAnimations.center.animate,
                    // Steady opacity under reduced motion — no perpetual blink.
                    opacity: reducedMotion ? 1 : [1, 0.5, 1],
                  }}
                  exit={idleSlotAnimations.center.exit}
                  transition={{
                    ...idleSlotAnimations.transition,
                    ...(reducedMotion ? {} : { opacity: { duration: 1, repeat: Infinity } }),
                  }}
                >
                  Done!
                </motion.span>
              )}
              {!hasTimerActive && !hasTimerAlert && (
                <motion.span
                  key="time"
                  className="inline-flex items-center text-white/95"
                  initial={idleSlotAnimations.center.initial}
                  animate={idleSlotAnimations.center.animate}
                  exit={idleSlotAnimations.center.exit}
                  transition={idleSlotAnimations.transition}
                >
                  {/* Digits in white; the separator is dimmed and nudged up so it
                      sits optically centred between the digits. */}
                  {time.split("").map((ch, i) =>
                    /\d/.test(ch) ? (
                      <span key={i}>{ch}</span>
                    ) : (
                      <span
                        key={i}
                        className="text-white/45"
                        style={{ margin: "0 1px", position: "relative", top: "-0.07em" }}
                      >
                        {ch}
                      </span>
                    )
                  )}
                  {/* Date slides out beside the clock on hover */}
                  <AnimatePresence initial={false}>
                    {isHovering && (
                      <motion.span
                        key="date"
                        className="overflow-hidden whitespace-nowrap text-white/50"
                        style={{ fontSize: "12px", fontWeight: 500, letterSpacing: 0 }}
                        initial={{ opacity: 0, width: 0, marginLeft: 0 }}
                        animate={{ opacity: 1, width: "auto", marginLeft: 8 }}
                        exit={{ opacity: 0, width: 0, marginLeft: 0 }}
                        transition={idleSlotAnimations.transition}
                      >
                        {shortDate}
                      </motion.span>
                    )}
                  </AnimatePresence>
                </motion.span>
              )}
            </AnimatePresence>
          </motion.div>

          {/* Centre: connect / disconnect moment (charger, Wi-Fi, Bluetooth) */}
          <div className="absolute inset-0 flex items-center justify-center">
            <AnimatePresence mode="wait">
              {hasActivity && connectivityEvent && (
                <ConnectivityMoment
                  key={connectivityEvent.id}
                  event={connectivityEvent}
                  batteryPercent={battery.percent}
                  reducedMotion={reducedMotion}
                />
              )}
            </AnimatePresence>
          </div>

          {/* Right flank: battery ring */}
          <motion.div
            className="absolute inset-y-0 flex items-center"
            style={{ right: flankInset }}
          >
            <AnimatePresence>
              {showBatteryRing && (
                <BatteryRing
                  key="battery"
                  battery={battery}
                  isCritical={isBatteryCritical}
                  reducedMotion={reducedMotion}
                  pulseKey={ringPulse}
                />
              )}
            </AnimatePresence>
          </motion.div>

          {/* Gee plugs a charger cable into the battery ring */}
          {plugActVisible && (
            <ChargerCable
              key={chargeAct}
              fromLeft={beamFromLeft}
              toRight={beamToRight}
              color={batteryLevelColor(battery.percent)}
            />
          )}
          </>)}
        </div>
      )}

      {/* Content area - only show when expanded */}
      <AnimatePresence>
        {isExpanded && (
          <motion.div
            ref={expandedContentRef}
            className="absolute inset-0 flex flex-col p-2.5"
            role="region"
            aria-label="GEE expanded content"
            onClick={(e) => e.stopPropagation()}
            onPointerDown={(e) => e.stopPropagation()}
            initial={{ opacity: 0 }}
            animate={{ opacity: 1 }}
            exit={{ opacity: 0 }}
            transition={{ duration: panelTransitionDuration }}
          >
            {/* Header row with time - time as single unit */}
            <div className="flex items-center justify-between mb-1.5">
              <div className="flex items-center gap-pill-md">
                {mascotEnabled ? (
                  <div className="w-6 h-6 flex items-center justify-center flex-shrink-0">
                    <PillBot mood="happy" accent={effectiveAccentColor} size={24} reducedMotion={reducedMotion} />
                  </div>
                ) : (
                  <div
                    className="w-6 h-6 rounded-full flex items-center justify-center flex-shrink-0"
                    style={{ background: `linear-gradient(to bottom right, ${hexToRgba(effectiveAccentColor, 0.4)}, ${hexToRgba(effectiveAccentColor, 0.2)})` }}
                  >
                    <span className="text-white text-pill-xs font-bold">P</span>
                  </div>
                )}
                <span className="text-white text-pill-md font-semibold tracking-wide">GEE</span>
              </div>

              <span
                className="text-pill-md font-medium text-white tabular-nums"
                style={{ fontVariantNumeric: "tabular-nums" }}
              >
                {time}:{seconds}
              </span>
            </div>

            {/* Tab Navigation (+ "add tab" button when some tabs are hidden) */}
            <div className="relative flex items-stretch gap-pill-xs mb-1.5">
            <div
              className="flex flex-1 min-w-0 gap-pill-xs p-pill-xs bg-pill-muted-lightest rounded-pill-md"
              role="tablist"
              aria-label="GEE modules"
            >
              {safeTabs.map(tab => (
                <motion.button
                  key={tab.id}
                  id={`tab-${tab.id}`}
                  role="tab"
                  aria-selected={activeTab === tab.id}
                  aria-controls={`panel-${tab.id}`}
                  aria-label={tab.id === "notifications" && notifications.length > 0 ? `Notifications (${notifications.length} unread)` : tab.ariaLabel}
                  tabIndex={activeTab === tab.id ? 0 : -1}
                  className={`relative flex-1 py-1 px-0.5 rounded-md text-[12px] font-medium transition-colors ${
                    activeTab === tab.id 
                      ? "bg-white/15 text-white" 
                      : "text-white/80 hover:text-white"
                  }`}
                  onClick={() => setActiveTab(tab.id)}
                  onKeyDown={(e) => {
                    if (e.key === "Enter" || e.key === " ") {
                      e.preventDefault();
                      setActiveTab(tab.id);
                    }
                  }}
                  {...microInteractions.button}
                >
                  <span className="mr-0.5" aria-hidden="true">{tab.icon}</span>
                  {tab.label}
                  {tab.hasBadge && notifications.length > 0 && (
                    <span 
                      className="absolute -top-0.5 -right-0.5 w-4 h-4 bg-red-500 rounded-full text-[10px] text-white font-medium flex items-center justify-center"
                      aria-label={`${notifications.length} notifications`}
                    >
                      {notifications.length > 9 ? "9+" : notifications.length}
                    </span>
                  )}
                </motion.button>
              ))}
            </div>

              {/* Add-tab button: the visibility toggles live in the Settings tab, so if
                  Settings itself is hidden there was no way back. This lists every
                  hidden tab and restores it with one click. */}
              {hiddenTabs.length > 0 && (
                <>
                  <button
                    type="button"
                    className={`flex-shrink-0 w-7 rounded-pill-md text-[15px] leading-none font-medium transition-colors ${
                      addTabMenuOpen ? "bg-white/15 text-white" : "bg-pill-muted-lightest text-white/70 hover:text-white hover:bg-white/10"
                    }`}
                    aria-label={`Add a hidden tab (${hiddenTabs.length} hidden)`}
                    aria-haspopup="menu"
                    aria-expanded={addTabMenuOpen}
                    title="Add tab"
                    onClick={() => setAddTabMenuOpen((open) => !open)}
                  >
                    +
                  </button>

                  <AnimatePresence>
                    {addTabMenuOpen && (
                      <>
                        {/* Click-away catcher */}
                        <div className="fixed inset-0 z-[60]" onClick={() => setAddTabMenuOpen(false)} />
                        <motion.div
                          role="menu"
                          aria-label="Hidden tabs"
                          className="absolute right-0 top-[calc(100%+4px)] z-[61] min-w-[150px] rounded-xl p-1 border border-white/10"
                          style={{
                            background: "rgba(24, 24, 28, 0.97)",
                            boxShadow: "0 6px 16px -4px rgba(0,0,0,0.5), 0 0 0 0.5px rgba(0,0,0,0.6)",
                          }}
                          initial={reducedMotion ? { opacity: 0 } : { opacity: 0, y: -4, scale: 0.97 }}
                          animate={{ opacity: 1, y: 0, scale: 1 }}
                          exit={{ opacity: 0 }}
                          transition={{ duration: 0.12, ease: "easeOut" }}
                        >
                          <span className="block px-2.5 pt-1 pb-0.5 text-[10px] uppercase tracking-wider text-white/45">
                            Add tab
                          </span>
                          {hiddenTabs.map((tab) => (
                            <button
                              key={tab.id}
                              type="button"
                              role="menuitem"
                              className="w-full flex items-center gap-2 text-left text-[12px] text-white/85 px-2.5 py-1.5 rounded-lg hover:bg-white/10 hover:text-white transition-colors"
                              onClick={() => restoreTab(tab.id)}
                            >
                              <span className="w-4 text-center" aria-hidden="true">{tab.icon}</span>
                              {tab.label}
                            </button>
                          ))}
                          {hiddenTabs.length > 1 && (
                            <>
                              <div className="h-px bg-white/10 my-1 mx-1" />
                              <button
                                type="button"
                                role="menuitem"
                                className="w-full text-left text-[12px] text-white/70 px-2.5 py-1.5 rounded-lg hover:bg-white/10 hover:text-white transition-colors"
                                onClick={restoreAllTabs}
                              >
                                Show all tabs
                              </button>
                            </>
                          )}
                        </motion.div>
                      </>
                    )}
                  </AnimatePresence>
                </>
              )}
            </div>

            {/* Main content area - Tabbed modules */}
            <div className="flex-1 flex flex-col min-h-0 overflow-hidden w-full">
              <AnimatePresence mode="wait">
                {activeTab === "timer" && (
                  <motion.div
                    key="timer"
                    id="panel-timer"
                    role="tabpanel"
                    aria-labelledby="tab-timer"
                    className="overflow-y-auto flex-1 min-h-0"
                    initial={{ opacity: 0, x: -20 }}
                    animate={{ opacity: 1, x: 0 }}
                    exit={{ opacity: 0, x: 20 }}
                    transition={{ duration: panelTransitionDuration }}
                  >
                    <TimerExpanded
                      timer={timer}
                      stats={timerStats}
                      categories={timerCategories}
                      selectedCategory={selectedTimerCategory}
                      onSelectCategory={setSelectedTimerCategory}
                      presets={presets}
                      formatTime={formatTime}
                      progress={timerProgress}
                      onStart={startTimerWithNotification}
                      onPause={pauseTimer}
                      onResume={resumeTimer}
                      onStop={stopTimer}
                      onDismiss={handleDismissAlert}
                    />
                  </motion.div>
                )}

                {activeTab === "media" && (
                  <motion.div
                    key="media"
                    id="panel-media"
                    role="tabpanel"
                    aria-labelledby="tab-media"
                    className="overflow-y-auto flex-1 min-h-0"
                    initial={{ opacity: 0, x: -20 }}
                    animate={{ opacity: 1, x: 0 }}
                    exit={{ opacity: 0, x: 20 }}
                    transition={{ duration: panelTransitionDuration }}
                  >
                    <MediaExpanded
                      media={media}
                      recentSources={recentSources}
                      timeline={timeline}
                      playbackInfo={playbackInfo}
                      accentColor={effectiveAccentColor}
                      onPlayPause={playPause}
                      onNext={mediaNext}
                      onPrevious={mediaPrevious}
                      onToggleRepeat={toggleRepeat}
                      onToggleShuffle={toggleShuffle}
                      onPauseOthers={pauseOtherSessions}
                      onSeek={seekTo}
                    />
                  </motion.div>
                )}

                {activeTab === "notifications" && (
                  <motion.div
                    key="notifications"
                    id="panel-notifications"
                    role="tabpanel"
                    aria-labelledby="tab-notifications"
                    className="overflow-y-auto flex-1 min-h-0"
                    initial={{ opacity: 0, x: -20 }}
                    animate={{ opacity: 1, x: 0 }}
                    exit={{ opacity: 0, x: 20 }}
                    transition={{ duration: panelTransitionDuration }}
                  >
                    <div className="flex flex-col gap-1">
                      <div className="flex items-center justify-between gap-2 mb-1">
                        <h2 className="text-white/90 text-[13px] font-medium uppercase tracking-wider">
                          {notificationsView === "live" ? "Recent Notifications" : "Notification History"}
                        </h2>
                        <div className="flex items-center gap-1.5">
                          <div className="rounded bg-white/10 p-[2px] flex items-center">
                            <button
                              type="button"
                              className={`px-1.5 py-0.5 text-[10px] rounded ${notificationsView === "live" ? "bg-white/20 text-white" : "text-white/70"}`}
                              aria-label="Show live notifications"
                              aria-pressed={notificationsView === "live"}
                              onClick={() => setNotificationsView("live")}
                            >
                              Live
                            </button>
                            <button
                              type="button"
                              className={`px-1.5 py-0.5 text-[10px] rounded ${notificationsView === "history" ? "bg-white/20 text-white" : "text-white/70"}`}
                              aria-label="Show notification history"
                              aria-pressed={notificationsView === "history"}
                              onClick={() => setNotificationsView("history")}
                            >
                              History
                            </button>
                          </div>
                          {(notificationsView === "live" ? notifications.length : notificationHistory.length) > 0 && (
                          <motion.button
                            type="button"
                            className="px-2 py-0.5 rounded text-[10px] bg-white/10 text-white/70 hover:text-white/90 hover:bg-white/15 transition-colors"
                            onClick={() => {
                              if (notificationsView === "live") {
                                notifications.slice(0, 30).forEach((n) => dismissNotification(n.id));
                              } else {
                                clearNotificationHistory();
                              }
                            }}
                            {...microInteractions.button}
                          >
                            {notificationsView === "live" ? "Clear all" : "Clear history"}
                          </motion.button>
                        )}
                        </div>
                      </div>
                      <NotificationsList
                        notifications={notificationsView === "live" ? notifications : notificationHistory}
                        hasAccess={hasNotificationAccess}
                        onDismiss={dismissNotification}
                        onActivate={async (id) => {
                          try {
                            const caps = await platformApi.getCapabilities();
                            if (!caps.notifications) return;
                            const notif = notifications.find(n => n.id === id);
                            if (notif?.aumid) {
                              await platformApi.activateAppByAumid(notif.aumid);
                            } else {
                              await platformApi.activateNotification(id);
                            }
                            dismissNotification(id);
                            handleClickOutside();
                          } catch (_) { /* ignore */ }
                        }}
                      />
                    </div>
                  </motion.div>
                )}

                {activeTab === "settings" && (
                  <motion.div
                    key="settings"
                    id="panel-settings"
                    role="tabpanel"
                    aria-labelledby="tab-settings"
                    className="overflow-y-auto flex-1 min-h-0"
                    initial={{ opacity: 0, x: -20 }}
                    animate={{ opacity: 1, x: 0 }}
                    exit={{ opacity: 0, x: 20 }}
                    transition={{ duration: panelTransitionDuration }}
                  >
                    {/* Live CPU/RAM monitor — only polls while this tab is open. */}
                    <SystemMonitor enabled={activeTab === "settings"} accentColor={effectiveAccentColor} />
                    <QuickSettings
                      volume={volume}
                      onVolumeChange={setVolume}
                      onMuteToggle={toggleMute}
                      brightness={brightness}
                      onBrightnessChange={setBrightness}
                      audioDevices={audioDevices}
                      defaultAudioDevice={defaultAudioDevice}
                      audioSessions={audioSessions}
                      onSessionVolumeChange={setSessionVolume}
                      onSessionMuteToggle={setSessionMute}
                      autoStartEnabled={autoStartEnabled}
                      onAutoStartToggle={() => fireAndForget(setAutoStartEnabled(!autoStartEnabled), "autostart toggle")}
                      layoutSettings={appSettings.layout}
                      onLayoutChange={(layoutPatch) => fireAndForget(updateSettings({ layout: layoutPatch }), "layout change")}
                      appearance={appearance}
                      motionSettings={{
                        animationSpeed: appSettings.motion.animation_speed,
                        onAnimationSpeedChange: (speed) =>
                          fireAndForget(updateSettings({ motion: { animation_speed: speed } }), "animation speed change"),
                      }}
                    />
                  </motion.div>
                )}

                {activeTab === "prism" && (
                  <motion.div
                    key="prism"
                    id="panel-prism"
                    role="tabpanel"
                    aria-labelledby="tab-prism"
                    className="w-full h-full min-h-0 flex flex-col overflow-y-auto"
                    initial={{ opacity: 0, x: -20 }}
                    animate={{ opacity: 1, x: 0 }}
                    exit={{ opacity: 0, x: 20 }}
                    transition={{ duration: panelTransitionDuration }}
                  >
                    <PrismModule
                      messages={prismMessages}
                      actionMode={prismActionMode}
                      usage={prismUsage}
                      isLoading={prismLoading}
                      error={prismError}
                      onSendMessage={sendPrismMessage}
                      onToggleActionMode={setPrismActionMode}
                      onClearChat={clearPrismChat}
                      pendingActions={pendingPrismActions}
                      runningActionId={runningPrismActionId}
                      onApproveAction={approvePrismAction}
                      onDismissAction={dismissPrismAction}
                      activeAppContext={activeAppContext}
                      onToggleActiveAppContext={toggleActiveAppContext}
                    />
                  </motion.div>
                )}

                {activeTab === "productivity" && (
                  <motion.div
                    key="productivity"
                    id="panel-productivity"
                    role="tabpanel"
                    aria-labelledby="tab-productivity"
                    className="w-full h-full min-h-0 flex flex-col overflow-y-auto"
                    initial={{ opacity: 0, x: -20 }}
                    animate={{ opacity: 1, x: 0 }}
                    exit={{ opacity: 0, x: 20 }}
                    transition={{ duration: panelTransitionDuration }}
                  >
                    <ProductivityModule
                      state={productivity}
                      onAddTask={addTask}
                      onOpenTaskLink={openTaskLink}
                      onToggleTask={toggleTask}
                      onRemoveTask={removeTask}
                      onClearCompleted={clearCompletedTasks}
                      onAddNote={addNote}
                      onUpdateNote={updateNote}
                      onRemoveNote={removeNote}
                      onAddEvent={addAgendaEvent}
                      onExportBackup={async () => {
                        const result = await exportBackup();
                        announce(result?.valid ? "Productivity backup exported." : `Backup export failed.${describeBackupConflicts(result)}`);
                      }}
                      onPreviewImport={async () => {
                        const result = await importBackup("preview");
                        announce(result?.valid ? "Backup preview valid, ready to apply." : `Backup preview has conflicts.${describeBackupConflicts(result)}`);
                      }}
                      onApplyImport={async () => {
                        const result = await importBackup("apply");
                        announce(result?.valid ? "Backup applied." : `Backup not applied.${describeBackupConflicts(result)}`);
                      }}
                    />
                  </motion.div>
                )}
              </AnimatePresence>
            </div>

            {/* Footer with date */}
            <div className="flex items-center justify-center pt-pill-md mt-pill-xs border-t border-pill-border flex-shrink-0">
              <span className="text-pill-muted text-pill-base">{dateStr}</span>
            </div>
          </motion.div>
        )}
      </AnimatePresence>

    </motion.div>

      {/* Right-click menu. Portalled to <body> so it is not positioned/clipped by the
          pill (whose transform makes `position: fixed` relative to the pill itself).
          On the collapsed pill it drops down centred below the pill — the window grows
          to make room (see resizeAndCenter). When expanded it opens at the cursor,
          clamped so it stays inside the window. */}
      {contextMenu.isOpen && createPortal(
        <div
          className="fixed inset-0 z-[120]"
          onClick={closeContextMenu}
          onContextMenu={(e) => {
            e.preventDefault();
            closeContextMenu();
          }}
        >
          <motion.div
            role="menu"
            className="absolute rounded-xl p-1 border border-white/10"
            style={{
              width: CONTEXT_MENU_WIDTH,
              background: "rgba(24, 24, 28, 0.97)",
              boxShadow: "0 6px 16px -4px rgba(0,0,0,0.5), 0 0 0 0.5px rgba(0,0,0,0.6)",
              ...(isExpanded
                ? {
                    left: Math.max(8, Math.min(contextMenu.x, window.innerWidth - CONTEXT_MENU_WIDTH - 8)),
                    top: Math.max(8, Math.min(contextMenu.y, window.innerHeight - 140)),
                  }
                : {
                    left: `calc(50% - ${CONTEXT_MENU_WIDTH / 2}px)`,
                    top: topGap + pillDimensions.hover.height + 6,
                  }),
            }}
            initial={reducedMotion ? { opacity: 0 } : { opacity: 0, y: -4, scale: 0.97 }}
            animate={{ opacity: 1, y: 0, scale: 1 }}
            transition={{ duration: 0.12, ease: "easeOut" }}
          >
            {[
              {
                label: isExpanded ? "Collapse" : "Expand",
                run: () => void triggerWorkflowAction("toggle_expand"),
              },
              {
                label: "Open productivity",
                run: () => void triggerWorkflowAction("open_productivity_tab"),
              },
              ...(isExpanded
                ? [
                    { label: "Previous tab", run: () => goToTab(-1) },
                    { label: "Next tab", run: () => goToTab(1) },
                  ]
                : []),
              { label: "Hide  (Alt+Shift+H)", run: hidePill },
            ].map((item) => (
              <button
                key={item.label}
                type="button"
                role="menuitem"
                className="w-full text-left text-[12px] text-white/85 px-2.5 py-1.5 rounded-lg hover:bg-white/10 hover:text-white transition-colors"
                onClick={() => {
                  item.run();
                  closeContextMenu();
                }}
              >
                {item.label}
              </button>
            ))}
          </motion.div>
        </div>,
        document.body
      )}
    </>
  );
}
