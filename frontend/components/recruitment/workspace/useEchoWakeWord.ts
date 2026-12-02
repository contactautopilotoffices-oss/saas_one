import { useCallback, useEffect, useEffectEvent, useRef, useState } from 'react';

type Recognition = {
    processLocally: boolean;
    lang: string;
    continuous: boolean;
    onstart: (() => void) | null;
    onend: (() => void) | null;
    onerror: ((event: { error: string }) => void) | null;
    onresult: ((event: {
        resultIndex: number;
        results: ArrayLike<{ isFinal: boolean; 0: { transcript: string } }>;
    }) => void) | null;
    start(): void;
    abort(): void;
};
type LocalRecognition = {
    new (): Recognition;
    install(options: { langs: string[]; processLocally: true }): Promise<boolean>;
};

const LANG = 'en-US';
const browserRecognition = () => {
    const browser = window as Window & { SpeechRecognition?: LocalRecognition; webkitSpeechRecognition?: LocalRecognition };
    return browser.SpeechRecognition ?? browser.webkitSpeechRecognition;
};

export async function prepareEchoWakeWord(): Promise<string | null> {
    const Speech = browserRecognition();
    if (!Speech?.install) return 'On-device hands-free voice is unavailable in this browser. You can still tap to talk or type.';
    try {
        const installed = await Speech.install({ langs: [LANG], processLocally: true });
        return installed ? null : 'The browser could not install the speech language pack. Try again or tap to talk.';
    } catch {
        return 'The browser could not enable on-device voice. You can still tap to talk or type.';
    }
}

export function useEchoWakeWord(enabled: boolean, onTranscript: (text: string) => void, onUnavailable: (hint: string) => void) {
    const [ready, setReady] = useState(false);
    const stopRef = useRef<(() => void) | null>(null);
    const stop = useCallback(() => stopRef.current?.(), []);
    const transcript = useEffectEvent(onTranscript);
    const unavailable = useEffectEvent(onUnavailable);

    useEffect(() => {
        if (!enabled) return;
        let recognition: Recognition | undefined;
        let restart: ReturnType<typeof setTimeout> | undefined;
        let failed = false;
        const stopListening = () => {
            clearTimeout(restart);
            if (recognition) {
                recognition.onstart = recognition.onend = recognition.onerror = recognition.onresult = null;
                recognition.abort();
                recognition = undefined;
            }
            setReady(false);
        };
        const fail = (hint: string) => {
            failed = true;
            stopListening();
            unavailable(hint);
        };
        const startListening = () => {
            if (failed || recognition || document.visibilityState !== 'visible') return;
            const Speech = browserRecognition();
            if (!Speech?.install) {
                fail('On-device hands-free voice is unavailable in this browser. You can still tap to talk or type.');
                return;
            }
            const rec = new Speech();
            if (!('processLocally' in rec)) {
                fail('This browser cannot listen on-device. You can still tap to talk or type.');
                return;
            }
            recognition = rec;
            rec.processLocally = true;
            rec.lang = LANG;
            rec.continuous = true;
            rec.onstart = () => setReady(true);
            rec.onresult = event => {
                for (let i = event.resultIndex; i < event.results.length && recognition === rec; i++) {
                    const result = event.results[i];
                    if (result.isFinal) transcript(result[0].transcript);
                }
            };
            rec.onerror = ({ error }) => {
                if (error === 'no-speech' || error === 'aborted') return;
                fail(error === 'not-allowed' || error === 'service-not-allowed'
                    ? 'Allow microphone access in your browser and turn hands-free on again.'
                    : 'Hands-free voice stopped. Turn it on again or tap to talk.');
            };
            rec.onend = () => {
                recognition = undefined;
                setReady(false);
                restart = setTimeout(startListening, 350);
            };
            try { rec.start(); }
            catch { fail('Hands-free voice could not start. Turn it on again or tap to talk.'); }
        };
        const onVisibility = () => {
            if (document.visibilityState === 'visible') startListening();
            else stopListening();
        };
        stopRef.current = stopListening;
        document.addEventListener('visibilitychange', onVisibility);
        window.addEventListener('pagehide', stopListening);
        window.addEventListener('pageshow', startListening);
        startListening();
        return () => {
            stopRef.current = null;
            document.removeEventListener('visibilitychange', onVisibility);
            window.removeEventListener('pagehide', stopListening);
            window.removeEventListener('pageshow', startListening);
            stopListening();
        };
    }, [enabled]);
    return { ready, stop };
}
