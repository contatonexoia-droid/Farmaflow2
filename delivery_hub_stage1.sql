-- ============================================================================
-- ETAPA 1: GESTOR DE ENTREGAS MULTI-FILIAL + ROTEIRIZADOR INTELIGENTE
-- Script 100% Idempotente e Retrocompatível (Feature Flag default = false)
-- ============================================================================

-- 1. Colunas de Feature Flag, SLA e Geolocalização na tabela public.tenants
ALTER TABLE public.tenants
  ADD COLUMN IF NOT EXISTS delivery_hub_enabled boolean NOT NULL DEFAULT false;

ALTER TABLE public.tenants
  ADD COLUMN IF NOT EXISTS delivery_sla_minutes integer NOT NULL DEFAULT 45;

ALTER TABLE public.tenants
  ADD COLUMN IF NOT EXISTS latitude double precision;

ALTER TABLE public.tenants
  ADD COLUMN IF NOT EXISTS longitude double precision;

-- Índice para lookup rápido de lojas da mesma rede com o hub ativo
CREATE INDEX IF NOT EXISTS idx_tenants_delivery_hub_network
  ON public.tenants (network_id, delivery_hub_enabled)
  WHERE delivery_hub_enabled = true;

-- 2. Metadados operacionais opcionais na tabela public.tenant_users (perfis courier e delivery_manager)
ALTER TABLE public.tenant_users
  ADD COLUMN IF NOT EXISTS phone text;

ALTER TABLE public.tenant_users
  ADD COLUMN IF NOT EXISTS vehicle_info text;

ALTER TABLE public.tenant_users
  ADD COLUMN IF NOT EXISTS default_delivery_fee numeric(10,2) DEFAULT 0;

ALTER TABLE public.tenant_users
  ADD COLUMN IF NOT EXISTS allowed_branch_ids jsonb;

-- Caso public.tenant_users.role ainda utilize ENUM user_role legado, converte para text preservando todos os dados
DO $$
BEGIN
  IF EXISTS (
    SELECT 1
    FROM information_schema.columns
    WHERE table_schema = 'public'
      AND table_name = 'tenant_users'
      AND column_name = 'role'
      AND data_type = 'USER-DEFINED'
  ) THEN
    EXECUTE 'ALTER TABLE public.tenant_users ALTER COLUMN role DROP DEFAULT';
    EXECUTE 'ALTER TABLE public.tenant_users ALTER COLUMN role TYPE text USING role::text';
    EXECUTE 'ALTER TABLE public.tenant_users ALTER COLUMN role SET DEFAULT ''operador''';
  END IF;
END $$;

-- 3. Colunas de rastreio e prontidão na tabela public.orders (orders.id e tenants.id são TEXT)
ALTER TABLE public.orders
  ADD COLUMN IF NOT EXISTS ready_for_pickup_at timestamptz;

ALTER TABLE public.orders
  ADD COLUMN IF NOT EXISTS assigned_route_id uuid;

ALTER TABLE public.orders
  ADD COLUMN IF NOT EXISTS assigned_courier_id uuid;

ALTER TABLE public.orders
  ADD COLUMN IF NOT EXISTS assigned_courier_name text;

ALTER TABLE public.orders
  ADD COLUMN IF NOT EXISTS delivery_failure_reason text;

ALTER TABLE public.orders
  ADD COLUMN IF NOT EXISTS entrega_finalizada boolean DEFAULT false;

CREATE INDEX IF NOT EXISTS idx_orders_delivery_hub_ready
  ON public.orders (tenant_id, status, ready_for_pickup_at)
  WHERE ready_for_pickup_at IS NOT NULL;

CREATE INDEX IF NOT EXISTS idx_orders_assigned_route
  ON public.orders (assigned_route_id)
  WHERE assigned_route_id IS NOT NULL;

-- 4. Tabela de Rotas de Entrega Multi-Filial (public.delivery_routes)
CREATE TABLE IF NOT EXISTS public.delivery_routes (
  id uuid PRIMARY KEY DEFAULT gen_random_uuid(),
  network_key text NOT NULL,
  origin_tenant_id text NOT NULL REFERENCES public.tenants(id) ON DELETE CASCADE,
  courier_user_id uuid,
  courier_name text,
  courier_phone text,
  status text NOT NULL DEFAULT 'PLANNED',
  total_distance_km numeric(10,2),
  estimated_duration_min integer,
  google_maps_url text,
  started_at timestamptz,
  completed_at timestamptz,
  created_by text,
  created_at timestamptz NOT NULL DEFAULT now()
);

CREATE INDEX IF NOT EXISTS idx_delivery_routes_network_status
  ON public.delivery_routes (network_key, status, created_at DESC);

CREATE INDEX IF NOT EXISTS idx_delivery_routes_courier_status
  ON public.delivery_routes (courier_user_id, status, created_at DESC);

-- 5. Tabela de Paradas da Rota (public.delivery_route_stops)
CREATE TABLE IF NOT EXISTS public.delivery_route_stops (
  id uuid PRIMARY KEY DEFAULT gen_random_uuid(),
  route_id uuid NOT NULL REFERENCES public.delivery_routes(id) ON DELETE CASCADE,
  order_id text NOT NULL,
  tenant_id text NOT NULL REFERENCES public.tenants(id) ON DELETE CASCADE,
  stop_order integer NOT NULL,
  is_priority boolean NOT NULL DEFAULT false,
  status text NOT NULL DEFAULT 'PENDING',
  picked_up_at timestamptz,
  delivered_at timestamptz,
  failure_reason text,
  delivery_notes text,
  proof_photo_url text,
  prescription_collected boolean NOT NULL DEFAULT false,
  courier_fee numeric(10,2) DEFAULT 0,
  lat double precision,
  lng double precision,
  created_at timestamptz NOT NULL DEFAULT now()
);

CREATE INDEX IF NOT EXISTS idx_delivery_route_stops_route_order
  ON public.delivery_route_stops (route_id, stop_order);

CREATE INDEX IF NOT EXISTS idx_delivery_route_stops_order
  ON public.delivery_route_stops (order_id, tenant_id);

-- 6. Segurança RLS (Acesso controlado via tenant/rede e backend Service Role)
ALTER TABLE public.delivery_routes ENABLE ROW LEVEL SECURITY;
ALTER TABLE public.delivery_route_stops ENABLE ROW LEVEL SECURITY;

DO $$
BEGIN
  IF NOT EXISTS (
    SELECT 1 FROM pg_policies
    WHERE schemaname = 'public' AND tablename = 'delivery_routes' AND policyname = 'delivery_routes_authenticated_read'
  ) THEN
    CREATE POLICY "delivery_routes_authenticated_read"
      ON public.delivery_routes FOR SELECT
      TO authenticated
      USING (
        courier_user_id = auth.uid()
        OR public.is_tenant_member(origin_tenant_id)
        OR EXISTS (
          SELECT 1 FROM public.tenant_users tu
          WHERE tu.supabase_user_id = auth.uid()
            AND tu.id = delivery_routes.courier_user_id
        )
      );
  END IF;

  IF NOT EXISTS (
    SELECT 1 FROM pg_policies
    WHERE schemaname = 'public' AND tablename = 'delivery_route_stops' AND policyname = 'delivery_route_stops_authenticated_read'
  ) THEN
    CREATE POLICY "delivery_route_stops_authenticated_read"
      ON public.delivery_route_stops FOR SELECT
      TO authenticated
      USING (
        public.is_tenant_member(tenant_id)
        OR EXISTS (
          SELECT 1 FROM public.delivery_routes r
          WHERE r.id = delivery_route_stops.route_id
            AND (
              r.courier_user_id = auth.uid()
              OR EXISTS (
                SELECT 1 FROM public.tenant_users tu
                WHERE tu.supabase_user_id = auth.uid() AND tu.id = r.courier_user_id
              )
            )
        )
      );
  END IF;
END $$;

-- 7. Habilitar Realtime (idempotente) para atualização instantânea na Torre de Entregas e Painel do Motoboy
DO $$
BEGIN
  IF EXISTS (SELECT 1 FROM pg_publication WHERE pubname = 'supabase_realtime') THEN
    BEGIN
      ALTER PUBLICATION supabase_realtime ADD TABLE public.delivery_routes;
    EXCEPTION WHEN duplicate_object THEN NULL;
    END;
    BEGIN
      ALTER PUBLICATION supabase_realtime ADD TABLE public.delivery_route_stops;
    EXCEPTION WHEN duplicate_object THEN NULL;
    END;
  END IF;
END $$;
