export const ADB_KEYBOARD_IME = "com.android.adbkeyboard/.AdbIME";
export const ADB_KEYBOARD_APK_URL = "https://raw.githubusercontent.com/senzhk/ADBKeyBoard/master/ADBKeyboard.apk";

export interface AdbKeyboardStatus {
  installed: boolean;
  enabled: boolean;
  active: boolean;
  action_taken?: "already_ready" | "enabled" | "installed_and_enabled";
}

export function parseAdbKeyboardStatus(
  allImesOutput: string,
  enabledImesOutput: string,
  defaultImeOutput: string,
): AdbKeyboardStatus {
  const installed = allImesOutput.includes(ADB_KEYBOARD_IME);
  const enabled = enabledImesOutput.includes(ADB_KEYBOARD_IME);
  const active = defaultImeOutput.trim() === ADB_KEYBOARD_IME;
  return { installed, enabled, active };
}

/** Checks whether ADBKeyBoard's IME service is bound and its ADB_INPUT_B64 broadcast receiver is registered. */
export function isAdbKeyboardReady(imeDump: string, broadcastsDump: string): boolean {
  const hasCurIme =
    imeDump.includes(`mCurId=${ADB_KEYBOARD_IME}`) ||
    imeDump.includes(`mCurImeId=${ADB_KEYBOARD_IME}`);
  const hasServiceState = imeDump.includes("com.android.adbkeyboard.AdbIME");
  const hasReceiver = broadcastsDump.includes("ADB_INPUT_B64");
  return hasCurIme && hasServiceState && hasReceiver;
}

export function escapeAdbAsciiInput(text: string): string {
  const normalized = text.replace(/\r?\n/g, " ").replace(/\t/g, " ");
  const encodedSpaces = normalized.replace(/ /g, "%s");
  return `'${encodedSpaces.replace(/'/g, "'\\''")}'`;
}
