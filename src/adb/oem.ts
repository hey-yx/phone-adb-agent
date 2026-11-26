export type AndroidVendor = "xiaomi" | "oppo" | "vivo" | "huawei" | "samsung" | "google" | "other";

export interface DeviceProfile {
  manufacturer: string;
  brand: string;
  model: string;
  marketName: string;
  androidRelease: string;
  sdkInt: number;
  romOs: string;
  vendor: AndroidVendor;
}

/** Classifies Android OEM vendor from manufacturer/brand/ROM properties. */
export function classifyAndroidVendor(manufacturer: string, brand: string, romHint = ""): AndroidVendor {
  const combined = `${manufacturer} ${brand} ${romHint}`.toLowerCase();
  if (/(xiaomi|redmi|poco|blackshark|miui|hyperos)/.test(combined)) return "xiaomi";
  if (/(oppo|oneplus|realme|oplus|coloros)/.test(combined)) return "oppo";
  if (/(vivo|iqoo|originos|funtouch)/.test(combined)) return "vivo";
  if (/(huawei|honor|emui|harmony|magic)/.test(combined)) return "huawei";
  if (/(samsung|oneui)/.test(combined)) return "samsung";
  if (/google|pixel/.test(combined)) return "google";
  return "other";
}

/** Parses key=value getprop output into a normalized DeviceProfile. */
export function parseDeviceProfile(propsOutput: string): DeviceProfile {
  const props: Record<string, string> = {};
  for (const rawLine of propsOutput.split(/\r?\n/)) {
    const idx = rawLine.indexOf("=");
    if (idx <= 0) continue;
    const k = rawLine.slice(0, idx).trim();
    const v = rawLine.slice(idx + 1).trim();
    if (v) props[k] = v;
  }
  const manufacturer = props.manufacturer ?? "";
  const brand = props.brand ?? "";
  const model = props.model ?? "";
  const marketName = props.market_name ?? "";
  const androidRelease = props.release ?? "";
  const sdkInt = Number.parseInt(props.sdk ?? "0", 10) || 0;
  const romOs =
    (props.hyperos && `HyperOS ${props.hyperos}`) ||
    (props.miui && `MIUI ${props.miui}`) ||
    (props.coloros && `ColorOS ${props.coloros}`) ||
    (props.originos && `OriginOS ${props.originos}`) ||
    (props.emui && `EMUI ${props.emui}`) ||
    (props.magicos && `MagicOS ${props.magicos}`) ||
    "";
  const vendor = classifyAndroidVendor(manufacturer, brand, romOs);
  return { manufacturer, brand, model, marketName, androidRelease, sdkInt, romOs, vendor };
}

/** Returns vendor-specific developer-options checklist items for ADB automation. */
export function getVendorTips(vendor: AndroidVendor): string[] {
  switch (vendor) {
    case "xiaomi":
      return [
        "小米 / 红米（MIUI / HyperOS）：必须在「开发者选项」开启「USB 调试（安全设置）」，否则无法模拟点击与滑动。",
        "需开启「USB 安装」才能自动安装 ADBKeyBoard；建议关闭「MIUI 优化」或在省电策略中允许 ADBKeyBoard 后台运行。",
      ];
    case "oppo":
      return [
        "OPPO / 一加 / 真我（ColorOS）：建议在「开发者选项」开启「禁止权限监控」，并允许「通过 USB 安装应用」。",
        "若中文输入偶发失效，请在系统「电池/应用管理」中允许 ADBKeyBoard 后台运行。",
      ];
    case "vivo":
      return [
        "vivo / iQOO（OriginOS）：请在「开发者选项」开启「USB 模拟点击」或「允许通过 USB 调试修改权限或模拟点击」。",
        "安装 ADBKeyBoard 时可能需要在手机端输入锁屏密码确认授权。",
      ];
    case "huawei":
      return [
        "华为 / 荣耀（EMUI / HarmonyOS / MagicOS）：请在「开发者选项」开启「仅充电模式下允许 ADB 调试」与「监控 ADB 安装应用」。",
        "部分机型若 scrcpy 视频流编码异常，系统会自动回退到 screencap 截屏模式。",
      ];
    default:
      return [
        "请在「开发者选项」保持「USB 调试」开启，并在息屏/锁屏前保持屏幕常亮或已解锁状态。",
      ];
  }
}

/** Formats raw `adb shell input` permission/security errors with OEM-specific fixes. */
export function formatAdbInputError(rawMsg: string, vendor: AndroidVendor): string {
  if (/INJECT_EVENTS|SecurityException|Permission Denial/i.test(rawMsg)) {
    const vendorHint: Record<AndroidVendor, string> = {
      xiaomi: "小米 / 红米（MIUI / HyperOS）请在「开发者选项」开启「USB 调试（安全设置）」（需登录小米账号/插 SIM 卡）。",
      oppo: "OPPO / 一加 / 真我（ColorOS）请在「开发者选项」开启「禁止权限监控」。",
      vivo: "vivo / iQOO（OriginOS）请在「开发者选项」开启「USB 模拟点击」。",
      huawei: "华为 / 荣耀（EMUI / HarmonyOS / MagicOS）请在「开发者选项」开启「仅充电模式下允许 ADB 调试」。",
      samsung: "三星（OneUI）请确认设备已解锁并在「开发者选项」中授权当前电脑的 USB 调试。",
      google: "原生 Android 请确认设备已解锁并允许当前电脑的 USB 调试权限。",
      other: "请在手机「开发者选项」检查「USB 调试（安全设置）/ 模拟点击 / 禁止权限监控」等开关。",
    };
    return `手机拦截了 ADB 模拟触控（INJECT_EVENTS 权限受限）：${vendorHint[vendor]}`;
  }
  return rawMsg;
}

/** Formats APK install restriction errors with OEM-specific fixes. */
export function formatAdbInstallError(rawMsg: string, vendor: AndroidVendor): string {
  if (/USER_RESTRICTED|INSTALL_FAILED_ABORTED|SecurityException/i.test(rawMsg)) {
    const vendorHint: Record<AndroidVendor, string> = {
      xiaomi: "小米 / 红米请在「开发者选项」开启「USB 安装」（可能需要登录小米账号）。",
      oppo: "OPPO / 一加 / 真我请在「开发者选项」开启「禁止权限监控」，并在手机弹窗点击允许安装。",
      vivo: "vivo / iQOO 请在手机弹窗输入锁屏密码并允许 USB 安装。",
      huawei: "华为 / 荣耀请在「开发者选项」允许「监控 ADB 安装应用」或关闭外部来源应用检查后重试。",
      samsung: "请在手机屏幕弹窗点击允许安装。",
      google: "请在手机屏幕弹窗点击允许安装。",
      other: "请在手机「开发者选项」开启「USB 安装」（或在手机弹窗点击允许）后重试。",
    };
    return `手机拒绝了 ADB 安装 ADBKeyBoard：${vendorHint[vendor]}`;
  }
  return `安装 ADBKeyBoard 失败: ${rawMsg}`;
}
