import { useEffect, useRef, useState } from "react";

/**
 * Everything Gee (the pill robot) can be doing. Context moods (sleep, dance,
 * celebrate, …) come from what the app is doing; ambient moods (look, hop, tilt,
 * stretch, …) are random little actions while it's just hanging out.
 */
export type BotMood =
  | "idle"
  | "look"
  | "hop"
  | "tilt"
  | "stretch"
  | "wave"
  | "happy"
  | "sleep"
  | "dance"
  | "surprised"
  | "celebrate"
  | "charge";

interface BotMoodInputs {
  enabled: boolean;
  isHovering: boolean;
  isExpanded: boolean;
  isMediaPlaying: boolean;
  isTimerDone: boolean;
  /** True briefly when a new notification lands. */
  hasNewNotification: boolean;
  /** True while Gee is plugging a charger into the battery ring ("plug in" reminder). */
  isChargingBattery?: boolean;
  /** One-off reaction that overrides everything else while set (e.g. a device connecting). */
  reaction?: BotMood | null;
}

/** Fall asleep after this long without the user touching the pill. */
const SLEEP_AFTER_MS = 2 * 60 * 1000;
/** How long the "hello!" wave lasts when the cursor arrives. */
const GREETING_MS = 1800;
const SURPRISE_MS = 1600;

// Ambient actions while idle: [mood, how long it plays, relative weight]
const AMBIENT_ACTIONS: Array<[BotMood, number, number]> = [
  ["look", 2400, 4],
  ["hop", 900, 2],
  ["tilt", 2000, 2],
  ["stretch", 2100, 1],
  ["wave", 1800, 1],
];
const AMBIENT_GAP_MIN_MS = 5000;
const AMBIENT_GAP_MAX_MS = 11000;

function pickAmbient(): [BotMood, number] {
  const total = AMBIENT_ACTIONS.reduce((sum, [, , w]) => sum + w, 0);
  let roll = Math.random() * total;
  for (const [mood, duration, weight] of AMBIENT_ACTIONS) {
    roll -= weight;
    if (roll <= 0) return [mood, duration];
  }
  return ["look", 2400];
}

export function useBotMood({
  enabled,
  isHovering,
  isExpanded,
  isMediaPlaying,
  isTimerDone,
  hasNewNotification,
  isChargingBattery = false,
  reaction = null,
}: BotMoodInputs): BotMood {
  const [asleep, setAsleep] = useState(false);
  const [greeting, setGreeting] = useState(false);
  const [surprised, setSurprised] = useState(false);
  const [ambient, setAmbient] = useState<BotMood | null>(null);

  // --- Sleep: any interaction or activity resets the countdown (and wakes it up).
  useEffect(() => {
    if (!enabled) return;
    setAsleep(false);
    if (isHovering || isExpanded || isMediaPlaying || isTimerDone) return;
    const t = setTimeout(() => setAsleep(true), SLEEP_AFTER_MS);
    return () => clearTimeout(t);
  }, [enabled, isHovering, isExpanded, isMediaPlaying, isTimerDone, hasNewNotification]);

  // --- Greeting wave when the cursor arrives.
  const wasHovering = useRef(false);
  useEffect(() => {
    if (isHovering && !wasHovering.current) {
      setGreeting(true);
      const t = setTimeout(() => setGreeting(false), GREETING_MS);
      wasHovering.current = isHovering;
      return () => clearTimeout(t);
    }
    if (!isHovering) setGreeting(false);
    wasHovering.current = isHovering;
  }, [isHovering]);

  // --- Startled when a notification lands.
  useEffect(() => {
    if (!hasNewNotification) return;
    setSurprised(true);
    const t = setTimeout(() => setSurprised(false), SURPRISE_MS);
    return () => clearTimeout(t);
  }, [hasNewNotification]);

  // --- Random ambient actions, only while it's genuinely idle.
  const canDoAmbient = enabled && !asleep && !isHovering && !isExpanded && !isMediaPlaying && !isTimerDone && !surprised;
  useEffect(() => {
    if (!canDoAmbient) {
      setAmbient(null);
      return;
    }
    let gapTimer: ReturnType<typeof setTimeout>;
    let actionTimer: ReturnType<typeof setTimeout>;
    const schedule = () => {
      const gap = AMBIENT_GAP_MIN_MS + Math.random() * (AMBIENT_GAP_MAX_MS - AMBIENT_GAP_MIN_MS);
      gapTimer = setTimeout(() => {
        // Don't animate for nobody: skip while the window is hidden.
        if (document.hidden) return schedule();
        const [mood, duration] = pickAmbient();
        setAmbient(mood);
        actionTimer = setTimeout(() => {
          setAmbient(null);
          schedule();
        }, duration);
      }, gap);
    };
    schedule();
    return () => {
      clearTimeout(gapTimer);
      clearTimeout(actionTimer);
    };
  }, [canDoAmbient]);

  if (!enabled) return "idle";
  if (reaction) return reaction;
  if (isChargingBattery) return "charge";
  if (isTimerDone) return "celebrate";
  if (surprised) return "surprised";
  if (isHovering) return greeting ? "wave" : "happy";
  if (isMediaPlaying) return "dance";
  if (asleep) return "sleep";
  return ambient ?? "idle";
}
