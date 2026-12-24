import { AnimatePresence, motion, type TargetAndTransition, type Transition } from "motion/react";
import { useEffect, useId, useState } from "react";
import type { BotMood } from "./useBotMood";

// =============================================================================
// Gee — the little robot that lives in the pill.
//
// Pure SVG on a 24×24 grid, animated with motion. Parts (body, head, eyes, arms,
// antenna) each get a target per mood; loops repeat until the mood changes.
// Under reduced motion every keyframe list collapses to its final pose, so Gee
// still changes expression but nothing loops.
// =============================================================================

const EYE_COLOR = "#8BF3FF";
const GLYPH_COLOR = "rgba(255,255,255,0.85)";

interface PillBotProps {
  mood: BotMood;
  accent: string;
  size?: number;
  reducedMotion?: boolean;
}

interface Pose {
  body: TargetAndTransition;
  head: TargetAndTransition;
  eyes: TargetAndTransition;
  armL: TargetAndTransition;
  armR: TargetAndTransition;
  antenna: TargetAndTransition;
}

const loop = (duration: number, extra: Transition = {}): Transition => ({
  duration,
  repeat: Infinity,
  repeatType: "mirror",
  ease: "easeInOut",
  ...extra,
});
const once = (duration: number): Transition => ({ duration, ease: "easeInOut" });
const settle: Transition = { type: "spring", stiffness: 260, damping: 18 };

const ANTENNA_PULSE: TargetAndTransition = { opacity: [0.6, 1], transition: loop(1.6) };

function getPose(mood: BotMood): Pose {
  const base: Pose = {
    body: { y: [0, -0.5], rotate: 0, scaleY: 1, transition: loop(1.6) },
    head: { rotate: 0, transition: settle },
    eyes: { x: 0, transition: settle },
    armL: { rotate: [0, 6], transition: loop(1.8) },
    armR: { rotate: [0, -6], transition: loop(1.8) },
    antenna: ANTENNA_PULSE,
  };

  switch (mood) {
    case "look":
      return {
        ...base,
        head: { rotate: [0, -5, -5, 5, 5, 0], transition: once(2.4) },
        eyes: { x: [0, -1.5, -1.5, 1.5, 1.5, 0], transition: once(2.4) },
      };
    case "hop":
      return {
        ...base,
        body: { y: [0, -4.5, 0, -1.8, 0], rotate: 0, scaleY: [1, 0.92, 1.04, 1, 1], transition: once(0.9) },
        armL: { rotate: [0, 50, 0, 20, 0], transition: once(0.9) },
        armR: { rotate: [0, -50, 0, -20, 0], transition: once(0.9) },
      };
    case "tilt":
      return {
        ...base,
        head: { rotate: [0, -14, -14, 0], transition: once(2) },
        eyes: { x: [0, 1, 1, 0], transition: once(2) },
      };
    case "stretch":
      return {
        ...base,
        body: { y: [0, -1.2, -1.2, 0], scaleY: [1, 1.06, 1.06, 1], rotate: 0, transition: once(2.1) },
        armL: { rotate: [0, 165, 165, 0], transition: once(2.1) },
        armR: { rotate: [0, -165, -165, 0], transition: once(2.1) },
      };
    case "wave":
      return {
        ...base,
        body: { y: [0, -0.8], rotate: 0, scaleY: 1, transition: loop(0.6) },
        head: { rotate: [0, 6], transition: loop(0.6) },
        armL: { rotate: 12, transition: settle },
        armR: { rotate: [-135, -170], transition: loop(0.28) },
      };
    case "happy":
      return {
        ...base,
        body: { y: [0, -0.8], rotate: 0, scaleY: 1, transition: loop(0.9) },
        armL: { rotate: [18, 28], transition: loop(0.9) },
        armR: { rotate: [-18, -28], transition: loop(0.9) },
      };
    case "sleep":
      return {
        body: { y: [0, 0.7], rotate: 0, scaleY: [1, 0.97], transition: loop(2.2) },
        head: { rotate: 12, transition: { duration: 0.8, ease: "easeOut" } },
        eyes: { x: 0, transition: settle },
        armL: { rotate: 0, transition: settle },
        armR: { rotate: 0, transition: settle },
        antenna: { opacity: 0.25, transition: { duration: 1 } },
      };
    case "dance":
      return {
        body: { y: [0, -1.6], rotate: [-8, 8], scaleY: 1, transition: loop(0.42) },
        head: { rotate: [5, -5], transition: loop(0.42) },
        eyes: { x: [-0.6, 0.6], transition: loop(0.42) },
        armL: { rotate: [20, 140], transition: loop(0.42) },
        armR: { rotate: [-140, -20], transition: loop(0.42) },
        antenna: { opacity: [0.4, 1], transition: loop(0.21) },
      };
    case "surprised":
      return {
        ...base,
        body: { y: [0, -4, 0], rotate: 0, scaleY: [1, 1.05, 1], transition: once(0.45) },
        armL: { rotate: 55, transition: settle },
        armR: { rotate: -55, transition: settle },
        antenna: { opacity: [1, 0.2], transition: loop(0.15) },
      };
    case "celebrate":
      return {
        body: { y: [0, -4], rotate: [-5, 5], scaleY: 1, transition: loop(0.3) },
        head: { rotate: [-4, 4], transition: loop(0.3) },
        eyes: { x: 0, transition: settle },
        armL: { rotate: [145, 172], transition: loop(0.3) },
        armR: { rotate: [-145, -172], transition: loop(0.3) },
        antenna: { opacity: [0.3, 1], transition: loop(0.15) },
      };
    case "charge":
      // Leans toward the battery ring and holds its right arm out, handing off the
      // charger plug (drawn by ChargerCable in the pill) while the antenna flickers.
      return {
        body: { y: [0, -1.5, -0.5], rotate: [0, -4, 6], scaleY: [1, 0.94, 1.02], transition: once(0.45) },
        head: { rotate: [0, -6, 4], transition: once(0.45) },
        eyes: { x: 1.2, transition: settle },
        armL: { rotate: [0, 30, 18], transition: once(0.45) },
        armR: { rotate: [0, -30, -92, -86], transition: { duration: 0.6, times: [0, 0.4, 0.75, 1], ease: "easeOut" } },
        antenna: { opacity: [0.2, 1], transition: loop(0.07) },
      };
    case "idle":
    default:
      return base;
  }
}

/** Reduced motion: hold each part at its final pose, no loops. */
function toStatic(target: TargetAndTransition): TargetAndTransition {
  const out: Record<string, unknown> = {};
  for (const [key, value] of Object.entries(target)) {
    if (key === "transition") continue;
    out[key] = Array.isArray(value) ? value[value.length - 1] : value;
  }
  return { ...out, transition: { duration: 0.2 } } as TargetAndTransition;
}

type EyeShape = "open" | "happy" | "closed" | "wide";

function eyeShapeFor(mood: BotMood): EyeShape {
  if (mood === "sleep") return "closed";
  if (mood === "surprised" || mood === "charge") return "wide";
  if (mood === "wave" || mood === "happy" || mood === "dance" || mood === "celebrate") return "happy";
  return "open";
}

/** Natural random blinking while the eyes are open. */
function useBlink(active: boolean): boolean {
  const [blinking, setBlinking] = useState(false);
  useEffect(() => {
    if (!active) {
      setBlinking(false);
      return;
    }
    let t: ReturnType<typeof setTimeout>;
    const next = () => {
      t = setTimeout(() => {
        setBlinking(true);
        t = setTimeout(() => {
          setBlinking(false);
          next();
        }, 130);
      }, 2200 + Math.random() * 3800);
    };
    next();
    return () => clearTimeout(t);
  }, [active]);
  return blinking;
}

export function PillBot({ mood, accent, size = 24, reducedMotion = false }: PillBotProps) {
  const id = useId().replace(/:/g, "");
  const pose = getPose(mood);
  const p = reducedMotion
    ? {
        body: toStatic(pose.body),
        head: toStatic(pose.head),
        eyes: toStatic(pose.eyes),
        armL: toStatic(pose.armL),
        armR: toStatic(pose.armR),
        antenna: toStatic(pose.antenna),
      }
    : pose;

  const eyeShape = eyeShapeFor(mood);
  const blinking = useBlink(eyeShape === "open" && !reducedMotion);
  const smiling = eyeShape === "happy";

  return (
    <svg
      width={size}
      height={size}
      viewBox="0 0 24 24"
      overflow="visible"
      aria-hidden="true"
      style={{ overflow: "visible", display: "block" }}
    >
      <defs>
        <linearGradient id={`${id}-metal`} x1="0" y1="0" x2="0" y2="1">
          <stop offset="0%" stopColor="#F7F8FB" />
          <stop offset="100%" stopColor="#B8BDCA" />
        </linearGradient>
        <linearGradient id={`${id}-screen`} x1="0" y1="0" x2="0" y2="1">
          <stop offset="0%" stopColor="#1A1D26" />
          <stop offset="100%" stopColor="#0B0C10" />
        </linearGradient>
      </defs>

      {/* Whole robot — pivots at the feet */}
      <motion.g style={{ originX: 0.5, originY: 1 }} animate={p.body}>
        {/* Arms (behind the body), pivot at the shoulder */}
        <motion.rect
          x={6.1} y={16.8} width={2} height={4.2} rx={1}
          fill={`url(#${id}-metal)`}
          style={{ originX: 0.5, originY: 0.1 }}
          animate={p.armL}
        />
        <motion.rect
          x={15.9} y={16.8} width={2} height={4.2} rx={1}
          fill={`url(#${id}-metal)`}
          style={{ originX: 0.5, originY: 0.1 }}
          animate={p.armR}
        />

        {/* Body + chest light */}
        <rect x={8.3} y={16.2} width={7.4} height={5.6} rx={2.2} fill={`url(#${id}-metal)`} />
        <motion.circle cx={12} cy={19} r={0.95} fill={accent} animate={p.antenna} />

        {/* Head — pivots at the neck */}
        <motion.g style={{ originX: 0.5, originY: 1 }} animate={p.head}>
          {/* Antenna */}
          <line x1={12} y1={5.2} x2={12} y2={2.6} stroke="#C9CDD8" strokeWidth={0.9} strokeLinecap="round" />
          <motion.circle cx={12} cy={2.1} r={1.35} fill={accent} animate={p.antenna} />

          <rect x={3.6} y={5} width={16.8} height={11.4} rx={4.2} fill={`url(#${id}-metal)`} />
          <rect x={5.4} y={6.8} width={13.2} height={7.6} rx={2.8} fill={`url(#${id}-screen)`} />

          {/* Eyes */}
          <motion.g animate={p.eyes}>
            {eyeShape === "open" && (
              <motion.g
                style={{ originX: 0.5, originY: 0.5 }}
                animate={{ scaleY: blinking ? 0.12 : 1 }}
                transition={{ duration: 0.07 }}
              >
                <rect x={8.4} y={8.9} width={2.2} height={3.1} rx={1.1} fill={EYE_COLOR} />
                <rect x={13.4} y={8.9} width={2.2} height={3.1} rx={1.1} fill={EYE_COLOR} />
              </motion.g>
            )}
            {eyeShape === "wide" && (
              <>
                <circle cx={9.5} cy={10.4} r={1.7} fill={EYE_COLOR} />
                <circle cx={14.5} cy={10.4} r={1.7} fill={EYE_COLOR} />
              </>
            )}
            {eyeShape === "happy" && (
              <g fill="none" stroke={EYE_COLOR} strokeWidth={1.2} strokeLinecap="round">
                <path d="M8.3 11.1 Q9.5 9.1 10.7 11.1" />
                <path d="M13.3 11.1 Q14.5 9.1 15.7 11.1" />
              </g>
            )}
            {eyeShape === "closed" && (
              <g fill="none" stroke={EYE_COLOR} strokeOpacity={0.7} strokeWidth={1} strokeLinecap="round">
                <path d="M8.3 10.4 Q9.5 11.6 10.7 10.4" />
                <path d="M13.3 10.4 Q14.5 11.6 15.7 10.4" />
              </g>
            )}
            {smiling && (
              <path d="M10.9 12.7 Q12 13.6 13.1 12.7" fill="none" stroke={EYE_COLOR} strokeWidth={0.8} strokeLinecap="round" />
            )}
          </motion.g>
        </motion.g>
      </motion.g>

      {/* Floating glyphs: z's, music notes, !, ?, sparkles */}
      {!reducedMotion && <Floaties mood={mood} accent={accent} />}
    </svg>
  );
}

function Floaties({ mood, accent }: { mood: BotMood; accent: string }) {
  let glyphs: { char: string; color: string; size: number; count: number; period: number } | null = null;
  if (mood === "sleep") glyphs = { char: "z", color: GLYPH_COLOR, size: 5, count: 3, period: 3 };
  else if (mood === "dance") glyphs = { char: "♪", color: GLYPH_COLOR, size: 5.5, count: 2, period: 1.6 };
  else if (mood === "celebrate") glyphs = { char: "✦", color: accent, size: 4.5, count: 3, period: 1.2 };

  return (
    <AnimatePresence>
      {glyphs &&
        // Plain <g> carries the anchor position; motion's x/y on the text are transforms.
        Array.from({ length: glyphs.count }, (_, i) => (
          <g key={`${mood}-${i}`} transform={`translate(${18.5 + i * 0.8} 6)`}>
          <motion.text
            fontSize={glyphs!.size - i * 0.6}
            fontWeight={700}
            fill={glyphs!.color}
            initial={{ opacity: 0, x: 0, y: 0 }}
            animate={{ opacity: [0, 1, 0], x: [0, 2.5, 4.5], y: [0, -4, -8] }}
            exit={{ opacity: 0 }}
            transition={{
              duration: glyphs!.period,
              repeat: Infinity,
              delay: (i * glyphs!.period) / glyphs!.count,
              ease: "easeOut",
            }}
          >
            {glyphs!.char}
          </motion.text>
          </g>
        ))}
      {(mood === "surprised" || mood === "tilt") && (
        <g key={mood} transform="translate(19.5 5)">
        <motion.text
          fontSize={6}
          fontWeight={800}
          fill={mood === "surprised" ? accent : GLYPH_COLOR}
          initial={{ opacity: 0, scale: 0.4, y: 2 }}
          animate={{ opacity: 1, scale: 1, y: 0 }}
          exit={{ opacity: 0, scale: 0.6 }}
          transition={{ type: "spring", stiffness: 500, damping: 18 }}
        >
          {mood === "surprised" ? "!" : "?"}
        </motion.text>
        </g>
      )}
    </AnimatePresence>
  );
}
