import "server-only";

import type { createSupabaseServerClient } from "@/lib/supabase/server";
import type { CoachingMessage } from "@/lib/coach/service";

// The conversation's first assistant message: its opener, when there
// is one.
// The reply saved after a given user message, if there is one. A retry
// asks for this first: when the connection dropped but the server
// finished, the reply is already saved, and asking the model again
// would send a conversation ending on Aimee's own reply (2026-12-07).
export async function replyAfter(
  supabase: Awaited<ReturnType<typeof createSupabaseServerClient>>,
  conversationId: string,
  userRow: Pick<CoachingMessage, "created_at">
): Promise<CoachingMessage | null> {
  const { data } = await supabase
    .from("coaching_messages")
    .select("*")
    .eq("conversation_id", conversationId)
    .eq("role", "assistant")
    .gt("created_at", userRow.created_at)
    .order("created_at", { ascending: true })
    .limit(1)
    .maybeSingle<CoachingMessage>();
  return data ?? null;
}

export async function firstAssistantMessage(
  supabase: Awaited<ReturnType<typeof createSupabaseServerClient>>,
  conversationId: string
): Promise<CoachingMessage | null> {
  const { data } = await supabase
    .from("coaching_messages")
    .select("*")
    .eq("conversation_id", conversationId)
    .eq("role", "assistant")
    .order("created_at", { ascending: true })
    .limit(1)
    .maybeSingle<CoachingMessage>();
  return data ?? null;
}
