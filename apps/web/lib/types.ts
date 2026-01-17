export type Aircraft = {
  id: string;
  callsign?: string;
  lat: number;
  lon: number;
  alt_ft?: number | null;
  gs_kt?: number | null;
  track_deg?: number | null;
  type?: string | null;
  seen_ts: number;

  // added
  distance_miles?: number;
  zone?: "core" | "approach";
};

export type AircraftResponse = {
  ts: number;
  center: { lat: number; lon: number };

  // worker now returns these:
  core_miles: number;
  outer_miles: number;

  stale: boolean;
  source: string;
  aircraft: Aircraft[];
};

