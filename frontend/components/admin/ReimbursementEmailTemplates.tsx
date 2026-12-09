'use client';

import { useEffect, useState } from 'react';
import { REIMB_EMAIL_TEMPLATES, REIMB_EMAIL_VARIABLES, REIMB_EVENTS } from '@/frontend/lib/notifications/reimbursementTemplates';

type EmailTemplate = { subject?: string; html?: string };

/**
 * Email subject and body per reimbursement event. Recipients and on/off come from the Omnichannel rules;
 * this only changes the wording. With nothing saved, the built-in template is sent.
 */
export default function ReimbursementEmailTemplates({ organizationId }: { organizationId: string }) {
    const [templates, setTemplates] = useState<Record<string, EmailTemplate>>({});
    const [key, setKey] = useState<string>(REIMB_EVENTS[0].key);
    const [loaded, setLoaded] = useState(false);
    const [busy, setBusy] = useState(false);
    const [message, setMessage] = useState('');

    useEffect(() => {
        const controller = new AbortController();
        setLoaded(false);
        setMessage('');
        void fetch(`/api/admin/organizations/${organizationId}`, { signal: controller.signal })
            .then(async response => {
                const settings = await response.json();
                if (!response.ok) throw new Error('Could not load email templates');
                if (!controller.signal.aborted) { setTemplates(settings.email_templates || {}); setLoaded(true); }
            })
            .catch(error => { if (!controller.signal.aborted) setMessage(error.message); });
        return () => controller.abort();
    }, [organizationId]);

    const builtIn = REIMB_EMAIL_TEMPLATES[key];
    const value = { subject: templates[key]?.subject || builtIn.subject, html: templates[key]?.html || builtIn.html };
    const edit = (field: keyof EmailTemplate, text: string) => setTemplates(current => ({ ...current, [key]: { ...value, [field]: text } }));

    async function save() {
        setBusy(true);
        setMessage('');
        try {
            const response = await fetch(`/api/admin/organizations/${organizationId}`, {
                method: 'PATCH',
                headers: { 'Content-Type': 'application/json' },
                body: JSON.stringify({ email_templates: { ...templates, [key]: value } }),
            });
            if (!response.ok) throw new Error('Could not save email templates');
            setMessage('Reimbursement email template saved.');
        } catch (error) {
            setMessage(error instanceof Error ? error.message : 'Could not save email templates');
        } finally {
            setBusy(false);
        }
    }

    return <section className="space-y-3 rounded-xl border bg-white p-4" aria-label="Reimbursement email templates">
        <h3 className="font-semibold">Reimbursement email templates</h3>
        <p className="text-xs text-slate-600">Recipients and channels follow the Reimbursements rules. A built-in email is sent for every event; edit one here to change its wording.</p>
        <label className="block text-xs">Email event
            <select className="mt-1 w-full rounded-lg border p-2" value={key} onChange={event => { setKey(event.target.value); setMessage(''); }}>
                {REIMB_EVENTS.map(event => <option key={event.key} value={event.key}>{event.name}</option>)}
            </select>
        </label>
        <label className="block text-xs">Email subject
            <input className="mt-1 w-full rounded-lg border p-2" value={value.subject} onChange={event => edit('subject', event.target.value)} />
        </label>
        <label className="block text-xs">Email HTML
            <textarea className="mt-1 min-h-48 w-full rounded-lg border p-2 font-mono" value={value.html} onChange={event => edit('html', event.target.value)} />
        </label>
        <p className="break-words text-xs text-slate-600">Variables: {REIMB_EMAIL_VARIABLES.map(name => `{{${name}}}`).join(', ')}</p>
        <div className="flex flex-wrap gap-2">
            <button type="button" className="rounded-lg border px-3 py-2 text-xs" disabled={!loaded || busy}
                onClick={() => setTemplates(current => ({ ...current, [key]: { ...builtIn } }))}>Use built-in email template</button>
            <button type="button" className="rounded-lg bg-primary px-3 py-2 text-xs text-white" disabled={!loaded || busy} onClick={() => void save()}>Save reimbursement email template</button>
        </div>
        {message && <p role="status" className="text-xs">{message}</p>}
    </section>;
}
