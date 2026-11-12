"use client";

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

function Item({ label, children, span = 1 }: { label: ReactNode; children: ReactNode; span?: 1 | 2 | 4 }) {
  const text = children == null || children === "" ? "-" : children;
  const tip = typeof text === "string" || typeof text === "number" ? String(text) : undefined;
  return (
    <div className={`oig-item oig-span-${span}`} title={tip}>
      <div className="oig-label">{label}</div>
      <div className="oig-value">{text}</div>
    </div>
  );
}

/**
 * 手机：2 列宫格（地址/备注整行）；桌面：4 列宫格。
 * 地址可换行，短字段单行省略。
 */
export function OrderInfoGrid({
  order,
  showStatus = true,
  headItems,
}: {
  order: OrderInfoGridData;
  showStatus?: boolean;
  headItems?: Array<{ label: ReactNode; children: ReactNode; span?: 1 | 2 | 4 }>;
}) {
  const { t } = useI18n();
  const weight =
    order.weightTons != null
      ? order.weightTons
      : order.cargoWeightKg != null
        ? Number((order.cargoWeightKg / 1000).toFixed(3))
        : null;

  return (
    <div className="order-info-grid-css">
      {(headItems || []).map((item, idx) => (
        <Item key={`h-${idx}`} label={item.label} span={item.span || 1}>
          {item.children}
        </Item>
      ))}

      {showStatus ? (
        <Item label={t("order.status", "状态")}>
          {(order.status ? statusLabel(order.status, t) : "-") + (order.driverStage ? ` · ${stageLabel(order.driverStage, t)}` : "")}
        </Item>
      ) : null}

      <Item label={t("form.section_origin", "起运地")} span={2}>
        {addr(order.pickupAddress, order.pickupContact, order.pickupPhone)}
      </Item>
      <Item label={t("order.pickup_note", "接货备注")} span={2}>
        {order.pickupNote || "-"}
      </Item>

      <Item label={t("form.section_dest", "目的地")} span={2}>
        {addr(order.deliveryAddress, order.deliveryContact, order.deliveryPhone)}
      </Item>
      <Item label={t("order.delivery_note", "送货备注")} span={2}>
        {order.deliveryNote || "-"}
      </Item>

      <Item label={t("form.cargo_name", "货物名称")}>{order.cargoName || "-"}</Item>
      <Item label={t("form.type", "类型")}>{order.cargoType ? t(`form.cargo.${order.cargoType}`, order.cargoType) : "-"}</Item>
      <Item label={t("form.pack", "包装")}>{order.packaging ? t(`form.pack.${order.packaging}`, order.packaging) : "-"}</Item>
      <Item label={t("form.weight", "重量(吨)")}>{weight ?? "-"}</Item>

      <Item label={t("form.vehicle", "车型")}>{order.vehicleType ? vehicleLabel(order.vehicleType, t) : "-"}</Item>
      <Item label={t("form.volume", "总体积(m³)")}>{order.cargoVolumeM3 != null ? order.cargoVolumeM3 : "-"}</Item>
      <Item label={t("form.pickup_at", "接货时间")}>{fmtTime(order.pickupAt)}</Item>
      <Item label={t("form.eta", "预计送达")}>{fmtTime(order.etaAt)}</Item>

      <Item label={t("form.dims", "长×宽×高×数量")} span={2}>
        {dimsText(order.cargoItems)}
      </Item>
      <Item label={t("form.size_note", "尺寸备注")} span={2}>
        {order.abnormalNote || "-"}
      </Item>
    </div>
  );
}
