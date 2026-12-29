import { useEffect, useMemo, useRef, useState } from 'react';
import { Box, Cpu, Disc3, FolderArchive, HardDrive, Layers, MapPin, Sparkles, X } from 'lucide-react';
import { AfsExtractorTab } from './components/AfsExtractorTab.tsx';
import { CacheTab } from './components/CacheTab.tsx';
import {
  ConverterTab,
  type ConverterExternalPayload,
  type StudioModelBridge,
} from './components/ConverterTab.tsx';
import { IsoInspectorTab } from './components/IsoInspectorTab.tsx';
import { IsoScenesBar } from './components/IsoScenesBar.tsx';
import { ModulesTab } from './components/ModulesTab.tsx';
import { OverviewTab } from './components/OverviewTab.tsx';
import { StageExplorerTab } from './components/StageExplorerTab.tsx';
import { Studio3DTab } from './components/Studio3DTab.tsx';
import type {
  CacheEntry,
  DiscOverviewResponse,
  IrxModuleDetail,
  IrxModuleSummary,
} from './types.ts';
import type { AfsSource } from './utils/afs.ts';
import { buildClientIrxSummaryList } from './utils/elf.ts';
import type { IsoFileEntry, IsoReplacement, ParsedIso } from './utils/iso9660.ts';

type ActiveTab = 'iso' | 'stages' | 'afs' | 'converter' | 'studio' | 'overview' | 'modules' | 'cache';

const CACHE_DESCRIPTIONS: Record<string, string> = {
  'DATA_CMN.AFS': 'Pacote AFS com recursos comuns do jogo (modelos, cenários, interface).',
  'DATA_USA.AFS': 'Pacote AFS com dados específicos da edição americana (USA).',
  'LANG_USA.AFS': 'Textos, legendas e fontes em inglês (USA).',
  'LANG_JPN.AFS': 'Textos e recursos em japonês incluídos no disco.',
  'ADX_USA.AFS': 'Faixas de áudio e dublagem em inglês (formato CRI ADX).',
  'ADX_JPN.AFS': 'Faixas de áudio e dublagem original em japonês (formato CRI ADX).',
  'OPENING.SFD': 'Vídeo de abertura de Dragon Ball Z: Budokai 3 (Sofdec MPEG).',
  'DZ2OPEU.SFD': 'Vídeo de abertura alternativo europeu (na ISO: DBZ2OPEU.SFD).',
  'DZ2OPUS.SFD': 'Vídeo de abertura americano (na ISO: DBZ2OPUS.SFD).',
  'ENDING00.SFD': 'Vídeo de encerramento / créditos (Sofdec MPEG).',
};

function formatBytesShort(bytes: number): string {
  if (bytes >= 1024 * 1024 * 1024) return `${(bytes / (1024 * 1024 * 1024)).toFixed(2)} GB`;
  if (bytes >= 1024 * 1024) return `${(bytes / (1024 * 1024)).toFixed(1)} MB`;
  return `${(bytes / 1024).toFixed(0)} KB`;
}

export function App() {
  const [repoData, setRepoData] = useState<DiscOverviewResponse | null>(null);
  const [error, setError] = useState<string | null>(null);
  const [activeTab, setActiveTab] = useState<ActiveTab>('iso');
  const [selectedModuleName, setSelectedModuleName] = useState<string>('amSound.irx');

  // Unified single-ISO state shared across ALL tabs
  const [parsedIso, setParsedIso] = useState<ParsedIso | null>(null);
  const [isoReplacements, setIsoReplacements] = useState<Map<string, IsoReplacement>>(new Map());
  const [isoAfsBridge, setIsoAfsBridge] = useState<AfsSource | null>(null);
  const [isoIrxSummaries, setIsoIrxSummaries] = useState<IrxModuleSummary[] | null>(null);
  const [isoIrxDetails, setIsoIrxDetails] = useState<
    Map<string, { detail: IrxModuleDetail; bytes: Uint8Array }> | null
  >(null);

  // Bridges for 1-click PS2 asset conversion -> 3D Studio
  const bridgeReqRef = useRef(0);
  const [converterPayload, setConverterPayload] = useState<ConverterExternalPayload | null>(null);
  const [studioModelBridge, setStudioModelBridge] = useState<StudioModelBridge | null>(null);
  const [stagesJumpReq, setStagesJumpReq] = useState(0);
  const [stagesJumpStep, setStagesJumpStep] = useState<
    'start' | 'title' | 'audio' | 'stages' | 'scanner' | undefined
  >(undefined);

  useEffect(() => {
    fetch('/api/disc')
      .then((res) => {
        if (!res.ok) throw new Error('Não foi possível carregar os metadados do repositório.');
        return res.json() as Promise<DiscOverviewResponse>;
      })
      .then((payload) => {
        setRepoData(payload);
        if (payload.modules.length > 0) {
          setSelectedModuleName(payload.modules[0].name);
        }
      })
      .catch((err) => {
        setError(err instanceof Error ? err.message : 'Erro ao carregar dados.');
      });
  }, []);

  const createAfsSourceFromEntry = (iso: ParsedIso, entry: IsoFileEntry): AfsSource => {
    const baseSlice = iso.file.slice(entry.offset, entry.offset + entry.size);
    return {
      name: entry.name,
      size: entry.size,
      isoPath: entry.path,
      slice: (start?: number, end?: number) => baseSlice.slice(start, end),
    };
  };

  const handleIsoLoaded = (parsed: ParsedIso | null) => {
    setParsedIso(parsed);
    setIsoReplacements(new Map());
    setIsoIrxSummaries(null);
    setIsoIrxDetails(null);

    if (!parsed) {
      setIsoAfsBridge(null);
      return;
    }

    // 1. Auto-select an AFS so Extrator AFS is immediately populated
    const afsFiles = parsed.files.filter((f) => f.ext === 'afs');
    const preferredAfs =
      afsFiles.find((f) => f.name.toUpperCase() === 'LANG_USA.AFS') ??
      afsFiles.find((f) => f.name.toUpperCase() === 'DATA_CMN.AFS') ??
      afsFiles[0];
    if (preferredAfs) {
      setIsoAfsBridge(createAfsSourceFromEntry(parsed, preferredAfs));
    } else {
      setIsoAfsBridge(null);
    }

    // 2. Auto-parse all .IRX modules inside the ISO for Módulos IRX & Boot tabs
    const irxEntries = parsed.files.filter((f) => f.ext === 'irx' && f.size <= 2 * 1024 * 1024);
    if (irxEntries.length > 0) {
      void (async () => {
        try {
          const items: Array<{ name: string; path: string; bytes: Uint8Array }> = [];
          for (const entry of irxEntries) {
            const buf = new Uint8Array(
              await parsed.file.slice(entry.offset, entry.offset + entry.size).arrayBuffer(),
            );
            items.push({ name: entry.name, path: entry.path, bytes: buf });
          }
          const built = await buildClientIrxSummaryList(items);
          setIsoIrxSummaries(built.summaries);
          setIsoIrxDetails(built.detailsByName);
          if (built.summaries.length > 0) {
            setSelectedModuleName(built.summaries[0].name);
          }
        } catch {
          // Keep repo fallback if any IRX slice fails to read
        }
      })();
    }
  };

  // Derive live DiscOverviewResponse from the loaded ISO when available
  const effectiveData = useMemo<DiscOverviewResponse | null>(() => {
    if (!parsedIso) return repoData;
    const modules = isoIrxSummaries ?? repoData?.modules ?? [];
    const totalModuleBytes = modules.reduce((acc, m) => acc + m.size, 0);

    const cacheLines = parsedIso.cacheList.length > 0
      ? parsedIso.cacheList
      : (repoData?.cacheEntries.map((c) => c.path) ?? []);

    const cacheEntries: CacheEntry[] = cacheLines.map((entryPath) => {
      const filename = entryPath.split('/').pop() ?? entryPath;
      const ext = (filename.split('.').pop() ?? '').toUpperCase();
      const kind = ext === 'AFS' ? 'archive' : ext === 'SFD' ? 'video' : 'other';
      return {
        path: entryPath,
        filename,
        extension: ext,
        kind,
        description:
          CACHE_DESCRIPTIONS[filename.toUpperCase()] ??
          (kind === 'archive' ? 'Arquivo de dados CRI AFS.' : 'Stream de vídeo CRI Sofdec.'),
        ignoredByGit: ext === 'AFS' || ext === 'SFD',
        presentInRepo: true,
      };
    });

    const cnf = parsedIso.systemCnf;
    const systemCnfData = cnf
      ? {
          raw: cnf.raw,
          bootExecutable: cnf.bootExecutable,
          version: cnf.version,
          videoMode: cnf.videoMode,
          entries: [
            {
              key: 'BOOT2',
              value: cnf.boot2,
              description: 'Executável principal ELF carregado pelo PS2 a partir da ISO.',
            },
            {
              key: 'VER',
              value: cnf.version,
              description: 'Versão interna gravada no disco.',
            },
            {
              key: 'VMODE',
              value: cnf.videoMode,
              description: 'Padrão de vídeo (NTSC 60Hz ou PAL 50Hz).',
            },
          ],
        }
      : (repoData?.systemCnf ?? {
          raw: '',
          bootExecutable: 'N/A',
          version: 'N/A',
          videoMode: 'N/A',
          entries: [],
        });

    return {
      repoName: repoData?.repoName ?? 'x14n-chat/jogodo-ps2',
      discTitle: parsedIso.volume.volumeId || parsedIso.file.name,
      discFolder: parsedIso.file.name,
      regionLabel:
        systemCnfData.videoMode === 'NTSC'
          ? 'USA / NTSC (60 Hz)'
          : systemCnfData.videoMode === 'PAL'
            ? 'EUR / PAL (50 Hz)'
            : systemCnfData.videoMode,
      totalModuleBytes,
      systemCnf: systemCnfData,
      cacheEntries,
      modules,
      gitignoreRaw: repoData?.gitignoreRaw ?? '',
      gitignoreRules: repoData?.gitignoreRules ?? [],
      readmeRaw: repoData?.readmeRaw ?? '',
      missingAssets: repoData?.missingAssets ?? [],
    };
  }, [parsedIso, repoData, isoIrxSummaries]);

  const isoAfsOptions = useMemo(() => {
    if (!parsedIso) return [];
    return parsedIso.files
      .filter((f) => f.ext === 'afs')
      .map((f) => ({ path: f.path, name: f.name, size: f.size }));
  }, [parsedIso]);

  const isoFilePaths = useMemo(() => {
    if (!parsedIso) return null;
    return parsedIso.files.map((f) => f.path);
  }, [parsedIso]);

  const handleOpenModule = (name: string) => {
    setSelectedModuleName(name);
    setActiveTab('modules');
  };

  const handleIsoReplace = (path: string, replacement: IsoReplacement) => {
    setIsoReplacements((prev) => {
      const next = new Map(prev);
      next.set(path, replacement);
      return next;
    });
  };

  const handleIsoUndoReplace = (path: string) => {
    setIsoReplacements((prev) => {
      const next = new Map(prev);
      next.delete(path);
      return next;
    });
  };

  const handleOpenAfsFromIso = (entry: IsoFileEntry) => {
    if (!parsedIso) return;
    setIsoAfsBridge(createAfsSourceFromEntry(parsedIso, entry));
    setActiveTab('afs');
  };

  const handlePickIsoAfsByPath = (path: string) => {
    if (!parsedIso) return;
    const entry = parsedIso.files.find((f) => f.path === path);
    if (!entry) return;
    setIsoAfsBridge(createAfsSourceFromEntry(parsedIso, entry));
  };

  const handleApplyAfsToIso = (isoPath: string, afsName: string, blob: Blob) => {
    if (!parsedIso) return;
    const entry = parsedIso.files.find((f) => f.path === isoPath);
    if (!entry) return;
    handleIsoReplace(isoPath, {
      file: blob,
      name: afsName,
      size: blob.size,
      fitsInPlace: blob.size <= entry.allocatedBytes,
    });
    setActiveTab('iso');
  };

  const handleOpenInConverter = (name: string, bytes: Uint8Array) => {
    bridgeReqRef.current += 1;
    setConverterPayload({ name, bytes, requestId: bridgeReqRef.current });
    setActiveTab('converter');
  };

  const handleSendModelToStudio = (payload: Omit<StudioModelBridge, 'requestId'>) => {
    bridgeReqRef.current += 1;
    setStudioModelBridge({ ...payload, requestId: bridgeReqRef.current });
    setActiveTab('studio');
  };

  return (
    <div className="min-h-screen bg-[#0B0E14] text-[#E6ECF5]">
      <header className="sticky top-0 z-20 border-b border-[#1A2130] bg-[#0B0E14]/90 backdrop-blur">
        <div className="mx-auto max-w-7xl px-4 sm:px-6 lg:px-8">
          <div className="flex flex-wrap items-center justify-between gap-4 py-4">
            <div className="flex items-center gap-3">
              <div className="flex h-10 w-10 items-center justify-center rounded-xl border border-[#2563EB]/40 bg-gradient-to-br from-[#1D4ED8]/30 to-[#0F172A] text-[#60A5FA]">
                <Disc3 className="h-5 w-5" />
              </div>
              <div>
                <h1 className="text-base font-semibold tracking-tight text-[#E6ECF5]">
                  jogodo-ps2
                </h1>
                <p className="text-xs text-[#7F8EA8]">
                  Dragon Ball Z - Budokai 3 (USA) (Greatest Hits)
                </p>
              </div>
            </div>

            <nav className="flex flex-wrap items-center gap-1 rounded-lg border border-[#1E2636] bg-[#111620] p-1">
              {[
                { id: 'iso' as const, label: 'ISO PS2', icon: Disc3 },
                { id: 'stages' as const, label: 'Fases & Etapas', icon: MapPin },
                { id: 'afs' as const, label: 'Extrator AFS', icon: FolderArchive },
                { id: 'converter' as const, label: 'Conversor PS2', icon: Sparkles },
                { id: 'studio' as const, label: 'Estúdio 3D', icon: Box },
                { id: 'overview' as const, label: 'Boot & Disco', icon: Layers },
                { id: 'modules' as const, label: 'Módulos IRX', icon: Cpu },
                { id: 'cache' as const, label: 'Cache & Regras', icon: HardDrive },
              ].map((item) => {
                const Icon = item.icon;
                const active = activeTab === item.id;
                return (
                  <button
                    key={item.id}
                    type="button"
                    onClick={() => setActiveTab(item.id)}
                    className={`inline-flex items-center gap-2 rounded-md px-3 py-1.5 text-xs font-medium transition ${
                      active
                        ? 'bg-[#2563EB] text-white'
                        : 'text-[#8D9CB5] hover:bg-[#192232] hover:text-[#E6ECF5]'
                    }`}
                  >
                    <Icon className="h-3.5 w-3.5" />
                    {item.label}
                  </button>
                );
              })}
            </nav>
          </div>
        </div>

        {/* Persistent Active ISO status strip across ALL tabs */}
        {parsedIso && (
          <div className="border-t border-[#1A2130] bg-[#0E131D]">
            <div className="mx-auto flex max-w-7xl flex-wrap items-center justify-between gap-2 px-4 py-1.5 text-[11px] sm:px-6 lg:px-8">
              <div className="flex flex-wrap items-center gap-2 text-[#9AA8C0]">
                <span className="font-semibold text-[#60A5FA]">ISO ativa:</span>
                <span className="font-mono text-[#E6ECF5]">{parsedIso.file.name}</span>
                <span className="text-[#5C6A82]">•</span>
                <span className="font-mono">{formatBytesShort(parsedIso.file.size)}</span>
                {parsedIso.systemCnf && (
                  <>
                    <span className="text-[#5C6A82]">•</span>
                    <span className="font-mono text-emerald-300">
                      {parsedIso.systemCnf.bootExecutable}
                    </span>
                  </>
                )}
                {isoReplacements.size > 0 && (
                  <>
                    <span className="text-[#5C6A82]">•</span>
                    <span className="font-medium text-amber-300">
                      {isoReplacements.size} patch(es) pendente(s)
                    </span>
                  </>
                )}
                <span className="text-[#5C6A82]">•</span>
                <span>Todas as abas conectadas a esta ISO</span>
              </div>
              <button
                type="button"
                onClick={() => handleIsoLoaded(null)}
                className="inline-flex items-center gap-1 rounded px-2 py-0.5 text-[#7F8EA8] transition hover:bg-[#192232] hover:text-white"
              >
                <X className="h-3 w-3" />
                Descarregar ISO
              </button>
            </div>
          </div>
        )}
      </header>

      <main className="mx-auto max-w-7xl px-4 py-6 sm:px-6 lg:px-8">
        {activeTab === 'iso' ? (
          <IsoInspectorTab
            parsedIso={parsedIso}
            replacements={isoReplacements}
            onIsoLoaded={handleIsoLoaded}
            onReplaceFile={handleIsoReplace}
            onUndoReplace={handleIsoUndoReplace}
            onOpenAfsFromIso={handleOpenAfsFromIso}
          />
        ) : activeTab === 'stages' ? (
          <StageExplorerTab
            parsedIso={parsedIso}
            discData={effectiveData}
            onOpenAfsFromIso={handleOpenAfsFromIso}
            onOpenInConverter={handleOpenInConverter}
            onOpenDirectInStudio={(name, bytes, opts) =>
              handleSendModelToStudio({
                name,
                bytes,
                defaultAllAmg: opts?.defaultAllAmg,
                appendToScene: opts?.appendToScene,
              })
            }
            onOpenModule={handleOpenModule}
            onGoTab={setActiveTab}
            initialStep={stagesJumpStep}
            initialStepRequestId={stagesJumpReq}
          />
        ) : activeTab === 'afs' ? (
          <AfsExtractorTab
            externalSource={isoAfsBridge}
            onApplyToIso={handleApplyAfsToIso}
            isoAfsOptions={isoAfsOptions}
            onPickIsoAfs={handlePickIsoAfsByPath}
            onConvertEntry={handleOpenInConverter}
          />
        ) : activeTab === 'converter' ? (
          <ConverterTab
            parsedIso={parsedIso}
            externalPayload={converterPayload}
            onSendToStudio={handleSendModelToStudio}
          />
        ) : activeTab === 'studio' ? (
          <>
            {parsedIso && (
              <IsoScenesBar
                parsedIso={parsedIso}
                onOpenAfsFromIso={handleOpenAfsFromIso}
                onConvertFromIso={handleOpenInConverter}
              />
            )}
            <Studio3DTab
              externalModel={studioModelBridge}
              onOpenConverter={handleOpenInConverter}
              onBackToScanner={() => {
                setStagesJumpStep('scanner');
                setStagesJumpReq((n) => n + 1);
                setActiveTab('stages');
              }}
            />
          </>
        ) : error && !parsedIso ? (
          <div className="rounded-xl border border-rose-500/30 bg-rose-500/10 p-6 text-sm text-rose-200">
            {error}
          </div>
        ) : !effectiveData ? (
          <div className="rounded-xl border border-[#1E2636] bg-[#111620] p-8 text-sm text-[#7F8EA8]">
            Lendo SYSTEM.CNF, cache.lst e módulos IRX do disco...
          </div>
        ) : activeTab === 'overview' ? (
          <OverviewTab data={effectiveData} onSelectModule={handleOpenModule} />
        ) : activeTab === 'modules' ? (
          <ModulesTab
            modules={effectiveData.modules}
            selectedModuleName={selectedModuleName}
            onSelectModule={setSelectedModuleName}
            localDetails={isoIrxDetails}
          />
        ) : (
          <CacheTab data={effectiveData} isoFilePaths={isoFilePaths} />
        )}
      </main>
    </div>
  );
}

export default App;
