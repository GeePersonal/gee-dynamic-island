import { motion, type MotionValue } from "motion/react";
import { useEffect, useRef, useState } from "react";
import type { PillMaterial } from "../../hooks/useAppearance";
import { hexToRgba } from "../../hooks/useAppearance";

// =============================================================================
// Pill materials (surface textures)
//
// Each material is two parts:
//   1. a SURFACE — background / border / backdrop applied to the pill container
//   2. a LAYER   — texture + lighting drawn inside the pill, clipped to its shape
// The user's opacity setting scales the surface alpha; textures sit on top.
// =============================================================================

export const MATERIAL_LABELS: Record<PillMaterial, string> = {
  glass: "Glass",
  matte: "Matte",
  grain: "Grain",
  titanium: "Titanium",
  carbon: "Carbon",
  aurora: "Aurora",
  neon: "Neon",
};

// Fine film grain. feTurbulence → white noise with alpha, tiled. Data URIs are
// allowed by the CSP (img-src data:).
const NOISE_URI =
  "url(\"data:image/svg+xml;utf8,<svg xmlns='http://www.w3.org/2000/svg' width='140' height='140'>" +
  "<filter id='n'><feTurbulence type='fractalNoise' baseFrequency='0.85' numOctaves='2' stitchTiles='stitch'/>" +
  "<feColorMatrix values='0 0 0 0 1  0 0 0 0 1  0 0 0 0 1  0 0 0 0.6 0'/></filter>" +
  "<rect width='100%' height='100%' filter='url(%23n)'/></svg>\")";

// Twill carbon-fibre weave (half-scale version of the classic CSS pattern).
const CARBON_PATTERN = [
  "linear-gradient(27deg, #151515 2.5px, transparent 2.5px) 0 2.5px",
  "linear-gradient(207deg, #151515 2.5px, transparent 2.5px) 5px 0",
  "linear-gradient(27deg, #262626 2.5px, transparent 2.5px) 0 5px",
  "linear-gradient(207deg, #262626 2.5px, transparent 2.5px) 5px 2.5px",
  "linear-gradient(90deg, #1c1c1c 5px, transparent 5px)",
  "linear-gradient(#1e1e1e 25%, #1a1a1a 25%, #1a1a1a 50%, transparent 50%, transparent 75%, #282828 75%, #282828)",
].join(", ");

// Horizontal brushed-metal streaks.
const BRUSHED_STREAKS =
  "repeating-linear-gradient(180deg, rgba(255,255,255,0.035) 0px, rgba(255,255,255,0.035) 1px, transparent 1px, transparent 2px), " +
  "repeating-linear-gradient(180deg, rgba(0,0,0,0.05) 0px, rgba(0,0,0,0.05) 1px, transparent 1px, transparent 3px)";

export interface MaterialSurface {
  background: string;
  border: string;
  backdropFilter: string;
}

/** Container surface for a material. `opacity` is 0–1. */
export function getMaterialSurface(material: PillMaterial, opacity: number, accent: string): MaterialSurface {
  const o = Math.max(0.3, Math.min(1, opacity));
  switch (material) {
    case "matte":
      return { background: `rgba(9, 9, 11, ${o})`, border: "1px solid rgba(255,255,255,0.045)", backdropFilter: "none" };
    case "grain":
      return {
        background: `linear-gradient(180deg, rgba(38, 38, 44, ${o}) 0%, rgba(20, 20, 24, ${o}) 100%)`,
        border: "1px solid rgba(255,255,255,0.07)",
        backdropFilter: "none",
      };
    case "titanium":
      return {
        background: `linear-gradient(180deg, rgba(78, 78, 86, ${o}) 0%, rgba(46, 46, 52, ${o}) 48%, rgba(30, 30, 35, ${o}) 100%)`,
        border: "1px solid rgba(255,255,255,0.14)",
        backdropFilter: "none",
      };
    case "carbon":
      return { background: `rgba(17, 17, 19, ${o})`, border: "1px solid rgba(255,255,255,0.08)", backdropFilter: "none" };
    case "aurora":
      return { background: `rgba(10, 10, 16, ${o})`, border: "1px solid rgba(255,255,255,0.08)", backdropFilter: "none" };
    case "neon":
      return { background: `rgba(6, 6, 9, ${o})`, border: `1px solid ${hexToRgba(accent, 0.8)}`, backdropFilter: "none" };
    case "glass":
    default:
      return {
        background: `linear-gradient(180deg, rgba(36, 36, 42, ${o * 0.92}) 0%, rgba(18, 18, 22, ${o}) 100%)`,
        border: "1px solid rgba(255,255,255,0.08)",
        backdropFilter: "blur(12px)",
      };
  }
}

/** Static CSS background for small previews (appearance picker swatches). */
export function getMaterialPreview(material: PillMaterial, accent: string): { background: string; border: string; boxShadow?: string } {
  const surface = getMaterialSurface(material, 1, accent);
  switch (material) {
    case "grain":
      return { background: `${NOISE_URI}, ${surface.background}`, border: surface.border };
    case "titanium":
      return {
        background: `linear-gradient(115deg, transparent 30%, rgba(255,255,255,0.12) 45%, transparent 60%), ${BRUSHED_STREAKS}, ${surface.background}`,
        border: surface.border,
      };
    case "carbon":
      return {
        background: `linear-gradient(180deg, rgba(255,255,255,0.08), transparent 55%), ${CARBON_PATTERN}`,
        border: surface.border,
      };
    case "aurora":
      return {
        background:
          `radial-gradient(60% 120% at 20% 30%, ${hexToRgba(accent, 0.55)}, transparent 70%), ` +
          `radial-gradient(50% 120% at 75% 70%, rgba(139, 92, 246, 0.5), transparent 70%), ` +
          `radial-gradient(40% 100% at 55% 10%, rgba(6, 182, 212, 0.4), transparent 70%), ${surface.background}`,
        border: surface.border,
      };
    case "neon":
      return { background: surface.background, border: surface.border, boxShadow: `0 0 8px ${hexToRgba(accent, 0.5)}, inset 0 0 6px ${hexToRgba(accent, 0.25)}` };
    default:
      return { background: surface.background, border: surface.border };
  }
}

interface MaterialLayerProps {
  material: PillMaterial;
  accent: string;
  borderRadius: MotionValue<string>;
  /** Plays a one-shot light sweep across the surface each time this turns true. */
  sweep: boolean;
  reducedMotion: boolean;
}

/**
 * Texture + lighting drawn inside the pill. Rendered as the pill's first child so
 * the content sits above it. Clipped to the pill's shape; the neon outer glow is
 * the one piece that deliberately sits outside the clip.
 */
export function MaterialLayer({ material, accent, borderRadius, sweep, reducedMotion }: MaterialLayerProps) {
  // Bump a key on every rising edge of `sweep` so the sweep animation replays.
  const [sweepKey, setSweepKey] = useState(0);
  const prevSweep = useRef(false);
  useEffect(() => {
    if (sweep && !prevSweep.current) setSweepKey((k) => k + 1);
    prevSweep.current = sweep;
  }, [sweep]);

  const loop = (duration: number) =>
    reducedMotion ? { duration: 0 } : { duration, repeat: Infinity, repeatType: "mirror" as const, ease: "easeInOut" as const };

  return (
    <>
      {material === "neon" && (
        // Outer glow (outside the clip). Kept within the window's shadow margins.
        <motion.div
          className="absolute inset-0 pointer-events-none"
          style={{ borderRadius, boxShadow: `0 0 12px ${hexToRgba(accent, 0.45)}` }}
          animate={reducedMotion ? { opacity: 0.8 } : { opacity: [0.55, 1] }}
          transition={loop(2.4)}
        />
      )}

      <motion.div className="absolute inset-0 overflow-hidden pointer-events-none" style={{ borderRadius }}>
        {material === "glass" && (
          <div className="absolute inset-0" style={{ background: "linear-gradient(180deg, rgba(255,255,255,0.07) 0%, rgba(255,255,255,0) 55%)" }} />
        )}

        {material === "matte" && (
          <div className="absolute inset-0" style={{ background: "linear-gradient(180deg, rgba(255,255,255,0.025) 0%, rgba(255,255,255,0) 40%)" }} />
        )}

        {material === "grain" && (
          <>
            <div className="absolute inset-0" style={{ backgroundImage: NOISE_URI, opacity: 0.13, mixBlendMode: "overlay" }} />
            <div className="absolute inset-0" style={{ background: "linear-gradient(180deg, rgba(255,255,255,0.05) 0%, rgba(255,255,255,0) 50%)" }} />
          </>
        )}

        {material === "titanium" && (
          <>
            <div className="absolute inset-0" style={{ background: BRUSHED_STREAKS }} />
            <div className="absolute inset-0" style={{ background: "linear-gradient(115deg, transparent 25%, rgba(255,255,255,0.09) 42%, transparent 58%)" }} />
            <div className="absolute inset-x-0 top-0 h-px" style={{ background: "linear-gradient(90deg, transparent, rgba(255,255,255,0.35), transparent)" }} />
          </>
        )}

        {material === "carbon" && (
          <>
            <div className="absolute inset-0" style={{ background: CARBON_PATTERN, backgroundColor: "#131313", opacity: 0.9 }} />
            <div className="absolute inset-0" style={{ background: "linear-gradient(180deg, rgba(255,255,255,0.09) 0%, rgba(255,255,255,0.02) 45%, rgba(0,0,0,0.2) 100%)" }} />
          </>
        )}

        {material === "aurora" && (
          <>
            {/* Slow drifting colour fields. Transform-only animation (GPU-composited). */}
            <motion.div
              className="absolute"
              style={{ width: "70%", height: "260%", top: "-80%", left: "-10%", background: `radial-gradient(closest-side, ${hexToRgba(accent, 0.5)}, transparent)` }}
              animate={reducedMotion ? {} : { x: ["0%", "45%"], y: ["0%", "8%"] }}
              transition={loop(9)}
            />
            <motion.div
              className="absolute"
              style={{ width: "60%", height: "240%", top: "-60%", right: "-10%", background: "radial-gradient(closest-side, rgba(139, 92, 246, 0.45), transparent)" }}
              animate={reducedMotion ? {} : { x: ["0%", "-50%"], y: ["4%", "-6%"] }}
              transition={loop(11)}
            />
            <motion.div
              className="absolute"
              style={{ width: "45%", height: "220%", top: "-70%", left: "30%", background: "radial-gradient(closest-side, rgba(6, 182, 212, 0.35), transparent)" }}
              animate={reducedMotion ? {} : { x: ["-30%", "30%"] }}
              transition={loop(13)}
            />
            <div className="absolute inset-0" style={{ background: "linear-gradient(180deg, rgba(255,255,255,0.05) 0%, rgba(0,0,0,0.15) 100%)" }} />
          </>
        )}

        {material === "neon" && (
          <motion.div
            className="absolute inset-0"
            style={{ borderRadius, boxShadow: `inset 0 0 10px ${hexToRgba(accent, 0.35)}` }}
            animate={reducedMotion ? { opacity: 0.8 } : { opacity: [0.5, 1] }}
            transition={loop(2.4)}
          />
        )}

        {/* Hover light sweep */}
        {!reducedMotion && sweepKey > 0 && material !== "neon" && (
          <motion.div
            key={sweepKey}
            className="absolute inset-y-0 left-0"
            style={{
              width: "45%",
              background: "linear-gradient(105deg, transparent 0%, rgba(255,255,255,0.13) 50%, transparent 100%)",
            }}
            // x is a % of the band's own width (45% of the pill): -110% → 260% travels
            // from fully off the left edge to fully off the right edge.
            initial={{ x: "-110%" }}
            animate={{ x: "260%" }}
            transition={{ duration: 0.85, ease: [0.4, 0, 0.2, 1] }}
          />
        )}
      </motion.div>
    </>
  );
}
