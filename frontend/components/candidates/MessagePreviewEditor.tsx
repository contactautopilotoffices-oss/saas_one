'use client';

import type { MessageEdits, MessagePreview } from '@/backend/lib/candidates/message-edits';
import { fillTemplate } from '@/backend/lib/candidates/outreach-settings';
import { INPUT, LABEL, WELL } from './ui';

const labels = {role:'Designation',location:'Location',company:'Company',recruiter_name:'Recruiter',joining_venue:'Joining venue',recruiter_contact:'Recruiter contact'};
export function MessagePreviewEditor({preview, edits, onChange, disabled}: {
    preview:MessagePreview; edits:MessageEdits; onChange:(value:MessageEdits)=>void; disabled?:boolean;
}) {
    const {whatsappTemplate:wa,emailTemplate,values={}}=preview;
    const email=edits.email ?? emailTemplate;
    const waValues={...values,...edits.fields};
    return <fieldset disabled={disabled} className="space-y-3">
        {wa && <div className={WELL+' space-y-2 p-3'}><strong>WhatsApp</strong>
            <p className="whitespace-pre-wrap text-sm">{fillTemplate(wa.body,waValues).text}</p>
            {Object.entries(labels).map(([name,label])=>{
                const key=name as keyof typeof labels;
                return wa.params?.includes(key) && <label key={key} className={LABEL+" block"}>{label}<input className={INPUT} maxLength={900} value={waValues[key] ?? ''} onChange={e=>onChange({...edits,fields:{...edits.fields,[key]:e.target.value}})}/></label>;
            })}
        </div>}
        {email && <div className={WELL+' space-y-2 p-3'}><strong className="block">Email</strong>
            <label className={LABEL+" block"}>Subject<input className={INPUT} value={email.subject} maxLength={250} onChange={e=>onChange({...edits,email:{...email,subject:e.target.value}})}/></label>
            <label className={LABEL+" block"}>Message<textarea rows={6} className={INPUT+' h-auto py-2'} value={email.body} maxLength={5000} onChange={e=>onChange({...edits,email:{...email,body:e.target.value}})}/></label>
            <details><summary className="cursor-pointer text-sm">Recipient preview</summary><strong className="text-sm">{fillTemplate(email.subject,values).text}</strong><p className="whitespace-pre-wrap text-sm">{fillTemplate(email.body,values).text}</p></details>
        </div>}
    </fieldset>;
}
