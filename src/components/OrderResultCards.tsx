"use client";

import { Card, Empty, Space, Spin, Tag, Typography } from "antd";
import dayjs from "dayjs";
import { ActionButton } from "@/components/ActionButton";
import { pathLabel, vehicleLabel } from "@/lib/client";
import { useI18n } from "@/components/I18nProvider";
import { displayStatus, type OrderListRow } from "@/lib/order-view";
import { formatVnd } from "@/lib/money";

export function OrderResultCards({
  rows,
  loading,
  hidePrice,
  actions,
}: {
  rows: OrderListRow[];
  loading?: boolean;
  hidePrice?: boolean;
  actions?: (row: OrderListRow) => React.ReactNode;
}) {
  const { t } = useI18n();
  if (loading) {
    return (
      <div style={{ textAlign: "center", padding: 32 }}>
        <Spin />
      </div>
    );
  }
  if (!rows.length) return <Empty description={t("common.empty", "暂无数据")} />;

  return (
    <div className="order-result-cards">
      {rows.map((row) => {
        const origin = row.originAddress || row.pickupAddress || "-";
        const dest = row.destAddress || row.deliveryAddress || "-";
        const price = row.dealPriceVnd || row.myBidPriceVnd || row.targetPriceVnd || row.customerBidVnd;
        return (
          <Card key={row.id} size="small" className="order-result-card" styles={{ body: { padding: 12 } }}>
            <div className="order-result-card-head">
              <Typography.Text strong style={{ fontSize: 15 }}>
                {row.orderNo}
              </Typography.Text>
              <Tag style={{ margin: 0 }}>{displayStatus(row, t)}</Tag>
            </div>
            <div className="order-result-card-grid">
              <div>
                <span className="muted">{t("order.path", "路径")}</span>
                <div>{pathLabel(row.matchPath, t)}</div>
              </div>
              <div>
                <span className="muted">{t("form.vehicle", "车型")}</span>
                <div>{row.vehicleType ? vehicleLabel(row.vehicleType, t) : "-"}</div>
              </div>
              <div className="span-2">
                <span className="muted">{t("form.section_origin", "起运")}</span>
                <div className="wrap">{origin}</div>
              </div>
              <div className="span-2">
                <span className="muted">{t("form.section_dest", "目的")}</span>
                <div className="wrap">{dest}</div>
              </div>
              <div>
                <span className="muted">{t("order.cargo_name", "货物")}</span>
                <div className="wrap">{row.cargoName || "-"}</div>
              </div>
              <div>
                <span className="muted">{t("form.pickup_at", "接货时间")}</span>
                <div>{row.pickupAt ? dayjs(row.pickupAt).format("MM-DD HH:mm") : "-"}</div>
              </div>
              {!hidePrice ? (
                <div className="span-2">
                  <span className="muted">{t("order.price", "价格")}</span>
                  <div>{price ? formatVnd(price) : "-"}</div>
                </div>
              ) : null}
              {row.assignedToName ? (
                <div className="span-2">
                  <span className="muted">{t("driver.assigned_to", "已派")}</span>
                  <div>{row.assignedToName}</div>
                </div>
              ) : null}
            </div>
            <Space size={8} wrap style={{ marginTop: 10 }}>
              {actions ? (
                actions(row)
              ) : (
                <ActionButton href={`/driver/orders/${row.id}`} tone="primary">
                  {t("action.detail", "详情")}
                </ActionButton>
              )}
            </Space>
          </Card>
        );
      })}
    </div>
  );
}

export function DetailButton({ href, children }: { href: string; children: React.ReactNode }) {
  return (
    <ActionButton href={href} tone="primary">
      {children}
    </ActionButton>
  );
}

export function MobileListFooter({ total, t }: { total: number; t: (k: string, f?: string) => string }) {
  return (
    <Typography.Paragraph type="secondary" style={{ margin: "12px 0 0", textAlign: "center" }}>
      {t("common.total", "共 {n} 条").replace("{n}", String(total))}
    </Typography.Paragraph>
  );
}
