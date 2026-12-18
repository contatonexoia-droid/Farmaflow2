import React, { useEffect, useState, useCallback } from 'react';
import { Activity, Clock, ShieldCheck, ShieldAlert, Monitor, Terminal, RefreshCw, CheckCircle2, AlertCircle, X, Loader2 } from 'lucide-react';
import { supabase } from '../services/supabase';

interface Integration {
  id: string;
  tenant_id: string;
  erp_type?: string | null;
  machine_id: string | null;
  agent_configured?: boolean;
  is_active: boolean;
  has_valid_credentials?: boolean;
  has_active_token?: boolean;
  last_seen: string | null;
  last_product_sync?: string | null;
  last_api_error?: string | null;
  last_api_error_at?: string | null;
  force_full_sync?: boolean;
  force_full_sync_requested_at?: string | null;
  force_full_sync_requested_by?: string | null;
  force_full_sync_completed_at?: string | null;
  tenants?: {
    id?: string;
    name?: string;
    slug?: string;
    erp_type?: string;
    last_product_sync?: string;
  };
}

type AgentStatusCode = 'online' | 'online_api' | 'unstable' | 'offline' | 'unconfigured';

interface AgentStatusInfo {
  code: AgentStatusCode;
  label: string;
  color: string;
  dot: string;
  icon: React.ReactNode;
}

interface StatusMonitorProps {
  tenantId?: string;
}

export const StatusMonitor: React.FC<StatusMonitorProps> = ({ tenantId }) => {
  const [integrations, setIntegrations] = useState<Integration[]>([]);
  const [loading, setLoading] = useState(true);
  const [refreshing, setRefreshing] = useState(false);
  const [errorMessage, setErrorMessage] = useState<string | null>(null);
  const [actionSuccessMessage, setActionSuccessMessage] = useState<string | null>(null);
  const [searchTerm, setSearchTerm] = useState('');
  const [confirmTarget, setConfirmTarget] = useState<Integration | null>(null);
  const [triggeringTenantId, setTriggeringTenantId] = useState<string | null>(null);

  const isInovafarmaIntegration = (item: Integration): boolean => {
    const erp = String(item.erp_type || item.tenants?.erp_type || '').toLowerCase().trim();
    const machine = String(item.machine_id || '').toLowerCase();
    return erp === 'inovafarma' || machine.includes('inovafarma');
  };

  const hasRealMachineId = (machineId?: string | null): boolean => {
    const clean = String(machineId || '').trim().toLowerCase();
    return Boolean(clean && clean !== 'unknown' && clean !== 'servidor local');
  };

  const parseSafeTimestamp = (raw?: string | null): Date | null => {
    if (!raw || !String(raw).trim()) return null;
    let str = String(raw).trim();
    if (/^\d{4}-\d{2}-\d{2}\s+\d{2}:\d{2}/.test(str)) {
      str = str.replace(/\s+/, 'T');
    }
    if (/^\d{4}-\d{2}-\d{2}T\d{2}:\d{2}/.test(str) && !/(Z|[+-]\d{2}:?\d{2})$/i.test(str)) {
      str = `${str}Z`;
    }
    const parsed = new Date(str);
    return isNaN(parsed.getTime()) ? null : parsed;
  };

  const pickBestNonFutureIso = (candidates: Array<string | null | undefined>): string | null => {
    const nowMs = Date.now();
    const validPastMs: number[] = [];

    for (const c of candidates) {
      const parsed = parseSafeTimestamp(c);
      if (!parsed) continue;
      const ms = parsed.getTime();
      // Ignora timestamps no futuro (> Date.now() + 60000); NUNCA fabrica Date.now() no lugar
      if (ms > 0 && ms <= nowMs + 60000) {
        validPastMs.push(ms);
      }
    }

    if (validPastMs.length > 0) {
      return new Date(Math.max(...validPastMs)).toISOString();
    }
    return null;
  };

  const getEffectiveLastSeen = (item: Integration): string | null => {
    if (item.agent_configured === false) return null;
    if (isInovafarmaIntegration(item)) {
      if (item.has_valid_credentials === false) return null;
      return pickBestNonFutureIso([
        item.last_seen,
        item.last_product_sync,
        item.tenants?.last_product_sync,
      ]);
    }
    return pickBestNonFutureIso([item.last_seen]);
  };

  const formatSaoPauloDateTime = (raw?: string | null): string => {
    const parsed = parseSafeTimestamp(raw);
    if (!parsed) return 'Nunca';
    return parsed.toLocaleString('pt-BR', { timeZone: 'America/Sao_Paulo' });
  };

  const formatSaoPauloShort = (raw?: string | null): string => {
    const parsed = parseSafeTimestamp(raw);
    if (!parsed) return '';
    return parsed.toLocaleString('pt-BR', {
      timeZone: 'America/Sao_Paulo',
      day: '2-digit',
      month: '2-digit',
      year: 'numeric',
      hour: '2-digit',
      minute: '2-digit',
    });
  };

  const resolveAuthToken = async (): Promise<string | null> => {
    try {
      const { data } = await supabase.auth.getSession();
      if (data?.session?.access_token) {
        return data.session.access_token;
      }
    } catch (_) {}

    try {
      const rawSession = localStorage.getItem('ff_session');
      if (rawSession) {
        const parsed = JSON.parse(rawSession);
        if (parsed?.access_token) {
          return parsed.access_token;
        }
      }
    } catch (_) {}

    return null;
  };

  const fetchStatus = useCallback(async () => {
    try {
      setRefreshing(true);
      setErrorMessage(null);
      const url = tenantId 
        ? `/api/v1/integration/status?tenantId=${encodeURIComponent(tenantId)}` 
        : '/api/v1/integration/status';
      
      let fetchedData: Integration[] | null = null;

      try {
        const response = await fetch(url);
        if (response.ok) {
          const json = await response.json();
          fetchedData = json.data || [];
        }
      } catch (fetchErr: any) {
        console.warn("[StatusMonitor] Falha na rota API direta, tentando fallback via Supabase:", fetchErr?.message);
      }

      // Se a rota REST falhar ou não retornar dados, fallback para consulta direta no Supabase
      if (!fetchedData) {
        try {
          let query = supabase.from('agent_integrations').select('*');
          if (tenantId) {
            query = query.eq('tenant_id', tenantId);
          }
          const { data: agentRows } = await query;
          
          let tenantQuery = supabase.from('tenants').select('*');
          if (tenantId) {
            tenantQuery = tenantQuery.eq('id', tenantId);
          }
          const { data: tenantRows } = await tenantQuery;

          const tenantMap = new Map<string, any>();
          if (tenantRows) {
            for (const t of tenantRows) {
              tenantMap.set(t.id, t);
            }
          }

          const fallbackList: Integration[] = [];
          const processedTenantIds = new Set<string>();

          if (tenantRows && tenantRows.length > 0) {
            for (const t of tenantRows) {
              processedTenantIds.add(t.id);
              const agentRow = (agentRows || []).find((r: any) => r.tenant_id === t.id);
              const erpType = String(t.erp_type || '').toLowerCase().trim();
              const rawMachineId = hasRealMachineId(agentRow?.machine_id)
                ? String(agentRow.machine_id).trim()
                : null;
              const isInova =
                erpType === 'inovafarma' ||
                Boolean(rawMachineId && rawMachineId.toLowerCase().includes('inovafarma'));
              const creds =
                t.smart_banners?._erpCredentials && typeof t.smart_banners._erpCredentials === 'object'
                  ? t.smart_banners._erpCredentials
                  : {};
              const hasValidCredentials = Boolean(
                isInova &&
                  ((creds.erp_login && (creds.has_erp_password || creds.erp_password_enc || creds.erp_password)) ||
                    creds.has_erp_access_token ||
                    creds.erp_access_token_enc)
              );
              const desktopMachineId =
                !isInova && rawMachineId && !rawMachineId.toLowerCase().includes('inovafarma')
                  ? rawMachineId
                  : null;
              // Ignora registros fantasmas do cron antigo da meia-noite (sem machine_id, sem activation_token e sem last_ping_at)
              const hasRealDesktopAgent = Boolean(
                !isInova &&
                  (desktopMachineId ||
                    agentRow?.activation_token ||
                    t.last_ping_at ||
                    t.agent_last_seen)
              );

              const lastProdSync = pickBestNonFutureIso([
                t.last_product_sync,
                creds.last_product_sync,
              ]);
              const bestLastSeen = isInova
                ? hasValidCredentials
                  ? pickBestNonFutureIso([
                      rawMachineId && rawMachineId.toLowerCase().includes('inovafarma')
                        ? agentRow?.last_seen
                        : null,
                      creds.last_seen,
                      lastProdSync,
                    ])
                  : null
                : hasRealDesktopAgent
                  ? pickBestNonFutureIso([
                      agentRow?.last_seen,
                      t.agent_last_seen,
                      t.last_ping_at,
                      t.last_seen,
                    ])
                  : null;

              const agentConfigured = isInova
                ? hasValidCredentials
                : hasRealDesktopAgent && Boolean(desktopMachineId || bestLastSeen);

              fallbackList.push({
                id: agentRow?.id || t.id,
                tenant_id: t.id,
                erp_type: isInova ? 'inovafarma' : erpType || null,
                machine_id: isInova
                  ? hasValidCredentials
                    ? 'API Cloud (Inovafarma)'
                    : null
                  : desktopMachineId,
                agent_configured: agentConfigured,
                is_active: agentConfigured ? (agentRow?.is_active ?? true) : false,
                has_valid_credentials: hasValidCredentials,
                has_active_token: Boolean(
                  isInova && (creds.has_erp_access_token || creds.erp_access_token_enc)
                ),
                last_seen: bestLastSeen,
                last_product_sync: lastProdSync,
                last_api_error: isInova && creds.last_api_error ? String(creds.last_api_error) : null,
                last_api_error_at: isInova ? pickBestNonFutureIso([creds.last_api_error_at]) : null,
                force_full_sync: Boolean(agentRow?.force_full_sync),
                force_full_sync_requested_at: agentRow?.force_full_sync_requested_at || null,
                force_full_sync_requested_by: agentRow?.force_full_sync_requested_by || null,
                force_full_sync_completed_at: agentRow?.force_full_sync_completed_at || null,
                tenants: {
                  id: t.id,
                  name: t.name,
                  slug: t.slug,
                  erp_type: isInova ? 'inovafarma' : erpType || undefined,
                  last_product_sync: lastProdSync || undefined,
                },
              });
            }
          } else if (agentRows && agentRows.length > 0) {
            for (const row of agentRows) {
              if (processedTenantIds.has(row.tenant_id)) continue;
              const t = tenantMap.get(row.tenant_id);
              const rawMachineId = hasRealMachineId(row.machine_id)
                ? String(row.machine_id).trim()
                : null;
              const isInova =
                String(t?.erp_type || '').toLowerCase().trim() === 'inovafarma' ||
                Boolean(rawMachineId && rawMachineId.toLowerCase().includes('inovafarma'));
              const hasRealAgent = Boolean(rawMachineId || row.activation_token);
              const bestRowSeen = hasRealAgent
                ? pickBestNonFutureIso([
                    row.last_seen,
                    t?.agent_last_seen,
                    t?.last_ping_at,
                    t?.last_seen,
                  ])
                : null;
              const agentConfigured = Boolean(rawMachineId || bestRowSeen);

              fallbackList.push({
                id: row.id,
                tenant_id: row.tenant_id,
                erp_type: isInova ? 'inovafarma' : t?.erp_type || null,
                machine_id: isInova
                  ? agentConfigured
                    ? 'API Cloud (Inovafarma)'
                    : null
                  : rawMachineId,
                agent_configured: agentConfigured,
                is_active: agentConfigured ? (row.is_active ?? true) : false,
                has_valid_credentials: isInova ? agentConfigured : false,
                last_seen: bestRowSeen,
                last_product_sync: pickBestNonFutureIso([t?.last_product_sync]),
                force_full_sync: Boolean(row.force_full_sync),
                force_full_sync_requested_at: row.force_full_sync_requested_at || null,
                force_full_sync_requested_by: row.force_full_sync_requested_by || null,
                force_full_sync_completed_at: row.force_full_sync_completed_at || null,
                tenants: t
                  ? {
                      id: t.id,
                      name: t.name,
                      slug: t.slug,
                      erp_type: t.erp_type,
                      last_product_sync: pickBestNonFutureIso([t?.last_product_sync]) || undefined,
                    }
                  : undefined,
              });
            }
          }
          fetchedData = fallbackList;
        } catch (dbErr: any) {
          console.warn("[StatusMonitor] Fallback Supabase também falhou:", dbErr?.message);
        }
      }

      if (fetchedData !== null) {
        setIntegrations(fetchedData);
      } else {
        setErrorMessage("Não foi possível conectar ao servidor de status no momento.");
      }
    } catch (error: any) {
      console.error("Erro ao buscar status:", error);
      setErrorMessage(error?.message || "Erro ao buscar status de conexão.");
    } finally {
      setLoading(false);
      setRefreshing(false);
    }
  }, [tenantId]);

  useEffect(() => {
    fetchStatus();
    // Atualiza a cada 20 segundos
    const interval = setInterval(fetchStatus, 20000);
    return () => clearInterval(interval);
  }, [fetchStatus]);

  const handleConfirmForceFullSync = async () => {
    if (!confirmTarget) return;
    const target = confirmTarget;
    setTriggeringTenantId(target.tenant_id);
    setErrorMessage(null);
    setActionSuccessMessage(null);

    try {
      const token = await resolveAuthToken();
      if (!token) {
        throw new Error('Sessão expirada. Faça login novamente para solicitar carga completa.');
      }

      const response = await fetch('/api/v1/agent/force-full-sync', {
        method: 'POST',
        headers: {
          'Content-Type': 'application/json',
          Authorization: `Bearer ${token}`,
        },
        body: JSON.stringify({
          agentId: target.id !== target.tenant_id ? target.id : undefined,
          tenantId: target.tenant_id,
        }),
      });

      const json = await response.json();
      if (!response.ok || json?.success === false) {
        throw new Error(json?.error || 'Não foi possível solicitar a carga completa.');
      }

      const updatedData = json?.data || {};
      setIntegrations((prev) =>
        prev.map((item) =>
          item.tenant_id === target.tenant_id
            ? {
                ...item,
                force_full_sync: true,
                force_full_sync_requested_at:
                  updatedData.force_full_sync_requested_at || new Date().toISOString(),
                force_full_sync_requested_by: updatedData.force_full_sync_requested_by || null,
              }
            : item
        )
      );

      setConfirmTarget(null);
      setActionSuccessMessage(
        `Carga completa agendada para ${target.tenants?.name || 'a loja'}. O agente limpará o cache local no próximo heartbeat.`
      );
      setTimeout(() => setActionSuccessMessage(null), 6000);
    } catch (err: any) {
      setErrorMessage(err?.message || 'Erro ao agendar carga completa do agente.');
      setConfirmTarget(null);
    } finally {
      setTriggeringTenantId(null);
    }
  };

  const formatRelativeTime = (lastSeen: string | null): string => {
    const lastSeenDate = parseSafeTimestamp(lastSeen);
    if (!lastSeenDate) return 'Nunca conectado';
    const diffMs = Date.now() - lastSeenDate.getTime();
    if (isNaN(diffMs) || diffMs < 0) return 'Agora mesmo';

    const diffSeconds = Math.floor(diffMs / 1000);
    if (diffSeconds < 60) return `Há ${diffSeconds}s`;

    const diffMinutes = Math.floor(diffSeconds / 60);
    if (diffMinutes < 60) return `Há ${diffMinutes} min`;

    const diffHours = Math.floor(diffMinutes / 60);
    if (diffHours < 24) return `Há ${diffHours}h ${diffMinutes % 60}m`;

    const diffDays = Math.floor(diffHours / 24);
    return `Há ${diffDays}d`;
  };

  const getStatus = (integration: Integration): AgentStatusInfo => {
    const isInova = isInovafarmaIntegration(integration);
    const effectiveLastSeen = getEffectiveLastSeen(integration);
    const lastSeenDate = parseSafeTimestamp(effectiveLastSeen);
    const machineConfigured = hasRealMachineId(integration.machine_id);
    const hasValidCredentials =
      typeof integration.has_valid_credentials === 'boolean'
        ? integration.has_valid_credentials
        : isInova && Boolean(integration.agent_configured ?? machineConfigured);

    const isConfigured =
      typeof integration.agent_configured === 'boolean'
        ? integration.agent_configured
        : isInova
          ? hasValidCredentials
          : Boolean(machineConfigured || lastSeenDate);

    // 1. Sem agente configurado (loja nova/teste sem desktop agent ou Inovafarma sem credenciais válidas)
    if (!isConfigured) {
      return {
        code: 'unconfigured',
        label: 'Sem agente',
        color: 'bg-gray-100 text-gray-600 border border-gray-200/80',
        dot: 'bg-gray-400',
        icon: <Terminal className="w-3.5 h-3.5 text-gray-500" />,
      };
    }

    // 2. Integração API Cloud (Inovafarma) com credenciais configuradas
    // Exige sucesso real de API recente (<= 35 min, ~2 ciclos do cron de 15 min) e sem erro mais recente que o último sucesso
    if (isInova) {
      const lastApiErrorDate = parseSafeTimestamp(integration.last_api_error_at);
      const hasNewerApiError = Boolean(
        lastApiErrorDate && (!lastSeenDate || lastApiErrorDate.getTime() > lastSeenDate.getTime())
      );

      if (!lastSeenDate) {
        return {
          code: 'offline',
          label: 'Offline',
          color: 'bg-red-50 text-red-700 border border-red-200/60',
          dot: 'bg-red-500',
          icon: <ShieldAlert className="w-3.5 h-3.5 text-red-600" />,
        };
      }

      const diffInMinutes = (Date.now() - lastSeenDate.getTime()) / (1000 * 60);

      if (hasNewerApiError) {
        if (!isNaN(diffInMinutes) && diffInMinutes < 60) {
          return {
            code: 'unstable',
            label: 'Instável',
            color: 'bg-amber-50 text-amber-700 border border-amber-200/60',
            dot: 'bg-amber-500',
            icon: <Clock className="w-3.5 h-3.5 text-amber-600" />,
          };
        }
        return {
          code: 'offline',
          label: 'Offline',
          color: 'bg-red-50 text-red-700 border border-red-200/60',
          dot: 'bg-red-500',
          icon: <ShieldAlert className="w-3.5 h-3.5 text-red-600" />,
        };
      }

      if (!isNaN(diffInMinutes) && diffInMinutes <= 35) {
        return {
          code: 'online_api',
          label: 'Online (API)',
          color: 'bg-emerald-50 text-emerald-700 border border-emerald-200/60',
          dot: 'bg-emerald-500 animate-pulse',
          icon: <ShieldCheck className="w-3.5 h-3.5 text-emerald-600" />,
        };
      }

      if (!isNaN(diffInMinutes) && diffInMinutes < 90) {
        return {
          code: 'unstable',
          label: 'Instável',
          color: 'bg-amber-50 text-amber-700 border border-amber-200/60',
          dot: 'bg-amber-500',
          icon: <Clock className="w-3.5 h-3.5 text-amber-600" />,
        };
      }

      return {
        code: 'offline',
        label: 'Offline',
        color: 'bg-red-50 text-red-700 border border-red-200/60',
        dot: 'bg-red-500',
        icon: <ShieldAlert className="w-3.5 h-3.5 text-red-600" />,
      };
    }

    // 3. Agente Desktop instalado/configurado
    if (!lastSeenDate) {
      return {
        code: 'offline',
        label: 'Offline',
        color: 'bg-red-50 text-red-700 border border-red-200/60',
        dot: 'bg-red-500',
        icon: <ShieldAlert className="w-3.5 h-3.5 text-red-600" />,
      };
    }

    const diffInMinutes = (Date.now() - lastSeenDate.getTime()) / (1000 * 60);

    // Online: heartbeat real em menos de 5 minutos
    if (!isNaN(diffInMinutes) && diffInMinutes < 5) {
      return {
        code: 'online',
        label: 'Online',
        color: 'bg-emerald-50 text-emerald-700 border border-emerald-200/60',
        dot: 'bg-emerald-500 animate-pulse',
        icon: <ShieldCheck className="w-3.5 h-3.5 text-emerald-600" />,
      };
    }

    // Instável: heartbeat entre 5 e 15 minutos
    if (!isNaN(diffInMinutes) && diffInMinutes < 15) {
      return {
        code: 'unstable',
        label: 'Instável',
        color: 'bg-amber-50 text-amber-700 border border-amber-200/60',
        dot: 'bg-amber-500',
        icon: <Clock className="w-3.5 h-3.5 text-amber-600" />,
      };
    }

    // Offline: sem sinal real há 15 minutos ou mais
    return {
      code: 'offline',
      label: 'Offline',
      color: 'bg-red-50 text-red-700 border border-red-200/60',
      dot: 'bg-red-500',
      icon: <ShieldAlert className="w-3.5 h-3.5 text-red-600" />,
    };
  };

  // Classificação unificada usada tanto pelos contadores do cabeçalho quanto pelos badges de cada linha
  const classifiedIntegrations = integrations.map((item) => ({
    item,
    status: getStatus(item),
  }));

  const filteredIntegrations = classifiedIntegrations.filter(({ item, status }) => {
    if (!searchTerm.trim()) return true;
    const term = searchTerm.toLowerCase();
    const name = (item.tenants?.name || '').toLowerCase();
    const slug = (item.tenants?.slug || '').toLowerCase();
    const machine = (
      status.code === 'unconfigured'
        ? 'não configurado'
        : isInovafarmaIntegration(item)
          ? 'api cloud (inovafarma)'
          : (item.machine_id || '')
    ).toLowerCase();
    const statusLabel = status.label.toLowerCase();
    const tenantIdStr = (item.tenant_id || '').toLowerCase();
    return (
      name.includes(term) ||
      slug.includes(term) ||
      machine.includes(term) ||
      statusLabel.includes(term) ||
      tenantIdStr.includes(term)
    );
  });

  const statusCounts = classifiedIntegrations.reduce(
    (acc, { status }) => {
      if (status.code === 'online' || status.code === 'online_api') {
        acc.online += 1;
      } else if (status.code === 'unstable') {
        acc.unstable += 1;
      } else if (status.code === 'offline') {
        acc.offline += 1;
      } else {
        acc.unconfigured += 1;
      }
      return acc;
    },
    { online: 0, unstable: 0, offline: 0, unconfigured: 0 }
  );

  if (loading) {
    return (
      <div className="flex flex-col items-center justify-center p-12 bg-white rounded-3xl border border-gray-100 shadow-sm">
        <Activity className="w-8 h-8 animate-spin text-emerald-600 mb-3" />
        <p className="text-sm font-medium text-gray-500">Carregando monitor de agentes...</p>
      </div>
    );
  }

  const confirmTargetStatus = confirmTarget ? getStatus(confirmTarget) : null;
  const isConfirmTargetOffline = confirmTargetStatus
    ? confirmTargetStatus.code !== 'online' && confirmTargetStatus.code !== 'online_api'
    : false;

  return (
    <div className="bg-white rounded-3xl p-6 sm:p-8 border border-gray-100 shadow-sm space-y-6">
      {/* Header */}
      <div className="flex flex-col sm:flex-row sm:items-center justify-between gap-4">
        <div className="flex items-center gap-3">
          <div className="bg-emerald-50 p-2.5 rounded-xl text-emerald-600">
            <Monitor className="w-6 h-6" />
          </div>
          <div>
            <h2 className="text-xl font-black text-gray-900">Monitor do Agente Desktop</h2>
            <p className="text-sm font-medium text-gray-500">
              Acompanhe o status de conexão dos servidores locais e integrações API Cloud (Inovafarma) em tempo real
            </p>
          </div>
        </div>

        <div className="flex items-center gap-3 self-start sm:self-auto flex-wrap">
          {/* Quick Metrics — exatamente sincronizados com o status de cada linha */}
          <div className="flex items-center flex-wrap gap-2 bg-gray-50 px-3 py-1.5 rounded-xl border border-gray-100 text-xs font-bold">
            <span className="flex items-center gap-1 text-emerald-700">
              <span className="w-2 h-2 rounded-full bg-emerald-500"></span>
              {statusCounts.online} Online
            </span>
            {statusCounts.unstable > 0 && (
              <>
                <span className="text-gray-300">|</span>
                <span className="flex items-center gap-1 text-amber-700">
                  <span className="w-2 h-2 rounded-full bg-amber-500"></span>
                  {statusCounts.unstable} Instável
                </span>
              </>
            )}
            <span className="text-gray-300">|</span>
            <span className="flex items-center gap-1 text-red-700">
              <span className="w-2 h-2 rounded-full bg-red-500"></span>
              {statusCounts.offline} Offline
            </span>
            {statusCounts.unconfigured > 0 && (
              <>
                <span className="text-gray-300">|</span>
                <span className="flex items-center gap-1 text-gray-500">
                  <span className="w-2 h-2 rounded-full bg-gray-400"></span>
                  {statusCounts.unconfigured} Sem agente
                </span>
              </>
            )}
          </div>

          {/* Refresh button */}
          <button
            type="button"
            onClick={fetchStatus}
            disabled={refreshing}
            className="flex items-center gap-1.5 px-3 py-1.5 bg-gray-50 hover:bg-gray-100 text-gray-700 rounded-xl border border-gray-200 text-xs font-bold transition-colors disabled:opacity-50 cursor-pointer"
            title="Atualizar status agora"
          >
            <RefreshCw className={`w-3.5 h-3.5 ${refreshing ? 'animate-spin text-emerald-600' : ''}`} />
            <span>Atualizar</span>
          </button>
        </div>
      </div>

      {actionSuccessMessage && (
        <div className="flex items-center gap-2 p-3 bg-emerald-50 border border-emerald-200 rounded-xl text-xs font-semibold text-emerald-800">
          <CheckCircle2 className="w-4 h-4 text-emerald-600 shrink-0" />
          <span>{actionSuccessMessage}</span>
        </div>
      )}

      {errorMessage && (
        <div className="flex items-center gap-2 p-3 bg-amber-50 border border-amber-200 rounded-xl text-xs text-amber-800">
          <AlertCircle className="w-4 h-4 text-amber-600 shrink-0" />
          <span>{errorMessage}</span>
          <button
            type="button"
            onClick={fetchStatus}
            className="ml-auto underline font-bold hover:text-amber-950 cursor-pointer"
          >
            Tentar novamente
          </button>
        </div>
      )}

      {/* Search Filter (if multiple integrations) */}
      {integrations.length > 2 && (
        <div className="flex items-center gap-2">
          <input
            type="text"
            placeholder="Buscar por nome da farmácia, @slug, machine id ou status..."
            value={searchTerm}
            onChange={(e) => setSearchTerm(e.target.value)}
            className="w-full bg-gray-50 border border-gray-200 rounded-xl px-3.5 py-2 text-xs font-medium text-gray-800 placeholder-gray-400 focus:bg-white focus:border-emerald-500 focus:outline-none transition-colors"
          />
        </div>
      )}

      {/* Table */}
      <div className="overflow-x-auto border border-gray-100 rounded-2xl">
        <table className="w-full text-left border-collapse">
          <thead>
            <tr className="bg-gray-50/70 border-b border-gray-100">
              <th className="py-3.5 px-4 text-xs font-black text-gray-500 uppercase tracking-wider">Farmácia / Loja</th>
              <th className="py-3.5 px-4 text-xs font-black text-gray-500 uppercase tracking-wider">Machine ID</th>
              <th className="py-3.5 px-4 text-xs font-black text-gray-500 uppercase tracking-wider">Último Sinal (Heartbeat)</th>
              <th className="py-3.5 px-4 text-xs font-black text-gray-500 uppercase tracking-wider text-right">Status e Ações</th>
            </tr>
          </thead>
          <tbody className="divide-y divide-gray-50">
            {filteredIntegrations.length === 0 ? (
              <tr>
                <td colSpan={4} className="py-12 text-center">
                  <AlertCircle className="w-8 h-8 text-gray-300 mx-auto mb-2" />
                  <p className="text-sm font-semibold text-gray-700">
                    {integrations.length === 0 
                      ? 'Nenhum Agente Desktop registrado ainda.' 
                      : 'Nenhuma farmácia encontrada para a busca.'}
                  </p>
                  <p className="text-xs text-gray-400 mt-1">
                    {integrations.length === 0 
                      ? 'Gere um token de ativação e instale o aplicativo no computador da farmácia.' 
                      : 'Verifique o termo digitado no campo de busca acima.'}
                  </p>
                </td>
              </tr>
            ) : (
              filteredIntegrations.map(({ item: integration, status }) => {
                const isInova = isInovafarmaIntegration(integration);
                const isUnconfigured = status.code === 'unconfigured';
                const effectiveLastSeen = getEffectiveLastSeen(integration);
                const lastSeenDate = parseSafeTimestamp(effectiveLastSeen);
                const lastApiErrorDate = parseSafeTimestamp(integration.last_api_error_at);
                const showApiError = Boolean(
                  isInova &&
                    !isUnconfigured &&
                    integration.last_api_error &&
                    (!lastSeenDate ||
                      (lastApiErrorDate && lastApiErrorDate.getTime() > lastSeenDate.getTime()))
                );
                const relativeTime = formatRelativeTime(effectiveLastSeen);
                const fullDate = formatSaoPauloDateTime(effectiveLastSeen);
                const displayMachineId = isUnconfigured
                  ? 'Não configurado'
                  : isInova
                    ? 'API Cloud (Inovafarma)'
                    : hasRealMachineId(integration.machine_id)
                      ? String(integration.machine_id).trim()
                      : 'Não configurado';
                const isForceRequested = Boolean(integration.force_full_sync);
                const requestedAtText = formatSaoPauloShort(integration.force_full_sync_requested_at);
                const completedAtText = formatSaoPauloShort(integration.force_full_sync_completed_at);
                const isBusy = triggeringTenantId === integration.tenant_id;

                return (
                  <tr key={integration.id} className="hover:bg-gray-50/60 transition-colors">
                    <td className="py-4 px-4">
                      <div className="flex flex-col">
                        <span className="font-bold text-gray-900 text-sm">{integration.tenants?.name || 'Farmácia Principal'}</span>
                        {integration.tenants?.slug && (
                          <span className="text-xs text-gray-400 font-mono">@{integration.tenants.slug}</span>
                        )}
                      </div>
                    </td>
                    <td className="py-4 px-4">
                      <span
                        className={`inline-flex items-center px-2.5 py-1 rounded-md text-xs font-mono ${
                          isUnconfigured || displayMachineId === 'Não configurado'
                            ? 'bg-gray-50 text-gray-400 border border-gray-200/70 italic font-sans'
                            : isInova
                              ? 'bg-emerald-50 text-emerald-800 border border-emerald-200 font-semibold'
                              : 'bg-gray-100 text-gray-700'
                        }`}
                      >
                        {displayMachineId}
                      </span>
                    </td>
                    <td className="py-4 px-4">
                      {effectiveLastSeen ? (
                        <div className="flex flex-col gap-0.5">
                          <div className="flex items-center gap-1.5 text-xs font-bold text-gray-800">
                            <Clock className="w-3.5 h-3.5 text-gray-400" />
                            <span>{relativeTime}</span>
                          </div>
                          <span className="text-[11px] text-gray-400">{fullDate}</span>
                          {showApiError && (
                            <span
                              className="text-[11px] text-red-600 font-medium max-w-xs truncate"
                              title={integration.last_api_error || undefined}
                            >
                              Última tentativa falhou: {integration.last_api_error}
                            </span>
                          )}
                        </div>
                      ) : (
                        <div className="flex flex-col gap-0.5">
                          <span className="text-xs font-medium text-gray-400">
                            {isUnconfigured
                              ? 'Nunca conectado'
                              : isInova
                                ? 'Nunca sincronizou'
                                : 'Nunca conectado'}
                          </span>
                          {showApiError && (
                            <span
                              className="text-[11px] text-red-600 font-medium max-w-xs truncate"
                              title={integration.last_api_error || undefined}
                            >
                              Erro API: {integration.last_api_error}
                            </span>
                          )}
                        </div>
                      )}
                    </td>
                    <td className="py-4 px-4 text-right">
                      <div className="inline-flex flex-col items-end gap-1.5">
                        <div className="flex flex-wrap items-center justify-end gap-2">
                          <span className={`inline-flex items-center gap-1.5 px-3 py-1.5 rounded-xl text-xs font-bold ${status.color}`}>
                            <span className={`w-2 h-2 rounded-full ${status.dot}`}></span>
                            {status.icon}
                            {status.label}
                          </span>

                          <button
                            type="button"
                            disabled={isForceRequested || isBusy || isUnconfigured}
                            onClick={() => setConfirmTarget(integration)}
                            className={`inline-flex items-center gap-1.5 px-2.5 py-1.5 rounded-xl text-[11px] font-bold border transition-colors ${
                              isForceRequested || isBusy || isUnconfigured
                                ? 'bg-gray-50 text-gray-400 border-gray-200 cursor-not-allowed'
                                : 'bg-white hover:bg-gray-50 text-gray-700 border-gray-200 cursor-pointer shadow-xs'
                            }`}
                            title={
                              isUnconfigured
                                ? 'Configure e conecte o agente desta loja antes de solicitar carga completa.'
                                : isForceRequested
                                  ? 'Carga completa já solicitada. Aguardando conclusão pelo agente.'
                                  : 'Limpar cache local e reenviar todos os produtos e preços do ERP no próximo heartbeat'
                            }
                          >
                            {isBusy ? (
                              <Loader2 className="w-3 h-3 animate-spin" />
                            ) : (
                              <span>🔄</span>
                            )}
                            <span>Forçar Carga Completa</span>
                          </button>
                        </div>

                        {isForceRequested ? (
                          <span className="inline-flex items-center gap-1.5 px-2.5 py-1 rounded-lg bg-amber-50 border border-amber-200 text-amber-800 text-[11px] font-bold">
                            <span>⏳ Carga completa solicitada</span>
                            {requestedAtText && (
                              <span className="font-normal text-amber-700">({requestedAtText})</span>
                            )}
                          </span>
                        ) : (
                          completedAtText && (
                            <span className="text-[11px] text-gray-400 font-medium">
                              Última carga forçada: {completedAtText}
                            </span>
                          )
                        )}
                      </div>
                    </td>
                  </tr>
                );
              })
            )}
          </tbody>
        </table>
      </div>

      {/* Confirmation Modal */}
      {confirmTarget && (
        <div className="fixed inset-0 z-50 flex items-center justify-center bg-black/50 p-4 backdrop-blur-xs">
          <div className="bg-white rounded-3xl max-w-md w-full p-6 shadow-2xl border border-gray-100 space-y-4">
            <div className="flex items-start justify-between gap-3">
              <div className="flex items-center gap-3">
                <div className="w-10 h-10 rounded-2xl bg-amber-50 text-amber-600 flex items-center justify-center shrink-0 text-lg">
                  🔄
                </div>
                <div>
                  <h3 className="text-base font-black text-gray-900">Forçar Carga Completa</h3>
                  <p className="text-xs font-bold text-gray-500">
                    {confirmTarget.tenants?.name || confirmTarget.tenant_id}
                  </p>
                </div>
              </div>
              <button
                type="button"
                onClick={() => setConfirmTarget(null)}
                disabled={triggeringTenantId === confirmTarget.tenant_id}
                className="p-1.5 rounded-xl text-gray-400 hover:text-gray-600 hover:bg-gray-100 cursor-pointer"
              >
                <X className="w-4 h-4" />
              </button>
            </div>

            <p className="text-sm text-gray-700 leading-relaxed">
              Isso instruirá o agente desta loja a limpar o cache local e reenviar todos os produtos e preços do ERP no próximo heartbeat. Continuar?
            </p>

            {isConfirmTargetOffline && (
              <div className="p-3 bg-amber-50 border border-amber-200 rounded-2xl text-xs font-semibold text-amber-800 flex items-start gap-2">
                <AlertCircle className="w-4 h-4 text-amber-600 shrink-0 mt-0.5" />
                <span>
                  Este agente está <strong>{confirmTargetStatus?.label}</strong> no momento. Você ainda pode agendar — a carga completa rodará automaticamente assim que o agente voltar a ficar Online.
                </span>
              </div>
            )}

            <div className="flex items-center justify-end gap-2 pt-2">
              <button
                type="button"
                onClick={() => setConfirmTarget(null)}
                disabled={triggeringTenantId === confirmTarget.tenant_id}
                className="px-4 py-2 rounded-xl border border-gray-200 text-xs font-bold text-gray-700 hover:bg-gray-50 cursor-pointer"
              >
                Cancelar
              </button>
              <button
                type="button"
                onClick={() => void handleConfirmForceFullSync()}
                disabled={triggeringTenantId === confirmTarget.tenant_id}
                className="inline-flex items-center gap-1.5 px-4 py-2 rounded-xl bg-emerald-600 hover:bg-emerald-700 text-white text-xs font-bold shadow-sm cursor-pointer disabled:opacity-60"
              >
                {triggeringTenantId === confirmTarget.tenant_id && (
                  <Loader2 className="w-3.5 h-3.5 animate-spin" />
                )}
                <span>Confirmar Carga Completa</span>
              </button>
            </div>
          </div>
        </div>
      )}
    </div>
  );
};
