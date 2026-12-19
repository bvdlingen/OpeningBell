import type { DecodedTradeStream } from '../types';

async function gunzipBytes(compressed: ArrayBuffer): Promise<Uint8Array> {
  if (typeof DecompressionStream === 'undefined') {
    throw new Error('This browser does not support DecompressionStream("gzip").');
  }
  const stream = new Blob([compressed])
    .stream()
    .pipeThrough(new DecompressionStream('gzip'));
  const buffer = await new Response(stream).arrayBuffer();
  return new Uint8Array(buffer);
}

/**
 * Decode an uncompressed NQR1 (16-byte header) or NQR2 (24-byte header with
 * previous-day high/low ticks) binary buffer into typed arrays.
 */
export function decodeNqrBuffer(bytes: Uint8Array): DecodedTradeStream {
  if (bytes.byteLength < 16) {
    throw new Error('Invalid NQR file: shorter than 16-byte header');
  }
  const view = new DataView(bytes.buffer, bytes.byteOffset, bytes.byteLength);
  const magic = String.fromCharCode(bytes[0], bytes[1], bytes[2], bytes[3]);
  if (magic !== 'NQR1' && magic !== 'NQR2') {
    throw new Error(`Unsupported NQR file magic: ${magic}`);
  }

  const headerSize = magic === 'NQR2' ? 24 : 16;
  if (bytes.byteLength < headerSize) {
    throw new Error(`Invalid ${magic} file: truncated header`);
  }

  const tradeCount = view.getUint32(4, true);
  const firstPriceTicks = view.getInt32(8, true);
  const rthStartIndex = view.getUint32(12, true);

  let prevDayHighTicks: number | null = null;
  let prevDayLowTicks: number | null = null;
  if (magic === 'NQR2') {
    const h = view.getInt32(16, true);
    const l = view.getInt32(20, true);
    if (h > 0 && l > 0) {
      prevDayHighTicks = h;
      prevDayLowTicks = l;
    }
  }

  const tsMs = new Int32Array(tradeCount);
  const priceTicks = new Int32Array(tradeCount);
  const size = new Uint32Array(tradeCount);

  let pos = headerSize;
  let curMs = 0;
  let curTicks = firstPriceTicks;

  for (let i = 0; i < tradeCount; i++) {
    // 1) dtMs (unsigned varint)
    let shift = 0;
    let dtMs = 0;
    while (true) {
      const b = bytes[pos++];
      dtMs |= (b & 0x7f) << shift;
      if ((b & 0x80) === 0) break;
      shift += 7;
    }
    curMs += dtMs;
    tsMs[i] = curMs;

    // 2) dTicks (zigzag signed varint)
    shift = 0;
    let zz = 0;
    while (true) {
      const b = bytes[pos++];
      zz |= (b & 0x7f) << shift;
      if ((b & 0x80) === 0) break;
      shift += 7;
    }
    const dTicks = (zz >>> 1) ^ -(zz & 1);
    curTicks += dTicks;
    priceTicks[i] = curTicks;

    // 3) size (unsigned varint)
    shift = 0;
    let sz = 0;
    while (true) {
      const b = bytes[pos++];
      sz |= (b & 0x7f) << shift;
      if ((b & 0x80) === 0) break;
      shift += 7;
    }
    size[i] = sz >>> 0;
  }

  return {
    tradeCount,
    firstPriceTicks,
    rthStartIndex,
    prevDayHighTicks,
    prevDayLowTicks,
    tsMs,
    priceTicks,
    size,
  };
}

/**
 * Fetch and decode a gzipped NQR1 session file from static storage.
 */
export async function fetchAndDecodeSession(url: string): Promise<DecodedTradeStream> {
  const res = await fetch(url);
  if (!res.ok) {
    throw new Error(`Failed to fetch session stream (${res.status}): ${url}`);
  }
  const buf = await res.arrayBuffer();
  const header = new Uint8Array(buf, 0, Math.min(4, buf.byteLength));
  // Handle both raw gzip bytes (1f 8b) and transparently decompressed bytes (NQR1)
  if (header.length >= 2 && header[0] === 0x1f && header[1] === 0x8b) {
    const raw = await gunzipBytes(buf);
    return decodeNqrBuffer(raw);
  }
  return decodeNqrBuffer(new Uint8Array(buf));
}
