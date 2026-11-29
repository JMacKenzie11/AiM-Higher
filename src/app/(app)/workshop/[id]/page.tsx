import type { ReactNode } from "react";
import { notFound } from "next/navigation";
import { requireProfile } from "@/lib/auth/current-user";
import { isAdminForCompany } from "@/lib/auth/permissions";
import { createSupabaseServerClient } from "@/lib/supabase/server";
import { getCurrentInstanceConfig } from "@/lib/instances/current";
import { PageShell } from "@/components/ui/PageShell";
import { getAccessForConversation, getConversation, getMessages, getMessageSenders } from "@/lib/coach/service";
import { resolveAgent } from "@/lib/practices/resolve";
import { resolveRuntimeConfig } from "@/lib/practices/version-config";
import { getCompanyFeatures } from "@/lib/subscriptions/service";
import { openablePatternsFor } from "@/lib/pages/registry";
import { ChatView } from "../../coach/[profileId]/[conversationId]/ChatView";
import Link from "next/link";
import { getWorkshopDesign, listTranscripts, listWorkshopDesigns, phaseConversationId } from "@/lib/workshop/service";
import { WORKSHOP_PHASES } from "@/lib/workshop/phases";
import { removeWorkshopTranscriptAction, startWorkshopPhaseAction } from "@/lib/workshop/actions";
import { MAX_TRANSCRIPTS } from "@/lib/workshop/limits";
import { TranscriptUpload } from "./TranscriptUpload";
import styles from "./workshop.module.css";

export const metadata = { title: "Workshop design" };

// SOAR-In: A WORKSHOP DESIGN (Jason and Jeff, 2026-11-29; prototype
// https://claude.ai/artifact/PMr2JAwanMTF1Hzx7XjuAL). Opened from step 3
// of the AiMS process on AiMS Implementation. The phases of the 5-I cycle
// across the top (Initiate built, the rest coming); for Initiate, the
// design-call transcripts, the conversation with SOAR-In, and the design
// brief it fills. Saved as they go: leaving and coming back opens the
// same design (0332).
//
// Read through the caller's own client: the 0332 rules admit a system
// admin, the company's admin and its coach. Anyone else gets not found.

function dateLabel(iso: string): string {
  return new Date(iso).toLocaleDateString(undefined, { day: "numeric", month: "short", year: "numeric" });
}

export default async function WorkshopDesignPage({ params }: { params: Promise<{ id: string }> }) {
  const session = await requireProfile();
  const { id } = await params;
  const supabase = await createSupabaseServerClient(getCurrentInstanceConfig());
  const design = await getWorkshopDesign(supabase, id);
  if (!design || !isAdminForCompany(session.profile, design.companyId)) notFound();

  const [transcripts, conversationId, creator, designs] = await Promise.all([
    listTranscripts(supabase, design.id),
    phaseConversationId(supabase, design.id, "initiate", session.profile.id),
    design.createdBy
      ? supabase.from("profiles").select("full_name").eq("id", design.createdBy).maybeSingle<{ full_name: string }>()
      : Promise.resolve({ data: null }),
    listWorkshopDesigns(supabase, design.companyId),
  ]);
  // The company's other workshops, kept (Jason, 2026-11-29).
  const past = designs.filter((d) => d.id !== design.id);
  const brief = design.briefs.initiate ?? null;

  // The Initiate conversation, when this person has started one.
  let chat: ReactNode = null;
  if (conversationId) {
    const conversation = await getConversation(conversationId);
    if (conversation) {
      const [access, messages, agent, features] = await Promise.all([
        getAccessForConversation(conversation.id, session.profile.id),
        getMessages(conversation.id),
        resolveAgent(conversation.practice_id),
        getCompanyFeatures(conversation.company_id),
      ]);
      const runtime = agent ? await resolveRuntimeConfig(agent, conversation.agent_version_id ?? null) : null;
      const practice =
        agent && runtime
          ? {
              ...agent,
              chips: runtime.chips,
              skipSetup: runtime.skipSetup,
              firstTurn: runtime.firstTurn ?? undefined,
              scriptedOpener: runtime.scriptedOpener ?? undefined,
            }
          : agent;
      const senderInfo = await getMessageSenders([conversation.created_by, ...messages.map((m) => m.created_by)]);
      const senders: Record<string, { full_name: string; avatar_url: string | null }> = {};
      for (const [k, v] of senderInfo) senders[k] = v;
      if (access) {
        chat = (
          <ChatView
            conversation={conversation}
            openablePatterns={openablePatternsFor(session.profile.role, features)}
            subjectName={null}
            subjectPosition={null}
            firstName={null}
            initialMessages={messages.map((m) => ({
              id: m.id,
              role: m.role,
              content: m.content,
              created_at: m.created_at,
              created_by: m.created_by,
            }))}
            practice={practice}
            agentPickerPractices={null}
            access={access}
            currentUserId={session.profile.id}
            senders={senders}
          />
        );
      }
    }
  }

  const started = `Started${creator.data?.full_name ? ` by ${creator.data.full_name}` : ""} on ${dateLabel(design.createdAt)}. Saved as you go.`;
  return (
    <PageShell backHref="/scorecard" backLabel="AiMS Implementation" eyebrow="SOAR-In · Workshop design" title={design.title} subtitle={started} flush>
      <nav className={styles.tabs} aria-label="Phases">
        {WORKSHOP_PHASES.map((p, i) => (
          <span
            key={p.key}
            className={styles.tab}
            aria-current={p.key === "initiate" ? "step" : undefined}
            data-soon={p.ready ? undefined : "true"}
            title={p.ready ? undefined : "Coming soon"}
          >
            {p.key === "initiate" && brief ? (
              <svg aria-hidden="true" viewBox="0 0 16 16" width={12} height={12} fill="none" stroke="currentColor" strokeWidth={2.4} strokeLinecap="round" strokeLinejoin="round">
                <path d="M3 8.5l3 3 7-7" />
              </svg>
            ) : null}
            {i + 1} {p.label}
          </span>
        ))}
        <span className={styles.tab} data-soon="true" title="Coming soon">
          Workbook
        </span>
      </nav>

      <div className={styles.grid}>
        <div className={styles.main}>
          <section className={styles.card} aria-labelledby="transcripts">
            <header className={styles.band}>
              <h2 id="transcripts" className={styles.bandTitle}>
                Your design call transcripts
              </h2>
              <span className={styles.bandMeta}>
                {transcripts.length} of {MAX_TRANSCRIPTS}
              </span>
            </header>
            <div className={styles.body}>
              <p className={styles.lead}>
                If you&apos;ve already talked this workshop through, add those transcripts. SOAR-In reads them and drafts your why, what and who for you to check. No transcripts? Start without them and answer a few questions instead.
              </p>
              {transcripts.length > 0 ? (
                <ul className={styles.files}>
                  {transcripts.map((t) => (
                    <li key={t.id} className={styles.file}>
                      <span className={styles.fileName}>{t.fileName}</span>
                      <span className={styles.fileMeta}>added {dateLabel(t.createdAt)}</span>
                      <form action={removeWorkshopTranscriptAction}>
                        <input type="hidden" name="design_id" value={design.id} />
                        <input type="hidden" name="transcript_id" value={t.id} />
                        <button type="submit" className={styles.linkButton}>
                          Remove
                        </button>
                      </form>
                    </li>
                  ))}
                </ul>
              ) : null}
              <TranscriptUpload designId={design.id} full={transcripts.length >= MAX_TRANSCRIPTS} />
            </div>
          </section>

          {chat ?? (
            <section className={styles.card} aria-labelledby="initiate">
              <header className={styles.band}>
                <h2 id="initiate" className={styles.bandTitle}>
                  Initiate
                </h2>
                <span className={styles.bandMeta}>Why, what and who</span>
              </header>
              <div className={styles.body}>
                <p className={styles.lead}>
                  Before designing the workshop, SOAR-In helps you get clear about the conversation you&apos;re bringing people together to have: why it matters, what you want to make possible, and who needs to help create it.
                </p>
                <form action={startWorkshopPhaseAction}>
                  <input type="hidden" name="design_id" value={design.id} />
                  <input type="hidden" name="phase" value="initiate" />
                  <button type="submit" className={styles.primary}>
                    {transcripts.length > 0 ? "Start from my transcripts" : "Start without transcripts"}
                  </button>
                </form>
              </div>
            </section>
          )}
        </div>

        <div className={styles.side}>
        <aside className={styles.card} aria-labelledby="brief">
          <header className={styles.band}>
            <h2 id="brief" className={styles.bandTitle}>
              Design brief
            </h2>
            <span className={styles.bandMeta}>{brief ? `Confirmed ${dateLabel(brief.confirmedAt)}` : "Fills in as you go"}</span>
          </header>
          <div className={styles.body}>
            <dl className={styles.brief}>
              {(
                [
                  ["Why", brief?.why],
                  ["What", brief?.what],
                  ["Affirmative task", brief?.affirmativeTask],
                  ["Who", brief?.who],
                ] as Array<[string, string | undefined]>
              ).map(([label, text]) => (
                <div key={label}>
                  <dt>{label}</dt>
                  <dd data-set={text ? "true" : undefined}>{text ?? "Not yet"}</dd>
                </div>
              ))}
            </dl>
            <p className={styles.muted}>
              {brief ? "Inquire, the next phase, starts from this brief." : "When you confirm the brief SOAR-In writes, it's saved here and Inquire starts from it."}
            </p>
          </div>
        </aside>
        {past.length > 0 ? (
          <section className={styles.card} aria-labelledby="past">
            <header className={styles.band}>
              <h2 id="past" className={styles.bandTitle}>
                Other workshops
              </h2>
              <span className={styles.bandMeta}>{past.length}</span>
            </header>
            <div className={styles.body}>
              <ul className={styles.past}>
                {past.map((d) => (
                  <li key={d.id}>
                    <Link href={`/workshop/${d.id}`}>{d.title}</Link>
                    <span className={styles.fileMeta}>
                      Started {dateLabel(d.createdAt)}
                      {d.briefs.initiate ? " · brief confirmed" : ""}
                    </span>
                  </li>
                ))}
              </ul>
              <p className={styles.muted}>SOAR-In reads the last confirmed brief, so a new workshop starts from what you agreed then.</p>
            </div>
          </section>
        ) : null}
        </div>
      </div>
    </PageShell>
  );
}
