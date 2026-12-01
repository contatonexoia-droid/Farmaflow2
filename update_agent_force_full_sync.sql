-- Migração idempotente: Controle remoto de Carga Completa (Force Full Sync) do Agente Desktop
-- Pode ser executada com segurança antes ou depois do deploy sem afetar agentes antigos em produção.

ALTER TABLE public.agent_integrations
  ADD COLUMN IF NOT EXISTS force_full_sync boolean NOT NULL DEFAULT false,
  ADD COLUMN IF NOT EXISTS force_full_sync_requested_at timestamptz,
  ADD COLUMN IF NOT EXISTS force_full_sync_requested_by text,
  ADD COLUMN IF NOT EXISTS force_full_sync_completed_at timestamptz;
