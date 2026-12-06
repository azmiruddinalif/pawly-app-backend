import { Socket } from 'node:net';

export const VIRUS_SCANNER = Symbol('VIRUS_SCANNER');

export interface ScanResult {
  clean: boolean;
  signature?: string;
}

export interface VirusScanner {
  readonly enabled: boolean;
  scan(content: Buffer): Promise<ScanResult>;
}

export class NoopVirusScanner implements VirusScanner {
  readonly enabled = false;
  scan(): Promise<ScanResult> {
    return Promise.resolve({ clean: true });
  }
}

/** ClamAV daemon over TCP using the INSTREAM protocol. */
export class ClamAvScanner implements VirusScanner {
  readonly enabled = true;

  constructor(
    private readonly host: string,
    private readonly port: number,
    private readonly timeoutMs = 30_000,
  ) {}

  scan(content: Buffer): Promise<ScanResult> {
    return new Promise((resolve, reject) => {
      const socket = new Socket();
      let reply = '';
      socket.setTimeout(this.timeoutMs, () => socket.destroy(new Error('ClamAV timeout')));
      socket.on('data', (chunk) => (reply += chunk.toString()));
      socket.on('error', reject);
      socket.on('close', () => {
        const text = reply.replace(/\0/g, '').trim();
        if (text.endsWith('OK')) resolve({ clean: true });
        else if (text.includes('FOUND'))
          resolve({
            clean: false,
            signature: text.replace(/^stream: /, '').replace(/ FOUND$/, ''),
          });
        else reject(new Error(`Unexpected ClamAV reply: ${text}`));
      });
      socket.connect(this.port, this.host, () => {
        socket.write('zINSTREAM\0');
        const chunkSize = 64 * 1024;
        for (let offset = 0; offset < content.length; offset += chunkSize) {
          const chunk = content.subarray(offset, offset + chunkSize);
          const size = Buffer.alloc(4);
          size.writeUInt32BE(chunk.length);
          socket.write(size);
          socket.write(chunk);
        }
        socket.write(Buffer.alloc(4));
      });
    });
  }
}
