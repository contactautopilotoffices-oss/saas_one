import { NextResponse } from "next/server";

import { ECHO_MAX_TEXT, ECHO_VOICE_SCOPE } from "@/backend/lib/candidates/assistant-types";
import { verifyAnswer } from "@/backend/lib/voice/answerSignature";

import { rateLimited, readJson, requireCandidateAccess } from "../../_lib/auth";

export const runtime = "nodejs";
export const maxDuration = 30;

const SPEAK_RATE_LIMIT = { maxRequests: 30, windowMs: 60_000 };
// The voice already used on this ElevenLabs account (backend/services/bolnaService.ts), so ECHO sounds the same.
const DEFAULT_VOICE_ID = "cjVigY5qzO86Huf0OWal";

/**
 * ECHO's voice (owner 2026-11-30): { orgId, text, sig } -> MP3. It only speaks a line this server wrote for this
 * person in a turn (the signature), so it cannot be made to read out anything else. The key stays on the server.
 */
export async function POST(request: Request) {
  const body = await readJson(request);
  if (body instanceof NextResponse) return body;
  const auth = await requireCandidateAccess(body.orgId, "hr");
  if (auth.error) return auth.error;
  const limited = rateLimited("assistant-speak", auth.user.id, SPEAK_RATE_LIMIT);
  if (limited) return limited;
  const text = typeof body.text === "string" ? body.text : "";
  if (!text || text.length > ECHO_MAX_TEXT * 2 || !verifyAnswer(text, ECHO_VOICE_SCOPE, auth.user.id, typeof body.sig === "string" ? body.sig : null)) {
    return NextResponse.json({ error: "That line can't be spoken." }, { status: 400 });
  }
  const key = process.env.ELEVENLABS_API_KEY;
  if (!key) return NextResponse.json({ error: "Voice is not set up on this server." }, { status: 503 });
  const voice = process.env.ELEVENLABS_VOICE_ID || DEFAULT_VOICE_ID;
  const model = process.env.ECHO_TTS_MODEL;
  try {
    const res = await fetch(`https://api.elevenlabs.io/v1/text-to-speech/${encodeURIComponent(voice)}/stream?output_format=mp3_44100_64`, {
      method: "POST",
      headers: { "xi-api-key": key, "Content-Type": "application/json" },
      // No model_id: the account's default model, unless ECHO_TTS_MODEL names one.
      body: JSON.stringify({ text, ...(model ? { model_id: model } : {}) }),
      signal: AbortSignal.timeout(20_000),
    });
    if (!res.ok || !res.body) {
      console.error("[echo] speech synthesis failed", res.status);
      return NextResponse.json({ error: "ECHO could not speak just now." }, { status: 502 });
    }
    return new Response(res.body, { headers: { "Content-Type": "audio/mpeg", "Cache-Control": "private, no-store" } });
  } catch (error) {
    console.error("[echo] speech synthesis failed", error instanceof Error ? error.name : "error");
    return NextResponse.json({ error: "ECHO could not speak just now." }, { status: 502 });
  }
}
