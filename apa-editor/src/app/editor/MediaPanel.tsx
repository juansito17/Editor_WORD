'use client';
import { useEffect, useState } from 'react';
import { selectedAccess } from '@/lib/media/selectedAccess';
import Image from 'next/image';
import { FileText, FolderGit2 } from 'lucide-react';
import { type MediaAttachment, type MediaJob, type MediaOperation } from '@/lib/media/types';
import { readGenerationKey, uploadMediaFile, zipProjectFolder } from '@/lib/media/clientConfig';

const labels: Record<MediaOperation, string> = { 'generate-image': 'Generar imagen', 'edit-image': 'Editar imagen', transcribe: 'Transcribir audio', speech: 'Generar voz', 'generate-video': 'Generar vídeo', 'edit-video': 'Editar vídeo' };
const statuses = { pending: 'Pendiente', running: 'Ejecutando', completed: 'Completada', failed: 'Fallida', cancelled: 'Cancelada' };
export function MediaPreview({ attachment, onInsert, onAttach }: { attachment: MediaAttachment; onInsert?: (file: MediaAttachment) => void | Promise<void>; onAttach?: (file: MediaAttachment) => void }) {
    const url = `/api/media?id=${attachment.id}`;
    const isFile = ['pdf', 'text', 'document', 'project'].includes(attachment.kind);
    const FileIcon = attachment.kind === 'project' ? FolderGit2 : FileText;
    return <div className="mt-2 rounded-lg border border-slate-200 bg-white p-2 text-left text-xs text-slate-800">
        {attachment.kind === 'image' && <a href={url} target="_blank" rel="noreferrer"><Image src={url} alt={attachment.name} width={320} height={240} unoptimized className="max-h-52 w-auto rounded object-contain" /></a>}
        {attachment.kind === 'audio' && <audio controls preload="metadata" src={url} className="w-full" />}
        {attachment.kind === 'video' && <video controls preload="metadata" src={url} className="max-h-56 w-full rounded" />}
        <div className={`flex items-center gap-2 ${isFile ? '' : 'mt-1'}`}>
            {isFile && <FileIcon aria-hidden className="h-8 w-8 shrink-0 rounded bg-blue-50 p-1.5 text-blue-700" />}
            <div className="min-w-0">
                <p className="truncate font-medium text-slate-900" title={attachment.name}>{attachment.name}</p>
                <p className="text-slate-500">{attachment.kind === 'project' && attachment.projectFiles ? `Proyecto · ${attachment.projectFiles} archivos · ` : ''}{(attachment.size / 1024).toFixed(1)} KB</p>
            </div>
        </div>
        <div className="mt-1.5 flex flex-wrap gap-3 text-blue-700">
            <a href={`${url}&download=1`} download>Descargar</a>
            {isFile && attachment.kind !== 'project' && <a href={url} target="_blank" rel="noreferrer">Abrir archivo</a>}
            {attachment.kind === 'image' && onInsert && <button type="button" onClick={() => void onInsert(attachment)}>Insertar en documento</button>}
            {onAttach && <button type="button" onClick={() => onAttach(attachment)}>Adjuntar al mensaje</button>}
        </div>
    </div>;
}
export function MediaJobCard({ initialJob, onUpdate, onInsert, onAttach }: { initialJob: MediaJob; onUpdate?: (job: MediaJob) => void; onInsert?: (file: MediaAttachment) => void | Promise<void>; onAttach?: (file: MediaAttachment) => void }) {
    const [job, setJob] = useState(initialJob);
    const [error, setError] = useState('');
    const [busy, setBusy] = useState(false);
    function apply(next: MediaJob) { setJob(next); onUpdate?.(next); }
    async function query(resume: boolean) {
        setBusy(true); setError('');
        try {
            const response = await fetch(resume ? '/api/media-jobs' : `/api/media-jobs?id=${job.id}`, resume ? { method: 'POST', headers: { 'Content-Type': 'application/json' }, body: JSON.stringify({ action: 'resume', id: job.id, generationKey: readGenerationKey(job.provider) || undefined }) } : { cache: 'no-store' });
            const result = await response.json();
            if (!response.ok) throw new Error(result.error);
            apply(result.job);
        } catch (err) { setError((err as Error).message); }
        finally { setBusy(false); }
    }
    useEffect(() => {
        if (!['pending', 'running'].includes(job.status)) return;
        const timer = setTimeout(() => void query(Boolean(job.remoteId)), 3000);
        return () => clearTimeout(timer);
        // Continue existing jobs automatically with the credential of their original access.
        // eslint-disable-next-line react-hooks/exhaustive-deps
    }, [job, error]);
    async function cancel() {
        try { const response = await fetch(`/api/media-jobs?id=${job.id}`, { method: 'DELETE', headers: { 'Content-Type': 'application/json' }, body: JSON.stringify({ generationKey: readGenerationKey(job.provider) || undefined }) }); const result = await response.json(); if (!response.ok) throw new Error(result.error); apply(result.job); }
        catch (err) { setError((err as Error).message); }
    }
    return <div className="mt-2 rounded border border-slate-200 p-2 text-xs" data-media-job={job.id}>
        <p className="font-semibold">{labels[job.operation]} · {statuses[job.status]}</p>
        <p className="break-all text-neutral-500">{job.provider} / {job.model}</p>
        {job.output && <MediaPreview attachment={job.output} onInsert={onInsert} onAttach={onAttach} />}
        {job.text !== undefined && <><p className="mt-2 whitespace-pre-wrap">{job.text}</p><a className="text-blue-700" href={`data:text/plain;charset=utf-8,${encodeURIComponent(job.text)}`} download={`${job.model}-transcripcion.txt`}>Descargar transcripción</a></>}
        {['pending', 'running'].includes(job.status) && <div className="mt-2 flex gap-3"><button type="button" disabled={busy} onClick={() => void query(Boolean(job.remoteId))}>{busy ? 'Consultando…' : 'Actualizar estado'}</button><button type="button" onClick={() => void cancel()}>Cancelar</button></div>}
        {(error || job.error) && <p role="alert" className="mt-2 text-red-700">{error || job.error}</p>}
    </div>;
}
export function MediaPanel({ attachments, onChange, provider, model, endpoint, disabled = false }: { attachments: MediaAttachment[]; onChange: (files: MediaAttachment[]) => void; provider: string; model?: string; endpoint?: string; disabled?: boolean }) {
    const [busy, setBusy] = useState(false);
    const [status, setStatus] = useState('');
    const [error, setError] = useState('');
    const access = selectedAccess(provider, { apiModel: model, codexModel: model, copilotModel: model, claudeCodeModel: model, deepseekModel: model, ollamaModelId: model, fallbackModels: model ? [model] : undefined, zaiModels: model ? [model] : undefined, zaiEndpointId: endpoint });
    async function upload(files: FileList | null) {
        if (!files) return;
        setBusy(true); setError('');
        const uploaded: MediaAttachment[] = [];
        try { for (const file of Array.from(files)) uploaded.push(await uploadMediaFile(file)); }
        catch (err) { setError((err as Error).message); }
        finally { onChange([...new Map([...attachments, ...uploaded].map(file => [file.id, file])).values()]); setBusy(false); }
    }
    /** A chosen folder is zipped here, without dependencies, build output or secrets, and sent as one project. */
    async function uploadFolder(files: FileList | null) {
        if (!files?.length) return;
        setBusy(true); setError('');
        try {
            const zipped = await zipProjectFolder(Array.from(files), setStatus);
            setStatus('Subiendo el proyecto…');
            const project = await uploadMediaFile(zipped);
            onChange([...attachments.filter(item => item.id !== project.id), project]);
        } catch (err) { setError((err as Error).message); }
        finally { setBusy(false); setStatus(''); }
    }
    return <div className="mb-2 text-xs">
        <input id="chat-media-files" aria-label="Adjuntar archivos al chat" type="file" multiple accept={access.accept} disabled={busy || disabled} className="hidden" onChange={event => { void upload(event.target.files); event.target.value = ''; }} />
        {/* webkitdirectory is not in React's input props; every browser the editor supports implements it. */}
        <input id="chat-project-folder" aria-label="Adjuntar carpeta de proyecto" type="file" multiple disabled={busy || disabled} className="hidden" ref={input => { input?.setAttribute('webkitdirectory', ''); }} onChange={event => { void uploadFolder(event.target.files); event.target.value = ''; }} />
        {busy && <p role="status">{status || 'Adjuntando…'}</p>}
        {attachments.map(file => <div key={file.id} className="mt-1 flex justify-between gap-2"><span className="flex min-w-0 items-center gap-1 truncate">{file.kind === 'project' && <FolderGit2 aria-hidden className="h-3.5 w-3.5 shrink-0 text-blue-700" />}{file.name}{file.kind === 'project' && file.projectFiles ? <span className="shrink-0 text-slate-500"> · {file.projectFiles} archivos</span> : null}</span><button type="button" disabled={disabled || busy} onClick={() => onChange(attachments.filter(item => item.id !== file.id))}>Quitar</button></div>)}
        {error && <p role="alert" className="mt-1 text-red-700">{error}</p>}
    </div>;
}
