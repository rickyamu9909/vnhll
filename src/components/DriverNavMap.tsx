"use client";

import { useEffect, useRef, useState } from "react";
import { createPortal } from "react-dom";
import { Alert, Button, Modal, Space, Typography } from "antd";
import { useI18n } from "@/components/I18nProvider";
import { apiFetch } from "@/lib/client";
import { attachBaseTiles, haversineKm, inVietnamBBox } from "@/lib/map-tiles";

type Props = {
  destLat?: number | null;
  destLng?: number | null;
  destAddress: string;
  title: string;
  autoStart?: boolean;
  expanded?: boolean;
  onExpandedChange?: (open: boolean) => void;
};

type NavRouteData = {
  distanceKm: number;
  durationMin: number;
  source: string;
  coordinates: Array<[number, number]>;
  cached?: boolean;
};

/** 跟车近景（看清路况）；全局概览由用户手动切换 */
const STREET_ZOOM = 17;
const STREET_ZOOM_MOVING = 16.5;

function leafletGlobal() {
  return (window as unknown as { L?: unknown }).L as any;
}

function isNativeApp() {
  if (typeof window === "undefined") return false;
  const shell = (window as Window & { DriverShell?: { isNative?: boolean } }).DriverShell;
  return !!shell?.isNative;
}

function bearingDeg(from: { lat: number; lng: number }, to: { lat: number; lng: number }) {
  const lat1 = (from.lat * Math.PI) / 180;
  const lat2 = (to.lat * Math.PI) / 180;
  const dLng = ((to.lng - from.lng) * Math.PI) / 180;
  const y = Math.sin(dLng) * Math.cos(lat2);
  const x = Math.cos(lat1) * Math.sin(lat2) - Math.sin(lat1) * Math.cos(lat2) * Math.cos(dLng);
  return ((Math.atan2(y, x) * 180) / Math.PI + 360) % 360;
}

function arrowIconHtml(headingDeg: number) {
  // CSS 默认三角朝上；heading：正北 0，顺时针
  return `<div class="ants-nav-arrow" style="transform:rotate(${headingDeg}deg)">
    <div class="ants-nav-arrow-tri"></div>
    <div class="ants-nav-arrow-glow"></div>
  </div>`;
}

function loadLeaflet(): Promise<any> {
  return new Promise((resolve, reject) => {
    const existingL = leafletGlobal();
    if (existingL) return resolve(existingL);
    if (!document.querySelector("link[data-leaflet]")) {
      const link = document.createElement("link");
      link.rel = "stylesheet";
      link.href = "https://unpkg.com/leaflet@1.9.4/dist/leaflet.css";
      link.setAttribute("data-leaflet", "1");
      document.head.appendChild(link);
    }
    const existing = document.querySelector("script[data-leaflet]") as HTMLScriptElement | null;
    if (existing) {
      existing.addEventListener("load", () => (leafletGlobal() ? resolve(leafletGlobal()) : reject(new Error("leaflet"))));
      existing.addEventListener("error", () => reject(new Error("leaflet")));
      return;
    }
    const script = document.createElement("script");
    script.src = "https://unpkg.com/leaflet@1.9.4/dist/leaflet.js";
    script.async = true;
    script.setAttribute("data-leaflet", "1");
    script.onload = () => (leafletGlobal() ? resolve(leafletGlobal()) : reject(new Error("leaflet")));
    script.onerror = () => reject(new Error("leaflet"));
    document.body.appendChild(script);
  });
}

export function DriverNavMap({
  destLat,
  destLng,
  destAddress,
  title,
  autoStart = false,
  expanded,
  onExpandedChange,
}: Props) {
  const { t } = useI18n();
  const ref = useRef<HTMLDivElement>(null);
  const mapRef = useRef<any>(null);
  const routeLatLngsRef = useRef<Array<[number, number]> | null>(null);
  const viewModeRef = useRef<"street" | "overview">("street");
  const [error, setError] = useState("");
  const [warn, setWarn] = useState("");
  const [innerOpen, setInnerOpen] = useState(autoStart);
  const open = expanded !== undefined ? expanded : innerOpen;
  const setOpen = (v: boolean) => {
    if (onExpandedChange) onExpandedChange(v);
    else setInnerOpen(v);
  };
  const [pos, setPos] = useState<{ lat: number; lng: number } | null>(null);
  const [eta, setEta] = useState("");
  const [speedText, setSpeedText] = useState("");
  const [tileFail, setTileFail] = useState(false);
  const [mapReady, setMapReady] = useState(false);
  const [follow, setFollow] = useState(true);
  /** street=局部跟车放大；overview=显示整段路线 */
  const [viewMode, setViewMode] = useState<"street" | "overview">("street");
  const [native, setNative] = useState(false);
  const [mounted, setMounted] = useState(false);
  const followRef = useRef(true);
  followRef.current = follow;
  viewModeRef.current = viewMode;

  useEffect(() => {
    setMounted(true);
    setNative(isNativeApp());
  }, []);

  useEffect(() => {
    if (!open) {
      setMapReady(false);
      return;
    }
    const prev = document.body.style.overflow;
    document.body.style.overflow = "hidden";
    const id = window.setTimeout(() => setMapReady(true), 80);
    return () => {
      document.body.style.overflow = prev;
      window.clearTimeout(id);
    };
  }, [open]);

  // 切换局部/全局时立刻调整视野
  useEffect(() => {
    const map = mapRef.current;
    if (!map || !open) return;
    if (viewMode === "overview" && routeLatLngsRef.current && routeLatLngsRef.current.length >= 2) {
      try {
        const L = leafletGlobal();
        map.fitBounds(L.latLngBounds(routeLatLngsRef.current), { padding: [48, 48], maxZoom: 15 });
      } catch {
        /* ignore */
      }
      return;
    }
    if (viewMode === "street" && pos) {
      map.setView([pos.lat, pos.lng], STREET_ZOOM, { animate: true });
      setFollow(true);
    }
  }, [viewMode, open]); // eslint-disable-line react-hooks/exhaustive-deps -- only on mode change

  useEffect(() => {
    if (!open || !mapReady || !ref.current) return;
    let watchId = 0;
    let map: any;
    let meMarker: any;
    let routeLine: any;
    let cancelled = false;
    let lastRouteAt = 0;
    let lastRouteFrom: { lat: number; lng: number } | null = null;
    let lastPos: { lat: number; lng: number } | null = null;
    let heading = 0;
    let routeBusy = false;
    let resizeObs: ResizeObserver | null = null;

    (async () => {
      try {
        const L = await loadLeaflet();
        if (cancelled || !ref.current) return;
        const dest = destLat != null && destLng != null ? { lat: destLat, lng: destLng } : null;
        const center = dest && inVietnamBBox(dest.lat, dest.lng) ? [dest.lat, dest.lng] : [10.77, 106.7];

        const el = ref.current;
        el.style.width = "100%";
        el.style.height = "100%";

        // 默认近景缩放，不 fit 整段路线
        map = L.map(el, {
          preferCanvas: true,
          zoomControl: true,
          attributionControl: true,
          maxZoom: 19,
        }).setView(center, STREET_ZOOM);
        mapRef.current = map;
        attachBaseTiles(L, map, () => setTileFail(true));
        if (dest) {
          L.marker([dest.lat, dest.lng], {
            icon: L.divIcon({
              className: "",
              html: `<div style="background:#2563eb;color:#fff;padding:4px 8px;border-radius:8px;font-size:12px;font-weight:700;box-shadow:0 2px 8px rgba(0,0,0,.25);white-space:nowrap">${title}</div>`,
              iconSize: [1, 1],
              iconAnchor: [0, 0],
            }),
          }).addTo(map);
        }
        map.on("dragstart", () => setFollow(false));
        map.on("zoomstart", () => {
          // 用户手动缩放时退出强制跟车缩放，但仍可跟车平移
        });

        const makeArrowIcon = (deg: number) =>
          L.divIcon({
            className: "ants-nav-arrow-wrap",
            html: arrowIconHtml(deg),
            iconSize: [36, 36],
            iconAnchor: [18, 18],
          });

        const refreshSize = () => {
          try {
            map.invalidateSize({ animate: false });
          } catch {
            /* ignore */
          }
        };
        refreshSize();
        window.setTimeout(refreshSize, 100);
        window.setTimeout(refreshSize, 300);
        window.setTimeout(refreshSize, 600);
        if (typeof ResizeObserver !== "undefined") {
          resizeObs = new ResizeObserver(() => refreshSize());
          resizeObs.observe(el);
        }

        const applyRoute = (from: { lat: number; lng: number }, data: NavRouteData) => {
          const latlngs: Array<[number, number]> = data.coordinates?.length
            ? data.coordinates
            : [
                [from.lat, from.lng],
                [dest!.lat, dest!.lng],
              ];
          routeLatLngsRef.current = latlngs;
          if (routeLine) map.removeLayer(routeLine);
          routeLine = L.polyline(latlngs, { color: "#2563eb", weight: 7, opacity: 0.95 }).addTo(map);
          setWarn("");
          setEta(
            t("nav.eta", "距{dest}约 {km} 公里 · {min} 分钟（越南路况）")
              .replace("{dest}", title)
              .replace("{km}", String(data.distanceKm))
              .replace("{min}", String(data.durationMin))
          );
          // 仅在「全局」模式才 fit 整段；局部模式保持近景，不缩回全局
          if (viewModeRef.current === "overview") {
            try {
              map.fitBounds(L.latLngBounds(latlngs), { padding: [48, 48], maxZoom: 15 });
            } catch {
              /* ignore */
            }
          }
        };

        const drawRoute = async (from: { lat: number; lng: number }, to: { lat: number; lng: number }, force = false) => {
          const now = Date.now();
          const movedKm = lastRouteFrom ? haversineKm(lastRouteFrom, from) : 999;
          if (!force && routeBusy) return;
          if (!force && now - lastRouteAt < 12000 && movedKm < 0.12) return;

          if (!inVietnamBBox(from.lat, from.lng) || !inVietnamBBox(to.lat, to.lng)) {
            setWarn(t("nav.gps_vn", "当前定位不在越南境内，已只显示终点标记，请检查手机定位或到现场后再导航。"));
            setEta("");
            return;
          }

          if (haversineKm(from, to) > 800) {
            setWarn(t("nav.too_far", "起终点过远，已跳过路网规划，仅显示标记。"));
            setEta(t("nav.straight", "直线约 {km} 公里").replace("{km}", String(Math.round(haversineKm(from, to)))));
            return;
          }

          routeBusy = true;
          lastRouteAt = now;
          lastRouteFrom = from;
          try {
            const qs = `oLat=${from.lat}&oLng=${from.lng}&dLat=${to.lat}&dLng=${to.lng}`;
            const res = await apiFetch<NavRouteData>(`/api/geo/nav-route?${qs}`);
            if (cancelled) return;
            if (!res.ok || !res.data) {
              setWarn(t("nav.route_slow", "路网规划超时或不可用，已显示当前位置与终点。"));
              return;
            }
            applyRoute(from, res.data);
          } catch {
            setWarn(t("nav.route_slow", "路网规划超时或不可用，已显示当前位置与终点。"));
          } finally {
            routeBusy = false;
          }
        };

        const applyHere = (
          here: { lat: number; lng: number },
          speedKmh?: number | null,
          gpsHeading?: number | null
        ) => {
          setPos(here);
          setError("");
          if (speedKmh != null && Number.isFinite(speedKmh) && speedKmh >= 0) {
            setSpeedText(`${Math.round(speedKmh)} km/h`);
          }

          if (gpsHeading != null && Number.isFinite(gpsHeading) && (speedKmh == null || speedKmh >= 1)) {
            heading = ((gpsHeading % 360) + 360) % 360;
          } else if (lastPos && haversineKm(lastPos, here) > 0.008) {
            heading = bearingDeg(lastPos, here);
          }
          lastPos = here;

          if (!meMarker) {
            meMarker = L.marker([here.lat, here.lng], {
              icon: makeArrowIcon(heading),
              zIndexOffset: 1000,
            }).addTo(map);
            if (dest) void drawRoute(here, dest, true);
            map.setView([here.lat, here.lng], STREET_ZOOM);
            refreshSize();
          } else {
            meMarker.setLatLng([here.lat, here.lng]);
            meMarker.setIcon(makeArrowIcon(heading));
            if (followRef.current && viewModeRef.current === "street") {
              const z = speedKmh != null && speedKmh > 25 ? STREET_ZOOM_MOVING : STREET_ZOOM;
              map.setView([here.lat, here.lng], Math.max(map.getZoom(), z - 0.5), { animate: true });
              // 保持近景：若用户未切全局且缩放被拉太远，拉回街景
              if (map.getZoom() < 15) map.setZoom(STREET_ZOOM);
            } else if (followRef.current && viewModeRef.current === "overview") {
              map.panTo([here.lat, here.lng], { animate: true, duration: 0.35 });
            }
            if (dest) void drawRoute(here, dest, false);
          }
        };

        const nativeFallback = () => {
          const shell = (window as Window & { DriverShell?: { lastLocation?: () => { lat: number; lng: number } | null } }).DriverShell;
          const last = shell?.lastLocation?.();
          if (last && Number.isFinite(last.lat) && Number.isFinite(last.lng)) {
            applyHere({ lat: last.lat, lng: last.lng });
            setWarn(t("nav.native_fallback", "页内定位较慢，已使用 App 最近一次定位。"));
            return true;
          }
          return false;
        };

        if (!navigator.geolocation) {
          if (!nativeFallback()) setError(t("nav.no_geo", "当前浏览器不支持定位"));
          return;
        }
        let retries = 0;
        const onGeoError = (err: GeolocationPositionError) => {
          if (cancelled) return;
          if (retries < 2) {
            retries += 1;
            window.setTimeout(() => {
              if (cancelled) return;
              navigator.geolocation.getCurrentPosition(
                (p) =>
                  applyHere(
                    { lat: p.coords.latitude, lng: p.coords.longitude },
                    Number.isFinite(p.coords.speed) && p.coords.speed != null && p.coords.speed >= 0 ? p.coords.speed * 3.6 : null,
                    Number.isFinite(p.coords.heading) ? p.coords.heading : null
                  ),
                () => {
                  if (!nativeFallback()) {
                    setError(
                      t("nav.geo_fail_code", "定位失败（code {code}），请允许位置权限后重试").replace("{code}", String(err.code))
                    );
                  }
                },
                { enableHighAccuracy: true, maximumAge: 5000, timeout: 15000 }
              );
            }, 800);
            return;
          }
          if (!nativeFallback()) {
            setError(t("nav.geo_fail_code", "定位失败（code {code}），请允许位置权限后重试").replace("{code}", String(err.code)));
          }
        };
        watchId = navigator.geolocation.watchPosition(
          (p) =>
            applyHere(
              { lat: p.coords.latitude, lng: p.coords.longitude },
              Number.isFinite(p.coords.speed) && p.coords.speed != null && p.coords.speed >= 0 ? p.coords.speed * 3.6 : null,
              Number.isFinite(p.coords.heading) ? p.coords.heading : null
            ),
          onGeoError,
          { enableHighAccuracy: true, maximumAge: 3000, timeout: 15000 }
        );
      } catch {
        setError(t("nav.map_fail", "地图加载失败"));
      }
    })();

    return () => {
      cancelled = true;
      resizeObs?.disconnect();
      if (watchId) navigator.geolocation.clearWatch(watchId);
      if (map) map.remove();
      mapRef.current = null;
      routeLatLngsRef.current = null;
    };
  }, [open, mapReady, destLat, destLng, destAddress, title, t]);

  const gmaps = pos
    ? `https://www.google.com/maps/dir/?api=1&origin=${pos.lat},${pos.lng}&destination=${
        destLat != null && destLng != null ? `${destLat},${destLng}` : encodeURIComponent(destAddress)
      }&travelmode=driving`
    : `https://www.google.com/maps/dir/?api=1&destination=${
        destLat != null && destLng != null ? `${destLat},${destLng}` : encodeURIComponent(destAddress)
      }&travelmode=driving`;

  const openGoogleMaps = () => {
    Modal.confirm({
      title: t("nav.google_confirm_title", "打开谷歌地图？"),
      content: native
        ? t("nav.google_confirm_body_native", "将打开谷歌地图导航。ANTS App 后台仍会继续上报位置（通知栏可停止）。")
        : t(
            "nav.google_confirm_body",
            "跳转到谷歌地图后，本页位置上报会暂停。导航结束后请返回本页，上报会自动恢复。"
          ),
      okText: t("nav.google_confirm_ok", "仍要打开"),
      cancelText: t("action.cancel", "取消"),
      onOk: () => {
        window.open(gmaps, "_blank", "noopener,noreferrer");
      },
    });
  };

  const enterStreet = () => {
    setViewMode("street");
    setFollow(true);
    if (pos && mapRef.current) mapRef.current.setView([pos.lat, pos.lng], STREET_ZOOM, { animate: true });
  };

  const enterOverview = () => {
    setViewMode("overview");
    const map = mapRef.current;
    const line = routeLatLngsRef.current;
    if (map && line && line.length >= 2) {
      try {
        const L = leafletGlobal();
        map.fitBounds(L.latLngBounds(line), { padding: [48, 48], maxZoom: 15 });
      } catch {
        /* ignore */
      }
    }
  };

  const fullscreen =
    open && mounted
      ? createPortal(
          <div className="ants-nav-fullscreen" role="dialog" aria-modal="true">
            <div className="ants-nav-hud">
              <div className="ants-nav-hud-main">
                <Typography.Text strong style={{ color: "#fff", fontSize: 16 }}>
                  {t("nav.opening", "导航中：当前位置 → {dest}").replace("{dest}", title)}
                </Typography.Text>
                <Typography.Text style={{ color: "#bfdbfe", display: "block", marginTop: 4 }}>
                  {eta || t("nav.locating", "正在获取当前位置并规划到{dest}…").replace("{dest}", title)}
                </Typography.Text>
                {speedText ? (
                  <Typography.Text style={{ color: "#86efac", display: "block", marginTop: 2 }}>{speedText}</Typography.Text>
                ) : null}
              </div>
              <Space wrap>
                <Button size="small" type={viewMode === "street" ? "primary" : "default"} onClick={enterStreet}>
                  {t("nav.view_street", "局部路况")}
                </Button>
                <Button size="small" type={viewMode === "overview" ? "primary" : "default"} onClick={enterOverview}>
                  {t("nav.view_overview", "显示全局")}
                </Button>
                <Button
                  size="small"
                  type={follow ? "primary" : "default"}
                  onClick={() => {
                    setFollow(true);
                    if (viewMode === "street") enterStreet();
                    else if (pos && mapRef.current) mapRef.current.panTo([pos.lat, pos.lng]);
                  }}
                >
                  {t("nav.follow", "跟车")}
                </Button>
                <Button size="small" onClick={openGoogleMaps}>
                  {t("nav.google", "用谷歌地图打开")}
                </Button>
                <Button
                  size="small"
                  danger
                  onClick={() => {
                    setOpen(false);
                    setEta("");
                    setSpeedText("");
                    setViewMode("street");
                  }}
                >
                  {t("nav.collapse", "收起")}
                </Button>
              </Space>
            </div>
            {error ? <Alert type="warning" showIcon message={error} className="ants-nav-alert" /> : null}
            {warn ? <Alert type="info" showIcon message={warn} className="ants-nav-alert" /> : null}
            {tileFail ? (
              <Alert type="warning" showIcon message={t("track.tile_fail", "底图加载失败，已切换备用图层")} className="ants-nav-alert" />
            ) : null}
            <div className="ants-nav-map-wrap">
              <div ref={ref} className="ants-nav-map" />
            </div>
            <div className="ants-nav-footer">
              <Typography.Text style={{ color: "#e2e8f0", fontSize: 12 }}>
                {native
                  ? t("nav.report_tip_native", "ANTS App 后台持续上报位置；打开谷歌地图导航不会中断上报（可在通知栏停止）。")
                  : t("nav.report_tip", "页内导航可继续位置上报；跳到谷歌地图或切走浏览器后，上报会暂停，请尽快回到本页。")}
              </Typography.Text>
            </div>
          </div>,
          document.body
        )
      : null;

  return (
    <div style={{ marginTop: 12 }}>
      <Space wrap>
        <Button
          type="primary"
          onClick={() => {
            setError("");
            setWarn("");
            setTileFail(false);
            setFollow(true);
            setViewMode("street");
            setOpen(true);
          }}
        >
          {t("nav.start_fullscreen", "全屏导航到{dest}").replace("{dest}", title)}
        </Button>
        <Button onClick={openGoogleMaps} style={{ background: "#0ea5e9", borderColor: "#0ea5e9", color: "#fff" }}>
          {t("nav.google", "用谷歌地图打开")}
        </Button>
      </Space>
      {fullscreen}
    </div>
  );
}
