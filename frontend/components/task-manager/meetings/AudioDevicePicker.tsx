import { useEffect, useId, useState } from 'react';
import { RoomEvent, supportsAudioOutputSelection, type Room } from 'livekit-client';

type AudioKind = 'audioinput' | 'audiooutput';
type AudioMediaDevices = MediaDevices & { selectAudioOutput?: () => Promise<MediaDeviceInfo> };

const LABELS = { audioinput: 'Microphone', audiooutput: 'Speakers or headphones' };

export default function AudioDevicePicker({ room }: { room: Room }) {
    const pickerId = useId();
    const media = navigator.mediaDevices as AudioMediaDevices | undefined;
    const canSelectOutput = supportsAudioOutputSelection();
    const [devices, setDevices] = useState<MediaDeviceInfo[]>([]);
    const [microphone, setMicrophone] = useState(() => room.getActiveDevice('audioinput') || 'default');
    const [output, setOutput] = useState(() => room.getActiveDevice('audiooutput') || 'default');
    const [busy, setBusy] = useState(false);
    const [error, setError] = useState('');

    useEffect(() => {
        if (!media) return;
        let current = true;
        const refresh = () => {
            void media.enumerateDevices().then(list => {
                if (current) setDevices(list);
            }).catch(() => {
                if (current) setError('Could not list audio devices.');
            });
        };
        const activeChanged = (kind: MediaDeviceKind) => {
            if (kind === 'audioinput') setMicrophone(room.getActiveDevice(kind) || 'default');
            if (kind === 'audiooutput') setOutput(room.getActiveDevice(kind) || 'default');
            refresh();
        };
        refresh();
        media.addEventListener('devicechange', refresh);
        room.on(RoomEvent.ActiveDeviceChanged, activeChanged);
        return () => {
            current = false;
            media.removeEventListener('devicechange', refresh);
            room.off(RoomEvent.ActiveDeviceChanged, activeChanged);
        };
    }, [media, room]);

    async function detectMicrophones() {
        if (!media) return;
        setBusy(true);
        setError('');
        let stream: MediaStream | undefined;
        try {
            stream = await media.getUserMedia({ audio: true });
            setDevices(await media.enumerateDevices());
        } catch {
            setError('Allow microphone access in your browser to list available microphones.');
        } finally {
            stream?.getTracks().forEach(track => track.stop());
            setBusy(false);
        }
    }

    async function select(kind: AudioKind, id?: string) {
        setBusy(true);
        setError('');
        try {
            const chosen = id === undefined ? await media?.selectAudioOutput?.() : undefined;
            const deviceId = chosen?.deviceId ?? id;
            if (deviceId === undefined) return;
            const useDefault = deviceId === 'default';
            let targetId = deviceId;
            if (useDefault) {
                targetId = kind === 'audiooutput' ? '' : devices.find(device => device.kind === 'audioinput' && device.deviceId)?.deviceId ?? 'default';
            }
            if (!(await room.switchActiveDevice(kind, targetId, targetId !== 'default'))) throw new Error('Device switch failed');
            const activeId = room.getActiveDevice(kind) || deviceId;
            if (kind === 'audioinput') setMicrophone(activeId);
            else setOutput(activeId);
            if (chosen) setDevices(list => list.some(device => device.deviceId === chosen.deviceId && device.kind === chosen.kind) ? list : [...list, chosen]);
        } catch (cause) {
            if (id !== undefined || !(cause instanceof DOMException) || cause.name !== 'NotAllowedError') {
                setError(`Could not switch ${kind === 'audioinput' ? 'microphones' : 'speakers or headphones'}. Check that the device is connected and allowed by your browser.`);
            }
        } finally {
            setBusy(false);
        }
    }

    function renderSelect(kind: AudioKind, selected: string) {
        const available = devices.filter(device => device.kind === kind && device.deviceId && device.deviceId !== 'default');
        const missing = selected !== 'default' && !available.some(device => device.deviceId === selected);
        const id = `${pickerId}-${kind}`;
        return (
            <div className="space-y-1">
                <label htmlFor={id} className="block text-xs font-semibold">{LABELS[kind]}</label>
                <select id={id} value={selected} onChange={e => void select(kind, e.target.value)}
                    disabled={busy || !media} className="block w-full rounded-lg border border-zinc-300 bg-white px-2 py-2 text-sm font-normal disabled:opacity-60">
                    <option value="default">System default</option>
                    {missing && <option value={selected} disabled>Current device</option>}
                    {available.map((device, index) => (
                        <option key={device.deviceId} value={device.deviceId}>{device.label || `${kind === 'audioinput' ? 'Microphone' : 'Audio output'} ${index + 1}`}</option>
                    ))}
                </select>
            </div>
        );
    }

    return (
        <div className="space-y-3 px-3 py-2 text-zinc-900">
            <h2 className="text-sm font-bold">Audio devices</h2>
            {renderSelect('audioinput', microphone)}
            {media && !devices.some(device => device.kind === 'audioinput' && device.label) && (
                <button type="button" disabled={busy} onClick={() => void detectMicrophones()} className="text-xs font-semibold text-indigo-700 hover:underline disabled:opacity-60">
                    Detect microphones
                </button>
            )}
            {canSelectOutput ? renderSelect('audiooutput', output) : (
                <p className="text-xs text-zinc-600">This browser uses the system default speakers or headphones.</p>
            )}
            {canSelectOutput && media?.selectAudioOutput && (
                <button type="button" disabled={busy} onClick={() => void select('audiooutput')} className="text-xs font-semibold text-indigo-700 hover:underline disabled:opacity-60">
                    Choose another output
                </button>
            )}
            {error && <p role="alert" className="text-xs text-red-700">{error}</p>}
        </div>
    );
}
