'use client';
import { useEffect,useState } from 'react';
import { api,qs } from './api';
export default function LastChanged({orgId,table,id,version}:{orgId:string;table:string;id:string;version?:unknown}){
 const [value,setValue]=useState<{name:string;at:string}|null>(null);
 useEffect(()=>{const c=new AbortController();void api<{name:string;at:string}>(`/api/candidates/last-change${qs({orgId,table,id})}`,{signal:c.signal}).then(r=>{if(r.ok&&!c.signal.aborted)setValue(r.data);});return()=>c.abort();},[orgId,table,id,version]);
 return value?<p className="text-xs text-text-secondary">Last changed by {value.name} · {new Date(value.at).toLocaleString('en-IN',{timeZone:'Asia/Kolkata'})}</p>:null;
}
