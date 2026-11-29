-- Idempotent migration for Clube Fidelidade / PEC (Alpha7 / Febrafar)
-- Run in Supabase SQL Editor

ALTER TABLE public.tenants
  ADD COLUMN IF NOT EXISTS pec_loyalty_enabled boolean NOT NULL DEFAULT false,
  ADD COLUMN IF NOT EXISTS pec_loyalty_name text DEFAULT 'Clube Fidelidade / PEC',
  ADD COLUMN IF NOT EXISTS pec_loyalty_notice text DEFAULT 'Informe seu CPF para aplicarmos seu desconto Fidelidade / PEC no sistema da loja e confirmarmos o valor atualizado no WhatsApp antes da entrega.';

ALTER TABLE public.orders
  ADD COLUMN IF NOT EXISTS customer_cpf text,
  ADD COLUMN IF NOT EXISTS pec_loyalty_requested boolean NOT NULL DEFAULT false;

-- Garante que valores nulos existentes em pec_loyalty_enabled fiquem explicitamente false
UPDATE public.tenants
SET pec_loyalty_enabled = false
WHERE pec_loyalty_enabled IS NULL;

UPDATE public.orders
SET pec_loyalty_requested = false
WHERE pec_loyalty_requested IS NULL;
