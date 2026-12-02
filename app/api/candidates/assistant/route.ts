import { NextResponse } from "next/server";

import { defaultEchoDeps, echoTurn, parseTurn } from "@/backend/lib/candidates/assistant";
import { SEARCH_RATE_LIMIT } from "@/backend/lib/candidates/config";
import { ECHO_VOICE_SCOPE } from "@/backend/lib/candidates/assistant-types";
import { askHrAssistant, getHrAccess, getSupabaseAdmin } from "@/backend/lib/hr-assistant";
import { signAnswer } from "@/backend/lib/voice/answerSignature";

import { errorResponse, rateLimited, readJson, requireCandidateAccess } from "../_lib/auth";

export const runtime = "nodejs";
// "Find candidates" runs the same search as the Search screen (two model calls), so the same allowance.
export const maxDuration = 120;

const TURN_RATE_LIMIT = { maxRequests: 30, windowMs: 60_000 };

/**
 * ECHO, one turn (owner 2026-11-30): { orgId, text, history?, context?, resume? } -> EchoReply. Typed and spoken
 * requests both come here as text. HR only; every id in `context` is looked up again inside this organisation.
 */
export async function POST(request: Request) {
  const body = await readJson(request);
  if (body instanceof NextResponse) return body;
  const auth = await requireCandidateAccess(body.orgId, "hr");
  if (auth.error) return auth.error;
  const limited = rateLimited("assistant", auth.user.id, TURN_RATE_LIMIT);
  if (limited) return limited;
  const input = parseTurn(body);
  if (!input) return NextResponse.json({ error: "Say or type what you need, in up to 500 characters." }, { status: 400 });
  try {
    const userName = auth.user.user_metadata?.full_name ?? auth.user.user_metadata?.name;
    const ctx = { admin: auth.admin, orgId: auth.orgId, userId: auth.user.id, userName: typeof userName === "string" ? userName : undefined, roles: auth.roles, now: new Date(), context: input.context, history: input.history };
    const reply = await echoTurn(ctx, input, defaultEchoDeps(ctx, {
      allowSearch: () => !rateLimited("search", auth.user.id, SEARCH_RATE_LIMIT),
      // The HR policy assistant keeps its own access rule and its own log.
      policy: async (question, history) => {
        if (!(await getHrAccess(auth.user.id)).canUse) return null;
        const res = await askHrAssistant(question, { supabase: getSupabaseAdmin(), userId: auth.user.id }, history);
        return { answer: res.answer, sources: res.sources.map(({ source, content }) => ({ source, content })) };
      },
    }));
    const spokenSig = signAnswer(reply.spoken, ECHO_VOICE_SCOPE, auth.user.id) ?? undefined;
    return NextResponse.json({ ...reply, spokenSig }, { headers: { "Cache-Control": "private, no-store" } });
  } catch (error) {
    return errorResponse(error, "ECHO is unavailable right now. Please try again.");
  }
}
