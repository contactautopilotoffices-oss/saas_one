'use client';
import {useEffect,useState} from 'react';
import {api,qs} from './api';
import {INPUT,LABEL,useUi} from './ui';
import {K_CARD,K_BTN_PRIMARY} from './page-kit';
const fields=['fullName','email','phone','department','designation','location','joiningDate','annualCtc','blank'] as const;
export default function IntegrationFiles({orgId}:{orgId:string}){
 const {notify}=useUi();const [columns,setColumns]=useState<{header:string;field:typeof fields[number]}[]>([]),[health,setHealth]=useState<{system:string;status:string;detail:string;checked_on:string}[]>([]),[busy,setBusy]=useState(false),[error,setError]=useState('');
 useEffect(()=>{const c=new AbortController();void api<{columns:typeof columns;health:typeof health}>(`/api/candidates/integrations${qs({orgId})}`,{signal:c.signal}).then(r=>{if(c.signal.aborted)return;if(r.ok){setColumns(r.data.columns);setHealth(r.data.health);}else setError(r.error);});return()=>c.abort();},[orgId]);
 const upload=async(file:File|undefined,kind:string)=>{if(!file)return;setBusy(true);const form=new FormData();form.set('orgId',orgId);form.set('kind',kind);form.set('file',file);const r=await api<{headers?:string[];count?:number}>('/api/candidates/integrations',{form});setBusy(false);if(!r.ok){notify(r.error,'error');return;}if(r.data.headers)setColumns(r.data.headers.map(header=>({header,field:fields.find(f=>f.toLowerCase()===header.toLowerCase().replace(/[^a-z]/g,''))??'blank'})));else notify(`${r.data.count} employee master rows imported`,'success');};
 return <section className={`${K_CARD} space-y-4 p-4`}><h2 className="font-semibold">Integrations and file fallbacks</h2>{error&&<p role="alert">{error}</p>}
 <label className={LABEL}>Latest Qandle employee export<input type="file" accept=".csv,.xlsx,.xls" disabled={busy} onChange={e=>void upload(e.target.files?.[0],'master')}/></label><p className="text-sm">Upload the scheduled employee export. This updates recruitment reference data and does not create login accounts. Columns: Employee name, Email, Department, Designation, Location, Manager email.</p>
 <label className={LABEL}>Qandle joining import template<input type="file" accept=".csv,.xlsx,.xls" disabled={busy} onChange={e=>void upload(e.target.files?.[0],'template')}/></label>
 <p className="text-sm">Use the template supplied by Qandle. Map its headings below. Blank columns must be completed by HR before importing into Qandle.</p>
 {columns.map((column,i)=><label className={LABEL} key={column.header}>{column.header}<select aria-label={column.header} className={INPUT} value={column.field} onChange={e=>setColumns(c=>c.map((x,j)=>j===i?{...x,field:e.target.value as typeof column.field}:x))}>{fields.map(f=><option key={f}>{f}</option>)}</select></label>)}
 {columns.length>0&&<button className={K_BTN_PRIMARY} disabled={busy} onClick={async()=>{setBusy(true);const r=await api('/api/candidates/integrations',{method:'PATCH',json:{orgId,columns}});setBusy(false);notify(r.ok?'Template mapping saved':r.error,r.ok?'success':'error');}}>Save template mapping</button>}
 <p><a className="text-primary underline" href={`/api/candidates/integrations${qs({orgId,download:'joining'})}`}>Download joined candidates for Qandle import</a></p>
 <h3 className="font-semibold">Daily integration checks</h3>{health.length===0?<p>No checks recorded yet. The scheduled recruitment job runs them daily.</p>:health.slice(0,8).map(h=><p className="text-sm" key={h.system+h.checked_on}><strong>{h.system}: {h.status}</strong> · {h.checked_on} · {h.detail}</p>)}
 </section>;
}
