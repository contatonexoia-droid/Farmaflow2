import React, { useState, useMemo, useRef, useEffect, useCallback } from 'react';
import { Order, CouponRule, PromotionRule, PharmacyConfig, isOrderDelivered } from '../types';
import { AreaChart, Area, BarChart, Bar, XAxis, YAxis, CartesianGrid, Tooltip, ResponsiveContainer, Cell } from 'recharts';
import { Package, CalendarDays, TrendingUp, DollarSign, X, ExternalLink, Copy, CheckCircle, Clock, ShoppingBag, Globe, Info, Tag, Percent, Search, SearchX, Users, Plus, RefreshCw, AlertCircle } from 'lucide-react';
import {
  getEmptySearches,
  isSupabaseConfigured,
  getOrdersByTenant,
  getDashboardOrdersBatch,
  DashboardBatchStoreOption,
} from '../services/storage';
import { getStoreUrl } from '../lib/store';
import { supabase } from '../services/supabase';
import { StoreShareCard } from './StoreShareCard';
import { SalesOriginRoiCard } from './SalesOriginRoiCard';

const isConfirmedOrder = (status: string, order?: Order): boolean => {
  if (order && isOrderDelivered(order)) return true;
  const s = (status || "").toLowerCase().trim();
  return [
    "confirmed",
    "dispatched",
    "delivered",
    "entregue",
    "sent",
    "enviado_ao_pdv",
    "impresso_no_pdv",
    "concluido_no_pdv",
    "concluido",
    "pago",
  ].includes(s);
};

const normalizeDashboardStoreKey = (val?: string | null): string =>
  String(val || '')
    .trim()
    .replace(/^store_/i, '')
    .replace(/^tenant_/i, '')
    .toLowerCase();

const orderBelongsToStore = (
  order: Order,
  targetStoreId: string,
  storeMeta?: { id?: string; slug?: string } | null
): boolean => {
  const orderAny = order as any;
  const orderTid = String(order.tenantId || orderAny.tenant_id || '').trim();
  const orderRawTid = String(orderAny.raw_tenant_id || '').trim();
  if (!orderTid && !orderRawTid) return false;

  const aliases = new Set<string>();
  const addAlias = (val?: string | null) => {
    const clean = String(val || '').trim();
    if (!clean) return;
    aliases.add(clean.toLowerCase());
    const norm = normalizeDashboardStoreKey(clean);
    if (norm) aliases.add(norm);
  };

  addAlias(targetStoreId);
  addAlias(storeMeta?.id);
  addAlias(storeMeta?.slug);

  const checkTid = (tid: string) => {
    if (!tid) return false;
    return aliases.has(tid.toLowerCase()) || aliases.has(normalizeDashboardStoreKey(tid));
  };

  return checkTid(orderTid) || checkTid(orderRawTid);
};

const dedupeOrdersById = (list: Order[]): Order[] => {
  const uniqueMap = new Map<string, Order>();
  for (const o of list || []) {
    if (o && o.id) {
      uniqueMap.set(o.id, o);
    }
  }
  return Array.from(uniqueMap.values());
};

const getLocalDateString = (dateStr: string): string => {
  try {
    const dateObj = new Date(dateStr);
    const formatter = new Intl.DateTimeFormat('pt-BR', {
      timeZone: 'America/Sao_Paulo',
      year: 'numeric',
      month: '2-digit',
      day: '2-digit'
    });
    const parts = formatter.formatToParts(dateObj);
    const day = parts.find(p => p.type === 'day')?.value;
    const month = parts.find(p => p.type === 'month')?.value;
    const year = parts.find(p => p.type === 'year')?.value;
    return `${year}-${month}-${day}`;
  } catch (e) {
    return (dateStr || "").split('T')[0];
  }
};

interface AdminDashboardProps {
  orders: Order[];
  tenantId: string;
  tenant?: PharmacyConfig;
  isMatrixAdmin?: boolean;
  networkTenants?: PharmacyConfig[];
  currentUser?: {
    id?: string;
    name?: string;
    role?: string;
    email?: string;
  } | null;
  userRole?: string;
  accessToken?: string;
  masterTenantId?: string;
  onNavigateToStore: () => void;
  recentAlerts?: any[];
  coupons?: CouponRule[];
  promotions?: PromotionRule[];
  onNavigateToProducts?: () => void;
  onNavigateToOrders?: () => void;
}

interface DashboardScopeCacheEntry {
  orders: Order[];
  fetchedAt: number;
}

export const AdminDashboard: React.FC<AdminDashboardProps> = ({ 
  orders, 
  tenantId,
  tenant,
  isMatrixAdmin = false,
  networkTenants = [],
  currentUser,
  userRole,
  accessToken,
  masterTenantId,
  onNavigateToStore, 
  recentAlerts = [],
  coupons = [],
  promotions = [],
  onNavigateToProducts,
  onNavigateToOrders
}) => {
  const effectiveAnchorId = String(tenant?.id || tenantId || '').trim();
  const initialIsMatrixCapable = Boolean(
    tenant?.isNetworkMaster || (isMatrixAdmin && (networkTenants?.length || 0) > 1)
  );

  const [startDate, setStartDate] = useState('');
  const [endDate, setEndDate] = useState('');
  const [couponSearch, setCouponSearch] = useState('');
  const [promotionSearch, setPromotionSearch] = useState('');
  const [selectedBranchId, setSelectedBranchId] = useState<string>(() =>
    initialIsMatrixCapable ? 'ALL_NETWORK' : effectiveAnchorId
  );
  const [serverAvailableStores, setServerAvailableStores] = useState<DashboardBatchStoreOption[]>([]);
  const [serverIsNetworkCapable, setServerIsNetworkCapable] = useState<boolean>(initialIsMatrixCapable);
  const [copied, setCopied] = useState(false);
  const [isDarkMode, setIsDarkMode] = useState(false);
  const [emptySearches, setEmptySearches] = useState<{term: string, count: number}[]>([]);
  const [lastSync, setLastSync] = useState<Date | null>(null);
  const [isSyncing, setIsSyncing] = useState(true);
  const [isInitialScopeLoading, setIsInitialScopeLoading] = useState<boolean>(true);
  const [alertsGlow, setAlertsGlow] = useState(false);
  const [searchGlow, setSearchGlow] = useState(false);
  const [dashboardOrders, setDashboardOrders] = useState<Order[]>(() => {
    if (!initialIsMatrixCapable && Array.isArray(orders) && orders.length > 0) {
      return dedupeOrdersById(
        orders.filter((o) => orderBelongsToStore(o, effectiveAnchorId, tenant))
      );
    }
    return [];
  });

  const prevAlertsRef = useRef(recentAlerts.length);
  const prevSearchesRef = useRef(emptySearches.length);

  // Cache isolado por escopo ("anchorId::ALL_NETWORK" ou "anchorId::branchId")
  const dashboardCacheRef = useRef<Map<string, DashboardScopeCacheEntry>>(new Map());
  const activeAbortControllerRef = useRef<AbortController | null>(null);
  const latestRequestIdRef = useRef<number>(0);
  const inFlightScopeRef = useRef<string | null>(null);
  const selectedBranchIdRef = useRef<string>(selectedBranchId);
  const prevAnchorIdRef = useRef<string>(effectiveAnchorId);

  useEffect(() => {
    selectedBranchIdRef.current = selectedBranchId;
  }, [selectedBranchId]);

  const isMatrixCapable = useMemo(
    () =>
      Boolean(
        tenant?.isNetworkMaster ||
          (isMatrixAdmin && networkTenants.length > 1) ||
          (serverIsNetworkCapable && serverAvailableStores.length > 1)
      ),
    [tenant?.isNetworkMaster, isMatrixAdmin, networkTenants.length, serverIsNetworkCapable, serverAvailableStores.length]
  );

  const availableStoresList: DashboardBatchStoreOption[] = useMemo(() => {
    if (serverAvailableStores.length > 0) {
      return serverAvailableStores;
    }
    if (isMatrixCapable && networkTenants.length > 0) {
      const sorted = [...networkTenants].sort((a, b) => {
        if (a.isNetworkMaster && !b.isNetworkMaster) return -1;
        if (!a.isNetworkMaster && b.isNetworkMaster) return 1;
        return String(a.name || '').localeCompare(String(b.name || ''), 'pt-BR');
      });
      return sorted.map((s) => ({
        id: s.id,
        slug: s.slug,
        name: s.name || 'Loja',
        isMatrix: Boolean(s.isNetworkMaster),
      }));
    }
    if (tenant?.id) {
      return [
        {
          id: tenant.id,
          slug: tenant.slug,
          name: tenant.name || 'Loja',
          isMatrix: Boolean(tenant.isNetworkMaster),
        },
      ];
    }
    return effectiveAnchorId ? [{ id: effectiveAnchorId, name: 'Loja', isMatrix: false }] : [];
  }, [serverAvailableStores, isMatrixCapable, networkTenants, tenant?.id, tenant?.slug, tenant?.name, tenant?.isNetworkMaster, effectiveAnchorId]);

  // Se o usuário trocar a loja ativa no topo do app, limpa o cache anterior e ajusta o filtro inicial
  useEffect(() => {
    if (prevAnchorIdRef.current === effectiveAnchorId) return;
    prevAnchorIdRef.current = effectiveAnchorId;
    dashboardCacheRef.current.clear();
    setServerAvailableStores([]);
    setServerIsNetworkCapable(Boolean(tenant?.isNetworkMaster || (isMatrixAdmin && networkTenants.length > 1)));
    const nextDefault =
      tenant?.isNetworkMaster || (isMatrixAdmin && networkTenants.length > 1)
        ? 'ALL_NETWORK'
        : effectiveAnchorId;
    selectedBranchIdRef.current = nextDefault;
    setSelectedBranchId(nextDefault);
    setDashboardOrders([]);
    setIsInitialScopeLoading(true);
    setLastSync(null);
  }, [effectiveAnchorId, tenant?.isNetworkMaster, isMatrixAdmin, networkTenants.length]);

  useEffect(() => {
    if (!isMatrixCapable && selectedBranchId === 'ALL_NETWORK' && effectiveAnchorId) {
      setSelectedBranchId(effectiveAnchorId);
    }
  }, [isMatrixCapable, selectedBranchId, effectiveAnchorId]);

  const buildCacheKey = useCallback(
    (scopeId: string) => `${effectiveAnchorId}::${scopeId || effectiveAnchorId}`,
    [effectiveAnchorId]
  );

  const buildAuthHeaders = useCallback(async () => {
    const headers: Record<string, string> = {
      'Content-Type': 'application/json',
      'x-tenant-id': effectiveAnchorId || 'default',
    };
    const effectiveRole = userRole || currentUser?.role || '';
    if (currentUser?.id) headers['x-user-id'] = String(currentUser.id);
    if (currentUser?.email) headers['x-user-email'] = String(currentUser.email);
    if (effectiveRole) headers['x-user-role'] = String(effectiveRole);
    if (isMatrixAdmin || tenant?.isNetworkMaster) headers['x-is-matrix-admin'] = 'true';
    if (masterTenantId) headers['x-master-tenant-id'] = String(masterTenantId);
    if (tenant?.name) headers['x-tenant-name'] = String(tenant.name);

    try {
      const { data: sessionData } = await supabase.auth.getSession();
      const supaSession = sessionData?.session;
      const token = supaSession?.access_token || accessToken;
      if (token) {
        headers['Authorization'] = `Bearer ${token}`;
      }
      if (!headers['x-user-id'] && supaSession?.user?.id) {
        headers['x-user-id'] = String(supaSession.user.id);
      }
      if (!headers['x-user-email'] && supaSession?.user?.email) {
        headers['x-user-email'] = String(supaSession.user.email);
      }
    } catch {
      if (accessToken) {
        headers['Authorization'] = `Bearer ${accessToken}`;
      }
    }
    return headers;
  }, [effectiveAnchorId, userRole, currentUser?.id, currentUser?.email, currentUser?.role, isMatrixAdmin, tenant?.isNetworkMaster, tenant?.name, masterTenantId, accessToken]);

  const resolveCachedScope = useCallback(
    (scopeId: string): DashboardScopeCacheEntry | null => {
      const direct = dashboardCacheRef.current.get(buildCacheKey(scopeId));
      if (direct) return direct;

      // Reaproveita imediatamente os pedidos já carregados de "Ver Total da Rede" ao filtrar por filial
      if (scopeId && scopeId !== 'ALL_NETWORK') {
        const networkEntry = dashboardCacheRef.current.get(buildCacheKey('ALL_NETWORK'));
        if (networkEntry) {
          const branchMeta = availableStoresList.find(
            (s) =>
              s.id === scopeId ||
              normalizeDashboardStoreKey(s.id) === normalizeDashboardStoreKey(scopeId)
          );
          const derivedOrders = dedupeOrdersById(
            networkEntry.orders.filter((o) => orderBelongsToStore(o, scopeId, branchMeta))
          );
          const derivedEntry: DashboardScopeCacheEntry = {
            orders: derivedOrders,
            fetchedAt: networkEntry.fetchedAt,
          };
          dashboardCacheRef.current.set(buildCacheKey(scopeId), derivedEntry);
          return derivedEntry;
        }
      }
      return null;
    },
    [buildCacheKey, availableStoresList]
  );

  // Atualiza APENAS o cache da loja ativa no topo (currentTenant.id) quando chega Realtime/polling em App.tsx,
  // NUNCA sobrescrevendo os pedidos de filiais ou de ALL_NETWORK!
  useEffect(() => {
    if (!effectiveAnchorId || !Array.isArray(orders)) return;
    const anchorMeta = availableStoresList.find((s) => s.id === effectiveAnchorId) || tenant || null;
    const anchorOnlyOrders = dedupeOrdersById(
      orders.filter((o) => orderBelongsToStore(o, effectiveAnchorId, anchorMeta))
    );
    if (anchorOnlyOrders.length === 0) return;

    const existingAnchor = dashboardCacheRef.current.get(buildCacheKey(effectiveAnchorId));
    const mergedAnchorMap = new Map<string, Order>();
    (existingAnchor?.orders || []).forEach((o) => {
      if (o && o.id) mergedAnchorMap.set(o.id, o);
    });
    anchorOnlyOrders.forEach((o) => {
      if (o && o.id) mergedAnchorMap.set(o.id, o);
    });
    const mergedAnchorOrders = Array.from(mergedAnchorMap.values());
    const nowTs = Date.now();
    dashboardCacheRef.current.set(buildCacheKey(effectiveAnchorId), {
      orders: mergedAnchorOrders,
      fetchedAt: existingAnchor?.fetchedAt || nowTs,
    });

    // Se ALL_NETWORK já estiver em cache, atualiza apenas os pedidos da Matriz dentro da rede sem apagar filiais
    const existingNetwork = dashboardCacheRef.current.get(buildCacheKey('ALL_NETWORK'));
    if (existingNetwork) {
      const otherStoresOrders = existingNetwork.orders.filter(
        (o) => !orderBelongsToStore(o, effectiveAnchorId, anchorMeta)
      );
      const updatedNetwork = dedupeOrdersById([...mergedAnchorOrders, ...otherStoresOrders]);
      dashboardCacheRef.current.set(buildCacheKey('ALL_NETWORK'), {
        orders: updatedNetwork,
        fetchedAt: existingNetwork.fetchedAt,
      });
      if (selectedBranchIdRef.current === 'ALL_NETWORK') {
        setDashboardOrders(updatedNetwork);
        setIsInitialScopeLoading(false);
      }
    }

    // Só reflete na tela se o usuário estiver visualizando exatamente a loja do topo (nunca quando estiver vendo uma filial!)
    if (
      normalizeDashboardStoreKey(selectedBranchIdRef.current) ===
      normalizeDashboardStoreKey(effectiveAnchorId)
    ) {
      setDashboardOrders(mergedAnchorOrders);
      setIsInitialScopeLoading(false);
    }
  }, [orders, effectiveAnchorId, availableStoresList, tenant, buildCacheKey]);

  const loadDashboardScope = useCallback(
    async (targetBranchId: string, opts?: { background?: boolean }) => {
      if (!effectiveAnchorId) return;
      const cleanScope = targetBranchId || (isMatrixCapable ? 'ALL_NETWORK' : effectiveAnchorId);
      const isBackground = Boolean(opts?.background);

      if (isBackground && inFlightScopeRef.current === cleanScope) {
        return;
      }

      const cached = resolveCachedScope(cleanScope);
      if (cached) {
        if (selectedBranchIdRef.current === cleanScope) {
          setDashboardOrders(cached.orders);
          setLastSync(new Date(cached.fetchedAt));
          setIsInitialScopeLoading(false);
        }
      } else if (!isBackground && selectedBranchIdRef.current === cleanScope) {
        setDashboardOrders([]);
        setIsInitialScopeLoading(true);
      }

      // Aborta requisição anterior (de outra loja ou filtro anterior) e incrementa requestIdRef
      if (activeAbortControllerRef.current) {
        try {
          activeAbortControllerRef.current.abort();
        } catch {
          // Ignore
        }
      }
      const controller = new AbortController();
      activeAbortControllerRef.current = controller;
      const reqId = ++latestRequestIdRef.current;
      inFlightScopeRef.current = cleanScope;
      setIsSyncing(true);

      try {
        const headers = await buildAuthHeaders();
        if (controller.signal.aborted || latestRequestIdRef.current !== reqId) return;

        let fetchedOrders: Order[] = [];
        let storesFromBatch: DashboardBatchStoreOption[] | undefined;
        let batchCapableFlag: boolean | undefined;

        try {
          const batchRes = await getDashboardOrdersBatch({
            baseStoreId: effectiveAnchorId,
            storeId: cleanScope,
            headers,
            signal: controller.signal,
          });
          fetchedOrders = batchRes.orders || [];
          storesFromBatch = batchRes.availableStores;
          batchCapableFlag = batchRes.isNetworkCapable;
        } catch (batchErr: any) {
          if (batchErr?.name === 'AbortError' || controller.signal.aborted) {
            return;
          }
          // Fallback estritamente para unidade única caso haja sessão legada sem cabeçalhos de auth (nunca vaza ALL_NETWORK)
          if (cleanScope !== 'ALL_NETWORK' && batchErr?.status !== 403) {
            fetchedOrders = await getOrdersByTenant(cleanScope, 200, controller.signal);
          } else {
            throw batchErr;
          }
        }

        if (controller.signal.aborted || latestRequestIdRef.current !== reqId) {
          return;
        }

        const deduped = dedupeOrdersById(fetchedOrders);
        const nowTs = Date.now();

        if (Array.isArray(storesFromBatch) && storesFromBatch.length > 0) {
          setServerAvailableStores(storesFromBatch);
        }
        if (typeof batchCapableFlag === 'boolean') {
          setServerIsNetworkCapable(batchCapableFlag);
        }

        dashboardCacheRef.current.set(buildCacheKey(cleanScope), {
          orders: deduped,
          fetchedAt: nowTs,
        });

        // Se carregou ALL_NETWORK em lote único, popula o cache de todas as filiais de uma só vez
        if (cleanScope === 'ALL_NETWORK') {
          const storesToPartition =
            storesFromBatch && storesFromBatch.length > 0
              ? storesFromBatch
              : availableStoresList;
          for (const st of storesToPartition) {
            const stOrders = deduped.filter((o) => orderBelongsToStore(o, st.id, st));
            dashboardCacheRef.current.set(buildCacheKey(st.id), {
              orders: stOrders,
              fetchedAt: nowTs,
            });
          }
        } else {
          // Atualiza a fatia da unidade dentro de ALL_NETWORK caso já exista em cache
          const networkEntry = dashboardCacheRef.current.get(buildCacheKey('ALL_NETWORK'));
          if (networkEntry) {
            const storesPool =
              storesFromBatch && storesFromBatch.length > 0
                ? storesFromBatch
                : availableStoresList;
            const branchMeta = storesPool.find((s) => s.id === cleanScope);
            const otherOrders = networkEntry.orders.filter(
              (o) => !orderBelongsToStore(o, cleanScope, branchMeta)
            );
            dashboardCacheRef.current.set(buildCacheKey('ALL_NETWORK'), {
              orders: dedupeOrdersById([...deduped, ...otherOrders]),
              fetchedAt: nowTs,
            });
          }
        }

        if (selectedBranchIdRef.current === cleanScope) {
          setDashboardOrders(deduped);
          setLastSync(new Date(nowTs));
          setIsInitialScopeLoading(false);
        }
      } catch (err: any) {
        if (err?.name === 'AbortError' || controller.signal.aborted) {
          return;
        }
        console.warn('[AdminDashboard] Falha ao sincronizar pedidos:', err?.message || err);
        if (latestRequestIdRef.current === reqId) {
          setIsInitialScopeLoading(false);
        }
      } finally {
        if (latestRequestIdRef.current === reqId) {
          inFlightScopeRef.current = null;
          setIsSyncing(false);
          setIsInitialScopeLoading(false);
        }
      }
    },
    [
      effectiveAnchorId,
      isMatrixCapable,
      resolveCachedScope,
      buildAuthHeaders,
      buildCacheKey,
      availableStoresList,
    ]
  );

  // Disparo imediato ao trocar filtro de loja ou período (sem aguardar polling de 30s)
  useEffect(() => {
    void loadDashboardScope(selectedBranchId);
    return () => {
      if (activeAbortControllerRef.current) {
        try {
          activeAbortControllerRef.current.abort();
        } catch {
          // Ignore
        }
      }
    };
  }, [effectiveAnchorId, selectedBranchId, startDate, endDate]);

  const handleSelectBranch = (nextBranchId: string) => {
    selectedBranchIdRef.current = nextBranchId;
    const cached = resolveCachedScope(nextBranchId);
    if (cached) {
      setDashboardOrders(cached.orders);
      setLastSync(new Date(cached.fetchedAt));
      setIsInitialScopeLoading(false);
    } else {
      setDashboardOrders([]);
      setIsInitialScopeLoading(true);
    }
    setSelectedBranchId(nextBranchId);
  };

  const storeUrl = useMemo(() => {
    return getStoreUrl(tenant || { id: tenantId });
  }, [tenant, tenantId]);

  const fetchSearches = async () => {
      const searches = await getEmptySearches(tenantId);
      setEmptySearches(searches);
  };
  
  const handleSync = async () => {
    await Promise.all([
      fetchSearches(),
      loadDashboardScope(selectedBranchIdRef.current),
    ]);
  };

  useEffect(() => {
    fetchSearches();
    
    // Polling a cada 30 segundos (fallback + keep-alive), respeitando a loja selecionada no filtro do Dashboard
    const interval = setInterval(() => {
        void fetchSearches();
        void loadDashboardScope(selectedBranchIdRef.current, { background: true });
    }, 30000);

    let channel: any;
    if (isSupabaseConfigured()) {
        channel = supabase
            .channel(`public:search_logs:tenant_id=eq.${tenantId}`)
            .on(
                'postgres_changes',
                {
                    event: 'INSERT',
                    schema: 'public',
                    table: 'search_logs',
                    filter: `tenant_id=eq.${tenantId}`
                },
                (payload) => {
                    const newLog = payload.new;
                    if (newLog.results_count === 0) {
                        // Refresh the searches
                        fetchSearches();
                    }
                }
            )
            .subscribe();
    }

    return () => {
        clearInterval(interval);
        if (channel) supabase.removeChannel(channel);
    };
  }, [tenantId, loadDashboardScope]);

  useEffect(() => {
      if (recentAlerts.length > prevAlertsRef.current) {
          setAlertsGlow(true);
          setTimeout(() => setAlertsGlow(false), 2000);
      }
      prevAlertsRef.current = recentAlerts.length;
  }, [recentAlerts]);

  useEffect(() => {
      if (emptySearches.length !== prevSearchesRef.current) {
          setSearchGlow(true);
          setTimeout(() => setSearchGlow(false), 2000);
      }
      prevSearchesRef.current = emptySearches.length;
  }, [emptySearches]);
  
  const startInputRef = useRef<HTMLInputElement>(null);
  const endInputRef = useRef<HTMLInputElement>(null);

  const applyPreset = (type: 'today' | 'week' | 'month' | 'all') => {
    const today = new Date();
    const formatDate = (date: Date) => date.toISOString().split('T')[0];

    if (type === 'all') {
      setStartDate('');
      setEndDate('');
      return;
    }

    setEndDate(formatDate(today));
    if (type === 'today') {
      setStartDate(formatDate(today));
    } else if (type === 'week') {
      const past = new Date();
      past.setDate(today.getDate() - 7);
      setStartDate(formatDate(past));
    } else if (type === 'month') {
      const firstDay = new Date(today.getFullYear(), today.getMonth(), 1);
      setStartDate(formatDate(firstDay));
    }
  };

  const networkScopedOrders = useMemo(() => {
    const uniqueBaseOrders = dedupeOrdersById(dashboardOrders);
    if (selectedBranchId === 'ALL_NETWORK') {
      return uniqueBaseOrders;
    }
    const branchMeta = availableStoresList.find((s) => s.id === selectedBranchId);
    return uniqueBaseOrders.filter((o) => orderBelongsToStore(o, selectedBranchId, branchMeta));
  }, [dashboardOrders, selectedBranchId, availableStoresList]);

  const filteredOrders = useMemo(() => {
    return networkScopedOrders.filter(o => {
      if (!o.date) return false;
      const orderDate = getLocalDateString(o.date);
      if (startDate && orderDate < startDate) return false;
      if (endDate && orderDate > endDate) return false;
      return true;
    });
  }, [networkScopedOrders, startDate, endDate]);

  const stats = useMemo(() => {
    const confirmedOrders = filteredOrders.filter(o => isConfirmedOrder(o.status, o));
    const totalRevenue = confirmedOrders.reduce((acc, curr) => acc + curr.total, 0);
    const totalItems = confirmedOrders.reduce((acc, curr) => acc + curr.items.reduce((a, c) => a + c.quantity, 0), 0);
    const pendingOrders = filteredOrders.filter(o => !isOrderDelivered(o) && (o.status.toLowerCase() === 'pending' || o.status.toLowerCase() === 'pendente'));
    const pendingCount = pendingOrders.length;
    const pendingValue = pendingOrders.reduce((acc, curr) => acc + curr.total, 0);
    const averageTicket = confirmedOrders.length > 0 ? totalRevenue / confirmedOrders.length : 0;
    
    const previousOrders = networkScopedOrders.filter(o => {
      if (!startDate) return false;
      const orderDate = getLocalDateString(o.date);
      return orderDate < startDate;
    });
    const previousPhones = new Set(previousOrders.map(o => o.customer?.phone).filter(Boolean));
    const currentPhones = new Set(filteredOrders.map(o => o.customer?.phone).filter(Boolean));
    let newClients = 0;
    currentPhones.forEach(phone => {
      if (!previousPhones.has(phone)) newClients++;
    });
    if (!startDate) newClients = currentPhones.size;

    return {
      revenue: totalRevenue,
      count: confirmedOrders.length,
      items: totalItems,
      pending: pendingCount,
      pendingValue,
      avgTicket: averageTicket,
      newClients
    };
  }, [filteredOrders, networkScopedOrders, startDate]);

  const recentOrdersList = useMemo(() => {
    return [...filteredOrders].sort((a, b) => new Date(b.date).getTime() - new Date(a.date).getTime()).slice(0, 5);
  }, [filteredOrders]);

  const chartData = useMemo(() => {
    const map = new Map();
    const confirmed = filteredOrders.filter(o => isConfirmedOrder(o.status, o));
    const sorted = [...confirmed].sort((a,b) => new Date(a.date).getTime() - new Date(b.date).getTime());
    
    sorted.forEach(o => {
        let label = '';
        try {
          const dateObj = new Date(o.date);
          const formatter = new Intl.DateTimeFormat('pt-BR', {
            timeZone: 'America/Sao_Paulo',
            month: '2-digit',
            day: '2-digit'
          });
          const parts = formatter.formatToParts(dateObj);
          const day = parts.find(p => p.type === 'day')?.value || '01';
          const month = parts.find(p => p.type === 'month')?.value || '01';
          label = `${day}/${month}`;
        } catch (e) {
          const dateObj = new Date(o.date);
          const day = dateObj.getDate().toString().padStart(2, '0');
          const month = (dateObj.getMonth() + 1).toString().padStart(2, '0');
          label = `${day}/${month}`;
        }
        const current = map.get(label) || { revenue: 0, orders: 0, items: 0 };
        const itemsCount = o.items.reduce((acc, item) => acc + item.quantity, 0);

        map.set(label, {
          revenue: current.revenue + o.total,
          orders: current.orders + 1,
          items: current.items + itemsCount
        });
    });

    return Array.from(map.entries()).map(([date, data]) => ({ 
        date, 
        revenue: data.revenue,
        orders: data.orders,
        items: data.items
    }));
  }, [filteredOrders]);

  const promotionStats = useMemo(() => {
    const usageMap = new Map<string, { id: string, name: string, count: number, totalDiscount: number }>();
    
    filteredOrders.forEach(order => {
      order.items.forEach(item => {
        if (item.appliedPromotionId) {
          const promoId = item.appliedPromotionId;
          const promo = promotions.find(p => p.id === promoId);
          const name = promo?.name || 'Promoção Excluída';
          
          const current = usageMap.get(promoId) || { id: promoId, name, count: 0, totalDiscount: 0 };
          
          if (!promotionSearch || name.toLowerCase().includes(promotionSearch.toLowerCase())) {
            usageMap.set(promoId, {
              ...current,
              count: current.count + 1,
              totalDiscount: current.totalDiscount + (item.promotionDiscount || 0)
            });
          }
        }
      });
    });

    return Array.from(usageMap.values()).sort((a, b) => b.count - a.count);
  }, [filteredOrders, promotionSearch, promotions]);

  const couponStats = useMemo(() => {
    const usageMap = new Map<string, { code: string, count: number, totalDiscount: number }>();
    
    filteredOrders.forEach(order => {
      if (order.appliedCoupon) {
        const current = usageMap.get(order.appliedCoupon) || { code: order.appliedCoupon, count: 0, totalDiscount: 0 };
        if (!couponSearch || order.appliedCoupon.toLowerCase().includes(couponSearch.toLowerCase())) {
          usageMap.set(order.appliedCoupon, {
            ...current,
            count: current.count + 1,
            totalDiscount: current.totalDiscount + (order.couponDiscount || 0)
          });
        }
      }
    });

    return Array.from(usageMap.values()).sort((a, b) => b.count - a.count);
  }, [filteredOrders, couponSearch]);

  const topProducts = useMemo(() => {
    const productMap = new Map<string, { id: string, name: string, quantity: number, revenue: number }>();
    const confirmed = filteredOrders.filter(o => isConfirmedOrder(o.status, o));
    confirmed.forEach(order => {
      order.items.forEach(item => {
        if (!productMap.has(item.id)) {
          productMap.set(item.id, { id: item.id, name: item.name, quantity: 0, revenue: 0 });
        }
        const p = productMap.get(item.id)!;
        p.quantity += item.quantity;
        p.revenue += (item.price * item.quantity);
      });
    });
    return Array.from(productMap.values()).sort((a, b) => b.revenue - a.revenue).slice(0, 10);
  }, [filteredOrders]);

  const topCustomers = useMemo(() => {
    const customerMap = new Map<string, { id: string, name: string, phone: string, ordersCount: number, revenue: number }>();
    const confirmed = filteredOrders.filter(o => isConfirmedOrder(o.status, o));
    confirmed.forEach(order => {
      const cust = order.customer;
      if (!cust || !cust.phone) return;
      const key = cust.phone;
      if (!customerMap.has(key)) {
        customerMap.set(key, { id: key, name: cust.name || 'Desconhecido', phone: cust.phone, ordersCount: 0, revenue: 0 });
      }
      const c = customerMap.get(key)!;
      c.ordersCount += 1;
      c.revenue += order.total;
    });
    return Array.from(customerMap.values()).sort((a, b) => b.revenue - a.revenue).slice(0, 10);
  }, [filteredOrders]);

  const getStatusColor = (status: string, order?: Order) => {
    if (order && isOrderDelivered(order)) {
      return 'bg-emerald-600 text-white border-emerald-700';
    }
    switch (String(status || '').toLowerCase()) {
      case 'pending': return 'bg-amber-100 text-amber-700 border-amber-200';
      case 'confirmed': return 'bg-blue-100 text-blue-700 border-blue-200';
      case 'dispatched': return 'bg-emerald-100 text-emerald-700 border-emerald-200';
      case 'delivered':
      case 'entregue': return 'bg-emerald-600 text-white border-emerald-700';
      case 'cancelled': return 'bg-red-100 text-red-700 border-red-200';
      default: return 'bg-gray-100 text-gray-700 border-gray-200';
    }
  };

  const getStatusText = (status: string, order?: Order) => {
    if (order && isOrderDelivered(order)) return 'Entregue';
    switch (String(status || '').toLowerCase()) {
      case 'pending': return 'Pendente';
      case 'confirmed': return 'Confirmado';
      case 'dispatched': return 'Em Rota';
      case 'delivered':
      case 'entregue': return 'Entregue';
      case 'cancelled': return 'Cancelado';
      default: return status;
    }
  };

  const COLORS = ['#10b981', '#3b82f6', '#f59e0b', '#ef4444', '#8b5cf6', '#ec4899'];

  const theme = {
    cardBg: isDarkMode ? 'bg-gray-800' : 'bg-white',
    cardBorder: isDarkMode ? 'border-gray-700' : 'border-gray-100',
    textPrimary: isDarkMode ? 'text-white' : 'text-gray-900',
    textSecondary: isDarkMode ? 'text-gray-400' : 'text-gray-500',
    chartGrid: isDarkMode ? '#374151' : '#f1f5f9',
    chartText: isDarkMode ? '#9ca3af' : '#94a3af',
    tooltipBg: isDarkMode ? '#1f2937' : '#fff',
    filterBg: isDarkMode ? 'bg-gray-700' : 'bg-gray-50',
    filterBorder: isDarkMode ? 'border-gray-600' : 'border-gray-100',
    inputBg: isDarkMode ? 'bg-gray-900' : 'bg-white',
  };

  return (
    <div className={`space-y-6 animate-in fade-in duration-500 pb-10 transition-colors ${isDarkMode ? 'bg-gray-900 text-white' : ''} h-full`}>
      
      <div className={`flex flex-col lg:flex-row justify-between items-start lg:items-center gap-4 ${isDarkMode ? 'text-white' : 'text-gray-900'}`}>
        <div>
          <div className="flex items-center gap-3">
              <h2 className="text-2xl font-black tracking-tight">Dashboard</h2>
              <div className="flex items-center gap-1.5 px-2 py-1 bg-emerald-100 text-emerald-700 rounded-full border border-emerald-200">
                  <span className="relative flex h-2 w-2">
                    <span className="animate-ping absolute inline-flex h-full w-full rounded-full bg-emerald-400 opacity-75"></span>
                    <span className="relative inline-flex rounded-full h-2 w-2 bg-emerald-500"></span>
                  </span>
                  <span className="text-[10px] font-black uppercase tracking-wider">Tempo Real</span>
              </div>
          </div>
          <div className="flex items-center gap-2 mt-1">
            <p className="text-sm font-medium text-gray-500">Visão geral de desempenho</p>
            <span className="text-gray-300">•</span>
            <button 
              onClick={handleSync}
              disabled={isSyncing}
              className="flex items-center gap-1.5 text-xs font-bold text-gray-400 hover:text-brand transition-colors cursor-pointer"
            >
                <RefreshCw size={12} className={isSyncing ? "animate-spin" : ""} />
                {isSyncing
                  ? "Sincronizando..."
                  : lastSync
                    ? `Atualizado às ${lastSync.toLocaleTimeString([], {hour: '2-digit', minute:'2-digit'})}`
                    : "Aguardando sincronização..."}
            </button>
          </div>
        </div>
        
        <div className="flex flex-wrap gap-2 items-center">
            {isMatrixCapable && availableStoresList.length > 1 && (
                <div className={`p-1 rounded-xl border ${theme.filterBg} ${theme.filterBorder}`}>
                    <select 
                        value={selectedBranchId}
                        onChange={(e) => handleSelectBranch(e.target.value)}
                        className={`px-3 py-1.5 rounded-lg text-xs font-bold ${theme.filterBg} ${theme.textPrimary} outline-none cursor-pointer`}
                    >
                        <option value="ALL_NETWORK">Ver Total da Rede</option>
                        {availableStoresList.map((store) => (
                            <option key={store.id} value={store.id}>
                                {store.isMatrix ? `${store.name} (Matriz)` : store.name}
                            </option>
                        ))}
                    </select>
                </div>
            )}
            <div className={`flex p-1 rounded-xl border shrink-0 ${theme.filterBg} ${theme.filterBorder}`}>
                {[{ id: 'today', label: 'Hoje' }, { id: 'week', label: '7 Dias' }, { id: 'month', label: 'Mês' }, { id: 'all', label: 'Total' }].map((preset) => (
                    <button 
                        key={preset.id} 
                        onClick={() => applyPreset(preset.id as any)} 
                        className={`px-3 py-1.5 rounded-lg text-xs font-bold transition-all whitespace-nowrap ${ (preset.id === 'all' && !startDate && !endDate) || (preset.id === 'today' && startDate === new Date().toISOString().split('T')[0]) ? `${isDarkMode ? 'bg-brand text-white shadow-sm' : 'bg-white text-gray-900 shadow-sm border border-gray-200'}` : 'text-gray-500 hover:text-gray-700' }`}
                    >
                        {preset.label}
                    </button>
                ))}
            </div>

            <div className={`flex items-center rounded-xl border overflow-hidden ${theme.cardBorder}`}>
                <input 
                    type="date" 
                    className={`px-3 py-2 text-xs font-bold w-[120px] outline-none ${theme.inputBg} ${isDarkMode ? 'text-white' : 'text-gray-700'}`}
                    value={startDate} 
                    onChange={(e) => setStartDate(e.target.value)}
                />
                <span className={`px-2 text-xs font-black ${theme.filterBg} ${theme.textSecondary}`}>ATÉ</span>
                <input 
                    type="date" 
                    className={`px-3 py-2 text-xs font-bold w-[120px] outline-none ${theme.inputBg} ${isDarkMode ? 'text-white' : 'text-gray-700'}`}
                    value={endDate} 
                    onChange={(e) => setEndDate(e.target.value)}
                />
            </div>
            
            {(startDate || endDate) && (
                <button onClick={() => applyPreset('all')} className={`p-2 rounded-xl transition-all border ${isDarkMode ? 'bg-red-900/20 text-red-400 border-red-900/30 hover:bg-red-900/40' : 'bg-red-50 text-red-500 border-red-100 hover:bg-red-100'}`}>
                    <X size={16} />
                </button>
            )}
        </div>
      </div>

      <div className="grid grid-cols-1 sm:grid-cols-2 lg:grid-cols-4 gap-4">
        <div className={`p-5 rounded-2xl border shadow-sm group ${theme.cardBg} ${theme.cardBorder}`}>
          <div className="flex justify-between items-start mb-2">
              <span className={`text-xs font-black px-2 py-1 rounded-md ${isDarkMode ? 'bg-emerald-900/30 text-emerald-400' : 'bg-emerald-50 text-emerald-600'}`}>Vendas Hoje</span>
              <DollarSign size={18} className={isDarkMode ? 'text-emerald-500' : 'text-emerald-400'}/>
          </div>
          {isInitialScopeLoading ? (
            <>
              <div className={`h-8 w-28 rounded-lg animate-pulse mb-1 ${isDarkMode ? 'bg-gray-700' : 'bg-gray-200'}`} />
              <p className={`text-[11px] font-bold mt-1 ${theme.textSecondary}`}>Sincronizando...</p>
            </>
          ) : (
            <>
              <p className={`text-2xl font-black tracking-tight ${theme.textPrimary}`}>R$ {stats.revenue.toFixed(2)}</p>
              <p className={`text-[11px] font-bold mt-1 ${theme.textSecondary}`}>{stats.count} pedidos confirmados</p>
            </>
          )}
        </div>

        <div className={`p-5 rounded-2xl border shadow-sm group ${theme.cardBg} ${theme.cardBorder}`}>
          <div className="flex justify-between items-start mb-2">
              <span className={`text-xs font-black px-2 py-1 rounded-md ${isDarkMode ? 'bg-amber-900/30 text-amber-400' : 'bg-amber-50 text-amber-600'}`}>Pendentes</span>
              <Clock size={18} className={isDarkMode ? 'text-amber-500' : 'text-amber-400'}/>
          </div>
          {isInitialScopeLoading ? (
            <>
              <div className={`h-8 w-28 rounded-lg animate-pulse mb-1 ${isDarkMode ? 'bg-gray-700' : 'bg-gray-200'}`} />
              <p className={`text-[11px] font-bold mt-1 ${theme.textSecondary}`}>Sincronizando...</p>
            </>
          ) : (
            <>
              <p className={`text-2xl font-black tracking-tight ${theme.textPrimary}`}>R$ {stats.pendingValue.toFixed(2)}</p>
              <p className={`text-[11px] font-bold mt-1 ${theme.textSecondary}`}>Aguardando aprovação ({stats.pending} pedidos)</p>
            </>
          )}
        </div>

        <div className={`p-5 rounded-2xl border shadow-sm group ${theme.cardBg} ${theme.cardBorder}`}>
          <div className="flex justify-between items-start mb-2">
              <span className={`text-xs font-black px-2 py-1 rounded-md ${isDarkMode ? 'bg-purple-900/30 text-purple-400' : 'bg-purple-50 text-purple-600'}`}>Ticket Médio</span>
              <TrendingUp size={18} className={isDarkMode ? 'text-purple-500' : 'text-purple-400'}/>
          </div>
          {isInitialScopeLoading ? (
            <>
              <div className={`h-8 w-28 rounded-lg animate-pulse mb-1 ${isDarkMode ? 'bg-gray-700' : 'bg-gray-200'}`} />
              <p className={`text-[11px] font-bold mt-1 ${theme.textSecondary}`}>Sincronizando...</p>
            </>
          ) : (
            <>
              <p className={`text-2xl font-black tracking-tight ${theme.textPrimary}`}>R$ {stats.avgTicket.toFixed(2)}</p>
              <p className={`text-[11px] font-bold mt-1 ${theme.textSecondary}`}>Por pedido aprovado</p>
            </>
          )}
        </div>

        <div className={`p-5 rounded-2xl border shadow-sm group ${theme.cardBg} ${theme.cardBorder}`}>
            <div className="flex justify-between items-start mb-2">
                <span className={`text-xs font-black px-2 py-1 rounded-md ${isDarkMode ? 'bg-blue-900/30 text-blue-400' : 'bg-blue-50 text-blue-600'}`}>Novos Clientes</span>
                <Users size={18} className={isDarkMode ? 'text-blue-500' : 'text-blue-400'}/>
            </div>
            {isInitialScopeLoading ? (
              <>
                <div className={`h-8 w-20 rounded-lg animate-pulse mb-1 ${isDarkMode ? 'bg-gray-700' : 'bg-gray-200'}`} />
                <p className={`text-[11px] font-bold mt-1 ${theme.textSecondary}`}>Sincronizando...</p>
              </>
            ) : (
              <>
                <p className={`text-2xl font-black tracking-tight ${theme.textPrimary}`}>{stats.newClients}</p>
                <p className={`text-[11px] font-bold mt-1 ${theme.textSecondary}`}>No período selecionado</p>
              </>
            )}
        </div>
      </div>

      <SalesOriginRoiCard orders={networkScopedOrders} isDarkMode={isDarkMode} />

      <div className="grid grid-cols-1 lg:grid-cols-12 gap-6 items-start">
        
        {/* Coluna 1: Operacional */}
        <div className="lg:col-span-5 flex flex-col gap-6">
            <div className={`p-6 rounded-2xl border shadow-sm flex flex-col ${theme.cardBg} ${theme.cardBorder}`}>
                <div className="mb-4">
                    <h3 className={`text-lg font-black flex items-center gap-2 ${theme.textPrimary}`}><TrendingUp size={18} className="text-emerald-500"/> Faturamento Semanal</h3>
                </div>
                <div className="w-full h-[250px]">
                {chartData.length > 0 ? (
                    <ResponsiveContainer width="100%" height="100%">
                    <AreaChart data={chartData} margin={{ top: 5, right: 0, left: -20, bottom: 0 }}>
                        <defs>
                          <linearGradient id="colorTotal" x1="0" y1="0" x2="0" y2="1">
                              <stop offset="5%" stopColor="#059669" stopOpacity={0.2}/>
                              <stop offset="35%" stopColor="#059669" stopOpacity={0.05}/>
                              <stop offset="95%" stopColor="#059669" stopOpacity={0}/>
                          </linearGradient>
                        </defs>
                        <CartesianGrid strokeDasharray="3 3" vertical={false} stroke={theme.chartGrid} />
                        <XAxis dataKey="date" axisLine={false} tickLine={false} tick={{fill: theme.chartText, fontSize: 10, fontWeight: 600}} dy={10} />
                        <YAxis axisLine={false} tickLine={false} tick={{fill: theme.chartText, fontSize: 10, fontWeight: 600}} tickFormatter={(v) => `R$${v}`} />
                        <Tooltip 
                          contentStyle={{borderRadius: '12px', border: '1px solid '+theme.chartGrid, boxShadow: '0 10px 15px -3px rgba(0, 0, 0, 0.1)', backgroundColor: theme.tooltipBg}}
                          formatter={(v: number) => [`R$ ${v.toFixed(2)}`, 'Receita']}
                        />
                        <Area type="monotone" dataKey="revenue" stroke="#059669" strokeWidth={3} fill="url(#colorTotal)" />
                    </AreaChart>
                    </ResponsiveContainer>
                ) : (
                    <div className="w-full h-full flex flex-col items-center justify-center text-gray-300">
                        <p className="font-bold text-center text-sm">Nenhum dado financeiro para o período selecionado.</p>
                    </div>
                )}
                </div>
            </div>

            <div className={`rounded-2xl border shadow-sm overflow-hidden flex flex-col ${theme.cardBg} ${theme.cardBorder}`}>
                <div className={`p-4 border-b flex justify-between items-center ${theme.cardBorder}`}>
                    <h3 className={`text-lg font-black flex items-center gap-2 ${theme.textPrimary}`}><ShoppingBag size={18} className="text-blue-500"/> Últimos Pedidos Recebidos</h3>
                    {onNavigateToOrders && (
                        <button onClick={onNavigateToOrders} className="text-xs font-bold text-brand hover:underline">Ver todos</button>
                    )}
                </div>
                <div className="overflow-x-auto">
                    <table className="w-full text-left text-sm whitespace-nowrap">
                        <thead className={`text-xs text-gray-500 bg-gray-50 uppercase font-black ${isDarkMode ? 'bg-gray-800' : ''}`}>
                            <tr>
                                <th className="px-4 py-3">ID / Data</th>
                                <th className="px-4 py-3">Cliente</th>
                                <th className="px-4 py-3">Valor</th>
                                <th className="px-4 py-3">Status</th>
                            </tr>
                        </thead>
                        <tbody className="divide-y divide-gray-100">
                            {recentOrdersList.length > 0 ? recentOrdersList.map(order => (
                                <tr key={order.id} className={`hover:bg-gray-50/50 ${isDarkMode ? 'hover:bg-gray-700/30 divide-gray-700' : ''}`}>
                                    <td className="px-4 py-3">
                                        <p className={`font-bold ${theme.textPrimary}`}>#{order.id.split('-')[0].toUpperCase()}</p>
                                        <p className="text-[10px] text-gray-400">{new Date(order.date).toLocaleDateString()} {new Date(order.date).toLocaleTimeString([], {hour: '2-digit', minute:'2-digit'})}</p>
                                    </td>
                                    <td className="px-4 py-3">
                                        <p className={`font-bold ${theme.textPrimary}`}>{order.customer?.name}</p>
                                        <p className="text-[10px] text-gray-400">{order.customer?.phone}</p>
                                    </td>
                                    <td className={`px-4 py-3 font-bold ${theme.textPrimary}`}>
                                        R$ {order.total.toFixed(2)}
                                    </td>
                                    <td className="px-4 py-3">
                                        <span className={`px-2.5 py-1 rounded-full text-[10px] font-black border ${getStatusColor(order.status, order)}`}>
                                            {getStatusText(order.status, order)}
                                        </span>
                                    </td>
                                </tr>
                            )) : (
                                <tr>
                                    <td colSpan={4} className="px-4 py-8 text-center text-sm font-bold text-gray-400">Nenhum pedido encontrado.</td>
                                </tr>
                            )}
                        </tbody>
                    </table>
                </div>
            </div>
        </div>

        {/* Coluna 2: Marketing */}
        <div className="lg:col-span-4 flex flex-col gap-6">
            <div className={`p-5 rounded-2xl border shadow-sm flex flex-col ${theme.cardBg} ${theme.cardBorder}`}>
                <div className="mb-4 flex flex-col">
                    <h3 className={`text-[13px] font-black flex items-center gap-2 uppercase tracking-wide ${theme.textPrimary}`}><Percent size={16} className="text-blue-500"/> Desempenho Promoções</h3>
                </div>

                <div className="overflow-y-auto max-h-[250px] pr-1 space-y-2">
                    {promotionStats.length > 0 ? (
                        <div className="space-y-2">
                            {promotionStats.slice(0, 5).map((stat, idx) => (
                                <div key={stat.id} className={`p-3 rounded-xl border flex items-center justify-between ${isDarkMode ? 'bg-gray-700/50 border-gray-600' : 'bg-white border-gray-100'}`}>
                                    <div className="flex items-center gap-3">
                                        <div className="w-2 h-2 rounded-full shrink-0" style={{ backgroundColor: COLORS[(idx + 2) % COLORS.length] }} />
                                        <div className="min-w-0">
                                            <h4 className={`font-bold text-xs truncate max-w-[120px] ${theme.textPrimary}`} title={stat.name}>{stat.name}</h4>
                                            <p className="text-[9px] text-gray-400 font-bold uppercase">Desc: R$ {stat.totalDiscount.toFixed(2)}</p>
                                        </div>
                                    </div>
                                    <span className={`px-2 py-1 rounded-md text-[10px] font-black shrink-0 ${isDarkMode ? 'bg-gray-600 text-gray-300' : 'bg-gray-50 text-gray-600'}`}>
                                        {stat.count} itens
                                    </span>
                                </div>
                            ))}
                        </div>
                    ) : (
                        <div className="flex flex-col items-center justify-center text-gray-400 py-8">
                            <Percent size={24} className="mb-2 opacity-20" />
                            <p className="text-xs font-bold text-center">Nenhuma promoção aplicada.</p>
                        </div>
                    )}
                </div>
            </div>

            <div className={`p-5 rounded-2xl border shadow-sm flex flex-col ${theme.cardBg} ${theme.cardBorder}`}>
                <div className="mb-4 flex flex-col">
                    <h3 className={`text-[13px] font-black flex items-center gap-2 uppercase tracking-wide ${theme.textPrimary}`}><Tag size={16} className="text-emerald-500"/> Desempenho Cupons</h3>
                </div>

                <div className="overflow-y-auto max-h-[250px] pr-1 space-y-2">
                    {couponStats.length > 0 ? (
                        <div className="space-y-2">
                            {couponStats.slice(0, 5).map((stat, idx) => (
                                <div key={stat.code} className={`p-3 rounded-xl border flex items-center justify-between ${isDarkMode ? 'bg-gray-700/50 border-gray-600' : 'bg-white border-gray-100'}`}>
                                    <div className="flex items-center gap-3">
                                        <div className="w-8 h-8 rounded-lg bg-emerald-100 text-emerald-600 flex items-center justify-center shrink-0 font-black text-xs">
                                            <Tag size={14}/>
                                        </div>
                                        <div className="min-w-0">
                                            <h4 className={`font-bold text-xs truncate max-w-[120px] ${theme.textPrimary}`} title={stat.code}>{stat.code}</h4>
                                            <p className="text-[9px] text-gray-400 font-bold uppercase">Desc: R$ {stat.totalDiscount.toFixed(2)}</p>
                                        </div>
                                    </div>
                                    <span className={`px-2 py-1 rounded-md text-[10px] font-black shrink-0 ${isDarkMode ? 'bg-gray-600 text-gray-300' : 'bg-gray-50 text-gray-600'}`}>
                                        {stat.count} usos
                                    </span>
                                </div>
                            ))}
                        </div>
                    ) : (
                        <div className="flex flex-col items-center justify-center text-gray-400 py-8">
                            <Tag size={24} className="mb-2 opacity-20" />
                            <p className="text-xs font-bold text-center">Nenhum cupom aplicado.</p>
                        </div>
                    )}
                </div>
            </div>
        </div>

        {/* Coluna 3: Alertas e Ações */}
        <div className="lg:col-span-3 flex flex-col gap-6">
            
            <div className={`p-5 rounded-2xl border shadow-sm ${theme.cardBg} ${theme.cardBorder}`}>
                <h3 className={`text-[10px] font-black mb-4 uppercase tracking-widest text-gray-400`}>Ações Rápidas</h3>
                <div className="space-y-3">
                    {onNavigateToOrders && (
                        <button onClick={onNavigateToOrders} className="w-full py-3 px-4 bg-brand hover:brightness-110 text-white rounded-xl font-bold flex items-center justify-start gap-3 transition-all active:scale-[0.98]">
                            <ShoppingBag size={18} /> Novo Pedido Balcão
                        </button>
                    )}
                    {onNavigateToProducts && (
                        <button onClick={onNavigateToProducts} className={`w-full py-3 px-4 rounded-xl font-bold flex items-center justify-start gap-3 transition-colors border-2 active:scale-[0.98] ${isDarkMode ? 'bg-gray-700 border-gray-600 text-gray-200 hover:bg-gray-600' : 'bg-gray-50 border-gray-100 text-gray-700 hover:border-gray-200'}`}>
                            <Plus size={18} className="text-emerald-500" /> Cadastrar Produto
                        </button>
                    )}
                    <a href={storeUrl} target="_blank" rel="noopener noreferrer" className={`w-full py-3 px-4 rounded-xl font-bold flex items-center justify-start gap-3 transition-colors border-2 active:scale-[0.98] ${isDarkMode ? 'bg-gray-700 border-gray-600 text-gray-200 hover:bg-gray-600' : 'bg-gray-50 border-gray-100 text-gray-700 hover:border-gray-200'}`}>
                        <Globe size={18} className="text-blue-500" /> Ver Loja Online
                    </a>
                    
                    <div className="pt-3 mt-1 border-t border-gray-100 dark:border-gray-700">
                      <StoreShareCard
                        compact
                        tenant={tenant || { id: tenantId }}
                        isDarkMode={isDarkMode}
                      />
                    </div>
                </div>
            </div>

            <StoreShareCard
              tenant={tenant || { id: tenantId }}
              isDarkMode={isDarkMode}
            />

            <div className={`p-5 rounded-2xl border shadow-sm transition-all duration-500 ${alertsGlow ? 'ring-4 ring-orange-400/50 shadow-orange-500/20' : ''} ${theme.cardBg} ${theme.cardBorder}`}>
                <div className="mb-4 flex flex-col">
                    <h3 className={`text-[13px] font-black flex items-center gap-2 uppercase tracking-wide ${theme.textPrimary}`}><AlertCircle size={16} className="text-orange-500"/> Últimos Alertas</h3>
                </div>
                {recentAlerts && recentAlerts.length > 0 ? (
                    <div className="space-y-2 max-h-[250px] overflow-y-auto">
                        {recentAlerts.map((alert, idx) => (
                            <div key={idx} className={`p-3 rounded-xl border ${isDarkMode ? 'bg-orange-900/30 border-orange-800' : 'bg-orange-50/50 border-orange-100'}`}>
                                <p className={`font-bold text-xs ${isDarkMode ? 'text-orange-300' : 'text-orange-800'}`}>{alert.title}</p>
                                <p className={`text-[10px] ${isDarkMode ? 'text-orange-400/80' : 'text-orange-600/80'} mt-1`}>{alert.message}</p>
                            </div>
                        ))}
                    </div>
                ) : (
                    <div className="flex flex-col items-center justify-center text-gray-400 py-8">
                        <CheckCircle size={24} className="mb-2 opacity-20 text-emerald-500" />
                        <p className="text-xs font-bold text-center">Nenhum alerta recente.</p>
                    </div>
                )}
            </div>

            <div className={`p-5 rounded-2xl border shadow-sm transition-all duration-500 ${searchGlow ? 'ring-4 ring-purple-400/50 shadow-purple-500/20' : ''} ${theme.cardBg} ${theme.cardBorder}`}>
                <div className="mb-4">
                    <h3 className={`text-[13px] font-black flex items-center gap-2 uppercase tracking-wide ${theme.textPrimary}`}><SearchX size={16} className="text-purple-500"/> Buscas sem resultado</h3>
                    <p className={`text-[10px] mt-1 ${theme.textSecondary}`}>O que seus clientes procuram e não encontram</p>
                </div>
                <div className="overflow-y-auto max-h-[250px] space-y-2">
                    {emptySearches.length > 0 ? (
                        <div className="space-y-2">
                            {emptySearches.map((search, idx) => (
                                <div key={idx} className={`p-3 border rounded-xl flex items-center justify-between ${isDarkMode ? 'border-gray-700 bg-gray-800/50' : 'border-gray-100 bg-gray-50/50'}`}>
                                    <span className={`text-xs font-bold ${theme.textPrimary} max-w-[150px] truncate`}>{search.term}</span>
                                    <span className={`text-[10px] font-black px-2 py-1 rounded-md ${isDarkMode ? 'bg-purple-900/30 text-purple-400' : 'bg-purple-100 text-purple-600'}`}>{search.count}x</span>
                                </div>
                            ))}
                        </div>
                    ) : (
                        <div className="flex flex-col items-center justify-center text-gray-400 py-6">
                            <CheckCircle size={24} className="mb-2 opacity-20 text-emerald-500" />
                            <p className="text-xs font-bold text-center">Nenhum registro encontrado.</p>
                        </div>
                    )}
                </div>
            </div>
            
        </div>

      </div>

      {/* Novas Seções: Top Produtos e Top Clientes */}
      <div className="grid grid-cols-1 lg:grid-cols-2 gap-6 items-start">
        {/* Top Produtos */}
        <div className={`p-6 rounded-2xl border shadow-sm flex flex-col ${theme.cardBg} ${theme.cardBorder}`}>
          <div className="mb-4">
              <h3 className={`text-lg font-black flex items-center gap-2 ${theme.textPrimary}`}><Package size={18} className="text-emerald-500"/> Top Produtos</h3>
              <p className={`text-[11px] mt-1 ${theme.textSecondary}`}>Os itens mais vendidos no período selecionado</p>
          </div>
          <div className="overflow-x-auto">
              <table className="w-full text-left text-sm whitespace-nowrap">
                  <thead className={`text-xs text-gray-500 bg-gray-50 uppercase font-black ${isDarkMode ? 'bg-gray-800' : ''}`}>
                      <tr>
                          <th className="px-4 py-3">Produto</th>
                          <th className="px-4 py-3 text-right">Qtd</th>
                          <th className="px-4 py-3 text-right">Faturamento</th>
                      </tr>
                  </thead>
                  <tbody className={`divide-y ${isDarkMode ? 'divide-gray-700' : 'divide-gray-100'}`}>
                      {topProducts.length > 0 ? topProducts.map((p, idx) => (
                          <tr key={p.id} className={`transition-colors ${isDarkMode ? 'hover:bg-gray-700/50' : 'hover:bg-gray-50'}`}>
                              <td className="px-4 py-3">
                                  <div className="flex items-center gap-2">
                                      <span className="w-5 h-5 rounded-full bg-gray-100 flex items-center justify-center text-[10px] font-black text-gray-500 shrink-0">{idx + 1}</span>
                                      <span className={`font-bold text-xs truncate max-w-[200px] ${theme.textPrimary}`} title={p.name}>{p.name}</span>
                                  </div>
                              </td>
                              <td className={`px-4 py-3 text-right font-black ${theme.textSecondary}`}>{p.quantity}</td>
                              <td className="px-4 py-3 text-right font-black text-emerald-600">R$ {p.revenue.toFixed(2)}</td>
                          </tr>
                      )) : (
                          <tr>
                              <td colSpan={3} className="px-4 py-8 text-center text-gray-400 font-bold text-xs">
                                  Nenhum produto vendido no período.
                              </td>
                          </tr>
                      )}
                  </tbody>
              </table>
          </div>
        </div>

        {/* Top Clientes */}
        <div className={`p-6 rounded-2xl border shadow-sm flex flex-col ${theme.cardBg} ${theme.cardBorder}`}>
          <div className="mb-4">
              <h3 className={`text-lg font-black flex items-center gap-2 ${theme.textPrimary}`}><Users size={18} className="text-blue-500"/> Top Clientes</h3>
              <p className={`text-[11px] mt-1 ${theme.textSecondary}`}>Os clientes que mais compraram no período selecionado</p>
          </div>
          <div className="overflow-x-auto">
              <table className="w-full text-left text-sm whitespace-nowrap">
                  <thead className={`text-xs text-gray-500 bg-gray-50 uppercase font-black ${isDarkMode ? 'bg-gray-800' : ''}`}>
                      <tr>
                          <th className="px-4 py-3">Cliente</th>
                          <th className="px-4 py-3 text-right">Pedidos</th>
                          <th className="px-4 py-3 text-right">Total Gasto</th>
                      </tr>
                  </thead>
                  <tbody className={`divide-y ${isDarkMode ? 'divide-gray-700' : 'divide-gray-100'}`}>
                      {topCustomers.length > 0 ? topCustomers.map((c, idx) => (
                          <tr key={c.id} className={`transition-colors ${isDarkMode ? 'hover:bg-gray-700/50' : 'hover:bg-gray-50'}`}>
                              <td className="px-4 py-3">
                                  <div className="flex items-center gap-2">
                                      <span className="w-5 h-5 rounded-full bg-gray-100 flex items-center justify-center text-[10px] font-black text-gray-500 shrink-0">{idx + 1}</span>
                                      <div className="flex flex-col">
                                          <span className={`font-bold text-xs truncate max-w-[150px] ${theme.textPrimary}`} title={c.name}>{c.name}</span>
                                          <span className={`text-[10px] ${theme.textSecondary}`}>{c.phone.replace(/(\d{2})(\d{4,5})(\d{4})/, '($1) $2-****')}</span>
                                      </div>
                                  </div>
                              </td>
                              <td className={`px-4 py-3 text-right font-black ${theme.textSecondary}`}>{c.ordersCount}</td>
                              <td className="px-4 py-3 text-right font-black text-blue-600">R$ {c.revenue.toFixed(2)}</td>
                          </tr>
                      )) : (
                          <tr>
                              <td colSpan={3} className="px-4 py-8 text-center text-gray-400 font-bold text-xs">
                                  Nenhum cliente comprou no período.
                              </td>
                          </tr>
                      )}
                  </tbody>
              </table>
          </div>
        </div>
      </div>
    </div>
  );
};
