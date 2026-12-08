import { OrderStatus } from "@prisma/client";
import { prisma } from "./prisma";
import {
  angleDiffDeg,
  bearingDeg,
  blendDurationMin,
  haversineKm,
  historyTrailPolyline,
  navRouteCached,
  routePolyline,
  truckDurationMin,
  validVnCoord,
} from "./geo";
import { ensureOrderCoords } from "./order-geo";
import { TRACK_START_STAGES, cleanRecordedAt, cleanSpeed, cleanStatusText, shareOnForStatus, trackFreshness } from "./track";

const OPEN_STATUSES: OrderStatus[] = [OrderStatus.PENDING_EXECUTION, OrderStatus.IN_TRANSIT, OrderStatus.MATCHED];
const ACTIVE_STAGES = [...TRACK_START_STAGES];
export const TRACK_SHARE_MAX_MS = 3 * 24 * 60 * 60 * 1000;

/** 关掉历史误开的上报：未点前往提货 / 已结束状态 / 超过 3 天 */
export async function cleanupStaleTrackShare(userId?: string) {
  const ownerFilter = userId
    ? { OR: [{ assignedToUserId: userId }, { assignedToUserId: null, acceptedByUserId: userId }] }
    : {};
  await prisma.order.updateMany({
    where: {
      trackShareOn: true,
      ...ownerFilter,
      AND: [
        {
          OR: [
            { status: { notIn: OPEN_STATUSES } },
            { driverStage: null },
            { driverStage: { notIn: [...ACTIVE_STAGES, "issue"] } },
          ],
        },
      ],
    },
    data: { trackShareOn: false, trackShareStartedAt: null },
  });

  const expired = await prisma.order.findMany({
    where: {
      trackShareOn: true,
      ...ownerFilter,
      trackShareStartedAt: { lt: new Date(Date.now() - TRACK_SHARE_MAX_MS) },
    },
    select: { id: true, status: true },
    take: 100,
  });
  for (const row of expired) {
    await prisma.order.update({
      where: { id: row.id },
      data: {
        trackShareOn: false,
        statusLogs: {
          create: {
            fromStatus: row.status,
            toStatus: row.status,
            note: "轨迹上报超 3 天自动结束",
          },
        },
      },
    });
  }
}

/** 仅「前往提货」及之后履约节点，且 trackShareOn，才出现在顶部横幅 */
export async function activeTrackOrders(userId: string) {
  await cleanupStaleTrackShare(userId);
  return prisma.order.findMany({
    where: {
      trackShareOn: true,
      status: { in: OPEN_STATUSES },
      driverStage: { in: [...ACTIVE_STAGES, "issue"] },
      OR: [{ assignedToUserId: userId }, { assignedToUserId: null, acceptedByUserId: userId }],
    },
    select: { id: true, orderNo: true, status: true, driverStage: true },
    orderBy: { updatedAt: "desc" },
    take: 20,
  });
}

/** 与上一点相比折算车速超过 140km/h（且跳距 >2km）视为另一台设备或定位漂移 */
async function impossibleJump(orderId: string, coord: { lat: number; lng: number }, recordedAt: Date) {
  const prev = await prisma.orderTrackPoint.findFirst({
    where: { orderId, recordedAt: { lte: recordedAt } },
    orderBy: { recordedAt: "desc" },
    select: { lat: true, lng: true, recordedAt: true },
  });
  if (!prev) return false;
  const km = haversineKm(prev, coord);
  if (km <= 2) return false;
  const gapMs = recordedAt.getTime() - prev.recordedAt.getTime();
  // 间隔过长时放行，避免一个错点把之后的真实点全部挡住
  if (gapMs > 10 * 60000) return false;
  const hours = Math.max(gapMs / 3600000, 1 / 3600);
  return km / hours > 140;
}

function dropImpossibleJumps<T extends { lat: number; lng: number; recordedAt: Date }>(points: T[]): T[] {
  const out: T[] = [];
  for (const p of points) {
    const prev = out[out.length - 1];
    if (prev) {
      const km = haversineKm(prev, p);
      const gapMs = p.recordedAt.getTime() - prev.recordedAt.getTime();
      if (km > 2 && gapMs <= 10 * 60000 && km / Math.max(gapMs / 3600000, 1 / 3600) > 140) continue;
    }
    out.push(p);
  }
  return out;
}

export async function saveTrackReports(
  userId: string,
  reports: Array<{ orderId?: unknown; lat?: unknown; lng?: unknown; speedKmh?: unknown; statusText?: unknown; recordedAt?: unknown }>
) {
  let saved = 0;
  const rejected: string[] = [];
  for (const report of reports.slice(0, 50)) {
    const orderId = String(report.orderId || "");
    const coord = validVnCoord(report.lat, report.lng);
    const recordedAt = cleanRecordedAt(report.recordedAt);
    if (!orderId || !coord || !recordedAt) {
      rejected.push(orderId || "outside-vn");
      continue;
    }
    const order = await prisma.order.findUnique({
      where: { id: orderId },
      select: {
        id: true,
        status: true,
        trackShareOn: true,
        trackShareStartedAt: true,
        driverStage: true,
        acceptedByUserId: true,
        assignedToUserId: true,
      },
    });
    const owner = order?.assignedToUserId || order?.acceptedByUserId;
    const stageOk = !!order?.driverStage && ([...ACTIVE_STAGES, "issue"] as string[]).includes(order.driverStage);
    if (!order || owner !== userId || !order.trackShareOn || !shareOnForStatus(order.status) || !stageOk) {
      rejected.push(orderId);
      continue;
    }
    if (order.trackShareStartedAt && Date.now() - order.trackShareStartedAt.getTime() > TRACK_SHARE_MAX_MS) {
      await prisma.order.update({
        where: { id: orderId },
        data: {
          trackShareOn: false,
          statusLogs: { create: { fromStatus: order.status, toStatus: order.status, note: "轨迹上报超 3 天自动结束" } },
        },
      });
      rejected.push(orderId);
      continue;
    }
    const duplicate = await prisma.orderTrackPoint.findFirst({
      where: {
        orderId,
        recordedAt: { gte: new Date(recordedAt.getTime() - 5000), lte: new Date(recordedAt.getTime() + 5000) },
      },
      select: { id: true },
    });
    if (duplicate) continue;
    if (await impossibleJump(orderId, coord, recordedAt)) {
      rejected.push(orderId);
      continue;
    }
    await prisma.orderTrackPoint.create({
      data: {
        orderId,
        lat: coord.lat,
        lng: coord.lng,
        speedKmh: cleanSpeed(report.speedKmh),
        statusText: cleanStatusText(report.statusText),
        recordedAt,
      },
    });
    saved += 1;
    await maybeAutoPickAfterReport(orderId, coord).catch(() => undefined);
  }
  return { saved, rejected };
}

const PICKUP_GEOFENCE_KM = 0.5;
const PICKUP_AUTO_PICK_MS = 2 * 60 * 60 * 1000;
const HEADING_TO_DEST_MAX_DEG = 70;

/** 提货点 500m 内满 2 小时，且近期行驶朝向送货点 → 系统自动已提货（无需照片） */
export async function maybeAutoPickAfterReport(orderId: string, here: { lat: number; lng: number }) {
  const order = await prisma.order.findUnique({
    where: { id: orderId },
    select: {
      id: true,
      status: true,
      driverStage: true,
      pickupNearSince: true,
      originLat: true,
      originLng: true,
      destLat: true,
      destLng: true,
    },
  });
  if (!order) return false;
  if (order.status !== OrderStatus.PENDING_EXECUTION && order.status !== OrderStatus.MATCHED) return false;
  if (order.driverStage !== "going_pickup" && order.driverStage !== "issue") return false;
  if (order.originLat == null || order.originLng == null || order.destLat == null || order.destLng == null) return false;

  const origin = { lat: order.originLat, lng: order.originLng };
  const dest = { lat: order.destLat, lng: order.destLng };
  const nearPickup = haversineKm(here, origin) <= PICKUP_GEOFENCE_KM;

  if (!nearPickup) {
    if (order.pickupNearSince) {
      await prisma.order.update({ where: { id: orderId }, data: { pickupNearSince: null } });
    }
    return false;
  }

  if (!order.pickupNearSince) {
    await prisma.order.update({ where: { id: orderId }, data: { pickupNearSince: new Date() } });
    return false;
  }

  if (Date.now() - order.pickupNearSince.getTime() < PICKUP_AUTO_PICK_MS) return false;

  const recent = await prisma.orderTrackPoint.findMany({
    where: { orderId, recordedAt: { gte: new Date(Date.now() - 20 * 60000) } },
    orderBy: { recordedAt: "asc" },
    take: 40,
    select: { lat: true, lng: true },
  });
  if (recent.length < 2) return false;
  const from = recent[0];
  const to = recent[recent.length - 1];
  if (haversineKm(from, to) < 0.08) return false; // 近 20 分钟几乎没动，不算「往送货走」
  const moveBearing = bearingDeg(from, to);
  const toDestBearing = bearingDeg(here, dest);
  if (angleDiffDeg(moveBearing, toDestBearing) > HEADING_TO_DEST_MAX_DEG) return false;

  const { setDriverStage } = await import("./market");
  await setDriverStage(orderId, null, "picked", undefined, { systemAuto: true });
  return true;
}

/** cron：扫描围栏超时候选（补漏未走上报路径的情况） */
export async function sweepAutoPickCandidates() {
  const cutoff = new Date(Date.now() - PICKUP_AUTO_PICK_MS);
  const rows = await prisma.order.findMany({
    where: {
      status: { in: [OrderStatus.PENDING_EXECUTION, OrderStatus.MATCHED] },
      driverStage: { in: ["going_pickup", "issue"] },
      pickupNearSince: { lte: cutoff },
      originLat: { not: null },
      destLat: { not: null },
    },
    select: { id: true },
    take: 50,
  });
  for (const row of rows) {
    const latest = await prisma.orderTrackPoint.findFirst({
      where: { orderId: row.id },
      orderBy: { recordedAt: "desc" },
      select: { lat: true, lng: true },
    });
    if (!latest) continue;
    await maybeAutoPickAfterReport(row.id, latest).catch(() => undefined);
  }
}

/** 外勤跟踪链接：仅允许写入该 token 对应订单 */
export async function saveCrewTrackReports(
  orderId: string,
  reports: Array<{ orderId?: unknown; lat?: unknown; lng?: unknown; speedKmh?: unknown; statusText?: unknown; recordedAt?: unknown }>
) {
  let saved = 0;
  const rejected: string[] = [];
  for (const report of reports.slice(0, 50)) {
    const reportOrderId = String(report.orderId || orderId);
    const coord = validVnCoord(report.lat, report.lng);
    const recordedAt = cleanRecordedAt(report.recordedAt);
    if (reportOrderId !== orderId || !coord || !recordedAt) {
      rejected.push(reportOrderId || "outside-vn");
      continue;
    }
    const order = await prisma.order.findUnique({
      where: { id: orderId },
      select: { id: true, status: true, trackShareOn: true, trackShareStartedAt: true, driverStage: true },
    });
    const stageOk = !!order?.driverStage && ([...ACTIVE_STAGES, "issue"] as string[]).includes(order.driverStage);
    if (!order || !order.trackShareOn || !shareOnForStatus(order.status) || !stageOk) {
      rejected.push(orderId);
      continue;
    }
    if (order.trackShareStartedAt && Date.now() - order.trackShareStartedAt.getTime() > TRACK_SHARE_MAX_MS) {
      await prisma.order.update({
        where: { id: orderId },
        data: {
          trackShareOn: false,
          statusLogs: { create: { fromStatus: order.status, toStatus: order.status, note: "轨迹上报超 3 天自动结束" } },
        },
      });
      rejected.push(orderId);
      continue;
    }
    const duplicate = await prisma.orderTrackPoint.findFirst({
      where: {
        orderId,
        recordedAt: { gte: new Date(recordedAt.getTime() - 5000), lte: new Date(recordedAt.getTime() + 5000) },
      },
      select: { id: true },
    });
    if (duplicate) continue;
    if (await impossibleJump(orderId, coord, recordedAt)) {
      rejected.push(orderId);
      continue;
    }
    await prisma.orderTrackPoint.create({
      data: {
        orderId,
        lat: coord.lat,
        lng: coord.lng,
        speedKmh: cleanSpeed(report.speedKmh),
        statusText: cleanStatusText(report.statusText),
        recordedAt,
      },
    });
    saved += 1;
    await maybeAutoPickAfterReport(orderId, coord).catch(() => undefined);
  }
  return { saved, rejected };
}

const ENDED_FOR_ETA = ["DELIVERED", "COMPLETED", "CANCELLED", "SETTLED", "CLOSED"];

function withTimeout<T>(p: Promise<T>, ms: number): Promise<T | null> {
  return Promise.race([p.catch(() => null), new Promise<null>((resolve) => setTimeout(() => resolve(null), ms))]);
}

export type TrackEta = {
  target: "pickup" | "dest";
  basis: "live" | "plan";
  remainingKm: number | null;
  remainingMin: number | null;
  etaAt: string | null;
  destEtaAt: string | null;
  source: string;
};

export async function readOrderTrack(orderId: string) {
  let order = await prisma.order.findUnique({
    where: { id: orderId },
    select: {
      id: true,
      orderNo: true,
      status: true,
      trackShareOn: true,
      driverStage: true,
      pickupAddress: true,
      deliveryAddress: true,
      originLat: true,
      originLng: true,
      destLat: true,
      destLng: true,
      originAddress: true,
      originCity: true,
      originProvince: true,
      destAddress: true,
      destCity: true,
      destProvince: true,
      routeDistanceKm: true,
      routeDurationMin: true,
      pickupAt: true,
    },
  });
  if (!order) return null;
  if (order.originLat == null || order.destLat == null) {
    const filled = await withTimeout(ensureOrderCoords(orderId), 9000);
    if (filled) {
      order = {
        ...order,
        originLat: filled.origin?.lat ?? order.originLat,
        originLng: filled.origin?.lng ?? order.originLng,
        destLat: filled.dest?.lat ?? order.destLat,
        destLng: filled.dest?.lng ?? order.destLng,
      };
    }
  }
  const points = await prisma.orderTrackPoint.findMany({
    where: { orderId },
    orderBy: { recordedAt: "desc" },
    take: 500,
    select: { lat: true, lng: true, speedKmh: true, statusText: true, recordedAt: true },
  });
  points.reverse();
  const plausible = dropImpossibleJumps(points);
  const latest = plausible[plausible.length - 1] || null;
  const shareOn = !!order.trackShareOn && shareOnForStatus(order.status);
  const origin = order.originLat != null && order.originLng != null ? { lat: order.originLat, lng: order.originLng } : null;
  const dest = order.destLat != null && order.destLng != null ? { lat: order.destLat, lng: order.destLng } : null;
  const ended = ENDED_FOR_ETA.includes(order.status) || order.driverStage === "delivered";
  // 待执行/已接单：ETA 目标为提货点；运输中及之后为目标地（按当前位置实时重算）
  const stillBeforePickup = order.status === OrderStatus.PENDING_EXECUTION || order.status === OrderStatus.MATCHED;
  const target = stillBeforePickup ? origin : dest;
  const vehicle = latest && validVnCoord(latest.lat, latest.lng) ? { lat: latest.lat, lng: latest.lng } : null;

  const [navPolyline, trail, remaining, legAfterPickup] = await Promise.all([
    origin && dest ? routePolyline(origin, dest) : Promise.resolve(null),
    historyTrailPolyline(plausible.map((p) => ({ lat: p.lat, lng: p.lng }))),
    !ended && vehicle && target ? navRouteCached(vehicle, target) : Promise.resolve(null),
    !ended && stillBeforePickup && origin && dest ? navRouteCached(origin, dest) : Promise.resolve(null),
  ]);
  const remainingRoute = remaining && !("error" in remaining) ? remaining : null;
  const legRoute = legAfterPickup && !("error" in legAfterPickup) ? legAfterPickup : null;

  let eta: TrackEta | null = null;
  if (!ended && remainingRoute && latest) {
    const speed = latest.speedKmh;
    const remainMin = blendDurationMin(remainingRoute.distanceKm, remainingRoute.durationMin, speed);
    const base = Math.max(Date.now(), latest.recordedAt.getTime());
    const etaMs = base + remainMin * 60000;
    const legMin = stillBeforePickup
      ? legRoute
        ? blendDurationMin(legRoute.distanceKm, legRoute.durationMin, speed)
        : order.routeDistanceKm
          ? truckDurationMin(order.routeDistanceKm)
          : null
      : null;
    eta = {
      target: stillBeforePickup ? "pickup" : "dest",
      basis: "live",
      remainingKm: remainingRoute.distanceKm,
      remainingMin: remainMin,
      etaAt: new Date(etaMs).toISOString(),
      destEtaAt: stillBeforePickup ? (legMin != null ? new Date(etaMs + legMin * 60000).toISOString() : null) : new Date(etaMs).toISOString(),
      source: remainingRoute.source === "straight" || remainingRoute.source === "cache" ? remainingRoute.source : "osrm",
    };
  } else if (!ended && vehicle && target) {
    // 有车位置但路网失败：按当前位置直线估算，禁止回退成接单时整段计划里程
    const km = Math.round(haversineKm(vehicle, target) * 1.3 * 10) / 10;
    const remainMin = blendDurationMin(km, truckDurationMin(km), latest?.speedKmh);
    const etaMs = Date.now() + remainMin * 60000;
    const legKm = stillBeforePickup && origin && dest ? Math.round(haversineKm(origin, dest) * 1.3 * 10) / 10 : null;
    const legMin = legKm != null ? truckDurationMin(legKm) : null;
    eta = {
      target: stillBeforePickup ? "pickup" : "dest",
      basis: "live",
      remainingKm: km,
      remainingMin: remainMin,
      etaAt: new Date(etaMs).toISOString(),
      destEtaAt: stillBeforePickup && legMin != null ? new Date(etaMs + legMin * 60000).toISOString() : new Date(etaMs).toISOString(),
      source: "straight",
    };
  } else if (!ended && order.routeDistanceKm) {
    // 尚无有效定位：仅作计划兜底，并标明 basis=plan
    const start = Date.now();
    const planMin = truckDurationMin(order.routeDistanceKm);
    eta = {
      target: stillBeforePickup ? "pickup" : "dest",
      basis: "plan",
      remainingKm: order.routeDistanceKm,
      remainingMin: planMin,
      etaAt: new Date(start + planMin * 60000).toISOString(),
      destEtaAt: new Date(start + planMin * 60000).toISOString(),
      source: "plan",
    };
  }

  const pickupText = [order.originAddress, order.originCity, order.originProvince].filter(Boolean).join(", ");
  const deliveryText = [order.destAddress, order.destCity, order.destProvince].filter(Boolean).join(", ");
  const vnCount = plausible.filter((p) => !!validVnCoord(p.lat, p.lng)).length;
  return {
    orderNo: order.orderNo,
    status: order.status,
    shareOn,
    driverStage: order.driverStage,
    freshness: trackFreshness(order.status, shareOn, latest?.recordedAt || null),
    pickupAddress: pickupText || order.pickupAddress,
    deliveryAddress: deliveryText || order.deliveryAddress,
    originLabel: order.originAddress || order.originCity || order.pickupAddress,
    destLabel: order.destAddress || order.destCity || order.deliveryAddress,
    origin,
    dest,
    navPolyline,
    navSource: navPolyline?.length ? "osrm" : null,
    remainingPolyline: remainingRoute && remainingRoute.source !== "straight" ? remainingRoute.coordinates : null,
    eta,
    historyPolyline: trail?.line || null,
    historySource: trail?.source || null,
    pointStats: { total: plausible.length, vn: vnCount },
    latest: latest
      ? { ...latest, recordedAt: latest.recordedAt.toISOString(), speedKmh: latest.speedKmh }
      : null,
    points: plausible.map((point) => ({
      ...point,
      recordedAt: point.recordedAt.toISOString(),
      inVn: !!validVnCoord(point.lat, point.lng),
    })),
  };
}

/** 管理端：删除境外历史轨迹点（不参与画线的脏数据） */
export async function purgeNonVnTrackPoints(orderId: string) {
  const rows = await prisma.orderTrackPoint.findMany({
    where: { orderId },
    select: { id: true, lat: true, lng: true },
  });
  const ids = rows.filter((r) => !validVnCoord(r.lat, r.lng)).map((r) => r.id);
  if (!ids.length) return { deleted: 0 };
  await prisma.orderTrackPoint.deleteMany({ where: { id: { in: ids } } });
  return { deleted: ids.length };
}
