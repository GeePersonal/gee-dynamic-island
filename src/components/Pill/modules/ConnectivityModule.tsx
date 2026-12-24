import { motion } from "motion/react";
import type { ConnectivityEvent } from "../../../hooks/useConnectivityEvents";
import { batteryLevelColor } from "./BatteryModule";

// =============================================================================
// Connect / disconnect moment shown in the centre of the collapsed pill:
// an animated glyph (plug, Wi-Fi, Bluetooth) plus a short label.
// =============================================================================

const WIFI_BLUE = "#38bdf8";
const BT_BLUE = "#60a5fa";
const OFF_GREY = "rgba(255,255,255,0.45)";
const ICON = 18;

interface ConnectivityMomentProps {
  event: ConnectivityEvent;
  batteryPercent: number;
  reducedMotion: boolean;
}

export function ConnectivityMoment({ event, batteryPercent, reducedMotion }: ConnectivityMomentProps) {
  const accent =
    event.kind === "power"
      ? event.connected ? batteryLevelColor(batteryPercent) : OFF_GREY
      : event.connected ? (event.kind === "wifi" ? WIFI_BLUE : BT_BLUE) : OFF_GREY;
  const detail = event.kind === "power" ? `${batteryPercent}%` : event.detail;
  const detailColor = event.kind === "power" ? batteryLevelColor(batteryPercent) : event.connected ? accent : "rgba(255,255,255,0.5)";

  return (
    <motion.div
      key={event.id}
      className="flex items-center gap-2 whitespace-nowrap"
      initial={reducedMotion ? { opacity: 0 } : { opacity: 0, scale: 0.85, filter: "blur(4px)" }}
      animate={{ opacity: 1, scale: 1, filter: "blur(0px)" }}
      exit={reducedMotion ? { opacity: 0 } : { opacity: 0, scale: 0.9, filter: "blur(3px)" }}
      transition={{ type: "spring", stiffness: 420, damping: 30 }}
    >
      <span className="relative flex items-center justify-center flex-shrink-0" style={{ width: ICON, height: ICON }}>
        {event.kind === "power" && <PlugGlyph connected={event.connected} color={accent} reducedMotion={reducedMotion} />}
        {event.kind === "wifi" && <WifiGlyph connected={event.connected} reducedMotion={reducedMotion} />}
        {event.kind === "bluetooth" && <BluetoothGlyph connected={event.connected} reducedMotion={reducedMotion} />}
      </span>
      <span className="flex items-baseline gap-1.5 min-w-0" style={{ lineHeight: 1 }}>
        <span
          className="truncate"
          style={{ maxWidth: 104, fontSize: 13, fontWeight: 600, color: event.connected ? "rgba(255,255,255,0.95)" : "rgba(255,255,255,0.7)" }}
        >
          {event.label}
        </span>
        {detail && (
          <motion.span
            style={{ fontSize: 11.5, fontWeight: 500, color: detailColor }}
            initial={{ opacity: 0, x: -4 }}
            animate={{ opacity: 1, x: 0 }}
            transition={{ delay: reducedMotion ? 0 : 0.25, duration: 0.3 }}
          >
            {detail}
          </motion.span>
        )}
      </span>
    </motion.div>
  );
}

// ----------------------------------------------------------------------------
// Plug: slides into a glowing bolt (plugged in) or pulls away as the bolt dies.
// ----------------------------------------------------------------------------

function PlugGlyph({ connected, color, reducedMotion }: { connected: boolean; color: string; reducedMotion: boolean }) {
  const t = (d: number, delay = 0) => (reducedMotion ? { duration: 0 } : { duration: d, delay, ease: [0.22, 1, 0.36, 1] as const });
  return (
    <svg width={ICON} height={ICON} viewBox="0 0 18 18" fill="none" overflow="visible">
      {/* Plug body + prongs, pointing right */}
      <motion.g
        initial={{ x: connected ? -6 : 0, opacity: connected ? 0.4 : 1 }}
        animate={{ x: connected ? 0 : -6, opacity: connected ? 1 : 0.5 }}
        transition={t(0.45, connected ? 0 : 0.35)}
      >
        <path d="M0 9 H2.5" stroke="rgba(255,255,255,0.55)" strokeWidth="1.3" strokeLinecap="round" />
        <rect x="2.5" y="5.5" width="5.5" height="7" rx="1.6" fill="#f4f4f5" />
        <rect x="8" y="6.6" width="3" height="1.3" rx="0.6" fill="#d4d4d8" />
        <rect x="8" y="10.1" width="3" height="1.3" rx="0.6" fill="#d4d4d8" />
      </motion.g>
      {/* Bolt the plug feeds */}
      <motion.path
        d="M15.2 3.5 L12.4 9.4 H14.6 L13.6 14.5 L16.8 8.3 H14.6 Z"
        fill={color}
        style={{ transformOrigin: "14.6px 9px", filter: connected ? `drop-shadow(0 0 3px ${color})` : "none" }}
        initial={connected ? { scale: 0, opacity: 0 } : { scale: 1, opacity: 1 }}
        animate={
          connected
            ? { scale: reducedMotion ? 1 : [0, 1.35, 1], opacity: 1 }
            : { scale: reducedMotion ? 1 : [1, 1.1, 0.6], opacity: reducedMotion ? 0.3 : [1, 0.2, 0.7, 0.15, 0.3] }
        }
        transition={reducedMotion ? { duration: 0 } : connected ? { duration: 0.5, delay: 0.35 } : { duration: 0.7 }}
      />
      {/* Unplug spark */}
      {!connected && !reducedMotion && (
        <motion.circle
          cx="12"
          cy="9"
          r="1.2"
          fill="#fde68a"
          initial={{ opacity: 0, scale: 0.5 }}
          animate={{ opacity: [0, 1, 0], scale: [0.5, 1.6, 0.4] }}
          transition={{ duration: 0.35, delay: 0.38 }}
        />
      )}
    </svg>
  );
}

// ----------------------------------------------------------------------------
// Wi-Fi: arcs light up from the dot outward (connected) or die from the outside
// in and get struck through (disconnected).
// ----------------------------------------------------------------------------

const WIFI_ARCS = [
  "M6.6 11.6 a3.4 3.4 0 0 1 4.8 0",
  "M4.2 9.1 a6.8 6.8 0 0 1 9.6 0",
  "M1.8 6.6 a10.2 10.2 0 0 1 14.4 0",
];

function WifiGlyph({ connected, reducedMotion }: { connected: boolean; reducedMotion: boolean }) {
  const lit = WIFI_BLUE;
  return (
    <svg width={ICON} height={ICON} viewBox="0 0 18 18" fill="none" overflow="visible">
      <motion.circle
        cx="9"
        cy="14.2"
        r="1.3"
        initial={{ fill: connected ? OFF_GREY : lit, scale: connected ? 0 : 1 }}
        animate={{ fill: connected ? lit : OFF_GREY, scale: 1 }}
        style={{ transformOrigin: "9px 14.2px" }}
        transition={reducedMotion ? { duration: 0 } : { duration: 0.3 }}
      />
      {WIFI_ARCS.map((d, i) => {
        // Connected lights inner → outer; disconnected fades outer → inner.
        const order = connected ? i : WIFI_ARCS.length - 1 - i;
        return (
          <motion.path
            key={i}
            d={d}
            strokeWidth="1.7"
            strokeLinecap="round"
            initial={{ stroke: connected ? "rgba(255,255,255,0.15)" : lit, opacity: 1 }}
            animate={{ stroke: connected ? lit : "rgba(255,255,255,0.18)", opacity: 1 }}
            transition={reducedMotion ? { duration: 0 } : { duration: 0.28, delay: 0.12 + order * 0.13 }}
            style={{ filter: connected && !reducedMotion ? `drop-shadow(0 0 2px ${lit})` : "none" }}
          />
        );
      })}
      {/* Connected: one ripple rolls outward past the outer arc */}
      {connected && !reducedMotion && (
        <motion.path
          d="M0.2 4.9 a12.6 12.6 0 0 1 17.6 0"
          stroke={lit}
          strokeWidth="1.2"
          strokeLinecap="round"
          initial={{ opacity: 0, y: 3 }}
          animate={{ opacity: [0, 0.8, 0], y: [3, 0, -2] }}
          transition={{ duration: 0.6, delay: 0.55 }}
        />
      )}
      {!connected && <Strike delay={0.55} reducedMotion={reducedMotion} />}
    </svg>
  );
}

// ----------------------------------------------------------------------------
// Bluetooth: the rune draws itself and pulses outward (connected), or greys out
// and gets struck through (disconnected).
// ----------------------------------------------------------------------------

const BT_RUNE = "M5 5.6 L13 12.2 L9 15.6 V2.4 L13 5.8 L5 12.4";

function BluetoothGlyph({ connected, reducedMotion }: { connected: boolean; reducedMotion: boolean }) {
  return (
    <svg width={ICON} height={ICON} viewBox="0 0 18 18" fill="none" overflow="visible">
      {connected && !reducedMotion &&
        [0, 1].map((i) => (
          <motion.circle
            key={i}
            cx="9"
            cy="9"
            r="6"
            stroke={BT_BLUE}
            strokeWidth="1"
            style={{ transformOrigin: "9px 9px" }}
            initial={{ opacity: 0, scale: 0.6 }}
            animate={{ opacity: [0, 0.7, 0], scale: [0.6, 1.5] }}
            transition={{ duration: 0.9, delay: 0.55 + i * 0.3, ease: "easeOut" }}
          />
        ))}
      <motion.path
        d={BT_RUNE}
        strokeWidth="1.7"
        strokeLinecap="round"
        strokeLinejoin="round"
        initial={connected ? { pathLength: reducedMotion ? 1 : 0, stroke: BT_BLUE } : { pathLength: 1, stroke: BT_BLUE }}
        animate={connected ? { pathLength: 1, stroke: BT_BLUE } : { pathLength: 1, stroke: OFF_GREY }}
        transition={reducedMotion ? { duration: 0 } : connected ? { duration: 0.55, ease: "easeInOut" } : { duration: 0.4, delay: 0.15 }}
        style={{ filter: connected && !reducedMotion ? `drop-shadow(0 0 2px ${BT_BLUE})` : "none" }}
      />
      {!connected && <Strike delay={0.5} reducedMotion={reducedMotion} />}
    </svg>
  );
}

function Strike({ delay, reducedMotion }: { delay: number; reducedMotion: boolean }) {
  return (
    <motion.path
      d="M2.5 2.5 L15.5 15.5"
      stroke="rgba(255,255,255,0.85)"
      strokeWidth="1.6"
      strokeLinecap="round"
      style={{ filter: "drop-shadow(0 0 1.5px rgba(0,0,0,0.9))" }}
      initial={{ pathLength: reducedMotion ? 1 : 0 }}
      animate={{ pathLength: 1 }}
      transition={reducedMotion ? { duration: 0 } : { duration: 0.3, delay, ease: "easeOut" }}
    />
  );
}
