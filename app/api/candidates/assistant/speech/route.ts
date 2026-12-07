import { NextResponse } from "next/server";

import { ECHO_MAX_AUDIO_BYTES, ECHO_MAX_TEXT } from "@/backend/lib/candidates/assistant-types";

import { rateLimited, requireCandidateAccess } from "../../_lib/auth";

export const runtime = "nodejs";
export const maxDuration = 30;

const SPEECH_RATE_LIMIT = { maxRequests: 20, windowMs: 60_000 };
const AUDIO_TYPE = /^audio\/(webm|ogg|mp4|mpeg|wav|x-wav|aac)\b/;

/**
 * What the recruiter said (owner 2026-11-30): multipart { orgId, audio } -> { text }. The text then goes through the
 * same turn route as typing. The recording is passed to the transcription service and is not stored or logged here.
 */
export async function POST(request: Request) {
  // Refused before the body is read, so an oversized upload costs no memory (as assignments/brief does).
  if (Number(request.headers.get("content-length")) > ECHO_MAX_AUDIO_BYTES + 65_536) {
    return NextResponse.json({ error: "That recording is too long. Please keep it under 30 seconds." }, { status: 413 });
  }
  const form = await request.formData().catch(() => null);
  if (!form) return NextResponse.json({ error: "Expected a recording." }, { status: 400 });
  const auth = await requireCandidateAccess(form.get("orgId"), "hr");
  if (auth.error) return auth.error;
  const limited = rateLimited("assistant-speech", auth.user.id, SPEECH_RATE_LIMIT);
  if (limited) return limited;
  const audio = form.get("audio");
  // shortcut: length is capped by size (and 30 s in the browser), not by decoding the audio; decode here if that is ever abused.
  if (!(audio instanceof File) || !AUDIO_TYPE.test(audio.type) || audio.size < 1000 || audio.size > ECHO_MAX_AUDIO_BYTES) {
    return NextResponse.json({ error: "I didn't catch that. Please try again, or type instead." }, { status: 400 });
  }
  const key = process.env.ELEVENLABS_API_KEY;
  if (!key) return NextResponse.json({ error: "Voice is not set up on this server. You can type instead." }, { status: 503 });
  try {
    const out = new FormData();
    out.set("model_id", process.env.ECHO_STT_MODEL || "scribe_v2");
    out.set("tag_audio_events", "false");
    out.set("file", audio, "turn");
    const res = await fetch("https://api.elevenlabs.io/v1/speech-to-text", { method: "POST", headers: { "xi-api-key": key }, body: out, signal: AbortSignal.timeout(20_000) });
    if (!res.ok) {
      console.error("[echo] transcription failed", res.status);
      return NextResponse.json({ error: "I couldn't hear that just now. You can type instead." }, { status: 502 });
    }
    const text = String(((await res.json()) as { text?: unknown }).text ?? "").trim().slice(0, ECHO_MAX_TEXT);
    if (!text) return NextResponse.json({ error: "I didn't catch that. Please try again, or type instead." }, { status: 422 });
    return NextResponse.json({ text }, { headers: { "Cache-Control": "private, no-store" } });
  } catch (error) {
    console.error("[echo] transcription failed", error instanceof Error ? error.name : "error");
    return NextResponse.json({ error: "I couldn't hear that just now. You can type instead." }, { status: 502 });
  }
}
