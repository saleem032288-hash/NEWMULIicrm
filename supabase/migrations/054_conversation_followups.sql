-- 054_conversation_followups.sql
-- Per-conversation smart follow-up (Inbox header button).
-- Additive only; no existing structures changed.

CREATE TABLE IF NOT EXISTS public.conversation_followups (
  id uuid PRIMARY KEY DEFAULT gen_random_uuid(),
  account_id uuid NOT NULL REFERENCES public.accounts(id) ON DELETE CASCADE,
  conversation_id uuid NOT NULL REFERENCES public.conversations(id) ON DELETE CASCADE,
  contact_id uuid NOT NULL REFERENCES public.contacts(id) ON DELETE CASCADE,
  whatsapp_connection_id uuid REFERENCES public.whatsapp_config(id) ON DELETE SET NULL,
  created_by uuid REFERENCES public.profiles(user_id) ON DELETE SET NULL,
  is_active boolean NOT NULL DEFAULT false,
  delay_hours integer NOT NULL DEFAULT 1 CHECK (delay_hours >= 1 AND delay_hours <= 168),
  message_text text NOT NULL DEFAULT '',
  template_name text,
  template_language text,
  -- When active, the inbound message timestamp the timer is based on.
  last_inbound_at timestamptz,
  -- Scheduled send time (last_inbound_at + delay). Null when inactive/not scheduled.
  scheduled_for timestamptz,
  -- Prevent duplicate sends for the same scheduled slot.
  last_sent_at timestamptz,
  last_sent_for_inbound_at timestamptz,
  last_error text,
  created_at timestamptz NOT NULL DEFAULT now(),
  updated_at timestamptz NOT NULL DEFAULT now(),
  CONSTRAINT conversation_followups_conversation_unique UNIQUE (conversation_id)
);

CREATE INDEX IF NOT EXISTS conversation_followups_due_idx
  ON public.conversation_followups (is_active, scheduled_for)
  WHERE is_active = true AND scheduled_for IS NOT NULL;

ALTER TABLE public.conversation_followups ENABLE ROW LEVEL SECURITY;

DROP POLICY IF EXISTS conversation_followups_select ON public.conversation_followups;
CREATE POLICY conversation_followups_select ON public.conversation_followups
  FOR SELECT USING (public.is_account_member(account_id));

DROP POLICY IF EXISTS conversation_followups_insert ON public.conversation_followups;
CREATE POLICY conversation_followups_insert ON public.conversation_followups
  FOR INSERT WITH CHECK (public.is_account_member(account_id, 'agent'));

DROP POLICY IF EXISTS conversation_followups_update ON public.conversation_followups;
CREATE POLICY conversation_followups_update ON public.conversation_followups
  FOR UPDATE USING (public.is_account_member(account_id, 'agent'))
  WITH CHECK (public.is_account_member(account_id, 'agent'));

DROP POLICY IF EXISTS conversation_followups_delete ON public.conversation_followups;
CREATE POLICY conversation_followups_delete ON public.conversation_followups
  FOR DELETE USING (public.is_account_member(account_id, 'agent'));

-- Keep updated_at fresh.
CREATE OR REPLACE FUNCTION public.set_conversation_followups_updated_at()
RETURNS trigger AS $$
BEGIN
  NEW.updated_at = now();
  RETURN NEW;
END;
$$ LANGUAGE plpgsql;

DROP TRIGGER IF EXISTS conversation_followups_set_updated_at ON public.conversation_followups;
CREATE TRIGGER conversation_followups_set_updated_at
  BEFORE UPDATE ON public.conversation_followups
  FOR EACH ROW EXECUTE FUNCTION public.set_conversation_followups_updated_at();
