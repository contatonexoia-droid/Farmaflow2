import React, { useState, useEffect } from 'react';
import { X, Search, User, Inbox, RotateCcw } from 'lucide-react';
import { supabase } from '../services/supabase';

interface ChatTransferModalProps {
  isOpen: boolean;
  onClose: () => void;
  onTransfer: (data: {
    userId?: string;
    targetUserId?: string | null;
    targetUserName?: string;
    inboxId?: string;
  }) => void;
  onReturnToQueue?: () => void;
  tenantId?: string;
  currentAssigneeId?: string | null;
}

const isCourierRole = (role?: string | null): boolean => {
  const norm = String(role || '').trim().toLowerCase();
  return ['courier', 'entregador', 'motoboy', 'delivery_man', 'driver'].some(
    (p) => norm === p || norm.includes(p)
  );
};

export const ChatTransferModal: React.FC<ChatTransferModalProps> = ({
  isOpen,
  onClose,
  onTransfer,
  onReturnToQueue,
  tenantId,
  currentAssigneeId,
}) => {
  const [search, setSearch] = useState('');
  const [tab, setTab] = useState<'USERS' | 'INBOXES'>('USERS');

  const [users, setUsers] = useState<any[]>([]);
  const [inboxes, setInboxes] = useState<any[]>([]);
  const [loadingUsers, setLoadingUsers] = useState(false);

  useEffect(() => {
    if (isOpen && tenantId) {
      setSearch('');
      fetchData();
    }
  }, [isOpen, tenantId]);

  const fetchData = async () => {
    try {
      const inboxRes = await fetch(`/api/v1/inboxes?storeId=${encodeURIComponent(tenantId || 'default')}&forTransfer=true`);
      if (inboxRes.ok) {
        const json = await inboxRes.json();
        if (json.data && Array.isArray(json.data)) {
          setInboxes(json.data);
        }
      } else {
        const { data: inboxData } = await supabase.from('inboxes').select('*').eq('store_id', tenantId);
        if (inboxData) setInboxes(inboxData);
      }
    } catch (_) {}

    setLoadingUsers(true);
    try {
      let token = '';
      try {
        const { data: sessionData } = await supabase.auth.getSession();
        token = sessionData?.session?.access_token || '';
      } catch (_) {}

      const headers: Record<string, string> = {
        'x-tenant-id': tenantId || 'default',
      };
      if (token) headers['Authorization'] = `Bearer ${token}`;

      // 1) Endpoint dedicado (isolado por tenant_id e sem COURIER)
      const agentsRes = await fetch(`/api/v1/chat/agents?tenantId=${encodeURIComponent(tenantId || 'default')}`, {
        headers,
      });
      if (agentsRes.ok) {
        const json = await agentsRes.json();
        if (Array.isArray(json.data)) {
          setUsers(
            json.data
              .filter((u: any) => !isCourierRole(u.role))
              .map((u: any) => ({
                id: u.id,
                full_name: u.name || u.full_name || u.email || 'Atendente',
                role: u.role || 'OPERATOR',
                email: u.email,
              }))
          );
          return;
        }
      }

      // 2) Fallback seguro
      const userRes = await fetch(`/api/v1/team/users?tenantId=${encodeURIComponent(tenantId || 'default')}`, {
        headers,
      });
      if (userRes.ok) {
        const json = await userRes.json();
        if (Array.isArray(json.data)) {
          setUsers(
            json.data
              .filter((u: any) => !isCourierRole(u.role))
              .map((u: any) => ({
                id: u.id,
                full_name: u.full_name || u.name || u.email || 'Atendente',
                role: u.role || 'OPERATOR',
                email: u.email,
              }))
          );
          return;
        }
      }

      const { data: tenantUsers } = await supabase
        .from('tenant_users')
        .select('*')
        .eq('tenant_id', tenantId);
      if (tenantUsers && tenantUsers.length > 0) {
        setUsers(
          tenantUsers
            .filter((u: any) => u.active !== false && !isCourierRole(u.role))
            .map((u: any) => ({ id: u.id, full_name: u.name, role: u.role, email: u.email }))
        );
        return;
      }

      const { data: userData } = await supabase.from('profiles').select('*').eq('tenant_id', tenantId);
      if (userData) {
        setUsers(
          userData
            .filter((u: any) => !isCourierRole(u.role))
            .map((u: any) => ({
              id: u.id,
              full_name: u.full_name || u.name || u.email || 'Atendente',
              role: u.role || 'OPERATOR',
              email: u.email,
            }))
        );
      }
    } catch (_) {
    } finally {
      setLoadingUsers(false);
    }
  };

  if (!isOpen) return null;

  const filteredUsers = users.filter((u) =>
    String(u.full_name || u.name || '')
      .toLowerCase()
      .includes(search.toLowerCase())
  );

  const filteredInboxes = inboxes.filter((i) =>
    String(i.name || '')
      .toLowerCase()
      .includes(search.toLowerCase())
  );

  return (
    <div className="fixed inset-0 bg-black/50 backdrop-blur-sm z-50 flex items-center justify-center p-4">
      <div className="bg-white rounded-3xl shadow-2xl w-full max-w-sm overflow-hidden relative animate-in fade-in zoom-in duration-200">
        <div className="p-4 border-b border-gray-100 flex items-center justify-between bg-gray-50/50">
          <h2 className="font-bold text-gray-800">Transferir Atendimento</h2>
          <button
            type="button"
            onClick={onClose}
            className="p-2 text-gray-400 hover:text-gray-600 hover:bg-gray-100 rounded-xl transition-colors cursor-pointer"
          >
            <X className="w-5 h-5" />
          </button>
        </div>

        <div className="flex border-b border-gray-100">
          <button
            type="button"
            className={`flex-1 py-3 text-sm font-bold transition-colors cursor-pointer ${
              tab === 'USERS'
                ? 'text-emerald-700 border-b-2 border-emerald-600 bg-emerald-50/40'
                : 'text-gray-500 hover:bg-gray-50'
            }`}
            onClick={() => setTab('USERS')}
          >
            Atendentes
          </button>
          <button
            type="button"
            className={`flex-1 py-3 text-sm font-bold transition-colors cursor-pointer ${
              tab === 'INBOXES'
                ? 'text-emerald-700 border-b-2 border-emerald-600 bg-emerald-50/40'
                : 'text-gray-500 hover:bg-gray-50'
            }`}
            onClick={() => setTab('INBOXES')}
          >
            Departamentos
          </button>
        </div>

        <div className="p-4">
          <div className="relative mb-3">
            <Search className="w-4 h-4 absolute left-3 top-3 text-gray-400" />
            <input
              type="text"
              placeholder={tab === 'INBOXES' ? 'Buscar departamento...' : 'Buscar colega da loja...'}
              className="w-full pl-9 pr-3 py-2 rounded-xl border border-gray-200 bg-white focus:outline-none focus:ring-2 focus:ring-emerald-500 text-sm"
              value={search}
              onChange={(e) => setSearch(e.target.value)}
            />
          </div>

          <div className="space-y-1.5 max-h-60 overflow-y-auto">
            {tab === 'USERS' &&
              filteredUsers.map((u) => {
                const isCurrent = Boolean(currentAssigneeId && String(currentAssigneeId) === String(u.id));
                const roleLabel = ['chat_agent', 'chat_only', 'atendente_chat', 'atendente de chat'].includes(
                  String(u.role || '').toLowerCase().trim()
                )
                  ? 'Atendente de Chat'
                  : u.role || 'Colaborador';

                return (
                  <button
                    key={u.id}
                    type="button"
                    onClick={() => {
                      onTransfer({
                        userId: u.id,
                        targetUserId: u.id,
                        targetUserName: u.full_name || 'Atendente',
                      });
                      onClose();
                    }}
                    className={`w-full flex items-center justify-between gap-3 p-2.5 rounded-xl transition-colors text-left cursor-pointer ${
                      isCurrent ? 'bg-emerald-50/70 border border-emerald-200' : 'hover:bg-gray-50'
                    }`}
                  >
                    <div className="flex items-center gap-3 min-w-0">
                      <div className="w-9 h-9 bg-emerald-100 rounded-full flex items-center justify-center shrink-0">
                        <User className="w-4 h-4 text-emerald-700" />
                      </div>
                      <div className="min-w-0">
                        <span className="font-bold text-gray-800 text-sm block truncate">
                          {u.full_name || 'Usuário Sem Nome'}
                        </span>
                        <span className="text-[10px] uppercase font-bold text-gray-500 block">
                          {roleLabel}
                        </span>
                      </div>
                    </div>
                    {isCurrent && (
                      <span className="text-[10px] font-bold px-2 py-0.5 rounded-full bg-emerald-100 text-emerald-700 shrink-0">
                        Atual
                      </span>
                    )}
                  </button>
                );
              })}

            {tab === 'INBOXES' &&
              filteredInboxes.map((inbox) => (
                <button
                  key={inbox.id}
                  type="button"
                  onClick={() => {
                    onTransfer({ inboxId: inbox.id });
                    onClose();
                  }}
                  className="w-full flex items-center gap-3 p-2.5 hover:bg-gray-50 rounded-xl transition-colors text-left cursor-pointer"
                >
                  <div className="w-9 h-9 bg-indigo-50 rounded-xl flex items-center justify-center shrink-0">
                    <Inbox className="w-4 h-4 text-indigo-600" />
                  </div>
                  <div className="min-w-0">
                    <span className="font-bold text-gray-700 text-sm block truncate">{inbox.name}</span>
                    {inbox.description && (
                      <span className="text-xs text-gray-500 block truncate">{inbox.description}</span>
                    )}
                  </div>
                </button>
              ))}

            {tab === 'USERS' && loadingUsers && (
              <p className="text-center text-gray-400 text-xs py-4">Carregando equipe da loja...</p>
            )}
            {tab === 'USERS' && !loadingUsers && filteredUsers.length === 0 && (
              <p className="text-center text-gray-400 text-sm py-4">Nenhum atendente elegível encontrado.</p>
            )}
            {tab === 'INBOXES' && filteredInboxes.length === 0 && (
              <p className="text-center text-gray-400 text-sm py-4">Nenhuma caixa de entrada encontrada.</p>
            )}
          </div>

          {onReturnToQueue && (
            <div className="mt-3 pt-3 border-t border-gray-100">
              <button
                type="button"
                onClick={() => {
                  onReturnToQueue();
                  onClose();
                }}
                className="w-full py-2 px-3 rounded-xl text-xs font-bold text-amber-800 bg-amber-50 hover:bg-amber-100 border border-amber-200 transition-colors flex items-center justify-center gap-1.5 cursor-pointer"
              >
                <RotateCcw className="w-3.5 h-3.5" />
                <span>Devolver atendimento para a fila (Aguardando)</span>
              </button>
            </div>
          )}
        </div>
      </div>
    </div>
  );
};
