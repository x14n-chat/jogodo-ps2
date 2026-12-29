import { useState } from 'react';
import {
  AlertTriangle,
  Check,
  Copy,
  Disc3,
  Download,
  FileCode2,
  FolderGit2,
  RotateCcw,
} from 'lucide-react';
import type { DiscOverviewResponse } from '../types.ts';

interface OverviewTabProps {
  data: DiscOverviewResponse;
  onSelectModule: (name: string) => void;
}

function formatBytes(bytes: number): string {
  if (bytes < 1024) return `${bytes} B`;
  return `${(bytes / 1024).toFixed(1)} KB`;
}

export function OverviewTab({ data, onSelectModule }: OverviewTabProps) {
  const [cnfDraft, setCnfDraft] = useState(data.systemCnf.raw);
  const [copiedCnf, setCopiedCnf] = useState(false);

  const parsedLines = cnfDraft
    .split(/\r?\n/)
    .map((l) => l.trim())
    .filter(Boolean);

  const cnfMap = new Map<string, string>();
  for (const line of parsedLines) {
    const idx = line.indexOf('=');
    if (idx > -1) {
      cnfMap.set(line.slice(0, idx).trim().toUpperCase(), line.slice(idx + 1).trim());
    }
  }

  const validationIssues: string[] = [];
  const bootVal = cnfMap.get('BOOT2');
  const verVal = cnfMap.get('VER');
  const vmodeVal = cnfMap.get('VMODE');

  if (!bootVal) {
    validationIssues.push('Chave obrigatória BOOT2 ausente.');
  } else if (!/^cdrom0:\\[A-Za-z0-9_.-]+;\d+$/.test(bootVal)) {
    validationIssues.push('BOOT2 deve seguir o formato cdrom0:\\SLUS_209.98;1.');
  }
  if (!verVal) {
    validationIssues.push('Chave VER ausente (ex.: 1.00).');
  }
  if (!vmodeVal || (vmodeVal !== 'NTSC' && vmodeVal !== 'PAL')) {
    validationIssues.push('VMODE deve ser NTSC ou PAL.');
  }

  const handleCopy = async () => {
    await navigator.clipboard.writeText(cnfDraft);
    setCopiedCnf(true);
    setTimeout(() => setCopiedCnf(false), 1800);
  };

  const handleDownloadCnf = () => {
    const blob = new Blob([cnfDraft.endsWith('\n') ? cnfDraft : `${cnfDraft}\n`], {
      type: 'text/plain;charset=utf-8',
    });
    const url = URL.createObjectURL(blob);
    const a = document.createElement('a');
    a.href = url;
    a.download = 'SYSTEM.CNF';
    a.click();
    URL.revokeObjectURL(url);
  };

  const archiveCount = data.cacheEntries.filter((c) => c.kind === 'archive').length;
  const videoCount = data.cacheEntries.filter((c) => c.kind === 'video').length;

  return (
    <div className="space-y-6">
      {/* Compact metrics strip */}
      <div className="grid grid-cols-1 gap-4 sm:grid-cols-2 lg:grid-cols-4">
        <div className="rounded-xl border border-[#1E2636] bg-[#111620] p-4">
          <div className="text-xs font-medium uppercase tracking-wider text-[#7F8EA8]">
            Executável de Boot
          </div>
          <div className="mt-2 font-mono text-lg font-semibold text-[#E6ECF5]">
            {data.systemCnf.bootExecutable}
          </div>
          <div className="mt-1 text-xs text-[#6B7A94]">Referenciado em SYSTEM.CNF</div>
        </div>

        <div className="rounded-xl border border-[#1E2636] bg-[#111620] p-4">
          <div className="text-xs font-medium uppercase tracking-wider text-[#7F8EA8]">
            Região / Vídeo
          </div>
          <div className="mt-2 font-mono text-lg font-semibold text-[#E6ECF5]">
            {data.systemCnf.videoMode}
          </div>
          <div className="mt-1 text-xs text-[#6B7A94]">Versão {data.systemCnf.version} • {data.regionLabel}</div>
        </div>

        <div className="rounded-xl border border-[#1E2636] bg-[#111620] p-4">
          <div className="text-xs font-medium uppercase tracking-wider text-[#7F8EA8]">
            Módulos IRX Presentes
          </div>
          <div className="mt-2 font-mono text-lg font-semibold text-[#E6ECF5]">
            {data.modules.length} arquivos
          </div>
          <div className="mt-1 text-xs text-[#6B7A94]">{formatBytes(data.totalModuleBytes)} no total</div>
        </div>

        <div className="rounded-xl border border-[#1E2636] bg-[#111620] p-4">
          <div className="text-xs font-medium uppercase tracking-wider text-[#7F8EA8]">
            Entradas em cache.lst
          </div>
          <div className="mt-2 font-mono text-lg font-semibold text-[#E6ECF5]">
            {data.cacheEntries.length} itens
          </div>
          <div className="mt-1 text-xs text-[#6B7A94]">
            {archiveCount} arquivos .AFS • {videoCount} vídeos .SFD
          </div>
        </div>
      </div>

      {/* Notice about excluded game assets */}
      <div className="rounded-xl border border-amber-500/25 bg-amber-500/5 p-5">
        <div className="flex items-start gap-3">
          <AlertTriangle className="mt-0.5 h-5 w-5 shrink-0 text-amber-400" />
          <div className="min-w-0 flex-1">
            <h2 className="text-sm font-semibold text-amber-200">
              Este repositório contém apenas arquivos auxiliares e configuração do disco PS2
            </h2>
            <p className="mt-1 text-sm leading-relaxed text-[#B6C2D6]">
              Não há código-fonte executável ou emulador neste repositório. O jogo{' '}
              <span className="font-medium text-[#E6ECF5]">{data.discTitle}</span> não pode ser
              executado diretamente no navegador porque os arquivos principais estão ausentes e
              bloqueados pelo <code className="font-mono text-xs text-amber-200">.gitignore</code>.
            </p>
            <div className="mt-4 grid grid-cols-1 gap-2.5 md:grid-cols-2">
              {data.missingAssets.map((item) => (
                <div
                  key={item.name}
                  className="rounded-lg border border-amber-500/15 bg-[#0B0E14]/70 px-3.5 py-2.5"
                >
                  <div className="font-mono text-xs font-medium text-amber-200">{item.name}</div>
                  <div className="mt-0.5 text-xs text-[#8D9CB5]">{item.reason}</div>
                </div>
              ))}
            </div>
          </div>
        </div>
      </div>

      {/* SYSTEM.CNF inspector & validator */}
      <div className="grid grid-cols-1 gap-6 lg:grid-cols-5">
        <section className="rounded-xl border border-[#1E2636] bg-[#111620] lg:col-span-3">
          <div className="flex flex-wrap items-center justify-between gap-3 border-b border-[#1E2636] px-5 py-4">
            <div className="flex items-center gap-2.5">
              <FileCode2 className="h-4 w-4 text-[#60A5FA]" />
              <div>
                <h3 className="text-sm font-semibold text-[#E6ECF5]">SYSTEM.CNF</h3>
                <p className="text-xs text-[#7F8EA8]">Configuração de boot e validador de sintaxe</p>
              </div>
            </div>
            <div className="flex items-center gap-2">
              {cnfDraft !== data.systemCnf.raw && (
                <button
                  type="button"
                  onClick={() => setCnfDraft(data.systemCnf.raw)}
                  className="inline-flex items-center gap-1.5 rounded-lg border border-[#263248] bg-[#161D2B] px-2.5 py-1.5 text-xs font-medium text-[#B6C2D6] transition hover:border-[#384A69] hover:text-white"
                >
                  <RotateCcw className="h-3.5 w-3.5" />
                  Restaurar
                </button>
              )}
              <button
                type="button"
                onClick={handleCopy}
                className="inline-flex items-center gap-1.5 rounded-lg border border-[#263248] bg-[#161D2B] px-2.5 py-1.5 text-xs font-medium text-[#B6C2D6] transition hover:border-[#384A69] hover:text-white"
              >
                {copiedCnf ? <Check className="h-3.5 w-3.5 text-emerald-400" /> : <Copy className="h-3.5 w-3.5" />}
                {copiedCnf ? 'Copiado' : 'Copiar'}
              </button>
              <button
                type="button"
                onClick={handleDownloadCnf}
                className="inline-flex items-center gap-1.5 rounded-lg bg-[#2563EB] px-3 py-1.5 text-xs font-medium text-white transition hover:bg-[#3B82F6]"
              >
                <Download className="h-3.5 w-3.5" />
                Baixar .CNF
              </button>
            </div>
          </div>

          <div className="p-5 space-y-4">
            <textarea
              value={cnfDraft}
              onChange={(e) => setCnfDraft(e.target.value)}
              spellCheck={false}
              rows={4}
              className="w-full rounded-lg border border-[#1E2636] bg-[#0B0E14] px-4 py-3 font-mono text-sm leading-6 text-[#DCE6F5] outline-none transition focus:border-[#2B6CF5]"
            />

            {validationIssues.length === 0 ? (
              <div className="flex items-center gap-2 rounded-lg border border-emerald-500/20 bg-emerald-500/5 px-3.5 py-2.5 text-xs text-emerald-300">
                <Check className="h-4 w-4 shrink-0" />
                Sintaxe válida para inicialização em console/emulador PS2 ({bootVal}).
              </div>
            ) : (
              <div className="space-y-1.5 rounded-lg border border-rose-500/25 bg-rose-500/5 px-3.5 py-2.5 text-xs text-rose-300">
                {validationIssues.map((issue) => (
                  <div key={issue}>• {issue}</div>
                ))}
              </div>
            )}

            <div className="divide-y divide-[#1E2636] rounded-lg border border-[#1E2636] bg-[#0D121A]">
              {data.systemCnf.entries.map((entry) => (
                <div key={entry.key} className="grid grid-cols-1 gap-1 px-4 py-3 sm:grid-cols-[120px_1fr]">
                  <div className="font-mono text-xs font-semibold text-[#60A5FA]">{entry.key}</div>
                  <div>
                    <div className="font-mono text-xs text-[#E6ECF5]">{entry.value}</div>
                    <div className="mt-0.5 text-xs text-[#7F8EA8]">{entry.description}</div>
                  </div>
                </div>
              ))}
            </div>
          </div>
        </section>

        {/* Repository layout */}
        <section className="rounded-xl border border-[#1E2636] bg-[#111620] lg:col-span-2">
          <div className="flex items-center gap-2.5 border-b border-[#1E2636] px-5 py-4">
            <FolderGit2 className="h-4 w-4 text-[#60A5FA]" />
            <div>
              <h3 className="text-sm font-semibold text-[#E6ECF5]">Arquivos do Repositório</h3>
              <p className="text-xs text-[#7F8EA8] font-mono">{data.repoName}</p>
            </div>
          </div>

          <div className="p-5">
            <div className="space-y-2 font-mono text-xs">
              <div className="flex items-center justify-between text-[#9AA8C0]">
                <span>README.md</span>
                <span className="text-[#5C6A82]">doc</span>
              </div>
              <div className="flex items-center justify-between text-[#9AA8C0]">
                <span>.gitignore</span>
                <span className="text-[#5C6A82]">regras</span>
              </div>
              <div className="pt-2 text-[#60A5FA]">
                <Disc3 className="mr-1.5 inline h-3.5 w-3.5" />
                {data.discFolder}/
              </div>
              <div className="ml-4 space-y-1.5 border-l border-[#1E2636] pl-3">
                <div className="flex items-center justify-between text-[#DCE6F5]">
                  <span>SYSTEM.CNF</span>
                  <span className="text-emerald-400">boot</span>
                </div>
                <div className="flex items-center justify-between text-[#DCE6F5]">
                  <span>cache.lst</span>
                  <span className="text-emerald-400">índice</span>
                </div>
                <div className="pt-1 text-[#9AA8C0]">MODULES/</div>
                <div className="ml-3 grid grid-cols-1 gap-1 border-l border-[#1E2636] pl-3">
                  {data.modules.map((mod) => (
                    <button
                      key={mod.name}
                      type="button"
                      onClick={() => onSelectModule(mod.name)}
                      className="flex items-center justify-between rounded px-1.5 py-0.5 text-left text-[#B6C2D6] transition hover:bg-[#192232] hover:text-[#60A5FA]"
                    >
                      <span>{mod.name}</span>
                      <span className="text-[11px] text-[#5C6A82]">{formatBytes(mod.size)}</span>
                    </button>
                  ))}
                </div>
              </div>
            </div>
          </div>
        </section>
      </div>
    </div>
  );
}
