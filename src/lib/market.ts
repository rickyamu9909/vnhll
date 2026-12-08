import {
  CargoType,
  MatchPath,
  NegotiationStatus,
  OrderStatus,
  PackagingType,
  Prisma,
  VehicleType,
} from "@prisma/client";
import { prisma } from "./prisma";
import { calcByBps, serializeMoney, toBigIntMoney } from "./money";
import { genOrderNo } from "./order";
import { assertOrderRegion } from "./regions";
import { geocode, geocodeAddress, routeEstimate, validVnCoord } from "./geo";
import { ensureOrderCoords } from "./order-geo";
import { volumeFromItems } from "./order-form";
import { scoreRouteFit, SUGGEST_MIN_SCORE } from "./route-score";
import { DRIVER_ISSUE, DRIVER_STAGES } from "./stages";
import { shareOnForStatus, stageEnablesTracking } from "./track";
import { capacityMatchBlock, placeById, placeFromText } from "./places";
import { canHardCancelStatus, canReleaseBeforePickup } from "./market-client";
import { cleanupStaleTrackShare } from "./track-store";

export { parseProofPhotos } from "./proof-photos";
export { canCustomerCancel, canHardCancelStatus, canReleaseBeforePickup } from "./market-client";

export type CargoItemInput = {
  lengthCm: number;
  widthCm: number;
  heightCm: number;
  quantity: number;
};

export async function getConfig() {
  return prisma.systemConfig.upsert({
    where: { id: "default" },
    create: { id: "default" },
    update: {},
  });
}

export async function logOp(actorId: string | null, action: string, targetType: string, targetId: string | null, note?: string) {
  await prisma.operationLog.create({
    data: { actorId, action, targetType, targetId, note: note || null },
  });
}

export async function notify(userId: string, title: string, body: string, meta?: { suggestId?: string; negId?: string; href?: string }) {
  const tags = [
    meta?.suggestId ? `#suggest:${meta.suggestId}` : "",
    meta?.negId ? `#neg:${meta.negId}` : "",
    meta?.href ? `#href:${meta.href}` : "",
  ]
    .filter(Boolean)
    .join(" ");
  await prisma.notification.create({
    data: { userId, title, body: tags ? `${body}\n${tags}` : body },
  });
}

function addHours(base: Date, hours: number) {
  return new Date(base.getTime() + hours * 3600 * 1000);
}

function addMinutes(base: Date, minutes: number) {
  return new Date(base.getTime() + minutes * 60 * 1000);
}

export function buildDeadlines(now: Date, pickupAt: Date, cfg: { waitMatchHours: number; bidLeadHours: number }) {
  const wait = addHours(now, cfg.waitMatchHours);
  const bid = addHours(pickupAt, -cfg.bidLeadHours);
  return { waitDeadline: wait, bidDeadline: bid };
}

function moneyFields(price: bigint, bps: number) {
  const { platformFeeVnd, driverIncomeVnd } = calcByBps(price, bps);
  return { dealPriceVnd: price, platformFeeVnd, driverIncomeVnd };
}

export function parseOrderBody(body: Record<string, unknown>) {
  const originContact = String(body.originContact || body.pickupContact || "").trim();
  const originPhone = String(body.originPhone || body.pickupPhone || "").trim();
  const destContact = String(body.destContact || body.deliveryContact || "").trim();
  const destPhone = String(body.destPhone || body.deliveryPhone || "").trim();
  let originAddress = String(body.originAddress || body.pickupAddress || "").trim();
  let destAddress = String(body.destAddress || body.deliveryAddress || "").trim();
  if (!originContact || !originPhone || !destContact || !destPhone) {
    throw new Error("起运和目的联系人、电话均为必填");
  }
  let originProvince = String(body.originProvince || "").trim();
  let originCity = String(body.originCity || "").trim();
  let destProvince = String(body.destProvince || "").trim();
  let destCity = String(body.destCity || "").trim();
  const originPlace = placeById(body.originPlaceId);
  const destPlace = placeById(body.destPlaceId);
  let originLat: number | null = null;
  let originLng: number | null = null;
  let destLat: number | null = null;
  let destLng: number | null = null;
  if (originPlace) {
    originProvince = originProvince || originPlace.province;
    originCity = originCity || originPlace.ward;
    originAddress = originAddress || originPlace.address;
    originLat = originPlace.lat;
    originLng = originPlace.lng;
  }
  if (destPlace) {
    destProvince = destProvince || destPlace.province;
    destCity = destCity || destPlace.ward;
    destAddress = destAddress || destPlace.address;
    destLat = destPlace.lat;
    destLng = destPlace.lng;
  }
  const pickedOrigin = originLat == null ? validVnCoord(body.originLat, body.originLng) : null;
  if (pickedOrigin) {
    originLat = pickedOrigin.lat;
    originLng = pickedOrigin.lng;
  }
  const pickedDest = destLat == null ? validVnCoord(body.destLat, body.destLng) : null;
  if (pickedDest) {
    destLat = pickedDest.lat;
    destLng = pickedDest.lng;
  }
  if (originProvince && originCity) assertOrderRegion(originProvince, originCity, "起运");
  if (destProvince && destCity) assertOrderRegion(destProvince, destCity, "目的");
  const rawItems = Array.isArray(body.cargoItems) ? (body.cargoItems as CargoItemInput[]) : [];
  const items: CargoItemInput[] = [];
  for (const it of rawItems) {
    const blank = !it.lengthCm && !it.widthCm && !it.heightCm;
    if (blank) continue;
    const lengthCm = Number(it.lengthCm);
    const widthCm = Number(it.widthCm);
    const heightCm = Number(it.heightCm);
    if (!lengthCm || !widthCm || !heightCm) throw new Error("尺寸请填写完整");
    items.push({ lengthCm, widthCm, heightCm, quantity: Number(it.quantity) || 1 });
  }
  const weightRaw = body.weightTons;
  const weightTons = weightRaw === undefined || weightRaw === null || weightRaw === "" ? 0 : Number(weightRaw);
  if (!Number.isFinite(weightTons) || weightTons < 0) throw new Error("重量格式不正确");
  const pickupAt = body.pickupAt ? new Date(String(body.pickupAt)) : addHours(new Date(), 24);
  const etaAt = body.etaAt ? new Date(String(body.etaAt)) : null;
  if (Number.isNaN(pickupAt.getTime()) || (body.etaAt && etaAt && Number.isNaN(etaAt.getTime()))) {
    throw new Error("时间格式不正确");
  }
  const targetRaw = body.targetPriceVnd;
  const targetPriceVnd =
    targetRaw === null || targetRaw === undefined || targetRaw === "" ? null : toBigIntMoney(targetRaw as number | string);
  return {
    originProvince,
    originCity,
    originAddress,
    originContact,
    originPhone,
    destProvince,
    destCity,
    destAddress,
    destContact,
    destPhone,
    cargoType: (body.cargoType || "GENERAL") as CargoType,
    packaging: (body.packaging || "CARTON") as PackagingType,
    vehicleType: body.vehicleType ? (body.vehicleType as VehicleType) : null,
    weightTons,
    pickupAt,
    etaAt,
    targetPriceVnd,
    cargoName: body.cargoName ? String(body.cargoName).trim() : "",
    abnormalNote: body.abnormalNote ? String(body.abnormalNote) : null,
    note: body.note ? String(body.note) : null,
    originLat,
    originLng,
    destLat,
    destLng,
    items: items.map((it) => ({
      lengthCm: Number(it.lengthCm),
      widthCm: Number(it.widthCm),
      heightCm: Number(it.heightCm),
      quantity: Number(it.quantity) || 1,
    })),
    cargoVolumeM3: (() => {
      const computed = volumeFromItems(items);
      if (computed > 0) return computed;
      const manual = Number(body.cargoVolumeM3);
      return Number.isFinite(manual) && manual > 0 ? manual : 0;
    })(),
  };
}

function shipmentData(parsed: ReturnType<typeof parseOrderBody>, extra: Record<string, unknown>) {
  const dimsName = parsed.items.map((i) => `${i.lengthCm}x${i.widthCm}x${i.heightCm}cm x${i.quantity}`).join("; ");
  const cargoName = parsed.cargoName || dimsName || "货物";
  return {
    pickupAddress: [parsed.originProvince, parsed.originCity, parsed.originAddress].filter(Boolean).join(" ") || "-",
    pickupContact: parsed.originContact,
    pickupPhone: parsed.originPhone,
    pickupNote: parsed.note,
    pickupAt: parsed.pickupAt,
    deliveryAddress: [parsed.destProvince, parsed.destCity, parsed.destAddress].filter(Boolean).join(" ") || "-",
    deliveryContact: parsed.destContact,
    deliveryPhone: parsed.destPhone,
    cargoName,
    cargoWeightKg: parsed.weightTons * 1000,
    cargoVolumeM3: parsed.cargoVolumeM3,
    vehicleType: parsed.vehicleType,
    originProvince: parsed.originProvince,
    originCity: parsed.originCity,
    originAddress: parsed.originAddress,
    destProvince: parsed.destProvince,
    destCity: parsed.destCity,
    destAddress: parsed.destAddress,
    originLat: parsed.originLat,
    originLng: parsed.originLng,
    destLat: parsed.destLat,
    destLng: parsed.destLng,
    cargoType: parsed.cargoType,
    packaging: parsed.packaging,
    weightTons: parsed.weightTons,
      etaAt: parsed.etaAt ?? parsed.pickupAt,
    targetPriceVnd: parsed.targetPriceVnd,
    customerBidVnd: parsed.targetPriceVnd,
    abnormalNote: parsed.abnormalNote,
    ...extra,
  };
}

export async function createPublishedOrder(customerId: string, body: Record<string, unknown>, actorId: string, note: string) {
  const cfg = await getConfig();
  const parsed = parseOrderBody(body);
  const now = new Date();
  const deadlines = buildDeadlines(now, parsed.pickupAt, cfg);
  const path = parsed.targetPriceVnd ? MatchPath.A : MatchPath.B;
  const order = await prisma.order.create({
    data: {
      ...(shipmentData(parsed, {
        orderNo: genOrderNo(),
        customerId,
        status: OrderStatus.OPEN,
        matchPath: path,
        commissionBps: cfg.commissionBps,
        waitDeadline: deadlines.waitDeadline,
        bidDeadline: deadlines.bidDeadline,
        publishRound: 1,
        extendCount: 0,
      }) as Prisma.OrderCreateInput),
      cargoItems: { create: parsed.items },
      statusLogs: {
        create: { toStatus: OrderStatus.OPEN, note, operatorId: actorId },
      },
    },
  });
  await logOp(actorId, "ORDER_CREATE", "order", order.id, note);
  void locateAndSuggestOrder(order.id).catch((error) => console.error("suggest-order", error));
  return order;
}

async function republish(orderId: string, actorId: string | null, note: string, rejectReason?: string | null) {
  const order = await prisma.order.findUnique({ where: { id: orderId } });
  if (!order) throw new Error("订单不存在");
  const cfg = await getConfig();
  const now = new Date();
  const deadlines = buildDeadlines(now, order.pickupAt, cfg);
  const updated = await prisma.order.update({
    where: { id: orderId },
    data: {
      status: OrderStatus.OPEN,
      publishRound: order.publishRound + 1,
      acceptedByUserId: null,
      assignedToUserId: null,
      dealPriceVnd: null,
      platformFeeVnd: null,
      driverIncomeVnd: null,
      confirmDeadline: null,
      auditDeadline: null,
      waitDeadline: deadlines.waitDeadline,
      bidDeadline: deadlines.bidDeadline,
      extendCount: 0,
      rejectReason: rejectReason === undefined ? order.rejectReason : rejectReason,
      statusLogs: {
        create: {
          fromStatus: order.status,
          toStatus: OrderStatus.OPEN,
          note,
          operatorId: actorId,
        },
      },
    },
  });
  await logOp(actorId, "ORDER_REPUBLISH", "order", orderId, note);
  void locateAndSuggestOrder(orderId).catch((error) => console.error("suggest-order", error));
  return updated;
}

function lowestBid<T extends { priceVnd: bigint; createdAt: Date }>(bids: T[]) {
  return [...bids].sort((a, b) => (a.priceVnd < b.priceVnd ? -1 : a.priceVnd > b.priceVnd ? 1 : a.createdAt.getTime() - b.createdAt.getTime()))[0];
}

function settled(price: bigint, bps: number) {
  return {
    status: OrderStatus.PENDING_EXECUTION,
    // 轨迹不在成交时开启，须司机点「前往提货」后才 trackShareOn=true
    trackShareOn: false,
    auditDeadline: null as Date | null,
    rejectReason: null as string | null,
    notifyNote: null as string | null,
    ...moneyFields(price, bps),
  };
}

let sweepTask: Promise<void> | null = null;
let sweepAt = 0;

export function sweepDeadlines(force = false) {
  const nowMs = Date.now();
  if (sweepTask) return sweepTask;
  if (!force && nowMs - sweepAt < 60000) return Promise.resolve();
  sweepAt = nowMs;
  sweepTask = runSweep().finally(() => {
    sweepTask = null;
  });
  return sweepTask;
}

async function runSweep() {
  const cfg = await getConfig();
  const now = new Date();
  const open = await prisma.order.findMany({
    where: {
      status: { in: [OrderStatus.OPEN, OrderStatus.BIDDING] },
      matchPath: { in: [MatchPath.A, MatchPath.B] },
      OR: [
        { waitDeadline: { lte: now } },
        { bidDeadline: { lte: now } },
        ...(cfg.confirmTimerStart === "AFTER_FIRST_BID" ? [{ carrierBids: { some: {} } }] : []),
      ],
    },
    include: { carrierBids: true },
  });
  for (const order of open) {
    const waitHit = !!(order.waitDeadline && order.waitDeadline <= now);
    const bidHit = !!(order.bidDeadline && order.bidDeadline <= now);
    const waitFirst = !!(order.waitDeadline && order.bidDeadline && order.waitDeadline <= order.bidDeadline);
    const first = [...order.carrierBids].sort((a, b) => a.createdAt.getTime() - b.createdAt.getTime())[0];
    if (order.matchPath === MatchPath.A) {
      if (waitHit || bidHit) {
        await prisma.order.update({
          where: { id: order.id },
          data: { status: OrderStatus.FAILED, statusLogs: { create: { fromStatus: order.status, toStatus: OrderStatus.FAILED, note: "无人接单流标" } } },
        });
      }
      continue;
    }
    if (waitHit && (waitFirst || !bidHit)) {
      await prisma.order.update({
        where: { id: order.id },
        data: { status: OrderStatus.FAILED, statusLogs: { create: { fromStatus: order.status, toStatus: OrderStatus.FAILED, note: "等待匹配超时流标" } } },
      });
      continue;
    }
    const confirmStart = cfg.confirmTimerStart === "AFTER_FIRST_BID" ? first?.createdAt : bidHit ? order.bidDeadline : null;
    if (confirmStart && confirmStart <= now) {
      if (!first) {
        await prisma.order.update({
          where: { id: order.id },
          data: { status: OrderStatus.FAILED, statusLogs: { create: { fromStatus: order.status, toStatus: OrderStatus.FAILED, note: "无报价流标" } } },
        });
      } else {
        await prisma.order.update({
          where: { id: order.id },
          data: {
            status: OrderStatus.PENDING_CONFIRM,
            confirmDeadline: addMinutes(confirmStart, cfg.confirmMinutes),
          },
        });
      }
    }
  }

  const confirming = await prisma.order.findMany({
    where: { status: OrderStatus.PENDING_CONFIRM, confirmDeadline: { lte: now } },
    include: { carrierBids: true },
  });
  for (const order of confirming) {
    const roundBids = order.carrierBids.filter((b) => b.publishRound === order.publishRound);
    const best = lowestBid(roundBids);
    if (!best) {
      await prisma.order.update({ where: { id: order.id }, data: { status: OrderStatus.FAILED } });
      continue;
    }
    const bps = order.commissionBps || cfg.commissionBps;
    await prisma.order.update({
      where: { id: order.id },
      data: {
        ...settled(best.priceVnd, bps),
        acceptedByUserId: best.bidderUserId,
        statusLogs: { create: { fromStatus: order.status, toStatus: OrderStatus.PENDING_EXECUTION, note: "客户确认超时，按最低价成交" } },
      },
    });
  }

  const waitingReview = await prisma.order.findMany({
    where: { status: { in: [OrderStatus.LOCKED, OrderStatus.PENDING_AUDIT] } },
    select: { id: true, status: true },
  });
  for (const order of waitingReview) {
    await prisma.order.update({
      where: { id: order.id },
      data: {
        status: OrderStatus.PENDING_EXECUTION,
        trackShareOn: false,
        auditDeadline: null,
        rejectReason: null,
        statusLogs: { create: { fromStatus: order.status, toStatus: OrderStatus.PENDING_EXECUTION, note: "平台不审核匹配，直接进入待执行" } },
      },
    });
  }

  await prisma.capacityNegotiation.updateMany({
    where: { status: NegotiationStatus.PENDING, respondDeadline: { lte: now } },
    data: { status: NegotiationStatus.EXPIRED },
  });

  // 过期只改状态，不再发通知（创建时已提醒过一次）
  await prisma.matchSuggestion.updateMany({
    where: {
      status: { in: ["PENDING", "CUSTOMER_OK", "DRIVER_OK"] },
      deadline: { lte: now },
    },
    data: { status: "EXPIRED" },
  });

  await cleanupStaleTrackShare();
  const { sweepAutoPickCandidates } = await import("./track-store");
  await sweepAutoPickCandidates();
}

export async function acceptPathA(orderId: string, userId: string) {
  await sweepDeadlines();
  const user = await prisma.user.findUnique({ where: { id: userId } });
  if (!user || user.role !== "CARRIER_MAIN") throw new Error("仅公司主账号或个人司机可接单");
  const order = await prisma.order.findUnique({ where: { id: orderId } });
  if (!order || order.status !== OrderStatus.OPEN || order.matchPath !== MatchPath.A) throw new Error("当前订单不可接单");
  if (!order.targetPriceVnd) throw new Error("订单缺少目标价");
  const cfg = await getConfig();
  const bps = order.commissionBps || cfg.commissionBps;
  const updated = await prisma.order.update({
    where: { id: orderId },
    data: {
      ...settled(order.targetPriceVnd, bps),
      acceptedByUserId: userId,
      statusLogs: { create: { fromStatus: order.status, toStatus: OrderStatus.PENDING_EXECUTION, note: "司机接单，直接进入待执行", operatorId: userId } },
    },
  });
  await logOp(userId, "ORDER_ACCEPT", "order", orderId);
  return updated;
}

export async function placeBid(orderId: string, userId: string, priceVnd: bigint) {
  await sweepDeadlines();
  const user = await prisma.user.findUnique({ where: { id: userId } });
  if (!user || user.role !== "CARRIER_MAIN") throw new Error("仅主账号可报价，子账号只能执行被分配的任务");
  const order = await prisma.order.findUnique({ where: { id: orderId } });
  if (!order || order.matchPath !== MatchPath.B) throw new Error("当前订单不可报价");
  if (order.status !== OrderStatus.OPEN && order.status !== OrderStatus.BIDDING) throw new Error("当前订单不可报价");
  const existingCount = await prisma.carrierBid.count({ where: { orderId, publishRound: order.publishRound } });
  const bid = await prisma.carrierBid.upsert({
    where: { orderId_publishRound_bidderUserId: { orderId, publishRound: order.publishRound, bidderUserId: userId } },
    create: { orderId, publishRound: order.publishRound, bidderUserId: userId, priceVnd },
    update: { priceVnd },
  });
  const cfg = await getConfig();
  if (cfg.confirmTimerStart === "AFTER_FIRST_BID" && existingCount === 0) {
    await prisma.order.update({
      where: { id: orderId },
      data: {
        status: OrderStatus.PENDING_CONFIRM,
        confirmDeadline: addMinutes(new Date(), cfg.confirmMinutes),
        statusLogs: { create: { fromStatus: order.status, toStatus: OrderStatus.PENDING_CONFIRM, note: "首笔报价到达，进入待确认", operatorId: userId } },
      },
    });
  } else if (order.status === OrderStatus.OPEN) {
    await prisma.order.update({
      where: { id: orderId },
      data: {
        status: OrderStatus.BIDDING,
        statusLogs: { create: { fromStatus: OrderStatus.OPEN, toStatus: OrderStatus.BIDDING, note: "已有司机报价", operatorId: userId } },
      },
    });
  }
  await notify(order.customerId, "收到司机报价", `订单 ${order.orderNo} 有新报价 ${priceVnd.toString()} VND，请到订单详情确认。`, {
    href: `/orders/${order.id}`,
  });
  await logOp(userId, "ORDER_BID", "order", orderId, priceVnd.toString());
  return bid;
}

export async function confirmBid(orderId: string, customerId: string, bidId: string) {
  await sweepDeadlines();
  const order = await prisma.order.findFirst({ where: { id: orderId, customerId } });
  if (!order || (order.status !== OrderStatus.PENDING_CONFIRM && order.status !== OrderStatus.BIDDING && order.status !== OrderStatus.OPEN)) {
    throw new Error("当前不在确认窗口");
  }
  if (order.matchPath !== MatchPath.B) throw new Error("仅询价订单可确认报价");
  const bid = await prisma.carrierBid.findFirst({ where: { id: bidId, orderId, publishRound: order.publishRound } });
  if (!bid) throw new Error("报价不存在");
  const cfg = await getConfig();
  const bps = order.commissionBps || cfg.commissionBps;
  const updated = await prisma.order.update({
    where: { id: orderId },
    data: {
      ...settled(bid.priceVnd, bps),
      acceptedByUserId: bid.bidderUserId,
      statusLogs: { create: { fromStatus: order.status, toStatus: OrderStatus.PENDING_EXECUTION, note: "客户确认报价，直接进入待执行", operatorId: customerId } },
    },
  });
  await logOp(customerId, "ORDER_CONFIRM", "order", orderId);
  return updated;
}

export async function rejectAllBids(orderId: string, customerId: string) {
  const order = await prisma.order.findFirst({ where: { id: orderId, customerId, status: OrderStatus.PENDING_CONFIRM } });
  if (!order) throw new Error("当前不可拒绝");
  return republish(orderId, customerId, "客户拒绝全部报价，自动重新发布", null);
}

/** 拒绝单条报价：删除该报价，订单继续匹配；该司机可重新报价 */
export async function rejectBid(orderId: string, customerId: string, bidId: string) {
  await sweepDeadlines();
  const order = await prisma.order.findFirst({ where: { id: orderId, customerId } });
  const rejectable: OrderStatus[] = [OrderStatus.PENDING_CONFIRM, OrderStatus.BIDDING, OrderStatus.OPEN];
  if (!order || !rejectable.includes(order.status)) {
    throw new Error("当前不可拒绝报价");
  }
  if (order.matchPath !== MatchPath.B) throw new Error("仅询价订单可拒绝报价");
  const bid = await prisma.carrierBid.findFirst({ where: { id: bidId, orderId, publishRound: order.publishRound } });
  if (!bid) throw new Error("报价不存在或已失效");
  await prisma.carrierBid.delete({ where: { id: bid.id } });
  const remaining = await prisma.carrierBid.count({ where: { orderId, publishRound: order.publishRound } });
  const note = `客户拒绝报价 ${bid.priceVnd.toString()} VND，继续匹配`;
  let updated = order;
  if (remaining === 0) {
    updated = await prisma.order.update({
      where: { id: orderId },
      data: {
        status: OrderStatus.OPEN,
        confirmDeadline: null,
        statusLogs: { create: { fromStatus: order.status, toStatus: OrderStatus.OPEN, note, operatorId: customerId } },
      },
    });
  } else {
    updated = await prisma.order.update({
      where: { id: orderId },
      data: {
        statusLogs: { create: { fromStatus: order.status, toStatus: order.status, note, operatorId: customerId } },
      },
    });
  }
  await notify(bid.bidderUserId, "报价未通过", `订单 ${order.orderNo} 的报价未被接受，可重新报价。`, { href: `/driver/orders/${order.id}` });
  await logOp(customerId, "ORDER_REJECT_BID", "order", orderId, bidId);
  return updated;
}

export async function auditOrder(orderId: string, adminId: string, pass: boolean, reason?: string) {
  const order = await prisma.order.findUnique({ where: { id: orderId } });
  if (!order || (order.status !== OrderStatus.LOCKED && order.status !== OrderStatus.PENDING_AUDIT)) {
    throw new Error("当前订单不在待审核");
  }
  if (!pass) {
    const why = (reason || "").trim();
    if (!why) throw new Error("拒绝必须填写理由");
    const updated = await republish(orderId, adminId, `平台审核拒绝：${why}`, why);
    if (order.customerId) await notify(order.customerId, "订单审核未通过", why);
    return updated;
  }
  const updated = await prisma.order.update({
    where: { id: orderId },
    data: {
      status: OrderStatus.PENDING_EXECUTION,
      trackShareOn: false,
      rejectReason: null,
      statusLogs: { create: { fromStatus: order.status, toStatus: OrderStatus.PENDING_EXECUTION, note: "平台审核通过", operatorId: adminId } },
    },
  });
  await logOp(adminId, "ORDER_AUDIT_PASS", "order", orderId);
  return updated;
}

export async function assignSub(orderId: string, mainUserId: string, subUserId: string) {
  const main = await prisma.user.findUnique({ where: { id: mainUserId } });
  const sub = await prisma.user.findUnique({ where: { id: subUserId } });
  if (!main || main.role !== "CARRIER_MAIN") throw new Error("仅主账号可分配");
  if (!sub || sub.parentUserId !== mainUserId) throw new Error("只能分配给本公司司机");
  const order = await prisma.order.findUnique({ where: { id: orderId } });
  if (!order || order.acceptedByUserId !== mainUserId) throw new Error("只能分配自己接下的订单");
  if (order.status !== OrderStatus.PENDING_EXECUTION && order.status !== OrderStatus.IN_TRANSIT) {
    throw new Error("当前状态不可分配");
  }
  const updated = await prisma.order.update({
    where: { id: orderId },
    data: {
      assignedToUserId: subUserId,
      statusLogs: { create: { fromStatus: order.status, toStatus: order.status, note: "分配给司机子账号", operatorId: mainUserId } },
    },
  });
  await notify(subUserId, "新任务", `订单 ${order.orderNo} 已分配给你，状态为待执行`);
  await logOp(mainUserId, "ORDER_ASSIGN", "order", orderId, subUserId);
  return updated;
}

const NEXT_STATUS: Partial<Record<OrderStatus, OrderStatus>> = {
  PENDING_EXECUTION: OrderStatus.IN_TRANSIT,
  IN_TRANSIT: OrderStatus.DELIVERED,
};

export async function advanceOrder(orderId: string, userId: string, asAdmin = false) {
  const order = await prisma.order.findUnique({ where: { id: orderId } });
  if (!order) throw new Error("订单不存在");
  const next = NEXT_STATUS[order.status];
  if (!next) throw new Error("当前状态不可推进");
  if (!asAdmin && order.acceptedByUserId !== userId && order.assignedToUserId !== userId) {
    throw new Error("无权推进该订单");
  }
  const updated = await prisma.order.update({
    where: { id: orderId },
    data: {
      status: next,
      // 推进状态不自动开轨迹；送达则关闭；其余保持原开关
      trackShareOn: shareOnForStatus(next) ? order.trackShareOn : false,
      statusLogs: { create: { fromStatus: order.status, toStatus: next, note: "履约状态推进", operatorId: userId } },
    },
  });
  await logOp(userId, "ORDER_ADVANCE", "order", orderId, next);
  return updated;
}

const MAX_PROOF_PHOTOS = 6;
const MAX_PROOF_PHOTO_CHARS = 250_000;

/** 校验并规范化履约照片（装车 / 卸车），返回可入库的 JSON 数组 */
export function normalizeProofPhotos(raw: unknown, label: string): string[] {
  const list = Array.isArray(raw) ? raw.map(String).filter(Boolean) : typeof raw === "string" && raw ? [raw] : [];
  if (list.length < 1) throw new Error(`请上传${label}`);
  if (list.length > MAX_PROOF_PHOTOS) throw new Error(`${label}最多 ${MAX_PROOF_PHOTOS} 张`);
  for (const photo of list) {
    if (!photo.startsWith("data:image/") && !photo.startsWith("http")) throw new Error(`${label}格式不正确`);
    if (photo.startsWith("data:image/") && photo.length > MAX_PROOF_PHOTO_CHARS) throw new Error(`${label}过大，请压缩后重试`);
  }
  return list;
}

export async function setDriverStage(
  orderId: string,
  userId: string | null,
  stageKey: string,
  photos?: unknown,
  opts?: { crew?: boolean; reason?: string; systemAuto?: boolean }
) {
  const order = await prisma.order.findUnique({ where: { id: orderId } });
  if (!order) throw new Error("订单不存在");
  if (!opts?.systemAuto && !opts?.crew) {
    if (!userId || (order.acceptedByUserId !== userId && order.assignedToUserId !== userId)) throw new Error("无权更新该订单");
  }
  const allowed: OrderStatus[] = [OrderStatus.PENDING_EXECUTION, OrderStatus.IN_TRANSIT, OrderStatus.DELIVERED, OrderStatus.MATCHED];
  if (!allowed.includes(order.status)) throw new Error("当前状态不能更新运输节点");
  const issue = stageKey === DRIVER_ISSUE.key;
  const spec = DRIVER_STAGES.find((stage) => stage.key === stageKey);
  if (!issue && !spec) throw new Error("未知节点");
  if (order.status === OrderStatus.DELIVERED && stageKey !== "delivered" && !issue) {
    throw new Error("已送达后不能改回前面的节点");
  }
  const reason = String(opts?.reason || "").trim();
  if (issue && reason.length < 2) throw new Error("请填写车辆异常原因");
  const next = (issue ? order.status : spec!.status) as OrderStatus;
  const label = issue ? DRIVER_ISSUE.label : spec!.label;
  let trackShareOn = order.trackShareOn;
  let trackShareStartedAt: Date | null | undefined = undefined;
  if (stageKey === "delivered" || !shareOnForStatus(next)) {
    trackShareOn = false;
    trackShareStartedAt = null;
  } else if (stageEnablesTracking(stageKey)) {
    // 前往提货 / 已提货 / 运输中：开启并由当前操作司机持续上报
    trackShareOn = true;
    if (!order.trackShareOn || !order.trackShareStartedAt) trackShareStartedAt = new Date();
  }
  // 车辆异常：不改轨迹开关
  const notePrefix = opts?.systemAuto ? "系统自动" : opts?.crew ? "外勤司机更新节点" : "司机更新节点";
  const note = opts?.systemAuto
    ? `系统自动超时点击已提货：提货点500m内满2小时且行驶方向朝向送货地址（无需上传装车照片）`
    : issue
      ? `${notePrefix}：${label}；原因：${reason}`
      : `${notePrefix}：${label}`;
  const data: Prisma.OrderUpdateInput = {
    driverStage: stageKey,
    status: next,
    trackShareOn,
    statusLogs: { create: { fromStatus: order.status, toStatus: next, note, operatorId: userId } },
  };
  if (trackShareStartedAt !== undefined) data.trackShareStartedAt = trackShareStartedAt;
  if (stageKey === "picked") data.pickupNearSince = null;
  if (issue) {
    const prev = order.abnormalNote?.trim();
    data.abnormalNote = prev ? `${prev}\n[${new Date().toISOString().slice(0, 16)}] ${reason}` : reason;
  }
  if (stageKey === "picked" && !opts?.systemAuto) {
    data.pickupPhotos = JSON.stringify(normalizeProofPhotos(photos, "装车照片"));
  }
  if (stageKey === "delivered") {
    data.deliveryPhotos = JSON.stringify(normalizeProofPhotos(photos, "卸车完成照片"));
  }
  const updated = await prisma.order.update({
    where: { id: orderId },
    data,
  });
  await logOp(userId, opts?.crew ? "CREW_ORDER_STAGE" : "ORDER_STAGE", "order", orderId, stageKey);
  return updated;
}

export async function cancelDriverStage(orderId: string, userId: string | null, stageKey: string, opts?: { crew?: boolean }) {
  const order = await prisma.order.findUnique({ where: { id: orderId } });
  if (!order) throw new Error("订单不存在");
  if (!opts?.crew) {
    if (!userId || (order.acceptedByUserId !== userId && order.assignedToUserId !== userId)) throw new Error("无权更新该订单");
  }
  if (order.driverStage !== stageKey) throw new Error("只能取消当前已锁定的节点");
  const label = stageKey === DRIVER_ISSUE.key ? DRIVER_ISSUE.label : DRIVER_STAGES.find((s) => s.key === stageKey)?.label || stageKey;
  // 取消「前往提货」且仍待执行 → 停止上报；已运输中则保持上报
  const stopShare = stageKey === "going_pickup" || (order.status === OrderStatus.PENDING_EXECUTION && stageEnablesTracking(stageKey));
  const notePrefix = opts?.crew ? "外勤取消节点" : "取消节点";
  const updated = await prisma.order.update({
    where: { id: orderId },
    data: {
      driverStage: null,
      ...(stopShare ? { trackShareOn: false, trackShareStartedAt: null } : {}),
      statusLogs: {
        create: {
          fromStatus: order.status,
          toStatus: order.status,
          note: `${notePrefix}：${label}`,
          operatorId: userId,
        },
      },
    },
  });
  await logOp(userId, opts?.crew ? "CREW_ORDER_STAGE_CANCEL" : "ORDER_STAGE_CANCEL", "order", orderId, stageKey);
  return updated;
}

export async function customerComplete(orderId: string, customerId: string) {
  const order = await prisma.order.findFirst({ where: { id: orderId, customerId, status: OrderStatus.DELIVERED } });
  if (!order) throw new Error("仅已送达订单可确认完成");
  return prisma.order.update({
    where: { id: orderId },
    data: {
      status: OrderStatus.COMPLETED,
      trackShareOn: false,
      trackShareStartedAt: null,
      statusLogs: { create: { fromStatus: order.status, toStatus: OrderStatus.COMPLETED, note: "客户确认完成", operatorId: customerId } },
    },
  });
}

export async function extendOrder(orderId: string, customerId: string) {
  const order = await prisma.order.findFirst({ where: { id: orderId, customerId, status: OrderStatus.OPEN } });
  if (!order) throw new Error("仅匹配中的订单可延长");
  const cfg = await getConfig();
  if (order.extendCount >= cfg.maxExtends) throw new Error("已达到延长次数上限");
  const waitDeadline = order.waitDeadline ? addHours(order.waitDeadline, cfg.extendHours) : addHours(new Date(), cfg.extendHours);
  const bidDeadline = order.bidDeadline ? addHours(order.bidDeadline, cfg.extendHours) : null;
  const updated = await prisma.order.update({
    where: { id: orderId },
    data: {
      extendCount: order.extendCount + 1,
      waitDeadline,
      bidDeadline,
      statusLogs: { create: { fromStatus: order.status, toStatus: order.status, note: "客户延长有效期", operatorId: customerId } },
    },
  });
  await logOp(customerId, "ORDER_EXTEND", "order", orderId);
  return updated;
}

export async function cancelOrder(orderId: string, customerId: string) {
  const order = await prisma.order.findFirst({ where: { id: orderId, customerId } });
  if (!order) throw new Error("订单不存在");
  if (canReleaseBeforePickup(order)) {
    return releaseAcceptedOrder(orderId, customerId, { asCustomer: true, reason: "客户取消履约，退回匹配大厅" });
  }
  if (!canHardCancelStatus(order.status)) {
    throw new Error("当前状态不可取消；已点「前往提货」后请先撤销该节点，或联系平台");
  }
  return prisma.order.update({
    where: { id: orderId },
    data: {
      status: OrderStatus.CANCELLED,
      trackShareOn: false,
      statusLogs: { create: { fromStatus: order.status, toStatus: OrderStatus.CANCELLED, note: "客户取消", operatorId: customerId } },
    },
  });
}

/** 管理端取消：早期→CANCELLED；待执行且未点前往提货→退回大厅 */
export async function adminCancelOrder(orderId: string, adminId: string, reason?: string) {
  const order = await prisma.order.findUnique({ where: { id: orderId } });
  if (!order) throw new Error("订单不存在");
  if (canReleaseBeforePickup(order)) {
    return releaseAcceptedOrder(orderId, adminId, {
      asAdmin: true,
      reason: (reason || "").trim() || "平台取消履约，退回匹配大厅",
    });
  }
  if (!canHardCancelStatus(order.status)) {
    throw new Error("当前状态不可取消；已点「前往提货」后不可取消");
  }
  const note = (reason || "").trim() || "平台取消订单";
  const updated = await prisma.order.update({
    where: { id: orderId },
    data: {
      status: OrderStatus.CANCELLED,
      trackShareOn: false,
      notifyNote: note,
      statusLogs: { create: { fromStatus: order.status, toStatus: OrderStatus.CANCELLED, note, operatorId: adminId } },
    },
  });
  if (order.customerId) await notify(order.customerId, "订单已取消", `订单 ${order.orderNo}：${note}`);
  await logOp(adminId, "ORDER_ADMIN_CANCEL", "order", orderId);
  return updated;
}

/**
 * 取消已成交履约：原单回到 OPEN 匹配大厅，无需客户重新建单。
 * 仅待执行/已匹配，且尚未点「前往提货」时可操作。
 */
export async function releaseAcceptedOrder(
  orderId: string,
  actorId: string,
  opts?: { reason?: string; asAdmin?: boolean; asCustomer?: boolean; asCrew?: boolean }
) {
  const order = await prisma.order.findUnique({ where: { id: orderId } });
  if (!order) throw new Error("订单不存在");

  if (!canReleaseBeforePickup(order)) {
    throw new Error("已点「前往提货」后不可取消；请先双击撤销该节点，或联系平台");
  }

  if (!opts?.asAdmin && !opts?.asCrew) {
    if (opts?.asCustomer) {
      if (order.customerId !== actorId) throw new Error("无权取消该订单");
    } else {
      const actor = await prisma.user.findUnique({ where: { id: actorId } });
      if (!actor || (actor.role !== "CARRIER_MAIN" && actor.role !== "CARRIER_SUB")) {
        throw new Error("无权取消该订单履约");
      }
      const owners = [order.acceptedByUserId, order.assignedToUserId].filter(Boolean) as string[];
      let allowedActor = owners.includes(actorId);
      if (!allowedActor && actor.role === "CARRIER_MAIN") {
        const subs = await prisma.user.findMany({ where: { parentUserId: actorId }, select: { id: true } });
        const subIds = new Set(subs.map((s) => s.id));
        allowedActor = owners.some((id) => id === actorId || subIds.has(id));
      }
      if (!allowedActor) throw new Error("无权取消该订单履约");
    }
  }

  const reason =
    (opts?.reason || "").trim() ||
    (opts?.asAdmin
      ? "平台取消履约回大厅"
      : opts?.asCustomer
        ? "客户取消履约，退回匹配大厅"
        : opts?.asCrew
          ? "外勤链接取消履约"
          : "车队临时取消");
  const cfg = await getConfig();
  const deadlines = buildDeadlines(new Date(), order.pickupAt, cfg);
  let matchPath = order.matchPath;
  if (matchPath === MatchPath.C) {
    matchPath = order.targetPriceVnd ? MatchPath.A : MatchPath.B;
  }
  const capacityId = order.capacityId;

  const updated = await prisma.$transaction(async (tx) => {
    if (capacityId) {
      await tx.capacity.updateMany({
        where: { id: capacityId, status: "MATCHED" },
        data: { status: "OPEN" },
      });
    }
    return tx.order.update({
      where: { id: orderId },
      data: {
        status: OrderStatus.OPEN,
        matchPath,
        publishRound: order.publishRound + 1,
        acceptedByUserId: null,
        assignedToUserId: null,
        matchedDriverId: null,
        capacityId: null,
        dealPriceVnd: null,
        platformFeeVnd: null,
        driverIncomeVnd: null,
        confirmDeadline: null,
        auditDeadline: null,
        waitDeadline: deadlines.waitDeadline,
        bidDeadline: deadlines.bidDeadline,
        extendCount: 0,
        trackShareOn: false,
        driverStage: null,
        crewTrackToken: null,
        pickupPhotos: null,
        deliveryPhotos: null,
        rejectReason: null,
        notifyNote: reason,
        statusLogs: {
          create: {
            fromStatus: order.status,
            toStatus: OrderStatus.OPEN,
            note: `履约取消回大厅：${reason}`,
            operatorId: actorId,
          },
        },
      },
    });
  });

  if (!opts?.asCustomer) {
    await notify(
      order.customerId,
      "承运方取消履约",
      `订单 ${order.orderNo} 承运方已取消，已重新进入匹配，无需重新建单。原因：${reason}`,
      { href: `/orders/${order.id}` }
    );
  }
  const owners = [order.acceptedByUserId, order.assignedToUserId].filter(Boolean) as string[];
  if (opts?.asCustomer || opts?.asAdmin) {
    for (const uid of new Set(owners)) {
      if (uid === actorId) continue;
      await notify(uid, "订单已退回匹配", `订单 ${order.orderNo} 已取消履约并退回大厅。原因：${reason}`, {
        href: `/driver/orders/${order.id}`,
      });
    }
  }
  await logOp(
    actorId,
    opts?.asAdmin
      ? "ORDER_RELEASE_ADMIN"
      : opts?.asCustomer
        ? "ORDER_RELEASE_CUSTOMER"
        : opts?.asCrew
          ? "ORDER_RELEASE_CREW"
          : "ORDER_RELEASE",
    "order",
    orderId,
    reason
  );
  void locateAndSuggestOrder(orderId).catch((error) => console.error("suggest-order", error));
  return updated;
}

export async function customerRevise(orderId: string, customerId: string, body: Record<string, unknown>) {
  const order = await prisma.order.findFirst({ where: { id: orderId, customerId } });
  if (!order) throw new Error("订单不存在");
  if (order.status !== OrderStatus.OPEN && order.status !== OrderStatus.FAILED && order.status !== OrderStatus.REJECTED && order.status !== OrderStatus.PENDING_REVIEW) {
    throw new Error("当前状态不可修改");
  }
  const cfg = await getConfig();
  const parsed = parseOrderBody(body);
  const now = new Date();
  const deadlines = buildDeadlines(now, parsed.pickupAt, cfg);
  const path = parsed.targetPriceVnd ? MatchPath.A : MatchPath.B;
  await prisma.orderCargoItem.deleteMany({ where: { orderId } });
  const data = shipmentData(parsed, {
    status: OrderStatus.OPEN,
    matchPath: path,
    waitDeadline: deadlines.waitDeadline,
    bidDeadline: deadlines.bidDeadline,
    publishRound: order.publishRound + (order.status === OrderStatus.FAILED ? 1 : 0),
    extendCount: 0,
    confirmDeadline: null,
    auditDeadline: null,
    acceptedByUserId: null,
    dealPriceVnd: null,
    platformFeeVnd: null,
    driverIncomeVnd: null,
    rejectReason: null,
  });
  const updated = await prisma.order.update({
    where: { id: orderId },
    data: {
      ...data,
      cargoItems: { create: parsed.items },
      statusLogs: { create: { fromStatus: order.status, toStatus: OrderStatus.OPEN, note: "客户修改后重新发布", operatorId: customerId } },
    },
  });
  void locateAndSuggestOrder(updated.id).catch((error) => console.error("suggest-order", error));
  return updated;
}

function capacityFields(body: Record<string, unknown>) {
  const locationPlace = placeById(body.locationPlaceId);
  const destPlace = placeById(body.destPlaceId);
  const locationExtra = String(body.locationAddress || body.location || "").trim();
  const location = locationPlace
    ? locationExtra.includes(locationPlace.name)
      ? locationExtra
      : [locationPlace.name, locationExtra].filter(Boolean).join(" ")
    : [body.locationProvince, body.locationWard, locationExtra]
        .map((part) => String(part || "").trim())
        .filter(Boolean)
        .join(" ");
  const destExtra = String(body.destAddress || body.destPreference || "").trim();
  const destPreference = destPlace
    ? destExtra.includes(destPlace.name)
      ? destExtra
      : [destPlace.name, destExtra].filter(Boolean).join(" ")
    : [body.destProvince, body.destWard, destExtra]
        .map((part) => String(part || "").trim())
        .filter(Boolean)
        .join(" ");
  if (!location) throw new Error("请填写当前空车位置，或选择堆场/码头");
  const availableFrom = new Date(String(body.availableFrom || ""));
  const availableTo = new Date(String(body.availableTo || ""));
  if (Number.isNaN(availableFrom.getTime()) || Number.isNaN(availableTo.getTime())) throw new Error("请填写可接货时间");
  return {
    location,
    locationLat: locationPlace?.lat ?? null,
    locationLng: locationPlace?.lng ?? null,
    destLat: destPlace?.lat ?? null,
    destLng: destPlace?.lng ?? null,
    availableFrom,
    availableTo,
    destPreference: destPreference || null,
    vehicleType: body.vehicleType as VehicleType,
    loadTons: Number(body.loadTons),
    cargoTypes: String(body.cargoTypes || "GENERAL"),
    airportOk: Boolean(body.airportOk),
    portOk: Boolean(body.portOk),
    expectedPriceVnd: toBigIntMoney(body.expectedPriceVnd as number),
    note: body.note ? String(body.note) : null,
  };
}

export async function createCapacity(publisherUserId: string, body: Record<string, unknown>) {
  const user = await prisma.user.findUnique({ where: { id: publisherUserId } });
  if (!user || user.role !== "CARRIER_MAIN") throw new Error("仅主账号可发布运力，子账号只能执行被分配的任务");
  const row = await prisma.capacity.create({ data: { publisherUserId, ...capacityFields(body) } });
  await logOp(publisherUserId, "CAPACITY_CREATE", "capacity", row.id);
  void locateAndSuggestCapacity(row.id).catch((error) => console.error("suggest-capacity", error));
  return row;
}

export async function updateCapacity(capacityId: string, publisherUserId: string, body: Record<string, unknown>) {
  const current = await prisma.capacity.findUnique({ where: { id: capacityId } });
  if (!current || current.publisherUserId !== publisherUserId) throw new Error("运力不存在");
  if (current.status !== "OPEN") throw new Error("只有未匹配的运力可以编辑");
  const next = await prisma.capacity.update({ where: { id: capacityId }, data: capacityFields(body) });
  await logOp(publisherUserId, "CAPACITY_UPDATE", "capacity", capacityId);
  void locateAndSuggestCapacity(capacityId).catch((error) => console.error("suggest-capacity", error));
  return next;
}

export async function closeCapacity(capacityId: string, publisherUserId: string) {
  const current = await prisma.capacity.findUnique({ where: { id: capacityId } });
  if (!current || current.publisherUserId !== publisherUserId) throw new Error("运力不存在");
  if (current.status === "MATCHED") throw new Error("这条运力已经匹配成订单，请到订单里取消");
  if (current.status === "CLOSED") return current;
  const next = await prisma.capacity.update({ where: { id: capacityId }, data: { status: "CLOSED" } });
  await logOp(publisherUserId, "CAPACITY_CLOSE", "capacity", capacityId);
  return next;
}

async function negotiationShipment(body: Record<string, unknown>, capacityId: string, customerId: string, price: bigint, deadline: Date | null) {
  const parsed = parseOrderBody(body);
  return prisma.capacityNegotiation.create({
    data: {
      capacityId,
      customerId,
      priceVnd: price,
      status: deadline ? NegotiationStatus.PENDING : NegotiationStatus.ACCEPTED,
      originProvince: parsed.originProvince,
      originCity: parsed.originCity,
      originAddress: parsed.originAddress,
      originContact: parsed.originContact,
      originPhone: parsed.originPhone,
      destProvince: parsed.destProvince,
      destCity: parsed.destCity,
      destAddress: parsed.destAddress,
      destContact: parsed.destContact,
      destPhone: parsed.destPhone,
      cargoType: parsed.cargoType,
      packaging: parsed.packaging,
      weightTons: parsed.weightTons,
      pickupAt: parsed.pickupAt,
      etaAt: parsed.etaAt ?? parsed.pickupAt,
      note: parsed.note,
      respondDeadline: deadline,
    },
  });
}

async function orderFromNegotiation(negId: string, actorId: string) {
  const neg = await prisma.capacityNegotiation.findUnique({ where: { id: negId }, include: { capacity: true } });
  if (!neg) throw new Error("协商不存在");
  const cfg = await getConfig();
  const publisher = await prisma.user.findUnique({ where: { id: neg.capacity.publisherUserId } });
  const acceptedBy = publisher?.role === "CARRIER_SUB" ? publisher.parentUserId || publisher.id : neg.capacity.publisherUserId;
  const bps = cfg.commissionBps;
  const cargoName = `${neg.cargoType}/${neg.packaging}/${neg.weightTons}吨`;
  const order = await prisma.order.create({
    data: {
      orderNo: genOrderNo(),
      customerId: neg.customerId,
      ...settled(neg.priceVnd, bps),
      matchPath: MatchPath.C,
      originLat: placeFromText([neg.originAddress, neg.originCity, neg.originProvince].join(" "))?.lat ?? null,
      originLng: placeFromText([neg.originAddress, neg.originCity, neg.originProvince].join(" "))?.lng ?? null,
      destLat: placeFromText([neg.destAddress, neg.destCity, neg.destProvince].join(" "))?.lat ?? null,
      destLng: placeFromText([neg.destAddress, neg.destCity, neg.destProvince].join(" "))?.lng ?? null,
      pickupAddress: [neg.originProvince, neg.originCity, neg.originAddress].filter(Boolean).join(" "),
      pickupContact: neg.originContact,
      pickupPhone: neg.originPhone,
      pickupAt: neg.pickupAt,
      deliveryAddress: [neg.destProvince, neg.destCity, neg.destAddress].filter(Boolean).join(" "),
      deliveryContact: neg.destContact,
      deliveryPhone: neg.destPhone,
      cargoName,
      cargoWeightKg: neg.weightTons * 1000,
      cargoVolumeM3: 0,
      vehicleType: neg.capacity.vehicleType,
      cargoType: neg.cargoType,
      packaging: neg.packaging,
      originProvince: neg.originProvince,
      originCity: neg.originCity,
      originAddress: neg.originAddress,
      destProvince: neg.destProvince,
      destCity: neg.destCity,
      destAddress: neg.destAddress,
      weightTons: neg.weightTons,
      etaAt: neg.etaAt,
      targetPriceVnd: neg.priceVnd,
      customerBidVnd: neg.priceVnd,
      commissionBps: bps,
      acceptedByUserId: acceptedBy,
      assignedToUserId: publisher?.role === "CARRIER_SUB" ? publisher.id : null,
      capacityId: neg.capacityId,
      statusLogs: { create: { toStatus: OrderStatus.PENDING_EXECUTION, note: "运力匹配成功，直接进入待执行", operatorId: actorId } },
    },
  });
  await prisma.capacityNegotiation.update({ where: { id: negId }, data: { status: NegotiationStatus.ACCEPTED, orderId: order.id } });
  await prisma.capacity.update({ where: { id: neg.capacityId }, data: { status: "MATCHED" } });
  void ensureOrderCoords(order.id).catch(() => undefined);
  if (publisher?.role === "CARRIER_SUB" && publisher.parentUserId) {
    await notify(publisher.parentUserId, "运力协商已接受", `司机已接受协商，订单 ${order.orderNo} 已进入待执行`);
  }
  await logOp(actorId, "CAPACITY_MATCH", "order", order.id);
  return order;
}

export async function matchCapacity(capacityId: string, customerId: string, body: Record<string, unknown>) {
  const cap = await prisma.capacity.findUnique({ where: { id: capacityId } });
  const block = capacityMatchBlock(cap?.status);
  if (block || !cap) throw new Error(block || "找不到这条运力");
  const acceptExpected = Boolean(body.acceptExpected);
  const cfg = await getConfig();
  if (acceptExpected) {
    const neg = await negotiationShipment(body, capacityId, customerId, cap.expectedPriceVnd, null);
    return orderFromNegotiation(neg.id, customerId);
  }
  const price = toBigIntMoney(body.priceVnd as number);
  const neg = await negotiationShipment(body, capacityId, customerId, price, addMinutes(new Date(), cfg.negotiateMinutes));
  await notify(cap.publisherUserId, "新的运力协商", `客户提出价格 ${price.toString()} VND，请确认或拒绝。`, {
    negId: neg.id,
    href: "/driver/capacity",
  });
  await logOp(customerId, "CAPACITY_NEGOTIATE", "capacity", capacityId);
  return neg;
}

export async function respondNegotiation(negId: string, userId: string, accept: boolean) {
  const neg = await prisma.capacityNegotiation.findUnique({ where: { id: negId }, include: { capacity: true } });
  if (!neg || neg.status !== NegotiationStatus.PENDING) throw new Error("协商已结束");
  if (neg.capacity.publisherUserId !== userId) throw new Error("无权处理该协商");
  if (!accept) {
    const updated = await prisma.capacityNegotiation.update({ where: { id: negId }, data: { status: NegotiationStatus.REJECTED } });
    await notify(neg.customerId, "司机未接受协商价", "你可以再次发起协商");
    await logOp(userId, "CAPACITY_REJECT", "capacity", neg.capacityId);
    return updated;
  }
  return orderFromNegotiation(negId, userId);
}

function point(lat?: number | null, lng?: number | null) {
  if (lat == null || lng == null || !Number.isFinite(lat) || !Number.isFinite(lng)) return null;
  return { lat, lng };
}

async function persistSuggestions(
  order: {
    id: string;
    customerId: string;
    orderNo: string;
    originLat: number | null;
    originLng: number | null;
    destLat: number | null;
    destLng: number | null;
    pickupAt?: Date | null;
    vehicleType?: string | null;
    weightTons?: number | null;
    cargoType?: string | null;
  },
  capacities: Array<{
    id: string;
    publisherUserId: string;
    locationLat: number | null;
    locationLng: number | null;
    destLat: number | null;
    destLng: number | null;
    destPreference: string | null;
    availableFrom?: Date | null;
    availableTo?: Date | null;
    vehicleType?: string | null;
    loadTons?: number | null;
    cargoTypes?: string | null;
    airportOk?: boolean;
    portOk?: boolean;
  }>
) {
  const cfg = await getConfig();
  const deadline = addMinutes(new Date(), cfg.negotiateMinutes);
  for (const cap of capacities) {
    const scored = scoreRouteFit({
      orderOrigin: point(order.originLat, order.originLng),
      orderDest: point(order.destLat, order.destLng),
      pickupAt: order.pickupAt,
      vehicleType: order.vehicleType,
      weightTons: order.weightTons,
      cargoType: order.cargoType,
      capLocation: point(cap.locationLat, cap.locationLng),
      capDest: point(cap.destLat, cap.destLng),
      availableFrom: cap.availableFrom,
      availableTo: cap.availableTo,
      capVehicleType: cap.vehicleType,
      loadTons: cap.loadTons,
      cargoTypes: cap.cargoTypes,
      airportOk: cap.airportOk,
      portOk: cap.portOk,
    });
    if (!scored || scored.score < SUGGEST_MIN_SCORE) continue;
    const existing = await prisma.matchSuggestion.findUnique({
      where: { orderId_capacityId: { orderId: order.id, capacityId: cap.id } },
    });
    if (existing) {
      // 已过期/已处理的建议不再复活，避免反复出现与重复提醒
      if (existing.status === "PENDING") {
        await prisma.matchSuggestion.update({
          where: { id: existing.id },
          data: {
            distanceKm: scored.distanceKm,
            basis: scored.basis,
            score: scored.score,
            reason: scored.reason,
            deadline: existing.deadline && existing.deadline > new Date() ? existing.deadline : deadline,
          },
        });
      }
      continue;
    }
    const created = await prisma.matchSuggestion.create({
      data: {
        orderId: order.id,
        capacityId: cap.id,
        distanceKm: scored.distanceKm,
        basis: scored.basis,
        score: scored.score,
        reason: scored.reason,
        status: "PENDING",
        deadline,
      },
    });
    // 仅首次创建时通知一次，避免轮询/重算反复弹窗；通知内带确认入口标记
    await notify(
      order.customerId,
      "发现顺路运力",
      `订单 ${order.orderNo}：${scored.reason}。请在 ${cfg.negotiateMinutes} 分钟内确认匹配。`,
      { suggestId: created.id, href: "/orders" }
    );
    await notify(
      cap.publisherUserId,
      "发现顺路货源",
      `客户订单 ${order.orderNo}：${scored.reason}。请在 ${cfg.negotiateMinutes} 分钟内确认匹配。`,
      { suggestId: created.id, href: "/driver/capacity" }
    );
  }
}

export async function locateAndSuggestOrder(orderId: string) {
  const order = await prisma.order.findUnique({ where: { id: orderId } });
  if (!order || (order.status !== OrderStatus.OPEN && order.status !== OrderStatus.BIDDING)) return;
  const origin =
    order.originLat != null && order.originLng != null
      ? { lat: order.originLat, lng: order.originLng }
      : await geocodeAddress({ address: order.originAddress, ward: order.originCity, province: order.originProvince });
  const dest =
    order.destLat != null && order.destLng != null
      ? { lat: order.destLat, lng: order.destLng }
      : await geocodeAddress({ address: order.destAddress, ward: order.destCity, province: order.destProvince });
  let routeDistanceKm = order.routeDistanceKm;
  let routeDurationMin = order.routeDurationMin;
  let routeSource = order.routeSource;
  if (origin && dest) {
    const route = await routeEstimate(origin, dest);
    routeDistanceKm = route.distanceKm;
    routeDurationMin = route.durationMin;
    routeSource = route.source;
  }
  const updated = await prisma.order.update({
    where: { id: orderId },
    data: {
      originLat: origin?.lat ?? order.originLat,
      originLng: origin?.lng ?? order.originLng,
      destLat: dest?.lat ?? order.destLat,
      destLng: dest?.lng ?? order.destLng,
      routeDistanceKm,
      routeDurationMin,
      routeSource,
    },
  });
  const caps = await prisma.capacity.findMany({ where: { status: "OPEN" } });
  await persistSuggestions(updated, caps);
}

export async function locateAndSuggestCapacity(capacityId: string) {
  const cap = await prisma.capacity.findUnique({ where: { id: capacityId } });
  if (!cap || cap.status !== "OPEN") return;
  const location =
    cap.locationLat != null && cap.locationLng != null ? { lat: cap.locationLat, lng: cap.locationLng } : await geocode(cap.location);
  const dest =
    cap.destLat != null && cap.destLng != null
      ? { lat: cap.destLat, lng: cap.destLng }
      : cap.destPreference
        ? await geocode(cap.destPreference)
        : null;
  const updated = await prisma.capacity.update({
    where: { id: capacityId },
    data: {
      locationLat: location?.lat ?? cap.locationLat,
      locationLng: location?.lng ?? cap.locationLng,
      destLat: dest?.lat ?? cap.destLat,
      destLng: dest?.lng ?? cap.destLng,
    },
  });
  const orders = await prisma.order.findMany({ where: { status: { in: [OrderStatus.OPEN, OrderStatus.BIDDING] } } });
  for (const order of orders) await persistSuggestions(order, [updated]);
}

export async function listSuggestions(userId: string) {
  const [orders, caps] = await Promise.all([
    prisma.order.findMany({ where: { customerId: userId }, select: { id: true } }),
    prisma.capacity.findMany({ where: { publisherUserId: userId }, select: { id: true } }),
  ]);
  const orderIds = orders.map((row) => row.id);
  const capIds = caps.map((row) => row.id);
  if (!orderIds.length && !capIds.length) return [];
  const rows = await prisma.matchSuggestion.findMany({
    where: {
      status: { in: ["PENDING", "CUSTOMER_OK", "DRIVER_OK"] },
      OR: [...(orderIds.length ? [{ orderId: { in: orderIds } }] : []), ...(capIds.length ? [{ capacityId: { in: capIds } }] : [])],
    },
    orderBy: { createdAt: "desc" },
    take: 30,
  });
  if (!rows.length) return [];
  const orderRows = await prisma.order.findMany({
    where: { id: { in: rows.map((row) => row.orderId) } },
    select: {
      id: true,
      orderNo: true,
      customerId: true,
      pickupAddress: true,
      deliveryAddress: true,
      originAddress: true,
      destAddress: true,
    },
  });
  const capRows = await prisma.capacity.findMany({
    where: { id: { in: rows.map((row) => row.capacityId) } },
    select: { id: true, publisherUserId: true, location: true, destPreference: true, expectedPriceVnd: true },
  });
  const orderMap = new Map(orderRows.map((row) => [row.id, row]));
  const capMap = new Map(capRows.map((row) => [row.id, row]));
  return rows.flatMap((row) => {
    const order = orderMap.get(row.orderId);
    const cap = capMap.get(row.capacityId);
    if (!order || !cap) return [];
    const mine = order.customerId === userId ? "customer" : "driver";
    return [
      {
        id: row.id,
        status: row.status,
        distanceKm: row.distanceKm,
        basis: row.basis,
        score: row.score,
        reason: row.reason,
        deadline: row.deadline,
        orderNo: order.orderNo,
        orderId: order.id,
        pickup: order.originAddress || order.pickupAddress,
        delivery: order.destAddress || order.deliveryAddress,
        location: cap.location,
        destPreference: cap.destPreference,
        expectedPriceVnd: cap.expectedPriceVnd.toString(),
        mine,
        waiting: (mine === "customer" && row.status === "CUSTOMER_OK") || (mine === "driver" && row.status === "DRIVER_OK"),
      },
    ];
  });
}

export async function respondSuggestion(id: string, userId: string, accept: boolean) {
  const row = await prisma.matchSuggestion.findUnique({ where: { id } });
  if (!row || row.status === "MATCHED" || row.status === "REJECTED" || row.status === "EXPIRED") throw new Error("撮合建议已处理或已过期");
  if (row.deadline && row.deadline.getTime() < Date.now()) {
    await prisma.matchSuggestion.update({ where: { id }, data: { status: "EXPIRED" } });
    throw new Error("撮合建议已过期");
  }
  const [order, cap] = await Promise.all([
    prisma.order.findUnique({ where: { id: row.orderId } }),
    prisma.capacity.findUnique({ where: { id: row.capacityId } }),
  ]);
  if (!order || !cap) throw new Error("订单或运力不存在");
  const isCustomer = order.customerId === userId;
  const isDriver = cap.publisherUserId === userId;
  if (!isCustomer && !isDriver) throw new Error("无权处理该撮合");
  if (!accept) {
    await prisma.matchSuggestion.update({ where: { id }, data: { status: "REJECTED" } });
    await notify(isCustomer ? cap.publisherUserId : order.customerId, "对方未确认撮合", `订单 ${order.orderNo} 的附近匹配未达成`);
    return { status: "REJECTED" };
  }
  const next = isCustomer ? (row.status === "DRIVER_OK" ? "MATCHED" : "CUSTOMER_OK") : row.status === "CUSTOMER_OK" ? "MATCHED" : "DRIVER_OK";
  if ((isCustomer && row.status === "CUSTOMER_OK") || (isDriver && row.status === "DRIVER_OK")) return { status: row.status };
  if (next !== "MATCHED") {
    await prisma.matchSuggestion.update({ where: { id }, data: { status: next } });
    const peerId = isCustomer ? cap.publisherUserId : order.customerId;
    await notify(
      peerId,
      "对方已确认顺路撮合",
      `订单 ${order.orderNo}：${row.reason || `装货距离约 ${row.distanceKm} 公里`}。请点击确认完成撮合。`,
      { suggestId: id, href: isCustomer ? "/driver/capacity" : "/orders" }
    );
    return { status: next };
  }
  const unavailable = capacityMatchBlock(cap.status);
  if (unavailable) throw new Error(unavailable);
  const openish: OrderStatus[] = [OrderStatus.OPEN, OrderStatus.BIDDING];
  if (!openish.includes(order.status)) throw new Error("订单已不在撮合中");
  const price = order.targetPriceVnd && order.targetPriceVnd > 0n ? order.targetPriceVnd : cap.expectedPriceVnd;
  const cfg = await getConfig();
  const bps = order.commissionBps ?? cfg.commissionBps;
  const publisher = await prisma.user.findUnique({ where: { id: cap.publisherUserId } });
  const acceptedBy = publisher?.role === "CARRIER_SUB" ? publisher.parentUserId || publisher.id : cap.publisherUserId;
  await prisma.order.update({
    where: { id: order.id },
    data: {
      ...settled(price, bps),
      matchPath: MatchPath.C,
      vehicleType: order.vehicleType || cap.vehicleType,
      acceptedByUserId: acceptedBy,
      assignedToUserId: publisher?.role === "CARRIER_SUB" ? publisher.id : null,
      capacityId: cap.id,
      targetPriceVnd: order.targetPriceVnd || price,
      customerBidVnd: order.customerBidVnd || price,
      commissionBps: bps,
      statusLogs: { create: { fromStatus: order.status, toStatus: OrderStatus.PENDING_EXECUTION, note: "双方确认附近撮合，直接进入待执行", operatorId: userId } },
    },
  });
  await prisma.capacity.update({ where: { id: cap.id }, data: { status: "MATCHED" } });
  await prisma.matchSuggestion.update({ where: { id }, data: { status: "MATCHED" } });
  await prisma.matchSuggestion.updateMany({
    where: {
      id: { not: id },
      status: { in: ["PENDING", "CUSTOMER_OK", "DRIVER_OK"] },
      OR: [{ orderId: order.id }, { capacityId: cap.id }],
    },
    data: { status: "REJECTED" },
  });
  await notify(order.customerId, "撮合已达成", `订单 ${order.orderNo} 已进入待执行`);
  await notify(cap.publisherUserId, "撮合已达成", `订单 ${order.orderNo} 已进入待执行`);
  if (publisher?.role === "CARRIER_SUB" && publisher.parentUserId) {
    await notify(publisher.parentUserId, "运力已撮合", `订单 ${order.orderNo} 已进入待执行`);
  }
  await logOp(userId, "SUGGEST_MATCH", "order", order.id);
  return { status: "MATCHED" };
}

export function stripCustomer<T extends Record<string, unknown>>(order: T) {
  const hidden = ["platformFeeVnd", "driverIncomeVnd", "commissionBps"];
  const clone = serializeMoney(order);
  for (const key of hidden) delete clone[key];
  return clone;
}
