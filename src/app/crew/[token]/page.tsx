"use client";

import { useEffect, useRef, useState } from "react";
import { useParams } from "next/navigation";
import { Alert, Button, Card, Input, Layout, Modal, Space, Typography, message } from "antd";
import { CrewTrackReporter } from "@/components/CrewTrackReporter";
import { DriverNavMaps } from "@/components/DriverNavMaps";
import { LocaleSwitch } from "@/components/LocaleSwitch";
import { MultiPhotoPicker } from "@/components/MultiPhotoPicker";
import { OrderInfoGrid } from "@/components/OrderInfoGrid";
import { OrderProofPhotos } from "@/components/OrderProofPhotos";
import { useI18n } from "@/components/I18nProvider";
import { apiFetch } from "@/lib/client";
import { canReleaseBeforePickup } from "@/lib/market-client";
import { DRIVER_ISSUE, DRIVER_STAGES, stageLabel } from "@/lib/stages";
import { parseProofPhotos } from "@/lib/proof-photos";

type Detail = {
  id: string;
  orderNo: string;
  status: string;
  pickupAddress: string;
  pickupContact: string;
  pickupPhone: string;
  deliveryAddress: string;
  deliveryContact: string;
  deliveryPhone: string;
  originLat?: number | null;
  originLng?: number | null;
  destLat?: number | null;
  destLng?: number | null;
  cargoName: string;
  cargoWeightKg?: number;
  cargoVolumeM3?: number;
  weightTons?: number | null;
  vehicleType?: string | null;
  cargoType?: string | null;
  packaging?: string | null;
  abnormalNote?: string | null;
  etaAt?: string | null;
  cargoItems?: Array<{ lengthCm: number; widthCm: number; heightCm: number; quantity: number }>;
  driverStage?: string | null;
  pickupPhotos?: string | null;
  deliveryPhotos?: string | null;
  pickupAt?: string | null;
  pickupNote?: string | null;
};

type PhotoStage = "picked" | "delivered";

export default function CrewTrackPage() {
  const { token } = useParams<{ token: string }>();
  const { t } = useI18n();
  const [order, setOrder] = useState<Detail | null>(null);
  const [missing, setMissing] = useState(false);
  const [released, setReleased] = useState(false);
  const lastStageClick = useRef<{ key: string; at: number } | null>(null);
  const [photoModal, setPhotoModal] = useState<{ stage: PhotoStage; photos: string[] } | null>(null);
  const [submittingPhotos, setSubmittingPhotos] = useState(false);
  const [stageBusy, setStageBusy] = useState(false);
  const [issueOpen, setIssueOpen] = useState(false);
  const [issueReason, setIssueReason] = useState("");

  const load = async () => {
    const res = await apiFetch<Detail>(`/api/crew/${token}`);
    if (!res.ok) {
      setMissing(true);
      setOrder(null);
      return;
    }
    setMissing(false);
    setOrder(res.data || null);
  };

  useEffect(() => {
    void load();
  }, [token]);

  const act = async (action: string, extra: Record<string, unknown> = {}) => {
    if (stageBusy) return false;
    setStageBusy(true);
    const prev = order;
    if (action === "stage" && typeof extra.stage === "string") {
      setOrder((o) => (o ? { ...o, driverStage: String(extra.stage) } : o));
    }
    if (action === "stage_cancel") {
      setOrder((o) => (o ? { ...o, driverStage: null } : o));
    }
    const res = await apiFetch<Detail & { released?: boolean }>(`/api/crew/${token}`, {
      method: "POST",
      body: JSON.stringify({ action, ...extra }),
    });
    setStageBusy(false);
    if (!res.ok) {
      if (prev) setOrder(prev);
      message.error(res.message || t("common.op_fail", "操作失败"));
      return false;
    }
    if (action === "release" || res.data?.released) {
      setReleased(true);
      setOrder(null);
      message.success(t("order.cancel_release_ok", "已退回匹配大厅"));
      return true;
    }
    if (res.data) setOrder((o) => ({ ...(o || {}), ...res.data! }));
    message.success(action === "stage_cancel" ? t("stage.cancel_ok", "已取消节点并记入日志") : t("stage.lock_ok", "节点已锁定（双击可取消）"));
    return true;
  };

  const releaseOrder = () => {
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
        const ok = await act("release", { reason: reason.trim() || undefined });
        if (!ok) return Promise.reject();
      },
    });
  };

  const openPhotoStage = (stage: PhotoStage) => {
    const existing = stage === "picked" ? parseProofPhotos(order?.pickupPhotos) : parseProofPhotos(order?.deliveryPhotos);
    setPhotoModal({ stage, photos: existing });
  };

  const confirmPhotoStage = async () => {
    if (!photoModal) return;
    if (photoModal.photos.length < 1) {
      message.warning(photoModal.stage === "picked" ? t("stage.photo_need_pickup", "请上传装车照片") : t("stage.photo_need_delivery", "请上传卸车完成照片"));
      return;
    }
    setSubmittingPhotos(true);
    const ok = await act("stage", { stage: photoModal.stage, photos: photoModal.photos });
    setSubmittingPhotos(false);
    if (ok) setPhotoModal(null);
  };

  const onStageClick = (stageKey: string) => {
    const now = Date.now();
    const locked = order?.driverStage === stageKey;
    if (locked) {
      const prev = lastStageClick.current;
      if (prev && prev.key === stageKey && now - prev.at < 500) {
        lastStageClick.current = null;
        void act("stage_cancel", { stage: stageKey });
        return;
      }
      lastStageClick.current = { key: stageKey, at: now };
      message.info(t("stage.locked_tip", "节点已锁定。请双击以取消该节点。"));
      return;
    }
    lastStageClick.current = { key: stageKey, at: now };
    if (stageKey === "picked" || stageKey === "delivered") {
      openPhotoStage(stageKey);
      return;
    }
    if (stageKey === DRIVER_ISSUE.key) {
      setIssueReason("");
      setIssueOpen(true);
      return;
    }
    void act("stage", { stage: stageKey });
  };

  if (released) {
    return (
      <Layout className="page-shell" style={{ background: "transparent", minHeight: "100vh", padding: 16 }}>
        <Space style={{ width: "100%", justifyContent: "space-between", marginBottom: 16 }}>
          <Typography.Title level={4} style={{ margin: 0 }}>
            {t("crew.brand", "ANTS 外勤跟踪")}
          </Typography.Title>
          <LocaleSwitch />
        </Space>
        <Alert type="success" showIcon message={t("crew.released", "已取消履约，订单已退回匹配大厅。本链接已失效。")} />
      </Layout>
    );
  }

  if (missing) {
    return (
      <Layout className="page-shell" style={{ background: "transparent", minHeight: "100vh", padding: 16 }}>
        <Space style={{ width: "100%", justifyContent: "space-between", marginBottom: 16 }}>
          <Typography.Title level={4} style={{ margin: 0 }}>
            {t("crew.brand", "ANTS 外勤跟踪")}
          </Typography.Title>
          <LocaleSwitch />
        </Space>
        <Alert type="error" showIcon message={t("crew.invalid", "链接无效或已失效")} />
      </Layout>
    );
  }

  if (!order) {
    return (
      <Layout className="page-shell" style={{ background: "transparent", minHeight: "100vh", padding: 16 }}>
        <Card loading />
      </Layout>
    );
  }

  const canStage = ["PENDING_EXECUTION", "IN_TRANSIT", "DELIVERED", "MATCHED"].includes(order.status);
  const canRelease = canReleaseBeforePickup(order);
  const photoTitle =
    photoModal?.stage === "picked" ? t("stage.photo_pickup_title", "上传装车照片") : t("stage.photo_delivery_title", "上传卸车完成照片");
  const photoTip =
    photoModal?.stage === "picked"
      ? t("stage.photo_pickup_tip", "请至少上传 1 张装车照片后确认已提货。客户与您均可在订单详情查看。")
      : t("stage.photo_delivery_tip", "请至少上传 1 张卸车完成照片后确认已送达。客户与您均可在订单详情查看。");

  return (
    <Layout className="page-shell" style={{ background: "transparent", minHeight: "100vh", padding: 12 }}>
      <Space style={{ width: "100%", justifyContent: "space-between", marginBottom: 8 }} wrap>
        <div>
          <Typography.Title level={4} style={{ margin: 0 }}>
            {t("crew.brand", "ANTS 外勤跟踪")}
          </Typography.Title>
          <Typography.Text type="secondary">{order.orderNo}</Typography.Text>
        </div>
        <Space>
          {canRelease ? (
            <Button danger size="small" onClick={releaseOrder}>
              {t("order.cancel_release", "取消履约（退回大厅）")}
            </Button>
          ) : null}
          <LocaleSwitch />
        </Space>
      </Space>

      <CrewTrackReporter token={token} />

      <Card size="small" styles={{ body: { padding: 12 } }}>
        <OrderInfoGrid order={order} />
        <OrderProofPhotos pickupPhotos={order.pickupPhotos} deliveryPhotos={order.deliveryPhotos} />
        {order.abnormalNote ? (
          <Alert
            style={{ marginTop: 12 }}
            type="error"
            showIcon
            message={t("stage.issue_latest", "最近异常原因")}
            description={<Typography.Paragraph style={{ marginBottom: 0, whiteSpace: "pre-wrap" }}>{order.abnormalNote}</Typography.Paragraph>}
          />
        ) : null}
        <DriverNavMaps
          pickup={{ destAddress: order.pickupAddress, destLat: order.originLat, destLng: order.originLng }}
          dest={{ destAddress: order.deliveryAddress, destLat: order.destLat, destLng: order.destLng }}
        />

        {canStage ? (
          <div style={{ marginTop: 12 }}>
            <Typography.Paragraph type="secondary" style={{ marginBottom: 8, fontSize: 12 }}>
              {t("stage.help", "单击锁定节点。「前往提货」后开始持续上报位置；「已提货 / 已送达」需上传照片。已锁定按钮置灰，双击可取消并记日志。")}
            </Typography.Paragraph>
            <Space wrap size={[8, 8]}>
              {DRIVER_STAGES.map((stage) => {
                const locked = order.driverStage === stage.key;
                return (
                  <Button
                    key={stage.key}
                    type={locked ? "default" : "primary"}
                    ghost={!locked}
                    loading={stageBusy && !locked}
                    disabled={stageBusy || (order.status === "DELIVERED" && stage.key !== "delivered" && !locked)}
                    style={locked ? { background: "#cbd5e1", borderColor: "#94a3b8", color: "#475569" } : undefined}
                    onClick={() => onStageClick(stage.key)}
                  >
                    {stageLabel(stage.key, t)}
                    {locked ? t("common.locked", "（已锁定）") : ""}
                  </Button>
                );
              })}
              <Button
                danger
                type={order.driverStage === DRIVER_ISSUE.key ? "default" : "primary"}
                loading={stageBusy}
                disabled={stageBusy}
                style={order.driverStage === DRIVER_ISSUE.key ? { background: "#fecaca", borderColor: "#f87171" } : undefined}
                onClick={() => onStageClick(DRIVER_ISSUE.key)}
              >
                {stageLabel(DRIVER_ISSUE.key, t)}
                {order.driverStage === DRIVER_ISSUE.key ? t("common.locked", "（已锁定）") : ""}
              </Button>
            </Space>
          </div>
        ) : (
          <Alert style={{ marginTop: 12 }} type="warning" showIcon message={t("crew.not_ready", "订单尚未进入履约阶段，暂不可操作节点。")} />
        )}
      </Card>

      <Modal
        title={photoTitle}
        open={!!photoModal}
        onCancel={() => !submittingPhotos && setPhotoModal(null)}
        onOk={confirmPhotoStage}
        okText={t("stage.photo_ok", "确认并锁定节点")}
        cancelText={t("action.cancel", "取消")}
        confirmLoading={submittingPhotos}
        destroyOnClose
      >
        <Typography.Paragraph type="secondary">{photoTip}</Typography.Paragraph>
        {photoModal ? (
          <MultiPhotoPicker value={photoModal.photos} maxCount={6} onChange={(photos) => setPhotoModal((prev) => (prev ? { ...prev, photos } : prev))} />
        ) : null}
      </Modal>
      <Modal
        title={t("stage.issue_title", "车辆异常")}
        open={issueOpen}
        onCancel={() => !stageBusy && setIssueOpen(false)}
        onOk={async () => {
          if (issueReason.trim().length < 2) {
            message.warning(t("stage.issue_need", "请填写车辆异常原因"));
            return;
          }
          const ok = await act("stage", { stage: DRIVER_ISSUE.key, reason: issueReason.trim() });
          if (ok) setIssueOpen(false);
        }}
        okText={t("stage.issue_ok", "确认异常")}
        cancelText={t("action.cancel", "取消")}
        confirmLoading={stageBusy}
        destroyOnClose
      >
        <Typography.Paragraph type="secondary">{t("stage.issue_tip", "请填写异常原因，将写入订单日志并展示给客户/管理端。")}</Typography.Paragraph>
        <Input.TextArea
          rows={4}
          value={issueReason}
          onChange={(e) => setIssueReason(e.target.value)}
          placeholder={t("stage.issue_ph", "例如：爆胎 / 堵车延误 / 车辆故障…")}
        />
      </Modal>
    </Layout>
  );
}
