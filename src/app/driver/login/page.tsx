"use client";

import { Suspense, useMemo, useState } from "react";
import Link from "next/link";
import { useRouter, useSearchParams } from "next/navigation";
import { Alert, Button, Card, Form, Input, Typography, message } from "antd";
import { LocaleSwitch } from "@/components/LocaleSwitch";
import { useI18n } from "@/components/I18nProvider";
import { apiFetch } from "@/lib/client";

function nativeAppMode(): "main" | "crew" | null {
  if (typeof window === "undefined") return null;
  const shell = (window as Window & { DriverShell?: { isNative?: boolean; appMode?: string } }).DriverShell;
  if (!shell?.isNative) return null;
  return shell.appMode === "crew" ? "crew" : "main";
}

function DriverLoginForm() {
  const router = useRouter();
  const search = useSearchParams();
  const { t } = useI18n();
  const [loading, setLoading] = useState(false);
  const nativeMode = useMemo(() => nativeAppMode(), []);
  const appMode = useMemo(() => {
    const q = search.get("app");
    if (q === "crew" || nativeMode === "crew") return "crew" as const;
    if (nativeMode === "main") return "main" as const;
    return null;
  }, [search, nativeMode]);
  const isCrew = appMode === "crew";
  const enforceApp = nativeMode != null || search.get("app") === "crew";

  return (
    <div className="auth-panel" style={{ maxWidth: 420, margin: "64px auto", padding: 16 }}>
      <div style={{ display: "flex", justifyContent: "space-between", marginBottom: 16, alignItems: "center" }}>
        <Typography.Title level={3} style={{ margin: 0 }}>
          {isCrew ? t("driver.brand_crew", "ANTS 执行") : t("auth.driver_entry", "司机端")} · {t("action.login", "登录")}
        </Typography.Title>
        <LocaleSwitch />
      </div>
      <Card>
        {isCrew ? (
          <Alert
            type="info"
            showIcon
            style={{ marginBottom: 12 }}
            message={t("driver.crew_login_tip", "执行版：仅车队子账号登录，查看被分配任务，不含价格。")}
          />
        ) : (
          <Alert
            type="info"
            showIcon
            style={{ marginBottom: 12 }}
            message={t("driver.main_login_tip", "主账号版：车队或个体司机登录，可接单看价；车队可分配子账号。")}
          />
        )}
        <Form
          layout="vertical"
          onFinish={async (values) => {
            setLoading(true);
            const res = await apiFetch<{
              role: string;
              carrierKind?: string | null;
              redirectTo?: string;
            }>("/api/auth/login", {
              method: "POST",
              body: JSON.stringify({ ...values, appMode }),
            });
            setLoading(false);
            if (!res.ok) return message.error(res.message || t("common.op_fail", "操作失败"));
            if (res.data?.role === "CUSTOMER" || res.data?.role === "ADMIN") return message.error(t("msg.fail", "失败"));

            if (enforceApp && isCrew && res.data?.role !== "CARRIER_SUB") {
              message.error(t("driver.wrong_app_main", "主账号请安装「主账号版」App。本包为车队子账号执行版。"));
              await apiFetch("/api/auth/logout", { method: "POST" });
              return;
            }
            if (enforceApp && !isCrew && res.data?.role === "CARRIER_SUB") {
              message.error(t("driver.wrong_app_crew", "子账号请安装「执行版」App 登录履约，本包为主账号全功能版。"));
              await apiFetch("/api/auth/logout", { method: "POST" });
              return;
            }

            if (res.data?.role === "CARRIER_SUB") router.push("/driver/crew");
            else router.push(res.data?.redirectTo || "/driver");
          }}
        >
          <Form.Item name="username" label={t("auth.username", "用户名")} rules={[{ required: true }]}>
            <Input />
          </Form.Item>
          <Form.Item name="password" label={t("auth.password", "密码")} rules={[{ required: true }]}>
            <Input.Password />
          </Form.Item>
          <Button type="primary" htmlType="submit" block loading={loading}>
            {t("action.login", "登录")}
          </Button>
        </Form>
        <div style={{ marginTop: 12, display: "flex", gap: 12, flexWrap: "wrap" }}>
          {!isCrew ? <Link href="/driver/register">{t("action.register", "注册")}</Link> : null}
          <Link href="/driver/download">{t("driver.app_download", "司机 App 下载")}</Link>
        </div>
      </Card>
    </div>
  );
}

export default function DriverLoginPage() {
  return (
    <Suspense fallback={<div style={{ padding: 24 }}>…</div>}>
      <DriverLoginForm />
    </Suspense>
  );
}
