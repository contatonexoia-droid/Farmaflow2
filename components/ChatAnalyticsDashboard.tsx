import React, { useState, useEffect, useCallback, useRef } from 'react';
import {
  BarChart3,
  Clock,
  TrendingUp,
  AlertTriangle,
  Bot,
  Star,
  RefreshCw,
  Settings,
  MessageSquare,
  ShoppingBag,
  Users,
  ExternalLink,
  CheckCircle2,
  X,
  Calendar,
  Award,
  Sparkles,
  Building2,
  Target,
  Filter,
  RotateCcw,
  UserCheck,
  Radio,
} from 'lucide-react';
import { toast } from 'sonner';
import { supabase } from '../services/supabase';
import {
  OverviewData,
  StoreGoalFormData,
  StoreOptionItem,
} from './analytics/types';
import { StoreGoalsModal } from './analytics/StoreGoalsModal';
import { StoresRankingSection } from './analytics/StoresRankingSection';

interface NetworkTenantOption {
  id: string;
  name: string;
  isNetworkMaster?: boolean;
  networkId?: string;
}

export interface ChatAnalyticsDeepLinkRequest {
  conversationId: string;
  storeId?: string;
  customerPhone?: string;
  requestedAt: number;
}

interface ChatAnalyticsDashboardProps {
  tenantId: string;
  tenantName?: string;
  activeStoreId?: string;
  activeStoreName?: string;
  currentUser?: {
    id?: string;
    name?: string;
    role?: string;
    email?: string;
  } | null;
  accessToken?: string;
  userRole?: string;
  isMatrixView?: boolean;
  isMatrixAdmin?: boolean;
  masterTenantId?: string;
  networkStores?: NetworkTenantOption[];
  networkTenants?: NetworkTenantOption[];
  onOpenConversation?: (request: ChatAnalyticsDeepLinkRequest) => void;
}

type PeriodPreset = 'today' | 'yesterday' | '7d' | '30d' | 'custom';

interface CsatSettingsData {
  store_id: string;
  csat_enabled: boolean;
  csat_message: string;
  csat_cooldown_days: number;
  csat_expire_hours: number;
  abandon_hours: number;
  sla_first_response_minutes: number;
  sla_alerts_enabled: boolean;
  abandon_reengage_message: string;
}

function getCurrentBrazilMonthString(): string {
  try {
    const parts = new Intl.DateTimeFormat('en-CA', {
      timeZone: 'America/Sao_Paulo',
      year: 'numeric',
      month: '2-digit',
    }).formatToParts(new Date());
    const y = parts.find((p) => p.type === 'year')?.value;
    const m = parts.find((p) => p.type === 'month')?.value;
    if (y && m) return `${y}-${m}`;
  } catch {
    // Fallback
  }
  return new Date().toISOString().slice(0, 7);
}

const DEFAULT_CSAT_TEMPLATE =
  'Olá! Você foi atendido(a) por *{{atendente}}* na *{{loja}}*. De 1 a 5, como foi seu atendimento hoje? (Responda apenas com o número)';

const DEFAULT_ABANDON_REENGAGE_TEMPLATE =
  'Olá {{cliente}}! Vi que nosso atendimento ficou em aberto por aqui. Ainda posso te ajudar com seu pedido ou orçamento na {{loja}}?';

function normalizeSettingsData(raw: any, fallbackStoreId: string): CsatSettingsData {
  return {
    store_id: String(raw?.store_id || fallbackStoreId),
    csat_enabled: Boolean(raw?.csat_enabled),
    csat_message: String(raw?.csat_message || DEFAULT_CSAT_TEMPLATE),
    csat_cooldown_days: Math.max(0, Number(raw?.csat_cooldown_days ?? 7)),
    csat_expire_hours: Math.max(1, Number(raw?.csat_expire_hours ?? 12)),
    abandon_hours: Math.max(1, Number(raw?.abandon_hours ?? 4)),
    sla_first_response_minutes: Math.max(
      1,
      Math.min(120, Number(raw?.sla_first_response_minutes ?? 5) || 5)
    ),
    sla_alerts_enabled:
      raw?.sla_alerts_enabled !== undefined ? Boolean(raw.sla_alerts_enabled) : true,
    abandon_reengage_message: String(
      raw?.abandon_reengage_message || DEFAULT_ABANDON_REENGAGE_TEMPLATE
    ),
  };
}

function formatDurationSeconds(seconds: number | null | undefined): string {
  if (seconds === null || seconds === undefined || !Number.isFinite(seconds) || seconds <= 0) {
    return '—';
  }
  const rounded = Math.round(seconds);
  if (rounded < 60) {
    return `${rounded}s`;
  }
  const mins = Math.floor(rounded / 60);
  const remSec = rounded % 60;
  if (mins < 60) {
    return remSec > 0 ? `${mins}m ${remSec}s` : `${mins}m`;
  }
  const hours = Math.floor(mins / 60);
  const remMins = mins % 60;
  return `${hours}h ${remMins}m`;
}

function formatCurrencyBRL(value: number | null | undefined): string {
  const num = Number(value) || 0;
  return num.toLocaleString('pt-BR', { style: 'currency', currency: 'BRL' });
}

function sanitizeAsciiHeaderValue(value?: string | null): string {
  return String(value ?? '')
    .replace(/[\r\n]+/g, ' ')
    .replace(/[^\x20-\x7E]/g, '')
    .trim();
}

function encodeUnicodeHeaderValue(value?: string | null): string {
  const cleaned = String(value ?? '').replace(/[\r\n]+/g, ' ').trim();
  if (!cleaned) return '';
  try {
    return encodeURIComponent(cleaned);
  } catch {
    return cleaned.replace(/[^\x20-\xFF]/g, '').trim();
  }
}

function sanitizeFetchHeaders(rawHeaders: Record<string, string>): Record<string, string> {
  const safeHeaders: Record<string, string> = {};
  for (const [key, val] of Object.entries(rawHeaders)) {
    if (val === undefined || val === null) continue;
    const cleaned = String(val)
      .replace(/[\r\n]+/g, ' ')
      .replace(/[^\x20-\xFF]/g, '')
      .trim();
    if (cleaned) {
      safeHeaders[key] = cleaned;
    }
  }
  return safeHeaders;
}

export const ChatAnalyticsDashboard: React.FC<ChatAnalyticsDashboardProps> = ({
  tenantId,
  tenantName,
  activeStoreId,
  activeStoreName,
  currentUser,
  accessToken,
  userRole,
  isMatrixView = false,
  isMatrixAdmin = false,
  masterTenantId,
  networkStores,
  networkTenants = [],
  onOpenConversation,
}) => {
  const effectiveStoreId = activeStoreId || tenantId;
  const effectiveStoreName = activeStoreName || tenantName || '';
  const effectiveMatrixFlag = Boolean(isMatrixView || isMatrixAdmin);
  const effectiveNetworkStores = React.useMemo(
    () => (networkStores && networkStores.length > 0 ? networkStores : networkTenants) || [],
    [networkStores, networkTenants]
  );

  const hasMultipleNetworkProps = Boolean(
    effectiveMatrixFlag && effectiveNetworkStores.length > 1
  );
  const [selectedStoreFilter, setSelectedStoreFilter] = useState<string>(() =>
    effectiveMatrixFlag || hasMultipleNetworkProps ? 'ALL' : effectiveStoreId
  );
  const userChangedFilterRef = useRef<boolean>(false);
  const hasInitializedMatrixDefaultRef = useRef<boolean>(
    effectiveMatrixFlag || hasMultipleNetworkProps
  );
  const activeFetchControllerRef = useRef<AbortController | null>(null);
  const latestRequestIdRef = useRef<number>(0);

  // Sincroniza filtro padrão na primeira carga de Matriz (ALL) ou loja avulsa sem nunca reverter ALL após resposta da API ou re-render
  useEffect(() => {
    if (!effectiveMatrixFlag && effectiveNetworkStores.length <= 1) {
      if (!userChangedFilterRef.current) {
        setSelectedStoreFilter(effectiveStoreId);
      }
      return;
    }

    if (
      (effectiveMatrixFlag || effectiveNetworkStores.length > 1) &&
      !userChangedFilterRef.current &&
      !hasInitializedMatrixDefaultRef.current
    ) {
      hasInitializedMatrixDefaultRef.current = true;
      setSelectedStoreFilter('ALL');
    }
  }, [effectiveMatrixFlag, effectiveNetworkStores.length, effectiveStoreId]);

  const [selectedAgentFilter, setSelectedAgentFilter] = useState<string>('ALL');
  const [selectedChannelFilter, setSelectedChannelFilter] = useState<string>('ALL');

  const [periodPreset, setPeriodPreset] = useState<PeriodPreset>('7d');
  const [customFrom, setCustomFrom] = useState<string>(() => {
    const d = new Date(Date.now() - 7 * 24 * 60 * 60 * 1000);
    return d.toISOString().slice(0, 10);
  });
  const [customTo, setCustomTo] = useState<string>(() => new Date().toISOString().slice(0, 10));

  const [overview, setOverview] = useState<OverviewData | null>(null);
  const [isLoading, setIsLoading] = useState<boolean>(true);
  const [errorMsg, setErrorMsg] = useState<string | null>(null);

  const [isSettingsOpen, setIsSettingsOpen] = useState<boolean>(false);
  const [settingsTargetStoreId, setSettingsTargetStoreId] = useState<string>(effectiveStoreId);
  const [isLoadingUnitSettings, setIsLoadingUnitSettings] = useState<boolean>(false);
  const [settings, setSettings] = useState<CsatSettingsData>(() =>
    normalizeSettingsData({}, effectiveStoreId)
  );
  const [isSavingSettings, setIsSavingSettings] = useState<boolean>(false);

  const [isGoalsModalOpen, setIsGoalsModalOpen] = useState<boolean>(false);
  const [goalsTargetStoreId, setGoalsTargetStoreId] = useState<string>(effectiveStoreId);
  const [goalsMonthRef, setGoalsMonthRef] = useState<string>(() => getCurrentBrazilMonthString());
  const [isLoadingGoal, setIsLoadingGoal] = useState<boolean>(false);
  const [isSavingGoal, setIsSavingGoal] = useState<boolean>(false);
  const [goalForm, setGoalForm] = useState<StoreGoalFormData>(() => ({
    store_id: effectiveStoreId,
    month_ref: getCurrentBrazilMonthString(),
    target_revenue: 0,
    target_conversion_rate: 30,
    target_first_response_minutes: 5,
    target_csat: 4.5,
    chats_per_agent_hour: 8,
  }));

  const effectiveRole = userRole || currentUser?.role || '';

  const buildAuthHeaders = useCallback(async () => {
    const safeTenantId = sanitizeAsciiHeaderValue(effectiveStoreId) || 'default';
    const headers: Record<string, string> = {
      'Content-Type': 'application/json',
      'x-tenant-id': safeTenantId,
    };
    const safeUserId = sanitizeAsciiHeaderValue(currentUser?.id);
    const safeUserEmail = sanitizeAsciiHeaderValue(currentUser?.email);
    const safeRole = sanitizeAsciiHeaderValue(effectiveRole);
    const safeMasterTenantId = sanitizeAsciiHeaderValue(masterTenantId);
    const encodedStoreName = encodeUnicodeHeaderValue(effectiveStoreName);

    if (safeUserId) headers['x-user-id'] = safeUserId;
    if (safeUserEmail) headers['x-user-email'] = safeUserEmail;
    if (safeRole) headers['x-user-role'] = safeRole;
    if (effectiveMatrixFlag) headers['x-is-matrix-admin'] = 'true';
    if (safeMasterTenantId) headers['x-master-tenant-id'] = safeMasterTenantId;
    if (encodedStoreName) headers['x-tenant-name'] = encodedStoreName;

    try {
      const { data: sessionData } = await supabase.auth.getSession();
      const supaSession = sessionData?.session;
      const safeToken = sanitizeAsciiHeaderValue(supaSession?.access_token || accessToken);
      if (safeToken) {
        headers['Authorization'] = `Bearer ${safeToken}`;
      }
      if (!headers['x-user-id'] && supaSession?.user?.id) {
        const supaUid = sanitizeAsciiHeaderValue(supaSession.user.id);
        if (supaUid) headers['x-user-id'] = supaUid;
      }
      if (!headers['x-user-email'] && supaSession?.user?.email) {
        const supaEmail = sanitizeAsciiHeaderValue(supaSession.user.email);
        if (supaEmail) headers['x-user-email'] = supaEmail;
      }
    } catch {
      const safeFallbackToken = sanitizeAsciiHeaderValue(accessToken);
      if (safeFallbackToken) {
        headers['Authorization'] = `Bearer ${safeFallbackToken}`;
      }
    }
    return sanitizeFetchHeaders(headers);
  }, [
    effectiveStoreId,
    effectiveStoreName,
    currentUser?.id,
    currentUser?.email,
    accessToken,
    effectiveRole,
    effectiveMatrixFlag,
    masterTenantId,
  ]);

  const computeDateRangeIso = useCallback((): { fromIso: string; toIso: string } => {
    const now = new Date();
    const start = new Date(now);
    const end = new Date(now);

    if (periodPreset === 'today') {
      start.setHours(0, 0, 0, 0);
      return { fromIso: start.toISOString(), toIso: end.toISOString() };
    }
    if (periodPreset === 'yesterday') {
      start.setDate(start.getDate() - 1);
      start.setHours(0, 0, 0, 0);
      end.setDate(end.getDate() - 1);
      end.setHours(23, 59, 59, 999);
      return { fromIso: start.toISOString(), toIso: end.toISOString() };
    }
    if (periodPreset === '30d') {
      start.setDate(start.getDate() - 30);
      start.setHours(0, 0, 0, 0);
      return { fromIso: start.toISOString(), toIso: end.toISOString() };
    }
    if (periodPreset === 'custom' && customFrom && customTo) {
      const f = new Date(`${customFrom}T00:00:00`);
      const t = new Date(`${customTo}T23:59:59.999`);
      if (!Number.isNaN(f.getTime()) && !Number.isNaN(t.getTime())) {
        return { fromIso: f.toISOString(), toIso: t.toISOString() };
      }
    }
    // Padrão: últimos 7 dias
    start.setDate(start.getDate() - 7);
    start.setHours(0, 0, 0, 0);
    return { fromIso: start.toISOString(), toIso: end.toISOString() };
  }, [periodPreset, customFrom, customTo]);

  const fetchUnitSettings = useCallback(
    async (unitStoreId: string) => {
      if (!unitStoreId || unitStoreId === 'ALL') return;
      setIsLoadingUnitSettings(true);
      try {
        const headers = await buildAuthHeaders();
        const qs = new URLSearchParams({
          storeId: unitStoreId,
          baseStoreId: effectiveStoreId,
        });
        const res = await fetch(`/api/v1/chat-analytics/settings?${qs.toString()}`, {
          headers,
        });
        if (res.ok) {
          const json = await res.json().catch(() => ({}));
          if (json?.data) {
            setSettings(normalizeSettingsData(json.data, unitStoreId));
          }
        }
      } catch {
        // Ignore
      } finally {
        setIsLoadingUnitSettings(false);
      }
    },
    [effectiveStoreId, buildAuthHeaders]
  );

  const fetchDashboardData = useCallback(async () => {
    if (!effectiveStoreId) return;

    if (activeFetchControllerRef.current) {
      activeFetchControllerRef.current.abort();
    }
    const controller = new AbortController();
    activeFetchControllerRef.current = controller;
    const reqId = ++latestRequestIdRef.current;

    setIsLoading(true);
    setErrorMsg(null);
    try {
      const headers = await buildAuthHeaders();
      if (controller.signal.aborted || reqId !== latestRequestIdRef.current) return;

      const { fromIso, toIso } = computeDateRangeIso();
      const targetFilter = selectedStoreFilter || effectiveStoreId;
      const qs = new URLSearchParams({
        storeId: targetFilter,
        baseStoreId: effectiveStoreId,
        from: fromIso,
        to: toIso,
      });
      if (targetFilter === 'ALL') {
        qs.set('scope', 'all');
      }
      if (selectedAgentFilter && selectedAgentFilter !== 'ALL') {
        qs.set('agentId', selectedAgentFilter);
      }
      if (selectedChannelFilter && selectedChannelFilter !== 'ALL') {
        qs.set('channel', selectedChannelFilter);
      }

      const singleSettingsStoreId = targetFilter !== 'ALL' ? targetFilter : effectiveStoreId;
      const settingsQs = new URLSearchParams({
        storeId: singleSettingsStoreId,
        baseStoreId: effectiveStoreId,
      });

      const [overviewRes, settingsRes] = await Promise.all([
        fetch(`/api/v1/chat-analytics/overview?${qs.toString()}`, {
          headers,
          signal: controller.signal,
        }),
        fetch(`/api/v1/chat-analytics/settings?${settingsQs.toString()}`, {
          headers,
          signal: controller.signal,
        }),
      ]);

      if (controller.signal.aborted || reqId !== latestRequestIdRef.current) return;

      const overviewJson = await overviewRes.json().catch(() => ({}));
      if (controller.signal.aborted || reqId !== latestRequestIdRef.current) return;

      if (!overviewRes.ok || !overviewJson?.data) {
        throw new Error(overviewJson?.error || 'Não foi possível carregar os indicadores do chat.');
      }
      setOverview(overviewJson.data);

      if (settingsRes.ok) {
        const settingsJson = await settingsRes.json().catch(() => ({}));
        if (!controller.signal.aborted && reqId === latestRequestIdRef.current && settingsJson?.data) {
          setSettings(normalizeSettingsData(settingsJson.data, singleSettingsStoreId));
        }
      }
    } catch (err: any) {
      if (err?.name === 'AbortError' || reqId !== latestRequestIdRef.current) return;
      setErrorMsg(err?.message || 'Erro ao carregar indicadores.');
    } finally {
      if (reqId === latestRequestIdRef.current) {
        setIsLoading(false);
      }
    }
  }, [
    effectiveStoreId,
    selectedStoreFilter,
    selectedAgentFilter,
    selectedChannelFilter,
    buildAuthHeaders,
    computeDateRangeIso,
  ]);

  useEffect(() => {
    void fetchDashboardData();
    return () => {
      activeFetchControllerRef.current?.abort();
    };
  }, [fetchDashboardData]);

  // Lista de unidades disponíveis para o seletor (exclusivo para Matriz)
  const effectiveIsNetworkCapable = Boolean(
    overview?.isNetworkCapable || (effectiveMatrixFlag && effectiveNetworkStores.length > 1)
  );

  const availableStoresList: StoreOptionItem[] = React.useMemo(() => {
    const isGenericLabel = (name?: string | null) => {
      const clean = String(name || '').trim().toLowerCase();
      return !clean || clean === 'unidade' || clean === 'loja';
    };

    if (overview?.availableStores && overview.availableStores.length > 1) {
      return overview.availableStores;
    }
    if (effectiveMatrixFlag && effectiveNetworkStores.length > 1) {
      return effectiveNetworkStores.map((t) => ({
        id: t.id,
        name: t.name,
        isMatrix: Boolean(t.isNetworkMaster),
      }));
    }
    if (overview?.availableStores && overview.availableStores.length === 1) {
      const single = overview.availableStores[0];
      return [
        {
          ...single,
          name:
            isGenericLabel(single.name) && effectiveStoreName
              ? effectiveStoreName
              : single.name,
        },
      ];
    }
    if (effectiveMatrixFlag && effectiveNetworkStores.length > 0) {
      return effectiveNetworkStores.map((t) => ({
        id: t.id,
        name: t.name,
        isMatrix: Boolean(t.isNetworkMaster),
      }));
    }
    return [{ id: effectiveStoreId, name: effectiveStoreName || 'Loja', isMatrix: false }];
  }, [
    overview?.availableStores,
    effectiveMatrixFlag,
    effectiveNetworkStores,
    effectiveStoreId,
    effectiveStoreName,
  ]);

  const handleSelectStoreFilter = (newStoreId: string) => {
    userChangedFilterRef.current = true;
    setSelectedStoreFilter(newStoreId);
    setSelectedAgentFilter('ALL');
  };

  const handleClearCrossFilters = () => {
    setSelectedAgentFilter('ALL');
    setSelectedChannelFilter('ALL');
    if (effectiveIsNetworkCapable && availableStoresList.length > 1) {
      userChangedFilterRef.current = true;
      setSelectedStoreFilter('ALL');
    }
  };

  const fetchUnitGoal = useCallback(
    async (unitStoreId: string, month: string) => {
      if (!unitStoreId || unitStoreId === 'ALL') return;
      setIsLoadingGoal(true);
      try {
        const headers = await buildAuthHeaders();
        const qs = new URLSearchParams({
          storeId: unitStoreId,
          baseStoreId: effectiveStoreId,
          month,
        });
        const res = await fetch(`/api/v1/chat-analytics/goals?${qs.toString()}`, {
          headers,
        });
        if (res.ok) {
          const json = await res.json().catch(() => ({}));
          if (json?.data) {
            setGoalForm({
              store_id: json.data.store_id || unitStoreId,
              month_ref: json.data.month_ref || month,
              target_revenue: Number(json.data.target_revenue ?? 0),
              target_conversion_rate: Number(json.data.target_conversion_rate ?? 30),
              target_first_response_minutes: Number(
                json.data.target_first_response_minutes ?? 5
              ),
              target_csat: Number(json.data.target_csat ?? 4.5),
              chats_per_agent_hour: Number(json.data.chats_per_agent_hour ?? 8),
              hasGoal: Boolean(json.data.hasGoal),
            });
          }
        }
      } catch {
        // Ignore
      } finally {
        setIsLoadingGoal(false);
      }
    },
    [effectiveStoreId, buildAuthHeaders]
  );

  const handleOpenGoalsModal = (explicitStoreId?: string) => {
    const defaultUnitId =
      explicitStoreId && explicitStoreId !== 'ALL'
        ? explicitStoreId
        : selectedStoreFilter !== 'ALL'
          ? selectedStoreFilter
          : availableStoresList[0]?.id || effectiveStoreId;
    const defaultMonth = overview?.goalMonthRef || getCurrentBrazilMonthString();
    setGoalsTargetStoreId(defaultUnitId);
    setGoalsMonthRef(defaultMonth);
    setIsGoalsModalOpen(true);
    void fetchUnitGoal(defaultUnitId, defaultMonth);
  };

  const handleChangeGoalsTargetStore = (newUnitId: string) => {
    setGoalsTargetStoreId(newUnitId);
    void fetchUnitGoal(newUnitId, goalsMonthRef);
  };

  const handleChangeGoalsMonth = (newMonth: string) => {
    setGoalsMonthRef(newMonth);
    void fetchUnitGoal(goalsTargetStoreId, newMonth);
  };

  const handleSaveGoal = async (e: React.FormEvent) => {
    e.preventDefault();
    const targetUnit =
      effectiveIsNetworkCapable && goalsTargetStoreId && goalsTargetStoreId !== 'ALL'
        ? goalsTargetStoreId
        : selectedStoreFilter !== 'ALL'
          ? selectedStoreFilter
          : effectiveStoreId;

    setIsSavingGoal(true);
    try {
      const headers = await buildAuthHeaders();
      const res = await fetch('/api/v1/chat-analytics/goals', {
        method: 'PUT',
        headers,
        body: JSON.stringify({
          storeId: targetUnit,
          baseStoreId: effectiveStoreId,
          month_ref: goalsMonthRef,
          target_revenue: goalForm.target_revenue,
          target_conversion_rate: goalForm.target_conversion_rate,
          target_first_response_minutes: goalForm.target_first_response_minutes,
          target_csat: goalForm.target_csat,
          chats_per_agent_hour: goalForm.chats_per_agent_hour,
        }),
      });
      const json = await res.json().catch(() => ({}));
      if (!res.ok) {
        throw new Error(json?.error || 'Erro ao salvar metas mensais.');
      }
      const unitObj = availableStoresList.find((s) => s.id === targetUnit);
      toast.success(
        unitObj && effectiveIsNetworkCapable
          ? `Metas de ${goalsMonthRef} salvas para ${unitObj.name}!`
          : `Metas de ${goalsMonthRef} salvas com sucesso!`
      );
      setIsGoalsModalOpen(false);
      void fetchDashboardData();
    } catch (err: any) {
      toast.error(err?.message || 'Falha ao salvar metas mensais.');
    } finally {
      setIsSavingGoal(false);
    }
  };

  const handleOpenSettingsModal = () => {
    const defaultUnitId =
      selectedStoreFilter !== 'ALL'
        ? selectedStoreFilter
        : availableStoresList[0]?.id || effectiveStoreId;
    setSettingsTargetStoreId(defaultUnitId);
    setIsSettingsOpen(true);
    void fetchUnitSettings(defaultUnitId);
  };

  const handleChangeSettingsTargetStore = (newUnitId: string) => {
    setSettingsTargetStoreId(newUnitId);
    void fetchUnitSettings(newUnitId);
  };

  const handleSaveSettings = async (e: React.FormEvent) => {
    e.preventDefault();
    const targetUnit =
      effectiveIsNetworkCapable && settingsTargetStoreId && settingsTargetStoreId !== 'ALL'
        ? settingsTargetStoreId
        : selectedStoreFilter !== 'ALL'
          ? selectedStoreFilter
          : effectiveStoreId;

    setIsSavingSettings(true);
    try {
      const headers = await buildAuthHeaders();
      const res = await fetch('/api/v1/chat-analytics/settings', {
        method: 'PUT',
        headers,
        body: JSON.stringify({
          ...settings,
          storeId: targetUnit,
          baseStoreId: effectiveStoreId,
        }),
      });
      const json = await res.json().catch(() => ({}));
      if (!res.ok) {
        throw new Error(json?.error || 'Erro ao salvar configurações.');
      }
      if (json?.data) {
        setSettings(normalizeSettingsData(json.data, targetUnit));
      }
      const unitObj = availableStoresList.find((s) => s.id === targetUnit);
      toast.success(
        unitObj && effectiveIsNetworkCapable
          ? `Configurações de CSAT salvas para ${unitObj.name}!`
          : 'Configurações de pesquisa CSAT salvas com sucesso!'
      );
      setIsSettingsOpen(false);
      void fetchDashboardData();
    } catch (err: any) {
      toast.error(err?.message || 'Falha ao salvar configurações de CSAT.');
    } finally {
      setIsSavingSettings(false);
    }
  };

  const handleJumpToConversation = (
    conversationId: string,
    itemStoreId?: string,
    customerPhone?: string
  ) => {
    const cleanConvId = String(conversationId || '').trim();
    if (!cleanConvId) return;
    const resolvedStoreId =
      itemStoreId || (selectedStoreFilter !== 'ALL' ? selectedStoreFilter : effectiveStoreId);
    const cleanPhone = String(customerPhone || '').trim();
    const payload: ChatAnalyticsDeepLinkRequest = {
      conversationId: cleanConvId,
      storeId: resolvedStoreId,
      ...(cleanPhone ? { customerPhone: cleanPhone } : {}),
      requestedAt: Date.now(),
    };
    try {
      sessionStorage.setItem('ff_open_chat_conv_id', cleanConvId);
      sessionStorage.setItem('ff_open_chat_deep_link', JSON.stringify(payload));
    } catch {
      // Ignore
    }
    if (onOpenConversation) {
      onOpenConversation(payload);
    }
  };

  const isConsolidated = selectedStoreFilter === 'ALL' && effectiveIsNetworkCapable;
  const isOverviewSyncedWithScope =
    overview !== null && Boolean(overview.isConsolidatedView) === isConsolidated;

  const selectedUnitName = React.useMemo(() => {
    const isGenericLabel = (val?: string | null) => {
      const clean = String(val || '').trim().toLowerCase();
      return !clean || clean === 'unidade' || clean === 'loja';
    };

    if (isConsolidated) {
      if (
        isOverviewSyncedWithScope &&
        overview?.activeScopeLabel &&
        !isGenericLabel(overview.activeScopeLabel)
      ) {
        return overview.activeScopeLabel;
      }
      return `Visão consolidada da rede • ${availableStoresList.length} unidades`;
    }
    const found = availableStoresList.find((s) => s.id === selectedStoreFilter);
    if (found?.name && !isGenericLabel(found.name)) {
      return found.name;
    }
    if (
      isOverviewSyncedWithScope &&
      overview?.activeScopeLabel &&
      !isGenericLabel(overview.activeScopeLabel)
    ) {
      return overview.activeScopeLabel;
    }
    return effectiveStoreName || '';
  }, [
    isConsolidated,
    isOverviewSyncedWithScope,
    overview?.activeScopeLabel,
    availableStoresList,
    selectedStoreFilter,
    effectiveStoreName,
  ]);

  const kpis = overview?.kpis;
  const maxHourlyCount = Math.max(
    1,
    ...(overview?.hourlyDistribution?.map((h) => h.count) || [1])
  );

  const reasonColorClass = (reason: string): string => {
    switch (reason) {
      case 'venda_fechada':
        return 'bg-emerald-500';
      case 'retirada_loja':
        return 'bg-teal-500';
      case 'cliente_parou_responder':
        return 'bg-amber-500';
      case 'falta_estoque':
        return 'bg-rose-500';
      case 'preco_frete':
        return 'bg-orange-500';
      case 'duvida_informacao':
        return 'bg-blue-500';
      default:
        return 'bg-slate-400';
    }
  };

  const csatActiveStoresCount = isOverviewSyncedWithScope
    ? (overview?.networkCsatSummary?.activeStoresCount ?? 0)
    : 0;
  const csatTotalStoresCount = isOverviewSyncedWithScope
    ? (overview?.networkCsatSummary?.totalStoresCount ?? availableStoresList.length)
    : availableStoresList.length;

  const availableAgentsList = overview?.availableAgents || [];
  const availableChannelsList = overview?.availableChannels?.length
    ? overview.availableChannels
    : [
        { value: 'whatsapp_human', label: 'WhatsApp Humano', count: 0 },
        { value: 'whatsapp_ai', label: 'Só IA', count: 0 },
        { value: 'whatsapp_catalog', label: 'Catálogo / Loja', count: 0 },
      ];
  const hasAnyActiveFilter =
    selectedAgentFilter !== 'ALL' ||
    selectedChannelFilter !== 'ALL' ||
    (effectiveIsNetworkCapable && availableStoresList.length > 1 && selectedStoreFilter !== 'ALL');
  const anomalyAlert = overview?.volumeAnomalyAlert;
  const staffing = overview?.staffingRecommendation;
  const rankingList =
    overview?.storesRanking && overview.storesRanking.length > 0
      ? overview.storesRanking
      : overview?.storesComparison || [];

  return (
    <div className="space-y-6 pb-10">
      {/* Cabeçalho e Filtros */}
      <div className="bg-white rounded-2xl border border-slate-200 p-5 shadow-xs space-y-4">
        <div className="flex flex-col lg:flex-row lg:items-center lg:justify-between gap-4">
          <div>
            <div className="flex items-center gap-2.5">
              <div className="w-10 h-10 rounded-xl bg-emerald-50 border border-emerald-100 flex items-center justify-center text-emerald-600">
                <BarChart3 className="w-5 h-5" />
              </div>
              <div>
                <div className="flex items-center gap-2 flex-wrap">
                  <h1 className="text-xl font-black text-slate-900 tracking-tight">
                    Indicadores da Central de Chat
                  </h1>
                  {isConsolidated && (
                    <span className="px-2 py-0.5 rounded-full bg-emerald-50 border border-emerald-200 text-emerald-700 text-[11px] font-black uppercase tracking-wide">
                      Rede Consolidada
                    </span>
                  )}
                </div>
                <p className="text-xs text-slate-500">
                  Desempenho de atendimento, conversão em vendas, motivos de perda e satisfação CSAT
                  {selectedUnitName ? (
                    <strong className="text-slate-700 font-bold"> • {selectedUnitName}</strong>
                  ) : (
                    ''
                  )}
                </p>
              </div>
            </div>
          </div>

          <div className="flex flex-wrap items-center gap-2">
            {/* Seletor de Período */}
            <div className="inline-flex items-center bg-slate-100 p-1 rounded-xl border border-slate-200">
              {(
                [
                  { id: 'today', label: 'Hoje' },
                  { id: 'yesterday', label: 'Ontem' },
                  { id: '7d', label: '7 dias' },
                  { id: '30d', label: '30 dias' },
                  { id: 'custom', label: 'Personalizado' },
                ] as Array<{ id: PeriodPreset; label: string }>
              ).map((p) => (
                <button
                  key={p.id}
                  type="button"
                  onClick={() => setPeriodPreset(p.id)}
                  className={`px-3 py-1.5 rounded-lg text-xs font-bold transition-all cursor-pointer ${
                    periodPreset === p.id
                      ? 'bg-white text-emerald-700 shadow-2xs'
                      : 'text-slate-600 hover:text-slate-900'
                  }`}
                >
                  {p.label}
                </button>
              ))}
            </div>

            {periodPreset === 'custom' && (
              <div className="flex items-center gap-1.5 bg-slate-50 border border-slate-200 rounded-xl px-2.5 py-1">
                <Calendar className="w-3.5 h-3.5 text-slate-400" />
                <input
                  type="date"
                  value={customFrom}
                  onChange={(e) => setCustomFrom(e.target.value)}
                  className="text-xs font-semibold text-slate-700 bg-transparent focus:outline-none"
                />
                <span className="text-xs text-slate-400">até</span>
                <input
                  type="date"
                  value={customTo}
                  onChange={(e) => setCustomTo(e.target.value)}
                  className="text-xs font-semibold text-slate-700 bg-transparent focus:outline-none"
                />
              </div>
            )}

            <button
              type="button"
              onClick={() => void fetchDashboardData()}
              disabled={isLoading}
              className="px-3 py-2 rounded-xl border border-slate-200 bg-white hover:bg-slate-50 text-slate-700 text-xs font-bold flex items-center gap-1.5 transition-colors cursor-pointer disabled:opacity-50"
            >
              <RefreshCw className={`w-3.5 h-3.5 ${isLoading ? 'animate-spin' : ''}`} />
              <span>Atualizar</span>
            </button>

            <button
              type="button"
              onClick={() => handleOpenGoalsModal()}
              className="px-3 py-2 rounded-xl border border-emerald-200 bg-emerald-50 hover:bg-emerald-100 text-emerald-800 text-xs font-bold flex items-center gap-1.5 transition-colors cursor-pointer"
            >
              <Target className="w-3.5 h-3.5" />
              <span>Metas Mensais</span>
            </button>

            <button
              type="button"
              onClick={handleOpenSettingsModal}
              className="px-3.5 py-2 rounded-xl bg-slate-900 hover:bg-slate-800 text-white text-xs font-bold flex items-center gap-2 transition-colors cursor-pointer shadow-2xs"
            >
              <Settings className="w-3.5 h-3.5" />
              <span>Configurar CSAT</span>
              {isConsolidated ? (
                <span
                  className={`px-1.5 py-0.5 rounded-full text-[10px] font-black uppercase ${
                    csatActiveStoresCount > 0
                      ? 'bg-emerald-500/20 text-emerald-300 border border-emerald-400/30'
                      : 'bg-slate-700 text-slate-300'
                  }`}
                >
                  {csatActiveStoresCount}/{csatTotalStoresCount} ativas
                </span>
              ) : (
                <span
                  className={`px-1.5 py-0.5 rounded-full text-[10px] font-black uppercase ${
                    settings.csat_enabled
                      ? 'bg-emerald-500/20 text-emerald-300 border border-emerald-400/30'
                      : 'bg-slate-700 text-slate-300'
                  }`}
                >
                  {settings.csat_enabled ? 'Ativo' : 'Inativo'}
                </span>
              )}
            </button>
          </div>
        </div>

        {/* Barra de Filtros Cruzados: Unidade (Matriz) + Atendente + Canal */}
        <div className="pt-3 border-t border-slate-100 flex flex-wrap items-center gap-2.5">
          <div className="flex items-center gap-1.5 text-[11px] font-black uppercase tracking-wider text-slate-400 mr-1">
            <Filter className="w-3.5 h-3.5" />
            <span>Filtros:</span>
          </div>

          {effectiveIsNetworkCapable && availableStoresList.length > 1 && (
            <div className="relative flex items-center">
              <Building2 className="w-3.5 h-3.5 text-emerald-600 absolute left-3 pointer-events-none" />
              <select
                value={selectedStoreFilter}
                onChange={(e) => handleSelectStoreFilter(e.target.value)}
                aria-label="Filtrar por unidade da rede"
                className="pl-8 pr-7 py-2 rounded-xl border border-emerald-200 bg-emerald-50/60 hover:bg-emerald-50 text-slate-800 text-xs font-extrabold focus:outline-none focus:ring-2 focus:ring-emerald-500 cursor-pointer transition-colors"
              >
                <option value="ALL">
                  Todas as lojas da rede ({availableStoresList.length} unidades)
                </option>
                {availableStoresList.map((store) => (
                  <option key={store.id} value={store.id}>
                    {store.name}
                    {store.isMatrix ? ' (Matriz)' : ''}
                  </option>
                ))}
              </select>
            </div>
          )}

          {/* Seletor de Atendente */}
          <div className="relative flex items-center">
            <UserCheck className="w-3.5 h-3.5 text-slate-500 absolute left-3 pointer-events-none" />
            <select
              value={selectedAgentFilter}
              onChange={(e) => setSelectedAgentFilter(e.target.value)}
              aria-label="Filtrar por atendente"
              className={`pl-8 pr-7 py-2 rounded-xl border text-xs font-bold focus:outline-none focus:ring-2 focus:ring-emerald-500 cursor-pointer transition-colors ${
                selectedAgentFilter !== 'ALL'
                  ? 'border-blue-300 bg-blue-50 text-blue-900'
                  : 'border-slate-200 bg-slate-50 hover:bg-slate-100 text-slate-700'
              }`}
            >
              <option value="ALL">
                Todos os atendentes ({availableAgentsList.length})
              </option>
              {availableAgentsList.map((ag) => (
                <option key={ag.id} value={ag.id}>
                  {ag.name}
                  {isConsolidated && ag.storeName ? ` • ${ag.storeName}` : ''}
                </option>
              ))}
            </select>
          </div>

          {/* Seletor de Canal */}
          <div className="relative flex items-center">
            <Radio className="w-3.5 h-3.5 text-slate-500 absolute left-3 pointer-events-none" />
            <select
              value={selectedChannelFilter}
              onChange={(e) => setSelectedChannelFilter(e.target.value)}
              aria-label="Filtrar por canal"
              className={`pl-8 pr-7 py-2 rounded-xl border text-xs font-bold focus:outline-none focus:ring-2 focus:ring-emerald-500 cursor-pointer transition-colors ${
                selectedChannelFilter !== 'ALL'
                  ? 'border-purple-300 bg-purple-50 text-purple-900'
                  : 'border-slate-200 bg-slate-50 hover:bg-slate-100 text-slate-700'
              }`}
            >
              <option value="ALL">Todos os canais</option>
              {availableChannelsList.map((ch) => (
                <option key={ch.value} value={ch.value}>
                  {ch.label} ({ch.count})
                </option>
              ))}
            </select>
          </div>

          {hasAnyActiveFilter && (
            <button
              type="button"
              onClick={handleClearCrossFilters}
              className="px-2.5 py-1.5 rounded-xl border border-slate-200 bg-white hover:bg-slate-100 text-slate-600 text-xs font-bold flex items-center gap-1 cursor-pointer transition-colors"
            >
              <RotateCcw className="w-3 h-3" />
              <span>Limpar filtros</span>
            </button>
          )}
        </div>
      </div>

      {/* Banner de Alerta de Volume Acima do Normal Hoje */}
      {anomalyAlert?.isAboveNormal && (
        <div className="rounded-2xl border border-amber-300 bg-gradient-to-r from-amber-50 via-orange-50 to-amber-50 p-4 shadow-xs flex flex-col sm:flex-row sm:items-center sm:justify-between gap-3">
          <div className="flex items-start gap-3">
            <div className="w-10 h-10 rounded-xl bg-amber-500 text-white flex items-center justify-center shrink-0 shadow-2xs">
              <AlertTriangle className="w-5 h-5" />
            </div>
            <div>
              <div className="flex items-center gap-2 flex-wrap">
                <span className="text-xs font-black uppercase tracking-wider text-amber-800">
                  Alerta de Pico de Atendimento Hoje
                </span>
                <span className="px-2 py-0.5 rounded-full bg-amber-200/70 text-amber-900 text-[10px] font-black">
                  {anomalyAlert.currentHourRange} • Horário de Brasília
                </span>
              </div>
              <p className="text-xs sm:text-sm font-bold text-slate-800 mt-0.5">
                Movimento hoje está{' '}
                <span className="text-orange-700 font-black">
                  +{anomalyAlert.percentAbove}% acima do normal
                </span>{' '}
                para este horário ({anomalyAlert.currentTodayCount} conversas vs. média de{' '}
                {anomalyAlert.baselineAvgCount}). Recomendação: reforçar o balcão com{' '}
                <span className="text-orange-700 font-black">
                  +{anomalyAlert.suggestedExtraAgents} atendente(s)
                </span>
                .
              </p>
            </div>
          </div>
        </div>
      )}

      {errorMsg && (
        <div className="bg-rose-50 border border-rose-200 text-rose-700 rounded-2xl p-4 flex items-center justify-between">
          <div className="flex items-center gap-2 text-sm font-bold">
            <AlertTriangle className="w-4 h-4 shrink-0" />
            <span>{errorMsg}</span>
          </div>
          <button
            type="button"
            onClick={() => void fetchDashboardData()}
            className="px-3 py-1.5 rounded-lg bg-rose-600 text-white text-xs font-bold hover:bg-rose-700 cursor-pointer"
          >
            Tentar novamente
          </button>
        </div>
      )}

      {/* 6 Cards Principais de KPIs */}
      <div className="grid grid-cols-1 sm:grid-cols-2 xl:grid-cols-3 gap-4">
        {/* KPI 1: Volume de Conversas */}
        <div className="bg-white rounded-2xl border border-slate-200 p-5 shadow-xs">
          <div className="flex items-center justify-between mb-3">
            <span className="text-xs font-bold uppercase tracking-wider text-slate-400">
              Volume de Conversas
            </span>
            <div className="w-9 h-9 rounded-xl bg-blue-50 text-blue-600 flex items-center justify-center">
              <MessageSquare className="w-4 h-4" />
            </div>
          </div>
          <div className="text-3xl font-black text-slate-900">
            {isLoading ? '...' : kpis?.totalConversations ?? 0}
          </div>
          <div className="mt-2 flex items-center gap-3 text-xs font-semibold text-slate-500">
            <span className="text-emerald-600 font-bold">
              {kpis?.closedConversations ?? 0} finalizadas
            </span>
            <span>•</span>
            <span className="text-amber-600 font-bold">
              {kpis?.openConversations ?? 0} em aberto
            </span>
          </div>
        </div>

        {/* KPI 2: Tempo de 1ª Resposta Humana */}
        <div className="bg-white rounded-2xl border border-slate-200 p-5 shadow-xs">
          <div className="flex items-center justify-between mb-3">
            <span className="text-xs font-bold uppercase tracking-wider text-slate-400">
              1ª Resposta Humana
            </span>
            <div className="w-9 h-9 rounded-xl bg-indigo-50 text-indigo-600 flex items-center justify-center">
              <Clock className="w-4 h-4" />
            </div>
          </div>
          <div className="text-3xl font-black text-slate-900">
            {isLoading ? '...' : formatDurationSeconds(kpis?.avgFirstResponseSeconds)}
          </div>
          <p className="mt-2 text-xs text-slate-500">
            Tempo médio real até o balconista responder (ignora mensagens da IA)
          </p>
        </div>

        {/* KPI 3: Taxa de Conversão e Receita */}
        <div className="bg-white rounded-2xl border border-slate-200 p-5 shadow-xs">
          <div className="flex items-center justify-between mb-3">
            <span className="text-xs font-bold uppercase tracking-wider text-slate-400">
              Conversão & Receita no Chat
            </span>
            <div className="w-9 h-9 rounded-xl bg-emerald-50 text-emerald-600 flex items-center justify-center">
              <ShoppingBag className="w-4 h-4" />
            </div>
          </div>
          <div className="flex items-baseline gap-2.5">
            <span className="text-3xl font-black text-emerald-600">
              {isLoading ? '...' : `${kpis?.conversionRate ?? 0}%`}
            </span>
            <span className="text-sm font-extrabold text-slate-700">
              {isLoading ? '' : formatCurrencyBRL(kpis?.revenueGenerated)}
            </span>
          </div>
          <p className="mt-2 text-xs text-slate-500">
            <strong className="text-slate-700">{kpis?.convertedCount ?? 0}</strong> conversas
            convertidas em venda no período
          </p>
        </div>

        {/* KPI 4: Taxa de Abandono */}
        <div className="bg-white rounded-2xl border border-slate-200 p-5 shadow-xs">
          <div className="flex items-center justify-between mb-3">
            <span className="text-xs font-bold uppercase tracking-wider text-slate-400">
              Taxa de Abandono
            </span>
            <div className="w-9 h-9 rounded-xl bg-amber-50 text-amber-600 flex items-center justify-center">
              <AlertTriangle className="w-4 h-4" />
            </div>
          </div>
          <div className="text-3xl font-black text-amber-600">
            {isLoading ? '...' : `${kpis?.abandonmentRate ?? 0}%`}
          </div>
          <p className="mt-2 text-xs text-slate-500">
            <strong className="text-slate-700">{kpis?.abandonedCount ?? 0}</strong> clientes pararam
            de responder ou sem retorno &gt;{overview?.period?.abandonHours ?? 4}h
          </p>
        </div>

        {/* KPI 5: Eficiência IA vs Humano */}
        <div className="bg-white rounded-2xl border border-slate-200 p-5 shadow-xs">
          <div className="flex items-center justify-between mb-3">
            <span className="text-xs font-bold uppercase tracking-wider text-slate-400">
              Atendimento IA vs. Humano
            </span>
            <div className="w-9 h-9 rounded-xl bg-purple-50 text-purple-600 flex items-center justify-center">
              <Bot className="w-4 h-4" />
            </div>
          </div>
          <div className="flex items-baseline gap-2">
            <span className="text-2xl font-black text-slate-900">
              {isLoading ? '...' : `${kpis?.humanHandoffRate ?? 0}% Humano`}
            </span>
            <span className="text-xs font-bold text-purple-600">
              • {kpis?.botAloneRate ?? 0}% só IA
            </span>
          </div>
          <div className="mt-2.5 w-full h-2 rounded-full bg-slate-100 overflow-hidden flex">
            <div
              className="bg-emerald-500 h-full transition-all"
              style={{ width: `${Math.min(100, kpis?.humanHandoffRate ?? 0)}%` }}
            />
            <div
              className="bg-purple-500 h-full transition-all"
              style={{ width: `${Math.min(100, kpis?.botAloneRate ?? 0)}%` }}
            />
          </div>
        </div>

        {/* KPI 6: Nota Média CSAT */}
        <div className="bg-white rounded-2xl border border-slate-200 p-5 shadow-xs">
          <div className="flex items-center justify-between mb-3">
            <span className="text-xs font-bold uppercase tracking-wider text-slate-400">
              Satisfação CSAT (1 a 5)
            </span>
            <div className="w-9 h-9 rounded-xl bg-yellow-50 text-yellow-600 flex items-center justify-center">
              <Star className="w-4 h-4 fill-yellow-400" />
            </div>
          </div>
          <div className="flex items-baseline gap-2">
            <span className="text-3xl font-black text-slate-900">
              {isLoading
                ? '...'
                : kpis?.csatAverage !== null && kpis?.csatAverage !== undefined
                  ? `${kpis.csatAverage.toFixed(2)} ★`
                  : 'Sem notas'}
            </span>
            {(kpis?.csatTotalAnswered ?? 0) > 0 && (
              <span className="text-xs font-bold text-slate-500">
                ({kpis?.csatTotalAnswered} avaliações)
              </span>
            )}
          </div>
          <p className="mt-2 text-xs text-slate-500">
            {kpis?.csatTotalSent ?? 0} pesquisas enviadas • {kpis?.csatResponseRate ?? 0}% respondidas
          </p>
        </div>
      </div>

      {/* Ranking de Lojas & Metas Mensais (Matriz) ou Progresso da Unidade (Filial) */}
      <StoresRankingSection
        isConsolidated={isConsolidated}
        goalMonthRef={overview?.goalMonthRef}
        storesRanking={rankingList}
        onSelectStore={handleSelectStoreFilter}
        onOpenGoalsModal={handleOpenGoalsModal}
        formatDurationSeconds={formatDurationSeconds}
        formatCurrencyBRL={formatCurrencyBRL}
      />

      {/* Gráficos: Motivos de Encerramento + Pico de Horário & Escala Sugerida */}
      <div className="grid grid-cols-1 lg:grid-cols-2 gap-6">
        {/* Motivos de Encerramento */}
        <div className="bg-white rounded-2xl border border-slate-200 p-5 shadow-xs">
          <div className="flex items-center justify-between mb-4">
            <div>
              <h2 className="text-base font-black text-slate-900">
                Motivos de Encerramento
              </h2>
              <p className="text-xs text-slate-500">
                Por que as conversas foram finalizadas na Central de Chat
              </p>
            </div>
            <span className="px-2.5 py-1 rounded-lg bg-slate-100 text-slate-700 text-xs font-bold">
              {kpis?.closedConversations ?? 0} encerradas
            </span>
          </div>

          <div className="space-y-3">
            {(overview?.closeReasons || []).map((item) => (
              <div key={item.reason} className="space-y-1">
                <div className="flex items-center justify-between text-xs">
                  <span className="font-bold text-slate-700">{item.label}</span>
                  <span className="font-extrabold text-slate-900">
                    {item.count} ({item.percentage}%)
                  </span>
                </div>
                <div className="w-full h-2.5 bg-slate-100 rounded-full overflow-hidden">
                  <div
                    className={`h-full rounded-full transition-all ${reasonColorClass(item.reason)}`}
                    style={{ width: `${Math.max(item.count > 0 ? 4 : 0, item.percentage)}%` }}
                  />
                </div>
              </div>
            ))}
          </div>
        </div>

        {/* Pico de Horário (00h às 23h) + Escala Sugerida */}
        <div className="bg-white rounded-2xl border border-slate-200 p-5 shadow-xs flex flex-col justify-between gap-4">
          <div>
            <div className="flex items-center justify-between mb-4 gap-2 flex-wrap">
              <div>
                <h2 className="text-base font-black text-slate-900">
                  Pico de Horário no WhatsApp
                </h2>
                <p className="text-xs text-slate-500">
                  Distribuição de conversas por hora do dia (Horário de Brasília)
                </p>
              </div>
              <span className="px-2.5 py-1 rounded-lg bg-emerald-50 border border-emerald-200 text-emerald-700 text-xs font-black flex items-center gap-1">
                <TrendingUp className="w-3.5 h-3.5" />
                Pico: {overview?.peakHoursLabel || '—'}
              </span>
            </div>

            <div className="h-40 flex items-end gap-1 pt-4 pb-1 border-b border-slate-100">
              {(overview?.hourlyDistribution || []).map((slot) => {
                const heightPct =
                  slot.count > 0 ? Math.max(10, Math.round((slot.count / maxHourlyCount) * 100)) : 4;
                const staffSlot = staffing?.hourly?.find((h) => h.hour === slot.hour);
                const isPeakSlot = Boolean(staffSlot?.isPeak);
                const tooltipText = staffSlot
                  ? `${slot.label}: ${slot.count} conv. (média ${staffSlot.avgChatsPerHour}/dia • Escala: ${staffSlot.suggestedAgents} atend.)`
                  : `${slot.label}: ${slot.count} conversas`;

                return (
                  <div
                    key={slot.hour}
                    className="flex-1 flex flex-col items-center justify-end h-full group relative"
                    title={tooltipText}
                  >
                    <div
                      className={`w-full rounded-t-md transition-all ${
                        slot.count > 0
                          ? isPeakSlot
                            ? 'bg-amber-500 group-hover:bg-amber-600'
                            : 'bg-emerald-500 group-hover:bg-emerald-600'
                          : 'bg-slate-100'
                      }`}
                      style={{ height: `${heightPct}%` }}
                    />
                  </div>
                );
              })}
            </div>

            <div className="flex justify-between text-[10px] font-bold text-slate-400 pt-2">
              <span>00h</span>
              <span>06h</span>
              <span>12h</span>
              <span>18h</span>
              <span>23h</span>
            </div>
          </div>

          {/* Escala Sugerida por Pico de Horário */}
          <div className="pt-3 border-t border-slate-100">
            <div className="flex items-center justify-between gap-2 mb-2 flex-wrap">
              <span className="text-xs font-black text-slate-800 flex items-center gap-1.5">
                <Users className="w-3.5 h-3.5 text-emerald-600" />
                <span>Escala Mínima Sugerida por Faixa</span>
              </span>
              {staffing && (
                <span className="text-[10px] font-semibold text-slate-400">
                  Base: {staffing.chatsPerAgentHour} chats/h por atendente • {staffing.daysInPeriod}{' '}
                  dia(s)
                </span>
              )}
            </div>

            {staffing && staffing.windows.length > 0 ? (
              <div className="flex flex-wrap gap-2">
                {staffing.windows.map((win) => (
                  <div
                    key={win.label}
                    className={`px-2.5 py-1.5 rounded-xl border text-[11px] font-bold flex items-center gap-1.5 ${
                      win.isPeak
                        ? 'bg-amber-50 border-amber-200 text-amber-900'
                        : 'bg-slate-50 border-slate-200 text-slate-700'
                    }`}
                    title={`Média de ${win.avgChatsPerHour} conversas/hora`}
                  >
                    <span className="font-black">{win.label}:</span>
                    <span>
                      {win.suggestedAgents}{' '}
                      {win.suggestedAgents === 1 ? 'atendente' : 'atendentes'}
                    </span>
                    {win.isPeak && (
                      <span className="px-1.5 py-0.2 rounded bg-amber-200 text-amber-900 text-[9px] font-black uppercase">
                        Pico
                      </span>
                    )}
                  </div>
                ))}
              </div>
            ) : (
              <p className="text-xs text-slate-400">
                Sem atendimentos no período para calcular sugestão de escala.
              </p>
            )}
          </div>
        </div>
      </div>

      {/* Ranking por Atendente */}
      <div className="bg-white rounded-2xl border border-slate-200 p-5 shadow-xs">
        <div className="flex items-center justify-between mb-4">
          <div className="flex items-center gap-2">
            <Award className="w-5 h-5 text-emerald-600" />
            <div>
              <h2 className="text-base font-black text-slate-900">
                Ranking de Desempenho por Atendente
              </h2>
              <p className="text-xs text-slate-500">
                Produtividade, vendas convertidas, agilidade de resposta e avaliação dos clientes
              </p>
            </div>
          </div>
          <span className="text-xs font-bold text-slate-500 flex items-center gap-1">
            <Users className="w-3.5 h-3.5" />
            {overview?.agentsRanking?.length ?? 0} colaboradores com atendimentos
          </span>
        </div>

        {(overview?.agentsRanking?.length ?? 0) === 0 ? (
          <div className="py-10 text-center text-slate-400 text-sm">
            Nenhum atendimento humano registrado no período selecionado.
          </div>
        ) : (
          <div className="overflow-x-auto">
            <table className="w-full text-left border-collapse">
              <thead>
                <tr className="border-b border-slate-200 text-[11px] font-black uppercase tracking-wider text-slate-400">
                  <th className="py-3 px-3">#</th>
                  <th className="py-3 px-3">Atendente</th>
                  <th className="py-3 px-3 text-center">Atendidas / Finalizadas</th>
                  <th className="py-3 px-3 text-center">Vendas Convertidas</th>
                  <th className="py-3 px-3 text-center">Tempo 1ª Resposta</th>
                  <th className="py-3 px-3 text-center">Nota CSAT</th>
                </tr>
              </thead>
              <tbody className="divide-y divide-slate-100 text-xs">
                {overview!.agentsRanking.map((ag, idx) => (
                  <tr key={`${ag.agentId}_${idx}`} className="hover:bg-slate-50/80 transition-colors">
                    <td className="py-3 px-3 font-black text-slate-500">
                      {idx === 0 ? '🥇' : idx === 1 ? '🥈' : idx === 2 ? '🥉' : `${idx + 1}º`}
                    </td>
                    <td className="py-3 px-3">
                      <div className="flex items-center gap-2.5 flex-wrap">
                        <div className="w-8 h-8 rounded-full bg-emerald-100 text-emerald-800 font-black flex items-center justify-center text-xs shrink-0">
                          {ag.agentName.slice(0, 2).toUpperCase()}
                        </div>
                        <span className="font-bold text-slate-900">{ag.agentName}</span>
                        {isConsolidated && ag.storeName && (
                          <span className="px-2 py-0.5 rounded-full bg-slate-100 border border-slate-200 text-slate-600 text-[10px] font-bold">
                            {ag.storeName}
                          </span>
                        )}
                      </div>
                    </td>
                    <td className="py-3 px-3 text-center font-semibold text-slate-700">
                      <span className="font-black text-slate-900">{ag.attendedCount}</span>
                      <span className="text-slate-400"> ({ag.closedCount} fin.)</span>
                    </td>
                    <td className="py-3 px-3 text-center">
                      <span className="inline-flex items-center gap-1 px-2.5 py-1 rounded-lg bg-emerald-50 text-emerald-700 font-black">
                        {ag.salesCount} vendas ({ag.conversionRate}%)
                      </span>
                    </td>
                    <td className="py-3 px-3 text-center font-bold text-slate-700">
                      {formatDurationSeconds(ag.avgFirstResponseSeconds)}
                    </td>
                    <td className="py-3 px-3 text-center">
                      {ag.csatAverage !== null ? (
                        <span className="inline-flex items-center gap-1 px-2.5 py-1 rounded-lg bg-amber-50 text-amber-800 font-black">
                          {ag.csatAverage.toFixed(2)} ★
                          <span className="text-[10px] font-semibold text-amber-600">
                            ({ag.csatCount})
                          </span>
                        </span>
                      ) : (
                        <span className="text-slate-400">—</span>
                      )}
                    </td>
                  </tr>
                ))}
              </tbody>
            </table>
          </div>
        )}
      </div>

      {/* Card de Alerta: Avaliações Baixas (Nota <= 3) */}
      <div className="bg-white rounded-2xl border border-slate-200 p-5 shadow-xs">
        <div className="flex items-center justify-between mb-4">
          <div className="flex items-center gap-2">
            <AlertTriangle className="w-5 h-5 text-rose-600" />
            <div>
              <h2 className="text-base font-black text-slate-900">
                Alerta de Avaliações Baixas (Nota ≤ 3)
              </h2>
              <p className="text-xs text-slate-500">
                Clientes insatisfeitos para auditoria rápida da conversa pelo gestor
              </p>
            </div>
          </div>
          <span
            className={`px-2.5 py-1 rounded-lg text-xs font-black ${
              (overview?.lowRatings?.length ?? 0) > 0
                ? 'bg-rose-100 text-rose-700'
                : 'bg-emerald-50 text-emerald-700'
            }`}
          >
            {overview?.lowRatings?.length ?? 0} alertas no período
          </span>
        </div>

        {(overview?.lowRatings?.length ?? 0) === 0 ? (
          <div className="py-6 text-center text-slate-500 text-xs font-semibold bg-slate-50 rounded-xl border border-slate-100 flex items-center justify-center gap-2">
            <CheckCircle2 className="w-4 h-4 text-emerald-600" />
            <span>Nenhuma avaliação baixa (nota 1, 2 ou 3) registrada neste período!</span>
          </div>
        ) : (
          <div className="grid grid-cols-1 md:grid-cols-2 gap-3">
            {overview!.lowRatings.map((item) => (
              <div
                key={item.id}
                className="p-4 rounded-xl border border-rose-200 bg-rose-50/40 flex items-center justify-between gap-3"
              >
                <div className="min-w-0 space-y-1">
                  <div className="flex items-center gap-2 flex-wrap">
                    <span className="px-2 py-0.5 rounded-md bg-rose-600 text-white text-xs font-black">
                      Nota {item.rating} ★
                    </span>
                    <span className="font-bold text-slate-900 text-sm truncate">
                      {item.customerName}
                    </span>
                    {isConsolidated && item.storeName && (
                      <span className="px-2 py-0.5 rounded-full bg-white border border-rose-200 text-slate-700 text-[10px] font-bold">
                        {item.storeName}
                      </span>
                    )}
                  </div>
                  <p className="text-xs text-slate-600">
                    Atendido por: <strong className="text-slate-800">{item.agentName}</strong> •{' '}
                    {new Date(item.answeredAt).toLocaleString('pt-BR')}
                  </p>
                  {item.rawReply && (
                    <p className="text-xs text-slate-500 italic truncate">
                      Resposta: &ldquo;{item.rawReply}&rdquo;
                    </p>
                  )}
                </div>

                <button
                  type="button"
                  onClick={() =>
                    handleJumpToConversation(
                      item.conversationId,
                      item.storeId,
                      item.customerPhone
                    )
                  }
                  className="px-3 py-2 rounded-xl bg-white hover:bg-slate-100 text-slate-800 border border-slate-300 text-xs font-bold flex items-center gap-1.5 shrink-0 transition-colors cursor-pointer shadow-2xs"
                >
                  <span>Abrir conversa</span>
                  <ExternalLink className="w-3.5 h-3.5" />
                </button>
              </div>
            ))}
          </div>
        )}
      </div>

      {/* Modal de Configuração de CSAT & Alertas por Loja */}
      {isSettingsOpen && (
        <div className="fixed inset-0 z-50 bg-black/50 backdrop-blur-xs flex items-center justify-center p-4">
          <div className="bg-white rounded-2xl border border-slate-200 shadow-2xl max-w-lg w-full max-h-[90vh] flex flex-col overflow-hidden animate-in zoom-in-95 duration-150">
            <div className="px-5 py-4 border-b border-slate-200 flex items-center justify-between bg-slate-50 shrink-0">
              <div className="flex items-center gap-2">
                <Sparkles className="w-5 h-5 text-emerald-600" />
                <h3 className="font-black text-slate-900 text-base">
                  Configurar CSAT &amp; Alertas em Tempo Real
                </h3>
              </div>
              <button
                type="button"
                onClick={() => setIsSettingsOpen(false)}
                className="p-1.5 rounded-lg text-slate-400 hover:text-slate-700 hover:bg-slate-200/60 cursor-pointer"
              >
                <X className="w-4 h-4" />
              </button>
            </div>

            <form onSubmit={handleSaveSettings} className="p-5 space-y-4 overflow-y-auto">
              {/* Seletor de Unidade dentro do Modal (Exibido para Matriz) */}
              {effectiveIsNetworkCapable && availableStoresList.length > 1 && (
                <div className="p-3.5 rounded-xl bg-emerald-50/60 border border-emerald-200 space-y-1.5">
                  <div className="flex items-center justify-between">
                    <label className="text-xs font-black text-slate-800 flex items-center gap-1.5">
                      <Building2 className="w-3.5 h-3.5 text-emerald-600" />
                      <span>Unidade a configurar</span>
                    </label>
                    {isLoadingUnitSettings && (
                      <span className="text-[11px] font-bold text-emerald-700">
                        Carregando unidade...
                      </span>
                    )}
                  </div>
                  <select
                    value={settingsTargetStoreId}
                    onChange={(e) => handleChangeSettingsTargetStore(e.target.value)}
                    className="w-full rounded-xl border border-emerald-300 bg-white px-3 py-2 text-xs font-bold text-slate-900 focus:outline-none focus:ring-2 focus:ring-emerald-500 cursor-pointer"
                  >
                    {availableStoresList.map((store) => (
                      <option key={store.id} value={store.id}>
                        {store.name}
                        {store.isMatrix ? ' (Matriz)' : ''}
                      </option>
                    ))}
                  </select>
                  <p className="text-[11px] text-slate-500">
                    As configurações de CSAT e alertas de SLA são salvas individualmente para a unidade selecionada acima.
                  </p>
                </div>
              )}

              {/* Seção 1: Pesquisa de Satisfação (CSAT) */}
              <div className="space-y-3">
                <div className="flex items-center justify-between p-3.5 rounded-xl bg-slate-50 border border-slate-200">
                  <div>
                    <p className="text-sm font-bold text-slate-900">
                      Disparar pesquisa CSAT ao finalizar conversa
                    </p>
                    <p className="text-xs text-slate-500">
                      Envia pergunta de 1 a 5 no WhatsApp com o nome real do atendente
                    </p>
                  </div>
                  <label className="relative inline-flex items-center cursor-pointer">
                    <input
                      type="checkbox"
                      checked={settings.csat_enabled}
                      onChange={(e) =>
                        setSettings((prev) => ({ ...prev, csat_enabled: e.target.checked }))
                      }
                      className="sr-only peer"
                    />
                    <div className="w-11 h-6 bg-slate-300 peer-focus:outline-none rounded-full peer peer-checked:after:translate-x-full peer-checked:after:border-white after:content-[''] after:absolute after:top-[2px] after:left-[2px] after:bg-white after:border-slate-300 after:border after:rounded-full after:h-5 after:w-5 after:transition-all peer-checked:bg-emerald-600" />
                  </label>
                </div>

                <div>
                  <div className="flex items-center justify-between mb-1">
                    <label className="block text-xs font-bold text-slate-700">
                      Mensagem de Avaliação no WhatsApp
                    </label>
                    <div className="flex items-center gap-1">
                      <button
                        type="button"
                        onClick={() =>
                          setSettings((prev) => ({
                            ...prev,
                            csat_message: `${prev.csat_message} {{atendente}}`,
                          }))
                        }
                        className="px-2 py-0.5 rounded bg-emerald-50 text-emerald-700 text-[10px] font-bold border border-emerald-200 hover:bg-emerald-100 cursor-pointer"
                      >
                        + {'{{atendente}}'}
                      </button>
                      <button
                        type="button"
                        onClick={() =>
                          setSettings((prev) => ({
                            ...prev,
                            csat_message: `${prev.csat_message} {{loja}}`,
                          }))
                        }
                        className="px-2 py-0.5 rounded bg-blue-50 text-blue-700 text-[10px] font-bold border border-blue-200 hover:bg-blue-100 cursor-pointer"
                      >
                        + {'{{loja}}'}
                      </button>
                    </div>
                  </div>
                  <textarea
                    rows={3}
                    value={settings.csat_message}
                    onChange={(e) =>
                      setSettings((prev) => ({ ...prev, csat_message: e.target.value }))
                    }
                    className="w-full rounded-xl border border-slate-300 p-3 text-xs text-slate-800 focus:outline-none focus:ring-2 focus:ring-emerald-500"
                    placeholder={DEFAULT_CSAT_TEMPLATE}
                  />
                  <p className="text-[11px] text-slate-400 mt-1">
                    As respostas de 1 a 5 são capturadas silenciosamente sem reabrir a conversa na fila.
                  </p>
                </div>

                <div className="grid grid-cols-2 gap-3">
                  <div>
                    <label className="block text-[11px] font-bold text-slate-700 mb-1">
                      Cooldown CSAT (dias)
                    </label>
                    <input
                      type="number"
                      min={0}
                      max={90}
                      value={settings.csat_cooldown_days}
                      onChange={(e) =>
                        setSettings((prev) => ({
                          ...prev,
                          csat_cooldown_days: Number(e.target.value) || 0,
                        }))
                      }
                      className="w-full rounded-xl border border-slate-300 px-3 py-2 text-xs font-bold text-slate-800"
                    />
                    <span className="text-[10px] text-slate-400">Evita spam ao mesmo cliente</span>
                  </div>

                  <div>
                    <label className="block text-[11px] font-bold text-slate-700 mb-1">
                      Validade CSAT (h)
                    </label>
                    <input
                      type="number"
                      min={1}
                      max={72}
                      value={settings.csat_expire_hours}
                      onChange={(e) =>
                        setSettings((prev) => ({
                          ...prev,
                          csat_expire_hours: Number(e.target.value) || 12,
                        }))
                      }
                      className="w-full rounded-xl border border-slate-300 px-3 py-2 text-xs font-bold text-slate-800"
                    />
                    <span className="text-[10px] text-slate-400">Janela p/ capturar nota</span>
                  </div>
                </div>
              </div>

              {/* Seção 2: Alertas em Tempo Real (Central de Chat) */}
              <div className="pt-3 border-t border-slate-200 space-y-3">
                <div className="flex items-center gap-2">
                  <AlertTriangle className="w-4 h-4 text-amber-600" />
                  <h4 className="text-xs font-black uppercase tracking-wide text-slate-800">
                    Alertas em Tempo Real (Central de Chat)
                  </h4>
                </div>

                <div className="flex items-center justify-between p-3.5 rounded-xl bg-amber-50/60 border border-amber-200/80">
                  <div>
                    <p className="text-sm font-bold text-slate-900">
                      Exibir alertas de SLA e abandono na Central de Chat
                    </p>
                    <p className="text-xs text-slate-500">
                      Destaca atrasos de 1ª resposta e conversas sem retorno na fila ao vivo
                    </p>
                  </div>
                  <label className="relative inline-flex items-center cursor-pointer">
                    <input
                      type="checkbox"
                      checked={settings.sla_alerts_enabled}
                      onChange={(e) =>
                        setSettings((prev) => ({ ...prev, sla_alerts_enabled: e.target.checked }))
                      }
                      className="sr-only peer"
                    />
                    <div className="w-11 h-6 bg-slate-300 peer-focus:outline-none rounded-full peer peer-checked:after:translate-x-full peer-checked:after:border-white after:content-[''] after:absolute after:top-[2px] after:left-[2px] after:bg-white after:border-slate-300 after:border after:rounded-full after:h-5 after:w-5 after:transition-all peer-checked:bg-amber-600" />
                  </label>
                </div>

                <div className="grid grid-cols-2 gap-3">
                  <div>
                    <label className="block text-[11px] font-bold text-slate-700 mb-1">
                      Tempo limite para 1ª resposta humana (minutos)
                    </label>
                    <input
                      type="number"
                      min={1}
                      max={120}
                      value={settings.sla_first_response_minutes}
                      onChange={(e) =>
                        setSettings((prev) => ({
                          ...prev,
                          sla_first_response_minutes: Math.max(
                            1,
                            Math.min(120, Number(e.target.value) || 5)
                          ),
                        }))
                      }
                      className="w-full rounded-xl border border-slate-300 px-3 py-2 text-xs font-bold text-slate-800"
                    />
                    <span className="text-[10px] text-slate-400">
                      Aviso âmbar aos 70% • Crítico acima de {settings.sla_first_response_minutes}m
                    </span>
                  </div>

                  <div>
                    <label className="block text-[11px] font-bold text-slate-700 mb-1">
                      Alerta de abandono sem retorno (horas)
                    </label>
                    <input
                      type="number"
                      min={1}
                      max={72}
                      value={settings.abandon_hours}
                      onChange={(e) =>
                        setSettings((prev) => ({
                          ...prev,
                          abandon_hours: Math.max(1, Math.min(72, Number(e.target.value) || 4)),
                        }))
                      }
                      className="w-full rounded-xl border border-slate-300 px-3 py-2 text-xs font-bold text-slate-800"
                    />
                    <span className="text-[10px] text-slate-400">
                      Cliente sem resposta após última msg humana
                    </span>
                  </div>
                </div>

                <div>
                  <div className="flex items-center justify-between mb-1">
                    <label className="block text-xs font-bold text-slate-700">
                      Mensagem padrão do botão &ldquo;Retomar conversa&rdquo;
                    </label>
                    <div className="flex items-center gap-1">
                      <button
                        type="button"
                        onClick={() =>
                          setSettings((prev) => ({
                            ...prev,
                            abandon_reengage_message: `${prev.abandon_reengage_message} {{cliente}}`,
                          }))
                        }
                        className="px-2 py-0.5 rounded bg-amber-50 text-amber-800 text-[10px] font-bold border border-amber-200 hover:bg-amber-100 cursor-pointer"
                      >
                        + {'{{cliente}}'}
                      </button>
                      <button
                        type="button"
                        onClick={() =>
                          setSettings((prev) => ({
                            ...prev,
                            abandon_reengage_message: `${prev.abandon_reengage_message} {{loja}}`,
                          }))
                        }
                        className="px-2 py-0.5 rounded bg-blue-50 text-blue-700 text-[10px] font-bold border border-blue-200 hover:bg-blue-100 cursor-pointer"
                      >
                        + {'{{loja}}'}
                      </button>
                    </div>
                  </div>
                  <textarea
                    rows={3}
                    value={settings.abandon_reengage_message}
                    onChange={(e) =>
                      setSettings((prev) => ({
                        ...prev,
                        abandon_reengage_message: e.target.value,
                      }))
                    }
                    className="w-full rounded-xl border border-slate-300 p-3 text-xs text-slate-800 focus:outline-none focus:ring-2 focus:ring-amber-500"
                    placeholder={DEFAULT_ABANDON_REENGAGE_TEMPLATE}
                  />
                  <p className="text-[11px] text-slate-400 mt-1">
                    Preenche o campo do atendente para revisão antes do envio (nunca envia sozinho).
                  </p>
                </div>
              </div>

              <div className="pt-2 flex items-center justify-end gap-2 border-t border-slate-100">
                <button
                  type="button"
                  onClick={() => setIsSettingsOpen(false)}
                  className="px-4 py-2 rounded-xl border border-slate-200 text-slate-600 text-xs font-bold hover:bg-slate-50 cursor-pointer"
                >
                  Cancelar
                </button>
                <button
                  type="submit"
                  disabled={isSavingSettings || isLoadingUnitSettings}
                  className="px-4 py-2 rounded-xl bg-emerald-600 hover:bg-emerald-700 text-white text-xs font-bold cursor-pointer disabled:opacity-50"
                >
                  {isSavingSettings ? 'Salvando...' : 'Salvar Configurações'}
                </button>
              </div>
            </form>
          </div>
        </div>
      )}

      {/* Modal de Metas Mensais & Capacidade */}
      <StoreGoalsModal
        isOpen={isGoalsModalOpen}
        onClose={() => setIsGoalsModalOpen(false)}
        effectiveIsNetworkCapable={effectiveIsNetworkCapable}
        availableStoresList={availableStoresList}
        targetStoreId={goalsTargetStoreId}
        onChangeTargetStore={handleChangeGoalsTargetStore}
        monthRef={goalsMonthRef}
        onChangeMonthRef={handleChangeGoalsMonth}
        goal={goalForm}
        onChangeGoal={setGoalForm}
        isLoading={isLoadingGoal}
        isSaving={isSavingGoal}
        onSubmit={handleSaveGoal}
      />
    </div>
  );
};
export default ChatAnalyticsDashboard;
