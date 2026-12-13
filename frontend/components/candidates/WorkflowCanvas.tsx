'use client';

import { useRef, useState } from 'react';
import { GripVertical, Link2 } from 'lucide-react';
import { canConnect, initialRoutes, stageCell, type Step, type Workflow } from '@/backend/lib/candidates/pipeline-workflow';

const width = 182, height = 92, gapX = 45, gapY = 38;
const dx = width + gapX, dy = height + gapY;
type Point = { x: number; y: number };

export function WorkflowCanvas({steps, selected, onSelect, onChange}: {
    steps: Workflow; selected?: string; onSelect?: (id: string) => void; onChange?: (steps: Workflow) => void;
}) {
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
        {onChange && <p className="mb-2 text-sm text-text-secondary" role="status">{link ? 'Select a destination stage, or press Escape to cancel.' : 'Drag the grip to move a stage. Drag its connector onto another stage to add a route.'}</p>}
        <div className="max-h-96 overflow-auto rounded-xl border border-border bg-background" onKeyDown={e => {if(e.key==='Escape' && link){e.stopPropagation();setLink('');setCursor(null);}}}>
            <div ref={surface} className="relative" style={{width:(Math.max(...cells.map(c=>c.x))+2)*dx,height:(Math.max(...cells.map(c=>c.y))+2)*dy}}>
                <svg aria-hidden="true" className="pointer-events-none absolute inset-0 size-full" fill="none" stroke="var(--primary)" strokeWidth="2">
                    <defs><marker id="workflow-arrow" markerWidth="6" markerHeight="6" refX="5" refY="3" orient="auto"><path d="M0 0 L6 3 L0 6" fill="var(--primary)" stroke="none"/></marker></defs>
                    {steps.flatMap((s,i) => (s.next ?? initialRoutes(steps,s)).map(id => {
                        const j = steps.findIndex(t => t.id === id);
                        if(j<0) return null;
                        const a=position(i), b=position(j);
                        return <path key={s.id+':'+id} markerEnd="url(#workflow-arrow)" d={path({x:a.x+width,y:a.y+height/2},{x:b.x-2,y:b.y+height/2})}/>;
                    }))}
                    {cursor && link && (()=>{const a=position(steps.findIndex(s=>s.id===link));return <path strokeDasharray="4 4" d={path({x:a.x+width,y:a.y+height/2},cursor)}/>})()}
                </svg>
                {steps.map((s,i) => {
                    const p=position(i);
                    return <div key={s.id} data-workflow-node={s.id} className={'absolute flex items-center gap-1 rounded-xl border bg-surface p-2 shadow-sm '+(selected===s.id?'border-primary':'border-border')}
                        style={{left:p.x,top:p.y,width,height,zIndex:drag?.id===s.id?2:1}}>
                        {onChange && <button type="button" className="cursor-grab touch-none rounded p-1 focus-visible:ring-2" aria-label={'Move '+s.name+' (arrow keys)'}
                            onPointerDown={e=>{e.currentTarget.setPointerCapture(e.pointerId);setLink('');setCursor(null);const start=point(e);setDrag({id:s.id,start,point:start});}}
                            onPointerMove={e=>{if(drag?.id===s.id)setDrag({...drag,point:point(e)});}}
                            onPointerCancel={()=>setDrag(null)} onPointerUp={e=>{if(drag?.id!==s.id)return;const end=point(e);place(i,cells[i].x+Math.round((end.x-drag.start.x)/dx),cells[i].y+Math.round((end.y-drag.start.y)/dy));setDrag(null);}}
                            onKeyDown={e=>{const dirs:Record<string,number[]>={ArrowLeft:[-1,0],ArrowRight:[1,0],ArrowUp:[0,-1],ArrowDown:[0,1]};const d=dirs[e.key];if(d){e.preventDefault();place(i,cells[i].x+d[0],cells[i].y+d[1]);}}}><GripVertical size={16}/></button>}
                        <button type="button" disabled={!onSelect} className="min-w-0 flex-1 text-left" aria-pressed={selected===s.id} onClick={()=>link?connect(link,s):onSelect?.(s.id)}>
                            <strong className="line-clamp-2 text-sm">{s.name}</strong><span className="block truncate text-xs text-text-secondary">{s.statuses.map(t=>t.name).join(' · ')}</span></button>
                        {onChange && steps.some(t=>canConnect(steps,s,t)) && <button type="button" className="touch-none rounded-full bg-primary/10 p-1 text-primary" aria-label={'Connect from '+s.name}
                            onClick={()=>{if(justDragged.current){justDragged.current=false;return;}setCursor(null);setLink(s.id);onSelect?.(s.id);}}
                            onPointerDown={e=>{justDragged.current=false;e.currentTarget.setPointerCapture(e.pointerId);setLink(s.id);onSelect?.(s.id);}}
                            onPointerMove={e=>{if(e.buttons && link===s.id)setCursor(point(e));}}
                            onPointerUp={e=>{setCursor(null);const id=document.elementFromPoint(e.clientX,e.clientY)?.closest<HTMLElement>('[data-workflow-node]')?.dataset.workflowNode;
                                const to=steps.find(t=>t.id===id);if(to && to!==s){justDragged.current=true;connect(s.id,to);e.currentTarget.releasePointerCapture(e.pointerId);}}}><Link2 size={15}/></button>}
                    </div>;
                })}
            </div>
        </div>
    </div>;
}
