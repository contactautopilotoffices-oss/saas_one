import { NextResponse } from "next/server";

import { audit, listAudit } from "@/backend/lib/candidates/audit";
import { resolveCandidateAccess } from "@/backend/lib/candidates/access";
import { WRITE_RATE_LIMIT } from "@/backend/lib/candidates/config";

import { actorFor, errorResponse, rateLimited, readJson, requireCandidateAccess } from "../_lib/auth";

export const runtime = "nodejs";

/*
 * The recruitment audit log (owner 2026-11-24, product safety). GET ?orgId&page&action → { entries, total }.
 * POST { orgId, action: "export", count, what }: the browser builds CSV exports itself, so it reports each one here.
 */
export async function GET(request: Request) {
  const params = new URL(request.url).searchParams;
  const auth = await requireCandidateAccess(params.get("orgId"), "audit");
  if (auth.error) return auth.error;
  try {
    const month = params.get("month") ?? undefined;
    if (month && !/^20\d{2}-(?:0[1-9]|1[0-2])$/.test(month)) return NextResponse.json({ error: "Choose a valid audit month." }, { status: 400 });
    const options = { action: params.get("action"), month, privateDetails: resolveCandidateAccess(auth.roles, "privacy_review") };
    if (params.get("download") === "1") {
      const csv = (v: unknown) => {
        const raw = typeof v === "object" && v !== null ? JSON.stringify(v) : String(v ?? "");
        const text = /^[\s]*[=+@-]/.test(raw) ? `'${raw}` : raw;
        return `"${text.replace(/"/g, '""')}"`;
      };
      const lines = [["When", "User", "Action", "Record type", "Record", "Details", "Before", "After"].map(csv).join(",")];
      for (let page = 1; ; page++) {
        const { entries } = await listAudit(auth.admin, auth.orgId, { ...options, page });
        if (!entries.length) break;
        lines.push(...entries.map(e => [new Date(e.at).toISOString(), e.user, e.action, e.entityType, e.entityId, e.detail, e.before, e.after].map(csv).join(",")));
        if (entries.length < 50) break;
      }
      const saved=await audit(auth.admin, auth.orgId, await actorFor(auth.admin, auth.user), { action: "export", entityType: "recruitment_audit", after: { count: lines.length - 1 } });
      if(!saved) return NextResponse.json({error:"Export stopped: the audit record could not be saved."},{status:503});
      return new NextResponse("\uFEFF" + lines.join("\r\n"), { headers: {
        "Content-Type": "text/csv; charset=utf-8", "Content-Disposition": 'attachment; filename="recruitment-audit.csv"', "Cache-Control": "private, no-store",
      } });
    }
    return NextResponse.json(await listAudit(auth.admin, auth.orgId, { ...options, page: Number(params.get("page")) || 1 }), { headers: { "Cache-Control": "private, no-store" } });
  } catch (error) {
    return errorResponse(error, "Couldn't load the audit log");
  }
}

export async function POST(request: Request) {
  const body = await readJson(request);
  if (body instanceof NextResponse) return body;
  const auth = await requireCandidateAccess(body.orgId, body.what === 'director-approvals.xlsx' ? 'director' : 'workspace');
  if (auth.error) return auth.error;
  const limited = rateLimited("write", auth.user.id, WRITE_RATE_LIMIT);
  if (limited) return limited;
  if (body.action !== "export") return NextResponse.json({ error: "Only exports are reported here." }, { status: 400 });
  const count = Math.max(0, Math.min(1_000_000, Math.round(Number(body.count) || 0)));
  const what = typeof body.what === "string" ? body.what.slice(0, 200) : "candidates";
  const saved=await audit(auth.admin, auth.orgId, await actorFor(auth.admin, auth.user), { action: "export", entityType: "candidates", detail: `Exported ${count} rows to ${what}`, after: { count } });
  if(!saved) return NextResponse.json({error:"Export stopped: the audit record could not be saved."},{status:503});
  return NextResponse.json({ ok: true });
}
