import type { SupabaseClient } from "@supabase/supabase-js";

export type FilterTerm =
  | { column: string; op: string; value: string | string[] | null }
  | { op: "and" | "or"; terms: FilterTerm[] };

export const term = (column: string, op: string, value: string | string[] | null): FilterTerm => ({ column, op, value });
export const group = (op: "and" | "or", terms: FilterTerm[]): FilterTerm => ({ op, terms });

function splitFilters(text: string): string[] {
  const parts: string[] = [];
  let depth = 0;
  let quoted = false;
  let start = 0;
  for (let i = 0; i < text.length; i += 1) {
    const char = text[i];
    if (quoted && char === "\\") { i += 1; continue; }
    if (char === '"') quoted = !quoted;
    else if (!quoted && char === "(") depth += 1;
    else if (!quoted && char === ")") depth -= 1;
    else if (!quoted && !depth && char === ",") {
      parts.push(text.slice(start, i));
      start = i + 1;
    }
  }
  parts.push(text.slice(start));
  return parts;
}

function parseTerm(text: string): FilterTerm {
  if (text.startsWith("and(")) return group("and", splitFilters(text.slice(4, -1)).map(parseTerm));
  const match = /^([a-z_]+)\.((?:not\.)?[a-z]+)\.([\s\S]*)$/.exec(text);
  if (!match) throw new Error("Invalid candidate filter term");
  const [, column, op, value] = match;
  if (op.endsWith("in")) return term(column, op, splitFilters(value.slice(1, -1)));
  return term(column, op, value.startsWith('"') ? value.slice(1, -1).replace(/\\(["\\])/g, "$1") : value);
}

/** Collect the predicates produced by the existing filter builders for the SQL matcher. */
export class MatchFilters {
  readonly terms: FilterTerm[] = [];

  or(filters: string) { this.terms.push(group("or", splitFilters(filters).map(parseTerm))); return this; }
  eq(column: string, value: string | boolean) { this.terms.push(term(column, "eq", String(value))); return this; }
  is(column: string, value: null) { this.terms.push(term(column, "is", value)); return this; }
  ilike(column: string, value: string) { this.terms.push(term(column, "ilike", value)); return this; }
  contains(column: string, value: string[]) { this.terms.push(term(column, "cs", value)); return this; }
  not(column: string, op: string, value: string | null) {
    this.terms.push(term(column, `not.${op}`, op === "in" ? splitFilters(String(value).slice(1, -1)) : value));
    return this;
  }
}

export function matchArgs(orgId: string, terms: FilterTerm[], sort: { column: string; ascending: boolean }) {
  return { p_org: orgId, p_filters: terms, p_sort: sort.column, p_ascending: sort.ascending };
}

export async function matchingPage(client: SupabaseClient, args: ReturnType<typeof matchArgs>, from: number, size: number) {
  const { data, error } = await client.rpc("recruitment_candidate_page", { ...args, p_offset: from, p_limit: size });
  if (error && ["42883", "PGRST202", "42703", "42P01"].includes(error.code)) return null;
  if (error) throw error;
  return data as { ids: string[]; total: number };
}

/** How many people match each keyword on its own (with `filters`), counted in one read. Null before migration 20261214000006. */
export async function matchingCounts(client: SupabaseClient, orgId: string, filters: FilterTerm[], keywords: string[]): Promise<number[] | null> {
  const { data, error } = await client.rpc("recruitment_keyword_counts", { p_org: orgId, p_filters: filters, p_keywords: keywords });
  if (error && ["42883", "PGRST202", "42703", "42P01"].includes(error.code)) return null;
  if (error) throw error;
  return data as number[];
}
