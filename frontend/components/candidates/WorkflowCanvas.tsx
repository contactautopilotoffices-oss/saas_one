'use client';

import { useRef, useState } from 'react';
import { GripVertical, MoreHorizontal, Plus, X } from 'lucide-react';
import { canConnect, fixedStep, localKey, initialRoutes, stageCell, type Step, type Workflow } from '@/backend/lib/candidates/pipeline-workflow';

import { BTN_GHOST, BTN_SECONDARY, INPUT, LABEL } from './ui';

const width = 210, height = 104, gapX = 45, gapY = 38;
const port = 'absolute top-1/2 z-10 grid size-7 -translate-y-1/2 touch-none place-items-center rounded-full focus-visible:outline-2 focus-visible:outline-primary';
const dx = width + gapX, dy = height + gapY;
type Point = { x: number; y: number };

export function WorkflowCanvas({steps, selected, onSelect, onChange, library = [], onAdd, onRemove, onPreview}: {
    onPreview?:(stage:Step)=>void; library?:Workflow; onAdd?:(from:Step,addition:Step)=>void; onRemove?:(step:Step)=>void;
    steps: Workflow; selected?: string; onSelect?: (id: string) => void; onChange?: (steps: Workflow) => void;
}) {
    const [panel,setPanel]=useState<{id:string;mode:'add'|'actions'|'rename'}|null>(null);
    const [text,setText]=useState('');
    function openTools(s:Step,mode:'add'|'actions'|'rename'){
        setPanel({id:s.id,mode});setText(mode==='rename'?s.name:'');setLink('');setCursor(null);onSelect?.(s.id);
    }
    const justDragged = useRef(false);
    const surface = useRef<HTMLDivElement>(null);
    const [link, setLink] = useState('');
    const [drag, setDrag] = useState<{id:string; start:Point; point:Point} | null>(null);
    const [cursor, setCursor] = useState<Point | null>(null);
    const cells = steps.map((_, i) => stageCell(steps, i));
    const position = (i: number) => {
        const cell = cells[i], active = drag?.id === steps[i].id ? drag : null;
        return {x: 12 + cell.x * dx + (active ? active.point.x-active.start.x : 0),
            y: 18 + cell.y * dy + (active ? active.point.y-active.start.y : 0)};
    };
    function point(e: React.PointerEvent) {
        const rect = surface.current!.getBoundingClientRect();
        return {x:(e.clientX-rect.left)*surface.current!.offsetWidth/rect.width,
            y:(e.clientY-rect.top)*surface.current!.offsetHeight/rect.height};
    }
    function place(index: number, x: number, y: number) {
        const cell = {x: Math.max(0, Math.min(100,x)), y: Math.max(0, Math.min(40,y))};
        if(cell.x===cells[index].x && cell.y===cells[index].y)return;
        const other = cells.findIndex(c => c.x === cell.x && c.y === cell.y);
        onChange?.(steps.map((s,i) => i === index ? {...s,cell} : i === other ? {...s,cell:cells[index]} : s));
    }
    function connect(from: string, to: Step) {
        const source = steps.find(s => s.id === from);
        if (!source || !canConnect(steps,source,to)) return;
        const next = source.next ?? initialRoutes(steps,source);
        if (!next.includes(to.id)) onChange?.(steps.map(s => s.id === from ? {...s,next:[...next,to.id]} : s));
        setLink(''); setCursor(null);
    }
    const path = (a:Point,b:Point) => {
        const bend = Math.max(25,Math.abs(b.x-a.x)/2);
        return 'M '+a.x+' '+a.y+' C '+(a.x+bend)+' '+a.y+' '+(b.x-bend)+' '+b.y+' '+b.x+' '+b.y;
    };
    return <div>
        {onChange && <p className="mb-2 text-sm text-text-secondary" role="status">{link ? 'Choose a hollow left dot, or press Escape to cancel.' : 'Drag a filled right dot to a hollow left dot, or click the two dots in order.'}</p>}
        <div className="max-h-96 overflow-auto rounded-xl border border-border bg-background" onKeyDown={e => {if(e.key==='Escape' && (link||panel)){e.stopPropagation();setLink('');setCursor(null);setPanel(null);}}}>
            <div ref={surface} className="relative" style={{width:(Math.max(...cells.map(c=>c.x))+2)*dx,height:(Math.max(...cells.map(c=>c.y))+2)*dy+(panel?200:0)}}>
                <svg aria-hidden="true" className="pointer-events-none absolute inset-0 size-full" fill="none" stroke="var(--primary)" strokeWidth="2">
                    <defs><marker id="workflow-arrow" markerWidth="6" markerHeight="6" refX="5" refY="3" orient="auto"><path d="M0 0 L6 3 L0 6" fill="var(--primary)" stroke="none"/></marker></defs>
                    {steps.flatMap((s,i) => (s.next ?? initialRoutes(steps,s)).map(id => {
                        const j = steps.findIndex(t => t.id === id);
                        if(j<0) return null;
                        const a=position(i), b=position(j);
                        const line=path({x:a.x+width,y:a.y+height/2},{x:b.x-7,y:b.y+height/2});
                        return <g key={s.id+':'+id}>{onChange && s.next?.includes(id) && <path d={line} stroke="transparent" strokeWidth="14"
                            className="cursor-pointer" pointerEvents="stroke" onClick={()=>onChange(steps.map(t=>t===s?{...s,next:s.next?.filter(n=>n!==id)}:t))}><title>Disconnect {s.name} from {steps[j].name}</title></path>}
                            <path pointerEvents="none" markerEnd="url(#workflow-arrow)" d={line}/></g>;
                    }))}
                    {cursor && link && (()=>{const a=position(steps.findIndex(s=>s.id===link));return <path strokeDasharray="4 4" d={path({x:a.x+width,y:a.y+height/2},cursor)}/>})()}
                </svg>
                {steps.map((s,i) => {
                    const p=position(i);
                    const editable=!!onChange && i>0 && !fixedStep(s) && s.id!=='out';
                    const canAdd=!!onChange && s.id!=='out' && (!fixedStep(s)||i===0);
                    const acceptsLink=!!onChange && steps.some(source=>source.id===link && canConnect(steps,source,s));
                    const mode=panel?.id===s.id && selected===s.id ? panel.mode : null;
                    const name=text.trim();
                    const taken=steps.some(t=>t!==s && t.name.toLowerCase()===name.toLowerCase());
                    return <div key={s.id} data-workflow-node={s.id} className={'absolute flex items-center gap-1 rounded-xl border bg-surface p-2 shadow-sm '+(selected===s.id?'border-primary':'border-border')}
                        style={{left:p.x,top:p.y,width,height,zIndex:mode?4:drag?.id===s.id?2:1,paddingBottom:onChange?34:8}}>
                        {onChange && <button type="button" className="cursor-grab touch-none rounded p-1 focus-visible:ring-2" aria-label={'Move '+s.name+' (arrow keys)'}
                            onPointerDown={e=>{e.currentTarget.setPointerCapture(e.pointerId);setLink('');setCursor(null);const start=point(e);setPanel(null);setDrag({id:s.id,start,point:start});}}
                            onPointerMove={e=>{if(drag?.id===s.id)setDrag({...drag,point:point(e)});}}
                            onPointerCancel={()=>setDrag(null)} onPointerUp={e=>{if(drag?.id!==s.id)return;const end=point(e);place(i,cells[i].x+Math.round((end.x-drag.start.x)/dx),cells[i].y+Math.round((end.y-drag.start.y)/dy));setDrag(null);}}
                            onKeyDown={e=>{const dirs:Record<string,number[]>={ArrowLeft:[-1,0],ArrowRight:[1,0],ArrowUp:[0,-1],ArrowDown:[0,1]};const d=dirs[e.key];if(d){e.preventDefault();place(i,cells[i].x+d[0],cells[i].y+d[1]);}}}><GripVertical size={16}/></button>}
                        <button type="button" disabled={!onSelect} className="min-w-0 flex-1 text-left" aria-pressed={selected===s.id} onClick={()=>{setPanel(null);if(link)connect(link,s);else onSelect?.(s.id);}}>
                            <strong className="line-clamp-2 text-sm">{s.name}</strong><span className="block truncate text-xs text-text-secondary">{s.statuses.map(t=>t.name).join(' · ')}</span></button>
                        <button type="button" className={port+' -left-3.5 enabled:cursor-crosshair'} aria-label={'Connect to '+s.name}
                            disabled={!acceptsLink}
                            onClick={()=>connect(link,s)}>
                            <span className={'size-3 rounded-full border-2 border-primary bg-surface '+(acceptsLink?'ring-4 ring-primary/20':'')}/>
                        </button>
                        <button type="button" className={port+' -right-3.5 cursor-crosshair disabled:cursor-default'} aria-label={'Connect from '+s.name}
                            disabled={!onChange || !steps.some(t=>canConnect(steps,s,t))}
                            onClick={()=>{if(justDragged.current){justDragged.current=false;return;}setCursor(null);setLink(s.id);onSelect?.(s.id);}}
                            onPointerDown={e=>{setPanel(null);justDragged.current=false;e.currentTarget.setPointerCapture(e.pointerId);setLink(s.id);onSelect?.(s.id);}}
                            onPointerMove={e=>{if(e.buttons && link===s.id)setCursor(point(e));}}
                            onPointerCancel={()=>{setLink('');setCursor(null);}}
                            onPointerUp={e=>{
                                setCursor(null);
                                const hit=document.elementFromPoint(e.clientX,e.clientY);
                                if(e.currentTarget.contains(hit))return;
                                justDragged.current=true;
                                const id=hit?.closest<HTMLElement>('[data-workflow-node]')?.dataset.workflowNode;
                                const to=steps.find(t=>t.id===id);
                                if(to && canConnect(steps,s,to))connect(s.id,to);else setLink('');
                            }}><span className="size-3 rounded-full border-2 border-surface bg-primary ring-1 ring-primary"/></button>
                        {onChange && <div className="absolute inset-x-2 bottom-1 flex items-center justify-between border-t border-border pt-1">
                            {canAdd && <button type="button" className="inline-flex items-center gap-1 rounded px-1 text-xs font-semibold text-primary" aria-label={'Add next stage from '+s.name} onClick={()=>openTools(s,'add')}><Plus size={14}/>Next stage</button>}
                            {(editable || onPreview) && <button type="button" className="ml-auto rounded px-1" aria-label={'Stage actions for '+s.name} aria-expanded={!!mode && mode!=='add'} onClick={()=>openTools(s,'actions')}><MoreHorizontal size={17}/></button>}
                        </div>}
                        {mode && <div role="group" aria-label={'Edit '+s.name} className="absolute left-0 top-full mt-1 grid w-60 gap-2 rounded-xl border border-border bg-surface p-3 shadow-lg">
                            <div className="flex items-center justify-between"><strong className="text-sm">{mode==='add'?'Next stage from '+s.name:s.name}</strong><button type="button" aria-label="Close stage tools" onClick={()=>setPanel(null)}><X size={16}/></button></div>
                            {mode==='actions' && onPreview && <button type="button" className={BTN_GHOST} onClick={()=>{setPanel(null);onPreview(s);}}>Preview from here</button>}
                            {mode==='actions' && editable && <>
                                <button type="button" className={BTN_GHOST} onClick={()=>openTools(s,'rename')}>Rename stage</button>
                                <button type="button" className={BTN_GHOST} onClick={()=>{onRemove?.(s);setPanel(null);}}>Delete stage</button>
                            </>}
                            {mode==='add' && <label className={LABEL}>Connect a stage<select className={INPUT} value="" onChange={e=>{
                                const target=steps.find(t=>t.id===e.target.value)??library.find(t=>t.id===e.target.value);
                                if(target){onAdd?.(s,target);setPanel(null);}
                            }}><option value="">Choose a stage</option>
                                {steps.filter(t=>canConnect(steps,s,t) && !(s.next??initialRoutes(steps,s)).includes(t.id)).map(t=><option key={t.id} value={t.id}>{t.name}</option>)}
                                {library.filter(t=>!fixedStep(t)&&t.id!=='out'&&!steps.some(existing=>existing.id===t.id)).map(t=><option key={t.id} value={t.id}>Restore {t.name}</option>)}
                            </select></label>}
                            {mode!=='actions' && <form className="grid gap-2" onSubmit={e=>{
                                e.preventDefault();if(!name||taken||(mode==='add' && name.toLowerCase()===s.name.toLowerCase()))return;
                                if(mode==='rename')onChange?.(steps.map(t=>t===s?{...s,name}:t));
                                else onAdd?.(s,{id:localKey(),name,rule:'all',activities:[],statuses:[{key:localKey(),name:'Pending',kind:'active'}]});
                                setPanel(null);
                            }}>
                                <label className={LABEL}>{mode==='rename'?'Stage name':'New stage name'}<input autoFocus className={INPUT} value={text} maxLength={80} onChange={e=>setText(e.target.value)}/></label>
                                {taken && <span role="status" className="text-xs">A stage already uses this name.</span>}
                                <button className={BTN_SECONDARY} disabled={!name||taken||(mode==='add'&&name.toLowerCase()===s.name.toLowerCase())}>{mode==='rename'?'Save name':'Create and connect'}</button>
                            </form>}
                        </div>}
                    </div>;
                })}
            </div>
        </div>
    </div>;
}
