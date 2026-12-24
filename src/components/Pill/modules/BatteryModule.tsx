import { useRef } from "react";
import { motion, type MotionValue } from "motion/react";
import type { BatteryInfo } from "../../../hooks/useBattery";
import { idleSlotAnimations } from "../animations";

// =============================================================================
// Battery Ring (idle pill right flank)
// =============================================================================

const SIZE = 16;
const STROKE = 2;
const RADIUS = (SIZE - STROKE) / 2;
const CIRCUMFERENCE = 2 * Math.PI * RADIUS;
const BOLT_PATH = "M8.7 4.2 L6.2 8.4 H7.9 L7.3 11.8 L9.8 7.6 H8.1 Z";

/** Battery-life colour: green when healthy, yellow mid, red low. */
export function batteryLevelColor(percent: number): string {
  if (percent > 50) return "#22c55e"; // green
  if (percent > 20) return "#facc15"; // yellow
  return "#ef4444";                   // red
}

interface BatteryRingProps {
  battery: BatteryInfo;
  isCritical: boolean;
  reducedMotion: boolean;
  /** Bump to play the "plug me in" prompt (the charger plug landing). */
  pulseKey?: number;
}

/**
 * A thin ring that fills clockwise from 12 o'clock with the battery level, coloured
 * by battery life (green / yellow / red). A bolt sits in the centre while plugged in,
 * and the ring pulses gently when critically low. On `pulseKey` it plays the
 * "plug me in" prompt: a snap flash and a blinking bolt.
 */
export function BatteryRing({ battery, isCritical, reducedMotion, pulseKey = 0 }: BatteryRingProps) {
  // Only prompt for plugs that land while mounted, not one replayed on remount.
  const mountedPulseKey = useRef(pulseKey);
  if (!battery.hasBattery) return null;

  const color = batteryLevelColor(battery.percent);
  const level = Math.min(100, Math.max(0, battery.percent)) / 100;
  const pulse = isCritical && !reducedMotion;
  const prompting = pulseKey !== mountedPulseKey.current && !battery.isCharging;

  return (
    <motion.div
      aria-hidden
      className="relative flex items-center justify-center"
      style={{ width: SIZE, height: SIZE }}
      initial={idleSlotAnimations.right.initial}
      animate={idleSlotAnimations.right.animate}
      exit={idleSlotAnimations.right.exit}
      transition={idleSlotAnimations.transition}
    >
      {/* Snap flash when the plug connects */}
      {prompting && !reducedMotion && (
        <>
          <motion.span
            key={`glow-${pulseKey}`}
            className="absolute inset-0 rounded-full pointer-events-none"
            style={{ boxShadow: `0 0 9px 2px ${color}` }}
            initial={{ opacity: 0.9 }}
            animate={{ opacity: 0 }}
            transition={{ duration: 1, ease: "easeOut" }}
          />
          <motion.span
            key={`wave-${pulseKey}`}
            className="absolute inset-0 rounded-full pointer-events-none"
            style={{ border: `1.5px solid ${color}` }}
            initial={{ scale: 1, opacity: 0.8 }}
            animate={{ scale: 1.9, opacity: 0 }}
            transition={{ duration: 0.6, ease: "easeOut" }}
          />
        </>
      )}

      <motion.svg
        width={SIZE}
        height={SIZE}
        viewBox={`0 0 ${SIZE} ${SIZE}`}
        fill="none"
        animate={pulse ? { opacity: [1, 0.45, 1] } : { opacity: 1 }}
        transition={pulse ? { duration: 1.8, repeat: Infinity, ease: "easeInOut" } : { duration: 0.2 }}
      >
        <g transform={`rotate(-90 ${SIZE / 2} ${SIZE / 2})`}>
          {/* Track */}
          <circle cx={SIZE / 2} cy={SIZE / 2} r={RADIUS} stroke="rgba(255,255,255,0.14)" strokeWidth={STROKE} />
          {/* Level */}
          <motion.circle
            cx={SIZE / 2}
            cy={SIZE / 2}
            r={RADIUS}
            stroke={color}
            strokeWidth={STROKE}
            strokeLinecap="round"
            strokeDasharray={CIRCUMFERENCE}
            initial={{ strokeDashoffset: CIRCUMFERENCE }}
            animate={{ strokeDashoffset: CIRCUMFERENCE * (1 - level), stroke: color }}
            transition={reducedMotion ? { duration: 0 } : { duration: 0.8, ease: [0.22, 1, 0.36, 1] }}
          />
        </g>
        {/* Steady bolt while actually charging */}
        {battery.isCharging && <path d={BOLT_PATH} fill={color} />}
        {/* "Plug me in": bolt pops in and blinks, then goes */}
        {prompting && (
          <motion.path
            key={`prompt-${pulseKey}`}
            d={BOLT_PATH}
            fill="#ffffff"
            style={{ transformOrigin: "8px 8px", filter: `drop-shadow(0 0 1.5px ${color})` }}
            initial={{ opacity: 0, scale: 0.3 }}
            animate={
              reducedMotion
                ? { opacity: [0, 1, 1, 0], scale: 1 }
                : { opacity: [0, 1, 1, 0.2, 1, 0.2, 1, 0], scale: [0.3, 1.25, 1, 1, 1, 1, 1, 0.8] }
            }
            transition={{ duration: 1.5, ease: "easeInOut" }}
          />
        )}
      </motion.svg>
    </motion.div>
  );
}

// =============================================================================
// Charger Cable — Gee plugs a charger into the battery ring
// =============================================================================

/** When the plug reaches the ring, relative to the start of the act (ms). */
export const PLUG_IMPACT_MS = 1350;
/** Total length of the act, including the cable fading away (ms). */
export const PLUG_ACT_MS = 2900;

const REACH_S = 0.3;
const TRAVEL_S = PLUG_IMPACT_MS / 1000 - REACH_S;
// Plug stays connected while the ring prompts; the rest of the act is the fade-out.
const HOLD_S = 0.9;
// The cable runs straight across the pill's midline (the clock steps aside for it).
const CABLE_H = 4;

interface ChargerCableProps {
  /** Inset from the pill's left edge to Gee's hand. */
  fromLeft: MotionValue<number>;
  /** Inset from the pill's right edge to the ring's left edge. */
  toRight: MotionValue<number>;
  color: string;
}

/**
 * A charger plug carried from Gee's hand straight across the middle of the pill
 * into the ring. The cable draws in behind the plug, holds while the ring
 * prompts, then fades.
 */
export function ChargerCable({ fromLeft, toRight, color }: ChargerCableProps) {
  const total = PLUG_ACT_MS / 1000;
  const t0 = REACH_S / total;
  const t1 = (REACH_S + TRAVEL_S) / total;
  const tHoldEnd = (REACH_S + TRAVEL_S + HOLD_S) / total;
  const ease = [0.45, 0, 0.2, 1] as const;

  return (
    <motion.div
      aria-hidden
      className="absolute pointer-events-none"
      style={{ left: fromLeft, right: toRight, top: "50%", height: CABLE_H, marginTop: -CABLE_H / 2 }}
      initial={{ opacity: 1 }}
      animate={{ opacity: [1, 1, 0] }}
      transition={{ duration: total, times: [0, tHoldEnd, 1], ease: "easeIn" }}
    >
      {/* Cable: draws from Gee's hand to wherever the plug is */}
      <motion.div
        className="absolute left-0 rounded-full"
        style={{
          top: CABLE_H / 2 - 0.75,
          height: 1.5,
          background: `linear-gradient(90deg, rgba(255,255,255,0.25), rgba(255,255,255,0.6))`,
        }}
        initial={{ width: "0%" }}
        animate={{ width: ["0%", "0%", "100%", "100%"] }}
        transition={{ duration: total, times: [0, t0, t1, 1], ease }}
      />

      {/* Plug head: body + two prongs pointing at the ring */}
      <motion.div
        className="absolute"
        style={{ top: CABLE_H / 2, width: 0, height: 0 }}
        initial={{ left: "0%", opacity: 0 }}
        animate={{ left: ["0%", "0%", "100%", "100%"], opacity: [0, 1, 1, 1] }}
        transition={{ duration: total, times: [0, t0, t1, 1], ease }}
      >
        <svg
          width="11"
          height="8"
          viewBox="0 0 11 8"
          style={{ position: "absolute", left: -10, top: -4, overflow: "visible", filter: `drop-shadow(0 0 2px ${color})` }}
        >
          <rect x="0.5" y="1" width="6" height="6" rx="1.5" fill="#f4f4f5" />
          <rect x="6.5" y="1.8" width="3.8" height="1.2" rx="0.5" fill="#d4d4d8" />
          <rect x="6.5" y="5" width="3.8" height="1.2" rx="0.5" fill="#d4d4d8" />
          <rect x="1.8" y="3.4" width="3.4" height="1.2" rx="0.6" fill={color} />
        </svg>
      </motion.div>
    </motion.div>
  );
}
