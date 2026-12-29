import type { AfsEntry } from './afs.ts';

export interface DocumentedStageSlot {
  id: string;
  order: number;
  label: string;
  englishName: string;
  afsName: string;
  binIndex: number;
  note: string;
}

/**
 * Documented preview/stage slots inside DATA_CMN.AFS for Dragon Ball Z: Budokai 3 (PS2).
 * Indices are verified directly against the loaded ISO's DATA_CMN.AFS when opened.
 */
export const BUDOKAI3_STAGE_SLOTS: DocumentedStageSlot[] = [
  {
    id: 'stage-01',
    order: 1,
    label: 'Fase 01 — Base da Red Ribbon',
    englishName: 'Red Ribbon Base',
    afsName: 'DATA_CMN.AFS',
    binIndex: 3970,
    note: 'Slot comunitário de prévia/fase (DATA_CMN.AFS #3970).',
  },
  {
    id: 'stage-02',
    order: 2,
    label: 'Fase 02 — Torneio de Artes Marciais',
    englishName: 'World Tournament Stage',
    afsName: 'DATA_CMN.AFS',
    binIndex: 3971,
    note: 'Slot comunitário de prévia/fase (DATA_CMN.AFS #3971).',
  },
  {
    id: 'stage-03',
    order: 3,
    label: 'Fase 03 — Interior de Majin Boo',
    englishName: 'Inside Buu',
    afsName: 'DATA_CMN.AFS',
    binIndex: 3972,
    note: 'Slot comunitário de prévia/fase (DATA_CMN.AFS #3972).',
  },
  {
    id: 'stage-04',
    order: 4,
    label: 'Fase 04 — Arena dos Jogos de Cell',
    englishName: 'Cell Ring',
    afsName: 'DATA_CMN.AFS',
    binIndex: 3973,
    note: 'Slot comunitário de prévia/fase (DATA_CMN.AFS #3973).',
  },
  {
    id: 'stage-05',
    order: 5,
    label: 'Fase 05 — Casa do Vovô Gohan',
    englishName: "Grandpa Gohan's House",
    afsName: 'DATA_CMN.AFS',
    binIndex: 3974,
    note: 'Slot comunitário de prévia/fase (DATA_CMN.AFS #3974).',
  },
  {
    id: 'stage-06',
    order: 6,
    label: 'Fase 06 — Planeta do Supremo Kaioh',
    englishName: "Supreme Kai's Planet",
    afsName: 'DATA_CMN.AFS',
    binIndex: 3975,
    note: 'Slot comunitário de prévia/fase (DATA_CMN.AFS #3975).',
  },
  {
    id: 'stage-07',
    order: 7,
    label: 'Fase 07 — Arquipélago (Ilhas)',
    englishName: 'Archipelago',
    afsName: 'DATA_CMN.AFS',
    binIndex: 3976,
    note: 'Slot comunitário de prévia/fase (DATA_CMN.AFS #3976).',
  },
  {
    id: 'stage-08',
    order: 8,
    label: 'Fase 08 — Sala do Tempo',
    englishName: 'Hyperbolic Time Chamber',
    afsName: 'DATA_CMN.AFS',
    binIndex: 3977,
    note: 'Slot comunitário de prévia/fase (DATA_CMN.AFS #3977).',
  },
  {
    id: 'stage-09',
    order: 9,
    label: 'Fase 09 — Namekusei',
    englishName: 'Namek',
    afsName: 'DATA_CMN.AFS',
    binIndex: 3978,
    note: 'Slot comunitário de prévia/fase (DATA_CMN.AFS #3978).',
  },
  {
    id: 'stage-10',
    order: 10,
    label: 'Fase 10 — Planícies',
    englishName: 'Plains',
    afsName: 'DATA_CMN.AFS',
    binIndex: 3979,
    note: 'Slot comunitário de prévia/fase (DATA_CMN.AFS #3979).',
  },
  {
    id: 'stage-11',
    order: 11,
    label: 'Fase 11 — Montanhas',
    englishName: 'Mountains',
    afsName: 'DATA_CMN.AFS',
    binIndex: 3980,
    note: 'Slot comunitário de prévia/fase (DATA_CMN.AFS #3980).',
  },
  {
    id: 'stage-12',
    order: 12,
    label: 'Fase 12 — Seleção Aleatória',
    englishName: 'Random Stage Select',
    afsName: 'DATA_CMN.AFS',
    binIndex: 3981,
    note: 'Ícone/slot aleatório de seleção de fase (DATA_CMN.AFS #3981).',
  },
  {
    id: 'stage-13',
    order: 13,
    label: 'Fase 13 — Área Urbana',
    englishName: 'Urban Area',
    afsName: 'DATA_CMN.AFS',
    binIndex: 3982,
    note: 'Slot comunitário de prévia/fase (DATA_CMN.AFS #3982).',
  },
];

export type AssetCategory = 'visual' | 'textures' | 'effects' | 'audio' | 'other';

export interface CategorizedAfsSummary {
  visual: AfsEntry[];
  textures: AfsEntry[];
  effects: AfsEntry[];
  audio: AfsEntry[];
  other: AfsEntry[];
  tagCounts: Array<{ ext: string; count: number }>;
}

const VISUAL_EXTS = new Set(['amb', 'amo', 'amg']);
const TEXTURE_EXTS = new Set(['amt']);
const AUDIO_EXTS = new Set(['adx', 'hd', 'bd', 'sq', 'sfd']);

/**
 * Classifies real AFS entries strictly by their verified binary magic/extension.
 */
export function classifyAfsEntries(entries: AfsEntry[]): CategorizedAfsSummary {
  const visual: AfsEntry[] = [];
  const textures: AfsEntry[] = [];
  const effects: AfsEntry[] = [];
  const audio: AfsEntry[] = [];
  const other: AfsEntry[] = [];
  const counts = new Map<string, number>();

  for (const e of entries) {
    if (e.size === 0) continue;
    counts.set(e.ext, (counts.get(e.ext) ?? 0) + 1);

    if (VISUAL_EXTS.has(e.ext)) {
      visual.push(e);
    } else if (TEXTURE_EXTS.has(e.ext)) {
      textures.push(e);
    } else if (AUDIO_EXTS.has(e.ext)) {
      audio.push(e);
    } else if (/^am[a-z0-9]$/.test(e.ext)) {
      // #AME, #AMA, #AMN, #AMS, etc.
      effects.push(e);
    } else if (e.ext.length === 3 && e.ext !== 'bin' && e.ext !== 'vazio') {
      effects.push(e);
    } else {
      other.push(e);
    }
  }

  const tagCounts = Array.from(counts.entries())
    .map(([ext, count]) => ({ ext, count }))
    .sort((a, b) => b.count - a.count);

  return { visual, textures, effects, audio, other, tagCounts };
}

export interface SfdStreamSummary {
  format: string;
  packHeaders: number;
  videoPackets: number;
  audioPackets: number;
  privatePackets: number;
  paddingPackets: number;
  scannedBytes: number;
  hasSofdecHeader: boolean;
}

export interface BlockSignatureScan {
  rootTag: string;
  containerLabel: string | null;
  sfdInfo: SfdStreamSummary | null;
  subBlocks: Array<{ tag: string; offset: number }>;
  tagSummary: Array<{ tag: string; count: number }>;
  internalNames: string[];
}

function readTag4(bytes: Uint8Array, pos: number): string {
  let out = '';
  for (let i = 0; i < 4; i += 1) {
    const c = bytes[pos + i];
    if (c < 32 || c > 126) return '';
    out += String.fromCharCode(c);
  }
  return out;
}

function isMpegPsHeader(bytes: Uint8Array): boolean {
  return (
    bytes.length >= 4 &&
    bytes[0] === 0x00 &&
    bytes[1] === 0x00 &&
    bytes[2] === 0x01 &&
    bytes[3] === 0xba
  );
}

function scanMpegPsSfd(bytes: Uint8Array): SfdStreamSummary {
  const limit = Math.min(bytes.length, 4 * 1024 * 1024);
  let packHeaders = 0;
  let videoPackets = 0;
  let audioPackets = 0;
  let privatePackets = 0;
  let paddingPackets = 0;
  let hasSofdecHeader = false;

  for (let i = 0; i + 4 <= limit; i += 1) {
    if (bytes[i] === 0x00 && bytes[i + 1] === 0x00 && bytes[i + 2] === 0x01) {
      const code = bytes[i + 3];
      if (code === 0xba) packHeaders += 1;
      else if (code >= 0xe0 && code <= 0xef) videoPackets += 1;
      else if (code >= 0xc0 && code <= 0xdf) audioPackets += 1;
      else if (code === 0xbd || code === 0xbf) privatePackets += 1;
      else if (code === 0xbe) paddingPackets += 1;
      i += 3;
    } else if (
      !hasSofdecHeader &&
      i < 4096 &&
      bytes[i] === 0x53 && // 'S'
      bytes[i + 1] === 0x6f && // 'o'
      bytes[i + 2] === 0x66 && // 'f'
      bytes[i + 3] === 0x64 && // 'd'
      bytes[i + 4] === 0x65 && // 'e'
      bytes[i + 5] === 0x63 // 'c'
    ) {
      hasSofdecHeader = true;
    }
  }

  return {
    format: hasSofdecHeader ? 'CRI Sofdec MPEG-PS (.sfd)' : 'Fluxo MPEG-PS / Sofdec (.sfd)',
    packHeaders,
    videoPackets,
    audioPackets,
    privatePackets,
    paddingPackets,
    scannedBytes: limit,
    hasSofdecHeader,
  };
}

function detectContainerLabel(bytes: Uint8Array): string | null {
  if (bytes.length < 4) return null;
  if (isMpegPsHeader(bytes)) return 'CRI Sofdec MPEG-PS (vídeo pré-renderizado)';
  if (bytes[0] === 0x41 && bytes[1] === 0x46 && bytes[2] === 0x53 && bytes[3] === 0x00) {
    return 'Pacote AFS aninhado';
  }
  if (bytes[0] === 0x54 && bytes[1] === 0x49 && bytes[2] === 0x4d && bytes[3] === 0x32) {
    return 'Textura PS2 TIM2';
  }
  if (bytes[0] === 0x56 && bytes[1] === 0x41 && bytes[2] === 0x47 && bytes[3] === 0x70) {
    return 'Áudio PS2 VAGp (SPU2 ADPCM)';
  }
  if (bytes[0] === 0x7f && bytes[1] === 0x45 && bytes[2] === 0x4c && bytes[3] === 0x46) {
    return 'Executável/Módulo ELF PS2';
  }
  if (bytes[0] === 0x80 && bytes[1] === 0x00) {
    return 'Possível áudio CRI ADX';
  }
  if (bytes[0] === 0x23) {
    const tag = readTag4(bytes, 0);
    if (/^#[A-Z0-9]{3}$/.test(tag)) {
      return describeBlockTag(tag);
    }
  }
  return null;
}

/**
 * Scans a real binary block for embedded #XXX signatures, container metadata,
 * and readable internal ASCII identifiers (such as bone/part/object names like XBRL_BODY).
 */
export function scanBlockSignatures(bytes: Uint8Array): BlockSignatureScan {
  const rootTag = bytes.length >= 4 && bytes[0] === 0x23 ? readTag4(bytes, 0) : '';
  const containerLabel = detectContainerLabel(bytes);
  const sfdInfo = isMpegPsHeader(bytes) ? scanMpegPsSfd(bytes) : null;

  const subBlocks: Array<{ tag: string; offset: number }> = [];
  const counts = new Map<string, number>();

  // Only scan #XXX Budokai chunks on non-MPEG video containers
  if (!sfdInfo) {
    for (let pos = 0; pos + 16 <= bytes.length; pos += 16) {
      if (bytes[pos] === 0x23) {
        const tag = readTag4(bytes, pos);
        if (/^#[A-Z0-9]{3}$/.test(tag)) {
          counts.set(tag, (counts.get(tag) ?? 0) + 1);
          if (subBlocks.length < 160) {
            subBlocks.push({ tag, offset: pos });
          }
        }
      }
    }
  }

  // Extract clean uppercase/underscore ASCII identifiers (e.g. XBRL_BODY, BRL_HEAD, STG_FLOOR)
  const nameSet = new Set<string>();
  if (!sfdInfo) {
    const scanLimit = Math.min(bytes.length, 2 * 1024 * 1024);
    let i = 0;
    while (i < scanLimit && nameSet.size < 80) {
      const c = bytes[i];
      if ((c >= 65 && c <= 90) || c === 95) {
        let j = i;
        while (
          j < scanLimit &&
          ((bytes[j] >= 65 && bytes[j] <= 90) ||
            (bytes[j] >= 48 && bytes[j] <= 57) ||
            bytes[j] === 95)
        ) {
          j += 1;
        }
        const len = j - i;
        const followedByNull = j < scanLimit && bytes[j] === 0;
        if (len >= 5 && len <= 28 && followedByNull) {
          let str = '';
          for (let k = i; k < j; k += 1) str += String.fromCharCode(bytes[k]);
          if (str.includes('_') && /[A-Z]{2,}/.test(str)) {
            nameSet.add(str);
          }
        }
        i = j + 1;
      } else {
        i += 1;
      }
    }
  }

  const tagSummary = Array.from(counts.entries())
    .map(([tag, count]) => ({ tag, count }))
    .sort((a, b) => b.count - a.count);

  return {
    rootTag:
      rootTag ||
      (bytes.length >= 4
        ? `0x${Array.from(bytes.subarray(0, 4))
            .map((b) => b.toString(16).toUpperCase().padStart(2, '0'))
            .join('')}`
        : 'VAZIO'),
    containerLabel,
    sfdInfo,
    subBlocks,
    tagSummary,
    internalNames: Array.from(nameSet),
  };
}

export function describeBlockTag(tag: string): string {
  const upper = tag.toUpperCase();
  const map: Record<string, string> = {
    '#AMB': 'Contêiner de personagem/fase/recursos',
    '#AMO': 'Modelo 3D, ossos e submalhas',
    '#AMG': 'Bloco de geometria (malha / partes)',
    '#AMT': 'Texturas e paletas PS2',
    '#AME': 'Efeitos visuais / partículas / aura',
    '#AMA': 'Animação / dados de movimento',
    '#AMN': 'Trilhas de movimento / nós',
    '#AMS': 'Sequência / câmera / cena',
  };
  return map[upper] ?? `Bloco binário interno (${upper})`;
}
