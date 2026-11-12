"use client";

import { useEffect, useMemo, useState } from "react";
import { Alert, Button, Card, Space, Table, Typography, message } from "antd";
import { DriverShell } from "@/components/DriverShell";
import { orderColumns, orderLink } from "@/components/OrderListBits";
import { MobileListFooter, OrderResultCards } from "@/components/OrderResultCards";
import { QueryFields } from "@/components/QueryFields";
import { apiFetch } from "@/lib/client";
import { useI18n } from "@/components/I18nProvider";
import { canReleaseBeforePickup } from "@/lib/market-client";
import { orderMatches, orderQueryFields, type OrderListRow } from "@/lib/order-view";

export default function CrewTasksPage() {
  const { t } = useI18n();
  const [rows, setRows] = useState<OrderListRow[]>([]);
  const [loading, setLoading] = useState(true);
  const [query, setQuery] = useState<Record<string, string>>({});

  const load = async () => {
    setLoading(true);
    const res = await apiFetch<OrderListRow[]>("/api/driver/orders?scope=crew");
    setLoading(false);
    if (!res.ok) message.error(res.message || t("common.loading_fail", "加载失败"));
    else setRows(res.data || []);
  };

  useEffect(() => {
    void load();
    // eslint-disable-next-line react-hooks/exhaustive-deps
  }, [t]);

  const releaseOrder = (row: OrderListRow) => {
    void (async () => {
      const res = await apiFetch(`/api/driver/orders/${row.id}`, {
        method: "POST",
        body: JSON.stringify({ action: "release" }),
      });
      if (!res.ok) {
        message.error(res.message || t("common.op_fail", "操作失败"));
        return;
      }
      message.success(t("order.cancel_release_ok", "已退回匹配大厅"));
      void load();
    })();
  };

  const shown = useMemo(() => rows.filter((row) => orderMatches(row, query, t)), [rows, query, t]);

  const rowActions = (row: OrderListRow) => (
    <Space size={8} wrap>
      {orderLink(`/driver/orders/${row.id}`, t("action.detail", "详情"))}
      {canReleaseBeforePickup(row) ? (
        <Button size="small" danger onClick={() => releaseOrder(row)}>
          {t("order.cancel_release", "取消履约")}
        </Button>
      ) : null}
    </Space>
  );

  return (
    <DriverShell>
      <Typography.Title level={3} style={{ fontSize: 20 }}>
        {t("driver.crew_tasks", "我的任务")}
      </Typography.Title>
      <Alert
        type="info"
        showIcon
        style={{ marginBottom: 12 }}
        message={t("driver.sub_no_price", "车队分配任务：本页不含价格，请按地址完成提货与送达。")}
      />
      <Card styles={{ body: { padding: 12 } }}>
        <QueryFields fields={orderQueryFields(t).filter((f) => f.name !== "price")} onSearch={setQuery} />
        <div className="mobile-only-cards">
          <OrderResultCards rows={shown} loading={loading} hidePrice actions={rowActions} />
          {!loading ? <MobileListFooter total={shown.length} t={t} /> : null}
        </div>
        <div className="desktop-only-table">
          <Table
            rowKey="id"
            loading={loading}
            dataSource={shown}
            scroll={{ x: 1200 }}
            pagination={{
              pageSize: 15,
              showTotal: (total) => t("common.total", "共 {n} 条").replace("{n}", String(total)),
            }}
            columns={orderColumns(
              t,
              {
                title: t("order.op", "操作"),
                width: 200,
                fixed: "right",
                render: (_, row) => rowActions(row),
              },
              { hidePrice: true }
            )}
          />
        </div>
      </Card>
    </DriverShell>
  );
}
