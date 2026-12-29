import { useEffect, useMemo, useState } from 'react';
import {
  ArrowRight,
  Box,
  Cpu,
  Download,
  Film,
  FolderArchive,
  Image as ImageIcon,
  Layers,
  MapPin,
  Music,
  Play,
  ScanSearch,
  Search,
  Sparkles,
  Volume2,
} from 'lucide-react';
import type { DiscOverviewResponse } from '../types.ts';
import { parseAfs, type AfsEntry, type AfsSource } from '../utils/afs.ts';
import { classifyBudokaiRole, probeBudokaiContainerTags, type BudokaiAssetRole } from '../utils/budokai.ts';
import type { IsoFileEntry, ParsedIso } from '../utils/iso9660.ts';
import {
  BUDOKAI3_STAGE_SLOTS,
  classifyAfsEntries,
  describeBlockTag,
  scanBlockSignatures,
  type AssetCategory,
  type BlockSignatureScan,
  type DocumentedStageSlot,
} from '../utils/stages.ts';

type FlowStep = 'start' | 'title' | 'audio' | 'stages' | 'scanner';
type StageDetailTab = 'files' | 'visual' | 'effects' | 'audio';

interface StageExplorerTabProps {
  parsedIso: ParsedIso | null;
  discData: DiscOverviewResponse | null;
  onOpenAfsFromIso: (entry: IsoFileEntry) => void;
  onOpenInConverter: (name: string, bytes: Uint8Array) => void;
  onOpenDirectInStudio: (
    name: string,
    bytes: Uint8Array,
    opts?: { defaultAllAmg?: boolean; appendToScene?: boolean },
  ) => void;
  onOpenModule: (name: string) => void;
  onGoTab: (tab: 'iso' | 'stages' | 'afs' | 'converter' | 'studio' | 'overview' | 'modules' | 'cache') => void;
  initialStep?: FlowStep;
  initialStepRequestId?: number;
}

function downloadBlob(blob: Blob, filename: string) {
  const url = URL.createObjectURL(blob);
  const a = document.createElement('a');
  a.href = url;
  a.download = filename;
  document.body.appendChild(a);
  a.click();
  a.remove();
  window.setTimeout(() => URL.revokeObjectURL(url), 30000);
}

function formatBytes(n: number): string {
  if (n >= 1024 * 1024 * 1024) return `${(n / (1024 * 1024 * 1024)).toFixed(2)} GB`;
  if (n >= 1024 * 1024) return `${(n / (1024 * 1024)).toFixed(2)} MB`;
  if (n >= 1024) return `${(n / 1024).toFixed(1)} KB`;
  return `${n} B`;
}

export function StageExplorerTab({
  parsedIso,
  discData,
  onOpenAfsFromIso,
  onOpenInConverter,
  onOpenDirectInStudio,
  onOpenModule,
  onGoTab,
  initialStep,
  initialStepRequestId,
}: StageExplorerTabProps) {
  const [step, setStep] = useState<FlowStep>(initialStep ?? 'stages');
  const [selectedStage, setSelectedStage] = useState<DocumentedStageSlot>(BUDOKAI3_STAGE_SLOTS[0]);
  const [detailTab, setDetailTab] = useState<StageDetailTab>('files');

  useEffect(() => {
    if (initialStep && initialStepRequestId) {
      setStep(initialStep);
    }
  }, [initialStep, initialStepRequestId]);

  // Cached AFS entry lists from the loaded ISO
  const [cmnAfsEntry, setCmnAfsEntry] = useState<IsoFileEntry | null>(null);
  const [cmnEntries, setCmnEntries] = useState<AfsEntry[]>([]);
  const [cmnLoading, setCmnLoading] = useState(false);

  // Live signature scan of the currently selected stage slot
  const [stageScan, setStageScan] = useState<BlockSignatureScan | null>(null);
  const [stageRawBytes, setStageRawBytes] = useState<Uint8Array | null>(null);
  const [stageScanError, setStageScanError] = useState<string | null>(null);
  const [stageScanning, setStageScanning] = useState(false);

  // Full archive scanner state (Step: scanner)
  const [scanArchivePath, setScanArchivePath] = useState<string>('');
  const [scanEntries, setScanEntries] = useState<AfsEntry[]>([]);
  const [scanLoading, setScanLoading] = useState(false);
  const [scanCategory, setScanCategory] = useState<AssetCategory>('visual');
  const [scanQuery, setScanQuery] = useState('');
  const [scanError, setScanError] = useState<string | null>(null);
  const [inspectedEntry, setInspectedEntry] = useState<AfsEntry | null>(null);
  const [inspectedScan, setInspectedScan] = useState<BlockSignatureScan | null>(null);
  const [inspectedBytes, setInspectedBytes] = useState<Uint8Array | null>(null);
  const [inspectedLoading, setInspectedLoading] = useState(false);
  const [ambProbeMap, setAmbProbeMap] = useState<
    Record<
      number,
      {
        has3d: boolean;
        hasTex: boolean;
        hasFx: boolean;
        role: BudokaiAssetRole | 'none';
        nodeCount: number;
        tags: string[];
      }
    >
  >({});
  const [ambProbing, setAmbProbing] = useState<{ done: number; total: number } | null>(null);
  const [visualRoleFilter, setVisualRoleFilter] = useState<
    'all' | 'verified3d' | 'character' | 'stage' | 'object'
  >('all');

  // Automatically locate and index DATA_CMN.AFS whenever an ISO is loaded
  useEffect(() => {
    if (!parsedIso) {
      setCmnAfsEntry(null);
      setCmnEntries([]);
      setStageScan(null);
      setStageRawBytes(null);
      setScanEntries([]);
      return;
    }

    const cmn = parsedIso.files.find((f) => f.name.toUpperCase() === 'DATA_CMN.AFS') ?? null;
    setCmnAfsEntry(cmn);
    if (!cmn) return;

    let cancelled = false;
    setCmnLoading(true);
    void (async () => {
      try {
        const baseSlice = parsedIso.file.slice(cmn.offset, cmn.offset + cmn.size);
        const source: AfsSource = {
          name: cmn.name,
          size: cmn.size,
          isoPath: cmn.path,
          slice: (s, e) => baseSlice.slice(s, e),
        };
        const entries = await parseAfs(source);
        if (!cancelled) setCmnEntries(entries);
      } catch {
        if (!cancelled) setCmnEntries([]);
      } finally {
        if (!cancelled) setCmnLoading(false);
      }
    })();

    return () => {
      cancelled = true;
    };
  }, [parsedIso]);

  // Scan the selected stage's real binary slot inside DATA_CMN.AFS
  useEffect(() => {
    setStageScan(null);
    setStageRawBytes(null);
    setStageScanError(null);
    if (!parsedIso || !cmnAfsEntry || cmnEntries.length === 0) return;

    const afsEntry = cmnEntries.find((e) => e.index === selectedStage.binIndex);
    if (!afsEntry || afsEntry.size === 0) {
      setStageScanError(
        `Índice #${selectedStage.binIndex} não encontrado ou vazio em DATA_CMN.AFS (${cmnEntries.length} entradas nesta ISO).`,
      );
      return;
    }

    let cancelled = false;
    setStageScanning(true);
    void (async () => {
      try {
        const cap = Math.min(afsEntry.size, 8 * 1024 * 1024);
        const buf = new Uint8Array(
          await parsedIso.file
            .slice(
              cmnAfsEntry.offset + afsEntry.offset,
              cmnAfsEntry.offset + afsEntry.offset + cap,
            )
            .arrayBuffer(),
        );
        if (!cancelled) {
          setStageRawBytes(buf);
          setStageScan(scanBlockSignatures(buf));
        }
      } catch (err) {
        if (!cancelled) {
          setStageScanError(err instanceof Error ? err.message : 'Erro ao ler o bloco da fase.');
        }
      } finally {
        if (!cancelled) setStageScanning(false);
      }
    })();

    return () => {
      cancelled = true;
    };
  }, [parsedIso, cmnAfsEntry, cmnEntries, selectedStage]);

  const selectedStageAfsEntry = useMemo(
    () => cmnEntries.find((e) => e.index === selectedStage.binIndex) ?? null,
    [cmnEntries, selectedStage],
  );

  const selectedStageIs3d = Boolean(
    selectedStageAfsEntry && ['amb', 'amo', 'amg'].includes(selectedStageAfsEntry.ext),
  );
  const selectedStageIsSfd = selectedStageAfsEntry?.ext === 'sfd';

  const openCmnScannerWithCategory = (category: AssetCategory) => {
    setStep('scanner');
    setScanCategory(category);
    setInspectedEntry(null);
    setInspectedScan(null);
    setInspectedBytes(null);
    if (cmnAfsEntry && cmnEntries.length > 0 && scanArchivePath !== cmnAfsEntry.path) {
      setScanArchivePath(cmnAfsEntry.path);
      setScanEntries(cmnEntries);
    } else if (cmnAfsEntry && cmnEntries.length > 0 && scanEntries.length === 0) {
      setScanArchivePath(cmnAfsEntry.path);
      setScanEntries(cmnEntries);
    }
  };

  const jumpToReal3dModels = () => openCmnScannerWithCategory('visual');
  const jumpToEffectsBlocks = () => openCmnScannerWithCategory('effects');

  const inspectScannerEntry = async (entry: AfsEntry) => {
    if (!parsedIso || !activeScanArchive) return;
    setInspectedEntry(entry);
    setInspectedScan(null);
    setInspectedBytes(null);
    setInspectedLoading(true);
    try {
      const cap = Math.min(entry.size, 8 * 1024 * 1024);
      const buf = new Uint8Array(
        await parsedIso.file
          .slice(
            activeScanArchive.offset + entry.offset,
            activeScanArchive.offset + entry.offset + cap,
          )
          .arrayBuffer(),
      );
      setInspectedBytes(buf);
      setInspectedScan(scanBlockSignatures(buf));
    } finally {
      setInspectedLoading(false);
    }
  };

  const isoSfdFiles = useMemo(
    () => parsedIso?.files.filter((f) => f.ext === 'sfd') ?? [],
    [parsedIso],
  );

  const isoAfsFiles = useMemo(
    () => parsedIso?.files.filter((f) => f.ext === 'afs') ?? [],
    [parsedIso],
  );

  const isoLangFiles = useMemo(
    () => isoAfsFiles.filter((f) => /LANG/i.test(f.name)),
    [isoAfsFiles],
  );

  const isoAudioAfsFiles = useMemo(
    () => isoAfsFiles.filter((f) => /ADX/i.test(f.name)),
    [isoAfsFiles],
  );

  const isoDataAfsFiles = useMemo(
    () => isoAfsFiles.filter((f) => /DATA|LANG/i.test(f.name)),
    [isoAfsFiles],
  );

  const isoBootFile = useMemo(
    () =>
      parsedIso?.files.find((f) =>
        parsedIso.systemCnf
          ? f.name.toUpperCase() === parsedIso.systemCnf.bootExecutable.toUpperCase()
          : /^SLUS|^SLES/i.test(f.name),
      ) ?? null,
    [parsedIso],
  );

  const audioModules = useMemo(
    () =>
      (discData?.modules ?? []).filter((m) =>
        /amsound|libsd|sdrdrv|cri_adx|modhsyn|modmidi|modsein|modsesq/i.test(m.name),
      ),
    [discData],
  );

  const runArchiveScan = async (archive: IsoFileEntry) => {
    if (!parsedIso) return;
    setScanArchivePath(archive.path);
    setScanLoading(true);
    setScanError(null);
    setAmbProbeMap({});
    setAmbProbing(null);
    setVisualRoleFilter('all');
    try {
      const baseSlice = parsedIso.file.slice(archive.offset, archive.offset + archive.size);
      const source: AfsSource = {
        name: archive.name,
        size: archive.size,
        isoPath: archive.path,
        slice: (s, e) => baseSlice.slice(s, e),
      };
      const parsed = await parseAfs(source);
      setScanEntries(parsed);
    } catch (err) {
      setScanError(err instanceof Error ? err.message : 'Erro ao escanear pacote.');
      setScanEntries([]);
    } finally {
      setScanLoading(false);
    }
  };

  const scanSummary = useMemo(() => classifyAfsEntries(scanEntries), [scanEntries]);

  const activeScanArchive = useMemo(
    () => isoDataAfsFiles.find((f) => f.path === scanArchivePath) ?? null,
    [isoDataAfsFiles, scanArchivePath],
  );

  // Auto-open DATA_CMN.AFS in scanner if user jumped here from Studio 3D with empty scanEntries
  useEffect(() => {
    if (step === 'scanner' && cmnAfsEntry && cmnEntries.length > 0 && scanEntries.length === 0) {
      setScanArchivePath(cmnAfsEntry.path);
      setScanEntries(cmnEntries);
    }
  }, [step, cmnAfsEntry, cmnEntries, scanEntries.length]);

  // Lightweight header probe for #AMB entries so the user sees which ones REALLY hold #AMO/#AMG 3D geometry
  useEffect(() => {
    if (
      step !== 'scanner' ||
      scanCategory !== 'visual' ||
      !parsedIso ||
      !activeScanArchive ||
      scanSummary.visual.length === 0
    ) {
      return;
    }

    let cancelled = false;
    const targets = scanSummary.visual;
    setAmbProbeMap({});
    setAmbProbing({ done: 0, total: targets.length });

    void (async () => {
      const localMap: Record<
        number,
        {
          has3d: boolean;
          hasTex: boolean;
          hasFx: boolean;
          role: BudokaiAssetRole | 'none';
          nodeCount: number;
          tags: string[];
        }
      > = {};

      const readAscii4 = (arr: Uint8Array, pos: number) => {
        if (pos + 4 > arr.length) return '';
        let s = '';
        for (let i = 0; i < 4; i += 1) {
          const c = arr[pos + i];
          s += c >= 32 && c <= 126 ? String.fromCharCode(c) : '';
        }
        return s;
      };

      const readAsciiN = (arr: Uint8Array, pos: number, len: number) => {
        let s = '';
        const end = Math.min(arr.length, pos + len);
        for (let i = pos; i < end; i += 1) {
          const c = arr[i];
          if (c === 0) break;
          s += c >= 32 && c <= 126 ? String.fromCharCode(c) : '';
        }
        return s.trim();
      };

      const readRoleFromAmg = async (
        absBase: number,
        entrySize: number,
        amgRelOffset: number,
      ): Promise<{ role: BudokaiAssetRole; nodeCount: number }> => {
        if (amgRelOffset + 0x20 > entrySize) return { role: 'object', nodeCount: 0 };
        const hdr = new Uint8Array(
          await parsedIso.file.slice(absBase + amgRelOffset, absBase + amgRelOffset + 0x20).arrayBuffer(),
        );
        if (readAscii4(hdr, 0) !== '#AMG') return { role: 'object', nodeCount: 0 };
        const hv = new DataView(hdr.buffer, hdr.byteOffset, hdr.byteLength);
        const nodeCount = hv.getUint32(0x10, true);
        const declaredSize = hv.getUint32(0x1c, true);
        const names: string[] = [];
        if (
          declaredSize > 0 &&
          nodeCount > 0 &&
          nodeCount <= 256 &&
          amgRelOffset + declaredSize + nodeCount * 32 <= entrySize
        ) {
          const nameBuf = new Uint8Array(
            await parsedIso.file
              .slice(
                absBase + amgRelOffset + declaredSize,
                absBase + amgRelOffset + declaredSize + Math.min(nodeCount, 48) * 32,
              )
              .arrayBuffer(),
          );
          for (let ni = 0; ni < Math.min(nodeCount, 48); ni += 1) {
            const label = readAsciiN(nameBuf, ni * 32, 32);
            if (label) names.push(label);
          }
        }
        return { role: classifyBudokaiRole(names, nodeCount, entrySize), nodeCount };
      };

      const readRoleFromAmo = async (
        absBase: number,
        entrySize: number,
        amoRelOffset: number,
      ): Promise<{ role: BudokaiAssetRole; nodeCount: number }> => {
        if (amoRelOffset + 0x20 > entrySize) return { role: 'object', nodeCount: 0 };
        const hdr = new Uint8Array(
          await parsedIso.file.slice(absBase + amoRelOffset, absBase + amoRelOffset + 0x20).arrayBuffer(),
        );
        if (readAscii4(hdr, 0) !== '#AMO') return { role: 'object', nodeCount: 0 };
        const hv = new DataView(hdr.buffer, hdr.byteOffset, hdr.byteLength);
        const amgCount = hv.getUint32(0x18, true);
        const amgTableOff = hv.getUint32(0x1c, true);
        if (amgCount === 0 || amgCount > 512 || amoRelOffset + amgTableOff + 4 > entrySize) {
          return { role: 'object', nodeCount: 0 };
        }
        const ptrBuf = new Uint8Array(
          await parsedIso.file
            .slice(absBase + amoRelOffset + amgTableOff, absBase + amoRelOffset + amgTableOff + 4)
            .arrayBuffer(),
        );
        const relPtr = new DataView(ptrBuf.buffer, ptrBuf.byteOffset, 4).getUint32(0, true);
        return readRoleFromAmg(absBase, entrySize, amoRelOffset + relPtr);
      };

      for (let idx = 0; idx < targets.length; idx += 1) {
        if (cancelled) return;
        const entry = targets[idx];
        const absBase = activeScanArchive.offset + entry.offset;
        if (entry.ext === 'amo' || entry.ext === 'amg') {
          try {
            const info =
              entry.ext === 'amo'
                ? await readRoleFromAmo(absBase, entry.size, 0)
                : await readRoleFromAmg(absBase, entry.size, 0);
            localMap[entry.index] = {
              has3d: true,
              hasTex: false,
              hasFx: false,
              role: info.role,
              nodeCount: info.nodeCount,
              tags: [`#${entry.ext.toUpperCase()}`],
            };
          } catch {
            localMap[entry.index] = {
              has3d: true,
              hasTex: false,
              hasFx: false,
              role: 'object',
              nodeCount: 0,
              tags: [`#${entry.ext.toUpperCase()}`],
            };
          }
        } else {
          try {
            const headBuf = new Uint8Array(
              await parsedIso.file.slice(absBase, absBase + Math.min(32, entry.size)).arrayBuffer(),
            );
            const tagSet = new Set<string>();
            let needsDeepProbe = false;
            let firstAmoOff: number | null = null;
            let firstAmgOff: number | null = null;

            if (headBuf.length >= 0x18 && readAscii4(headBuf, 0) === '#AMB') {
              tagSet.add('#AMB');
              const hv = new DataView(headBuf.buffer, headBuf.byteOffset, headBuf.byteLength);
              const count = hv.getUint32(0x10, true);
              const tableOff = hv.getUint32(0x14, true);

              if (count > 0 && count <= 256 && tableOff + count * 16 <= entry.size) {
                const tblBuf = new Uint8Array(
                  await parsedIso.file
                    .slice(absBase + tableOff, absBase + tableOff + count * 16)
                    .arrayBuffer(),
                );
                const tv = new DataView(tblBuf.buffer, tblBuf.byteOffset, tblBuf.byteLength);
                for (let ci = 0; ci < Math.min(count, 48); ci += 1) {
                  const relOff = tv.getUint32(ci * 16, true);
                  const sz = tv.getUint32(ci * 16 + 4, true);
                  if (relOff >= 16 && sz >= 16 && relOff + 4 <= entry.size) {
                    const magic = new Uint8Array(
                      await parsedIso.file
                        .slice(absBase + relOff, absBase + relOff + 4)
                        .arrayBuffer(),
                    );
                    const t = readAscii4(magic, 0);
                    if (t.startsWith('#')) {
                      tagSet.add(t);
                      if (t === '#AMO' && firstAmoOff === null) firstAmoOff = relOff;
                      if (t === '#AMG' && firstAmgOff === null) firstAmgOff = relOff;
                      if (t === '#AMB') needsDeepProbe = true;
                    }
                  }
                }
              } else {
                needsDeepProbe = true;
              }
            } else {
              needsDeepProbe = true;
            }

            if (needsDeepProbe && !tagSet.has('#AMO') && !tagSet.has('#AMG')) {
              const sample = new Uint8Array(
                await parsedIso.file
                  .slice(absBase, absBase + Math.min(entry.size, 256 * 1024))
                  .arrayBuffer(),
              );
              const probed = probeBudokaiContainerTags(sample);
              for (const t of probed.tags) tagSet.add(t);
            }

            const has3d = tagSet.has('#AMO') || tagSet.has('#AMG');
            let role: BudokaiAssetRole | 'none' = 'none';
            let nodeCount = 0;
            if (has3d) {
              if (firstAmoOff !== null) {
                const info = await readRoleFromAmo(absBase, entry.size, firstAmoOff);
                role = info.role;
                nodeCount = info.nodeCount;
              } else if (firstAmgOff !== null) {
                const info = await readRoleFromAmg(absBase, entry.size, firstAmgOff);
                role = info.role;
                nodeCount = info.nodeCount;
              } else {
                role = entry.size >= 180 * 1024 ? 'stage' : 'object';
              }
            }

            localMap[entry.index] = {
              has3d,
              hasTex: tagSet.has('#AMT'),
              hasFx:
                tagSet.has('#AME') ||
                tagSet.has('#AMA') ||
                tagSet.has('#AMN') ||
                tagSet.has('#AMS'),
              role,
              nodeCount,
              tags: Array.from(tagSet).sort(),
            };
          } catch {
            localMap[entry.index] = {
              has3d: false,
              hasTex: false,
              hasFx: false,
              role: 'none',
              nodeCount: 0,
              tags: [],
            };
          }
        }

        if ((idx + 1) % 16 === 0 || idx === targets.length - 1) {
          if (cancelled) return;
          setAmbProbeMap({ ...localMap });
          setAmbProbing({ done: idx + 1, total: targets.length });
          await new Promise<void>((r) => window.setTimeout(r, 0));
        }
      }
      if (!cancelled) setAmbProbing(null);
    })();

    return () => {
      cancelled = true;
    };
  }, [step, scanCategory, parsedIso, activeScanArchive, scanSummary.visual]);

  const roleCounts = useMemo(() => {
    let verified = 0;
    let character = 0;
    let stage = 0;
    let object = 0;
    for (const e of scanSummary.visual) {
      const info = ambProbeMap[e.index];
      if (!info?.has3d) continue;
      verified += 1;
      if (info.role === 'character') character += 1;
      else if (info.role === 'stage') stage += 1;
      else object += 1;
    }
    return { verified, character, stage, object };
  }, [scanSummary.visual, ambProbeMap]);

  const filteredScanItems = useMemo(() => {
    const bucket = scanSummary[scanCategory];
    const q = scanQuery.trim().toLowerCase();
    return bucket.filter((e) => {
      if (q && !e.name.toLowerCase().includes(q) && !String(e.index).includes(q)) return false;
      if (scanCategory === 'visual' && visualRoleFilter !== 'all') {
        const info = ambProbeMap[e.index];
        if (!info?.has3d) return false;
        if (visualRoleFilter === 'verified3d') return true;
        return info.role === visualRoleFilter;
      }
      return true;
    });
  }, [scanSummary, scanCategory, scanQuery, visualRoleFilter, ambProbeMap]);

  const stepOrder: FlowStep[] = ['start', 'title', 'audio', 'stages', 'scanner'];
  const handlePressStart = () => {
    const cur = stepOrder.indexOf(step);
    const next = stepOrder[(cur + 1) % stepOrder.length];
    setStep(next);
  };

  return (
    <div className="space-y-6">
      {/* START Flow Header */}
      <div className="rounded-xl border border-[#1E2636] bg-[#111620] p-5">
        <div className="flex flex-wrap items-center justify-between gap-4">
          <div className="flex items-start gap-3">
            <MapPin className="mt-0.5 h-5 w-5 shrink-0 text-[#60A5FA]" />
            <div>
              <h2 className="text-sm font-semibold text-[#E6ECF5]">
                Mapa de Etapas &amp; Fases do Jogo (START → Seleção de Fase → Tudo da Fase)
              </h2>
              <p className="mt-1 text-xs leading-relaxed text-[#8D9CB5]">
                Navegue pelo fluxo real do disco: boot (<code className="font-mono">SYSTEM.CNF</code>
                ), abertura/menus, áudio, as <strong className="text-[#CBD5E1]">13 fases</strong>{' '}
                documentadas em <code className="font-mono">DATA_CMN.AFS</code> (
                <code className="font-mono">#3970–#3982</code>) e o scanner real de blocos de{' '}
                <strong className="text-[#CBD5E1]">visual, efeitos e movimentação</strong>.
              </p>
            </div>
          </div>

          <button
            type="button"
            onClick={handlePressStart}
            className="inline-flex items-center gap-2 rounded-lg bg-[#2563EB] px-4 py-2 text-xs font-semibold tracking-wide text-white transition hover:bg-[#3B82F6]"
          >
            <Play className="h-3.5 w-3.5 fill-current" />
            START • Próxima Etapa
            <ArrowRight className="h-3.5 w-3.5" />
          </button>
        </div>

        {/* Step sub-menu */}
        <div className="mt-4 grid grid-cols-2 gap-2 sm:grid-cols-3 lg:grid-cols-5">
          {(
            [
              { id: 'start' as const, num: '00', label: 'Start / Boot', sub: 'CNF, ELF e IRX', icon: Cpu },
              { id: 'title' as const, num: '01', label: 'Abertura & Menus', sub: '.SFD e LANG_*.AFS', icon: Film },
              { id: 'audio' as const, num: '02', label: 'Áudio & Vozes', sub: 'ADX_*.AFS e SPU2', icon: Volume2 },
              { id: 'stages' as const, num: '03', label: 'Fases / Arenas', sub: '13 slots #3970–3982', icon: MapPin },
              { id: 'scanner' as const, num: '04', label: 'Scanner de Blocos', sub: 'Visual, efeitos e som', icon: ScanSearch },
            ]
          ).map((item) => {
            const Icon = item.icon;
            const active = step === item.id;
            return (
              <button
                key={item.id}
                type="button"
                onClick={() => setStep(item.id)}
                className={`flex items-start gap-2.5 rounded-lg border px-3 py-2.5 text-left transition ${
                  active
                    ? 'border-[#3B82F6] bg-[#172135] text-white'
                    : 'border-[#1E2636] bg-[#0B0E14] text-[#9AA8C0] hover:border-[#2C3A54] hover:text-[#E6ECF5]'
                }`}
              >
                <Icon className={`mt-0.5 h-4 w-4 shrink-0 ${active ? 'text-[#60A5FA]' : 'text-[#5C6A82]'}`} />
                <div className="min-w-0">
                  <div className="font-mono text-[10px] text-[#60A5FA]">ETAPA {item.num}</div>
                  <div className="truncate text-xs font-semibold">{item.label}</div>
                  <div className="truncate text-[10px] text-[#6B7A94]">{item.sub}</div>
                </div>
              </button>
            );
          })}
        </div>

        {!parsedIso && (
          <div className="mt-4 flex flex-wrap items-center justify-between gap-2 rounded-lg border border-amber-500/25 bg-amber-500/10 px-4 py-2.5 text-xs text-amber-200">
            <span>
              Abra o arquivo <code className="font-mono">.ISO</code> na aba{' '}
              <strong>ISO PS2</strong> para ler automaticamente todos os blocos reais, assinaturas
              internas, tamanhos e prévias de cada fase.
            </span>
            <button
              type="button"
              onClick={() => onGoTab('iso')}
              className="rounded-md bg-amber-500/20 px-3 py-1 text-[11px] font-semibold text-amber-100 hover:bg-amber-500/30"
            >
              Ir para ISO PS2
            </button>
          </div>
        )}
      </div>

      {/* STEP 00: START / BOOT */}
      {step === 'start' && (
        <div className="grid grid-cols-1 gap-4 lg:grid-cols-2">
          <div className="rounded-xl border border-[#1E2636] bg-[#111620] p-5">
            <h3 className="text-xs font-semibold uppercase tracking-wider text-[#9AA8C0]">
              Etapa 00 — Sequência de Inicialização (Botão Power / START)
            </h3>
            <div className="mt-4 space-y-2.5 text-xs">
              <div className="flex items-center justify-between rounded-lg border border-[#1E2636] bg-[#0B0E14] px-3.5 py-2.5">
                <div>
                  <div className="font-mono font-semibold text-[#E6ECF5]">/SYSTEM.CNF</div>
                  <div className="text-[11px] text-[#7F8EA8]">
                    Aponta para o executável principal ({discData?.systemCnf.bootExecutable ?? 'SLUS_209.98'})
                  </div>
                </div>
                <button
                  type="button"
                  onClick={() => onGoTab('overview')}
                  className="rounded border border-[#263248] bg-[#161D2B] px-2.5 py-1 text-[11px] text-[#93C5FD] hover:border-[#3B82F6]"
                >
                  Abrir Boot
                </button>
              </div>

              <div className="flex items-center justify-between rounded-lg border border-[#1E2636] bg-[#0B0E14] px-3.5 py-2.5">
                <div>
                  <div className="font-mono font-semibold text-[#E6ECF5]">
                    {isoBootFile?.path ?? '/SLUS_209.98'}
                  </div>
                  <div className="text-[11px] text-[#7F8EA8]">
                    {isoBootFile
                      ? `ELF principal • LBA ${isoBootFile.lba} • ${formatBytes(isoBootFile.size)}`
                      : 'Código principal compilado do jogo (presente na ISO).'}
                  </div>
                </div>
                <button
                  type="button"
                  onClick={() => onGoTab('iso')}
                  className="rounded border border-[#263248] bg-[#161D2B] px-2.5 py-1 text-[11px] text-[#93C5FD] hover:border-[#3B82F6]"
                >
                  Ver na ISO
                </button>
              </div>

              <div className="flex items-center justify-between rounded-lg border border-[#1E2636] bg-[#0B0E14] px-3.5 py-2.5">
                <div>
                  <div className="font-mono font-semibold text-[#E6ECF5]">/CACHE.LST</div>
                  <div className="text-[11px] text-[#7F8EA8]">
                    Lista os pacotes grandes (.AFS/.SFD) pré-mapeados pelo disco.
                  </div>
                </div>
                <button
                  type="button"
                  onClick={() => onGoTab('cache')}
                  className="rounded border border-[#263248] bg-[#161D2B] px-2.5 py-1 text-[11px] text-[#93C5FD] hover:border-[#3B82F6]"
                >
                  Ver Regras
                </button>
              </div>
            </div>
          </div>

          <div className="rounded-xl border border-[#1E2636] bg-[#111620] p-5">
            <h3 className="text-xs font-semibold uppercase tracking-wider text-[#9AA8C0]">
              Drivers Carregados no Boot ({discData?.modules.length ?? 0} módulos .IRX)
            </h3>
            <div className="mt-3 max-h-64 space-y-1.5 overflow-y-auto">
              {(discData?.modules ?? []).map((mod) => (
                <button
                  key={mod.name}
                  type="button"
                  onClick={() => onOpenModule(mod.name)}
                  className="flex w-full items-center justify-between rounded-lg border border-[#1E2636] bg-[#0B0E14] px-3 py-2 text-left text-xs transition hover:border-[#3B82F6]"
                >
                  <div>
                    <div className="font-mono font-medium text-[#E6ECF5]">{mod.name}</div>
                    <div className="text-[10px] text-[#7F8EA8]">{mod.role}</div>
                  </div>
                  <span className="font-mono text-[10px] text-[#60A5FA]">
                    {formatBytes(mod.size)}
                  </span>
                </button>
              ))}
            </div>
          </div>
        </div>
      )}

      {/* STEP 01: TITLE / OPENING / MENUS */}
      {step === 'title' && (
        <div className="grid grid-cols-1 gap-4 lg:grid-cols-2">
          <div className="rounded-xl border border-[#1E2636] bg-[#111620] p-5">
            <h3 className="text-xs font-semibold uppercase tracking-wider text-[#9AA8C0]">
              Vídeos de Abertura, Tela Título &amp; Encerramento (.SFD)
            </h3>
            {isoSfdFiles.length === 0 ? (
              <p className="mt-3 text-xs text-[#6B7A94]">
                Carregue a ISO para listar os vídeos Sofdec MPEG (OPENING.SFD, DBZ2OPUS.SFD,
                DBZ2OPEU.SFD, ENDING00.SFD).
              </p>
            ) : (
              <div className="mt-3 space-y-2">
                {isoSfdFiles.map((sfd) => (
                  <div
                    key={sfd.path}
                    className="flex items-center justify-between rounded-lg border border-[#1E2636] bg-[#0B0E14] px-3.5 py-2.5 text-xs"
                  >
                    <div>
                      <div className="font-mono font-semibold text-[#E6ECF5]">{sfd.name}</div>
                      <div className="text-[11px] text-[#7F8EA8]">
                        LBA {sfd.lba} • {formatBytes(sfd.size)} • CRI Sofdec MPEG
                      </div>
                    </div>
                    <button
                      type="button"
                      onClick={() => onGoTab('iso')}
                      className="rounded border border-[#263248] bg-[#161D2B] px-2.5 py-1 text-[11px] text-[#93C5FD] hover:border-[#3B82F6]"
                    >
                      Inspecionar
                    </button>
                  </div>
                ))}
              </div>
            )}
          </div>

          <div className="rounded-xl border border-[#1E2636] bg-[#111620] p-5">
            <h3 className="text-xs font-semibold uppercase tracking-wider text-[#9AA8C0]">
              Menus, Fontes, Textos &amp; Telas de Interface (LANG_*.AFS)
            </h3>
            {isoLangFiles.length === 0 ? (
              <p className="mt-3 text-xs text-[#6B7A94]">
                Carregue a ISO para abrir LANG_USA.AFS e LANG_JPN.AFS direto no Extrator AFS.
              </p>
            ) : (
              <div className="mt-3 space-y-2">
                {isoLangFiles.map((lang) => (
                  <div
                    key={lang.path}
                    className="flex items-center justify-between rounded-lg border border-[#1E2636] bg-[#0B0E14] px-3.5 py-2.5 text-xs"
                  >
                    <div>
                      <div className="font-mono font-semibold text-[#E6ECF5]">{lang.name}</div>
                      <div className="text-[11px] text-[#7F8EA8]">
                        LBA {lang.lba} • {formatBytes(lang.size)}
                      </div>
                    </div>
                    <button
                      type="button"
                      onClick={() => onOpenAfsFromIso(lang)}
                      className="inline-flex items-center gap-1 rounded bg-[#2563EB] px-2.5 py-1 text-[11px] font-medium text-white hover:bg-[#3B82F6]"
                    >
                      <FolderArchive className="h-3 w-3" />
                      Explorar AFS
                    </button>
                  </div>
                ))}
              </div>
            )}
          </div>
        </div>
      )}

      {/* STEP 02: AUDIO */}
      {step === 'audio' && (
        <div className="grid grid-cols-1 gap-4 lg:grid-cols-2">
          <div className="rounded-xl border border-[#1E2636] bg-[#111620] p-5">
            <h3 className="text-xs font-semibold uppercase tracking-wider text-[#9AA8C0]">
              Pacotes de Voz, Música &amp; Efeitos (ADX_*.AFS)
            </h3>
            {isoAudioAfsFiles.length === 0 ? (
              <p className="mt-3 text-xs text-[#6B7A94]">
                Carregue a ISO para ouvir e converter faixas .ADX em .WAV direto no Extrator AFS.
              </p>
            ) : (
              <div className="mt-3 space-y-2">
                {isoAudioAfsFiles.map((adx) => (
                  <div
                    key={adx.path}
                    className="flex items-center justify-between rounded-lg border border-[#1E2636] bg-[#0B0E14] px-3.5 py-2.5 text-xs"
                  >
                    <div>
                      <div className="font-mono font-semibold text-[#E6ECF5]">{adx.name}</div>
                      <div className="text-[11px] text-[#7F8EA8]">
                        LBA {adx.lba} • {formatBytes(adx.size)} • Áudio CRI ADX
                      </div>
                    </div>
                    <button
                      type="button"
                      onClick={() => onOpenAfsFromIso(adx)}
                      className="inline-flex items-center gap-1 rounded bg-[#2563EB] px-2.5 py-1 text-[11px] font-medium text-white hover:bg-[#3B82F6]"
                    >
                      <Music className="h-3 w-3" />
                      Ouvir / Extrair
                    </button>
                  </div>
                ))}
              </div>
            )}
          </div>

          <div className="rounded-xl border border-[#1E2636] bg-[#111620] p-5">
            <h3 className="text-xs font-semibold uppercase tracking-wider text-[#9AA8C0]">
              Módulos de Áudio &amp; Sintetizador PS2 (.IRX)
            </h3>
            <div className="mt-3 space-y-1.5">
              {audioModules.map((mod) => (
                <button
                  key={mod.name}
                  type="button"
                  onClick={() => onOpenModule(mod.name)}
                  className="flex w-full items-center justify-between rounded-lg border border-[#1E2636] bg-[#0B0E14] px-3 py-2 text-left text-xs transition hover:border-[#3B82F6]"
                >
                  <div>
                    <div className="font-mono font-medium text-[#E6ECF5]">{mod.name}</div>
                    <div className="text-[10px] text-[#7F8EA8]">{mod.role}</div>
                  </div>
                  <span className="font-mono text-[10px] text-[#60A5FA]">
                    {formatBytes(mod.size)}
                  </span>
                </button>
              ))}
            </div>
          </div>
        </div>
      )}

      {/* STEP 03: STAGES / ARENAS */}
      {step === 'stages' && (
        <div className="grid grid-cols-1 gap-6 xl:grid-cols-[360px_1fr]">
          {/* Stage list */}
          <div className="rounded-xl border border-[#1E2636] bg-[#111620] p-4">
            <div className="flex items-center justify-between gap-2 pb-3">
              <h3 className="text-xs font-semibold uppercase tracking-wider text-[#9AA8C0]">
                Selecione uma Fase (13 Arenas)
              </h3>
              {cmnLoading && <span className="text-[10px] text-[#60A5FA]">lendo AFS…</span>}
            </div>
            <div className="max-h-[60vh] space-y-1.5 overflow-y-auto pr-1">
              {BUDOKAI3_STAGE_SLOTS.map((slot) => {
                const active = selectedStage.id === slot.id;
                const realEntry = cmnEntries.find((e) => e.index === slot.binIndex);
                return (
                  <button
                    key={slot.id}
                    type="button"
                    onClick={() => setSelectedStage(slot)}
                    className={`flex w-full items-center justify-between gap-2 rounded-lg border px-3 py-2.5 text-left transition ${
                      active
                        ? 'border-[#3B82F6] bg-[#172135] text-white'
                        : 'border-[#1E2636] bg-[#0B0E14] text-[#CBD5E1] hover:border-[#2C3A54]'
                    }`}
                  >
                    <div className="min-w-0">
                      <div className="truncate text-xs font-semibold">{slot.label}</div>
                      <div className="mt-0.5 font-mono text-[10px] text-[#6B7A94]">
                        {slot.afsName} #{slot.binIndex} • {slot.englishName}
                      </div>
                    </div>
                    {realEntry ? (
                      <span className="shrink-0 font-mono text-[10px] text-emerald-300">
                        .{realEntry.ext}
                      </span>
                    ) : (
                      <span className="shrink-0 font-mono text-[10px] text-[#5C6A82]">
                        #{slot.binIndex}
                      </span>
                    )}
                  </button>
                );
              })}
            </div>
            <p className="mt-3 text-[10px] leading-relaxed text-[#6B7A94]">
              Os índices <code className="font-mono">#3970–#3982</code> correspondem às entradas
              documentadas de prévia em <code className="font-mono">DATA_CMN.AFS</code>. Na versão{' '}
              <strong>USA Greatest Hits</strong> elas são vídeos <code className="font-mono">.sfd</code>{' '}
              — use a etapa <strong>04. Scanner de Blocos</strong> para explorar os modelos 3D,
              efeitos e códigos internos reais.
            </p>
          </div>

          {/* Selected Stage Complete Panel */}
          <div className="rounded-xl border border-[#1E2636] bg-[#111620]">
            <div className="flex flex-wrap items-center justify-between gap-3 border-b border-[#1E2636] px-5 py-4">
              <div>
                <div className="font-mono text-[11px] text-[#60A5FA]">
                  {selectedStage.afsName} • ÍNDICE #{selectedStage.binIndex}
                </div>
                <h3 className="mt-0.5 text-base font-semibold text-[#E6ECF5]">
                  {selectedStage.label}
                </h3>
                <p className="text-xs text-[#7F8EA8]">{selectedStage.englishName}</p>
              </div>

              <div className="flex flex-wrap items-center gap-2">
                {stageRawBytes && selectedStageIs3d && (
                  <button
                    type="button"
                    onClick={() =>
                      onOpenDirectInStudio(
                        `DATA_CMN_${selectedStage.binIndex}.${selectedStageAfsEntry?.ext ?? 'amb'}`,
                        stageRawBytes,
                      )
                    }
                    className="inline-flex items-center gap-1.5 rounded-lg bg-emerald-600 px-3 py-1.5 text-xs font-medium text-white hover:bg-emerald-500"
                  >
                    <Box className="h-3.5 w-3.5" />
                    Abrir no Estúdio 3D
                  </button>
                )}
                {stageRawBytes && !selectedStageIsSfd && (
                  <button
                    type="button"
                    onClick={() =>
                      onOpenInConverter(
                        `DATA_CMN_${selectedStage.binIndex}.${selectedStageAfsEntry?.ext ?? 'bin'}`,
                        stageRawBytes,
                      )
                    }
                    className="inline-flex items-center gap-1.5 rounded-lg border border-emerald-500/40 bg-emerald-500/15 px-3 py-1.5 text-xs font-medium text-emerald-200 hover:bg-emerald-500/25"
                  >
                    <Sparkles className="h-3.5 w-3.5" />
                    Converter 3D / PNG
                  </button>
                )}
                {stageRawBytes && (
                  <button
                    type="button"
                    onClick={() =>
                      downloadBlob(
                        new Blob([stageRawBytes.slice()], { type: 'application/octet-stream' }),
                        `${String(selectedStage.binIndex).padStart(4, '0')}.${selectedStageAfsEntry?.ext ?? 'bin'}`,
                      )
                    }
                    className="inline-flex items-center gap-1.5 rounded-lg border border-[#263248] bg-[#161D2B] px-3 py-1.5 text-xs font-medium text-[#E6ECF5] hover:border-[#3B82F6]"
                  >
                    <Download className="h-3.5 w-3.5" />
                    Baixar .{selectedStageAfsEntry?.ext ?? 'bin'}
                  </button>
                )}
                {cmnAfsEntry && (
                  <button
                    type="button"
                    onClick={() => onOpenAfsFromIso(cmnAfsEntry)}
                    className="inline-flex items-center gap-1.5 rounded-lg border border-[#2563EB]/50 bg-[#1D4ED8]/20 px-3 py-1.5 text-xs font-medium text-[#93C5FD] hover:bg-[#1D4ED8]/35"
                  >
                    <FolderArchive className="h-3.5 w-3.5" />
                    Abrir DATA_CMN.AFS
                  </button>
                )}
              </div>
            </div>

            {/* Stage sub-tabs */}
            <div className="flex flex-wrap gap-1 border-b border-[#1E2636] px-5 py-2.5">
              {(
                [
                  { id: 'files' as const, label: 'Arquivos', icon: Layers },
                  { id: 'visual' as const, label: 'Visual & 3D', icon: Box },
                  { id: 'effects' as const, label: 'Efeitos & Movimentação', icon: Sparkles },
                  { id: 'audio' as const, label: 'Áudio & Drivers', icon: Volume2 },
                ]
              ).map((tab) => {
                const Icon = tab.icon;
                const active = detailTab === tab.id;
                return (
                  <button
                    key={tab.id}
                    type="button"
                    onClick={() => setDetailTab(tab.id)}
                    className={`inline-flex items-center gap-1.5 rounded-md px-3 py-1.5 text-xs font-medium transition ${
                      active
                        ? 'bg-[#2563EB] text-white'
                        : 'text-[#8D9CB5] hover:bg-[#192232] hover:text-white'
                    }`}
                  >
                    <Icon className="h-3.5 w-3.5" />
                    {tab.label}
                  </button>
                );
              })}
            </div>

            <div className="p-5">
              {stageScanning ? (
                <div className="text-xs text-[#7F8EA8]">
                  Lendo e escaneando assinaturas reais da entrada #{selectedStage.binIndex}…
                </div>
              ) : detailTab === 'files' ? (
                <div className="space-y-4">
                  {stageScanError ? (
                    <div className="rounded-lg border border-amber-500/25 bg-amber-500/10 p-3 text-xs text-amber-200">
                      {stageScanError}
                    </div>
                  ) : !parsedIso ? (
                    <div className="rounded-lg border border-[#1E2636] bg-[#0B0E14] p-4 text-xs text-[#8D9CB5]">
                      Abra a ISO na aba <strong>ISO PS2</strong> para ler o tamanho real, offset e
                      assinatura binária de{' '}
                      <code className="font-mono text-[#CBD5E1]">
                        {selectedStage.afsName} #{selectedStage.binIndex}
                      </code>
                      .
                    </div>
                  ) : (
                    <div className="grid grid-cols-2 gap-3 sm:grid-cols-4 text-xs">
                      <div className="rounded-lg border border-[#1E2636] bg-[#0B0E14] p-3">
                        <div className="text-[10px] uppercase text-[#6B7A94]">Entrada</div>
                        <div className="mt-1 font-mono font-semibold text-[#E6ECF5]">
                          {selectedStageAfsEntry?.name ?? `#${selectedStage.binIndex}`}
                        </div>
                      </div>
                      <div className="rounded-lg border border-[#1E2636] bg-[#0B0E14] p-3">
                        <div className="text-[10px] uppercase text-[#6B7A94]">Assinatura</div>
                        <div className="mt-1 font-mono font-semibold text-[#60A5FA]">
                          {stageScan?.rootTag ?? '—'}
                        </div>
                        {stageScan?.containerLabel && (
                          <div className="mt-0.5 text-[10px] leading-tight text-[#7F8EA8]">
                            {stageScan.containerLabel}
                          </div>
                        )}
                      </div>
                      <div className="rounded-lg border border-[#1E2636] bg-[#0B0E14] p-3">
                        <div className="text-[10px] uppercase text-[#6B7A94]">Tamanho</div>
                        <div className="mt-1 font-mono text-[#E6ECF5]">
                          {selectedStageAfsEntry ? formatBytes(selectedStageAfsEntry.size) : '—'}
                        </div>
                      </div>
                      <div className="rounded-lg border border-[#1E2636] bg-[#0B0E14] p-3">
                        <div className="text-[10px] uppercase text-[#6B7A94]">Offset no AFS</div>
                        <div className="mt-1 font-mono text-[#CBD5E1]">
                          {selectedStageAfsEntry
                            ? `0x${selectedStageAfsEntry.offset.toString(16).toUpperCase()}`
                            : '—'}
                        </div>
                      </div>
                    </div>
                  )}

                  <div className="rounded-lg border border-[#1E2636] bg-[#0B0E14] p-4 text-xs text-[#9AA8C0]">
                    <div className="font-semibold text-[#E6ECF5]">Arquivos associados à fase</div>
                    <p className="mt-1 leading-relaxed">{selectedStage.note}</p>
                    <p className="mt-1 text-[11px] text-[#6B7A94]">
                      Pacotes principais usados em conjunto:{' '}
                      <code className="font-mono text-[#CBD5E1]">DATA_CMN.AFS</code> (geometria,
                      texturas, efeitos), <code className="font-mono text-[#CBD5E1]">DATA_USA.AFS</code>{' '}
                      (recursos da edição USA) e{' '}
                      <code className="font-mono text-[#CBD5E1]">ADX_USA.AFS</code> (áudio).
                    </p>
                  </div>
                </div>
              ) : detailTab === 'visual' ? (
                <div className="space-y-4 text-xs">
                  {selectedStageIsSfd ? (
                    <div className="rounded-lg border border-amber-500/30 bg-amber-500/10 p-4 text-amber-100">
                      <div className="font-semibold">
                        Esta entrada (#{selectedStage.binIndex}) é um vídeo de prévia (.SFD), não a
                        malha 3D da arena.
                      </div>
                      <p className="mt-1.5 text-[11px] leading-relaxed text-amber-200/90">
                        Na versão <span className="font-mono">USA Greatest Hits</span>, os índices{' '}
                        <span className="font-mono">#3970–#3982</span> em{' '}
                        <span className="font-mono">DATA_CMN.AFS</span> guardam os vídeos curtos
                        exibidos no menu de escolha de fase (CRI Sofdec MPEG). Por isso o{' '}
                        <strong>Estúdio 3D</strong> ficava em branco — não existe geometria 3D
                        dentro de um arquivo <span className="font-mono">.sfd</span>.
                      </p>
                      <button
                        type="button"
                        onClick={jumpToReal3dModels}
                        className="mt-3 inline-flex items-center gap-1.5 rounded-lg bg-[#2563EB] px-3.5 py-2 text-xs font-medium text-white hover:bg-[#3B82F6]"
                      >
                        <ScanSearch className="h-3.5 w-3.5" />
                        Ver modelos 3D reais (.amb/.amo) em DATA_CMN.AFS
                      </button>
                    </div>
                  ) : (
                    <>
                      <p className="text-[#9AA8C0]">
                        Se esta entrada contiver blocos{' '}
                        <code className="font-mono text-[#CBD5E1]">#AMB</code>,{' '}
                        <code className="font-mono text-[#CBD5E1]">#AMO</code>,{' '}
                        <code className="font-mono text-[#CBD5E1]">#AMG</code> ou{' '}
                        <code className="font-mono text-[#CBD5E1]">#AMT</code>, o conversor extrai
                        malhas 3D e texturas PNG diretamente para edição no{' '}
                        <strong>Estúdio 3D</strong>.
                      </p>
                      {stageScan && stageScan.tagSummary.length > 0 && (
                        <div className="flex flex-wrap gap-2">
                          {stageScan.tagSummary.map((t) => (
                            <span
                              key={t.tag}
                              className="rounded-md border border-[#263248] bg-[#0B0E14] px-2.5 py-1 font-mono text-[11px] text-[#CBD5E1]"
                            >
                              <strong className="text-[#60A5FA]">{t.tag}</strong> × {t.count}
                            </span>
                          ))}
                        </div>
                      )}
                      <div className="flex flex-wrap gap-2">
                        {stageRawBytes && selectedStageIs3d && (
                          <button
                            type="button"
                            onClick={() =>
                              onOpenDirectInStudio(
                                `DATA_CMN_${selectedStage.binIndex}.${selectedStageAfsEntry?.ext ?? 'amb'}`,
                                stageRawBytes,
                              )
                            }
                            className="inline-flex items-center gap-1.5 rounded-lg bg-emerald-600 px-3.5 py-2 text-xs font-medium text-white hover:bg-emerald-500"
                          >
                            <Box className="h-3.5 w-3.5" />
                            Converter e Abrir no Estúdio 3D
                          </button>
                        )}
                        <button
                          type="button"
                          disabled={!stageRawBytes}
                          onClick={() => {
                            if (!stageRawBytes) return;
                            onOpenInConverter(
                              `DATA_CMN_${selectedStage.binIndex}.${selectedStageAfsEntry?.ext ?? 'bin'}`,
                              stageRawBytes,
                            );
                          }}
                          className="inline-flex items-center gap-1.5 rounded-lg border border-[#263248] bg-[#161D2B] px-3.5 py-2 text-xs font-medium text-[#E6ECF5] hover:border-[#3B82F6] disabled:opacity-40"
                        >
                          <Sparkles className="h-3.5 w-3.5" />
                          Abrir no Conversor PS2
                        </button>
                        <button
                          type="button"
                          onClick={jumpToReal3dModels}
                          className="inline-flex items-center gap-1.5 rounded-lg border border-[#2563EB]/40 bg-[#1D4ED8]/15 px-3.5 py-2 text-xs font-medium text-[#93C5FD] hover:bg-[#1D4ED8]/30"
                        >
                          <ScanSearch className="h-3.5 w-3.5" />
                          Listar todos os 3D reais
                        </button>
                      </div>
                    </>
                  )}
                </div>
              ) : detailTab === 'effects' ? (
                <div className="space-y-4 text-xs">
                  {!stageScan ? (
                    <p className="text-[#6B7A94]">
                      Carregue a ISO para escanear os sub-blocos internos e identificadores ASCII
                      de efeitos, partes e movimentação desta entrada.
                    </p>
                  ) : stageScan.sfdInfo ? (
                    <div className="space-y-4">
                      <div className="rounded-lg border border-amber-500/30 bg-amber-500/10 p-4 text-amber-100">
                        <div className="font-semibold">
                          Por que aparecem 0 sub-blocos #XXX e 0 códigos internos aqui?
                        </div>
                        <p className="mt-1.5 text-[11px] leading-relaxed text-amber-200/90">
                          A entrada <span className="font-mono">#{selectedStage.binIndex}</span> é
                          um vídeo pré-renderizado{' '}
                          <strong className="font-mono">.SFD</strong> ({stageScan.sfdInfo.format}
                          ), e não um bloco de cena do motor 3D. Arquivos de vídeo MPEG não guardam
                          marcadores <span className="font-mono">#AMB/#AMO/#AME</span> nem nomes de
                          ossos/efeitos — eles contêm apenas pacotes de vídeo e áudio.
                        </p>
                        <div className="mt-3 flex flex-wrap gap-2">
                          <button
                            type="button"
                            onClick={jumpToEffectsBlocks}
                            className="inline-flex items-center gap-1.5 rounded-lg bg-[#2563EB] px-3.5 py-2 text-xs font-medium text-white hover:bg-[#3B82F6]"
                          >
                            <ScanSearch className="h-3.5 w-3.5" />
                            Ver blocos reais com códigos em DATA_CMN.AFS
                          </button>
                          <button
                            type="button"
                            onClick={jumpToReal3dModels}
                            className="inline-flex items-center gap-1.5 rounded-lg border border-amber-400/40 bg-amber-500/10 px-3.5 py-2 text-xs font-medium text-amber-100 hover:bg-amber-500/20"
                          >
                            <Box className="h-3.5 w-3.5" />
                            Ver modelos 3D reais (.amb/.amo)
                          </button>
                        </div>
                      </div>

                      <div>
                        <div className="mb-2 text-[11px] font-semibold uppercase tracking-wider text-[#9AA8C0]">
                          Estrutura MPEG-PS / Sofdec detectada nos primeiros{' '}
                          {formatBytes(stageScan.sfdInfo.scannedBytes)}
                        </div>
                        <div className="grid grid-cols-2 gap-2.5 sm:grid-cols-4">
                          <div className="rounded-lg border border-[#1E2636] bg-[#0B0E14] p-3">
                            <div className="text-[10px] uppercase text-[#6B7A94]">
                              Pacotes (00 00 01 BA)
                            </div>
                            <div className="mt-1 font-mono text-sm font-semibold text-[#60A5FA]">
                              {stageScan.sfdInfo.packHeaders.toLocaleString('pt-BR')}
                            </div>
                          </div>
                          <div className="rounded-lg border border-[#1E2636] bg-[#0B0E14] p-3">
                            <div className="text-[10px] uppercase text-[#6B7A94]">
                              Vídeo (0xE0–0xEF)
                            </div>
                            <div className="mt-1 font-mono text-sm font-semibold text-emerald-300">
                              {stageScan.sfdInfo.videoPackets.toLocaleString('pt-BR')}
                            </div>
                          </div>
                          <div className="rounded-lg border border-[#1E2636] bg-[#0B0E14] p-3">
                            <div className="text-[10px] uppercase text-[#6B7A94]">
                              Áudio (0xC0–0xDF)
                            </div>
                            <div className="mt-1 font-mono text-sm font-semibold text-[#E6ECF5]">
                              {stageScan.sfdInfo.audioPackets.toLocaleString('pt-BR')}
                            </div>
                          </div>
                          <div className="rounded-lg border border-[#1E2636] bg-[#0B0E14] p-3">
                            <div className="text-[10px] uppercase text-[#6B7A94]">
                              Privado / Padding
                            </div>
                            <div className="mt-1 font-mono text-sm font-semibold text-[#9AA8C0]">
                              {(
                                stageScan.sfdInfo.privatePackets + stageScan.sfdInfo.paddingPackets
                              ).toLocaleString('pt-BR')}
                            </div>
                          </div>
                        </div>
                      </div>
                    </div>
                  ) : (
                    <>
                      <div>
                        <div className="mb-2 text-[11px] font-semibold uppercase tracking-wider text-[#9AA8C0]">
                          Sub-blocos detectados no arquivo ({stageScan.subBlocks.length})
                        </div>
                        {stageScan.tagSummary.length === 0 ? (
                          <div className="space-y-2 rounded-lg border border-[#1E2636] bg-[#0B0E14] p-3 text-[#8D9CB5]">
                            <p>
                              Nenhum marcador <code className="font-mono">#XXX</code> alinhado a 16
                              bytes encontrado nesta entrada (assinatura inicial:{' '}
                              <code className="font-mono text-[#60A5FA]">{stageScan.rootTag}</code>
                              {stageScan.containerLabel ? ` — ${stageScan.containerLabel}` : ''}).
                            </p>
                            <button
                              type="button"
                              onClick={jumpToEffectsBlocks}
                              className="inline-flex items-center gap-1.5 rounded bg-[#161D2B] px-2.5 py-1 text-[11px] text-[#93C5FD] hover:bg-[#1D273B]"
                            >
                              <ScanSearch className="h-3 w-3" />
                              Procurar blocos com códigos no Scanner
                            </button>
                          </div>
                        ) : (
                          <div className="space-y-1.5">
                            {stageScan.tagSummary.map((item) => (
                              <div
                                key={item.tag}
                                className="flex items-center justify-between rounded-lg border border-[#1E2636] bg-[#0B0E14] px-3 py-2"
                              >
                                <div>
                                  <span className="font-mono font-semibold text-[#60A5FA]">
                                    {item.tag}
                                  </span>
                                  <span className="ml-2 text-[#9AA8C0]">
                                    {describeBlockTag(item.tag)}
                                  </span>
                                </div>
                                <span className="font-mono text-emerald-300">× {item.count}</span>
                              </div>
                            ))}
                          </div>
                        )}
                      </div>

                      <div>
                        <div className="mb-2 text-[11px] font-semibold uppercase tracking-wider text-[#9AA8C0]">
                          Nomes / códigos internos encontrados ({stageScan.internalNames.length})
                        </div>
                        {stageScan.internalNames.length === 0 ? (
                          <p className="text-[#6B7A94]">
                            Nenhum identificador ASCII com sublinhado em maiúsculas detectado neste
                            bloco (use o <strong>Scanner de Blocos</strong> para inspecionar outros
                            arquivos do AFS).
                          </p>
                        ) : (
                          <div className="flex max-h-48 flex-wrap gap-1.5 overflow-y-auto rounded-lg border border-[#1E2636] bg-[#0B0E14] p-3">
                            {stageScan.internalNames.map((name) => (
                              <span
                                key={name}
                                className="rounded bg-[#161D2B] px-2 py-0.5 font-mono text-[11px] text-[#CBD5E1]"
                              >
                                {name}
                              </span>
                            ))}
                          </div>
                        )}
                      </div>
                    </>
                  )}
                </div>
              ) : (
                <div className="space-y-3 text-xs">
                  <p className="text-[#9AA8C0]">
                    Músicas, vozes e efeitos sonoros usados durante a fase ficam nos pacotes{' '}
                    <code className="font-mono text-[#CBD5E1]">ADX_*.AFS</code> e rodam através dos
                    drivers abaixo.
                  </p>
                  <div className="flex flex-wrap gap-2">
                    {isoAudioAfsFiles.map((adx) => (
                      <button
                        key={adx.path}
                        type="button"
                        onClick={() => onOpenAfsFromIso(adx)}
                        className="inline-flex items-center gap-1.5 rounded-lg bg-[#2563EB] px-3 py-1.5 text-xs font-medium text-white hover:bg-[#3B82F6]"
                      >
                        <Music className="h-3.5 w-3.5" />
                        Abrir {adx.name}
                      </button>
                    ))}
                  </div>
                  <div className="grid grid-cols-1 gap-1.5 sm:grid-cols-2">
                    {audioModules.map((mod) => (
                      <button
                        key={mod.name}
                        type="button"
                        onClick={() => onOpenModule(mod.name)}
                        className="flex items-center justify-between rounded-lg border border-[#1E2636] bg-[#0B0E14] px-3 py-2 text-left hover:border-[#3B82F6]"
                      >
                        <span className="font-mono text-[#E6ECF5]">{mod.name}</span>
                        <span className="text-[10px] text-[#7F8EA8]">ver ELF</span>
                      </button>
                    ))}
                  </div>
                </div>
              )}
            </div>
          </div>
        </div>
      )}

      {/* STEP 04: FULL REAL ARCHIVE SCANNER */}
      {step === 'scanner' && (
        <div className="rounded-xl border border-[#1E2636] bg-[#111620] p-5 space-y-4">
          <div className="flex flex-wrap items-center justify-between gap-3">
            <div>
              <h3 className="text-sm font-semibold text-[#E6ECF5]">
                Scanner Real por Categoria (Visual, Texturas, Efeitos/Movimentação e Som)
              </h3>
              <p className="mt-0.5 text-xs text-[#7F8EA8]">
                Lê o cabeçalho binário real de cada arquivo dentro do .AFS da ISO — nada é
                inventado.
              </p>
            </div>
            <div className="flex flex-wrap gap-1.5">
              {isoDataAfsFiles.map((arch) => {
                const active = scanArchivePath === arch.path;
                return (
                  <button
                    key={arch.path}
                    type="button"
                    onClick={() => void runArchiveScan(arch)}
                    className={`rounded-md border px-2.5 py-1.5 font-mono text-xs transition ${
                      active
                        ? 'border-[#3B82F6] bg-[#2563EB] text-white'
                        : 'border-[#263248] bg-[#161D2B] text-[#CBD5E1] hover:border-[#3B82F6]'
                    }`}
                  >
                    {arch.name}
                  </button>
                );
              })}
            </div>
          </div>

          {scanError && (
            <div className="rounded-lg border border-rose-500/30 bg-rose-500/10 p-3 text-xs text-rose-300">
              {scanError}
            </div>
          )}

          {scanLoading ? (
            <div className="py-8 text-center text-xs text-[#7F8EA8]">
              Escaneando todas as entradas de {activeScanArchive?.name}…
            </div>
          ) : scanEntries.length === 0 ? (
            <div className="rounded-lg border border-dashed border-[#263248] bg-[#0B0E14] px-6 py-10 text-center text-xs text-[#7F8EA8]">
              {parsedIso
                ? 'Escolha um pacote acima (DATA_CMN.AFS, DATA_USA.AFS, LANG_USA.AFS…) para classificar todos os arquivos por categoria.'
                : 'Abra a ISO primeiro na aba ISO PS2.'}
            </div>
          ) : (
            <>
              <div className="flex flex-wrap items-center justify-between gap-2">
                <div className="flex flex-wrap gap-1.5">
                  {(
                    [
                      ['visual', `Visual / 3D (${scanSummary.visual.length})`, Box],
                      ['textures', `Texturas #AMT (${scanSummary.textures.length})`, ImageIcon],
                      ['effects', `Efeitos / Mov. (${scanSummary.effects.length})`, Sparkles],
                      ['audio', `Áudio / Vídeo (${scanSummary.audio.length})`, Music],
                      ['other', `Outros (${scanSummary.other.length})`, Layers],
                    ] as const
                  ).map(([id, label, Icon]) => (
                    <button
                      key={id}
                      type="button"
                      onClick={() => setScanCategory(id)}
                      className={`inline-flex items-center gap-1.5 rounded-md px-2.5 py-1 text-xs font-medium transition ${
                        scanCategory === id
                          ? 'bg-[#2563EB] text-white'
                          : 'bg-[#161D2B] text-[#8D9CB5] hover:text-white'
                      }`}
                    >
                      <Icon className="h-3.5 w-3.5" />
                      {label}
                    </button>
                  ))}
                </div>

                <div className="relative w-48">
                  <Search className="pointer-events-none absolute left-2.5 top-1/2 h-3.5 w-3.5 -translate-y-1/2 text-[#6B7A94]" />
                  <input
                    type="text"
                    value={scanQuery}
                    onChange={(e) => setScanQuery(e.target.value)}
                    placeholder="Buscar índice/ext..."
                    className="w-full rounded-md border border-[#1E2636] bg-[#0B0E14] py-1 pl-8 pr-2.5 text-xs text-[#E6ECF5] outline-none focus:border-[#2B6CF5]"
                  />
                </div>
              </div>

              <div className="flex flex-wrap items-center justify-between gap-2">
                <div className="flex flex-wrap gap-1.5 text-[10px] font-mono text-[#9AA8C0]">
                  {scanSummary.tagCounts.slice(0, 12).map((tc) => (
                    <span
                      key={tc.ext}
                      className="rounded border border-[#1E2636] bg-[#0B0E14] px-2 py-0.5"
                    >
                      .{tc.ext}: {tc.count}
                    </span>
                  ))}
                </div>

                {scanCategory === 'visual' && (
                  <div className="flex flex-wrap items-center gap-1.5">
                    {ambProbing && (
                      <span className="mr-1 font-mono text-[10px] text-[#60A5FA]">
                        classificando: {ambProbing.done}/{ambProbing.total}…
                      </span>
                    )}
                    {(
                      [
                        ['all', `Todos (.amb/.amo)`],
                        ['verified3d', `3D real (${roleCounts.verified})`],
                        ['character', `Personagens (${roleCounts.character})`],
                        ['stage', `Mapas (${roleCounts.stage})`],
                        ['object', `Objetos (${roleCounts.object})`],
                      ] as const
                    ).map(([id, label]) => (
                      <button
                        key={id}
                        type="button"
                        onClick={() => setVisualRoleFilter(id)}
                        className={`rounded-md border px-2.5 py-1 text-[11px] font-medium transition ${
                          visualRoleFilter === id
                            ? id === 'character'
                              ? 'border-emerald-500/60 bg-emerald-600/25 text-emerald-200'
                              : id === 'stage'
                                ? 'border-sky-500/60 bg-sky-600/25 text-sky-200'
                                : id === 'object'
                                  ? 'border-violet-500/60 bg-violet-600/25 text-violet-200'
                                  : 'border-[#3B82F6] bg-[#2563EB] text-white'
                            : 'border-[#263248] bg-[#161D2B] text-[#CBD5E1] hover:border-[#3B82F6]/60'
                        }`}
                      >
                        {label}
                      </button>
                    ))}
                  </div>
                )}
              </div>

              <div className="grid max-h-[50vh] grid-cols-2 gap-1.5 overflow-y-auto sm:grid-cols-3 md:grid-cols-4">
                {filteredScanItems.slice(0, 400).map((entry) => {
                  const isVisualExt = ['amb', 'amo', 'amg'].includes(entry.ext);
                  const probe = ambProbeMap[entry.index];
                  const confirmed3d =
                    entry.ext === 'amo' || entry.ext === 'amg' || probe?.has3d === true;
                  const role = probe?.role ?? 'none';
                  const texOnly =
                    probe?.has3d === false && (probe.hasTex || entry.ext === 'amt');
                  const fxOnly =
                    probe?.has3d === false && !probe.hasTex && probe.hasFx;
                  const convertible = isVisualExt || entry.ext === 'amt';
                  const readEntry = async () => {
                    if (!parsedIso || !activeScanArchive) return null;
                    return new Uint8Array(
                      await parsedIso.file
                        .slice(
                          activeScanArchive.offset + entry.offset,
                          activeScanArchive.offset + entry.offset + entry.size,
                        )
                        .arrayBuffer(),
                    );
                  };
                  return (
                    <div
                      key={entry.index}
                      className={`flex items-center justify-between gap-1 rounded border px-2 py-1.5 font-mono text-[11px] ${
                        role === 'character'
                          ? 'border-emerald-500/35 bg-[#0B1412] text-[#E6ECF5]'
                          : role === 'stage'
                            ? 'border-sky-500/35 bg-[#0B121B] text-[#E6ECF5]'
                            : confirmed3d
                              ? 'border-violet-500/30 bg-[#100E19] text-[#E6ECF5]'
                              : 'border-[#1E2636] bg-[#0B0E14] text-[#CBD5E1]'
                      }`}
                    >
                      <button
                        type="button"
                        onClick={() => {
                          void (async () => {
                            const buf = await readEntry();
                            if (!buf || !activeScanArchive) return;
                            const label = `${activeScanArchive.name.replace(/\.afs$/i, '')}_${entry.name}`;
                            if (convertible) {
                              onOpenInConverter(label, buf);
                            } else {
                              downloadBlob(
                                new Blob([buf.slice()], { type: 'application/octet-stream' }),
                                entry.name,
                              );
                            }
                          })();
                        }}
                        className="flex min-w-0 flex-1 items-center gap-1 text-left hover:text-white"
                        title={`${entry.name} (${formatBytes(entry.size)})${probe?.nodeCount ? ` • ${probe.nodeCount} nós` : ''}${probe?.tags.length ? ` • ${probe.tags.join(' ')}` : ''}`}
                      >
                        {confirmed3d && (
                          <Box
                            className={`h-3 w-3 shrink-0 ${
                              role === 'stage'
                                ? 'text-sky-400'
                                : role === 'character'
                                  ? 'text-emerald-400'
                                  : 'text-violet-400'
                            }`}
                          />
                        )}
                        {!confirmed3d && texOnly && (
                          <ImageIcon className="h-3 w-3 shrink-0 text-cyan-400" />
                        )}
                        {!confirmed3d && !texOnly && convertible && (
                          <Sparkles className="h-3 w-3 shrink-0 text-[#60A5FA]" />
                        )}
                        <span className="truncate">{entry.name}</span>
                      </button>
                      <button
                        type="button"
                        onClick={() => void inspectScannerEntry(entry)}
                        className="shrink-0 rounded bg-[#161D2B] px-1.5 py-0.5 text-[10px] font-sans text-[#93C5FD] hover:bg-[#1E2B44]"
                        title={`Inspecionar sub-blocos #XXX e códigos internos de ${entry.name}`}
                      >
                        Códigos
                      </button>
                      {confirmed3d ? (
                        <div className="flex shrink-0 items-center gap-0.5">
                          <button
                            type="button"
                            onClick={() => {
                              void (async () => {
                                const buf = await readEntry();
                                if (!buf || !activeScanArchive) return;
                                onOpenDirectInStudio(
                                  `${activeScanArchive.name.replace(/\.afs$/i, '')}_${entry.name}`,
                                  buf,
                                  { defaultAllAmg: role === 'stage' },
                                );
                              })();
                            }}
                            className={`rounded px-1.5 py-0.5 text-[10px] font-sans font-semibold ${
                              role === 'stage'
                                ? 'bg-sky-600/30 text-sky-200 hover:bg-sky-600/50'
                                : role === 'character'
                                  ? 'bg-emerald-600/30 text-emerald-200 hover:bg-emerald-600/50'
                                  : 'bg-violet-600/30 text-violet-200 hover:bg-violet-600/50'
                            }`}
                            title={
                              role === 'stage'
                                ? `Abrir mapa completo ${entry.name} direto no Estúdio 3D`
                                : `Abrir ${entry.name} direto no Estúdio 3D`
                            }
                          >
                            {role === 'stage' ? 'Mapa' : role === 'character' ? 'Pers.' : '3D'}
                          </button>
                          <button
                            type="button"
                            onClick={() => {
                              void (async () => {
                                const buf = await readEntry();
                                if (!buf || !activeScanArchive) return;
                                onOpenDirectInStudio(
                                  `${activeScanArchive.name.replace(/\.afs$/i, '')}_${entry.name}`,
                                  buf,
                                  { defaultAllAmg: role === 'stage', appendToScene: true },
                                );
                              })();
                            }}
                            className="rounded bg-[#161D2B] px-1.5 py-0.5 text-[10px] font-sans font-bold text-emerald-300 hover:bg-emerald-600/30 hover:text-emerald-100"
                            title={`Juntar ${entry.name} na cena atual do Estúdio 3D`}
                          >
                            +
                          </button>
                        </div>
                      ) : texOnly ? (
                        <span
                          className="shrink-0 rounded bg-cyan-500/15 px-1.5 py-0.5 text-[9px] font-sans font-medium text-cyan-300"
                          title="Contém apenas texturas #AMT (abra no Conversor PS2)"
                        >
                          Tex
                        </span>
                      ) : fxOnly ? (
                        <span
                          className="shrink-0 rounded bg-amber-500/15 px-1.5 py-0.5 text-[9px] font-sans font-medium text-amber-300"
                          title={`Efeitos/animação sem malha 3D (${probe?.tags.join(', ')})`}
                        >
                          Ef/An
                        </span>
                      ) : isVisualExt && probe ? (
                        <span
                          className="shrink-0 rounded bg-[#161D2B] px-1.5 py-0.5 text-[9px] font-sans text-[#7F8EA8]"
                          title="Contêiner #AMB sem #AMO/#AMG detectado"
                        >
                          AMB
                        </span>
                      ) : null}
                      <span className="shrink-0 text-[9px] text-[#6B7A94]">
                        {Math.round(entry.size / 1024)}K
                      </span>
                    </div>
                  );
                })}
              </div>

              {inspectedEntry && (
                <div className="rounded-xl border border-[#263248] bg-[#0B0E14] p-4 space-y-3 text-xs">
                  <div className="flex flex-wrap items-center justify-between gap-2 border-b border-[#1E2636] pb-2.5">
                    <div>
                      <div className="font-mono text-xs font-semibold text-[#E6ECF5]">
                        {activeScanArchive?.name} • {inspectedEntry.name}
                      </div>
                      <div className="text-[11px] text-[#7F8EA8]">
                        {formatBytes(inspectedEntry.size)}
                        {inspectedScan?.containerLabel ? ` • ${inspectedScan.containerLabel}` : ''}
                      </div>
                    </div>
                    <div className="flex flex-wrap items-center gap-1.5">
                      {inspectedBytes && ['amb', 'amo', 'amg'].includes(inspectedEntry.ext) && (
                        <button
                          type="button"
                          onClick={() =>
                            onOpenDirectInStudio(
                              `${activeScanArchive?.name.replace(/\.afs$/i, '') ?? 'AFS'}_${inspectedEntry.name}`,
                              inspectedBytes,
                              { defaultAllAmg: ambProbeMap[inspectedEntry.index]?.role === 'stage' },
                            )
                          }
                          className="inline-flex items-center gap-1 rounded bg-emerald-600 px-2.5 py-1 text-[11px] font-medium text-white hover:bg-emerald-500"
                        >
                          <Box className="h-3 w-3" />
                          Abrir no Estúdio 3D
                        </button>
                      )}
                      {inspectedBytes &&
                        ['amb', 'amo', 'amg', 'amt'].includes(inspectedEntry.ext) && (
                          <button
                            type="button"
                            onClick={() =>
                              onOpenInConverter(
                                `${activeScanArchive?.name.replace(/\.afs$/i, '') ?? 'AFS'}_${inspectedEntry.name}`,
                                inspectedBytes,
                              )
                            }
                            className="inline-flex items-center gap-1 rounded border border-[#263248] bg-[#161D2B] px-2.5 py-1 text-[11px] text-[#E6ECF5] hover:border-[#3B82F6]"
                          >
                            <Sparkles className="h-3 w-3" />
                            Conversor PS2
                          </button>
                        )}
                      <button
                        type="button"
                        onClick={() => {
                          setInspectedEntry(null);
                          setInspectedScan(null);
                          setInspectedBytes(null);
                        }}
                        className="rounded px-2 py-1 text-[11px] text-[#7F8EA8] hover:text-white"
                      >
                        Fechar
                      </button>
                    </div>
                  </div>

                  {inspectedLoading ? (
                    <div className="text-[#7F8EA8]">Escaneando sub-blocos e códigos…</div>
                  ) : inspectedScan?.sfdInfo ? (
                    <div className="text-[11px] text-amber-200">
                      Vídeo {inspectedScan.sfdInfo.format} —{' '}
                      {inspectedScan.sfdInfo.packHeaders.toLocaleString('pt-BR')} pacotes MPEG-PS (
                      {inspectedScan.sfdInfo.videoPackets.toLocaleString('pt-BR')} vídeo,{' '}
                      {inspectedScan.sfdInfo.audioPackets.toLocaleString('pt-BR')} áudio).
                    </div>
                  ) : inspectedScan ? (
                    <div className="grid grid-cols-1 gap-3 md:grid-cols-2">
                      <div>
                        <div className="mb-1.5 text-[10px] font-semibold uppercase tracking-wider text-[#9AA8C0]">
                          Sub-blocos #XXX ({inspectedScan.subBlocks.length})
                        </div>
                        {inspectedScan.tagSummary.length === 0 ? (
                          <div className="text-[11px] text-[#6B7A94]">
                            Sem marcadores #XXX (assinatura: {inspectedScan.rootTag}).
                          </div>
                        ) : (
                          <div className="flex flex-wrap gap-1.5">
                            {inspectedScan.tagSummary.map((t) => (
                              <span
                                key={t.tag}
                                className="rounded border border-[#263248] bg-[#111620] px-2 py-0.5 font-mono text-[11px] text-[#CBD5E1]"
                                title={describeBlockTag(t.tag)}
                              >
                                <strong className="text-[#60A5FA]">{t.tag}</strong> × {t.count}
                              </span>
                            ))}
                          </div>
                        )}
                      </div>

                      <div>
                        <div className="mb-1.5 text-[10px] font-semibold uppercase tracking-wider text-[#9AA8C0]">
                          Nomes / códigos internos ({inspectedScan.internalNames.length})
                        </div>
                        {inspectedScan.internalNames.length === 0 ? (
                          <div className="text-[11px] text-[#6B7A94]">
                            Nenhum identificador ASCII com sublinhado em maiúsculas encontrado.
                          </div>
                        ) : (
                          <div className="flex max-h-28 flex-wrap gap-1 overflow-y-auto">
                            {inspectedScan.internalNames.map((n) => (
                              <span
                                key={n}
                                className="rounded bg-[#161D2B] px-1.5 py-0.5 font-mono text-[10px] text-[#CBD5E1]"
                              >
                                {n}
                              </span>
                            ))}
                          </div>
                        )}
                      </div>
                    </div>
                  ) : null}
                </div>
              )}
            </>
          )}
        </div>
      )}
    </div>
  );
}
