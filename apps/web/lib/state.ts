import { clamp, lerp } from "./math";
import type { Aircraft } from "./types";

export type TrackPoint = {
  lat: number;
  lon: number;
  ts: number;
};

export type AircraftState = {
  id: string;
  callsign?: string;

  // last two known positions for interpolation
  prev: { lat: number; lon: number; ts: number };
  next: { lat: number; lon: number; ts: number };

  // telemetry
  alt_ft?: number | null;
  gs_kt?: number | null;
  track_deg?: number | null;
  type?: string | null;

  // metadata
  seen_ts: number;
  distance_miles?: number;
  zone?: "core" | "approach";

  // motion trail
  trail: TrackPoint[];

  // cleanup
  missingSince?: number;
};

/**
 * Merge a fresh backend snapshot into the local aircraft state map.
 * Maintains prev/next positions for interpolation and preserves trails.
 */
export function upsertFromSnapshot(
  map: Map<string, AircraftState>,
  snapshotTs: number,
  aircraft: Aircraft[]
) {
  const seenNow = new Set<string>();

  for (const a of aircraft) {
    seenNow.add(a.id);
    const existing = map.get(a.id);

    if (!existing) {
      // New aircraft
      map.set(a.id, {
        id: a.id,
        callsign: a.callsign,

        prev: { lat: a.lat, lon: a.lon, ts: snapshotTs },
        next: { lat: a.lat, lon: a.lon, ts: snapshotTs },

        alt_ft: a.alt_ft ?? null,
        gs_kt: a.gs_kt ?? null,
        track_deg: a.track_deg ?? null,
        type: a.type ?? null,

        seen_ts: a.seen_ts,
        distance_miles: a.distance_miles,
        zone: a.zone,

        trail: [{ lat: a.lat, lon: a.lon, ts: snapshotTs }],
      });
    } else {
      // Update existing aircraft
      existing.callsign = a.callsign ?? existing.callsign;

      // shift interpolation window
      existing.prev = existing.next;
      existing.next = { lat: a.lat, lon: a.lon, ts: snapshotTs };

      existing.alt_ft = a.alt_ft ?? existing.alt_ft;
      existing.gs_kt = a.gs_kt ?? existing.gs_kt;
      existing.track_deg = a.track_deg ?? existing.track_deg;
      existing.type = a.type ?? existing.type;

      existing.seen_ts = a.seen_ts;
      existing.distance_miles = a.distance_miles;
      existing.zone = a.zone;

      // aircraft is present again
      existing.missingSince = undefined;
    }
  }

  // Mark aircraft missing in this snapshot
  for (const [id, s] of map.entries()) {
    if (!seenNow.has(id)) {
      if (!s.missingSince) {
        s.missingSince = snapshotTs;
      }
    }
  }
}

/**
 * Returns interpolated position between prev and next points.
 * Used every animation frame for smooth motion.
 */
export function interpolatedPosition(s: AircraftState, nowTs: number) {
  const dt = s.next.ts - s.prev.ts;

  if (dt <= 0) {
    return { lat: s.next.lat, lon: s.next.lon };
  }

  const t = clamp((nowTs - s.prev.ts) / dt, 0, 1);

  return {
    lat: lerp(s.prev.lat, s.next.lat, t),
    lon: lerp(s.prev.lon, s.next.lon, t),
  };
}

