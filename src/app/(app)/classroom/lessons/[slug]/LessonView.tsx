import Link from "next/link";
import type {
  ClassroomAttachment,
  LessonWithTrainings,
} from "@/lib/classroom/types";
import { attachmentHref } from "@/lib/classroom/attachments";
import { formatBytes } from "@/lib/classroom/format-bytes";
import { TipTapRenderer } from "@/components/tiptap/Renderer";
import styles from "../../classroom.module.css";

// Shared left-rail tabbed view of a Lesson. Used by both:
//   /classroom/lessons/[slug]
//   /classroom/lessons/[slug]/[sectionSlug]
// so a shared link to a specific section renders the same shape
// as the default landing page — just with a different tab active.
//
// Rendered as a server component so the section body ships as
// pre-rendered React (the JSON walker in TipTapRenderer runs on
// the server and outputs static markup + client-only
// VideoEmbedPlayers for each embedded video).

export function LessonView({
  lesson,
  activeSection,
  attachments,
}: {
  lesson: LessonWithTrainings;
  activeSection: LessonWithTrainings["trainings"][number] | null;
  // The active section's files.
  attachments: ClassroomAttachment[];
}) {
  return (
    <div className={styles.stage}>
      <section className={styles.hero} aria-label="Lesson">
        <div className={styles.heroInner}>
          <Link href="/classroom" className={styles.crumbLink}>
            ← Classroom
          </Link>
          <p className={styles.eyebrow}>Lesson</p>
          <h1 className={styles.h1}>{lesson.title}</h1>
          <span className={styles.rule} aria-hidden="true" />
          {lesson.description ? (
            <p className={styles.subtitle}>{lesson.description}</p>
          ) : null}
        </div>
      </section>

      <div className={styles.content}>
        {lesson.trainings.length === 0 ? (
          <section className={styles.card}>
            <p className={styles.emptyLine}>
              No sections in this lesson yet.
            </p>
          </section>
        ) : (
          <div className={styles.lessonLayout}>
            <aside
              className={styles.sectionRail}
              aria-label="Lesson sections"
            >
              <nav className={styles.sectionNav}>
                {lesson.trainings.map((t, i) => {
                  const isActive = activeSection?.id === t.id;
                  return (
                    <Link
                      key={t.id}
                      href={`/classroom/lessons/${lesson.slug}/${t.slug}`}
                      className={
                        isActive
                          ? `${styles.sectionTab} ${styles.sectionTabActive}`
                          : styles.sectionTab
                      }
                      aria-current={isActive ? "page" : undefined}
                    >
                      <span className={styles.sectionTabIndex}>{i + 1}</span>
                      <span className={styles.sectionTabTitle}>{t.title}</span>
                    </Link>
                  );
                })}
              </nav>
            </aside>

            <section
              className={`${styles.card} ${styles.sectionPane}`}
              aria-label={activeSection?.title ?? "Section"}
            >
              {activeSection ? (
                <>
                  <h2 className={styles.sectionHeading}>
                    {activeSection.title}
                  </h2>
                  <TipTapRenderer json={activeSection.body_json} />
                  {attachments.length > 0 ? (
                    <div className={styles.attachments}>
                      <h3 className={styles.attachmentsHeading}>Files</h3>
                      <ul className={styles.attachmentsList}>
                        {attachments.map((a) => (
                          <li key={a.id}>
                            {/* A plain anchor: next/link would prefetch
                                the download. */}
                            <a
                              href={attachmentHref(a.id)}
                              className={styles.attachmentLink}
                            >
                              <span className={styles.attachmentName}>
                                {a.file_name}
                              </span>
                              <span className={styles.attachmentMeta}>
                                {a.file_size
                                  ? `Download · ${formatBytes(a.file_size)}`
                                  : "Download"}
                              </span>
                            </a>
                          </li>
                        ))}
                      </ul>
                    </div>
                  ) : null}
                </>
              ) : (
                <p className={styles.emptyLine}>Section not found.</p>
              )}
            </section>
          </div>
        )}
      </div>
    </div>
  );
}
