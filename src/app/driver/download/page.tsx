"use client";

import { Alert, Button, Card, Space, Typography } from "antd";
import { LocaleSwitch } from "@/components/LocaleSwitch";
import { useI18n } from "@/components/I18nProvider";
import Link from "next/link";

export default function DriverAppDownloadPage() {
  const { t } = useI18n();
  return (
    <div className="auth-panel" style={{ maxWidth: 560, margin: "32px auto", padding: 16 }}>
      <div style={{ display: "flex", justifyContent: "space-between", marginBottom: 16, gap: 12 }}>
        <Typography.Title level={3} style={{ margin: 0 }}>
          {t("driver.app_download", "司机 App 下载")}
        </Typography.Title>
        <LocaleSwitch />
      </div>

      <Alert
        type="warning"
        showIcon
        style={{ marginBottom: 16 }}
        message={t(
          "driver.app_download_warn",
          "请用手机自带浏览器（Chrome）打开本页下载。不要用 Zalo / WeChat / 邮件附件打开，否则文件名会变成 .apk.1，手机当文本打开就会乱码。"
        )}
      />

      <Card title={t("driver.brand", "ANTS 司机")} style={{ marginBottom: 12 }}>
        <Typography.Paragraph type="secondary">
          {t("driver.main_login_tip", "主账号版：车队或个体司机登录，可接单看价；车队可分配子账号。")}
        </Typography.Paragraph>
        <Button type="primary" href="/app/ants-main.apk" download="ants-main.apk" block>
          {t("driver.download_main", "下载主账号版 ants-main.apk")}
        </Button>
      </Card>

      <Card title={t("driver.brand_crew", "ANTS 执行")} style={{ marginBottom: 12 }}>
        <Typography.Paragraph type="secondary">
          {t("driver.crew_login_tip", "执行版：仅车队子账号登录，查看被分配任务，不含价格。")}
        </Typography.Paragraph>
        <Button type="primary" href="/app/ants-crew.apk" download="ants-crew.apk" block>
          {t("driver.download_crew", "下载执行版 ants-crew.apk")}
        </Button>
      </Card>

      <Alert
        type="info"
        showIcon
        style={{ marginBottom: 16 }}
        message={t(
          "driver.app_install_tip",
          "下载后：文件名必须是 .apk 结尾 → 允许「安装未知应用」→ 安装。若已乱码打开：在文件管理里把文件重命名为 ants-crew.apk 再点安装。"
        )}
      />

      <Space>
        <Link href="/driver/login">{t("action.go_login", "去登录")}</Link>
        <Link href="/driver/login?app=crew">{t("driver.crew_login_link", "执行版登录页")}</Link>
      </Space>
    </div>
  );
}
