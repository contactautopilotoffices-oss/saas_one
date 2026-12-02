'use client';
import React from 'react';

function links(text:string) {
  return text.split(/(https?:\/\/[^\s<>]+)/g).map((part,i)=>/^https?:\/\//.test(part)?<a key={i} href={part} target="_blank" rel="noopener noreferrer" className="text-primary underline break-all">{part}</a>:part);
}
function paragraphs(text:string) {
  return text.split(/\n\s*\n/).filter(Boolean).map((p,i)=>p.split('\n').every(line=>/^\s*[-•*]\s/.test(line))?
    <ul key={i} className="list-disc space-y-1 pl-5">{p.split('\n').map((line,j)=><li key={j}>{links(line.replace(/^\s*[-•*]\s/,''))}</li>)}</ul>:
    <p key={i} className="whitespace-pre-wrap">{links(p)}</p>);
}
export default function EmailBody({text}:{text:string}) {
  const quote=text.search(/(?:^|\n)(?:On [^\n]{0,200}wrote:|>.*|[-_]{3,}\s*Original Message)/i);
  const body=quote<0?text:text.slice(0,quote),history=quote<0?'':text.slice(quote);
  return <div className="mt-3 max-w-prose space-y-4 break-words text-sm leading-7 text-text-primary">{paragraphs(body||'(No text)')}
    {history&&<details className="border-t border-border pt-3 text-text-secondary"><summary className="cursor-pointer text-xs">Quoted conversation</summary><div className="mt-3 space-y-3">{paragraphs(history)}</div></details>}
  </div>;
}
