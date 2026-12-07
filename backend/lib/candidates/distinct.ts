/** Distinct after filtering, so a match in any source/application can find the candidate. */
export async function distinctCandidateIds(fetch: (from: number, to: number) => PromiseLike<{data: unknown; error: unknown}>): Promise<string[]> {
  const seen = new Set<string>();
  const ids: string[] = [];
  // shortcut: page matching IDs before fetching full profiles, move filters into SQL when pools exceed 50k candidates.
  for (let from = 0; ; from += 1000) {
    const {data,error}=await fetch(from,from+999);
    if(error)throw error;
    const rows=(data??[]) as {id:string;candidate_id:string}[];
    for(const row of rows)if(!seen.has(row.candidate_id)){seen.add(row.candidate_id);ids.push(row.id);}
    if(rows.length<1000)return ids;
  }
}
