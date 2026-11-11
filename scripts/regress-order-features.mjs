/**
 * 回归：静态检查关键页面是否含必需要素（构建产物 / 源码双检）
 */
import fs from "fs";
import path from "path";

const root = process.cwd();
const checks = [];

function ok(name, pass, detail = "") {
  checks.push({ name, pass: !!pass, detail });
}

function read(rel) {
  return fs.readFileSync(path.join(root, rel), "utf8");
}

const form = read("src/components/OrderFormFields.tsx");
ok("新建单含货物名称字段", form.includes('name="cargoName"') && form.includes("form.cargo_name"));

const cargoComp = read("src/components/OrderInfoGrid.tsx");
ok("货物明细为独立 Descriptions（避免 Item 嵌套失效）", cargoComp.includes("<Descriptions") && cargoComp.includes("order-info-grid"));
ok("货物明细含关键字段", ["form.cargo_name", "form.pickup_at", "form.eta", "form.type", "form.pack", "form.weight", "form.vehicle", "form.volume", "form.dims", "form.size_note"].every((k) => cargoComp.includes(k)));

const driver = read("src/app/driver/orders/[id]/page.tsx");
ok("司机详情使用 OrderInfoGrid", driver.includes("OrderInfoGrid"));
ok("司机详情取消履约按钮", driver.includes("canReleaseBeforePickup") && driver.includes("driver.release"));

const driverList = read("src/app/driver/orders/page.tsx");
ok("我的订单列表可分配司机", driverList.includes("driver.assign_driver") && driverList.includes('action: "assign"'));

const crew = read("src/app/crew/[token]/page.tsx");
ok("跟踪链接使用 OrderInfoGrid", crew.includes("OrderInfoGrid"));

const customer = read("src/app/orders/[id]/page.tsx");
ok("客户详情货物明细", customer.includes("OrderInfoGrid"));
ok("客户复制新建", customer.includes("action.copy"));
ok("客户取消订单", customer.includes("canCustomerCancel"));
ok("客户拒绝单条报价", customer.includes("reject_bid") && customer.includes("order.reject_bid"));

const admin = read("src/app/admin/orders/[id]/page.tsx");
ok("管理端货物明细", admin.includes("OrderInfoGrid"));
ok("管理端复制新建", admin.includes("action.copy") && admin.includes("/admin/orders/new?from="));
ok("管理端取消/退回", admin.includes("canHardCancelStatus") && admin.includes('patch(release ? "release" : "cancel"'));

const marketClient = read("src/lib/market-client.ts");
ok("取消规则：前往提货后不可取消", marketClient.includes("going_pickup") && marketClient.includes("BLOCK_CANCEL_STAGES"));

const market = read("src/lib/market.ts");
ok("rejectBid 实现", market.includes("export async function rejectBid"));
ok("客户待执行 cancel→release", market.includes("asCustomer: true"));
ok("管理端 adminCancelOrder", market.includes("export async function adminCancelOrder"));
ok("cargoName 写入 shipmentData", market.includes("parsed.cargoName"));

const orderForm = read("src/lib/order-form.ts");
ok("复制新建 omitSchedule", orderForm.includes("omitSchedule") && orderForm.includes("cargoName"));

const customerNew = read("src/app/orders/new/page.tsx");
ok("客户复制新建不带时间", customerNew.includes("omitSchedule: true"));

const ui = read("src/lib/ui-text.ts");
ok("中越：拒绝报价", ui.includes('"order.reject_bid": "拒绝该报价"') && ui.includes('"order.reject_bid": "Từ chối giá này"'));
ok("中越：货物名称", ui.includes('"form.cargo_name": "货物名称"') && ui.includes('"form.cargo_name": "Tên hàng"'));

const failed = checks.filter((c) => !c.pass);
console.log("=== 订单功能回归（源码静态）===");
for (const c of checks) {
  console.log(`${c.pass ? "PASS" : "FAIL"} | ${c.name}${c.detail ? " | " + c.detail : ""}`);
}
console.log(`\n合计 ${checks.length}，通过 ${checks.length - failed.length}，失败 ${failed.length}`);
process.exit(failed.length ? 1 : 0);
