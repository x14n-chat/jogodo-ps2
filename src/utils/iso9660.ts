export interface IsoVolumeInfo {
  systemId: string;
  volumeId: string;
  volumeSpaceSectors: number;
  logicalBlockSize: number;
  volumeSizeBytes: number;
  publisher: string;
  preparer: string;
  application: string;
  creationDate: string;
  isPlayStation: boolean;
}

export interface IsoFileEntry {
  path: string;
  name: string;
  dir: string;
  ext: string;
  lba: number;
  offset: number;
  size: number;
  allocatedBytes: number; // size rounded up to 2048-byte sector boundary
  dirRecordOffset: number; // exact byte offset in ISO of this entry's directory record
  isDirectory: boolean;
}

export interface IsoSystemCnf {
  raw: string;
  boot2: string;
  bootExecutable: string;
  version: string;
  videoMode: string;
}

export interface ParsedIso {
  file: File;
  volume: IsoVolumeInfo;
  entries: IsoFileEntry[];
  files: IsoFileEntry[];
  systemCnf: IsoSystemCnf | null;
  cacheList: string[];
}

export interface IsoReplacement {
  file: File | Blob;
  name: string;
  size: number;
  fitsInPlace: boolean;
}

const SECTOR_SIZE = 2048;

function readAscii(bytes: Uint8Array, start: number, length: number): string {
  let out = '';
  const end = Math.min(bytes.length, start + length);
  for (let i = start; i < end; i += 1) {
    const ch = bytes[i];
    out += ch >= 32 && ch <= 126 ? String.fromCharCode(ch) : ' ';
  }
  return out.trim();
}

function formatIsoDate(bytes: Uint8Array, start: number): string {
  const raw = readAscii(bytes, start, 16);
  if (!/^\d{14}/.test(raw)) return 'Desconhecida';
  return `${raw.slice(6, 8)}/${raw.slice(4, 6)}/${raw.slice(0, 4)} ${raw.slice(8, 10)}:${raw.slice(10, 12)}`;
}

function cleanIsoName(rawName: string): string {
  // Strip ISO 9660 ";1" version suffix
  return rawName.replace(/;\d+$/, '');
}

function alignUp(value: number, alignment: number): number {
  return Math.ceil(value / alignment) * alignment;
}

function parseSystemCnfText(raw: string): IsoSystemCnf {
  const map = new Map<string, string>();
  for (const line of raw.split(/\r?\n/)) {
    const trimmed = line.trim();
    if (!trimmed) continue;
    const eq = trimmed.indexOf('=');
    if (eq === -1) continue;
    map.set(trimmed.slice(0, eq).trim().toUpperCase(), trimmed.slice(eq + 1).trim());
  }
  const boot2 = map.get('BOOT2') ?? '';
  const match = boot2.match(/([^\\/:;]+);?\d*$/);
  return {
    raw,
    boot2,
    bootExecutable: match ? match[1] : boot2 || 'N/A',
    version: map.get('VER') ?? 'N/A',
    videoMode: map.get('VMODE') ?? 'N/A',
  };
}

/**
 * Parses an ISO 9660 (PS2 CD/DVD) image using only Blob.slice reads.
 * Opens 4GB+ ISOs instantaneously without loading the full image into memory.
 */
export async function parseIso9660(file: File): Promise<ParsedIso> {
  if (file.size < 17 * SECTOR_SIZE) {
    throw new Error('Arquivo muito pequeno para ser uma imagem ISO 9660.');
  }

  // Locate Primary Volume Descriptor (type 1) starting at sector 16
  let pvd: Uint8Array | null = null;
  for (let sector = 16; sector < 32; sector += 1) {
    const offset = sector * SECTOR_SIZE;
    if (offset + SECTOR_SIZE > file.size) break;
    const buf = new Uint8Array(await file.slice(offset, offset + SECTOR_SIZE).arrayBuffer());
    const id = readAscii(buf, 1, 5);
    if (id !== 'CD001') {
      throw new Error(
        'Assinatura ISO 9660 ("CD001") não encontrada. Certifique-se de usar um .ISO em setores de 2048 bytes (não .BIN/.CSO).',
      );
    }
    if (buf[0] === 1) {
      pvd = buf;
      break;
    }
    if (buf[0] === 255) break; // Volume Descriptor Set Terminator
  }

  if (!pvd) {
    throw new Error('Primary Volume Descriptor (PVD) não encontrado nesta ISO.');
  }

  const pvdView = new DataView(pvd.buffer, pvd.byteOffset, pvd.byteLength);
  const systemId = readAscii(pvd, 8, 32);
  const volumeId = readAscii(pvd, 40, 32);
  const volumeSpaceSectors = pvdView.getUint32(80, true);
  const logicalBlockSize = pvdView.getUint16(128, true) || SECTOR_SIZE;
  const publisher = readAscii(pvd, 318, 128);
  const preparer = readAscii(pvd, 446, 128);
  const application = readAscii(pvd, 574, 128);
  const creationDate = formatIsoDate(pvd, 813);

  const rootRecOffset = 156;
  const rootLba = pvdView.getUint32(rootRecOffset + 2, true);
  const rootSize = pvdView.getUint32(rootRecOffset + 10, true);

  const entries: IsoFileEntry[] = [];
  const visitedLbas = new Set<number>();

  const readDirectory = async (dirPath: string, lba: number, size: number, depth: number) => {
    if (depth > 16 || visitedLbas.has(lba) || size === 0) return;
    visitedLbas.add(lba);

    const startByte = lba * logicalBlockSize;
    const endByte = Math.min(file.size, startByte + size);
    if (startByte >= file.size) return;

    const dirBuf = new Uint8Array(await file.slice(startByte, endByte).arrayBuffer());
    const dirView = new DataView(dirBuf.buffer, dirBuf.byteOffset, dirBuf.byteLength);

    let pos = 0;
    while (pos < dirBuf.length) {
      const recLen = dirBuf[pos];
      if (recLen === 0) {
        // Jump to next logical block boundary
        pos = (Math.floor(pos / logicalBlockSize) + 1) * logicalBlockSize;
        continue;
      }
      if (pos + recLen > dirBuf.length || recLen < 33) break;

      const entryLba = dirView.getUint32(pos + 2, true);
      const entrySize = dirView.getUint32(pos + 10, true);
      const flags = dirBuf[pos + 25];
      const nameLen = dirBuf[pos + 32];
      const isDir = (flags & 0x02) !== 0;

      if (nameLen > 0 && pos + 33 + nameLen <= dirBuf.length) {
        const firstChar = dirBuf[pos + 33];
        // Skip "." (0x00) and ".." (0x01)
        if (!(nameLen === 1 && (firstChar === 0x00 || firstChar === 0x01))) {
          let rawName = '';
          for (let i = 0; i < nameLen; i += 1) {
            rawName += String.fromCharCode(dirBuf[pos + 33 + i]);
          }
          const cleanName = cleanIsoName(rawName);
          const fullPath = dirPath === '/' ? `/${cleanName}` : `${dirPath}/${cleanName}`;
          const dotIdx = cleanName.lastIndexOf('.');
          const ext = !isDir && dotIdx > -1 ? cleanName.slice(dotIdx + 1).toLowerCase() : '';

          const entry: IsoFileEntry = {
            path: fullPath,
            name: cleanName,
            dir: dirPath,
            ext,
            lba: entryLba,
            offset: entryLba * logicalBlockSize,
            size: entrySize,
            allocatedBytes: alignUp(entrySize, logicalBlockSize),
            dirRecordOffset: startByte + pos,
            isDirectory: isDir,
          };
          entries.push(entry);

          if (isDir) {
            await readDirectory(fullPath, entryLba, entrySize, depth + 1);
          }
        }
      }

      pos += recLen;
    }
  };

  await readDirectory('/', rootLba, rootSize, 0);

  const files = entries
    .filter((e) => !e.isDirectory)
    .sort((a, b) => a.path.localeCompare(b.path));

  // Automatically read SYSTEM.CNF and cache.lst if present
  let systemCnf: IsoSystemCnf | null = null;
  const cnfEntry = files.find((e) => e.path.toUpperCase() === '/SYSTEM.CNF');
  if (cnfEntry && cnfEntry.size > 0 && cnfEntry.size <= 4096) {
    const text = await file.slice(cnfEntry.offset, cnfEntry.offset + cnfEntry.size).text();
    systemCnf = parseSystemCnfText(text);
  }

  let cacheList: string[] = [];
  const cacheEntry = files.find((e) => e.name.toUpperCase() === 'CACHE.LST');
  if (cacheEntry && cacheEntry.size > 0 && cacheEntry.size <= 64 * 1024) {
    const text = await file.slice(cacheEntry.offset, cacheEntry.offset + cacheEntry.size).text();
    cacheList = text
      .split(/\r?\n/)
      .map((l) => l.trim())
      .filter(Boolean);
  }

  return {
    file,
    volume: {
      systemId,
      volumeId,
      volumeSpaceSectors,
      logicalBlockSize,
      volumeSizeBytes: volumeSpaceSectors * logicalBlockSize,
      publisher,
      preparer,
      application,
      creationDate,
      isPlayStation: systemId.toUpperCase().includes('PLAYSTATION') || systemCnf !== null,
    },
    entries,
    files,
    systemCnf,
    cacheList,
  };
}

/**
 * Generates an in-place patched ISO Blob using zero-copy slices so multi-GB PS2 DVDs
 * preserve exact LBAs and don't blow up browser RAM.
 */
export function buildPatchedIsoBlob(
  parsed: ParsedIso,
  replacements: Map<string, IsoReplacement>,
): Blob {
  // Collect non-overlapping contiguous splice operations: [start, end) -> blobs[]
  const ops: Array<{ start: number; end: number; blobs: BlobPart[] }> = [];

  for (const [path, rep] of replacements.entries()) {
    const entry = parsed.files.find((f) => f.path === path);
    if (!entry) continue;
    if (rep.size > entry.allocatedBytes) {
      throw new Error(
        `O arquivo "${rep.name}" é maior que o espaço alocado para ${entry.path} (${rep.size.toLocaleString('pt-BR')} B > ${entry.allocatedBytes.toLocaleString('pt-BR')} B).`,
      );
    }

    // 1. Update dataLength (both little-endian and big-endian) inside the ISO directory record
    const sizeField = new Uint8Array(8);
    const sizeView = new DataView(sizeField.buffer);
    sizeView.setUint32(0, rep.size, true);
    sizeView.setUint32(4, rep.size, false);
    ops.push({
      start: entry.dirRecordOffset + 10,
      end: entry.dirRecordOffset + 18,
      blobs: [sizeField],
    });

    // 2. Replace the file's data sector-aligned in-place
    if (entry.allocatedBytes > 0) {
      const dataParts: BlobPart[] = [rep.file];
      const padLen = entry.allocatedBytes - rep.size;
      if (padLen > 0) {
        dataParts.push(new Uint8Array(padLen));
      }
      ops.push({
        start: entry.offset,
        end: entry.offset + entry.allocatedBytes,
        blobs: dataParts,
      });
    }
  }

  ops.sort((a, b) => a.start - b.start);

  const parts: BlobPart[] = [];
  let cursor = 0;

  for (const op of ops) {
    if (op.start < cursor) {
      throw new Error(`Sobreposição detectada no offset 0x${op.start.toString(16).toUpperCase()}.`);
    }
    if (op.start > cursor) {
      parts.push(parsed.file.slice(cursor, op.start));
    }
    parts.push(...op.blobs);
    cursor = op.end;
  }

  if (cursor < parsed.file.size) {
    parts.push(parsed.file.slice(cursor, parsed.file.size));
  }

  return new Blob(parts, { type: 'application/octet-stream' });
}
