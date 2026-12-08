import { placeFromText } from "./places";

export type Coord = { lat: number; lng: number };

const geocodeCache = new Map<string, Coord | null>();
const searchCache = new Map<string, PlaceHit[]>();
const routeCache = new Map<string, RouteEstimate | null>();

/** @deprecated 5km 圆已退出主匹配；保留常量仅兼容旧测试/数据 */
export const MATCH_RADIUS_KM = 5;

export type MatchBasis = "DEST" | "PICKUP" | "ROUTE";

export type PlaceHit = {
  label: string;
  lat: number;
  lng: number;
  province?: string;
  ward?: string;
  address?: string;
};

export type RouteEstimate = {
  distanceKm: number;
  durationMin: number;
  source: "osrm" | "straight";
  /** [lat, lng][] 道路导航折线；直线降级时为起终点两点 */
  coordinates?: Array<[number, number]>;
};

const polylineCache = new Map<string, Array<[number, number]> | null>();

export type NavRouteResult = {
  distanceKm: number;
  durationMin: number;
  source: "osrm" | "straight" | "cache";
  /** [lat, lng][] 简化折线 */
  coordinates: Array<[number, number]>;
  cached: boolean;
};

type NavCacheEntry = { at: number; data: NavRouteResult };
const navRouteCache = new Map<string, NavCacheEntry>();
const NAV_CACHE_TTL_MS = 10 * 60 * 1000;

function roundNavCoord(n: number) {
  // ~110m 网格，同一路段 GPS 抖动可命中缓存
  return Math.round(n * 1000) / 1000;
}

function inVietnamBBox(c: Coord) {
  return c.lat >= 8 && c.lat <= 24.5 && c.lng >= 102 && c.lng <= 110.5;
}

/** 司机页内导航：简化折线 + TTL 缓存（供公开 API / 跟踪页） */
export async function navRouteCached(origin: Coord, dest: Coord): Promise<NavRouteResult | { error: string }> {
  if (![origin.lat, origin.lng, dest.lat, dest.lng].every(Number.isFinite)) {
    return { error: "坐标不完整" };
  }
  if (!inVietnamBBox(origin) || !inVietnamBBox(dest)) {
    return { error: "坐标不在越南服务范围" };
  }
  const straight = haversineKm(origin, dest);
  if (straight > 800) {
    return { error: "起终点过远" };
  }

  const key = `${roundNavCoord(origin.lat)},${roundNavCoord(origin.lng)}>${roundNavCoord(dest.lat)},${roundNavCoord(dest.lng)}`;
  const hit = navRouteCache.get(key);
  if (hit && Date.now() - hit.at < NAV_CACHE_TTL_MS) {
    return { ...hit.data, source: "cache", cached: true };
  }

  const fallback: NavRouteResult = {
    distanceKm: Math.round(straight * 10) / 10,
    durationMin: truckDurationMin(straight * 1.3),
    source: "straight",
    coordinates: [
      [origin.lat, origin.lng],
      [dest.lat, dest.lng],
    ],
    cached: false,
  };

  const ctrl = new AbortController();
  const timer = setTimeout(() => ctrl.abort(), 7000);
  try {
    const url = `https://router.project-osrm.org/route/v1/driving/${origin.lng},${origin.lat};${dest.lng},${dest.lat}?overview=simplified&geometries=geojson`;
    const res = await fetch(url, { signal: ctrl.signal, headers: { Accept: "application/json" } });
    if (!res.ok) {
      navRouteCache.set(key, { at: Date.now(), data: fallback });
      return fallback;
    }
    const data = (await res.json()) as {
      routes?: Array<{ distance?: number; duration?: number; geometry?: { coordinates?: Array<[number, number]> } }>;
    };
    const route = data.routes?.[0];
    const raw = route?.geometry?.coordinates;
    if (!route?.distance || !raw?.length) {
      navRouteCache.set(key, { at: Date.now(), data: fallback });
      return fallback;
    }
    const result: NavRouteResult = {
      distanceKm: Math.round((route.distance / 1000) * 10) / 10,
      durationMin: truckDurationMin(route.distance / 1000, (route.duration || 0) / 60),
      source: "osrm",
      coordinates: raw.map(([lng, lat]) => [lat, lng] as [number, number]),
      cached: false,
    };
    navRouteCache.set(key, { at: Date.now(), data: result });
    if (navRouteCache.size > 500) {
      const oldest = [...navRouteCache.entries()].sort((a, b) => a[1].at - b[1].at).slice(0, 100);
      for (const [k] of oldest) navRouteCache.delete(k);
    }
    return result;
  } catch {
    navRouteCache.set(key, { at: Date.now(), data: fallback });
    return fallback;
  } finally {
    clearTimeout(timer);
  }
}

/**
 * 越南集装箱卡车门到门耗时（分钟）。OSRM 按小汽车计时，对拖车严重偏乐观。
 * 分段平均车速：前 20km 市区/港区 20km/h，20–60km 28km/h，60–150km 35km/h，其后 42km/h；
 * 连续驾驶每 4 小时加 30 分钟休息；不低于 OSRM 小车耗时的 1.6 倍。
 */
export function truckDurationMin(distanceKm: number, carMin?: number | null) {
  const bands: Array<[number, number]> = [
    [20, 20],
    [40, 28],
    [90, 35],
    [Infinity, 42],
  ];
  let left = Math.max(0, distanceKm);
  let min = 0;
  for (const [len, kmh] of bands) {
    const seg = Math.min(left, len);
    min += (seg / kmh) * 60;
    left -= seg;
    if (left <= 0) break;
  }
  min += Math.floor(min / 240) * 30;
  if (carMin) min = Math.max(min, carMin * 1.6);
  return Math.max(1, Math.round(min));
}

export function haversineKm(a: Coord, b: Coord) {
  const radius = 6371;
  const dLat = ((b.lat - a.lat) * Math.PI) / 180;
  const dLng = ((b.lng - a.lng) * Math.PI) / 180;
  const lat1 = (a.lat * Math.PI) / 180;
  const lat2 = (b.lat * Math.PI) / 180;
  const h = Math.sin(dLat / 2) ** 2 + Math.cos(lat1) * Math.cos(lat2) * Math.sin(dLng / 2) ** 2;
  return 2 * radius * Math.asin(Math.min(1, Math.sqrt(h)));
}

/** 方位角 0–360（正北为 0，顺时针） */
export function bearingDeg(from: Coord, to: Coord) {
  const lat1 = (from.lat * Math.PI) / 180;
  const lat2 = (to.lat * Math.PI) / 180;
  const dLng = ((to.lng - from.lng) * Math.PI) / 180;
  const y = Math.sin(dLng) * Math.cos(lat2);
  const x = Math.cos(lat1) * Math.sin(lat2) - Math.sin(lat1) * Math.cos(lat2) * Math.cos(dLng);
  return ((Math.atan2(y, x) * 180) / Math.PI + 360) % 360;
}

export function angleDiffDeg(a: number, b: number) {
  const d = Math.abs(a - b) % 360;
  return d > 180 ? 360 - d : d;
}

/** 有实时车速时，用路网距离按车速粗调预计耗时（与卡车模型取折中） */
export function blendDurationMin(distanceKm: number, osrmOrTruckMin: number, speedKmh?: number | null) {
  if (speedKmh == null || !Number.isFinite(speedKmh) || speedKmh < 8) return osrmOrTruckMin;
  const bySpeed = Math.max(1, Math.round((distanceKm / speedKmh) * 60));
  return Math.round(osrmOrTruckMin * 0.55 + bySpeed * 0.45);
}

/** 旧 5km 硬过滤，主流程勿再用；测试兼容保留 */
export function matchPair(
  order: { origin?: Coord | null; dest?: Coord | null },
  capacity: { location?: Coord | null; dest?: Coord | null }
): { km: number; basis: MatchBasis } | null {
  if (capacity.dest && order.dest) {
    const km = haversineKm(order.dest, capacity.dest);
    return km <= MATCH_RADIUS_KM ? { km, basis: "DEST" } : null;
  }
  if (!capacity.dest && capacity.location && order.origin) {
    const km = haversineKm(order.origin, capacity.location);
    return km <= MATCH_RADIUS_KM ? { km, basis: "PICKUP" } : null;
  }
  return null;
}

async function nominatimFetch(pathAndQuery: string) {
  const ctrl = new AbortController();
  const timer = setTimeout(() => ctrl.abort(), 6000);
  try {
    const res = await fetch(`https://nominatim.openstreetmap.org${pathAndQuery}`, {
      signal: ctrl.signal,
      headers: {
        "User-Agent": "ANTS-Vietnam-Freight/1.0 (address-assist)",
        Accept: "application/json",
      },
    });
    if (!res.ok) return null;
    return res.json();
  } catch {
    return null;
  } finally {
    clearTimeout(timer);
  }
}

export async function searchPlaces(query: string, limit = 6): Promise<PlaceHit[]> {
  const text = query.replace(/\s+/g, " ").trim();
  if (text.length < 2) return [];
  const key = `${text}|${limit}`;
  if (searchCache.has(key)) return searchCache.get(key) || [];
  const data = (await nominatimFetch(
    `/search?format=jsonv2&addressdetails=1&limit=${limit}&countrycodes=vn&q=${encodeURIComponent(`${text}, Vietnam`)}`
  )) as Array<{
    display_name?: string;
    lat?: string;
    lon?: string;
    address?: Record<string, string>;
  }> | null;
  if (!data?.length) {
    if (Array.isArray(data)) searchCache.set(key, []);
    return [];
  }
  const hits: PlaceHit[] = data
    .map((row) => {
      const lat = Number(row.lat);
      const lng = Number(row.lon);
      if (!Number.isFinite(lat) || !Number.isFinite(lng)) return null;
      const addr = row.address || {};
      const province = addr.state || addr.city || addr.province || "";
      const ward = addr.suburb || addr.quarter || addr.village || addr.town || addr.city_district || "";
      const road = [addr.house_number, addr.road].filter(Boolean).join(" ");
      return {
        label: row.display_name || text,
        lat,
        lng,
        province: province || undefined,
        ward: ward || undefined,
        address: road || row.display_name || text,
      };
    })
    .filter(Boolean) as PlaceHit[];
  searchCache.set(key, hits);
  return hits;
}

export async function geocode(query: string): Promise<Coord | null> {
  const text = query.replace(/\s+/g, " ").trim();
  if (text.length < 2) return null;
  const known = placeFromText(text);
  if (known?.lat != null && known.lng != null) return { lat: known.lat, lng: known.lng };
  if (geocodeCache.has(text)) return geocodeCache.get(text) || null;
  const hits = await searchPlaces(text, 1);
  const coord = hits[0] ? { lat: hits[0].lat, lng: hits[0].lng } : null;
  if (coord) geocodeCache.set(text, coord);
  return coord;
}

export function validVnCoord(lat: unknown, lng: unknown): Coord | null {
  const la = Number(lat);
  const ln = Number(lng);
  if (lat === null || lat === undefined || lat === "" || lng === null || lng === undefined || lng === "") return null;
  if (!Number.isFinite(la) || !Number.isFinite(ln)) return null;
  const c = { lat: la, lng: ln };
  return inVietnamBBox(c) ? c : null;
}

/**
 * 越南地址分级解析：门牌+坊+省 → 堆场/港口名 → 坊+省 → 省。
 * Nominatim 对完整越南门牌命中率低，逐级放宽，避免整单无坐标。
 */
export async function geocodeAddress(parts: { address?: string | null; ward?: string | null; province?: string | null }): Promise<Coord | null> {
  const address = (parts.address || "").trim();
  const ward = (parts.ward || "").trim();
  const province = (parts.province || "").trim();
  const tries = [
    [address, ward, province],
    [address, province],
  ]
    .map((xs) => xs.filter(Boolean).join(", "))
    .filter((q, i, arr) => q.length >= 2 && arr.indexOf(q) === i);
  for (const q of tries) {
    if (geocodeCache.has(q) && geocodeCache.get(q)) return geocodeCache.get(q)!;
    const hits = await searchPlaces(q, 1);
    if (hits[0]) {
      const c = { lat: hits[0].lat, lng: hits[0].lng };
      geocodeCache.set(q, c);
      return c;
    }
  }
  const known = placeFromText([address, ward, province].join(" "));
  if (known?.lat != null && known.lng != null) return { lat: known.lat, lng: known.lng };
  for (const q of [[ward, province].filter(Boolean).join(", "), province]) {
    if (q.length < 2) continue;
    const c = await geocode(q);
    if (c) return c;
  }
  return null;
}

/** 清洗 GPS 噪点：去掉重复点与异常大跳 */
export function cleanTrailPoints(points: Coord[], maxJumpKm = 80): Coord[] {
  if (!points.length) return [];
  const out: Coord[] = [points[0]];
  for (let i = 1; i < points.length; i++) {
    const prev = out[out.length - 1];
    const cur = points[i];
    const d = haversineKm(prev, cur);
    if (d > maxJumpKm) continue;
    if (d < 0.012) continue;
    out.push(cur);
  }
  return out;
}

function sampleTrail(points: Coord[], maxN: number): Coord[] {
  if (points.length <= maxN) return points;
  const out: Coord[] = [];
  const step = (points.length - 1) / (maxN - 1);
  for (let i = 0; i < maxN; i++) {
    out.push(points[Math.round(i * step)]);
  }
  return out;
}

/**
 * 历史上报点 → 贴路折线（快递轨迹效果）。
 * 优先 OSRM match；失败则返回清洗后的原始折线。
 */
type TrailResult = { line: Array<[number, number]>; source: "osrm-match" | "osrm-route" | "raw" };
const trailCache = new Map<string, { at: number; data: TrailResult }>();
const TRAIL_CACHE_TTL_MS = 10 * 60 * 1000;

async function osrmJson<T>(url: string, ms: number): Promise<T | null> {
  const ctrl = new AbortController();
  const timer = setTimeout(() => ctrl.abort(), ms);
  try {
    const res = await fetch(url, { signal: ctrl.signal, headers: { Accept: "application/json" } });
    if (!res.ok) return null;
    return (await res.json()) as T;
  } catch {
    return null;
  } finally {
    clearTimeout(timer);
  }
}

/**
 * 历史上报点 → 贴路折线。
 * 手机 GPS 误差常 20~100m、切后台会断点，OSRM match 默认 5m 精度几乎必败；
 * 放宽 radiuses，失败再按途经点走道路路由，最后才退回原始折线。
 */
export async function historyTrailPolyline(points: Coord[]): Promise<TrailResult | null> {
  const cleaned = cleanTrailPoints(points);
  if (cleaned.length < 2) {
    if (cleaned.length === 1) return { line: [[cleaned[0].lat, cleaned[0].lng]], source: "raw" };
    return null;
  }
  const first = cleaned[0];
  const last = cleaned[cleaned.length - 1];
  const key = `${cleaned.length}:${first.lat.toFixed(5)},${first.lng.toFixed(5)}:${last.lat.toFixed(5)},${last.lng.toFixed(5)}`;
  const hit = trailCache.get(key);
  if (hit && Date.now() - hit.at < TRAIL_CACHE_TTL_MS) return hit.data;

  const rawLine = cleaned.map((p) => [p.lat, p.lng] as [number, number]);
  const remember = (data: TrailResult) => {
    if (data.source !== "raw") {
      trailCache.set(key, { at: Date.now(), data });
      if (trailCache.size > 300) {
        const oldest = [...trailCache.entries()].sort((a, b) => a[1].at - b[1].at).slice(0, 60);
        for (const [k] of oldest) trailCache.delete(k);
      }
    }
    return data;
  };

  const sampled = sampleTrail(cleaned, 90);
  const coords = sampled.map((p) => `${p.lng},${p.lat}`).join(";");
  const radiuses = sampled.map(() => "60").join(";");
  const matched = await osrmJson<{ matchings?: Array<{ geometry?: { coordinates?: Array<[number, number]> } }> }>(
    `https://router.project-osrm.org/match/v1/driving/${coords}?geometries=geojson&overview=full&gaps=ignore&tidy=true&radiuses=${radiuses}`,
    10000
  );
  const merged: Array<[number, number]> = [];
  for (const m of matched?.matchings || []) {
    for (const [lng, lat] of m.geometry?.coordinates || []) merged.push([lat, lng]);
  }
  if (merged.length >= 2) return remember({ line: merged, source: "osrm-match" });

  const via = sampleTrail(cleaned, 25);
  const routed = await osrmJson<{ routes?: Array<{ geometry?: { coordinates?: Array<[number, number]> } }> }>(
    `https://router.project-osrm.org/route/v1/driving/${via.map((p) => `${p.lng},${p.lat}`).join(";")}?overview=full&geometries=geojson`,
    10000
  );
  const routeLine = (routed?.routes?.[0]?.geometry?.coordinates || []).map(([lng, lat]) => [lat, lng] as [number, number]);
  if (routeLine.length >= 2) return remember({ line: routeLine, source: "osrm-route" });

  return { line: rawLine, source: "raw" };
}

/** 服务端向 OSRM 拉完整道路折线（供轨迹地图画真导航线）；失败不缓存，下次轮询重试 */
export async function routePolyline(origin: Coord, dest: Coord): Promise<Array<[number, number]> | null> {
  const key = `${origin.lat.toFixed(5)},${origin.lng.toFixed(5)}>${dest.lat.toFixed(5)},${dest.lng.toFixed(5)}`;
  const cached = polylineCache.get(key);
  if (cached) return cached;
  const data = await osrmJson<{ routes?: Array<{ geometry?: { coordinates?: Array<[number, number]> } }> }>(
    `https://router.project-osrm.org/route/v1/driving/${origin.lng},${origin.lat};${dest.lng},${dest.lat}?overview=full&geometries=geojson`,
    12000
  );
  const raw = data?.routes?.[0]?.geometry?.coordinates;
  if (!raw?.length) return null;
  const line = raw.map(([lng, lat]) => [lat, lng] as [number, number]);
  polylineCache.set(key, line);
  if (polylineCache.size > 300) {
    const firstKey = polylineCache.keys().next().value;
    if (firstKey) polylineCache.delete(firstKey);
  }
  return line;
}

export async function routeEstimate(origin: Coord, dest: Coord): Promise<RouteEstimate> {
  const key = `${origin.lat.toFixed(5)},${origin.lng.toFixed(5)}>${dest.lat.toFixed(5)},${dest.lng.toFixed(5)}`;
  if (routeCache.has(key)) return routeCache.get(key)!;
  const straightKm = haversineKm(origin, dest);
  // 越南城际/市区拖车平均更慢，直线降级按约 28km/h，不用中国高速假设
  const fallback: RouteEstimate = {
    distanceKm: Math.round(straightKm * 100) / 100,
    durationMin: truckDurationMin(straightKm * 1.3),
    source: "straight",
  };
  const ctrl = new AbortController();
  const timer = setTimeout(() => ctrl.abort(), 8000);
  try {
    const url = `https://router.project-osrm.org/route/v1/driving/${origin.lng},${origin.lat};${dest.lng},${dest.lat}?overview=false`;
    const res = await fetch(url, { signal: ctrl.signal, headers: { Accept: "application/json" } });
    if (!res.ok) return fallback;
    const data = (await res.json()) as { routes?: Array<{ distance?: number; duration?: number }> };
    const route = data.routes?.[0];
    if (!route?.distance) return fallback;
    const estimate: RouteEstimate = {
      distanceKm: Math.round((route.distance / 1000) * 100) / 100,
      durationMin: truckDurationMin(route.distance / 1000, (route.duration || 0) / 60),
      source: "osrm",
    };
    routeCache.set(key, estimate);
    return estimate;
  } catch {
    return fallback;
  } finally {
    clearTimeout(timer);
  }
}

export function formatRouteLabel(estimate: RouteEstimate) {
  const hours = Math.floor(estimate.durationMin / 60);
  const mins = estimate.durationMin % 60;
  const time = hours > 0 ? `${hours} 小时 ${mins} 分钟` : `${mins} 分钟`;
  const note = estimate.source === "straight" ? "（直线距离，供参考）" : "";
  return `约 ${estimate.distanceKm} 公里 · 约 ${time}${note}`;
}
