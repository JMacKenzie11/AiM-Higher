// Which row of the chart spreads sideways.
//
// A chart drawn as one wide tree put every card side by side, so a
// company with a dozen sub-functions was thirteen cards wide and the
// fit shrank all of it to a third of its size (Precision
// Communications, 2026-11-23). Now only the first row that branches
// spreads across. Everything below it stacks in a column under its
// parent, the way a folder list does.
//
// The first branching row is found by walking down the single-card
// chain at the top: Visionary → Integrator → five functions puts it
// at depth 2; a chart that starts with four functions puts it at 0.
// A list at a depth greater than this one stacks.
//
// A top-level card with nothing under it, beside one that heads a
// chain, is a side seat (VP Technology next to CEO & Visionary on
// AiMS Institute, 2026-12-19). It does not count as the top row
// branching: the walk goes on down the chain beside it, so the
// functions under the Integrator still spread across. "Heads a
// chain" means the walk below it reaches depth 2 or more; a chart
// that starts with four functions, one with sub-functions, still
// fans at 0.
type Branching = { children: Branching[] };

function walk(roots: Branching[]): number {
  let list = roots;
  let depth = 0;
  while (list.length === 1 && list[0].children.length > 0) {
    list = list[0].children;
    depth += 1;
  }
  return depth;
}

export function fanDepth(roots: Branching[]): number {
  const depth = walk(roots);
  if (roots.length < 2) return depth;
  const heads = roots.filter((r) => r.children.length > 0);
  if (heads.length !== 1) return depth;
  const chain = walk(heads);
  return chain >= 2 ? chain : depth;
}
