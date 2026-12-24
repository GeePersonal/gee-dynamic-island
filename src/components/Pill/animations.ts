// Reduced motion detection helper
const getPrefersReducedMotion = () => {
  if (typeof window === "undefined") return false;
  return window.matchMedia("(prefers-reduced-motion: reduce)").matches;
};

// Helper to get reduced motion transition
const getReducedMotionTransition = (baseTransition: any) => {
  if (getPrefersReducedMotion()) {
    return {
      duration: 0.1,
      ease: "easeOut",
    };
  }
  return baseTransition;
};

// Check reduced motion preference (can be called reactively in components)
export const prefersReducedMotion = getPrefersReducedMotion();

// Spring configurations for different animation types
export const springConfig = {
  // Default spring - balanced feel
  default: {
    type: "spring" as const,
    stiffness: 220,
    damping: 25,
    mass: 1,
  },

  // Snappy spring - quick response
  snappy: {
    type: "spring" as const,
    stiffness: 300,
    damping: 28,
    mass: 0.8,
  },

  // Gentle spring - smooth expansion
  gentle: {
    type: "spring" as const,
    stiffness: 180,
    damping: 22,
    mass: 1.2,
  },

  // Bouncy spring - playful overshoot
  bouncy: {
    type: "spring" as const,
    stiffness: 260,
    damping: 18,
    mass: 1,
  },
};

// Standardized motion tokens for consistent animations
export const PILL_SPRING_PRIMARY = getReducedMotionTransition(springConfig.snappy);
export const PILL_SPRING_SUBTLE = getReducedMotionTransition(springConfig.gentle);
export const PILL_SPRING_BOUNCY = getReducedMotionTransition(springConfig.bouncy);

// Duration tokens
export const PILL_DURATION_FAST = prefersReducedMotion ? 0.05 : 0.15;
export const PILL_DURATION_MEDIUM = prefersReducedMotion ? 0.1 : 0.25;
export const PILL_DURATION_SLOW = prefersReducedMotion ? 0.15 : 0.4;

// Micro-interaction configs
export const microInteractions = {
  button: {
    whileHover: prefersReducedMotion ? {} : { scale: 1.05 },
    whileTap: { scale: 0.95 },
    transition: PILL_SPRING_PRIMARY,
  },
  icon: {
    whileHover: prefersReducedMotion ? {} : { scale: 1.1 },
    whileTap: { scale: 0.9 },
    transition: PILL_SPRING_PRIMARY,
  },
  card: {
    whileHover: prefersReducedMotion ? {} : { scale: 1.02 },
    whileTap: { scale: 0.98 },
    transition: PILL_SPRING_SUBTLE,
  },
};

// =============================================================================
// Animation Performance Optimizations
// =============================================================================

// GPU layer promotion hints - use these properties to promote elements to GPU layers
// This reduces repaints and improves animation performance
export const gpuLayerHints = {
  // For elements that animate transform (scale, translate, rotate)
  transform: {
    willChange: "transform",
    backfaceVisibility: "hidden" as const,
    WebkitBackfaceVisibility: "hidden" as const,
  },
  // For elements that animate opacity
  opacity: {
    willChange: "opacity",
  },
  // For elements that animate both transform and opacity
  transformAndOpacity: {
    willChange: "transform, opacity",
    backfaceVisibility: "hidden" as const,
    WebkitBackfaceVisibility: "hidden" as const,
  },
  // For elements that animate layout (width, height) - use sparingly
  layout: {
    willChange: "width, height",
  },
  // Reset will-change after animation completes
  reset: {
    willChange: "auto",
  },
};

// Animation frame budgeting - limits concurrent animations to prevent jank
let activeAnimations = 0;
const MAX_CONCURRENT_ANIMATIONS = 8;

export const animationFrameBudget = {
  canStartAnimation: () => activeAnimations < MAX_CONCURRENT_ANIMATIONS,
  startAnimation: () => {
    activeAnimations++;
  },
  endAnimation: () => {
    activeAnimations = Math.max(0, activeAnimations - 1);
  },
  getActiveCount: () => activeAnimations,
};

// Performance-aware animation variants that include GPU hints
export const optimizedAnimations = {
  // Optimized pill container animations
  pill: {
    initial: { ...gpuLayerHints.transformAndOpacity, opacity: 0, scale: 0 },
    animate: { opacity: 1, scale: 1 },
    exit: { opacity: 0, scale: 0.95 },
    transition: springConfig.snappy,
  },
  // Optimized hover animations
  hover: {
    whileHover: prefersReducedMotion ? {} : { scale: 1.02 },
    whileTap: { scale: 0.98 },
    style: gpuLayerHints.transform,
    transition: springConfig.gentle,
  },
  // Optimized slide animations
  slideIn: {
    initial: { ...gpuLayerHints.transformAndOpacity, opacity: 0, x: -20 },
    animate: { opacity: 1, x: 0 },
    exit: { opacity: 0, x: 20 },
    transition: springConfig.snappy,
  },
  // Optimized fade animations
  fadeIn: {
    initial: { ...gpuLayerHints.opacity, opacity: 0 },
    animate: { opacity: 1 },
    exit: { opacity: 0 },
    transition: { duration: PILL_DURATION_FAST },
  },
  // Optimized scale animations
  scaleIn: {
    initial: { ...gpuLayerHints.transformAndOpacity, opacity: 0, scale: 0.8 },
    animate: { opacity: 1, scale: 1 },
    exit: { opacity: 0, scale: 0.8 },
    transition: springConfig.snappy,
  },
};

// CSS class names for GPU layer promotion (can be used in className prop)
export const gpuLayerClasses = {
  promote: "gpu-layer-promote",
  promoteTransform: "gpu-layer-promote-transform",
  promoteOpacity: "gpu-layer-promote-opacity",
};

// Add these CSS classes to index.css for GPU layer promotion:
/*
.gpu-layer-promote {
  will-change: transform, opacity;
  backface-visibility: hidden;
  -webkit-backface-visibility: hidden;
}

.gpu-layer-promote-transform {
  will-change: transform;
  backface-visibility: hidden;
  -webkit-backface-visibility: hidden;
}

.gpu-layer-promote-opacity {
  will-change: opacity;
}
*/

// Pill dimension configurations
// Note: These are logical dimensions (DPI-aware via Tauri's LogicalSize)
// Tauri automatically handles scale factor conversion, so these values work correctly
// across different DPI displays without manual scaling
export const pillDimensions = {
  boot: {
    width: 8,
    height: 8,
    borderRadius: 4,
  },
  idle: {
    width: 120,
    height: 36,
    borderRadius: 18,
  },
  hover: {
    width: 160,
    height: 40,
    borderRadius: 20,
  },
  expanded: {
    width: 380,
    height: 340,
    borderRadius: 28,
  },
} as const;

// Gap between the top edge of the screen and the pill so it floats rather than
// hugging the bezel. Island mode only — notch mode stays flush with the top.
export const PILL_TOP_GAP = 4;

// Transparent room the window keeps around the collapsed pill. The window is
// sized for the HOVER dimensions plus these margins so neither the hover growth
// nor the drop shadow is ever clipped — a clipped shadow shows up as a visible
// box around the pill. Keep these >= the shadow extents in Pill.tsx.
export const PILL_WINDOW_MARGIN_X = 30;
export const PILL_WINDOW_MARGIN_BOTTOM = 24;

// Dimension tokens for consistent reference
export const PILL_WIDTH_IDLE = pillDimensions.idle.width;
export const PILL_WIDTH_EXPANDED = pillDimensions.expanded.width;
export const PILL_HEIGHT_IDLE = pillDimensions.idle.height;
export const PILL_HEIGHT_EXPANDED = pillDimensions.expanded.height;

// Notification animation configurations
export const notificationAnimations = {
  // Toast appearing below pill
  toast: {
    initial: prefersReducedMotion
      ? { opacity: 0 }
      : { y: 30, opacity: 0, scale: 0.85 },
    animate: { y: 0, opacity: 1, scale: 1 },
    exit: prefersReducedMotion
      ? { opacity: 0 }
      : { y: -40, opacity: 0, scale: 0.4 },
  },
  // Badge appearing in pill
  badge: {
    initial: prefersReducedMotion 
      ? { opacity: 0 } 
      : { scale: 0, opacity: 0 },
    animate: { scale: 1, opacity: 1 },
    exit: prefersReducedMotion 
      ? { opacity: 0 } 
      : { scale: 0, opacity: 0 },
  },
  // Pulse effect for new notifications (disabled for reduced motion)
  pulse: prefersReducedMotion 
    ? {} 
    : {
        scale: [1, 1.15, 1],
        transition: { duration: PILL_DURATION_MEDIUM },
      },
  // Spring config for notification animations
  spring: getReducedMotionTransition({
    type: "spring" as const,
    stiffness: 400,
    damping: 30,
    mass: 0.8,
  }),
  // Gentler spring for absorption animation
  absorptionSpring: getReducedMotionTransition({
    type: "spring" as const,
    stiffness: 300,
    damping: 25,
    mass: 1,
  }),
};

// Boot animation sequence duration in ms
export const bootAnimationDuration = {
  dotAppear: 200,
  dotToMorphDelay: 100,
  morphToPill: 600,
  total: 900,
};

// Single source of truth: target dimensions + blur/shadow for current interaction state.
// Use this in one place so hover/expanded/unhover logic stays simple and animations stay smooth.
export type PillVisualState = "idle" | "hover" | "expanded";

export function getPillTargetStyle(
  state: PillVisualState,
  options: {
    hasMedia?: boolean;
    /** Gee the robot occupies the left flank (and replaces the media bars). */
    hasMascot?: boolean;
    /** Battery ring on the right flank. */
    hasBattery?: boolean;
    /** A connect/disconnect moment (charger, Wi-Fi, Bluetooth) is showing in the centre. */
    hasActivity?: boolean;
  } = {}
): { width: number; height: number; borderRadius: number; blur: number; shadow: number } {
  if (state === "expanded") {
    const d = pillDimensions.expanded;
    return { ...d, blur: 20, shadow: 0.35 };
  }

  const isHover = state === "hover";
  const base = isHover ? pillDimensions.hover : pillDimensions.idle;

  // The clock is pinned to the pill's centre, so the pill grows SYMMETRICALLY:
  // each side gets room for the widest flank indicator (robot or media bars on the
  // left, battery ring on the right). Growing only one side pushed the clock off-centre.
  const sideExtra = Math.max(
    options.hasMascot ? 28 : 0,
    options.hasMedia ? 22 : 0,
    options.hasBattery ? 22 : 0,
  );

  // Connect/disconnect moments need more room in the centre than the clock does.
  const centreExtra = options.hasActivity ? 84 : 0;

  return {
    width: base.width + sideExtra * 2 + centreExtra,
    height: base.height,
    borderRadius: base.borderRadius,
    blur: isHover ? 14 : 10,
    shadow: isHover ? 0.25 : 0.2,
  };
}

// Idle pill slot animations (media, timer) — enter/exit when active or turned off
export const idleSlotAnimations = {
  left: {
    initial: prefersReducedMotion ? { opacity: 0 } : { opacity: 0, x: -10 },
    animate: { opacity: 1, x: 0 },
    exit: prefersReducedMotion ? { opacity: 0 } : { opacity: 0, x: -10 },
  },
  center: {
    initial: prefersReducedMotion ? { opacity: 0 } : { opacity: 0, scale: 0.92 },
    animate: { opacity: 1, scale: 1 },
    exit: prefersReducedMotion ? { opacity: 0 } : { opacity: 0, scale: 0.92 },
  },
  right: {
    initial: prefersReducedMotion ? { opacity: 0 } : { opacity: 0, x: 10 },
    animate: { opacity: 1, x: 0 },
    exit: prefersReducedMotion ? { opacity: 0 } : { opacity: 0, x: 10 },
  },
  transition: getReducedMotionTransition({
    type: "spring" as const,
    stiffness: 520,
    damping: 36,
    duration: PILL_DURATION_FAST,
  }),
};
