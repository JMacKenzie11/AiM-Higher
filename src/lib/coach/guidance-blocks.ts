// The strengths block on the latest user turn, followed by the guidance
// for it (guidance.ts; Jason, 2026-11-26): only when there is a
// strengths block. Practices never get one (context.ts), so this is
// about-mode only in practice. No block, no guidance: nothing new
// reaches a conversation that did not have the data.
export type Guidance = { strengths: string };

export function dataBlocks(args: {
  strengthsContext: string | null;
  guidance: Guidance;
}): { strengthsBlock: string } {
  const { strengthsContext, guidance } = args;
  const strengthsBlock = strengthsContext ? `${strengthsContext}\n\n${guidance.strengths}\n\n` : "";
  return { strengthsBlock };
}
