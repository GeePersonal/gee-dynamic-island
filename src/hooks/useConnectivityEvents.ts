import { useCallback, useEffect, useRef, useState } from "react";
import { platformApi } from "../lib/platform";

// =============================================================================
// Connect / disconnect moments for the pill: charger cable, Wi-Fi, Bluetooth.
//
// Polls the backend every POLL_MS and diffs against the last *settled* state.
// The charger is reported immediately; Wi-Fi and Bluetooth must hold a new state
// for two polls in a row before it counts, so roaming between access points or a
// BLE device briefly dropping out doesn't spam the pill.
// =============================================================================

export type ConnectivityKind = "power" | "wifi" | "bluetooth";

export interface ConnectivityEvent {
  id: number;
  kind: ConnectivityKind;
  connected: boolean;
  /** Main text: network / device name, or "Plugged in" / "On battery". */
  label: string;
  /** Secondary text, e.g. "Connected". Power events leave this to the UI (battery %). */
  detail?: string;
}

interface Snapshot {
  ac: boolean | null;
  wifi: boolean;
  ssid: string | null;
  btOn: boolean | null;
  btDevices: string[];
}

const POLL_MS = 2000;
/** How long each event stays on screen. */
export const CONNECTIVITY_EVENT_MS = 2600;
const MAX_QUEUE = 4;

const radioKey = (s: Snapshot) => JSON.stringify([s.wifi, s.ssid, s.btOn, s.btDevices]);

let nextId = 1;

function diffRadios(prev: Snapshot, next: Snapshot): ConnectivityEvent[] {
  const events: ConnectivityEvent[] = [];

  if (prev.wifi !== next.wifi) {
    events.push(
      next.wifi
        ? { id: nextId++, kind: "wifi", connected: true, label: next.ssid ?? "Wi-Fi", detail: "Connected" }
        : { id: nextId++, kind: "wifi", connected: false, label: prev.ssid ?? "Wi-Fi", detail: "Disconnected" }
    );
  } else if (next.wifi && prev.ssid !== next.ssid && next.ssid) {
    // Switched networks without a gap.
    events.push({ id: nextId++, kind: "wifi", connected: true, label: next.ssid, detail: "Connected" });
  }

  if (prev.btOn !== next.btOn && prev.btOn !== null && next.btOn !== null) {
    // Radio toggled: one event for the radio; its devices follow implicitly.
    events.push({ id: nextId++, kind: "bluetooth", connected: next.btOn, label: "Bluetooth", detail: next.btOn ? "On" : "Off" });
  } else if (next.btOn) {
    for (const name of next.btDevices) {
      if (!prev.btDevices.includes(name)) {
        events.push({ id: nextId++, kind: "bluetooth", connected: true, label: name, detail: "Connected" });
      }
    }
    for (const name of prev.btDevices) {
      if (!next.btDevices.includes(name)) {
        events.push({ id: nextId++, kind: "bluetooth", connected: false, label: name, detail: "Disconnected" });
      }
    }
  }
  return events;
}

interface Options {
  /** While true, changes are tracked but no events are shown (e.g. pill expanded). */
  suppress?: boolean;
}

export function useConnectivityEvents({ suppress = false }: Options = {}) {
  const [queue, setQueue] = useState<ConnectivityEvent[]>([]);
  const settled = useRef<Snapshot | null>(null);
  const pending = useRef<string | null>(null);
  const suppressRef = useRef(suppress);
  suppressRef.current = suppress;

  const push = useCallback((events: ConnectivityEvent[]) => {
    if (events.length === 0 || suppressRef.current) return;
    setQueue((q) => [...q, ...events].slice(-MAX_QUEUE));
  }, []);

  useEffect(() => {
    let cancelled = false;
    let inFlight = false;

    const poll = async () => {
      if (inFlight || document.hidden) return;
      inFlight = true;
      try {
        const raw = await platformApi.getConnectivityStatus();
        if (!raw || cancelled) return;
        const next: Snapshot = {
          ac: raw.ac_online,
          wifi: raw.wifi_connected,
          ssid: raw.wifi_ssid,
          btOn: raw.bluetooth_on,
          btDevices: raw.bluetooth_devices,
        };
        const prev = settled.current;
        if (!prev) {
          settled.current = next; // baseline: no events for the state we start in
          return;
        }

        const events: ConnectivityEvent[] = [];
        // Charger: immediate.
        if (prev.ac !== null && next.ac !== null && prev.ac !== next.ac) {
          events.push({ id: nextId++, kind: "power", connected: next.ac, label: next.ac ? "Plugged in" : "On battery" });
        }
        let settledNext: Snapshot = { ...prev, ac: next.ac };

        // Wi-Fi / Bluetooth: must be seen twice in a row.
        const key = radioKey(next);
        if (key !== radioKey(prev)) {
          if (pending.current === key) {
            events.push(...diffRadios(prev, next));
            settledNext = next;
            pending.current = null;
          } else {
            pending.current = key;
          }
        } else {
          pending.current = null;
        }

        settled.current = settledNext;
        push(events);
      } catch {
        // Best-effort; try again next tick.
      } finally {
        inFlight = false;
      }
    };

    poll();
    const id = setInterval(poll, POLL_MS);
    return () => {
      cancelled = true;
      clearInterval(id);
    };
  }, [push]);

  // Drop anything queued once suppressed (don't replay stale moments on collapse).
  useEffect(() => {
    if (suppress) setQueue([]);
  }, [suppress]);

  // Advance the queue.
  const current = queue[0] ?? null;
  useEffect(() => {
    if (!current) return;
    const t = setTimeout(() => setQueue((q) => q.slice(1)), CONNECTIVITY_EVENT_MS);
    return () => clearTimeout(t);
  }, [current]);

  return { event: current };
}
