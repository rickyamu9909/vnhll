"use client";

import { Descriptions } from "antd";
import dayjs from "dayjs";
import { useI18n } from "@/components/I18nProvider";
import { vehicleLabel } from "@/lib/client";

export type CargoShipmentInfo = {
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

function dimsText(items?: CargoShipmentInfo["cargoItems"]) {
  if (!items?.length) return "-";
  return items.map((it) => `${it.lengthCm}×${it.widthCm}×${it.heightCm}cm ×${it.quantity}`).join("；");
}

/** 司机详情 / 跟踪链接共用的货物履约字段 */
export function CargoShipmentFields({ order }: { order: CargoShipmentInfo }) {
  const { t } = useI18n();
  const weight =
    order.weightTons != null
      ? order.weightTons
      : order.cargoWeightKg != null
        ? Number((order.cargoWeightKg / 1000).toFixed(3))
        : null;
  return (
    <>
      <Descriptions.Item label={t("form.cargo_name", "货物名称")}>{order.cargoName || "-"}</Descriptions.Item>
      <Descriptions.Item label={t("form.pickup_at", "接货时间")}>{fmtTime(order.pickupAt)}</Descriptions.Item>
      <Descriptions.Item label={t("form.eta", "预计送达")}>{fmtTime(order.etaAt)}</Descriptions.Item>
      <Descriptions.Item label={t("form.type", "类型")}>
        {order.cargoType ? t(`form.cargo.${order.cargoType}`, order.cargoType) : "-"}
      </Descriptions.Item>
      <Descriptions.Item label={t("form.pack", "包装")}>
        {order.packaging ? t(`form.pack.${order.packaging}`, order.packaging) : "-"}
      </Descriptions.Item>
      <Descriptions.Item label={t("form.weight", "重量(吨)")}>{weight ?? "-"}</Descriptions.Item>
      <Descriptions.Item label={t("form.vehicle", "车型")}>
        {order.vehicleType ? vehicleLabel(order.vehicleType, t) : "-"}
      </Descriptions.Item>
      <Descriptions.Item label={t("form.volume", "总体积(m³)")}>
        {order.cargoVolumeM3 != null ? order.cargoVolumeM3 : "-"}
      </Descriptions.Item>
      <Descriptions.Item label={t("form.dims", "长cm×宽cm×高cm×数量")}>{dimsText(order.cargoItems)}</Descriptions.Item>
      <Descriptions.Item label={t("form.size_note", "尺寸备注")}>{order.abnormalNote || "-"}</Descriptions.Item>
    </>
  );
}
