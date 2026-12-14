/**
 * Oppora client, over its MCP endpoint.
 *
 * Oppora documents two ways in (https://oppora.ai/docs/mcp/):
 *   https://api.oppora.ai/mcp/app  OAuth, for Claude and ChatGPT connectors
 *   https://api.oppora.ai/mcp      API key, "for Cursor, VS Code, scripts"
 * The second is the one a server can use: "Send an Oppora API key as
 * Authorization: Bearer or X-API-Key. Both use Streamable HTTP."
 *
 * Streamable HTTP is JSON-RPC 2.0 over POST, so no MCP SDK is needed: three
 * calls (initialize, notifications/initialized, tools/call) and we are done.
 * That keeps a new dependency out of the app for what is a thin protocol.
 *
 * Env:
 *   OPPORA_API_KEY   server-side only; it can spend the account's credits
 *   OPPORA_MCP_URL   override, defaults to the documented endpoint
 */

const DEFAULT_URL = 'https://api.oppora.ai/mcp';
const PROTOCOL_VERSION = '2025-06-18';

export function isOpporaConfigured(): boolean {
    return Boolean(process.env.OPPORA_API_KEY);
}

interface JsonRpcResponse {
    result?: unknown;
    error?: { code: number; message: string };
}

/**
 * A server's reply may be JSON or an SSE stream, depending on the request.
 * Streamable HTTP lets the server pick, so handle both rather than assume.
 */
function parseBody(contentType: string, text: string): JsonRpcResponse | null {
    if (contentType.includes('text/event-stream')) {
        for (const line of text.split('\n')) {
            if (!line.startsWith('data:')) continue;
            try {
                const obj = JSON.parse(line.slice(5).trim());
                if (obj && (obj.result !== undefined || obj.error !== undefined)) return obj;
            } catch { /* keep reading, a stream can carry other frames */ }
        }
        return null;
    }
    try {
        return JSON.parse(text);
    } catch {
        return null;
    }
}

export interface OpporaResult<T> {
    ok: boolean;
    data?: T;
    error?: string;
    detail?: string;
}

class Session {
    private id: string | null = null;
    private seq = 1;

    constructor(private url: string, private key: string) {}

    private headers(): Record<string, string> {
        const h: Record<string, string> = {
            'Content-Type': 'application/json',
            // The server chooses which it sends back; accept either.
            Accept: 'application/json, text/event-stream',
            Authorization: `Bearer ${this.key}`,
            'X-API-Key': this.key,
            'MCP-Protocol-Version': PROTOCOL_VERSION,
        };
        if (this.id) h['Mcp-Session-Id'] = this.id;
        return h;
    }

    private async post(body: unknown, timeoutMs: number): Promise<{ res: Response; text: string }> {
        const res = await fetch(this.url, {
            method: 'POST',
            headers: this.headers(),
            body: JSON.stringify(body),
            signal: AbortSignal.timeout(timeoutMs),
        });
        // The session id arrives on the initialize response and must be echoed
        // on every later call, or the server treats each one as a new client.
        const sid = res.headers.get('mcp-session-id');
        if (sid) this.id = sid;
        return { res, text: await res.text() };
    }

    async initialize(): Promise<string | null> {
        const { res, text } = await this.post(
            {
                jsonrpc: '2.0',
                id: this.seq++,
                method: 'initialize',
                params: {
                    protocolVersion: PROTOCOL_VERSION,
                    capabilities: {},
                    clientInfo: { name: 'saas_one-crm', version: '1.0.0' },
                },
            },
            20_000
        );

        if (res.status === 401 || res.status === 403) {
            return 'Oppora rejected the API key. Check OPPORA_API_KEY.';
        }
        if (!res.ok) return `Oppora returned ${res.status} on connect`;

        const body = parseBody(res.headers.get('content-type') || '', text);
        if (body?.error) return `Oppora refused the connection: ${body.error.message}`;

        // Best-effort: servers that do not need it ignore it.
        await this.post({ jsonrpc: '2.0', method: 'notifications/initialized' }, 10_000).catch(() => {});
        return null;
    }

    async callTool(name: string, args: Record<string, unknown>, timeoutMs = 90_000) {
        const { res, text } = await this.post(
            { jsonrpc: '2.0', id: this.seq++, method: 'tools/call', params: { name, arguments: args } },
            timeoutMs
        );
        if (!res.ok) {
            return { ok: false as const, error: `Oppora returned ${res.status}`, detail: text.slice(0, 500) };
        }
        const body = parseBody(res.headers.get('content-type') || '', text);
        if (!body) return { ok: false as const, error: 'Could not read Oppora\'s reply', detail: text.slice(0, 500) };
        if (body.error) return { ok: false as const, error: body.error.message };
        return { ok: true as const, result: body.result };
    }
}

/** Open a session, run one tool, and return its raw result. */
export async function callOpporaTool(
    name: string,
    args: Record<string, unknown>,
    timeoutMs?: number
): Promise<OpporaResult<unknown>> {
    const key = process.env.OPPORA_API_KEY;
    if (!key) return { ok: false, error: 'OPPORA_API_KEY is not set on this deployment' };

    const session = new Session(process.env.OPPORA_MCP_URL || DEFAULT_URL, key);
    try {
        const failed = await session.initialize();
        if (failed) return { ok: false, error: failed };

        const out = await session.callTool(name, args, timeoutMs);
        if (!out.ok) return { ok: false, error: out.error, detail: out.detail };
        return { ok: true, data: out.result };
    } catch (e) {
        return { ok: false, error: e instanceof Error ? e.message : 'Could not reach Oppora' };
    }
}

/**
 * Pull the text payload out of an MCP tool result.
 *
 * MCP returns { content: [{ type: 'text', text: '...' }] }. Oppora's own docs
 * note that most of its tools answer in TOON rather than JSON, so this hands
 * back the raw string and lets the caller decide how to read it.
 */
export function toolText(result: unknown): string {
    const content = (result as { content?: { type: string; text?: string }[] })?.content;
    if (!Array.isArray(content)) return '';
    return content.filter((c) => c.type === 'text' && c.text).map((c) => c.text).join('\n');
}

/**
 * Open one session and run several tools on it.
 *
 * Each callOpporaTool() pays for a fresh handshake. A job that makes eight
 * calls in a row, like building and launching a LinkedIn sequence, should
 * shake hands once. `call` returns the tool's text payload, or an error.
 */
export async function openOpporaSession(): Promise<
    | { ok: true; call: (name: string, args: Record<string, unknown>, timeoutMs?: number) => Promise<OpporaResult<string>> }
    | { ok: false; error: string }
> {
    const key = process.env.OPPORA_API_KEY;
    if (!key) return { ok: false, error: 'OPPORA_API_KEY is not set on this deployment' };

    const session = new Session(process.env.OPPORA_MCP_URL || DEFAULT_URL, key);
    try {
        const failed = await session.initialize();
        if (failed) return { ok: false, error: failed };
    } catch (e) {
        return { ok: false, error: e instanceof Error ? e.message : 'Could not reach Oppora' };
    }

    return {
        ok: true,
        call: async (name, args, timeoutMs) => {
            try {
                const out = await session.callTool(name, args, timeoutMs);
                if (!out.ok) return { ok: false, error: out.error, detail: out.detail };
                const text = toolText(out.result);
                // Oppora reports a tool-level failure inside a successful
                // JSON-RPC reply, as isError plus an "error:" line.
                if ((out.result as { isError?: boolean } | null)?.isError) {
                    return { ok: false, error: `Oppora refused ${name}`, detail: text.slice(0, 3000) };
                }
                return { ok: true, data: text };
            } catch (e) {
                return { ok: false, error: e instanceof Error ? e.message : 'Could not reach Oppora' };
            }
        },
    };
}
