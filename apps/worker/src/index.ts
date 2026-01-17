type UpstreamAircraft = {
  hex?: string;
  flight?: string;
  lat?: number;
  lon?: number;
  alt_baro?: number;
  gs?: number;
  track?: number;
  type?: string;
};

type UpstreamResponse = {
  ac?: UpstreamAircraft[];
};

const CENTER_LAT = 46.91606;
const CENTER_LON = -96.82499;

const CORE_MILES = 10;        // inside this = core zone
const APPROACH_BAND_MILES = 100; // extra miles outside core
const OUTER_MILES = CORE_MILES + APPROACH_BAND_MILES; // 20 miles total

const MILES_TO_NM = 0.868976;
const OUTER_NM = OUTER_MILES * MILES_TO_NM;

let cachedResponse: any = null;
let cachedAt = 0;
const CACHE_TTL_MS = 2000;

function nowSec() {
  return Math.floor(Date.now() / 1000);
}

function haversineMiles(lat1: number, lon1: number, lat2: number, lon2: number) {
  const R = 3958.7613; // Earth radius in miles
  const toRad = (d: number) => (d * Math.PI) / 180;

  const dLat = toRad(lat2 - lat1);
  const dLon = toRad(lon2 - lon1);

  const a =
    Math.sin(dLat / 2) * Math.sin(dLat / 2) +
    Math.cos(toRad(lat1)) * Math.cos(toRad(lat2)) *
    Math.sin(dLon / 2) * Math.sin(dLon / 2);

  const c = 2 * Math.atan2(Math.sqrt(a), Math.sqrt(1 - a));
  return R * c;
}

async function fetchUpstreamAircraft() {
  // airplanes.live point endpoint uses radius in nautical miles
  const url = `https://api.airplanes.live/v2/point/${CENTER_LAT}/${CENTER_LON}/${OUTER_NM.toFixed(2)}`;

  const res = await fetch(url, {
    headers: { "User-Agent": "FargoSkyTracker/1.0" },
  });

  if (!res.ok) throw new Error(`Upstream error: ${res.status}`);
  const json = (await res.json()) as UpstreamResponse;
  return json.ac ?? [];
}

export default {
  async fetch(request: Request): Promise<Response> {
    const url = new URL(request.url);

    if (url.pathname !== "/api/aircraft") {
      return new Response("Not found", { status: 404 });
    }

    const now = Date.now();

    // Serve cache if fresh
    if (cachedResponse && now - cachedAt < CACHE_TTL_MS) {
      return Response.json(cachedResponse, {
        headers: {
          "Access-Control-Allow-Origin": "*",
          "Cache-Control": "public, max-age=1",
        },
      });
    }

    try {
      const upstream = await fetchUpstreamAircraft();
      const ts = nowSec();

      const aircraft = upstream
        .filter(a => typeof a.lat === "number" && typeof a.lon === "number" && !!a.hex)
        .map(a => {
          const dist = haversineMiles(CENTER_LAT, CENTER_LON, a.lat!, a.lon!);

          // Keep only <= 20 (should already be true from upstream radius, but be safe)
          if (dist > OUTER_MILES) return null;

          const zone = dist <= CORE_MILES ? "core" : "approach";

          return {
            id: a.hex!,
            callsign: a.flight?.trim() || a.hex!,
            lat: a.lat!,
            lon: a.lon!,
            alt_ft: a.alt_baro ?? null,
            gs_kt: a.gs ?? null,
            track_deg: a.track ?? null,
            type: a.type ?? null,
            seen_ts: ts,
            distance_miles: Number(dist.toFixed(2)),
            zone, // "core" or "approach"
          };
        })
        .filter(Boolean);

      const payload = {
        ts,
        center: { lat: CENTER_LAT, lon: CENTER_LON },
        core_miles: CORE_MILES,
        outer_miles: OUTER_MILES,
        stale: false,
        source: "airplanes.live",
        aircraft,
      };

      cachedResponse = payload;
      cachedAt = now;

      return Response.json(payload, {
        headers: {
          "Access-Control-Allow-Origin": "*",
          "Cache-Control": "public, max-age=1",
        },
      });
    } catch (err) {
      // If upstream fails, serve last cached response as stale if available
      if (cachedResponse) {
        return Response.json({ ...cachedResponse, stale: true }, {
          headers: {
            "Access-Control-Allow-Origin": "*",
            "Cache-Control": "no-cache",
          },
        });
      }

      return Response.json(
        { error: "Upstream unavailable", ts: nowSec(), aircraft: [] },
        { status: 500, headers: { "Access-Control-Allow-Origin": "*" } }
      );
    }
  },
};

