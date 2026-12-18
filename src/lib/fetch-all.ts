/**
 * Supabase returns at most 1000 rows per request. Lists that can grow past that (products, costs, sales, models …)
 * must be read in pages, or rows silently go missing once the table passes 1000.
 * Give a page function that applies .range(from, to) — with a stable order (end with .order("id")).
 */
type Page<T> = (from: number, to: number) => PromiseLike<{ data: T[] | null; error: unknown }>;

export async function fetchAll<T>(page: Page<T>): Promise<T[]> {
  const out: T[] = [];
  for (let from = 0; ; from += 1000) {
    const { data, error } = await page(from, from + 999);
    if (error) throw error;
    const rows = data ?? [];
    out.push(...rows);
    if (rows.length < 1000) return out;
  }
}

/** Same as fetchAll, but returns { data, error } like a normal Supabase call (for code that checks .error). */
export async function fetchAllResult<T>(page: Page<T>): Promise<{ data: T[]; error: unknown }> {
  try {
    return { data: await fetchAll(page), error: null };
  } catch (error) {
    return { data: [], error };
  }
}
