import { notFound, redirect } from "next/navigation";
import { requireProfile } from "@/lib/auth/current-user";
import { getEffectiveCompanyId } from "@/lib/admin/scope";
import { companyHasFeature } from "@/lib/subscriptions/service";
import { listAttachments } from "@/lib/classroom/attachments";
import { getLessonBySlug } from "@/lib/classroom/service";
import { LessonView } from "../LessonView";

export const metadata = { title: "Lesson" };

// Section-scoped Lesson permalink. Reuses LessonView so a shared
// link like /classroom/lessons/foo/what-is-this renders the same
// left-rail treatment as the landing page, just with a specific
// tab pre-activated.

type PageProps = {
  params: Promise<{ slug: string; sectionSlug: string }>;
};

export default async function LessonSectionPage({ params }: PageProps) {
  const session = await requireProfile();
  const companyId = await getEffectiveCompanyId(session);
  if (!companyId) redirect("/admin/companies");
  if (!(await companyHasFeature(companyId, "classroom"))) {
    redirect("/dashboard");
  }

  const { slug, sectionSlug } = await params;
  const lesson = await getLessonBySlug(slug);
  if (!lesson) notFound();

  const active = lesson.trainings.find((t) => t.slug === sectionSlug) ?? null;
  if (!active) notFound();

  const attachments = await listAttachments(active.id);
  return (
    <LessonView
      lesson={lesson}
      activeSection={active}
      attachments={attachments}
    />
  );
}
