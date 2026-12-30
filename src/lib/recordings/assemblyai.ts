import "server-only";

// ASSEMBLYAI, the transcription service behind meeting recording
// (Jason, 2026-12-21). Claude reads text, not audio, so the audio goes
// here and the transcript comes back with each speaker marked.
//
// Four calls, all against https://api.assemblyai.com with the key in
// the Authorization header (no "Bearer"): upload the audio, ask for a
// transcript, read it, delete it. DELETE removes the transcript and the
// uploaded audio at AssemblyAI too, so once the transcript is saved
// here nothing of the meeting is left there.
//
// ASSEMBLYAI_API_KEY unset means recording is off: the Record switch
// is not shown and nothing here is called.

const BASE = "https://api.assemblyai.com";

export function assemblyAiConfigured(): boolean {
  return Boolean(process.env.ASSEMBLYAI_API_KEY);
}

function key(): string {
  const k = process.env.ASSEMBLYAI_API_KEY;
  if (!k) throw new Error("ASSEMBLYAI_API_KEY is not set");
  return k;
}

async function call<T>(path: string, init: RequestInit & { json?: unknown } = {}): Promise<T> {
  const headers: Record<string, string> = { authorization: key() };
  let body = init.body;
  if (init.json !== undefined) {
    headers["content-type"] = "application/json";
    body = JSON.stringify(init.json);
  }
  const res = await fetch(`${BASE}${path}`, {
    ...init,
    headers: { ...headers, ...(init.headers as Record<string, string> | undefined) },
    body,
    cache: "no-store",
  });
  if (!res.ok) {
    const text = (await res.text().catch(() => "")).slice(0, 300);
    throw new Error(`AssemblyAI ${init.method ?? "GET"} ${path.split("?")[0]}: ${res.status} ${text}`);
  }
  return (await res.json()) as T;
}

// The audio, as one file. Returns a URL only AssemblyAI can read.
export async function uploadAudio(audio: Uint8Array): Promise<string> {
  const out = await call<{ upload_url: string }>("/v2/upload", {
    method: "POST",
    headers: { "content-type": "application/octet-stream" },
    body: audio as unknown as BodyInit,
  });
  return out.upload_url;
}

export type SubmitOptions = {
  audioUrl: string;
  // Names and words the company uses, so they are heard right.
  keyterms: string[];
  // How many voices to expect, from Check-in's attendance. Absent:
  // AssemblyAI decides.
  speakers?: { min: number; max: number } | null;
  webhook?: { url: string; headerName: string; headerValue: string };
};

export async function submitTranscript(opts: SubmitOptions): Promise<string> {
  const out = await call<{ id: string }>("/v2/transcript", {
    method: "POST",
    json: {
      audio_url: opts.audioUrl,
      // The newest model, falling back to the one before it.
      speech_models: ["assemblyai-stt-3-7", "universal-2"],
      language_code: "en",
      punctuate: true,
      format_text: true,
      speaker_labels: true,
      ...(opts.speakers
        ? { speaker_options: { min_speakers_expected: opts.speakers.min, max_speakers_expected: opts.speakers.max } }
        : {}),
      ...(opts.keyterms.length ? { keyterms_prompt: opts.keyterms } : {}),
      ...(opts.webhook
        ? {
            webhook_url: opts.webhook.url,
            webhook_auth_header_name: opts.webhook.headerName,
            webhook_auth_header_value: opts.webhook.headerValue,
          }
        : {}),
    },
  });
  return out.id;
}

export type Utterance = { speaker: string; text: string; start: number; end: number };

export type TranscriptResult =
  | { status: "queued" | "processing" }
  | { status: "completed"; utterances: Utterance[]; text: string; audioMs: number | null }
  | { status: "error"; error: string };

export async function getTranscript(id: string): Promise<TranscriptResult> {
  const t = await call<{
    status: string;
    error?: string | null;
    text?: string | null;
    utterances?: Utterance[] | null;
    // Seconds of audio it heard.
    audio_duration?: number | null;
  }>(`/v2/transcript/${encodeURIComponent(id)}`);
  if (t.status === "completed") {
    const audioMs = typeof t.audio_duration === "number" && t.audio_duration >= 0 ? Math.round(t.audio_duration * 1000) : null;
    return { status: "completed", utterances: t.utterances ?? [], text: t.text ?? "", audioMs };
  }
  if (t.status === "error") return { status: "error", error: t.error || "Transcription failed" };
  return { status: t.status === "queued" ? "queued" : "processing" };
}

// The transcript and its audio, gone from AssemblyAI.
export async function deleteTranscript(id: string): Promise<void> {
  await call(`/v2/transcript/${encodeURIComponent(id)}`, { method: "DELETE" });
}
