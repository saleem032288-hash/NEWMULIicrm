import { supabaseAdmin } from "@/lib/automations/admin-client";
import { sendMessageToConversation } from "@/lib/whatsapp/send-message";
import { computeScheduledFor, normalizeDelayHours, pickFollowupDefaults } from "./shared";

type Db = ReturnType<typeof supabaseAdmin>;

export interface FollowupRow {
  id: string;
  account_id: string;
  conversation_id: string;
  contact_id: string;
  whatsapp_connection_id: string | null;
  is_active: boolean;
  delay_hours: number;
  message_text: string;
  template_name: string | null;
  template_language: string | null;
  last_inbound_at: string | null;
  scheduled_for: string | null;
  last_sent_at: string | null;
  last_sent_for_inbound_at: string | null;
  last_error: string | null;
}

const DEFAULT_TEMPLATE_LANGUAGE = "en";

async function getLatestInboundAt(db: Db, conversationId: string): Promise<string | null> {
  const { data } = await db
    .from("messages")
    .select("created_at")
    .eq("conversation_id", conversationId)
    .eq("sender_type", "customer")
    .order("created_at", { ascending: false })
    .limit(1)
    .maybeSingle();
  return (data?.created_at as string | undefined) ?? null;
}

export async function getFollowupByConversation(db: Db, accountId: string, conversationId: string) {
  const { data, error } = await db
    .from("conversation_followups")
    .select("*")
    .eq("account_id", accountId)
    .eq("conversation_id", conversationId)
    .maybeSingle();
  if (error) throw error;
  return (data as FollowupRow | null) ?? null;
}

/**
 * The account's most recently saved follow-up settings. Used as the seed
 * for conversations that don't have their own settings yet, so users set
 * the delay/message once and every new follow-up inherits it.
 */
export async function getAccountFollowupDefaults(db: Db, accountId: string) {
  const { data, error } = await db
    .from("conversation_followups")
    .select("delay_hours, message_text, template_name, template_language")
    .eq("account_id", accountId)
    .order("updated_at", { ascending: false })
    .limit(20);
  // Migration not applied or query failed: follow-up simply starts unseeded.
  if (error) return null;
  return pickFollowupDefaults(
    (data ?? []) as Array<{
      delay_hours: number;
      message_text: string;
      template_name: string | null;
      template_language: string | null;
    }>,
  );
}

export async function upsertFollowupSettings(input: {
  accountId: string;
  userId: string;
  conversationId: string;
  contactId: string;
  whatsappConnectionId?: string | null;
  isActive: boolean;
  delayHours: unknown;
  messageText: unknown;
  templateName?: unknown;
  templateLanguage?: unknown;
}) {
  const db = supabaseAdmin();
  const delayHours = normalizeDelayHours(input.delayHours);
  const messageText = typeof input.messageText === "string" ? input.messageText.trim() : "";
  const templateName = typeof input.templateName === "string" && input.templateName.trim() ? input.templateName.trim() : null;
  const templateLanguage =
    typeof input.templateLanguage === "string" && input.templateLanguage.trim()
      ? input.templateLanguage.trim()
      : templateName
        ? DEFAULT_TEMPLATE_LANGUAGE
        : null;

  const existing = await getFollowupByConversation(db, input.accountId, input.conversationId);
  const latestInboundAt = input.isActive
    ? (existing?.last_inbound_at ?? (await getLatestInboundAt(db, input.conversationId)))
    : null;

  // Prevent duplicate for same inbound slot: if already sent for this inbound timestamp, keep it unscheduled.
  const alreadySentForInbound =
    !!latestInboundAt && !!existing?.last_sent_for_inbound_at && existing.last_sent_for_inbound_at === latestInboundAt;

  const patch = {
    account_id: input.accountId,
    conversation_id: input.conversationId,
    contact_id: input.contactId,
    whatsapp_connection_id: input.whatsappConnectionId ?? existing?.whatsapp_connection_id ?? null,
    created_by: input.userId,
    is_active: input.isActive,
    delay_hours: delayHours,
    message_text: messageText,
    template_name: templateName,
    template_language: templateLanguage,
    last_inbound_at: latestInboundAt,
    scheduled_for: input.isActive && latestInboundAt && !alreadySentForInbound ? computeScheduledFor(latestInboundAt, delayHours) : null,
    last_error: null,
  };

  const { data, error } = await db
    .from("conversation_followups")
    .upsert(patch, { onConflict: "conversation_id" })
    .select("*")
    .single();
  if (error) throw error;
  return data as FollowupRow;
}

export async function setFollowupActive(input: {
  accountId: string;
  userId: string;
  conversationId: string;
  contactId: string;
  whatsappConnectionId?: string | null;
  isActive: boolean;
}) {
  const db = supabaseAdmin();
  const existing = await getFollowupByConversation(db, input.accountId, input.conversationId);
  // A row created by an earlier bare toggle may have no message/template.
  // In that case treat the account's last saved settings as the source so
  // enabling follow-up doesn't require re-entering them.
  const existingHasContent =
    !!existing &&
    ((existing.message_text ?? "").trim().length > 0 || !!existing.template_name);
  const defaults = existingHasContent
    ? null
    : await getAccountFollowupDefaults(db, input.accountId);
  const seed = existingHasContent ? existing : defaults;
  const delayHours = normalizeDelayHours(seed?.delay_hours ?? 1);
  const latestInboundAt = input.isActive
    ? (existing?.last_inbound_at ?? (await getLatestInboundAt(db, input.conversationId)))
    : null;
  const alreadySentForInbound =
    !!latestInboundAt && !!existing?.last_sent_for_inbound_at && existing.last_sent_for_inbound_at === latestInboundAt;

  const patch = {
    account_id: input.accountId,
    conversation_id: input.conversationId,
    contact_id: input.contactId,
    whatsapp_connection_id: input.whatsappConnectionId ?? existing?.whatsapp_connection_id ?? null,
    created_by: input.userId,
    is_active: input.isActive,
    delay_hours: delayHours,
    message_text: seed?.message_text ?? "",
    template_name: seed?.template_name ?? null,
    template_language: seed?.template_language ?? null,
    last_inbound_at: latestInboundAt,
    scheduled_for: input.isActive && latestInboundAt && !alreadySentForInbound ? computeScheduledFor(latestInboundAt, delayHours) : null,
    last_error: input.isActive ? null : (existing?.last_error ?? null),
  };

  const { data, error } = await db
    .from("conversation_followups")
    .upsert(patch, { onConflict: "conversation_id" })
    .select("*")
    .single();
  if (error) throw error;
  return data as FollowupRow;
}

/**
 * Called from webhook when a customer inbound message is stored.
 * Resets the timer to the latest inbound message and cancels any previous pending trigger.
 */
export async function resetFollowupOnInbound(input: {
  accountId: string;
  conversationId: string;
  contactId: string;
  inboundAtIso: string;
  whatsappConnectionId?: string | null;
}) {
  const db = supabaseAdmin();
  const { data: existing, error } = await db
    .from("conversation_followups")
    .select("*")
    .eq("account_id", input.accountId)
    .eq("conversation_id", input.conversationId)
    .maybeSingle();
  if (error || !existing || !existing.is_active) return;

  const delayHours = normalizeDelayHours(existing.delay_hours);
  // If this inbound is the same timestamp we already sent for, do not reschedule (duplicate guard).
  const sameAsSent = existing.last_sent_for_inbound_at && existing.last_sent_for_inbound_at === input.inboundAtIso;
  const scheduledFor = sameAsSent ? null : computeScheduledFor(input.inboundAtIso, delayHours);

  await db
    .from("conversation_followups")
    .update({
      contact_id: input.contactId,
      whatsapp_connection_id: input.whatsappConnectionId ?? existing.whatsapp_connection_id ?? null,
      last_inbound_at: input.inboundAtIso,
      scheduled_for: scheduledFor,
      last_error: null,
    })
    .eq("id", existing.id)
    .eq("account_id", input.accountId);
}

function isWithin24hWindow(lastInboundAtIso: string | null): boolean {
  if (!lastInboundAtIso) return false;
  const t = new Date(lastInboundAtIso).getTime();
  if (!Number.isFinite(t)) return false;
  return Date.now() - t < 24 * 60 * 60 * 1000;
}

async function claimDueFollowup(db: Db, row: FollowupRow): Promise<FollowupRow | null> {
  // Claim by clearing scheduled_for only when it still matches (prevents double-send across concurrent cron calls).
  const { data, error } = await db
    .from("conversation_followups")
    .update({ scheduled_for: null })
    .eq("id", row.id)
    .eq("is_active", true)
    .eq("scheduled_for", row.scheduled_for)
    .select("*")
    .maybeSingle();
  if (error || !data) return null;
  return data as FollowupRow;
}

export async function processDueFollowups(limit = 50): Promise<{ processed: number; sent: number; failed: number; skipped: number }> {
  const db = supabaseAdmin();
  const nowIso = new Date().toISOString();
  const { data: dueRows, error } = await db
    .from("conversation_followups")
    .select("*")
    .eq("is_active", true)
    .not("scheduled_for", "is", null)
    .lte("scheduled_for", nowIso)
    .order("scheduled_for", { ascending: true })
    .limit(limit);

  if (error || !dueRows?.length) return { processed: 0, sent: 0, failed: 0, skipped: 0 };

  let sent = 0;
  let failed = 0;
  let skipped = 0;

  for (const raw of dueRows as FollowupRow[]) {
    const row = await claimDueFollowup(db, raw);
    if (!row) {
      skipped++;
      continue;
    }

    try {
      // Re-check latest inbound; if a newer inbound arrived, this scheduled slot is stale.
      const latestInboundAt = await getLatestInboundAt(db, row.conversation_id);
      if (!latestInboundAt) {
        await db.from("conversation_followups").update({ last_error: "No inbound message found to base follow-up on.", last_inbound_at: null }).eq("id", row.id);
        skipped++;
        continue;
      }
      if (row.last_inbound_at && latestInboundAt !== row.last_inbound_at) {
        // Newer inbound exists; reschedule from latest inbound.
        await db
          .from("conversation_followups")
          .update({
            last_inbound_at: latestInboundAt,
            scheduled_for: computeScheduledFor(latestInboundAt, normalizeDelayHours(row.delay_hours)),
            last_error: null,
          })
          .eq("id", row.id);
        skipped++;
        continue;
      }
      // Duplicate guard: already sent for this inbound.
      if (row.last_sent_for_inbound_at && row.last_sent_for_inbound_at === latestInboundAt) {
        skipped++;
        continue;
      }

      const within24h = isWithin24hWindow(latestInboundAt);
      const messageText = (row.message_text || "").trim();
      const hasTemplate = !!row.template_name;

      if (within24h) {
        if (messageText) {
          await sendMessageToConversation(db, row.account_id, {
            conversationId: row.conversation_id,
            messageType: "text",
            contentText: messageText,
            connectionId: row.whatsapp_connection_id,
          });
        } else if (hasTemplate) {
          await sendMessageToConversation(db, row.account_id, {
            conversationId: row.conversation_id,
            messageType: "template",
            templateName: row.template_name!,
            templateLanguage: row.template_language || DEFAULT_TEMPLATE_LANGUAGE,
            templateParams: [],
            templateMessageParams: { body: [] },
            connectionId: row.whatsapp_connection_id,
          });
        } else {
          throw new Error("No follow-up message or template configured.");
        }
      } else {
        // Outside 24h window: must use approved template.
        if (!hasTemplate) {
          throw new Error("Outside 24-hour window: configure an approved WhatsApp template.");
        }
        await sendMessageToConversation(db, row.account_id, {
          conversationId: row.conversation_id,
          messageType: "template",
          templateName: row.template_name!,
          templateLanguage: row.template_language || DEFAULT_TEMPLATE_LANGUAGE,
          templateParams: [],
          templateMessageParams: { body: [] },
          connectionId: row.whatsapp_connection_id,
        });
      }

      await db
        .from("conversation_followups")
        .update({
          last_sent_at: new Date().toISOString(),
          last_sent_for_inbound_at: latestInboundAt,
          last_inbound_at: latestInboundAt,
          last_error: null,
          // Keep active but unscheduled until next inbound resets it.
          scheduled_for: null,
        })
        .eq("id", row.id);
      sent++;
    } catch (err) {
      failed++;
      const message = err instanceof Error ? err.message : String(err);
      console.error("[followups] send failed", { followupId: row.id, conversationId: row.conversation_id, message });
      await db
        .from("conversation_followups")
        .update({ last_error: message.slice(0, 500) })
        .eq("id", row.id);
    }
  }

  return { processed: dueRows.length, sent, failed, skipped };
}
