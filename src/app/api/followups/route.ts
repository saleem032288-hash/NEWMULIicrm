import { NextResponse } from "next/server";
import { requireRole, toErrorResponse } from "@/lib/auth/account";
import { setFollowupActive, upsertFollowupSettings } from "@/lib/followups/server";
import { pickFollowupDefaults } from "@/lib/followups/shared";

export const dynamic = "force-dynamic";

export async function GET(request: Request) {
  try {
    const { supabase, accountId } = await requireRole("agent");
    const { searchParams } = new URL(request.url);
    const conversationId = searchParams.get("conversationId");
    if (!conversationId) {
      return NextResponse.json({ error: "conversationId is required" }, { status: 400 });
    }

    const { data: conv, error: convErr } = await supabase
      .from("conversations")
      .select("id, contact_id, whatsapp_connection_id")
      .eq("id", conversationId)
      .eq("account_id", accountId)
      .single();
    if (convErr || !conv) {
      return NextResponse.json({ error: "Conversation not found" }, { status: 404 });
    }

    const { data, error } = await supabase
      .from("conversation_followups")
      .select("*")
      .eq("account_id", accountId)
      .eq("conversation_id", conversationId)
      .maybeSingle();
    if (error) {
      const msg = error.message || "";
      // Migration 054 not applied yet: keep inbox working and report clearly.
      if (msg.includes("conversation_followups") || msg.includes("schema cache") || msg.includes("does not exist")) {
        return NextResponse.json({ followup: null, conversation: conv, migrationRequired: true, warning: msg });
      }
      return NextResponse.json({ error: error.message }, { status: 500 });
    }

    // Account-wide defaults (last saved settings) so the dialog can
    // pre-fill for a conversation that has no follow-up configured yet.
    const { data: recentRows } = await supabase
      .from("conversation_followups")
      .select("delay_hours, message_text, template_name, template_language")
      .eq("account_id", accountId)
      .order("updated_at", { ascending: false })
      .limit(20);
    const defaults = pickFollowupDefaults(
      (recentRows ?? []) as Array<{
        delay_hours: number;
        message_text: string;
        template_name: string | null;
        template_language: string | null;
      }>,
    );

    return NextResponse.json({ followup: data ?? null, conversation: conv, defaults });
  } catch (err) {
    return toErrorResponse(err);
  }
}

export async function POST(request: Request) {
  try {
    const { supabase, accountId, userId } = await requireRole("agent");
    const body = await request.json().catch(() => ({}));
    const conversationId = typeof body.conversationId === "string" ? body.conversationId : null;
    if (!conversationId) {
      return NextResponse.json({ error: "conversationId is required" }, { status: 400 });
    }

    const { data: conv, error: convErr } = await supabase
      .from("conversations")
      .select("id, contact_id, whatsapp_connection_id")
      .eq("id", conversationId)
      .eq("account_id", accountId)
      .single();
    if (convErr || !conv) {
      return NextResponse.json({ error: "Conversation not found" }, { status: 404 });
    }

    // Toggle-only request.
    if (typeof body.isActive === "boolean" && body.settingsOnly !== true && body.delayHours === undefined && body.messageText === undefined && body.templateName === undefined) {
      const followup = await setFollowupActive({
        accountId,
        userId,
        conversationId,
        contactId: conv.contact_id,
        whatsappConnectionId: conv.whatsapp_connection_id,
        isActive: body.isActive,
      });
      return NextResponse.json({ followup });
    }

    const followup = await upsertFollowupSettings({
      accountId,
      userId,
      conversationId,
      contactId: conv.contact_id,
      whatsappConnectionId: conv.whatsapp_connection_id,
      isActive: typeof body.isActive === "boolean" ? body.isActive : true,
      delayHours: body.delayHours ?? 1,
      messageText: body.messageText ?? "",
      templateName: body.templateName,
      templateLanguage: body.templateLanguage,
    });

    return NextResponse.json({ followup });
  } catch (err) {
    const message = err instanceof Error ? err.message : "Failed to save follow-up";
    const lower = message.toLowerCase();
    if (lower.includes("conversation_followups") || lower.includes("schema cache") || lower.includes("does not exist")) {
      return NextResponse.json({ error: "Follow-up database migration (054_conversation_followups.sql) is not applied yet.", migrationRequired: true }, { status: 503 });
    }
    return NextResponse.json({ error: message }, { status: 500 });
  }
}
