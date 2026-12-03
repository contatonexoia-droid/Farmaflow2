-- ============================================================================
-- ATUALIZAÇÃO IDEMPOTENTE: WEB PUSH INVITE VIA CENTRAL DE CHAT
-- Adiciona colunas opcionais de identificação e origem na public.push_subscriptions
-- sem quebrar inserções anônimas ou políticas RLS existentes.
-- ============================================================================

ALTER TABLE public.push_subscriptions
  ADD COLUMN IF NOT EXISTS customer_phone TEXT,
  ADD COLUMN IF NOT EXISTS customer_name TEXT,
  ADD COLUMN IF NOT EXISTS source TEXT DEFAULT 'storefront',
  ADD COLUMN IF NOT EXISTS updated_at TIMESTAMP WITH TIME ZONE DEFAULT timezone('utc'::text, now());

CREATE INDEX IF NOT EXISTS idx_push_subscriptions_tenant_phone
  ON public.push_subscriptions (tenant_id, customer_phone)
  WHERE customer_phone IS NOT NULL;

CREATE INDEX IF NOT EXISTS idx_push_subscriptions_tenant_source
  ON public.push_subscriptions (tenant_id, source)
  WHERE source IS NOT NULL;
