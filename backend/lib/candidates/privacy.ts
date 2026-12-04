import { candidateIdentityIds, canonicalCandidateId } from "./identity";
/**
 * Owner 2026-11-24 (product safety; migration 20261124000004):
 *   Saved searches : a recruiter's named sets of search filters, private to them.
 *   Removal closes links first, removes private files, then clears linked recruitment records.
 */
import type { SupabaseClient } from "@supabase/supabase-js";

import type { Actor } from "./actions";
import { CALL_BUCKET, RESUME_BUCKET } from "./config";
import { parseFilters } from "./filter-search";
import type { SearchFilters } from "./filters";
import { CandidateActionError } from "./records";

const UUID = /^[0-9a-f]{8}-[0-9a-f]{4}-[0-9a-f]{4}-[0-9a-f]{4}-[0-9a-f]{12}$/i;
const SAVED = "recruitment_saved_searches";
export const PRIVACY_MIGRATION_MESSAGE = "This needs a database update first: run 20261124000004_recruitment_assignment_loi_audit.sql in Supabase.";
const missing = (error: { code?: string; message?: string } | null | undefined) =>
  Boolean(error) && (["42P01", "42703", "PGRST205", "PGRST204"].includes(error?.code ?? "") || /recruitment_saved_searches|removed_at|does not exist|schema cache/i.test(error?.message ?? ""));

export interface SavedSearch { id: string; name: string; filters: SearchFilters; createdAt: string }

export async function listSavedSearches(client: SupabaseClient, orgId: string, userId: string): Promise<SavedSearch[]> {
  const { data, error } = await client.from(SAVED).select("id, name, filters, created_at").eq("organization_id", orgId).eq("user_id", userId).order("name").limit(100);
  if (error) return [];
  return ((data ?? []) as { id: string; name: string; filters: unknown; created_at: string }[]).flatMap((r) => {
    try { return [{ id: r.id, name: r.name, filters: parseFilters(r.filters), createdAt: r.created_at }]; } catch { return []; }
  });
}

/** Saves (or replaces, by name) one of this person's searches. */
export async function saveSearch(client: SupabaseClient, orgId: string, userId: string, name: unknown, filters: unknown): Promise<SavedSearch> {
  const n = typeof name === "string" ? name.trim().slice(0, 80) : "";
  if (!n) throw new CandidateActionError(400, "Give the search a name.");
  const f = parseFilters(filters);
  const { data, error } = await client.from(SAVED).upsert({ organization_id: orgId, user_id: userId, name: n, filters: f }, { onConflict: "organization_id,user_id,name" }).select("id, name, created_at").single();
  if (error) {
    if (missing(error)) throw new CandidateActionError(503, PRIVACY_MIGRATION_MESSAGE);
    throw new CandidateActionError(500, "The search could not be saved.");
  }
  const row = data as { id: string; name: string; created_at: string };
  return { id: row.id, name: row.name, filters: f, createdAt: row.created_at };
}

export async function deleteSavedSearch(client: SupabaseClient, orgId: string, userId: string, id: unknown): Promise<void> {
  if (typeof id !== "string" || !UUID.test(id)) throw new CandidateActionError(404, "Not found.");
  const { error } = await client.from(SAVED).delete().eq("organization_id", orgId).eq("user_id", userId).eq("id", id);
  if (error) throw new CandidateActionError(500, "The search could not be removed.");
}

/** Close public access before calling Storage. Keep the manifest available until deletion succeeds. */
type RemovalStart = { complete?: boolean; files: { bucket: string; path: string }[] };

export async function removeArchivedPersonData(client: SupabaseClient, orgId: string, by: Actor, recordId: string, reason: string) {
  if (!reason.trim()) throw new CandidateActionError(400, "Enter a reason for erasure.");
  const { data, error } = await client.rpc("recruitment_begin_archived_erasure", {
    p_org: orgId, p_record: recordId, p_actor: by.id, p_actor_name: by.name,
  });
  if (error?.code === "P4040" || error?.code === "P4090") {
    throw new CandidateActionError(error.code === "P4040" ? 404 : 409, error.message);
  }
  if (error?.code === "PGRST202" || error?.code === "42883") {
    throw new CandidateActionError(503, "Apply the candidate archive erasure migration before erasing archived profiles.");
  }
  if (error) throw error;
  const { candidateId, start } = data as { candidateId: string; start: RemovalStart };
  return removePersonData(client, orgId, by, candidateId, reason, true, start);
}

export async function removePersonData(client: SupabaseClient, orgId: string, by: Actor, candidateId: unknown, reasonInput: unknown, includeMerged = true, started?: RemovalStart): Promise<{ records: number }> {
  if (typeof candidateId !== "string" || !UUID.test(candidateId)) throw new CandidateActionError(404, "Candidate not found.");
  if (typeof reasonInput !== "string" || !reasonInput.trim()) throw new CandidateActionError(400, "Say how the removal request came in.");
  if(includeMerged && !started)candidateId=await canonicalCandidateId(client,orgId,candidateId);
  const mergedIds=includeMerged?await candidateIdentityIds(client,orgId,candidateId as string):[candidateId as string];
  let mergedRecords=0;
  for(const mergedId of mergedIds.filter(id=>id!==candidateId)) mergedRecords+=(await removePersonData(client,orgId,by,mergedId,reasonInput,false)).records;
  const args = { p_org: orgId, p_candidate: candidateId, p_actor: by.id, p_actor_name: by.name };
  const start = started ? { data: started, error: null } : await client.rpc("recruitment_remove_candidate", args);
  if (start.error?.code === "PGRST202" || start.error?.code === "42883") {
    throw new CandidateActionError(503, "Apply the recruitment candidate removal migration before removing data.");
  }
  if (start.error) {
    console.error("[candidates] recruitment_remove_candidate start failed", { code: start.error.code });
    throw new CandidateActionError(500, "Couldn't start candidate removal. Please retry.");
  }
  if (!start.data) throw new CandidateActionError(404, "Candidate not found.");
  if (start.data.complete) return { records: mergedRecords };
  const files = (start.data as RemovalStart).files;
  for (const { bucket, path } of files) {
    const prefixes = bucket === RESUME_BUCKET ? [orgId, `applications/${orgId}`, `assignments/${orgId}`, `documents/${orgId}`] : [orgId];
    if (![RESUME_BUCKET, CALL_BUCKET].includes(bucket) || !prefixes.includes(path.slice(0, path.lastIndexOf("/"))) || !/^[a-z0-9][a-z0-9_.-]*$/i.test(path.split("/").at(-1) ?? "")) {
      throw new CandidateActionError(409, "A file has an unexpected location. Ask Tech to check it before retrying.");
    }
  }
  for (const bucket of [RESUME_BUCKET, CALL_BUCKET]) {
    const paths = files.filter(f => f.bucket === bucket).map(f => f.path);
    for (let index = 0; index < paths.length; index += 100) {
      const { error } = await client.storage.from(bucket).remove(paths.slice(index, index + 100));
      if (error) throw new CandidateActionError(502, "Candidate links are closed. Some files could not be removed. Retry to finish.");
    }
  }
  const finish = await client.rpc("recruitment_remove_candidate", { ...args, p_deleted_files: files });
  if (finish.error?.code === "P4210") throw new CandidateActionError(409, finish.error.message);
  if (finish.error || !finish.data?.complete) throw new CandidateActionError(500, "Candidate links are closed. Retry to finish removing their records.");
  return { records: mergedRecords + (finish.data.records ?? 0) };
}
