import { describe, expect, it, vi } from "vitest";
import { renderToStaticMarkup } from "react-dom/server";

// Admins could attach files to a section for months while no reader
// page showed them. This renders the reader's page.

vi.mock("@/lib/instances/current", () => ({
  getCurrentInstanceConfig: async () => ({}),
}));
vi.mock("@/components/tiptap/Renderer", () => ({
  TipTapRenderer: () => <p>BODY</p>,
}));

import { LessonView } from "@/app/(app)/classroom/lessons/[slug]/LessonView";
import type { ClassroomAttachment, LessonWithTrainings } from "./types";

const section = { id: "s1", slug: "intro", title: "Intro", body_json: null };
const lesson = {
  slug: "plan",
  title: "Plan",
  description: null,
  trainings: [section],
} as unknown as LessonWithTrainings;
const file = {
  id: "a1",
  file_name: "Worksheet.pdf",
  file_size: 2048,
} as ClassroomAttachment;

const render = (attachments: ClassroomAttachment[]) =>
  renderToStaticMarkup(
    <LessonView
      lesson={lesson}
      activeSection={lesson.trainings[0]}
      attachments={attachments}
    />
  );

describe("a section's files on the reader's page", () => {
  it("lists each file after the text, linked to its download", () => {
    const html = render([file]);
    expect(html).toContain('href="/api/classroom/attachments/a1"');
    expect(html).toContain("Worksheet.pdf");
    expect(html).toContain("2.0 KB");
    expect(html.indexOf("BODY")).toBeLessThan(html.indexOf("Worksheet.pdf"));
  });

  it("shows no Files heading when there are none", () => {
    expect(render([])).not.toContain("Files");
  });
});
