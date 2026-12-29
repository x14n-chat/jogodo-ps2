import { useRef, useState, type ChangeEvent } from 'react';
import {
  Check,
  CheckCircle2,
  Copy,
  FileArchive,
  Film,
  FolderSearch,
  ShieldBan,
  XCircle,
} from 'lucide-react';
import type { DiscOverviewResponse } from '../types.ts';

interface CacheTabProps {
  data: DiscOverviewResponse;
  isoFilePaths?: string[] | null;
}

export function CacheTab({ data, isoFilePaths }: CacheTabProps) {
  const [kindFilter, setKindFilter] = useState<'all' | 'archive' | 'video'>('all');
  const [copiedCache, setCopiedCache] = useState(false);
  const [localFiles, setLocalFiles] = useState<string[]>([]);
  const fileInputRef = useRef<HTMLInputElement>(null);

  const filtered = data.cacheEntries.filter(
    (entry) => kindFilter === 'all' || entry.kind === kindFilter,
  );

  const expectedNames = [
    data.systemCnf.bootExecutable,
    ...data.cacheEntries.map((c) => c.filename),
  ];

  const hasIso = Boolean(isoFilePaths && isoFilePaths.length > 0);
  const isoUpperNames = new Set((isoFilePaths ?? []).map((p) => (p.split('/').pop() ?? p).toUpperCase()));
  const localLowerSet = new Set(localFiles.map((f) => f.toLowerCase()));
  const activeCheck = localFiles.length > 0 || hasIso;

  const isPresent = (filename: string) => {
    if (localFiles.length > 0) return localLowerSet.has(filename.toLowerCase());
    if (hasIso) return isoUpperNames.has(filename.toUpperCase());
    return false;
  };

  const findTypoAlias = (filename: string): string | null => {
    if (!hasIso) return null;
    if (filename.toUpperCase() === 'DZ2OPEU.SFD' && isoUpperNames.has('DBZ2OPEU.SFD')) {
      return 'DBZ2OPEU.SFD';
    }
    if (filename.toUpperCase() === 'DZ2OPUS.SFD' && isoUpperNames.has('DBZ2OPUS.SFD')) {
      return 'DBZ2OPUS.SFD';
    }
    return null;
  };

  const matchedCount = expectedNames.filter((name) => isPresent(name)).length;

  const handleCopyCache = async () => {
    const text = data.cacheEntries.map((c) => c.path).join('\n');
    await navigator.clipboard.writeText(text);
    setCopiedCache(true);
    setTimeout(() => setCopiedCache(false), 1800);
  };

  const handleLocalCheck = (e: ChangeEvent<HTMLInputElement>) => {
    const files = Array.from(e.target.files ?? []).map((f) => f.name);
    setLocalFiles(files);
  };

  return (
    <div className="space-y-6">
      {/* Local backup checker */}
      <div className="rounded-xl border border-[#1E2636] bg-[#111620] p-5">
        <div className="flex flex-wrap items-center justify-between gap-4">
          <div className="flex items-start gap-3">
            <FolderSearch className="mt-0.5 h-5 w-5 shrink-0 text-[#60A5FA]" />
            <div>
              <h2 className="text-sm font-semibold text-[#E6ECF5]">
                {hasIso && localFiles.length === 0
                  ? 'Conferência automática da ISO carregada'
                  : 'Verificador Local de Arquivos do Disco'}
              </h2>
              <p className="mt-1 text-xs leading-relaxed text-[#8D9CB5]">
                {hasIso && localFiles.length === 0 ? (
                  <>
                    Comparando automaticamente os arquivos dentro da sua{' '}
                    <strong className="text-[#CBD5E1]">.ISO</strong> com{' '}
                    <code className="font-mono text-[#CBD5E1]">{data.systemCnf.bootExecutable}</code>{' '}
                    e as {data.cacheEntries.length} entradas de{' '}
                    <code className="font-mono text-[#CBD5E1]">cache.lst</code>.
                  </>
                ) : (
                  <>
                    Selecione arquivos do seu backup legal local para conferir se os nomes
                    correspondem a{' '}
                    <code className="font-mono text-[#CBD5E1]">{data.systemCnf.bootExecutable}</code>{' '}
                    e às {data.cacheEntries.length} entradas de{' '}
                    <code className="font-mono text-[#CBD5E1]">cache.lst</code>.
                  </>
                )}
              </p>
            </div>
          </div>

          <div className="flex items-center gap-2">
            <input
              ref={fileInputRef}
              type="file"
              multiple
              onChange={handleLocalCheck}
              className="hidden"
            />
            {localFiles.length > 0 && (
              <button
                type="button"
                onClick={() => {
                  setLocalFiles([]);
                  if (fileInputRef.current) fileInputRef.current.value = '';
                }}
                className="rounded-lg border border-[#263248] bg-[#161D2B] px-3 py-2 text-xs font-medium text-[#9AA8C0] transition hover:text-white"
              >
                Limpar
              </button>
            )}
            <button
              type="button"
              onClick={() => fileInputRef.current?.click()}
              className="inline-flex items-center gap-1.5 rounded-lg bg-[#2563EB] px-3.5 py-2 text-xs font-medium text-white transition hover:bg-[#3B82F6]"
            >
              <FolderSearch className="h-3.5 w-3.5" />
              Selecionar Arquivos
            </button>
          </div>
        </div>

        {activeCheck && (
          <div className="mt-4 flex flex-wrap items-center justify-between gap-2 rounded-lg border border-[#1E2636] bg-[#0B0E14] px-4 py-2.5 text-xs">
            <span className="text-[#B6C2D6]">
              {localFiles.length > 0
                ? `${localFiles.length} arquivo(s) verificado(s) localmente.`
                : `${isoFilePaths?.length ?? 0} arquivo(s) lidos diretamente da ISO ativa.`}
            </span>
            <span className="font-mono font-semibold text-[#60A5FA]">
              {matchedCount} / {expectedNames.length} esperados com nome exato
            </span>
          </div>
        )}
      </div>

      {/* cache.lst table & .gitignore rules */}
      <div className="grid grid-cols-1 gap-6 lg:grid-cols-3">
        <section className="rounded-xl border border-[#1E2636] bg-[#111620] lg:col-span-2">
          <div className="flex flex-wrap items-center justify-between gap-3 border-b border-[#1E2636] px-5 py-4">
            <div>
              <h3 className="text-sm font-semibold text-[#E6ECF5]">cache.lst</h3>
              <p className="text-xs text-[#7F8EA8]">
                {data.cacheEntries.length} caminhos de recursos referenciados pelo disco
              </p>
            </div>
            <div className="flex items-center gap-2">
              <div className="flex rounded-lg border border-[#1E2636] bg-[#0B0E14] p-0.5 text-xs">
                {[
                  { id: 'all' as const, label: 'Todos' },
                  { id: 'archive' as const, label: '.AFS' },
                  { id: 'video' as const, label: '.SFD' },
                ].map((opt) => (
                  <button
                    key={opt.id}
                    type="button"
                    onClick={() => setKindFilter(opt.id)}
                    className={`rounded-md px-2.5 py-1 font-medium transition ${
                      kindFilter === opt.id
                        ? 'bg-[#2563EB] text-white'
                        : 'text-[#8D9CB5] hover:text-white'
                    }`}
                  >
                    {opt.label}
                  </button>
                ))}
              </div>
              <button
                type="button"
                onClick={handleCopyCache}
                className="inline-flex items-center gap-1.5 rounded-lg border border-[#263248] bg-[#161D2B] px-2.5 py-1.5 text-xs font-medium text-[#B6C2D6] transition hover:text-white"
              >
                {copiedCache ? <Check className="h-3.5 w-3.5 text-emerald-400" /> : <Copy className="h-3.5 w-3.5" />}
                {copiedCache ? 'Copiado' : 'Copiar lista'}
              </button>
            </div>
          </div>

          <div className="divide-y divide-[#1A2130]">
            {filtered.map((entry) => {
              const present = activeCheck && isPresent(entry.filename);
              const alias = !present ? findTypoAlias(entry.filename) : null;
              return (
                <div
                  key={entry.path}
                  className="flex items-start justify-between gap-4 px-5 py-3.5 hover:bg-[#151C29]"
                >
                  <div className="flex min-w-0 items-start gap-3">
                    {entry.kind === 'archive' ? (
                      <FileArchive className="mt-0.5 h-4 w-4 shrink-0 text-[#60A5FA]" />
                    ) : (
                      <Film className="mt-0.5 h-4 w-4 shrink-0 text-violet-400" />
                    )}
                    <div className="min-w-0">
                      <div className="font-mono text-sm text-[#E6ECF5]">{entry.path}</div>
                      <div className="mt-0.5 text-xs text-[#7F8EA8]">{entry.description}</div>
                    </div>
                  </div>
                  <div className="shrink-0">
                    {activeCheck ? (
                      present ? (
                        <span className="inline-flex items-center gap-1 text-xs font-medium text-emerald-400">
                          <CheckCircle2 className="h-3.5 w-3.5" />
                          {hasIso && localFiles.length === 0 ? 'Na ISO' : 'Local'}
                        </span>
                      ) : alias ? (
                        <span
                          className="inline-flex items-center gap-1 text-xs font-medium text-amber-300"
                          title={`No disco real esse arquivo se chama ${alias}`}
                        >
                          <CheckCircle2 className="h-3.5 w-3.5" />
                          {alias}
                        </span>
                      ) : (
                        <span className="inline-flex items-center gap-1 text-xs font-medium text-rose-400">
                          <XCircle className="h-3.5 w-3.5" />
                          Faltando
                        </span>
                      )
                    ) : (
                      <span className="rounded border border-amber-500/25 bg-amber-500/10 px-2 py-0.5 font-mono text-[10px] text-amber-300">
                        ignorado
                      </span>
                    )}
                  </div>
                </div>
              );
            })}
          </div>
        </section>

        {/* .gitignore */}
        <section className="rounded-xl border border-[#1E2636] bg-[#111620]">
          <div className="flex items-center gap-2.5 border-b border-[#1E2636] px-5 py-4">
            <ShieldBan className="h-4 w-4 text-amber-400" />
            <div>
              <h3 className="text-sm font-semibold text-[#E6ECF5]">.gitignore</h3>
              <p className="text-xs text-[#7F8EA8]">Bloqueios de arquivos grandes</p>
            </div>
          </div>
          <div className="p-4">
            <pre className="overflow-x-auto rounded-lg border border-[#1E2636] bg-[#0B0E14] p-4 font-mono text-xs leading-6">
              {data.gitignoreRules.map((rule, idx) => {
                if (rule.comment) {
                  return (
                    <div key={idx} className="text-[#5C6A82]">
                      {rule.raw}
                    </div>
                  );
                }
                if (!rule.pattern) {
                  return <div key={idx}>&nbsp;</div>;
                }
                return (
                  <div key={idx} className="text-amber-300">
                    {rule.pattern}
                  </div>
                );
              })}
            </pre>
          </div>
        </section>
      </div>
    </div>
  );
}
