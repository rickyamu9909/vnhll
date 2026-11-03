/** 仅手机/平板上报定位：电脑定位来自 Wi-Fi/IP，误差可达数公里，且不在车上 */
export function isMobileDevice() {
  if (typeof navigator === "undefined") return false;
  const uaData = (navigator as Navigator & { userAgentData?: { mobile?: boolean } }).userAgentData;
  if (uaData?.mobile) return true;
  const ua = navigator.userAgent || "";
  if (/Android|iPhone|iPod|iPad|Mobile|HarmonyOS|Windows Phone/i.test(ua)) return true;
  // iPadOS 桌面模式 UA 与 Mac 相同
  return /Macintosh/.test(ua) && navigator.maxTouchPoints > 1;
}

/** 定位精度差于该值（米）的点不上报 */
export const MAX_REPORT_ACCURACY_M = 300;
