import { useEffect, useMemo, useRef, useState, type ChangeEvent } from 'react';
import JSZip from 'jszip';
import {
  Binary,
  ChevronLeft,
  ChevronRight,
  Download,
  Eye,
  FileArchive,
  FolderArchive,
  Music,
  PackagePlus,
  RefreshCw,
  Search,
  Sparkles,
  Undo2,
  X,
} from 'lucide-react';
import { decodeAdxToWav, type DecodedAdx } from '../utils/adx.ts';
import {
  buildHexLines,
  inspectContainer,
  parseAfs,
  repackAfs,
  type AfsEntry,
  type AfsSource,
  type ContainerInspection,
} from '../utils/afs.ts';

interface AfsState {
  file: AfsSource;
  entries: AfsEntry[];
}

interface IsoAfsOption {
  path: string;
  name: string;
  size: number;
}

interface AfsExtractorTabProps {
  externalSource?: AfsSource | null;
  onApplyToIso?: (isoPath: string, afsName: string, blob: Blob) => void;
  isoAfsOptions?: IsoAfsOption[];
  onPickIsoAfs?: (path: string) => void;
  onConvertEntry?: (name: string, bytes: Uint8Array) => void;
}

const HEX_PAGE_SIZE = 256;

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
  return `${n.toLocaleString('pt-BR')} B (${(n / 1048576).toFixed(2)} MB)`;
}

function formatDuration(sec: number): string {
  const mins = Math.floor(sec / 60);
  const rem = sec % 60;
  return `${mins}:${rem.toFixed(1).padStart(4, '0')}`;
}

export function AfsExtractorTab({
  externalSource,
  onApplyToIso,
  isoAfsOptions,
  onPickIsoAfs,
  onConvertEntry,
}: AfsExtractorTabProps) {
  const fileInputRef = useRef<HTMLInputElement>(null);
  const replaceInputRef = useRef<HTMLInputElement>(null);

  const [afsState, setAfsState] = useState<AfsState | null>(null);
  const [replacements, setReplacements] = useState<Map<number, File>>(new Map());
  const [replacingIndex, setReplacingIndex] = useState<number | null>(null);

  const [status, setStatus] = useState<string>('');
  const [error, setError] = useState<string | null>(null);
  const [zipping, setZipping] = useState(false);
  const [repacking, setRepacking] = useState(false);
  const [extFilter, setExtFilter] = useState<string>('all');
  const [query, setQuery] = useState<string>('');

  // Preview state
  const [selectedEntry, setSelectedEntry] = useState<AfsEntry | null>(null);
  const [previewBytes, setPreviewBytes] = useState<Uint8Array | null>(null);
  const [previewLoading, setPreviewLoading] = useState(false);
  const [previewError, setPreviewError] = useState<string | null>(null);
  const [hexOffset, setHexOffset] = useState(0);
  const [decodedAdx, setDecodedAdx] = useState<DecodedAdx | null>(null);
  const [adxAudioUrl, setAdxAudioUrl] = useState<string | null>(null);
  const [containerInfo, setContainerInfo] = useState<ContainerInspection | null>(null);

  useEffect(() => {
    return () => {
      if (adxAudioUrl) URL.revokeObjectURL(adxAudioUrl);
    };
  }, [adxAudioUrl]);

  const openAfsSource = async (source: AfsSource) => {
    setAfsState(null);
    setReplacements(new Map());
    setSelectedEntry(null);
    setPreviewBytes(null);
    setDecodedAdx(null);
    setContainerInfo(null);
    if (adxAudioUrl) {
      URL.revokeObjectURL(adxAudioUrl);
      setAdxAudioUrl(null);
    }
    setError(null);
    setExtFilter('all');
    setQuery('');
    setStatus(`Lendo ${source.name}…`);
    try {
      const entries = await parseAfs(source);
      const total = entries.reduce((sum, entry) => sum + entry.size, 0);
      setAfsState({ file: source, entries });
      setStatus(
        `${source.isoPath ? `[ISO] ${source.isoPath}` : source.name}: ${entries.length} entradas, ${formatBytes(total)} de conteúdo.`,
      );
    } catch (err) {
      setStatus('');
      setError(err instanceof Error ? err.message : 'Erro ao ler arquivo AFS.');
    }
  };

  useEffect(() => {
    if (externalSource) {
      void openAfsSource(externalSource);
    }
    // eslint-disable-next-line react-hooks/exhaustive-deps
  }, [externalSource]);

  const loadEntryPreview = async (
    state: AfsState,
    entry: AfsEntry,
    activeReplacements: Map<number, File>,
  ) => {
    setSelectedEntry(entry);
    setHexOffset(0);
    setPreviewError(null);
    setPreviewBytes(null);
    setDecodedAdx(null);
    setContainerInfo(null);
    if (adxAudioUrl) {
      URL.revokeObjectURL(adxAudioUrl);
      setAdxAudioUrl(null);
    }

    const source = activeReplacements.get(entry.index) ?? state.file.slice(entry.offset, entry.offset + entry.size);
    const totalSize = source.size;
    if (totalSize === 0) return;

    setPreviewLoading(true);
    try {
      // Load full entry if <= 4MB (for ADX playback / container scan), otherwise first 64KB
      const cap = totalSize <= 4 * 1024 * 1024 ? totalSize : 64 * 1024;
      const buf = new Uint8Array(await source.slice(0, cap).arrayBuffer());
      setPreviewBytes(buf);

      const container = inspectContainer(buf, entry.ext);
      setContainerInfo(container);

      if (entry.ext === 'adx') {
        try {
          const decoded = decodeAdxToWav(buf, 60);
          setDecodedAdx(decoded);
          setAdxAudioUrl(URL.createObjectURL(decoded.wavBlob));
        } catch (adxErr) {
          setPreviewError(
            adxErr instanceof Error ? adxErr.message : 'Não foi possível decodificar este ADX.',
          );
        }
      }
    } catch (err) {
      setPreviewError(err instanceof Error ? err.message : 'Erro ao ler entrada.');
    } finally {
      setPreviewLoading(false);
    }
  };

  const handleFileChange = async (e: ChangeEvent<HTMLInputElement>) => {
    const file = e.target.files?.[0];
    if (!file) return;
    await openAfsSource(file);
    e.target.value = '';
  };

  const triggerReplace = (index: number) => {
    setReplacingIndex(index);
    if (replaceInputRef.current) {
      replaceInputRef.current.value = '';
      replaceInputRef.current.click();
    }
  };

  const handleReplaceFile = (e: ChangeEvent<HTMLInputElement>) => {
    const file = e.target.files?.[0];
    if (!file || replacingIndex === null || !afsState) return;
    const next = new Map(replacements);
    next.set(replacingIndex, file);
    setReplacements(next);
    setStatus(`Entrada #${replacingIndex} substituída por "${file.name}" (${formatBytes(file.size)}). Clique em "Baixar novo .AFS" para salvar.`);
    if (selectedEntry && selectedEntry.index === replacingIndex) {
      void loadEntryPreview(afsState, selectedEntry, next);
    }
    setReplacingIndex(null);
  };

  const handleUndoReplace = (index: number) => {
    if (!afsState) return;
    const next = new Map(replacements);
    next.delete(index);
    setReplacements(next);
    setStatus(`Substituição da entrada #${index} desfeita.`);
    if (selectedEntry && selectedEntry.index === index) {
      void loadEntryPreview(afsState, selectedEntry, next);
    }
  };

  const handleRepackAfs = () => {
    if (!afsState) return;
    setRepacking(true);
    setError(null);
    try {
      const blob = repackAfs(afsState.file, afsState.entries, replacements);
      const base = afsState.file.name.replace(/\.afs$/i, '');
      const outName = replacements.size > 0 ? `${base}_mod.AFS` : `${base}_repack.AFS`;
      downloadBlob(blob, outName);
      setStatus(
        `Arquivo ${outName} gerado com ${replacements.size} entrada(s) modificada(s) e alinhamento de 2048 bytes.`,
      );
    } catch (err) {
      setError(`Erro ao reempacotar AFS: ${err instanceof Error ? err.message : String(err)}`);
    } finally {
      setRepacking(false);
    }
  };

  const handleApplyToIso = () => {
    if (!afsState || !afsState.file.isoPath || !onApplyToIso) return;
    setError(null);
    try {
      const blob = repackAfs(afsState.file, afsState.entries, replacements);
      onApplyToIso(afsState.file.isoPath, afsState.file.name, blob);
    } catch (err) {
      setError(`Erro ao preparar AFS para a ISO: ${err instanceof Error ? err.message : String(err)}`);
    }
  };

  const handleDownloadAllZip = async () => {
    if (!afsState) return;
    setZipping(true);
    setError(null);
    const prevStatus = status;
    setStatus(
      'Montando ZIP… (arquivos grandes podem consumir muita memória; se falhar, baixe um a um)',
    );
    try {
      const zip = new JSZip();
      for (const entry of afsState.entries) {
        const source = replacements.get(entry.index) ?? afsState.file.slice(entry.offset, entry.offset + entry.size);
        if (source.size > 0) {
          zip.file(entry.name, source);
        }
      }
      const blob = await zip.generateAsync({ type: 'blob', compression: 'STORE' });
      downloadBlob(blob, `${afsState.file.name.replace(/\.afs$/i, '')}.zip`);
      setStatus(prevStatus);
    } catch (err) {
      setError(`Erro ao gerar ZIP: ${err instanceof Error ? err.message : String(err)}`);
      setStatus(prevStatus);
    } finally {
      setZipping(false);
    }
  };

  const availableExts = useMemo(() => {
    if (!afsState) return [];
    const counts = new Map<string, number>();
    for (const entry of afsState.entries) {
      counts.set(entry.ext, (counts.get(entry.ext) ?? 0) + 1);
    }
    return Array.from(counts.entries()).sort((a, b) => b[1] - a[1]);
  }, [afsState]);

  const filteredEntries = useMemo(() => {
    if (!afsState) return [];
    const q = query.trim().toLowerCase();
    return afsState.entries.filter((entry) => {
      const matchesExt = extFilter === 'all' || entry.ext === extFilter;
      const matchesMod =
        extFilter !== 'modified' || replacements.has(entry.index);
      const matchesQuery =
        !q || entry.name.toLowerCase().includes(q) || String(entry.index).includes(q);
      return (extFilter === 'modified' ? matchesMod : matchesExt) && matchesQuery;
    });
  }, [afsState, extFilter, query, replacements]);

  const hexLines = useMemo(() => {
    if (!previewBytes) return [];
    return buildHexLines(previewBytes, hexOffset, HEX_PAGE_SIZE);
  }, [previewBytes, hexOffset]);

  const canPrevHex = hexOffset > 0;
  const canNextHex = previewBytes ? hexOffset + HEX_PAGE_SIZE < previewBytes.length : false;

  return (
    <div className="space-y-6">
      <input
        ref={replaceInputRef}
        type="file"
        onChange={handleReplaceFile}
        className="hidden"
      />

      {/* Top action bar */}
      <div className="rounded-xl border border-[#1E2636] bg-[#111620] p-5">
        <div className="flex flex-wrap items-center justify-between gap-4">
          <div className="flex items-start gap-3">
            <FolderArchive className="mt-0.5 h-5 w-5 shrink-0 text-[#60A5FA]" />
            <div>
              <h2 className="text-sm font-semibold text-[#E6ECF5]">
                Extrator, Inspetor e Reempacotador CRI AFS
              </h2>
              <p className="mt-1 text-xs leading-relaxed text-[#8D9CB5]">
                Abra <code className="font-mono text-[#CBD5E1]">DATA_CMN.AFS</code>,{' '}
                <code className="font-mono text-[#CBD5E1]">DATA_USA.AFS</code> ou{' '}
                <code className="font-mono text-[#CBD5E1]">ADX_USA.AFS</code> direto do computador ou
                da aba <strong className="text-[#CBD5E1]">ISO PS2</strong>, ouça áudios{' '}
                <code className="font-mono text-[#CBD5E1]">.adx</code>, substitua arquivos e
                reempacote em setores de 2048 bytes.
              </p>
            </div>
          </div>

          <div className="flex flex-wrap items-center gap-2">
            <input
              ref={fileInputRef}
              type="file"
              accept=".afs,.AFS"
              onChange={handleFileChange}
              className="hidden"
            />
            <button
              type="button"
              onClick={() => fileInputRef.current?.click()}
              className="inline-flex items-center gap-1.5 rounded-lg bg-[#2563EB] px-3.5 py-2 text-xs font-medium text-white transition hover:bg-[#3B82F6]"
            >
              <FileArchive className="h-3.5 w-3.5" />
              Abrir .AFS
            </button>
            {afsState?.file.isoPath && onApplyToIso && replacements.size > 0 && (
              <button
                type="button"
                onClick={handleApplyToIso}
                className="inline-flex items-center gap-1.5 rounded-lg bg-emerald-600 px-3.5 py-2 text-xs font-medium text-white transition hover:bg-emerald-500"
              >
                <PackagePlus className="h-3.5 w-3.5" />
                Aplicar na ISO ({replacements.size})
              </button>
            )}
            <button
              type="button"
              disabled={!afsState || repacking}
              onClick={handleRepackAfs}
              className="inline-flex items-center gap-1.5 rounded-lg border border-emerald-500/40 bg-emerald-500/10 px-3.5 py-2 text-xs font-medium text-emerald-300 transition hover:bg-emerald-500/20 disabled:opacity-40"
            >
              <PackagePlus className="h-3.5 w-3.5" />
              {repacking
                ? 'Empacotando…'
                : replacements.size > 0
                  ? `Baixar novo .AFS (${replacements.size})`
                  : 'Reempacotar .AFS'}
            </button>
            <button
              type="button"
              disabled={!afsState || zipping}
              onClick={handleDownloadAllZip}
              className="inline-flex items-center gap-1.5 rounded-lg border border-[#263248] bg-[#161D2B] px-3.5 py-2 text-xs font-medium text-[#E6ECF5] transition hover:border-[#3B82F6] disabled:opacity-45"
            >
              <Download className="h-3.5 w-3.5" />
              {zipping ? 'Gerando ZIP…' : 'Baixar .zip'}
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

        {isoAfsOptions && isoAfsOptions.length > 0 && onPickIsoAfs && (
          <div className="mt-4 border-t border-[#1E2636] pt-3">
            <div className="mb-2 text-[11px] font-medium uppercase tracking-wider text-[#7F8EA8]">
              Arquivos .AFS encontrados na ISO carregada (clique para abrir direto):
            </div>
            <div className="flex flex-wrap gap-1.5">
              {isoAfsOptions.map((opt) => {
                const isActive = afsState?.file.isoPath === opt.path;
                return (
                  <button
                    key={opt.path}
                    type="button"
                    onClick={() => onPickIsoAfs(opt.path)}
                    className={`rounded-lg border px-2.5 py-1.5 font-mono text-xs transition ${
                      isActive
                        ? 'border-[#3B82F6] bg-[#2563EB] text-white'
                        : 'border-[#263248] bg-[#161D2B] text-[#CBD5E1] hover:border-[#3B82F6] hover:text-white'
                    }`}
                  >
                    {opt.name}{' '}
                    <span className={isActive ? 'text-blue-100' : 'text-[#6B7A94]'}>
                      ({(opt.size / 1048576).toFixed(0)} MB)
                    </span>
                  </button>
                );
              })}
            </div>
          </div>
        )}
      </div>

      {afsState ? (
        <div
          className={`grid grid-cols-1 gap-6 ${selectedEntry ? 'xl:grid-cols-[1fr_430px]' : ''}`}
        >
          {/* Entries table */}
          <div className="min-w-0 rounded-xl border border-[#1E2636] bg-[#111620]">
            <div className="flex flex-wrap items-center justify-between gap-3 border-b border-[#1E2636] px-5 py-4">
              <div className="flex flex-wrap items-center gap-1.5">
                <button
                  type="button"
                  onClick={() => setExtFilter('all')}
                  className={`rounded-md px-2.5 py-1 text-xs font-medium transition ${
                    extFilter === 'all'
                      ? 'bg-[#2563EB] text-white'
                      : 'bg-[#161D2B] text-[#8D9CB5] hover:bg-[#1E283B] hover:text-white'
                  }`}
                >
                  Todos ({afsState.entries.length})
                </button>
                {replacements.size > 0 && (
                  <button
                    type="button"
                    onClick={() => setExtFilter('modified')}
                    className={`rounded-md px-2.5 py-1 text-xs font-medium transition ${
                      extFilter === 'modified'
                        ? 'bg-emerald-600 text-white'
                        : 'bg-emerald-500/10 text-emerald-300 hover:bg-emerald-500/20'
                    }`}
                  >
                    Modificados ({replacements.size})
                  </button>
                )}
                {availableExts.map(([ext, count]) => (
                  <button
                    key={ext}
                    type="button"
                    onClick={() => setExtFilter(ext)}
                    className={`rounded-md px-2.5 py-1 font-mono text-xs transition ${
                      extFilter === ext
                        ? 'bg-[#2563EB] text-white'
                        : 'bg-[#161D2B] text-[#8D9CB5] hover:bg-[#1E283B] hover:text-white'
                    }`}
                  >
                    .{ext} ({count})
                  </button>
                ))}
              </div>

              <div className="relative w-full sm:w-56">
                <Search className="pointer-events-none absolute left-3 top-1/2 h-3.5 w-3.5 -translate-y-1/2 text-[#6B7A94]" />
                <input
                  type="text"
                  value={query}
                  onChange={(e) => setQuery(e.target.value)}
                  placeholder="Buscar índice ou nome..."
                  className="w-full rounded-lg border border-[#1E2636] bg-[#0B0E14] py-1.5 pl-8 pr-3 text-xs text-[#E6ECF5] placeholder-[#5C6A82] outline-none transition focus:border-[#2B6CF5]"
                />
              </div>
            </div>

            <div className="max-h-[62vh] overflow-auto">
              <table className="w-full text-left text-xs">
                <thead className="sticky top-0 z-10 bg-[#0D121A] text-[11px] uppercase tracking-wider text-[#7F8EA8]">
                  <tr>
                    <th className="px-4 py-2.5 text-right">#</th>
                    <th className="px-4 py-2.5 text-right">Offset</th>
                    <th className="px-4 py-2.5 text-right">Tamanho</th>
                    <th className="px-4 py-2.5">Tipo</th>
                    <th className="px-4 py-2.5 text-right">Ações</th>
                  </tr>
                </thead>
                <tbody className="divide-y divide-[#1A2130] font-mono">
                  {filteredEntries.map((entry) => {
                    const replacement = replacements.get(entry.index);
                    const isSelected = selectedEntry?.index === entry.index;
                    return (
                      <tr
                        key={entry.index}
                        className={
                          isSelected
                            ? 'bg-[#172135]'
                            : replacement
                              ? 'bg-emerald-500/5 hover:bg-emerald-500/10'
                              : 'hover:bg-[#151C29]'
                        }
                      >
                        <td className="px-4 py-2 text-right text-[#7F8EA8]">{entry.index}</td>
                        <td className="px-4 py-2 text-right text-[#9AA8C0]">
                          0x{entry.offset.toString(16).toUpperCase().padStart(8, '0')}
                        </td>
                        <td className="px-4 py-2 text-right text-[#E6ECF5]">
                          {replacement ? (
                            <span className="text-emerald-300" title={`Original: ${entry.size.toLocaleString('pt-BR')} B`}>
                              {replacement.size.toLocaleString('pt-BR')} B
                            </span>
                          ) : (
                            `${entry.size.toLocaleString('pt-BR')} B`
                          )}
                        </td>
                        <td className="px-4 py-2">
                          <span className="text-[#60A5FA]">.{entry.ext}</span>
                          {replacement && (
                            <span className="ml-2 font-sans text-[10px] font-medium text-emerald-300">
                              trocado
                            </span>
                          )}
                        </td>
                        <td className="px-4 py-2 text-right">
                          <div className="inline-flex items-center gap-1 font-sans">
                            {entry.size > 0 && (
                              <button
                                type="button"
                                onClick={() => void loadEntryPreview(afsState, entry, replacements)}
                                className="inline-flex items-center gap-1 rounded border border-[#263248] bg-[#161D2B] px-2 py-1 text-[11px] font-medium text-[#E6ECF5] hover:border-[#3B82F6]"
                                title="Pré-visualizar"
                              >
                                <Eye className="h-3 w-3" />
                                Ver
                              </button>
                            )}
                            {onConvertEntry &&
                              entry.size > 0 &&
                              ['amb', 'amo', 'amg', 'amt'].includes(entry.ext) && (
                                <button
                                  type="button"
                                  onClick={() => {
                                    void (async () => {
                                      const src =
                                        replacements.get(entry.index) ??
                                        afsState.file.slice(entry.offset, entry.offset + entry.size);
                                      const buf = new Uint8Array(await src.arrayBuffer());
                                      onConvertEntry(entry.name, buf);
                                    })();
                                  }}
                                  className="inline-flex items-center gap-1 rounded border border-[#2563EB]/50 bg-[#1D4ED8]/20 px-2 py-1 text-[11px] font-medium text-[#93C5FD] hover:bg-[#1D4ED8]/35"
                                  title="Converter modelo 3D / texturas PNG"
                                >
                                  <Sparkles className="h-3 w-3" />
                                  3D
                                </button>
                              )}
                            <button
                              type="button"
                              onClick={() => triggerReplace(entry.index)}
                              className="inline-flex items-center gap-1 rounded border border-[#263248] bg-[#161D2B] px-2 py-1 text-[11px] font-medium text-[#CBD5E1] hover:border-emerald-500/60 hover:text-emerald-300"
                              title="Substituir por outro arquivo"
                            >
                              <RefreshCw className="h-3 w-3" />
                              Trocar
                            </button>
                            {replacement && (
                              <button
                                type="button"
                                onClick={() => handleUndoReplace(entry.index)}
                                className="inline-flex items-center rounded border border-amber-500/30 bg-amber-500/10 p-1 text-amber-300 hover:bg-amber-500/20"
                                title="Desfazer substituição"
                              >
                                <Undo2 className="h-3 w-3" />
                              </button>
                            )}
                            {(entry.size > 0 || replacement) && (
                              <button
                                type="button"
                                onClick={() => {
                                  const source =
                                    replacement ??
                                    afsState.file.slice(entry.offset, entry.offset + entry.size);
                                  downloadBlob(source, replacement?.name ?? entry.name);
                                }}
                                className="inline-flex items-center rounded border border-[#263248] bg-[#161D2B] p-1 text-[#E6ECF5] hover:border-[#3B82F6]"
                                title="Baixar entrada"
                              >
                                <Download className="h-3 w-3" />
                              </button>
                            )}
                          </div>
                        </td>
                      </tr>
                    );
                  })}
                </tbody>
              </table>
            </div>
          </div>

          {/* Entry Inspector / Preview Drawer */}
          {selectedEntry && (
            <aside className="flex flex-col rounded-xl border border-[#1E2636] bg-[#111620] max-h-[70vh] overflow-hidden">
              <div className="flex items-center justify-between gap-2 border-b border-[#1E2636] px-4 py-3">
                <div className="min-w-0">
                  <div className="font-mono text-sm font-semibold text-[#E6ECF5]">
                    {selectedEntry.name}
                  </div>
                  <div className="text-[11px] text-[#7F8EA8]">
                    Entrada #{selectedEntry.index}
                    {replacements.has(selectedEntry.index)
                      ? ` • Substituída por ${replacements.get(selectedEntry.index)?.name}`
                      : ''}
                  </div>
                </div>
                <button
                  type="button"
                  onClick={() => setSelectedEntry(null)}
                  className="rounded-md p-1 text-[#7F8EA8] hover:bg-[#192232] hover:text-white"
                  title="Fechar pré-visualização"
                >
                  <X className="h-4 w-4" />
                </button>
              </div>

              <div className="flex-1 space-y-4 overflow-y-auto p-4">
                {previewLoading && (
                  <div className="text-xs text-[#7F8EA8]">Lendo bytes da entrada…</div>
                )}

                {previewError && (
                  <div className="rounded-lg border border-rose-500/25 bg-rose-500/10 p-3 text-xs text-rose-300">
                    {previewError}
                  </div>
                )}

                {/* ADX Audio Preview */}
                {decodedAdx && adxAudioUrl && (
                  <div className="space-y-3 rounded-lg border border-violet-500/25 bg-violet-500/5 p-3.5">
                    <div className="flex items-center justify-between gap-2">
                      <div className="flex items-center gap-2 text-xs font-semibold text-violet-200">
                        <Music className="h-4 w-4" />
                        Áudio CRI ADX v{decodedAdx.info.version}
                      </div>
                      <button
                        type="button"
                        onClick={() =>
                          downloadBlob(
                            decodedAdx.wavBlob,
                            selectedEntry.name.replace(/\.[^.]+$/, '.wav'),
                          )
                        }
                        className="inline-flex items-center gap-1 rounded border border-violet-400/30 bg-violet-500/15 px-2 py-1 text-[11px] font-medium text-violet-200 hover:bg-violet-500/25"
                      >
                        <Download className="h-3 w-3" />
                        .WAV
                      </button>
                    </div>
                    <audio controls src={adxAudioUrl} className="w-full" />
                    <div className="grid grid-cols-3 gap-2 font-mono text-[11px] text-[#B6C2D6]">
                      <div>{decodedAdx.info.sampleRate} Hz</div>
                      <div>{decodedAdx.info.channels === 2 ? 'Estéreo' : 'Mono'}</div>
                      <div>
                        {formatDuration(decodedAdx.info.durationSec)}
                        {decodedAdx.info.loopEnabled ? ' (loop)' : ''}
                      </div>
                    </div>
                  </div>
                )}

                {/* #AMB / #AMT / #SFD Container Metadata */}
                {containerInfo && (
                  <div className="space-y-2.5 rounded-lg border border-[#1E2636] bg-[#0B0E14] p-3.5">
                    <div className="flex items-center justify-between gap-2">
                      <div className="text-xs font-semibold text-[#93C5FD]">
                        {containerInfo.formatLabel}
                      </div>
                      {onConvertEntry &&
                        ['amb', 'amo', 'amg', 'amt'].includes(selectedEntry.ext) && (
                          <button
                            type="button"
                            onClick={() => {
                              void (async () => {
                                const src =
                                  replacements.get(selectedEntry.index) ??
                                  afsState.file.slice(
                                    selectedEntry.offset,
                                    selectedEntry.offset + selectedEntry.size,
                                  );
                                const buf = new Uint8Array(await src.arrayBuffer());
                                onConvertEntry(selectedEntry.name, buf);
                              })();
                            }}
                            className="inline-flex items-center gap-1 rounded border border-emerald-500/40 bg-emerald-500/15 px-2 py-1 text-[11px] font-medium text-emerald-200 hover:bg-emerald-500/25"
                          >
                            <Sparkles className="h-3 w-3" />
                            Converter 3D/PNG
                          </button>
                        )}
                    </div>
                    <div className="space-y-1 text-xs">
                      {containerInfo.details.map((d) => (
                        <div key={d.label} className="flex justify-between gap-2">
                          <span className="text-[#7F8EA8]">{d.label}</span>
                          <span className="font-mono text-[#E6ECF5]">{d.value}</span>
                        </div>
                      ))}
                    </div>
                    {containerInfo.children.length > 0 && (
                      <div className="mt-2 border-t border-[#1E2636] pt-2">
                        <div className="mb-1.5 text-[11px] uppercase tracking-wider text-[#6B7A94]">
                          Sub-blocos detectados ({containerInfo.children.length})
                        </div>
                        <div className="max-h-40 space-y-1 overflow-y-auto font-mono text-[11px]">
                          {containerInfo.children.map((child) => (
                            <div
                              key={child.index}
                              className="flex items-center justify-between rounded bg-[#111620] px-2 py-1"
                            >
                              <span className="text-[#60A5FA]">{child.tag}</span>
                              <span className="text-[#7F8EA8]">
                                0x{child.offset.toString(16).toUpperCase()}
                              </span>
                              <span className="text-[#CBD5E1]">
                                {child.size.toLocaleString('pt-BR')} B
                              </span>
                            </div>
                          ))}
                        </div>
                      </div>
                    )}
                  </div>
                )}

                {/* Hex preview */}
                {previewBytes && (
                  <div className="space-y-2">
                    <div className="flex items-center justify-between gap-2">
                      <div className="flex items-center gap-1.5 text-[11px] text-[#8D9CB5]">
                        <Binary className="h-3.5 w-3.5 text-[#60A5FA]" />
                        <span className="font-mono">
                          0x{hexOffset.toString(16).toUpperCase()} – 0x
                          {Math.min(previewBytes.length, hexOffset + HEX_PAGE_SIZE)
                            .toString(16)
                            .toUpperCase()}
                        </span>
                      </div>
                      <div className="flex items-center gap-1">
                        <button
                          type="button"
                          disabled={!canPrevHex}
                          onClick={() => setHexOffset((o) => Math.max(0, o - HEX_PAGE_SIZE))}
                          className="rounded border border-[#263248] bg-[#161D2B] p-1 text-[#DCE6F5] disabled:opacity-35"
                        >
                          <ChevronLeft className="h-3.5 w-3.5" />
                        </button>
                        <button
                          type="button"
                          disabled={!canNextHex}
                          onClick={() => setHexOffset((o) => o + HEX_PAGE_SIZE)}
                          className="rounded border border-[#263248] bg-[#161D2B] p-1 text-[#DCE6F5] disabled:opacity-35"
                        >
                          <ChevronRight className="h-3.5 w-3.5" />
                        </button>
                      </div>
                    </div>
                    <div className="overflow-x-auto rounded-lg border border-[#1E2636] bg-[#0B0E14] p-2.5 font-mono text-[10px] leading-5">
                      {hexLines.map((line) => (
                        <div key={line.offset} className="whitespace-pre text-[#B6C2D6]">
                          <span className="mr-2 text-[#60A5FA]">{line.offset}</span>
                          <span>{line.bytes.join(' ')}</span>
                        </div>
                      ))}
                    </div>
                  </div>
                )}
              </div>
            </aside>
          )}
        </div>
      ) : (
        <div className="rounded-xl border border-dashed border-[#263248] bg-[#0D121A] px-6 py-12 text-center">
          <FileArchive className="mx-auto h-8 w-8 text-[#465670]" />
          <p className="mt-3 text-sm text-[#9AA8C0]">
            Nenhum arquivo <code className="font-mono text-[#CBD5E1]">.AFS</code> selecionado ainda.
          </p>
          <p className="mt-1 text-xs text-[#6B7A94]">
            Após abrir, clique em <strong>Ver</strong> para ouvir áudios{' '}
            <code className="font-mono">.adx</code> ou inspecionar blocos{' '}
            <code className="font-mono">#AMB/#AMT</code>, e em <strong>Trocar</strong> para
            substituir e gerar um novo <code className="font-mono">.AFS</code>.
          </p>
        </div>
      )}
    </div>
  );
}
