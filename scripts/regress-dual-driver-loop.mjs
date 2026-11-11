/**
 * 全量闭环：管理建车队 → 加子账号 → 代客建单 → 主账号接单 → 列表分配 → 子账号任务/无价格 → 前往提货 → 轨迹上报
 */
import fs from "fs";
import path from "path";

const BASE = process.env.ANTS_BASE || "https://vnhll-production.up.railway.app";
const PNG =
  "data:image/png;base64,iVBORw0KGgoAAAANSUhEUgAAAAEAAAABCAYAAAAfFcSJAAAADUlEQVR42mP8z8BQDwAEhQGAhKmMIQAAAABJRU5ErkJggg==";

const jar = { cookie: "" };
const checks = [];
const stamp = Date.now().toString(36);
const companyUser = `fleet_${stamp}`;
const subUser = `sub_${stamp}`;
const pass = "Test123456";

function ok(name, passFlag, detail = "") {
  checks.push({ name, pass: !!passFlag, detail: String(detail).slice(0, 240) });
}

async function req(path, opts = {}) {
  const res = await fetch(BASE + path, {
    ...opts,
    headers: {
      "Content-Type": "application/json",
      ...(jar.cookie ? { Cookie: jar.cookie } : {}),
      ...(opts.headers || {}),
    },
  });
  const set = res.headers.getSetCookie?.() || [];
  for (const c of set) {
    const part = c.split(";")[0];
    if (part.startsWith("ynhll_token=")) jar.cookie = part;
  }
  const raw = res.headers.get("set-cookie");
  if (raw && !set.length) {
    const part = raw.split(";")[0];
    if (part.startsWith("ynhll_token=")) jar.cookie = part;
  }
  const json = await res.json().catch(() => ({}));
  return { status: res.status, json, ok: res.ok && json?.ok !== false, data: json?.data ?? json };
}

function clearJar() {
  jar.cookie = "";
}

async function login(username, password, appMode) {
  clearJar();
  return req("/api/auth/login", {
    method: "POST",
    body: JSON.stringify({ username, password, appMode }),
  });
}

const admin = await login("admin", "Admin@2026");
ok("管理端登录", admin.ok, JSON.stringify(admin.json).slice(0, 120));

const customers = await req("/api/admin/customers");
const customerList = Array.isArray(customers.data) ? customers.data : customers.data?.items || [];
const customer = customerList.find((c) => c.status === "ACTIVE" || !c.status) || customerList[0];
ok("找到可用客户", !!customer?.id, customer?.username || customer?.id);

const createdCarrier = await req("/api/admin/drivers", {
  method: "POST",
  body: JSON.stringify({
    mode: "account",
    kind: "COMPANY",
    username: companyUser,
    password: pass,
    contactPhone: "0900000001",
    contactName: "回归车队",
    companyName: `回归车队${stamp}`,
    address: "Hanoi",
    licenseNo: PNG,
  }),
});
ok("管理员创建车队主账号", createdCarrier.ok, JSON.stringify(createdCarrier.json).slice(0, 160));

const orderBody = {
  customerId: customer.id,
  cargoName: "回归货物",
  cargoType: "GENERAL",
  packaging: "CARTON",
  weightTons: 2,
  vehicleType: "TON_5",
  targetPriceVnd: 1500000,
  pickupAddress: "Cảng Đồng Nai",
  pickupContact: "A",
  pickupPhone: "0901111111",
  deliveryAddress: "Cát Lái",
  deliveryContact: "B",
  deliveryPhone: "0902222222",
  pickupAt: new Date(Date.now() + 3600_000).toISOString(),
  etaAt: new Date(Date.now() + 7200_000).toISOString(),
  items: [{ lengthCm: 100, widthCm: 80, heightCm: 60, quantity: 1 }],
};
const createdOrder = await req("/api/admin/orders", { method: "POST", body: JSON.stringify(orderBody) });
const orderId = createdOrder.data?.id;
const orderNo = createdOrder.data?.orderNo;
ok("管理员代客建单(Path A)", createdOrder.ok && !!orderId, `${orderNo || ""} ${createdOrder.json?.message || ""}`);

const fleetLogin = await login(companyUser, pass);
ok("车队主账号登录", fleetLogin.ok && fleetLogin.data?.role === "CARRIER_MAIN", fleetLogin.data?.role);
ok("车队 carrierKind=COMPANY", fleetLogin.data?.carrierKind === "COMPANY", fleetLogin.data?.carrierKind);
ok("主账号落地非 crew", !String(fleetLogin.data?.redirectTo || "").includes("/driver/crew"), fleetLogin.data?.redirectTo);

const me = await req("/api/auth/me");
ok("me 含 carrierKind", me.data?.carrierKind === "COMPANY", JSON.stringify(me.data));

const addSub = await req("/api/driver/team", {
  method: "POST",
  body: JSON.stringify({
    name: "子司机",
    phone: "0903333333",
    username: subUser,
    password: pass,
    plateNumber: `51A-${stamp.slice(-4)}`,
    vehicleType: "TON_5",
    loadTons: 5,
  }),
});
ok("车队添加子账号", addSub.ok, JSON.stringify(addSub.json).slice(0, 160));
const subId = addSub.data?.id;

const hall = await req("/api/driver/orders");
const hallRows = Array.isArray(hall.data) ? hall.data : [];
const inHall = hallRows.some((r) => r.id === orderId);
ok("大厅可见新单", inHall, `hall=${hallRows.length}`);

const accept = await req(`/api/driver/orders/${orderId}`, {
  method: "POST",
  body: JSON.stringify({ action: "accept" }),
});
ok("车队接单", accept.ok, JSON.stringify(accept.json).slice(0, 160));

const mine = await req("/api/driver/orders?scope=mine");
const mineRows = Array.isArray(mine.data) ? mine.data : [];
const mineOrder = mineRows.find((r) => r.id === orderId);
ok("我的订单可见已接单", !!mineOrder && mineOrder.status === "PENDING_EXECUTION", mineOrder?.status);
ok("列表含价格字段(主账号)", mineOrder?.dealPriceVnd != null || mineOrder?.targetPriceVnd != null, String(mineOrder?.targetPriceVnd));

const assign = await req(`/api/driver/orders/${orderId}`, {
  method: "POST",
  body: JSON.stringify({ action: "assign", subUserId: subId }),
});
ok("列表同接口分配子账号", assign.ok, JSON.stringify(assign.json).slice(0, 160));

const mine2 = await req("/api/driver/orders?scope=mine");
const assigned = (Array.isArray(mine2.data) ? mine2.data : []).find((r) => r.id === orderId);
ok("分配后列表显示 assignedTo", !!assigned?.assignedToUserId && assigned.assignedToUserId === subId, assigned?.assignedToName);

const subLogin = await login(subUser, pass, "crew");
ok("子账号登录", subLogin.ok && subLogin.data?.role === "CARRIER_SUB", subLogin.data?.role);
ok("子账号 redirect 执行页", String(subLogin.data?.redirectTo || "").includes("/driver/crew"), subLogin.data?.redirectTo);

const crewList = await req("/api/driver/orders?scope=crew");
const crewRows = Array.isArray(crewList.data) ? crewList.data : [];
const crewOrder = crewRows.find((r) => r.id === orderId);
ok("子账号任务列表可见被分配单", !!crewOrder, `n=${crewRows.length}`);
ok("子账号任务无价格", !crewOrder?.dealPriceVnd && !crewOrder?.targetPriceVnd && !crewOrder?.platformFeeVnd && !crewOrder?.driverIncomeVnd, JSON.stringify(crewOrder || {}).slice(0, 120));

const hallSub = await req("/api/driver/orders");
ok("子账号大厅为空", Array.isArray(hallSub.data) && hallSub.data.length === 0, `n=${hallSub.data?.length}`);

const bidDeny = await req(`/api/driver/orders/${orderId}`, {
  method: "POST",
  body: JSON.stringify({ action: "bid", priceVnd: 1000 }),
});
ok("子账号禁止报价", !bidDeny.ok, bidDeny.json?.message);

const detail = await req(`/api/driver/orders/${orderId}`);
ok("子账号详情无价格", !detail.data?.dealPriceVnd && !detail.data?.targetPriceVnd && !detail.data?.platformFeeVnd, JSON.stringify(detail.data || {}).slice(0, 120));

const stage = await req(`/api/driver/orders/${orderId}`, {
  method: "POST",
  body: JSON.stringify({ action: "stage", stage: "going_pickup" }),
});
ok("子账号前往提货", stage.ok, JSON.stringify(stage.json).slice(0, 160));

const active = await req("/api/driver/tracking");
const activeRows = Array.isArray(active.data) ? active.data : [];
ok("轨迹可上报列表含本单", activeRows.some((r) => r.id === orderId), `n=${activeRows.length}`);

const track = await req("/api/driver/tracking", {
  method: "POST",
  body: JSON.stringify({
    reports: [
      {
        orderId,
        lat: 10.812,
        lng: 106.732,
        speedKmh: 32,
        statusText: "前往提货",
        recordedAt: new Date().toISOString(),
      },
    ],
  }),
});
ok("子账号轨迹点上报", track.ok, JSON.stringify(track.json).slice(0, 160));

const personalDeny = await login(companyUser, pass);
const personalTeam = await req("/api/driver/team");
ok("车队可拉子账号列表", personalTeam.ok && (personalTeam.data?.subs || []).length >= 1);

const listPage = fs.readFileSync(path.join(process.cwd(), "src/app/driver/orders/page.tsx"), "utf8");
ok("源码：我的订单列表含分配司机", listPage.includes("driver.assign_driver") && listPage.includes('action: "assign"'));

console.log("=== 双司机闭环回归 ===");
for (const c of checks) console.log(`${c.pass ? "PASS" : "FAIL"} | ${c.name}${c.detail ? " | " + c.detail : ""}`);
const failed = checks.filter((c) => !c.pass);
console.log(`\n合计 ${checks.length}，通过 ${checks.length - failed.length}，失败 ${failed.length}`);
console.log(`账号: ${companyUser} / ${subUser}  订单: ${orderNo || orderId}`);
process.exit(failed.length ? 1 : 0);
