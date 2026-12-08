"use client";

import { useEffect, useRef, useState } from "react";
import { useParams, useRouter } from "next/navigation";
import { Alert, Button, Card, Form, Input, InputNumber, Modal, Select, Space, Typography, message } from "antd";
import { DriverShell } from "@/components/DriverShell";
import { BackButton } from "@/components/BackButton";
import { MultiPhotoPicker } from "@/components/MultiPhotoPicker";
import { OrderProofPhotos } from "@/components/OrderProofPhotos";
import { apiFetch, pathLabel, statusLabel } from "@/lib/client";
import { useI18n } from "@/components/I18nProvider";
import { formatVnd } from "@/lib/money";
import { DriverNavMaps } from "@/components/DriverNavMaps";
import { OrderInfoGrid } from "@/components/OrderInfoGrid";
import { canReleaseBeforePickup } from "@/lib/market-client";
import { DRIVER_ISSUE, DRIVER_STAGES, stageLabel } from "@/lib/stages";
import { parseProofPhotos } from "@/lib/proof-photos";

type Detail = {
  id: string;
  orderNo: string;
  status: string;
  matchPath?: string;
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
  targetPriceVnd?: string | null;
  dealPriceVnd?: string | null;
  platformFeeVnd?: string | null;
  driverIncomeVnd?: string | null;
  cargoName: string;
  pickupAt?: string | null;
  etaAt?: string | null;
  cargoType?: string | null;
  packaging?: string | null;
  weightTons?: number | null;
  cargoWeightKg?: number | null;
  vehicleType?: string | null;
  cargoVolumeM3?: number | null;
  abnormalNote?: string | null;
  cargoItems?: Array<{ lengthCm: number; widthCm: number; heightCm: number; quantity: number }>;
  myBidPriceVnd?: string | null;
  driverStage?: string | null;
  pickupPhotos?: string | null;
  deliveryPhotos?: string | null;
};

type PhotoStage = "picked" | "delivered";

export default function DriverOrderDetail() {
  const { id } = useParams<{ id: string }>();
  const router = useRouter();
  const { t } = useI18n();
  const [order, setOrder] = useState<Detail | null>(null);
  const [subs, setSubs] = useState<Array<{ id: string; displayName?: string; username: string }>>([]);
  const [isSub, setIsSub] = useState(false);
  const [canAssign, setCanAssign] = useState(false);
  const lastStageClick = useRef<{ key: string; at: number } | null>(null);
  const [photoModal, setPhotoModal] = useState<{ stage: PhotoStage; photos: string[] } | null>(null);
  const [submittingPhotos, setSubmittingPhotos] = useState(false);
  const [stageBusy, setStageBusy] = useState(false);
  const [issueOpen, setIssueOpen] = useState(false);
  const [issueReason, setIssueReason] = useState("");

  const load = async () => {
    const res = await apiFetch<Detail>(`/api/driver/orders/${id}`);
    if (!res.ok) message.error(res.message || t("common.loading_fail", "加载失败"));
    else setOrder(res.data || null);
  };

  useEffect(() => {
    load();
    (async () => {
      const me = await apiFetch<{ role?: string; carrierKind?: string | null }>("/api/auth/me");
      if (!me.ok || !me.data) return;
      const sub = me.data.role === "CARRIER_SUB";
      setIsSub(sub);
      const company = me.data.role === "CARRIER_MAIN" && me.data.carrierKind === "COMPANY";
      setCanAssign(company);
      if (company) {
        const res = await apiFetch<{ subs: Array<{ id: string; displayName?: string; username: string }> }>("/api/driver/team");
        if (res.ok) setSubs(res.data?.subs || []);
      }
    })();
  }, [id]);

  const act = async (action: string, extra: Record<string, unknown> = {}) => {
    const isStage = action === "stage" || action === "stage_cancel";
    if (isStage && stageBusy) return false;
    const prev = order;
    if (isStage) setStageBusy(true);
    if (action === "stage" && typeof extra.stage === "string") {
      setOrder((o) => (o ? { ...o, driverStage: String(extra.stage) } : o));
    }
    if (action === "stage_cancel") {
      setOrder((o) => (o ? { ...o, driverStage: null } : o));
    }
    const res = await apiFetch<Detail>(`/api/driver/orders/${id}`, { method: "POST", body: JSON.stringify({ action, ...extra }) });
    if (isStage) setStageBusy(false);
    if (!res.ok) {
      if (isStage && prev) setOrder(prev);
      message.error(res.message || t("common.op_fail", "操作失败"));
      return false;
    }
    const tip =
      action === "bid"
        ? t("driver.bid_ok", "报价成功，已进入我的订单·已报价")
        : action === "accept"
          ? t("driver.accept_ok", "接单成功，已进入我的订单·待接货")
          : action === "stage_cancel"
            ? t("stage.cancel_ok", "已取消节点并记入日志")
            : action === "stage"
              ? t("stage.lock_ok", "节点已锁定（双击可取消）")
              : action === "release"
                ? t("driver.release_ok", "已取消履约，订单已退回匹配大厅")
                : t("action.submit", "提交");
    message.success(tip);
    if (action === "bid" || action === "accept" || action === "release") router.push("/driver/orders");
    else if (isStage && res.data) {
      setOrder((o) =>
        o
          ? {
              ...o,
              driverStage: (res.data as Detail).driverStage ?? (action === "stage_cancel" ? null : o.driverStage),
              status: (res.data as Detail).status || o.status,
              pickupPhotos: (res.data as Detail).pickupPhotos ?? o.pickupPhotos,
              deliveryPhotos: (res.data as Detail).deliveryPhotos ?? o.deliveryPhotos,
              abnormalNote: (res.data as Detail).abnormalNote ?? o.abnormalNote,
            }
          : o
      );
    } else void load();
    return true;
  };

  const releaseOrder = () => {
    let reason = "";
    Modal.confirm({
      title: t("driver.release_title", "确认取消履约？"),
      content: (
        <div>
          <Typography.Paragraph type="secondary">
            {t("driver.release_body", "仅未提货前可取消。取消后订单退回匹配大厅，客户无需重新建单。")}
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
      okText: t("driver.release_ok_btn", "确认取消履约"),
      okButtonProps: { danger: true },
      cancelText: t("action.cancel", "取消"),
      onOk: async () => {
        const ok = await act("release", { reason: reason.trim() || undefined });
        if (!ok) return Promise.reject();
      },
    });
  };

  const copyCrewLink = async () => {
    const res = await apiFetch<{ url: string }>(`/api/driver/orders/${id}/crew-link`, { method: "POST" });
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

  if (!order) {
    return (
      <DriverShell>
        <Card loading />
      </DriverShell>
    );
  }

  const photoTitle =
    photoModal?.stage === "picked" ? t("stage.photo_pickup_title", "上传装车照片") : t("stage.photo_delivery_title", "上传卸车完成照片");
  const photoTip =
    photoModal?.stage === "picked" ? t("stage.photo_pickup_tip", "请至少上传 1 张装车照片后确认已提货。客户与您均可在订单详情查看。") : t("stage.photo_delivery_tip", "请至少上传 1 张卸车完成照片后确认已送达。客户与您均可在订单详情查看。");

  return (
    <DriverShell>
      <Space style={{ marginBottom: 16 }} wrap>
        <BackButton href={isSub ? "/driver/crew" : order.myBidPriceVnd ? "/driver/orders" : "/driver"} />
        <Typography.Title level={3} style={{ margin: 0 }}>
          {order.orderNo}
        </Typography.Title>
        {!isSub ? <Button onClick={() => void copyCrewLink()}>{t("crew.copy_link", "复制司机跟踪链接")}</Button> : null}
        {canReleaseBeforePickup(order) ? (
          <Button danger onClick={releaseOrder}>
            {t("driver.release", "取消履约（退回大厅）")}
          </Button>
        ) : null}
      </Space>
      {canReleaseBeforePickup(order) ? (
        <Alert
          type="warning"
          showIcon
          className="mobile-alert-banner"
          style={{ marginBottom: 12 }}
          message={t("driver.release_tip", "订单尚未点「前往提货」，可取消履约退回大厅。点过前往提货后需先双击撤销该节点。")}
        />
      ) : null}
      {order.myBidPriceVnd ? <Alert type="success" showIcon style={{ marginBottom: 12 }} message={t("driver.bid_banner", "本单已进入「我的订单 · 已报价」，不会再出现在货源大厅。")} /> : null}
      <Card size="small" styles={{ body: { padding: 12 } }}>
        <OrderInfoGrid
          order={order}
          showStatus={false}
          headItems={
            isSub
              ? [
                  {
                    label: t("order.status", "状态"),
                    children: order.driverStage
                      ? stageLabel(order.driverStage, t)
                      : statusLabel(order.status, t),
                  },
                ]
              : [
                  {
                    label: t("order.status", "状态"),
                    children: order.driverStage
                      ? stageLabel(order.driverStage, t)
                      : order.myBidPriceVnd && order.status === "OPEN"
                        ? t("order.quoted", "已报价")
                        : statusLabel(order.status, t),
                  },
                  {
                    label: t("order.path", "路径"),
                    children:
                      pathLabel(order.matchPath, t) +
                      (order.matchPath === "C" ? t("driver.path_c_note", "（客户选择司机已发布的空车运力成交）") : ""),
                  },
                  {
                    label: t("order.platform_price", "平台价"),
                    children: order.targetPriceVnd ? `${formatVnd(order.targetPriceVnd)} VND` : t("order.hidden_inquiry", "不显示 / 询价"),
                  },
                  { label: t("order.deal", "成交价"), children: order.dealPriceVnd ? formatVnd(order.dealPriceVnd) : "-" },
                  { label: t("order.fee", "佣金"), children: order.platformFeeVnd ? formatVnd(order.platformFeeVnd) : "-" },
                  { label: t("order.income", "到手价"), children: order.driverIncomeVnd ? formatVnd(order.driverIncomeVnd) : "-" },
                ]
          }
        />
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
        {!isSub && order.myBidPriceVnd ? (
          <Alert
            style={{ marginTop: 16 }}
            type="info"
            showIcon
            message={t("driver.bid_again", "已报价 {price} VND。再次进入会看到这条报价，可以直接修改，不必重复提交同一价格。").replace(
              "{price}",
              formatVnd(order.myBidPriceVnd)
            )}
          />
        ) : null}
        <DriverNavMaps
          pickup={{ destAddress: order.pickupAddress, destLat: order.originLat, destLng: order.originLng }}
          dest={{ destAddress: order.deliveryAddress, destLat: order.destLat, destLng: order.destLng }}
        />
        <Space style={{ marginTop: 16 }} wrap>
          {!isSub && order.status === "OPEN" && order.matchPath === "A" && order.targetPriceVnd ? (
            <Button type="primary" onClick={() => act("accept")}>
              {t("action.accept", "接单")}
            </Button>
          ) : null}
          {!isSub && (order.status === "OPEN" || order.status === "BIDDING") && order.matchPath === "B" ? (
            <Form
              key={order.myBidPriceVnd || "new"}
              layout="inline"
              initialValues={{ priceVnd: order.myBidPriceVnd ? Number(order.myBidPriceVnd) : undefined }}
              onFinish={(v) => act("bid", { priceVnd: v.priceVnd })}
            >
              <Form.Item name="priceVnd" rules={[{ required: true }]}>
                <InputNumber min={1} placeholder="VND" />
              </Form.Item>
              <Button htmlType="submit" type="primary">
                {order.myBidPriceVnd ? t("action.bid_edit", "修改报价") : t("action.bid", "提交报价")}
              </Button>
            </Form>
          ) : null}
          {["PENDING_EXECUTION", "IN_TRANSIT", "DELIVERED", "MATCHED"].includes(order.status) ? (
            <div>
              <Typography.Paragraph type="secondary" style={{ marginBottom: 8 }}>
                {t("stage.help", "单击锁定节点。「前往提货」后开始持续上报位置；「已提货 / 已送达」需上传照片。已锁定按钮置灰，双击可取消并记日志。")}
              </Typography.Paragraph>
              <Space wrap>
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
          ) : null}
        </Space>
        {canAssign && subs.length > 0 && (order.status === "PENDING_EXECUTION" || order.status === "IN_TRANSIT") ? (
          <Form style={{ marginTop: 16 }} layout="inline" onFinish={(v) => act("assign", { subUserId: v.subUserId })}>
            <Form.Item name="subUserId" rules={[{ required: true }]}>
              <Select
                style={{ width: 220 }}
                placeholder={t("driver.assign_ph", "分配给子账号")}
                options={subs.map((s) => ({ value: s.id, label: s.displayName || s.username }))}
              />
            </Form.Item>
            <Button htmlType="submit">{t("action.assign", "分配")}</Button>
          </Form>
        ) : null}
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
    </DriverShell>
  );
}
