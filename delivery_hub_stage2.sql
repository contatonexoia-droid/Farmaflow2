-- ============================================================================
-- ETAPA 2: GPS EM TEMPO REAL + MAPA AO VIVO + PROXIMIDADE + ALERTAS DE SLA
-- Script 100% Idempotente e Retrocompatível (Feature Flag default = false)
-- ============================================================================

-- 1. Tabela de localização em tempo real do motoboy (1 linha por motoboy via UPSERT)
CREATE TABLE IF NOT EXISTS public.courier_locations (
  courier_user_id uuid PRIMARY KEY,
  tenant_id text NOT NULL REFERENCES public.tenants(id) ON DELETE CASCADE,
  network_key text NOT NULL,
  courier_name text,
  vehicle_info text,
  is_online boolean NOT NULL DEFAULT false,
  availability_status text NOT NULL DEFAULT 'OFFLINE'
    CHECK (availability_status IN ('OFFLINE', 'AVAILABLE', 'PLANNED_ROUTE', 'IN_ROUTE')),
  active_route_id uuid REFERENCES public.delivery_routes(id) ON DELETE SET NULL,
  lat double precision,
  lng double precision,
  accuracy_meters double precision,
  speed_kmh double precision,
  heading double precision,
  battery_level integer,
  last_ping_at timestamptz NOT NULL DEFAULT now(),
  updated_at timestamptz NOT NULL DEFAULT now()
);

CREATE INDEX IF NOT EXISTS idx_courier_locations_network_online
  ON public.courier_locations (network_key, is_online, last_ping_at DESC);

CREATE INDEX IF NOT EXISTS idx_courier_locations_tenant_online
  ON public.courier_locations (tenant_id, is_online);

-- 2. Colunas opcionais de coordenadas no pedido (cache persistente para pinos no mapa)
ALTER TABLE public.orders
  ADD COLUMN IF NOT EXISTS delivery_lat double precision;

ALTER TABLE public.orders
  ADD COLUMN IF NOT EXISTS delivery_lng double precision;

-- 3. Garantia de RLS em public.courier_locations (leitura por membro/rede/motoboy; escrita via Service Role)
ALTER TABLE public.courier_locations ENABLE ROW LEVEL SECURITY;

DO $$
BEGIN
  IF NOT EXISTS (
    SELECT 1 FROM pg_policies
    WHERE schemaname = 'public'
      AND tablename = 'courier_locations'
      AND policyname = 'courier_locations_authenticated_read'
  ) THEN
    CREATE POLICY "courier_locations_authenticated_read"
      ON public.courier_locations FOR SELECT
      TO authenticated
      USING (
        courier_user_id = auth.uid()
        OR public.is_tenant_member(tenant_id)
        OR EXISTS (
          SELECT 1 FROM public.tenant_users tu
          WHERE tu.supabase_user_id = auth.uid()
            AND tu.id = courier_locations.courier_user_id
        )
        OR EXISTS (
          SELECT 1 FROM public.tenants t
          WHERE t.id = courier_locations.network_key
            AND public.is_tenant_member(t.id)
        )
      );
  END IF;
END $$;

-- 4. Habilitar Realtime (idempotente) para movimentação ao vivo dos motoboys no mapa
DO $$
BEGIN
  IF EXISTS (SELECT 1 FROM pg_publication WHERE pubname = 'supabase_realtime') THEN
    BEGIN
      ALTER PUBLICATION supabase_realtime ADD TABLE public.courier_locations;
    EXCEPTION WHEN duplicate_object THEN NULL;
    END;
  END IF;
END $$;

-- 5. Manter constraint tenant_users_role_check sincronizada aceitando delivery_manager e courier
ALTER TABLE public.tenant_users
  DROP CONSTRAINT IF EXISTS tenant_users_role_check;

ALTER TABLE public.tenant_users
  ADD CONSTRAINT tenant_users_role_check CHECK (
    LOWER(TRIM(role)) IN (
      'owner',
      'admin',
      'matriz',
      'admin_matriz',
      'network_admin',
      'super_admin',
      'pharmacy_admin',
      'gerente',
      'operador',
      'balconista',
      'chat_agent',
      'entregador',
      'farmaceutico',
      'caixa',
      'vendedor',
      'delivery_manager',
      'courier'
    )
  );
