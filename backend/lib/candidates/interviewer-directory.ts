import type { SupabaseClient } from "@supabase/supabase-js";
import { allRows } from "./paged-rows";

export interface DirectoryInterviewer {
  id: string;
  name: string;
  department: string | null;
  email: string | null;
  phone: string | null;
  guest: boolean;
  role: string | null;
  available: boolean;
}

export function directoryInterviewers(client: SupabaseClient, orgId: string, ids?: string[], includeInactive = false) {
  return allRows<DirectoryInterviewer>((from, to) => {
    let query = client.from("recruitment_interviewer_directory")
      .select("id,name,department,email,phone,guest,role,available").eq("organization_id", orgId);
    if (ids) query = query.in("id", ids);
    if (!includeInactive) query = query.eq("available", true);
    return query.order("name").order("id").range(from, to);
  });
}
