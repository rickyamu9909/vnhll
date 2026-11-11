"use client";

import { useEffect } from "react";
import { useRouter } from "next/navigation";
import { Card } from "antd";
import { DriverShell } from "@/components/DriverShell";

/** 旧「我的任务」路由：子账号进执行页，主账号进我的订单 */
export default function TasksRedirectPage() {
  const router = useRouter();
  useEffect(() => {
    (async () => {
      const { apiFetch } = await import("@/lib/client");
      const me = await apiFetch<{ role?: string }>("/api/auth/me");
      if (me.data?.role === "CARRIER_SUB") router.replace("/driver/crew");
      else router.replace("/driver/orders");
    })();
  }, [router]);
  return (
    <DriverShell>
      <Card loading />
    </DriverShell>
  );
}
