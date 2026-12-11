import Link from "next/link";
import { notFound, redirect } from "next/navigation";
import { requireProfile } from "@/lib/auth/current-user";
import { isAdminForCompany } from "@/lib/auth/permissions";
import { getEffectiveCompanyId } from "@/lib/admin/scope";
import { createSupabaseServerClient } from "@/lib/supabase/server";
import { getUserStrengths } from "@/lib/strengths/user-strengths";
import { companyHasFeature } from "@/lib/subscriptions/service";
import { StrengthsEditor } from "@/components/strengths/StrengthsEditor";
import type { Profile } from "@/lib/types";
import styles from "@/app/(app)/strengths/strengths.module.css";
import { getCurrentInstanceConfig } from "@/lib/instances/current";

export const metadata = { title: "Strengths" };

// Manual strengths for a specific team member. Editable by self,
// system_admin, or company_admin of the same company.

type PageProps = { params: Promise<{ id: string }> };

export default async function PersonStrengthsPage({ params }: PageProps) {
  const session = await requireProfile();
  const { id } = await params;

  const supabase = await createSupabaseServerClient(getCurrentInstanceConfig());

  const { data: subject } = await supabase
    .from("profiles")
    .select("id, first_name, full_name, position, company_id")
    .eq("id", id)
    .maybeSingle<
      Pick<Profile, "id" | "first_name" | "full_name" | "position" | "company_id">
    >();
  if (!subject) notFound();

  const isSelf = session.profile.id === subject.id;
  // Someone with no company of their own, a portfolio admin on the
  // Team list (0348, 0349), is read in the company being viewed.
  const subjectCompanyId = subject.company_id ?? (await getEffectiveCompanyId(session));
  const isSystemAdmin = session.profile.role === "system_admin";
  // The subject's company's admins: its company_admin, an assigned
  // guide, a portfolio admin switched on as its admin (Jason,
  // 2026-11-09; RLS since 0322).
  const isCompanyAdmin =
    subjectCompanyId !== null &&
    isAdminForCompany(session.profile, subjectCompanyId);
  // Everyone in the company reads a person's strengths (0253, phase D
  // of docs/investigations/open-data.md): their colleagues, its
  // assigned guides and portfolio admins. Editing the manual list stays
  // with the person, their company's admins and system admins.
  const canView =
    isSelf ||
    isSystemAdmin ||
    (subjectCompanyId !== null &&
      (session.profile.company_id === subjectCompanyId ||
        isAdminForCompany(session.profile, subjectCompanyId) ||
        session.profile.role === "portfolio_admin"));
  if (!canView) redirect("/people");
  const canEdit = isSelf || isSystemAdmin || isCompanyAdmin;

  const [strengths, assessmentCompleted] = await Promise.all([
    getUserStrengths(subject.id),
    subjectCompanyId
      ? checkAssessmentCompleted(supabase, subject.id, subjectCompanyId)
      : Promise.resolve(false),
  ]);
  const firstName = subject.first_name ?? subject.full_name.split(" ")[0] ?? "";

  return (
    <div className={styles.stage}>
      <section className={styles.hero} aria-label="Strengths">
        <div className={styles.heroInner}>
          <Link href={`/people/${subject.id}`} className={styles.backCrumbLink}>
            ← Back to {firstName}&rsquo;s scorecard
          </Link>
          <p className={styles.eyebrow}>Strengths</p>
          <h1 className={styles.h1}>
            {isSelf
              ? `Your strengths, ${firstName}`
              : `${subject.full_name}'s strengths`}
          </h1>
          <span className={styles.rule} aria-hidden="true" />
          {subject.position ? (
            <p className={styles.subtitle}>{subject.position}</p>
          ) : null}
        </div>
      </section>
      <div className={styles.content}>
        {assessmentCompleted ? (
          <section
            className={styles.card}
            style={{
              display: "flex",
              flexDirection: "column",
              gap: "var(--space-2)",
            }}
          >
            <p style={{ margin: 0, fontWeight: 600 }}>
              {isSelf
                ? "You've completed the AiMS Strengths Assessment."
                : `${firstName} has completed the AiMS Strengths Assessment.`}
            </p>
            <p
              style={{
                margin: 0,
                color: "var(--text-muted)",
                font: "var(--text-body)",
              }}
            >
              The manual list below is {isSelf ? "yours" : `${firstName}\u2019s`} to
              curate, and it rides along on every coaching turn. The
              dimensional assessment sits alongside it and is available to
              the coach on demand.
              {isSelf ? (
                <>
                  {" "}
                  <Link
                    href="/strengths/results"
                    style={{ color: "var(--primary)", fontWeight: 500 }}
                  >
                    See your results →
                  </Link>
                </>
              ) : null}
            </p>
          </section>
        ) : null}

        <section className={styles.card}>
          <StrengthsEditor userId={subject.id} initial={strengths} heading="" readOnly={!canEdit} />
        </section>
      </div>
    </div>
  );
}

// Only true when the strengths feature is enabled for the subject's
// company AND the subject has a completed assessment on file.
async function checkAssessmentCompleted(
  supabase: Awaited<ReturnType<typeof createSupabaseServerClient>>,
  subjectId: string,
  companyId: string
): Promise<boolean> {
  if (!(await companyHasFeature(companyId, "strengths"))) return false;
  const { data } = await supabase
    .from("strengths_assessments")
    .select("id")
    .eq("user_id", subjectId)
    .eq("status", "completed")
    .limit(1)
    .maybeSingle();
  return Boolean(data);
}
