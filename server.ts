import crypto from 'node:crypto';
import fs from 'node:fs';
import path from 'node:path';
import { fileURLToPath } from 'node:url';
import express, { type Request, type Response } from 'express';
import type {
  CacheEntry,
  DiscOverviewResponse,
  ElfSectionInfo,
  GitignoreRule,
  IrxModuleDetail,
  IrxModuleSummary,
  ModuleCategory,
  SystemCnfEntry,
} from './src/types.ts';

const __filename = fileURLToPath(import.meta.url);
const __dirname = path.dirname(__filename);

const DISC_FOLDER = 'Dragon Ball Z - Budokai 3 (USA) (Greatest Hits)';
const DISC_DIR = path.resolve(__dirname, DISC_FOLDER);
const MODULES_DIR = path.resolve(DISC_DIR, 'MODULES');
const SYSTEM_CNF_PATH = path.resolve(DISC_DIR, 'SYSTEM.CNF');
const CACHE_LST_PATH = path.resolve(DISC_DIR, 'cache.lst');
const GITIGNORE_PATH = path.resolve(__dirname, '.gitignore');
const README_PATH = path.resolve(__dirname, 'README.md');

const MODULE_META: Record<string, { category: ModuleCategory; role: string }> = {
  'amSound.irx': {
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

const CACHE_DESCRIPTIONS: Record<string, string> = {
  'DATA_CMN.AFS': 'Pacote AFS com recursos comuns do jogo (modelos, cenários, interface).',
  'DATA_USA.AFS': 'Pacote AFS com dados específicos da edição americana (USA).',
  'LANG_USA.AFS': 'Textos, legendas e fontes em inglês (USA).',
  'LANG_JPN.AFS': 'Textos e recursos em japonês incluídos no disco.',
  'ADX_USA.AFS': 'Faixas de áudio e dublagem em inglês (formato CRI ADX).',
  'ADX_JPN.AFS': 'Faixas de áudio e dublagem original em japonês (formato CRI ADX).',
  'OPENING.SFD': 'Vídeo de abertura de Dragon Ball Z: Budokai 3 (Sofdec MPEG).',
  'DZ2OPEU.SFD': 'Vídeo de abertura alternativo europeu de Budokai 2.',
  'DZ2OPUS.SFD': 'Vídeo de abertura americano de Budokai 2.',
  'ENDING00.SFD': 'Vídeo de encerramento / créditos (Sofdec MPEG).',
};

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

function readSafeText(filePath: string): string {
  try {
    return fs.readFileSync(filePath, 'utf-8');
  } catch {
    return '';
  }
}

function readCString(buf: Buffer, offset: number, maxLen = 128): string {
  if (offset < 0 || offset >= buf.length) return '';
  let end = offset;
  const limit = Math.min(buf.length, offset + maxLen);
  while (end < limit && buf[end] !== 0) {
    end += 1;
  }
  return buf.subarray(offset, end).toString('ascii');
}

function extractAsciiStrings(buf: Buffer, minLen = 5, limit = 120): string[] {
  const seen = new Set<string>();
  const results: string[] = [];
  let current = '';

  for (let i = 0; i < buf.length; i += 1) {
    const code = buf[i];
    if (code >= 32 && code <= 126) {
      current += String.fromCharCode(code);
    } else {
      if (current.length >= minLen) {
        const trimmed = current.trim();
        if (trimmed.length >= minLen && !seen.has(trimmed)) {
          seen.add(trimmed);
          results.push(trimmed);
        }
      }
      current = '';
    }
  }
  if (current.length >= minLen) {
    const trimmed = current.trim();
    if (trimmed.length >= minLen && !seen.has(trimmed)) {
      results.push(trimmed);
    }
  }

  return results.slice(0, limit);
}

function parseElfInfo(buf: Buffer) {
  const isValidElf =
    buf.length >= 52 &&
    buf[0] === 0x7f &&
    buf[1] === 0x45 &&
    buf[2] === 0x4c &&
    buf[3] === 0x46;

  if (!isValidElf) {
    return {
      isValidElf: false,
      elfMagicHex: buf.subarray(0, 4).toString('hex').toUpperCase(),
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

  const elfClass = buf[4] === 1 ? 'ELF32' : buf[4] === 2 ? 'ELF64' : 'Outro';
  const isLittleEndian = buf[5] === 1;
  const eType = isLittleEndian ? buf.readUInt16LE(16) : buf.readUInt16BE(16);
  const eMachine = isLittleEndian ? buf.readUInt16LE(18) : buf.readUInt16BE(18);
  const eEntry = isLittleEndian ? buf.readUInt32LE(24) : buf.readUInt32BE(24);
  const eShoff = isLittleEndian ? buf.readUInt32LE(32) : buf.readUInt32BE(32);
  const eShentsize = isLittleEndian ? buf.readUInt16LE(46) : buf.readUInt16BE(46);
  const eShnum = isLittleEndian ? buf.readUInt16LE(48) : buf.readUInt16BE(48);
  const eShstrndx = isLittleEndian ? buf.readUInt16LE(50) : buf.readUInt16BE(50);

  const rawSections: Array<{
    index: number;
    shName: number;
    type: number;
    address: number;
    offset: number;
    size: number;
  }> = [];

  if (eShoff > 0 && eShentsize >= 40 && eShnum > 0 && eShoff + eShnum * eShentsize <= buf.length) {
    for (let i = 0; i < eShnum; i += 1) {
      const base = eShoff + i * eShentsize;
      rawSections.push({
        index: i,
        shName: isLittleEndian ? buf.readUInt32LE(base) : buf.readUInt32BE(base),
        type: isLittleEndian ? buf.readUInt32LE(base + 4) : buf.readUInt32BE(base + 4),
        address: isLittleEndian ? buf.readUInt32LE(base + 12) : buf.readUInt32BE(base + 12),
        offset: isLittleEndian ? buf.readUInt32LE(base + 16) : buf.readUInt32BE(base + 16),
        size: isLittleEndian ? buf.readUInt32LE(base + 20) : buf.readUInt32BE(base + 20),
      });
    }
  }

  const shstr = rawSections[eShstrndx];
  const sections: ElfSectionInfo[] = rawSections.map((s) => {
    const name =
      shstr && shstr.offset + s.shName < buf.length
        ? readCString(buf, shstr.offset + s.shName, 64)
        : `(sec ${s.index})`;
    return {
      index: s.index,
      name: name || (s.index === 0 ? 'NULL' : `(sec ${s.index})`),
      type: s.type,
      typeName: SECTION_TYPE_NAMES[s.type] || `0x${s.type.toString(16).toUpperCase()}`,
      offset: s.offset,
      size: s.size,
      address: s.address,
    };
  });

  // Extract IOP module name & version from .iopmod section (SHT_LOPROC 0x70000080)
  let iopName: string | null = null;
  let iopVersion: string | null = null;
  const iopmodSec = sections.find((s) => s.name === '.iopmod' || s.type === 0x70000080);
  if (iopmodSec && iopmodSec.offset + 28 <= buf.length) {
    const verRaw = isLittleEndian
      ? buf.readUInt16LE(iopmodSec.offset + 24)
      : buf.readUInt16BE(iopmodSec.offset + 24);
    const major = (verRaw >> 8) & 0xff;
    const minor = verRaw & 0xff;
    if (major > 0 || minor > 0) {
      iopVersion = `${major}.${minor.toString().padStart(2, '0')}`;
    }
    const nameStr = readCString(buf, iopmodSec.offset + 26, 64).trim();
    if (/^[\x20-\x7e]+$/.test(nameStr) && nameStr.length > 0) {
      iopName = nameStr;
    }
  }

  // Extract PsII SDK tag if present in strings
  const allStrings = extractAsciiStrings(buf, 4, 400);
  const sdkTag = allStrings.find((s) => s.startsWith('PsII')) ?? null;

  return {
    isValidElf: true,
    elfMagicHex: '7F 45 4C 46',
    isLittleEndian,
    elfClass,
    eTypeHex: `0x${eType.toString(16).toUpperCase().padStart(4, '0')}`,
    eTypeLabel: eType === 0xff80 ? 'Sony PS2 IOP Relocatable (IRX)' : `Tipo 0x${eType.toString(16)}`,
    eMachineLabel: eMachine === 8 ? 'MIPS (R3000A IOP)' : `Máquina ${eMachine}`,
    eEntryHex: `0x${eEntry.toString(16).toUpperCase().padStart(8, '0')}`,
    sections,
    iopName,
    iopVersion,
    sdkTag,
  };
}

function getAllowedModuleNames(): string[] {
  if (!fs.existsSync(MODULES_DIR)) return [];
  return fs
    .readdirSync(MODULES_DIR)
    .filter((file) => file.toLowerCase().endsWith('.irx'))
    .sort((a, b) => a.localeCompare(b));
}

function buildModuleSummaries(): IrxModuleSummary[] {
  const files = getAllowedModuleNames();
  const baseNames = files.map((f) => f.replace(/\.irx$/i, ''));
  const rawRecords = files.map((name) => {
    const fullPath = path.resolve(MODULES_DIR, name);
    const buf = fs.readFileSync(fullPath);
    const sha256 = crypto.createHash('sha256').update(buf).digest('hex');
    const elf = parseElfInfo(buf);
    const baseName = name.replace(/\.irx$/i, '');
    const meta = MODULE_META[name] ?? {
      category: 'audio' as ModuleCategory,
      role: 'Módulo IOP auxiliar do PlayStation 2.',
    };
    const asciiStrings = extractAsciiStrings(buf, 4, 500);
    const stringSet = new Set(asciiStrings.map((s) => s.toLowerCase()));

    const dependencies = baseNames.filter((candidate) => {
      if (candidate.toLowerCase() === baseName.toLowerCase()) return false;
      return stringSet.has(candidate.toLowerCase());
    });

    return {
      name,
      baseName,
      size: buf.length,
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
      usedBy: [] as string[],
    };
  });

  // Compute reverse dependencies
  for (const mod of rawRecords) {
    mod.usedBy = rawRecords
      .filter((other) => other.dependencies.includes(mod.baseName))
      .map((other) => other.baseName);
  }

  return rawRecords;
}

function parseSystemCnf(raw: string) {
  const lines = raw
    .split(/\r?\n/)
    .map((l) => l.trim())
    .filter(Boolean);

  const descriptions: Record<string, string> = {
    BOOT2: 'Executável principal ELF carregado pelo PS2 a partir do leitor CD/DVD.',
    VER: 'Versão interna de lançamento gravada no disco.',
    VMODE: 'Padrão de sinal de vídeo (NTSC 60Hz para EUA/Japão, PAL 50Hz para Europa).',
  };

  const entries: SystemCnfEntry[] = lines.map((line) => {
    const eqIdx = line.indexOf('=');
    if (eqIdx === -1) {
      return { key: line, value: '', description: 'Linha de configuração.' };
    }
    const key = line.slice(0, eqIdx).trim();
    const value = line.slice(eqIdx + 1).trim();
    return {
      key,
      value,
      description: descriptions[key] ?? 'Parâmetro de inicialização PS2.',
    };
  });

  const bootRaw = entries.find((e) => e.key === 'BOOT2')?.value ?? 'N/A';
  const bootMatch = bootRaw.match(/([^\\/:;]+);?\d*$/);
  const bootExecutable = bootMatch ? bootMatch[1] : bootRaw;

  return {
    raw,
    entries,
    bootExecutable,
    version: entries.find((e) => e.key === 'VER')?.value ?? 'N/A',
    videoMode: entries.find((e) => e.key === 'VMODE')?.value ?? 'N/A',
  };
}

function parseCacheList(raw: string): CacheEntry[] {
  return raw
    .split(/\r?\n/)
    .map((line) => line.trim())
    .filter(Boolean)
    .map((entryPath) => {
      const filename = path.posix.basename(entryPath);
      const ext = path.posix.extname(filename).toUpperCase().replace('.', '');
      const kind = ext === 'AFS' ? 'archive' : ext === 'SFD' ? 'video' : 'other';
      return {
        path: entryPath,
        filename,
        extension: ext,
        kind,
        description:
          CACHE_DESCRIPTIONS[filename] ??
          (kind === 'archive'
            ? 'Arquivo de dados compactado CRI AFS.'
            : kind === 'video'
              ? 'Stream de vídeo CRI Sofdec (.SFD).'
              : 'Recurso referenciado pelo disco.'),
        ignoredByGit: ext === 'AFS' || ext === 'SFD',
        presentInRepo: false,
      };
    });
}

function parseGitignore(raw: string): GitignoreRule[] {
  return raw.split(/\r?\n/).map((line) => {
    const trimmed = line.trim();
    if (!trimmed) return { raw: line };
    if (trimmed.startsWith('#')) return { raw: line, comment: true };
    return { raw: line, pattern: trimmed };
  });
}

function buildHexLines(buf: Buffer, offset: number, length: number) {
  const safeOffset = Math.max(0, Math.min(offset, Math.max(0, buf.length - 1)));
  const safeLength = Math.max(16, Math.min(length, 512, buf.length - safeOffset));
  const slice = buf.subarray(safeOffset, safeOffset + safeLength);
  const lines: Array<{ offset: string; bytes: string[]; ascii: string }> = [];

  for (let i = 0; i < slice.length; i += 16) {
    const chunk = slice.subarray(i, i + 16);
    const bytes: string[] = [];
    let ascii = '';
    for (let j = 0; j < chunk.length; j += 1) {
      bytes.push(chunk[j].toString(16).toUpperCase().padStart(2, '0'));
      ascii += chunk[j] >= 32 && chunk[j] <= 126 ? String.fromCharCode(chunk[j]) : '.';
    }
    lines.push({
      offset: (safeOffset + i).toString(16).toUpperCase().padStart(8, '0'),
      bytes,
      ascii,
    });
  }

  return { safeOffset, safeLength, lines };
}

function createServer() {
  const app = express();
  app.use(express.json());

  app.get('/api/disc', (_req: Request, res: Response) => {
    const systemCnfRaw = readSafeText(SYSTEM_CNF_PATH);
    const cacheRaw = readSafeText(CACHE_LST_PATH);
    const gitignoreRaw = readSafeText(GITIGNORE_PATH);
    const readmeRaw = readSafeText(README_PATH);

    const systemCnf = parseSystemCnf(systemCnfRaw);
    const cacheEntries = parseCacheList(cacheRaw);
    const modules = buildModuleSummaries();
    const totalModuleBytes = modules.reduce((acc, m) => acc + m.size, 0);

    const response: DiscOverviewResponse = {
      repoName: 'x14n-chat/jogodo-ps2',
      discTitle: 'Dragon Ball Z - Budokai 3 (USA) (Greatest Hits)',
      discFolder: DISC_FOLDER,
      regionLabel: systemCnf.videoMode === 'NTSC' ? 'USA / NTSC (60 Hz)' : systemCnf.videoMode,
      totalModuleBytes,
      systemCnf,
      cacheEntries,
      modules,
      gitignoreRaw,
      gitignoreRules: parseGitignore(gitignoreRaw),
      readmeRaw,
      missingAssets: [
        {
          name: systemCnf.bootExecutable,
          reason: 'Executável principal ELF do jogo (bloqueado no .gitignore por direitos autorais).',
        },
        {
          name: '*.iso / *.img / *.bin',
          reason: 'Imagem completa do disco PS2 excede o limite de 100 MB do GitHub.',
        },
        {
          name: '*.afs (6 arquivos em cache.lst)',
          reason: 'Arquivos de dados, idiomas e áudio CRI AFS excluídos do repositório.',
        },
        {
          name: '*.sfd (4 arquivos em cache.lst)',
          reason: 'Vídeos de abertura e encerramento Sofdec MPEG excluídos do repositório.',
        },
      ],
    };

    res.json(response);
  });

  app.get('/api/modules/:name', (req: Request, res: Response) => {
    const requestedName = String(req.params.name ?? '');
    const allowed = getAllowedModuleNames();
    const matched = allowed.find((f) => f === requestedName);

    if (!matched) {
      res.status(404).json({ error: 'Módulo IRX não encontrado.' });
      return;
    }

    const fullPath = path.resolve(MODULES_DIR, matched);
    const buf = fs.readFileSync(fullPath);
    const summaries = buildModuleSummaries();
    const summary = summaries.find((m) => m.name === matched);
    const elf = parseElfInfo(buf);

    const offsetParam = Number.parseInt(String(req.query.offset ?? '0'), 10);
    const lengthParam = Number.parseInt(String(req.query.length ?? '256'), 10);
    const hexOffset = Number.isFinite(offsetParam) ? offsetParam : 0;
    const hexLength = Number.isFinite(lengthParam) ? lengthParam : 256;
    const hex = buildHexLines(buf, hexOffset, hexLength);

    const detail: IrxModuleDetail = {
      ...(summary as IrxModuleSummary),
      relativePath: `${DISC_FOLDER}/MODULES/${matched}`,
      elfMagicHex: elf.elfMagicHex,
      isValidElf: elf.isValidElf,
      isLittleEndian: elf.isLittleEndian,
      elfClass: elf.elfClass,
      sections: elf.sections,
      strings: extractAsciiStrings(buf, 5, 80),
      hexOffset: hex.safeOffset,
      hexLength: hex.safeLength,
      hexLines: hex.lines,
    };

    res.json(detail);
  });

  app.get('/api/modules/:name/download', (req: Request, res: Response) => {
    const requestedName = String(req.params.name ?? '');
    const allowed = getAllowedModuleNames();
    const matched = allowed.find((f) => f === requestedName);

    if (!matched) {
      res.status(404).json({ error: 'Módulo IRX não encontrado.' });
      return;
    }

    const fullPath = path.resolve(MODULES_DIR, matched);
    res.download(fullPath, matched);
  });

  return app;
}

async function start() {
  const app = createServer();
  const isProd = process.env.NODE_ENV === 'production';

  if (isProd) {
    const distDir = path.resolve(__dirname, 'dist');
    app.use(express.static(distDir));
    app.get('*', (_req: Request, res: Response) => {
      res.sendFile(path.resolve(distDir, 'index.html'));
    });
  } else {
    const { createServer: createViteServer } = await import('vite');
    const vite = await createViteServer({
      server: { middlewareMode: true },
      appType: 'spa',
    });
    app.use(vite.middlewares);
  }

  const port = Number.parseInt(process.env.PORT ?? '3000', 10) || 3000;
  app.listen(port, '0.0.0.0', () => {
    console.log(`jogodo-ps2 server listening on http://0.0.0.0:${port}`);
  });
}

start().catch((err) => {
  console.error('Failed to start server:', err);
  process.exit(1);
});
