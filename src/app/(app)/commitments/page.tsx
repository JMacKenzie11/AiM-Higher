import { redirect } from "next/navigation";
import { requireProfile } from "@/lib/auth/current-user";
import { getEffectiveCompanyId } from "@/lib/admin/scope";
import { roleUsesCompanyScope } from "@/lib/admin/scope-request";
import { Suspense } from "react";
import { PageShell } from "@/components/ui/PageShell";
import { OpenCommitmentFromLink } from "@/components/work-drawer/OpenCommitmentFromLink";
import { OtherCompanyNotice, linkCompanyFrom, openIdFrom } from "./OtherCompanyNotice";
import { CommitmentsView, commitmentFiltersFrom } from "./CommitmentsView";

export const metadata = { title: "Commitments" };

// /commitments — one page, grouped by week, replacing /weekly-review.
// The page is its header and CommitmentsView, which the weekly
// meeting's Commitments step renders too.

type PageProps = {
  searchParams: Promise<Record<string, string | string[] | undefined>>;
};

export default async function CommitmentsPage({ searchParams }: PageProps) {
  const session = await requireProfile();
  const companyId = await getEffectiveCompanyId(session);
  const sp = await searchParams;
  const openId = openIdFrom(sp);
  const linkCompanyId = linkCompanyFrom(sp);
  const destination = openId
    ? `/commitments?open=${openId}`
    : sp.owner === "me"
      ? "/commitments?owner=me"
      : "/commitments";
  const several = !openId && sp.owner === "me";

  // No company chosen yet: a link that names one (a reminder, the
  // weekly email) offers the switch here rather than sending a Coach
  // or admin off to pick it from the list.
  if (!companyId) {
    if (!linkCompanyId || !roleUsesCompanyScope(session.profile.role)) redirect("/admin/companies");
    return (
      <PageShell eyebrow="Company" title="Commitments" subtitle="Every agreement, in one place.">
        <OtherCompanyNotice
          session={session}
          companyId={null}
          linkCompanyId={linkCompanyId}
          destination={destination}
          several={several}
        />
      </PageShell>
    );
  }

  return (
    <PageShell
      eyebrow="Company"
      title="Commitments"
      subtitle="Every agreement, in one place."
    >
      <OtherCompanyNotice
        session={session}
        companyId={companyId}
        linkCompanyId={linkCompanyId}
        destination={destination}
        several={several}
      />
      <Suspense fallback={null}>
        <OpenCommitmentFromLink />
      </Suspense>
      <CommitmentsView
        session={session}
        companyId={companyId}
        filters={commitmentFiltersFrom(sp)}
      />
    </PageShell>
  );
}
