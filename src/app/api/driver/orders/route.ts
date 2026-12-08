import { NextRequest } from "next/server";
import { MatchPath, OrderStatus, Prisma } from "@prisma/client";
import { getSession, requireCarrier } from "@/lib/auth";
import { prisma } from "@/lib/prisma";
import { jsonFail, jsonOk } from "@/lib/api";
import { stripCarrierSubPrices } from "@/lib/carrier-access";
import { serializeMoney } from "@/lib/money";
import { sweepDeadlines } from "@/lib/market";
import { scoreRouteFit } from "@/lib/route-score";

export async function GET(req: NextRequest) {
  const user = await getSession();
  if (!requireCarrier(user)) return jsonFail("未登录或无权限", 401);
  await sweepDeadlines();
  const scope = req.nextUrl.searchParams.get("scope");
  const dbUser = await prisma.user.findUnique({ where: { id: user!.id } });
  const isSub = dbUser?.role === "CARRIER_SUB";
  const executing = [OrderStatus.PENDING_EXECUTION, OrderStatus.IN_TRANSIT, OrderStatus.MATCHED, OrderStatus.DELIVERED];
  const crewStatuses = [
    ...executing,
    OrderStatus.COMPLETED,
    OrderStatus.CANCELLED,
    OrderStatus.FAILED,
    OrderStatus.REJECTED,
  ];

  let where: Prisma.OrderWhereInput;
  if (scope === "tasks" || (isSub && (scope === "mine" || scope === "crew"))) {
    // 子账号：只看分配给自己的任务（含已完成/已取消，便于 Tab 分流）
    where = {
      assignedToUserId: user!.id,
      ...(scope === "tasks" || scope === "crew" ? { status: { in: crewStatuses } } : {}),
    };
  } else if (scope === "mine") {
    where = {
      OR: [
        { acceptedByUserId: user!.id },
        { assignedToUserId: user!.id },
        { carrierBids: { some: { bidderUserId: user!.id } } },
      ],
    };
  } else {
    // 货源大厅：子账号不可见
    if (isSub) return jsonOk([]);
    where = {
      status: { in: [OrderStatus.OPEN, OrderStatus.BIDDING] },
      matchPath: { in: [MatchPath.A, MatchPath.B] },
      NOT: { carrierBids: { some: { bidderUserId: user!.id } } },
    };
  }

  const [orders, caps] = await Promise.all([
    prisma.order.findMany({
      where,
      include: {
        carrierBids: isSub ? { where: { bidderUserId: user!.id } } : true,
        assignedTo: { select: { id: true, displayName: true, username: true } },
      },
      orderBy: { createdAt: "desc" },
      take: scope === "mine" || scope === "tasks" || scope === "crew" ? 200 : 80,
    }),
    !scope && !isSub ? prisma.capacity.findMany({ where: { publisherUserId: user!.id, status: "OPEN" }, take: 20 }) : Promise.resolve([]),
  ]);

  return jsonOk(
    orders.map((o) => {
      const view = serializeMoney(o as unknown as Record<string, unknown>);
      const mine = o.carrierBids.find((bid) => bid.bidderUserId === user!.id);
      view.myBidPriceVnd = mine ? mine.priceVnd.toString() : null;
      view.carrierBids = o.carrierBids.map((b) => ({ ...b, priceVnd: b.priceVnd.toString() }));
      view.assignedToName = o.assignedTo?.displayName || o.assignedTo?.username || null;
      view.assignedToUserId = o.assignedToUserId;
      if (!scope && caps.length) {
        let best: { score: number; reason: string } | null = null;
        for (const cap of caps) {
          const fit = scoreRouteFit({
            orderOrigin: o.originLat != null && o.originLng != null ? { lat: o.originLat, lng: o.originLng } : null,
            orderDest: o.destLat != null && o.destLng != null ? { lat: o.destLat, lng: o.destLng } : null,
            pickupAt: o.pickupAt,
            vehicleType: o.vehicleType,
            weightTons: o.weightTons,
            cargoType: o.cargoType,
            capLocation: cap.locationLat != null && cap.locationLng != null ? { lat: cap.locationLat, lng: cap.locationLng } : null,
            capDest: cap.destLat != null && cap.destLng != null ? { lat: cap.destLat, lng: cap.destLng } : null,
            availableFrom: cap.availableFrom,
            availableTo: cap.availableTo,
            capVehicleType: cap.vehicleType,
            loadTons: cap.loadTons,
            cargoTypes: cap.cargoTypes,
            airportOk: cap.airportOk,
            portOk: cap.portOk,
          });
          if (fit && (!best || fit.score > best.score)) best = { score: fit.score, reason: fit.reason };
        }
        view.bestScore = best?.score ?? 0;
        view.scoreReason = best?.reason ?? null;
      }
      return isSub ? stripCarrierSubPrices(view) : view;
    })
  );
}
