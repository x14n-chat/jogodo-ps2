import { useEffect, useState } from 'react';
import {
  ArrowRight,
  Binary,
  Check,
  ChevronLeft,
  ChevronRight,
  Copy,
  Cpu,
  Download,
  Search,
} from 'lucide-react';
import type { IrxModuleDetail, IrxModuleSummary, ModuleCategory } from '../types.ts';

import { buildHexLines } from '../utils/afs.ts';

interface ModulesTabProps {
  modules: IrxModuleSummary[];
  selectedModuleName: string;
  onSelectModule: (name: string) => void;
  localDetails?: Map<string, { detail: IrxModuleDetail; bytes: Uint8Array }> | null;
}

const CATEGORY_LABELS: Record<'all' | ModuleCategory, string> = {
  all: 'Todos',
  audio: 'Áudio',
  streaming: 'Streaming CRI',
  storage: 'Memory Card',
  input: 'Controle / SIO2',
};

const CATEGORY_COLORS: Record<ModuleCategory, string> = {
  audio: 'text-[#60A5FA] bg-[#1E3A8A]/25 border-[#2563EB]/30',
  streaming: 'text-violet-300 bg-violet-500/10 border-violet-500/25',
  storage: 'text-emerald-300 bg-emerald-500/10 border-emerald-500/25',
  input: 'text-amber-300 bg-amber-500/10 border-amber-500/25',
};

const HEX_PAGE_SIZE = 256;

function formatBytes(bytes: number): string {
  if (bytes < 1024) return `${bytes} B`;
  return `${(bytes / 1024).toFixed(1)} KB`;
}

export function ModulesTab({
  modules,
  selectedModuleName,
  onSelectModule,
  localDetails,
}: ModulesTabProps) {
  const [categoryFilter, setCategoryFilter] = useState<'all' | ModuleCategory>('all');
  const [query, setQuery] = useState('');
  const [detail, setDetail] = useState<IrxModuleDetail | null>(null);
  const [detailTab, setDetailTab] = useState<'summary' | 'sections' | 'hex' | 'strings'>('summary');
  const [hexOffset, setHexOffset] = useState(0);
  const [loading, setLoading] = useState(false);
  const [error, setError] = useState<string | null>(null);
  const [copiedHash, setCopiedHash] = useState(false);

  useEffect(() => {
    setHexOffset(0);
  }, [selectedModuleName]);

  useEffect(() => {
    if (!selectedModuleName) return;

    const localEntry = localDetails?.get(selectedModuleName);
    if (localEntry) {
      setError(null);
      setLoading(false);
      const safeOffset = Math.max(0, Math.min(hexOffset, Math.max(0, localEntry.bytes.length - 1)));
      const safeLen = Math.max(0, Math.min(HEX_PAGE_SIZE, localEntry.bytes.length - safeOffset));
      setDetail({
        ...localEntry.detail,
        hexOffset: safeOffset,
        hexLength: safeLen,
        hexLines: buildHexLines(localEntry.bytes, safeOffset, safeLen),
      });
      return;
    }

    let cancelled = false;
    setLoading(true);
    setError(null);

    fetch(
      `/api/modules/${encodeURIComponent(selectedModuleName)}?offset=${hexOffset}&length=${HEX_PAGE_SIZE}`,
    )
      .then((res) => {
        if (!res.ok) throw new Error('Falha ao ler binário IRX.');
        return res.json() as Promise<IrxModuleDetail>;
      })
      .then((payload) => {
        if (!cancelled) setDetail(payload);
      })
      .catch((err) => {
        if (!cancelled) setError(err instanceof Error ? err.message : 'Erro desconhecido.');
      })
      .finally(() => {
        if (!cancelled) setLoading(false);
      });

    return () => {
      cancelled = true;
    };
  }, [selectedModuleName, hexOffset, localDetails]);

  const handleDownloadLocal = () => {
    if (!detail) return;
    const localEntry = localDetails?.get(detail.name);
    if (!localEntry) return;
    const copy = new Uint8Array(localEntry.bytes.byteLength);
    copy.set(localEntry.bytes);
    const url = URL.createObjectURL(new Blob([copy.buffer], { type: 'application/octet-stream' }));
    const a = document.createElement('a');
    a.href = url;
    a.download = detail.name;
    a.click();
    window.setTimeout(() => URL.revokeObjectURL(url), 10000);
  };

  const filteredModules = modules.filter((mod) => {
    const matchesCat = categoryFilter === 'all' || mod.category === categoryFilter;
    const q = query.trim().toLowerCase();
    const matchesQuery =
      !q ||
      mod.name.toLowerCase().includes(q) ||
      (mod.iopName ?? '').toLowerCase().includes(q) ||
      mod.role.toLowerCase().includes(q);
    return matchesCat && matchesQuery;
  });

  const handleCopyHash = async () => {
    if (!detail) return;
    await navigator.clipboard.writeText(detail.sha256);
    setCopiedHash(true);
    setTimeout(() => setCopiedHash(false), 1800);
  };

  const canNextHex = detail ? hexOffset + HEX_PAGE_SIZE < detail.size : false;
  const canPrevHex = hexOffset > 0;

  const findModuleByBase = (baseName: string) =>
    modules.find((m) => m.baseName.toLowerCase() === baseName.toLowerCase());

  return (
    <div className="grid grid-cols-1 gap-6 xl:grid-cols-[340px_1fr]">
      {/* Left column: module list */}
      <div className="rounded-xl border border-[#1E2636] bg-[#111620] flex flex-col max-h-[calc(100vh-190px)] min-h-[420px]">
        <div className="border-b border-[#1E2636] p-4 space-y-3">
          <div className="relative">
            <Search className="pointer-events-none absolute left-3 top-1/2 h-4 w-4 -translate-y-1/2 text-[#6B7A94]" />
            <input
              type="text"
              value={query}
              onChange={(e) => setQuery(e.target.value)}
              placeholder="Filtrar módulos IRX..."
              className="w-full rounded-lg border border-[#1E2636] bg-[#0B0E14] py-2 pl-9 pr-3 text-sm text-[#E6ECF5] placeholder-[#5C6A82] outline-none transition focus:border-[#2B6CF5]"
            />
          </div>

          <div className="flex flex-wrap gap-1.5">
            {(Object.keys(CATEGORY_LABELS) as Array<'all' | ModuleCategory>).map((cat) => (
              <button
                key={cat}
                type="button"
                onClick={() => setCategoryFilter(cat)}
                className={`rounded-md px-2.5 py-1 text-xs font-medium transition ${
                  categoryFilter === cat
                    ? 'bg-[#2563EB] text-white'
                    : 'bg-[#161D2B] text-[#8D9CB5] hover:bg-[#1E283B] hover:text-[#E6ECF5]'
                }`}
              >
                {CATEGORY_LABELS[cat]}
              </button>
            ))}
          </div>
        </div>

        <div className="divide-y divide-[#1A2130] overflow-y-auto flex-1">
          {filteredModules.length === 0 ? (
            <div className="p-6 text-center text-xs text-[#6B7A94]">
              Nenhum módulo encontrado para o filtro atual.
            </div>
          ) : (
            filteredModules.map((mod) => {
              const isSelected = mod.name === selectedModuleName;
              return (
                <button
                  key={mod.name}
                  type="button"
                  onClick={() => onSelectModule(mod.name)}
                  className={`w-full px-4 py-3 text-left transition ${
                    isSelected
                      ? 'bg-[#172135] border-l-2 border-l-[#3B82F6]'
                      : 'hover:bg-[#151C29] border-l-2 border-l-transparent'
                  }`}
                >
                  <div className="flex items-center justify-between gap-2">
                    <span className="font-mono text-sm font-medium text-[#E6ECF5]">{mod.name}</span>
                    <span className="font-mono text-[11px] text-[#7F8EA8]">
                      {formatBytes(mod.size)}
                    </span>
                  </div>
                  <div className="mt-1 flex items-center justify-between gap-2">
                    <span className="truncate text-xs text-[#7F8EA8]">
                      {mod.iopName ?? mod.baseName}
                    </span>
                    <span
                      className={`shrink-0 rounded border px-1.5 py-0.5 text-[10px] font-medium ${CATEGORY_COLORS[mod.category]}`}
                    >
                      {CATEGORY_LABELS[mod.category]}
                    </span>
                  </div>
                </button>
              );
            })
          )}
        </div>
      </div>

      {/* Right column: detail inspector */}
      <div className="rounded-xl border border-[#1E2636] bg-[#111620] min-w-0">
        {error ? (
          <div className="p-8 text-sm text-rose-300">{error}</div>
        ) : !detail ? (
          <div className="p-8 text-sm text-[#7F8EA8]">Carregando cabeçalho ELF/IRX...</div>
        ) : (
          <div className="flex flex-col">
            {/* Header */}
            <div className="flex flex-wrap items-start justify-between gap-4 border-b border-[#1E2636] px-6 py-5">
              <div className="min-w-0">
                <div className="flex flex-wrap items-center gap-2.5">
                  <Cpu className="h-5 w-5 text-[#60A5FA]" />
                  <h2 className="font-mono text-xl font-semibold text-[#E6ECF5]">{detail.name}</h2>
                  {detail.iopVersion && (
                    <span className="rounded border border-[#263248] bg-[#161D2B] px-2 py-0.5 font-mono text-xs text-[#93C5FD]">
                      v{detail.iopVersion}
                    </span>
                  )}
                </div>
                <p className="mt-1.5 text-sm text-[#9AA8C0]">{detail.role}</p>
                <p className="mt-1 truncate font-mono text-xs text-[#5C6A82]">
                  {detail.relativePath}
                </p>
              </div>

              {localDetails?.has(detail.name) ? (
                <button
                  type="button"
                  onClick={handleDownloadLocal}
                  className="inline-flex shrink-0 items-center gap-1.5 rounded-lg border border-[#263248] bg-[#161D2B] px-3 py-2 text-xs font-medium text-[#E6ECF5] transition hover:border-[#3B82F6] hover:text-white"
                >
                  <Download className="h-3.5 w-3.5" />
                  Baixar .IRX ({formatBytes(detail.size)})
                </button>
              ) : (
                <a
                  href={`/api/modules/${encodeURIComponent(detail.name)}/download`}
                  className="inline-flex shrink-0 items-center gap-1.5 rounded-lg border border-[#263248] bg-[#161D2B] px-3 py-2 text-xs font-medium text-[#E6ECF5] transition hover:border-[#3B82F6] hover:text-white"
                >
                  <Download className="h-3.5 w-3.5" />
                  Baixar .IRX ({formatBytes(detail.size)})
                </a>
              )}
            </div>

            {/* Sub-tabs */}
            <div className="flex flex-wrap gap-1 border-b border-[#1E2636] px-6 pt-3">
              {[
                { id: 'summary' as const, label: 'Resumo & Dependências' },
                { id: 'sections' as const, label: `Seções ELF (${detail.sections.length})` },
                { id: 'hex' as const, label: 'Visualizador Hex' },
                { id: 'strings' as const, label: `Strings (${detail.strings.length})` },
              ].map((tab) => (
                <button
                  key={tab.id}
                  type="button"
                  onClick={() => setDetailTab(tab.id)}
                  className={`border-b-2 px-3 pb-3 pt-1 text-xs font-medium transition ${
                    detailTab === tab.id
                      ? 'border-[#3B82F6] text-[#E6ECF5]'
                      : 'border-transparent text-[#7F8EA8] hover:text-[#CBD5E1]'
                  }`}
                >
                  {tab.label}
                </button>
              ))}
            </div>

            <div className="p-6">
              {detailTab === 'summary' && (
                <div className="space-y-6">
                  {/* ELF metadata grid */}
                  <div className="grid grid-cols-1 gap-3 sm:grid-cols-2 lg:grid-cols-3">
                    <div className="rounded-lg border border-[#1E2636] bg-[#0B0E14] p-3.5">
                      <div className="text-[11px] uppercase tracking-wider text-[#6B7A94]">
                        Nome IOP (.iopmod)
                      </div>
                      <div className="mt-1 font-mono text-sm text-[#E6ECF5]">
                        {detail.iopName ?? 'Não declarado'}
                      </div>
                    </div>
                    <div className="rounded-lg border border-[#1E2636] bg-[#0B0E14] p-3.5">
                      <div className="text-[11px] uppercase tracking-wider text-[#6B7A94]">
                        Formato / Arquitetura
                      </div>
                      <div className="mt-1 font-mono text-sm text-[#E6ECF5]">
                        {detail.elfClass} • {detail.isLittleEndian ? 'Little Endian' : 'Big Endian'}
                      </div>
                    </div>
                    <div className="rounded-lg border border-[#1E2636] bg-[#0B0E14] p-3.5">
                      <div className="text-[11px] uppercase tracking-wider text-[#6B7A94]">
                        Tipo ELF (e_type)
                      </div>
                      <div className="mt-1 font-mono text-sm text-[#E6ECF5]">
                        {detail.eTypeHex} <span className="text-xs text-[#7F8EA8]">({detail.eTypeLabel})</span>
                      </div>
                    </div>
                    <div className="rounded-lg border border-[#1E2636] bg-[#0B0E14] p-3.5">
                      <div className="text-[11px] uppercase tracking-wider text-[#6B7A94]">
                        CPU Alvo (e_machine)
                      </div>
                      <div className="mt-1 font-mono text-sm text-[#E6ECF5]">
                        {detail.eMachineLabel}
                      </div>
                    </div>
                    <div className="rounded-lg border border-[#1E2636] bg-[#0B0E14] p-3.5">
                      <div className="text-[11px] uppercase tracking-wider text-[#6B7A94]">
                        Ponto de Entrada (e_entry)
                      </div>
                      <div className="mt-1 font-mono text-sm text-[#E6ECF5]">{detail.eEntryHex}</div>
                    </div>
                    <div className="rounded-lg border border-[#1E2636] bg-[#0B0E14] p-3.5">
                      <div className="text-[11px] uppercase tracking-wider text-[#6B7A94]">
                        Tag SDK Sony
                      </div>
                      <div className="mt-1 font-mono text-sm text-[#E6ECF5]">
                        {detail.sdkTag ?? '—'}
                      </div>
                    </div>
                  </div>

                  {/* SHA-256 */}
                  <div className="rounded-lg border border-[#1E2636] bg-[#0B0E14] p-3.5">
                    <div className="flex items-center justify-between gap-2">
                      <span className="text-[11px] uppercase tracking-wider text-[#6B7A94]">
                        SHA-256 Checksum (binário real)
                      </span>
                      <button
                        type="button"
                        onClick={handleCopyHash}
                        className="inline-flex items-center gap-1 text-xs text-[#60A5FA] hover:text-[#93C5FD]"
                      >
                        {copiedHash ? (
                          <>
                            <Check className="h-3.5 w-3.5 text-emerald-400" />
                            Copiado
                          </>
                        ) : (
                          <>
                            <Copy className="h-3.5 w-3.5" />
                            Copiar hash
                          </>
                        )}
                      </button>
                    </div>
                    <div className="mt-1.5 break-all font-mono text-xs text-[#B6C2D6]">
                      {detail.sha256}
                    </div>
                  </div>

                  {/* Cross-module dependencies */}
                  <div className="grid grid-cols-1 gap-4 md:grid-cols-2">
                    <div className="rounded-lg border border-[#1E2636] bg-[#0D121A] p-4">
                      <h4 className="text-xs font-semibold uppercase tracking-wider text-[#7F8EA8]">
                        Referencia / Depende de
                      </h4>
                      {detail.dependencies.length === 0 ? (
                        <p className="mt-2.5 text-xs text-[#5C6A82]">
                          Nenhuma dependência direta detectada com os demais módulos da pasta.
                        </p>
                      ) : (
                        <div className="mt-3 flex flex-wrap gap-2">
                          {detail.dependencies.map((dep) => {
                            const target = findModuleByBase(dep);
                            return (
                              <button
                                key={dep}
                                type="button"
                                onClick={() => target && onSelectModule(target.name)}
                                className="inline-flex items-center gap-1.5 rounded-md border border-[#253249] bg-[#141B29] px-2.5 py-1 font-mono text-xs text-[#93C5FD] transition hover:border-[#3B82F6] hover:text-white"
                              >
                                {dep}.irx
                                <ArrowRight className="h-3 w-3" />
                              </button>
                            );
                          })}
                        </div>
                      )}
                    </div>

                    <div className="rounded-lg border border-[#1E2636] bg-[#0D121A] p-4">
                      <h4 className="text-xs font-semibold uppercase tracking-wider text-[#7F8EA8]">
                        Utilizado por
                      </h4>
                      {detail.usedBy.length === 0 ? (
                        <p className="mt-2.5 text-xs text-[#5C6A82]">
                          Nenhum outro módulo desta pasta referencia diretamente este arquivo.
                        </p>
                      ) : (
                        <div className="mt-3 flex flex-wrap gap-2">
                          {detail.usedBy.map((user) => {
                            const target = findModuleByBase(user);
                            return (
                              <button
                                key={user}
                                type="button"
                                onClick={() => target && onSelectModule(target.name)}
                                className="inline-flex items-center gap-1.5 rounded-md border border-[#253249] bg-[#141B29] px-2.5 py-1 font-mono text-xs text-[#DCE6F5] transition hover:border-[#3B82F6] hover:text-white"
                              >
                                {user}.irx
                                <ArrowRight className="h-3 w-3" />
                              </button>
                            );
                          })}
                        </div>
                      )}
                    </div>
                  </div>
                </div>
              )}

              {detailTab === 'sections' && (
                <div className="overflow-x-auto rounded-lg border border-[#1E2636]">
                  <table className="w-full text-left text-xs">
                    <thead className="bg-[#0D121A] text-[11px] uppercase tracking-wider text-[#7F8EA8]">
                      <tr>
                        <th className="px-3.5 py-2.5">#</th>
                        <th className="px-3.5 py-2.5">Nome</th>
                        <th className="px-3.5 py-2.5">Tipo</th>
                        <th className="px-3.5 py-2.5 text-right">Offset</th>
                        <th className="px-3.5 py-2.5 text-right">Tamanho</th>
                        <th className="px-3.5 py-2.5 text-right">Endereço</th>
                      </tr>
                    </thead>
                    <tbody className="divide-y divide-[#1A2130] font-mono">
                      {detail.sections.map((sec) => (
                        <tr key={sec.index} className="hover:bg-[#151C29]">
                          <td className="px-3.5 py-2 text-[#5C6A82]">{sec.index}</td>
                          <td className="px-3.5 py-2 text-[#93C5FD]">{sec.name}</td>
                          <td className="px-3.5 py-2 text-[#B6C2D6]">{sec.typeName}</td>
                          <td className="px-3.5 py-2 text-right text-[#9AA8C0]">
                            0x{sec.offset.toString(16).toUpperCase()}
                          </td>
                          <td className="px-3.5 py-2 text-right text-[#E6ECF5]">
                            {sec.size.toLocaleString('pt-BR')} B
                          </td>
                          <td className="px-3.5 py-2 text-right text-[#7F8EA8]">
                            0x{sec.address.toString(16).toUpperCase().padStart(8, '0')}
                          </td>
                        </tr>
                      ))}
                    </tbody>
                  </table>
                </div>
              )}

              {detailTab === 'hex' && (
                <div className="space-y-3">
                  <div className="flex flex-wrap items-center justify-between gap-2">
                    <div className="flex items-center gap-2 text-xs text-[#8D9CB5]">
                      <Binary className="h-4 w-4 text-[#60A5FA]" />
                      <span className="font-mono">
                        Bytes 0x{detail.hexOffset.toString(16).toUpperCase()} – 0x
                        {(detail.hexOffset + detail.hexLength).toString(16).toUpperCase()} de 0x
                        {detail.size.toString(16).toUpperCase()}
                      </span>
                      {loading && <span className="text-[#60A5FA]">carregando...</span>}
                    </div>
                    <div className="flex items-center gap-1.5">
                      <button
                        type="button"
                        disabled={!canPrevHex}
                        onClick={() => setHexOffset((o) => Math.max(0, o - HEX_PAGE_SIZE))}
                        className="inline-flex items-center gap-1 rounded-md border border-[#263248] bg-[#161D2B] px-2.5 py-1 text-xs text-[#DCE6F5] transition hover:bg-[#1E283B] disabled:opacity-40"
                      >
                        <ChevronLeft className="h-3.5 w-3.5" />
                        Anterior
                      </button>
                      <button
                        type="button"
                        disabled={!canNextHex}
                        onClick={() => setHexOffset((o) => o + HEX_PAGE_SIZE)}
                        className="inline-flex items-center gap-1 rounded-md border border-[#263248] bg-[#161D2B] px-2.5 py-1 text-xs text-[#DCE6F5] transition hover:bg-[#1E283B] disabled:opacity-40"
                      >
                        Próximo
                        <ChevronRight className="h-3.5 w-3.5" />
                      </button>
                    </div>
                  </div>

                  <div className="overflow-x-auto rounded-lg border border-[#1E2636] bg-[#0B0E14] p-4 font-mono text-xs leading-6">
                    {detail.hexLines.map((line) => (
                      <div key={line.offset} className="grid grid-cols-[84px_1fr_144px] gap-4 whitespace-pre">
                        <span className="text-[#60A5FA]">{line.offset}</span>
                        <span className="text-[#CBD5E1]">{line.bytes.join(' ')}</span>
                        <span className="text-[#7F8EA8]">{line.ascii}</span>
                      </div>
                    ))}
                  </div>
                </div>
              )}

              {detailTab === 'strings' && (
                <div className="space-y-3">
                  <p className="text-xs text-[#7F8EA8]">
                    Primeiras {detail.strings.length} strings ASCII legíveis (mín. 5 caracteres)
                    extraídas diretamente do binário.
                  </p>
                  <div className="max-h-[420px] overflow-y-auto rounded-lg border border-[#1E2636] bg-[#0B0E14] p-3">
                    <div className="grid grid-cols-1 gap-1 sm:grid-cols-2">
                      {detail.strings.map((s, idx) => (
                        <div
                          key={`${idx}-${s}`}
                          className="truncate rounded px-2 py-1 font-mono text-xs text-[#B6C2D6] hover:bg-[#161D2B]"
                          title={s}
                        >
                          {s}
                        </div>
                      ))}
                    </div>
                  </div>
                </div>
              )}
            </div>
          </div>
        )}
      </div>
    </div>
  );
}
