export const FOLLOWUP_DELAY_OPTIONS = [1, 2, 3, 6, 12, 18, 20, 21, 22, 23] as const;

export type FollowupDelayHours = (typeof FOLLOWUP_DELAY_OPTIONS)[number];

export interface ConversationFollowup {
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
  created_at: string;
  updated_at: string;
}

export function normalizeDelayHours(value: unknown): number {
  const n = typeof value === "number" ? value : Number(value);
  return (FOLLOWUP_DELAY_OPTIONS as readonly number[]).includes(n) ? n : 1;
}

export function computeScheduledFor(lastInboundAtIso: string, delayHours: number): string {
  const base = new Date(lastInboundAtIso).getTime();
  const ms = Math.max(1, delayHours) * 60 * 60 * 1000;
  return new Date(base + ms).toISOString();
}

export function isDue(scheduledForIso: string | null, now = Date.now()): boolean {
  if (!scheduledForIso) return false;
  const t = new Date(scheduledForIso).getTime();
  return Number.isFinite(t) && t <= now;
}

/**
 * Account-wide follow-up defaults (the settings the user saved last).
 * They are reused when follow-up is switched on for a conversation that
 * has no settings of its own yet, so the user only configures once.
 */
export interface FollowupDefaults {
  delay_hours: number;
  message_text: string;
  template_name: string | null;
  template_language: string | null;
}

/**
 * Picks the newest row that actually carries a message or a template.
 * Rows created by a bare toggle have empty text, so skipping them keeps
 * the "last saved settings" meaningful.
 */
export function pickFollowupDefaults(
  rows:
    | ReadonlyArray<{
        delay_hours: number;
        message_text: string;
        template_name: string | null;
        template_language: string | null;
      }>
    | null
    | undefined,
): FollowupDefaults | null {
  if (!rows?.length) return null;
  for (const row of rows) {
    const hasMessage = (row.message_text ?? "").trim().length > 0;
    if (hasMessage || row.template_name) {
      return {
        delay_hours: normalizeDelayHours(row.delay_hours),
        message_text: row.message_text ?? "",
        template_name: row.template_name ?? null,
        template_language: row.template_language ?? null,
      };
    }
  }
  return null;
}
