export async function allRows<T>(fetch: (from: number, to: number) => PromiseLike<{ data: unknown; error: unknown }>): Promise<T[]> {
  const size = 200;
  const rows: T[] = [];
  for (let start = 0; ; start += size) {
    const { data, error } = await fetch(start, start + size - 1);
    if (error) throw error;
    const page = (data ?? []) as T[];
    rows.push(...page);
    if (page.length < size) return rows;
  }
}
