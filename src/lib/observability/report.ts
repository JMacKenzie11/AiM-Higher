// Server-side infrastructure failures (Supabase queries, external API
// calls, email dispatch), written to the server log, where Vercel's
// runtime logs keep them. Use it in the "!ok" branch of a server action
// only when the failure is caused by a downstream system, not for
// user-input validation errors (those are expected).
//
//   const { error } = await admin.from("...").insert(...);
//   if (error) {
//     reportError("guides.assign.upsert", error, { guideId, companyId });
//     return { ok: false, message: error.message };
//   }
//
// The `scope` string leads the line, so the logs can be searched by
// action and failure point.

export function reportError(
  scope: string,
  error: unknown,
  context?: Record<string, unknown>
): void {
  const err =
    error instanceof Error
      ? error
      : new Error(
          typeof error === "object" && error !== null
            ? JSON.stringify(error)
            : String(error)
        );
  if (context) console.error(`[${scope}]`, err, context);
  else console.error(`[${scope}]`, err);
}
