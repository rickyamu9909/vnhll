"use client";

import { Descriptions } from "antd";
import type { ReactNode } from "react";
import dayjs from "dayjs";
import { useI18n } from "@/components/I18nProvider";
import { statusLabel, vehicleLabel } from "@/lib/client";
import { stageLabel } from "@/lib/stages";

export type OrderInfoGridData = {
  status?: string | null;
  driverStage?: string | null;
  pickupAddress?: string | null;
  pickupContact?: string | null;
  pickupPhone?: string | null;
  deliveryAddress?: string | null;
  deliveryContact?: string | null;
  deliveryPhone?: string | null;
  pickupNote?: string | null;
  /** 暂无独立字段时显示 "-" */
  deliveryNote?: string | null;
  cargoName?: string | null;
  pickupAt?: string | Date | null;
  etaAt?: string | Date | null;
  cargoType?: string | null;
  packaging?: string | null;
  weightTons?: number | null;
  cargoWeightKg?: number | null;
  vehicleType?: string | null;
  cargoVolumeM3?: number | null;
  abnormalNote?: string | null;
  cargoItems?: Array<{ lengthCm: number; widthCm: number; heightCm: number; quantity: number }> | null;
};

function fmtTime(value?: string | Date | null) {
  if (!value) return "-";
  const d = dayjs(value);
  return d.isValid() ? d.format("YYYY-MM-DD HH:mm") : "-";
}

function dimsText(items?: OrderInfoGridData["cargoItems"]) {
  if (!items?.length) return "-";
  return items.map((it) => `${it.lengthCm}×${it.widthCm}×${it.heightCm}cm ×${it.quantity}`).join("；");
}

function addr(address?: string | null, contact?: string | null, phone?: string | null) {
  return [address, contact, phone].filter(Boolean).join(" / ") || "-";
}

function Cell({ children, title }: { children: ReactNode; title?: string }) {
  const text = children == null || children === "" ? "-" : children;
  const tip = title ?? (typeof text === "string" || typeof text === "number" ? String(text) : undefined);
  return (
    <span className="order-info-cell" title={tip}>
      {text}
    </span>
  );
}

/**
 * 详情排版：
 * - 起运 + 接货备注：一行 2 宫格
 * - 目的 + 送货备注：一行 2 宫格
 * - 其余字段：一行 4 宫格
 * 标签窄、内容宽，超长省略。
 */
export function OrderInfoGrid({
  order,
  showStatus = true,
  headItems,
}: {
  order: OrderInfoGridData;
  showStatus?: boolean;
  /** 插在地址行之前的业务字段（状态/价格等），每项占 1/4 */
  headItems?: Array<{ label: ReactNode; children: ReactNode }>;
}) {
  const { t } = useI18n();
  const weight =
    order.weightTons != null
      ? order.weightTons
      : order.cargoWeightKg != null
        ? Number((order.cargoWeightKg / 1000).toFixed(3))
        : null;

  return (
    <Descriptions
      bordered
      size="small"
      className="order-info-grid"
      column={{ xs: 1, sm: 2, md: 4 }}
    >
      {(headItems || []).map((item, idx) => (
        <Descriptions.Item key={`h-${idx}`} label={item.label} span={1}>
          <Cell>{item.children}</Cell>
        </Descriptions.Item>
      ))}

      {showStatus ? (
        <Descriptions.Item label={t("order.status", "状态")} span={1}>
          <Cell>
            {order.status ? statusLabel(order.status, t) : "-"}
            {order.driverStage ? ` · ${stageLabel(order.driverStage, t)}` : ""}
          </Cell>
        </Descriptions.Item>
      ) : null}

      <Descriptions.Item label={t("form.section_origin", "起运地")} span={2}>
        <Cell>{addr(order.pickupAddress, order.pickupContact, order.pickupPhone)}</Cell>
      </Descriptions.Item>
      <Descriptions.Item label={t("order.pickup_note", "接货备注")} span={2}>
        <Cell>{order.pickupNote || "-"}</Cell>
      </Descriptions.Item>

      <Descriptions.Item label={t("form.section_dest", "目的地")} span={2}>
        <Cell>{addr(order.deliveryAddress, order.deliveryContact, order.deliveryPhone)}</Cell>
      </Descriptions.Item>
      <Descriptions.Item label={t("order.delivery_note", "送货备注")} span={2}>
        <Cell>{order.deliveryNote || "-"}</Cell>
      </Descriptions.Item>

      <Descriptions.Item label={t("form.cargo_name", "货物名称")} span={1}>
        <Cell>{order.cargoName || "-"}</Cell>
      </Descriptions.Item>
      <Descriptions.Item label={t("form.type", "类型")} span={1}>
        <Cell>{order.cargoType ? t(`form.cargo.${order.cargoType}`, order.cargoType) : "-"}</Cell>
      </Descriptions.Item>
      <Descriptions.Item label={t("form.pack", "包装")} span={1}>
        <Cell>{order.packaging ? t(`form.pack.${order.packaging}`, order.packaging) : "-"}</Cell>
      </Descriptions.Item>
      <Descriptions.Item label={t("form.weight", "重量(吨)")} span={1}>
        <Cell>{weight ?? "-"}</Cell>
      </Descriptions.Item>

      <Descriptions.Item label={t("form.vehicle", "车型")} span={1}>
        <Cell>{order.vehicleType ? vehicleLabel(order.vehicleType, t) : "-"}</Cell>
      </Descriptions.Item>
      <Descriptions.Item label={t("form.volume", "总体积(m³)")} span={1}>
        <Cell>{order.cargoVolumeM3 != null ? order.cargoVolumeM3 : "-"}</Cell>
      </Descriptions.Item>
      <Descriptions.Item label={t("form.pickup_at", "接货时间")} span={1}>
        <Cell>{fmtTime(order.pickupAt)}</Cell>
      </Descriptions.Item>
      <Descriptions.Item label={t("form.eta", "预计送达")} span={1}>
        <Cell>{fmtTime(order.etaAt)}</Cell>
      </Descriptions.Item>

      <Descriptions.Item label={t("form.dims", "长×宽×高×数量")} span={2}>
        <Cell>{dimsText(order.cargoItems)}</Cell>
      </Descriptions.Item>
      <Descriptions.Item label={t("form.size_note", "尺寸备注")} span={2}>
        <Cell>{order.abnormalNote || "-"}</Cell>
      </Descriptions.Item>
    </Descriptions>
  );
}
