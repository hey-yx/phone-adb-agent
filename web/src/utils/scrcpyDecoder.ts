const WS_FRAME_KIND_VIDEO = 0x01;
const WS_VIDEO_FLAG_CONFIG = 1 << 0;
const WS_VIDEO_FLAG_KEY = 1 << 1;
const WS_VIDEO_FLAG_HEVC = 1 << 2;

export function supportsWebCodecs(): boolean {
  return (
    typeof window !== "undefined" &&
    typeof window.VideoDecoder === "function" &&
    typeof window.EncodedVideoChunk === "function"
  );
}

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

export interface DecoderStats {
  codec: string;
  queueSize: number;
  decodedFrames: number;
  droppedFrames: number;
}

export class ScrcpyWebCodecsDecoder {
  private decoder: VideoDecoder | null = null;
  private lastConfigBytes: Uint8Array | null = null;
  private activeCodec = "";
  private activeWidth = 0;
  private activeHeight = 0;
  private configuring = false;
  private pendingConfig: { codec: string; width: number; height: number } | null = null;
  private pendingPackets: Uint8Array[] = [];
  private waitingForKey = true;
  private closed = false;
  private emittedFrames = 0;
  private droppedFrames = 0;
  private preferSoftware = false;
  private lastConfiguredAt = 0;
  private rapidErrorCount = 0;
  private flushTimer: ReturnType<typeof setTimeout> | null = null;

  constructor(
    private readonly onFrame: (frame: VideoFrame) => void,
    private readonly onUnsupported: () => void,
  ) {}

  getStats(): DecoderStats {
    return {
      codec: this.activeCodec || "h264",
      queueSize: this.decoder?.state === "configured" ? this.decoder.decodeQueueSize : 0,
      decodedFrames: this.emittedFrames,
      droppedFrames: this.droppedFrames,
    };
  }

  private scheduleStaticFlush(): void {
    if (this.flushTimer) {
      clearTimeout(this.flushTimer);
    }
    const beforeCount = this.emittedFrames;
    // Fast 80ms flush for the very first frame; 1500ms flush only when truly idle with queued frames.
    const delayMs = beforeCount === 0 ? 80 : 1500;
    this.flushTimer = setTimeout(() => {
      this.flushTimer = null;
      if (this.closed || !this.decoder || this.decoder.state !== "configured") return;
      if (this.emittedFrames === beforeCount && (beforeCount === 0 || this.decoder.decodeQueueSize > 0)) {
        void this.decoder.flush().catch(() => {});
      }
    }, delayMs);
  }

  handlePacket(packet: Uint8Array): void {
    if (this.closed || packet.byteLength < 19 || packet[0] !== WS_FRAME_KIND_VIDEO) return;
    const flags = packet[1]!;
    const isConfig = (flags & WS_VIDEO_FLAG_CONFIG) !== 0;

    if (isConfig) {
      const dv = new DataView(packet.buffer, packet.byteOffset, packet.byteLength);
      const isHevc = (flags & WS_VIDEO_FLAG_HEVC) !== 0;
      const width = dv.getUint32(2);
      const height = dv.getUint32(6);
      const payload = packet.subarray(18);
      this.lastConfigBytes = payload.slice();
      this.waitingForKey = true;
      const codec = isHevc ? "hvc1.1.6.L93.B0" : extractH264CodecString(payload);
      if (
        !this.configuring &&
        this.decoder &&
        this.decoder.state === "configured" &&
        this.activeCodec === codec &&
        this.activeWidth === width &&
        this.activeHeight === height
      ) {
        return;
      }
      if (this.configuring) {
        this.pendingConfig = { codec, width, height };
        this.pendingPackets = [];
        return;
      }
      this.configuring = true;
      void this.configureDecoder(codec, width, height);
      return;
    }

    if (this.configuring) {
      if (this.pendingPackets.length < 300) {
        this.pendingPackets.push(packet.slice());
      }
      return;
    }

    this.decodeMediaPacket(packet);
  }

  private decodeMediaPacket(packet: Uint8Array, skipQueueDrop = false): void {
    if (this.closed || !this.decoder || this.decoder.state !== "configured") return;
    const dv = new DataView(packet.buffer, packet.byteOffset, packet.byteLength);
    const flags = packet[1]!;
    const isKey = (flags & WS_VIDEO_FLAG_KEY) !== 0;
    const ptsUs = Number(dv.getBigUint64(10));
    const payload = packet.subarray(18);

    if (this.waitingForKey && !isKey) return;

    // Drop non-key delta frames only on live packets when GPU decoder backlog genuinely builds up (>30 frames).
    // Never drop during initial GOP replay drain, otherwise replaying cached GOP triggers waitingForKey right on connect.
    if (!skipQueueDrop && !isKey && this.decoder.decodeQueueSize > 30) {
      this.droppedFrames++;
      this.waitingForKey = true;
      return;
    }

    let chunkData = payload;
    if (isKey) {
      this.waitingForKey = false;
      if (this.lastConfigBytes && this.lastConfigBytes.byteLength > 0) {
        const merged = new Uint8Array(this.lastConfigBytes.byteLength + payload.byteLength);
        merged.set(this.lastConfigBytes, 0);
        merged.set(payload, this.lastConfigBytes.byteLength);
        chunkData = merged;
      }
    }

    try {
      this.decoder.decode(
        new EncodedVideoChunk({
          type: isKey ? "key" : "delta",
          timestamp: ptsUs,
          data: chunkData,
        }),
      );
      this.scheduleStaticFlush();
    } catch {
      this.waitingForKey = true;
    }
  }

  private async configureDecoder(codec: string, width: number, height: number): Promise<void> {
    try {
      if (this.closed) return;

      const baseConfig: VideoDecoderConfig = {
        codec,
        codedWidth: width > 0 ? width : undefined,
        codedHeight: height > 0 ? height : undefined,
        optimizeForLatency: true,
      };

      let selectedConfig: VideoDecoderConfig | null = null;
      try {
        if (!this.preferSoftware) {
          const hwRes = await VideoDecoder.isConfigSupported({
            ...baseConfig,
            hardwareAcceleration: "prefer-hardware",
          });
          if (hwRes.supported) {
            selectedConfig = hwRes.config ?? { ...baseConfig, hardwareAcceleration: "prefer-hardware" };
          }
        }
        if (!selectedConfig) {
          const swRes = await VideoDecoder.isConfigSupported(baseConfig);
          if (swRes.supported) {
            selectedConfig = swRes.config ?? baseConfig;
          }
        }
      } catch {
        selectedConfig = null;
      }

      if (this.closed) return;
      if (!selectedConfig) {
        this.onUnsupported();
        return;
      }

      if (this.decoder && this.decoder.state === "configured") {
        try {
          this.decoder.reset();
        } catch {
          try {
            this.decoder.close();
          } catch {
            // ignore
          }
          this.decoder = null;
        }
      }

      if (!this.decoder || this.decoder.state === "closed") {
        this.decoder = new VideoDecoder({
          output: (frame) => {
            if (this.closed) {
              frame.close();
              return;
            }
            this.emittedFrames++;
            this.rapidErrorCount = 0;
            if (this.flushTimer) {
              clearTimeout(this.flushTimer);
              this.flushTimer = null;
            }
            this.onFrame(frame);
          },
          error: () => {
            if (this.closed) return;
            const sinceConfigMs = Date.now() - this.lastConfiguredAt;
            if (sinceConfigMs < 1500) {
              this.rapidErrorCount += 1;
              if (this.rapidErrorCount >= 2) {
                if (!this.preferSoftware) {
                  // Retry once with software/default WebCodecs before falling back to MJPEG
                  this.preferSoftware = true;
                  this.rapidErrorCount = 0;
                  this.recoverDecoder(codec, width, height);
                  return;
                }
                this.onUnsupported();
                return;
              }
            } else {
              this.rapidErrorCount = 1;
            }
            this.recoverDecoder(codec, width, height);
          },
        });
      }

      this.lastConfiguredAt = Date.now();
      this.decoder.configure(selectedConfig);
      this.activeCodec = codec;
      this.activeWidth = width;
      this.activeHeight = height;
    } catch {
      if (!this.closed) this.onUnsupported();
    } finally {
      const nextConfig = this.pendingConfig;
      this.pendingConfig = null;
      if (nextConfig && !this.closed) {
        void this.configureDecoder(nextConfig.codec, nextConfig.width, nextConfig.height);
        return;
      }
      this.configuring = false;
      const queued = this.pendingPackets;
      this.pendingPackets = [];
      for (const pkt of queued) {
        if (this.closed) break;
        this.decodeMediaPacket(pkt, true);
      }
    }
  }

  private recoverDecoder(codec: string, width: number, height: number): void {
    if (this.closed) return;
    if (this.decoder) {
      try {
        if (this.decoder.state !== "closed") {
          this.decoder.close();
        }
      } catch {
        // ignore
      }
      this.decoder = null;
    }
    this.waitingForKey = true;
    this.activeCodec = "";
    this.activeWidth = 0;
    this.activeHeight = 0;
    if (!this.configuring) {
      this.configuring = true;
      void this.configureDecoder(codec, width, height);
    } else {
      this.pendingConfig = { codec, width, height };
    }
  }

  close(): void {
    this.closed = true;
    this.lastConfigBytes = null;
    this.pendingPackets = [];
    if (this.flushTimer) {
      clearTimeout(this.flushTimer);
      this.flushTimer = null;
    }
    if (this.decoder) {
      try {
        if (this.decoder.state !== "closed") {
          this.decoder.close();
        }
      } catch {
        // ignore
      }
      this.decoder = null;
    }
  }
}
