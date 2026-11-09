"use client";

import { Descriptions } from "antd";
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

/** 订单详情紧凑 2 列（宽屏约 4 宫格观感），避免单列过松 */
export function OrderInfoGrid({
  order,
  showStatus = true,
  showRoute = true,
}: {
  order: OrderInfoGridData;
  showStatus?: boolean;
  showRoute?: boolean;
}) {
  const { t } = useI18n();
  const weight =
    order.weightTons != null
      ? order.weightTons
      : order.cargoWeightKg != null
        ? Number((order.cargoWeightKg / 1000).toFixed(3))
        : null;
  const cols = { xs: 1, sm: 2 } as const;

  return (
    <Descriptions column={cols} bordered size="small" className="order-info-grid">
      {showStatus ? (
        <Descriptions.Item label={t("order.status", "状态")} span={1}>
          {order.status ? statusLabel(order.status, t) : "-"}
          {order.driverStage ? ` · ${stageLabel(order.driverStage, t)}` : ""}
        </Descriptions.Item>
      ) : null}
      {showStatus ? (
        <Descriptions.Item label={t("form.vehicle", "车型")} span={1}>
          {order.vehicleType ? vehicleLabel(order.vehicleType, t) : "-"}
        </Descriptions.Item>
      ) : null}
      {showRoute ? (
        <Descriptions.Item label={t("form.section_origin", "起运")} span={cols}>
          {addr(order.pickupAddress, order.pickupContact, order.pickupPhone)}
        </Descriptions.Item>
      ) : null}
      {showRoute ? (
        <Descriptions.Item label={t("form.section_dest", "目的")} span={cols}>
          {addr(order.deliveryAddress, order.deliveryContact, order.deliveryPhone)}
        </Descriptions.Item>
      ) : null}
      {order.pickupNote ? (
        <Descriptions.Item label={t("form.note", "备注")} span={cols}>
          {order.pickupNote}
        </Descriptions.Item>
      ) : null}
      <Descriptions.Item label={t("form.cargo_name", "货物名称")} span={1}>
        {order.cargoName || "-"}
      </Descriptions.Item>
      {showStatus ? (
        <Descriptions.Item label={t("form.weight", "重量(吨)")} span={1}>
          {weight ?? "-"}
        </Descriptions.Item>
      ) : (
        <Descriptions.Item label={t("form.vehicle", "车型")} span={1}>
          {order.vehicleType ? vehicleLabel(order.vehicleType, t) : "-"}
        </Descriptions.Item>
      )}
      <Descriptions.Item label={t("form.pickup_at", "接货时间")} span={1}>
        {fmtTime(order.pickupAt)}
      </Descriptions.Item>
      <Descriptions.Item label={t("form.eta", "预计送达")} span={1}>
        {fmtTime(order.etaAt)}
      </Descriptions.Item>
      <Descriptions.Item label={t("form.type", "类型")} span={1}>
        {order.cargoType ? t(`form.cargo.${order.cargoType}`, order.cargoType) : "-"}
      </Descriptions.Item>
      <Descriptions.Item label={t("form.pack", "包装")} span={1}>
        {order.packaging ? t(`form.pack.${order.packaging}`, order.packaging) : "-"}
      </Descriptions.Item>
      {!showStatus ? (
        <Descriptions.Item label={t("form.weight", "重量(吨)")} span={1}>
          {weight ?? "-"}
        </Descriptions.Item>
      ) : null}
      <Descriptions.Item label={t("form.volume", "总体积(m³)")} span={1}>
        {order.cargoVolumeM3 != null ? order.cargoVolumeM3 : "-"}
      </Descriptions.Item>
      <Descriptions.Item label={t("form.dims", "长×宽×高×数量")} span={showStatus ? 1 : 2}>
        {dimsText(order.cargoItems)}
      </Descriptions.Item>
      <Descriptions.Item label={t("form.size_note", "尺寸备注")} span={cols}>
        {order.abnormalNote || "-"}
      </Descriptions.Item>
    </Descriptions>
  );
}
