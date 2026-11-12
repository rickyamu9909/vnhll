# ANTS 司机安卓包（双版本）

当前版本：**1.3**

| 安装包 | applicationId | 适用账号 | 能力 |
|--------|---------------|----------|------|
| `ANTS-driver.apk` | `com.ants.driver` | 车队主账号 / 个体主账号 | 接单、报价、看价；车队可管理子账号并派单；后台轨迹 |
| `ANTS-driver-crew.apk` | `com.ants.driver.crew` | 仅车队子账号 | 只看被分配任务、不含价格；提货送达与后台轨迹 |

两包可同机安装。装错包登录时会提示并拒绝进入。

界面仍是线上司机网页：https://vnhll-production.up.railway.app/driver  
账号与网页同一套数据。浏览器打开时：主账号全功能，子账号自动进「我的任务」。

## 业务流程

1. 车队或个体主账号在大厅接单/报价（个体不能维护子账号）。
2. 车队主账号在「我的订单」列表点「分配司机」（详情页也可分配）。
3. 子账号用执行版 App 登录，在「我的任务」看到该单，点「前往提货」后通知栏「位置上报中」，锁屏仍上报。
4. 「已送达」后服务端不再收该单轨迹。

## 打包

工具链在 `C:\Users\10841\android-build`（含 `ants-android` junction）。不要直接在含中文路径下跑 aapt2。

```powershell
# 主账号版
powershell -ExecutionPolicy Bypass -File C:\Users\10841\android-build\ants-android\build-apk.ps1 -Variant main

# 执行版
powershell -ExecutionPolicy Bypass -File C:\Users\10841\android-build\ants-android\build-apk.ps1 -Variant crew
```

输出：

- `C:\Users\10841\android-build\ANTS-driver.apk`
- `C:\Users\10841\android-build\ANTS-driver-crew.apk`

可复制到本目录 `driver-app/` 便于分发。线上直链（务必用 Chrome 打开，勿用 Zalo/微信传 APK）：

- 下载页：https://vnhll-production.up.railway.app/driver/download
- 主账号：https://vnhll-production.up.railway.app/app/ants-main.apk
- 执行版：https://vnhll-production.up.railway.app/app/ants-crew.apk

首次安装允许未知来源、定位、后台定位、忽略电池优化。
