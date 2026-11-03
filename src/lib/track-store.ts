import { OrderStatus } from "@prisma/client";
import { prisma } from "./prisma";
import { historyTrailPolyline, navRouteCached, routePolyline, validVnCoord } from "./geo";
import { ensureOrderCoords } from "./order-geo";
import { TRACK_START_STAGES, cleanRecordedAt, cleanSpeed, cleanStatusText, shareOnForStatus, trackFreshness, validCoord } from "./track";

const OPEN_STATUSES: OrderStatus[] = [OrderStatus.PENDING_EXECUTION, OrderStatus.IN_TRANSIT, OrderStatus.MATCHED];
const ACTIVE_STAGES = [...TRACK_START_STAGES];

/** 关掉历史误开的上报：未点前往提货 / 已结束状态 */
export async function cleanupStaleTrackShare(userId: string) {
  await prisma.order.updateMany({
    where: {
      trackShareOn: true,
      OR: [{ assignedToUserId: userId }, { assignedToUserId: null, acceptedByUserId: userId }],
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
    data: { trackShareOn: false },
  });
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

export async function saveTrackReports(
  userId: string,
  reports: Array<{ orderId?: unknown; lat?: unknown; lng?: unknown; speedKmh?: unknown; statusText?: unknown; recordedAt?: unknown }>
) {
  let saved = 0;
  const rejected: string[] = [];
  for (const report of reports.slice(0, 50)) {
    const orderId = String(report.orderId || "");
    const coord = validCoord(report.lat, report.lng);
    const recordedAt = cleanRecordedAt(report.recordedAt);
    if (!orderId || !coord || !recordedAt) {
      rejected.push(orderId || "bad-point");
      continue;
    }
    const order = await prisma.order.findUnique({
      where: { id: orderId },
      select: { id: true, status: true, trackShareOn: true, driverStage: true, acceptedByUserId: true, assignedToUserId: true },
    });
    const owner = order?.assignedToUserId || order?.acceptedByUserId;
    const stageOk = !!order?.driverStage && ([...ACTIVE_STAGES, "issue"] as string[]).includes(order.driverStage);
    if (!order || owner !== userId || !order.trackShareOn || !shareOnForStatus(order.status) || !stageOk) {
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
  }
  return { saved, rejected };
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
    const coord = validCoord(report.lat, report.lng);
    const recordedAt = cleanRecordedAt(report.recordedAt);
    if (reportOrderId !== orderId || !coord || !recordedAt) {
      rejected.push(reportOrderId || "bad-point");
      continue;
    }
    const order = await prisma.order.findUnique({
      where: { id: orderId },
      select: { id: true, status: true, trackShareOn: true, driverStage: true },
    });
    const stageOk = !!order?.driverStage && ([...ACTIVE_STAGES, "issue"] as string[]).includes(order.driverStage);
    if (!order || !order.trackShareOn || !shareOnForStatus(order.status) || !stageOk) {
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
  const latest = points[points.length - 1] || null;
  const shareOn = !!order.trackShareOn && shareOnForStatus(order.status);
  const origin = order.originLat != null && order.originLng != null ? { lat: order.originLat, lng: order.originLng } : null;
  const dest = order.destLat != null && order.destLng != null ? { lat: order.destLat, lng: order.destLng } : null;
  const ended = ENDED_FOR_ETA.includes(order.status) || order.driverStage === "delivered";
  const beforePickup = !order.driverStage || order.driverStage === "going_pickup";
  const target = beforePickup ? origin : dest;
  const vehicle = latest && validVnCoord(latest.lat, latest.lng) ? { lat: latest.lat, lng: latest.lng } : null;

  const [navPolyline, trail, remaining] = await Promise.all([
    origin && dest ? routePolyline(origin, dest) : Promise.resolve(null),
    historyTrailPolyline(points.map((p) => ({ lat: p.lat, lng: p.lng }))),
    !ended && vehicle && target ? navRouteCached(vehicle, target) : Promise.resolve(null),
  ]);
  const remainingRoute = remaining && !("error" in remaining) ? remaining : null;

  let eta: TrackEta | null = null;
  if (!ended && remainingRoute && latest) {
    const base = Math.max(Date.now(), latest.recordedAt.getTime());
    const etaMs = base + remainingRoute.durationMin * 60000;
    const legMin = beforePickup ? order.routeDurationMin : null;
    eta = {
      target: beforePickup ? "pickup" : "dest",
      basis: "live",
      remainingKm: remainingRoute.distanceKm,
      remainingMin: remainingRoute.durationMin,
      etaAt: new Date(etaMs).toISOString(),
      destEtaAt: beforePickup ? (legMin ? new Date(etaMs + legMin * 60000).toISOString() : null) : new Date(etaMs).toISOString(),
      source: remainingRoute.source === "straight" ? "straight" : "osrm",
    };
  } else if (!ended && order.routeDurationMin) {
    const start = beforePickup ? Math.max(Date.now(), order.pickupAt.getTime()) : Date.now();
    eta = {
      target: "dest",
      basis: "plan",
      remainingKm: order.routeDistanceKm,
      remainingMin: order.routeDurationMin,
      etaAt: new Date(start + order.routeDurationMin * 60000).toISOString(),
      destEtaAt: new Date(start + order.routeDurationMin * 60000).toISOString(),
      source: "plan",
    };
  }

  const pickupText = [order.originAddress, order.originCity, order.originProvince].filter(Boolean).join(", ");
  const deliveryText = [order.destAddress, order.destCity, order.destProvince].filter(Boolean).join(", ");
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
    latest: latest
      ? { ...latest, recordedAt: latest.recordedAt.toISOString(), speedKmh: latest.speedKmh }
      : null,
    points: points.map((point) => ({ ...point, recordedAt: point.recordedAt.toISOString() })),
  };
}
