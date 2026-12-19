'use client';

import { useEffect, useRef, useState } from 'react';
import imageCompression from 'browser-image-compression';
import { Plus, Trash2, X } from 'lucide-react';
import GuestLobby from '../task-manager/meetings/GuestLobby';
import { initialDevices } from '../task-manager/meetings/LobbyDevices';

const endpoint = '/api/task-manager/meetings/lobby';
type Photo = { name: string; url: string };

async function request(options?: RequestInit, suffix = '') {
    const response = await fetch(endpoint + suffix, { cache: 'no-store', ...options });
    const result = await response.json();
    if (!response.ok) throw new Error(result.error || 'Could not update the gallery.');
    return result;
}

export default function LobbySettings() {
    const [photos, setPhotos] = useState<Photo[]>([]);
    const [busy, setBusy] = useState(true);
    const [error, setError] = useState('');
    const [preview, setPreview] = useState(false);
    const [name, setName] = useState('Guest');
    const [devices, setDevices] = useState({ ...initialDevices, cam: false, mic: false });
    const dialog = useRef<HTMLDialogElement>(null);
    const input = useRef<HTMLInputElement>(null);

    async function refresh() {
        try { setPhotos((await request()).images); }
        catch (e) { setError(e instanceof Error ? e.message : 'Could not load the gallery.'); }
        finally { setBusy(false); }
    }
    useEffect(() => { void refresh(); }, []);

    async function change(files: File[], remove?: string) {
        if (remove && !confirm('Remove this photo from the guest lobby?')) return;
        setBusy(true);
        setError('');
        try {
            if (remove) await request({ method: 'DELETE' }, '?name=' + encodeURIComponent(remove));
            for (const file of files) {
                if (!['image/jpeg', 'image/png', 'image/webp'].includes(file.type)) throw new Error('Choose JPG, PNG or WebP photos.');
                const body = await imageCompression(file, { maxSizeMB: 3.8, maxWidthOrHeight: 2400, useWebWorker: false });
                await request({ method: 'POST', body });
            }
        } catch (e) {
            setError(e instanceof Error ? e.message : 'Could not update the gallery.');
        } finally { await refresh(); }
    }

    return <section className="rounded-2xl border border-slate-200 bg-white p-5 md:p-8">
        <h2 className="text-xl">Guest lobby</h2>
        <p className="mt-2 text-sm text-slate-600">Workspace photos appear to guests across all meetings. Use landscape photos at 1920 × 1080 or larger.</p>
        <div className="my-5 grid grid-cols-2 gap-4 md:grid-cols-3 xl:grid-cols-4">
            {photos.map(({ name, url }, i) => <div key={name} className="relative">
                <img src={url} alt={`Workspace ${i + 1}`} className="aspect-video w-full rounded-xl object-cover" />
                <button type="button" aria-label={`Remove photo ${i + 1}`} disabled={busy} onClick={() => void change([], name)}
                    className="absolute bottom-2 right-2 rounded-full bg-black/70 p-2 text-white hover:bg-red-700"><Trash2 size={18} /></button>
            </div>)}
            <input ref={input} type="file" multiple hidden accept="image/jpeg,image/png,image/webp"
                onChange={e => { void change(Array.from(e.target.files ?? [])); e.target.value = ''; }} />
            <button type="button" disabled={busy} onClick={() => input.current?.click()}
                className="flex aspect-video flex-col items-center justify-center rounded-xl border border-dashed border-slate-400 text-sm hover:bg-slate-50">
                <Plus />{busy ? 'Updating…' : 'Add photos'}
            </button>
        </div>
        {error && <p role="alert" className="mb-3 text-sm text-red-700">{error}</p>}
        {!photos.length && !busy && !error && <p className="mb-3 text-sm">The default office slideshow is active.</p>}
        <button type="button" className="rounded-xl bg-primary px-4 py-2 text-sm text-white" disabled={busy}
            onClick={() => { setPreview(true); dialog.current?.showModal(); }}>Preview lobby</button>
        <dialog ref={dialog} aria-label="Guest lobby preview" className="m-0 h-dvh max-h-none w-screen max-w-none p-0" onClose={() => {
            setPreview(false);
            setDevices({ ...initialDevices, cam: false, mic: false });
        }}>
            {preview && <>
                <GuestLobby preview meeting={{ title: 'Workspace review', hostName: 'Autopilot', scheduledFor: null }}
                    backgrounds={photos.map(p => p.url)} devices={devices} setDevices={setDevices} name={name} setName={setName}
                    busy={false} waiting={false} error={null} onAction={() => dialog.current?.close()} />
                <button type="button" aria-label="Exit preview" className="fixed bottom-3 left-3 rounded-full bg-black/70 p-2 text-white"
                    onClick={() => dialog.current?.close()}><X /></button>
            </>}
        </dialog>
    </section>;
}
