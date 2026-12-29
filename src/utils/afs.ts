export interface AfsEntry {
  index: number;
  offset: number;
  size: number;
  ext: string;
  name: string;
}

export interface HexLine {
  offset: string;
  bytes: string[];
  ascii: string;
}

export interface ContainerChildInfo {
  index: number;
  offset: number;
  size: number;
  tag: string;
}

export interface ContainerInspection {
  magic: string;
  formatLabel: string;
  details: Array<{ label: string; value: string }>;
  children: ContainerChildInfo[];
}

export const AFS_SECTOR_SIZE = 2048;

export function ascii(bytes: Uint8Array, start: number, end: number): string {
  let out = '';
  const limit = Math.min(end, bytes.length);
  for (let i = start; i < limit; i += 1) {
    out += String.fromCharCode(bytes[i]);
  }
  return out;
}

export function detectExtension(head: Uint8Array, nextHead?: Uint8Array): string {
  const n = nextHead ?? new Uint8Array(0);
  if (head.length >= 4 && head[0] === 0x23) {
    const tag = ascii(head, 1, 4);
    if (/^[A-Za-z0-9]{3}$/.test(tag)) return tag.toLowerCase();
  }
  if (
    head.length >= 5 &&
    head[0] === 0x80 &&
    head[1] === 0x00 &&
    (head[4] === 0x03 || head[4] === 0x04)
  ) {
    return 'adx';
  }
  if (head.length >= 4 && head[0] === 0 && head[1] === 0 && head[2] === 1 && head[3] === 0xba) {
    return 'sfd';
  }
  if (head.length >= 8 && ascii(head, 0, 8) === 'IECSsreV') {
    return head.length >= 24 && ascii(head, 16, 24) === 'IECSuqeS' ? 'sq' : 'hd';
  }
  if (n.length >= 24 && ascii(n, 0, 8) === 'IECSsreV' && ascii(n, 16, 24) === 'IECSdaeH') {
    return 'bd';
  }
  if (head.length >= 4 && ascii(head, 0, 4) === 'PS2D') return 'ps2d';
  return 'bin';
}

export interface AfsSource {
  name: string;
  size: number;
  slice: (start?: number, end?: number) => Blob;
  isoPath?: string;
}

export async function parseAfs(file: AfsSource): Promise<AfsEntry[]> {
  if (file.size < 8) {
    throw new Error('Arquivo muito pequeno para ser AFS.');
  }
  const head = new DataView(await file.slice(0, 8).arrayBuffer());
  if (ascii(new Uint8Array(head.buffer), 0, 4) !== 'AFS\0') {
    throw new Error('Não é um arquivo AFS (assinatura inválida).');
  }
  const count = head.getUint32(4, true);
  if (count === 0 || count > 200000 || 8 + count * 8 > file.size) {
    throw new Error(`Tabela AFS inválida (contagem: ${count}).`);
  }
  const table = new DataView(await file.slice(8, 8 + count * 8).arrayBuffer());
  const rawEntries: Array<{ index: number; offset: number; size: number }> = [];
  for (let i = 0; i < count; i += 1) {
    const offset = table.getUint32(i * 8, true);
    const size = table.getUint32(i * 8 + 4, true);
    if (offset + size > file.size) {
      throw new Error(`Entrada ${i} aponta para fora do arquivo.`);
    }
    rawEntries.push({ index: i, offset, size });
  }

  const heads: Uint8Array[] = [];
  for (const e of rawEntries) {
    if (e.size === 0) {
      heads.push(new Uint8Array(0));
      continue;
    }
    heads.push(
      new Uint8Array(await file.slice(e.offset, e.offset + Math.min(e.size, 24)).arrayBuffer()),
    );
  }

  return rawEntries.map((e, i) => {
    const ext = e.size === 0 ? 'vazio' : detectExtension(heads[i], heads[i + 1]);
    return {
      ...e,
      ext,
      name: `${String(i).padStart(4, '0')}.${ext}`,
    };
  });
}

function alignUp(value: number, alignment: number): number {
  return Math.ceil(value / alignment) * alignment;
}

/**
 * Rebuilds a CRI AFS binary aligned to 2048-byte PS2 DVD sectors.
 * Uses Blob slices so unmodified entries don't all need to be copied into JS heap at once.
 */
export function repackAfs(
  originalFile: AfsSource,
  entries: AfsEntry[],
  replacements: Map<number, File>,
): Blob {
  const count = entries.length;
  // Reserve 8-byte header + count*8 table + 8-byte optional filename dir pointer, aligned to 2048 bytes
  const headerMinSize = 8 + count * 8 + 8;
  const headerSize = Math.max(AFS_SECTOR_SIZE, alignUp(headerMinSize, AFS_SECTOR_SIZE));
  const headerBytes = new Uint8Array(headerSize);
  const headerView = new DataView(headerBytes.buffer);

  // "AFS\0"
  headerBytes[0] = 0x41;
  headerBytes[1] = 0x46;
  headerBytes[2] = 0x53;
  headerBytes[3] = 0x00;
  headerView.setUint32(4, count, true);

  const parts: BlobPart[] = [headerBytes];
  let cursor = headerSize;

  for (let i = 0; i < count; i += 1) {
    const entry = entries[i];
    const replaced = replacements.get(entry.index);
    const dataBlob = replaced ?? originalFile.slice(entry.offset, entry.offset + entry.size);
    const size = replaced ? replaced.size : entry.size;

    if (size === 0) {
      headerView.setUint32(8 + i * 8, 0, true);
      headerView.setUint32(8 + i * 8 + 4, 0, true);
      continue;
    }

    const offset = cursor;
    headerView.setUint32(8 + i * 8, offset, true);
    headerView.setUint32(8 + i * 8 + 4, size, true);

    parts.push(dataBlob);
    cursor += size;

    const paddedEnd = alignUp(cursor, AFS_SECTOR_SIZE);
    const padLen = paddedEnd - cursor;
    if (padLen > 0) {
      parts.push(new Uint8Array(padLen));
      cursor = paddedEnd;
    }
  }

  // Zero out trailing filename directory entry pointer (entries without names)
  headerView.setUint32(8 + count * 8, 0, true);
  headerView.setUint32(8 + count * 8 + 4, 0, true);

  return new Blob(parts, { type: 'application/octet-stream' });
}

export function buildHexLines(bytes: Uint8Array, offset: number, length: number): HexLine[] {
  const safeOffset = Math.max(0, Math.min(offset, Math.max(0, bytes.length - 1)));
  const safeLength = Math.max(0, Math.min(length, bytes.length - safeOffset));
  const slice = bytes.subarray(safeOffset, safeOffset + safeLength);
  const lines: HexLine[] = [];

  for (let i = 0; i < slice.length; i += 16) {
    const chunk = slice.subarray(i, i + 16);
    const hexBytes: string[] = [];
    let asciiStr = '';
    for (let j = 0; j < chunk.length; j += 1) {
      hexBytes.push(chunk[j].toString(16).toUpperCase().padStart(2, '0'));
      asciiStr += chunk[j] >= 32 && chunk[j] <= 126 ? String.fromCharCode(chunk[j]) : '.';
    }
    lines.push({
      offset: (safeOffset + i).toString(16).toUpperCase().padStart(8, '0'),
      bytes: hexBytes,
      ascii: asciiStr,
    });
  }

  return lines;
}

export function inspectContainer(bytes: Uint8Array, ext: string): ContainerInspection | null {
  if (bytes.length < 16) return null;
  const magic = ascii(bytes, 0, 4);
  const view = new DataView(bytes.buffer, bytes.byteOffset, bytes.byteLength);

  if (magic.startsWith('#') && /^#[A-Za-z0-9]{3}$/.test(magic)) {
    const upper = magic.toUpperCase();
    const details: Array<{ label: string; value: string }> = [
      { label: 'Assinatura', value: upper },
      { label: 'Tamanho total', value: `${bytes.length.toLocaleString('pt-BR')} B` },
    ];

    // Check common header fields (little-endian uint32)
    const val04 = view.getUint32(4, true);
    const val08 = view.getUint32(8, true);
    const val12 = view.getUint32(12, true);
    if (upper === '#AMB') {
      details.push({ label: 'Campo 0x04', value: `0x${val04.toString(16).toUpperCase()}` });
      details.push({ label: 'Campo 0x08', value: `0x${val08.toString(16).toUpperCase()}` });
      details.push({ label: 'Campo 0x0C', value: `0x${val12.toString(16).toUpperCase()}` });
    } else if (upper === '#AMT') {
      details.push({ label: 'Entradas / flags (0x04)', value: `${val04}` });
      details.push({ label: 'Tabela (0x08)', value: `0x${val08.toString(16).toUpperCase()}` });
    }

    // Scan embedded "#XXX" sub-block markers aligned to 16 bytes
    const children: ContainerChildInfo[] = [];
    for (let pos = 16; pos + 16 <= bytes.length; pos += 16) {
      if (bytes[pos] === 0x23) {
        const tag = ascii(bytes, pos, pos + 4);
        if (/^#[A-Z0-9]{3}$/.test(tag)) {
          children.push({
            index: children.length,
            offset: pos,
            size: 0,
            tag,
          });
          if (children.length >= 120) break;
        }
      }
    }

    for (let i = 0; i < children.length; i += 1) {
      const nextOffset = i + 1 < children.length ? children[i + 1].offset : bytes.length;
      children[i].size = Math.max(0, nextOffset - children[i].offset);
    }

    const formatNames: Record<string, string> = {
      '#AMB': 'Contêiner de modelo/recursos Budokai (.AMB)',
      '#AMT': 'Contêiner de texturas Budokai (.AMT)',
      '#AMO': 'Geometria / malha Budokai (.AMO)',
      '#AME': 'Efeitos / animação Budokai (.AME)',
    };

    return {
      magic: upper,
      formatLabel: formatNames[upper] ?? `Bloco binário ${upper}`,
      details,
      children,
    };
  }

  if (ext === 'sfd' && bytes.length >= 4 && bytes[0] === 0 && bytes[1] === 0 && bytes[2] === 1) {
    return {
      magic: '00 00 01 BA',
      formatLabel: 'Stream de vídeo CRI Sofdec MPEG (.SFD)',
      details: [
        { label: 'Tipo', value: 'MPEG-1/2 Program Stream (Sofdec)' },
        { label: 'Tamanho', value: `${bytes.length.toLocaleString('pt-BR')} B` },
      ],
      children: [],
    };
  }

  return null;
}
