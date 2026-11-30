import "server-only";

import { renderToBuffer } from "@react-pdf/renderer";
import { ProposalPdf, type ProposalPdfInput } from "./ProposalPdf";

// Rendered on request, never stored: a fix to the layout reaches every
// past proposal the next time it is downloaded.
export async function renderProposalPdf(p: ProposalPdfInput, client: { name: string; owner_name: string | null }): Promise<Buffer> {
  return renderToBuffer(<ProposalPdf p={p} clientName={client.name} ownerName={client.owner_name} />);
}

// The file name a proposal downloads as.
export function proposalFileName(p: { title: string; version: number; published_at: string | null }, clientName: string): string {
  return `${clientName} ${p.title} v${p.version}${p.published_at ? "" : " (draft)"}.pdf`;
}
