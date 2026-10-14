'use client';
import { FolderSearch } from 'lucide-react';
import type { ProjectActivity } from '@/lib/media/types';

/**
 * What the agent looked at in an attached folder during one answer: files read (and how
 * much of each), searches and tables. It lets the user judge what the answer rests on.
 */

export interface FileCoverage { path: string; total: number; covered: number; ranges: Array<[number, number]>; table?: boolean; image?: boolean; pages?: number[] }
export interface ProjectCoverage { projectId: string; root: string; readable: number; files: FileCoverage[]; searches: Array<{ query: string; matches: number }>; references: boolean }

/** Merges overlapping line ranges. */
function mergeRanges(ranges: Array<[number, number]>): Array<[number, number]> {
    const sorted = [...ranges].sort((a, b) => a[0] - b[0]);
    const merged: Array<[number, number]> = [];
    for (const [start, end] of sorted) {
        const last = merged.at(-1);
        if (last && start <= last[1] + 1) last[1] = Math.max(last[1], end);
        else merged.push([start, end]);
    }
    return merged;
}

export function summarizeProjectActivity(activity: ProjectActivity[]): ProjectCoverage[] {
    const projects = new Map<string, ProjectCoverage & { byPath: Map<string, FileCoverage> }>();
    for (const item of activity) {
        let project = projects.get(item.projectId);
        if (!project) {
            project = { projectId: item.projectId, root: item.root, readable: item.readable, files: [], searches: [], references: false, byPath: new Map() };
            projects.set(item.projectId, project);
        }
        const file = (path: string) => {
            let entry = project!.byPath.get(path);
            if (!entry) { entry = { path, total: 0, covered: 0, ranges: [] }; project!.byPath.set(path, entry); }
            return entry;
        };
        if (item.action === 'read' && item.path && item.start && item.end) {
            const entry = file(item.path);
            entry.total = item.total ?? entry.total;
            entry.ranges = mergeRanges([...entry.ranges, [item.start, item.end]]);
            entry.covered = entry.ranges.reduce((sum, [start, end]) => sum + end - start + 1, 0);
        } else if (item.action === 'table' && item.path) file(item.path).table = true;
        else if (item.action === 'images') for (const path of item.paths ?? []) file(path).image = true;
        else if (item.action === 'pages' && item.path) {
            const entry = file(item.path);
            entry.pages = [...new Set([...(entry.pages ?? []), ...(item.pages ?? [])])].sort((a, b) => a - b);
        }
        else if (item.action === 'search' && item.query) project.searches.push({ query: item.query, matches: item.matches ?? 0 });
        else if (item.action === 'references') project.references = true;
    }
    return [...projects.values()].map(({ byPath, ...project }) => ({ ...project, files: [...byPath.values()].sort((a, b) => a.path.localeCompare(b.path)) }));
}

export function ProjectCoverageCard({ activity }: { activity: ProjectActivity[] }) {
    const projects = summarizeProjectActivity(activity);
    if (!projects.length) return null;
    return <>
        {projects.map(project => {
            const read = project.files.filter(file => file.covered > 0 || file.table || file.pages?.length);
            const partial = read.filter(file => file.total && file.covered < file.total).length;
            return (
                <details key={project.projectId} className="mt-2 rounded-lg border border-slate-200 bg-slate-50/60 px-2.5 py-1.5 text-xs text-slate-600">
                    <summary className="flex cursor-pointer list-none items-center gap-1.5">
                        <FolderSearch className="h-3.5 w-3.5 shrink-0 text-blue-600" />
                        <span>
                            Revisó {read.length} de {project.readable} archivos de «{project.root}»
                            {partial ? ` (${partial} en parte)` : ''}
                            {project.searches.length ? ` · ${project.searches.length} búsqueda${project.searches.length === 1 ? '' : 's'}` : ''}
                        </span>
                    </summary>
                    <ul className="mt-1.5 space-y-1">
                        {project.files.map(file => {
                            const percent = file.total ? Math.round((file.covered / file.total) * 100) : 0;
                            return (
                                <li key={file.path} className="flex items-center gap-2">
                                    <span className="min-w-0 flex-1 truncate font-mono text-[11px]" title={file.path}>{file.path}</span>
                                    {file.covered > 0 && file.total > 0 && <>
                                        <span className="h-1 w-12 shrink-0 overflow-hidden rounded bg-slate-200" aria-hidden>
                                            <span className="block h-full bg-blue-500" style={{ width: `${percent}%` }} />
                                        </span>
                                        <span className="shrink-0 tabular-nums text-slate-400" title={file.ranges.map(([a, b]) => `${a}–${b}`).join(', ')}>
                                            {percent === 100 ? 'completo' : `${file.covered}/${file.total} líneas`}
                                        </span>
                                    </>}
                                    {file.table && <span className="shrink-0 text-slate-400">tabla consultada</span>}
                                    {file.image && <span className="shrink-0 text-slate-400">imagen vista</span>}
                                    {file.pages?.length ? <span className="shrink-0 text-slate-400">{file.pages.length === 1 ? 'página vista' : 'páginas vistas'}: {file.pages.join(', ')}</span> : null}
                                </li>
                            );
                        })}
                    </ul>
                    {project.searches.length > 0 && (
                        <p className="mt-1.5 text-slate-500">Búsquedas: {project.searches.map(search => `«${search.query}» (${search.matches})`).join(', ')}</p>
                    )}
                    {project.references && <p className="mt-1 text-slate-500">Consultó las referencias detectadas en los documentos.</p>}
                    {project.readable > read.length && <p className="mt-1 text-slate-400">No abrió {project.readable - read.length} archivos; lo que diga sobre ellos no viene de su lectura.</p>}
                </details>
            );
        })}
    </>;
}
