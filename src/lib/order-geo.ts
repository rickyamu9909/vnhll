import { prisma } from "./prisma";
import { geocodeAddress, routeEstimate, type Coord } from "./geo";

const inflight = new Map<string, Promise<{ origin: Coord | null; dest: Coord | null }>>();

/** 订单缺起讫坐标时按地址分级解析并回写，同时补路线估算；任意状态可调用 */
export function ensureOrderCoords(orderId: string) {
  const running = inflight.get(orderId);
  if (running) return running;
  const job = (async () => {
    const order = await prisma.order.findUnique({
      where: { id: orderId },
      select: {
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
        routeSource: true,
      },
    });
    if (!order) return { origin: null, dest: null };
    let origin = order.originLat != null && order.originLng != null ? { lat: order.originLat, lng: order.originLng } : null;
    let dest = order.destLat != null && order.destLng != null ? { lat: order.destLat, lng: order.destLng } : null;
    const data: Record<string, unknown> = {};
    if (!origin) {
      origin = await geocodeAddress({ address: order.originAddress, ward: order.originCity, province: order.originProvince });
      if (origin) Object.assign(data, { originLat: origin.lat, originLng: origin.lng });
    }
    if (!dest) {
      dest = await geocodeAddress({ address: order.destAddress, ward: order.destCity, province: order.destProvince });
      if (dest) Object.assign(data, { destLat: dest.lat, destLng: dest.lng });
    }
    if (origin && dest && (Object.keys(data).length || order.routeSource !== "osrm")) {
      const route = await routeEstimate(origin, dest);
      Object.assign(data, { routeDistanceKm: route.distanceKm, routeDurationMin: route.durationMin, routeSource: route.source });
    }
    if (Object.keys(data).length) await prisma.order.update({ where: { id: orderId }, data });
    return { origin, dest };
  })().finally(() => inflight.delete(orderId));
  inflight.set(orderId, job);
  return job;
}
