'use client';

import { useEffect } from 'react';
import { useAuth } from '@/frontend/context/AuthContext';
import { requestForToken } from '@/frontend/lib/firebase';
import { pushBrowserId, updateBrowserPush, withPushRegistrationLock } from '@/frontend/lib/push-registration';

export function useFCM() {
    const { user } = useAuth();
    const userId = user?.id;

    useEffect(() => {
        if (!userId) return;
        let current = true;
        let syncing = false;

        const sync = async () => {
            if (syncing || !current) return;
            syncing = true;
            try {
                const token = await requestForToken();
                if (!current) return;
                await withPushRegistrationLock(async () => {
                    if (!current) return;
                    const browser = pushBrowserId(Boolean(token));
                    if (browser) await updateBrowserPush(userId, browser, token);
                });
            } catch (error) {
                console.warn('[FCM] Could not sync this browser’s push registration:', error);
            } finally {
                syncing = false;
            }
        };

        const onVisible = () => {
            if (document.visibilityState === 'visible') void sync();
        };
        void sync();
        document.addEventListener('notification-permission-granted', sync);
        document.addEventListener('visibilitychange', onVisible);
        return () => {
            current = false;
            document.removeEventListener('notification-permission-granted', sync);
            document.removeEventListener('visibilitychange', onVisible);
        };
    }, [userId]);
}
