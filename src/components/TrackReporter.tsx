"use client";

import { useEffect, useRef, useState } from "react";
import { Alert, Input, Modal, Select, Space, Typography, message } from "antd";
import { useI18n } from "@/components/I18nProvider";
import { MultiPhotoPicker } from "@/components/MultiPhotoPicker";
import { apiFetch } from "@/lib/client";
import { MAX_REPORT_ACCURACY_M, isMobileDevice } from "@/lib/device";

type ActiveOrder = { id: string; orderNo: string; status: string; driverStage?: string | null };
type Queued = { orderId: string; lat: number; lng: number; speedKmh: number | null; statusText: string; recordedAt: string };

type NativeShell = { isNative?: boolean; setStatus?: (text: string) => void; start?: () => void };

function nativeShell(): NativeShell | null {
  if (typeof window === "undefined") return null;
  const shell = (window as Window & { DriverShell?: NativeShell }).DriverShell;
  return shell?.isNative ? shell : null;
}

const QUEUE_KEY = "ants_track_queue";

const STAGE_OPTIONS = [
  { stage: "going_pickup", labelKey: "stage.going_pickup", fallback: "前往提货" },
  { stage: "picked", labelKey: "stage.picked", fallback: "已提货" },
  { stage: "transit", labelKey: "stage.transit", fallback: "运输中" },
  { stage: "delivered", labelKey: "stage.delivered", fallback: "已送达" },
  { stage: "issue", labelKey: "stage.issue", fallback: "车辆异常" },
] as const;

function stageFromOrder(stage?: string | null): string {
  if (stage && STAGE_OPTIONS.some((o) => o.stage === stage)) return stage;
  return "transit";
}

function readQueue(): Queued[] {
  try {
    const raw = localStorage.getItem(QUEUE_KEY);
    const parsed = raw ? (JSON.parse(raw) as Queued[]) : [];
    return Array.isArray(parsed) ? parsed.slice(-200) : [];
  } catch {
    return [];
  }
}

function writeQueue(rows: Queued[]) {
  try {
    localStorage.setItem(QUEUE_KEY, JSON.stringify(rows.slice(-200)));
  } catch {
    /* ignore quota */
  }
}

export function TrackReporter() {
  const { t } = useI18n();
  const [phase, setPhase] = useState<"boot" | "empty" | "need" | "on" | "denied" | "desktop">("empty");
  const [orders, setOrders] = useState<ActiveOrder[]>([]);
  const [stageKey, setStageKey] = useState<string>("transit");
  const [stageBusy, setStageBusy] = useState(false);
  const [photoModal, setPhotoModal] = useState<{ stage: "picked" | "delivered"; photos: string[] } | null>(null);
  const [issueOpen, setIssueOpen] = useState(false);
  const [issueReason, setIssueReason] = useState("");
  const stageRef = useRef(stageKey);
  stageRef.current = stageKey;
  const [native, setNative] = useState(false);
  const activeRef = useRef<ActiveOrder[]>([]);

  const primary = orders[0];

  const syncShellStatus = (key: string) => {
    const opt = STAGE_OPTIONS.find((o) => o.stage === key);
    nativeShell()?.setStatus?.(t(opt?.labelKey || "stage.transit", opt?.fallback || "运输中"));
  };

  const postStage = async (orderId: string, stage: string, extra: Record<string, unknown> = {}) => {
    return apiFetch(`/api/driver/orders/${orderId}`, {
      method: "POST",
      body: JSON.stringify({ action: "stage", stage, ...extra }),
    });
  };

  const applyStageToActive = async (stage: string, extra: Record<string, unknown> = {}) => {
    const targets = activeRef.current;
    if (!targets.length) return false;
    setStageBusy(true);
    let ok = true;
    for (const order of targets) {
      const res = await postStage(order.id, stage, extra);
      if (!res.ok) {
        ok = false;
        message.error(res.message || t("common.op_fail", "操作失败"));
        break;
      }
    }
    setStageBusy(false);
    if (ok) {
      setStageKey(stage);
      syncShellStatus(stage);
      message.success(t("stage.lock_ok", "节点已锁定（双击可取消）"));
      const res = await apiFetch<ActiveOrder[]>("/api/driver/tracking");
      if (res.ok) {
        activeRef.current = res.data || [];
        setOrders(res.data || []);
      }
    }
    return ok;
  };

  const onStageSelect = (next: string) => {
    if (stageBusy) return;
    if (next === "picked" || next === "delivered") {
      if (!primary) return;
      if (activeRef.current.length > 1) {
        message.info(t("track.stage_one", "多个订单上报中时，请到订单详情上传照片并锁定节点"));
        return;
      }
      setPhotoModal({ stage: next, photos: [] });
      return;
    }
    if (next === "issue") {
      setIssueReason("");
      setIssueOpen(true);
      return;
    }
    void applyStageToActive(next);
  };

  useEffect(() => {
    const shell = nativeShell();
    setNative(!!shell);
    let stopped = false;
    const sync = async () => {
      const res = await apiFetch<ActiveOrder[]>("/api/driver/tracking");
      if (stopped) return;
      const active = res.ok ? res.data || [] : [];
      activeRef.current = active;
      setOrders(active);
      if (active[0]?.driverStage) {
        const next = stageFromOrder(active[0].driverStage);
        setStageKey(next);
        syncShellStatus(next);
      }
      if (!active.length) setPhase("empty");
      else if (!shell && !isMobileDevice()) setPhase("desktop");
      else setPhase((p) => (p === "denied" || p === "need" ? p : "on"));
      if (shell && active.length) {
        shell.start?.();
      }
    };
    sync();
    const timer = window.setInterval(() => {
      void sync();
    }, activeRef.current.length ? 20000 : 60000);
    return () => {
      stopped = true;
      window.clearInterval(timer);
    };
  }, [t]);

  useEffect(() => {
    syncShellStatus(stageKey);
  }, [stageKey, t]);

  useEffect(() => {
    if (nativeShell() || !isMobileDevice()) return;
    let stopped = false;
    let timer = 0;

    const schedule = (ms: number) => {
      if (!stopped) timer = window.setTimeout(run, ms);
    };

    const run = async () => {
      const res = await apiFetch<ActiveOrder[]>("/api/driver/tracking");
      const active = res.ok ? res.data || [] : [];
      if (stopped) return;
      activeRef.current = active;
      setOrders(active);
      if (!active.length) {
        setPhase("empty");
        schedule(60000);
        return;
      }
      if (!navigator.geolocation) {
        setPhase("denied");
        schedule(120000);
        return;
      }
      navigator.geolocation.getCurrentPosition(
        async (pos) => {
          if (stopped) return;
          if (pos.coords.accuracy > MAX_REPORT_ACCURACY_M) {
            setPhase("need");
            schedule(30000);
            return;
          }
          const speed =
            Number.isFinite(pos.coords.speed) && pos.coords.speed != null && pos.coords.speed >= 0 ? Math.round(pos.coords.speed * 3.6) : null;
          const recordedAt = new Date(pos.timestamp || Date.now()).toISOString();
          const opt = STAGE_OPTIONS.find((o) => o.stage === stageRef.current);
          const statusText = t(opt?.labelKey || "stage.transit", opt?.fallback || "运输中");
          const fresh: Queued[] = active.map((order) => ({
            orderId: order.id,
            lat: pos.coords.latitude,
            lng: pos.coords.longitude,
            speedKmh: speed,
            statusText,
            recordedAt,
          }));
          const reports = [...readQueue(), ...fresh].slice(-200);
          const saved = await apiFetch("/api/driver/tracking", { method: "POST", body: JSON.stringify({ reports }) });
          if (saved.ok) writeQueue([]);
          else writeQueue(reports);
          setPhase("on");
          schedule(30000);
        },
        (error) => {
          if (stopped) return;
          setPhase(error.code === 1 ? "denied" : "need");
          schedule(45000);
        },
        { enableHighAccuracy: true, timeout: 10000, maximumAge: 20000 }
      );
    };

    run();
    return () => {
      stopped = true;
      window.clearTimeout(timer);
    };
  }, [t]);

  if (phase === "empty" || orders.length === 0) return null;

  if (phase === "desktop") {
    return (
      <Alert
        style={{ marginBottom: 12 }}
        type="info"
        showIcon
        message={t("track.desktop_off", "电脑端不上报定位，轨迹只以司机手机为准。请把跟踪链接发给司机，在手机上打开。")}
      />
    );
  }

  return (
    <>
      <Alert
        style={{ marginBottom: 12 }}
        type={phase === "denied" ? "warning" : "info"}
        message={
          <Space wrap>
            <Typography.Text strong>
              {phase === "on" ? t("track.reporting", "轨迹自动上报中") : phase === "denied" ? t("track.denied", "定位权限被拒绝") : t("track.waiting", "正在获取位置")}
            </Typography.Text>
            <span>{orders.map((order) => order.orderNo).join("、")}</span>
            <Select
              size="small"
              value={stageKey}
              disabled={stageBusy}
              style={{ width: 150 }}
              placeholder={t("track.stage_label", "订单运输节点")}
              onChange={onStageSelect}
              options={STAGE_OPTIONS.map((o) => ({ value: o.stage, label: t(o.labelKey, o.fallback) }))}
            />
            <Typography.Text type="secondary">
              {native
                ? t("track.native_on", "已点「前往提货」的订单持续上报；切屏或锁屏仍每 30 秒一次。通知栏「停止」可结束。")
                : t("track.keep_open", "已点「前往提货」后持续上报（约 30 秒一次）。请保持本页打开；关掉浏览器会停止。")}
            </Typography.Text>
          </Space>
        }
      />
      <Modal
        open={!!photoModal}
        title={
          photoModal?.stage === "picked"
            ? t("stage.photo_pickup_title", "上传装车照片")
            : t("stage.photo_delivery_title", "上传卸车完成照片")
        }
        onCancel={() => setPhotoModal(null)}
        onOk={async () => {
          if (!photoModal || !primary) return;
          if (photoModal.photos.length < 1) {
            message.warning(
              photoModal.stage === "picked"
                ? t("stage.photo_need_pickup", "请上传装车照片")
                : t("stage.photo_need_delivery", "请上传卸车完成照片")
            );
            return;
          }
          const ok = await applyStageToActive(photoModal.stage, { photos: photoModal.photos });
          if (ok) setPhotoModal(null);
        }}
        okText={t("stage.photo_ok", "确认并锁定节点")}
        confirmLoading={stageBusy}
        destroyOnClose
      >
        <Typography.Paragraph type="secondary">
          {photoModal?.stage === "picked"
            ? t("stage.photo_pickup_tip", "请至少上传 1 张装车照片后确认已提货。客户与您均可在订单详情查看。")
            : t("stage.photo_delivery_tip", "请至少上传 1 张卸车完成照片后确认已送达。客户与您均可在订单详情查看。")}
        </Typography.Paragraph>
        <MultiPhotoPicker value={photoModal?.photos || []} onChange={(photos) => setPhotoModal((m) => (m ? { ...m, photos } : m))} />
      </Modal>
      <Modal
        open={issueOpen}
        title={t("stage.issue_title", "车辆异常")}
        onCancel={() => setIssueOpen(false)}
        onOk={async () => {
          if (issueReason.trim().length < 2) {
            message.warning(t("stage.issue_need", "请填写车辆异常原因"));
            return;
          }
          const ok = await applyStageToActive("issue", { reason: issueReason.trim() });
          if (ok) setIssueOpen(false);
        }}
        okText={t("stage.issue_ok", "确认异常")}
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
    </>
  );
}
