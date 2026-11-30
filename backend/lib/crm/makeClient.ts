/**
 * Make (integromat) scenario runner.
 *
 * The ABM intake scenario is on-demand: it has no webhook and no schedule, so
 * something has to tell Make to run it. That something is this, called from
 * /api/crm/abm/campaigns/[id]/run.
 *
 * Env, all optional. Without a token this reports "not configured" and the UI
 * explains rather than failing:
 *   MAKE_API_TOKEN            a Make API token with scenarios:run
 *   MAKE_ZONE                 the zone host, default us2.make.com
 *   MAKE_ABM_INTAKE_SCENARIO  the scenario id, default 7121713
 *
 * The token is server-side only. It must never be NEXT_PUBLIC_*: it can run
 * every scenario in the team.
 */

const DEFAULT_ZONE = 'us2.make.com';
const DEFAULT_INTAKE_SCENARIO = '7121713';

export interface MakeRunResult {
    ok: boolean;
    executionId?: string;
    status?: number;
    error?: string;
    /** Raw body, trimmed. Useful in status_detail when a run is rejected. */
    detail?: string;
}

/**
 * The webhook the intake scenario now listens on.
 *
 * Preferred over the API because Make's REST API needs a paid plan: on Free,
 * generating a token fails outright. Webhooks work on every plan, so this is
 * the route that actually functions here.
 */
export function abmIntakeWebhook(): string | undefined {
    return process.env.MAKE_ABM_INTAKE_WEBHOOK;
}

export function isMakeConfigured(): boolean {
    return Boolean(abmIntakeWebhook() || process.env.MAKE_API_TOKEN);
}

/**
 * Hand a payload to the intake scenario through its webhook.
 *
 * Make answers "Accepted" immediately and runs the scenario behind that, so a
 * 2xx means queued, not finished. There is no execution id on this route,
 * which is the one thing the API gave us and this does not.
 */
export async function postToWebhook(
    url: string,
    payload: Record<string, unknown>
): Promise<MakeRunResult> {
    try {
        const res = await fetch(url, {
            method: 'POST',
            headers: { 'Content-Type': 'application/json' },
            body: JSON.stringify(payload),
            signal: AbortSignal.timeout(30_000),
        });
        const text = await res.text().catch(() => '');
        if (!res.ok) {
            return {
                ok: false,
                status: res.status,
                error: `Make's webhook refused the request (${res.status})`,
                detail: text.slice(0, 500),
            };
        }
        return { ok: true, status: res.status, detail: text.slice(0, 200) };
    } catch (e) {
        return { ok: false, error: e instanceof Error ? e.message : 'Could not reach the Make webhook' };
    }
}

export function abmIntakeScenarioId(): string {
    return process.env.MAKE_ABM_INTAKE_SCENARIO || DEFAULT_INTAKE_SCENARIO;
}

/**
 * Run a scenario and return its execution id.
 *
 * `responsive: false` so Make queues the run and answers immediately: an
 * intake of several hundred leads can outlast an HTTP request, and a timeout
 * here would leave the caller unsure whether it had fired.
 */
export async function runScenario(
    scenarioId: string,
    data: Record<string, string>
): Promise<MakeRunResult> {
    const token = process.env.MAKE_API_TOKEN;
    if (!token) return { ok: false, error: 'MAKE_API_TOKEN is not set on this deployment' };

    const zone = process.env.MAKE_ZONE || DEFAULT_ZONE;
    const url = `https://${zone}/api/v2/scenarios/${encodeURIComponent(scenarioId)}/run`;

    let res: Response;
    try {
        res = await fetch(url, {
            method: 'POST',
            headers: {
                Authorization: `Token ${token}`,
                'Content-Type': 'application/json',
            },
            body: JSON.stringify({ data, responsive: false }),
            // Make answers the queue request quickly; the run itself is async.
            signal: AbortSignal.timeout(20_000),
        });
    } catch (e) {
        return { ok: false, error: e instanceof Error ? e.message : 'Could not reach Make' };
    }

    const text = await res.text().catch(() => '');
    if (!res.ok) {
        return {
            ok: false,
            status: res.status,
            error: `Make refused the run (${res.status})`,
            detail: text.slice(0, 500),
        };
    }

    let executionId: string | undefined;
    try {
        const body = JSON.parse(text);
        executionId = body?.executionId || body?.execution?.id || body?.id;
    } catch {
        // A 2xx with an unparseable body still means it was queued.
    }
    return { ok: true, executionId, status: res.status, detail: text.slice(0, 500) };
}
