import type { ElfSectionInfo, IrxModuleDetail, IrxModuleSummary, ModuleCategory } from '../types.ts';

export interface ClientElfInfo {
  isValidElf: boolean;
  elfClass: string;
  endianness: string;
  eTypeHex: string;
  eTypeLabel: string;
  eMachineLabel: string;
  eEntryHex: string;
  programHeaders: number;
  sectionHeaders: number;
  sdkTag: string | null;
}

const SECTION_TYPE_NAMES: Record<number, string> = {
  0: 'SHT_NULL',
  1: 'SHT_PROGBITS',
  2: 'SHT_SYMTAB',
  3: 'SHT_STRTAB',
  4: 'SHT_RELA',
  8: 'SHT_NOBITS',
  9: 'SHT_REL',
  0x70000080: 'SHT_LOPROC (IOPMOD)',
  0x70000000: 'SHT_LOPROC',
  0x70000006: 'SHT_MIPS_REGINFO',
};

const MODULE_META: Record<string, { category: ModuleCategory; role: string }> = {
  'amsound.irx': {
    category: 'audio',
    role: 'Gerenciador de som de alto nível do jogo (integra sintetizador, MIDI e efeitos sonoros).',
  },
  'cri_adxi.irx': {
    category: 'streaming',
    role: 'Driver CRI ADX para streaming contínuo de vozes, músicas (.AFS) e áudio de vídeos (.SFD).',
  },
  'libsd.irx': {
    category: 'audio',
    role: 'Biblioteca de baixo nível para controle do processador de som SPU2 do PS2.',
  },
  'mcman.irx': {
    category: 'storage',
    role: 'Gerenciador de baixo nível do Memory Card via barramento SIO2.',
  },
  'mcserv.irx': {
    category: 'storage',
    role: 'Servidor RPC que expõe operações de leitura/escrita do Memory Card ao Emotion Engine.',
  },
  'modhsyn.irx': {
    category: 'audio',
    role: 'Sintetizador por hardware/SPU2 responsável pela reprodução de vozes musicais e SFX.',
  },
  'modmidi.irx': {
    category: 'audio',
    role: 'Sequenciador MIDI para reprodução de trilhas e eventos musicais sincronizados.',
  },
  'modsein.irx': {
    category: 'audio',
    role: 'Entrada de sequências de efeitos sonoros (SE) disparadas durante lutas e menus.',
  },
  'modsesq.irx': {
    category: 'audio',
    role: 'Sequenciador de efeitos sonoros (SE) conectado ao sintetizador SPU2.',
  },
  'padman.irx': {
    category: 'input',
    role: 'Driver dos controles DualShock 2 (leitura de botões, analógicos e vibração).',
  },
  'sdrdrv.irx': {
    category: 'audio',
    role: 'Driver RPC que intermedia comandos de áudio entre o Emotion Engine e a libsd.',
  },
  'sio2man.irx': {
    category: 'input',
    role: 'Gerenciador do barramento serial SIO2 compartilhado entre controles e Memory Cards.',
  },
};

function readCString(bytes: Uint8Array, offset: number, maxLen = 128): string {
  if (offset < 0 || offset >= bytes.length) return '';
  let end = offset;
  const limit = Math.min(bytes.length, offset + maxLen);
  let out = '';
  while (end < limit && bytes[end] !== 0) {
    out += String.fromCharCode(bytes[end]);
    end += 1;
  }
  return out;
}

export function extractAsciiStringsClient(bytes: Uint8Array, minLen = 5, limit = 120): string[] {
  const seen = new Set<string>();
  const results: string[] = [];
  let cur = '';
  for (let i = 0; i < bytes.length; i += 1) {
    const c = bytes[i];
    if (c >= 32 && c <= 126) {
      cur += String.fromCharCode(c);
    } else {
      if (cur.length >= minLen) {
        const trimmed = cur.trim();
        if (trimmed.length >= minLen && !seen.has(trimmed)) {
          seen.add(trimmed);
          results.push(trimmed);
        }
      }
      cur = '';
    }
  }
  if (cur.length >= minLen) {
    const trimmed = cur.trim();
    if (trimmed.length >= minLen && !seen.has(trimmed)) results.push(trimmed);
  }
  return results.slice(0, limit);
}

export async function sha256HexClient(bytes: Uint8Array): Promise<string> {
  if (!crypto?.subtle) return 'indisponível';
  const copy = new Uint8Array(bytes.byteLength);
  copy.set(bytes);
  const digest = await crypto.subtle.digest('SHA-256', copy.buffer);
  return Array.from(new Uint8Array(digest))
    .map((b) => b.toString(16).padStart(2, '0'))
    .join('');
}

export function parseClientElfHeader(bytes: Uint8Array): ClientElfInfo | null {
  if (bytes.length < 52) return null;
  if (bytes[0] !== 0x7f || bytes[1] !== 0x45 || bytes[2] !== 0x4c || bytes[3] !== 0x46) {
    return null;
  }

  const elfClass = bytes[4] === 1 ? 'ELF32' : bytes[4] === 2 ? 'ELF64' : 'Outro';
  const isLE = bytes[5] === 1;
  const view = new DataView(bytes.buffer, bytes.byteOffset, bytes.byteLength);

  const eType = view.getUint16(16, isLE);
  const eMachine = view.getUint16(18, isLE);
  const eEntry = view.getUint32(24, isLE);
  const ePhnum = view.getUint16(44, isLE);
  const eShnum = view.getUint16(48, isLE);

  const eTypeLabel =
    eType === 2
      ? 'Executável PS2 EE (ELF)'
      : eType === 0xff80
        ? 'Módulo PS2 IOP Relocatable (IRX)'
        : `Tipo 0x${eType.toString(16).toUpperCase()}`;

  const eMachineLabel =
    eMachine === 8
      ? eType === 0xff80
        ? 'MIPS R3000A (IOP)'
        : 'MIPS R5900 (Emotion Engine)'
      : `Arquitetura ${eMachine}`;

  let sdkTag: string | null = null;
  let cur = '';
  for (let i = 0; i < bytes.length; i += 1) {
    const c = bytes[i];
    if (c >= 32 && c <= 126) {
      cur += String.fromCharCode(c);
    } else {
      if (cur.startsWith('PsII') && cur.length >= 8) {
        sdkTag = cur.trim();
        break;
      }
      cur = '';
    }
  }

  return {
    isValidElf: true,
    elfClass,
    endianness: isLE ? 'Little Endian' : 'Big Endian',
    eTypeHex: `0x${eType.toString(16).toUpperCase().padStart(4, '0')}`,
    eTypeLabel,
    eMachineLabel,
    eEntryHex: `0x${eEntry.toString(16).toUpperCase().padStart(8, '0')}`,
    programHeaders: ePhnum,
    sectionHeaders: eShnum,
    sdkTag,
  };
}

export function parseFullClientElf(bytes: Uint8Array) {
  const header = parseClientElfHeader(bytes);
  if (!header) {
    return {
      isValidElf: false,
      elfMagicHex: Array.from(bytes.subarray(0, 4))
        .map((b) => b.toString(16).toUpperCase().padStart(2, '0'))
        .join(' '),
      isLittleEndian: true,
      elfClass: 'Desconhecido',
      eTypeHex: '0x0000',
      eTypeLabel: 'Desconhecido',
      eMachineLabel: 'Desconhecido',
      eEntryHex: '0x00000000',
      sections: [] as ElfSectionInfo[],
      iopName: null as string | null,
      iopVersion: null as string | null,
      sdkTag: null as string | null,
    };
  }

  const isLE = bytes[5] === 1;
  const view = new DataView(bytes.buffer, bytes.byteOffset, bytes.byteLength);
  const eShoff = view.getUint32(32, isLE);
  const eShentsize = view.getUint16(46, isLE);
  const eShnum = view.getUint16(48, isLE);
  const eShstrndx = view.getUint16(50, isLE);

  const rawSections: Array<{
    index: number;
    shName: number;
    type: number;
    address: number;
    offset: number;
    size: number;
  }> = [];

  if (eShoff > 0 && eShentsize >= 40 && eShnum > 0 && eShoff + eShnum * eShentsize <= bytes.length) {
    for (let i = 0; i < eShnum; i += 1) {
      const base = eShoff + i * eShentsize;
      rawSections.push({
        index: i,
        shName: view.getUint32(base, isLE),
        type: view.getUint32(base + 4, isLE),
        address: view.getUint32(base + 12, isLE),
        offset: view.getUint32(base + 16, isLE),
        size: view.getUint32(base + 20, isLE),
      });
    }
  }

  const shstr = rawSections[eShstrndx];
  const sections: ElfSectionInfo[] = rawSections.map((s) => {
    const name =
      shstr && shstr.offset + s.shName < bytes.length
        ? readCString(bytes, shstr.offset + s.shName, 64)
        : `(sec ${s.index})`;
    return {
      index: s.index,
      name: name || (s.index === 0 ? 'NULL' : `(sec ${s.index})`),
      type: s.type,
      typeName: SECTION_TYPE_NAMES[s.type] ?? `0x${s.type.toString(16).toUpperCase()}`,
      offset: s.offset,
      size: s.size,
      address: s.address,
    };
  });

  let iopName: string | null = null;
  let iopVersion: string | null = null;
  const iopmod = sections.find((s) => s.name === '.iopmod' || s.type === 0x70000080);
  if (iopmod && iopmod.offset + 28 <= bytes.length) {
    const verRaw = view.getUint16(iopmod.offset + 24, isLE);
    const major = (verRaw >> 8) & 0xff;
    const minor = verRaw & 0xff;
    if (major > 0 || minor > 0) {
      iopVersion = `${major}.${minor.toString().padStart(2, '0')}`;
    }
    const str = readCString(bytes, iopmod.offset + 26, 64).trim();
    if (/^[\x20-\x7e]+$/.test(str) && str.length > 0) iopName = str;
  }

  return {
    isValidElf: true,
    elfMagicHex: '7F 45 4C 46',
    isLittleEndian: isLE,
    elfClass: header.elfClass,
    eTypeHex: header.eTypeHex,
    eTypeLabel: header.eTypeLabel,
    eMachineLabel: header.eMachineLabel,
    eEntryHex: header.eEntryHex,
    sections,
    iopName,
    iopVersion,
    sdkTag: header.sdkTag,
  };
}

export async function buildClientIrxSummaryList(
  items: Array<{ name: string; path: string; bytes: Uint8Array }>,
): Promise<{ summaries: IrxModuleSummary[]; detailsByName: Map<string, { detail: IrxModuleDetail; bytes: Uint8Array }> }> {
  const baseNames = items.map((i) => i.name.replace(/\.irx$/i, ''));
  const detailsByName = new Map<string, { detail: IrxModuleDetail; bytes: Uint8Array }>();
  const summaries: IrxModuleSummary[] = [];

  for (const item of items) {
    const elf = parseFullClientElf(item.bytes);
    const sha256 = await sha256HexClient(item.bytes);
    const baseName = item.name.replace(/\.irx$/i, '');
    const meta = MODULE_META[item.name.toLowerCase()] ?? {
      category: 'audio' as ModuleCategory,
      role: 'Módulo IOP auxiliar extraído da ISO PS2.',
    };
    const allStrings = extractAsciiStringsClient(item.bytes, 4, 500);
    const lowerSet = new Set(allStrings.map((s) => s.toLowerCase()));
    const dependencies = baseNames.filter(
      (cand) => cand.toLowerCase() !== baseName.toLowerCase() && lowerSet.has(cand.toLowerCase()),
    );

    const summary: IrxModuleSummary = {
      name: item.name,
      baseName,
      size: item.bytes.length,
      sha256,
      category: meta.category,
      role: meta.role,
      iopName: elf.iopName,
      iopVersion: elf.iopVersion,
      sdkTag: elf.sdkTag,
      eTypeHex: elf.eTypeHex,
      eTypeLabel: elf.eTypeLabel,
      eMachineLabel: elf.eMachineLabel,
      eEntryHex: elf.eEntryHex,
      sectionCount: elf.sections.length,
      dependencies,
      usedBy: [],
    };
    summaries.push(summary);

    const hexLines: Array<{ offset: string; bytes: string[]; ascii: string }> = [];
    const cap = Math.min(256, item.bytes.length);
    for (let i = 0; i < cap; i += 16) {
      const chunk = item.bytes.subarray(i, Math.min(cap, i + 16));
      const bHex: string[] = [];
      let ascii = '';
      for (let j = 0; j < chunk.length; j += 1) {
        bHex.push(chunk[j].toString(16).toUpperCase().padStart(2, '0'));
        ascii += chunk[j] >= 32 && chunk[j] <= 126 ? String.fromCharCode(chunk[j]) : '.';
      }
      hexLines.push({
        offset: i.toString(16).toUpperCase().padStart(8, '0'),
        bytes: bHex,
        ascii,
      });
    }

    detailsByName.set(item.name, {
      bytes: item.bytes,
      detail: {
        ...summary,
        relativePath: `[ISO] ${item.path}`,
        elfMagicHex: elf.elfMagicHex,
        isValidElf: elf.isValidElf,
        isLittleEndian: elf.isLittleEndian,
        elfClass: elf.elfClass,
        sections: elf.sections,
        strings: extractAsciiStringsClient(item.bytes, 5, 80),
        hexOffset: 0,
        hexLength: cap,
        hexLines,
      },
    });
  }

  // Compute reverse dependencies
  for (const mod of summaries) {
    mod.usedBy = summaries
      .filter((other) => other.dependencies.includes(mod.baseName))
      .map((other) => other.baseName);
    const entry = detailsByName.get(mod.name);
    if (entry) entry.detail.usedBy = mod.usedBy;
  }

  return { summaries, detailsByName };
}
