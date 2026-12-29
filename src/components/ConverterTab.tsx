import { useEffect, useMemo, useRef, useState, type ChangeEvent } from 'react';
import type * as THREE from 'three';
import {
  Box,
  Download,
  FileUp,
  Image as ImageIcon,
  Layers,
  Search,
  Sparkles,
  Upload,
} from 'lucide-react';
import { parseAfs, type AfsEntry, type AfsSource } from '../utils/afs.ts';
import {
  buildThreeGroupFromBudokai,
  exportBudokaiToGlb,
  exportBudokaiToObjZip,
  exportTexturesZip,
  parseBudokaiAsset,
  type BudokaiDecodeOptions,
  type ParsedBudokaiAsset,
} from '../utils/budokai.ts';
import type { IsoFileEntry, ParsedIso } from '../utils/iso9660.ts';

export interface ConverterExternalPayload {
  name: string;
  bytes: Uint8Array;
  requestId: number;
}

export interface StudioModelBridge {
  name: string;
  bytes: Uint8Array;
  amtBytes?: Uint8Array;
  selectedAmgIndices?: number[];
  defaultAllAmg?: boolean;
  appendToScene?: boolean;
  requestId: number;
}

interface ConverterTabProps {
  parsedIso: ParsedIso | null;
  externalPayload?: ConverterExternalPayload | null;
  onSendToStudio: (payload: Omit<StudioModelBridge, 'requestId'>) => void;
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

function dataUrlToBlob(dataUrl: string): Blob {
  const [meta, b64] = dataUrl.split(',');
  const mimeMatch = meta?.match(/:(.*?);/);
  const mime = mimeMatch?.[1] ?? 'image/png';
  const binary = atob(b64 ?? '');
  const out = new Uint8Array(binary.length);
  for (let i = 0; i < binary.length; i += 1) {
    out[i] = binary.charCodeAt(i);
  }
  return new Blob([out], { type: mime });
}

function formatBytes(n: number): string {
  if (n >= 1048576) return `${(n / 1048576).toFixed(2)} MB`;
  if (n >= 1024) return `${(n / 1024).toFixed(1)} KB`;
  return `${n} B`;
}

export function ConverterTab({
  parsedIso,
  externalPayload,
  onSendToStudio,
}: ConverterTabProps) {
  const fileInputRef = useRef<HTMLInputElement>(null);
  const amtInputRef = useRef<HTMLInputElement>(null);

  const [rawName, setRawName] = useState<string>('');
  const [rawBytes, setRawBytes] = useState<Uint8Array | null>(null);
  const [extraAmtBytes, setExtraAmtBytes] = useState<Uint8Array | null>(null);
  const [extraAmtName, setExtraAmtName] = useState<string>('');

  const [flipV, setFlipV] = useState(false);
  const [nibbleSwap4bpp, setNibbleSwap4bpp] = useState(false);
  const [csm1Unswizzle8bpp, setCsm1Unswizzle8bpp] = useState(false);
  const [forceOpaqueZeroAlpha, setForceOpaqueZeroAlpha] = useState(true);
  const [showToonRamps, setShowToonRamps] = useState(true);

  const [selectedAmgIndices, setSelectedAmgIndices] = useState<number[]>([0]);
  const [status, setStatus] = useState<string>('');
  const [error, setError] = useState<string | null>(null);
  const [busy, setBusy] = useState<boolean>(false);

  // ISO quick-scanner state
  const [selectedIsoAfs, setSelectedIsoAfs] = useState<IsoFileEntry | null>(null);
  const [afsEntries, setAfsEntries] = useState<AfsEntry[]>([]);
  const [afsLoading, setAfsLoading] = useState(false);
  const [afsExtFilter, setAfsExtFilter] = useState<'convertible' | 'amb' | 'amo' | 'amt' | 'amg'>('convertible');
  const [afsQuery, setAfsQuery] = useState('');

  const isoDataArchives = useMemo(() => {
    if (!parsedIso) return [];
    return parsedIso.files.filter((f) => f.ext === 'afs' && /DATA|LANG/i.test(f.name));
  }, [parsedIso]);

  const loadRawBuffer = (bytes: Uint8Array, name: string) => {
    setError(null);
    setRawName(name);
    setRawBytes(bytes);
    setExtraAmtBytes(null);
    setExtraAmtName('');
    setSelectedAmgIndices([0]);
    setStatus(`Decodificando ${name} (${formatBytes(bytes.length)})…`);
  };

  useEffect(() => {
    if (externalPayload && externalPayload.bytes.length > 0) {
      loadRawBuffer(externalPayload.bytes, externalPayload.name);
    }
  }, [externalPayload]);

  const decoded = useMemo<ParsedBudokaiAsset | null>(() => {
    if (!rawBytes) return null;
    const opts: BudokaiDecodeOptions = {
      flipV,
      nibbleSwap4bpp,
      csm1Unswizzle8bpp,
      forceOpaqueZeroAlpha,
    };
    const base = parseBudokaiAsset(rawBytes, rawName || 'arquivo_ps2.bin', opts);

    if (extraAmtBytes && base.textures.length === 0) {
      const amtParsed = parseBudokaiAsset(extraAmtBytes, extraAmtName || 'texturas.amt', opts);
      if (amtParsed.textures.length > 0) {
        return {
          ...base,
          textures: amtParsed.textures,
          hasTextures: true,
        };
      }
    }
    return base;
  }, [
    rawBytes,
    rawName,
    extraAmtBytes,
    extraAmtName,
    flipV,
    nibbleSwap4bpp,
    csm1Unswizzle8bpp,
    forceOpaqueZeroAlpha,
  ]);

  useEffect(() => {
    if (!decoded) return;
    if (decoded.hasModel && decoded.amgSlots.length > 0) {
      const firstValid = decoded.amgSlots.find((s) => s.totalTriangles > 0)?.index ?? 0;
      setSelectedAmgIndices((prev) => {
        const validPrev = prev.filter((idx) => decoded.amgSlots.some((s) => s.index === idx));
        return validPrev.length > 0 ? validPrev : [firstValid];
      });
    }
    if (decoded.hasModel || decoded.hasTextures) {
      setStatus(
        `${decoded.sourceName} [${decoded.rootFormat}]: ${decoded.amgSlots.length} slot(s) #AMG, ${decoded.totalTriangles.toLocaleString('pt-BR')} triângulos, ${decoded.textures.length} textura(s) #AMT.`,
      );
    } else {
      setStatus(`${decoded.sourceName}: nenhuma malha ou textura decodificável encontrada.`);
    }
  }, [decoded]);

  const handleOpenLocalFile = async (e: ChangeEvent<HTMLInputElement>) => {
    const file = e.target.files?.[0];
    if (!file) return;
    e.target.value = '';
    try {
      const buf = new Uint8Array(await file.arrayBuffer());
      loadRawBuffer(buf, file.name);
    } catch (err) {
      setError(`Erro ao ler arquivo: ${err instanceof Error ? err.message : String(err)}`);
    }
  };

  const handleAttachAmt = async (e: ChangeEvent<HTMLInputElement>) => {
    const file = e.target.files?.[0];
    if (!file) return;
    e.target.value = '';
    try {
      const buf = new Uint8Array(await file.arrayBuffer());
      setExtraAmtBytes(buf);
      setExtraAmtName(file.name);
      setStatus(`Textura externa "${file.name}" anexada.`);
    } catch (err) {
      setError(`Erro ao ler .AMT: ${err instanceof Error ? err.message : String(err)}`);
    }
  };

  const scanIsoArchive = async (archive: IsoFileEntry) => {
    if (!parsedIso) return;
    setSelectedIsoAfs(archive);
    setAfsLoading(true);
    setError(null);
    try {
      const baseSlice = parsedIso.file.slice(archive.offset, archive.offset + archive.size);
      const source: AfsSource = {
        name: archive.name,
        size: archive.size,
        isoPath: archive.path,
        slice: (s, e) => baseSlice.slice(s, e),
      };
      const entries = await parseAfs(source);
      setAfsEntries(entries);
      setStatus(`Escaneado ${archive.name}: ${entries.length} entradas.`);
    } catch (err) {
      setError(`Erro ao ler ${archive.name}: ${err instanceof Error ? err.message : String(err)}`);
      setAfsEntries([]);
    } finally {
      setAfsLoading(false);
    }
  };

  const loadEntryFromIsoAfs = async (entry: AfsEntry) => {
    if (!parsedIso || !selectedIsoAfs) return;
    setError(null);
    setBusy(true);
    try {
      const buf = new Uint8Array(
        await parsedIso.file
          .slice(
            selectedIsoAfs.offset + entry.offset,
            selectedIsoAfs.offset + entry.offset + entry.size,
          )
          .arrayBuffer(),
      );
      loadRawBuffer(buf, `${selectedIsoAfs.name.replace(/\.afs$/i, '')}_${entry.name}`);
    } catch (err) {
      setError(`Erro ao extrair ${entry.name}: ${err instanceof Error ? err.message : String(err)}`);
    } finally {
      setBusy(false);
    }
  };

  const filteredAfsEntries = useMemo(() => {
    const q = afsQuery.trim().toLowerCase();
    return afsEntries.filter((e) => {
      if (afsExtFilter === 'convertible' && !['amb', 'amo', 'amg', 'amt'].includes(e.ext)) {
        return false;
      }
      if (afsExtFilter !== 'convertible' && e.ext !== afsExtFilter) return false;
      if (q && !e.name.toLowerCase().includes(q) && !String(e.index).includes(q)) return false;
      return true;
    });
  }, [afsEntries, afsExtFilter, afsQuery]);

  const toggleAmg = (idx: number) => {
    setSelectedAmgIndices((prev) => {
      if (prev.includes(idx)) {
        const next = prev.filter((i) => i !== idx);
        return next.length > 0 ? next : prev;
      }
      return [...prev, idx].sort((a, b) => a - b);
    });
  };

  const handleSendToStudio = () => {
    if (!decoded || !decoded.hasModel || !rawBytes) return;
    setError(null);
    onSendToStudio({
      name: `${decoded.sourceName} (PS2)`,
      bytes: rawBytes,
      amtBytes: extraAmtBytes ?? undefined,
      selectedAmgIndices,
    });
  };

  const handleExportGlb = async () => {
    if (!decoded || !decoded.hasModel) return;
    setBusy(true);
    setError(null);
    setStatus('Gerando arquivo .GLB com texturas embutidas…');
    try {
      const group = buildThreeGroupFromBudokai(decoded, selectedAmgIndices);
      const blob = await exportBudokaiToGlb(group);
      const outName = `${decoded.sourceName.replace(/\.[^.]+$/, '')}.glb`;
      downloadBlob(blob, outName);
      setStatus(`Arquivo ${outName} exportado (${formatBytes(blob.size)}).`);
    } catch (err) {
      setError(`Erro ao exportar GLB: ${err instanceof Error ? err.message : String(err)}`);
    } finally {
      setBusy(false);
    }
  };

  const handleExportObjZip = async () => {
    if (!decoded || !decoded.hasModel) return;
    setBusy(true);
    setError(null);
    setStatus('Gerando pacote .OBJ + .MTL + .PNG (.ZIP)…');
    try {
      const blob = await exportBudokaiToObjZip(decoded, selectedAmgIndices);
      const outName = `${decoded.sourceName.replace(/\.[^.]+$/, '')}_obj.zip`;
      downloadBlob(blob, outName);
      setStatus(`Pacote ${outName} exportado (${formatBytes(blob.size)}).`);
    } catch (err) {
      setError(`Erro ao exportar OBJ: ${err instanceof Error ? err.message : String(err)}`);
    } finally {
      setBusy(false);
    }
  };

  const handleExportTexturesZip = async () => {
    if (!decoded || decoded.textures.length === 0) return;
    setBusy(true);
    setError(null);
    setStatus('Empacotando texturas PNG…');
    try {
      const blob = await exportTexturesZip(decoded.textures, decoded.sourceName);
      const outName = `${decoded.sourceName.replace(/\.[^.]+$/, '')}_texturas.zip`;
      downloadBlob(blob, outName);
      setStatus(`Texturas exportadas em ${outName} (${formatBytes(blob.size)}).`);
    } catch (err) {
      setError(`Erro ao gerar ZIP de texturas: ${err instanceof Error ? err.message : String(err)}`);
    } finally {
      setBusy(false);
    }
  };

  const visibleTextures = useMemo(() => {
    if (!decoded) return [];
    return showToonRamps ? decoded.textures : decoded.textures.filter((t) => !t.isToonRamp);
  }, [decoded, showToonRamps]);

  const selectedTris = useMemo(() => {
    if (!decoded) return 0;
    const set = new Set(selectedAmgIndices);
    return decoded.amgSlots
      .filter((s) => set.has(s.index))
      .reduce((acc, s) => acc + s.totalTriangles, 0);
  }, [decoded, selectedAmgIndices]);

  return (
    <div className="space-y-6">
      <input
        ref={fileInputRef}
        type="file"
        accept=".amb,.amo,.amg,.amt,.bin,.AMB,.AMO,.AMG,.AMT,.BIN"
        onChange={(e) => void handleOpenLocalFile(e)}
        className="hidden"
      />
      <input
        ref={amtInputRef}
        type="file"
        accept=".amt,.bin,.AMT,.BIN"
        onChange={(e) => void handleAttachAmt(e)}
        className="hidden"
      />

      {/* Top action bar */}
      <div className="rounded-xl border border-[#1E2636] bg-[#111620] p-5">
        <div className="flex flex-wrap items-center justify-between gap-4">
          <div className="flex items-start gap-3">
            <Sparkles className="mt-0.5 h-5 w-5 shrink-0 text-[#60A5FA]" />
            <div>
              <h2 className="text-sm font-semibold text-[#E6ECF5]">
                Conversor PS2 Budokai 3 (#AMB / #AMO0 / #AMG / #AMT → GLB / OBJ / PNG)
              </h2>
              <p className="mt-1 text-xs leading-relaxed text-[#8D9CB5]">
                Decodifica malhas (<code className="font-mono text-[#CBD5E1]">triangle strips</code>
                ), normais, UVs, nomes de ossos e texturas{' '}
                <code className="font-mono text-[#CBD5E1]">PSMT4/PSMT8/PSMCT32</code> diretamente no
                navegador. Abra um arquivo local ou selecione direto da{' '}
                <strong className="text-[#CBD5E1]">ISO carregada</strong> e envie em 1 clique para o{' '}
                <strong className="text-[#CBD5E1]">Estúdio 3D</strong>.
              </p>
            </div>
          </div>

          <div className="flex flex-wrap items-center gap-2">
            <button
              type="button"
              onClick={() => fileInputRef.current?.click()}
              className="inline-flex items-center gap-1.5 rounded-lg bg-[#2563EB] px-3.5 py-2 text-xs font-medium text-white transition hover:bg-[#3B82F6]"
            >
              <Upload className="h-3.5 w-3.5" />
              Abrir .AMB/.AMO/.AMT
            </button>
            {decoded && decoded.hasModel && !decoded.hasTextures && (
              <button
                type="button"
                onClick={() => amtInputRef.current?.click()}
                className="inline-flex items-center gap-1.5 rounded-lg border border-amber-500/40 bg-amber-500/10 px-3 py-2 text-xs font-medium text-amber-200 transition hover:bg-amber-500/20"
              >
                <FileUp className="h-3.5 w-3.5" />
                Anexar .AMT
              </button>
            )}
            <button
              type="button"
              disabled={!decoded?.hasModel || busy}
              onClick={handleSendToStudio}
              className="inline-flex items-center gap-1.5 rounded-lg bg-emerald-600 px-3.5 py-2 text-xs font-medium text-white transition hover:bg-emerald-500 disabled:opacity-40"
            >
              <Box className="h-3.5 w-3.5" />
              Abrir no Estúdio 3D
            </button>
            <button
              type="button"
              disabled={!decoded?.hasModel || busy}
              onClick={() => void handleExportGlb()}
              className="inline-flex items-center gap-1.5 rounded-lg border border-[#263248] bg-[#161D2B] px-3 py-2 text-xs font-medium text-[#E6ECF5] transition hover:border-[#3B82F6] disabled:opacity-40"
            >
              <Download className="h-3.5 w-3.5" />
              .GLB
            </button>
            <button
              type="button"
              disabled={!decoded?.hasModel || busy}
              onClick={() => void handleExportObjZip()}
              className="inline-flex items-center gap-1.5 rounded-lg border border-[#263248] bg-[#161D2B] px-3 py-2 text-xs font-medium text-[#E6ECF5] transition hover:border-[#3B82F6] disabled:opacity-40"
            >
              <Download className="h-3.5 w-3.5" />
              .OBJ+.MTL (.ZIP)
            </button>
            <button
              type="button"
              disabled={!decoded?.hasTextures || busy}
              onClick={() => void handleExportTexturesZip()}
              className="inline-flex items-center gap-1.5 rounded-lg border border-[#263248] bg-[#161D2B] px-3 py-2 text-xs font-medium text-[#E6ECF5] transition hover:border-[#3B82F6] disabled:opacity-40"
            >
              <ImageIcon className="h-3.5 w-3.5" />
              Texturas (.ZIP)
            </button>
          </div>
        </div>

        {(status || error) && (
          <div
            className={`mt-4 rounded-lg border px-4 py-2.5 text-xs ${
              error
                ? 'border-rose-500/30 bg-rose-500/10 text-rose-300'
                : 'border-[#1E2636] bg-[#0B0E14] text-[#B6C2D6]'
            }`}
          >
            {error ?? status}
          </div>
        )}

        {/* Direct ISO -> AFS -> Converter browser */}
        {isoDataArchives.length > 0 && (
          <div className="mt-4 space-y-3 border-t border-[#1E2636] pt-3">
            <div className="flex flex-wrap items-center justify-between gap-2">
              <div className="flex items-center gap-2 text-[11px] font-medium uppercase tracking-wider text-[#7F8EA8]">
                <Layers className="h-3.5 w-3.5 text-[#60A5FA]" />
                Selecionar direto da ISO carregada ({parsedIso?.file.name}):
              </div>
              <div className="flex flex-wrap gap-1.5">
                {isoDataArchives.map((arch) => {
                  const active = selectedIsoAfs?.path === arch.path;
                  return (
                    <button
                      key={arch.path}
                      type="button"
                      onClick={() => void scanIsoArchive(arch)}
                      className={`rounded-md border px-2.5 py-1 font-mono text-xs transition ${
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

            {afsLoading && (
              <div className="text-xs text-[#7F8EA8]">
                Escaneando entradas de {selectedIsoAfs?.name}…
              </div>
            )}

            {!afsLoading && selectedIsoAfs && afsEntries.length > 0 && (
              <div className="space-y-2 rounded-lg border border-[#1E2636] bg-[#0B0E14] p-3">
                <div className="flex flex-wrap items-center justify-between gap-2">
                  <div className="flex flex-wrap gap-1">
                    {(
                      [
                        ['convertible', 'Convertíveis (.amb/.amo/.amt/.amg)'],
                        ['amb', '.amb'],
                        ['amo', '.amo'],
                        ['amt', '.amt'],
                        ['amg', '.amg'],
                      ] as const
                    ).map(([id, label]) => (
                      <button
                        key={id}
                        type="button"
                        onClick={() => setAfsExtFilter(id)}
                        className={`rounded px-2 py-0.5 text-[11px] font-medium ${
                          afsExtFilter === id
                            ? 'bg-[#2563EB] text-white'
                            : 'bg-[#161D2B] text-[#8D9CB5] hover:text-white'
                        }`}
                      >
                        {label}
                      </button>
                    ))}
                  </div>
                  <div className="relative w-44">
                    <Search className="pointer-events-none absolute left-2 top-1/2 h-3 w-3 -translate-y-1/2 text-[#6B7A94]" />
                    <input
                      type="text"
                      value={afsQuery}
                      onChange={(e) => setAfsQuery(e.target.value)}
                      placeholder="Buscar índice..."
                      className="w-full rounded border border-[#1E2636] bg-[#111620] py-1 pl-6 pr-2 text-[11px] text-[#E6ECF5] outline-none focus:border-[#2B6CF5]"
                    />
                  </div>
                </div>

                {filteredAfsEntries.length === 0 ? (
                  <div className="py-3 text-center text-xs text-[#6B7A94]">
                    Nenhuma entrada compatível encontrada com este filtro.
                  </div>
                ) : (
                  <div className="grid max-h-40 grid-cols-2 gap-1.5 overflow-y-auto sm:grid-cols-4 md:grid-cols-6">
                    {filteredAfsEntries.slice(0, 120).map((entry) => (
                      <button
                        key={entry.index}
                        type="button"
                        disabled={busy}
                        onClick={() => void loadEntryFromIsoAfs(entry)}
                        className="flex items-center justify-between gap-1 rounded border border-[#1E2636] bg-[#111620] px-2 py-1.5 text-left font-mono text-[11px] text-[#CBD5E1] transition hover:border-[#3B82F6] hover:text-white disabled:opacity-40"
                        title={`Converter ${entry.name} (${formatBytes(entry.size)})`}
                      >
                        <span className="truncate">{entry.name}</span>
                        <Sparkles className="h-3 w-3 shrink-0 text-[#60A5FA]" />
                      </button>
                    ))}
                  </div>
                )}
              </div>
            )}
          </div>
        )}
      </div>

      {/* Decoded Asset Details */}
      {decoded ? (
        <div className="grid grid-cols-1 gap-6 xl:grid-cols-[400px_1fr]">
          {/* Left: Model Slots, Options & Submeshes */}
          <div className="space-y-4">
            <div className="rounded-xl border border-[#1E2636] bg-[#111620] p-4">
              <h3 className="text-xs font-semibold uppercase tracking-wider text-[#9AA8C0]">
                Resumo da Conversão
              </h3>
              <div className="mt-3 grid grid-cols-2 gap-2.5 text-xs">
                <div className="rounded-lg border border-[#1E2636] bg-[#0B0E14] p-2.5">
                  <div className="text-[10px] uppercase text-[#6B7A94]">Formato</div>
                  <div className="mt-0.5 font-mono font-semibold text-[#60A5FA]">
                    #{decoded.rootFormat}
                  </div>
                </div>
                <div className="rounded-lg border border-[#1E2636] bg-[#0B0E14] p-2.5">
                  <div className="text-[10px] uppercase text-[#6B7A94]">Tamanho</div>
                  <div className="mt-0.5 font-mono text-[#E6ECF5]">
                    {formatBytes(decoded.fileSize)}
                  </div>
                </div>
                <div className="rounded-lg border border-[#1E2636] bg-[#0B0E14] p-2.5">
                  <div className="text-[10px] uppercase text-[#6B7A94]">Triângulos (sel.)</div>
                  <div className="mt-0.5 font-mono text-emerald-300">
                    {selectedTris.toLocaleString('pt-BR')}
                  </div>
                </div>
                <div className="rounded-lg border border-[#1E2636] bg-[#0B0E14] p-2.5">
                  <div className="text-[10px] uppercase text-[#6B7A94]">Texturas #AMT</div>
                  <div className="mt-0.5 font-mono text-[#E6ECF5]">{decoded.textures.length}</div>
                </div>
              </div>

              {decoded.warnings.length > 0 && (
                <div className="mt-3 space-y-1 rounded-lg border border-amber-500/25 bg-amber-500/10 p-2.5 text-[11px] text-amber-200">
                  {decoded.warnings.map((w, i) => (
                    <div key={i}>{w}</div>
                  ))}
                </div>
              )}
            </div>

            {/* Decoding Options */}
            <div className="rounded-xl border border-[#1E2636] bg-[#111620] p-4">
              <h3 className="text-xs font-semibold uppercase tracking-wider text-[#9AA8C0]">
                Ajustes PS2 (ao vivo)
              </h3>
              <div className="mt-3 space-y-2 text-xs text-[#CBD5E1]">
                <label className="flex cursor-pointer items-center gap-2">
                  <input
                    type="checkbox"
                    checked={forceOpaqueZeroAlpha}
                    onChange={(e) => setForceOpaqueZeroAlpha(e.target.checked)}
                    className="accent-[#3B82F6]"
                  />
                  Forçar opaco quando paleta tem alfa 0
                </label>
                <label className="flex cursor-pointer items-center gap-2">
                  <input
                    type="checkbox"
                    checked={nibbleSwap4bpp}
                    onChange={(e) => setNibbleSwap4bpp(e.target.checked)}
                    className="accent-[#3B82F6]"
                  />
                  Inverter ordem de nibbles (4bpp)
                </label>
                <label className="flex cursor-pointer items-center gap-2">
                  <input
                    type="checkbox"
                    checked={csm1Unswizzle8bpp}
                    onChange={(e) => setCsm1Unswizzle8bpp(e.target.checked)}
                    className="accent-[#3B82F6]"
                  />
                  Aplicar unswizzle CLUT CSM1 (8bpp)
                </label>
                <label className="flex cursor-pointer items-center gap-2">
                  <input
                    type="checkbox"
                    checked={flipV}
                    onChange={(e) => setFlipV(e.target.checked)}
                    className="accent-[#3B82F6]"
                  />
                  Inverter eixo V das UVs
                </label>
              </div>
            </div>

            {/* #AMG Slots */}
            {decoded.amgSlots.length > 0 && (
              <div className="rounded-xl border border-[#1E2636] bg-[#111620] p-4">
                <div className="flex items-center justify-between gap-2">
                  <h3 className="text-xs font-semibold uppercase tracking-wider text-[#9AA8C0]">
                    Slots de Malha #AMG ({decoded.amgSlots.length})
                  </h3>
                  <button
                    type="button"
                    onClick={() =>
                      setSelectedAmgIndices(
                        selectedAmgIndices.length === decoded.amgSlots.length
                          ? [decoded.amgSlots[0].index]
                          : decoded.amgSlots.map((s) => s.index),
                      )
                    }
                    className="text-[11px] text-[#60A5FA] hover:underline"
                  >
                    {selectedAmgIndices.length === decoded.amgSlots.length
                      ? 'Só principal'
                      : 'Marcar todos'}
                  </button>
                </div>
                <div className="mt-3 max-h-60 space-y-1.5 overflow-y-auto">
                  {decoded.amgSlots.map((slot) => {
                    const checked = selectedAmgIndices.includes(slot.index);
                    const leadName = slot.nodeNames[0] ?? (slot.index === 0 ? 'Principal' : 'Extra');
                    return (
                      <label
                        key={slot.index}
                        className={`flex cursor-pointer items-center justify-between gap-2 rounded-lg border px-2.5 py-2 text-xs transition ${
                          checked
                            ? 'border-[#2563EB]/60 bg-[#172135] text-[#E6ECF5]'
                            : 'border-[#1E2636] bg-[#0B0E14] text-[#8D9CB5]'
                        }`}
                      >
                        <div className="flex min-w-0 items-center gap-2">
                          <input
                            type="checkbox"
                            checked={checked}
                            onChange={() => toggleAmg(slot.index)}
                            className="accent-[#3B82F6]"
                          />
                          <div className="min-w-0">
                            <div className="truncate font-mono text-[11px] font-medium">
                              AMG[{slot.index}] • {leadName}
                            </div>
                            <div className="text-[10px] text-[#6B7A94]">
                              {slot.submeshes.length} submalha(s) • {slot.nodeCount} osso(s)
                            </div>
                          </div>
                        </div>
                        <span className="shrink-0 font-mono text-[10px] text-emerald-300">
                          {slot.totalTriangles.toLocaleString('pt-BR')} tris
                        </span>
                      </label>
                    );
                  })}
                </div>
              </div>
            )}

            {/* Submesh Breakdown */}
            {decoded.hasModel && (
              <div className="rounded-xl border border-[#1E2636] bg-[#111620] p-4">
                <h3 className="text-xs font-semibold uppercase tracking-wider text-[#9AA8C0]">
                  Partes / Submalhas (selecionadas)
                </h3>
                <div className="mt-2.5 max-h-56 space-y-1 overflow-y-auto font-mono text-[11px]">
                  {decoded.amgSlots
                    .filter((s) => selectedAmgIndices.includes(s.index))
                    .flatMap((s) => s.submeshes)
                    .map((sub) => (
                      <div
                        key={sub.id}
                        className="flex items-center justify-between rounded bg-[#0B0E14] px-2.5 py-1.5"
                      >
                        <span className="truncate text-[#CBD5E1]">{sub.name}</span>
                        <span className="ml-2 shrink-0 text-[#6B7A94]">
                          {sub.diffuseTexIndex !== null ? `tex#${sub.diffuseTexIndex}` : 'sem tex'}{' '}
                          • {sub.triangleCount}t
                        </span>
                      </div>
                    ))}
                </div>
              </div>
            )}
          </div>

          {/* Right: Decoded #AMT Texture Gallery */}
          <div className="rounded-xl border border-[#1E2636] bg-[#111620] p-4">
            <div className="flex flex-wrap items-center justify-between gap-2 border-b border-[#1E2636] pb-3">
              <div>
                <h3 className="text-xs font-semibold uppercase tracking-wider text-[#E6ECF5]">
                  Texturas #AMT Decodificadas ({visibleTextures.length})
                </h3>
                <p className="mt-0.5 text-[11px] text-[#7F8EA8]">
                  Texturas 4bpp/8bpp/32bpp prontas em PNG — clique em qualquer miniatura para baixar.
                </p>
              </div>
              {decoded.textures.some((t) => t.isToonRamp) && (
                <label className="flex cursor-pointer items-center gap-1.5 text-[11px] text-[#B6C2D6]">
                  <input
                    type="checkbox"
                    checked={showToonRamps}
                    onChange={(e) => setShowToonRamps(e.target.checked)}
                    className="accent-[#3B82F6]"
                  />
                  Mostrar rampas toon (64×64)
                </label>
              )}
            </div>

            {visibleTextures.length === 0 ? (
              <div className="py-16 text-center text-xs text-[#6B7A94]">
                {decoded.hasModel
                  ? 'Este arquivo não contém bloco #AMT embutido. Use o botão "Anexar .AMT" no topo para carregar as texturas separadamente.'
                  : 'Nenhuma textura #AMT encontrada.'}
              </div>
            ) : (
              <div className="mt-4 grid grid-cols-2 gap-3 sm:grid-cols-3 md:grid-cols-4">
                {visibleTextures.map((tex) => (
                  <button
                    key={tex.index}
                    type="button"
                    onClick={() => {
                      const base = decoded.sourceName.replace(/\.[^.]+$/, '');
                      downloadBlob(
                        dataUrlToBlob(tex.dataUrl),
                        `${base}_tex_${String(tex.index).padStart(2, '0')}.png`,
                      );
                    }}
                    className="group flex flex-col overflow-hidden rounded-lg border border-[#1E2636] bg-[#0B0E14] text-left transition hover:border-[#3B82F6]"
                    title={`Baixar textura #${tex.index} (${tex.width}×${tex.height} ${tex.psmLabel})`}
                  >
                    <div
                      className="flex aspect-square items-center justify-center overflow-hidden p-2"
                      style={{
                        backgroundImage:
                          'repeating-conic-gradient(#1a2130 0% 25%, #111620 0% 50%)',
                        backgroundSize: '14px 14px',
                      }}
                    >
                      <img
                        src={tex.dataUrl}
                        alt={`Textura ${tex.index}`}
                        className="max-h-full max-w-full object-contain"
                      />
                    </div>
                    <div className="flex items-center justify-between gap-1 border-t border-[#1E2636] px-2 py-1.5 text-[10px]">
                      <div className="min-w-0">
                        <div className="font-mono font-medium text-[#E6ECF5]">
                          #{tex.index} • {tex.width}×{tex.height}
                        </div>
                        <div className="truncate text-[#6B7A94]">
                          {tex.isToonRamp ? 'Toon Ramp' : tex.psmLabel}
                        </div>
                      </div>
                      <Download className="h-3 w-3 shrink-0 text-[#60A5FA] opacity-70 group-hover:opacity-100" />
                    </div>
                  </button>
                ))}
              </div>
            )}
          </div>
        </div>
      ) : (
        <div className="rounded-xl border border-dashed border-[#263248] bg-[#0D121A] px-6 py-14 text-center">
          <Sparkles className="mx-auto h-8 w-8 text-[#465670]" />
          <p className="mt-3 text-sm text-[#9AA8C0]">
            Nenhum arquivo <code className="font-mono text-[#CBD5E1]">.amb / .amo / .amt</code>{' '}
            carregado no conversor.
          </p>
          <p className="mt-1 text-xs text-[#6B7A94]">
            Clique em <strong>Abrir .AMB/.AMO/.AMT</strong> ou escolha um pacote{' '}
            <code className="font-mono">DATA_*.AFS</code> acima se a ISO já estiver carregada.
          </p>
        </div>
      )}
    </div>
  );
}
