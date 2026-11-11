"use client";

import Link from "next/link";
import { useEffect, useMemo, useState } from "react";
import { usePathname, useRouter } from "next/navigation";
import { MenuOutlined } from "@ant-design/icons";
import { Alert, Button, Drawer, Layout, Menu, Space } from "antd";
import { LocaleSwitch } from "@/components/LocaleSwitch";
import { useI18n } from "@/components/I18nProvider";
import { apiFetch } from "@/lib/client";
import { canManageTeam, isCarrierSub } from "@/lib/carrier-access";
import { PendingBanner } from "@/components/PendingBanner";
import { TrackReporter } from "@/components/TrackReporter";

const { Header, Content } = Layout;

type Me = {
  role?: string;
  carrierKind?: string | null;
  displayName?: string | null;
};

function nativeAppMode(): "main" | "crew" | null {
  if (typeof window === "undefined") return null;
  const shell = (window as Window & { DriverShell?: { isNative?: boolean; appMode?: string } }).DriverShell;
  if (!shell?.isNative) return null;
  return shell.appMode === "crew" ? "crew" : "main";
}

export function DriverShell({ children }: { children: React.ReactNode }) {
  const pathname = usePathname();
  const router = useRouter();
  const { t } = useI18n();
  const [open, setOpen] = useState(false);
  const [me, setMe] = useState<Me | null>(null);
  const [wrongApp, setWrongApp] = useState<string | null>(null);
  const appMode = nativeAppMode();
  const sub = isCarrierSub(me?.role);
  const showTeam = canManageTeam(me?.role, me?.carrierKind);

  useEffect(() => {
    let stopped = false;
    (async () => {
      const res = await apiFetch<Me>("/api/auth/me");
      if (stopped || !res.ok || !res.data) return;
      setMe(res.data);
      const role = res.data.role;
      if (appMode === "main" && role === "CARRIER_SUB") {
        setWrongApp(t("driver.wrong_app_crew", "子账号请安装「执行版」App 登录履约，本包为主账号全功能版。"));
      } else if (appMode === "crew" && role === "CARRIER_MAIN") {
        setWrongApp(t("driver.wrong_app_main", "主账号请安装「主账号版」App。本包为车队子账号执行版。"));
      } else {
        setWrongApp(null);
      }
      if (role === "CARRIER_SUB" && !pathname.startsWith("/driver/crew") && !pathname.startsWith("/driver/orders/") && !pathname.startsWith("/driver/notifications") && pathname !== "/driver/login") {
        if (pathname === "/driver" || pathname.startsWith("/driver/capacity") || pathname.startsWith("/driver/team") || pathname === "/driver/orders" || pathname.startsWith("/driver/tasks")) {
          router.replace("/driver/crew");
        }
      }
    })();
    return () => {
      stopped = true;
    };
  }, [appMode, pathname, router, t]);

  const selected = pathname.startsWith("/driver/team")
    ? "team"
    : pathname.startsWith("/driver/capacity")
      ? "capacity"
      : pathname.startsWith("/driver/notifications")
        ? "notes"
        : pathname.startsWith("/driver/crew") || pathname.startsWith("/driver/tasks")
          ? "crew"
          : pathname.startsWith("/driver/orders")
            ? "mine"
            : "hall";

  const items = useMemo(() => {
    if (sub || appMode === "crew") {
      return [
        { key: "crew", label: <Link href="/driver/crew">{t("driver.crew_tasks", "我的任务")}</Link> },
        { key: "notes", label: <Link href="/driver/notifications">{t("driver.notes", "通知")}</Link> },
      ];
    }
    const list = [
      { key: "hall", label: <Link href="/driver">{t("driver.hall", "订单中心")}</Link> },
      { key: "mine", label: <Link href="/driver/orders">{t("driver.mine", "我的订单")}</Link> },
      { key: "capacity", label: <Link href="/driver/capacity">{t("driver.capacity", "运力")}</Link> },
    ];
    if (showTeam) list.push({ key: "team", label: <Link href="/driver/team">{t("driver.team", "司机管理")}</Link> });
    list.push({ key: "notes", label: <Link href="/driver/notifications">{t("driver.notes", "通知")}</Link> });
    return list;
  }, [sub, appMode, showTeam, t]);

  const brand =
    sub || appMode === "crew" ? t("driver.brand_crew", "ANTS 执行") : t("driver.brand", "ANTS 司机");

  return (
    <Layout className="page-shell" style={{ background: "transparent" }}>
      <Header className="shell-header" style={{ background: "#1d3557", display: "flex", alignItems: "center", gap: 8 }}>
        <Button className="shell-nav-mobile" size="small" icon={<MenuOutlined />} onClick={() => setOpen(true)} />
        <div className="shell-brand">{brand}</div>
        <Menu className="shell-nav-desktop" theme="dark" mode="horizontal" selectedKeys={[selected]} items={items} />
        <Space style={{ marginLeft: "auto" }}>
          <LocaleSwitch />
          <Button
            size="small"
            onClick={async () => {
              await apiFetch("/api/auth/logout", { method: "POST" });
              router.push(appMode === "crew" ? "/driver/login?app=crew" : "/driver/login");
            }}
          >
            {t("driver.logout", "退出")}
          </Button>
        </Space>
      </Header>
      <Drawer title={t("nav.menu", "菜单")} placement="left" open={open} onClose={() => setOpen(false)} width={280}>
        <Menu mode="inline" selectedKeys={[selected]} items={items} onClick={() => setOpen(false)} />
      </Drawer>
      <Content className="page-content" style={{ maxWidth: 1100, width: "100%", margin: "24px auto", padding: "0 16px" }}>
        {wrongApp ? (
          <Alert
            type="error"
            showIcon
            style={{ marginBottom: 12 }}
            message={wrongApp}
            action={
              <Button
                size="small"
                danger
                onClick={async () => {
                  await apiFetch("/api/auth/logout", { method: "POST" });
                  router.push(appMode === "crew" ? "/driver/login?app=crew" : "/driver/login");
                }}
              >
                {t("driver.logout", "退出")}
              </Button>
            }
          />
        ) : null}
        {!wrongApp ? <TrackReporter /> : null}
        {!wrongApp ? <PendingBanner api="/api/driver/notifications" fallbackHref={sub ? "/driver/crew" : "/driver/capacity"} /> : null}
        {wrongApp ? null : children}
      </Content>
    </Layout>
  );
}
