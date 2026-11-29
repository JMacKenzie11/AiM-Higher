// Transcript limits for a workshop design (0332). Its own file because a
// "use server" module may export only async functions.
export const MAX_TRANSCRIPTS = 5;
export const MAX_TRANSCRIPT_BYTES = 4 * 1024 * 1024;
export const MAX_TRANSCRIPT_CHARS = 120_000;
