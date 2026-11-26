export const SCRCPY_CODEC_H264 = 0x68323634; // "h264"
export const SCRCPY_CODEC_H265 = 0x68323635; // "h265"
export const SCRCPY_CODEC_AV1 = 0x00617631; // "av1"

export const WS_FRAME_KIND_JPEG = 0x00;
export const WS_FRAME_KIND_VIDEO = 0x01;

export const WS_VIDEO_FLAG_CONFIG = 1 << 0;
export const WS_VIDEO_FLAG_KEY = 1 << 1;
export const WS_VIDEO_FLAG_HEVC = 1 << 2;

export const SC_CONTROL_MSG_TYPE_INJECT_KEYCODE = 0;
export const SC_CONTROL_MSG_TYPE_INJECT_TOUCH_EVENT = 2;

export const SC_KEY_ACTION_DOWN = 0;
export const SC_KEY_ACTION_UP = 1;

export const SC_TOUCH_ACTION_DOWN = 0;
export const SC_TOUCH_ACTION_UP = 1;
export const SC_TOUCH_ACTION_MOVE = 2;

export const ANDROID_KEYCODE_MAP: Record<string, number> = {
  KEYCODE_HOME: 3,
  KEYCODE_BACK: 4,
  KEYCODE_APP_SWITCH: 187,
  KEYCODE_WAKEUP: 224,
};

export interface ScrcpyCodecMeta {
  deviceName: string;
  codecId: number;
  width: number;
  height: number;
}

export interface ScrcpyVideoPacket {
  ptsUs: bigint;
  isConfig: boolean;
  isKey: boolean;
  payload: Buffer;
}

const MAX_SCRCPY_PACKET_BYTES = 16 * 1024 * 1024;
const PTS_FLAG_CONFIG_V2 = 1n << 63n;
const PTS_FLAG_KEY_V2 = 1n << 62n;
const PTS_VALUE_MASK_V2 = 0x3fffffffffffffffn;

const PTS_FLAG_SESSION_V5 = 1n << 63n;
const PTS_FLAG_CONFIG_V5 = 1n << 62n;
const PTS_FLAG_KEY_V5 = 1n << 61n;
const PTS_VALUE_MASK_V5 = 0x1fffffffffffffffn;

/**
 * Stateful incremental parser for scrcpy v2/v3/v5+ framed video sockets (`raw_stream=false`).
 * Handles optional 1-byte dummy handshake (forward mode), 64-byte device name,
 * 12-byte (v2/v3) or 16-byte session-prefixed (v5+) codec header, and 12-byte packet headers.
 */
export class ScrcpyVideoParser {
  private buf = Buffer.alloc(0);
  private readOffset = 0;
  private stage: "dummy" | "device_meta" | "codec_meta" | "packet_header" | "packet_body" = "device_meta";
  private deviceName = "";
  private codecId = 0;
  private sessionMode = false;
  private pendingPtsUs = 0n;
  private pendingIsSession = false;
  private pendingIsConfig = false;
  private pendingIsKey = false;
  private pendingSize = 0;

  constructor(
    expectDummyByte: boolean,
    private readonly onCodecMeta: (meta: ScrcpyCodecMeta) => void,
    private readonly onPacket: (pkt: ScrcpyVideoPacket) => void,
  ) {
    this.stage = expectDummyByte ? "dummy" : "device_meta";
  }

  private available(): number {
    return this.buf.length - this.readOffset;
  }

  private consume(n: number): void {
    this.readOffset += n;
    if (this.readOffset >= this.buf.length) {
      this.buf = Buffer.alloc(0);
      this.readOffset = 0;
    } else if (this.readOffset >= 65536) {
      this.buf = Buffer.from(this.buf.subarray(this.readOffset));
      this.readOffset = 0;
    }
  }

  push(chunk: Buffer): void {
    if (!chunk.length) return;
    if (this.available() === 0) {
      this.buf = Buffer.from(chunk);
      this.readOffset = 0;
    } else if (this.readOffset > 0) {
      this.buf = Buffer.concat([this.buf.subarray(this.readOffset), chunk]);
      this.readOffset = 0;
    } else {
      this.buf = Buffer.concat([this.buf, chunk]);
    }

    while (true) {
      const avail = this.available();
      if (this.stage === "dummy") {
        if (avail < 1) return;
        this.consume(1);
        this.stage = "device_meta";
      } else if (this.stage === "device_meta") {
        if (avail < 64) return;
        const rawName = this.buf.subarray(this.readOffset, this.readOffset + 64);
        const nullIdx = rawName.indexOf(0);
        this.deviceName = rawName.subarray(0, nullIdx === -1 ? 64 : nullIdx).toString("utf-8").trim();
        this.consume(64);
        this.stage = "codec_meta";
      } else if (this.stage === "codec_meta") {
        if (avail < 12) return;
        const off = this.readOffset;
        const codecId = this.buf.readUInt32BE(off);
        const secondWord = this.buf.readUInt32BE(off + 4);
        let width: number;
        let height: number;
        let headerLen: number;
        if ((secondWord & 0x80000000) !== 0) {
          if (avail < 16) return;
          this.sessionMode = true;
          width = this.buf.readUInt32BE(off + 8);
          height = this.buf.readUInt32BE(off + 12);
          headerLen = 16;
        } else {
          this.sessionMode = false;
          width = secondWord;
          height = this.buf.readUInt32BE(off + 8);
          headerLen = 12;
        }
        this.codecId = codecId;
        this.consume(headerLen);
        this.stage = "packet_header";
        this.onCodecMeta({ deviceName: this.deviceName, codecId, width, height });
      } else if (this.stage === "packet_header") {
        if (avail < 12) return;
        const off = this.readOffset;
        const ptsAndFlags = this.buf.readBigUInt64BE(off);
        // scrcpy 5.x emits an in-band 12-byte SESSION packet (bit 63 = 1, 0 payload bytes) on orientation/size changes.
        if (this.sessionMode && (ptsAndFlags & PTS_FLAG_SESSION_V5) !== 0n) {
          const width = this.buf.readUInt32BE(off + 4);
          const height = this.buf.readUInt32BE(off + 8);
          this.consume(12);
          this.stage = "packet_header";
          if (width > 0 && height > 0) {
            this.onCodecMeta({ deviceName: this.deviceName, codecId: this.codecId, width, height });
          }
          continue;
        }
        const size = this.buf.readUInt32BE(off + 8);
        if (size === 0 || size > MAX_SCRCPY_PACKET_BYTES) {
          throw new Error(`Invalid scrcpy packet size: ${size}`);
        }
        if (this.sessionMode) {
          this.pendingIsSession = (ptsAndFlags & PTS_FLAG_SESSION_V5) !== 0n;
          this.pendingIsConfig = (ptsAndFlags & PTS_FLAG_CONFIG_V5) !== 0n;
          this.pendingIsKey = (ptsAndFlags & PTS_FLAG_KEY_V5) !== 0n;
          this.pendingPtsUs = ptsAndFlags & PTS_VALUE_MASK_V5;
        } else {
          this.pendingIsSession = false;
          this.pendingIsConfig = (ptsAndFlags & PTS_FLAG_CONFIG_V2) !== 0n;
          this.pendingIsKey = (ptsAndFlags & PTS_FLAG_KEY_V2) !== 0n;
          this.pendingPtsUs = ptsAndFlags & PTS_VALUE_MASK_V2;
        }
        this.pendingSize = size;
        this.consume(12);
        this.stage = "packet_body";
      } else {
        if (avail < this.pendingSize) return;
        const payload = Buffer.from(this.buf.subarray(this.readOffset, this.readOffset + this.pendingSize));
        this.consume(this.pendingSize);
        this.stage = "packet_header";
        if (!this.pendingIsSession) {
          this.onPacket({
            ptsUs: this.pendingPtsUs,
            isConfig: this.pendingIsConfig,
            isKey: this.pendingIsKey,
            payload,
          });
        }
      }
    }
  }
}

/**
 * Encodes an H.264/H.265 packet for WebSocket transport with a 18-byte binary header.
 */
export function encodeWsVideoPacket(
  pkt: ScrcpyVideoPacket,
  width: number,
  height: number,
  isHevc = false,
): Buffer {
  const out = Buffer.allocUnsafe(18 + pkt.payload.length);
  out.writeUInt8(WS_FRAME_KIND_VIDEO, 0);
  let flags = 0;
  if (pkt.isConfig) flags |= WS_VIDEO_FLAG_CONFIG;
  if (pkt.isKey) flags |= WS_VIDEO_FLAG_KEY;
  if (isHevc) flags |= WS_VIDEO_FLAG_HEVC;
  out.writeUInt8(flags, 1);
  out.writeUInt32BE(Math.max(0, Math.round(width)), 2);
  out.writeUInt32BE(Math.max(0, Math.round(height)), 6);
  out.writeBigUInt64BE(pkt.ptsUs, 10);
  pkt.payload.copy(out, 18);
  return out;
}

/** Prefixes a raw JPEG frame with the 1-byte JPEG kind header for WebSocket transport. */
export function encodeWsJpegPacket(jpeg: Buffer): Buffer {
  const out = Buffer.allocUnsafe(1 + jpeg.length);
  out.writeUInt8(WS_FRAME_KIND_JPEG, 0);
  jpeg.copy(out, 1);
  return out;
}

/** Encodes a scrcpy `INJECT_TOUCH_EVENT` (32 bytes, big-endian). */
export function encodeInjectTouchEvent(params: {
  action: number;
  pointerId?: bigint;
  x: number;
  y: number;
  width: number;
  height: number;
  pressure?: number;
  actionButton?: number;
  buttons?: number;
}): Buffer {
  const buf = Buffer.alloc(32);
  const w = Math.max(1, Math.min(65535, Math.round(params.width)));
  const h = Math.max(1, Math.min(65535, Math.round(params.height)));
  const x = Math.max(0, Math.min(w - 1, Math.round(params.x)));
  const y = Math.max(0, Math.min(h - 1, Math.round(params.y)));
  const pressure =
    params.pressure !== undefined
      ? Math.max(0, Math.min(0xffff, Math.round(params.pressure)))
      : params.action === SC_TOUCH_ACTION_UP
        ? 0
        : 0xffff;

  buf.writeUInt8(SC_CONTROL_MSG_TYPE_INJECT_TOUCH_EVENT, 0);
  buf.writeUInt8(params.action & 0xff, 1);
  buf.writeBigInt64BE(params.pointerId ?? 0n, 2);
  buf.writeInt32BE(x, 10);
  buf.writeInt32BE(y, 14);
  buf.writeUInt16BE(w, 18);
  buf.writeUInt16BE(h, 20);
  buf.writeUInt16BE(pressure, 22);
  buf.writeUInt32BE(params.actionButton ?? 0, 24);
  buf.writeUInt32BE(params.buttons ?? 0, 28);
  return buf;
}

/** Encodes a scrcpy `INJECT_KEYCODE` (14 bytes, big-endian). */
export function encodeInjectKeycode(params: {
  action: number;
  keycode: number;
  repeat?: number;
  metastate?: number;
}): Buffer {
  const buf = Buffer.alloc(14);
  buf.writeUInt8(SC_CONTROL_MSG_TYPE_INJECT_KEYCODE, 0);
  buf.writeUInt8(params.action & 0xff, 1);
  buf.writeUInt32BE(params.keycode >>> 0, 2);
  buf.writeUInt32BE((params.repeat ?? 0) >>> 0, 6);
  buf.writeUInt32BE((params.metastate ?? 0) >>> 0, 10);
  return buf;
}

/**
 * Extracts `avc1.PPCCLL` from an Annex-B H.264 config packet (SPS NAL type 7).
 * Falls back to Constrained Baseline 3.1 (`avc1.42E01F`) if SPS is absent.
 */
export function extractH264CodecString(annexBConfig: Uint8Array): string {
  for (let i = 0; i + 4 < annexBConfig.length; i++) {
    let startCodeLen = 0;
    if (
      annexBConfig[i] === 0 &&
      annexBConfig[i + 1] === 0 &&
      annexBConfig[i + 2] === 0 &&
      annexBConfig[i + 3] === 1
    ) {
      startCodeLen = 4;
    } else if (annexBConfig[i] === 0 && annexBConfig[i + 1] === 0 && annexBConfig[i + 2] === 1) {
      startCodeLen = 3;
    }
    if (!startCodeLen) continue;
    const naluIdx = i + startCodeLen;
    if (naluIdx + 3 >= annexBConfig.length) break;
    const nalType = annexBConfig[naluIdx]! & 0x1f;
    if (nalType === 7) {
      const profileIdc = annexBConfig[naluIdx + 1]!.toString(16).padStart(2, "0").toUpperCase();
      const constraints = annexBConfig[naluIdx + 2]!.toString(16).padStart(2, "0").toUpperCase();
      const levelIdc = annexBConfig[naluIdx + 3]!.toString(16).padStart(2, "0").toUpperCase();
      return `avc1.${profileIdc}${constraints}${levelIdc}`;
    }
    i = naluIdx;
  }
  return "avc1.42E01F";
}

class BitReader {
  private bitPos = 0;

  constructor(private readonly data: Uint8Array) {}

  readBits(n: number): number | null {
    if (this.bitPos + n > this.data.length * 8) return null;
    let val = 0;
    for (let i = 0; i < n; i++) {
      const byteIdx = this.bitPos >> 3;
      const bitIdx = 7 - (this.bitPos & 7);
      val = (val << 1) | ((this.data[byteIdx]! >> bitIdx) & 1);
      this.bitPos++;
    }
    return val;
  }

  readUe(): number | null {
    let leadingZeros = 0;
    while (true) {
      const bit = this.readBits(1);
      if (bit === null) return null;
      if (bit === 1) break;
      leadingZeros++;
      if (leadingZeros > 31) return null;
    }
    if (leadingZeros === 0) return 0;
    const suffix = this.readBits(leadingZeros);
    if (suffix === null) return null;
    return (1 << leadingZeros) - 1 + suffix;
  }

  readSe(): number | null {
    const code = this.readUe();
    if (code === null) return null;
    return code % 2 === 0 ? -(code >> 1) : (code + 1) >> 1;
  }
}

function extractNalRbsp(annexB: Uint8Array, nalTypeTarget: number): Uint8Array | null {
  let naluStart = -1;
  let naluEnd = annexB.length;
  for (let i = 0; i + 3 < annexB.length; i++) {
    let startCodeLen = 0;
    if (annexB[i] === 0 && annexB[i + 1] === 0 && annexB[i + 2] === 0 && annexB[i + 3] === 1) {
      startCodeLen = 4;
    } else if (annexB[i] === 0 && annexB[i + 1] === 0 && annexB[i + 2] === 1) {
      startCodeLen = 3;
    }
    if (!startCodeLen) continue;
    if (naluStart !== -1) {
      naluEnd = i;
      break;
    }
    const naluIdx = i + startCodeLen;
    if (naluIdx < annexB.length && (annexB[naluIdx]! & 0x1f) === nalTypeTarget) {
      naluStart = naluIdx + 1;
    }
    i = naluIdx - 1;
  }
  if (naluStart === -1 || naluStart >= naluEnd) return null;

  const rbsp: number[] = [];
  for (let i = naluStart; i < naluEnd; i++) {
    if (
      i + 2 < naluEnd &&
      annexB[i] === 0 &&
      annexB[i + 1] === 0 &&
      annexB[i + 2] === 3
    ) {
      rbsp.push(0, 0);
      i += 2;
    } else {
      rbsp.push(annexB[i]!);
    }
  }
  return new Uint8Array(rbsp);
}

const HIGH_PROFILE_IDS = new Set([100, 110, 122, 244, 44, 83, 86, 118, 128, 138, 139, 134, 135]);

/**
 * Parses display width and height from an H.264 Annex-B SPS NAL unit (type 7).
 * Returns `null` if SPS is missing or malformed.
 */
export function extractH264SpsDimensions(annexBConfig: Uint8Array): { width: number; height: number } | null {
  const rbsp = extractNalRbsp(annexBConfig, 7);
  if (!rbsp || rbsp.length < 4) return null;

  const br = new BitReader(rbsp);
  const profileIdc = br.readBits(8);
  if (profileIdc === null) return null;
  if (br.readBits(16) === null) return null; // constraint flags + level_idc
  if (br.readUe() === null) return null; // seq_parameter_set_id

  let chromaFormatIdc = 1;
  let separateColourPlaneFlag = 0;
  if (HIGH_PROFILE_IDS.has(profileIdc)) {
    const cf = br.readUe();
    if (cf === null) return null;
    chromaFormatIdc = cf;
    if (chromaFormatIdc === 3) {
      const scp = br.readBits(1);
      if (scp === null) return null;
      separateColourPlaneFlag = scp;
    }
    if (br.readUe() === null || br.readUe() === null || br.readBits(1) === null) return null;
    const scalingMatrixPresent = br.readBits(1);
    if (scalingMatrixPresent === null) return null;
    if (scalingMatrixPresent === 1) {
      const count = chromaFormatIdc !== 3 ? 8 : 12;
      for (let i = 0; i < count; i++) {
        const listPresent = br.readBits(1);
        if (listPresent === null) return null;
        if (listPresent === 1) {
          const size = i < 6 ? 16 : 64;
          let lastScale = 8;
          let nextScale = 8;
          for (let j = 0; j < size; j++) {
            if (nextScale !== 0) {
              const delta = br.readSe();
              if (delta === null) return null;
              nextScale = (lastScale + delta + 256) % 256;
            }
            lastScale = nextScale === 0 ? lastScale : nextScale;
          }
        }
      }
    }
  }

  if (br.readUe() === null) return null; // log2_max_frame_num_minus4
  const pocType = br.readUe();
  if (pocType === null) return null;
  if (pocType === 0) {
    if (br.readUe() === null) return null;
  } else if (pocType === 1) {
    if (br.readBits(1) === null || br.readSe() === null || br.readSe() === null) return null;
    const numRefFrames = br.readUe();
    if (numRefFrames === null) return null;
    for (let i = 0; i < numRefFrames; i++) {
      if (br.readSe() === null) return null;
    }
  }

  if (br.readUe() === null || br.readBits(1) === null) return null; // max_num_ref_frames, gaps_in_frame_num
  const picWidthInMbsMinus1 = br.readUe();
  const picHeightInMapUnitsMinus1 = br.readUe();
  const frameMbsOnlyFlag = br.readBits(1);
  if (picWidthInMbsMinus1 === null || picHeightInMapUnitsMinus1 === null || frameMbsOnlyFlag === null) {
    return null;
  }
  if (frameMbsOnlyFlag === 0 && br.readBits(1) === null) return null;
  if (br.readBits(1) === null) return null; // direct_8x8_inference_flag

  let cropLeft = 0;
  let cropRight = 0;
  let cropTop = 0;
  let cropBottom = 0;
  const frameCroppingFlag = br.readBits(1);
  if (frameCroppingFlag === null) return null;
  if (frameCroppingFlag === 1) {
    const l = br.readUe();
    const r = br.readUe();
    const t = br.readUe();
    const b = br.readUe();
    if (l === null || r === null || t === null || b === null) return null;
    cropLeft = l;
    cropRight = r;
    cropTop = t;
    cropBottom = b;
  }

  const chromaArrayType = separateColourPlaneFlag ? 0 : chromaFormatIdc;
  const cropUnitX = chromaArrayType === 0 || chromaFormatIdc === 3 ? 1 : 2;
  const cropUnitY = (chromaArrayType === 0 ? 1 : chromaFormatIdc === 1 ? 2 : 1) * (2 - frameMbsOnlyFlag);

  const width = (picWidthInMbsMinus1 + 1) * 16 - (cropLeft + cropRight) * cropUnitX;
  const height = (2 - frameMbsOnlyFlag) * (picHeightInMapUnitsMinus1 + 1) * 16 - (cropTop + cropBottom) * cropUnitY;
  if (width <= 0 || height <= 0 || width > 8192 || height > 8192) return null;
  return { width, height };
}
