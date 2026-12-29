import { useMemo, useState } from 'react';
import { Download, FolderArchive, Layers, Search, Sparkles } from 'lucide-react';
import { parseAfs, type AfsEntry, type AfsSource } from '../utils/afs.ts';
import type { IsoFileEntry, ParsedIso } from '../utils/iso9660.ts';

interface IsoScenesBarProps {
  parsedIso: ParsedIso;
  onOpenAfsFromIso: (entry: IsoFileEntry) => void;
  onConvertFromIso?: (name: string, bytes: Uint8Array) => void;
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

export function IsoScenesBar({
  parsedIso,
  onOpenAfsFromIso,
  onConvertFromIso,
}: IsoScenesBarProps) {
  const dataArchives = useMemo(
    () => parsedIso.files.filter((f) => f.ext === 'afs' && /DATA|LANG/i.test(f.name)),
    [parsedIso],
  );

  const [selectedArchive, setSelectedArchive] = useState<IsoFileEntry | null>(null);
  const [entries, setEntries] = useState<AfsEntry[]>([]);
  const [loading, setLoading] = useState(false);
  const [busyIdx, setBusyIdx] = useState<number | null>(null);
  const [error, setError] = useState<string | null>(null);
  const [extFilter, setExtFilter] = useState<'all' | 'amb' | 'amt' | 'amo' | 'other'>('all');
  const [query, setQuery] = useState('');
  const [expanded, setExpanded] = useState(false);

  const scanArchive = async (entry: IsoFileEntry) => {
    setSelectedArchive(entry);
    setExpanded(true);
    setLoading(true);
    setError(null);
    try {
      const baseSlice = parsedIso.file.slice(entry.offset, entry.offset + entry.size);
      const source: AfsSource = {
        name: entry.name,
        size: entry.size,
        isoPath: entry.path,
        slice: (s, e) => baseSlice.slice(s, e),
      };
      const parsed = await parseAfs(source);
      setEntries(parsed);
    } catch (err) {
      setError(err instanceof Error ? err.message : 'Erro ao listar entradas do AFS.');
      setEntries([]);
    } finally {
      setLoading(false);
    }
  };

  const handleConvertEntry = async (entry: AfsEntry) => {
    if (!selectedArchive || !onConvertFromIso || entry.size === 0) return;
    setBusyIdx(entry.index);
    setError(null);
    try {
      const buf = new Uint8Array(
        await parsedIso.file
          .slice(
            selectedArchive.offset + entry.offset,
            selectedArchive.offset + entry.offset + entry.size,
          )
          .arrayBuffer(),
      );
      onConvertFromIso(`${selectedArchive.name.replace(/\.afs$/i, '')}_${entry.name}`, buf);
    } catch (err) {
      setError(err instanceof Error ? err.message : 'Erro ao extrair entrada para conversão.');
    } finally {
      setBusyIdx(null);
    }
  };

  const filtered = useMemo(() => {
    const q = query.trim().toLowerCase();
    return entries.filter((e) => {
      if (extFilter === 'amb' && e.ext !== 'amb') return false;
      if (extFilter === 'amt' && e.ext !== 'amt') return false;
      if (extFilter === 'amo' && e.ext !== 'amo') return false;
      if (extFilter === 'other' && ['amb', 'amt', 'amo'].includes(e.ext)) return false;
      if (q && !e.name.toLowerCase().includes(q) && !String(e.index).includes(q)) return false;
      return true;
    });
  }, [entries, extFilter, query]);

  if (dataArchives.length === 0) return null;

  return (
    <div className="mb-4 rounded-xl border border-[#1E2636] bg-[#111620] p-4">
      <div className="flex flex-wrap items-center justify-between gap-3">
        <div className="flex items-start gap-2.5">
          <Layers className="mt-0.5 h-4 w-4 shrink-0 text-[#60A5FA]" />
          <div>
            <div className="text-xs font-semibold text-[#E6ECF5]">
              Pacotes de Personagens &amp; Cenários da ISO ({parsedIso.file.name})
            </div>
            <p className="mt-0.5 text-[11px] leading-relaxed text-[#7F8EA8]">
              Escolha um <code className="font-mono text-[#CBD5E1]">DATA_*.AFS</code> para listar{' '}
              <code className="font-mono text-[#CBD5E1]">.amb/.amo/.amt</code> e clicar em{' '}
              <strong className="text-[#93C5FD]">Converter</strong> para abrir no{' '}
              <strong className="text-[#CBD5E1]">Conversor PS2 / Estúdio 3D</strong> (ou arraste um{' '}
              <code className="font-mono text-[#CBD5E1]">.amb/.amo</code> direto no visor).
            </p>
          </div>
        </div>

        <div className="flex flex-wrap items-center gap-1.5">
          {dataArchives.map((archive) => {
            const active = selectedArchive?.path === archive.path && expanded;
            return (
              <button
                key={archive.path}
                type="button"
                onClick={() => void scanArchive(archive)}
                className={`rounded-md border px-2.5 py-1.5 font-mono text-xs transition ${
                  active
                    ? 'border-[#3B82F6] bg-[#2563EB] text-white'
                    : 'border-[#263248] bg-[#161D2B] text-[#CBD5E1] hover:border-[#3B82F6]'
                }`}
              >
                {archive.name}
              </button>
            );
          })}
          {expanded && (
            <button
              type="button"
              onClick={() => setExpanded(false)}
              className="rounded-md px-2 py-1 text-xs text-[#7F8EA8] hover:text-white"
            >
              Recolher
            </button>
          )}
        </div>
      </div>

      {expanded && (
        <div className="mt-3 space-y-2.5 border-t border-[#1E2636] pt-3">
          {loading ? (
            <div className="text-xs text-[#7F8EA8]">
              Escaneando entradas de {selectedArchive?.name} direto da ISO…
            </div>
          ) : error ? (
            <div className="text-xs text-rose-300">{error}</div>
          ) : (
            <>
              <div className="flex flex-wrap items-center justify-between gap-2">
                <div className="flex flex-wrap items-center gap-1">
                  {(
                    [
                      ['all', `Todos (${entries.length})`],
                      ['amb', '.amb'],
                      ['amt', '.amt'],
                      ['amo', '.amo'],
                      ['other', 'Outros'],
                    ] as const
                  ).map(([id, label]) => (
                    <button
                      key={id}
                      type="button"
                      onClick={() => setExtFilter(id)}
                      className={`rounded px-2 py-0.5 text-[11px] font-medium ${
                        extFilter === id
                          ? 'bg-[#2563EB] text-white'
                          : 'bg-[#161D2B] text-[#8D9CB5] hover:text-white'
                      }`}
                    >
                      {label}
                    </button>
                  ))}
                </div>

                <div className="flex items-center gap-2">
                  {selectedArchive && (
                    <button
                      type="button"
                      onClick={() => onOpenAfsFromIso(selectedArchive)}
                      className="inline-flex items-center gap-1 rounded border border-[#2563EB]/40 bg-[#1D4ED8]/20 px-2 py-1 text-[11px] font-medium text-[#93C5FD] hover:bg-[#1D4ED8]/35"
                    >
                      <FolderArchive className="h-3 w-3" />
                      Abrir no Extrator AFS
                    </button>
                  )}
                  <div className="relative w-40">
                    <Search className="pointer-events-none absolute left-2 top-1/2 h-3 w-3 -translate-y-1/2 text-[#6B7A94]" />
                    <input
                      type="text"
                      value={query}
                      onChange={(e) => setQuery(e.target.value)}
                      placeholder="Buscar índice..."
                      className="w-full rounded border border-[#1E2636] bg-[#0B0E14] py-1 pl-6 pr-2 text-[11px] text-[#E6ECF5] outline-none focus:border-[#2B6CF5]"
                    />
                  </div>
                </div>
              </div>

              <div className="grid max-h-44 grid-cols-2 gap-1.5 overflow-y-auto sm:grid-cols-3 md:grid-cols-5">
                {filtered.slice(0, 120).map((entry) => {
                  const isConvertible =
                    onConvertFromIso && ['amb', 'amo', 'amg', 'amt'].includes(entry.ext);
                  return (
                    <div
                      key={entry.index}
                      className="flex items-center justify-between gap-1 rounded border border-[#1E2636] bg-[#0B0E14] px-2 py-1 font-mono text-[11px] text-[#CBD5E1]"
                    >
                      <button
                        type="button"
                        disabled={busyIdx === entry.index}
                        onClick={() => {
                          if (isConvertible) {
                            void handleConvertEntry(entry);
                          } else if (selectedArchive && entry.size > 0) {
                            const blob = parsedIso.file.slice(
                              selectedArchive.offset + entry.offset,
                              selectedArchive.offset + entry.offset + entry.size,
                            );
                            downloadBlob(blob, entry.name);
                          }
                        }}
                        className="flex min-w-0 flex-1 items-center gap-1 text-left hover:text-white disabled:opacity-40"
                        title={
                          isConvertible
                            ? `Converter ${entry.name} (${entry.size.toLocaleString('pt-BR')} B)`
                            : `Baixar ${entry.name}`
                        }
                      >
                        {isConvertible && <Sparkles className="h-3 w-3 shrink-0 text-[#60A5FA]" />}
                        <span className="truncate">{entry.name}</span>
                      </button>
                      <button
                        type="button"
                        onClick={() => {
                          if (!selectedArchive || entry.size === 0) return;
                          const blob = parsedIso.file.slice(
                            selectedArchive.offset + entry.offset,
                            selectedArchive.offset + entry.offset + entry.size,
                          );
                          downloadBlob(blob, entry.name);
                        }}
                        className="shrink-0 rounded p-0.5 text-[#6B7A94] hover:text-white"
                        title={`Baixar bruto ${entry.name}`}
                      >
                        <Download className="h-3 w-3" />
                      </button>
                    </div>
                  );
                })}
              </div>
              {filtered.length > 120 && (
                <div className="text-[11px] text-[#6B7A94]">
                  Mostrando 120 de {filtered.length} itens — use o filtro ou clique em{' '}
                  <strong>Abrir no Extrator AFS</strong> para ver tudo.
                </div>
              )}
            </>
          )}
        </div>
      )}
    </div>
  );
}
