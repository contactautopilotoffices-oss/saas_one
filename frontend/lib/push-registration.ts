const BROWSER_KEY = 'fcm_browser_instance_id';
let pending = Promise.resolve<unknown>(undefined);

export function pushBrowserId(create = false): string | null {
    try {
        const existing = localStorage.getItem(BROWSER_KEY);
        if (existing || !create) return existing;
        const id = crypto.randomUUID();
        localStorage.setItem(BROWSER_KEY, id);
        return id;
    } catch {
        return null;
    }
}

export async function withPushRegistrationLock(operation: () => Promise<void>): Promise<void> {
    if (navigator.locks) {
        await navigator.locks.request('autopilot-push-registration', operation);
        return;
    }
    const next = pending.then(operation);
    pending = next.catch(() => undefined);
    return next;
}

export async function updateBrowserPush(userId: string | undefined, browser: string, token: string | null, method: 'POST' | 'DELETE' = 'POST') {
    const response = await fetch('/api/push-tokens', {
        method,
        headers: { 'Content-Type': 'application/json' },
        body: JSON.stringify({ user_id: userId, token, browser, device_info: navigator.userAgent }),
        ...(method === 'DELETE' ? { signal: AbortSignal.timeout(5000) } : {}),
        keepalive: true,
    });
    if (!response.ok) throw new Error(`Push registration update failed (${response.status})`);
}

export async function disconnectBrowserPush(userId?: string) {
    const browser = pushBrowserId();
    if (!browser) return;
    try {
        await updateBrowserPush(userId, browser, null, 'DELETE');
    } catch (error) {
        console.warn('[FCM] Could not disconnect this browser from push notifications:', error);
        try {
            const registration = await navigator.serviceWorker?.getRegistration();
            await (await registration?.pushManager.getSubscription())?.unsubscribe();
        } catch (subscriptionError) {
            console.warn('[FCM] Could not remove the local push subscription:', subscriptionError);
        }
    }
}
