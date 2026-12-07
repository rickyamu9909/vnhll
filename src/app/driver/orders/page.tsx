"use client";

import { useEffect, useMemo, useState } from "react";
import { Button, Card, Input, Modal, Select, Space, Table, Tabs, Typography, message } from "antd";
import { DriverShell } from "@/components/DriverShell";
import { MatchSuggestions } from "@/components/MatchSuggestions";
import { orderColumns, orderLink } from "@/components/OrderListBits";
import { MobileListFooter, OrderResultCards } from "@/components/OrderResultCards";
import { QueryFields } from "@/components/QueryFields";
import { apiFetch } from "@/lib/client";
import { useI18n } from "@/components/I18nProvider";
import { canReleaseBeforePickup } from "@/lib/market-client";
import { DRIVER_NODE_TABS, orderInTab, orderMatches, orderQueryFields, type OrderListRow } from "@/lib/order-view";

type SubDriver = { id: string; displayName?: string; username: string };

export default function MyDriverOrders() {
  const { t } = useI18n();
  const [rows, setRows] = useState<OrderListRow[]>([]);
  const [loading, setLoading] = useState(true);
  const [tab, setTab] = useState("all");
  const [query, setQuery] = useState<Record<string, string>>({});
  const [copyingId, setCopyingId] = useState<string | null>(null);
  const [canAssign, setCanAssign] = useState(false);
  const [subs, setSubs] = useState<SubDriver[]>([]);
  const [assignRow, setAssignRow] = useState<OrderListRow | null>(null);
  const [subUserId, setSubUserId] = useState<string | undefined>();
  const [assigning, setAssigning] = useState(false);

  const load = async () => {
    setLoading(true);
    const res = await apiFetch<OrderListRow[]>("/api/driver/orders?scope=mine");
    setLoading(false);
    if (!res.ok) message.error(res.message || t("common.loading_fail", "加载失败"));
    else setRows(res.data || []);
  };

  useEffect(() => {
    void load();
    (async () => {
      const me = await apiFetch<{ role?: string; carrierKind?: string | null }>("/api/auth/me");
      const company = me.data?.role === "CARRIER_MAIN" && me.data?.carrierKind === "COMPANY";
      setCanAssign(!!company);
      if (!company) return;
      const team = await apiFetch<{ subs: SubDriver[] }>("/api/driver/team");
      if (team.ok) setSubs(team.data?.subs || []);
    })();
    // eslint-disable-next-line react-hooks/exhaustive-deps
  }, [t]);

  const releaseOrder = (row: OrderListRow) => {
    let reason = "";
    Modal.confirm({
      title: t("order.cancel_release_title", "取消履约并退回大厅？"),
      content: (
        <div>
          <Typography.Paragraph type="secondary">
            {t("driver.release_body", "尚未点「前往提货」时可取消。取消后订单退回匹配大厅，客户无需重新建单。已点前往提货需先双击撤销。")}
          </Typography.Paragraph>
          <Input.TextArea
            rows={3}
            placeholder={t("driver.release_reason_ph", "取消原因（客户可见，选填）")}
            onChange={(e) => {
              reason = e.target.value;
            }}
          />
        </div>
      ),
      okText: t("order.cancel_ok", "确认取消"),
      okButtonProps: { danger: true },
      cancelText: t("action.cancel", "取消"),
      onOk: async () => {
        const res = await apiFetch(`/api/driver/orders/${row.id}`, {
          method: "POST",
          body: JSON.stringify({ action: "release", reason: reason.trim() || undefined }),
        });
        if (!res.ok) {
          message.error(res.message || t("common.op_fail", "操作失败"));
          return Promise.reject();
        }
        message.success(t("order.cancel_release_ok", "已退回匹配大厅"));
        void load();
      },
    });
  };

  const copyCrewLink = async (orderId: string) => {
    setCopyingId(orderId);
    const res = await apiFetch<{ url: string }>(`/api/driver/orders/${orderId}/crew-link`, { method: "POST" });
    setCopyingId(null);
    if (!res.ok || !res.data?.url) {
      message.error(res.message || t("crew.copy_fail", "复制跟踪链接失败"));
      return;
    }
    try {
      await navigator.clipboard.writeText(res.data.url);
      message.success(t("crew.copied", "已复制司机跟踪链接（无价格）"));
    } catch {
      message.info(res.data.url);
    }
  };

  const canAssignRow = (row: OrderListRow) =>
    canAssign && subs.length > 0 && (row.status === "PENDING_EXECUTION" || row.status === "IN_TRANSIT");

  const confirmAssign = async () => {
    if (!assignRow || !subUserId) {
      message.warning(t("driver.assign_ph", "分配给子账号"));
      return;
    }
    setAssigning(true);
    const res = await apiFetch(`/api/driver/orders/${assignRow.id}`, {
      method: "POST",
      body: JSON.stringify({ action: "assign", subUserId }),
    });
    setAssigning(false);
    if (!res.ok) {
      message.error(res.message || t("common.op_fail", "操作失败"));
      return;
    }
    message.success(t("driver.assign_ok", "已分配给子账号司机"));
    setAssignRow(null);
    setSubUserId(undefined);
    void load();
  };

  const shown = useMemo(
    () => rows.filter((row) => orderInTab(row, tab, { driverTabs: true }) && orderMatches(row, query, t)),
    [rows, tab, query, t]
  );

  const rowActions = (row: OrderListRow) => (
    <Space size={4} wrap>
      {orderLink(`/driver/orders/${row.id}`, t("action.detail", "详情"))}
      <Button size="small" loading={copyingId === row.id} onClick={() => void copyCrewLink(row.id)}>
        {t("crew.copy_link_short", "跟踪链接")}
      </Button>
      {canAssignRow(row) ? (
        <Button
          size="small"
          type="primary"
          onClick={() => {
            setAssignRow(row);
            setSubUserId(row.assignedToUserId || undefined);
          }}
        >
          {row.assignedToName ? t("driver.reassign", "改派司机") : t("driver.assign_driver", "分配司机")}
        </Button>
      ) : null}
      {row.assignedToName ? (
        <Typography.Text type="secondary" style={{ fontSize: 12 }}>
          {t("driver.assigned_to", "已派")}: {row.assignedToName}
        </Typography.Text>
      ) : null}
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
        {t("driver.mine", "我的订单")}
      </Typography.Title>
      <MatchSuggestions />
      <Card styles={{ body: { padding: 12 } }}>
        <Tabs activeKey={tab} onChange={setTab} items={DRIVER_NODE_TABS.map((item) => ({ key: item.key, label: t(item.labelKey) }))} />
        <QueryFields fields={orderQueryFields(t)} onSearch={setQuery} />
        <div className="mobile-only-cards">
          <OrderResultCards rows={shown} loading={loading} actions={rowActions} />
          {!loading ? <MobileListFooter total={shown.length} t={t} /> : null}
        </div>
        <div className="desktop-only-table">
          <Table
            rowKey="id"
            loading={loading}
            dataSource={shown}
            scroll={{ x: 1780 }}
            pagination={{
              pageSize: 15,
              showSizeChanger: true,
              pageSizeOptions: ["15", "25", "50", "100", "500"],
              showTotal: (total) => t("common.total", "共 {n} 条").replace("{n}", String(total)),
            }}
            columns={orderColumns(t, {
              title: t("order.op", "操作"),
              width: 360,
              fixed: "right",
              render: (_, row) => rowActions(row),
            })}
          />
        </div>
      </Card>

      <Modal
        title={t("driver.assign_driver", "分配司机")}
        open={!!assignRow}
        onCancel={() => {
          setAssignRow(null);
          setSubUserId(undefined);
        }}
        onOk={() => void confirmAssign()}
        confirmLoading={assigning}
        okText={t("action.assign", "分配")}
        destroyOnClose
      >
        <Typography.Paragraph type="secondary">
          {assignRow?.orderNo} · {t("driver.assign_list_tip", "将待执行订单派给本公司子账号，对方执行版 App 可见且不含价格。")}
        </Typography.Paragraph>
        <Select
          style={{ width: "100%" }}
          placeholder={t("driver.assign_ph", "分配给子账号")}
          value={subUserId}
          onChange={setSubUserId}
          options={subs.map((s) => ({ value: s.id, label: `${s.displayName || s.username}（${s.username}）` }))}
        />
      </Modal>
    </DriverShell>
  );
}
