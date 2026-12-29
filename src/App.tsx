import { useEffect, useState } from 'react';
import { Box, Cpu, Disc3, FolderArchive, HardDrive, Layers } from 'lucide-react';
import { AfsExtractorTab } from './components/AfsExtractorTab.tsx';
import { CacheTab } from './components/CacheTab.tsx';
import { IsoInspectorTab } from './components/IsoInspectorTab.tsx';
import { ModulesTab } from './components/ModulesTab.tsx';
import { OverviewTab } from './components/OverviewTab.tsx';
import { Studio3DTab } from './components/Studio3DTab.tsx';
import type { DiscOverviewResponse } from './types.ts';
import type { AfsSource } from './utils/afs.ts';
import type { IsoFileEntry, IsoReplacement, ParsedIso } from './utils/iso9660.ts';

type ActiveTab = 'iso' | 'afs' | 'studio' | 'overview' | 'modules' | 'cache';

export function App() {
  const [data, setData] = useState<DiscOverviewResponse | null>(null);
  const [error, setError] = useState<string | null>(null);
  const [activeTab, setActiveTab] = useState<ActiveTab>('iso');
  const [selectedModuleName, setSelectedModuleName] = useState<string>('amSound.irx');

  // Lifted ISO state so switching tabs keeps the loaded ISO and queued patches
  const [parsedIso, setParsedIso] = useState<ParsedIso | null>(null);
  const [isoReplacements, setIsoReplacements] = useState<Map<string, IsoReplacement>>(new Map());
  const [isoAfsBridge, setIsoAfsBridge] = useState<AfsSource | null>(null);

  useEffect(() => {
    fetch('/api/disc')
      .then((res) => {
        if (!res.ok) throw new Error('Não foi possível carregar os metadados do repositório.');
        return res.json() as Promise<DiscOverviewResponse>;
      })
      .then((payload) => {
        setData(payload);
        if (payload.modules.length > 0) {
          setSelectedModuleName(payload.modules[0].name);
        }
      })
      .catch((err) => {
        setError(err instanceof Error ? err.message : 'Erro ao carregar dados.');
      });
  }, []);

  const handleOpenModule = (name: string) => {
    setSelectedModuleName(name);
    setActiveTab('modules');
  };

  const handleIsoLoaded = (parsed: ParsedIso | null) => {
    setParsedIso(parsed);
    setIsoReplacements(new Map());
    setIsoAfsBridge(null);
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
    const baseSlice = parsedIso.file.slice(entry.offset, entry.offset + entry.size);
    const virtualSource: AfsSource = {
      name: entry.name,
      size: entry.size,
      isoPath: entry.path,
      slice: (start?: number, end?: number) => baseSlice.slice(start, end),
    };
    setIsoAfsBridge(virtualSource);
    setActiveTab('afs');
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
                { id: 'afs' as const, label: 'Extrator AFS', icon: FolderArchive },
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
        ) : activeTab === 'afs' ? (
          <AfsExtractorTab
            externalSource={isoAfsBridge}
            onApplyToIso={handleApplyAfsToIso}
          />
        ) : activeTab === 'studio' ? (
          <Studio3DTab />
        ) : error ? (
          <div className="rounded-xl border border-rose-500/30 bg-rose-500/10 p-6 text-sm text-rose-200">
            {error}
          </div>
        ) : !data ? (
          <div className="rounded-xl border border-[#1E2636] bg-[#111620] p-8 text-sm text-[#7F8EA8]">
            Lendo SYSTEM.CNF, cache.lst e módulos IRX do disco...
          </div>
        ) : activeTab === 'overview' ? (
          <OverviewTab data={data} onSelectModule={handleOpenModule} />
        ) : activeTab === 'modules' ? (
          <ModulesTab
            modules={data.modules}
            selectedModuleName={selectedModuleName}
            onSelectModule={setSelectedModuleName}
          />
        ) : (
          <CacheTab data={data} />
        )}
      </main>
    </div>
  );
}

export default App;
