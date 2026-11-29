import type { ReactNode } from "react";
import { notFound } from "next/navigation";
import { requireProfile } from "@/lib/auth/current-user";
import { canUseSoarIn } from "@/lib/workshop/access";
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
import { canDeleteDesign, confirmedPhases, getWorkshopDesign, listTranscripts, listWorkshopDesigns, phaseConversationId } from "@/lib/workshop/service";
import { WORKSHOP_PHASES } from "@/lib/workshop/phases";
import { removeWorkshopTranscriptAction, startWorkshopPhaseAction } from "@/lib/workshop/actions";
import { MAX_TRANSCRIPTS } from "@/lib/workshop/limits";
import { TranscriptUpload } from "./TranscriptUpload";
import { DesignMenu } from "./DesignMenu";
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

export default async function WorkshopDesignPage({
  params,
  searchParams,
}: {
  params: Promise<{ id: string }>;
  searchParams: Promise<{ archived?: string }>;
}) {
  const session = await requireProfile();
  const { id } = await params;
  const showArchived = (await searchParams).archived === "1";
  const supabase = await createSupabaseServerClient(getCurrentInstanceConfig());
  const design = await getWorkshopDesign(supabase, id);
  if (!design || !canUseSoarIn(session.profile, design.companyId)) notFound();

  const [transcripts, conversationId, creator, designs] = await Promise.all([
    listTranscripts(supabase, design.id),
    phaseConversationId(supabase, design.id, "initiate", session.profile.id),
    design.createdBy
      ? supabase.from("profiles").select("full_name").eq("id", design.createdBy).maybeSingle<{ full_name: string }>()
      : Promise.resolve({ data: null }),
    listWorkshopDesigns(supabase, design.companyId),
  ]);
  // The company's other workshops, kept (Jason, 2026-11-29).
  // Archived ones only when asked for (0333).
  const others = designs.filter((d) => d.id !== design.id);
  const past = others.filter((d) => showArchived || !d.archivedAt);
  const archivedCount = others.filter((d) => d.archivedAt).length;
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

  const started = `Started${creator.data?.full_name ? ` by ${creator.data.full_name}` : ""} on ${dateLabel(design.createdAt)}. Saved as you go.${design.archivedAt ? " Archived." : ""}`;
  const current = WORKSHOP_PHASES.findIndex((p) => p.key === "initiate");
  const briefRows: Array<[string, string | undefined]> = [
    ["Why", brief?.why],
    ["What", brief?.what],
    ["Affirmative task", brief?.affirmativeTask],
    ["Who", brief?.who],
  ];
  return (
    <PageShell backHref="/scorecard" backLabel="AiMS Implementation" eyebrow="SOAR-In · Workshop design" title={design.title} subtitle={started} flush>
      <div className={styles.stack}>
        <section className={styles.card} aria-labelledby="cycle">
          <header className={styles.band}>
            <h2 id="cycle" className={styles.bandTitle}>
              The 5-I Cycle
            </h2>
            <span className={styles.bandEnd}>
              <span className={styles.bandMeta}>
                Phase {current + 1} of {WORKSHOP_PHASES.length}
              </span>
              <DesignMenu
                designId={design.id}
                title={design.title}
                currentId={design.id}
                canDelete={canDeleteDesign(design)}
                archived={design.archivedAt !== null}
              />
            </span>
          </header>
          <div className={styles.inner}>
            <div className={styles.panel}>
              <ol className={styles.phases} aria-label="Phases">
                {WORKSHOP_PHASES.map((p, i) => (
                  <li
                    key={p.key}
                    className={styles.phase}
                    aria-current={i === current ? "step" : undefined}
                    data-soon={p.ready ? undefined : "true"}
                  >
                    <div className={styles.chev}>
                      <span className={styles.chevNum}>
                        {design.briefs[p.key] ? <Tick /> : null}
                        Phase {i + 1}
                      </span>
                      <span className={styles.chevTitle}>{p.label}</span>
                      <span className={styles.chevSub}>{p.key === "initiate" ? "Why, what, who" : p.ready ? "" : "Coming soon"}</span>
                    </div>
                  </li>
                ))}
              </ol>
            </div>
          </div>
        </section>

        <div className={styles.grid}>
          <div className={styles.main}>
            <section className={styles.card} aria-labelledby="initiate">
              <header className={styles.band}>
                <h2 id="initiate" className={styles.bandTitle}>
                  Initiate
                </h2>
                <span className={styles.bandMeta}>Why, what and who</span>
              </header>
              <div className={styles.inner}>
                <div className={styles.panel}>
                  <div className={styles.sec}>
                    <div className={styles.label}>
                      Your design call transcripts
                      <span className={styles.labelMeta}>
                        {transcripts.length} of {MAX_TRANSCRIPTS}
                      </span>
                    </div>
                    <p className={styles.lead}>
                      Already talked this workshop through? Add those transcripts. SOAR-In reads them and drafts your why, what and who for you to check.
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
                  {chat ? null : (
                    <div className={styles.sec}>
                      <div className={styles.label}>{transcripts.length > 0 ? "Ready when you are" : "No transcripts?"}</div>
                      <h3 className={styles.secTitle}>Get clear on the conversation you&apos;re bringing people together to have.</h3>
                      <p className={styles.lead}>
                        SOAR-In asks a few questions: why it matters, what you want to make possible, and who needs to help create it.
                      </p>
                      <form action={startWorkshopPhaseAction}>
                        <input type="hidden" name="design_id" value={design.id} />
                        <input type="hidden" name="phase" value="initiate" />
                        <button type="submit" className={transcripts.length > 0 ? styles.white : styles.ghost}>
                          {transcripts.length > 0 ? "Start from my transcripts →" : "Start without transcripts →"}
                        </button>
                      </form>
                    </div>
                  )}
                </div>
              </div>
            </section>
            {chat}
          </div>

          <div className={styles.side}>
            <aside className={styles.card} aria-labelledby="brief">
              <header className={styles.band}>
                <h2 id="brief" className={styles.bandTitle}>
                  Workshop Design
                </h2>
                <span className={styles.bandMeta}>{brief ? `Confirmed ${dateLabel(brief.confirmedAt)}` : "Fills in as you go"}</span>
              </header>
              <div className={styles.inner}>
                <div className={styles.panel}>
                  <dl className={styles.brief}>
                    {briefRows.map(([label, text], i) => (
                      <div key={label} className={styles.briefRow}>
                        <span className={styles.num} data-set={text ? "true" : undefined} aria-hidden="true">
                          {i + 1}
                        </span>
                        <div>
                          <dt>{label}</dt>
                          <dd data-set={text ? "true" : undefined}>{text ?? "Not yet"}</dd>
                        </div>
                      </div>
                    ))}
                  </dl>
                  <p className={styles.foot}>
                    {brief ? "Inquire, the next phase, starts from this." : "When you confirm what SOAR-In writes, it's saved here and Inquire starts from it."}
                  </p>
                </div>
              </div>
            </aside>
            {others.length > 0 ? (
              <section className={styles.card} aria-labelledby="past">
                <header className={styles.band}>
                  <h2 id="past" className={styles.bandTitle}>
                    Other workshops
                  </h2>
                  <span className={styles.bandMeta}>{past.length}</span>
                </header>
                <div className={styles.inner}>
                  <div className={styles.panel}>
                    <div className={styles.label} style={{ marginBottom: 12 }}>
                      Earlier designs
                      <span className={styles.labelMeta}>Newest first</span>
                    </div>
                    {past.length > 0 ? (
                      <ul className={styles.past}>
                        {past.map((d) => {
                          const n = confirmedPhases(d);
                          return (
                            <li key={d.id} className={styles.pastItem} data-archived={d.archivedAt ? "true" : undefined}>
                              <span className={styles.count} data-done={n > 0 ? "true" : undefined} aria-label={`${n} of ${WORKSHOP_PHASES.length} phases confirmed`}>
                                {n}/{WORKSHOP_PHASES.length}
                              </span>
                              <div className={styles.pastText}>
                                <Link href={`/workshop/${d.id}`}>{d.title}</Link>
                                <span className={styles.pastSub}>
                                  <span>Started {dateLabel(d.createdAt)}</span>
                                  <span className={styles.tag} data-empty={n === 0 ? "true" : undefined}>
                                    {d.archivedAt ? "Archived" : n === 0 ? "Nothing confirmed" : "Initiate confirmed"}
                                  </span>
                                </span>
                              </div>
                              <DesignMenu
                                designId={d.id}
                                title={d.title}
                                currentId={design.id}
                                canDelete={canDeleteDesign(d)}
                                archived={d.archivedAt !== null}
                              />
                            </li>
                          );
                        })}
                      </ul>
                    ) : (
                      <p className={styles.empty}>No other designs showing.</p>
                    )}
                    {archivedCount > 0 ? (
                      <Link className={styles.showArchived} href={showArchived ? `/workshop/${design.id}` : `/workshop/${design.id}?archived=1`}>
                        {showArchived ? "Hide archived" : `Show archived (${archivedCount})`}
                      </Link>
                    ) : null}
                  </div>
                </div>
              </section>
            ) : null}
          </div>
        </div>
      </div>
    </PageShell>
  );
}

function Tick() {
  return (
    <svg aria-hidden="true" viewBox="0 0 16 16" width={11} height={11} fill="none" stroke="currentColor" strokeWidth={2.6} strokeLinecap="round" strokeLinejoin="round">
      <path d="M3 8.5l3 3 7-7" />
    </svg>
  );
}
