'use client';

import { useMemo, useState } from 'react';
import DOMPurify from 'dompurify';

export default function FormattedMail({html}:{html:string}) {
  const [images,setImages]=useState(false);
  const {doc,external}=useMemo(()=>{
    // Parse in an inert template. Never put vendor HTML in the application's document.
    const template=document.createElement('template');
    template.innerHTML=html;
    const clean=DOMPurify.sanitize(template.innerHTML,{
      RETURN_DOM_FRAGMENT:true, USE_PROFILES:{html:true},
      FORBID_TAGS:['style','form','input','textarea','select','button','video','audio','source','iframe','object','embed','base','meta','link'],
      FORBID_ATTR:['srcset','ping','background','id','name','autofocus','target','download']
    });
    for(const link of clean.querySelectorAll('a')){
      const url=link.getAttribute('href')?.trim()||'';
      if(!/^(https?:\/\/|mailto:|tel:)/i.test(url)) link.removeAttribute('href');
      link.target='_blank';
      link.rel='noopener noreferrer';
    }
    let external=false;
    for(const img of clean.querySelectorAll('img')){
      const src=img.getAttribute('src')?.trim()||'';
      if(/^https:\/\//i.test(src)) external=true;
      if(!/^data:image\/(png|gif|jpe?g|webp);base64,/i.test(src) && !(images&&/^https:\/\//i.test(src))) img.removeAttribute('src');
      img.referrerPolicy='no-referrer';
    }
    for(const el of clean.querySelectorAll('[style]')){
      const style=el.getAttribute('style')||'';
      if(/url\s*\(|expression\s*\(|@import|position\s*:\s*(fixed|absolute)|\\/i.test(style))el.removeAttribute('style');
    }
    template.content.replaceChildren(clean);
    const policy="default-src 'none'; style-src 'unsafe-inline'; base-uri 'none'; form-action 'none'; img-src data:"+(images?' https:':'');
    return {external,doc:'<!doctype html><meta http-equiv="Content-Security-Policy" content="'+policy+'"><meta name="referrer" content="no-referrer"><style>body{font:15px/1.5 Arial,sans-serif;margin:8px;overflow-wrap:anywhere;color:#202124}img{max-width:100%}table{max-width:100%}</style>'+template.innerHTML};
  },[html,images]);
  return <div>
    {external&&!images&&<button type="button" className="mb-2 text-sm text-primary underline" onClick={()=>setImages(true)}>Load external images (may notify sender)</button>}
    <iframe title="Formatted email" className="w-full rounded-lg border-0 bg-white" style={{height:'clamp(300px,55vh,760px)'}}
      sandbox="allow-popups allow-popups-to-escape-sandbox" referrerPolicy="no-referrer" srcDoc={doc}/>
  </div>;
}
