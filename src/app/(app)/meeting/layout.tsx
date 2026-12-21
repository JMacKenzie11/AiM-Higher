import type { ReactNode } from "react";
import { requireProfile } from "@/lib/auth/current-user";
import { getEffectiveCompanyId } from "@/lib/admin/scope";
import { assemblyAiConfigured } from "@/lib/recordings/assemblyai";
import { canManageCompanyMeetings } from "@/lib/transcripts/retry";
import { RecorderProvider } from "./Recorder";

// The weekly meeting's layout, so a recording (Recorder.tsx) keeps
// running while the agenda moves from step to step. Record is offered
// to the people who may upload a transcript (canManageCompanyMeetings:
// a system admin, the company's admin, an assigned guide, a portfolio
// admin switched on as its admin), and only
// when AssemblyAI is set up. The actions check the same rule again.
export default async function MeetingLayout({ children }: { children: ReactNode }) {
  const session = await requireProfile();
  const companyId = await getEffectiveCompanyId(session);
  const canRecord = Boolean(companyId) && assemblyAiConfigured() && canManageCompanyMeetings(session.profile, companyId!);
  return <RecorderProvider canRecord={canRecord}>{children}</RecorderProvider>;
}
