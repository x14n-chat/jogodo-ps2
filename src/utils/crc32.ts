// Standard IEEE 802.3 CRC32 lookup table (Redump / PS2 compatible)
const CRC_TABLE = new Uint32Array(256);
for (let i = 0; i < 256; i += 1) {
  let c = i;
  for (let j = 0; j < 8; j += 1) {
    c = c & 1 ? 0xedb88320 ^ (c >>> 1) : c >>> 1;
  }
  CRC_TABLE[i] = c >>> 0;
}

export async function computeStreamedCrc32(
  source: Blob,
  onProgress?: (ratio: number) => void,
  signal?: AbortSignal,
): Promise<string> {
  const chunkSize = 4 * 1024 * 1024; // 4 MB chunks keep memory usage tiny even for 4GB+ DVDs
  let crc = 0xffffffff;
  let offset = 0;

  while (offset < source.size) {
    if (signal?.aborted) {
      throw new Error('Cálculo cancelado.');
    }
    const end = Math.min(source.size, offset + chunkSize);
    const buf = new Uint8Array(await source.slice(offset, end).arrayBuffer());
    for (let i = 0; i < buf.length; i += 1) {
      crc = CRC_TABLE[(crc ^ buf[i]) & 0xff] ^ (crc >>> 8);
    }
    offset = end;
    onProgress?.(source.size > 0 ? offset / source.size : 1);
  }

  return ((crc ^ 0xffffffff) >>> 0).toString(16).toUpperCase().padStart(8, '0');
}
