import { useLayoutEffect, useRef, useState } from 'react';
import { VideoTrack, type TrackReference } from '@livekit/components-react';
import { Minus, Plus, Scan } from 'lucide-react';

const levels = [25, 33, 50, 66, 75, 80, 90, 100, 110, 125, 150, 175, 200, 250, 300, 400, 500];

export function Presentation({ trackRef }: { trackRef: TrackReference }) {
    const view = useRef<HTMLDivElement>(null);
    const video = useRef<HTMLVideoElement>(null);
    const [zoom, setZoom] = useState(100);
    const [fit, setFit] = useState<{ width: number; height: number }>();
    const center = useRef({ x: .5, y: .5 });
    const drag = useRef<{ x: number; y: number } | null>(null);
    const step = levels.indexOf(zoom);

    useLayoutEffect(() => {
        const box = view.current!;
        const media = video.current!;
        const measure = () => {
            if (!media.videoWidth || !media.videoHeight || !box.clientWidth || !box.clientHeight) return;
            const scale = Math.min(box.clientWidth / media.videoWidth, box.clientHeight / media.videoHeight);
            setFit({ width: media.videoWidth * scale, height: media.videoHeight * scale });
        };
        const observer = new ResizeObserver(measure);
        observer.observe(box);
        media.addEventListener('resize', measure);
        let idle: ReturnType<typeof setTimeout>;
        const showControls = () => {
            box.removeAttribute('data-reading');
            clearTimeout(idle);
            idle = setTimeout(() => box.setAttribute('data-reading', ''), 2400);
        };
        box.addEventListener('pointermove', showControls);
        box.addEventListener('pointerdown', showControls);
        box.addEventListener('keydown', showControls);
        showControls();
        measure();
        return () => {
            observer.disconnect();
            media.removeEventListener('resize', measure);
            clearTimeout(idle);
            box.removeEventListener('pointermove', showControls);
            box.removeEventListener('pointerdown', showControls);
            box.removeEventListener('keydown', showControls);
        };
    }, []);

    useLayoutEffect(() => {
        const box = view.current!;
        if (zoom <= 100) center.current = { x: .5, y: .5 };
        box.scrollLeft = center.current.x * box.scrollWidth - box.clientWidth / 2;
        box.scrollTop = center.current.y * box.scrollHeight - box.clientHeight / 2;
    }, [zoom, fit]);

    return <>
        <div ref={view} className="mc-presentation" tabIndex={0} role="region"
            aria-label="Shared screen. Use plus and minus to zoom, arrow keys to pan and zero to fit."
            data-zoomed={zoom > 100}
            onKeyDown={e => {
                if (e.ctrlKey || e.metaKey || e.altKey) return;
                if (e.key === '+' || e.key === '=') setZoom(levels[step + 1] ?? zoom);
                else if (e.key === '-') setZoom(levels[step - 1] ?? zoom);
                else if (e.key === '0') setZoom(100);
            }}
            onScroll={e => {
                const box = e.currentTarget;
                center.current = {
                    x: (box.scrollLeft + box.clientWidth / 2) / box.scrollWidth,
                    y: (box.scrollTop + box.clientHeight / 2) / box.scrollHeight,
                };
            }}
            onPointerDown={e => {
                if (zoom <= 100 || e.button !== 0 || e.pointerType === 'touch') return;
                e.currentTarget.setPointerCapture(e.pointerId);
                drag.current = { x: e.clientX + e.currentTarget.scrollLeft, y: e.clientY + e.currentTarget.scrollTop };
            }}
            onPointerMove={e => {
                if (!drag.current || !e.currentTarget.hasPointerCapture(e.pointerId)) return;
                e.currentTarget.scrollTo(drag.current.x - e.clientX, drag.current.y - e.clientY);
            }}
            onLostPointerCapture={() => { drag.current = null; }}>
            {/* Real layout dimensions let LiveKit request more detail as the viewer zooms. */}
            <VideoTrack ref={video} trackRef={trackRef} draggable={false}
                style={fit && { width: Math.round(fit.width * zoom / 100), height: Math.round(fit.height * zoom / 100) }} />
        </div>
        <div className="mc-zoom" role="group" aria-label="Presentation zoom" onDoubleClick={e => e.stopPropagation()}>
            <button type="button" aria-label="Zoom out" title="Zoom out" disabled={step === 0} onClick={() => setZoom(levels[step - 1])}><Minus /></button>
            <select aria-label="Zoom level" title="Zoom level for your view" value={zoom} onChange={e => setZoom(Number(e.target.value))}>
                {levels.map(level => <option key={level} value={level}>{level}%</option>)}
            </select>
            <button type="button" aria-label="Zoom in" title="Zoom in" disabled={step === levels.length - 1} onClick={() => setZoom(levels[step + 1])}><Plus /></button>
            <button type="button" aria-label="Fit to screen" title="Fit to screen" onClick={() => setZoom(100)}><Scan /></button>
        </div>
    </>;
}
