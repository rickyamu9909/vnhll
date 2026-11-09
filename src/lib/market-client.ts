/** 已点「前往提货」及之后节点：不可取消/退回大厅（双击撤销「前往提货」后可再取消） */
const BLOCK_CANCEL_STAGES = ["going_pickup", "picked", "transit", "delivered"] as const;

/** 前端/服务端共用：待执行且尚未点「前往提货」时可取消履约退回大厅 */
export function canReleaseBeforePickup(order: { status?: string | null; driverStage?: string | null }) {
  if (!["PENDING_EXECUTION", "MATCHED"].includes(String(order.status || ""))) return false;
  const stage = String(order.driverStage || "");
  return !(BLOCK_CANCEL_STAGES as readonly string[]).includes(stage);
}

/** 匹配早期：直接取消为终态 CANCELLED */
export function canHardCancelStatus(status?: string | null) {
  return ["OPEN", "BIDDING", "PENDING_CONFIRM", "FAILED", "REJECTED", "PENDING_REVIEW"].includes(String(status || ""));
}

/** 客户取消按钮：早期硬取消，或待执行且未点前往提货时退回大厅 */
export function canCustomerCancel(order: { status?: string | null; driverStage?: string | null }) {
  return canHardCancelStatus(order.status) || canReleaseBeforePickup(order);
}
