import { useEffect, useMemo, useRef, useState, type ChangeEvent } from 'react';
import JSZip from 'jszip';
import {
  ArrowDown,
  ArrowUp,
  Binary,
  Check,
  CheckCircle2,
  ChevronLeft,
  ChevronRight,
  Cpu,
  Disc3,
  Download,
  Eye,
  FileCode2,
  FileSpreadsheet,
  FolderArchive,
  Hash,
  Music,
  PackagePlus,
  RefreshCw,
  Search,
  Undo2,
  X,
  XCircle,
} from 'lucide-react';
import { decodeAdxToWav, type DecodedAdx } from '../utils/adx.ts';
import { buildHexLines } from '../utils/afs.ts';
import { computeStreamedCrc32 } from '../utils/crc32.ts';
import { parseClientElfHeader, type ClientElfInfo } from '../utils/elf.ts';
import {
  buildPatchedIsoBlob,
  parseIso9660,
  type IsoFileEntry,
  type IsoReplacement,
  type ParsedIso,
} from '../utils/iso9660.ts';

interface IsoInspectorTabProps {
  parsedIso: ParsedIso | null;
  replacements: Map<string, IsoReplacement>;
  onIsoLoaded: (parsed: ParsedIso | null) => void;
  onReplaceFile: (path: string, replacement: IsoReplacement) => void;
  onUndoReplace: (path: string) => void;
  onOpenAfsFromIso: (entry: IsoFileEntry) => void;
}

type IsoFilter = 'all' | 'modified' | 'afs' | 'sfd' | 'irx' | 'boot';
type SortKey = 'path' | 'lba' | 'size';

const HEX_PAGE_SIZE = 256;

function formatBytes(bytes: number): string {
  if (bytes >= 1024 * 1024 * 1024) return `${(bytes / (1024 * 1024 * 1024)).toFixed(2)} GB`;
  if (bytes >= 1024 * 1024) return `${(bytes / (1024 * 1024)).toFixed(2)} MB`;
  if (bytes >= 1024) return `${(bytes / 1024).toFixed(1)} KB`;
  return `${bytes} B`;
}

function formatDuration(sec: number): string {
  const mins = Math.floor(sec / 60);
  const rem = sec % 60;
  return `${mins}:${rem.toFixed(1).padStart(4, '0')}`;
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

function isTextFile(entry: IsoFileEntry): boolean {
  return ['cnf', 'lst', 'txt', 'ini', 'xml', 'csv'].includes(entry.ext);
}

function isBootOrElf(entry: IsoFileEntry): boolean {
  return (
    entry.ext === 'cnf' ||
    entry.ext === 'lst' ||
    entry.ext === 'elf' ||
    /^SL(US|ES|PS|PM)_/i.test(entry.name)
  );
}

function getFileColorClass(entry: IsoFileEntry, isModified: boolean): string {
  if (isModified) return 'bg-emerald-400';
  if (entry.ext === 'afs') return 'bg-[#3B82F6]';
  if (entry.ext === 'sfd') return 'bg-violet-400';
  if (entry.ext === 'irx') return 'bg-amber-400';
  if (isBootOrElf(entry)) return 'bg-cyan-400';
  return 'bg-[#475569]';
}

export function IsoInspectorTab({
  parsedIso,
  replacements,
  onIsoLoaded,
  onReplaceFile,
  onUndoReplace,
  onOpenAfsFromIso,
}: IsoInspectorTabProps) {
  const isoInputRef = useRef<HTMLInputElement>(null);
  const replaceInputRef = useRef<HTMLInputElement>(null);
  const crcAbortRef = useRef<AbortController | null>(null);

  const [status, setStatus] = useState('');
  const [error, setError] = useState<string | null>(null);
  const [loading, setLoading] = useState(false);
  const [filter, setFilter] = useState<IsoFilter>('all');
  const [query, setQuery] = useState('');
  const [sortKey, setSortKey] = useState<SortKey>('path');
  const [sortDir, setSortDir] = useState<'asc' | 'desc'>('asc');

  const [replacingEntry, setReplacingEntry] = useState<IsoFileEntry | null>(null);
  const [patching, setPatching] = useState(false);
  const [zipping, setZipping] = useState(false);

  // Streamed CRC32 state
  const [crcValue, setCrcValue] = useState<string | null>(null);
  const [crcProgress, setCrcProgress] = useState<number | null>(null);

  // Hovered LBA map item
  const [hoveredMapEntry, setHoveredMapEntry] = useState<IsoFileEntry | null>(null);

  // Preview state
  const [selectedEntry, setSelectedEntry] = useState<IsoFileEntry | null>(null);
  const [previewText, setPreviewText] = useState<string | null>(null);
  const [textDraft, setTextDraft] = useState<string>('');
  const [previewBytes, setPreviewBytes] = useState<Uint8Array | null>(null);
  const [elfInfo, setElfInfo] = useState<ClientElfInfo | null>(null);
  const [decodedAdx, setDecodedAdx] = useState<DecodedAdx | null>(null);
  const [adxAudioUrl, setAdxAudioUrl] = useState<string | null>(null);
  const [hexOffset, setHexOffset] = useState(0);
  const [hexJumpInput, setHexJumpInput] = useState('0');
  const [previewLoading, setPreviewLoading] = useState(false);

  useEffect(() => {
    return () => {
      if (adxAudioUrl) URL.revokeObjectURL(adxAudioUrl);
    };
  }, [adxAudioUrl]);

  const handleOpenIso = async (e: ChangeEvent<HTMLInputElement>) => {
    const file = e.target.files?.[0];
    e.target.value = '';
    if (!file) return;

    crcAbortRef.current?.abort();
    setCrcValue(null);
    setCrcProgress(null);
    setSelectedEntry(null);
    setPreviewText(null);
    setPreviewBytes(null);
    setElfInfo(null);
    setDecodedAdx(null);
    if (adxAudioUrl) {
      URL.revokeObjectURL(adxAudioUrl);
      setAdxAudioUrl(null);
    }
    setError(null);
    setLoading(true);
    setStatus(`Lendo descritor ISO 9660 de ${file.name}…`);

    try {
      const parsed = await parseIso9660(file);
      onIsoLoaded(parsed);
      setFilter('all');
      setQuery('');
      setStatus(
        `${file.name} aberta instantaneamente: ${parsed.files.length} arquivos, ${formatBytes(file.size)}.`,
      );
    } catch (err) {
      onIsoLoaded(null);
      setStatus('');
      setError(err instanceof Error ? err.message : 'Erro ao ler ISO.');
    } finally {
      setLoading(false);
    }
  };

  const handleComputeCrc = async () => {
    if (!parsedIso) return;
    if (crcProgress !== null) {
      crcAbortRef.current?.abort();
      setCrcProgress(null);
      return;
    }
    const controller = new AbortController();
    crcAbortRef.current = controller;
    setCrcValue(null);
    setCrcProgress(0);
    setError(null);
    try {
      const hash = await computeStreamedCrc32(
        parsedIso.file,
        (ratio) => setCrcProgress(ratio),
        controller.signal,
      );
      setCrcValue(hash);
    } catch (err) {
      if (err instanceof Error && err.message !== 'Cálculo cancelado.') {
        setError(err.message);
      }
    } finally {
      setCrcProgress(null);
      crcAbortRef.current = null;
    }
  };

  const loadEntryPreview = async (entry: IsoFileEntry, offset = 0) => {
    if (!parsedIso) return;
    setSelectedEntry(entry);
    setHexOffset(offset);
    setHexJumpInput(offset.toString(16).toUpperCase());
    setPreviewLoading(true);
    setError(null);

    if (offset === 0) {
      setPreviewText(null);
      setElfInfo(null);
      setDecodedAdx(null);
      if (adxAudioUrl) {
        URL.revokeObjectURL(adxAudioUrl);
        setAdxAudioUrl(null);
      }
    }

    try {
      const rep = replacements.get(entry.path);
      const source = rep ? rep.file : parsedIso.file.slice(entry.offset, entry.offset + entry.size);
      if (source.size === 0) {
        setPreviewBytes(new Uint8Array(0));
        return;
      }

      if (offset === 0) {
        if (isTextFile(entry) && source.size <= 64 * 1024) {
          const text = await source.text();
          setPreviewText(text);
          setTextDraft(text);
        }

        // Check ELF header (SLUS_*, .IRX, .ELF) using first 64KB
        if (isBootOrElf(entry) || entry.ext === 'irx' || source.size >= 52) {
          const headCap = Math.min(source.size, 64 * 1024);
          const headBytes = new Uint8Array(await source.slice(0, headCap).arrayBuffer());
          const elf = parseClientElfHeader(headBytes);
          if (elf) setElfInfo(elf);
        }

        // Decode standalone ADX inside ISO (<= 4MB)
        if (entry.ext === 'adx' && source.size <= 4 * 1024 * 1024) {
          try {
            const adxBytes = new Uint8Array(await source.arrayBuffer());
            const decoded = decodeAdxToWav(adxBytes, 60);
            setDecodedAdx(decoded);
            setAdxAudioUrl(URL.createObjectURL(decoded.wavBlob));
          } catch {
            // Keep hex preview available if ADX isn't standard v3/v4
          }
        }
      }

      const start = Math.max(0, Math.min(offset, Math.max(0, source.size - 1)));
      const end = Math.min(source.size, start + HEX_PAGE_SIZE);
      const chunk = new Uint8Array(await source.slice(start, end).arrayBuffer());
      setPreviewBytes(chunk);
    } catch (err) {
      setError(err instanceof Error ? err.message : 'Erro ao ler entrada da ISO.');
    } finally {
      setPreviewLoading(false);
    }
  };

  const handleApplyInlineText = () => {
    if (!selectedEntry) return;
    const blob = new Blob([textDraft], { type: 'text/plain;charset=utf-8' });
    const fits = blob.size <= selectedEntry.allocatedBytes;
    onReplaceFile(selectedEntry.path, {
      file: blob,
      name: selectedEntry.name,
      size: blob.size,
      fitsInPlace: fits,
    });
    if (fits) {
      setPreviewText(textDraft);
      setError(null);
      setStatus(
        `${selectedEntry.path} editado e pronto para aplicar na ISO (${blob.size} B / ${selectedEntry.allocatedBytes} B).`,
      );
    } else {
      setError(
        `O texto editado (${blob.size} B) excedeu o espaço alocado de ${selectedEntry.path} (${selectedEntry.allocatedBytes} B).`,
      );
    }
  };

  const triggerReplace = (entry: IsoFileEntry) => {
    setReplacingEntry(entry);
    if (replaceInputRef.current) {
      replaceInputRef.current.value = '';
      replaceInputRef.current.click();
    }
  };

  const handleReplaceSelected = (e: ChangeEvent<HTMLInputElement>) => {
    const file = e.target.files?.[0];
    if (!file || !replacingEntry) return;
    const fits = file.size <= replacingEntry.allocatedBytes;
    onReplaceFile(replacingEntry.path, {
      file,
      name: file.name,
      size: file.size,
      fitsInPlace: fits,
    });
    if (fits) {
      setError(null);
      setStatus(
        `${replacingEntry.path} pronto para substituição in-place (${formatBytes(file.size)} dentro de ${formatBytes(replacingEntry.allocatedBytes)} alocados).`,
      );
    } else {
      setError(
        `Aviso: "${file.name}" (${file.size.toLocaleString('pt-BR')} B) excede o espaço alocado de ${replacingEntry.path} (${replacingEntry.allocatedBytes.toLocaleString('pt-BR')} B). Substituição in-place não é possível para preservar o LBA do PS2.`,
      );
    }
    setReplacingEntry(null);
  };

  const handleSavePatchedIso = () => {
    if (!parsedIso || replacements.size === 0) return;
    setPatching(true);
    setError(null);
    try {
      const blob = buildPatchedIsoBlob(parsedIso, replacements);
      const base = parsedIso.file.name.replace(/\.iso$/i, '');
      const outName = `${base}_mod.iso`;
      downloadBlob(blob, outName);
      setStatus(
        `ISO patcheada "${outName}" gerada com ${replacements.size} arquivo(s) atualizado(s) preservando os LBAs originais.`,
      );
    } catch (err) {
      setError(err instanceof Error ? err.message : 'Erro ao gerar ISO patcheada.');
    } finally {
      setPatching(false);
    }
  };

  const handleExportIndexCsv = () => {
    if (!parsedIso) return;
    const header = 'path,lba,offset_hex,size_bytes,allocated_bytes,ext\n';
    const rows = parsedIso.files
      .map(
        (f) =>
          `"${f.path.replace(/"/g, '""')}",${f.lba},0x${f.offset.toString(16).toUpperCase()},${f.size},${f.allocatedBytes},${f.ext}`,
      )
      .join('\n');
    const base = parsedIso.file.name.replace(/\.iso$/i, '');
    downloadBlob(new Blob([header + rows], { type: 'text/csv;charset=utf-8' }), `${base}_indice.csv`);
    setStatus(`Índice CSV exportado com ${parsedIso.files.length} arquivos.`);
  };

  const handleExportIndexJson = () => {
    if (!parsedIso) return;
    const payload = {
      isoName: parsedIso.file.name,
      isoSizeBytes: parsedIso.file.size,
      volume: parsedIso.volume,
      systemCnf: parsedIso.systemCnf,
      crc32: crcValue,
      files: parsedIso.files.map((f) => ({
        path: f.path,
        lba: f.lba,
        offset: f.offset,
        size: f.size,
        allocatedBytes: f.allocatedBytes,
      })),
    };
    const base = parsedIso.file.name.replace(/\.iso$/i, '');
    downloadBlob(
      new Blob([JSON.stringify(payload, null, 2)], { type: 'application/json' }),
      `${base}_indice.json`,
    );
    setStatus('Índice JSON exportado.');
  };

  const toggleSort = (key: SortKey) => {
    if (sortKey === key) {
      setSortDir((d) => (d === 'asc' ? 'desc' : 'asc'));
    } else {
      setSortKey(key);
      setSortDir(key === 'size' ? 'desc' : 'asc');
    }
  };

  const hasOverflow = Array.from(replacements.values()).some((r) => !r.fitsInPlace);

  const filteredFiles = useMemo(() => {
    if (!parsedIso) return [];
    const q = query.trim().toLowerCase();
    const list = parsedIso.files.filter((entry) => {
      if (filter === 'modified' && !replacements.has(entry.path)) return false;
      if (filter === 'afs' && entry.ext !== 'afs') return false;
      if (filter === 'sfd' && entry.ext !== 'sfd') return false;
      if (filter === 'irx' && entry.ext !== 'irx') return false;
      if (filter === 'boot' && !isBootOrElf(entry)) return false;
      if (q && !entry.path.toLowerCase().includes(q)) return false;
      return true;
    });

    const mult = sortDir === 'asc' ? 1 : -1;
    return list.sort((a, b) => {
      if (sortKey === 'lba') return (a.lba - b.lba) * mult;
      if (sortKey === 'size') return (a.size - b.size) * mult;
      return a.path.localeCompare(b.path) * mult;
    });
  }, [parsedIso, filter, query, replacements, sortKey, sortDir]);

  const handleDownloadFilteredZip = async () => {
    if (!parsedIso || filteredFiles.length === 0) return;
    const totalBytes = filteredFiles.reduce((acc, f) => {
      const rep = replacements.get(f.path);
      return acc + (rep ? rep.size : f.size);
    }, 0);

    if (totalBytes > 512 * 1024 * 1024) {
      setError(
        `O filtro atual soma ${formatBytes(totalBytes)} (acima do limite seguro de 512 MB para ZIP no navegador). Filtre por .IRX ou Boot/ELF, ou baixe os .AFS um a um.`,
      );
      return;
    }

    setZipping(true);
    setError(null);
    try {
      const zip = new JSZip();
      for (const entry of filteredFiles) {
        const rep = replacements.get(entry.path);
        const blob = rep ? rep.file : parsedIso.file.slice(entry.offset, entry.offset + entry.size);
        zip.file(entry.path.replace(/^\//, ''), blob);
      }
      const out = await zip.generateAsync({ type: 'blob', compression: 'STORE' });
      const base = parsedIso.file.name.replace(/\.iso$/i, '');
      downloadBlob(out, `${base}_${filter}.zip`);
      setStatus(`ZIP gerado com ${filteredFiles.length} arquivo(s) (${formatBytes(totalBytes)}).`);
    } catch (err) {
      setError(`Erro ao gerar ZIP: ${err instanceof Error ? err.message : String(err)}`);
    } finally {
      setZipping(false);
    }
  };

  // Visual LBA Disk Map (top segments covering physical sector layout)
  const lbaMapSegments = useMemo(() => {
    if (!parsedIso || parsedIso.file.size === 0) return [];
    const total = parsedIso.file.size;
    return parsedIso.files
      .filter((f) => f.size > 0)
      .sort((a, b) => a.offset - b.offset)
      .map((f) => ({
        entry: f,
        leftPct: (f.offset / total) * 100,
        widthPct: Math.max(0.35, (f.size / total) * 100),
      }))
      .slice(0, 200);
  }, [parsedIso]);

  const hexLines = useMemo(() => {
    if (!previewBytes || !selectedEntry) return [];
    return buildHexLines(previewBytes, 0, previewBytes.length).map((line, idx) => ({
      ...line,
      offset: (hexOffset + idx * 16).toString(16).toUpperCase().padStart(8, '0'),
    }));
  }, [previewBytes, selectedEntry, hexOffset]);

  const cacheStatus = useMemo(() => {
    if (!parsedIso || parsedIso.cacheList.length === 0) return null;
    const upperPaths = new Set(parsedIso.files.map((f) => f.path.toUpperCase()));
    const missing = parsedIso.cacheList.filter((p) => !upperPaths.has(p.toUpperCase()));
    return {
      present: parsedIso.cacheList.length - missing.length,
      total: parsedIso.cacheList.length,
      missing,
    };
  }, [parsedIso]);

  const handleHexJump = () => {
    if (!selectedEntry) return;
    const clean = hexJumpInput.trim().replace(/^0x/i, '');
    const parsed = Number.parseInt(clean, 16);
    if (Number.isFinite(parsed) && parsed >= 0) {
      void loadEntryPreview(selectedEntry, Math.min(parsed, Math.max(0, selectedEntry.size - 16)));
    }
  };

  const renderSortIcon = (key: SortKey) => {
    if (sortKey !== key) return null;
    return sortDir === 'asc' ? (
      <ArrowUp className="ml-1 inline h-3 w-3 text-[#60A5FA]" />
    ) : (
      <ArrowDown className="ml-1 inline h-3 w-3 text-[#60A5FA]" />
    );
  };

  return (
    <div className="space-y-6">
      <input
        ref={isoInputRef}
        type="file"
        accept=".iso,.ISO"
        onChange={handleOpenIso}
        className="hidden"
      />
      <input ref={replaceInputRef} type="file" onChange={handleReplaceSelected} className="hidden" />

      {/* Top Action Header */}
      <div className="rounded-xl border border-[#1E2636] bg-[#111620] p-5">
        <div className="flex flex-wrap items-center justify-between gap-4">
          <div className="flex items-start gap-3">
            <Disc3 className="mt-0.5 h-5 w-5 shrink-0 text-[#60A5FA]" />
            <div>
              <h2 className="text-sm font-semibold text-[#E6ECF5]">
                Inspetor &amp; Patcher de Imagem ISO PS2 (ISO 9660)
              </h2>
              <p className="mt-1 text-xs leading-relaxed text-[#8D9CB5]">
                Abra uma imagem <code className="font-mono text-[#CBD5E1]">.ISO</code> de 2–4 GB
                instantaneamente, explore o mapa físico de setores LBA, edite{' '}
                <code className="font-mono text-[#CBD5E1]">SYSTEM.CNF</code> direto no app,
                inspecione <code className="font-mono text-[#CBD5E1]">SLUS_209.98/.IRX</code>, abra{' '}
                <code className="font-mono text-[#CBD5E1]">.AFS</code> com 1 clique e gere a ISO
                modificada.
              </p>
            </div>
          </div>

          <div className="flex flex-wrap items-center gap-2">
            <button
              type="button"
              disabled={loading}
              onClick={() => isoInputRef.current?.click()}
              className="inline-flex items-center gap-1.5 rounded-lg bg-[#2563EB] px-3.5 py-2 text-xs font-medium text-white transition hover:bg-[#3B82F6] disabled:opacity-50"
            >
              <Disc3 className="h-3.5 w-3.5" />
              {loading ? 'Lendo ISO…' : 'Abrir .ISO'}
            </button>

            <button
              type="button"
              disabled={!parsedIso}
              onClick={() => void handleComputeCrc()}
              className="inline-flex items-center gap-1.5 rounded-lg border border-[#263248] bg-[#161D2B] px-3 py-2 text-xs font-medium text-[#E6ECF5] transition hover:border-[#3B82F6] disabled:opacity-40"
            >
              <Hash className="h-3.5 w-3.5" />
              {crcProgress !== null
                ? `Cancelar (${Math.round(crcProgress * 100)}%)`
                : 'CRC32'}
            </button>

            <button
              type="button"
              disabled={!parsedIso}
              onClick={handleExportIndexCsv}
              className="inline-flex items-center gap-1.5 rounded-lg border border-[#263248] bg-[#161D2B] px-3 py-2 text-xs font-medium text-[#CBD5E1] transition hover:border-[#3B82F6] disabled:opacity-40"
              title="Exportar lista de arquivos e LBAs em CSV"
            >
              <FileSpreadsheet className="h-3.5 w-3.5" />
              CSV
            </button>

            <button
              type="button"
              disabled={!parsedIso}
              onClick={handleExportIndexJson}
              className="inline-flex items-center gap-1.5 rounded-lg border border-[#263248] bg-[#161D2B] px-3 py-2 text-xs font-medium text-[#CBD5E1] transition hover:border-[#3B82F6] disabled:opacity-40"
              title="Exportar metadados e lista em JSON"
            >
              JSON
            </button>

            <button
              type="button"
              disabled={!parsedIso || replacements.size === 0 || hasOverflow || patching}
              onClick={handleSavePatchedIso}
              className="inline-flex items-center gap-1.5 rounded-lg bg-emerald-600 px-3.5 py-2 text-xs font-medium text-white transition hover:bg-emerald-500 disabled:opacity-40"
            >
              <PackagePlus className="h-3.5 w-3.5" />
              {patching ? 'Gerando ISO…' : `Salvar ISO (${replacements.size})`}
            </button>
          </div>
        </div>

        {crcProgress !== null && (
          <div className="mt-4 h-1.5 w-full overflow-hidden rounded-full bg-[#0B0E14]">
            <div
              className="h-full bg-[#3B82F6] transition-all duration-150"
              style={{ width: `${Math.round(crcProgress * 100)}%` }}
            />
          </div>
        )}

        {(status || error || crcValue) && (
          <div className="mt-4 space-y-2">
            {error && (
              <div className="rounded-lg border border-rose-500/30 bg-rose-500/10 px-4 py-2.5 text-xs text-rose-300">
                {error}
              </div>
            )}
            {status && (
              <div className="rounded-lg border border-[#1E2636] bg-[#0B0E14] px-4 py-2.5 text-xs text-[#B6C2D6]">
                {status}
              </div>
            )}
            {crcValue && (
              <div className="flex flex-wrap items-center justify-between gap-2 rounded-lg border border-emerald-500/25 bg-emerald-500/5 px-4 py-2 text-xs">
                <span className="text-emerald-200">CRC32 da ISO completa (IEEE 802.3):</span>
                <span className="font-mono font-semibold text-emerald-300">{crcValue}</span>
              </div>
            )}
          </div>
        )}
      </div>

      {parsedIso ? (
        <>
          {/* Volume metadata cards */}
          <div className="grid grid-cols-1 gap-4 sm:grid-cols-2 lg:grid-cols-4">
            <div className="rounded-xl border border-[#1E2636] bg-[#111620] p-4">
              <div className="text-[11px] uppercase tracking-wider text-[#7F8EA8]">
                Volume / Sistema
              </div>
              <div className="mt-1.5 truncate font-mono text-sm font-semibold text-[#E6ECF5]">
                {parsedIso.volume.volumeId || 'SEM RÓTULO'}
              </div>
              <div className="mt-1 text-xs text-[#6B7A94]">
                {parsedIso.volume.systemId || 'Desconhecido'} • {parsedIso.volume.creationDate}
              </div>
            </div>

            <div className="rounded-xl border border-[#1E2636] bg-[#111620] p-4">
              <div className="text-[11px] uppercase tracking-wider text-[#7F8EA8]">
                Boot (SYSTEM.CNF)
              </div>
              <div className="mt-1.5 font-mono text-sm font-semibold text-[#E6ECF5]">
                {parsedIso.systemCnf?.bootExecutable ?? 'Ausente'}
              </div>
              <div className="mt-1 text-xs text-[#6B7A94]">
                {parsedIso.systemCnf
                  ? `v${parsedIso.systemCnf.version} • ${parsedIso.systemCnf.videoMode}`
                  : 'Não encontrado na raiz'}
              </div>
            </div>

            <div className="rounded-xl border border-[#1E2636] bg-[#111620] p-4">
              <div className="text-[11px] uppercase tracking-wider text-[#7F8EA8]">
                Tamanho &amp; Setores
              </div>
              <div className="mt-1.5 font-mono text-sm font-semibold text-[#E6ECF5]">
                {formatBytes(parsedIso.file.size)}
              </div>
              <div className="mt-1 text-xs text-[#6B7A94]">
                {parsedIso.volume.volumeSpaceSectors.toLocaleString('pt-BR')} setores (
                {parsedIso.volume.logicalBlockSize} B)
              </div>
            </div>

            <div className="rounded-xl border border-[#1E2636] bg-[#111620] p-4">
              <div className="text-[11px] uppercase tracking-wider text-[#7F8EA8]">
                Arquivos / Cache
              </div>
              <div className="mt-1.5 font-mono text-sm font-semibold text-[#E6ECF5]">
                {parsedIso.files.length} arquivos
              </div>
              <div className="mt-1 text-xs text-[#6B7A94]">
                {cacheStatus ? (
                  <span
                    className="inline-flex items-center gap-1"
                    title={
                      cacheStatus.missing.length > 0
                        ? `Ausentes ou nome diferente: ${cacheStatus.missing.join(', ')}`
                        : 'Todas as entradas de cache.lst existem na ISO.'
                    }
                  >
                    {cacheStatus.present === cacheStatus.total ? (
                      <CheckCircle2 className="h-3.5 w-3.5 text-emerald-400" />
                    ) : (
                      <XCircle className="h-3.5 w-3.5 text-amber-400" />
                    )}
                    cache.lst: {cacheStatus.present}/{cacheStatus.total} presentes
                  </span>
                ) : (
                  `${parsedIso.files.filter((f) => f.ext === 'afs').length} arquivo(s) .AFS`
                )}
              </div>
            </div>
          </div>

          {/* Visual LBA Sector Map */}
          <div className="rounded-xl border border-[#1E2636] bg-[#111620] p-4">
            <div className="flex flex-wrap items-center justify-between gap-2 text-xs">
              <span className="font-medium text-[#CBD5E1]">
                Mapa Físico do Disco (Ordem de Setores LBA)
              </span>
              <div className="flex flex-wrap items-center gap-3 text-[11px] text-[#7F8EA8]">
                <span className="inline-flex items-center gap-1.5">
                  <span className="h-2.5 w-2.5 rounded-sm bg-[#3B82F6]" /> .AFS
                </span>
                <span className="inline-flex items-center gap-1.5">
                  <span className="h-2.5 w-2.5 rounded-sm bg-violet-400" /> .SFD
                </span>
                <span className="inline-flex items-center gap-1.5">
                  <span className="h-2.5 w-2.5 rounded-sm bg-amber-400" /> .IRX
                </span>
                <span className="inline-flex items-center gap-1.5">
                  <span className="h-2.5 w-2.5 rounded-sm bg-cyan-400" /> Boot/ELF
                </span>
                <span className="inline-flex items-center gap-1.5">
                  <span className="h-2.5 w-2.5 rounded-sm bg-emerald-400" /> Modificado
                </span>
              </div>
            </div>

            <div className="relative mt-3 h-7 w-full overflow-hidden rounded-lg border border-[#1E2636] bg-[#0B0E14]">
              {lbaMapSegments.map(({ entry, leftPct, widthPct }) => {
                const isModified = replacements.has(entry.path);
                return (
                  <button
                    key={entry.path}
                    type="button"
                    onMouseEnter={() => setHoveredMapEntry(entry)}
                    onMouseLeave={() => setHoveredMapEntry(null)}
                    onClick={() => void loadEntryPreview(entry, 0)}
                    style={{ left: `${leftPct}%`, width: `${widthPct}%` }}
                    className={`absolute top-0 h-full opacity-85 transition hover:opacity-100 hover:brightness-125 ${getFileColorClass(entry, isModified)}`}
                    title={`${entry.path} • LBA ${entry.lba} • ${formatBytes(entry.size)}`}
                  />
                );
              })}
            </div>

            <div className="mt-2 min-h-[16px] font-mono text-[11px] text-[#8D9CB5]">
              {hoveredMapEntry ? (
                <>
                  <span className="text-[#E6ECF5]">{hoveredMapEntry.path}</span> • LBA{' '}
                  {hoveredMapEntry.lba} • {formatBytes(hoveredMapEntry.size)}
                </>
              ) : (
                'Passe o mouse ou clique em um bloco para inspecionar o arquivo naquele setor.'
              )}
            </div>
          </div>

          {/* File browser + Preview */}
          <div
            className={`grid grid-cols-1 gap-6 ${selectedEntry ? 'xl:grid-cols-[1fr_440px]' : ''}`}
          >
            <div className="min-w-0 rounded-xl border border-[#1E2636] bg-[#111620]">
              <div className="flex flex-wrap items-center justify-between gap-3 border-b border-[#1E2636] px-5 py-4">
                <div className="flex flex-wrap items-center gap-1.5">
                  {(
                    [
                      ['all', `Todos (${parsedIso.files.length})`],
                      ...(replacements.size > 0
                        ? [['modified', `Modificados (${replacements.size})`]]
                        : []),
                      ['afs', '.AFS'],
                      ['sfd', '.SFD'],
                      ['irx', '.IRX'],
                      ['boot', 'Boot / ELF'],
                    ] as Array<[IsoFilter, string]>
                  ).map(([id, label]) => (
                    <button
                      key={id}
                      type="button"
                      onClick={() => setFilter(id)}
                      className={`rounded-md px-2.5 py-1 text-xs font-medium transition ${
                        filter === id
                          ? id === 'modified'
                            ? 'bg-emerald-600 text-white'
                            : 'bg-[#2563EB] text-white'
                          : id === 'modified'
                            ? 'bg-emerald-500/10 text-emerald-300'
                            : 'bg-[#161D2B] text-[#8D9CB5] hover:bg-[#1E283B] hover:text-white'
                      }`}
                    >
                      {label}
                    </button>
                  ))}
                </div>

                <div className="flex items-center gap-2">
                  <button
                    type="button"
                    disabled={zipping || filteredFiles.length === 0}
                    onClick={() => void handleDownloadFilteredZip()}
                    className="inline-flex items-center gap-1 rounded-lg border border-[#263248] bg-[#161D2B] px-2.5 py-1.5 text-xs font-medium text-[#CBD5E1] hover:border-[#3B82F6] disabled:opacity-40"
                    title="Baixar arquivos do filtro atual em ZIP (até 512 MB)"
                  >
                    <Download className="h-3 w-3" />
                    {zipping ? 'ZIP…' : 'ZIP filtro'}
                  </button>

                  <div className="relative w-44 sm:w-56">
                    <Search className="pointer-events-none absolute left-3 top-1/2 h-3.5 w-3.5 -translate-y-1/2 text-[#6B7A94]" />
                    <input
                      type="text"
                      value={query}
                      onChange={(e) => setQuery(e.target.value)}
                      placeholder="Buscar caminho..."
                      className="w-full rounded-lg border border-[#1E2636] bg-[#0B0E14] py-1.5 pl-8 pr-3 text-xs text-[#E6ECF5] placeholder-[#5C6A82] outline-none transition focus:border-[#2B6CF5]"
                    />
                  </div>
                </div>
              </div>

              <div className="max-h-[60vh] overflow-auto">
                <table className="w-full text-left text-xs">
                  <thead className="sticky top-0 z-10 bg-[#0D121A] text-[11px] uppercase tracking-wider text-[#7F8EA8]">
                    <tr>
                      <th className="px-4 py-2.5">
                        <button
                          type="button"
                          onClick={() => toggleSort('path')}
                          className="uppercase hover:text-white"
                        >
                          Caminho na ISO{renderSortIcon('path')}
                        </button>
                      </th>
                      <th className="px-4 py-2.5 text-right">
                        <button
                          type="button"
                          onClick={() => toggleSort('lba')}
                          className="uppercase hover:text-white"
                        >
                          LBA{renderSortIcon('lba')}
                        </button>
                      </th>
                      <th className="px-4 py-2.5 text-right">
                        <button
                          type="button"
                          onClick={() => toggleSort('size')}
                          className="uppercase hover:text-white"
                        >
                          Tamanho{renderSortIcon('size')}
                        </button>
                      </th>
                      <th className="px-4 py-2.5 text-right">Ações</th>
                    </tr>
                  </thead>
                  <tbody className="divide-y divide-[#1A2130] font-mono">
                    {filteredFiles.map((entry) => {
                      const rep = replacements.get(entry.path);
                      const isAfs = entry.ext === 'afs';
                      const isSelected = selectedEntry?.path === entry.path;
                      return (
                        <tr
                          key={entry.path}
                          className={
                            isSelected
                              ? 'bg-[#172135]'
                              : rep
                                ? rep.fitsInPlace
                                  ? 'bg-emerald-500/5 hover:bg-emerald-500/10'
                                  : 'bg-rose-500/5 hover:bg-rose-500/10'
                                : 'hover:bg-[#151C29]'
                          }
                        >
                          <td className="px-4 py-2">
                            <span className={isAfs ? 'text-[#60A5FA]' : 'text-[#E6ECF5]'}>
                              {entry.path}
                            </span>
                            {rep && (
                              <span
                                className={`ml-2 font-sans text-[10px] font-medium ${
                                  rep.fitsInPlace ? 'text-emerald-300' : 'text-rose-300'
                                }`}
                              >
                                {rep.fitsInPlace ? 'patch pronto' : 'excede LBA'}
                              </span>
                            )}
                          </td>
                          <td className="px-4 py-2 text-right text-[#7F8EA8]">{entry.lba}</td>
                          <td className="px-4 py-2 text-right text-[#CBD5E1]">
                            {rep ? (
                              <span
                                className={rep.fitsInPlace ? 'text-emerald-300' : 'text-rose-300'}
                                title={`Alocado: ${formatBytes(entry.allocatedBytes)}`}
                              >
                                {formatBytes(rep.size)}
                              </span>
                            ) : (
                              formatBytes(entry.size)
                            )}
                          </td>
                          <td className="px-4 py-2 text-right">
                            <div className="inline-flex items-center gap-1 font-sans">
                              {isAfs && (
                                <button
                                  type="button"
                                  onClick={() => onOpenAfsFromIso(entry)}
                                  className="inline-flex items-center gap-1 rounded border border-[#2563EB]/40 bg-[#1D4ED8]/20 px-2 py-1 text-[11px] font-medium text-[#93C5FD] hover:bg-[#1D4ED8]/35"
                                  title="Abrir este .AFS direto no Extrator AFS (sem copiar!)"
                                >
                                  <FolderArchive className="h-3 w-3" />
                                  AFS
                                </button>
                              )}
                              <button
                                type="button"
                                onClick={() => void loadEntryPreview(entry, 0)}
                                className="inline-flex items-center gap-1 rounded border border-[#263248] bg-[#161D2B] px-2 py-1 text-[11px] text-[#E6ECF5] hover:border-[#3B82F6]"
                                title="Ver conteúdo / ELF / ADX / hex"
                              >
                                <Eye className="h-3 w-3" />
                              </button>
                              <button
                                type="button"
                                onClick={() => triggerReplace(entry)}
                                className="inline-flex items-center rounded border border-[#263248] bg-[#161D2B] p-1 text-[#CBD5E1] hover:border-emerald-500/60 hover:text-emerald-300"
                                title="Substituir arquivo in-place"
                              >
                                <RefreshCw className="h-3 w-3" />
                              </button>
                              {rep && (
                                <button
                                  type="button"
                                  onClick={() => onUndoReplace(entry.path)}
                                  className="inline-flex items-center rounded border border-amber-500/30 bg-amber-500/10 p-1 text-amber-300"
                                  title="Desfazer substituição"
                                >
                                  <Undo2 className="h-3 w-3" />
                                </button>
                              )}
                              <button
                                type="button"
                                onClick={() => {
                                  const blob =
                                    rep?.file ??
                                    parsedIso.file.slice(entry.offset, entry.offset + entry.size);
                                  downloadBlob(blob, entry.name);
                                }}
                                className="inline-flex items-center rounded border border-[#263248] bg-[#161D2B] p-1 text-[#E6ECF5] hover:border-[#3B82F6]"
                                title="Extrair arquivo"
                              >
                                <Download className="h-3 w-3" />
                              </button>
                            </div>
                          </td>
                        </tr>
                      );
                    })}
                  </tbody>
                </table>
              </div>
            </div>

            {/* Enhanced File Preview Drawer */}
            {selectedEntry && (
              <aside className="flex max-h-[72vh] flex-col overflow-hidden rounded-xl border border-[#1E2636] bg-[#111620]">
                <div className="flex items-center justify-between gap-2 border-b border-[#1E2636] px-4 py-3">
                  <div className="min-w-0">
                    <div className="truncate font-mono text-sm font-semibold text-[#E6ECF5]">
                      {selectedEntry.name}
                    </div>
                    <div className="truncate font-mono text-[10px] text-[#7F8EA8]">
                      LBA {selectedEntry.lba} • Alocado: {formatBytes(selectedEntry.allocatedBytes)}
                    </div>
                  </div>
                  <button
                    type="button"
                    onClick={() => setSelectedEntry(null)}
                    className="rounded-md p-1 text-[#7F8EA8] hover:bg-[#192232] hover:text-white"
                  >
                    <X className="h-4 w-4" />
                  </button>
                </div>

                <div className="flex-1 space-y-4 overflow-y-auto p-4">
                  {previewLoading && <div className="text-xs text-[#7F8EA8]">Lendo setor…</div>}

                  {/* Client-side PS2 ELF / IRX Inspector */}
                  {elfInfo && (
                    <div className="space-y-2 rounded-lg border border-cyan-500/25 bg-cyan-500/5 p-3.5 text-xs">
                      <div className="flex items-center gap-2 font-semibold text-cyan-200">
                        <Cpu className="h-4 w-4" />
                        {elfInfo.eTypeLabel}
                      </div>
                      <div className="grid grid-cols-2 gap-2 font-mono text-[11px]">
                        <div>
                          <div className="text-[#7F8EA8]">CPU Alvo</div>
                          <div className="text-[#E6ECF5]">{elfInfo.eMachineLabel}</div>
                        </div>
                        <div>
                          <div className="text-[#7F8EA8]">Ponto de Entrada</div>
                          <div className="text-[#E6ECF5]">{elfInfo.eEntryHex}</div>
                        </div>
                        <div>
                          <div className="text-[#7F8EA8]">Tipo / Headers</div>
                          <div className="text-[#E6ECF5]">
                            {elfInfo.eTypeHex} ({elfInfo.programHeaders}P / {elfInfo.sectionHeaders}S)
                          </div>
                        </div>
                        <div>
                          <div className="text-[#7F8EA8]">SDK Sony</div>
                          <div className="truncate text-[#E6ECF5]">{elfInfo.sdkTag ?? '—'}</div>
                        </div>
                      </div>
                    </div>
                  )}

                  {/* Standalone ADX Audio Player inside ISO */}
                  {decodedAdx && adxAudioUrl && (
                    <div className="space-y-2.5 rounded-lg border border-violet-500/25 bg-violet-500/5 p-3.5">
                      <div className="flex items-center justify-between gap-2 text-xs font-semibold text-violet-200">
                        <span className="inline-flex items-center gap-1.5">
                          <Music className="h-4 w-4" />
                          Áudio CRI ADX v{decodedAdx.info.version}
                        </span>
                        <button
                          type="button"
                          onClick={() =>
                            downloadBlob(
                              decodedAdx.wavBlob,
                              selectedEntry.name.replace(/\.[^.]+$/, '.wav'),
                            )
                          }
                          className="rounded border border-violet-400/30 bg-violet-500/15 px-2 py-0.5 text-[11px]"
                        >
                          .WAV
                        </button>
                      </div>
                      <audio controls src={adxAudioUrl} className="w-full" />
                      <div className="flex justify-between font-mono text-[10px] text-[#B6C2D6]">
                        <span>{decodedAdx.info.sampleRate} Hz</span>
                        <span>{decodedAdx.info.channels === 2 ? 'Estéreo' : 'Mono'}</span>
                        <span>{formatDuration(decodedAdx.info.durationSec)}</span>
                      </div>
                    </div>
                  )}

                  {/* Inline Text / SYSTEM.CNF Editor */}
                  {previewText !== null && (
                    <div className="space-y-2">
                      <div className="flex items-center justify-between gap-2 text-[11px]">
                        <span className="inline-flex items-center gap-1.5 font-medium text-[#93C5FD]">
                          <FileCode2 className="h-3.5 w-3.5" />
                          Editor de texto in-place
                        </span>
                        {textDraft !== previewText && (
                          <button
                            type="button"
                            onClick={handleApplyInlineText}
                            className="inline-flex items-center gap-1 rounded bg-emerald-600 px-2.5 py-1 text-[11px] font-medium text-white hover:bg-emerald-500"
                          >
                            <Check className="h-3 w-3" />
                            Aplicar na ISO
                          </button>
                        )}
                      </div>
                      <textarea
                        value={textDraft}
                        onChange={(e) => setTextDraft(e.target.value)}
                        spellCheck={false}
                        rows={Math.min(10, Math.max(4, textDraft.split('\n').length + 1))}
                        className="w-full rounded-lg border border-[#1E2636] bg-[#0B0E14] p-3 font-mono text-xs leading-5 text-[#E6ECF5] outline-none focus:border-[#2B6CF5]"
                      />
                    </div>
                  )}

                  {/* Paginated Hex viewer with Jump-to-Offset */}
                  {previewBytes && (
                    <div className="space-y-2">
                      <div className="flex flex-wrap items-center justify-between gap-2">
                        <div className="flex items-center gap-1.5 text-[11px] text-[#8D9CB5]">
                          <Binary className="h-3.5 w-3.5 text-[#60A5FA]" />
                          <span className="font-mono">
                            0x{hexOffset.toString(16).toUpperCase()}
                          </span>
                        </div>
                        <div className="flex items-center gap-1">
                          <input
                            type="text"
                            value={hexJumpInput}
                            onChange={(e) => setHexJumpInput(e.target.value)}
                            onKeyDown={(e) => {
                              if (e.key === 'Enter') handleHexJump();
                            }}
                            placeholder="Offset hex"
                            className="w-20 rounded border border-[#263248] bg-[#0B0E14] px-1.5 py-0.5 font-mono text-[10px] text-[#E6ECF5] outline-none"
                          />
                          <button
                            type="button"
                            onClick={handleHexJump}
                            className="rounded border border-[#263248] bg-[#161D2B] px-1.5 py-0.5 text-[10px] text-[#CBD5E1] hover:border-[#3B82F6]"
                          >
                            Ir
                          </button>
                          <button
                            type="button"
                            disabled={hexOffset <= 0}
                            onClick={() =>
                              void loadEntryPreview(
                                selectedEntry,
                                Math.max(0, hexOffset - HEX_PAGE_SIZE),
                              )
                            }
                            className="rounded border border-[#263248] bg-[#161D2B] p-1 text-[#DCE6F5] disabled:opacity-35"
                          >
                            <ChevronLeft className="h-3 w-3" />
                          </button>
                          <button
                            type="button"
                            disabled={hexOffset + HEX_PAGE_SIZE >= selectedEntry.size}
                            onClick={() =>
                              void loadEntryPreview(selectedEntry, hexOffset + HEX_PAGE_SIZE)
                            }
                            className="rounded border border-[#263248] bg-[#161D2B] p-1 text-[#DCE6F5] disabled:opacity-35"
                          >
                            <ChevronRight className="h-3 w-3" />
                          </button>
                        </div>
                      </div>

                      <div className="overflow-x-auto rounded-lg border border-[#1E2636] bg-[#0B0E14] p-2.5 font-mono text-[10px] leading-5">
                        {hexLines.map((line) => (
                          <div key={line.offset} className="whitespace-pre text-[#B6C2D6]">
                            <span className="text-[#60A5FA]">{line.offset}</span>
                            {'  '}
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
        </>
      ) : (
        <div className="rounded-xl border border-dashed border-[#263248] bg-[#0D121A] px-6 py-14 text-center">
          <Disc3 className="mx-auto h-9 w-9 text-[#465670]" />
          <p className="mt-3 text-sm font-medium text-[#CBD5E1]">
            Selecione seu arquivo <code className="font-mono text-[#60A5FA]">.ISO</code> de PS2
          </p>
          <p className="mx-auto mt-1.5 max-w-lg text-xs leading-relaxed text-[#6B7A94]">
            A leitura é feita sob demanda em setores de 2048 bytes direto no navegador — nada é
            enviado, e você pode ver o mapa LBA, editar{' '}
            <code className="font-mono">SYSTEM.CNF</code>, inspecionar{' '}
            <code className="font-mono">SLUS_209.98/.IRX</code>, abrir qualquer{' '}
            <code className="font-mono">.AFS</code> com um clique e salvar a ISO modificada.
          </p>
          <button
            type="button"
            onClick={() => isoInputRef.current?.click()}
            className="mt-5 inline-flex items-center gap-1.5 rounded-lg bg-[#2563EB] px-4 py-2 text-xs font-medium text-white transition hover:bg-[#3B82F6]"
          >
            <Disc3 className="h-3.5 w-3.5" />
            Abrir imagem .ISO
          </button>
        </div>
      )}
    </div>
  );
}
