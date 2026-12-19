export interface WebSerialCallbacks {
  onLine: (rawLine: string) => void;
  onPacketParsed: (packetLine: string) => void;
  onDisconnect: () => void;
  onError: (msg: string) => void;
}

/**
 * Pure, browser-independent ESP32 serial frame assembler.
 * Supports compact single-line frames and multiline key/value frames
 * where TEMP/HUM/RAIN precede AX/AY/AZ, flushing on AZ/ALARM, when a
 * new TEMP starts, or after a short debounce window (default 150ms).
 */
export class Esp32FrameAssembler {
  private accumulator: Record<string, number | string> = {};
  private flushTimer: ReturnType<typeof setTimeout> | null = null;
  private readonly debounceMs: number;
  private readonly onPacket: (packetLine: string) => void;

  constructor(onPacket: (packetLine: string) => void, debounceMs = 150) {
    this.onPacket = onPacket;
    this.debounceMs = debounceMs;
  }

  private clearFlushTimer(): void {
    if (this.flushTimer !== null) {
      clearTimeout(this.flushTimer);
      this.flushTimer = null;
    }
  }

  flush(): void {
    this.clearFlushTimer();
    if (
      this.accumulator.TEMP === undefined ||
      this.accumulator.HUM === undefined ||
      this.accumulator.RAIN === undefined
    ) {
      return;
    }
    const packet = `TEMP:${this.accumulator.TEMP},HUM:${this.accumulator.HUM},RAIN:${this.accumulator.RAIN},AX:${
      this.accumulator.AX ?? 0
    },AY:${this.accumulator.AY ?? 0},AZ:${this.accumulator.AZ ?? 0}`;
    this.accumulator = {};
    this.onPacket(packet);
  }

  reset(): void {
    this.clearFlushTimer();
    this.accumulator = {};
  }

  processLine(rawLine: string): void {
    const line = rawLine.trim();
    if (!line) return;

    // Handles compact single-line format: TEMP:27.9,HUM:77.6,RAIN:1023,AX:0.00,AY:0.00,AZ:0.00
    if (line.includes('TEMP:') && line.includes('RAIN:')) {
      this.reset();
      this.onPacket(line);
      return;
    }

    // Supports multiline ESP32 output where TEMP/HUM/RAIN precede AX/AY/AZ:
    // TEMP: 27.90 / HUMIDITY: 77.60 / RAIN: 1023.00 / AX: 0.14 / AY: 0.09 / AZ: 0.22 / ALARM: NORMAL
    const match = line.match(/^(TEMP|TEMPERATURE|HUM|HUMIDITY|RAIN|AX|AY|AZ|ALARM)\s*:\s*([^\s,]+)/i);
    if (!match) return;

    const key = match[1].toUpperCase();
    const val = match[2];
    const normKey = key === 'TEMPERATURE' ? 'TEMP' : key === 'HUMIDITY' ? 'HUM' : key;

    // If a brand-new packet cycle starts with TEMP while an older partial cycle is pending, flush first
    if (normKey === 'TEMP' && this.accumulator.TEMP !== undefined && this.accumulator.RAIN !== undefined) {
      this.flush();
    }

    if (normKey === 'ALARM') {
      this.accumulator[normKey] = val;
    } else {
      const parsed = Number(val);
      if (Number.isNaN(parsed)) return;
      this.accumulator[normKey] = parsed;
    }

    const hasCore =
      this.accumulator.TEMP !== undefined &&
      this.accumulator.HUM !== undefined &&
      this.accumulator.RAIN !== undefined;
    const hasAccel =
      this.accumulator.AX !== undefined &&
      this.accumulator.AY !== undefined &&
      this.accumulator.AZ !== undefined;

    if (hasCore && (hasAccel || normKey === 'AZ' || normKey === 'ALARM')) {
      this.flush();
    } else if (hasCore) {
      this.clearFlushTimer();
      this.flushTimer = setTimeout(() => {
        this.flush();
      }, this.debounceMs);
    }
  }
}

export class WebSerialEsp32Adapter {
  private port: any = null;
  private reader: ReadableStreamDefaultReader<string> | null = null;
  private keepReading = false;
  private assembler: Esp32FrameAssembler | null = null;

  isSupported(): boolean {
    return typeof navigator !== 'undefined' && 'serial' in navigator;
  }

  async connect(baudRate = 115200, callbacks: WebSerialCallbacks): Promise<void> {
    if (!this.isSupported()) {
      throw new Error('Web Serial API is not supported in this browser. Use Chromium/Edge or Node-RED HTTP sync.');
    }

    const navSerial = (navigator as any).serial;
    this.port = await navSerial.requestPort();
    await this.port.open({ baudRate });
    this.keepReading = true;
    this.assembler = new Esp32FrameAssembler((packet) => callbacks.onPacketParsed(packet), 150);

    const decoder = new TextDecoderStream();
    this.port.readable.pipeTo(decoder.writable).catch(() => {});
    this.reader = decoder.readable.getReader();

    let buffer = '';
    const readLoop = async () => {
      try {
        while (this.keepReading && this.reader) {
          const { value, done } = await this.reader.read();
          if (done) break;
          if (!value) continue;
          buffer += value;
          const lines = buffer.split(/\r?\n/);
          buffer = lines.pop() ?? '';
          for (const raw of lines) {
            const line = raw.trim();
            if (!line) continue;
            callbacks.onLine(line);
            this.assembler?.processLine(line);
          }
        }
      } catch (err: any) {
        if (this.keepReading) {
          callbacks.onError(err?.message || 'ESP32 serial stream interrupted');
        }
      } finally {
        this.assembler?.reset();
        callbacks.onDisconnect();
      }
    };

    void readLoop();
  }

  async disconnect(): Promise<void> {
    this.keepReading = false;
    this.assembler?.reset();
    this.assembler = null;
    try {
      await this.reader?.cancel();
    } catch {
      // ignore
    }
    this.reader = null;
    try {
      await this.port?.close();
    } catch {
      // ignore
    }
    this.port = null;
  }
}

export const webSerialAdapter = new WebSerialEsp32Adapter();
