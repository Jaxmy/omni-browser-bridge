/**
 * Chrome / Edge Native Messaging 4-byte Little-Endian framing codec.
 * Safely handles fragmented chunks and concatenated back-to-back messages.
 */
export function encodeNativeMessage(message: unknown): Buffer {
  const payload = Buffer.from(JSON.stringify(message), 'utf8');
  const header = Buffer.alloc(4);
  header.writeUInt32LE(payload.length, 0);
  return Buffer.concat([header, payload]);
}

export class NativeMessageDecoder {
  private buffer: Buffer = Buffer.alloc(0);
  private readonly maxMessageBytes: number;

  constructor(maxMessageBytes = 32 * 1024 * 1024) {
    this.maxMessageBytes = maxMessageBytes;
  }

  push(chunk: Buffer): unknown[] {
    this.buffer = Buffer.concat([this.buffer, chunk]);
    const messages: unknown[] = [];

    while (this.buffer.length >= 4) {
      const msgLen = this.buffer.readUInt32LE(0);
      if (msgLen > this.maxMessageBytes) {
        this.buffer = Buffer.alloc(0);
        throw new Error(`Native message length ${msgLen} exceeds safety limit`);
      }
      if (this.buffer.length < 4 + msgLen) {
        break;
      }
      const jsonSlice = this.buffer.subarray(4, 4 + msgLen).toString('utf8');
      this.buffer = this.buffer.subarray(4 + msgLen);
      messages.push(JSON.parse(jsonSlice));
    }

    return messages;
  }
}
