import Link from "next/link";
import { isCompanyRole } from "@/lib/types";
import { notFound, redirect } from "next/navigation";
import { requireProfile } from "@/lib/auth/current-user";
import { isAdminForCompany } from "@/lib/auth/permissions";
import { createSupabaseServerClient } from "@/lib/supabase/server";
import { createSupabaseAdminClient } from "@/lib/supabase/admin";
import type { Profile } from "@/lib/types";
import { EditUserForm } from "./EditUserForm";
import styles from "../../people.module.css";
import { getCurrentInstanceConfig } from "@/lib/instances/current";
import { companyMembers } from "@/lib/people/members";

export const metadata = { title: "Edit person" };

// Admin edit surface for a single person. Handles first/last name,
// email, position, role, reports_to. Self-serve name/position edits
// still live on /profile. Company admins may edit users in their own
// company; sysadmins may edit anyone.

type PageProps = { params: Promise<{ id: string }> };

export default async function EditPersonPage({ params }: PageProps) {
  const session = await requireProfile();
  const { id } = await params;

  const isSystemAdmin = session.profile.role === "system_admin";

  const supabase = await createSupabaseServerClient(getCurrentInstanceConfig());
  const { data: subject } = await supabase
    .from("profiles")
    .select("*")
    .eq("id", id)
    .maybeSingle<Profile>();
  if (!subject) notFound();

  // The subject's company's admins: its company_admin, an assigned
  // guide, a portfolio admin switched on as its admin (Jason,
  // 2026-11-09). updateUserAction asks the same (canManageProfileIn).
  if (
    !isSystemAdmin &&
    (subject.company_id === null ||
      !isAdminForCompany(session.profile, subject.company_id))
  ) {
    redirect(`/people/${id}`);
  }
  // A guide in their own company is edited by a system admin only.
  if (!isSystemAdmin && !isCompanyRole(subject.role)) {
    redirect(`/people/${id}`);
  }

  // Email lives on auth.users. Only sysadmins can call the admin API,
  // but this page is only reachable by admin roles anyway. Use the
  // admin client so a company_admin session can still read the value.
  const admin = await createSupabaseAdminClient(getCurrentInstanceConfig());
  const { data: authUser } = await admin.auth.admin.getUserById(subject.id);
  const email = authUser?.user?.email ?? "";

  // Roster for the "reports to" picker — company members only,
  // excluding the subject themselves.
  const roster: Array<Pick<Profile, "id" | "full_name">> = [];
  if (subject.company_id) {
    const { data: rows } = await companyMembers(supabase, subject.company_id)
      .select("id, full_name")
      .neq("id", subject.id)
      .neq("status", "inactive")
      .order("full_name");
    roster.push(
      ...((rows ?? []) as Array<Pick<Profile, "id" | "full_name">>)
    );
  }

  const firstName = subject.full_name.split(" ")[0] ?? "";

  return (
    <div className={styles.stage}>
      <section className={styles.hero} aria-label="Edit person">
        <div className={styles.heroInner}>
          <Link href={`/people/${subject.id}`} className={styles.heroCrumb}>
            ← Back to {firstName}&rsquo;s scorecard
          </Link>
          <h1 className={styles.h1}>Edit {subject.full_name}</h1>
          <span className={styles.rule} aria-hidden="true" />
          <p className={styles.subtitle}>
            Update names, email, role, and who they report to. Email
            changes propagate to the Supabase auth record.
          </p>
        </div>
      </section>

      <div className={styles.content}>
        <section className={styles.card}>
          <EditUserForm
            subject={subject}
            initialEmail={email}
            roster={roster}
            callerRole={session.profile.role}
          />
        </section>
      </div>
    </div>
  );
}
