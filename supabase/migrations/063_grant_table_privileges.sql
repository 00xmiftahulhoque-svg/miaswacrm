-- ============================================================
-- 063_grant_table_privileges.sql
--
-- Ensures Data API table and sequence privileges match WACRM's
-- RLS and security model when migrations are applied via roles
-- without Supabase CLI default table ACLs:
--   - service_role gets full access to all public tables/sequences
--   - authenticated gets DML on user-facing RLS-protected tables
--   - notifications retains column-level UPDATE(read_at) only
--   - automation_pending_executions and pending_message_statuses
--     remain server-only (no anon/authenticated grants)
-- ============================================================

GRANT USAGE ON SCHEMA public TO anon, authenticated, service_role;

GRANT ALL ON ALL TABLES IN SCHEMA public TO service_role;
GRANT ALL ON ALL SEQUENCES IN SCHEMA public TO service_role;

GRANT SELECT, INSERT, UPDATE, DELETE ON TABLE
  public.accounts,
  public.account_invitations,
  public.ai_configs,
  public.ai_knowledge_chunks,
  public.ai_knowledge_documents,
  public.ai_usage_log,
  public.api_keys,
  public.automation_logs,
  public.automation_steps,
  public.automations,
  public.broadcast_recipients,
  public.broadcasts,
  public.contact_custom_values,
  public.contact_notes,
  public.contact_tags,
  public.contacts,
  public.conversations,
  public.custom_fields,
  public.deals,
  public.flow_nodes,
  public.flow_run_events,
  public.flow_runs,
  public.flows,
  public.member_presence,
  public.message_reactions,
  public.message_templates,
  public.messages,
  public.pipeline_stages,
  public.pipelines,
  public.profiles,
  public.quick_replies,
  public.tags,
  public.webhook_endpoints,
  public.whatsapp_config
TO authenticated;

GRANT USAGE, SELECT ON ALL SEQUENCES IN SCHEMA public TO authenticated;

REVOKE ALL ON TABLE public.notifications FROM anon, authenticated;
GRANT SELECT ON TABLE public.notifications TO authenticated;
GRANT UPDATE (read_at) ON TABLE public.notifications TO authenticated;

REVOKE ALL ON TABLE public.pending_message_statuses FROM anon, authenticated;
REVOKE ALL ON TABLE public.automation_pending_executions FROM anon, authenticated;

