"use client";

import { useEffect, useRef, useState } from "react";
import { Alert, Button, Card, Descriptions, Space, Table, Tag, Typography, message } from "antd";
import dayjs from "dayjs";
import { BackButton } from "@/components/BackButton";
import { useI18n } from "@/components/I18nProvider";
import { apiFetch, statusLabel } from "@/lib/client";
import { localizeStatusText } from "@/lib/localize";
import { attachBaseTiles as mountBaseTiles } from "@/lib/map-tiles";

type Point = { lat: number; lng: number; speedKmh: number | null; statusText: string; recordedAt: string; inVn?: boolean };
type TrackData = {
  orderNo: string;
  status: string;
  shareOn: boolean;
  freshness: "live" | "off" | "ended";
  pickupAddress: string;
  deliveryAddress: string;
  originLabel?: string;
  destLabel?: string;
  origin: { lat: number; lng: number } | null;
  dest: { lat: number; lng: number } | null;
  navPolyline?: Array<[number, number]> | null;
  navSource?: string | null;
  remainingPolyline?: Array<[number, number]> | null;
  eta?: {
    target: "pickup" | "dest";
    basis: "live" | "plan";
    remainingKm: number | null;
    remainingMin: number | null;
    etaAt: string | null;
    destEtaAt: string | null;
    source: string;
  } | null;
  historyPolyline?: Array<[number, number]> | null;
  historySource?: string | null;
  pointStats?: { total: number; vn: number };
  latest: Point | null;
  points: Point[];
};

type LeafletNS = {
  map: (el: HTMLElement, options?: object) => LeafletMap;
  tileLayer: (url: string, options?: object) => { addTo: (map: LeafletMap) => { on: (name: string, fn: () => void) => void } };
  polyline: (
    latlngs: Array<[number, number]>,
    options?: object
  ) => { addTo: (map: LeafletMap) => void; setLatLngs?: (ll: Array<[number, number]>) => void; remove?: () => void; getBounds?: () => unknown };
  marker: (latlng: [number, number], options?: object) => {
    addTo: (map: LeafletMap) => unknown;
    setLatLng: (ll: [number, number]) => void;
    setIcon: (icon: unknown) => void;
    remove: () => void;
  };
  divIcon: (options: object) => unknown;
  latLngBounds: (latlngs: Array<[number, number]>) => unknown;
  circleMarker: (latlng: [number, number], options?: object) => { addTo: (map: LeafletMap) => void; remove?: () => void };
};

type LeafletMap = {
  setView: (latlng: [number, number], zoom: number) => void;
  fitBounds: (bounds: unknown, options?: object) => void;
  remove: () => void;
  invalidateSize: () => void;
  getZoom?: () => number;
};

declare global {
  interface Window {
    L?: LeafletNS;
  }
}

const FRESH: Record<TrackData["freshness"], string> = {
  live: "track.live",
  off: "track.off",
  ended: "track.ended",
};

function shortLabel(text?: string | null, fallback = "") {
  const raw = (text || fallback || "").trim();
  if (!raw) return fallback;
  const part = raw.split(/[,，/]/)[0]?.trim() || raw;
  return part.length > 12 ? `${part.slice(0, 12)}…` : part;
}

function loadLeaflet() {
  if (window.L) return Promise.resolve(window.L);
  return new Promise<LeafletNS>((resolve, reject) => {
    if (!document.querySelector("link[data-leaflet]")) {
      const link = document.createElement("link");
      link.rel = "stylesheet";
      link.href = "https://unpkg.com/leaflet@1.9.4/dist/leaflet.css";
      link.setAttribute("data-leaflet", "1");
      document.head.appendChild(link);
    }
    const existing = document.querySelector("script[data-leaflet]") as HTMLScriptElement | null;
    if (existing) {
      existing.addEventListener("load", () => (window.L ? resolve(window.L) : reject(new Error("leaflet"))));
      existing.addEventListener("error", () => reject(new Error("leaflet")));
      return;
    }
    const script = document.createElement("script");
    script.src = "https://unpkg.com/leaflet@1.9.4/dist/leaflet.js";
    script.async = true;
    script.setAttribute("data-leaflet", "1");
    script.onload = () => (window.L ? resolve(window.L) : reject(new Error("leaflet")));
    script.onerror = () => reject(new Error("leaflet"));
    document.body.appendChild(script);
  });
}

function placeIconHtml(kind: "fa" | "shou", label: string, word: string) {
  const bg = kind === "fa" ? "#52c41a" : "#237804";
  return `<div style="display:flex;align-items:center;gap:4px;transform:translate(-8px,-28px)">
    <div style="width:28px;height:28px;border-radius:50%;background:${bg};color:#fff;font-weight:700;font-size:14px;display:flex;align-items:center;justify-content:center;box-shadow:0 2px 6px rgba(0,0,0,.25)">${word}</div>
    <div style="background:#fff;border-radius:14px;padding:4px 10px;font-size:12px;color:#262626;box-shadow:0 2px 8px rgba(0,0,0,.15);white-space:nowrap;max-width:140px;overflow:hidden;text-overflow:ellipsis">${label}</div>
  </div>`;
}

function truckIconHtml(statusText: string, destLine: string) {
  const line1 = statusText || "…";
  // 锚点对准车头底部中心，避免气泡偏移造成「车与轨迹分离」观感
  return `<div style="position:relative;width:1px;height:1px">
    <div style="position:absolute;left:50%;bottom:18px;transform:translateX(-50%);width:140px;text-align:center;pointer-events:none">
      <div style="display:inline-block;background:#52c41a;color:#fff;border-radius:8px;padding:6px 10px;font-size:12px;line-height:1.35;box-shadow:0 4px 12px rgba(82,196,26,.45);max-width:160px;text-align:left">
        <div style="font-weight:600">${line1}</div>
        ${destLine ? `<div style="opacity:.95;margin-top:2px">${destLine}</div>` : ""}
      </div>
      <div style="width:0;height:0;border-left:8px solid transparent;border-right:8px solid transparent;border-top:8px solid #52c41a;margin:0 auto"></div>
    </div>
    <div style="position:absolute;left:50%;top:50%;transform:translate(-50%,-70%);font-size:28px;line-height:1;filter:drop-shadow(0 2px 4px rgba(0,0,0,.3))">🚚</div>
  </div>`;
}

function durationText(min: number, t: (key: string, fallback: string) => string) {
  const h = Math.floor(min / 60);
  const m = Math.round(min % 60);
  return h > 0 ? t("track.hm", "{h} 小时 {m} 分钟").replace("{h}", String(h)).replace("{m}", String(m)) : t("track.m_only", "{m} 分钟").replace("{m}", String(m));
}

function etaClock(iso: string) {
  const d = dayjs(iso);
  return d.isSame(dayjs(), "day") ? d.format("HH:mm") : d.format("MM-DD HH:mm");
}

function kmBetween(a: { lat: number; lng: number }, b: { lat: number; lng: number }) {
  const toRad = (d: number) => (d * Math.PI) / 180;
  const dLat = toRad(b.lat - a.lat);
  const dLng = toRad(b.lng - a.lng);
  const lat1 = toRad(a.lat);
  const lat2 = toRad(b.lat);
  const h = Math.sin(dLat / 2) ** 2 + Math.cos(lat1) * Math.cos(lat2) * Math.sin(dLng / 2) ** 2;
  return 2 * 6371 * Math.asin(Math.min(1, Math.sqrt(h)));
}

/** 业务仅越南：过滤明显境外噪点坐标 */
function inVietnam(p: { lat: number; lng: number }) {
  return p.lat >= 8 && p.lat <= 24.5 && p.lng >= 102 && p.lng <= 110.5;
}

function attachBaseTiles(L: LeafletNS, map: LeafletMap, onFail: () => void) {
  mountBaseTiles(L as unknown as Parameters<typeof mountBaseTiles>[0], map, onFail);
}

export function TrackView({ apiUrl, backHref }: { apiUrl: string; backHref: string }) {
  const { t } = useI18n();
  const [data, setData] = useState<TrackData | null>(null);
  const [tileFailed, setTileFailed] = useState(false);
  const [navHint, setNavHint] = useState("");
  const [purging, setPurging] = useState(false);
  const [fullscreen, setFullscreen] = useState(false);
  const mapNode = useRef<HTMLDivElement | null>(null);
  const mapRef = useRef<LeafletMap | null>(null);
  const LRef = useRef<LeafletNS | null>(null);
  const overlaysRef = useRef<{
    truck?: ReturnType<LeafletNS["marker"]>;
    trail?: { remove: () => void };
    dots?: Array<{ remove?: () => void }>;
    builtKey?: string;
  }>({});
  const isAdminTrack = apiUrl.includes("/api/admin/");

  const reload = async () => {
    const res = await apiFetch<TrackData>(apiUrl);
    if (!res.ok || !res.data) message.error(res.message || t("track.fail", "轨迹加载失败"));
    else setData(res.data);
  };

  useEffect(() => {
    let stopped = false;
    const load = async () => {
      const res = await apiFetch<TrackData>(apiUrl);
      if (stopped) return;
      if (!res.ok || !res.data) message.error(res.message || t("track.fail", "轨迹加载失败"));
      else setData(res.data);
    };
    load();
    // 全屏跟车时 10s 刷新；普通页 45s
    const timer = window.setInterval(load, fullscreen ? 10000 : 45000);
    return () => {
      stopped = true;
      window.clearInterval(timer);
    };
  }, [apiUrl, t, fullscreen]);

  useEffect(() => {
    if (!fullscreen) return;
    const prev = document.body.style.overflow;
    document.body.style.overflow = "hidden";
    const id = window.setTimeout(() => mapRef.current?.invalidateSize(), 120);
    return () => {
      document.body.style.overflow = prev;
      window.clearTimeout(id);
    };
  }, [fullscreen]);

  useEffect(() => {
    if (!mapNode.current || !data) return;
    const origin = data.origin;
    const dest = data.dest;
    const points = data.points || [];
    const history = data.historyPolyline && data.historyPolyline.length >= 2 ? data.historyPolyline : null;
    if (!origin && !dest && !points.length && !history) return;

    let cancelled = false;
    const originName = shortLabel(data.originLabel, t("form.section_origin", "起运"));
    const destName = shortLabel(data.destLabel, t("form.section_dest", "目的地"));
    const trailKey = history?.length || points.length;
    const latestKey = data.latest ? `${data.latest.lat.toFixed(4)},${data.latest.lng.toFixed(4)}` : "";
    const remainingKey = data.remainingPolyline?.length ? `${data.remainingPolyline[0]?.join(",")}:${data.remainingPolyline.length}` : "";
    const builtKey = `${fullscreen ? "fs" : "n"}:${data.orderNo}:${origin?.lat},${origin?.lng}:${dest?.lat},${dest?.lng}:${data.navPolyline?.length || 0}:${trailKey}:${data.historySource || ""}:${remainingKey}`;

    (async () => {
      try {
        const L = LRef.current || (await loadLeaflet());
        if (cancelled || !mapNode.current) return;
        LRef.current = L;

        if (!mapRef.current || overlaysRef.current.builtKey !== builtKey) {
          mapRef.current?.remove();
          overlaysRef.current = {};
          const map = L.map(mapNode.current, { zoomControl: true, preferCanvas: true });
          mapRef.current = map;
          attachBaseTiles(L, map, () => setTileFailed(true));

          const rawVehicle = data.latest || (points.length ? points[points.length - 1] : null);
          const vehicleOk = rawVehicle && inVietnam(rawVehicle) ? rawVehicle : null;
          const vnPoints = points.filter((p) => inVietnam(p));
          const vnHistory =
            history?.filter((ll) => inVietnam({ lat: ll[0], lng: ll[1] })) ||
            null;
          const trailLine: Array<[number, number]> | null =
            vnHistory && vnHistory.length >= 2
              ? vnHistory
              : vnPoints.length >= 2
                ? vnPoints.map((p) => [p.lat, p.lng] as [number, number])
                : vnPoints.length === 1
                  ? [[vnPoints[0].lat, vnPoints[0].lng]]
                  : null;

          // 计划导航线（起讫道路）— 越南业务主视野
          const nav = data.navPolyline && data.navPolyline.length >= 2 ? data.navPolyline : null;
          if (nav) {
            L.polyline(nav, { color: "#52c41a", weight: 5, opacity: 0.55 }).addTo(map);
          }

          const remainingLine = data.remainingPolyline && data.remainingPolyline.length >= 2 ? data.remainingPolyline : null;
          if (remainingLine) {
            L.polyline(remainingLine, { color: "#fa8c16", weight: 5, opacity: 0.95, dashArray: "10 8" }).addTo(map);
          }

          // 历史上报轨迹（仅越南境内点）
          if (trailLine && trailLine.length >= 2) {
            L.polyline(trailLine, { color: "#0958d9", weight: 5, opacity: 0.95 }).addTo(map);
          }

          if (origin) {
            L.marker([origin.lat, origin.lng], {
              icon: L.divIcon({
                className: "",
                html: placeIconHtml("fa", originName, t("track.fa", "发")),
                iconSize: [120, 36],
                iconAnchor: [14, 28],
              }),
            }).addTo(map);
          }
          if (dest) {
            L.marker([dest.lat, dest.lng], {
              icon: L.divIcon({
                className: "",
                html: placeIconHtml("shou", destName, t("track.shou", "收")),
                iconSize: [120, 36],
                iconAnchor: [14, 28],
              }),
            }).addTo(map);
          }

          const sampleEvery = Math.max(1, Math.floor(Math.max(vnPoints.length - 1, 1) / 10));
          const dots: Array<{ remove?: () => void }> = [];
          vnPoints.forEach((p, idx) => {
            if (idx === vnPoints.length - 1) return;
            if (idx % sampleEvery !== 0 && idx !== 0) return;
            const dot = L.circleMarker([p.lat, p.lng], {
              radius: 4,
              color: "#0958d9",
              fillColor: "#69b1ff",
              fillOpacity: 0.95,
              weight: 1,
            }).addTo(map);
            dots.push(dot as unknown as { remove?: () => void });
          });
          overlaysRef.current.dots = dots;

          // 视野：收发货区域 +（越南境内）车辆轨迹，类似导航范围
          const focusPts: Array<[number, number]> = [];
          if (origin) focusPts.push([origin.lat, origin.lng]);
          if (dest) focusPts.push([dest.lat, dest.lng]);
          if (nav) focusPts.push(...nav);
          if (remainingLine) focusPts.push(...remainingLine);
          if (trailLine) focusPts.push(...trailLine);
          if (vehicleOk) focusPts.push([vehicleOk.lat, vehicleOk.lng]);

          if (focusPts.length === 1) map.setView(focusPts[0], 14);
          else if (focusPts.length > 1) map.fitBounds(L.latLngBounds(focusPts), { padding: [48, 48], maxZoom: 15 });
          else map.setView([10.77, 106.7], 11);

          const gpsFar = !!rawVehicle && !inVietnam(rawVehicle);
          if (gpsFar) setNavHint(t("track.gps_warn", "车辆定位不在越南境内，已显示收发货区域导航图（请检查司机端定位）"));
          else if (trailLine && trailLine.length >= 2)
            setNavHint(
              data.historySource === "osrm-match"
                ? t("track.hist_ok", "已绘制历史上报轨迹（贴路）")
                : data.historySource === "osrm-route"
                  ? t("track.hist_route", "已按上报点沿道路绘制轨迹（部分时段定位稀疏）")
                  : t("track.focus_hist", "已按历史上报轨迹绘制；货车图标为最新位置")
            );
          else if (nav) setNavHint(t("track.nav_ok", "已按道路导航绘制路线"));
          else if (origin && dest) setNavHint(t("track.nav_fail", "导航路线暂不可用，仅显示起讫点与车辆位置（未画直线）"));
          else setNavHint("");

          overlaysRef.current.builtKey = builtKey;
          window.setTimeout(() => map.invalidateSize(), 120);
        }

        const map = mapRef.current!;
        const rawVehicle = data.latest || (points.length ? points[points.length - 1] : null);
        const vehicle = rawVehicle && inVietnam(rawVehicle) ? rawVehicle : null;
        if (vehicle) {
          const statusText = localizeStatusText(vehicle.statusText, t);
          const speedLine =
            vehicle.speedKmh != null && Number.isFinite(vehicle.speedKmh)
              ? `${Math.round(vehicle.speedKmh)} ${t("track.speed_unit", "km/h")}`
              : "";
          const heading =
            data.eta?.target === "pickup"
              ? t("track.to_pickup", "正在前往提货点")
              : destName
                ? t("track.to_dest", "正在发往{dest}").replace("{dest}", destName)
                : "";
          const etaLine =
            data.eta?.basis === "live" && data.eta.etaAt ? t("track.eta_short", "预计 {time} 到达").replace("{time}", etaClock(data.eta.etaAt)) : "";
          const destLine = [speedLine, heading, etaLine].filter(Boolean).join("<br/>");
          const icon = L.divIcon({
            className: "",
            html: truckIconHtml(statusText, destLine),
            iconSize: [1, 1],
            iconAnchor: [0, 0],
          });
          if (overlaysRef.current.truck) {
            overlaysRef.current.truck.setLatLng([vehicle.lat, vehicle.lng]);
            overlaysRef.current.truck.setIcon(icon);
          } else {
            overlaysRef.current.truck = L.marker([vehicle.lat, vehicle.lng], { icon, zIndexOffset: 1000 }).addTo(map) as ReturnType<
              LeafletNS["marker"]
            >;
          }
        } else if (overlaysRef.current.truck) {
          overlaysRef.current.truck.remove();
          overlaysRef.current.truck = undefined;
        }
        // 全屏模式：跟车视角，不反复 fitBounds
        if (fullscreen && vehicle) {
          map.setView([vehicle.lat, vehicle.lng], Math.max(map.getZoom?.() || 14, 14));
        }
        void latestKey;
      } catch {
        setTileFailed(true);
      }
    })();

    return () => {
      cancelled = true;
    };
  }, [data, t, fullscreen]);

  useEffect(() => {
    return () => {
      mapRef.current?.remove();
      mapRef.current = null;
      overlaysRef.current = {};
    };
  }, []);

  const freshKey = data ? FRESH[data.freshness] : "track.off";
  const freshFallback: Record<TrackData["freshness"], string> = {
    live: t("track.live", "上报中"),
    off: t("track.off_hint", "未开启（需司机点前往提货）"),
    ended: t("track.ended", "已结束"),
  };

  return (
    <div>
      <Space style={{ marginBottom: 16 }}>
        <BackButton href={backHref} />
        <Typography.Title level={3} style={{ margin: 0 }}>
          {data?.orderNo || t("track.title", "查看轨迹")}
        </Typography.Title>
      </Space>
      <Card style={{ marginBottom: 12 }} size="small">
        <Descriptions size="small" column={{ xs: 1, sm: 2 }}>
          <Descriptions.Item label={t("order.status", "订单状态")}>{data ? statusLabel(data.status, t) : "-"}</Descriptions.Item>
          <Descriptions.Item label={t("track.report", "上报状态")}>
            <Tag color={data?.freshness === "live" ? "green" : "default"}>{t(freshKey, data ? freshFallback[data.freshness] : "未开启")}</Tag>
          </Descriptions.Item>
          <Descriptions.Item label={t("track.text", "文字状态")}>
            {data?.latest ? localizeStatusText(data.latest.statusText, t) : "-"}
          </Descriptions.Item>
          <Descriptions.Item label={t("track.speed", "速度")}>
            {data?.latest?.speedKmh != null && Number.isFinite(data.latest.speedKmh)
              ? `${Math.round(data.latest.speedKmh)} ${t("track.speed_unit", "km/h")}`
              : "-"}
          </Descriptions.Item>
          <Descriptions.Item label={t("track.points", "有效点数")}>
            {data?.pointStats
              ? t("track.points_val", "{vn} / {total}（越南境内 / 总上报）")
                  .replace("{vn}", String(data.pointStats.vn))
                  .replace("{total}", String(data.pointStats.total))
              : "-"}
            {isAdminTrack && data?.pointStats && data.pointStats.total > data.pointStats.vn ? (
              <Button
                size="small"
                danger
                loading={purging}
                style={{ marginLeft: 8 }}
                onClick={async () => {
                  setPurging(true);
                  const res = await apiFetch<{ deleted: number }>(apiUrl, {
                    method: "POST",
                    body: JSON.stringify({ action: "purge_outside_vn" }),
                  });
                  setPurging(false);
                  if (!res.ok) message.error(res.message || t("common.op_fail", "操作失败"));
                  else {
                    message.success(t("track.purged", "已清除 {n} 个境外点").replace("{n}", String(res.data?.deleted || 0)));
                    void reload();
                  }
                }}
              >
                {t("track.purge_outside", "清除境外轨迹点")}
              </Button>
            ) : null}
          </Descriptions.Item>
          <Descriptions.Item label={t("track.last", "最后上报")}>
            {data?.latest ? dayjs(data.latest.recordedAt).format("MM-DD HH:mm:ss") : "-"}
          </Descriptions.Item>
          <Descriptions.Item label={t("form.section_origin", "起运")}>{data?.pickupAddress || "-"}</Descriptions.Item>
          <Descriptions.Item label={t("form.section_dest", "目的地")}>{data?.deliveryAddress || "-"}</Descriptions.Item>
          {data?.eta?.etaAt ? (
            <Descriptions.Item label={data.eta.target === "pickup" ? t("track.eta_pickup", "预计到达提货点") : t("track.eta_dest", "预计送达")}>
              <Typography.Text strong style={{ color: "#fa8c16" }}>
                {etaClock(data.eta.etaAt)}
              </Typography.Text>
            </Descriptions.Item>
          ) : null}
          {data?.eta?.target === "pickup" && data.eta.destEtaAt ? (
            <Descriptions.Item label={t("track.eta_dest", "预计送达")}>{etaClock(data.eta.destEtaAt)}</Descriptions.Item>
          ) : null}
          {data?.eta?.remainingKm != null && data.eta.remainingMin != null ? (
            <Descriptions.Item label={t("track.remain", "剩余路程")}>
              {t("track.remain_val", "约 {km} 公里 · {time}")
                .replace("{km}", String(Math.round(data.eta.remainingKm * 10) / 10))
                .replace("{time}", durationText(data.eta.remainingMin, t))}
            </Descriptions.Item>
          ) : null}
        </Descriptions>
        {data?.eta ? (
          <Typography.Text type="secondary" style={{ fontSize: 12 }}>
            {data.eta.basis === "plan"
              ? t("track.eta_plan", "按计划路线估算（暂无实时定位）")
              : data.eta.source === "straight"
                ? t("track.eta_straight", "道路服务暂不可用，按直线估算")
                : t("track.eta_live", "按车辆最新位置与道路路线估算")}
          </Typography.Text>
        ) : null}
      </Card>
      <Card
        title={t("track.map", "轨迹地图")}
        style={{ marginBottom: 12 }}
        size="small"
        extra={
          <Button size="small" type="primary" onClick={() => setFullscreen(true)}>
            {t("track.live_fullscreen", "全屏实时轨迹")}
          </Button>
        }
      >
        {navHint ? (
          <Alert type={data?.historyPolyline?.length || data?.navSource === "osrm" ? "success" : "warning"} showIcon style={{ marginBottom: 8 }} message={navHint} />
        ) : null}
        <div className={fullscreen ? "ants-track-fullscreen" : undefined}>
          {fullscreen ? (
            <div style={{ display: "flex", justifyContent: "space-between", alignItems: "center", padding: "10px 12px", background: "#0f172a" }}>
              <Typography.Text style={{ color: "#fff" }}>
                {data?.orderNo || t("track.title", "查看轨迹")}
                {data?.eta?.remainingKm != null
                  ? ` · ${t("track.remain_val", "约 {km} 公里 · {time}")
                      .replace("{km}", String(Math.round(data.eta.remainingKm * 10) / 10))
                      .replace("{time}", durationText(data.eta.remainingMin || 0, t))}`
                  : ""}
              </Typography.Text>
              <Button size="small" danger onClick={() => setFullscreen(false)}>
                {t("track.exit_fullscreen", "退出全屏")}
              </Button>
            </div>
          ) : null}
          <div ref={mapNode} className="track-map" style={{ height: fullscreen ? undefined : 420, borderRadius: fullscreen ? 0 : 8, background: "#e8eef6" }} />
        </div>
        {tileFailed ? (
          <Typography.Text type="secondary" style={{ display: "block", marginTop: 8 }}>
            {t("track.sketch", "底图加载异常时仍可查看上方信息与上报记录")}
          </Typography.Text>
        ) : null}
      </Card>
      <Card title={t("track.list", "上报记录")} size="small">
        <Table
          size="small"
          rowKey={(row) => row.recordedAt + row.lat}
          dataSource={[...(data?.points || [])].reverse()}
          pagination={{ pageSize: 10 }}
          columns={[
            { title: t("track.time", "时间"), dataIndex: "recordedAt", render: (value: string) => dayjs(value).format("MM-DD HH:mm:ss") },
            {
              title: t("track.text", "文字状态"),
              dataIndex: "statusText",
              render: (value: string) => localizeStatusText(value, t),
            },
            {
              title: t("track.speed", "速度"),
              dataIndex: "speedKmh",
              width: 100,
              render: (value: number | null | undefined) =>
                value != null && Number.isFinite(value) ? `${Math.round(value)} ${t("track.speed_unit", "km/h")}` : "-",
            },
            {
              title: t("track.coord", "坐标"),
              render: (_, row: Point) => {
                const outside = row.inVn === false || !inVietnam(row);
                return (
                  <Typography.Text type={outside ? "danger" : undefined} strong={outside}>
                    {`${row.lat.toFixed(5)}, ${row.lng.toFixed(5)}`}
                    {outside ? ` · ${t("track.outside_vn", "境外")}` : ""}
                  </Typography.Text>
                );
              },
            },
          ]}
          rowClassName={(row: Point) => (row.inVn === false || !inVietnam(row) ? "track-row-outside" : "")}
        />
      </Card>
    </div>
  );
}
