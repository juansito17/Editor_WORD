'use client';
import { Fragment, useMemo, useState } from 'react';
import { createPortal } from 'react-dom';
import { AlertTriangle, ChevronRight, FileText, Folder, FolderOpen, X } from 'lucide-react';
import type { FolderPlan, PlannedFile } from '@/lib/media/folderUpload';
import { MAX_PROJECT_FILES } from '@/lib/media/projectFilter';

/**
 * Review of a folder before it is sent: the user sees what the assistant will read, what
 * is left out and why, and which files seem to contain credentials.
 */

interface TreeFolder { path: string; name: string; folders: TreeFolder[]; files: PlannedFile[] }

function buildTree(files: PlannedFile[]): TreeFolder {
    const root: TreeFolder = { path: '', name: '', folders: [], files: [] };
    for (const file of files) {
        let node = root;
        const parts = file.path.split('/');
        for (const part of parts.slice(0, -1)) {
            const path = node.path ? `${node.path}/${part}` : part;
            let child = node.folders.find(folder => folder.path === path);
            if (!child) { child = { path, name: part, folders: [], files: [] }; node.folders.push(child); }
            node = child;
        }
        node.files.push(file);
    }
    return root;
}

function allFiles(folder: TreeFolder): PlannedFile[] {
    return [...folder.files, ...folder.folders.flatMap(allFiles)];
}

function formatSize(bytes: number): string {
    if (bytes < 1024) return `${bytes} B`;
    if (bytes < 1024 * 1024) return `${(bytes / 1024).toFixed(0)} KB`;
    return `${(bytes / 1024 / 1024).toFixed(1)} MB`;
}

const BADGES: Record<string, string> = { pdf: 'PDF', docx: 'Word', xlsx: 'Excel', pptx: 'PowerPoint', csv: 'CSV', tsv: 'TSV', png: 'Imagen', jpg: 'Imagen', jpeg: 'Imagen', gif: 'Imagen', webp: 'Imagen' };

function badge(path: string): string | undefined {
    return BADGES[path.slice(path.lastIndexOf('.') + 1).toLowerCase()];
}

/** Skipped paths summarized: a dependency folder counts once instead of listing its files. */
function skippedGroups(files: PlannedFile[]): Array<{ reason: string; count: number; examples: string[] }> {
    const groups = new Map<string, { count: number; examples: Set<string> }>();
    for (const file of files) {
        const group = groups.get(file.skip!) ?? { count: 0, examples: new Set<string>() };
        group.count++;
        const parts = file.path.split('/');
        const folderIndex = file.skip === 'dependencias o compilados' ? parts.findIndex((_, i) => i < parts.length - 1 && /^(node_modules|\.git|\.next|dist|build|out|coverage|target|vendor|__pycache__|\.venv|venv|obj|\..+)$/.test(parts[i])) : -1;
        if (group.examples.size < 12) group.examples.add(folderIndex >= 0 ? `${parts.slice(0, folderIndex + 1).join('/')}/` : file.path);
        groups.set(file.skip!, group);
    }
    return [...groups].map(([reason, group]) => ({ reason, count: group.count, examples: [...group.examples] })).sort((a, b) => b.count - a.count);
}

export function ProjectUploadDialog({ plan, onCancel, onConfirm }: { plan: FolderPlan; onCancel: () => void; onConfirm: (paths: Set<string>) => void }) {
    const candidates = useMemo(() => plan.files.filter(file => !file.skip && !file.gitignored), [plan]);
    const ignoredByGit = useMemo(() => plan.files.filter(file => file.gitignored), [plan]);
    const skipped = useMemo(() => skippedGroups(plan.files.filter(file => file.skip)), [plan]);
    const withSecrets = useMemo(() => plan.files.filter(file => file.secrets?.length), [plan]);
    const tree = useMemo(() => buildTree(candidates), [candidates]);
    const [selected, setSelected] = useState(() => new Set(plan.files.filter(file => file.include).map(file => file.path)));
    const [expanded, setExpanded] = useState<Set<string>>(() => new Set(['']));
    const includeIgnored = ignoredByGit.length > 0 && ignoredByGit.every(file => selected.has(file.path));
    const chosen = plan.files.filter(file => selected.has(file.path));
    const totalSize = chosen.reduce((sum, file) => sum + file.size, 0);

    const toggle = (files: PlannedFile[], on: boolean) => setSelected(prev => {
        const next = new Set(prev);
        for (const file of files) { if (on) next.add(file.path); else next.delete(file.path); }
        return next;
    });
    const toggleFolder = (path: string) => setExpanded(prev => {
        const next = new Set(prev);
        if (next.has(path)) next.delete(path); else next.add(path);
        return next;
    });

    const renderFolder = (folder: TreeFolder, depth: number): React.ReactNode => {
        const files = allFiles(folder);
        const count = files.filter(file => selected.has(file.path)).length;
        const open = expanded.has(folder.path);
        return <>
            {folder.path && (
                <li className="flex items-center gap-1.5 py-0.5" style={{ paddingLeft: depth * 14 }}>
                    <button type="button" aria-label={open ? 'Contraer carpeta' : 'Expandir carpeta'} onClick={() => toggleFolder(folder.path)} className="text-slate-400 hover:text-slate-700">
                        <ChevronRight className={`h-3.5 w-3.5 transition-transform ${open ? 'rotate-90' : ''}`} />
                    </button>
                    <input type="checkbox" aria-label={`Incluir carpeta ${folder.path}`} checked={count === files.length}
                        ref={input => { if (input) input.indeterminate = count > 0 && count < files.length; }}
                        onChange={event => toggle(files, event.target.checked)} />
                    {open ? <FolderOpen className="h-3.5 w-3.5 text-amber-600" /> : <Folder className="h-3.5 w-3.5 text-amber-600" />}
                    <button type="button" onClick={() => toggleFolder(folder.path)} className="truncate text-left font-medium text-slate-700">{folder.name}</button>
                    <span className="shrink-0 text-slate-400">{count}/{files.length}</span>
                </li>
            )}
            {open && folder.folders.map(child => <Fragment key={child.path}>{renderFolder(child, depth + 1)}</Fragment>)}
            {open && folder.files.map(file => (
                <li key={file.path} className="flex items-center gap-1.5 py-0.5" style={{ paddingLeft: (depth + 1) * 14 + 18 }}>
                    <input type="checkbox" aria-label={`Incluir ${file.path}`} checked={selected.has(file.path)} onChange={event => toggle([file], event.target.checked)} />
                    <FileText className="h-3.5 w-3.5 shrink-0 text-slate-400" />
                    <span className="truncate text-slate-700" title={file.path}>{file.path.slice(file.path.lastIndexOf('/') + 1)}</span>
                    {badge(file.path) && <span className="shrink-0 rounded bg-slate-100 px-1 text-[10px] text-slate-500">{badge(file.path)}</span>}
                    {file.secrets && <span title={`Posibles credenciales: ${file.secrets.join('; ')}`}><AlertTriangle className="h-3.5 w-3.5 shrink-0 text-amber-500" /></span>}
                    <span className="ml-auto shrink-0 tabular-nums text-slate-400">{formatSize(file.size)}</span>
                </li>
            ))}
        </>;
    };

    return createPortal(
        <div className="fixed inset-0 z-[100] flex items-center justify-center bg-black/40 p-4" role="dialog" aria-modal="true" aria-labelledby="project-review-title">
            <div className="flex max-h-[85vh] w-full max-w-2xl flex-col rounded-xl bg-white text-xs shadow-xl">
                <div className="flex items-start justify-between gap-3 border-b border-slate-100 px-5 py-4">
                    <div className="min-w-0">
                        <h3 id="project-review-title" className="truncate text-sm font-semibold text-slate-800">Revisar la carpeta «{plan.root}»</h3>
                        <p className="mt-1 text-slate-500">Marca lo que el asistente podrá leer. Lo que no marques no sale de tu equipo.</p>
                    </div>
                    <button type="button" onClick={onCancel} aria-label="Cancelar" className="rounded p-1 text-slate-400 hover:bg-slate-100 hover:text-slate-700"><X className="h-4 w-4" /></button>
                </div>
                <div className="min-h-0 flex-1 space-y-3 overflow-y-auto px-5 py-3">
                    {withSecrets.length > 0 && (
                        <div className="rounded-lg border border-amber-200 bg-amber-50 px-3 py-2 text-amber-800" role="alert">
                            <p className="font-medium">{withSecrets.length === 1 ? 'Un archivo parece contener credenciales' : `${withSecrets.length} archivos parecen contener credenciales`} (claves, tokens o contraseñas). Quedaron sin marcar.</p>
                            <ul className="mt-1 space-y-0.5">
                                {withSecrets.slice(0, 8).map(file => <li key={file.path} className="truncate"><span className="font-mono">{file.path}</span> — {file.secrets!.join('; ')}</li>)}
                                {withSecrets.length > 8 && <li>… y {withSecrets.length - 8} más.</li>}
                            </ul>
                            <p className="mt-1">Si los incluyes, el asistente verá el archivo, pero las credenciales detectadas se ocultan.</p>
                        </div>
                    )}
                    {candidates.length > 0 ? (
                        <ul className="rounded-lg border border-slate-200 p-2">
                            {renderFolder(tree, -1)}
                        </ul>
                    ) : <p className="text-slate-500">No hay archivos que se puedan leer en esta carpeta.</p>}
                    {ignoredByGit.length > 0 && (
                        <label className="flex items-center gap-2 text-slate-600">
                            <input type="checkbox" checked={includeIgnored} onChange={event => toggle(ignoredByGit, event.target.checked)} />
                            Incluir también {ignoredByGit.length} {ignoredByGit.length === 1 ? 'archivo excluido' : 'archivos excluidos'} por el .gitignore de la carpeta
                        </label>
                    )}
                    {skipped.length > 0 && (
                        <details className="rounded-lg border border-slate-200 px-3 py-2 text-slate-600">
                            <summary className="cursor-pointer font-medium">{skipped.reduce((sum, group) => sum + group.count, 0)} archivos que no se envían</summary>
                            <ul className="mt-2 space-y-1.5">
                                {skipped.map(group => (
                                    <li key={group.reason}>
                                        <span className="font-medium">{group.reason}</span> · {group.count}
                                        <div className="truncate text-slate-400">{group.examples.join(', ')}{group.count > group.examples.length ? '…' : ''}</div>
                                    </li>
                                ))}
                            </ul>
                        </details>
                    )}
                </div>
                <div className="flex items-center justify-between gap-3 border-t border-slate-100 px-5 py-3">
                    <span className={chosen.length > MAX_PROJECT_FILES ? 'text-red-600' : 'text-slate-500'}>
                        {chosen.length} {chosen.length === 1 ? 'archivo' : 'archivos'} · {formatSize(totalSize)}{chosen.length > MAX_PROJECT_FILES ? ` · máximo ${MAX_PROJECT_FILES}` : ''}
                    </span>
                    <div className="flex gap-2">
                        <button type="button" onClick={onCancel} className="rounded-lg border border-slate-300 px-3 py-1.5 text-slate-700 hover:bg-slate-50">Cancelar</button>
                        <button type="button" disabled={!chosen.length || chosen.length > MAX_PROJECT_FILES} onClick={() => onConfirm(selected)}
                            className="rounded-lg bg-blue-600 px-3 py-1.5 font-medium text-white hover:bg-blue-700 disabled:opacity-40">
                            Adjuntar {chosen.length} {chosen.length === 1 ? 'archivo' : 'archivos'}
                        </button>
                    </div>
                </div>
            </div>
        </div>,
        document.body,
    );
}
