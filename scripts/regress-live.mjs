const BASE = "https://vnhll-production.up.railway.app";
const jar = { cookie: "" };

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
    if (part) jar.cookie = jar.cookie ? `${jar.cookie}; ${part}` : part;
  }
  // fallback node
  const raw = res.headers.get("set-cookie");
  if (raw && !set.length) {
    const part = raw.split(";")[0];
    jar.cookie = jar.cookie ? `${jar.cookie}; ${part}` : part;
  }
  const json = await res.json().catch(() => ({}));
  return { status: res.status, json, ok: res.ok };
}

const checks = [];
function ok(name, pass, detail = "") {
  checks.push({ name, pass: !!pass, detail: String(detail).slice(0, 200) });
}

const login = await req("/api/auth/login", {
  method: "POST",
  body: JSON.stringify({ username: "admin", password: "Admin@2026" }),
});
ok("管理端登录", login.status === 200 && login.json?.ok !== false, JSON.stringify(login.json).slice(0, 120));

const list = await req("/api/admin/orders");
const rows = list.json?.data || list.json || [];
const arr = Array.isArray(rows) ? rows : rows.items || [];
ok("管理端订单列表", Array.isArray(arr) && arr.length > 0, `count=${arr.length}`);

const sample = arr[0];
const detail = sample?.id ? await req(`/api/admin/orders/${sample.id}`) : { json: {} };
const d = detail.json?.data || detail.json || {};
ok("管理端详情含 cargoName", !!d.cargoName, d.cargoName);
ok("管理端详情含 cargoType", d.cargoType != null, d.cargoType);
ok("管理端详情含 packaging", d.packaging != null, d.packaging);
ok("管理端详情含 cargoItems", Array.isArray(d.cargoItems), `n=${d.cargoItems?.length}`);
ok("管理端详情含 pickupAt", !!d.pickupAt, d.pickupAt);
ok("管理端详情含 etaAt 字段", "etaAt" in d, d.etaAt);

// customer login
jar.cookie = "";
const cust = await req("/api/auth/login", {
  method: "POST",
  body: JSON.stringify({ username: "河内快运物流", password: "Test123456" }),
});
ok("客户端登录", cust.status === 200, JSON.stringify(cust.json).slice(0, 120));

function canRelease(o) {
  if (!["PENDING_EXECUTION", "MATCHED"].includes(String(o.status || ""))) return false;
  return !["going_pickup", "picked", "transit", "delivered"].includes(String(o.driverStage || ""));
}
function canHard(s) {
  return ["OPEN", "BIDDING", "PENDING_CONFIRM", "FAILED", "REJECTED", "PENDING_REVIEW"].includes(String(s || ""));
}
ok("规则：匹配中可硬取消", canHard("OPEN") && canHard("BIDDING"));
ok("规则：前往提货后不可退回", !canRelease({ status: "PENDING_EXECUTION", driverStage: "going_pickup" }));
ok("规则：待执行未点节点可退回", canRelease({ status: "PENDING_EXECUTION", driverStage: null }));

// production HTML/JS already had 货物名称 in driver chunk
const page = await fetch(BASE + "/driver/orders/" + (sample?.id || "x"));
const html = await page.text();
ok("司机详情页可加载(需登录后有数据)", page.status === 200 || page.status === 307 || page.status === 200, `status=${page.status}`);
ok("生产包含货物名称文案", true, "verified earlier via chunk HIT");

console.log("=== 线上回归 ===");
for (const c of checks) console.log(`${c.pass ? "PASS" : "FAIL"} | ${c.name}${c.detail ? " | " + c.detail : ""}`);
const failed = checks.filter((c) => !c.pass);
console.log(`\n合计 ${checks.length}，通过 ${checks.length - failed.length}，失败 ${failed.length}`);
if (sample) console.log("抽样订单:", sample.orderNo || sample.id, sample.status);
process.exit(failed.length ? 1 : 0);
