import { useEffect, useRef, useState } from 'react';
import { motion } from 'framer-motion';
import { Maximize, Mic, MicOff, Minimize, SlidersHorizontal, Video, VideoOff, Volume2, X } from 'lucide-react';

export type Devices = { mic: boolean; cam: boolean; audioinput: string; videoinput: string; audiooutput: string };
export const initialDevices: Devices = { mic: true, cam: true, audioinput: '', videoinput: '', audiooutput: '' };
type Update = React.Dispatch<React.SetStateAction<Devices>>;

function usePreview(kind: 'audio' | 'video', enabled: boolean, id: string, update: Update) {
    const [stream, setStream] = useState<MediaStream>();
    const [error, setError] = useState('');
    useEffect(() => {
        if (!enabled) return;
        let active = true;
        let local: MediaStream | undefined;
        function fail() {
            if (!active) return;
            const mic = kind === 'audio';
            setError((mic ? 'Microphone' : 'Camera') + ' unavailable. Check permissions or select another device.');
            update(d => ({ ...d, [mic ? 'mic' : 'cam']: false, [kind + 'input']: '' }));
        }
        async function start() {
            const s = await navigator.mediaDevices.getUserMedia({ [kind]: id ? { deviceId: { exact: id } } : true });
            if (!active) { s.getTracks().forEach(t => t.stop()); return; }
            local = s;
            s.getTracks().forEach(t => t.onended = fail);
            setError('');
            setStream(s);
        }
        void start().catch(fail);
        return () => {
            active = false;
            local?.getTracks().forEach(t => t.stop());
            setStream(undefined);
        };
    }, [enabled, id, kind, update]);
    return { stream, error };
}

function Meter({ stream }: { stream: MediaStream }) {
    const meter = useRef<HTMLSpanElement>(null);
    useEffect(() => {
        if (!window.AudioContext) return;
        const ctx = new AudioContext();
        const analyser = ctx.createAnalyser();
        ctx.createMediaStreamSource(stream).connect(analyser);
        const samples = new Uint8Array(256);
        const timer = setInterval(() => {
            analyser.getByteTimeDomainData(samples);
            const level = Math.ceil((Math.max(...samples) - Math.min(...samples)) / 16);
            Array.from(meter.current?.children ?? []).forEach((bar, i) => bar.classList.toggle('lit', i < level));
        }, 80);
        return () => { clearInterval(timer); void ctx.close(); };
    }, [stream]);
    return <span className="gl-meter" ref={meter} role="img" aria-label="Microphone level">
        {[40, 60, 80, 100].map(height => <i key={height} style={{ height: height + '%' }} />)}
    </span>;
}

function SpeakerTest({ output }: { output: string }) {
    const player = useRef<HTMLAudioElement>(null);
    const [playing, setPlaying] = useState(false);
    const [error, setError] = useState(false);
    useEffect(() => {
        const audio = player.current!;
        return () => { audio.pause(); audio.currentTime = 0; };
    }, [output]);
    async function test() {
        const audio = player.current!;
        if (playing) { audio.pause(); return; }
        setError(false);
        setPlaying(true);
        try {
            if (audio.sinkId !== output && audio.setSinkId) await audio.setSinkId(output);
            audio.currentTime = 0;
            await audio.play();
        } catch { setError(true); setPlaying(false); }
    }
    return <>
        <audio ref={player} src="/guest-lobby/chime.wav" preload="none" onPause={() => setPlaying(false)} />
        <button type="button" className="gl-test" aria-pressed={playing} onClick={test}>
            <Volume2 />{playing ? 'Stop test' : error ? 'Retry test' : 'Test speaker'}
        </button>
    </>;
}

const rows = [
    ['audioinput', 'Microphone', Mic],
    ['audiooutput', 'Speakers', Volume2],
    ['videoinput', 'Camera', Video],
] as const;

export default function LobbyDevices({ devices, setDevices, name }: { devices: Devices; setDevices: Update; name: string }) {
    const mic = usePreview('audio', devices.mic, devices.audioinput, setDevices);
    const cam = usePreview('video', devices.cam, devices.videoinput, setDevices);
    const [list, setList] = useState<MediaDeviceInfo[]>([]);
    const [open, setOpen] = useState(false);
    const [expanded, setExpanded] = useState(false);
    const video = useRef<HTMLVideoElement>(null);
    const settings = useRef<HTMLDivElement>(null);
    const trigger = useRef<HTMLButtonElement>(null);

    useEffect(() => {
        if (video.current) video.current.srcObject = cam.stream ?? null;
    }, [cam.stream]);
    useEffect(() => {
        const media = navigator.mediaDevices;
        if (!media?.enumerateDevices) return;
        let active = true;
        const refresh = () => void media.enumerateDevices().then(items => {
            if (active) setList(items.filter(d => d.deviceId && d.deviceId !== 'default'));
        }).catch(() => { if (active) setList([]); });
        refresh();
        media.addEventListener('devicechange', refresh);
        return () => { active = false; media.removeEventListener('devicechange', refresh); };
    }, [mic.stream, cam.stream, open]);
    useEffect(() => {
        if (!open && !expanded) return;
        const outside = (e: Event) => {
            if (!settings.current?.contains(e.target as Node)) setOpen(false);
        };
        const escape = (e: KeyboardEvent) => {
            if (e.key !== 'Escape') return;
            if (open) trigger.current?.focus();
            setOpen(false);
            setExpanded(false);
        };
        document.addEventListener('pointerdown', outside);
        document.addEventListener('focusin', outside);
        document.addEventListener('keydown', escape);
        return () => {
            document.removeEventListener('pointerdown', outside);
            document.removeEventListener('focusin', outside);
            document.removeEventListener('keydown', escape);
        };
    }, [open, expanded]);

    const initials = name.trim().split(/\s+/).slice(0, 2).map(s => s[0]).join('').toUpperCase();
    return <>
        <div className={'gl-preview' + (expanded ? ' gl-expanded' : '')}>
            {cam.stream ? <video autoPlay playsInline muted ref={video} /> : <span>{initials || <VideoOff />}</span>}
            <small>Only you</small>
            <button type="button" aria-label={expanded ? 'Collapse preview' : 'Expand preview'} onClick={() => setExpanded(!expanded)}>
                {expanded ? <Minimize /> : <Maximize />}
            </button>
        </div>
        <div className="gl-controls">
            {(['mic', 'cam'] as const).map(key => {
                const Icon = key === 'mic' ? (devices.mic ? Mic : MicOff) : (devices.cam ? Video : VideoOff);
                const label = key === 'mic' ? 'Microphone' : 'Camera';
                return <button key={key} type="button" aria-label={label} title={label + (devices[key] ? ' on' : ' off')}
                    aria-pressed={devices[key]} onClick={() => setDevices(d => ({ ...d, [key]: !d[key] }))}>
                    <motion.span key={String(devices[key])} initial={{ scale: .65, rotate: -12 }} animate={{ scale: 1, rotate: 0 }}><Icon /></motion.span>
                </button>;
            })}
            <div ref={settings}>
                <button type="button" ref={trigger} aria-label="Device settings" title="Device settings" aria-expanded={open} onClick={() => setOpen(!open)}><SlidersHorizontal /></button>
                {open && <motion.div className="gl-settings" initial={{ opacity: 0, y: -5 }} animate={{ opacity: 1, y: 0 }} transition={{ duration: .2 }}>
                    <strong>Device settings</strong>
                    <button type="button" aria-label="Close settings" onClick={() => { setOpen(false); trigger.current?.focus(); }}><X /></button>
                    {rows.map(([kind, label, Icon]) => {
                        const unsupported = kind === 'audiooutput' && !('setSinkId' in HTMLMediaElement.prototype);
                        return <div key={kind}>
                            <Icon />
                            <select aria-label={label} value={devices[kind]} disabled={unsupported}
                                onChange={e => setDevices({ ...devices, [kind]: e.target.value })}>
                                <option value="">{unsupported ? 'System speakers' : 'Default ' + label.toLowerCase()}</option>
                                {list.filter(d => d.kind === kind).map((d, i) => <option key={d.deviceId} value={d.deviceId}>{d.label || label + ' ' + (i + 1)}</option>)}
                            </select>
                            {kind === 'audioinput' && mic.stream && <Meter stream={mic.stream} />}
                        </div>;
                    })}
                </motion.div>}
            </div>
            <SpeakerTest output={devices.audiooutput} />
        </div>
        {(mic.error || cam.error) && <p role="status">{mic.error} {cam.error}</p>}
    </>;
}
