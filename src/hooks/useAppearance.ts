import { useState, useCallback, useEffect, useRef } from "react";
import { tauriInvoke } from "../lib/tauri";
import { SETTINGS_CHANGED_EVENT, type AppSettings, type AppearanceSettingsData } from "./useSettings";

export type PillMode = "island" | "notch";

/** Pill surface texture. See components/Pill/materials.tsx for how each one renders. */
export type PillMaterial = "glass" | "matte" | "grain" | "titanium" | "carbon" | "aurora" | "neon";

export const PILL_MATERIALS: PillMaterial[] = ["glass", "matte", "grain", "titanium", "carbon", "aurora", "neon"];

export interface AppearanceSettings {
  mode: PillMode;
  opacity: number;
  accentColor: string;
  useAlbumAccent: boolean;
  material: PillMaterial;
  mascot: boolean;
}

export const APPEARANCE_DEFAULTS: AppearanceSettings = {
  mode: "island",
  opacity: 94,
  accentColor: "#EB0028",
  useAlbumAccent: true,
  material: "glass",
  mascot: true,
};

function toMaterial(value: unknown): PillMaterial {
  return PILL_MATERIALS.includes(value as PillMaterial) ? (value as PillMaterial) : APPEARANCE_DEFAULTS.material;
}

function toBackend(a: AppearanceSettings): AppearanceSettingsData {
  return {
    mode: a.mode,
    opacity: a.opacity,
    accent_color: a.accentColor,
    use_album_accent: a.useAlbumAccent,
    material: a.material,
    mascot: a.mascot,
  };
}

/** Debounce for persisting appearance changes (slider drags fire many updates). */
const PERSIST_DEBOUNCE_MS = 400;

/** Tell useSettings to re-read from disk so its in-memory copy isn't stale. */
function announceSaved() {
  window.dispatchEvent(new Event(SETTINGS_CHANGED_EVENT));
}

export const ACCENT_PRESETS = [
  { name: "Red", value: "#EB0028" },
  { name: "Blue", value: "#3B82F6" },
  { name: "Green", value: "#22C55E" },
  { name: "Purple", value: "#A855F7" },
  { name: "Orange", value: "#F97316" },
  { name: "Cyan", value: "#06B6D4" },
  { name: "Pink", value: "#EC4899" },
  { name: "White", value: "#FFFFFF" },
];

export function hexToRgba(hex: string, alpha: number): string {
  const r = parseInt(hex.slice(1, 3), 16);
  const g = parseInt(hex.slice(3, 5), 16);
  const b = parseInt(hex.slice(5, 7), 16);
  return `rgba(${r}, ${g}, ${b}, ${alpha})`;
}

// Migrate old localStorage settings to Rust backend on first load
async function migrateLocalStorage(): Promise<Partial<AppearanceSettings> | null> {
  try {
    const stored = localStorage.getItem("pillar-appearance");
    if (stored) {
      const parsed = JSON.parse(stored);
      localStorage.removeItem("pillar-appearance");
      localStorage.removeItem("pillar-pill-mode");
      return parsed;
    }
    const oldMode = localStorage.getItem("pillar-pill-mode");
    if (oldMode === "island" || oldMode === "notch") {
      localStorage.removeItem("pillar-pill-mode");
      return { mode: oldMode };
    }
  } catch { /* ignore */ }
  return null;
}

export function useAppearance() {
  const [saved, setSaved] = useState<AppearanceSettings>(APPEARANCE_DEFAULTS);
  const [isLoaded, setIsLoaded] = useState(false);
  // What is actually on disk (rollback target if a save fails).
  const lastPersistedRef = useRef<AppearanceSettings>(APPEARANCE_DEFAULTS);
  // Set once the user changes something, so a slow initial load can't clobber it.
  const touchedRef = useRef(false);

  // Load from Rust backend on mount
  useEffect(() => {
    let mounted = true;
    (async () => {
      try {
        // First check if there's old localStorage data to migrate
        const migrated = await migrateLocalStorage();

        const loaded = await tauriInvoke<AppSettings>("load_settings");
        if (!mounted) return;

        const fromBackend: AppearanceSettings = loaded
          ? {
              mode: (loaded.appearance.mode as PillMode) || APPEARANCE_DEFAULTS.mode,
              opacity: loaded.appearance.opacity ?? APPEARANCE_DEFAULTS.opacity,
              accentColor: loaded.appearance.accent_color || APPEARANCE_DEFAULTS.accentColor,
              useAlbumAccent: loaded.appearance.use_album_accent ?? true,
              material: toMaterial(loaded.appearance.material),
              mascot: loaded.appearance.mascot ?? APPEARANCE_DEFAULTS.mascot,
            }
          : APPEARANCE_DEFAULTS;

        // If we migrated localStorage data, merge it and save
        lastPersistedRef.current = fromBackend;
        if (touchedRef.current) {
          // The user already changed something while we were loading; keep it.
        } else if (migrated) {
          const merged = { ...fromBackend, ...migrated };
          setSaved(merged);
          // Save migrated data to Rust backend
          const fullSettings = loaded || {
            appearance: toBackend(APPEARANCE_DEFAULTS),
            motion: { animation_speed: 1.0, reduced_motion_override: "system" },
            behavior: { launch_at_startup: false, pause_other_sessions: false },
            timer: { last_custom_label: "", last_custom_minutes: 25 },
            layout: {
              visible_tabs: { timer: true, media: true, notifications: true, settings: true, prism: true, productivity: true },
              idle_indicators: { media: true, battery: true, notifications: true },
            },
          };
          fullSettings.appearance = toBackend(merged);
          await tauriInvoke("save_settings", { settings: fullSettings });
          lastPersistedRef.current = merged;
          announceSaved();
        } else {
          setSaved(fromBackend);
        }
      } catch (e) {
        // Backend hiccup: degrade to defaults instead of a permanent skeleton.
        console.warn("[useAppearance] Failed to load appearance settings", e);
      } finally {
        if (mounted) setIsLoaded(true);
      }
    })();
    return () => { mounted = false; };
  }, []);

  // Appearance changes apply instantly and persist on their own (debounced so the
  // transparency slider doesn't write on every tick). There used to be a draft that
  // only stuck if the user pressed Save at the bottom of the panel — closing the
  // panel or collapsing the pill silently threw the change away.
  const savedRef = useRef(saved);
  savedRef.current = saved;
  const pendingRef = useRef<AppearanceSettings | null>(null);
  const persistTimerRef = useRef<ReturnType<typeof setTimeout> | null>(null);

  const persist = useCallback(async (next: AppearanceSettings) => {
    try {
      const loaded = await tauriInvoke<AppSettings>("load_settings");
      if (loaded) {
        loaded.appearance = toBackend(next);
        await tauriInvoke("save_settings", { settings: loaded });
        lastPersistedRef.current = next;
        announceSaved();
      }
    } catch (e) {
      // Write failed: roll the UI back to what's actually on disk rather than
      // showing a look that will vanish on next launch (unless newer edits are queued).
      console.warn("[useAppearance] Failed to save appearance; reverting", e);
      if (pendingRef.current === null) {
        savedRef.current = lastPersistedRef.current;
        setSaved(lastPersistedRef.current);
      }
    }
  }, []);

  const flush = useCallback(() => {
    if (persistTimerRef.current) {
      clearTimeout(persistTimerRef.current);
      persistTimerRef.current = null;
    }
    const next = pendingRef.current;
    pendingRef.current = null;
    if (next) void persist(next);
  }, [persist]);

  const update = useCallback((changes: Partial<AppearanceSettings>) => {
    touchedRef.current = true;
    const next = { ...savedRef.current, ...changes };
    savedRef.current = next;
    pendingRef.current = next;
    setSaved(next);
    if (persistTimerRef.current) clearTimeout(persistTimerRef.current);
    persistTimerRef.current = setTimeout(flush, PERSIST_DEBOUNCE_MS);
  }, [flush]);

  // Never lose a pending change when the app closes.
  useEffect(() => {
    window.addEventListener("beforeunload", flush);
    return () => {
      window.removeEventListener("beforeunload", flush);
      flush();
    };
  }, [flush]);

  const reset = useCallback(() => {
    update({ ...APPEARANCE_DEFAULTS });
    flush();
  }, [update, flush]);

  return { active: saved, isLoaded, update, reset };
}
