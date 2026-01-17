"use client";

import { useEffect, useRef, useState } from "react";
import maplibregl from "maplibre-gl";
import * as turf from "@turf/turf";

import type { AircraftResponse } from "../lib/types";
import { upsertFromSnapshot, interpolatedPosition } from "../lib/state";

/* ================= CONFIG ================= */

const API_BASE = process.env.NEXT_PUBLIC_API_BASE || "";
const MAPTILER_KEY = process.env.NEXT_PUBLIC_MAPTILER_KEY || "";

const CENTER_LAT = Number(process.env.NEXT_PUBLIC_CENTER_LAT ?? 46.91606);
const CENTER_LON = Number(process.env.NEXT_PUBLIC_CENTER_LON ?? -96.82499);

const DEFAULT_ZOOM = 10.1;
const POLL_MS = 2000;
const TRAIL_APPEND_MS = 750;
const TRAIL_MAX_POINTS = 120;
const REMOVE_AFTER_MISSING_SEC = 20;

/* ================= HELPERS ================= */

function mapStyleUrl() {
  if (!MAPTILER_KEY) return "https://demotiles.maplibre.org/style.json";
  return `https://api.maptiler.com/maps/base-v4/style.json?key=${MAPTILER_KEY}`;
}

function circleGeoJSON(centerLon: number, centerLat: number, radiusMiles: number) {
  const center = turf.point([centerLon, centerLat]);
  return turf.circle(center, radiusMiles, { units: "miles", steps: 128 });
}

async function loadPngAsImageBitmap(url: string): Promise<ImageBitmap> {
  const res = await fetch(url, { cache: "no-store" });
  if (!res.ok) throw new Error(`Failed to fetch ${url}: ${res.status}`);
  const blob = await res.blob();
  return await createImageBitmap(blob);
}

/* ================= COMPONENT ================= */

export default function Home() {
  const containerRef = useRef<HTMLDivElement | null>(null);
  const mapRef = useRef<maplibregl.Map | null>(null);
  const stateRef = useRef(new Map());

  const [status, setStatus] = useState<{ label: string; ageSec: number }>({
    label: "Loading",
    ageSec: 0,
  });

  const coreMilesRef = useRef<number>(10);
  const outerMilesRef = useRef<number>(20);

  /* ===== Map Init ===== */

  useEffect(() => {
    if (!containerRef.current || mapRef.current) return;

    const map = new maplibregl.Map({
      container: containerRef.current,
      style: mapStyleUrl(),
      center: [CENTER_LON, CENTER_LAT],
      zoom: DEFAULT_ZOOM,
      attributionControl: true,
    });

    map.addControl(new maplibregl.NavigationControl(), "top-right");

    map.on("load", async () => {
      (window as any).__map = map;

      // --- Rings ---
      map.addSource("outerRadius", {
        type: "geojson",
        data: circleGeoJSON(CENTER_LON, CENTER_LAT, outerMilesRef.current) as any,
      });

      map.addSource("coreRadius", {
        type: "geojson",
        data: circleGeoJSON(CENTER_LON, CENTER_LAT, coreMilesRef.current) as any,
      });

      map.addLayer({
        id: "outer-fill",
        type: "fill",
        source: "outerRadius",
        paint: { "fill-color": "rgba(255,255,255,0.05)" },
      });

      map.addLayer({
        id: "outer-outline",
        type: "line",
        source: "outerRadius",
        paint: {
          "line-color": "rgba(255,255,255,0.35)",
          "line-width": 2,
          "line-dasharray": [2, 2],
        },
      });

      map.addLayer({
        id: "core-fill",
        type: "fill",
        source: "coreRadius",
        paint: { "fill-color": "rgba(0,150,255,0.10)" },
      });

      map.addLayer({
        id: "core-outline",
        type: "line",
        source: "coreRadius",
        paint: {
          "line-color": "rgba(0,150,255,0.85)",
          "line-width": 2,
        },
      });

      // --- Sources ---
      map.addSource("aircraft", {
        type: "geojson",
        data: { type: "FeatureCollection", features: [] },
      });

      map.addSource("trails", {
        type: "geojson",
        data: { type: "FeatureCollection", features: [] },
      });

      map.addLayer({
        id: "trail-lines",
        type: "line",
        source: "trails",
        paint: { "line-width": 2, "line-opacity": 0.65 },
      });

      // --- Load plane icon (PNG) reliably ---
      try {
        const bmp = await loadPngAsImageBitmap("/plane.png");
        if (!map.hasImage("plane-icon")) {
          map.addImage("plane-icon", bmp);
        }

        if (!map.getLayer("aircraft-icons")) {
          map.addLayer({
            id: "aircraft-icons",
            type: "symbol",
            source: "aircraft",
            layout: {
              "icon-image": "plane-icon",
              "icon-allow-overlap": true,
              "icon-ignore-placement": true,
              "icon-rotate": ["coalesce", ["get", "track_deg"], 0],
              "icon-rotation-alignment": "map",
              "icon-size": 0.9,
            },
            paint: {
              "icon-opacity": [
                "case",
                ["==", ["get", "zone"], "core"],
                1.0,
                0.6,
              ],
            },
          });
        }

        console.log("✅ plane-icon loaded and aircraft-icons layer added");
      } catch (e) {
        console.error("❌ Failed to load/add plane icon:", e);
      }
    });

    mapRef.current = map;
    return () => map.remove();
  }, []);

  /* ===== Poll Backend ===== */

  useEffect(() => {
    async function poll() {
      try {
        const res = await fetch(`${API_BASE}/api/aircraft`, { cache: "no-store" });
        const json = (await res.json()) as AircraftResponse;

        const now = Date.now() / 1000;
        const age = Math.max(0, now - json.ts);
        const label = age < 5 ? "Live" : age < 15 ? "Delayed" : "Stale";
        setStatus({ label, ageSec: Math.floor(age) });

        upsertFromSnapshot(stateRef.current, json.ts, json.aircraft);
      } catch {}
    }

    poll();
    const t = setInterval(poll, POLL_MS);
    return () => clearInterval(t);
  }, []);

  /* ===== Animation Loop ===== */

  useEffect(() => {
    let raf = 0;

    function frame() {
      const map = mapRef.current;
      if (!map) return;

      const nowTs = Date.now() / 1000;
      const features: any[] = [];

      for (const [id, sAny] of stateRef.current.entries() as any) {
        const s = sAny as any;

        if (s.missingSince && nowTs - s.missingSince > REMOVE_AFTER_MISSING_SEC) {
          stateRef.current.delete(id);
          continue;
        }

        const pos = interpolatedPosition(s, nowTs);

        features.push({
          type: "Feature",
          geometry: { type: "Point", coordinates: [pos.lon, pos.lat] },
          properties: {
            id,
            zone: s.zone ?? "approach",
            track_deg: s.track_deg ?? 0,
          },
        });
      }

      const src = map.getSource("aircraft") as maplibregl.GeoJSONSource | undefined;
      if (src) src.setData({ type: "FeatureCollection", features });

      raf = requestAnimationFrame(frame);
    }

    raf = requestAnimationFrame(frame);
    return () => cancelAnimationFrame(raf);
  }, []);

  /* ===== Trails Loop ===== */

  useEffect(() => {
    const t = setInterval(() => {
      const map = mapRef.current;
      if (!map) return;

      const nowTs = Date.now() / 1000;

      for (const sAny of stateRef.current.values() as any) {
        const s = sAny as any;
        const pos = interpolatedPosition(s, nowTs);
        s.trail.push({ lat: pos.lat, lon: pos.lon, ts: nowTs });

        if (s.trail.length > TRAIL_MAX_POINTS) {
          s.trail.splice(0, s.trail.length - TRAIL_MAX_POINTS);
        }
      }

      const trailFeatures: any[] = [];
      for (const sAny of stateRef.current.values() as any) {
        const s = sAny as any;
        if (!s.trail || s.trail.length < 2) continue;

        trailFeatures.push({
          type: "Feature",
          geometry: {
            type: "LineString",
            coordinates: s.trail.map((p: any) => [p.lon, p.lat]),
          },
        });
      }

      const src = map.getSource("trails") as maplibregl.GeoJSONSource | undefined;
      if (src) src.setData({ type: "FeatureCollection", features: trailFeatures });
    }, TRAIL_APPEND_MS);

    return () => clearInterval(t);
  }, []);

  return (
    <div style={{ height: "100vh", width: "100vw", position: "relative" }}>
      <div
        style={{
          position: "absolute",
          zIndex: 10,
          top: 12,
          left: 12,
          padding: 10,
          borderRadius: 10,
          background: "rgba(0,0,0,0.65)",
          color: "white",
          fontFamily: "system-ui",
          fontSize: 14,
          minWidth: 260,
        }}
      >
        <div style={{ fontWeight: 700 }}>Fargo Sky Tracker</div>
        <div>Status: {status.label} ({status.ageSec}s)</div>
      </div>

      <div ref={containerRef} style={{ height: "100%", width: "100%" }} />
    </div>
  );
}

