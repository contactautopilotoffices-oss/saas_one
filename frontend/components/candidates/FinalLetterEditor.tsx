'use client';
import { useEffect, useState } from 'react';
import { letterFields, imageFields, type LetterDocument } from '@/backend/lib/candidates/final-offer-document';
import { api, qs } from './api';
import { K_BTN, K_BTN_PRIMARY, K_AREA, K_LABEL } from './page-kit';

export default function FinalLetterEditor({ orgId, offer, onSaved, onClose }: {
    orgId: string; offer?: string; onSaved: () => void; onClose: () => void;
}) {
    const url = '/api/candidates/generated-offer' + qs({orgId, offer});
    const [document, setDocument] = useState<LetterDocument | null>(null);
    const [revision,setRevision] = useState<string|null>(null);
    const [error,setError] = useState('');
    const [busy,setBusy] = useState(false);
    useEffect(() => {
        const ctrl = new AbortController();
        void api<{document:LetterDocument; revision?:string}>(url,{signal:ctrl.signal}).then(res=>{
            if (ctrl.signal.aborted) return;
            if (!res.ok) { setError(res.error); return; }
            setDocument(res.data.document); setRevision(res.data.revision ?? null);
        });
        return () => ctrl.abort();
    },[url]);
    const change = (key:keyof LetterDocument, value:string) => setDocument(old => old && {...old,[key]:value});
    async function chooseImage(key:keyof typeof imageFields, file?:File) {
        if (!file) return;
        if (!['image/png','image/jpeg'].includes(file.type) || file.size>295000) { setError('Choose a PNG or JPEG under 295 KB.'); return; }
        setBusy(true); setError('');
        const reader = new FileReader();
        reader.onload = () => change(key,String(reader.result));
        reader.onerror = () => setError('Could not read this image.');
        reader.onloadend = () => setBusy(false);
        reader.readAsDataURL(file);
    }
    async function save() {
        setBusy(true); setError('');
        const res = await api(url,{method:'PUT',json:{document,revision}});
        setBusy(false);
        if (!res.ok) { setError(res.error); return; }
        onSaved();
    }
    return <section aria-label={offer?'Edit generated offer letter':'Final offer letter template'} className="space-y-3 rounded-xl border border-border p-4">
        <h3 className="font-semibold">{offer?'Edit offer letter':'Final offer letter template'}</h3>
        <p className="text-xs text-text-secondary">{offer?'Check the terms and salary figures before generating the PDF.':'Changes apply to new drafts. Use {{candidate_name}}, {{role}}, {{location}}, {{date}}, {{joining_date}}, {{ctc}} and {{salary_rows}} to fill from the offer.'} Use **bold** for emphasis.</p>
        {!document && !error && <p role="status">Loading letter…</p>}
        {document && <fieldset disabled={busy} className="grid gap-3 sm:grid-cols-2">
            {(Object.keys(letterFields) as (keyof typeof letterFields)[]).map(key=><label key={key} className={key==='body'||key==='table'?'sm:col-span-2':''}>
                <span className={K_LABEL}>{letterFields[key]}</span>
                <textarea aria-label={letterFields[key]} className={K_AREA} value={document[key]} maxLength={16000} rows={key==='body'?14:key==='table'?10:key==='address'?4:1} onChange={e=>change(key,e.target.value)}/>
            </label>)}
            {(Object.keys(imageFields) as (keyof typeof imageFields)[]).map(key=><div key={key}>
                <label><span className={K_LABEL}>{imageFields[key]}</span>
                {document[key] && <img src={document[key]} alt={imageFields[key]} className="my-1 h-12 max-w-full object-contain"/>}
                <input aria-label={imageFields[key]} type="file" accept="image/png,image/jpeg" onChange={e=>void chooseImage(key,e.target.files?.[0])} className="block w-full text-xs"/></label>
                {document[key] && <button type="button" className="text-xs underline" onClick={()=>change(key,'')}>Remove {imageFields[key].toLowerCase()}</button>}
            </div>)}
        </fieldset>}
        {error && <p role="alert" className="text-error">{error}</p>}
        <div className="flex gap-2"><button type="button" disabled={busy} className={K_BTN} onClick={onClose}>Cancel</button>
        <button type="button" disabled={busy||!document} className={K_BTN_PRIMARY} onClick={()=>void save()}>{busy?'Saving…':offer?'Generate PDF':'Save final letter template'}</button></div>
    </section>;
}
