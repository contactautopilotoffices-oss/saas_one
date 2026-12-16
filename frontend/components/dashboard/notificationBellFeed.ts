'use client';

import type { RealtimeChannel, SupabaseClient } from '@supabase/supabase-js';

/**
 * One live-update channel per browser tab for every mounted NotificationBell and PendingActionsBell (the mobile header,
 * context bar, app header and some dashboards each mount one, so a tab held 3-4 bells x 5 channels). Bells register a listener here;
 * the channel opens with the first and closes shortly after the last leaves, so a bell re-mounting does not re-join.
 *
 * Only tables in the supabase_realtime publication can send events. On 2026-12-16 that list held pending_actions and
 * petty_cash_requests but not notifications, hr_tickets or hr_ticket_comments, so the bell's old channels on those
 * three never delivered anything; the bell still refreshes for them on window focus and the app's own events.
 *
 * When the channel fails (CHANNEL_ERROR / TIMED_OUT, e.g. while the database is overloaded) it is closed and retried
 * after 15 s, 30 s, 60 s ... up to 5 min, instead of the client library re-joining it every few seconds.
 */
/** Called with the table that changed, or '*' after a reconnect (anything may have changed while it was down). */
export type FeedListener = (table: 'pending_actions' | 'petty_cash_requests' | '*') => void;

type Feed = {
    listeners: Set<FeedListener>;
    channel: RealtimeChannel | null;
    closeTimer: ReturnType<typeof setTimeout> | null;
    retryTimer: ReturnType<typeof setTimeout> | null;
    failures: number;
};

const feeds = new Map<string, Feed>();
const tabId = Math.random().toString(36).slice(2, 10);
// supabase.channel(name) hands back an existing channel of the same name, even one still being removed; a fresh name per
// opening keeps a quick re-open from landing on the closing channel.
let openings = 0;

function openChannel(supabase: SupabaseClient, key: string, userId: string, orgId: string, feed: Feed) {
    const notify = (table: Parameters<FeedListener>[0]) => feed.listeners.forEach(listener => listener(table));
    const petty = orgId
        ? { event: '*' as const, schema: 'public', table: 'petty_cash_requests', filter: `organization_id=eq.${orgId}` }
        : { event: '*' as const, schema: 'public', table: 'petty_cash_requests' };
    feed.channel = supabase
        .channel(`notif-bell-${userId}-${orgId || 'none'}-${tabId}-${++openings}`)
        .on('postgres_changes', { event: '*', schema: 'public', table: 'pending_actions', filter: `recipient_id=eq.${userId}` }, () => notify('pending_actions'))
        .on('postgres_changes', petty, () => notify('petty_cash_requests'))
        .subscribe(status => {
            if (status === 'SUBSCRIBED') { feed.failures = 0; return; }
            if ((status !== 'CHANNEL_ERROR' && status !== 'TIMED_OUT') || feed.retryTimer || feeds.get(key) !== feed) return;
            closeChannel(supabase, feed);
            const wait = Math.min(300_000, 15_000 * 2 ** feed.failures);
            feed.failures += 1;
            feed.retryTimer = setTimeout(() => {
                feed.retryTimer = null;
                if (feeds.get(key) !== feed || !feed.listeners.size) return;
                openChannel(supabase, key, userId, orgId, feed);
                notify('*'); // catch up on anything missed while the channel was down
            }, wait);
        });
}

function closeChannel(supabase: SupabaseClient, feed: Feed) {
    const channel = feed.channel;
    feed.channel = null;
    if (channel) void supabase.removeChannel(channel);
}

/** Calls onChange when this user's pending actions or the organisation's petty cash requests change. Returns the unsubscribe. */
export function subscribeBellFeed(supabase: SupabaseClient, userId: string, orgId: string, onChange: FeedListener): () => void {
    const key = `${userId}|${orgId}`;
    let feed = feeds.get(key);
    if (!feed) {
        feed = { listeners: new Set(), channel: null, closeTimer: null, retryTimer: null, failures: 0 };
        feeds.set(key, feed);
    }
    const current = feed;
    if (current.closeTimer) { clearTimeout(current.closeTimer); current.closeTimer = null; }
    current.listeners.add(onChange);
    if (!current.channel && !current.retryTimer) openChannel(supabase, key, userId, orgId, current);

    return () => {
        current.listeners.delete(onChange);
        if (current.listeners.size || current.closeTimer) return;
        current.closeTimer = setTimeout(() => {
            current.closeTimer = null;
            if (current.listeners.size) return;
            if (current.retryTimer) { clearTimeout(current.retryTimer); current.retryTimer = null; }
            closeChannel(supabase, current);
            if (feeds.get(key) === current) feeds.delete(key);
        }, 2_000);
    };
}

const inFlight = new Map<string, Promise<unknown>>();

/** Bells mounted together ask for the same data at the same moment; they share one load instead of each running it. */
export function sharedBellLoad<T>(key: string, load: () => Promise<T>): Promise<T> {
    const running = inFlight.get(key) as Promise<T> | undefined;
    if (running) return running;
    const started = load().finally(() => inFlight.delete(key));
    inFlight.set(key, started);
    return started;
}
