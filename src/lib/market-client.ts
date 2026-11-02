/** 前端/服务端共用：仅未提货前可取消履约退回大厅 */
export function canReleaseBeforePickup(order: { status?: string | null; driverStage?: string | null }) {
  if (!["PENDING_EXECUTION", "MATCHED"].includes(String(order.status || ""))) return false;
  const stage = String(order.driverStage || "");
  if (["picked", "transit", "delivered"].includes(stage)) return false;
  return true;
}
