import { HIDE_PRICE_KEYS } from "@/lib/crew";

/** 子账号：只履约，不看任何价格字段 */
export function stripCarrierSubPrices<T extends Record<string, unknown>>(order: T): T {
  const view = { ...order } as Record<string, unknown>;
  for (const key of HIDE_PRICE_KEYS) delete view[key];
  return view as T;
}

export function isCarrierMain(role?: string | null) {
  return role === "CARRIER_MAIN";
}

export function isCarrierSub(role?: string | null) {
  return role === "CARRIER_SUB";
}

export function canManageTeam(role?: string | null, carrierKind?: string | null) {
  return role === "CARRIER_MAIN" && carrierKind === "COMPANY";
}

/** 登录后落地页：执行壳 / 全功能壳 */
export function driverHomePath(role: string, appMode?: string | null) {
  if (appMode === "crew" || role === "CARRIER_SUB") return "/driver/crew";
  return "/driver";
}
