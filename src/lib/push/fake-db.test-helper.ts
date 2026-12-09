// Just enough of a Supabase client, in memory, for the push tests:
// select with eq / in / is / lt / order / range, insert, upsert (with
// ignoreDuplicates), update and delete with filters.

type Row = Record<string, unknown>;
type Filter = (r: Row) => boolean;

export function fakeDb(tables: Record<string, Row[]>, keys: Record<string, string[]> = {}) {
  const t = (name: string) => (tables[name] ??= []);

  function query(name: string, mode: "select" | "update" | "delete", patch?: Row) {
    const filters: Filter[] = [];
    let range: [number, number] | null = null;
    const api = {
      eq: (c: string, v: unknown) => (filters.push((r) => r[c] === v), api),
      in: (c: string, vs: unknown[]) => (filters.push((r) => vs.includes(r[c])), api),
      is: (c: string, v: unknown) => (filters.push((r) => (r[c] ?? null) === v), api),
      lt: (c: string, v: string) => (filters.push((r) => String(r[c]) < v), api),
      order: () => api,
      range: (a: number, b: number) => ((range = [a, b]), api),
      then: (resolve: (x: unknown) => unknown) => {
        const hit = t(name).filter((r) => filters.every((f) => f(r)));
        if (mode === "update") hit.forEach((r) => Object.assign(r, patch));
        if (mode === "delete") tables[name] = t(name).filter((r) => !hit.includes(r));
        const data = range ? hit.slice(range[0], range[1] + 1) : hit;
        return Promise.resolve(resolve({ data: data.map((r) => ({ ...r })), error: null }));
      },
    };
    return api;
  }

  const client = {
    from: (name: string) => ({
      select: () => query(name, "select"),
      update: (patch: Row) => query(name, "update", patch),
      delete: () => query(name, "delete"),
      insert: (row: Row) => {
        t(name).push({ ...row });
        return Promise.resolve({ data: null, error: null });
      },
      upsert: (row: Row, opts: { ignoreDuplicates?: boolean } = {}) => {
        const k = keys[name] ?? ["id"];
        const existing = t(name).find((r) => k.every((c) => r[c] === row[c]));
        let written: Row[] = [];
        if (!existing) {
          t(name).push({ ...row });
          written = [row];
        } else if (!opts.ignoreDuplicates) {
          Object.assign(existing, row);
          written = [existing];
        }
        return { select: () => Promise.resolve({ data: written, error: null }) };
      },
    }),
  };
  return { client: client as never, tables };
}
