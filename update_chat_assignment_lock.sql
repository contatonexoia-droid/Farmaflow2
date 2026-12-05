-- ============================================================================
-- FarmaFlow - Trava Visual de Atendimento por Colaborador na Central de Chat
-- Script 100% aditivo e idempotente (seguro para executar em produção no Supabase)
-- Não remove nem altera o tipo de nenhuma coluna existente.
-- ============================================================================

-- 1. Colunas de atribuição ativa e histórico do último atendente (CSAT/métricas) em chat_conversations
ALTER TABLE public.chat_conversations
  ADD COLUMN IF NOT EXISTS assigned_user_id TEXT;

ALTER TABLE public.chat_conversations
  ADD COLUMN IF NOT EXISTS assigned_user_name TEXT;

ALTER TABLE public.chat_conversations
  ADD COLUMN IF NOT EXISTS assigned_at TIMESTAMPTZ;

ALTER TABLE public.chat_conversations
  ADD COLUMN IF NOT EXISTS last_assigned_user_id TEXT;

ALTER TABLE public.chat_conversations
  ADD COLUMN IF NOT EXISTS last_assigned_user_name TEXT;

-- 2. Índice composto para filtros instantâneos por loja + atendente (Aguardando / Meus / Equipe)
CREATE INDEX IF NOT EXISTS idx_chat_conversations_store_assigned
  ON public.chat_conversations (store_id, assigned_user_id);

-- Índice condicional caso exista coluna tenant_id em alguma instância legada
DO $$
BEGIN
  IF EXISTS (
    SELECT 1
    FROM information_schema.columns
    WHERE table_schema = 'public'
      AND table_name = 'chat_conversations'
      AND column_name = 'tenant_id'
  ) THEN
    EXECUTE 'CREATE INDEX IF NOT EXISTS idx_chat_conversations_tenant_assigned ON public.chat_conversations (tenant_id, assigned_user_id)';
  END IF;
END $$;

-- 3. Marcação explícita de eventos internos de timeline em chat_messages
--    (nunca enviados ao WhatsApp/Evolution API e nunca acionam IA)
ALTER TABLE public.chat_messages
  ADD COLUMN IF NOT EXISTS is_internal BOOLEAN NOT NULL DEFAULT false;

CREATE INDEX IF NOT EXISTS idx_chat_messages_conv_internal
  ON public.chat_messages (conversation_id, is_internal);

-- 4. Metadados opcionais do atendente em avaliações CSAT (se a tabela csat_ratings existir)
DO $$
BEGIN
  IF EXISTS (
    SELECT 1
    FROM information_schema.tables
    WHERE table_schema = 'public'
      AND table_name = 'csat_ratings'
  ) THEN
    EXECUTE 'ALTER TABLE public.csat_ratings ADD COLUMN IF NOT EXISTS assigned_user_id TEXT';
    EXECUTE 'ALTER TABLE public.csat_ratings ADD COLUMN IF NOT EXISTS assigned_user_name TEXT';
  END IF;
END $$;
