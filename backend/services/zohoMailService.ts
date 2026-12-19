import { createHash } from 'node:crypto';
import { postZohoToken, zohoApps } from '@/backend/lib/mail/oauth';
/**
 * Zoho Mail REST client for the shared purchase@ mailbox.
 *
 * Deliberately a separate OAuth client from Books/SSO: this one needs only
 * ZohoMail.messages.READ. Mirrors ZohoService.getAccessToken (same refresh-token
 * flow, same data-centre pin) so both behave identically when misconfigured.
 */

export class ZohoMailSendError extends Error {
    constructor(message: string, public readonly rejected: boolean) { super(message); }
}

export interface ZohoMailMessage {
    messageId: string;
    threadId: string;
    folderId: string | null;
    subject: string;
    summary: string;
    fromAddress: string;
    /** The display name on the From header, when there is one. "Vidya Pawar". */
    fromName: string | null;
    toAddress: string[];
    ccAddress: string[];
    sentAt: string;             // ISO
    hasAttachment: boolean;
    /**
     * The RFC 822 Message-ID header — what In-Reply-To/References actually need,
     * as opposed to `messageId` above, which is Zoho's INTERNAL numeric id and
     * threads nothing outside Zoho. Present only when Zoho's payload carried it.
     */
    rfcMessageId: string | null;
}

/** A listed message plus the fields the mail archive needs and the digest does not. */
export interface ZohoMailListItem extends ZohoMailMessage {
    unread?: boolean; flagged?: boolean;
    /**
     * Zoho's sentDateInGMT. Derived from the email's Date header, so the same in
     * every mailbox holding a copy — but shifted +7h (measured 2026-10-06), so
     * usable as a fingerprint and NOT as a time.
     */
    sentHeaderMs: number | null;
    sizeBytes: number | null;
}

/** Caller-supplied OAuth grant for a mailbox or task connection. */
export type ZohoMailGrant = { refreshToken: string; dc: string; clientId?: string; clientSecret?: string; legacyApps?: { clientId: string; clientSecret: string }[]; rememberClient?: (id: string) => Promise<void> };

/** Where a token comes from: an env grant prefix, or a mailbox connected through the console. */
export type MailSource = { prefix: string } | { grant: ZohoMailGrant };

export interface ZohoMailAttachment {
    attachmentId: string;
    attachmentName: string;
    mimeType: string;
    attachmentSize: number;
}

export interface ZohoMailThread {
    threadId: string;
    subject: string;
    participants: string[];
    messages: ZohoMailMessage[];    // oldest -> newest
    lastMessageAt: string;
}

interface ListOptions {
    /** Only messages newer than this are kept (the view API has no server-side date filter). */
    since?: Date;
    /** Hard ceiling on messages pulled; also bounded by the page cap below. */
    limit?: number;
    folderId?: string;
    /**
     * Which mailbox in the grant to read. One Zoho grant (one refresh token)
     * can cover several shared mailboxes — purchase@, support@, sites@ — and
     * this picks the account for the address instead of the env default. It is
     * what lets an agent poll MANY addresses without a new env prefix each.
     */
    address?: string;
}

const PAGE_SIZE = 200;          // Zoho Mail caps `limit` at 200
const MAX_PAGES = 15;           // hard cap: 15 × 200 = 3k messages per sync

/**
 * Which env set the client reads. The purchase mailbox uses ZOHO_MAIL_*; the
 * electricity bills mailbox is a separate OAuth client + refresh token pinned under
 * ZOHO_ELEC_MAIL_* (plan §9 items 1–2: forwarding goes via SMTP, never Zoho send
 * scope). Everything keys off the prefix so both mailboxes share one code path.
 */
export type ZohoMailEnv = string;

/**
 * Every Zoho grant this deployment holds, in priority order.
 *
 * A grant is tied to ONE Zoho account and can only reach that account's
 * mailboxes — `purchase@worksquare.in` cannot read anybody else's inbox, and
 * should not be able to. So an agent whose replies land in a different mailbox
 * needs its own grant, and the code must be able to hold more than two.
 *
 * Discovered from the environment rather than hardcoded, so adding a mailbox
 * is a credential change and not a code change. Any `<PREFIX>_CLIENT_ID` +
 * `_CLIENT_SECRET` + `_REFRESH_TOKEN` triple is a usable grant.
 */
export function zohoMailGrants(): ZohoMailEnv[] {
    const known = new Set<string>(['ZOHO_MAIL', 'ZOHO_ELEC_MAIL']);
    for (const k of Object.keys(process.env)) {
        const m = /^(ZOHO_[A-Z0-9_]*MAIL)_CLIENT_ID$/.exec(k);
        if (m) known.add(m[1]);
    }
    return [...known].filter(isZohoMailConfigured);
}

/** grant prefix that owns an address, once proven. Saves re-probing every poll. */
const grantForAddress = new Map<string, ZohoMailEnv>();

/**
 * Which grant can actually read this mailbox. Probes each configured grant's
 * account list once and remembers the answer.
 *
 * Returns null when no grant holds it — which is a real answer the caller must
 * surface, not something to paper over by falling back to the default grant and
 * silently reading the wrong inbox.
 */
export async function grantOwning(address: string): Promise<ZohoMailEnv | null> {
    const want = address.trim().toLowerCase();
    if (!want) return null;
    const cached = grantForAddress.get(want);
    if (cached) return cached;
    for (const prefix of zohoMailGrants()) {
        try {
            const accounts = await ZohoMailService.listAccountAddresses(prefix);
            if (accounts.includes(want)) { grantForAddress.set(want, prefix); return prefix; }
        } catch { /* try the next grant */ }
    }
    return null;
}

const env = (prefix: ZohoMailEnv, key: string) => process.env[`${prefix}_${key}`];

/** True when the shared-mailbox integration has enough env to run at all. */
export function isZohoMailConfigured(prefix: ZohoMailEnv = 'ZOHO_MAIL'): boolean {
    return !!(env(prefix, 'CLIENT_ID') && env(prefix, 'CLIENT_SECRET') && env(prefix, 'REFRESH_TOKEN'));
}

/** The mailbox this integration watches; classification keys off it to tell inbound from outbound. */
export function mailboxAddress(prefix: ZohoMailEnv = 'ZOHO_MAIL'): string {
    const fallback = prefix === 'ZOHO_ELEC_MAIL' ? 'electricity@worksquare.in' : 'purchase@worksquare.in';
    return (env(prefix, 'ADDRESS') || fallback).toLowerCase();
}

/**
 * Access tokens live about an hour. Zoho rate-limits how many a refresh token
 * may mint, so minting a fresh one for every single API call is not merely
 * wasteful — it takes the integration down.
 *
 * That is exactly what happened: a burst of diagnostic calls exhausted the
 * quota, every subsequent refresh came back `invalid_client`, and the failure
 * read as dead credentials. It was self-inflicted, and it compounded, because
 * a FAILED call tries the fallback data centre too and therefore burns two
 * refreshes instead of one. Left alone, four polls an hour across two
 * mailboxes would have kept re-minting for no reason.
 *
 * Cached per env prefix, with a minute of headroom before expiry.
 */
const tokenCache = new Map<string, { token: string; apiDomain: string; expiresAt: number }>();
const TOKEN_SAFETY_MS = 60_000;

export class ZohoMailService {
    private static async getAccessToken(prefix: ZohoMailEnv = 'ZOHO_MAIL'): Promise<{ token: string; apiDomain: string }> {
        const cached = tokenCache.get(prefix);
        if (cached && cached.expiresAt > Date.now()) {
            return { token: cached.token, apiDomain: cached.apiDomain };
        }
        const clientId = env(prefix, 'CLIENT_ID');
        const clientSecret = env(prefix, 'CLIENT_SECRET');
        const refreshToken = env(prefix, 'REFRESH_TOKEN');

        if (!clientId || !clientSecret || !refreshToken) {
            throw new Error(`Zoho Mail credentials missing in .env (${prefix}_CLIENT_ID / ${prefix}_CLIENT_SECRET / ${prefix}_REFRESH_TOKEN)`);
        }

        // Refresh tokens are data-centre locked. <PREFIX>_DC pins the right one
        // (com/in/eu/…); the others are tried as a fallback for unset/misconfigured envs.
        const preferred = (env(prefix, 'DC') || 'com').replace(/^\.+/, '').trim();
        const domains = [preferred, ...['com', 'in'].filter(d => d !== preferred)];
        let lastError: unknown = null;

        for (const tld of domains) {
            try {
                const params = new URLSearchParams({
                    refresh_token: refreshToken,
                    client_id: clientId,
                    client_secret: clientSecret,
                    grant_type: 'refresh_token',
                });

                const res = await postZohoToken(`https://accounts.zoho.${tld}/oauth/v2/token`, params);

                const data = await res.json();
                if (res.ok && data.access_token) {
                    const apiDomain = this.mailApiDomain(data.api_domain, tld, prefix);
                    const ttlMs = Math.max(0, (Number(data.expires_in) || 3600) * 1000 - TOKEN_SAFETY_MS);
                    tokenCache.set(prefix, { token: data.access_token, apiDomain, expiresAt: Date.now() + ttlMs });
                    return { token: data.access_token, apiDomain };
                }
                lastError = data;
                // `invalid_client` from the CONFIGURED data centre is either bad
                // credentials or an exhausted quota. Trying the other DC cannot
                // fix either, and doubles the spend that caused the second one.
                if (tld === preferred && data?.error === 'invalid_client') break;
            } catch (err) {
                lastError = err;
            }
        }

        console.error('Zoho Mail Token Error:', lastError);
        const hint = (lastError as { error?: string })?.error === 'invalid_client'
            ? ` The credentials may be correct and the refresh QUOTA exhausted — verify by minting one token by hand before changing anything.`
            : '';
        throw new Error(`Failed to refresh Zoho Mail access token. Check ${prefix}_* credentials and ${prefix}_DC.${hint}`);
    }

    /**
     * Mail does not live on the zohoapis host the token response advertises — it is
     * served from mail.zoho.<tld>. Reuse the api_domain only to learn which DC the
     * token actually belongs to.
     */
    private static mailApiDomain(apiDomain: string | undefined, tld: string, prefix: ZohoMailEnv): string {
        const override = env(prefix, 'API_DOMAIN');
        if (override) return override.replace(/\/+$/, '');
        const fromApi = typeof apiDomain === 'string' ? apiDomain.match(/zohoapis\.([a-z.]+)$/i)?.[1] : null;
        return `https://mail.zoho.${fromApi || tld}`;
    }

    private static accountCache = new Map<string, string>();

    /**
     * The Zoho account id for an address, resolved from the TOKEN rather than
     * from an env prefix. A console-connected mailbox has no prefix to name.
     * With no address, the grant's first (and for a personal grant, only)
     * account is used.
     */
    private static async accountIdFor(token: string, apiDomain: string, address?: string): Promise<string> {
        const want = (address ?? '').trim().toLowerCase();
        const cacheKey = `tok:${token.slice(-10)}:${want}`;
        const cached = this.accountCache.get(cacheKey);
        if (cached) return cached;

        const res = await mailRead(apiDomain + '/api/accounts', token);
        const data = await res.json().catch(() => null);
        const accounts = (data?.data ?? []) as Array<{ accountId?: string; primaryEmailAddress?: string; emailAddress?: Array<{ mailId?: string }> }>;

        const match = want
            ? accounts.find((a) =>
                String(a?.primaryEmailAddress ?? '').toLowerCase() === want
                || (a?.emailAddress ?? []).some((e) => String(e?.mailId ?? '').toLowerCase() === want))
            : accounts[0];

        if (!match?.accountId) {
            throw new Error(want
                ? `This mailbox connection does not contain "${want}". Connect that mailbox from the Agent Console.`
                : 'This mailbox connection lists no account.');
        }
        this.accountCache.set(cacheKey, String(match.accountId));
        return String(match.accountId);
    }

    private static async accountId(token: string, apiDomain: string, prefix: ZohoMailEnv, address?: string): Promise<string> {
        const wanted = (address ?? mailboxAddress(prefix)).toLowerCase();
        // The env ACCOUNT_ID is the DEFAULT mailbox's id. It must not be handed to
        // a different address — that would read purchase@ while claiming support@.
        const configured = env(prefix, 'ACCOUNT_ID');
        if (configured && wanted === mailboxAddress(prefix)) return configured;
        const cached = this.accountCache.get(`${prefix}:${wanted}`);
        if (cached) return cached;

        // Self-service fallback so the integration works with creds alone; the account
        // id is stable, so setting <PREFIX>_ACCOUNT_ID saves this round trip.
        const res = await fetch(`${apiDomain}/api/accounts`, {
            headers: { 'Authorization': `Zoho-oauthtoken ${token}` },
        });
        const data = await res.json().catch(() => null);
        const accounts: any[] = data?.data || [];
        const match = accounts.find(a =>
            String(a?.primaryEmailAddress || '').toLowerCase() === wanted
            || (a?.emailAddress || []).some((e: any) => String(e?.mailId || '').toLowerCase() === wanted),
        );

        // NO `|| accounts[0]` fallback. The self-client is normally provisioned under an
        // admin's own Zoho account (a shared mailbox has no interactive login), so the
        // first listed account is usually that admin's PRIVATE inbox — which would then be
        // ingested and published to the whole org with no error logged.
        if (!match?.accountId) {
            console.error('Zoho Mail Accounts Error: no account matched', wanted, data);
            throw new Error(
                `The Zoho Mail grant does not contain the mailbox "${wanted}". Set ${prefix}_ACCOUNT_ID (or correct ${prefix}_ADDRESS).`,
            );
        }
        this.accountCache.set(`${prefix}:${wanted}`, String(match.accountId));
        return String(match.accountId);
    }

    /**
     * Read using a grant handed in at call time — a mailbox connected through
     * the console rather than named in the environment. Same code path; the
     * only difference is where the refresh token came from.
     */
    static async listMessagesWithGrant(
        options: ListOptions,
        grant: { refreshToken: string; dc: string },
    ): Promise<ZohoMailMessage[]> {
        const t = await this.tokenFromGrant(grant);
        return this.listMessagesRaw(options, t.token, t.apiDomain);
    }

    static async getMessageContentWithGrant(
        messageId: string, folderId: string | null | undefined,
        grant: ZohoMailGrant, address?: string,
    ): Promise<{ subject: string; content: string; fromAddress: string; rfcMessageId: string | null }> {
        const t = await this.tokenFromGrant(grant);
        return this.getMessageContentRaw(messageId, folderId, t.token, t.apiDomain, address);
    }

    /**
     * ONE page of the mailbox, newest first, at an exact position. For the mail
     * archive's history crawler, which walks a whole mailbox a page per call and
     * keeps its own bookmark between runs; listMessages() pages internally and
     * stops at a date, so it cannot resume.
     *
     * Also keeps what listMessages() drops: Zoho's sent-time field — identical in
     * every mailbox the email landed in, unlike receivedTime — and the size. `fetched` counts every row Zoho returned,
     * undated ones included, so a bookmark advances by the true page length.
     */
    static async listPage(
        source: MailSource,
        opts: { start: number; limit?: number; address?: string; folderId?: string; searchKey?: string; flagged?: boolean; includeSent?: boolean; live?: boolean; receivedBefore?: number },
    ): Promise<{ items: ZohoMailListItem[]; fetched: number }> {
        const { token, apiDomain } = await this.tokenFor(source);
        const address = opts.address ?? ('prefix' in source ? mailboxAddress(source.prefix) : undefined);
        const acct = await this.accountIdFor(token, apiDomain, address);
        const params = new URLSearchParams({
            start: String(Math.max(1, opts.start)),     // 1-based
            limit: String(Math.min(PAGE_SIZE, opts.limit ?? PAGE_SIZE)),
            includeto: 'true',
        });
        if (opts.folderId) {
            params.set('folderId', opts.folderId);
            params.set('sortBy', 'date');
            params.set('sortorder', 'false');
        }
        if (opts.searchKey) {
            params.set('searchKey', opts.searchKey);
            params.set('receivedTime', String(opts.receivedBefore ?? Date.now()));
        } else if (opts.live) params.set('includearchive', String(!!opts.flagged));
        if (opts.includeSent) params.set('includesent','true');
        if (opts.flagged) params.set('flaggedMails', 'true');
        const res = await mailRead(apiDomain + '/api/accounts/' + acct + '/messages/' + (opts.searchKey ? 'search' : 'view') + '?' + params, token);
        const data = await mailJson(res);
        if (!res.ok || !Array.isArray(data?.data)) {
            // Past the last email Zoho answers 404 / "no records": the end, not a failure.
            if (res.status === 404 || data?.status?.code === 404) return { items: [], fetched: 0 };
            throw new Error(`HTTP ${res.status}: ${data?.data?.errorCode || data?.status?.description || 'Failed to list messages from Zoho Mail'}`);
        }
        const items: ZohoMailListItem[] = [];
        for (const m of data.data as Array<Record<string, unknown>>) {
            const msg = this.toMessage({ ...m, receivedTime: m.receivedTime ?? m.receivedtime });
            if (!msg) continue;
            const sent = Number(m?.sentDateInGMT);
            const size = Number(m?.size);
            items.push({
                ...msg,
                unread: ['0','unread'].includes(String(m.status)),
                flagged: !['','0','flag_not_set'].includes(String(m.flagid ?? '')),
                sentHeaderMs: Number.isFinite(sent) && sent > 0 ? sent : null,
                sizeBytes: Number.isFinite(size) && size >= 0 ? size : null,
            });
        }
        return { items, fetched: data.data.length };
    }

    /** The mailbox's folders, so the archive can leave out Spam, Trash and Drafts. */
    static async messageDetails(grant: ZohoMailGrant, address: string, folder: string, id: string) {
        if (!/^\d+$/.test(folder) || !/^\d+$/.test(id)) throw new Error('Invalid Zoho reference');
        const {token, apiDomain} = await this.tokenFromGrant(grant);
        const account = await this.accountIdFor(token, apiDomain, address);
        const res = await mailRead(apiDomain + '/api/accounts/' + account + '/folders/' + folder + '/messages/' + id + '/details', token);
        const payload = await mailJson(res);
        const msg = res.ok && payload?.data && this.toMessage({ ...payload.data, receivedTime: payload.data.receivedTime ?? payload.data.receivedtime });
        if (!msg || msg.messageId !== id || msg.folderId !== folder) throw new Error('Zoho message unavailable');
        return msg as ZohoMailMessage;
    }

    static async listFolders(source: MailSource, address?: string): Promise<Array<{ folderId: string; folderName: string }>> {
        const { token, apiDomain } = await this.tokenFor(source);
        const acct = await this.accountIdFor(token, apiDomain, address ?? ('prefix' in source ? mailboxAddress(source.prefix) : undefined));
        const res = await fetch(`${apiDomain}/api/accounts/${acct}/folders`, {
            headers: { 'Authorization': `Zoho-oauthtoken ${token}` },
        });
        const data = await res.json().catch(() => null);
        if (!res.ok || !Array.isArray(data?.data)) {
            throw new Error(`HTTP ${res.status}: ${data?.data?.errorCode || data?.status?.description || 'Failed to list folders'}`);
        }
        return (data.data as Array<{ folderId?: string; folderName?: string }>)
            .filter((f) => f.folderId)
            .map((f) => ({ folderId: String(f.folderId), folderName: String(f.folderName ?? '') }));
    }

    /** Full content through either kind of grant. */
    static async getMessageContentFrom(
        source: MailSource, messageId: string, folderId: string | null | undefined, address?: string,
    ): Promise<{ subject: string; content: string; fromAddress: string; rfcMessageId: string | null }> {
        const { token, apiDomain } = await this.tokenFor(source);
        return this.getMessageContentRaw(messageId, folderId, token, apiDomain,
            address ?? ('prefix' in source ? mailboxAddress(source.prefix) : undefined));
    }

    private static tokenFor(source: MailSource): Promise<{ token: string; apiDomain: string }> {
        return 'grant' in source ? this.tokenFromGrant(source.grant) : this.getAccessToken(source.prefix);
    }

    static async searchReference(source: MailSource, address: string, reference: string): Promise<ZohoMailMessage[]> {
        if (!/^[a-z0-9][a-z0-9-]{3,63}$/i.test(reference)) throw new Error('Invalid mail search reference');
        const { token, apiDomain } = await this.tokenFor(source);
        const accountId = await this.accountIdFor(token, apiDomain, address);
        const params = new URLSearchParams({ searchKey: `entire:"${reference}"`, receivedTime: String(Date.now()), limit: '20' });
        const response = await fetch(`${apiDomain}/api/accounts/${accountId}/messages/search?${params}`, {
            headers: { Authorization: `Zoho-oauthtoken ${token}` },
            signal: AbortSignal.timeout(8_000),
        });
        const result = await response.json().catch(() => null);
        if (response.status === 404 && /no (records|messages)/i.test(String(result?.status?.description ?? result?.data?.errorCode ?? ''))) return [];
        if (!response.ok || !Array.isArray(result?.data)) throw new Error(`Zoho reference search failed (HTTP ${response.status})`);
        return (result.data as Record<string, unknown>[]).flatMap(row => {
            const message = this.toMessage({ ...row, receivedTime: row.receivedTime ?? row.receivedtime });
            return message ? [message] : [];
        });
    }

    /** Mint (and cache) an access token for a caller-supplied refresh token. */
    private static async tokenFromGrant(grant: ZohoMailGrant): Promise<{ token: string; apiDomain: string }> {
        let apps = grant.legacyApps;
        if (!apps && grant.clientId && grant.clientSecret) apps = [{ clientId: grant.clientId, clientSecret: grant.clientSecret }];
        if (!apps) {
            const configured = zohoApps();
            const app = configured.find(a => a.prefix === 'ZOHO_MAIL_APP') ?? configured.find(a => a.prefix === 'ZOHO') ?? configured.find(a => a.prefix === 'ZOHO_MAIL');
            apps = app ? [app] : [];
        }
        const dc = grant.dc || 'com';
        const fingerprint = createHash('sha256').update(grant.refreshToken).digest('hex');
        for (const [index, app] of apps.entries()) {
            const cacheKey = ['grant', dc, app.clientId, fingerprint].join(':');
            const cached = tokenCache.get(cacheKey);
            if (cached && cached.expiresAt > Date.now()) {
                await grant.rememberClient?.(app.clientId);
                return { token: cached.token, apiDomain: cached.apiDomain };
            }
            const form = new URLSearchParams({ refresh_token: grant.refreshToken, client_id: app.clientId,
                client_secret: app.clientSecret, grant_type: 'refresh_token' });
            const res = await postZohoToken('https://accounts.zoho.' + dc + '/oauth/v2/token', form);
            const data = await res.json().catch(() => null);
            if (res.ok && data?.access_token) {
                const apiDomain = this.mailApiDomain(data.api_domain, dc, 'ZOHO_MAIL');
                const ttlMs = Math.max(0, (Number(data.expires_in) || 3600) * 1000 - TOKEN_SAFETY_MS);
                tokenCache.set(cacheKey, { token: data.access_token, apiDomain, expiresAt: Date.now() + ttlMs });
                await grant.rememberClient?.(app.clientId);
                return { token: data.access_token, apiDomain };
            }
            if (res.status < 500 && res.status !== 429 && index + 1 < apps.length && ['invalid_client', 'invalid_code', 'invalid_grant', 'invalid_client_secret'].includes(data?.error)) continue;
            throw new Error('Zoho refused the mailbox refresh. Check the connection and retry.');
        }
        throw new Error('Configure the OAuth application that issued this mailbox connection.');
    }

    /**
     * GET one Zoho Mail API path (e.g. `/api/tasks/me?from=0&limit=200`) with a caller-supplied grant.
     * Read-only by construction; used by the Task Manager's Zoho task import.
     */
    static async getJsonWithGrant(grant: { refreshToken: string; dc: string; clientId?: string; clientSecret?: string }, pathAndQuery: string): Promise<unknown> {
        const t = await this.tokenFromGrant(grant);
        const res = await fetch(`${t.apiDomain}${pathAndQuery}`, {
            headers: { 'Authorization': `Zoho-oauthtoken ${t.token}`, Accept: 'application/json' },
        });
        const data = await res.json().catch(() => null);
        if (!res.ok) {
            const why = (data as { data?: { errorCode?: string }; status?: { description?: string } } | null);
            throw new Error(`Zoho ${res.status}: ${why?.data?.errorCode ?? why?.status?.description ?? 'request failed'}`);
        }
        return data;
    }

    /**
     * PUT a JSON body to one Zoho Mail API path with a caller-supplied grant. Throws on a refusal, including a
     * refusal Zoho reports in the body of an HTTP 200. Used by the Task Manager to change a task's status.
     */
    static async putJsonWithGrant(
        grant: { refreshToken: string; dc: string; clientId?: string; clientSecret?: string },
        path: string,
        body: Record<string, unknown>,
    ): Promise<unknown> {
        const t = await this.tokenFromGrant(grant);
        const res = await fetch(`${t.apiDomain}${path}`, {
            method: 'PUT',
            headers: { 'Authorization': `Zoho-oauthtoken ${t.token}`, Accept: 'application/json', 'Content-Type': 'application/json' },
            body: JSON.stringify(body),
        });
        const data = await res.json().catch(() => null) as { data?: { errorCode?: string }; status?: { code?: number; description?: string } } | null;
        if (!res.ok || Number(data?.status?.code ?? 200) >= 400) {
            throw new Error(`Zoho ${data?.status?.code ?? res.status}: ${data?.data?.errorCode ?? data?.status?.description ?? 'request failed'}`);
        }
        return data;
    }

    /**
     * Change emails in Zoho itself (recruitment mailbox, stage 2): mark read / unread, flag, move to a folder,
     * archive, spam. Needs ZohoMail.messages.UPDATE on the grant. `body` is Zoho's updatemessage body without
     * messageId, e.g. { mode: 'moveMessage', destfolderId } or { mode: 'setFlag', flagid: 'important' }.
     */
    static async updateMessagesWithGrant(grant: ZohoMailGrant, address: string, messageIds: string[], body: Record<string, unknown>): Promise<void> {
        const { token, apiDomain } = await this.tokenFromGrant(grant);
        const acct = await this.accountIdFor(token, apiDomain, address);
        const res = await fetch(`${apiDomain}/api/accounts/${acct}/updatemessage`, {
            method: 'PUT',
            headers: { 'Authorization': `Zoho-oauthtoken ${token}`, Accept: 'application/json', 'Content-Type': 'application/json' },
            body: JSON.stringify({ ...body, messageId: messageIds }),
            signal: AbortSignal.timeout(15_000),
        });
        const data = await res.json().catch(() => null) as { data?: { errorCode?: string }; status?: { code?: number; description?: string } } | null;
        if (!res.ok || Number(data?.status?.code ?? 200) >= 400) {
            throw new Error(`Zoho ${data?.status?.code ?? res.status}: ${data?.data?.errorCode ?? data?.status?.description ?? 'update failed'}`);
        }
    }

    /** Delete one email in Zoho (it goes to Zoho's Trash). Needs ZohoMail.messages.DELETE on the grant. */
    static async deleteMessageWithGrant(grant: ZohoMailGrant, address: string, folderId: string, messageId: string): Promise<void> {
        const { token, apiDomain } = await this.tokenFromGrant(grant);
        const acct = await this.accountIdFor(token, apiDomain, address);
        const res = await fetch(`${apiDomain}/api/accounts/${acct}/folders/${encodeURIComponent(folderId)}/messages/${encodeURIComponent(messageId)}`, {
            method: 'DELETE',
            headers: { 'Authorization': `Zoho-oauthtoken ${token}`, Accept: 'application/json' },
            signal: AbortSignal.timeout(15_000),
        });
        const data = await res.json().catch(() => null) as { data?: { errorCode?: string }; status?: { code?: number; description?: string } } | null;
        if (!res.ok || Number(data?.status?.code ?? 200) >= 400) {
            throw new Error(`Zoho ${data?.status?.code ?? res.status}: ${data?.data?.errorCode ?? data?.status?.description ?? 'delete failed'}`);
        }
    }

    /** The mailbox's folders with their kind (Inbox, Sent, Spam, Trash, ...), through a caller-supplied grant. */
    static async listFoldersWithGrant(grant: ZohoMailGrant, address: string): Promise<Array<{ folderId: string; folderName: string; folderType: string }>> {
        const { token, apiDomain } = await this.tokenFromGrant(grant);
        const acct = await this.accountIdFor(token, apiDomain, address);
        const res = await mailRead(apiDomain + '/api/accounts/' + acct + '/folders', token);
        const data = await mailJson(res);
        if (!res.ok || !Array.isArray(data?.data)) throw new Error(`HTTP ${res.status}: ${data?.data?.errorCode || data?.status?.description || 'Failed to list folders'}`);
        return (data.data as Array<{ folderId?: string; folderName?: string; folderType?: string }>).filter(f => f.folderId)
            .map(f => ({ folderId: String(f.folderId), folderName: String(f.folderName ?? ''), folderType: String(f.folderType ?? '') }));
    }

    /** Addresses reachable on a caller-supplied grant — a console connection. */
    static async listAddressesWithGrant(grant: ZohoMailGrant): Promise<string[]> {
        const t = await this.tokenFromGrant(grant);
        const res = await fetch(`${t.apiDomain}/api/accounts`, { headers: { 'Authorization': `Zoho-oauthtoken ${t.token}` } });
        const data = await res.json().catch(() => null);
        const out: string[] = [];
        for (const a of (data?.data ?? []) as Array<{ primaryEmailAddress?: string; emailAddress?: Array<{ mailId?: string }> }>) {
            if (a.primaryEmailAddress) out.push(String(a.primaryEmailAddress).toLowerCase());
            for (const e of a.emailAddress ?? []) if (e?.mailId) out.push(String(e.mailId).toLowerCase());
        }
        return [...new Set(out)];
    }

    /** Every address reachable on this grant, primaries and aliases, lowercased. */
    static async listAccountAddresses(prefix: ZohoMailEnv = 'ZOHO_MAIL'): Promise<string[]> {
        const { token, apiDomain } = await this.getAccessToken(prefix);
        const res = await fetch(`${apiDomain}/api/accounts`, { headers: { 'Authorization': `Zoho-oauthtoken ${token}` } });
        const data = await res.json().catch(() => null);
        const out: string[] = [];
        for (const a of (data?.data ?? []) as Array<{ primaryEmailAddress?: string; emailAddress?: Array<{ mailId?: string }> }>) {
            if (a.primaryEmailAddress) out.push(String(a.primaryEmailAddress).toLowerCase());
            for (const e of a.emailAddress ?? []) if (e?.mailId) out.push(String(e.mailId).toLowerCase());
        }
        return [...new Set(out)];
    }

    /**
     * List messages across the mailbox's folders, newest first (paginated).
     * Stops at `since`, at `limit`, or at the page cap — whichever comes first.
     */
    static async listMessages(options: ListOptions = {}, prefix: ZohoMailEnv = 'ZOHO_MAIL'): Promise<ZohoMailMessage[]> {
        const { token, apiDomain } = await this.getAccessToken(prefix);
        return this.listMessagesRaw(options, token, apiDomain);
    }

    /**
     * The paging body, independent of WHERE the token came from — an env grant
     * or a mailbox connected through the console. Split out so both paths run
     * exactly the same code rather than two copies that drift.
     */
    private static async listMessagesRaw(options: ListOptions, token: string, apiDomain: string): Promise<ZohoMailMessage[]> {
        const acct = await this.accountIdFor(token, apiDomain, options.address);

        const sinceMs = options.since ? options.since.getTime() : 0;
        const limit = options.limit ?? MAX_PAGES * PAGE_SIZE;
        const out: ZohoMailMessage[] = [];
        let undated = 0;

        for (let page = 0; page < MAX_PAGES; page++) {
            const params = new URLSearchParams({
                start: String(page * PAGE_SIZE + 1),    // Zoho's `start` is 1-based
                limit: String(PAGE_SIZE),
                includeto: 'true',
            });
            if (options.folderId) params.set('folderId', options.folderId);

            const res = await fetch(`${apiDomain}/api/accounts/${acct}/messages/view?${params.toString()}`, {
                headers: { 'Authorization': `Zoho-oauthtoken ${token}` },
            });
            const data = await res.json().catch(() => null);

            if (!res.ok || !Array.isArray(data?.data)) {
                // An exhausted range answers 404/"no records"; that is the end of the list,
                // not a failure worth aborting the whole sync for.
                if (res.status === 404 || data?.status?.code === 404) break;
                console.error('Zoho Mail List Error:', data);
                throw new Error(data?.data?.errorCode || data?.status?.description || 'Failed to list messages from Zoho Mail');
            }

            const batch: any[] = data.data;
            if (batch.length === 0) break;

            let reachedFloor = false;
            for (const m of batch) {
                const msg = this.toMessage(m);
                // Undated message: skip it rather than stamping it with the sync clock.
                if (!msg) { undated++; continue; }
                if (sinceMs && new Date(msg.sentAt).getTime() < sinceMs) { reachedFloor = true; break; }
                out.push(msg);
                if (out.length >= limit) return out;
            }

            if (reachedFloor || batch.length < PAGE_SIZE) break;
        }

        if (undated > 0) {
            console.warn(`[ZohoMail] skipped ${undated} message(s) with no parseable receivedTime/sentDateInGMT`);
        }
        return out;
    }

    /** Same pull as listMessages, grouped into conversations (oldest message first inside each). */
    static async listThreads(options: ListOptions = {}, prefix: ZohoMailEnv = 'ZOHO_MAIL'): Promise<ZohoMailThread[]> {
        const messages = await this.listMessages(options, prefix);
        const byThread = new Map<string, ZohoMailMessage[]>();

        for (const m of messages) {
            const key = m.threadId || m.messageId;
            const bucket = byThread.get(key);
            if (bucket) bucket.push(m); else byThread.set(key, [m]);
        }

        const threads: ZohoMailThread[] = [];
        for (const [threadId, msgs] of byThread) {
            msgs.sort((a, b) => new Date(a.sentAt).getTime() - new Date(b.sentAt).getTime());
            const participants = [...new Set(
                msgs.flatMap(m => [m.fromAddress, ...m.toAddress, ...m.ccAddress]).filter(Boolean),
            )];
            threads.push({
                threadId,
                subject: msgs.find(m => m.subject)?.subject || '(no subject)',
                participants,
                messages: msgs,
                lastMessageAt: msgs[msgs.length - 1].sentAt,
            });
        }

        return threads.sort((a, b) => new Date(b.lastMessageAt).getTime() - new Date(a.lastMessageAt).getTime());
    }

    /**
     * Full content of one message (HTML or plain-text body, whichever Zoho stored).
     * Kept out of the list endpoints deliberately: bodies are big, and the purchase
     * digest intentionally never persists them (see mailboxDigest.ts privacy note).
     */
    /**
     * Zoho's content endpoint requires the FOLDER in the path:
     *   /api/accounts/{acct}/folders/{folderId}/messages/{id}/content
     *
     * Without it Zoho answers 404 URL_RULE_NOT_CONFIGURED, which reads like a
     * permission or setup problem and is neither — the grant already carries
     * ZohoMail.messages.ALL. Verified against a live message: the folder-less
     * form 404s, the folder form returns the body.
     *
     * folderId comes off the message from listMessages(). It is optional only so
     * existing callers keep compiling; without it this still 404s, so pass it.
     */
    static async getMessageContent(
        messageId: string,
        folderId?: string | null,
        prefix: ZohoMailEnv = 'ZOHO_MAIL',
        address?: string,
    ): Promise<{ subject: string; content: string; fromAddress: string; rfcMessageId: string | null }> {
        const { token, apiDomain } = await this.getAccessToken(prefix);
        return this.getMessageContentRaw(messageId, folderId, token, apiDomain, address);
    }

    /** A single reviewed message; no automatic retry after the provider may have accepted it. */
    static async sendMessageWithGrant(
        grant: ZohoMailGrant,
        input: { from: string; to: string; cc?: string; bcc?: string; subject: string; body: string; replyMessageId?: string; html?: boolean; attachments?: {filename:string;content:Buffer;contentType?:string}[] },
    ): Promise<{ messageId: string | null; threadId: string | null }> {
        let token: string; let apiDomain: string; let acct: string;
        try {
            ({ token, apiDomain } = await this.tokenFromGrant(grant));
            acct = await this.accountIdFor(token, apiDomain, input.from);
        } catch { throw new ZohoMailSendError('Reconnect this mailbox with permission to send email.', true); }
        const attachments: {storeName:string;attachmentName:string;attachmentPath:string}[]=[];
        for(const file of input.attachments??[]){
            const form=new FormData();form.append('attach',new Blob([new Uint8Array(file.content)],{type:file.contentType||'application/octet-stream'}),file.filename);
            const uploaded=await fetch(`${apiDomain}/api/accounts/${acct}/messages/attachments?uploadType=multipart`,{method:'POST',headers:{Authorization:`Zoho-oauthtoken ${token}`},body:form,redirect:'error',signal:AbortSignal.timeout(25000)});
            const payload=await uploaded.json().catch(()=>null);
            if(!uploaded.ok||!Array.isArray(payload?.data)||payload.data.length!==1||!payload.data[0].storeName||!payload.data[0].attachmentPath||!payload.data[0].attachmentName)throw new ZohoMailSendError('Attachment upload failed; email was not sent.',true);
            attachments.push(payload.data[0]);
        }
        const suffix = input.replyMessageId ? `/${encodeURIComponent(input.replyMessageId)}` : '';
        let res: Response;
        try {
            res = await fetch(`${apiDomain}/api/accounts/${acct}/messages${suffix}`, {
                method: 'POST', signal: AbortSignal.timeout(25_000), redirect: 'error',
                headers: { Authorization: `Zoho-oauthtoken ${token}`, 'Content-Type': 'application/json' },
                body: JSON.stringify({ fromAddress: input.from, toAddress: input.to, ...(input.cc ? { ccAddress: input.cc } : {}), ...(input.bcc ? { bccAddress: input.bcc } : {}), subject: input.subject, content: input.body,
                    mailFormat: input.html?'html':'plaintext', encoding: 'UTF-8', attachments, ...(input.replyMessageId ? { action: 'reply' } : {}) }),
            });
        } catch { throw new ZohoMailSendError('Zoho did not confirm the send. Check Sent in Zoho before trying again.', false); }
        const data = await res.json().catch(() => null);
        const code = Number(data?.status?.code ?? res.status);
        const acknowledged = Number(data?.status?.code) === 200 || Boolean(data?.data?.messageId || data?.data?.[0]?.messageId);
        if (!res.ok || !data || code >= 400 || !acknowledged) {
            const rejected = (code >= 400 && code < 500 && code !== 408) || (res.status >= 400 && res.status < 500 && res.status !== 408);
            throw new ZohoMailSendError(rejected ? 'Zoho refused this email. Check the address and sending permission, then retry.'
                : 'Zoho did not confirm the send. Check Sent in Zoho before trying again.', rejected);
        }
        const sent = Array.isArray(data.data) ? data.data[0] : data.data;
        return { messageId: sent?.messageId ? String(sent.messageId) : null, threadId: sent?.threadId ? String(sent.threadId) : null };
    }

    private static async getMessageContentRaw(
        messageId: string,
        folderId: string | null | undefined,
        token: string,
        apiDomain: string,
        address?: string,
    ): Promise<{ subject: string; content: string; fromAddress: string; rfcMessageId: string | null }> {
        const acct = await this.accountIdFor(token, apiDomain, address);

        const path = folderId
            ? `${apiDomain}/api/accounts/${acct}/folders/${folderId}/messages/${messageId}/content`
            : `${apiDomain}/api/accounts/${acct}/messages/${messageId}/content`;

        const res = await mailRead(path, token);
        const data = await res.json().catch(() => null);
        if (!res.ok || !data?.data) {
            console.warn('Zoho Mail content unavailable', res.status);
            throw new Error(data?.data?.errorCode || data?.status?.description || 'Failed to fetch message content from Zoho Mail');
        }

        return {
            subject: decodeEntities(data.data.subject || ''),
            // Zoho returns HTML in `content`; strip tags only for the text fallback.
            content: String(data.data.content || ''),
            fromAddress: parseAddresses(data.data.fromAddress)[0] || '',
            rfcMessageId: rfcMessageIdOf(data.data),
        };
    }

    /** Attachment metadata for one message (no payload bytes — use downloadAttachment). */
    static async listAttachments(
        messageId: string,
        prefix: ZohoMailEnv = 'ZOHO_MAIL',
        address?: string,
    ): Promise<ZohoMailAttachment[]> {
        const { token, apiDomain } = await this.getAccessToken(prefix);
        const acct = await this.accountId(token, apiDomain, prefix, address);
        return this.listAttachmentsRaw(messageId, acct, token, apiDomain);
    }

    /** Same listing on a console-connected mailbox — no env prefix to name. */
    static async listAttachmentsWithGrant(
        messageId: string,
        grant: ZohoMailGrant,
        address?: string,
        folderId?: string,
    ): Promise<ZohoMailAttachment[]> {
        const t = await this.tokenFromGrant(grant);
        const acct = await this.accountIdFor(t.token, t.apiDomain, address);
        return this.listAttachmentsRaw(messageId, acct, t.token, t.apiDomain, folderId);
    }

    private static async listAttachmentsRaw(
        messageId: string,
        acct: string,
        token: string,
        apiDomain: string,
        folderId?: string,
    ): Promise<ZohoMailAttachment[]> {
        const folder = folderId ? `/folders/${encodeURIComponent(folderId)}` : '';
        const res = await fetch(`${apiDomain}/api/accounts/${acct}${folder}/messages/${encodeURIComponent(messageId)}/${folderId ? 'attachmentinfo' : 'attachmentInfo'}`, {
            headers: { 'Authorization': `Zoho-oauthtoken ${token}` },
            signal: folderId ? AbortSignal.timeout(15_000) : undefined,
            ...(folderId ? { cache:'no-store', redirect:'error' } as const : {}),
        });
        const data = await mailJson(res);

        if (!res.ok || (folderId && Number(data?.status?.code) >= 400)) {
            // A message with no attachments answers 404/"no records" — that is an empty
            // list, not a failure worth aborting the sync for.
            if (!folderId && (res.status === 404 || data?.status?.code === 404)) return [];
            console.error('Zoho Mail Attachment Info Error:', data);
            throw new Error(data?.data?.errorCode || data?.status?.description || 'Failed to list attachments from Zoho Mail');
        }

        // attachmentInfo wraps the list in `data.ATTACHMENTS` on some tenants and in
        // `data` directly on others — accept both.
        if (folderId && !Array.isArray(data?.data?.attachments) && !Array.isArray(data?.data?.ATTACHMENTS) && !Array.isArray(data?.data)) {
            throw new Error('Zoho returned unreadable attachment details. Retry this preview.');
        }
        const raw: Array<Record<string, unknown>> = Array.isArray(data?.data?.attachments) ? data.data.attachments : Array.isArray(data?.data?.ATTACHMENTS)
            ? data.data.ATTACHMENTS
            : Array.isArray(data?.data) ? data.data : [];
        return raw.map(a => ({
            attachmentId: String(a?.attachmentId ?? ''),
            attachmentName: String(a?.attachmentName || a?.attachmentname || 'attachment'),
            mimeType: String(a?.mimeType || a?.mime_type || 'application/octet-stream'),
            attachmentSize: Number(a?.attachmentSize || a?.attachSize || 0) || 0,
        })).filter(a => a.attachmentId);
    }

    /** Raw bytes of one attachment. READ scope covers this endpoint; no send scope needed. */
    static async downloadAttachment(
        messageId: string,
        attachmentId: string,
        prefix: ZohoMailEnv = 'ZOHO_MAIL',
        address?: string,
    ): Promise<Buffer> {
        const { token, apiDomain } = await this.getAccessToken(prefix);
        const acct = await this.accountId(token, apiDomain, prefix, address);
        return this.downloadAttachmentRaw(messageId, attachmentId, acct, token, apiDomain);
    }

    /** Same bytes on a console-connected mailbox. */
    static async downloadAttachmentWithGrant(
        messageId: string,
        attachmentId: string,
        grant: ZohoMailGrant,
        address?: string,
        options?: { folderId: string; maxBytes: number },
    ): Promise<Buffer> {
        const t = await this.tokenFromGrant(grant);
        const acct = await this.accountIdFor(t.token, t.apiDomain, address);
        return this.downloadAttachmentRaw(messageId, attachmentId, acct, t.token, t.apiDomain, options);
    }

    private static async downloadAttachmentRaw(
        messageId: string,
        attachmentId: string,
        acct: string,
        token: string,
        apiDomain: string,
        options?: { folderId: string; maxBytes: number },
    ): Promise<Buffer> {
        const folder = options ? `/folders/${encodeURIComponent(options.folderId)}` : '';
        const res = await fetch(`${apiDomain}/api/accounts/${acct}${folder}/messages/${encodeURIComponent(messageId)}/attachments/${encodeURIComponent(attachmentId)}`, {
            headers: { 'Authorization': `Zoho-oauthtoken ${token}` },
            signal: options ? AbortSignal.timeout(20_000) : undefined,
            ...(options ? { cache:'no-store' } as const : {}),
        });
        if (!res.ok) {
            const data = await res.text().catch(() => '');
            console.error('Zoho Mail Attachment Download Error:', res.status, data.slice(0, 500));
            throw new Error(`Failed to download attachment from Zoho Mail (HTTP ${res.status})`);
        }
        if (!options) return Buffer.from(await res.arrayBuffer());
        if (!res.body) throw new Error('Zoho returned an empty attachment');
        const reader = res.body.getReader();
        const chunks: Buffer[] = [];
        let size = 0;
        try {
            for (;;) {
                const { done, value } = await reader.read();
                if (done) break;
                size += value.byteLength;
                if (size > options.maxBytes) throw new Error('Attachment exceeds the resume size limit');
                chunks.push(Buffer.from(value));
            }
        } finally { await reader.cancel().catch(() => undefined); }
        return Buffer.concat(chunks);
    }

    /**
     * Returns null when the message carries no usable timestamp.
     *
     * Defaulting to Date.now() was a self-resurrecting bug: the sync's own wall clock
     * became last_message_at, so on the NEXT run the reopen check saw a message newer
     * than any resolved_at a member could have written in between, and the thread was
     * un-resolved on every single run, forever. It also pinned such threads to the top of
     * the digest and defeated the `since` floor. Dropping the message is the honest
     * outcome; the count is logged so a field-name mismatch shows up on the first sync.
     */
    private static toMessage(m: any): ZohoMailMessage | null {
        // Zoho returns epoch millis as a string in receivedTime / sentDateInGMT.
        const ms = Number(m?.receivedTime || m?.sentDateInGMT || 0);
        if (!Number.isFinite(ms) || ms <= 0) return null;
        return {
            messageId: String(m?.messageId ?? ''),
            threadId: String(m?.threadId || m?.messageId || ''),
            folderId: m?.folderId ? String(m.folderId) : null,
            subject: decodeEntities(m?.subject || ''),
            summary: decodeEntities(m?.summary || ''),
            fromAddress: parseAddresses(m?.fromAddress)[0] || '',
            fromName: displayName(m?.fromAddress),
            toAddress: parseAddresses(m?.toAddress),
            ccAddress: parseAddresses(m?.ccAddress),
            sentAt: new Date(ms).toISOString(),
            hasAttachment: String(m?.hasAttachment ?? '0') === '1' || m?.hasAttachment === true,
            rfcMessageId: rfcMessageIdOf(m),
        };
    }
}

/**
 * The RFC 822 Message-ID header out of a Zoho payload, if it carries one.
 *
 * Zoho's documented fields (messageId, threadId) are INTERNAL numeric ids —
 * useless as an In-Reply-To target, because no sender's mail client files its
 * replies against them. Some payloads additionally carry the real header under
 * one of the keys below; when they do we take it, normalised to the bracketed
 * form nodemailer writes into its own outgoing Message-IDs ("<id@host>"), so a
 * value from here can be handed to SendOptions.inReplyTo unchanged. The `@`
 * test is what keeps the numeric internal id from being mistaken for one.
 */
function rfcMessageIdOf(data: Record<string, unknown> | null | undefined): string | null {
    for (const key of ['rfc822MessageId', 'internetMessageId', 'mailMessageId', 'msgId', 'messageId']) {
        const v = String(data?.[key] ?? '').trim();
        if (!v || !v.includes('@')) continue;
        const inner = v.replace(/^<+|>+$/g, '').trim();
        if (!inner.includes('@')) continue;
        return `<${inner}>`;
    }
    return null;
}

// Zoho HTML-escapes address headers, so "Name" <a@b.com> arrives as &quot;Name&quot; &lt;a@b.com&gt;.
function decodeEntities(s: string): string {
    return String(s)
        .replace(/&lt;/g, '<').replace(/&gt;/g, '>')
        .replace(/&quot;/g, '"').replace(/&#39;/g, "'")
        .replace(/&nbsp;/g, ' ').replace(/&amp;/g, '&')
        .trim();
}

/**
 * The human name in front of the address, if the sender's client put one there.
 *
 * Matters for SHARED mailboxes: purchase@ is one address and several people, so
 * the name on the header is better evidence of who wrote than any row keyed on
 * the address. Returns null when the name is just the mailbox again ("purchase")
 * or missing, so the caller can fall back rather than greet the wrong person.
 */
function displayName(raw: unknown): string | null {
    if (!raw) return null;
    const decoded = decodeEntities(String(raw));
    const before = decoded.split('<')[0].replace(/["']/g, '').trim();
    if (!before || before.includes('@')) return null;
    const local = (parseAddresses(raw)[0] ?? '').split('@')[0].toLowerCase();
    if (!before.replace(/[^a-z]/gi, '').length) return null;
    if (before.toLowerCase().replace(/[^a-z0-9]/g, '') === local.replace(/[^a-z0-9]/g, '')) return null;
    return before.slice(0, 80);
}

function parseAddresses(raw: unknown): string[] {
    if (!raw) return [];
    const decoded = decodeEntities(String(raw));
    const bracketed = decoded.match(/[\w.+-]+@[\w-]+\.[\w.-]+/g);
    return [...new Set((bracketed || []).map(a => a.toLowerCase()))];
}

// Zoho can send 19-digit identifiers as numbers, including attachment IDs.
async function mailJson(res:Response) {
    const text=await res.text();
    try { return JSON.parse(text.replace(/("(?:messageId|folderId|threadId|attachmentId)"\s*:\s*)(\d{16,})(?=\s*[,}])/g, '$1"$2"')); }
    catch { return null; }
}

// Retry transient reads only. Replaying a send after a timeout could deliver it twice.
async function mailRead(url: string, token: string) {
    const get = () => fetch(url, {headers:{Authorization: 'Zoho-oauthtoken ' + token}, redirect:'error', cache:'no-store', signal:AbortSignal.timeout(12000)});
    const res = await get();
    if (![429,502,503,504].includes(res.status)) return res;
    const delay = Number(res.headers.get('retry-after') ?? '1');
    if (!Number.isFinite(delay) || delay > 2 || delay < 0) return res;
    await new Promise(resolve => setTimeout(resolve, delay * 1000));
    return get();
}
