import React, { useState, useEffect, useRef, useMemo } from 'react';
import { Search, Send, FileText, Image as ImageIcon, Paperclip, Camera, User, Users, Clock, ShoppingBag, ShoppingCart, CreditCard, MessageSquare, Lock, AlertCircle, RefreshCw, RotateCcw, Smartphone, ChevronLeft, ChevronDown, ChevronUp, Info, BarChart2, CheckCircle2, UserPlus, Inbox, MoreVertical, Kanban, LayoutList, Columns, QrCode, Pill, Sparkles, Calendar, X, Download, Smile, Trash2, BellRing, Copy, SlidersHorizontal, Sun, Moon, CheckCheck, MapPin, ExternalLink, Eye, Phone, Upload, Mic, Reply, Forward, Pencil, Plus, MessageSquarePlus } from 'lucide-react';
import { toast } from 'sonner';
import { ChatTransferModal } from './ChatTransferModal';
import { AiChatCopilot } from './AiChatCopilot';
import { ChatKanban, isConversationAssignedToIdentifiers, matchesChatVisibilityFilters } from './ChatKanban';
import { WhatsAppConnectModal } from './WhatsAppConnectModal';
import { ChatCatalogTab, ChatCatalogProduct } from './ChatCatalogTab';
import { ChatOrderTab, ChatOrderDraft, createEmptyChatOrderDraft } from './ChatOrderTab';
import {
  ChatAudioPlayer,
  ChatImageLightbox,
  ChatImageLightboxData,
  ChatPdfPreviewModal,
  ChatPdfPreviewData,
  formatChatFileSize,
  parseChatDocumentDisplay,
  sanitizeChatDownloadFilename,
} from './ChatMediaControls';
import {
  ChatConversationContextMenu,
  ChatDeleteConversationModal,
  ChatDesktopMessageContextMenu,
  ChatEditMessageModal,
  ChatFloatingReactionPill,
  ChatForwardMessageModal,
  ChatInConversationSearchBar,
  ChatMessageCapabilities,
  ChatNewConversationModal,
  ChatSelectedMessageHeaderBar,
  ChatVoiceRecorderBar,
  RecordedAudioPayload,
} from './ChatPhase2Controls';
import { supabase } from '../services/supabase';
import { calculateItemDepletionForecast, isProductContinuousUse } from '../utils/pharmaContext';
import { optimizeCameraPhotoForChat } from '../utils/chatImageCompress';
import { getStoreSlug, getStoreUrl } from '../lib/store';

// Helper to determine active tenant logic for demo
const DEMO_TENANT_ID = 'tenant-id'; // Assume this for now if not passed

const FILTER_TABS = [
  { id: 'aguardando', label: 'Aguardando' },
  { id: 'meus', label: 'Meus' },
  { id: 'equipe', label: 'Equipe' },
  { id: 'todos', label: 'Todos' },
  { id: 'finalizadas', label: 'Finalizadas' }
];

const DEFAULT_ABANDON_REENGAGE_MSG =
  'Olá {{cliente}}! Vi que nosso atendimento ficou em aberto por aqui. Ainda posso te ajudar com seu pedido ou orçamento na {{loja}}?';

interface ChatSlaSettings {
  sla_alerts_enabled: boolean;
  sla_first_response_minutes: number;
  abandon_hours: number;
  abandon_reengage_message: string;
}

const DEFAULT_CHAT_SLA_SETTINGS: ChatSlaSettings = {
  sla_alerts_enabled: true,
  sla_first_response_minutes: 5,
  abandon_hours: 4,
  abandon_reengage_message: DEFAULT_ABANDON_REENGAGE_MSG,
};

function formatSlaMinutesCompact(elapsedMs: number): string {
  const totalMins = Math.max(1, Math.floor(elapsedMs / 60_000));
  if (totalMins < 60) {
    return `${totalMins}m`;
  }
  const hours = Math.floor(totalMins / 60);
  const remMins = totalMins % 60;
  return remMins > 0 ? `${hours}h ${remMins}m` : `${hours}h`;
}

function formatAbandonHoursCompact(elapsedMs: number): string {
  const totalHours = Math.max(1, Math.floor(elapsedMs / 3_600_000));
  return `${totalHours}h`;
}

interface ConversationSlaAlert {
  isSlaBreached: boolean;
  isSlaWarning: boolean;
  isAbandonedAlert: boolean;
  waitLabel: string;
  abandonLabel: string;
  refMs: number;
}

function computeConversationSlaAlert(
  conv: any,
  nowTs: number,
  slaSettings: ChatSlaSettings
): ConversationSlaAlert | null {
  if (!conv || !slaSettings.sla_alerts_enabled) return null;
  const st = String(conv.status || '').toLowerCase();
  const ks = String(conv.kanban_stage || '').toLowerCase();
  if (st === 'closed' || st === 'finalizado' || ks === 'closed' || ks === 'finalizado') {
    return null;
  }

  // 1) 1ª Resposta Lenta: conversa aberta sem first_human_response_at (e sem last_agent_message_at)
  if (!conv.first_human_response_at && !conv.last_agent_message_at) {
    const custRefIso = conv.last_customer_message_at || conv.created_at;
    const custRefMs = custRefIso ? new Date(custRefIso).getTime() : 0;
    if (custRefMs > 0 && Number.isFinite(custRefMs)) {
      const waitMs = Math.max(0, nowTs - custRefMs);
      const limitMinutes = Math.max(1, Number(slaSettings.sla_first_response_minutes || 5));
      const limitMs = limitMinutes * 60_000;
      if (waitMs > limitMs) {
        return {
          isSlaBreached: true,
          isSlaWarning: false,
          isAbandonedAlert: false,
          waitLabel: formatSlaMinutesCompact(waitMs),
          abandonLabel: '',
          refMs: custRefMs,
        };
      }
      if (waitMs >= limitMs * 0.7) {
        return {
          isSlaBreached: false,
          isSlaWarning: true,
          isAbandonedAlert: false,
          waitLabel: formatSlaMinutesCompact(waitMs),
          abandonLabel: '',
          refMs: custRefMs,
        };
      }
    }
    return null;
  }

  // 2) Abandono: última interação foi do atendente, passou abandon_hours e não foi retomada
  const agentIso = conv.last_agent_message_at || conv.first_human_response_at;
  const agentMs = agentIso ? new Date(agentIso).getTime() : 0;
  if (!agentMs || !Number.isFinite(agentMs)) return null;

  const custMs = conv.last_customer_message_at ? new Date(conv.last_customer_message_at).getTime() : 0;
  if (custMs > agentMs) return null;

  const reengagedMs = conv.reengaged_at ? new Date(conv.reengaged_at).getTime() : 0;
  if (reengagedMs >= agentMs) return null;

  const abandonElapsedMs = Math.max(0, nowTs - agentMs);
  const abandonLimitMs = Math.max(1, Number(slaSettings.abandon_hours || 4)) * 3_600_000;
  if (abandonElapsedMs > abandonLimitMs) {
    return {
      isSlaBreached: false,
      isSlaWarning: false,
      isAbandonedAlert: true,
      waitLabel: '',
      abandonLabel: formatAbandonHoursCompact(abandonElapsedMs),
      refMs: agentMs,
    };
  }

  return null;
}

const GENERIC_AGENT_PLACEHOLDERS = new Set([
  'atendido',
  'outro',
  'outro colaborador',
  'outro atendente',
  'proprietário',
  'proprietario',
  'proprietário(a)',
  'proprietario(a)',
  'atendente',
  'colaborador',
  'operador',
  'usuário',
  'usuario',
  'user',
  'admin',
  'administrador',
  'gerente',
  'gestor',
  'dono',
  'dono da loja',
  'farmácia',
  'farmacia',
  'loja',
  'equipe',
  'colega',
  'sem nome',
  'null',
  'undefined',
]);

const isGenericPlaceholderAgentName = (raw?: string | null): boolean => {
  const clean = String(raw || '').trim().toLowerCase().replace(/\s+/g, ' ');
  if (!clean) return true;
  if (GENERIC_AGENT_PLACEHOLDERS.has(clean)) return true;
  if (clean.startsWith('admin_') || clean.startsWith('user_')) return true;
  if (/^[0-9a-f]{8}-[0-9a-f]{4}-[0-9a-f]{4}-[0-9a-f]{4}-[0-9a-f]{12}$/i.test(clean)) return true;
  return false;
};

const formatReadableEmailPrefix = (email?: string | null): string => {
  const raw = String(email || '').trim();
  if (!raw || !raw.includes('@')) return '';
  const prefix = raw.split('@')[0].replace(/[._-]+/g, ' ').replace(/\d+/g, ' ').trim();
  if (!prefix) return '';
  return prefix
    .split(/\s+/)
    .filter(Boolean)
    .map((w) => w.charAt(0).toUpperCase() + w.slice(1).toLowerCase())
    .join(' ');
};

export const formatFirstName = (fullName?: string | null, fallback = 'Colega'): string => {
  const raw = String(fullName || '').trim();
  if (!raw || isGenericPlaceholderAgentName(raw)) return fallback;
  const normalized = raw.includes('@') ? formatReadableEmailPrefix(raw) : raw;
  if (!normalized || isGenericPlaceholderAgentName(normalized)) return fallback;
  const firstToken = normalized.split(/\s+/)[0] || '';
  if (!firstToken || isGenericPlaceholderAgentName(firstToken)) return fallback;
  return firstToken.charAt(0).toUpperCase() + firstToken.slice(1);
};

const getFirstName = (fullName?: string | null, fallback = 'Colega'): string =>
  formatFirstName(fullName, fallback);

const extractAssignedIdFromHandoff = (handoffReason?: any): string | null => {
  if (typeof handoffReason !== 'string') return null;
  const trimmed = handoffReason.trim();
  for (const prefix of ['ASSIGNED:', 'TAKEOVER:', 'TRANSFERRED:']) {
    if (trimmed.toUpperCase().startsWith(prefix)) {
      const val = trimmed.slice(prefix.length).trim();
      if (val && val !== 'null' && val !== 'undefined') return val;
    }
  }
  return null;
};

const extractAssignedIdFromConv = (conv?: any): string => {
  if (!conv) return '';
  const direct = conv.assigned_user_id || conv.assigned_to || conv.agent_id;
  if (direct && String(direct).trim() && String(direct).trim() !== 'null') {
    return String(direct).trim();
  }
  return extractAssignedIdFromHandoff(conv.bot_handoff_reason) || '';
};

const getAgentBadgeColors = (seed: string, isDark: boolean): string => {
  const lightPalette = [
    'bg-blue-50 text-blue-700 border-blue-200',
    'bg-indigo-50 text-indigo-700 border-indigo-200',
    'bg-teal-50 text-teal-700 border-teal-200',
    'bg-violet-50 text-violet-700 border-violet-200',
    'bg-rose-50 text-rose-700 border-rose-200',
    'bg-cyan-50 text-cyan-700 border-cyan-200',
  ];
  const darkPalette = [
    'bg-blue-950/60 text-blue-300 border-blue-800/60',
    'bg-indigo-950/60 text-indigo-300 border-indigo-800/60',
    'bg-teal-950/60 text-teal-300 border-teal-800/60',
    'bg-violet-950/60 text-violet-300 border-violet-800/60',
    'bg-rose-950/60 text-rose-300 border-rose-800/60',
    'bg-cyan-950/60 text-cyan-300 border-cyan-800/60',
  ];
  const src = String(seed || 'agent').toLowerCase();
  let hash = 0;
  for (let i = 0; i < src.length; i++) {
    hash = src.charCodeAt(i) + ((hash << 5) - hash);
  }
  const palette = isDark ? darkPalette : lightPalette;
  return palette[Math.abs(hash) % palette.length];
};

const formatAssignedTime = (iso?: string | null): string => {
  if (!iso) return '';
  try {
    const d = new Date(iso);
    if (isNaN(d.getTime())) return '';
    return d.toLocaleTimeString('pt-BR', {
      hour: '2-digit',
      minute: '2-digit',
      timeZone: 'America/Sao_Paulo',
    });
  } catch {
    return '';
  }
};

const parseLocalDate = (dateInput?: string | number | Date | null): Date | null => {
  if (dateInput === null || dateInput === undefined || dateInput === '') return null;
  const d = dateInput instanceof Date ? new Date(dateInput.getTime()) : new Date(dateInput);
  return isNaN(d.getTime()) ? null : d;
};

const getLocalDayKey = (dateInput?: string | number | Date | null): string | null => {
  const d = parseLocalDate(dateInput);
  if (!d) return null;
  const yyyy = d.getFullYear();
  const mm = String(d.getMonth() + 1).padStart(2, '0');
  const dd = String(d.getDate()).padStart(2, '0');
  return `${yyyy}-${mm}-${dd}`;
};

const formatLocalHHmm = (d: Date): string => {
  const hh = String(d.getHours()).padStart(2, '0');
  const min = String(d.getMinutes()).padStart(2, '0');
  return `${hh}:${min}`;
};

const formatMessageBubbleTime = (dateInput?: string | number | Date | null): string => {
  const d = parseLocalDate(dateInput);
  if (!d) return '';
  return formatLocalHHmm(d);
};

const formatDateDividerLabel = (dateInput?: string | number | Date | null): string => {
  const d = parseLocalDate(dateInput);
  if (!d) return '';
  const now = new Date();
  const targetKey = getLocalDayKey(d);
  const todayKey = getLocalDayKey(now);
  if (targetKey === todayKey) return 'Hoje';
  const yesterday = new Date(now.getFullYear(), now.getMonth(), now.getDate() - 1);
  if (targetKey === getLocalDayKey(yesterday)) return 'Ontem';
  const dd = String(d.getDate()).padStart(2, '0');
  const mm = String(d.getMonth() + 1).padStart(2, '0');
  const yyyy = d.getFullYear();
  return `${dd}/${mm}/${yyyy}`;
};

const formatConversationListTimestamp = (dateInput?: string | number | Date | null): string => {
  const d = parseLocalDate(dateInput);
  if (!d) return '';
  const now = new Date();
  const targetKey = getLocalDayKey(d);
  const todayKey = getLocalDayKey(now);
  const hhmm = formatLocalHHmm(d);
  if (targetKey === todayKey) return hhmm;
  const yesterday = new Date(now.getFullYear(), now.getMonth(), now.getDate() - 1);
  if (targetKey === getLocalDayKey(yesterday)) return `Ontem ${hhmm}`;
  const dd = String(d.getDate()).padStart(2, '0');
  const mm = String(d.getMonth() + 1).padStart(2, '0');
  if (d.getFullYear() === now.getFullYear()) return `${dd}/${mm} ${hhmm}`;
  const yy = String(d.getFullYear()).slice(-2);
  return `${dd}/${mm}/${yy}`;
};

const formatFullDateTimeTooltip = (dateInput?: string | number | Date | null): string => {
  const d = parseLocalDate(dateInput);
  if (!d) return '';
  const dd = String(d.getDate()).padStart(2, '0');
  const mm = String(d.getMonth() + 1).padStart(2, '0');
  const yyyy = d.getFullYear();
  return `${dd}/${mm}/${yyyy} às ${formatLocalHHmm(d)}`;
};

const isInternalTimelineMessage = (msg: any): boolean =>
  Boolean(msg?.sender_type === 'SYSTEM' || msg?.is_internal === true);

const WA_BG_PATTERN_LIGHT = `url("data:image/svg+xml,%3Csvg width='52' height='52' viewBox='0 0 52 52' xmlns='http://www.w3.org/2000/svg'%3E%3Cg fill='none' fill-rule='evenodd'%3E%3Cg fill='%238696a0' fill-opacity='0.08'%3E%3Cpath d='M10 10h4v4h-4zM36 12a3 3 0 1 1 0 6 3 3 0 0 1 0-6zm-18 22h6v2h-6zm20 6a2 2 0 1 1 0 4 2 2 0 0 1 0-4zM8 36a2 2 0 1 1 0 4 2 2 0 0 1 0-4zm16-20a2 2 0 1 1 0 4 2 2 0 0 1 0-4z'/%3E%3C/g%3E%3C/g%3E%3C/svg%3E")`;
const WA_BG_PATTERN_DARK = `url("data:image/svg+xml,%3Csvg width='52' height='52' viewBox='0 0 52 52' xmlns='http://www.w3.org/2000/svg'%3E%3Cg fill='none' fill-rule='evenodd'%3E%3Cg fill='%238696a0' fill-opacity='0.05'%3E%3Cpath d='M10 10h4v4h-4zM36 12a3 3 0 1 1 0 6 3 3 0 0 1 0-6zm-18 22h6v2h-6zm20 6a2 2 0 1 1 0 4 2 2 0 0 1 0-4zM8 36a2 2 0 1 1 0 4 2 2 0 0 1 0-4zm16-20a2 2 0 1 1 0 4 2 2 0 0 1 0-4z'/%3E%3C/g%3E%3C/g%3E%3C/svg%3E")`;

const getExternalMsgId = (msg: any): string | null => {
  const raw = msg?.remote_id ?? msg?.whatsapp_message_id ?? msg?.external_id ?? null;
  if (raw === null || raw === undefined) return null;
  const trimmed = String(raw).trim();
  if (!trimmed || trimmed === 'null' || trimmed === 'undefined') return null;
  return trimmed;
};

const isTempClientMessage = (msg: any): boolean => {
  const idStr = String(msg?.id || '');
  return idStr.startsWith('temp_') || msg?.localStatus === 'sending';
};

const normalizeMsgTextForDedup = (val: any): string =>
  String(val || '')
    .trim()
    .replace(/\s+/g, ' ');

const renderWhatsAppBoldSegment = (str: string, keyPrefix: string): React.ReactNode => {
  if (!str.includes('*')) return str;

  const regex = /\*\*([^*\n]+)\*\*|\*([^\s*\n](?:[^*\n]*[^\s*\n])?)\*/g;
  const parts: React.ReactNode[] = [];
  let lastIndex = 0;
  let match: RegExpExecArray | null;
  let keyIdx = 0;

  while ((match = regex.exec(str)) !== null) {
    if (match.index > lastIndex) {
      parts.push(str.slice(lastIndex, match.index));
    }
    const boldContent = match[1] ?? match[2] ?? '';
    parts.push(
      <strong key={`${keyPrefix}-b-${keyIdx++}`} className="font-bold">
        {boldContent}
      </strong>
    );
    lastIndex = regex.lastIndex;
  }

  if (lastIndex < str.length) {
    parts.push(str.slice(lastIndex));
  }

  return parts.length > 0 ? parts : str;
};

const renderWhatsAppFormattedText = (text: any): React.ReactNode => {
  if (text === null || text === undefined) return '';
  const str = String(text);
  const urlRegex = /(https?:\/\/[^\s<]+)/gi;
  if (!urlRegex.test(str)) {
    return renderWhatsAppBoldSegment(str, 'wa');
  }
  urlRegex.lastIndex = 0;

  const parts: React.ReactNode[] = [];
  let lastIndex = 0;
  let match: RegExpExecArray | null;
  let idx = 0;

  while ((match = urlRegex.exec(str)) !== null) {
    if (match.index > lastIndex) {
      parts.push(
        <React.Fragment key={`wa-txt-${idx++}`}>
          {renderWhatsAppBoldSegment(str.slice(lastIndex, match.index), `wa-${idx}`)}
        </React.Fragment>
      );
    }

    let rawUrl = match[0];
    let trailing = '';
    while (rawUrl.length > 0 && /[.,;!?)}\]]$/.test(rawUrl)) {
      trailing = rawUrl.slice(-1) + trailing;
      rawUrl = rawUrl.slice(0, -1);
    }

    const isGoogleMaps = /^https?:\/\/(?:www\.)?(?:google\.com\/maps|maps\.google\.com|maps\.app\.goo\.gl)/i.test(rawUrl);
    parts.push(
      <a
        key={`wa-url-${idx++}`}
        href={rawUrl}
        target="_blank"
        rel="noopener noreferrer"
        onClick={(e) => e.stopPropagation()}
        className={
          isGoogleMaps
            ? 'inline-flex items-center gap-1 font-semibold underline decoration-emerald-500/70 underline-offset-2 text-emerald-700 dark:text-emerald-300 hover:opacity-85 break-all'
            : 'underline underline-offset-2 text-emerald-700 dark:text-[#53bdeb] hover:opacity-85 break-all'
        }
      >
        {isGoogleMaps ? (
          <>
            <span>Abrir no Google Maps</span>
            <ExternalLink className="w-3 h-3 inline shrink-0" />
          </>
        ) : (
          rawUrl
        )}
      </a>
    );

    if (trailing) {
      parts.push(trailing);
    }

    lastIndex = urlRegex.lastIndex;
  }

  if (lastIndex < str.length) {
    parts.push(
      <React.Fragment key={`wa-tail-${idx++}`}>
        {renderWhatsAppBoldSegment(str.slice(lastIndex), `wa-tail-${idx}`)}
      </React.Fragment>
    );
  }

  return parts.length > 0 ? parts : str;
};

const isMsgDeleted = (msg: any): boolean =>
  Boolean(
    msg?.is_deleted === true ||
    msg?.content === '🚫 Mensagem apagada' ||
    msg?.content === 'Mensagem apagada' ||
    msg?.content === '🚫 Nota interna apagada'
  );

const parseEditedMessageContent = (rawContent: any): { text: string; isEdited: boolean } => {
  const str = rawContent === null || rawContent === undefined ? '' : String(rawContent);
  if (/\s*\(editada\)\s*$/i.test(str)) {
    return {
      text: str.replace(/\s*\(editada\)\s*$/i, '').trimEnd(),
      isEdited: true,
    };
  }
  return { text: str, isEdited: false };
};

const extractLocationDisplay = (
  text: string
): { isLive: boolean; title: string; details: string[]; mapsUrl: string } | null => {
  const trimmed = text.trim();
  if (!/^(?:📍\s*)?Localização/i.test(trimmed)) return null;
  const mapsMatch = trimmed.match(/https?:\/\/(?:www\.)?google\.com\/maps\?[^\s]+/i);
  if (!mapsMatch) return null;
  const mapsUrl = mapsMatch[0];
  const lines = trimmed
    .split(/\r?\n/)
    .map((l) => l.trim())
    .filter((l) => l && l !== mapsUrl);
  const firstLine = lines[0] || '';
  const isLive = /tempo real/i.test(firstLine);
  const cleanedFirst = firstLine
    .replace(/^📍\s*/i, '')
    .replace(/^Localização(?:\s+em tempo real)?\s*:?\s*/i, '')
    .trim();
  const details = [
    ...(cleanedFirst ? [cleanedFirst] : []),
    ...lines.slice(1),
  ];
  return {
    isLive,
    title: isLive ? 'Localização em tempo real' : 'Localização compartilhada',
    details,
    mapsUrl,
  };
};

const extractSharedContactsDisplay = (
  text: string
): { entries: { name: string; phone?: string }[] } | null => {
  const trimmed = text.trim();
  const singleMatch = trimmed.match(/^(?:👤\s*)?Contato compartilhado:\s*(.+)$/i);
  if (singleMatch) {
    const body = singleMatch[1].trim();
    const parts = body.split(/\s+—\s+|\s+-\s+/);
    return {
      entries: [
        {
          name: parts[0]?.trim() || body,
          phone: parts.slice(1).join(' — ').trim() || undefined,
        },
      ],
    };
  }
  if (/^(?:👤\s*)?Contatos compartilhados:/i.test(trimmed)) {
    const lines = trimmed
      .split(/\r?\n/)
      .slice(1)
      .map((l) => l.replace(/^[•\-*]\s*/, '').trim())
      .filter(Boolean);
    if (lines.length > 0) {
      return {
        entries: lines.map((line) => {
          const parts = line.split(/\s+—\s+|\s+-\s+/);
          return {
            name: parts[0]?.trim() || line,
            phone: parts.slice(1).join(' — ').trim() || undefined,
          };
        }),
      };
    }
  }
  return null;
};

interface ChatQuotedInfo {
  isStatus?: boolean;
  quotedType?: 'image' | 'video' | 'document' | 'product' | 'audio' | 'text' | string;
  quotedCaption?: string | null;
  quotedText?: string | null;
  quotedAuthor?: string | null;
  fromMe?: boolean;
  stanzaId?: string | null;
  remoteJid?: string | null;
  participant?: string | null;
  quotedThumbnail?: string | null;
  quotedImageUrl?: string | null;
}

const renderSearchHighlightedText = (text: string, query: string): React.ReactNode => {
  const cleanQuery = String(query || '').trim();
  if (!cleanQuery || !text) return text;
  const escaped = cleanQuery.replace(/[.*+?^${}()|[\]\\]/g, '\\$&');
  const regex = new RegExp(`(${escaped})`, 'gi');
  const parts = String(text).split(regex);
  if (parts.length <= 1) return text;
  return parts.map((part, idx) =>
    idx % 2 === 1 ? (
      <mark
        key={idx}
        className="bg-amber-300/90 text-gray-900 rounded-xs px-0.5 font-semibold"
      >
        {part}
      </mark>
    ) : (
      <React.Fragment key={idx}>{part}</React.Fragment>
    )
  );
};

const splitMsgReactions = (rawReactions: any): { realReactions: any[]; quotedFromReactions: ChatQuotedInfo | null } => {
  let list = rawReactions;
  if (typeof list === 'string') {
    try {
      list = JSON.parse(list);
    } catch {
      list = [];
    }
  }
  if (!Array.isArray(list)) {
    return { realReactions: [], quotedFromReactions: null };
  }
  const realReactions: any[] = [];
  let quotedFromReactions: ChatQuotedInfo | null = null;
  for (const item of list) {
    if (item && typeof item === 'object' && item._kind === '__quoted__' && item.quoted) {
      quotedFromReactions = item.quoted;
    } else if (item && typeof item === 'object' && item.emoji) {
      realReactions.push(item);
    }
  }
  return { realReactions, quotedFromReactions };
};

const extractQuotedFromMsg = (msg: any): ChatQuotedInfo | null => {
  if (!msg || typeof msg !== 'object') return null;
  if (msg.quoted && typeof msg.quoted === 'object') return msg.quoted;
  let meta = msg.metadata;
  if (typeof meta === 'string') {
    try {
      meta = JSON.parse(meta);
    } catch {
      meta = null;
    }
  }
  if (meta && typeof meta === 'object') {
    const q = meta.quoted || meta.quotedMessage;
    if (q && typeof q === 'object') return q;
  }
  const { quotedFromReactions } = splitMsgReactions(msg.reactions);
  return quotedFromReactions;
};

const deduplicateChatMessages = (list: any[]): any[] => {
  if (!Array.isArray(list) || list.length === 0) return [];

  const result: any[] = [];
  const idxById = new Map<string, number>();
  const idxByRemoteId = new Map<string, number>();

  for (const item of list) {
    if (!item) continue;
    const idKey = item.id ? String(item.id).trim() : '';
    const extId = getExternalMsgId(item);

    let matchIdx = -1;
    if (idKey && idxById.has(idKey)) {
      matchIdx = idxById.get(idKey)!;
    } else if (extId !== null && idxByRemoteId.has(extId)) {
      matchIdx = idxByRemoteId.get(extId)!;
    }

    if (matchIdx >= 0) {
      const existing = result[matchIdx];
      const mergedDeleted = Boolean(
        item.is_deleted ||
        existing.is_deleted ||
        isMsgDeleted(item) ||
        isMsgDeleted(existing)
      );
      const mergedQuoted = mergedDeleted
        ? null
        : (extractQuotedFromMsg(item) || extractQuotedFromMsg(existing) || undefined);
      const rawMergedReactions =
        item.reactions !== undefined ? item.reactions : existing.reactions;
      const cleanMergedReactions = mergedDeleted
        ? []
        : splitMsgReactions(rawMergedReactions).realReactions;
      const merged = {
        ...existing,
        ...item,
        id: existing.id && !String(existing.id).startsWith('temp_') ? existing.id : item.id,
        remote_id: getExternalMsgId(item) || getExternalMsgId(existing) || undefined,
        is_deleted: mergedDeleted,
        content: mergedDeleted
          ? (item.is_private || existing.is_private ? '🚫 Nota interna apagada' : '🚫 Mensagem apagada')
          : item.content,
        mediaUrl: mergedDeleted ? undefined : (existing.mediaUrl || existing.media_url || item.mediaUrl || item.media_url),
        media_url: mergedDeleted ? undefined : (existing.media_url || existing.mediaUrl || item.media_url || item.mediaUrl),
        url: mergedDeleted ? undefined : (existing.url || item.url),
        file_url: mergedDeleted ? undefined : (existing.file_url || item.file_url),
        media_type: mergedDeleted ? 'text' : (item.media_type || item.mediaType || existing.media_type || existing.mediaType),
        mediaType: mergedDeleted ? 'text' : (item.mediaType || item.media_type || existing.mediaType || existing.media_type),
        reaction: mergedDeleted ? null : (item.reaction !== undefined ? item.reaction : existing.reaction),
        reactions: cleanMergedReactions,
        ...(mergedQuoted
          ? {
              quoted: mergedQuoted,
              metadata: {
                ...(existing.metadata && typeof existing.metadata === 'object' ? existing.metadata : {}),
                ...(item.metadata && typeof item.metadata === 'object' ? item.metadata : {}),
                quoted: mergedQuoted,
              },
            }
          : {}),
        localStatus: mergedDeleted ? undefined : (item.localStatus || existing.localStatus),
      };
      result[matchIdx] = merged;
      if (merged.id) idxById.set(String(merged.id), matchIdx);
      const mergedExt = getExternalMsgId(merged);
      if (mergedExt !== null) idxByRemoteId.set(mergedExt, matchIdx);
    } else {
      const nextIdx = result.length;
      result.push(item);
      if (idKey) idxById.set(idKey, nextIdx);
      if (extId !== null) idxByRemoteId.set(extId, nextIdx);
    }
  }

  return result
    .map((m, idx) => ({ m, idx, ts: m?.created_at ? new Date(m.created_at).getTime() : 0 }))
    .sort((a, b) => {
      const tsA = Number.isFinite(a.ts) ? a.ts : 0;
      const tsB = Number.isFinite(b.ts) ? b.ts : 0;
      if (tsA !== tsB) return tsA - tsB;
      return a.idx - b.idx;
    })
    .map((entry) => entry.m);
};

export const ChatCentral = ({
  currentUser,
  userRole,
  tenantId = DEMO_TENANT_ID,
  tenant = null,
  initialConversationRequest = null,
  onInitialConversationHandled,
  onOrderCreatedLocally,
}: any) => {
  const [conversations, setConversations] = useState<any[]>([]);
  const conversationsRef = useRef<any[]>([]);
  const [selectedConversation, setSelectedConversation] = useState<any>(null);
  const [messages, setMessages] = useState<any[]>([]);
  const [messageInput, setMessageInput] = useState('');
  const [isPrivateNote, setIsPrivateNote] = useState(false);
  const [selectedImagePreview, setSelectedImagePreview] = useState<ChatImageLightboxData | null>(null);
  const [pdfPreviewModal, setPdfPreviewModal] = useState<ChatPdfPreviewData | null>(null);
  const [downloadingMediaIds, setDownloadingMediaIds] = useState<Record<string, boolean>>({});
  const [pendingAttachment, setPendingAttachment] = useState<{
    fileName: string;
    fileSize: number;
    originalFileSize?: number;
    mimeType: string;
    mediaType: 'image' | 'video' | 'audio' | 'document';
    dataUrl: string;
    caption: string;
    fromCamera?: boolean;
  } | null>(null);
  const [isProcessingPhoto, setIsProcessingPhoto] = useState(false);
  const [isAttachMenuOpen, setIsAttachMenuOpen] = useState(false);
  const [isDragOverChat, setIsDragOverChat] = useState(false);
  const autoRetriedMediaIdsRef = useRef<Set<string>>(new Set());
  // Estados da Fase 2 (Áudio PTT, Responder/Citar, Nova Conversa, Encaminhar, Editar, Busca Interna, Emojis)
  const [isRecordingAudio, setIsRecordingAudio] = useState(false);
  const [replyingToMessage, setReplyingToMessage] = useState<any | null>(null);
  const [isNewConversationModalOpen, setIsNewConversationModalOpen] = useState(false);
  const [isStartingConversation, setIsStartingConversation] = useState(false);
  const [forwardModalMessage, setForwardModalMessage] = useState<any | null>(null);
  const [isForwardingMessage, setIsForwardingMessage] = useState(false);
  const [editingMessage, setEditingMessage] = useState<any | null>(null);
  const [isSavingEditedMessage, setIsSavingEditedMessage] = useState(false);
  const [isChatSearchOpen, setIsChatSearchOpen] = useState(false);
  const [chatSearchQuery, setChatSearchQuery] = useState('');
  const [chatSearchMatchIndex, setChatSearchMatchIndex] = useState(0);
  const [expandedEmojiPickerMsgId, setExpandedEmojiPickerMsgId] = useState<string | null>(null);
  const messageBubbleRefs = useRef<Record<string, HTMLDivElement | null>>({});
  // Seleção estilo WhatsApp (Long-press mobile + Barra contextual + Menu ⌄ / botão direito desktop)
  const [selectedMessageId, setSelectedMessageId] = useState<string | null>(null);
  const [desktopContextMenu, setDesktopContextMenu] = useState<{
    msgId: string;
    x: number;
    y: number;
  } | null>(null);
  const longPressTimerRef = useRef<number | null>(null);
  const longPressTouchOriginRef = useRef<{ x: number; y: number } | null>(null);
  const suppressNextClickUntilRef = useRef<number>(0);
  const [filter, setFilter] = useState('todos'); // aguardando, meus, equipe, todos, finalizadas
  const [urgencyFilter, setUrgencyFilter] = useState<'none' | 'sla_breached' | 'abandoned'>('none');
  const [slaSettings, setSlaSettings] = useState<ChatSlaSettings>(DEFAULT_CHAT_SLA_SETTINGS);
  const [nowTs, setNowTs] = useState<number>(() => Date.now());
  const [pendingReengageConvId, setPendingReengageConvId] = useState<string | null>(null);
  const pendingReengageAfterTakeoverRef = useRef<string | null>(null);
  const [searchQuery, setSearchQuery] = useState('');
  const [selectedInboxId, setSelectedInboxId] = useState('all');
  const [inboxes, setInboxes] = useState<any[]>([]);
  const [allowedInboxIds, setAllowedInboxIds] = useState<string[]>([]);
  const messagesContainerRef = useRef<HTMLDivElement>(null);
  const messageTextareaRef = useRef<HTMLTextAreaElement>(null);
  const fileInputRef = useRef<HTMLInputElement>(null);
  const cameraInputRef = useRef<HTMLInputElement>(null);
  const galleryInputRef = useRef<HTMLInputElement>(null);
  const attachMenuContainerRef = useRef<HTMLDivElement>(null);
  const scrolledInitialConvIdRef = useRef<string | null>(null);
  const prevMessagesCountRef = useRef<number>(0);

  const [isConnectModalOpen, setIsConnectModalOpen] = useState(false);
  const [isTransferModalOpen, setIsTransferModalOpen] = useState(false);
  const [isAssignmentActionLoading, setIsAssignmentActionLoading] = useState(false);
  const [takeoverConfirmTarget, setTakeoverConfirmTarget] = useState<{
    conversationId: string;
    assignedUserName: string;
  } | null>(null);
  const [isMenuOpen, setIsMenuOpen] = useState(false);
  const [activeView, setActiveView] = useState<'LIST' | 'CHAT' | 'SIDEBAR'>('LIST');
  const [sidebarTab, setSidebarTab] = useState<'cliente' | 'catalogo' | 'pedido'>('cliente');
  const [isRightPanelOpen, setIsRightPanelOpen] = useState<boolean>(false);
  const [isFiltersOpen, setIsFiltersOpen] = useState<boolean>(false);
  const [chatTheme, setChatTheme] = useState<'light' | 'dark'>(() => {
    if (typeof window !== 'undefined') {
      try {
        return localStorage.getItem('ff_chat_theme') === 'dark' ? 'dark' : 'light';
      } catch (_) {}
    }
    return 'light';
  });
  const isDarkTheme = chatTheme === 'dark';
  const toggleChatTheme = () => {
    setChatTheme((prev) => {
      const next = prev === 'dark' ? 'light' : 'dark';
      try {
        localStorage.setItem('ff_chat_theme', next);
      } catch (_) {}
      return next;
    });
  };
  const [orderDraftsByConv, setOrderDraftsByConv] = useState<Record<string, ChatOrderDraft>>({});
  const [chatDisplayMode, setChatDisplayMode] = useState<'SPLIT' | 'KANBAN'>(() =>
    initialConversationRequest?.conversationId ? 'SPLIT' : 'KANBAN'
  );
  const lastHandledDeepLinkKeyRef = useRef<string | null>(null);
  useEffect(() => {
    conversationsRef.current = conversations;
  }, [conversations]);
  const [isLoadingMessages, setIsLoadingMessages] = useState(false);
  const [isPushInviteOpen, setIsPushInviteOpen] = useState(false);
  const [isSendingPushInvite, setIsSendingPushInvite] = useState(false);
  const [pushInviteStatus, setPushInviteStatus] = useState<{
    checking: boolean;
    subscribed: boolean;
    deviceCount: number;
  }>({ checking: false, subscribed: false, deviceCount: 0 });

  // Refs to prevent stale closures in setInterval / Realtime callbacks and stop auto-reopening closed chats
  const selectedChatIdRef = useRef<string | null>(null);
  const activeViewRef = useRef<'LIST' | 'CHAT' | 'SIDEBAR'>('LIST');
  const userClosedChatRef = useRef<boolean>(false);
  const optimisticLockRef = useRef<Record<string, { until: number; patch: any }>>({});
  // Preserva mensagens locais com falha ou em envio entre atualizações de polling
  const pendingLocalMessagesRef = useRef<Record<string, any[]>>({});

  // Cache em memória por conversa/contato + controle anti-race-condition
  const messagesCacheRef = useRef<Map<string, any[]>>(new Map());
  const customerContextCacheRef = useRef<Map<string, { orders: any[]; continuousUse: any; expandedOrderIds: string[] }>>(new Map());
  const latestRequestIdRef = useRef<number>(0);
  const messagesReqIdRef = latestRequestIdRef;
  const contextReqIdRef = useRef<number>(0);
  const conversationsAbortRef = useRef<AbortController | null>(null);
  const messagesAbortRef = useRef<AbortController | null>(null);
  const contextAbortRef = useRef<AbortController | null>(null);
  const isFetchingConversationsRef = useRef<boolean>(false);
  const isFetchingMessagesRef = useRef<boolean>(false);
  const isRealtimeSubscribedRef = useRef<boolean>(false);
  const realtimeConvRefreshTimerRef = useRef<ReturnType<typeof setTimeout> | null>(null);
  const lastTransitionedConvIdRef = useRef<string | null>(null);
  const selectedConversationId = selectedConversation?.id ? String(selectedConversation.id) : null;
  const [messagesFetchError, setMessagesFetchError] = useState<string | null>(null);
  const lastLoadedMessageAtRef = useRef<string | null>(null);
  const lastLoadedMessageContentRef = useRef<string>('');
  const pendingMessageSyncRef = useRef<boolean>(false);
  const lastReadAckRef = useRef<Map<string, { readAtMs: number; lastMessageAt: string | null }>>(new Map());
  const lastReadSentKeyRef = useRef<Map<string, string>>(new Map());
  const readRequestInFlightRef = useRef<Set<string>>(new Set());
  const isNearBottomRef = useRef<boolean>(true);
  const [showNewMessageJumpBtn, setShowNewMessageJumpBtn] = useState(false);

  // Carregamento sob demanda de mídias do histórico sem media_url (via GET /api/v1/chat/messages/:messageId/media)
  const [onDemandMediaUrls, setOnDemandMediaUrls] = useState<Record<string, string>>({});
  const [loadingMediaIds, setLoadingMediaIds] = useState<Record<string, boolean>>({});
  const [mediaLoadErrors, setMediaLoadErrors] = useState<Record<string, string>>({});
  const [failedMediaIds, setFailedMediaIds] = useState<Record<string, boolean>>({});
  const onDemandBlobUrlsRef = useRef<string[]>([]);

  useEffect(() => {
    return () => {
      onDemandBlobUrlsRef.current.forEach((blobUrl) => {
        try {
          URL.revokeObjectURL(blobUrl);
        } catch (_) {}
      });
      onDemandBlobUrlsRef.current = [];
    };
  }, []);

  useEffect(() => {
    setPendingAttachment(null);
    setIsProcessingPhoto(false);
    setIsAttachMenuOpen(false);
    setIsDragOverChat(false);
    setIsRecordingAudio(false);
    setReplyingToMessage(null);
    setIsChatSearchOpen(false);
    setChatSearchQuery('');
    setChatSearchMatchIndex(0);
    setExpandedEmojiPickerMsgId(null);
    setSelectedMessageId(null);
    setDesktopContextMenu(null);
    setIsDesktopHeaderMoreOpen(false);
    setConversationContextMenu(null);
    if (longPressTimerRef.current !== null) {
      window.clearTimeout(longPressTimerRef.current);
      longPressTimerRef.current = null;
    }
    longPressTouchOriginRef.current = null;
    messageBubbleRefs.current = {};
  }, [selectedConversationId]);

  useEffect(() => {
    if (!isAttachMenuOpen) return;
    const handleOutside = (event: MouseEvent | TouchEvent) => {
      const target = event.target as Node | null;
      if (attachMenuContainerRef.current && target && !attachMenuContainerRef.current.contains(target)) {
        setIsAttachMenuOpen(false);
      }
    };
    const handleEsc = (event: KeyboardEvent) => {
      if (event.key === 'Escape') {
        setIsAttachMenuOpen(false);
      }
    };
    document.addEventListener('mousedown', handleOutside);
    document.addEventListener('touchstart', handleOutside);
    document.addEventListener('keydown', handleEsc);
    return () => {
      document.removeEventListener('mousedown', handleOutside);
      document.removeEventListener('touchstart', handleOutside);
      document.removeEventListener('keydown', handleEsc);
    };
  }, [isAttachMenuOpen]);

  useEffect(() => {
    return () => {
      if (longPressTimerRef.current !== null) {
        window.clearTimeout(longPressTimerRef.current);
        longPressTimerRef.current = null;
      }
      if (convLongPressTimerRef.current !== null) {
        window.clearTimeout(convLongPressTimerRef.current);
        convLongPressTimerRef.current = null;
      }
      if (convLongPressResetTimerRef.current !== null) {
        window.clearTimeout(convLongPressResetTimerRef.current);
        convLongPressResetTimerRef.current = null;
      }
    };
  }, []);

  useEffect(() => {
    if (!selectedMessageId && !desktopContextMenu) return;
    const handleKeyDown = (e: KeyboardEvent) => {
      if (e.key === 'Escape') {
        setSelectedMessageId(null);
        setDesktopContextMenu(null);
        setActiveReactionPickerMsgId(null);
        setExpandedEmojiPickerMsgId(null);
      }
    };
    const handleOutsidePointer = (e: MouseEvent) => {
      const target = e.target as HTMLElement | null;
      if (!target) return;
      if (
        target.closest('[data-chat-selection-ui="true"]') ||
        target.closest('[data-chat-selected-bubble="true"]')
      ) {
        return;
      }
      setSelectedMessageId(null);
      setDesktopContextMenu(null);
    };
    window.addEventListener('keydown', handleKeyDown);
    document.addEventListener('mousedown', handleOutsidePointer);
    return () => {
      window.removeEventListener('keydown', handleKeyDown);
      document.removeEventListener('mousedown', handleOutsidePointer);
    };
  }, [selectedMessageId, desktopContextMenu]);

  const chatSearchMatches = useMemo<string[]>(() => {
    const q = chatSearchQuery.trim().toLowerCase();
    if (!isChatSearchOpen || !q) return [];
    const matchedIds: string[] = [];
    for (const m of messages) {
      if (!m || isMsgDeleted(m)) continue;
      const mid = String(m.id || '').trim();
      if (!mid) continue;
      const bodyText = parseEditedMessageContent(m.content).text.toLowerCase();
      const fileLabel = String(m.fileName || m.file_name || '').toLowerCase();
      if (bodyText.includes(q) || (fileLabel && fileLabel.includes(q))) {
        matchedIds.push(mid);
      }
    }
    return matchedIds;
  }, [messages, isChatSearchOpen, chatSearchQuery]);

  const activeChatSearchMatchId =
    chatSearchMatches.length > 0
      ? chatSearchMatches[Math.min(chatSearchMatchIndex, chatSearchMatches.length - 1)]
      : null;

  useEffect(() => {
    if (chatSearchMatches.length === 0) {
      if (chatSearchMatchIndex !== 0) setChatSearchMatchIndex(0);
      return;
    }
    if (chatSearchMatchIndex >= chatSearchMatches.length) {
      setChatSearchMatchIndex(chatSearchMatches.length - 1);
    }
  }, [chatSearchMatches.length, chatSearchMatchIndex]);

  useEffect(() => {
    if (!isChatSearchOpen || !activeChatSearchMatchId) return;
    const node = messageBubbleRefs.current[activeChatSearchMatchId];
    if (node && typeof node.scrollIntoView === 'function') {
      node.scrollIntoView({ behavior: 'smooth', block: 'center' });
    }
  }, [isChatSearchOpen, activeChatSearchMatchId]);

  const handleLoadOnDemandMedia = async (msg: any) => {
    const msgId = String(msg?.id || '').trim();
    if (!msgId || loadingMediaIds[msgId]) return;

    setLoadingMediaIds((prev) => ({ ...prev, [msgId]: true }));
    setMediaLoadErrors((prev) => {
      const next = { ...prev };
      delete next[msgId];
      return next;
    });

    try {
      const currentTenantId =
        tenantId ||
        localUser?.tenant_id ||
        currentUser?.tenant_id ||
        localStorage.getItem('ff_tenant_id') ||
        localStorage.getItem('farmaflow_current_tenant_id') ||
        'default';
      const headers = await getAssignmentAuthHeaders(currentTenantId);
      const query = new URLSearchParams();
      if (currentTenantId) query.set('tenantId', currentTenantId);
      if (userId) query.set('userId', userId);
      if (cleanRole) query.set('role', cleanRole);

      const res = await fetch(
        `/api/v1/chat/messages/${encodeURIComponent(msgId)}/media?${query.toString()}`,
        { headers }
      );

      if (!res.ok) {
        const errJson = await res.json().catch(() => null);
        throw new Error(
          errJson?.error || 'Mídia indisponível ou expirada no WhatsApp.'
        );
      }

      const contentType = String(res.headers.get('content-type') || '').toLowerCase();
      if (contentType.includes('application/json') || contentType.includes('text/html')) {
        const errPayload = await res.json().catch(() => null);
        throw new Error(
          errPayload?.error || 'O servidor retornou uma resposta inválida em vez da mídia.'
        );
      }

      const blob = await res.blob();
      if (!blob || blob.size === 0) {
        throw new Error('Arquivo de mídia vazio ou indisponível.');
      }

      const objectUrl = URL.createObjectURL(blob);
      onDemandBlobUrlsRef.current.push(objectUrl);

      setFailedMediaIds((prev) => {
        const next = { ...prev };
        delete next[msgId];
        return next;
      });
      setOnDemandMediaUrls((prev) => ({ ...prev, [msgId]: objectUrl }));
    } catch (err: any) {
      setMediaLoadErrors((prev) => ({
        ...prev,
        [msgId]: err?.message || 'Não foi possível carregar a mídia.',
      }));
    } finally {
      setLoadingMediaIds((prev) => {
        const next = { ...prev };
        delete next[msgId];
        return next;
      });
    }
  };

  const extractFilenameFromDisposition = (headerValue: string | null): string | null => {
    if (!headerValue) return null;
    const utf8Match = headerValue.match(/filename\*\s*=\s*UTF-8''([^;]+)/i);
    if (utf8Match?.[1]) {
      try {
        return decodeURIComponent(utf8Match[1].trim().replace(/^["']|["']$/g, ''));
      } catch (_) {}
    }
    const asciiMatch = headerValue.match(/filename\s*=\s*"([^"]+)"|filename\s*=\s*([^;]+)/i);
    const raw = asciiMatch?.[1] || asciiMatch?.[2];
    return raw ? raw.trim().replace(/^["']|["']$/g, '') : null;
  };

  const fetchChatMediaBlobAuthenticated = async (
    msg: any,
    opts?: { download?: boolean; inline?: boolean; directUrl?: string; fallbackName?: string }
  ): Promise<{ blob: Blob; fileName: string; contentType: string }> => {
    const msgId = String(msg?.id || '').trim();
    const rawDirect = String(opts?.directUrl || '').trim();
    const fallbackName = sanitizeChatDownloadFilename(
      opts?.fallbackName || msg?.fileName || msg?.file_name || msg?.content,
      'arquivo'
    );

    // Mídia já disponível localmente em data: ou blob:
    if (rawDirect.startsWith('data:') || rawDirect.startsWith('blob:')) {
      const localRes = await fetch(rawDirect);
      const blob = await localRes.blob();
      if (!blob || blob.size === 0) {
        throw new Error('Arquivo de mídia vazio.');
      }
      return {
        blob,
        fileName: fallbackName,
        contentType: blob.type || 'application/octet-stream',
      };
    }

    const currentTenantId =
      tenantId ||
      localUser?.tenant_id ||
      currentUser?.tenant_id ||
      localStorage.getItem('ff_tenant_id') ||
      localStorage.getItem('farmaflow_current_tenant_id') ||
      'default';
    const headers = await getAssignmentAuthHeaders(currentTenantId);

    // Sempre prioriza o endpoint autenticado /api/v1/chat/messages/:id/media quando há msgId real
    let targetUrl = rawDirect;
    if (msgId && !msgId.startsWith('temp_')) {
      const query = new URLSearchParams();
      if (currentTenantId) query.set('tenantId', currentTenantId);
      if (effectiveUserId || userId) query.set('userId', effectiveUserId || userId);
      if (cleanRole) query.set('role', cleanRole);
      if (opts?.download) query.set('download', '1');
      if (opts?.inline) query.set('inline', '1');
      targetUrl = `/api/v1/chat/messages/${encodeURIComponent(msgId)}/media?${query.toString()}`;
    }

    if (!targetUrl) {
      throw new Error('Endereço da mídia indisponível.');
    }

    const res = await fetch(targetUrl, {
      headers: targetUrl.startsWith('/api/') ? headers : undefined,
    });

    if (!res.ok) {
      let errMsg = `Não foi possível baixar o arquivo (HTTP ${res.status}).`;
      try {
        const errJson = await res.json();
        if (errJson?.error) errMsg = String(errJson.error);
      } catch (_) {}
      throw new Error(errMsg);
    }

    const contentType = String(res.headers.get('content-type') || '').toLowerCase();
    if (contentType.includes('application/json') || contentType.includes('text/html')) {
      let errMsg = 'O servidor retornou uma resposta inválida em vez do arquivo solicitado.';
      try {
        const errJson = await res.json();
        if (errJson?.error) errMsg = String(errJson.error);
      } catch (_) {}
      throw new Error(errMsg);
    }

    const blob = await res.blob();
    if (!blob || blob.size === 0) {
      throw new Error('O arquivo retornado está vazio ou indisponível.');
    }

    const headerFileName = extractFilenameFromDisposition(res.headers.get('content-disposition'));
    const resolvedFileName = sanitizeChatDownloadFilename(
      headerFileName || fallbackName,
      fallbackName
    );

    return {
      blob,
      fileName: resolvedFileName,
      contentType: contentType || blob.type || 'application/octet-stream',
    };
  };

  const handleDownloadChatMedia = async (
    msg: any,
    directUrl?: string,
    fallbackName?: string
  ) => {
    const key = String(msg?.id || directUrl || 'media');
    if (downloadingMediaIds[key]) return;
    setDownloadingMediaIds((prev) => ({ ...prev, [key]: true }));
    try {
      const { blob, fileName } = await fetchChatMediaBlobAuthenticated(msg, {
        download: true,
        directUrl,
        fallbackName,
      });
      const objectUrl = URL.createObjectURL(blob);
      try {
        const link = document.createElement('a');
        link.href = objectUrl;
        link.download = fileName;
        link.rel = 'noopener noreferrer';
        document.body.appendChild(link);
        link.click();
        document.body.removeChild(link);
      } finally {
        window.setTimeout(() => {
          try {
            URL.revokeObjectURL(objectUrl);
          } catch (_) {}
        }, 1500);
      }
    } catch (err: any) {
      toast.error(err?.message || 'Não foi possível baixar o arquivo.');
    } finally {
      setDownloadingMediaIds((prev) => {
        const next = { ...prev };
        delete next[key];
        return next;
      });
    }
  };

  const handlePreviewChatPdf = async (
    msg: any,
    directUrl?: string,
    fallbackName?: string
  ) => {
    const key = `preview_${String(msg?.id || directUrl || 'pdf')}`;
    if (downloadingMediaIds[key]) return;
    setDownloadingMediaIds((prev) => ({ ...prev, [key]: true }));
    try {
      const { blob, fileName, contentType } = await fetchChatMediaBlobAuthenticated(msg, {
        inline: true,
        directUrl,
        fallbackName,
      });
      const pdfBlob =
        contentType.includes('application/pdf') || blob.type === 'application/pdf'
          ? blob
          : new Blob([blob], { type: 'application/pdf' });
      const blobUrl = URL.createObjectURL(pdfBlob);
      setPdfPreviewModal((prev) => {
        if (prev?.blobUrl) {
          try {
            URL.revokeObjectURL(prev.blobUrl);
          } catch (_) {}
        }
        return { blobUrl, fileName, msg };
      });
    } catch (err: any) {
      toast.error(err?.message || 'Não foi possível visualizar o PDF.');
    } finally {
      setDownloadingMediaIds((prev) => {
        const next = { ...prev };
        delete next[key];
        return next;
      });
    }
  };

  const closePdfPreviewModal = () => {
    setPdfPreviewModal((prev) => {
      if (prev?.blobUrl) {
        try {
          URL.revokeObjectURL(prev.blobUrl);
        } catch (_) {}
      }
      return null;
    });
  };

  const parseTimestampMs = (ts: any): number => {
    if (!ts) return 0;
    const ms = new Date(ts).getTime();
    return Number.isFinite(ms) ? ms : 0;
  };

  const extractLatestMessageMeta = (list: any[]): { latestAt: string | null; latestContent: string } => {
    if (!Array.isArray(list) || list.length === 0) {
      return { latestAt: null, latestContent: '' };
    }
    let bestAt: string | null = null;
    let bestMs = 0;
    let bestContent = '';
    for (const m of list) {
      if (!m || isTempClientMessage(m)) continue;
      const ms = parseTimestampMs(m.created_at);
      if (ms >= bestMs && m.created_at) {
        bestMs = ms;
        bestAt = String(m.created_at);
        bestContent = String(m.content || '').trim();
      }
    }
    return { latestAt: bestAt, latestContent: bestContent };
  };

  const shouldSuppressUnreadFromPolling = (convId: string, incomingLastMessageAt?: string | null): boolean => {
    const cleanId = String(convId || '').trim();
    if (!cleanId) return false;
    const isTabVisible = typeof document === 'undefined' || document.visibilityState === 'visible';
    const isCurrentlyOpen = !userClosedChatRef.current && selectedChatIdRef.current === cleanId;
    const ack = lastReadAckRef.current.get(cleanId);
    const incomingMs = parseTimestampMs(incomingLastMessageAt);

    if (ack) {
      const ackMsgMs = parseTimestampMs(ack.lastMessageAt);
      const isNotNewerThanAck =
        incomingMs === 0 ||
        ackMsgMs === 0 ||
        incomingMs <= ackMsgMs + 500;
      const withinGraceWindow = Date.now() - ack.readAtMs < 20000;
      if (isNotNewerThanAck && ((isCurrentlyOpen && isTabVisible) || withinGraceWindow)) {
        return true;
      }
    }

    if (isCurrentlyOpen && isTabVisible) {
      const loadedMs = parseTimestampMs(lastLoadedMessageAtRef.current);
      if (loadedMs > 0 && (incomingMs === 0 || incomingMs <= loadedMs + 500)) {
        return true;
      }
    }

    return false;
  };

  const getContactCacheKey = (conv: any): string => {
    if (!conv) return '';
    const rawContactPhone = String(conv.contact?.phone_number || '').trim();
    if (rawContactPhone.endsWith('@g.us')) return `group_${rawContactPhone}`;
    const rawPhone = rawContactPhone.replace(/\D/g, '');
    if (rawPhone) return `phone_${rawPhone}`;
    if (conv.contact?.id) return `contact_${conv.contact.id}`;
    return `conv_${conv.id}`;
  };

  useEffect(() => {
    messagesCacheRef.current.clear();
    customerContextCacheRef.current.clear();
    lastReadAckRef.current.clear();
    lastReadSentKeyRef.current.clear();
    readRequestInFlightRef.current.clear();
    lastTransitionedConvIdRef.current = null;
    lastLoadedMessageAtRef.current = null;
    lastLoadedMessageContentRef.current = '';
    pendingMessageSyncRef.current = false;
    setSelectedInboxId('all');
    setSelectedTeamId('all');
    setSelectedTagId('all');
    setUrgencyFilter('none');
    setSearchQuery('');
  }, [tenantId]);

  useEffect(() => {
    selectedChatIdRef.current = selectedConversationId;
  }, [selectedConversationId]);

  useEffect(() => {
    activeViewRef.current = activeView;
  }, [activeView]);

  // Customer Context Data
  const [customerOrders, setCustomerOrders] = useState<any[]>([]);
  const [continuousUseData, setContinuousUseData] = useState<any>(null);
  const [isFetchingContext, setIsFetchingContext] = useState(false);
  const [expandedOrderIds, setExpandedOrderIds] = useState<string[]>([]);

  const prepareConversationTransition = (conv: any) => {
    if (!conv?.id) return;
    lastTransitionedConvIdRef.current = conv.id;
    scrolledInitialConvIdRef.current = null;
    prevMessagesCountRef.current = 0;
    pendingMessageSyncRef.current = false;
    isNearBottomRef.current = true;
    setShowNewMessageJumpBtn(false);

    setOtherUserViewing(null);
    setActiveReactionPickerMsgId(null);
    setDeleteTargetMsg(null);
    setDeleteLocalOnlyPrompt(null);
    setIsDeletingMsg(false);
    setIsLabelPopoverOpen(false);
    setIsMenuOpen(false);
    setIsCannedDropdownOpen(false);
    setIsPushInviteOpen(false);

    // Cancela requisições em andamento do contato anterior para evitar race condition
    if (messagesAbortRef.current) {
      try { messagesAbortRef.current.abort(); } catch (_) {}
      messagesAbortRef.current = null;
    }
    if (contextAbortRef.current) {
      try { contextAbortRef.current.abort(); } catch (_) {}
      contextAbortRef.current = null;
    }
    isFetchingMessagesRef.current = false;
    setMessagesFetchError(null);

    const cachedMsgs = messagesCacheRef.current.get(conv.id);
    if (cachedMsgs) {
      const mergedCached = mergeWithPendingLocalMessages(conv.id, cachedMsgs);
      const latestMeta = extractLatestMessageMeta(mergedCached);
      lastLoadedMessageAtRef.current = latestMeta.latestAt;
      lastLoadedMessageContentRef.current = latestMeta.latestContent;
      setMessages(mergedCached);
      setIsLoadingMessages(false);
    } else {
      lastLoadedMessageAtRef.current = null;
      lastLoadedMessageContentRef.current = '';
      setMessages([]);
      setIsLoadingMessages(true);
    }

    const ctxKey = getContactCacheKey(conv);
    const cachedCtx = ctxKey ? customerContextCacheRef.current.get(ctxKey) : undefined;
    if (cachedCtx) {
      setCustomerOrders(cachedCtx.orders);
      setContinuousUseData(cachedCtx.continuousUse);
      setExpandedOrderIds(cachedCtx.expandedOrderIds);
      setIsFetchingContext(false);
    } else {
      setCustomerOrders([]);
      setContinuousUseData(null);
      setExpandedOrderIds([]);
      setIsFetchingContext(Boolean(conv.contact?.phone_number));
    }
  };

  const handleBackToList = () => {
    userClosedChatRef.current = true;
    selectedChatIdRef.current = null;
    lastTransitionedConvIdRef.current = null;
    scrolledInitialConvIdRef.current = null;
    prevMessagesCountRef.current = 0;
    lastLoadedMessageAtRef.current = null;
    lastLoadedMessageContentRef.current = '';
    pendingMessageSyncRef.current = false;
    isNearBottomRef.current = true;
    setShowNewMessageJumpBtn(false);
    if (messagesAbortRef.current) {
      try { messagesAbortRef.current.abort(); } catch (_) {}
      messagesAbortRef.current = null;
    }
    if (contextAbortRef.current) {
      try { contextAbortRef.current.abort(); } catch (_) {}
      contextAbortRef.current = null;
    }
    isFetchingMessagesRef.current = false;
    setMessagesFetchError(null);
    setSelectedConversation(null);
    setMessages([]);
    setIsLoadingMessages(false);
    setCustomerOrders([]);
    setContinuousUseData(null);
    setExpandedOrderIds([]);
    setIsFetchingContext(false);
    setActiveView('LIST');
    setIsMenuOpen(false);
    setIsLabelPopoverOpen(false);
    setDeleteTargetMsg(null);
    setDeleteLocalOnlyPrompt(null);
    setIsDeletingMsg(false);
  };

  const handleOpenFromKanban = (conv: any) => {
    const cleanConv = conv
      ? {
          ...conv,
          labels: Array.isArray(conv.labels)
            ? conv.labels.filter((l: any) => !l?.isVirtualSla)
            : [],
        }
      : conv;
    userClosedChatRef.current = false;
    selectedChatIdRef.current = cleanConv?.id || null;
    prepareConversationTransition(cleanConv);
    setSelectedConversation(cleanConv);
    setChatDisplayMode('SPLIT');
    setActiveView('CHAT');
  };

  const toggleOrderAccordion = (orderId: string) => {
    setExpandedOrderIds(prev => 
      prev.includes(orderId) ? prev.filter(id => id !== orderId) : [...prev, orderId]
    );
  };


  // --- STATES & HANDLERS FOR LABELS & CANNED RESPONSES ---
  const [availableLabels, setAvailableLabels] = useState<any[]>([]);
  const [cannedResponses, setCannedResponses] = useState<any[]>([]);
  const [teams, setTeams] = useState<any[]>([]);
  const [selectedTeamId, setSelectedTeamId] = useState('all');
  const [selectedTagId, setSelectedTagId] = useState('all');
  const [isLabelPopoverOpen, setIsLabelPopoverOpen] = useState(false);
  const [isCannedDropdownOpen, setIsCannedDropdownOpen] = useState(false);
  const [filteredCanned, setFilteredCanned] = useState<any[]>([]);
  const [cannedSearch, setCannedSearch] = useState('');
  const [activeCannedIndex, setActiveCannedIndex] = useState(0);

  const fetchLabelsAndCanned = async () => {
    try {
      const resLabels = await fetch(`/api/v1/chat/labels?tenantId=${tenantId}`);
      if (resLabels.ok) {
        const jsonLabels = await resLabels.json();
        if (jsonLabels?.data) setAvailableLabels(jsonLabels.data);
      }
      const resCanned = await fetch(`/api/v1/chat/canned-responses?tenantId=${tenantId}`);
      if (resCanned.ok) {
        const jsonCanned = await resCanned.json();
        if (jsonCanned?.data) setCannedResponses(jsonCanned.data);
      }
      const resTeams = await fetch(`/api/v1/teams?storeId=${tenantId}`);
      if (resTeams.ok) {
        const jsonTeams = await resTeams.json();
        if (jsonTeams?.data) setTeams(jsonTeams.data);
      }
    } catch (e) {
      console.warn("Error loading labels, canned responses, or teams:", e);
    }
  };

  useEffect(() => {
    fetchLabelsAndCanned();
  }, [tenantId]);

  const toggleLabelOnConversation = async (labelId: string) => {
    if (!selectedConversation) return;
    const currentLabels = selectedConversation.labels || [];
    const hasLabel = currentLabels.some((l: any) => l.id === labelId);
    let newLabels;
    if (hasLabel) {
      newLabels = currentLabels.filter((l: any) => l.id !== labelId);
    } else {
      const labelToAdd = availableLabels.find((l: any) => l.id === labelId);
      newLabels = [...currentLabels, labelToAdd].filter(Boolean);
    }

    const updatedConv = { ...selectedConversation, labels: newLabels };
    setSelectedConversation(updatedConv);
    setConversations(prev => prev.map(c => c.id === selectedConversation.id ? updatedConv : c));

    try {
      await fetch(`/api/v1/chat/conversations/${selectedConversation.id}/labels`, {
        method: 'POST',
        headers: { 'Content-Type': 'application/json' },
        body: JSON.stringify({ labelIds: newLabels.map((l: any) => l.id) })
      });
    } catch (e) {
      console.error("Error setting labels:", e);
    }
  };

  const handleMessageInputChange = (e: React.ChangeEvent<HTMLTextAreaElement>) => {
    const val = e.target.value;
    setMessageInput(val);

    const lastSlashIdx = val.lastIndexOf('/');
    if (lastSlashIdx >= 0 && (lastSlashIdx === 0 || val[lastSlashIdx - 1] === ' ')) {
      const query = val.slice(lastSlashIdx + 1).toLowerCase();
      if (!query.includes(' ')) {
        const filtered = cannedResponses.filter(cr => 
          cr.shortcut.toLowerCase().includes(query) || 
          cr.text.toLowerCase().includes(query)
        );
        setFilteredCanned(filtered);
        setCannedSearch(query);
        setIsCannedDropdownOpen(filtered.length > 0);
        setActiveCannedIndex(0);
        return;
      }
    }
    setIsCannedDropdownOpen(false);
  };

  const handleCannedKeyDown = (e: React.KeyboardEvent<HTMLTextAreaElement>) => {
    if (isCannedDropdownOpen && filteredCanned.length > 0) {
      if (e.key === 'ArrowDown') {
        e.preventDefault();
        setActiveCannedIndex(prev => (prev + 1) % filteredCanned.length);
      } else if (e.key === 'ArrowUp') {
        e.preventDefault();
        setActiveCannedIndex(prev => (prev - 1 + filteredCanned.length) % filteredCanned.length);
      } else if (e.key === 'Enter') {
        e.preventDefault();
        selectCannedResponse(filteredCanned[activeCannedIndex]);
      } else if (e.key === 'Escape') {
        setIsCannedDropdownOpen(false);
      }
    } else if (e.key === 'Enter' && !e.shiftKey) {
      e.preventDefault();
      handleSendMessage();
    }
  };

  const selectCannedResponse = (cr: any) => {
    const lastSlashIdx = messageInput.lastIndexOf('/');
    const prefix = messageInput.slice(0, lastSlashIdx);
    setMessageInput(prefix + cr.text);
    setIsCannedDropdownOpen(false);
  };

  const [localUser, setLocalUser] = useState<any>(currentUser || null);
  const [localRole, setLocalRole] = useState<string>(userRole || '');

  const [storeAgentsList, setStoreAgentsList] = useState<any[]>([]);
  const agentNamesMapRef = useRef<Map<string, string>>(new Map());

  useEffect(() => {
    if (currentUser) {
      setLocalUser((prev: any) => ({
        ...(prev || {}),
        ...currentUser,
        tenant_user_id: currentUser.tenant_user_id || prev?.tenant_user_id,
        supabase_user_id: currentUser.supabase_user_id || prev?.supabase_user_id || currentUser.id,
        name:
          (!isGenericPlaceholderAgentName(currentUser.name) ? currentUser.name : null) ||
          (!isGenericPlaceholderAgentName(prev?.name) ? prev?.name : null) ||
          currentUser.name ||
          prev?.name,
      }));
    }
    if (userRole) {
      setLocalRole(userRole);
    }
  }, [currentUser, userRole]);

  useEffect(() => {
    let isMounted = true;
    const fetchUser = async () => {
      try {
        const { data: { user } } = await supabase.auth.getUser();
        if (!user || !isMounted) return;
        let extraData: any = {};
        try {
          const isUuid = /^[0-9a-f]{8}-[0-9a-f]{4}-[0-9a-f]{4}-[0-9a-f]{4}-[0-9a-f]{12}$/i.test(String(user.id || ''));
          const orConditions: string[] = [];
          if (isUuid) {
            orConditions.push(`supabase_user_id.eq.${user.id}`, `id.eq.${user.id}`);
          }
          if (user.email) {
            orConditions.push(`email.eq.${user.email}`);
          }
          if (orConditions.length > 0) {
            const { data: tu } = await supabase
              .from('tenant_users')
              .select('id, supabase_user_id, name, email, role, tenant_id')
              .or(orConditions.join(','))
              .limit(1)
              .maybeSingle();
            if (tu) {
              extraData = tu;
            }
          }
        } catch (_) {}

        if (!isMounted) return;
        const metaName =
          user.user_metadata?.full_name ||
          user.user_metadata?.name ||
          user.user_metadata?.display_name ||
          '';
        const resolvedRealName =
          (!isGenericPlaceholderAgentName(extraData.name) ? extraData.name : '') ||
          (!isGenericPlaceholderAgentName(metaName) ? metaName : '') ||
          formatReadableEmailPrefix(extraData.email || user.email) ||
          '';

        setLocalUser((prev: any) => ({
          ...(prev || {}),
          ...user,
          name:
            resolvedRealName ||
            (!isGenericPlaceholderAgentName(prev?.name) ? prev?.name : '') ||
            extraData.name ||
            prev?.name,
          supabase_user_id: extraData.supabase_user_id || user.id,
          tenant_user_id: extraData.id || prev?.tenant_user_id,
          tenant_id: extraData.tenant_id || prev?.tenant_id,
        }));
        if (!localRole && (extraData.role || user.user_metadata?.role)) {
          setLocalRole((extraData.role || user.user_metadata?.role || '').toLowerCase());
        }
      } catch (_) {}
    };
    fetchUser();
    return () => {
      isMounted = false;
    };
  }, [tenantId]);

  const cleanRole = (localRole || userRole || '').toLowerCase().trim();
  const isChatOnly = ['chat_agent', 'chat_only', 'atendente_chat', 'atendente de chat'].includes(cleanRole);
  const isOperador = isChatOnly || ['operador', 'operator', 'atendente', 'balconista'].includes(cleanRole);
  const rawUserId = localUser?.tenant_user_id || localUser?.id || currentUser?.tenant_user_id || currentUser?.id;
  const effectiveUserId = useMemo(() => {
    if (rawUserId) return String(rawUserId);
    if (localUser?.email) return String(localUser.email);
    if (currentUser?.email) return String(currentUser.email);
    try {
      const savedSession = JSON.parse(localStorage.getItem('ff_session') || '{}');
      if (savedSession?.user?.id) return String(savedSession.user.id);
      if (savedSession?.user?.email) return String(savedSession.user.email);
      if (savedSession?.tenantId) return `admin_${savedSession.tenantId}`;
    } catch (_) {}
    return `admin_${tenantId || 'default'}`;
  }, [rawUserId, localUser?.email, currentUser?.email, tenantId]);
  const userId = effectiveUserId;

  // Mapa em memória de todos os colaboradores/proprietário da loja (id, authUserId, tenantUserId, email -> Nome Real)
  const agentNamesByIdMap = useMemo(() => {
    const map = new Map<string, string>();
    for (const agent of storeAgentsList) {
      if (!agent?.name || isGenericPlaceholderAgentName(agent.name)) continue;
      const realName = String(agent.name).trim();
      const candidateKeys = [
        agent.id,
        agent.authUserId,
        agent.tenantUserId,
        agent.email,
        ...(Array.isArray(agent.identifiers) ? agent.identifiers : []),
      ];
      for (const k of candidateKeys) {
        if (k && typeof k === 'string' && k.trim()) {
          map.set(k.trim().toLowerCase(), realName);
        }
      }
    }
    const selfRealName = [
      localUser?.name,
      localUser?.full_name,
      localUser?.user_metadata?.full_name,
      localUser?.user_metadata?.name,
      currentUser?.name,
      currentUser?.full_name,
      formatReadableEmailPrefix(localUser?.email || currentUser?.email),
    ].find((n) => n && typeof n === 'string' && !isGenericPlaceholderAgentName(n));

    if (selfRealName) {
      [
        effectiveUserId,
        rawUserId,
        localUser?.id,
        localUser?.tenant_user_id,
        localUser?.supabase_user_id,
        localUser?.email,
        currentUser?.id,
        currentUser?.tenant_user_id,
        currentUser?.supabase_user_id,
        currentUser?.email,
      ].forEach((k) => {
        if (k && typeof k === 'string' && k.trim()) {
          const norm = k.trim().toLowerCase();
          if (!map.has(norm)) {
            map.set(norm, String(selfRealName).trim());
          }
        }
      });
    }

    agentNamesMapRef.current = map;
    return map;
  }, [storeAgentsList, effectiveUserId, rawUserId, localUser, currentUser]);

  const operatorIdentifiers = useMemo(() => {
    const ids = new Set<string>();
    const seedIds = [
      effectiveUserId,
      rawUserId,
      localUser?.id,
      localUser?.tenant_user_id,
      localUser?.supabase_user_id,
      localUser?.email,
      currentUser?.id,
      currentUser?.tenant_user_id,
      currentUser?.supabase_user_id,
      currentUser?.email,
    ];
    seedIds.forEach((val) => {
      if (val && typeof val === 'string' && val.trim()) {
        ids.add(val.trim());
      }
    });

    // Vincula todos os identificadores equivalentes (tenant_users.id <-> auth.users.id) do operador logado
    if (storeAgentsList.length > 0 && ids.size > 0) {
      const lowerSeeds = new Set(Array.from(ids).map((v) => v.toLowerCase()));
      for (const agent of storeAgentsList) {
        const agentKeys = [
          agent?.id,
          agent?.authUserId,
          agent?.tenantUserId,
          agent?.email,
          ...(Array.isArray(agent?.identifiers) ? agent.identifiers : []),
        ]
          .filter((x) => typeof x === 'string' && x.trim())
          .map((x) => x.trim());

        if (agentKeys.some((k) => lowerSeeds.has(k.toLowerCase()))) {
          agentKeys.forEach((k) => ids.add(k));
        }
      }
    }

    return Array.from(ids);
  }, [effectiveUserId, rawUserId, localUser, currentUser, storeAgentsList]);

  const resolveConversationAssigneeRealName = (conv: any): string | null => {
    if (!conv) return null;
    const assignedId = extractAssignedIdFromConv(conv);
    if (assignedId) {
      const mapped =
        agentNamesByIdMap.get(assignedId.toLowerCase()) ||
        agentNamesMapRef.current.get(assignedId.toLowerCase());
      if (mapped && !isGenericPlaceholderAgentName(mapped)) {
        return mapped;
      }
    }
    if (
      conv.assigned_user_name &&
      typeof conv.assigned_user_name === 'string' &&
      !isGenericPlaceholderAgentName(conv.assigned_user_name)
    ) {
      return conv.assigned_user_name.trim();
    }
    if (
      conv.last_assigned_user_name &&
      typeof conv.last_assigned_user_name === 'string' &&
      !isGenericPlaceholderAgentName(conv.last_assigned_user_name) &&
      (!conv.last_assigned_user_id ||
        !assignedId ||
        String(conv.last_assigned_user_id).trim().toLowerCase() === assignedId.toLowerCase())
    ) {
      return conv.last_assigned_user_name.trim();
    }
    if (assignedId && assignedId.includes('@')) {
      const fromEmail = formatReadableEmailPrefix(assignedId);
      if (fromEmail && !isGenericPlaceholderAgentName(fromEmail)) {
        return fromEmail;
      }
    }
    return null;
  };

  const fetchConversationsRef = useRef<(opts?: { background?: boolean }) => void>(() => {});
  const fetchMessagesRef = useRef<(convId: string, opts?: { background?: boolean; incremental?: boolean }) => void>(() => {});
  const markConversationAsReadRef = useRef<(convId: string, lastMessageAt?: string | null) => Promise<void>>(async () => {});

  // Anti-collision state
  const [otherUserViewing, setOtherUserViewing] = useState<string | null>(null);

  // Reaction picker active message
  const [activeReactionPickerMsgId, setActiveReactionPickerMsgId] = useState<string | null>(null);

  // Delete message confirmation modal state
  const [deleteTargetMsg, setDeleteTargetMsg] = useState<any | null>(null);
  const [isDeletingMsg, setIsDeletingMsg] = useState(false);
  const [deleteLocalOnlyPrompt, setDeleteLocalOnlyPrompt] = useState<string | null>(null);

  const isManagerOrAdmin = ['super_admin', 'owner', 'admin', 'pharmacy_admin', 'gerente', 'manager', 'matriz', 'admin_matriz', 'network_admin'].includes(cleanRole);

  // Estado e controle de exclusão de conversa (apenas FarmaFlow — nunca apaga no WhatsApp)
  const [deleteConversationTarget, setDeleteConversationTarget] = useState<any | null>(null);
  const [isDeletingConversation, setIsDeletingConversation] = useState(false);
  const [conversationContextMenu, setConversationContextMenu] = useState<{
    conv: any;
    x: number;
    y: number;
    openedAt: number;
  } | null>(null);
  const [isDesktopHeaderMoreOpen, setIsDesktopHeaderMoreOpen] = useState(false);
  const [hoveredKanbanCard, setHoveredKanbanCard] = useState<{
    conv: any;
    top: number;
    left: number;
  } | null>(null);
  const deletedConversationIdsRef = useRef<Map<string, number>>(new Map());
  const convLongPressTimerRef = useRef<number | null>(null);
  const convLongPressOriginRef = useRef<{ x: number; y: number } | null>(null);
  const convLongPressTriggeredRef = useRef<boolean>(false);
  const convLongPressResetTimerRef = useRef<number | null>(null);
  const suppressConvClickUntilRef = useRef<number>(0);

  const filterOutRecentlyDeletedConversations = (list: any[]): any[] => {
    if (!Array.isArray(list) || deletedConversationIdsRef.current.size === 0) {
      return list;
    }
    const now = Date.now();
    // Limpa registros com mais de 60s
    for (const [id, deletedAt] of deletedConversationIdsRef.current.entries()) {
      if (now - deletedAt > 60_000) {
        deletedConversationIdsRef.current.delete(id);
      }
    }
    if (deletedConversationIdsRef.current.size === 0) return list;

    return list.filter((item: any) => {
      const cid = String(item?.id || '');
      const deletedAt = deletedConversationIdsRef.current.get(cid);
      if (!deletedAt) return true;
      // Permite apenas se for uma conversa genuinamente nova criada após a exclusão
      const createdMs = item?.created_at ? new Date(item.created_at).getTime() : 0;
      if (Number.isFinite(createdMs) && createdMs > deletedAt + 1000) {
        deletedConversationIdsRef.current.delete(cid);
        return true;
      }
      return false;
    });
  };

  const purgeConversationLocally = (rawConvId: string) => {
    const convId = String(rawConvId || '').trim();
    if (!convId) return;

    deletedConversationIdsRef.current.set(convId, Date.now());
    messagesCacheRef.current.delete(convId);
    delete pendingLocalMessagesRef.current[convId];

    setConversations((prev) => {
      const next = prev.filter((c: any) => String(c.id) !== convId);
      try {
        localStorage.setItem(`chat_conversations_${tenantId}`, JSON.stringify(next));
      } catch (_) {}
      return next;
    });

    setConversationContextMenu((prev) =>
      prev && String(prev.conv?.id) === convId ? null : prev
    );
    setHoveredKanbanCard((prev) =>
      prev && String(prev.conv?.id) === convId ? null : prev
    );

    if (
      String(selectedChatIdRef.current || '') === convId ||
      String(selectedConversation?.id || '') === convId
    ) {
      userClosedChatRef.current = true;
      selectedChatIdRef.current = null;
      setSelectedConversation(null);
      setMessages([]);
      setSelectedMessageId(null);
      setDesktopContextMenu(null);
      setIsDesktopHeaderMoreOpen(false);
      setIsMenuOpen(false);
      setActiveView('LIST');
    }
  };

  const handleRequestDeleteConversation = (conv: any) => {
    if (!conv || !isManagerOrAdmin) return;
    setConversationContextMenu(null);
    setIsDesktopHeaderMoreOpen(false);
    setIsMenuOpen(false);
    setHoveredKanbanCard(null);
    setDeleteConversationTarget(conv);
  };

  const handleConfirmDeleteConversation = async () => {
    if (!deleteConversationTarget || isDeletingConversation || !isManagerOrAdmin) return;
    const conv = deleteConversationTarget;
    const convId = String(conv.id || '').trim();
    if (!convId) return;

    setIsDeletingConversation(true);
    try {
      const headers = await getAssignmentAuthHeaders(tenantId);
      const res = await fetch(
        `/api/v1/chat/conversations/${encodeURIComponent(convId)}?storeId=${encodeURIComponent(tenantId || '')}`,
        {
          method: 'DELETE',
          headers,
        }
      );

      let json: any = null;
      try {
        json = await res.json();
      } catch (_) {}

      if (!res.ok || json?.success === false) {
        toast.error(json?.error || 'Não foi possível excluir a conversa.');
        return;
      }

      purgeConversationLocally(convId);
      setDeleteConversationTarget(null);
      toast.success('Conversa excluída');
    } catch (err: any) {
      console.error('[ChatCentral] Falha ao excluir conversa:', err);
      toast.error('Erro de conexão ao excluir a conversa. Tente novamente.');
    } finally {
      setIsDeletingConversation(false);
    }
  };

  const cancelConversationLongPress = () => {
    if (convLongPressTimerRef.current !== null) {
      window.clearTimeout(convLongPressTimerRef.current);
      convLongPressTimerRef.current = null;
    }
    convLongPressOriginRef.current = null;
  };

  const scheduleConvLongPressTriggeredReset = () => {
    if (convLongPressResetTimerRef.current !== null) {
      window.clearTimeout(convLongPressResetTimerRef.current);
    }
    convLongPressResetTimerRef.current = window.setTimeout(() => {
      convLongPressTriggeredRef.current = false;
      convLongPressResetTimerRef.current = null;
    }, 550);
  };

  const handleConvItemTouchStart = (e: React.TouchEvent, conv: any) => {
    if (!isManagerOrAdmin) return;
    const touch = e.touches[0];
    if (!touch) return;
    cancelConversationLongPress();
    if (convLongPressResetTimerRef.current !== null) {
      window.clearTimeout(convLongPressResetTimerRef.current);
      convLongPressResetTimerRef.current = null;
    }
    convLongPressTriggeredRef.current = false;
    const startX = touch.clientX;
    const startY = touch.clientY;
    convLongPressOriginRef.current = { x: startX, y: startY };
    convLongPressTimerRef.current = window.setTimeout(() => {
      convLongPressTimerRef.current = null;
      convLongPressOriginRef.current = null;
      convLongPressTriggeredRef.current = true;
      suppressConvClickUntilRef.current = Date.now() + 900;
      try {
        if (typeof navigator !== 'undefined' && typeof navigator.vibrate === 'function') {
          navigator.vibrate(12);
        }
      } catch (_) {}
      setConversationContextMenu({ conv, x: startX, y: startY, openedAt: Date.now() });
    }, 380);
  };

  const handleConvItemTouchMove = (e: React.TouchEvent) => {
    if (!convLongPressOriginRef.current || convLongPressTimerRef.current === null) return;
    const touch = e.touches[0];
    if (!touch) return;
    const dx = touch.clientX - convLongPressOriginRef.current.x;
    const dy = touch.clientY - convLongPressOriginRef.current.y;
    if (Math.hypot(dx, dy) > 12) {
      cancelConversationLongPress();
    }
  };

  const handleConvItemTouchEnd = (e: React.TouchEvent) => {
    cancelConversationLongPress();
    if (convLongPressTriggeredRef.current) {
      e.preventDefault();
      e.stopPropagation();
      suppressConvClickUntilRef.current = Date.now() + 550;
      scheduleConvLongPressTriggeredReset();
    }
  };

  const handleConvItemTouchCancel = (e: React.TouchEvent) => {
    cancelConversationLongPress();
    if (convLongPressTriggeredRef.current) {
      e.stopPropagation();
      suppressConvClickUntilRef.current = Date.now() + 550;
      scheduleConvLongPressTriggeredReset();
    }
  };

  const canDeleteMessage = (msg: any): boolean => {
    if (!msg || isMsgDeleted(msg) || msg.localStatus === 'sending') return false;
    if (msg.is_private) return true;
    if (msg.sender_type !== 'CUSTOMER') return true;
    return isManagerOrAdmin;
  };

  const handleOpenDeleteConfirm = (msg: any) => {
    setActiveReactionPickerMsgId(null);
    setDeleteLocalOnlyPrompt(null);
    setDeleteTargetMsg(msg);
  };

  const handleConfirmDeleteMessage = async (forceLocalOnly = false) => {
    if (!deleteTargetMsg || !selectedConversation?.id || isDeletingMsg) return;
    const convId = String(selectedConversation.id);
    const target = deleteTargetMsg;
    const targetId = String(target.id || '');

    // Mensagem otimista local que falhou e não existe no banco
    if (targetId.startsWith('temp_')) {
      removePendingLocalMessage(convId, targetId);
      setMessages((prev) => prev.filter((m) => m.id !== targetId));
      const cached = messagesCacheRef.current.get(convId);
      if (cached) {
        messagesCacheRef.current.set(convId, cached.filter((m) => m.id !== targetId));
      }
      setDeleteTargetMsg(null);
      setDeleteLocalOnlyPrompt(null);
      toast.success('Mensagem removida.');
      return;
    }

    setIsDeletingMsg(true);
    try {
      const headers = await getChatAuthHeaders();
      const res = await fetch(`/api/v1/chat/messages/${encodeURIComponent(targetId)}`, {
        method: 'DELETE',
        headers: {
          ...headers,
          'Content-Type': 'application/json',
        },
        body: JSON.stringify({
          tenantId,
          conversationId: convId,
          localOnly: forceLocalOnly,
        }),
      });

      const json = await res.json().catch(() => null);
      if (!res.ok || !json?.success) {
        if (json?.canDeleteLocalOnly && !forceLocalOnly) {
          setDeleteLocalOnlyPrompt(
            json.error ||
              'Não foi possível apagar no WhatsApp do cliente (prazo expirado ou WhatsApp desconectado).'
          );
          return;
        }
        toast.error(json?.error || 'Não foi possível excluir a mensagem.');
        return;
      }

      const isInternal = Boolean(target.is_private);
      const deletedLabel = isInternal ? '🚫 Nota interna apagada' : '🚫 Mensagem apagada';
      const patchedMsg = {
        ...target,
        ...(json.message || {}),
        is_deleted: true,
        content: deletedLabel,
        media_url: undefined,
        mediaUrl: undefined,
        media_type: 'text',
        mediaType: 'text',
        type: 'text',
        reaction: null,
        reactions: [],
        localStatus: undefined,
      };

      const targetExtId = getExternalMsgId(target);
      const applyDeletedPatch = (list: any[]) =>
        deduplicateChatMessages(
          list.map((m) => {
            const mExt = getExternalMsgId(m);
            if (m.id === targetId || (targetExtId !== null && mExt === targetExtId)) {
              return patchedMsg;
            }
            return m;
          })
        );

      const wasLastMessage = messages.length > 0 && messages[messages.length - 1]?.id === targetId;

      setMessages((prev) => {
        const next = applyDeletedPatch(prev);
        messagesCacheRef.current.set(convId, next);
        return next;
      });

      const cachedList = messagesCacheRef.current.get(convId);
      if (cachedList) {
        messagesCacheRef.current.set(convId, applyDeletedPatch(cachedList));
      }

      const nextPreview = json.last_message_content || (wasLastMessage ? deletedLabel : null);
      if (nextPreview) {
        setConversations((prev) =>
          prev.map((c) => (c.id === convId ? { ...c, last_message_content: nextPreview } : c))
        );
        setSelectedConversation((prev: any) =>
          prev && prev.id === convId ? { ...prev, last_message_content: nextPreview } : prev
        );
      }

      setDeleteTargetMsg(null);
      setDeleteLocalOnlyPrompt(null);
      toast.success(
        json.deletedForEveryone
          ? 'Mensagem apagada para todos no WhatsApp.'
          : isInternal
            ? 'Nota interna excluída.'
            : 'Mensagem removida no FarmaFlow.'
      );
    } catch (err: any) {
      toast.error(err?.message || 'Erro de conexão ao excluir a mensagem.');
    } finally {
      setIsDeletingMsg(false);
    }
  };

  const handleReactToMessage = async (msg: any, emoji: string) => {
    if (!selectedConversation) return;
    setActiveReactionPickerMsgId(null);

    const prevReaction = msg.reaction;
    const isRemoving = prevReaction === emoji || emoji === '';
    const newEmoji = isRemoving ? '' : emoji;

    // Atualização otimista imediata na UI
    setMessages((prev) =>
      prev.map((m) => {
        if (m.id === msg.id) {
          const currentReactions: any[] = Array.isArray(m.reactions) ? [...m.reactions] : [];
          const filtered = currentReactions.filter((r) => r.fromMe !== true && r.sender !== 'USER');
          if (newEmoji) {
            filtered.push({
              emoji: newEmoji,
              sender: 'USER',
              fromMe: true,
              created_at: new Date().toISOString()
            });
          }
          return {
            ...m,
            reaction: newEmoji || (filtered.length > 0 ? filtered[filtered.length - 1].emoji : null),
            reactions: filtered
          };
        }
        return m;
      })
    );

    try {
      await fetch('/api/v1/chat/react', {
        method: 'POST',
        headers: {
          'Content-Type': 'application/json',
          'x-tenant-id': tenantId
        },
        body: JSON.stringify({
          conversationId: selectedConversation.id,
          messageId: msg.id,
          emoji: newEmoji
        })
      });
    } catch (e) {
      console.warn('Erro ao enviar reação:', e);
    }
  };

  useEffect(() => {
    // 1. Inscrição no Supabase Realtime para mensagens e reações do chat
    const channel = supabase
      .channel(`chat_messages_realtime_${tenantId}`)
      .on(
        'postgres_changes',
        { event: '*', schema: 'public', table: 'chat_messages' },
        (payload) => {
          const row: any = payload.new;
          if (row) {
            const { realReactions, quotedFromReactions } = splitMsgReactions(row.reactions);
            const parsedReactions =
              realReactions.length > 0
                ? realReactions
                : (row.reaction ? [{ emoji: row.reaction, created_at: row.created_at }] : []);
            const rowDeleted = Boolean(
              row.is_deleted === true ||
              row.content === '🚫 Mensagem apagada' ||
              row.content === '🚫 Nota interna apagada'
            );
            const resolvedQuoted = rowDeleted ? null : (extractQuotedFromMsg(row) || quotedFromReactions);
            const rawMediaType = rowDeleted
              ? 'text'
              : (row.media_type || row.mediaType || row.type || (row.media_url || row.mediaUrl ? 'image' : 'text'));
            const mediaType = String(rawMediaType || 'text').toLowerCase();
            const isMediaRow = !rowDeleted && mediaType !== 'text';
            const rawInlineMediaUrl = row.media_url || row.mediaUrl;
            const mediaUrl = rowDeleted
              ? undefined
              : (rawInlineMediaUrl ||
                  (isMediaRow && row.id
                    ? `/api/v1/chat/messages/${encodeURIComponent(String(row.id))}/media?tenantId=${encodeURIComponent(tenantId || 'default')}${userId ? `&userId=${encodeURIComponent(userId)}` : ''}${cleanRole ? `&role=${encodeURIComponent(cleanRole)}` : ''}`
                    : undefined));
            const formattedMsg = {
              ...row,
              is_deleted: rowDeleted,
              content: rowDeleted ? (row.is_private ? '🚫 Nota interna apagada' : '🚫 Mensagem apagada') : row.content,
              media_url: mediaUrl,
              mediaUrl: mediaUrl,
              url: rowDeleted ? undefined : row.url,
              file_url: rowDeleted ? undefined : row.file_url,
              media_type: mediaType,
              mediaType: mediaType,
              type: mediaType,
              remote_id: getExternalMsgId(row),
              reaction: rowDeleted ? null : (row.reaction || (parsedReactions.length > 0 ? parsedReactions[parsedReactions.length - 1].emoji : null)),
              reactions: rowDeleted ? [] : parsedReactions,
              ...(resolvedQuoted
                ? {
                    quoted: resolvedQuoted,
                    metadata: {
                      ...(row.metadata && typeof row.metadata === 'object' ? row.metadata : {}),
                      quoted: resolvedQuoted,
                    },
                  }
                : {}),
            };

            const rowExtId = getExternalMsgId(formattedMsg);

            // Se o registro confirmado chegou pelo Realtime enquanto a mensagem otimista ainda está em envio, substitui o temp_* correspondente
            let matchedPendingTempId: string | null = null;
            if (payload.eventType === 'INSERT' && row.sender_type === 'USER') {
              const pendingLocals = pendingLocalMessagesRef.current[row.conversation_id] || [];
              const rowNormText = normalizeMsgTextForDedup(formattedMsg.content);
              const rowMedia = String(formattedMsg.media_type || 'text').toLowerCase();
              const matchedTemp = pendingLocals.find((t) => {
                if (!t || t.localStatus !== 'sending') return false;
                const tText = normalizeMsgTextForDedup(t.content);
                const tMedia = String(t.media_type || t.type || 'text').toLowerCase();
                return (rowNormText.length > 0 && tText === rowNormText) || (rowMedia !== 'text' && tMedia === rowMedia);
              });
              if (matchedTemp) {
                matchedPendingTempId = matchedTemp.id;
                removePendingLocalMessage(row.conversation_id, matchedTemp.id);
              }
            }

            const applyMessageToList = (list: any[]): any[] => {
              const existingIdx = list.findIndex(
                (m) => m.id === row.id || (rowExtId !== null && getExternalMsgId(m) === rowExtId)
              );
              if (existingIdx >= 0) {
                const nextList = [...list];
                nextList[existingIdx] = { ...nextList[existingIdx], ...formattedMsg };
                if (matchedPendingTempId) {
                  return deduplicateChatMessages(nextList.filter((m) => m.id !== matchedPendingTempId));
                }
                return deduplicateChatMessages(nextList);
              }
              if (payload.eventType === 'INSERT') {
                if (matchedPendingTempId) {
                  const hasTempInList = list.some((m) => m.id === matchedPendingTempId);
                  if (hasTempInList) {
                    return deduplicateChatMessages(
                      list.map((m) => (m.id === matchedPendingTempId ? { ...formattedMsg, localStatus: 'sent' } : m))
                    );
                  }
                }
                return deduplicateChatMessages([...list, formattedMsg]);
              }
              return list;
            };

            const cachedList = messagesCacheRef.current.get(row.conversation_id);
            if (cachedList) {
              messagesCacheRef.current.set(row.conversation_id, applyMessageToList(cachedList));
            }

            const currentOpenId = selectedChatIdRef.current;
            const isOpenConv =
              !userClosedChatRef.current &&
              Boolean(currentOpenId) &&
              String(row.conversation_id) === String(currentOpenId);
            const isTabVisible =
              typeof document === 'undefined' || document.visibilityState === 'visible';

            if (isOpenConv) {
              setMessages((prev) => {
                const nextMessages = applyMessageToList(prev);
                const latestMeta = extractLatestMessageMeta(nextMessages);
                if (latestMeta.latestAt) {
                  lastLoadedMessageAtRef.current = latestMeta.latestAt;
                  lastLoadedMessageContentRef.current = latestMeta.latestContent;
                }
                if (messagesCacheRef.current.has(currentOpenId!)) {
                  messagesCacheRef.current.set(currentOpenId!, nextMessages);
                }
                return nextMessages;
              });
              if (payload.eventType === 'INSERT' && isTabVisible) {
                void markConversationAsReadRef.current(
                  String(currentOpenId),
                  formattedMsg.created_at || new Date().toISOString()
                );
              }
            }
            // Atualiza preview local da conversa imediatamente sem disparar tempestade de GET /conversations
            if (row.conversation_id) {
              const targetConvId = String(row.conversation_id);
              const previewText = formattedMsg.content || (mediaType !== 'text' ? `[${mediaType}]` : '');
              const msgTime = formattedMsg.created_at || new Date().toISOString();
              const isCustomerMsg = row.sender_type === 'CUSTOMER';
              const isHumanAgentMsg = row.sender_type === 'USER' && !row.is_private;
              const applyMsgConvPatch = (c: any) => ({
                ...c,
                last_message_content: previewText || c.last_message_content,
                last_message_at: msgTime,
                updated_at: msgTime,
                ...(isOpenConv && isTabVisible
                  ? { unread_count: 0 }
                  : isCustomerMsg && payload.eventType === 'INSERT'
                    ? { unread_count: (Number(c.unread_count) || 0) + 1 }
                    : isHumanAgentMsg
                      ? { unread_count: 0 }
                      : {}),
                ...(isCustomerMsg
                  ? { last_customer_message_at: msgTime, reengaged_at: null }
                  : {}),
                ...(isHumanAgentMsg
                  ? {
                      first_human_response_at: c.first_human_response_at || msgTime,
                      last_agent_message_at: msgTime,
                    }
                  : {}),
              });

              setConversations((prev) => {
                const exists = prev.some((c) => String(c.id) === targetConvId);
                if (!exists) {
                  if (!realtimeConvRefreshTimerRef.current) {
                    realtimeConvRefreshTimerRef.current = setTimeout(() => {
                      realtimeConvRefreshTimerRef.current = null;
                      fetchConversationsRef.current({ background: true });
                    }, 1500);
                  }
                  return prev;
                }
                return prev.map((c) => (String(c.id) === targetConvId ? applyMsgConvPatch(c) : c));
              });
              setSelectedConversation((prev: any) =>
                prev && String(prev.id) === targetConvId ? applyMsgConvPatch(prev) : prev
              );
            }
          }
        }
      )
      .on(
        'postgres_changes',
        { event: '*', schema: 'public', table: 'chat_conversations' },
        (payload) => {
          if (payload?.eventType === 'DELETE') {
            const deletedId = String((payload?.old as any)?.id || '').trim();
            if (deletedId) {
              purgeConversationLocally(deletedId);
            }
            return;
          }
          const updatedConv: any = payload?.new;
          if (payload?.eventType === 'INSERT' && updatedConv?.id) {
            deletedConversationIdsRef.current.delete(String(updatedConv.id));
          }
          if (payload?.eventType === 'UPDATE' && updatedConv?.id) {
            const convId = String(updatedConv.id);
            const recentlyDeletedAt = deletedConversationIdsRef.current.get(convId);
            if (recentlyDeletedAt && Date.now() - recentlyDeletedAt < 60_000) {
              return;
            }
            const patch: Record<string, any> = {};
            if (updatedConv.last_message_content !== undefined) {
              patch.last_message_content = updatedConv.last_message_content;
            }
            if (updatedConv.last_message_at !== undefined) {
              patch.last_message_at = updatedConv.last_message_at;
            }
            if (updatedConv.updated_at !== undefined) {
              patch.updated_at = updatedConv.updated_at;
            }
            if (updatedConv.unread_count !== undefined) {
              patch.unread_count = shouldSuppressUnreadFromPolling(convId, updatedConv.last_message_at)
                ? 0
                : Number(updatedConv.unread_count) || 0;
            }
            const hasAssignedField =
              'assigned_user_id' in updatedConv || 'bot_handoff_reason' in updatedConv;
            const incomingAssignedId =
              updatedConv.assigned_user_id ||
              updatedConv.assigned_to ||
              extractAssignedIdFromHandoff(updatedConv.bot_handoff_reason) ||
              null;

            if (hasAssignedField) {
              patch.assigned_user_id = incomingAssignedId;
              patch.assigned_to = incomingAssignedId;
              delete optimisticLockRef.current[convId];
            }

            if (incomingAssignedId) {
              const mappedRealName =
                agentNamesMapRef.current.get(String(incomingAssignedId).trim().toLowerCase()) ||
                null;
              const incomingValidName =
                updatedConv.assigned_user_name &&
                !isGenericPlaceholderAgentName(updatedConv.assigned_user_name)
                  ? String(updatedConv.assigned_user_name).trim()
                  : null;
              if (mappedRealName || incomingValidName) {
                patch.assigned_user_name = mappedRealName || incomingValidName;
              }
            } else if ('assigned_user_id' in updatedConv && !updatedConv.assigned_user_id) {
              patch.assigned_user_name = null;
              patch.assigned_at = null;
            }

            if ('assigned_at' in updatedConv && updatedConv.assigned_at) {
              patch.assigned_at = updatedConv.assigned_at;
            }
            if (updatedConv.status !== undefined) {
              patch.status = updatedConv.status;
            }
            if (updatedConv.kanban_stage !== undefined) {
              patch.kanban_stage = updatedConv.kanban_stage;
              patch.stage = updatedConv.kanban_stage;
            }
            if (typeof updatedConv.is_bot_active === 'boolean') {
              patch.is_bot_active = updatedConv.is_bot_active;
            }
            if (typeof updatedConv.is_human_controlled === 'boolean') {
              patch.is_human_controlled = updatedConv.is_human_controlled;
            }
            if ('first_human_response_at' in updatedConv) {
              patch.first_human_response_at = updatedConv.first_human_response_at;
            }
            if ('last_customer_message_at' in updatedConv) {
              patch.last_customer_message_at = updatedConv.last_customer_message_at;
            }
            if ('last_agent_message_at' in updatedConv) {
              patch.last_agent_message_at = updatedConv.last_agent_message_at;
            }
            if ('reengaged_at' in updatedConv) {
              patch.reengaged_at = updatedConv.reengaged_at;
            }

            if (Object.keys(patch).length > 0) {
              const mergeRealtimeConvPatch = (c: any) => {
                const merged = { ...c, ...patch };
                const effId = extractAssignedIdFromConv(merged);
                if (effId) {
                  merged.assigned_user_id = effId;
                  merged.assigned_to = effId;
                  const resolvedName =
                    agentNamesMapRef.current.get(effId.toLowerCase()) ||
                    (!isGenericPlaceholderAgentName(merged.assigned_user_name)
                      ? merged.assigned_user_name
                      : null) ||
                    (!isGenericPlaceholderAgentName(c.assigned_user_name) &&
                    extractAssignedIdFromConv(c).toLowerCase() === effId.toLowerCase()
                      ? c.assigned_user_name
                      : null);
                  if (resolvedName) {
                    merged.assigned_user_name = resolvedName;
                  }
                }
                return merged;
              };

              let foundInList = false;
              setConversations((prev) =>
                prev.map((c) => {
                  if (String(c.id) === convId) {
                    foundInList = true;
                    return mergeRealtimeConvPatch(c);
                  }
                  return c;
                })
              );
              setSelectedConversation((prev: any) =>
                prev && String(prev.id) === convId ? mergeRealtimeConvPatch(prev) : prev
              );
              if (foundInList) {
                return;
              }
            }
          }
          if (!realtimeConvRefreshTimerRef.current) {
            realtimeConvRefreshTimerRef.current = setTimeout(() => {
              realtimeConvRefreshTimerRef.current = null;
              fetchConversationsRef.current({ background: true });
            }, 1500);
          }
        }
      )
      .subscribe((status) => {
        isRealtimeSubscribedRef.current = status === 'SUBSCRIBED';
      });

    // 2. Fallback polling leve (25s) com trava inFlight obrigatória — mantém lista sincronizada sem saturar o banco
    const intervalId = setInterval(() => {
      if (!isFetchingConversationsRef.current) {
        fetchConversationsRef.current({ background: true });
      }
      const currentOpenId = selectedChatIdRef.current;
      if (
        currentOpenId &&
        !userClosedChatRef.current &&
        !isFetchingMessagesRef.current &&
        !isRealtimeSubscribedRef.current
      ) {
        fetchMessagesRef.current(currentOpenId, { background: true, incremental: true });
      }
    }, 25000);

    return () => {
      isRealtimeSubscribedRef.current = false;
      if (realtimeConvRefreshTimerRef.current) {
        clearTimeout(realtimeConvRefreshTimerRef.current);
        realtimeConvRefreshTimerRef.current = null;
      }
      supabase.removeChannel(channel);
      clearInterval(intervalId);
    };
  }, [tenantId]);

  useEffect(() => {
    fetchInboxes();
  }, [tenantId, userId, cleanRole]);

  // Carrega o mapa único de colaboradores da loja (1 request leve por sessão/loja, sem N+1)
  useEffect(() => {
    let cancelled = false;
    const loadStoreAgents = async () => {
      try {
        const currentTenantId =
          tenantId ||
          localUser?.tenant_id ||
          currentUser?.tenant_id ||
          localStorage.getItem('ff_tenant_id') ||
          localStorage.getItem('farmaflow_current_tenant_id') ||
          '';
        if (!currentTenantId || currentTenantId === 'default') return;

        const headers: Record<string, string> = {
          'x-tenant-id': currentTenantId,
        };
        if (effectiveUserId || userId) headers['x-user-id'] = effectiveUserId || userId;
        if (cleanRole) headers['x-user-role'] = cleanRole;

        try {
          const { data: sessionData } = await supabase.auth.getSession();
          if (sessionData?.session?.access_token) {
            headers['authorization'] = `Bearer ${sessionData.session.access_token}`;
          }
        } catch (_) {}

        const res = await fetch(
          `/api/v1/chat/agents?storeId=${encodeURIComponent(currentTenantId)}&tenantId=${encodeURIComponent(currentTenantId)}`,
          { headers }
        );
        if (!res.ok || cancelled) return;
        const json = await res.json().catch(() => null);
        if (cancelled) return;
        const list = Array.isArray(json?.data)
          ? json.data
          : Array.isArray(json?.agents)
            ? json.agents
            : [];
        if (list.length > 0) {
          setStoreAgentsList(list);
        }
      } catch (_) {}
    };
    loadStoreAgents();
    return () => {
      cancelled = true;
    };
  }, [tenantId, userId, cleanRole]);

  // Quando o mapa de agentes é carregado, hidrata imediatamente qualquer conversa em memória que estivesse sem assigned_user_name
  useEffect(() => {
    if (agentNamesByIdMap.size === 0) return;
    setConversations((prev) => {
      let changed = false;
      const next = prev.map((c) => {
        const effId = extractAssignedIdFromConv(c);
        if (!effId) return c;
        const mappedName = agentNamesByIdMap.get(effId.toLowerCase());
        if (
          mappedName &&
          (!c.assigned_user_name ||
            isGenericPlaceholderAgentName(c.assigned_user_name) ||
            c.assigned_user_name !== mappedName)
        ) {
          changed = true;
          return {
            ...c,
            assigned_user_id: c.assigned_user_id || effId,
            assigned_to: c.assigned_to || effId,
            assigned_user_name: mappedName,
          };
        }
        return c;
      });
      return changed ? next : prev;
    });
    setSelectedConversation((prev: any) => {
      if (!prev) return prev;
      const effId = extractAssignedIdFromConv(prev);
      if (!effId) return prev;
      const mappedName = agentNamesByIdMap.get(effId.toLowerCase());
      if (
        mappedName &&
        (!prev.assigned_user_name ||
          isGenericPlaceholderAgentName(prev.assigned_user_name) ||
          prev.assigned_user_name !== mappedName)
      ) {
        return {
          ...prev,
          assigned_user_id: prev.assigned_user_id || effId,
          assigned_to: prev.assigned_to || effId,
          assigned_user_name: mappedName,
        };
      }
      return prev;
    });
  }, [agentNamesByIdMap]);

  useEffect(() => {
    fetchConversations();
  }, [tenantId, isOperador, userId, selectedInboxId, inboxes.length]);

  // Contadores dinâmicos para as abas de status (Aguardando, Meus, Equipe, Todos, Finalizadas)
  const tabCounters = useMemo(() => {
    let todos = 0;
    let meus = 0;
    let aguardando = 0;
    let equipe = 0;
    let finalizadas = 0;

    conversations.forEach((c: any) => {
      const visible = matchesChatVisibilityFilters(c, {
        isOperador,
        allowedInboxIds,
        inboxes,
        selectedInboxId,
        selectedTeamId,
        selectedTagId: 'all',
        searchQuery: '',
        operatorIdentifiers,
      });
      if (!visible) return;

      const isClosed = c.status === 'CLOSED' || c.status === 'finalizado' || c.kanban_stage === 'CLOSED' || c.kanban_stage === 'finalizado';
      if (isClosed) {
        finalizadas++;
      } else {
        todos++;
        const assignedVal = String(c.assigned_user_id || c.assigned_to || '').trim();
        const isMine = isConversationAssignedToIdentifiers(c, operatorIdentifiers);
        if (!assignedVal) {
          aguardando++;
        } else if (isMine) {
          meus++;
        } else {
          equipe++;
        }
      }
    });

    return {
      todos,
      meus,
      aguardando,
      equipe,
      finalizadas,
      // Aliases legados
      todas: todos,
      minhas: meus,
      naoAtribuidas: aguardando,
    };
  }, [conversations, selectedInboxId, selectedTeamId, operatorIdentifiers, isOperador, allowedInboxIds, inboxes]);

  // Contadores dinâmicos de Atendimentos Hoje e Aguardando na Fila (Dashboard rápido)
  const { atendimentosHoje, aguardandoFila } = useMemo(() => {
    let hojeCount = 0;
    let filaCount = 0;

    const isDateToday = (dateStr?: string) => {
      if (!dateStr) return false;
      try {
        const d = new Date(dateStr);
        if (isNaN(d.getTime())) return false;
        const today = new Date();
        return (
          d.getDate() === today.getDate() &&
          d.getMonth() === today.getMonth() &&
          d.getFullYear() === today.getFullYear()
        );
      } catch {
        return false;
      }
    };

    conversations.forEach((c: any) => {
      const visible = matchesChatVisibilityFilters(c, {
        isOperador,
        allowedInboxIds,
        inboxes,
        selectedInboxId,
        selectedTeamId,
        selectedTagId: 'all',
        searchQuery: '',
        operatorIdentifiers,
      });
      if (!visible) return;

      const isClosed = c.status === 'CLOSED' || c.kanban_stage === 'CLOSED';

      // Atendimentos que tiveram atividade (mensagens, criação ou atualização) hoje
      const hasActivityToday =
        isDateToday(c.last_message_at) ||
        isDateToday(c.updated_at) ||
        isDateToday(c.created_at);

      if (hasActivityToday) {
        hojeCount++;
      }

      // Aguardando na Fila: conversas abertas/ativas sem atendente atribuído ou em estágio de espera/triagem
      if (!isClosed) {
        const isUnassigned = !c.assigned_user_id || c.assigned_user_id === '';
        const isWaiting =
          c.status === 'PENDING' ||
          c.status === 'WAITING' ||
          c.status === 'waiting_routing' ||
          c.kanban_stage === 'waiting_routing' ||
          c.kanban_stage === 'NEW' ||
          c.kanban_stage === 'WAITING' ||
          c.kanban_stage === 'QUEUE';

        if (isUnassigned || isWaiting) {
          filaCount++;
        }
      }
    });

    return {
      atendimentosHoje: hojeCount,
      aguardandoFila: filaCount
    };
  }, [conversations, selectedInboxId, selectedTeamId, isOperador, allowedInboxIds, inboxes, operatorIdentifiers]);

  // Relógio local em memória a cada 30s para cálculo em tempo real de SLA/abandono (ZERO chamadas de rede)
  useEffect(() => {
    const timer = setInterval(() => {
      setNowTs(Date.now());
    }, 30_000);
    return () => clearInterval(timer);
  }, []);

  // Carrega configurações de SLA da loja ativa 1 única vez ao montar / trocar de loja (sem polling)
  useEffect(() => {
    const activeTid =
      tenantId ||
      tenant?.id ||
      localUser?.tenant_id ||
      currentUser?.tenant_id ||
      (typeof localStorage !== 'undefined'
        ? localStorage.getItem('ff_tenant_id') || localStorage.getItem('farmaflow_current_tenant_id')
        : '') ||
      'default';
    if (!activeTid || activeTid === 'default') return;

    const controller = new AbortController();
    (async () => {
      try {
        const headers = await getAssignmentAuthHeaders(activeTid);
        const res = await fetch(
          `/api/v1/chat-analytics/settings?storeId=${encodeURIComponent(activeTid)}`,
          { headers, signal: controller.signal }
        );
        if (!res.ok) return;
        const json = await res.json().catch(() => ({}));
        const d = json?.data;
        if (!d || controller.signal.aborted) return;
        setSlaSettings({
          sla_alerts_enabled:
            d.sla_alerts_enabled !== undefined ? Boolean(d.sla_alerts_enabled) : true,
          sla_first_response_minutes: Math.max(
            1,
            Math.min(120, Number(d.sla_first_response_minutes ?? 5) || 5)
          ),
          abandon_hours: Math.max(1, Math.min(72, Number(d.abandon_hours ?? 4) || 4)),
          abandon_reengage_message: String(
            d.abandon_reengage_message || DEFAULT_ABANDON_REENGAGE_MSG
          ),
        });
      } catch (_) {
        // Fallback silencioso para padrões (5m / 4h / ativo)
      }
    })();

    return () => controller.abort();
  }, [tenantId, tenant?.id]);

  useEffect(() => {
    if (!slaSettings.sla_alerts_enabled && urgencyFilter !== 'none') {
      setUrgencyFilter('none');
    }
  }, [slaSettings.sla_alerts_enabled, urgencyFilter]);

  const urgencyCounts = useMemo(() => {
    if (!slaSettings.sla_alerts_enabled) {
      return { slaBreached: 0, abandoned: 0 };
    }
    let slaBreached = 0;
    let abandoned = 0;
    for (const conv of conversations) {
      const visible = matchesChatVisibilityFilters(conv, {
        isOperador,
        allowedInboxIds,
        inboxes,
        selectedInboxId,
        selectedTeamId,
        selectedTagId,
        searchQuery,
        operatorIdentifiers,
      });
      if (!visible) continue;
      const alert = computeConversationSlaAlert(conv, nowTs, slaSettings);
      if (!alert) continue;
      if (alert.isSlaBreached) slaBreached++;
      if (alert.isAbandonedAlert) abandoned++;
    }
    return { slaBreached, abandoned };
  }, [
    conversations,
    nowTs,
    slaSettings,
    isOperador,
    allowedInboxIds,
    inboxes,
    selectedInboxId,
    selectedTeamId,
    selectedTagId,
    searchQuery,
    operatorIdentifiers,
  ]);

  // Lista de conversas estritamente filtrada pelo critério ativo na interface (compartilha exatamente a mesma lógica do Painel Kanban)
  const displayedConversations = useMemo(() => {
    const filtered = conversations.filter((conv: any) => {
      const passesBaseFilters = matchesChatVisibilityFilters(conv, {
        isOperador,
        allowedInboxIds,
        inboxes,
        selectedInboxId,
        selectedTeamId,
        selectedTagId,
        searchQuery,
        operatorIdentifiers,
      });
      if (!passesBaseFilters) return false;

      const isClosed =
        conv.status === 'CLOSED' ||
        conv.status === 'finalizado' ||
        conv.kanban_stage === 'CLOSED' ||
        conv.kanban_stage === 'finalizado';

      // Filtro rápido de urgência (SLA / Abandono) sobre conversas abertas
      if (urgencyFilter !== 'none') {
        if (isClosed) return false;
        const alert = computeConversationSlaAlert(conv, nowTs, slaSettings);
        if (!alert) return false;
        if (urgencyFilter === 'sla_breached') return alert.isSlaBreached;
        if (urgencyFilter === 'abandoned') return alert.isAbandonedAlert;
        return false;
      }

      // 6. Filtro por Aba de Status (Aguardando, Meus, Equipe, Todos, Finalizadas)
      const assignedVal = String(conv.assigned_user_id || conv.assigned_to || '').trim();
      const isMine = isConversationAssignedToIdentifiers(conv, operatorIdentifiers);
      const isUnassigned = !assignedVal;
      const isAssignedToColleague = Boolean(assignedVal) && !isMine;

      const normalizedFilter = filter.toLowerCase().trim();

      if (normalizedFilter === 'finalizadas') {
        return isClosed;
      }

      // Todas as abas ativas excluem conversas finalizadas
      if (isClosed) {
        return false;
      }

      if (normalizedFilter === 'meus' || normalizedFilter === 'minhas') {
        return isMine;
      }

      if (normalizedFilter === 'equipe') {
        return isAssignedToColleague;
      }

      if (
        normalizedFilter === 'aguardando' ||
        normalizedFilter === 'nao_atribuidas' ||
        normalizedFilter === 'não atribuídas' ||
        normalizedFilter === 'nao atribuidas'
      ) {
        return isUnassigned;
      }

      // 'todos' / 'todas' exibe todas as conversas ativas (não fechadas)
      return true;
    });

    if (urgencyFilter !== 'none') {
      return [...filtered].sort((a: any, b: any) => {
        const alertA = computeConversationSlaAlert(a, nowTs, slaSettings);
        const alertB = computeConversationSlaAlert(b, nowTs, slaSettings);
        return (alertA?.refMs || 0) - (alertB?.refMs || 0);
      });
    }

    return filtered;
  }, [
    conversations,
    filter,
    urgencyFilter,
    nowTs,
    slaSettings,
    searchQuery,
    selectedInboxId,
    selectedTeamId,
    selectedTagId,
    operatorIdentifiers,
    isOperador,
    allowedInboxIds,
    inboxes,
  ]);

  const kanbanConversations = useMemo(() => {
    if (!slaSettings.sla_alerts_enabled) return conversations;
    return conversations.map((conv: any) => {
      const alert = computeConversationSlaAlert(conv, nowTs, slaSettings);
      if (!alert) return conv;
      const virtualLabel = alert.isSlaBreached
        ? {
            id: '__sla_breached__',
            name: `⏱ ${alert.waitLabel} sem resposta`,
            color: '#dc2626',
            isVirtualSla: true,
          }
        : alert.isSlaWarning
          ? {
              id: '__sla_warning__',
              name: `⏱ ${alert.waitLabel}`,
              color: '#d97706',
              isVirtualSla: true,
            }
          : {
              id: '__sla_abandoned__',
              name: `⚠ Sem retorno há ${alert.abandonLabel}`,
              color: '#ea580c',
              isVirtualSla: true,
            };
      const existingLabels = Array.isArray(conv.labels)
        ? conv.labels.filter((l: any) => !l?.isVirtualSla)
        : [];
      return {
        ...conv,
        labels: [virtualLabel, ...existingLabels],
      };
    });
  }, [conversations, nowTs, slaSettings]);

  const activeConversationInList = useMemo(() => {
    if (!selectedConversationId) return null;
    return conversations.find((c) => String(c.id) === selectedConversationId) || null;
  }, [conversations, selectedConversationId]);

  const syncActiveConversationMessages = (conversationId: string, opts?: { full?: boolean }) => {
    const cleanId = String(conversationId || '').trim();
    if (!cleanId || userClosedChatRef.current) return;
    if (selectedChatIdRef.current !== cleanId) return;
    const hasExistingLoaded = Boolean(
      lastLoadedMessageAtRef.current && (messagesCacheRef.current.get(cleanId)?.length || 0) > 0
    );
    void fetchMessagesRef.current(cleanId, {
      background: true,
      incremental: !opts?.full && hasExistingLoaded,
    });
  };

  // Busca mensagens dependendo exclusivamente do ID primitivo da conversa selecionada (selectedConversationId)
  useEffect(() => {
    if (!selectedConversationId || userClosedChatRef.current) return;

    selectedChatIdRef.current = selectedConversationId;
    if (lastTransitionedConvIdRef.current !== selectedConversationId) {
      prepareConversationTransition(selectedConversation || { id: selectedConversationId });
    }

    const cachedMsgs = messagesCacheRef.current.get(selectedConversationId);
    if (cachedMsgs) {
      const mergedCached = mergeWithPendingLocalMessages(selectedConversationId, cachedMsgs);
      const latestMeta = extractLatestMessageMeta(mergedCached);
      lastLoadedMessageAtRef.current = latestMeta.latestAt;
      lastLoadedMessageContentRef.current = latestMeta.latestContent;
      setMessages(mergedCached);
      setIsLoadingMessages(false);
    }

    void fetchMessages(selectedConversationId, { background: Boolean(cachedMsgs) });

    // Momento 1: ao abrir/selecionar uma conversa (incluindo deep-link) com aba visível e não lidas > 0
    const openConv =
      conversations.find((c) => String(c.id) === selectedConversationId) || selectedConversation;
    if (
      openConv &&
      (Number(openConv.unread_count || 0) > 0 || Boolean(openConv.last_message_at)) &&
      (typeof document === 'undefined' || document.visibilityState === 'visible')
    ) {
      if (Number(openConv.unread_count || 0) > 0) {
        void markConversationAsReadRef.current(
          selectedConversationId,
          openConv.last_message_at || lastLoadedMessageAtRef.current
        );
      }
    }
  }, [selectedConversationId]);

  // Gatilho Reativo Imediato: observa a conversa ativa dentro de `conversations` (last_message_at, preview e unread_count)
  useEffect(() => {
    if (!selectedConversationId || userClosedChatRef.current || !activeConversationInList) return;

    const convLastMsgAt = activeConversationInList.last_message_at || null;
    const convLastMsgMs = parseTimestampMs(convLastMsgAt);
    const loadedLastMsgMs = parseTimestampMs(lastLoadedMessageAtRef.current);
    const convPreview = String(activeConversationInList.last_message_content || '').trim();
    const hasUnread = Number(activeConversationInList.unread_count || 0) > 0;
    const hasNewerTimestamp = convLastMsgMs > 0 && convLastMsgMs > loadedLastMsgMs + 250;
    const hasDifferentPreviewAtSameTimestamp =
      convLastMsgMs > 0 &&
      loadedLastMsgMs > 0 &&
      Math.abs(convLastMsgMs - loadedLastMsgMs) <= 1000 &&
      convPreview.length > 0 &&
      lastLoadedMessageContentRef.current.length > 0 &&
      convPreview !== lastLoadedMessageContentRef.current;

    if (hasNewerTimestamp || hasDifferentPreviewAtSameTimestamp || hasUnread) {
      syncActiveConversationMessages(selectedConversationId);
    }

    if (
      hasUnread &&
      !hasNewerTimestamp &&
      (typeof document === 'undefined' || document.visibilityState === 'visible')
    ) {
      void markConversationAsReadRef.current(
        selectedConversationId,
        convLastMsgAt || lastLoadedMessageAtRef.current
      );
    }
  }, [
    selectedConversationId,
    activeConversationInList?.last_message_at,
    activeConversationInList?.last_message_content,
    activeConversationInList?.unread_count,
  ]);

  // Momento 3: ao retornar para a aba do navegador com uma conversa aberta, sincroniza e zera não lidas acumuladas
  useEffect(() => {
    const handleVisibilityChange = () => {
      if (document.visibilityState !== 'visible') return;
      const openId = selectedChatIdRef.current;
      if (!openId || userClosedChatRef.current) return;

      const latestAt =
        activeConversationInList?.last_message_at || lastLoadedMessageAtRef.current || null;
      const convMs = parseTimestampMs(activeConversationInList?.last_message_at);
      const loadedMs = parseTimestampMs(lastLoadedMessageAtRef.current);
      const hasUnread = Number(activeConversationInList?.unread_count || 0) > 0;

      if (hasUnread || (convMs > 0 && convMs > loadedMs + 250)) {
        syncActiveConversationMessages(openId);
      }
      if (hasUnread || latestAt) {
        void markConversationAsReadRef.current(openId, latestAt);
      }
    };

    document.addEventListener('visibilitychange', handleVisibilityChange);
    return () => {
      document.removeEventListener('visibilitychange', handleVisibilityChange);
    };
  }, [activeConversationInList?.last_message_at, activeConversationInList?.unread_count]);

  const handleMessagesScroll = () => {
    const container = messagesContainerRef.current;
    if (!container) return;
    const distanceFromBottom = container.scrollHeight - container.scrollTop - container.clientHeight;
    const nearBottom = distanceFromBottom <= 140;
    isNearBottomRef.current = nearBottom;
    if (nearBottom) {
      setShowNewMessageJumpBtn(false);
    }
  };

  // Trava o scroll da janela externa enquanto a Central de Atendimento estiver montada (impede arraste da página no Android/iOS Chrome)
  useEffect(() => {
    if (typeof document === 'undefined' || typeof window === 'undefined') return;
    const html = document.documentElement;
    const body = document.body;
    const prevHtmlOverscrollY = html.style.overscrollBehaviorY;
    const prevBodyOverflow = body.style.overflow;
    const prevBodyOverscrollY = body.style.overscrollBehaviorY;

    html.style.overscrollBehaviorY = 'none';
    body.style.overflow = 'hidden';
    body.style.overscrollBehaviorY = 'none';
    if (window.scrollY > 0) {
      window.scrollTo(0, 0);
    }

    return () => {
      html.style.overscrollBehaviorY = prevHtmlOverscrollY;
      body.style.overflow = prevBodyOverflow;
      body.style.overscrollBehaviorY = prevBodyOverscrollY;
    };
  }, []);

  const scrollMessagesToBottom = (smooth = false) => {
    const container = messagesContainerRef.current;
    if (!container) return;
    isNearBottomRef.current = true;
    setShowNewMessageJumpBtn(false);
    if (smooth && typeof container.scrollTo === 'function') {
      container.scrollTo({ top: container.scrollHeight, behavior: 'smooth' });
    } else {
      container.scrollTop = container.scrollHeight;
    }
    if (typeof window !== 'undefined' && window.scrollY > 0) {
      window.scrollTo(0, 0);
    }
  };

  // Auto-scroll inteligente interno exclusivo do container de mensagens (sem nunca rolar a página inteira via scrollIntoView)
  useEffect(() => {
    const convId = selectedConversation?.id || null;
    if (!convId || userClosedChatRef.current) {
      scrolledInitialConvIdRef.current = null;
      prevMessagesCountRef.current = 0;
      setShowNewMessageJumpBtn(false);
      return;
    }

    const isInitialScrollPending = scrolledInitialConvIdRef.current !== convId;
    const hasNewMessages = messages.length > prevMessagesCountRef.current;

    // Se acabou de trocar para um contato sem cache e ainda está carregando, aguarda o lote chegar
    if (isInitialScrollPending && isLoadingMessages && messages.length === 0) {
      return;
    }

    if (isInitialScrollPending) {
      requestAnimationFrame(() => {
        const container = messagesContainerRef.current;
        if (container && selectedChatIdRef.current === convId) {
          container.scrollTop = container.scrollHeight;
          isNearBottomRef.current = true;
          setShowNewMessageJumpBtn(false);
          if (typeof window !== 'undefined' && window.scrollY > 0) {
            window.scrollTo(0, 0);
          }
        }
      });
      scrolledInitialConvIdRef.current = convId;
      prevMessagesCountRef.current = messages.length;
      return;
    }

    if (hasNewMessages) {
      const newestMsg = messages[messages.length - 1];
      const isOwnOutbound = newestMsg?.sender_type === 'USER';
      const containerNow = messagesContainerRef.current;
      const distNow = containerNow
        ? containerNow.scrollHeight - containerNow.scrollTop - containerNow.clientHeight
        : 0;
      const shouldAutoScroll = isOwnOutbound || isNearBottomRef.current || distNow <= 140;

      if (shouldAutoScroll) {
        requestAnimationFrame(() => {
          const container = messagesContainerRef.current;
          if (container && selectedChatIdRef.current === convId) {
            container.scrollTop = container.scrollHeight;
            isNearBottomRef.current = true;
            setShowNewMessageJumpBtn(false);
            if (typeof window !== 'undefined' && window.scrollY > 0) {
              window.scrollTo(0, 0);
            }
          }
        });
      } else {
        setShowNewMessageJumpBtn(true);
      }
    }

    prevMessagesCountRef.current = messages.length;
  }, [messages.length, selectedConversation?.id, isLoadingMessages]);

  useEffect(() => {
    if (selectedInboxId !== 'all' && inboxes.length > 0 && !inboxes.some(i => i.id === selectedInboxId)) {
      setSelectedInboxId('all');
    }
  }, [inboxes, selectedInboxId]);

  useEffect(() => {
    if (selectedConversation && isOperador && selectedConversation.inbox_id && allowedInboxIds.length > 0) {
      const assignedToMe = isConversationAssignedToIdentifiers(selectedConversation, operatorIdentifiers);
      if (!assignedToMe && !allowedInboxIds.includes(selectedConversation.inbox_id)) {
        setSelectedConversation(null);
        setActiveView('LIST');
        toast.error("Acesso negado: Você não tem permissão para visualizar conversas desta caixa de entrada.");
      }
    }
  }, [selectedConversation, allowedInboxIds, isOperador, operatorIdentifiers]);

  const fetchInboxes = async () => {
    try {
      const currentTenantId = tenantId || localUser?.tenant_id || currentUser?.tenant_id || localStorage.getItem('ff_tenant_id') || localStorage.getItem('farmaflow_current_tenant_id') || '';

      const headers: Record<string, string> = {};
      if (currentTenantId) headers['x-tenant-id'] = currentTenantId;
      if (userId) headers['x-user-id'] = userId;
      if (cleanRole) headers['x-user-role'] = cleanRole;

      try {
        const { data: sessionData } = await supabase.auth.getSession();
        if (sessionData?.session?.access_token) {
          headers['authorization'] = `Bearer ${sessionData.session.access_token}`;
        }
      } catch (_) {}

      const queryParams = userId ? `&userId=${encodeURIComponent(userId)}&role=${encodeURIComponent(cleanRole)}` : '';
      const res = await fetch(`/api/v1/inboxes?storeId=${encodeURIComponent(currentTenantId || tenantId || 'default')}${queryParams}`, {
        headers
      });

      if (res.ok) {
        const json = await res.json();
        const serverInboxes = Array.isArray(json.data) ? json.data : [];

        if (isOperador) {
          // O backend é a autoridade estrita para operadores (bypassa RLS via Service Role e filtra por department_access)
          setInboxes(serverInboxes);
          const serverAllowedIds = serverInboxes.map((i: any) => i.id);
          setAllowedInboxIds(serverAllowedIds);

          if (selectedInboxId !== 'all' && !serverInboxes.some((i: any) => i.id === selectedInboxId)) {
            setSelectedInboxId('all');
          }
          return;
        }

        if (serverInboxes.length > 0) {
          setInboxes(serverInboxes);
          return;
        }
      }

      // Se for operador e a chamada de backend falhar ou retornar vazio, NUNCA expor caixas indevidas
      if (isOperador) {
        setInboxes([]);
        setAllowedInboxIds([]);
        setSelectedInboxId('all');
        return;
      }

      // Fallback APENAS para Admins / Proprietários em novas lojas
      const { data, error } = await supabase
        .from('inboxes')
        .select('*')
        .eq('store_id', currentTenantId || tenantId);

      if (!error && data && data.length > 0) {
        setInboxes(data);
      } else {
        const uuidRegex = /^[0-9a-f]{8}-[0-9a-f]{4}-[0-9a-f]{4}-[0-9a-f]{4}-[0-9a-f]{12}$/i;
        const saved = localStorage.getItem(`inboxes_${currentTenantId || tenantId}`);
        if (saved) {
          try {
            const parsed = JSON.parse(saved);
            const validInboxes = Array.isArray(parsed)
              ? parsed.filter((ib: any) => ib && typeof ib.id === 'string' && uuidRegex.test(ib.id))
              : [];
            setInboxes(validInboxes);
          } catch (_) {
            setInboxes([]);
          }
        } else {
          setInboxes([]);
        }
      }
    } catch (e) {
      console.warn("Error fetching inboxes", e);
      if (isOperador) {
        setInboxes([]);
        setAllowedInboxIds([]);
      }
    }
  };

  const fetchConversations = async (opts: { background?: boolean } = {}) => {
    const isBackground = Boolean(opts?.background);

    // Trava inFlight obrigatória: se já houver uma requisição em voo em background, não empilha outra!
    if (isBackground && isFetchingConversationsRef.current) {
      return;
    }

    let controller: AbortController | null = null;
    let timeoutId: ReturnType<typeof setTimeout> | null = null;

    if (typeof AbortController !== 'undefined') {
      if (!isBackground && conversationsAbortRef.current) {
        try {
          conversationsAbortRef.current.abort();
        } catch (_) {}
      }
      controller = new AbortController();
      conversationsAbortRef.current = controller;
      timeoutId = setTimeout(() => {
        try {
          controller?.abort();
        } catch (_) {}
      }, 10000);
    }

    isFetchingConversationsRef.current = true;

    try {
      const currentTenantId = tenantId || localUser?.tenant_id || currentUser?.tenant_id || localStorage.getItem('ff_tenant_id') || localStorage.getItem('farmaflow_current_tenant_id') || '';

      const headers: Record<string, string> = {};
      if (currentTenantId) headers['x-tenant-id'] = currentTenantId;
      if (userId) headers['x-user-id'] = userId;
      if (cleanRole) headers['x-user-role'] = cleanRole;

      try {
        const { data: sessionData } = await supabase.auth.getSession();
        if (sessionData?.session?.access_token) {
          headers['authorization'] = `Bearer ${sessionData.session.access_token}`;
        }
      } catch (_) {}

      const targetInboxParam = selectedInboxId !== 'all' && selectedInboxId !== 'none' ? selectedInboxId : 'all';
      const queryParams = userId ? `&userId=${encodeURIComponent(userId)}&role=${encodeURIComponent(cleanRole)}` : '';

      const res = await fetch(
        `/api/v1/chat/conversations?tenantId=${encodeURIComponent(currentTenantId || tenantId || 'default')}&inboxId=${encodeURIComponent(targetInboxParam)}&limit=100${queryParams}`,
        {
          headers,
          ...(controller ? { signal: controller.signal } : {}),
        }
      );

      const normalizeConvRecord = (raw: any) => {
        let c = { ...raw };
        const extractedHandoffUser = extractAssignedIdFromHandoff(c.bot_handoff_reason);
        if (!c.assigned_user_id && extractedHandoffUser) {
          c.assigned_user_id = extractedHandoffUser;
          c.assigned_to = extractedHandoffUser;
        }
        const lock = optimisticLockRef.current[c.id];
        if (lock && Date.now() < lock.until) {
          c = { ...c, ...lock.patch };
        } else if (lock) {
          delete optimisticLockRef.current[c.id];
        }

        const effectiveAssignedId = extractAssignedIdFromConv(c);
        if (effectiveAssignedId) {
          c.assigned_user_id = effectiveAssignedId;
          c.assigned_to = c.assigned_to || effectiveAssignedId;
          const mappedAgentName =
            agentNamesMapRef.current.get(effectiveAssignedId.toLowerCase()) || null;
          if (
            mappedAgentName &&
            (!c.assigned_user_name || isGenericPlaceholderAgentName(c.assigned_user_name))
          ) {
            c.assigned_user_name = mappedAgentName;
          } else if (isGenericPlaceholderAgentName(c.assigned_user_name)) {
            c.assigned_user_name = mappedAgentName || null;
          }
        }

        const isClosed = c.status === 'CLOSED' || c.status === 'finalizado' || c.kanban_stage === 'finalizado' || c.kanban_stage === 'CLOSED';
        const isHuman = !isClosed && (
          c.is_human_controlled === true ||
          Boolean(c.assigned_user_id) ||
          Boolean(c.assigned_to) ||
          c.status === 'human_takeover' ||
          c.status === 'HUMAN'
        );
        const isWaitingRouting = !isClosed && c.status === 'waiting_routing';
        let stage = c.kanban_stage || c.stage;
        if (isClosed) {
          stage = 'finalizado';
        } else if (isWaitingRouting) {
          stage = 'waiting_routing';
        } else if (!stage) {
          if (c.status === 'PENDING' || c.status === 'WAITING' || c.bot_handoff_reason === 'STORE_REDIRECT') stage = 'aguardando_pagamento';
          else if (c.status === 'saiu_entrega' || c.status === 'delivery') stage = 'saiu_entrega';
          else if (isHuman) stage = 'em_atendimento';
          else if (c.is_bot_active !== false) stage = 'ia_atendendo';
          else stage = 'novos_triagem';
        }
        const suppressedUnread = shouldSuppressUnreadFromPolling(
          String(c.id),
          c.last_message_at
        );
        return {
          ...c,
          unread_count: suppressedUnread ? 0 : (Number(c.unread_count) || 0),
          contact: c.contact || { name: 'Cliente sem nome', phone_number: '' },
          is_human_controlled: isHuman,
          is_bot_active: !isClosed && !isHuman && !isWaitingRouting && c.is_bot_active !== false,
          kanban_stage: stage,
          stage: stage
        };
      };

      const syncSelectedConversationSafely = (list: any[]) => {
        if (userClosedChatRef.current || !selectedChatIdRef.current) {
          return;
        }
        setSelectedConversation((prev: any) => {
          if (!prev || userClosedChatRef.current || !selectedChatIdRef.current) return null;
          const fresh = list.find((c: any) => c.id === prev.id);
          if (!fresh) return prev;
          return {
            ...prev,
            ...fresh,
            labels: Array.isArray(fresh.labels) && fresh.labels.length > 0 ? fresh.labels : (prev.labels || [])
          };
        });
      };

      if (res.ok) {
        const json = await res.json();
        if (json.data && Array.isArray(json.data)) {
          const list = filterOutRecentlyDeletedConversations(json.data.map(normalizeConvRecord));

          if (list.length > 0) {
            setConversations((prev) => {
              const activeId = selectedChatIdRef.current;
              if (
                activeId &&
                !userClosedChatRef.current &&
                !deletedConversationIdsRef.current.has(String(activeId)) &&
                !list.some((c: any) => String(c.id) === String(activeId))
              ) {
                const pinnedFromPrev = prev.find((c: any) => String(c.id) === String(activeId));
                if (pinnedFromPrev) {
                  return [pinnedFromPrev, ...list];
                }
              }
              return list;
            });
            syncSelectedConversationSafely(list);
            try {
              localStorage.setItem(`chat_conversations_${currentTenantId || tenantId}`, JSON.stringify(list));
            } catch (_) {}
          } else {
            if (!isOperador || inboxes.length > 0) {
              setConversations((prev) => {
                const activeId = selectedChatIdRef.current;
                if (
                  activeId &&
                  !userClosedChatRef.current &&
                  !deletedConversationIdsRef.current.has(String(activeId))
                ) {
                  const pinnedFromPrev = prev.find((c: any) => String(c.id) === String(activeId));
                  if (pinnedFromPrev) return [pinnedFromPrev];
                }
                return [];
              });
              try {
                localStorage.setItem(`chat_conversations_${currentTenantId || tenantId}`, JSON.stringify([]));
              } catch (_) {}
            }
          }
          return;
        }
      }

      if (isOperador) {
        const saved = localStorage.getItem(`chat_conversations_${currentTenantId || tenantId}`);
        if (saved) {
          try {
            setConversations(
              filterOutRecentlyDeletedConversations(JSON.parse(saved).map(normalizeConvRecord))
            );
          } catch (_) {}
        }
        return;
      }

      let { data, error } = await supabase
        .from('chat_conversations')
        .select('id, store_id, contact_id, inbox_id, team_id, assigned_user_id, is_human_controlled, status, kanban_stage, last_message_at, last_message_content, unread_count, is_bot_active, bot_handoff_reason, created_at, updated_at, first_human_response_at, last_customer_message_at, last_agent_message_at, reengaged_at, contact:chat_contacts(name, phone_number)')
        .eq('store_id', currentTenantId || tenantId)
        .order('last_message_at', { ascending: false })
        .limit(100);

      if (error) {
        const legacyFallback = await supabase
          .from('chat_conversations')
          .select('id, store_id, contact_id, inbox_id, team_id, assigned_user_id, is_human_controlled, status, kanban_stage, last_message_at, last_message_content, unread_count, is_bot_active, bot_handoff_reason, created_at, updated_at, contact:chat_contacts(name, phone_number)')
          .eq('store_id', currentTenantId || tenantId)
          .order('last_message_at', { ascending: false })
          .limit(100);
        data = legacyFallback.data as any;
        error = legacyFallback.error;
      }

      if (!error && data && data.length > 0) {
        const list = filterOutRecentlyDeletedConversations(data.map(normalizeConvRecord));
        setConversations(list);
        syncSelectedConversationSafely(list);
      } else {
        const saved = localStorage.getItem(`chat_conversations_${currentTenantId || tenantId}`);
        if (saved) {
          try {
            const list = filterOutRecentlyDeletedConversations(
              JSON.parse(saved).map(normalizeConvRecord)
            );
            setConversations(list);
            syncSelectedConversationSafely(list);
          } catch (_) {}
        }
      }
    } catch (e: any) {
      if (e?.name !== 'AbortError') {
        console.warn("Error fetching conversations", e);
      }
    } finally {
      if (timeoutId) clearTimeout(timeoutId);
      if (conversationsAbortRef.current === controller) {
        conversationsAbortRef.current = null;
      }
      isFetchingConversationsRef.current = false;
    }
  };

  const mergeWithPendingLocalMessages = (conversationId: string, serverMessages: any[]) => {
    const cleanServer = deduplicateChatMessages(serverMessages);
    const locals = pendingLocalMessagesRef.current[conversationId] || [];
    if (locals.length === 0) return cleanServer;
    const serverIds = new Set(cleanServer.map(m => m.id).filter(Boolean));
    const serverRemoteIds = new Set(cleanServer.map(m => getExternalMsgId(m)).filter((v): v is string => v !== null));
    const survivingLocals = locals.filter((m) => {
      if (m.id && serverIds.has(m.id)) return false;
      const ext = getExternalMsgId(m);
      if (ext !== null && serverRemoteIds.has(ext)) return false;
      return true;
    });
    pendingLocalMessagesRef.current[conversationId] = survivingLocals;
    return deduplicateChatMessages([...cleanServer, ...survivingLocals]);
  };

  const upsertPendingLocalMessage = (conversationId: string, msg: any) => {
    const current = pendingLocalMessagesRef.current[conversationId] || [];
    const exists = current.some(m => m.id === msg.id);
    pendingLocalMessagesRef.current[conversationId] = exists
      ? current.map(m => (m.id === msg.id ? msg : m))
      : [...current, msg];
  };

  const removePendingLocalMessage = (conversationId: string, tempId: string) => {
    const current = pendingLocalMessagesRef.current[conversationId] || [];
    pendingLocalMessagesRef.current[conversationId] = current.filter(m => m.id !== tempId);
  };

  const markConversationAsRead = async (
    conversationId: string,
    lastMessageAt?: string | null
  ) => {
    const cleanConvId = String(conversationId || '').trim();
    if (!cleanConvId || userClosedChatRef.current) return;
    if (typeof document !== 'undefined' && document.visibilityState !== 'visible') return;

    const normLastMsgAt = lastMessageAt ? String(lastMessageAt).trim() : null;
    const dedupKey = `${cleanConvId}|${normLastMsgAt || 'initial'}`;

    // Atualização otimista imediata no estado local + proteção contra polling restaurar badge antigo
    lastReadAckRef.current.set(cleanConvId, {
      readAtMs: Date.now(),
      lastMessageAt: normLastMsgAt,
    });
    setConversations((prev) =>
      prev.map((c) =>
        String(c.id) === cleanConvId && Number(c.unread_count || 0) !== 0
          ? { ...c, unread_count: 0 }
          : c
      )
    );
    setSelectedConversation((prev: any) =>
      prev && String(prev.id) === cleanConvId && Number(prev.unread_count || 0) !== 0
        ? { ...prev, unread_count: 0 }
        : prev
    );

    // Guarda de deduplicação: nunca dispara POST /read em loop para o mesmo (conversationId, last_message_at)
    if (
      lastReadSentKeyRef.current.get(cleanConvId) === dedupKey ||
      readRequestInFlightRef.current.has(dedupKey)
    ) {
      return;
    }

    lastReadSentKeyRef.current.set(cleanConvId, dedupKey);
    readRequestInFlightRef.current.add(dedupKey);

    try {
      const currentTenantId =
        tenantId ||
        localUser?.tenant_id ||
        currentUser?.tenant_id ||
        localStorage.getItem('ff_tenant_id') ||
        localStorage.getItem('farmaflow_current_tenant_id') ||
        '';
      const headers: Record<string, string> = {
        'Content-Type': 'application/json',
      };
      if (currentTenantId) headers['x-tenant-id'] = currentTenantId;
      if (userId) headers['x-user-id'] = userId;
      if (cleanRole) headers['x-user-role'] = cleanRole;

      try {
        const { data: sessionData } = await supabase.auth.getSession();
        if (sessionData?.session?.access_token) {
          headers['authorization'] = `Bearer ${sessionData.session.access_token}`;
        }
      } catch (_) {}

      const res = await fetch(
        `/api/v1/chat/conversations/${encodeURIComponent(cleanConvId)}/read`,
        {
          method: 'POST',
          headers,
          body: JSON.stringify({
            storeId: currentTenantId || tenantId || 'default',
            tenantId: currentTenantId || tenantId || 'default',
            userId: userId || undefined,
            role: cleanRole || undefined,
            lastMessageAt: normLastMsgAt || undefined,
          }),
          cache: 'no-store',
        }
      );

      if (!res.ok) {
        if (lastReadSentKeyRef.current.get(cleanConvId) === dedupKey) {
          lastReadSentKeyRef.current.delete(cleanConvId);
        }
      } else {
        lastReadAckRef.current.set(cleanConvId, {
          readAtMs: Date.now(),
          lastMessageAt: normLastMsgAt,
        });
      }
    } catch (_) {
      if (lastReadSentKeyRef.current.get(cleanConvId) === dedupKey) {
        lastReadSentKeyRef.current.delete(cleanConvId);
      }
    } finally {
      readRequestInFlightRef.current.delete(dedupKey);
    }
  };

  const fetchMessages = async (
    conversationId: string,
    opts: { background?: boolean; incremental?: boolean } = {}
  ) => {
    const cleanConvId = String(conversationId || '').trim();
    if (!cleanConvId) return;

    const isBackground = Boolean(opts.background);
    const isIncrementalRequested = Boolean(opts.incremental);

    // Trava inFlight obrigatória sem perder mensagens: marca pendingMessageSyncRef para rodar 1 sync no finally
    if (isBackground && isFetchingMessagesRef.current) {
      pendingMessageSyncRef.current = true;
      return;
    }

    const reqId = isBackground
      ? latestRequestIdRef.current
      : ++latestRequestIdRef.current;

    const isStale = () =>
      userClosedChatRef.current ||
      selectedChatIdRef.current !== cleanConvId ||
      (!isBackground && latestRequestIdRef.current !== reqId);

    if (!isBackground) {
      setMessagesFetchError(null);
    }

    // Exibe cache imediatamente se disponível para nunca bloquear a tela com skeleton
    const cachedNow = messagesCacheRef.current.get(cleanConvId);
    if (cachedNow && cachedNow.length > 0) {
      if (!isBackground) {
        setMessages(mergeWithPendingLocalMessages(cleanConvId, cachedNow));
        setIsLoadingMessages(false);
      }
    } else if (!isBackground) {
      setIsLoadingMessages(true);
    }

    let controller: AbortController | null = null;
    let timeoutId: ReturnType<typeof setTimeout> | null = null;
    let didTimeout = false;

    if (typeof AbortController !== 'undefined') {
      if (!isBackground && messagesAbortRef.current) {
        try { messagesAbortRef.current.abort(); } catch (_) {}
      }
      controller = new AbortController();
      if (!isBackground) {
        messagesAbortRef.current = controller;
      }
      timeoutId = setTimeout(() => {
        didTimeout = true;
        try { controller?.abort(); } catch (_) {}
      }, 10000);
    }

    isFetchingMessagesRef.current = true;

    try {
      const currentTenantId = tenantId || localUser?.tenant_id || currentUser?.tenant_id || localStorage.getItem('ff_tenant_id') || localStorage.getItem('farmaflow_current_tenant_id') || '';
      const headers: Record<string, string> = {};
      if (currentTenantId) headers['x-tenant-id'] = currentTenantId;
      if (userId) headers['x-user-id'] = userId;
      if (cleanRole) headers['x-user-role'] = cleanRole;

      try {
        const { data: sessionData } = await supabase.auth.getSession();
        if (sessionData?.session?.access_token) {
          headers['authorization'] = `Bearer ${sessionData.session.access_token}`;
        }
      } catch (_) {}

      const isTabVisible =
        typeof document === 'undefined' || document.visibilityState === 'visible';
      const shouldPassMarkRead =
        isTabVisible &&
        !userClosedChatRef.current &&
        selectedChatIdRef.current === cleanConvId;

      // Sync incremental leve com janela de segurança de 2s para não perder mensagens por clock skew
      let afterQueryParam = '';
      let usedIncremental = false;
      if (isIncrementalRequested && cachedNow && cachedNow.length > 0 && lastLoadedMessageAtRef.current) {
        const baseMs = parseTimestampMs(lastLoadedMessageAtRef.current);
        if (baseMs > 0) {
          const safeAfterIso = new Date(Math.max(0, baseMs - 2000)).toISOString();
          afterQueryParam = `&after=${encodeURIComponent(safeAfterIso)}`;
          usedIncremental = true;
        }
      }

      const queryParams = [
        `limit=80`,
        `tenantId=${encodeURIComponent(currentTenantId || tenantId || 'default')}`,
        userId ? `userId=${encodeURIComponent(userId)}` : '',
        cleanRole ? `role=${encodeURIComponent(cleanRole)}` : '',
        shouldPassMarkRead ? `markRead=true` : '',
      ]
        .filter(Boolean)
        .join('&');

      const res = await fetch(
        `/api/v1/chat/conversations/${encodeURIComponent(cleanConvId)}/messages?${queryParams}${afterQueryParam}`,
        {
          headers,
          cache: 'no-store',
          ...(controller ? { signal: controller.signal } : {}),
        }
      );
      if (isStale()) return;

      if (res.ok) {
        const json = await res.json();
        if (isStale()) return;
        if (Array.isArray(json?.data)) {
          const existingList = messagesCacheRef.current.get(cleanConvId) || [];
          const combinedServer =
            usedIncremental || json?.incremental === true
              ? deduplicateChatMessages([...existingList, ...json.data])
              : deduplicateChatMessages(
                  existingList.length > 0 ? [...existingList, ...json.data] : json.data
                );

          messagesCacheRef.current.set(cleanConvId, combinedServer);
          setMessagesFetchError(null);
          const mergedForUi = mergeWithPendingLocalMessages(cleanConvId, combinedServer);
          const latestMeta = extractLatestMessageMeta(mergedForUi);
          if (latestMeta.latestAt) {
            lastLoadedMessageAtRef.current = latestMeta.latestAt;
            lastLoadedMessageContentRef.current = latestMeta.latestContent;
          }
          setMessages(mergedForUi);

          // Momento 2: após sincronizar mensagens com a conversa aberta e aba visível, garante badge zerado
          if (shouldPassMarkRead) {
            void markConversationAsReadRef.current(
              cleanConvId,
              latestMeta.latestAt || lastLoadedMessageAtRef.current
            );
          }
          return;
        }
      }

      if (controller?.signal.aborted) {
        throw new DOMException('Aborted', 'AbortError');
      }

      // Fallback leve sem media_url (nunca puxa blobs Base64 gigantes direto do Postgres para o navegador)
      const { data, error } = await supabase
        .from('chat_messages')
        .select('id, conversation_id, sender_type, sender_id, content, media_type, is_private, message_ack, reaction, reactions, remote_id, is_deleted, created_at')
        .eq('conversation_id', cleanConvId)
        .order('created_at', { ascending: false })
        .limit(80);

      if (isStale()) return;

      if (error) {
        console.error('[ChatCentral] Erro ao consultar chat_messages no Supabase:', error.message, error);
        if (!isBackground && (!cachedNow || cachedNow.length === 0)) {
          setMessagesFetchError('Não foi possível carregar as mensagens desta conversa. Verifique sua conexão e tente novamente.');
        }
      } else if (data) {
        if (isOperador && allowedInboxIds.length > 0) {
          const conv = conversations.find(c => c.id === cleanConvId);
          const assignedToMe = conv ? isConversationAssignedToIdentifiers(conv, operatorIdentifiers) : false;
          if (conv && !assignedToMe && conv.inbox_id && !allowedInboxIds.includes(conv.inbox_id)) {
            setMessages([]);
            return;
          }
        }
        const chronological = [...data].reverse();
        const formatted = deduplicateChatMessages(chronological.map((row: any) => {
          const { realReactions, quotedFromReactions } = splitMsgReactions(row.reactions);
          const parsedReactions =
            realReactions.length > 0
              ? realReactions
              : (row.reaction ? [{ emoji: row.reaction, created_at: row.created_at }] : []);
          const rowDeleted = Boolean(
            row.is_deleted === true ||
            row.content === '🚫 Mensagem apagada' ||
            row.content === '🚫 Nota interna apagada'
          );
          const resolvedQuoted = rowDeleted ? null : (extractQuotedFromMsg(row) || quotedFromReactions);
          const rawType = String(row.media_type || row.mediaType || 'text').toLowerCase();
          const isMediaRow = !rowDeleted && rawType !== 'text';
          const onDemandUrl = isMediaRow && row.id
            ? `/api/v1/chat/messages/${encodeURIComponent(String(row.id))}/media?tenantId=${encodeURIComponent(currentTenantId || tenantId || 'default')}${userId ? `&userId=${encodeURIComponent(userId)}` : ''}${cleanRole ? `&role=${encodeURIComponent(cleanRole)}` : ''}`
            : undefined;
          return {
            ...row,
            is_deleted: rowDeleted,
            content: rowDeleted ? (row.is_private ? '🚫 Nota interna apagada' : '🚫 Mensagem apagada') : row.content,
            media_url: rowDeleted ? undefined : (row.media_url || row.mediaUrl || onDemandUrl),
            mediaUrl: rowDeleted ? undefined : (row.mediaUrl || row.media_url || onDemandUrl),
            media_type: rowDeleted ? 'text' : (row.media_type || row.mediaType || 'text'),
            mediaType: rowDeleted ? 'text' : (row.mediaType || row.media_type || 'text'),
            reaction: rowDeleted ? null : (row.reaction || (parsedReactions.length > 0 ? parsedReactions[parsedReactions.length - 1].emoji : null)),
            reactions: rowDeleted ? [] : parsedReactions,
            ...(resolvedQuoted
              ? {
                  quoted: resolvedQuoted,
                  metadata: {
                    ...(row.metadata && typeof row.metadata === 'object' ? row.metadata : {}),
                    quoted: resolvedQuoted,
                  },
                }
              : {}),
          };
        }));
        if (isStale()) return;
        const existingFallback = messagesCacheRef.current.get(cleanConvId) || [];
        const combinedFallback = deduplicateChatMessages([...existingFallback, ...formatted]);
        messagesCacheRef.current.set(cleanConvId, combinedFallback);
        setMessagesFetchError(null);
        const mergedFallbackUi = mergeWithPendingLocalMessages(cleanConvId, combinedFallback);
        const latestMeta = extractLatestMessageMeta(mergedFallbackUi);
        if (latestMeta.latestAt) {
          lastLoadedMessageAtRef.current = latestMeta.latestAt;
          lastLoadedMessageContentRef.current = latestMeta.latestContent;
        }
        setMessages(mergedFallbackUi);
        if (shouldPassMarkRead) {
          void markConversationAsReadRef.current(
            cleanConvId,
            latestMeta.latestAt || lastLoadedMessageAtRef.current
          );
        }
      }
    } catch (e: any) {
      if (isStale()) return;
      if (e?.name === 'AbortError') {
        if (didTimeout && !isBackground && (!cachedNow || cachedNow.length === 0)) {
          setMessagesFetchError('O carregamento das mensagens excedeu o tempo limite. Clique abaixo para tentar novamente.');
        }
      } else {
        console.warn("Error fetching messages", e);
        if (!isBackground && (!cachedNow || cachedNow.length === 0)) {
          setMessagesFetchError('Falha ao carregar o histórico de mensagens desta conversa.');
        }
      }
    } finally {
      if (timeoutId) clearTimeout(timeoutId);
      if (messagesAbortRef.current === controller) {
        messagesAbortRef.current = null;
      }
      isFetchingMessagesRef.current = false;
      if (
        userClosedChatRef.current ||
        !selectedChatIdRef.current ||
        (selectedChatIdRef.current === cleanConvId && latestRequestIdRef.current === reqId)
      ) {
        setIsLoadingMessages(false);
      }

      // Se chegou novo evento enquanto uma busca estava em voo, executa 1 sync complementar imediatamente
      if (
        pendingMessageSyncRef.current &&
        !userClosedChatRef.current &&
        selectedChatIdRef.current === cleanConvId
      ) {
        pendingMessageSyncRef.current = false;
        setTimeout(() => {
          if (!userClosedChatRef.current && selectedChatIdRef.current === cleanConvId) {
            void fetchMessagesRef.current(cleanConvId, { background: true, incremental: true });
          }
        }, 60);
      }
    }
  };

  fetchConversationsRef.current = fetchConversations;
  fetchMessagesRef.current = fetchMessages;
  markConversationAsReadRef.current = markConversationAsRead;

  const dispatchChatSendRequest = async (
    targetMsg: any,
    opts?: { suppressErrorToast?: boolean }
  ): Promise<boolean> => {
    const convId = targetMsg.conversation_id;
    const isMedia = Boolean(targetMsg.media_url || targetMsg.mediaUrl);
    const currentTenantId = tenantId || localUser?.tenant_id || currentUser?.tenant_id || localStorage.getItem('ff_tenant_id') || localStorage.getItem('farmaflow_current_tenant_id') || 'default';

    try {
      const headers: Record<string, string> = {
        'Content-Type': 'application/json',
        'x-tenant-id': currentTenantId
      };
      if (effectiveUserId || userId) headers['x-user-id'] = effectiveUserId || userId;
      if (cleanRole) headers['x-user-role'] = cleanRole;

      try {
        const { data: sessionData } = await supabase.auth.getSession();
        if (sessionData?.session?.access_token) {
          headers['authorization'] = `Bearer ${sessionData.session.access_token}`;
        }
      } catch (_) {}

      const res = await fetch('/api/v1/chat/send', {
        method: 'POST',
        headers,
        body: JSON.stringify({
          conversation_id: convId,
          storeId: currentTenantId,
          tenantId: currentTenantId,
          content: targetMsg.content,
          is_private: Boolean(targetMsg.is_private),
          sender_type: 'USER',
          userId: effectiveUserId || userId,
          role: cleanRole,
          ...(targetMsg.reengage ? { reengage: true } : {}),
          ...(targetMsg.quoted ? { quoted: targetMsg.quoted } : {}),
          ...(isMedia
            ? {
                media_url: targetMsg.media_url || targetMsg.mediaUrl,
                mediaUrl: targetMsg.media_url || targetMsg.mediaUrl,
                media_type: targetMsg.media_type || targetMsg.type,
                type: targetMsg.media_type || targetMsg.type,
                ...(targetMsg.fileName || targetMsg.file_name
                  ? {
                      fileName: targetMsg.fileName || targetMsg.file_name,
                      file_name: targetMsg.fileName || targetMsg.file_name,
                    }
                  : {}),
              }
            : {})
        })
      });

      let json: any = null;
      try {
        json = await res.json();
      } catch (_) {
        json = null;
      }

      const hasValidSavedId = Boolean(json?.data?.id && !String(json.data.id).startsWith('temp_'));
      if (res.ok && hasValidSavedId) {
        removePendingLocalMessage(convId, targetMsg.id);
        const confirmedMsg = isMedia
          ? {
              ...json.data,
              mediaUrl: json.data.mediaUrl || json.data.media_url || targetMsg.mediaUrl,
              media_url: json.data.media_url || json.data.mediaUrl || targetMsg.media_url,
              type: json.data.type || json.data.media_type || targetMsg.type,
              media_type: json.data.media_type || json.data.type || targetMsg.media_type,
              fileName: json.data.fileName || json.data.file_name || targetMsg.fileName || targetMsg.file_name,
              file_name: json.data.file_name || json.data.fileName || targetMsg.file_name || targetMsg.fileName,
              fileSize: json.data.fileSize || targetMsg.fileSize,
              ...(targetMsg.quoted && !json.data.quoted ? { quoted: targetMsg.quoted } : {}),
              localStatus: 'sent'
            }
          : {
              ...json.data,
              ...(targetMsg.quoted && !json.data.quoted ? { quoted: targetMsg.quoted } : {}),
              localStatus: 'sent'
            };

        const confirmedExtId = getExternalMsgId(confirmedMsg);
        const cachedMsgs = messagesCacheRef.current.get(convId);
        if (cachedMsgs) {
          const replaced = cachedMsgs.some(
            m => m.id === targetMsg.id || m.id === confirmedMsg.id || (confirmedExtId && getExternalMsgId(m) === confirmedExtId)
          )
            ? cachedMsgs.map(m =>
                m.id === targetMsg.id || m.id === confirmedMsg.id || (confirmedExtId && getExternalMsgId(m) === confirmedExtId)
                  ? { ...m, ...confirmedMsg }
                  : m
              )
            : [...cachedMsgs, confirmedMsg];
          messagesCacheRef.current.set(convId, deduplicateChatMessages(replaced));
        }

        if (selectedChatIdRef.current === convId && !userClosedChatRef.current) {
          setMessages(prev => {
            const alreadyExists = prev.some(
              m => m.id === confirmedMsg.id || (confirmedExtId && getExternalMsgId(m) === confirmedExtId)
            );
            if (alreadyExists) {
              const updated = prev
                .filter(m => m.id !== targetMsg.id)
                .map(m =>
                  m.id === confirmedMsg.id || (confirmedExtId && getExternalMsgId(m) === confirmedExtId)
                    ? { ...m, ...confirmedMsg }
                    : m
                );
              return deduplicateChatMessages(updated);
            }
            const hasTemp = prev.some(m => m.id === targetMsg.id);
            const nextList = hasTemp
              ? prev.map(m => (m.id === targetMsg.id ? confirmedMsg : m))
              : [...prev, confirmedMsg];
            return deduplicateChatMessages(nextList);
          });
        }

        const sentAtIso =
          json?.conversation?.last_agent_message_at ||
          json?.data?.created_at ||
          new Date().toISOString();
        if (!targetMsg.is_private) {
          lastReadAckRef.current.set(String(convId), {
            readAtMs: Date.now(),
            lastMessageAt: sentAtIso,
          });
          lastReadSentKeyRef.current.set(String(convId), `${convId}|${sentAtIso}`);
        }
        const sentConvPatch: Record<string, any> = {
          last_message_content: targetMsg.content,
          last_message_at: sentAtIso,
          assigned_user_id: json?.conversation?.assigned_user_id || effectiveUserId,
          assigned_user_name: json?.conversation?.assigned_user_name,
          assigned_at: json?.conversation?.assigned_at,
          is_human_controlled: true,
          is_bot_active: false,
          status: 'human_takeover',
          kanban_stage: 'em_atendimento',
          ...(!targetMsg.is_private
            ? {
                unread_count: 0,
                first_human_response_at:
                  json?.conversation?.first_human_response_at || sentAtIso,
                last_agent_message_at: sentAtIso,
                ...(targetMsg.reengage || json?.conversation?.reengaged_at
                  ? { reengaged_at: json?.conversation?.reengaged_at || sentAtIso }
                  : {}),
              }
            : {}),
        };

        setSelectedConversation((prev: any) =>
          prev && prev.id === convId
            ? {
                ...prev,
                ...sentConvPatch,
                assigned_user_id: sentConvPatch.assigned_user_id || prev.assigned_user_id,
                assigned_user_name: sentConvPatch.assigned_user_name || prev.assigned_user_name,
                assigned_at: sentConvPatch.assigned_at || prev.assigned_at,
                first_human_response_at:
                  prev.first_human_response_at || sentConvPatch.first_human_response_at,
              }
            : prev
        );
        setConversations((prev) =>
          prev.map((c) =>
            c.id === convId
              ? {
                  ...c,
                  ...sentConvPatch,
                  assigned_user_id: sentConvPatch.assigned_user_id || c.assigned_user_id,
                  assigned_user_name: sentConvPatch.assigned_user_name || c.assigned_user_name,
                  assigned_at: sentConvPatch.assigned_at || c.assigned_at,
                  first_human_response_at:
                    c.first_human_response_at || sentConvPatch.first_human_response_at,
                }
              : c
          )
        );
        setPendingReengageConvId((prevId) => (prevId === convId ? null : prevId));
        fetchConversations();
        return true;
      }

      // 409 Conflict: conversa pertence a outro colaborador -> alterna UI imediatamente para Modo Leitura (Estado C)
      if (res.status === 409) {
        removePendingLocalMessage(convId, targetMsg.id);
        setMessages((prev) => prev.filter((m) => m.id !== targetMsg.id));
        const cachedMsgs = messagesCacheRef.current.get(convId);
        if (cachedMsgs) {
          messagesCacheRef.current.set(convId, cachedMsgs.filter((m) => m.id !== targetMsg.id));
        }

        if (json?.assignedUserId || json?.assignedUserName) {
          const conflictPatch = {
            assigned_user_id: json.assignedUserId ?? null,
            assigned_to: json.assignedUserId ?? null,
            assigned_user_name: json.assignedUserName ?? 'Outro colaborador',
            assigned_at: json.assignedAt ?? new Date().toISOString(),
            is_human_controlled: true,
            is_bot_active: false,
          };
          delete optimisticLockRef.current[convId];
          setSelectedConversation((prev: any) =>
            prev && prev.id === convId ? { ...prev, ...conflictPatch } : prev
          );
          setConversations((prev) =>
            prev.map((c) => (c.id === convId ? { ...c, ...conflictPatch } : c))
          );
        }

        const conflictMsg =
          json?.error ||
          `Atendimento em andamento com ${json?.assignedUserName || 'outro colaborador'}. Puxe o atendimento para responder.`;
        if (!opts?.suppressErrorToast) {
          toast.error(conflictMsg);
        }
        return false;
      }

      const serverError =
        json?.error ||
        json?.message ||
        `Falha ao enviar mensagem pelo WhatsApp (HTTP ${res.status}).`;

      const failedMsg = {
        ...targetMsg,
        localStatus: 'failed',
        errorMessage: serverError
      };
      upsertPendingLocalMessage(convId, failedMsg);
      setMessages(prev => prev.map(m => (m.id === targetMsg.id ? failedMsg : m)));
      if (!opts?.suppressErrorToast) {
        toast.error(serverError);
      }
      return false;
    } catch (err: any) {
      const networkError =
        err?.message || 'Erro de conexão com o servidor ao enviar a mensagem.';
      const failedMsg = {
        ...targetMsg,
        localStatus: 'failed',
        errorMessage: networkError
      };
      upsertPendingLocalMessage(convId, failedMsg);
      setMessages(prev => prev.map(m => (m.id === targetMsg.id ? failedMsg : m)));
      if (!opts?.suppressErrorToast) {
        toast.error(networkError);
      }
      return false;
    }
  };

  const getChatAuthHeaders = async (): Promise<Record<string, string>> => {
    const currentTenantId =
      tenantId ||
      localUser?.tenant_id ||
      currentUser?.tenant_id ||
      localStorage.getItem('ff_tenant_id') ||
      localStorage.getItem('farmaflow_current_tenant_id') ||
      'default';
    const headers: Record<string, string> = {
      'x-tenant-id': currentTenantId,
    };
    if (effectiveUserId || userId) headers['x-user-id'] = effectiveUserId || userId;
    if (cleanRole) headers['x-user-role'] = cleanRole;
    try {
      const { data: sessionData } = await supabase.auth.getSession();
      if (sessionData?.session?.access_token) {
        headers['authorization'] = `Bearer ${sessionData.session.access_token}`;
      }
    } catch (_) {}
    return headers;
  };

  const activeDraft: ChatOrderDraft = useMemo(() => {
    const convId = selectedConversation?.id ? String(selectedConversation.id) : '';
    if (convId && orderDraftsByConv[convId]) {
      return orderDraftsByConv[convId];
    }
    return createEmptyChatOrderDraft(
      selectedConversation?.contact?.name || '',
      selectedConversation?.contact?.phone_number || ''
    );
  }, [
    orderDraftsByConv,
    selectedConversation?.id,
    selectedConversation?.contact?.name,
    selectedConversation?.contact?.phone_number,
  ]);

  const activeCartCount = useMemo(
    () => activeDraft.items.reduce((sum, item) => sum + item.quantity, 0),
    [activeDraft.items]
  );

  const updateActiveDraft = (updater: (prev: ChatOrderDraft) => ChatOrderDraft) => {
    const convId = selectedConversation?.id ? String(selectedConversation.id) : '';
    if (!convId) return;
    setOrderDraftsByConv((prevMap) => {
      const base =
        prevMap[convId] ||
        createEmptyChatOrderDraft(
          selectedConversation?.contact?.name || '',
          selectedConversation?.contact?.phone_number || ''
        );
      return {
        ...prevMap,
        [convId]: updater(base),
      };
    });
  };

  const clearActiveDraft = () => {
    const convId = selectedConversation?.id ? String(selectedConversation.id) : '';
    if (!convId) return;
    setOrderDraftsByConv((prevMap) => {
      const next = { ...prevMap };
      delete next[convId];
      return next;
    });
  };

  const handleAddProductToChatCart = (product: ChatCatalogProduct) => {
    if (!selectedConversation?.id) {
      toast.error('Selecione uma conversa antes de montar um pedido.');
      return;
    }
    if (product.stock <= 0) {
      toast.error('Produto sem estoque disponível.');
      return;
    }
    updateActiveDraft((prev) => {
      const existing = prev.items.find((it) => it.product.id === product.id);
      if (existing) {
        if (existing.quantity >= product.stock) {
          toast.warning(`Estoque máximo disponível: ${product.stock} un.`);
          return prev;
        }
        return {
          ...prev,
          items: prev.items.map((it) =>
            it.product.id === product.id
              ? { ...it, product, quantity: it.quantity + 1 }
              : it
          ),
        };
      }
      return {
        ...prev,
        items: [...prev.items, { product, quantity: 1 }],
      };
    });
    toast.success(`${product.name} adicionado ao pedido!`);
  };

  const handleUpdateChatCartQty = (productId: string, delta: number) => {
    updateActiveDraft((prev) => ({
      ...prev,
      items: prev.items
        .map((it) => {
          if (it.product.id !== productId) return it;
          const nextQty = it.quantity + delta;
          if (nextQty <= 0) return null;
          if (nextQty > it.product.stock) {
            toast.warning(`Estoque máximo disponível: ${it.product.stock} un.`);
            return it;
          }
          return { ...it, quantity: nextQty };
        })
        .filter(Boolean) as any,
    }));
  };

  const formatCatalogProductMessage = (product: ChatCatalogProduct): string => {
    const fmtBRL = (v: number) => (Number(v) || 0).toFixed(2).replace('.', ',');
    const lines: string[] = [];
    lines.push(`*💊 ${product.name}*`);
    const meta = [product.presentation, product.active_principle, product.manufacturer]
      .filter(Boolean)
      .join(' • ');
    if (meta) {
      lines.push(`_${meta}_`);
    }
    if (product.compare_at_price && product.compare_at_price > product.effective_price) {
      lines.push(`~De R$ ${fmtBRL(product.compare_at_price)}~`);
      lines.push(`*🔥 Por R$ ${fmtBRL(product.effective_price)}*`);
    } else {
      lines.push(`*💰 R$ ${fmtBRL(product.effective_price)}*`);
    }
    if (product.promo_badge) {
      lines.push(`🏷️ *Oferta:* ${product.promo_badge}`);
    }
    if (product.requires_prescription) {
      lines.push(`⚠️ _Item sujeito à apresentação de receita médica._`);
    }
    return lines.join('\n').trim();
  };

  const handleSendCatalogPhotoAndPrice = async (product: ChatCatalogProduct) => {
    if (!selectedConversation?.id) {
      toast.error('Selecione uma conversa para enviar o produto.');
      return;
    }
    const convId = selectedConversation.id;
    const caption = formatCatalogProductMessage(product);
    const hasImg = Boolean(product.image && product.image.trim().length > 0);

    if (hasImg) {
      const safeImgName = sanitizeChatDownloadFilename(
        `${product.name || 'produto'}.jpg`,
        'produto.jpg'
      );
      const tempImgMsg = {
        id: `temp_cat_img_${Date.now()}_${Math.random().toString(36).slice(2, 6)}`,
        conversation_id: convId,
        sender_type: 'USER',
        content: caption,
        type: 'image',
        media_type: 'image',
        mediaUrl: product.image,
        media_url: product.image,
        fileName: safeImgName,
        file_name: safeImgName,
        is_private: false,
        localStatus: 'sending',
        created_at: new Date().toISOString(),
      };
      upsertPendingLocalMessage(convId, tempImgMsg);
      setMessages((prev) => [...prev, tempImgMsg]);

      const sentWithImg = await dispatchChatSendRequest(tempImgMsg);
      if (sentWithImg) {
        toast.success('Foto e preço enviados no chat!');
      }
      // Em caso de falha, mantém tempImgMsg com media_url/media_type preservados para "Tentar novamente" reenviar Foto + Preço
      return;
    }

    const tempTextMsg = {
      id: `temp_cat_txt_${Date.now()}_${Math.random().toString(36).slice(2, 6)}`,
      conversation_id: convId,
      sender_type: 'USER',
      content: caption,
      is_private: false,
      localStatus: 'sending',
      created_at: new Date().toISOString(),
    };
    upsertPendingLocalMessage(convId, tempTextMsg);
    setMessages((prev) => [...prev, tempTextMsg]);

    const sentText = await dispatchChatSendRequest(tempTextMsg);
    if (sentText) {
      toast.success('Ficha e preço enviados no chat!');
    }
  };

  const handleSendCatalogPriceText = async (product: ChatCatalogProduct) => {
    if (!selectedConversation?.id) {
      toast.error('Selecione uma conversa para enviar o preço.');
      return;
    }
    const convId = selectedConversation.id;
    const textBody = formatCatalogProductMessage(product);
    const tempTextMsg = {
      id: `temp_cat_txt_${Date.now()}_${Math.random().toString(36).slice(2, 6)}`,
      conversation_id: convId,
      sender_type: 'USER',
      content: textBody,
      is_private: false,
      localStatus: 'sending',
      created_at: new Date().toISOString(),
    };
    upsertPendingLocalMessage(convId, tempTextMsg);
    setMessages((prev) => [...prev, tempTextMsg]);

    const ok = await dispatchChatSendRequest(tempTextMsg);
    if (ok) {
      toast.success('Preço enviado no chat!');
    }
  };

  const buildQuotedPayloadFromMessage = (targetMsg: any): ChatQuotedInfo | null => {
    if (!targetMsg || isMsgDeleted(targetMsg) || targetMsg.is_private) return null;
    const rawType = String(targetMsg.media_type || targetMsg.type || 'text').toLowerCase();
    const cleanedText = parseEditedMessageContent(targetMsg.content).text.trim();
    const fileLabel = String(targetMsg.fileName || targetMsg.file_name || '').trim();
    const quotedType: ChatQuotedInfo['quotedType'] =
      rawType === 'image' || rawType === 'video' || rawType === 'audio' || rawType === 'document'
        ? rawType
        : 'text';
    const fallbackSnippet =
      quotedType === 'image'
        ? 'Imagem'
        : quotedType === 'video'
          ? 'Vídeo'
          : quotedType === 'audio'
            ? 'Áudio'
            : quotedType === 'document'
              ? fileLabel || 'Documento'
              : 'Mensagem';
    const quotedText = (cleanedText || fileLabel || fallbackSnippet).slice(0, 260);
    const isCustomerMsg = targetMsg.sender_type === 'CUSTOMER';
    const contactLabel =
      String(selectedConversation?.contact?.name || selectedConversation?.contact?.phone_number || 'Cliente').trim() ||
      'Cliente';
    const rawContactPhone = String(selectedConversation?.contact?.phone_number || '').replace(/\D/g, '');
    const remoteJid =
      selectedConversation?.contact?.whatsapp_jid ||
      (rawContactPhone ? `${rawContactPhone}@s.whatsapp.net` : null);
    const rawMedia = String(targetMsg.media_url || targetMsg.mediaUrl || '').trim();
    const safeThumb =
      quotedType === 'image' && (rawMedia.startsWith('http://') || rawMedia.startsWith('https://'))
        ? rawMedia
        : null;

    return {
      stanzaId: getExternalMsgId(targetMsg) || targetMsg.remote_id || null,
      remoteJid,
      fromMe: !isCustomerMsg,
      quotedType,
      quotedText,
      quotedAuthor: isCustomerMsg ? contactLabel : 'Você',
      ...(safeThumb ? { quotedImageUrl: safeThumb } : {}),
    };
  };

  const canEditMessage = (msg: any): boolean => {
    if (!msg || isMsgDeleted(msg) || msg.is_private || isTempClientMessage(msg)) return false;
    if (msg.sender_type === 'CUSTOMER' || msg.sender_type === 'SYSTEM') return false;
    const rawType = String(msg.media_type || msg.type || 'text').toLowerCase();
    if (rawType !== 'text' || msg.media_url || msg.mediaUrl) return false;
    const extId = getExternalMsgId(msg) || msg.remote_id;
    if (!extId) return false;
    const createdMs = new Date(msg.created_at).getTime();
    if (!Number.isFinite(createdMs) || Date.now() - createdMs > 15 * 60 * 1000) return false;
    return true;
  };

  const clearMessageSelection = () => {
    setSelectedMessageId(null);
    setDesktopContextMenu(null);
    setActiveReactionPickerMsgId(null);
    setExpandedEmojiPickerMsgId(null);
  };

  const cancelLongPressTimer = () => {
    if (longPressTimerRef.current !== null) {
      window.clearTimeout(longPressTimerRef.current);
      longPressTimerRef.current = null;
    }
    longPressTouchOriginRef.current = null;
  };

  const getMessageCapabilities = (msg: any): ChatMessageCapabilities => {
    const deleted = isMsgDeleted(msg);
    const isPrivateNoteMsg = Boolean(msg?.is_private);
    const parsedText = parseEditedMessageContent(msg?.content).text.trim();
    const mediaPlaceholderSet = new Set([
      '[imagem]',
      '[áudio]',
      '[audio]',
      '[vídeo]',
      '[video]',
      '[figurinha]',
      '[documento]',
    ]);
    const canCopyText =
      !deleted &&
      parsedText.length > 0 &&
      !mediaPlaceholderSet.has(parsedText.toLowerCase());

    const msgIdStr = String(msg?.id || '').trim();
    const rawType = String(msg?.media_type || msg?.type || msg?.mediaType || '').toLowerCase();
    const loadedUrl = msgIdStr ? onDemandMediaUrls[msgIdStr] : undefined;
    const directUrl = loadedUrl || msg?.mediaUrl || msg?.media_url || msg?.url || msg?.file_url;
    const hasMediaType =
      ['image', 'video', 'audio', 'document', 'sticker'].includes(rawType) ||
      Boolean(directUrl) ||
      mediaPlaceholderSet.has(parsedText.toLowerCase());
    const canDownloadMedia =
      !deleted &&
      hasMediaType &&
      (Boolean(directUrl) || (!isTempClientMessage(msg) && Boolean(msgIdStr)));

    return {
      canReact: !deleted && !isPrivateNoteMsg,
      canReply: !deleted && !isPrivateNoteMsg,
      canForward: !deleted && !isPrivateNoteMsg && !isTempClientMessage(msg),
      canCopyText,
      copyableText: canCopyText ? parsedText : '',
      canDownloadMedia,
      canEdit: canEditMessage(msg),
      canDelete: canDeleteMessage(msg),
      isPrivateNote: isPrivateNoteMsg,
      currentReaction: msg?.reaction || null,
    };
  };

  const handleSelectedMsgReply = (msg: any) => {
    clearMessageSelection();
    if (!selectedIsAssignedToMe) {
      toast.info('Assuma a conversa para responder esta mensagem.');
      return;
    }
    setReplyingToMessage(msg);
    setIsPrivateNote(false);
    setTimeout(() => messageTextareaRef.current?.focus(), 30);
  };

  const handleSelectedMsgForward = (msg: any) => {
    clearMessageSelection();
    setForwardModalMessage(msg);
  };

  const handleSelectedMsgEdit = (msg: any) => {
    clearMessageSelection();
    setEditingMessage(msg);
  };

  const handleSelectedMsgDelete = (msg: any) => {
    clearMessageSelection();
    handleOpenDeleteConfirm(msg);
  };

  const handleSelectedMsgReact = (msg: any, emoji: string) => {
    clearMessageSelection();
    void handleReactToMessage(msg, emoji);
  };

  const handleSelectedMsgCopy = async (msg: any) => {
    const { copyableText } = getMessageCapabilities(msg);
    clearMessageSelection();
    if (!copyableText) return;
    try {
      if (navigator.clipboard && typeof navigator.clipboard.writeText === 'function') {
        await navigator.clipboard.writeText(copyableText);
      } else {
        const tmp = document.createElement('textarea');
        tmp.value = copyableText;
        tmp.style.position = 'fixed';
        tmp.style.opacity = '0';
        document.body.appendChild(tmp);
        tmp.select();
        document.execCommand('copy');
        document.body.removeChild(tmp);
      }
      toast.success('Mensagem copiada');
    } catch {
      toast.error('Não foi possível copiar a mensagem.');
    }
  };

  const handleSelectedMsgDownloadMedia = (msg: any) => {
    const msgIdStr = String(msg?.id || '').trim();
    const loadedUrl = msgIdStr ? onDemandMediaUrls[msgIdStr] : undefined;
    const rawUrl = loadedUrl || msg?.mediaUrl || msg?.media_url || msg?.url || msg?.file_url || '';
    const rawType = String(msg?.media_type || msg?.type || msg?.mediaType || '').toLowerCase();
    const fallbackName =
      rawType === 'image'
        ? 'imagem.jpg'
        : rawType === 'sticker'
          ? 'figurinha.webp'
          : rawType === 'audio'
            ? 'audio.ogg'
            : rawType === 'video'
              ? 'video.mp4'
              : 'documento.pdf';
    const fileName = sanitizeChatDownloadFilename(
      msg?.fileName || msg?.file_name || fallbackName,
      fallbackName
    );
    clearMessageSelection();
    void handleDownloadChatMedia(msg, rawUrl, fileName);
  };

  const selectedMessageObj = useMemo(() => {
    if (!selectedMessageId) return null;
    const found = messages.find((m) => String(m?.id || '').trim() === selectedMessageId) || null;
    if (!found || isMsgDeleted(found)) return null;
    return found;
  }, [messages, selectedMessageId]);

  const desktopContextMenuMsgObj = useMemo(() => {
    if (!desktopContextMenu?.msgId) return null;
    const found =
      messages.find((m) => String(m?.id || '').trim() === desktopContextMenu.msgId) || null;
    if (!found || isMsgDeleted(found)) return null;
    return found;
  }, [messages, desktopContextMenu?.msgId]);

  const handleSendRecordedAudio = async (payload: RecordedAudioPayload) => {
    setIsRecordingAudio(false);
    if (!selectedConversation?.id) return;
    const convId = selectedConversation.id;
    const quotedPayload = !isPrivateNote && replyingToMessage ? buildQuotedPayloadFromMessage(replyingToMessage) : null;
    if (quotedPayload) {
      setReplyingToMessage(null);
    }

    const tempAudioMsg = {
      id: `temp_audio_${Date.now()}_${Math.random().toString(36).slice(2, 6)}`,
      conversation_id: convId,
      sender_type: 'USER',
      content: '[Áudio]',
      type: 'audio',
      media_type: 'audio',
      mediaUrl: payload.dataUrl,
      media_url: payload.dataUrl,
      fileName: payload.fileName,
      file_name: payload.fileName,
      is_private: isPrivateNote,
      ...(quotedPayload ? { quoted: quotedPayload } : {}),
      localStatus: 'sending',
      created_at: new Date().toISOString(),
    };

    upsertPendingLocalMessage(convId, tempAudioMsg);
    setMessages((prev) => [...prev, tempAudioMsg]);
    await dispatchChatSendRequest(tempAudioMsg);
  };

  const handleStartNewConversation = async (payload: {
    phone: string;
    customerName?: string;
    initialMessage?: string;
  }) => {
    const currentTenantId = resolveActiveChatTenantId(selectedConversation);
    setIsStartingConversation(true);
    try {
      const headers = await getAssignmentAuthHeaders(currentTenantId);
      const res = await fetch('/api/v1/chat/conversations/start', {
        method: 'POST',
        headers,
        body: JSON.stringify({
          storeId: currentTenantId,
          tenantId: currentTenantId,
          phone: payload.phone,
          customerName: payload.customerName,
          initialMessage: payload.initialMessage,
          inboxId: selectedInboxId && selectedInboxId !== 'all' ? selectedInboxId : undefined,
        }),
      });
      const json = await res.json().catch(() => null);
      if (!res.ok || !json?.success || !json?.data?.id) {
        toast.error(json?.error || 'Não foi possível iniciar a conversa.');
        return;
      }

      const startedConv = json.data;
      setIsNewConversationModalOpen(false);
      setChatDisplayMode('SPLIT');
      setConversations((prev) => {
        const exists = prev.some((c) => c.id === startedConv.id);
        return exists
          ? prev.map((c) => (c.id === startedConv.id ? { ...c, ...startedConv } : c))
          : [startedConv, ...prev];
      });
      handleSelectConversation(startedConv);
      void fetchConversationsRef.current({ background: true });
      void fetchMessagesRef.current(startedConv.id, { background: true });

      if (payload.initialMessage && json.initialMessageError) {
        toast.warning(
          `Conversa aberta, mas a mensagem inicial não pôde ser enviada: ${json.initialMessageError}`
        );
      } else if (payload.initialMessage) {
        toast.success('Conversa iniciada e mensagem enviada!');
      } else {
        toast.success(json.created ? 'Nova conversa criada!' : 'Conversa existente aberta!');
      }
    } catch (err: any) {
      toast.error(err?.message || 'Erro de conexão ao iniciar conversa.');
    } finally {
      setIsStartingConversation(false);
    }
  };

  const handleConfirmForwardMessage = async (payload: {
    targetConversationIds: string[];
    manualPhones: string[];
  }) => {
    if (!forwardModalMessage?.id) return;
    const currentTenantId = resolveActiveChatTenantId(selectedConversation);
    setIsForwardingMessage(true);
    try {
      const headers = await getAssignmentAuthHeaders(currentTenantId);
      const res = await fetch('/api/v1/chat/forward', {
        method: 'POST',
        headers,
        body: JSON.stringify({
          storeId: currentTenantId,
          tenantId: currentTenantId,
          sourceMessageId: forwardModalMessage.id,
          targetConversationIds: payload.targetConversationIds,
          manualPhones: payload.manualPhones,
        }),
      });
      const json = await res.json().catch(() => null);
      if (!res.ok || !json?.success) {
        toast.error(json?.error || 'Não foi possível encaminhar a mensagem.');
        return;
      }

      const sentCount = Number(json.sentCount || 0);
      const totalTargets = Number(json.totalTargets || sentCount);
      setForwardModalMessage(null);
      void fetchConversationsRef.current({ background: true });
      if (
        selectedConversation?.id &&
        payload.targetConversationIds.includes(selectedConversation.id)
      ) {
        void fetchMessagesRef.current(selectedConversation.id, { background: true, incremental: true });
      }
      if (sentCount === totalTargets) {
        toast.success(
          sentCount === 1
            ? 'Mensagem encaminhada com sucesso!'
            : `Mensagem encaminhada para ${sentCount} destinos!`
        );
      } else {
        toast.warning(`Encaminhada para ${sentCount} de ${totalTargets} destino(s).`);
      }
    } catch (err: any) {
      toast.error(err?.message || 'Erro de conexão ao encaminhar mensagem.');
    } finally {
      setIsForwardingMessage(false);
    }
  };

  const handleConfirmEditMessage = async (newText: string) => {
    if (!editingMessage?.id || !selectedConversation?.id) return;
    const targetMsg = editingMessage;
    const convId = selectedConversation.id;
    const currentTenantId = resolveActiveChatTenantId(selectedConversation);
    setIsSavingEditedMessage(true);
    try {
      const headers = await getAssignmentAuthHeaders(currentTenantId);
      const res = await fetch(`/api/v1/chat/messages/${encodeURIComponent(targetMsg.id)}`, {
        method: 'PATCH',
        headers,
        body: JSON.stringify({
          storeId: currentTenantId,
          tenantId: currentTenantId,
          conversationId: convId,
          content: newText,
        }),
      });
      const json = await res.json().catch(() => null);
      if (!res.ok || !json?.success) {
        toast.error(json?.error || 'Não foi possível editar a mensagem no WhatsApp.');
        return;
      }

      const updatedContent = String(json?.message?.content || `${newText} (editada)`);
      const applyEditPatch = (list: any[]) =>
        list.map((m) => (m.id === targetMsg.id ? { ...m, content: updatedContent } : m));

      setMessages((prev) => {
        const next = applyEditPatch(prev);
        messagesCacheRef.current.set(convId, next);
        return next;
      });
      const cached = messagesCacheRef.current.get(convId);
      if (cached) {
        messagesCacheRef.current.set(convId, applyEditPatch(cached));
      }
      if (json.last_message_content) {
        setConversations((prev) =>
          prev.map((c) =>
            c.id === convId ? { ...c, last_message_content: json.last_message_content } : c
          )
        );
        setSelectedConversation((prev: any) =>
          prev && prev.id === convId
            ? { ...prev, last_message_content: json.last_message_content }
            : prev
        );
      }

      setEditingMessage(null);
      toast.success('Mensagem editada!');
    } catch (err: any) {
      toast.error(err?.message || 'Erro de conexão ao editar a mensagem.');
    } finally {
      setIsSavingEditedMessage(false);
    }
  };

  const handleSendMessage = async () => {
    if (pendingAttachment) {
      await handleSendPendingAttachment();
      return;
    }
    if (!messageInput.trim() || !selectedConversation) return;
    const textToSend = messageInput.trim();
    const isReengageSend = !isPrivateNote && pendingReengageConvId === selectedConversation.id;
    const quotedPayload =
      !isPrivateNote && replyingToMessage
        ? buildQuotedPayloadFromMessage(replyingToMessage)
        : null;
    setMessageInput('');
    if (quotedPayload) {
      setReplyingToMessage(null);
    }
    if (isReengageSend) {
      setPendingReengageConvId(null);
    }

    const tempMsg = {
      id: `temp_${Date.now()}_${Math.random().toString(36).slice(2, 6)}`,
      conversation_id: selectedConversation.id,
      sender_type: 'USER',
      content: textToSend,
      is_private: isPrivateNote,
      reengage: isReengageSend,
      ...(quotedPayload ? { quoted: quotedPayload } : {}),
      localStatus: 'sending',
      created_at: new Date().toISOString()
    };

    upsertPendingLocalMessage(selectedConversation.id, tempMsg);
    setMessages(prev => [...prev, tempMsg]);
    await dispatchChatSendRequest(tempMsg);
  };

  useEffect(() => {
    const cleanPhone = String(selectedConversation?.contact?.phone_number || '')
      .replace(/\D/g, '')
      .slice(0, 20);
    const activeTid =
      tenantId ||
      tenant?.id ||
      '';

    if (!selectedConversation?.id || !activeTid || cleanPhone.length < 8) {
      setPushInviteStatus({ checking: false, subscribed: false, deviceCount: 0 });
      return;
    }

    const controller = new AbortController();
    setPushInviteStatus((prev) => ({ ...prev, checking: true }));

    fetch(
      `/api/v1/push/subscriber-status?tenantId=${encodeURIComponent(activeTid)}&phone=${encodeURIComponent(cleanPhone)}`,
      {
        headers: { Accept: 'application/json' },
        signal: controller.signal,
      }
    )
      .then((res) => (res.ok ? res.json() : null))
      .then((data) => {
        if (controller.signal.aborted) return;
        setPushInviteStatus({
          checking: false,
          subscribed: Boolean(data?.subscribed),
          deviceCount: Number(data?.deviceCount || 0),
        });
      })
      .catch(() => {
        if (controller.signal.aborted) return;
        setPushInviteStatus({ checking: false, subscribed: false, deviceCount: 0 });
      });

    return () => controller.abort();
  }, [selectedConversation?.id, selectedConversation?.contact?.phone_number, tenantId, tenant?.id]);

  const buildPushInviteUrl = (): string => {
    const targetTenant = tenant || { id: tenantId };
    const cleanSlug = getStoreSlug(targetTenant);
    const hostname =
      typeof window !== 'undefined' ? window.location.hostname.toLowerCase() : '';
    const isLocalOrPreviewHost =
      hostname === 'localhost' ||
      hostname === '127.0.0.1' ||
      hostname.includes('run.app');

    let baseUrl = '';
    if (targetTenant?.custom_domain && String(targetTenant.custom_domain).trim()) {
      baseUrl = getStoreUrl(targetTenant).replace(/\/+$/, '');
    } else if (isLocalOrPreviewHost && typeof window !== 'undefined') {
      baseUrl = cleanSlug
        ? `${window.location.origin}/loja/${encodeURIComponent(cleanSlug)}`
        : window.location.origin;
    } else if (cleanSlug) {
      baseUrl = getStoreUrl(targetTenant).replace(/\/+$/, '');
    } else if (typeof window !== 'undefined') {
      baseUrl = window.location.origin;
    }

    const params = new URLSearchParams();
    params.set('ativar_ofertas', '1');
    const rawPhone = String(selectedConversation?.contact?.phone_number || '')
      .replace(/\D/g, '')
      .slice(0, 20);
    if (rawPhone) {
      params.set('tel', rawPhone);
    }
    const rawFirstName =
      String(selectedConversation?.contact?.name || '')
        .trim()
        .split(/\s+/)[0] || '';
    if (rawFirstName && !/^\d+$/.test(rawFirstName)) {
      params.set('nome', rawFirstName.slice(0, 40));
    }

    const separator = baseUrl.includes('?') ? '&' : '?';
    return `${baseUrl}${separator}${params.toString()}`;
  };

  const buildPushInviteMessage = (): string => {
    const storeName = String(tenant?.name || 'nossa farmácia').trim();
    const rawFirstName =
      String(selectedConversation?.contact?.name || '')
        .trim()
        .split(/\s+/)[0] || '';
    const friendlyName =
      rawFirstName && !/^\d+$/.test(rawFirstName) ? rawFirstName : '';
    const inviteUrl = buildPushInviteUrl();

    return [
      `Olá${friendlyName ? `, ${friendlyName}` : ''}! 🔔`,
      `Ative gratuitamente os avisos da *${storeName}* direto no seu celular para receber cupons, ofertas relâmpago e acompanhar seus pedidos (sem baixar aplicativo):`,
      '',
      `👉 ${inviteUrl}`,
      '',
      `É só tocar no link acima e clicar em *"Ativar Ofertas e Avisos"*!`,
    ].join('\n');
  };

  const handleSendPushInviteNow = async () => {
    if (!selectedConversation?.id || isSendingPushInvite || otherUserViewing) return;
    setIsSendingPushInvite(true);
    try {
      const inviteText = buildPushInviteMessage();
      const tempMsg = {
        id: `temp_push_invite_${Date.now()}_${Math.random().toString(36).slice(2, 6)}`,
        conversation_id: selectedConversation.id,
        sender_type: 'USER',
        content: inviteText,
        is_private: false,
        localStatus: 'sending',
        created_at: new Date().toISOString(),
      };
      upsertPendingLocalMessage(selectedConversation.id, tempMsg);
      setMessages((prev) => [...prev, tempMsg]);
      setIsPushInviteOpen(false);
      const ok = await dispatchChatSendRequest(tempMsg);
      if (ok) {
        toast.success('Convite de notificações enviado no WhatsApp!');
      }
    } finally {
      setIsSendingPushInvite(false);
    }
  };

  const handleInsertPushInviteInInput = () => {
    setIsPrivateNote(false);
    setMessageInput(buildPushInviteMessage());
    setIsPushInviteOpen(false);
  };

  const handleCopyPushInviteLink = async () => {
    try {
      await navigator.clipboard.writeText(buildPushInviteUrl());
      toast.success('Link de ativação copiado!');
    } catch {
      toast.error('Não foi possível copiar o link.');
    }
  };

  const handleRetryMessage = async (failedMsg: any) => {
    if (!failedMsg) return;
    const preservedMediaUrl = failedMsg.media_url || failedMsg.mediaUrl || undefined;
    const preservedMediaType = failedMsg.media_type || failedMsg.type || undefined;
    const preservedFileName = failedMsg.fileName || failedMsg.file_name || undefined;
    const retryingMsg = {
      ...failedMsg,
      ...(preservedMediaUrl
        ? {
            mediaUrl: preservedMediaUrl,
            media_url: preservedMediaUrl,
            type: preservedMediaType,
            media_type: preservedMediaType,
          }
        : {}),
      ...(preservedFileName
        ? {
            fileName: preservedFileName,
            file_name: preservedFileName,
          }
        : {}),
      localStatus: 'sending',
      errorMessage: undefined
    };
    upsertPendingLocalMessage(failedMsg.conversation_id, retryingMsg);
    setMessages(prev => prev.map(m => (m.id === failedMsg.id ? retryingMsg : m)));
    await dispatchChatSendRequest(retryingMsg);
  };

  const stageAttachmentFile = (file: File) => {
    if (!file || !selectedConversation) return;
    const MAX_ATTACHMENT_BYTES = 15 * 1024 * 1024; // 15 MB
    if (file.size > MAX_ATTACHMENT_BYTES) {
      toast.error('Arquivo muito grande. O limite para envio no chat é de 15 MB.');
      return;
    }

    const mime = String(file.type || '').toLowerCase();
    const lowerName = String(file.name || '').toLowerCase();
    const isImg = mime.startsWith('image/') || /\.(jpg|jpeg|png|webp|gif|bmp)$/i.test(lowerName);
    const isAud = mime.startsWith('audio/') || /\.(ogg|oga|opus|mp3|wav|m4a|aac)$/i.test(lowerName);
    const isVid = mime.startsWith('video/') || /\.(mp4|webm|mov)$/i.test(lowerName);
    const mediaType: 'image' | 'video' | 'audio' | 'document' = isImg
      ? 'image'
      : isAud
        ? 'audio'
        : isVid
          ? 'video'
          : 'document';

    const fallbackExt = isImg ? 'png' : isVid ? 'mp4' : isAud ? 'ogg' : 'pdf';
    const safeName = sanitizeChatDownloadFilename(
      file.name || `${mediaType === 'image' ? 'print' : 'arquivo'}_${Date.now()}.${fallbackExt}`,
      `arquivo_${Date.now()}.${fallbackExt}`
    );

    const reader = new FileReader();
    reader.onload = () => {
      const dataUrl = String(reader.result || '');
      if (!dataUrl) {
        toast.error('Não foi possível ler o arquivo selecionado.');
        return;
      }
      const initialCaption = messageInput.trim();
      if (initialCaption) setMessageInput('');
      setPendingAttachment({
        fileName: safeName,
        fileSize: file.size || 0,
        mimeType: mime || 'application/octet-stream',
        mediaType,
        dataUrl,
        caption: initialCaption,
      });
    };
    reader.onerror = () => {
      toast.error('Erro ao ler o arquivo para envio.');
    };
    reader.readAsDataURL(file);
  };

  const stageCameraOrGalleryPhoto = async (file: File, fromCamera: boolean) => {
    if (!file || !selectedConversation) return;
    setIsAttachMenuOpen(false);
    setIsProcessingPhoto(true);

    try {
      const optimized = await optimizeCameraPhotoForChat(file, {
        maxDimension: 1600,
        quality: 0.82,
        skipIfSmallerBytes: 500 * 1024,
        preferStorePhotoName: fromCamera,
      });

      const MAX_ATTACHMENT_BYTES = 15 * 1024 * 1024; // 15 MB
      if (optimized.finalSize > MAX_ATTACHMENT_BYTES) {
        toast.error('Foto muito grande mesmo após otimização. O limite para envio no chat é de 15 MB.');
        return;
      }

      const safeName = sanitizeChatDownloadFilename(
        optimized.file.name || `foto_loja_${Date.now()}.jpg`,
        `foto_loja_${Date.now()}.jpg`
      );

      const preservedCaption = pendingAttachment?.caption || '';
      const composerCaption = !preservedCaption ? messageInput.trim() : '';
      if (composerCaption) {
        setMessageInput('');
      }

      setPendingAttachment({
        fileName: safeName,
        fileSize: optimized.finalSize || optimized.file.size || 0,
        originalFileSize: optimized.compressed ? optimized.originalSize : undefined,
        mimeType: optimized.file.type || 'image/jpeg',
        mediaType: 'image',
        dataUrl: optimized.dataUrl,
        caption: preservedCaption || composerCaption,
        fromCamera,
      });
    } catch (err: any) {
      toast.error(err?.message || 'Não foi possível ler ou processar a foto selecionada.');
    } finally {
      setIsProcessingPhoto(false);
    }
  };

  const handleCameraPhotoUpload = async (e: React.ChangeEvent<HTMLInputElement>) => {
    const file = e.target.files?.[0];
    e.target.value = '';
    if (!file || !selectedConversation) return;
    await stageCameraOrGalleryPhoto(file, true);
  };

  const handleGalleryAttachmentUpload = async (e: React.ChangeEvent<HTMLInputElement>) => {
    const file = e.target.files?.[0];
    e.target.value = '';
    if (!file || !selectedConversation) return;
    const mime = String(file.type || '').toLowerCase();
    const lowerName = String(file.name || '').toLowerCase();
    const isAnimatableGif = mime === 'image/gif' || /\.gif$/i.test(lowerName);
    const isPhoto = !isAnimatableGif && (mime.startsWith('image/') || /\.(jpg|jpeg|png|webp|bmp|heic|heif)$/i.test(lowerName));
    if (isPhoto) {
      await stageCameraOrGalleryPhoto(file, false);
      return;
    }
    stageAttachmentFile(file);
  };

  const handleFileAttachmentUpload = async (e: React.ChangeEvent<HTMLInputElement>) => {
    const file = e.target.files?.[0];
    e.target.value = '';
    if (!file || !selectedConversation) return;
    stageAttachmentFile(file);
  };

  const triggerNativeCamera = () => {
    if (otherUserViewing || isProcessingPhoto) return;
    setIsAttachMenuOpen(false);
    setIsPushInviteOpen(false);
    cameraInputRef.current?.click();
  };

  const triggerGalleryPicker = () => {
    if (otherUserViewing || isProcessingPhoto) return;
    setIsAttachMenuOpen(false);
    setIsPushInviteOpen(false);
    galleryInputRef.current?.click();
  };

  const triggerDocumentPicker = () => {
    if (otherUserViewing || isProcessingPhoto) return;
    setIsAttachMenuOpen(false);
    setIsPushInviteOpen(false);
    fileInputRef.current?.click();
  };

  const handleComposerPaste = (e: React.ClipboardEvent<HTMLElement>) => {
    if (!selectedConversation || otherUserViewing) return;
    const clipboard = e.clipboardData;
    if (!clipboard) return;
    const items = Array.from(clipboard.items || []);
    const fileItem = items.find((item) => item.kind === 'file');
    const pastedFile = fileItem?.getAsFile() || clipboard.files?.[0];
    if (pastedFile) {
      e.preventDefault();
      const normalizedFile =
        pastedFile.name && pastedFile.name !== 'image.png'
          ? pastedFile
          : new File(
              [pastedFile],
              `print_${new Date().toISOString().replace(/[:.]/g, '-').slice(0, 19)}.${
                pastedFile.type === 'image/jpeg' ? 'jpg' : 'png'
              }`,
              { type: pastedFile.type || 'image/png' }
            );
      stageAttachmentFile(normalizedFile);
    }
  };

  const handleSendPendingAttachment = async () => {
    if (!pendingAttachment || !selectedConversation) return;
    const attachment = pendingAttachment;
    const convId = selectedConversation.id;
    const cleanCaption = attachment.caption.trim();
    const contentText =
      attachment.mediaType === 'document'
        ? cleanCaption
          ? `${attachment.fileName}\n${cleanCaption}`
          : attachment.fileName
        : cleanCaption ||
          (attachment.mediaType === 'image'
            ? '[Imagem]'
            : attachment.mediaType === 'audio'
              ? '[Áudio]'
              : '[Vídeo]');

    const quotedPayload =
      !isPrivateNote && replyingToMessage
        ? buildQuotedPayloadFromMessage(replyingToMessage)
        : null;

    setPendingAttachment(null);
    if (quotedPayload) {
      setReplyingToMessage(null);
    }

    const tempMsg = {
      id: `temp_media_${Date.now()}_${Math.random().toString(36).slice(2, 6)}`,
      conversation_id: convId,
      sender_type: 'USER',
      content: contentText,
      type: attachment.mediaType,
      media_type: attachment.mediaType,
      mediaUrl: attachment.dataUrl,
      media_url: attachment.dataUrl,
      fileName: attachment.fileName,
      file_name: attachment.fileName,
      fileSize: attachment.fileSize,
      is_private: isPrivateNote,
      ...(quotedPayload ? { quoted: quotedPayload } : {}),
      localStatus: 'sending',
      created_at: new Date().toISOString()
    };

    upsertPendingLocalMessage(convId, tempMsg);
    setMessages(prev => [...prev, tempMsg]);
    await dispatchChatSendRequest(tempMsg);
  };

  const fetchCustomerContext = async (targetConv: any = selectedConversation, opts: { background?: boolean } = {}) => {
    if (!targetConv || !targetConv.id) {
      setCustomerOrders([]);
      setContinuousUseData(null);
      setExpandedOrderIds([]);
      setIsFetchingContext(false);
      return;
    }

    const targetConvId = targetConv.id;
    const cacheKey = getContactCacheKey(targetConv);
    const reqId = ++contextReqIdRef.current;
    const isStale = () =>
      userClosedChatRef.current ||
      selectedChatIdRef.current !== targetConvId ||
      contextReqIdRef.current !== reqId;

    if (!targetConv.contact?.phone_number) {
      if (cacheKey) {
        customerContextCacheRef.current.set(cacheKey, {
          orders: [],
          continuousUse: null,
          expandedOrderIds: []
        });
      }
      if (!isStale()) {
        setCustomerOrders([]);
        setContinuousUseData(null);
        setExpandedOrderIds([]);
        setIsFetchingContext(false);
      }
      return;
    }

    let controller: AbortController | null = null;
    if (!opts.background && typeof AbortController !== 'undefined') {
      if (contextAbortRef.current) {
        try { contextAbortRef.current.abort(); } catch (_) {}
      }
      controller = new AbortController();
      contextAbortRef.current = controller;
      setIsFetchingContext(true);
    }

    try {
      const phone = String(targetConv.contact.phone_number).replace(/\D/g, "");
      if (!phone) {
        if (!isStale()) {
          setCustomerOrders([]);
          setContinuousUseData(null);
          setExpandedOrderIds([]);
          setIsFetchingContext(false);
        }
        return;
      }

      // 1. Tenta a API dedicada de contexto enriquecido com itens e produtos
      try {
        const res = await fetch(`/api/v1/chat/patient-context?storeId=${encodeURIComponent(tenantId)}&phone=${encodeURIComponent(phone)}`, {
          ...(controller ? { signal: controller.signal } : {})
        });
        if (isStale()) return;
        if (res.ok) {
          const json = await res.json();
          if (isStale()) return;
          if (json.success) {
            const fetchedOrders = json.orders || [];
            const fetchedContinuous = json.continuousUse || null;
            const initialExpanded = fetchedOrders.length > 0 ? [String(fetchedOrders[0].id || '0')] : [];
            if (cacheKey) {
              customerContextCacheRef.current.set(cacheKey, {
                orders: fetchedOrders,
                continuousUse: fetchedContinuous,
                expandedOrderIds: initialExpanded
              });
            }
            if (!isStale()) {
              setContinuousUseData(fetchedContinuous);
              setCustomerOrders(fetchedOrders);
              setExpandedOrderIds(initialExpanded);
            }
            return;
          }
        }
      } catch (apiErr: any) {
        if (apiErr?.name === 'AbortError') return;
        console.warn("API de contexto do paciente falhou, usando fallback direto:", apiErr);
      }

      if (isStale()) return;

      // 2. Fallback: Consulta direta Supabase
      let nextContinuousUse: any = null;
      const { data: contactsData, error: contactsErr } = await supabase
        .from('contacts')
        .select('*')
        .eq('store_id', tenantId)
        .like('phone', `%${phone}%`)
        .maybeSingle();

      if (isStale()) return;

      if (!contactsErr && contactsData && contactsData.custom_attributes) {
        const attrs = contactsData.custom_attributes;
        if (attrs.uso_continuo) {
          nextContinuousUse = attrs;
        }
      }

      // Fetch orders
      const { data: ordersData, error: ordersErr } = await supabase
        .from('orders')
        .select('*')
        .eq('tenant_id', tenantId)
        .order('created_at', { ascending: false })
        .limit(100);

      if (isStale()) return;

      let matchedOrders: any[] = [];
      if (!ordersErr && ordersData) {
        matchedOrders = ordersData.filter((o: any) => {
          if (!o.customer || !o.customer.phone) return false;
          const oPhone = String(o.customer.phone).replace(/\D/g, "");
          return oPhone === phone || oPhone.includes(phone) || phone.includes(oPhone);
        }).slice(0, 5);
      }
      const initialExpanded = matchedOrders.length > 0 ? [String(matchedOrders[0].id || '0')] : [];

      if (cacheKey) {
        customerContextCacheRef.current.set(cacheKey, {
          orders: matchedOrders,
          continuousUse: nextContinuousUse,
          expandedOrderIds: initialExpanded
        });
      }

      if (!isStale()) {
        setContinuousUseData(nextContinuousUse);
        setCustomerOrders(matchedOrders);
        setExpandedOrderIds(initialExpanded);
      }
    } catch (err: any) {
      if (err?.name === 'AbortError') return;
      console.log("Failed to fetch customer context:", err);
    } finally {
      if (!isStale()) {
        setIsFetchingContext(false);
      }
    }
  };

  useEffect(() => {
    if (!selectedConversation?.id || userClosedChatRef.current) return;
    const ctxKey = getContactCacheKey(selectedConversation);
    const hasCachedCtx = Boolean(ctxKey && customerContextCacheRef.current.has(ctxKey));
    fetchCustomerContext(selectedConversation, { background: hasCachedCtx });
  }, [selectedConversation?.id, selectedConversation?.contact?.phone_number]);

  const resolveActiveChatTenantId = (conv?: any): string => {
    const convStore = String(conv?.store_id || conv?.tenant_id || '').trim();
    const candidates = [
      tenantId,
      convStore && convStore !== 'default' ? convStore : '',
      localUser?.tenant_id,
      currentUser?.tenant_id,
      typeof localStorage !== 'undefined' ? localStorage.getItem('ff_tenant_id') : '',
      typeof localStorage !== 'undefined' ? localStorage.getItem('farmaflow_current_tenant_id') : '',
    ];
    for (const c of candidates) {
      const clean = String(c || '').trim();
      if (clean && clean !== 'default' && clean !== 'undefined' && clean !== 'null') {
        return clean;
      }
    }
    return 'default';
  };

  const getAssignmentAuthHeaders = async (currentTenantId: string): Promise<Record<string, string>> => {
    let token = '';
    try {
      const { data: sessionData } = await supabase.auth.getSession();
      token = sessionData?.session?.access_token || '';
    } catch (_) {}
    const resolvedEmail = String(localUser?.email || currentUser?.email || '').trim();
    const resolvedName = String(
      localUser?.name ||
        localUser?.full_name ||
        localUser?.user_metadata?.name ||
        localUser?.user_metadata?.full_name ||
        currentUser?.name ||
        currentUser?.full_name ||
        ''
    ).trim();
    const headers: Record<string, string> = {
      'Content-Type': 'application/json',
      'x-tenant-id': currentTenantId,
      'x-user-id': effectiveUserId || userId || '',
      'x-user-role': cleanRole || '',
    };
    if (resolvedEmail) headers['x-user-email'] = resolvedEmail;
    if (resolvedName) headers['x-user-name'] = resolvedName;
    if (token) headers['Authorization'] = `Bearer ${token}`;
    return headers;
  };

  const applyConversationPatchLocally = (convId: string, patch: Record<string, any>, internalMsg?: any) => {
    delete optimisticLockRef.current[convId];
    setSelectedConversation((prev: any) =>
      prev && prev.id === convId ? { ...prev, ...patch } : prev
    );
    setConversations((prev) =>
      prev.map((c) => (c.id === convId ? { ...c, ...patch } : c))
    );
    if (internalMsg) {
      const cached = messagesCacheRef.current.get(convId);
      if (cached) {
        messagesCacheRef.current.set(convId, deduplicateChatMessages([...cached, internalMsg]));
      }
      if (selectedChatIdRef.current === convId && !userClosedChatRef.current) {
        setMessages((prev) => deduplicateChatMessages([...prev, internalMsg]));
      }
    }
  };

  const buildReengageMessageForConversation = (conv: any): string => {
    const rawContactName = String(conv?.contact?.name || '').trim();
    const looksLikePhone = /^\+?\d[\d\s()-]*$/.test(rawContactName);
    const isGenericCustomer = ['cliente', 'cliente sem nome'].includes(rawContactName.toLowerCase());
    const customerFirstName =
      rawContactName && !looksLikePhone && !isGenericCustomer
        ? rawContactName.split(/\s+/)[0]
        : '';
    const storeName = String(tenant?.name || '').trim() || 'nossa farmácia';
    const template = String(
      slaSettings.abandon_reengage_message || DEFAULT_ABANDON_REENGAGE_MSG
    );

    let msg = template;
    if (customerFirstName) {
      msg = msg.replace(/\{\{\s*cliente\s*\}\}/gi, customerFirstName);
    } else {
      msg = msg
        .replace(/Olá\s*,?\s*\{\{\s*cliente\s*\}\}/gi, 'Olá')
        .replace(/\{\{\s*cliente\s*\}\}/gi, '')
        .replace(/\s+([!?,.;:])/g, '$1')
        .replace(/\s{2,}/g, ' ')
        .trim();
    }
    msg = msg.replace(/\{\{\s*loja\s*\}\}/gi, storeName);
    return msg;
  };

  const populateReengageComposer = (conv: any) => {
    if (!conv?.id) return;
    const formatted = buildReengageMessageForConversation(conv);
    setIsPrivateNote(false);
    setMessageInput(formatted);
    setPendingReengageConvId(String(conv.id));
    if (typeof window !== 'undefined' && typeof window.requestAnimationFrame === 'function') {
      window.requestAnimationFrame(() => {
        setTimeout(() => {
          messageTextareaRef.current?.focus();
        }, 30);
      });
    }
  };

  const handleAssumeConversation = async (): Promise<boolean> => {
    if (!selectedConversation || isAssignmentActionLoading) return false;
    const convId = selectedConversation.id;
    const currentTenantId = resolveActiveChatTenantId(selectedConversation);

    setIsAssignmentActionLoading(true);
    try {
      const headers = await getAssignmentAuthHeaders(currentTenantId);
      const res = await fetch(`/api/v1/chat/conversations/${convId}/claim`, {
        method: 'POST',
        headers,
        body: JSON.stringify({ storeId: currentTenantId, tenantId: currentTenantId }),
      });

      const json = await res.json().catch(() => ({}));

      if (res.status === 409) {
        const winnerName = json?.assignedUserName || 'Outro colaborador';
        applyConversationPatchLocally(convId, {
          assigned_user_id: json?.assignedUserId || null,
          assigned_to: json?.assignedUserId || null,
          assigned_user_name: winnerName,
          assigned_at: json?.assignedAt || new Date().toISOString(),
          is_human_controlled: true,
          is_bot_active: false,
          status: 'human_takeover',
          kanban_stage: 'em_atendimento',
        });
        toast.error(`${winnerName} acabou de assumir este atendimento`);
        return false;
      }

      if (!res.ok) {
        toast.error(json?.error || 'Não foi possível assumir o atendimento.');
        return false;
      }

      const srvConv = json?.conversation || {};
      applyConversationPatchLocally(
        convId,
        {
          assigned_user_id: srvConv.assigned_user_id || effectiveUserId,
          assigned_to: srvConv.assigned_user_id || effectiveUserId,
          assigned_user_name:
            srvConv.assigned_user_name ||
            localUser?.name ||
            currentUser?.name ||
            'Você',
          assigned_at: srvConv.assigned_at || new Date().toISOString(),
          is_human_controlled: true,
          is_bot_active: false,
          status: srvConv.status || 'human_takeover',
          kanban_stage: srvConv.kanban_stage || 'em_atendimento',
          stage: srvConv.kanban_stage || 'em_atendimento',
        },
        json?.internalMessage
      );
      toast.success('Atendimento assumido por você.');
      return true;
    } catch (e: any) {
      toast.error(e?.message || 'Erro de conexão ao assumir atendimento.');
      return false;
    } finally {
      setIsAssignmentActionLoading(false);
    }
  };

  const handleConfirmTakeover = async () => {
    if (!takeoverConfirmTarget || isAssignmentActionLoading) return;
    const convId = takeoverConfirmTarget.conversationId;
    const targetConv =
      selectedConversation?.id === convId
        ? selectedConversation
        : conversations.find((c) => c.id === convId);
    const currentTenantId = resolveActiveChatTenantId(targetConv);

    setIsAssignmentActionLoading(true);
    try {
      const headers = await getAssignmentAuthHeaders(currentTenantId);
      const res = await fetch(`/api/v1/chat/conversations/${convId}/takeover`, {
        method: 'POST',
        headers,
        body: JSON.stringify({ storeId: currentTenantId, tenantId: currentTenantId }),
      });
      const json = await res.json().catch(() => ({}));

      if (!res.ok) {
        toast.error(json?.error || 'Não foi possível puxar o atendimento.');
        return;
      }

      const srvConv = json?.conversation || {};
      applyConversationPatchLocally(
        convId,
        {
          assigned_user_id: srvConv.assigned_user_id || effectiveUserId,
          assigned_to: srvConv.assigned_user_id || effectiveUserId,
          assigned_user_name:
            srvConv.assigned_user_name ||
            localUser?.name ||
            currentUser?.name ||
            'Você',
          assigned_at: srvConv.assigned_at || new Date().toISOString(),
          is_human_controlled: true,
          is_bot_active: false,
          status: srvConv.status || 'human_takeover',
          kanban_stage: srvConv.kanban_stage || 'em_atendimento',
          stage: srvConv.kanban_stage || 'em_atendimento',
        },
        json?.internalMessage
      );
      setTakeoverConfirmTarget(null);
      toast.success('Você puxou este atendimento.');
      if (pendingReengageAfterTakeoverRef.current === convId) {
        pendingReengageAfterTakeoverRef.current = null;
        populateReengageComposer(targetConv || { id: convId });
      }
    } catch (e: any) {
      toast.error(e?.message || 'Erro de conexão ao puxar atendimento.');
    } finally {
      setIsAssignmentActionLoading(false);
    }
  };

  const handleReturnToQueue = async () => {
    if (!selectedConversation || isAssignmentActionLoading) return;
    const convId = selectedConversation.id;
    const currentTenantId = resolveActiveChatTenantId(selectedConversation);

    setIsAssignmentActionLoading(true);
    try {
      const headers = await getAssignmentAuthHeaders(currentTenantId);
      const res = await fetch(`/api/v1/chat/conversations/${convId}/transfer`, {
        method: 'POST',
        headers,
        body: JSON.stringify({
          storeId: currentTenantId,
          tenantId: currentTenantId,
          conversationId: convId,
          targetUserId: null,
        }),
      });
      const json = await res.json().catch(() => ({}));
      if (!res.ok) {
        toast.error(json?.error || 'Não foi possível devolver o atendimento para a fila.');
        return;
      }

      const srvConv = json?.conversation || json?.data || {};
      applyConversationPatchLocally(
        convId,
        {
          assigned_user_id: null,
          assigned_to: null,
          assigned_user_name: null,
          assigned_at: null,
          is_human_controlled: false,
          status: srvConv.status || 'OPEN',
          kanban_stage: srvConv.kanban_stage || 'novos_triagem',
          stage: srvConv.kanban_stage || 'novos_triagem',
        },
        json?.internalMessage
      );
      toast.info('Atendimento devolvido para a fila (Aguardando).');
    } catch (e: any) {
      toast.error(e?.message || 'Erro ao devolver atendimento para a fila.');
    } finally {
      setIsAssignmentActionLoading(false);
    }
  };

  const handleSelectConversation = (conv: any) => {
    if (isOperador && conv.inbox_id && allowedInboxIds.length > 0) {
      const assignedToMe = isConversationAssignedToIdentifiers(conv, operatorIdentifiers);
      if (!assignedToMe && !allowedInboxIds.includes(conv.inbox_id)) {
        toast.error("Acesso negado: Você não tem permissão para visualizar conversas desta caixa de entrada.");
        return;
      }
    }
    userClosedChatRef.current = false;
    if (selectedConversation?.id === conv.id) {
      setActiveView('CHAT');
      if (Number(conv.unread_count || 0) > 0) {
        void markConversationAsReadRef.current(
          String(conv.id),
          conv.last_message_at || lastLoadedMessageAtRef.current
        );
      }
      return;
    }
    selectedChatIdRef.current = conv.id;
    prepareConversationTransition(conv);
    setSelectedConversation(
      Number(conv.unread_count || 0) > 0 ? { ...conv, unread_count: 0 } : conv
    );
    setActiveView('CHAT');
    if (Number(conv.unread_count || 0) > 0) {
      void markConversationAsReadRef.current(String(conv.id), conv.last_message_at || null);
    }
  };

  const handleTransfer = async (transferData: {
    userId?: string;
    targetUserId?: string | null;
    targetUserName?: string;
    inboxId?: string;
  }) => {
    if (!selectedConversation) return;

    const convId = selectedConversation.id;
    const currentTenantId = resolveActiveChatTenantId(selectedConversation);
    const resolvedTargetUserId = transferData.targetUserId ?? transferData.userId;

    // Se o operador transferiu para um departamento fora de suas caixas permitidas,
    // a conversa sai da sua visualização de forma suave
    const isTransferredAwayFromOperator =
      isOperador &&
      transferData.inboxId &&
      allowedInboxIds.length > 0 &&
      !allowedInboxIds.includes(transferData.inboxId);

    try {
      const headers = await getAssignmentAuthHeaders(currentTenantId);
      const bodyPayload: Record<string, any> = {
        storeId: currentTenantId,
        tenantId: currentTenantId,
        conversationId: convId,
        fromUserId: userId,
      };
      if (transferData.inboxId) bodyPayload.inboxId = transferData.inboxId;
      if (resolvedTargetUserId !== undefined) {
        bodyPayload.targetUserId = resolvedTargetUserId;
        if (resolvedTargetUserId) bodyPayload.userId = resolvedTargetUserId;
      }

      const res = await fetch(`/api/v1/chat/conversations/${convId}/transfer`, {
        method: 'POST',
        headers,
        body: JSON.stringify(bodyPayload),
      });

      const json = await res.json().catch(() => ({}));

      if (res.ok) {
        const srvConv = json?.conversation || json?.data || {};
        if (isTransferredAwayFromOperator) {
          setSelectedConversation(null);
          setConversations((prev) => prev.filter((c) => c.id !== convId));
        } else {
          applyConversationPatchLocally(
            convId,
            {
              ...(transferData.inboxId ? { inbox_id: transferData.inboxId } : {}),
              assigned_user_id: srvConv.assigned_user_id ?? (resolvedTargetUserId || null),
              assigned_to: srvConv.assigned_user_id ?? (resolvedTargetUserId || null),
              assigned_user_name:
                srvConv.assigned_user_name ??
                (resolvedTargetUserId ? transferData.targetUserName || null : null),
              assigned_at:
                srvConv.assigned_at ?? (resolvedTargetUserId ? new Date().toISOString() : null),
              is_human_controlled: srvConv.is_human_controlled ?? Boolean(resolvedTargetUserId),
              is_bot_active: srvConv.is_bot_active ?? false,
              status: srvConv.status || (resolvedTargetUserId ? 'human_takeover' : 'OPEN'),
              kanban_stage: srvConv.kanban_stage || (resolvedTargetUserId ? 'em_atendimento' : 'novos_triagem'),
            },
            json?.internalMessage
          );
          if (!json?.internalMessage) {
            fetchMessages(convId, { background: true });
          }
        }
        toast.success(
          resolvedTargetUserId
            ? `Atendimento transferido para ${transferData.targetUserName || 'colega'}.`
            : 'Conversa transferida com sucesso.'
        );
        fetchConversations();
      } else {
        toast.error(json?.error || 'Erro ao transferir conversa.');
      }
    } catch (err: any) {
      toast.error(err?.message || 'Erro de conexão ao transferir conversa.');
    }
  };

  const handleToggleBot = async () => {
    if (!selectedConversation) return;
    const convId = selectedConversation.id;
    const currentTenantId = resolveActiveChatTenantId(selectedConversation);
    const currentStatus = selectedConversation.is_bot_active !== false && !selectedConversation.is_human_controlled && !selectedConversation.assigned_user_id;
    const nextStatus = !currentStatus;
    
    const patch = { 
      is_bot_active: nextStatus,
      is_human_controlled: !nextStatus,
      assigned_user_id: nextStatus ? null : (selectedConversation.assigned_user_id || effectiveUserId),
      assigned_to: nextStatus ? null : (selectedConversation.assigned_to || effectiveUserId),
      bot_interaction_count: nextStatus ? 0 : selectedConversation.bot_interaction_count,
      bot_handoff_reason: nextStatus ? null : `ASSIGNED:${selectedConversation.assigned_user_id || effectiveUserId}`,
      bot_handoff_at: nextStatus ? null : selectedConversation.bot_handoff_at,
      status: nextStatus ? 'bot' : 'human_takeover',
      kanban_stage: nextStatus ? 'ia_atendendo' : 'em_atendimento',
      stage: nextStatus ? 'ia_atendendo' : 'em_atendimento'
    };

    optimisticLockRef.current[convId] = {
      until: Date.now() + 12000,
      patch
    };

    const updated = { ...selectedConversation, ...patch };
    setSelectedConversation(updated);
    setConversations(prev => prev.map(c => c.id === convId ? { ...c, ...patch } : c));

    try {
      await fetch(`/api/v1/chat/conversations/${convId}/toggle-bot`, {
        method: 'POST',
        headers: { 'Content-Type': 'application/json' },
        body: JSON.stringify({ storeId: currentTenantId, isBotActive: nextStatus })
      });
    } catch (e) {
      console.error("Erro ao alterar estado do bot:", e);
    }
  };

  const [finalizeModalConversation, setFinalizeModalConversation] = useState<any | null>(null);
  const [isFinalizing, setIsFinalizing] = useState<boolean>(false);
  const [pendingFinalizeReason, setPendingFinalizeReason] = useState<string | null>(null);
  const isFinalizingRef = useRef<boolean>(false);
  const conversationsWithOrderRef = useRef<Set<string>>(new Set());

  useEffect(() => {
    setFinalizeModalConversation(null);
  }, [selectedConversation?.id]);

  // Deep-Link Direto: abre imediatamente a conversa no modo Chat em Lista (mesmo fora das 100 mais recentes / Finalizados)
  useEffect(() => {
    let targetConvId = String(initialConversationRequest?.conversationId || '').trim();
    let targetStoreId = String(initialConversationRequest?.storeId || '').trim();
    let targetPhone = String(initialConversationRequest?.customerPhone || '').trim();
    let requestedAt = Number(initialConversationRequest?.requestedAt || 0);

    if (!targetConvId) {
      try {
        const rawStoredDeepLink = sessionStorage.getItem('ff_open_chat_deep_link');
        if (rawStoredDeepLink) {
          const parsed = JSON.parse(rawStoredDeepLink);
          if (parsed?.conversationId) {
            targetConvId = String(parsed.conversationId).trim();
            targetStoreId = String(parsed.storeId || '').trim();
            targetPhone = String(parsed.customerPhone || '').trim();
            requestedAt = Number(parsed.requestedAt || 1);
          }
        } else {
          const legacyId = sessionStorage.getItem('ff_open_chat_conv_id');
          if (legacyId) {
            targetConvId = String(legacyId).trim();
            requestedAt = 1;
          }
        }
      } catch {
        // Ignore
      }
    }

    if (!targetConvId) return;

    const requestKey = `${targetConvId}::${requestedAt}::${targetStoreId || tenantId || ''}`;
    if (lastHandledDeepLinkKeyRef.current === requestKey) return;
    lastHandledDeepLinkKeyRef.current = requestKey;

    let completed = false;

    const clearDeepLinkTrigger = () => {
      completed = true;
      try {
        sessionStorage.removeItem('ff_open_chat_conv_id');
        sessionStorage.removeItem('ff_open_chat_deep_link');
      } catch {
        // Ignore
      }
      if (typeof onInitialConversationHandled === 'function') {
        onInitialConversationHandled();
      }
    };

    // 1. Força imediatamente o modo Chat em Lista ('SPLIT') e limpa buscas que esconderiam a conversa.
    // IMPORTANTE: NÃO muda activeView para 'CHAT' antes de resolver a conversa, evitando tela vazia bege no mobile.
    userClosedChatRef.current = false;
    setChatDisplayMode('SPLIT');
    setSearchQuery('');
    setSelectedInboxId('all');
    setSelectedTeamId('all');
    setSelectedTagId('all');

    const normalizeDeepLinkConversation = (raw: any) => {
      const c = { ...raw };
      const extractedHandoffUser = extractAssignedIdFromHandoff(c.bot_handoff_reason);
      if (!c.assigned_user_id && extractedHandoffUser) {
        c.assigned_user_id = extractedHandoffUser;
        c.assigned_to = extractedHandoffUser;
      }
      const effectiveAssignedId = extractAssignedIdFromConv(c);
      if (effectiveAssignedId) {
        c.assigned_user_id = effectiveAssignedId;
        c.assigned_to = c.assigned_to || effectiveAssignedId;
        const mappedAgentName =
          agentNamesMapRef.current.get(effectiveAssignedId.toLowerCase()) || null;
        if (
          mappedAgentName &&
          (!c.assigned_user_name || isGenericPlaceholderAgentName(c.assigned_user_name))
        ) {
          c.assigned_user_name = mappedAgentName;
        }
      }
      const isClosed =
        String(c.status || '').toUpperCase() === 'CLOSED' ||
        String(c.status || '').toLowerCase() === 'finalizado' ||
        String(c.kanban_stage || '').toLowerCase() === 'finalizado' ||
        String(c.kanban_stage || '').toUpperCase() === 'CLOSED';
      const isHuman =
        !isClosed &&
        (c.is_human_controlled === true ||
          Boolean(c.assigned_user_id) ||
          Boolean(c.assigned_to) ||
          c.status === 'human_takeover' ||
          c.status === 'HUMAN');
      const stage = isClosed
        ? 'finalizado'
        : c.kanban_stage || c.stage || (isHuman ? 'em_atendimento' : 'ia_atendendo');

      return {
        ...c,
        contact: c.contact || { name: 'Cliente sem nome', phone_number: targetPhone || '' },
        is_human_controlled: isHuman,
        is_bot_active: !isClosed && !isHuman && c.is_bot_active !== false,
        kanban_stage: stage,
        stage,
      };
    };

    const openTargetConversationNow = (convRecord: any) => {
      const normalized = normalizeDeepLinkConversation(convRecord);
      const isClosedConv =
        String(normalized.status || '').toUpperCase() === 'CLOSED' ||
        String(normalized.status || '').toLowerCase() === 'finalizado' ||
        String(normalized.kanban_stage || '').toLowerCase() === 'finalizado' ||
        String(normalized.kanban_stage || '').toUpperCase() === 'CLOSED';

      // 3. Ajusta a aba da lista lateral automaticamente ('finalizadas' ou 'todos')
      setFilter(isClosedConv ? 'finalizadas' : 'todos');

      // Insere/mescla a conversa no topo de conversations sem duplicar
      setConversations((prev) => [
        normalized,
        ...prev.filter((item) => String(item.id) !== String(normalized.id)),
      ]);

      // 4. Seleciona a conversa, só então alterna para 'CHAT' no mobile, e carrega o histórico de mensagens
      userClosedChatRef.current = false;
      selectedChatIdRef.current = String(normalized.id);
      prepareConversationTransition(normalized);
      setSelectedConversation(normalized);
      setChatDisplayMode('SPLIT');
      setActiveView('CHAT');
      void fetchMessagesRef.current(String(normalized.id), { background: false });

      // 5. Limpa o gatilho para não prender a navegação futura
      clearDeepLinkTrigger();
    };

    // 2. Verifica primeiro se a conversa já existe em memória
    const existingLocal = conversationsRef.current.find(
      (c) => String(c?.id) === targetConvId
    );
    if (existingLocal) {
      openTargetConversationNow(existingLocal);
      return;
    }

    // Se não existir localmente (ex.: conversa antiga/finalizada fora do .limit(100)), busca direto pelo endpoint leve GET /api/v1/chat/conversations/:id
    let isCancelled = false;
    (async () => {
      try {
        const effectiveStoreId =
          targetStoreId ||
          tenantId ||
          localUser?.tenant_id ||
          currentUser?.tenant_id ||
          localStorage.getItem('ff_tenant_id') ||
          'default';
        const effectiveActorId = String(effectiveUserId || userId || '').trim();

        const headers: Record<string, string> = {
          'x-tenant-id': effectiveStoreId,
        };
        if (effectiveActorId) headers['x-user-id'] = effectiveActorId;
        if (cleanRole) headers['x-user-role'] = String(cleanRole);

        try {
          const { data: sessionData } = await supabase.auth.getSession();
          if (sessionData?.session?.access_token) {
            headers['authorization'] = `Bearer ${sessionData.session.access_token}`;
          }
        } catch (_) {}

        const qs = new URLSearchParams({
          tenantId: effectiveStoreId,
          storeId: effectiveStoreId,
        });
        if (effectiveActorId) qs.set('userId', effectiveActorId);
        if (cleanRole) qs.set('role', String(cleanRole));
        if (targetPhone) qs.set('phone', targetPhone);

        const res = await fetch(
          `/api/v1/chat/conversations/${encodeURIComponent(targetConvId)}?${qs.toString()}`,
          { headers }
        );

        if (isCancelled) return;

        const json = await res.json().catch(() => ({}));
        if (isCancelled) return;

        if (!res.ok || !json?.data?.id) {
          setActiveView('LIST');
          if (res.status === 403) {
            toast.error(json?.error || 'Sem permissão para abrir esta conversa.');
          } else if (res.status === 404) {
            toast.error(json?.error || 'Conversa não encontrada ou removida.');
          } else {
            toast.error(json?.error || 'Erro ao abrir a conversa. Tente novamente.');
          }
          clearDeepLinkTrigger();
          return;
        }

        openTargetConversationNow(json.data);
      } catch {
        if (!isCancelled) {
          setActiveView('LIST');
          toast.error('Erro de conexão ao abrir a conversa selecionada.');
          clearDeepLinkTrigger();
        }
      }
    })();

    return () => {
      isCancelled = true;
      if (!completed) {
        lastHandledDeepLinkKeyRef.current = null;
      }
    };
  }, [
    initialConversationRequest?.conversationId,
    initialConversationRequest?.requestedAt,
    initialConversationRequest?.storeId,
    initialConversationRequest?.customerPhone,
    tenantId,
  ]);

  const hasOrderInConversation = (conv?: any): boolean => {
    const targetConv = conv || selectedConversation;
    if (!targetConv?.id) return false;
    const targetConvId = String(targetConv.id);
    if (conversationsWithOrderRef.current.has(targetConvId)) {
      return true;
    }
    if (selectedConversation?.id && String(selectedConversation.id) === targetConvId) {
      const recentCutoff = Date.now() - 8 * 60 * 60 * 1000;
      const ordersList = Array.isArray(customerOrders) ? customerOrders : [];
      const hasRecentOrder = ordersList.some((ord: any) => {
        const ts = new Date(ord?.created_at || ord?.date || 0).getTime();
        return Number.isFinite(ts) && ts >= recentCutoff;
      });
      if (hasRecentOrder) return true;
      const msgsList = Array.isArray(messages) ? messages : [];
      return msgsList.some((m: any) => {
        const txt = String(m?.content || '').toUpperCase();
        return txt.includes('RESUMO DO PEDIDO') || txt.includes('NOVO PEDIDO RECEBIDO');
      });
    }
    return false;
  };

  const executeFinalize = async (
    conversation: any,
    closeReason: string = 'sem_motivo'
  ): Promise<boolean> => {
    const targetConv = conversation || selectedConversation;
    if (!targetConv?.id || isFinalizingRef.current) return false;

    const convId = String(targetConv.id);
    const currentTenantId = resolveActiveChatTenantId(targetConv);

    isFinalizingRef.current = true;
    setIsFinalizing(true);
    setPendingFinalizeReason(closeReason);

    try {
      const headers = await getAssignmentAuthHeaders(currentTenantId);
      const res = await fetch(`/api/v1/chat/conversations/${convId}/stage`, {
        method: 'POST',
        headers,
        body: JSON.stringify({
          storeId: currentTenantId,
          tenantId: currentTenantId,
          stage: 'finalizado',
          kanban_stage: 'finalizado',
          closeReason,
          userId: effectiveUserId || userId || undefined,
          role: cleanRole || undefined,
        }),
      });

      const json = await res.json().catch(() => ({}));
      if (!res.ok) {
        const errMsg =
          json?.error ||
          json?.message ||
          `Não foi possível finalizar o atendimento (Erro ${res.status}).`;
        toast.error(errMsg);
        return false;
      }

      const patch = {
        status: 'CLOSED',
        kanban_stage: 'finalizado',
        stage: 'finalizado',
        close_reason: closeReason,
        is_bot_active: false,
        is_human_controlled: false,
        assigned_user_id: null,
        assigned_to: null,
        assigned_user_name: null,
        assigned_at: null,
      };

      optimisticLockRef.current[convId] = {
        until: Date.now() + 15000,
        patch,
      };

      setFinalizeModalConversation(null);
      setConversations((prev) =>
        prev.map((c) => (String(c.id) === convId ? { ...c, ...patch } : c))
      );

      if (
        String(selectedChatIdRef.current || '') === convId ||
        String(selectedConversation?.id || '') === convId
      ) {
        userClosedChatRef.current = true;
        selectedChatIdRef.current = null;
        lastTransitionedConvIdRef.current = null;
        scrolledInitialConvIdRef.current = null;
        prevMessagesCountRef.current = 0;
        setSelectedConversation(null);
        setMessages([]);
        setIsLoadingMessages(false);
        setCustomerOrders([]);
        setContinuousUseData(null);
        setExpandedOrderIds([]);
        setIsFetchingContext(false);
        setActiveView('LIST');
      }

      toast.success('Atendimento finalizado.');
      return true;
    } catch (e: any) {
      toast.error(
        e?.message || 'Erro de conexão ao finalizar atendimento. Tente novamente.'
      );
      return false;
    } finally {
      isFinalizingRef.current = false;
      setIsFinalizing(false);
      setPendingFinalizeReason(null);
    }
  };

  const handleRequestFinalize = (conversation: any, event?: React.MouseEvent) => {
    event?.stopPropagation();
    setIsMenuOpen(false);
    setIsLabelPopoverOpen(false);
    const targetConv = conversation || selectedConversation;
    if (!targetConv?.id || isFinalizingRef.current) return;
    if (hasOrderInConversation(targetConv)) {
      void executeFinalize(targetConv, 'venda_fechada');
      return;
    }
    setFinalizeModalConversation(targetConv);
  };

  // Estados de trava visual da conversa selecionada (A = Livre / B = Minha / C = Outro colega)
  const selectedIsClosed = Boolean(
    selectedConversation &&
      (selectedConversation.status === 'CLOSED' ||
        selectedConversation.status === 'finalizado' ||
        selectedConversation.kanban_stage === 'CLOSED' ||
        selectedConversation.kanban_stage === 'finalizado')
  );
  const selectedAssignedId = extractAssignedIdFromConv(selectedConversation);
  const selectedHasAssignee = Boolean(selectedAssignedId) && !selectedIsClosed;
  const selectedIsAssignedToMe = Boolean(
    selectedHasAssignee && isConversationAssignedToIdentifiers(selectedConversation, operatorIdentifiers)
  );
  const selectedIsAssignedToOther = selectedHasAssignee && !selectedIsAssignedToMe;
  const selectedResolvedRealName = resolveConversationAssigneeRealName(selectedConversation);
  const selectedAssigneeFullName = selectedResolvedRealName || 'Colega da equipe';
  const selectedAssigneeFirstName = formatFirstName(selectedResolvedRealName, 'Colega');
  const selectedAssignedAtLabel = formatAssignedTime(
    selectedConversation?.assigned_at || selectedConversation?.updated_at
  );

  const activeFilterCount =
    (selectedInboxId !== 'all' && selectedInboxId !== 'none' ? 1 : 0) +
    (selectedTeamId !== 'all' ? 1 : 0) +
    (selectedTagId !== 'all' ? 1 : 0);

  const handleToggleRightPanelTab = (tab: 'cliente' | 'catalogo' | 'pedido') => {
    if (isRightPanelOpen && sidebarTab === tab) {
      setIsRightPanelOpen(false);
    } else {
      setSidebarTab(tab);
      setIsRightPanelOpen(true);
    }
  };

  return (
    <div
      className={`flex flex-col flex-1 min-h-0 h-full max-h-full md:rounded-xl md:shadow-lg overflow-hidden border-0 md:border relative ${
        isDarkTheme ? 'bg-[#111b21] md:border-[#222d34]' : 'bg-white md:border-gray-200'
      }`}
    >
      {/* GLOBAL TOP BAR: Barra única compacta (h-11 / ~44px) com Kanban / Chat em Lista + Tema Claro/Escuro */}
      <div
        className={`h-11 px-3 border-b flex items-center justify-between z-30 flex-shrink-0 ${
          isDarkTheme
            ? 'bg-[#202c33] border-[#2a3942] text-[#e9edef]'
            : 'bg-[#f0f2f5] border-gray-200 text-gray-900'
        }`}
      >
        <div className="flex items-center gap-2 min-w-0">
          <div className="w-7 h-7 rounded-lg bg-[#00a884]/15 flex items-center justify-center shrink-0">
            <MessageSquare className="w-4 h-4 text-[#00a884]" />
          </div>
          <h1 className="font-black text-xs md:text-sm tracking-tight truncate">
            Central de Atendimento FarmaFlow
          </h1>
        </div>

        <div className="flex items-center gap-2 shrink-0">
          <div
            className={`flex items-center p-0.5 rounded-lg border ${
              isDarkTheme
                ? 'bg-[#111b21] border-[#2a3942]'
                : 'bg-white border-gray-200 shadow-2xs'
            }`}
          >
            <button
              type="button"
              onClick={() => setChatDisplayMode('KANBAN')}
              className={`flex items-center gap-1.5 px-2.5 py-1 rounded-md text-[11px] font-bold transition-all cursor-pointer ${
                chatDisplayMode === 'KANBAN'
                  ? isDarkTheme
                    ? 'bg-[#202c33] text-purple-300 shadow-xs'
                    : 'bg-purple-50 text-purple-700 shadow-xs'
                  : isDarkTheme
                    ? 'text-[#8696a0] hover:text-[#e9edef]'
                    : 'text-gray-600 hover:text-gray-900'
              }`}
            >
              <Kanban size={13} />
              <span className="hidden sm:inline">Painel Kanban</span>
              <span className="sm:hidden">Kanban</span>
            </button>

            <button
              type="button"
              onClick={() => setChatDisplayMode('SPLIT')}
              className={`flex items-center gap-1.5 px-2.5 py-1 rounded-md text-[11px] font-bold transition-all cursor-pointer ${
                chatDisplayMode === 'SPLIT'
                  ? isDarkTheme
                    ? 'bg-[#00a884] text-white shadow-xs'
                    : 'bg-emerald-600 text-white shadow-xs'
                  : isDarkTheme
                    ? 'text-[#8696a0] hover:text-[#e9edef]'
                    : 'text-gray-600 hover:text-gray-900'
              }`}
            >
              <LayoutList size={13} />
              <span className="hidden sm:inline">Chat em Lista</span>
              <span className="sm:hidden">Lista</span>
            </button>
          </div>

          <button
            type="button"
            onClick={() => setIsNewConversationModalOpen(true)}
            title="Iniciar nova conversa digitando o número do cliente"
            className="flex items-center gap-1.5 px-2.5 py-1.5 rounded-lg text-[11px] font-bold bg-[#00a884] hover:bg-[#008f6f] text-white shadow-xs transition-colors cursor-pointer"
          >
            <MessageSquarePlus size={13} />
            <span className="hidden sm:inline">Nova Conversa</span>
          </button>

          <button
            type="button"
            onClick={toggleChatTheme}
            title={isDarkTheme ? 'Alternar para Modo Claro (WhatsApp Web)' : 'Alternar para Modo Escuro (WhatsApp Web Dark)'}
            className={`p-1.5 rounded-lg border transition-colors cursor-pointer ${
              isDarkTheme
                ? 'bg-[#111b21] border-[#2a3942] text-amber-400 hover:bg-[#2a3942]'
                : 'bg-white border-gray-200 text-gray-600 hover:bg-gray-100 hover:text-gray-900'
            }`}
          >
            {isDarkTheme ? <Sun size={14} /> : <Moon size={14} />}
          </button>
        </div>
      </div>

      {chatDisplayMode === 'KANBAN' ? (
        <div
          className="flex-1 min-h-0 overflow-hidden relative"
          onContextMenu={(e) => {
            if (!isManagerOrAdmin) return;
            const target = e.target as HTMLElement | null;
            const cardEl = target?.closest?.('[id^="kanban-card-"]') as HTMLElement | null;
            if (!cardEl) return;
            const convId = cardEl.id.slice('kanban-card-'.length);
            const conv = conversations.find((c: any) => String(c.id) === convId);
            if (!conv) return;
            e.preventDefault();
            e.stopPropagation();
            setHoveredKanbanCard(null);
            setConversationContextMenu({ conv, x: e.clientX, y: e.clientY, openedAt: Date.now() });
          }}
          onMouseOver={(e) => {
            if (!isManagerOrAdmin) return;
            const target = e.target as HTMLElement | null;
            if (target?.closest?.('[data-kanban-conv-trigger="true"]')) return;
            const cardEl = target?.closest?.('[id^="kanban-card-"]') as HTMLElement | null;
            if (!cardEl) {
              if (hoveredKanbanCard) setHoveredKanbanCard(null);
              return;
            }
            const convId = cardEl.id.slice('kanban-card-'.length);
            if (hoveredKanbanCard && String(hoveredKanbanCard.conv?.id) === convId) return;
            const conv = conversations.find((c: any) => String(c.id) === convId);
            if (!conv) return;
            const rect = cardEl.getBoundingClientRect();
            setHoveredKanbanCard({
              conv,
              top: Math.max(8, rect.top + 6),
              left: Math.max(8, rect.right - 30),
            });
          }}
          onMouseLeave={() => {
            if (hoveredKanbanCard) setHoveredKanbanCard(null);
          }}
          onScrollCapture={() => {
            if (hoveredKanbanCard) setHoveredKanbanCard(null);
          }}
        >
          <ChatKanban
            tenantId={tenantId}
            currentUser={localUser}
            userRole={cleanRole}
            conversations={kanbanConversations}
            onConversationsChange={(updated) =>
              setConversations(
                Array.isArray(updated)
                  ? updated.map((c: any) => ({
                      ...c,
                      labels: Array.isArray(c.labels)
                        ? c.labels.filter((l: any) => !l?.isVirtualSla)
                        : [],
                    }))
                  : updated
              )
            }
            onOpenConversation={handleOpenFromKanban}
            inboxes={inboxes}
            allowedInboxIds={allowedInboxIds}
            operatorIdentifiers={operatorIdentifiers}
            teams={teams}
            availableLabels={availableLabels}
            onRefresh={fetchConversations}
            searchQuery={searchQuery}
            onSearchQueryChange={setSearchQuery}
            selectedInboxId={selectedInboxId}
            onSelectedInboxIdChange={setSelectedInboxId}
            selectedTeamId={selectedTeamId}
            onSelectedTeamIdChange={setSelectedTeamId}
            selectedTagId={selectedTagId}
            onSelectedTagIdChange={setSelectedTagId}
          />

          {/* Gatilho discreto ⋮ no hover de cards do Kanban (apenas para gerentes/admins) */}
          {isManagerOrAdmin && hoveredKanbanCard && !conversationContextMenu && (
            <button
              type="button"
              data-kanban-conv-trigger="true"
              onPointerDown={(e) => e.stopPropagation()}
              onClick={(e) => {
                e.stopPropagation();
                const rect = (e.currentTarget as HTMLElement).getBoundingClientRect();
                const conv = hoveredKanbanCard.conv;
                setHoveredKanbanCard(null);
                setConversationContextMenu({
                  conv,
                  x: rect.right,
                  y: rect.bottom + 4,
                  openedAt: Date.now(),
                });
              }}
              title="Mais ações da conversa"
              aria-label="Mais ações da conversa"
              style={{
                top: hoveredKanbanCard.top,
                left: hoveredKanbanCard.left,
              }}
              className={`fixed z-[80] w-6 h-6 rounded-md border shadow-sm flex items-center justify-center transition-colors cursor-pointer ${
                isDarkTheme
                  ? 'bg-[#202c33]/95 border-[#3b4a54] text-[#aebac1] hover:text-white hover:bg-[#2a3942]'
                  : 'bg-white/95 border-gray-200 text-gray-500 hover:text-gray-800 hover:bg-gray-100'
              }`}
            >
              <MoreVertical className="w-3.5 h-3.5" />
            </button>
          )}
        </div>
      ) : (
        <div className="flex flex-1 min-h-0 overflow-hidden relative">
          {/* COLUMN 1: Lista de Conversas Estilo WhatsApp Web */}
          <div
            className={`${
              activeView === 'LIST' ? 'flex' : 'hidden'
            } md:flex w-full md:w-[290px] lg:w-[320px] xl:w-[340px] shrink-0 h-full min-h-0 overflow-hidden border-r flex-col absolute inset-0 md:relative z-20 ${
              isDarkTheme
                ? 'bg-[#111b21] border-[#222d34]'
                : 'bg-white border-gray-200'
            }`}
          >
            {/* Topo Compacto da Coluna Esquerda */}
            <div
              className={`px-3 py-2 border-b flex-shrink-0 space-y-2 relative ${
                isDarkTheme
                  ? 'bg-[#111b21] border-[#222d34]'
                  : 'bg-white border-gray-100'
              }`}
            >
              {/* Linha 1: Título Conversas + Contador em linha + Botão WhatsApp + Botão Filtros */}
              <div className="flex items-center justify-between gap-1.5">
                <div className="flex items-center gap-2 min-w-0">
                  <h2
                    className={`text-sm font-black tracking-tight truncate ${
                      isDarkTheme ? 'text-[#e9edef]' : 'text-gray-900'
                    }`}
                  >
                    Conversas
                  </h2>
                  <span
                    className={`text-[11px] font-bold px-2 py-0.5 rounded-full whitespace-nowrap ${
                      isDarkTheme
                        ? 'bg-[#202c33] text-[#8696a0]'
                        : 'bg-gray-100 text-gray-600'
                    }`}
                    title={`${atendimentosHoje} atendimentos hoje • ${aguardandoFila} aguardando na fila`}
                  >
                    {atendimentosHoje} hoje •{' '}
                    <span className={aguardandoFila > 0 ? 'text-orange-500 font-black' : ''}>
                      {aguardandoFila} fila
                    </span>
                  </span>
                </div>

                <div className="flex items-center gap-1 shrink-0">
                  <button
                    type="button"
                    onClick={() => setIsNewConversationModalOpen(true)}
                    title="Iniciar nova conversa manualmente"
                    className={`flex items-center gap-1 text-[11px] font-bold px-2 py-1 rounded-lg border transition-all cursor-pointer ${
                      isDarkTheme
                        ? 'bg-[#00a884] text-white border-[#00a884] hover:bg-[#008f6f]'
                        : 'bg-[#00a884] text-white border-[#00a884] hover:bg-[#008f6f]'
                    }`}
                  >
                    <MessageSquarePlus className="w-3.5 h-3.5" />
                    <span className="hidden sm:inline">Nova</span>
                  </button>

                  {!isOperador && (
                    <button
                      type="button"
                      onClick={() => setIsConnectModalOpen(true)}
                      title="Conectar WhatsApp Evolution"
                      className={`flex items-center gap-1 text-[11px] font-bold px-2 py-1 rounded-lg border transition-all cursor-pointer ${
                        isDarkTheme
                          ? 'bg-[#00a884]/15 text-[#00a884] border-[#00a884]/30 hover:bg-[#00a884]/25'
                          : 'text-emerald-700 bg-emerald-50 hover:bg-emerald-100 border-emerald-200'
                      }`}
                    >
                      <Smartphone className="w-3.5 h-3.5" />
                      <span>WhatsApp</span>
                    </button>
                  )}

                  <div className="relative">
                    <button
                      type="button"
                      onClick={() => setIsFiltersOpen((prev) => !prev)}
                      title="Filtrar por Setor, Time ou Etiqueta"
                      className={`relative p-1.5 rounded-lg border transition-colors flex items-center gap-1 text-[11px] font-bold cursor-pointer ${
                        isFiltersOpen || activeFilterCount > 0
                          ? isDarkTheme
                            ? 'bg-[#00a884]/20 text-[#00a884] border-[#00a884]/40'
                            : 'bg-emerald-50 text-emerald-700 border-emerald-200'
                          : isDarkTheme
                            ? 'bg-[#202c33] text-[#aebac1] border-[#2a3942] hover:bg-[#2a3942]'
                            : 'bg-gray-50 text-gray-600 border-gray-200 hover:bg-gray-100'
                      }`}
                    >
                      <SlidersHorizontal className="w-3.5 h-3.5" />
                      <span className="hidden xl:inline">Filtros</span>
                      {activeFilterCount > 0 && (
                        <span className="min-w-[16px] h-4 px-1 rounded-full bg-[#00a884] text-white text-[10px] font-black flex items-center justify-center">
                          {activeFilterCount}
                        </span>
                      )}
                    </button>

                    {/* Popover Limpo de Filtros (Setor, Time/Atendente e Tags) */}
                    {isFiltersOpen && (
                      <>
                        <div
                          className="fixed inset-0 z-40"
                          onClick={() => setIsFiltersOpen(false)}
                        />
                        <div
                          className={`absolute right-0 top-full mt-1.5 w-64 rounded-xl shadow-2xl border p-3 z-50 space-y-2.5 animate-in fade-in zoom-in-95 duration-150 ${
                            isDarkTheme
                              ? 'bg-[#202c33] border-[#2a3942] text-[#e9edef]'
                              : 'bg-white border-gray-200 text-gray-800'
                          }`}
                        >
                          <div className="flex items-center justify-between">
                            <span className="text-xs font-black">Filtros de Atendimento</span>
                            {activeFilterCount > 0 && (
                              <button
                                type="button"
                                onClick={() => {
                                  setSelectedInboxId('all');
                                  setSelectedTeamId('all');
                                  setSelectedTagId('all');
                                }}
                                className="text-[11px] font-bold text-[#00a884] hover:underline cursor-pointer"
                              >
                                Limpar
                              </button>
                            )}
                          </div>

                          {/* Setor / Inbox */}
                          {(!isOperador || inboxes.length > 1) ? (
                            <div className="space-y-1">
                              <label className="text-[10px] font-bold uppercase tracking-wider opacity-70 block">
                                Setor / Caixa
                              </label>
                              <div className="relative">
                                <Inbox className="w-3.5 h-3.5 absolute left-2.5 top-2.5 opacity-50" />
                                <select
                                  value={selectedInboxId}
                                  onChange={(e) => setSelectedInboxId(e.target.value)}
                                  className={`w-full text-xs rounded-lg pl-8 pr-2.5 py-1.5 outline-none font-bold border ${
                                    isDarkTheme
                                      ? 'bg-[#111b21] border-[#2a3942] text-[#e9edef]'
                                      : 'bg-gray-50 border-gray-200 text-gray-700'
                                  }`}
                                >
                                  <option value="all">Todas as Caixas (Inboxes)</option>
                                  {inboxes.map((inbox) => (
                                    <option key={inbox.id} value={inbox.id}>
                                      {inbox.name}
                                    </option>
                                  ))}
                                </select>
                              </div>
                            </div>
                          ) : inboxes.length === 1 ? (
                            <div className="text-xs font-bold px-2.5 py-1.5 rounded-lg bg-[#00a884]/10 text-[#00a884] flex items-center gap-1.5">
                              <Inbox className="w-3.5 h-3.5" />
                              <span>Setor: {inboxes[0].name}</span>
                            </div>
                          ) : null}

                          {/* Time / Atendente */}
                          <div className="space-y-1">
                            <label className="text-[10px] font-bold uppercase tracking-wider opacity-70 block">
                              Time / Atendentes
                            </label>
                            <div className="relative">
                              <Users className="w-3.5 h-3.5 absolute left-2.5 top-2.5 opacity-50" />
                              <select
                                value={selectedTeamId}
                                onChange={(e) => setSelectedTeamId(e.target.value)}
                                className={`w-full text-xs rounded-lg pl-8 pr-2.5 py-1.5 outline-none font-bold border ${
                                  isDarkTheme
                                    ? 'bg-[#111b21] border-[#2a3942] text-[#e9edef]'
                                    : 'bg-gray-50 border-gray-200 text-gray-700'
                                }`}
                              >
                                <option value="all">Todos os Times</option>
                                {teams.map((t) => (
                                  <option key={t.id} value={t.id}>
                                    {t.name}
                                  </option>
                                ))}
                              </select>
                            </div>
                          </div>

                          {/* Tags */}
                          <div className="space-y-1">
                            <label className="text-[10px] font-bold uppercase tracking-wider opacity-70 block">
                              Etiqueta (Tag)
                            </label>
                            <div className="relative">
                              <span className="w-3.5 h-3.5 absolute left-2.5 top-2 text-xs">🏷️</span>
                              <select
                                value={selectedTagId}
                                onChange={(e) => setSelectedTagId(e.target.value)}
                                className={`w-full text-xs rounded-lg pl-8 pr-2.5 py-1.5 outline-none font-bold border ${
                                  isDarkTheme
                                    ? 'bg-[#111b21] border-[#2a3942] text-[#e9edef]'
                                    : 'bg-gray-50 border-gray-200 text-gray-700'
                                }`}
                              >
                                <option value="all">Todas as Tags</option>
                                {availableLabels.map((l) => (
                                  <option key={l.id} value={l.id}>
                                    {l.name}
                                  </option>
                                ))}
                              </select>
                            </div>
                          </div>
                        </div>
                      </>
                    )}
                  </div>
                </div>
              </div>

              {/* Linha 2: Campo de busca estilo WhatsApp Web */}
              <div className="relative">
                <Search
                  className={`w-3.5 h-3.5 absolute left-3 top-1/2 -translate-y-1/2 ${
                    isDarkTheme ? 'text-[#8696a0]' : 'text-gray-400'
                  }`}
                />
                <input
                  type="text"
                  placeholder="Pesquisar ou começar uma nova conversa"
                  className={`w-full pl-8 pr-7 py-1.5 rounded-lg text-xs outline-none transition-colors ${
                    isDarkTheme
                      ? 'bg-[#202c33] text-[#e9edef] placeholder-[#8696a0] focus:bg-[#2a3942]'
                      : 'bg-[#f0f2f5] text-gray-800 placeholder-gray-500 focus:bg-white focus:ring-1 focus:ring-[#00a884]'
                  }`}
                  value={searchQuery}
                  onChange={(e) => setSearchQuery(e.target.value)}
                />
                {searchQuery && (
                  <button
                    type="button"
                    onClick={() => setSearchQuery('')}
                    className="absolute right-2.5 top-1/2 -translate-y-1/2 text-gray-400 hover:text-gray-600"
                  >
                    <X className="w-3.5 h-3.5" />
                  </button>
                )}
              </div>

              {/* Linha 3: Pílulas compactas sem barra de rolagem horizontal (Aguardando / Meus / Equipe / Todos / Finalizadas) */}
              <div className="flex flex-wrap items-center gap-1 pt-0.5">
                {FILTER_TABS.map((tab) => {
                  const isActive = urgencyFilter === 'none' && filter.toLowerCase().trim() === tab.id;
                  const count =
                    tab.id === 'aguardando'
                      ? tabCounters.aguardando
                      : tab.id === 'meus'
                        ? tabCounters.meus
                        : tab.id === 'equipe'
                          ? tabCounters.equipe
                          : tab.id === 'todos'
                            ? tabCounters.todos
                            : tabCounters.finalizadas;
                  return (
                    <button
                      key={tab.id}
                      type="button"
                      onClick={() => {
                        setUrgencyFilter('none');
                        setFilter(tab.id);
                      }}
                      className={`px-2 py-1 rounded-full text-[11px] font-bold transition-all flex items-center gap-1 cursor-pointer ${
                        isActive
                          ? tab.id === 'aguardando'
                            ? isDarkTheme
                              ? 'bg-amber-500/25 text-amber-300'
                              : 'bg-amber-100 text-amber-800'
                            : isDarkTheme
                              ? 'bg-[#00a884]/25 text-[#00a884]'
                              : 'bg-[#e7fce3] text-[#008069]'
                          : isDarkTheme
                            ? 'bg-[#202c33] text-[#8696a0] hover:bg-[#2a3942] hover:text-[#e9edef]'
                            : 'bg-[#f0f2f5] text-gray-600 hover:bg-gray-200/70 hover:text-gray-900'
                      }`}
                    >
                      <span>{tab.label}</span>
                      <span
                        className={`text-[10px] px-1 rounded-full font-black ${
                          isActive
                            ? tab.id === 'aguardando'
                              ? isDarkTheme
                                ? 'text-amber-300'
                                : 'text-amber-800'
                              : isDarkTheme
                                ? 'text-[#00a884]'
                                : 'text-[#008069]'
                            : tab.id === 'aguardando' && count > 0
                              ? 'text-amber-600'
                              : isDarkTheme
                                ? 'text-[#8696a0]'
                                : 'text-gray-500'
                        }`}
                      >
                        {count}
                      </span>
                    </button>
                  );
                })}
              </div>

              {/* Pílulas rápidas de urgência SLA / Abandono */}
              {slaSettings.sla_alerts_enabled &&
                (urgencyCounts.slaBreached > 0 || urgencyCounts.abandoned > 0) && (
                  <div className="flex flex-wrap items-center gap-1.5 pt-1">
                    {urgencyCounts.slaBreached > 0 && (
                      <button
                        type="button"
                        onClick={() =>
                          setUrgencyFilter((prev) =>
                            prev === 'sla_breached' ? 'none' : 'sla_breached'
                          )
                        }
                        className={`px-2 py-0.5 rounded-full text-[10px] font-bold border transition-all flex items-center gap-1 cursor-pointer ${
                          urgencyFilter === 'sla_breached'
                            ? isDarkTheme
                              ? 'bg-red-500/30 text-red-200 border-red-400'
                              : 'bg-red-600 text-white border-red-600 shadow-2xs'
                            : isDarkTheme
                              ? 'bg-red-500/15 text-red-300 border-red-500/30 hover:bg-red-500/25'
                              : 'bg-red-50 text-red-700 border-red-200 hover:bg-red-100'
                        }`}
                      >
                        <span>🔴</span>
                        <span>
                          {urgencyCounts.slaBreached} sem 1ª resposta (&gt;
                          {slaSettings.sla_first_response_minutes}m)
                        </span>
                      </button>
                    )}

                    {urgencyCounts.abandoned > 0 && (
                      <button
                        type="button"
                        onClick={() =>
                          setUrgencyFilter((prev) =>
                            prev === 'abandoned' ? 'none' : 'abandoned'
                          )
                        }
                        className={`px-2 py-0.5 rounded-full text-[10px] font-bold border transition-all flex items-center gap-1 cursor-pointer ${
                          urgencyFilter === 'abandoned'
                            ? isDarkTheme
                              ? 'bg-orange-500/30 text-orange-200 border-orange-400'
                              : 'bg-orange-600 text-white border-orange-600 shadow-2xs'
                            : isDarkTheme
                              ? 'bg-orange-500/15 text-orange-300 border-orange-500/30 hover:bg-orange-500/25'
                              : 'bg-orange-50 text-orange-700 border-orange-200 hover:bg-orange-100'
                        }`}
                      >
                        <span>🟠</span>
                        <span>
                          {urgencyCounts.abandoned} abandonadas (&gt;{slaSettings.abandon_hours}h)
                        </span>
                      </button>
                    )}
                  </div>
                )}
            </div>

            {/* Lista de Contatos Estilo WhatsApp Web (~64px por item, sem rolagem horizontal) */}
            <div className="flex-1 min-h-0 overflow-y-auto overflow-x-hidden overscroll-y-contain divide-y divide-transparent">
              {displayedConversations.length === 0 && (
                <div className="flex flex-col items-center justify-center h-full text-gray-400 p-6 text-center space-y-2">
                  <MessageSquare size={36} className="opacity-30" />
                  <p className={`font-bold text-xs ${isDarkTheme ? 'text-[#e9edef]' : 'text-gray-700'}`}>
                    Nenhuma conversa encontrada
                  </p>
                  <p className={`text-[11px] max-w-xs ${isDarkTheme ? 'text-[#8696a0]' : 'text-gray-500'}`}>
                    {urgencyFilter === 'sla_breached'
                      ? 'Nenhuma conversa com SLA de 1ª resposta estourado no momento.'
                      : urgencyFilter === 'abandoned'
                        ? 'Nenhuma conversa abandonada sem retorno no momento.'
                        : searchQuery
                          ? `Nenhum resultado para "${searchQuery}".`
                          : filter === 'meus' || filter === 'minhas'
                            ? 'Você não possui atendimentos assumidos no momento.'
                            : filter === 'aguardando' || filter === 'nao_atribuidas'
                              ? 'Não há clientes aguardando na fila no momento.'
                              : filter === 'equipe'
                                ? 'Nenhum colega está atendendo conversas neste filtro.'
                                : filter === 'finalizadas'
                                  ? 'Nenhum atendimento finalizado neste filtro.'
                                  : 'Nenhuma conversa ativa no momento.'}
                  </p>
                  {(urgencyFilter !== 'none' || searchQuery || selectedInboxId !== 'all' || selectedTagId !== 'all' || selectedTeamId !== 'all') && (
                    <button
                      type="button"
                      onClick={() => {
                        setUrgencyFilter('none');
                        setSearchQuery('');
                        setSelectedInboxId('all');
                        setSelectedTagId('all');
                        setSelectedTeamId('all');
                      }}
                      className="mt-1 text-xs font-bold text-[#00a884] hover:underline cursor-pointer"
                    >
                      Limpar todos os filtros
                    </button>
                  )}
                </div>
              )}

              {displayedConversations.map((conv) => {
                const convSlaAlert = computeConversationSlaAlert(conv, nowTs, slaSettings);
                const inboxName = inboxes.find((i) => i.id === conv.inbox_id)?.name || 'Geral';
                const isGroup = Boolean(
                  conv.contact?.phone_number &&
                  String(conv.contact.phone_number).trim().endsWith('@g.us')
                );
                const contactDisplayName =
                  conv.contact?.name || conv.contact?.phone_number || 'Cliente';
                const isSelected = selectedConversation?.id === conv.id;
                const isClosed =
                  conv.status === 'CLOSED' || conv.kanban_stage === 'CLOSED';
                const isWaiting =
                  conv.status === 'waiting_routing' || conv.kanban_stage === 'waiting_routing';
                const initialLetter = String(contactDisplayName || 'C')
                  .trim()
                  .charAt(0)
                  .toUpperCase();

                return (
                  <div
                    key={conv.id}
                    onClick={(e) => {
                      if (
                        convLongPressTriggeredRef.current ||
                        Date.now() < suppressConvClickUntilRef.current
                      ) {
                        e.preventDefault();
                        e.stopPropagation();
                        return;
                      }
                      handleSelectConversation(conv);
                    }}
                    onContextMenu={(e) => {
                      if (!isManagerOrAdmin) return;
                      e.preventDefault();
                      e.stopPropagation();
                      if (convLongPressTriggeredRef.current) return;
                      setConversationContextMenu({
                        conv,
                        x: e.clientX,
                        y: e.clientY,
                        openedAt: Date.now(),
                      });
                    }}
                    onTouchStart={(e) => handleConvItemTouchStart(e, conv)}
                    onTouchMove={handleConvItemTouchMove}
                    onTouchEnd={handleConvItemTouchEnd}
                    onTouchCancel={handleConvItemTouchCancel}
                    className={`group relative px-3 py-2.5 min-h-[64px] cursor-pointer transition-colors flex items-center gap-3 border-b select-none [-webkit-touch-callout:none] ${
                      isSelected
                        ? isDarkTheme
                          ? 'bg-[#2a3942] border-[#222d34]'
                          : 'bg-[#f0f2f5] border-gray-100'
                        : isDarkTheme
                          ? 'bg-[#111b21] hover:bg-[#202c33] border-[#222d34]/70'
                          : 'bg-white hover:bg-[#f5f6f6] border-gray-100'
                    }`}
                  >
                    {/* Avatar Circular à Esquerda */}
                    <div
                      className={`w-11 h-11 rounded-full flex items-center justify-center shrink-0 font-bold text-sm select-none ${
                        isDarkTheme
                          ? 'bg-[#202c33] text-[#aebac1]'
                          : 'bg-[#dfe5e7] text-gray-600'
                      }`}
                    >
                      {initialLetter || <User className="w-5 h-5" />}
                    </div>

                    {/* Conteúdo em 2 linhas estilo WhatsApp Web */}
                    <div className="flex-1 min-w-0">
                      {/* Linha 1: Nome em destaque + Horário + Gatilho discreto ⋮ no hover */}
                      <div className="flex items-center justify-between gap-2">
                        <div className="flex items-center gap-1.5 min-w-0">
                          <span
                            className={`font-semibold text-[14px] truncate ${
                              isDarkTheme ? 'text-[#e9edef]' : 'text-[#111b21]'
                            }`}
                          >
                            {contactDisplayName}
                          </span>
                          {isGroup && (
                            <span
                              className={`text-[9px] font-bold px-1.5 py-0.5 rounded shrink-0 ${
                                isDarkTheme
                                  ? 'bg-[#00a884]/20 text-[#00a884] border border-[#00a884]/30'
                                  : 'bg-emerald-50 text-emerald-700 border border-emerald-200'
                              }`}
                            >
                              Grupo
                            </span>
                          )}
                        </div>
                        <div className="flex items-center gap-1 shrink-0">
                          <span
                            title={formatFullDateTimeTooltip(conv.last_message_at)}
                            className={`text-[11px] whitespace-nowrap ${
                              conv.unread_count > 0
                                ? 'text-[#00a884] font-bold'
                                : isDarkTheme
                                  ? 'text-[#8696a0]'
                                  : 'text-[#667781]'
                            }`}
                          >
                            {formatConversationListTimestamp(conv.last_message_at)}
                          </span>
                          {isManagerOrAdmin && (
                            <button
                              type="button"
                              onClick={(e) => {
                                e.stopPropagation();
                                const rect = (e.currentTarget as HTMLElement).getBoundingClientRect();
                                setConversationContextMenu({
                                  conv,
                                  x: rect.right,
                                  y: rect.bottom + 4,
                                  openedAt: Date.now(),
                                });
                              }}
                              title="Mais ações da conversa"
                              aria-label="Mais ações da conversa"
                              className={`p-0.5 rounded-md opacity-0 group-hover:opacity-100 focus:opacity-100 transition-opacity cursor-pointer ${
                                isDarkTheme
                                  ? 'text-[#aebac1] hover:text-white hover:bg-[#2a3942]'
                                  : 'text-gray-400 hover:text-gray-700 hover:bg-gray-200/70'
                              }`}
                            >
                              <MoreVertical className="w-3.5 h-3.5" />
                            </button>
                          )}
                        </div>
                      </div>

                      {/* Linha 2: Prévia da última mensagem truncada + Badge verde de não lidas */}
                      <div className="flex items-center justify-between gap-2 mt-0.5">
                        <p
                          className={`text-xs truncate flex-1 ${
                            isDarkTheme ? 'text-[#8696a0]' : 'text-[#667781]'
                          }`}
                        >
                          {conv.last_message_content || 'Nova conversa iniciada'}
                        </p>

                        <div className="flex items-center gap-1 shrink-0">
                          {Array.isArray(conv.labels) &&
                            conv.labels.slice(0, 2).map((lbl: any) => (
                              <span
                                key={lbl.id}
                                className="w-2 h-2 rounded-full shrink-0"
                                style={{ backgroundColor: lbl.color || '#10b981' }}
                                title={lbl.name}
                              />
                            ))}

                          {conv.unread_count > 0 && (
                            <span className="bg-[#25d366] text-white text-[10px] font-black min-w-[18px] h-[18px] px-1 rounded-full flex items-center justify-center">
                              {conv.unread_count}
                            </span>
                          )}
                        </div>
                      </div>

                      {/* Linha 3: Setor, Responsável e Badge discreta de SLA / Abandono */}
                      <div className="flex flex-wrap items-center gap-1 mt-1">
                        <span
                          className={`text-[9px] font-bold px-1.5 py-0.5 rounded max-w-[76px] truncate ${
                            isDarkTheme
                              ? 'bg-[#202c33] text-[#8696a0]'
                              : 'bg-gray-100 text-gray-600'
                          }`}
                          title={`Setor: ${inboxName}`}
                        >
                          {inboxName}
                        </span>

                        {isClosed ? (
                          <span className="text-[9px] font-bold px-1.5 py-0.5 rounded bg-slate-200/80 text-slate-700">
                            Fim
                          </span>
                        ) : extractAssignedIdFromConv(conv) ? (
                          (() => {
                            const convAssignedId = extractAssignedIdFromConv(conv);
                            const convIsMine = isConversationAssignedToIdentifiers(conv, operatorIdentifiers);
                            const realAssigneeName = resolveConversationAssigneeRealName(conv);
                            const firstName = convIsMine
                              ? 'Você'
                              : formatFirstName(realAssigneeName, 'Colega');
                            const badgeCls = convIsMine
                              ? isDarkTheme
                                ? 'bg-[#00a884]/20 text-[#00a884] border-[#00a884]/40'
                                : 'bg-emerald-50 text-emerald-700 border-emerald-200'
                              : getAgentBadgeColors(realAssigneeName || convAssignedId, isDarkTheme);
                            return (
                              <span
                                className={`text-[9px] font-bold px-1.5 py-0.5 rounded border max-w-[96px] truncate ${badgeCls}`}
                                title={
                                  convIsMine
                                    ? `Atendido por você${realAssigneeName ? ` (${realAssigneeName})` : ''}`
                                    : `Em atendimento com ${realAssigneeName || firstName}`
                                }
                              >
                                👤 {firstName}
                              </span>
                            );
                          })()
                        ) : (
                          <span
                            className={`text-[9px] font-bold px-1.5 py-0.5 rounded border ${
                              isDarkTheme
                                ? 'bg-amber-500/20 text-amber-300 border-amber-500/30'
                                : 'bg-amber-50 text-amber-700 border-amber-200'
                            }`}
                          >
                            Aguardando
                          </span>
                        )}

                        {convSlaAlert?.isSlaBreached && (
                          <span
                            className={`text-[9px] font-bold px-1.5 py-0.5 rounded border whitespace-nowrap ${
                              isDarkTheme
                                ? 'bg-red-500/20 text-red-300 border-red-500/40'
                                : 'bg-red-50 text-red-700 border-red-200'
                            }`}
                            title={`SLA de 1ª resposta excedido (${convSlaAlert.waitLabel})`}
                          >
                            ⏱ {convSlaAlert.waitLabel} sem resposta
                          </span>
                        )}

                        {convSlaAlert?.isSlaWarning && (
                          <span
                            className={`text-[9px] font-bold px-1.5 py-0.5 rounded border whitespace-nowrap ${
                              isDarkTheme
                                ? 'bg-amber-500/20 text-amber-300 border-amber-500/40'
                                : 'bg-amber-50 text-amber-800 border-amber-200'
                            }`}
                            title={`Próximo do limite de 1ª resposta (${convSlaAlert.waitLabel})`}
                          >
                            ⏱ {convSlaAlert.waitLabel}
                          </span>
                        )}

                        {convSlaAlert?.isAbandonedAlert && (
                          <span
                            className={`text-[9px] font-bold px-1.5 py-0.5 rounded border whitespace-nowrap ${
                              isDarkTheme
                                ? 'bg-orange-500/20 text-orange-300 border-orange-500/40'
                                : 'bg-orange-50 text-orange-800 border-orange-200'
                            }`}
                            title={`Cliente sem retorno há ${convSlaAlert.abandonLabel}`}
                          >
                            ⚠ Sem retorno há {convSlaAlert.abandonLabel}
                          </span>
                        )}
                      </div>
                    </div>
                  </div>
                );
              })}
            </div>
          </div>

          {/* COLUMN 2: Área Central de Mensagens Ampla e Familiar (Estilo WhatsApp Web) */}
          <div
            className={`${
              activeView === 'CHAT' ? 'flex' : 'hidden'
            } md:flex w-full md:flex-1 md:min-w-0 h-full min-h-0 overflow-hidden flex-col absolute inset-0 md:relative z-10 ${
              isDarkTheme ? 'bg-[#0b141a]' : 'bg-[#efeae2]'
            }`}
          >
            {selectedConversation ? (
              <>
                {/* Cabeçalho da conversa: substituído temporariamente pela Barra Contextual quando há mensagem selecionada */}
                {selectedMessageObj ? (
                  <ChatSelectedMessageHeaderBar
                    capabilities={getMessageCapabilities(selectedMessageObj)}
                    isDarkTheme={isDarkTheme}
                    onExitSelection={clearMessageSelection}
                    onReply={() => handleSelectedMsgReply(selectedMessageObj)}
                    onForward={() => handleSelectedMsgForward(selectedMessageObj)}
                    onCopy={() => void handleSelectedMsgCopy(selectedMessageObj)}
                    onDownloadMedia={() => handleSelectedMsgDownloadMedia(selectedMessageObj)}
                    onEdit={() => handleSelectedMsgEdit(selectedMessageObj)}
                    onDelete={() => handleSelectedMsgDelete(selectedMessageObj)}
                  />
                ) : (
                <div
                  className={`h-14 px-3 border-b flex items-center justify-between gap-2 z-20 relative flex-shrink-0 ${
                    isDarkTheme
                      ? 'bg-[#202c33] border-[#2a3942] text-[#e9edef]'
                      : 'bg-[#f0f2f5] border-gray-200 text-gray-800'
                  }`}
                >
                  {/* Esquerda: Avatar + Nome + Linha secundária compacta (Telefone • Setor • Bot/Humano • Tags) */}
                  <div className="flex items-center gap-2.5 min-w-0 flex-1">
                    <button
                      type="button"
                      onClick={handleBackToList}
                      title="Voltar para a lista de conversas"
                      className={`p-1.5 -ml-1 rounded-full shrink-0 transition-colors cursor-pointer ${
                        isDarkTheme
                          ? 'text-[#aebac1] hover:bg-[#2a3942]'
                          : 'text-gray-500 hover:text-gray-800 hover:bg-gray-200/70'
                      }`}
                    >
                      <ChevronLeft className="w-5 h-5" />
                    </button>

                    <div
                      className={`w-9 h-9 rounded-full flex items-center justify-center shrink-0 font-bold text-sm ${
                        isDarkTheme
                          ? 'bg-[#2a3942] text-[#e9edef]'
                          : 'bg-[#dfe5e7] text-gray-700'
                      }`}
                    >
                      {String(selectedConversation.contact?.name || 'C')
                        .trim()
                        .charAt(0)
                        .toUpperCase() || <User className="w-4 h-4" />}
                    </div>

                    <div className="min-w-0 flex-1">
                      <div className="flex items-center gap-1.5">
                        <h3
                          className={`font-bold text-sm leading-tight truncate ${
                            isDarkTheme ? 'text-[#e9edef]' : 'text-[#111b21]'
                          }`}
                        >
                          {selectedConversation.contact?.name}
                        </h3>
                        {String(selectedConversation.contact?.phone_number || '').trim().endsWith('@g.us') && (
                          <span
                            className={`text-[9px] font-bold px-1.5 py-0.5 rounded shrink-0 ${
                              isDarkTheme
                                ? 'bg-[#00a884]/20 text-[#00a884] border border-[#00a884]/30'
                                : 'bg-emerald-50 text-emerald-700 border border-emerald-200'
                            }`}
                          >
                            Grupo
                          </span>
                        )}
                        {selectedConversation.labels &&
                          selectedConversation.labels.map((lbl: any) => (
                            <span
                              key={lbl.id}
                              className="text-[9px] font-bold px-1.5 py-0.2 rounded text-white shrink-0"
                              style={{ backgroundColor: lbl.color }}
                            >
                              {lbl.name}
                            </span>
                          ))}
                      </div>

                      <div className="flex items-center gap-1.5 mt-0.5 overflow-hidden">
                        <span
                          className={`text-[11px] font-mono truncate ${
                            isDarkTheme ? 'text-[#8696a0]' : 'text-[#667781]'
                          }`}
                        >
                          {String(selectedConversation.contact?.phone_number || '')
                            .trim()
                            .toLowerCase()
                            .endsWith('@lid')
                            ? 'Contato WhatsApp'
                            : selectedConversation.contact?.phone_number}
                        </span>
                        <span className="text-[10px] opacity-40">•</span>
                        <span
                          className={`text-[10px] font-bold px-1.5 py-0.2 rounded shrink-0 ${
                            isDarkTheme
                              ? 'bg-[#111b21] text-[#00a884]'
                              : 'bg-indigo-100/80 text-indigo-700'
                          }`}
                        >
                          {inboxes.find((i) => i.id === selectedConversation.inbox_id)?.name ||
                            'Geral'}
                        </span>

                        {/* Bot IA Status Indicator & Toggle */}
                        <button
                          type="button"
                          onClick={handleToggleBot}
                          className={`text-[10px] font-bold px-1.5 py-0.2 rounded-full flex items-center gap-1 transition-all border shrink-0 cursor-pointer ${
                            selectedConversation.is_bot_active !== false
                              ? isDarkTheme
                                ? 'bg-purple-950/70 text-purple-300 border-purple-700/60'
                                : 'bg-purple-100 text-purple-800 border-purple-200 hover:bg-purple-200'
                              : isDarkTheme
                                ? 'bg-[#111b21] text-[#8696a0] border-[#2a3942]'
                                : 'bg-white text-gray-600 border-gray-200 hover:bg-gray-100'
                          }`}
                          title={
                            selectedConversation.is_bot_active !== false
                              ? 'Clique para pausar o robô de IA nesta conversa'
                              : 'Clique para reativar o robô de IA'
                          }
                        >
                          <span>
                            {selectedConversation.is_bot_active !== false
                              ? '🤖 IA'
                              : '👤 HUMANO'}
                          </span>
                          {selectedConversation.is_bot_active !== false && (
                            <span className="opacity-75 font-mono">
                              (
                              {selectedConversation.bot_interaction_count ??
                                (selectedConversation as any).bot_turns ??
                                (selectedConversation as any).turn_count ??
                                0}
                              /4)
                            </span>
                          )}
                        </button>
                      </div>
                    </div>
                  </div>

                  {/* Direita (Desktop): Etiquetas + Transferir + Finalizar/Assumir + Abas Retráteis (Cliente / Catálogo / Pedido) */}
                  <div className="hidden md:flex items-center gap-1.5 shrink-0">
                    {/* Label Manager Popover Trigger */}
                    <div className="relative">
                      <button
                        type="button"
                        onClick={() => setIsLabelPopoverOpen(!isLabelPopoverOpen)}
                        className={`px-2 py-1 rounded-lg text-[11px] font-bold border transition-colors flex items-center gap-1 cursor-pointer ${
                          isDarkTheme
                            ? 'bg-[#111b21] border-[#2a3942] text-[#aebac1] hover:bg-[#2a3942]'
                            : 'bg-white border-gray-200 text-gray-600 hover:bg-gray-100'
                        }`}
                        title="Gerenciar Etiquetas"
                      >
                        <span>Etiquetas +</span>
                      </button>

                      {isLabelPopoverOpen && (
                        <>
                          <div
                            className="fixed inset-0 z-40"
                            onClick={() => setIsLabelPopoverOpen(false)}
                          />
                          <div
                            className={`absolute right-0 mt-2 w-56 max-w-[calc(100vw-2rem)] border rounded-xl shadow-xl z-50 p-2 text-xs ${
                              isDarkTheme
                                ? 'bg-[#202c33] border-[#2a3942] text-[#e9edef]'
                                : 'bg-white border-gray-200 text-gray-700'
                            }`}
                          >
                            <p className="font-semibold mb-2 px-1">Gerenciar Etiquetas</p>
                            <div className="space-y-1 max-h-40 overflow-y-auto">
                              {availableLabels.length === 0 ? (
                                <p className="text-gray-400 text-[10px] p-2 text-center">
                                  Nenhuma etiqueta cadastrada
                                </p>
                              ) : (
                                availableLabels.map((lbl) => {
                                  const isChecked = (
                                    selectedConversation.labels || []
                                  ).some((l: any) => l.id === lbl.id);
                                  return (
                                    <button
                                      key={lbl.id}
                                      type="button"
                                      onClick={() => toggleLabelOnConversation(lbl.id)}
                                      className={`w-full flex items-center justify-between p-1.5 rounded-lg transition-colors text-left cursor-pointer ${
                                        isDarkTheme
                                          ? 'hover:bg-[#2a3942]'
                                          : 'hover:bg-gray-50'
                                      }`}
                                    >
                                      <div className="flex items-center gap-2">
                                        <span
                                          className="w-3 h-3 rounded-full"
                                          style={{ backgroundColor: lbl.color }}
                                        />
                                        <span className="font-medium">{lbl.name}</span>
                                      </div>
                                      <input
                                        type="checkbox"
                                        checked={isChecked}
                                        onChange={() => {}}
                                        className="rounded text-emerald-600 focus:ring-emerald-500 h-3.5 w-3.5"
                                      />
                                    </button>
                                  );
                                })
                              )}
                            </div>
                          </div>
                        </>
                      )}
                    </div>

                    {selectedIsAssignedToMe ? (
                      <>
                        <span
                          title="Atendido por você"
                          className={`inline-flex items-center gap-1 px-2 py-1 rounded-lg text-[10px] font-bold border shrink-0 ${
                            isDarkTheme
                              ? 'bg-[#00a884]/20 border-[#00a884]/40 text-[#00a884]'
                              : 'bg-emerald-50 border-emerald-200 text-emerald-700'
                          }`}
                        >
                          <User className="w-3 h-3" />
                          <span className="hidden 2xl:inline">Atendido por você</span>
                          <span className="2xl:hidden">Você</span>
                        </span>
                        <button
                          type="button"
                          disabled={isAssignmentActionLoading}
                          onClick={() => setIsTransferModalOpen(true)}
                          title="Transferir atendimento para outro colega ou departamento"
                          className={`px-2 py-1 text-[11px] font-bold rounded-lg border transition-colors cursor-pointer disabled:opacity-50 flex items-center gap-1 shrink-0 ${
                            isDarkTheme
                              ? 'bg-[#111b21] border-[#2a3942] text-[#e9edef] hover:bg-[#2a3942]'
                              : 'bg-white border-gray-200 text-gray-700 hover:bg-gray-100'
                          }`}
                        >
                          <Users className="w-3 h-3" />
                          <span className="hidden xl:inline">Transferir</span>
                        </button>
                        <button
                          type="button"
                          disabled={isAssignmentActionLoading}
                          onClick={handleReturnToQueue}
                          title="Devolver conversa para a fila Aguardando"
                          className={`px-2 py-1 text-[11px] font-bold rounded-lg border transition-colors cursor-pointer disabled:opacity-50 flex items-center gap-1 shrink-0 ${
                            isDarkTheme
                              ? 'bg-amber-950/40 border-amber-700/50 text-amber-300 hover:bg-amber-900/50'
                              : 'bg-amber-50 border-amber-200 text-amber-800 hover:bg-amber-100'
                          }`}
                        >
                          <RotateCcw className="w-3 h-3" />
                          <span className="hidden 2xl:inline">Devolver p/ fila</span>
                        </button>
                        <button
                          type="button"
                          disabled={isFinalizing || isAssignmentActionLoading}
                          onClick={(e) => handleRequestFinalize(selectedConversation, e)}
                          title="Finalizar conversa"
                          className={`flex items-center gap-1 px-2 py-1 text-[11px] font-bold rounded-lg border transition-colors cursor-pointer disabled:opacity-60 shrink-0 ${
                            isDarkTheme
                              ? 'bg-red-950/50 border-red-800/50 text-red-300 hover:bg-red-900/60'
                              : 'bg-red-50 hover:bg-red-100 text-red-600 border-red-200'
                          }`}
                        >
                          <CheckCircle2 className="w-3 h-3" />
                          <span>
                            {isFinalizing && !finalizeModalConversation ? 'Finalizando...' : 'Finalizar'}
                          </span>
                        </button>
                      </>
                    ) : selectedIsAssignedToOther ? (
                      <>
                        <span
                          className={`inline-flex items-center gap-1 px-2 py-1 rounded-lg text-[11px] font-bold border shrink-0 ${getAgentBadgeColors(
                            selectedAssigneeFullName,
                            isDarkTheme
                          )}`}
                          title={selectedAssigneeFullName}
                        >
                          <Lock className="w-3 h-3" /> 👤 Com {selectedAssigneeFirstName}
                        </span>
                        <button
                          type="button"
                          disabled={isAssignmentActionLoading}
                          onClick={() =>
                            setTakeoverConfirmTarget({
                              conversationId: selectedConversation.id,
                              assignedUserName: selectedAssigneeFullName,
                            })
                          }
                          title={`Puxar atendimento de ${selectedAssigneeFullName}`}
                          className={`px-2 py-1 text-[11px] font-bold rounded-lg border transition-colors cursor-pointer disabled:opacity-50 shrink-0 ${
                            isDarkTheme
                              ? 'bg-[#111b21] border-[#2a3942] text-[#e9edef] hover:bg-[#2a3942]'
                              : 'bg-white border-gray-300 text-gray-700 hover:bg-gray-100'
                          }`}
                        >
                          Puxar
                        </button>
                      </>
                    ) : (
                      <button
                        type="button"
                        disabled={isAssignmentActionLoading}
                        onClick={handleAssumeConversation}
                        className="flex items-center gap-1 px-3 py-1 bg-[#00a884] hover:bg-[#008f6f] text-white text-[11px] font-bold rounded-lg transition-colors shadow-2xs cursor-pointer disabled:opacity-60 shrink-0"
                      >
                        <UserPlus className="w-3 h-3" /> {isAssignmentActionLoading ? 'Assumindo...' : 'Assumir'}
                      </button>
                    )}

                    {/* Botão Lupa — Busca dentro da conversa aberta */}
                    <button
                      type="button"
                      onClick={() => {
                        setIsChatSearchOpen((prev) => {
                          if (prev) {
                            setChatSearchQuery('');
                            setChatSearchMatchIndex(0);
                          }
                          return !prev;
                        });
                      }}
                      title="Buscar mensagens nesta conversa"
                      className={`p-1.5 rounded-lg border transition-colors cursor-pointer shrink-0 ${
                        isChatSearchOpen
                          ? 'bg-[#00a884] text-white border-[#00a884]'
                          : isDarkTheme
                            ? 'bg-[#111b21] border-[#2a3942] text-[#aebac1] hover:text-white hover:bg-[#2a3942]'
                            : 'bg-white border-gray-200 text-gray-600 hover:text-gray-900 hover:bg-gray-100'
                      }`}
                    >
                      <Search className="w-3.5 h-3.5" />
                    </button>

                    {/* Separador sutil + Botões de alternância do Painel Direito Retrátil */}
                    <div
                      className={`h-5 w-px mx-0.5 ${
                        isDarkTheme ? 'bg-[#2a3942]' : 'bg-gray-300'
                      }`}
                    />

                    <div
                      className={`flex items-center p-0.5 rounded-lg border ${
                        isDarkTheme
                          ? 'bg-[#111b21] border-[#2a3942]'
                          : 'bg-white border-gray-200'
                      }`}
                    >
                      <button
                        type="button"
                        onClick={() => handleToggleRightPanelTab('cliente')}
                        title="Abrir / recolher ficha do cliente"
                        className={`px-2 py-1 rounded-md text-[11px] font-bold flex items-center gap-1 transition-all cursor-pointer ${
                          isRightPanelOpen && sidebarTab === 'cliente'
                            ? 'bg-[#00a884] text-white shadow-2xs'
                            : isDarkTheme
                              ? 'text-[#aebac1] hover:text-white'
                              : 'text-gray-600 hover:text-gray-900'
                        }`}
                      >
                        <User className="w-3 h-3" />
                        <span>Cliente</span>
                      </button>

                      <button
                        type="button"
                        onClick={() => handleToggleRightPanelTab('catalogo')}
                        title="Abrir / recolher catálogo da farmácia"
                        className={`px-2 py-1 rounded-md text-[11px] font-bold flex items-center gap-1 transition-all cursor-pointer ${
                          isRightPanelOpen && sidebarTab === 'catalogo'
                            ? 'bg-[#00a884] text-white shadow-2xs'
                            : isDarkTheme
                              ? 'text-[#aebac1] hover:text-white'
                              : 'text-gray-600 hover:text-gray-900'
                        }`}
                      >
                        <Pill className="w-3 h-3" />
                        <span>Catálogo</span>
                      </button>

                      <button
                        type="button"
                        onClick={() => handleToggleRightPanelTab('pedido')}
                        title="Abrir / recolher montagem de pedido"
                        className={`px-2 py-1 rounded-md text-[11px] font-bold flex items-center gap-1 transition-all cursor-pointer ${
                          isRightPanelOpen && sidebarTab === 'pedido'
                            ? 'bg-[#00a884] text-white shadow-2xs'
                            : isDarkTheme
                              ? 'text-[#aebac1] hover:text-white'
                              : 'text-gray-600 hover:text-gray-900'
                        }`}
                      >
                        <ShoppingCart className="w-3 h-3" />
                        <span>Pedido</span>
                        {activeCartCount > 0 && (
                          <span
                            className={`px-1.5 rounded-full text-[9px] font-black ${
                              isRightPanelOpen && sidebarTab === 'pedido'
                                ? 'bg-white text-[#008069]'
                                : 'bg-[#00a884] text-white'
                            }`}
                          >
                            {activeCartCount}
                          </span>
                        )}
                      </button>
                    </div>

                    {/* Menu ⋮ da conversa aberta (Desktop — apenas gerentes/administradores) */}
                    {isManagerOrAdmin && (
                      <div className="relative">
                        <button
                          type="button"
                          onClick={() => setIsDesktopHeaderMoreOpen((prev) => !prev)}
                          title="Mais ações da conversa"
                          aria-label="Mais ações da conversa"
                          className={`p-1.5 rounded-lg border transition-colors cursor-pointer shrink-0 ${
                            isDesktopHeaderMoreOpen
                              ? isDarkTheme
                                ? 'bg-[#2a3942] border-[#3b4a54] text-white'
                                : 'bg-gray-200 border-gray-300 text-gray-900'
                              : isDarkTheme
                                ? 'bg-[#111b21] border-[#2a3942] text-[#aebac1] hover:text-white hover:bg-[#2a3942]'
                                : 'bg-white border-gray-200 text-gray-600 hover:text-gray-900 hover:bg-gray-100'
                          }`}
                        >
                          <MoreVertical className="w-3.5 h-3.5" />
                        </button>

                        {isDesktopHeaderMoreOpen && (
                          <>
                            <div
                              className="fixed inset-0 z-40"
                              onClick={() => setIsDesktopHeaderMoreOpen(false)}
                            />
                            <div
                              className={`absolute right-0 top-full mt-2 w-52 rounded-xl shadow-2xl border py-1.5 z-[100] origin-top-right animate-in fade-in zoom-in-95 ${
                                isDarkTheme
                                  ? 'bg-[#233138] border-[#2a3942] text-[#e9edef]'
                                  : 'bg-white border-gray-200 text-gray-700'
                              }`}
                            >
                              <button
                                type="button"
                                onClick={() => handleRequestDeleteConversation(selectedConversation)}
                                className={`w-full text-left px-3.5 py-2.5 text-xs font-bold flex items-center gap-2 transition-colors cursor-pointer ${
                                  isDarkTheme
                                    ? 'text-red-400 hover:bg-red-500/15'
                                    : 'text-red-600 hover:bg-red-50'
                                }`}
                              >
                                <Trash2 className="w-4 h-4 shrink-0" />
                                <span>Excluir conversa</span>
                              </button>
                            </div>
                          </>
                        )}
                      </div>
                    )}
                  </div>

                  {/* Mobile Actions */}
                  <div className="flex md:hidden items-center gap-1.5 shrink-0 relative">
                    <button
                      type="button"
                      onClick={() => {
                        setIsChatSearchOpen((prev) => {
                          if (prev) {
                            setChatSearchQuery('');
                            setChatSearchMatchIndex(0);
                          }
                          return !prev;
                        });
                      }}
                      className={`p-2 rounded-xl transition-colors ${
                        isChatSearchOpen
                          ? 'bg-[#00a884] text-white'
                          : 'text-gray-600 bg-gray-100 hover:bg-gray-200'
                      }`}
                      title="Buscar nesta conversa"
                    >
                      <Search className="w-4 h-4" />
                    </button>
                    <button
                      type="button"
                      onClick={() => setActiveView('SIDEBAR')}
                      className="relative p-2 text-indigo-600 bg-indigo-50 hover:bg-indigo-100 rounded-xl transition-colors"
                      title="Cliente, Catálogo e Pedido"
                    >
                      <Info className="w-5 h-5" />
                      {activeCartCount > 0 && (
                        <span className="absolute -top-1 -right-1 min-w-[18px] h-[18px] px-1 rounded-full bg-emerald-600 text-white text-[10px] font-black flex items-center justify-center shadow">
                          {activeCartCount}
                        </span>
                      )}
                    </button>

                    {!selectedHasAssignee ? (
                      <button
                        type="button"
                        disabled={isAssignmentActionLoading}
                        onClick={handleAssumeConversation}
                        className="flex items-center gap-1 px-3 py-1.5 bg-emerald-600 hover:bg-emerald-700 text-white text-xs font-bold rounded-xl transition-colors shadow-sm disabled:opacity-60"
                      >
                        <UserPlus className="w-3.5 h-3.5" /> <span>Assumir</span>
                      </button>
                    ) : selectedIsAssignedToOther ? (
                      <button
                        type="button"
                        disabled={isAssignmentActionLoading}
                        onClick={() =>
                          setTakeoverConfirmTarget({
                            conversationId: selectedConversation.id,
                            assignedUserName: selectedAssigneeFullName,
                          })
                        }
                        className="flex items-center gap-1 px-2.5 py-1.5 bg-gray-100 hover:bg-gray-200 text-gray-700 text-xs font-bold rounded-xl border border-gray-300 transition-colors"
                      >
                        <Lock className="w-3.5 h-3.5" /> <span>Puxar</span>
                      </button>
                    ) : null}

                    {(selectedIsAssignedToMe || isManagerOrAdmin) && (
                      <div className="relative">
                        <button
                          type="button"
                          onClick={() => setIsMenuOpen(!isMenuOpen)}
                          className="p-2 text-gray-600 bg-gray-100 hover:bg-gray-200 rounded-xl transition-colors"
                          title="Mais Ações"
                        >
                          <MoreVertical className="w-5 h-5" />
                        </button>

                        {isMenuOpen && (
                          <>
                            <div
                              className="fixed inset-0 z-40"
                              onClick={() => setIsMenuOpen(false)}
                            />
                            <div className="absolute right-0 top-full mt-2 w-56 max-w-[calc(100vw-2rem)] bg-white rounded-xl shadow-2xl border border-gray-100 py-1.5 z-[100] origin-top-right animate-in fade-in zoom-in-95">
                              {selectedIsAssignedToMe && (
                                <>
                                  <div className="px-4 py-2 text-[11px] font-bold text-emerald-700 bg-emerald-50/70 border-b border-gray-100">
                                    Atendido por você
                                  </div>
                                  <button
                                    type="button"
                                    onClick={() => {
                                      setIsTransferModalOpen(true);
                                      setIsMenuOpen(false);
                                    }}
                                    className="w-full text-left px-4 py-2.5 text-xs font-bold text-gray-700 hover:bg-gray-50 flex items-center gap-2"
                                  >
                                    <UserPlus className="w-4 h-4 text-gray-500" />
                                    Transferir Atendimento
                                  </button>
                                  <button
                                    type="button"
                                    onClick={() => {
                                      handleReturnToQueue();
                                      setIsMenuOpen(false);
                                    }}
                                    className="w-full text-left px-4 py-2.5 text-xs font-bold text-amber-700 hover:bg-amber-50 flex items-center gap-2"
                                  >
                                    <RotateCcw className="w-4 h-4 text-amber-600" />
                                    Devolver para a fila
                                  </button>
                                  <button
                                    type="button"
                                    disabled={isFinalizing || isAssignmentActionLoading}
                                    onClick={(e) => handleRequestFinalize(selectedConversation, e)}
                                    className="w-full text-left px-4 py-2.5 text-xs font-bold text-red-600 hover:bg-red-50 flex items-center gap-2 disabled:opacity-60"
                                  >
                                    <CheckCircle2 className="w-4 h-4 text-red-500" />
                                    <span>
                                      {isFinalizing && !finalizeModalConversation
                                        ? 'Finalizando...'
                                        : 'Finalizar Conversa'}
                                    </span>
                                  </button>
                                </>
                              )}
                              {isManagerOrAdmin && (
                                <>
                                  {selectedIsAssignedToMe && (
                                    <div className="my-1 border-t border-gray-100" />
                                  )}
                                  <button
                                    type="button"
                                    onClick={() =>
                                      handleRequestDeleteConversation(selectedConversation)
                                    }
                                    className="w-full text-left px-4 py-2.5 text-xs font-bold text-red-600 hover:bg-red-50 flex items-center gap-2"
                                  >
                                    <Trash2 className="w-4 h-4 text-red-500" />
                                    <span>Excluir conversa</span>
                                  </button>
                                </>
                              )}
                            </div>
                          </>
                        )}
                      </div>
                    )}
                  </div>
                </div>
                )}

                {/* Anti-collision Banner */}
                {otherUserViewing && (
                  <div className="bg-orange-50 border-b border-orange-100 px-4 py-1.5 flex items-center gap-2 text-orange-700 text-xs font-bold shadow-2xs z-10 flex-shrink-0 animate-in slide-in-from-top-2">
                    <AlertCircle className="w-4 h-4 animate-pulse" />
                    ⚠️ {otherUserViewing} está visualizando/digitando nesta conversa
                  </div>
                )}

                {/* Barra de Busca Dentro da Conversa Aberta */}
                <ChatInConversationSearchBar
                  isOpen={isChatSearchOpen}
                  query={chatSearchQuery}
                  matchCount={chatSearchMatches.length}
                  activeMatchIndex={chatSearchMatchIndex}
                  isDarkTheme={isDarkTheme}
                  onQueryChange={(q) => {
                    setChatSearchQuery(q);
                    setChatSearchMatchIndex(0);
                  }}
                  onPrev={() =>
                    setChatSearchMatchIndex((prev) =>
                      chatSearchMatches.length > 0
                        ? (prev - 1 + chatSearchMatches.length) % chatSearchMatches.length
                        : 0
                    )
                  }
                  onNext={() =>
                    setChatSearchMatchIndex((prev) =>
                      chatSearchMatches.length > 0
                        ? (prev + 1) % chatSearchMatches.length
                        : 0
                    )
                  }
                  onClose={() => {
                    setIsChatSearchOpen(false);
                    setChatSearchQuery('');
                    setChatSearchMatchIndex(0);
                  }}
                />

                {/* Messages Container: Sem rolagem horizontal, fundo com padrão sutil do WhatsApp Web + Drag & Drop */}
                <div
                  className="relative flex-1 min-h-0 flex flex-col overflow-hidden"
                  onDragOver={(e) => {
                    if (!selectedIsAssignedToMe || otherUserViewing) return;
                    if (Array.from(e.dataTransfer?.types || []).includes('Files')) {
                      e.preventDefault();
                      e.stopPropagation();
                      if (!isDragOverChat) setIsDragOverChat(true);
                    }
                  }}
                  onDragLeave={(e) => {
                    if (!e.currentTarget.contains(e.relatedTarget as Node | null)) {
                      setIsDragOverChat(false);
                    }
                  }}
                  onDrop={(e) => {
                    e.preventDefault();
                    e.stopPropagation();
                    setIsDragOverChat(false);
                    if (!selectedIsAssignedToMe || otherUserViewing) return;
                    const droppedFile = e.dataTransfer?.files?.[0];
                    if (droppedFile) {
                      stageAttachmentFile(droppedFile);
                    }
                  }}
                >
                {isDragOverChat && selectedIsAssignedToMe && !otherUserViewing && (
                  <div className="absolute inset-0 z-40 bg-emerald-600/20 backdrop-blur-[2px] border-2 border-dashed border-[#00a884] rounded-lg m-2 flex flex-col items-center justify-center pointer-events-none">
                    <div className="bg-white/95 dark:bg-[#202c33]/95 px-6 py-4 rounded-2xl shadow-xl border border-emerald-200 dark:border-[#00a884]/40 flex flex-col items-center gap-2 text-center">
                      <Upload className="w-8 h-8 text-[#00a884]" />
                      <p className="text-sm font-black text-gray-900 dark:text-white">
                        Solte o arquivo aqui para anexar
                      </p>
                      <p className="text-xs text-gray-500 dark:text-[#aebac1]">
                        Imagens, PDF, DOC, XLS, XML, TXT ou vídeos (até 15 MB)
                      </p>
                    </div>
                  </div>
                )}
                <div
                  ref={messagesContainerRef}
                  onScroll={handleMessagesScroll}
                  onClick={() => {
                    if (selectedMessageId || desktopContextMenu) {
                      clearMessageSelection();
                    }
                  }}
                  style={{
                    backgroundImage: isDarkTheme
                      ? WA_BG_PATTERN_DARK
                      : WA_BG_PATTERN_LIGHT,
                  }}
                  className={`flex-1 min-h-0 overflow-y-auto overflow-x-hidden overscroll-y-contain px-3 md:px-6 py-3 space-y-2 ${
                    isDarkTheme ? 'bg-[#0b141a]' : 'bg-[#efeae2]'
                  }`}
                >
                  {isLoadingMessages && messages.length === 0 ? (
                    <div className="flex flex-col justify-end h-full space-y-3 py-2 animate-pulse">
                      <div className="flex justify-start">
                        <div
                          className={`w-56 h-11 rounded-lg rounded-tl-none shadow-2xs ${
                            isDarkTheme ? 'bg-[#202c33]' : 'bg-white/90'
                          }`}
                        />
                      </div>
                      <div className="flex justify-end">
                        <div
                          className={`w-64 h-12 rounded-lg rounded-tr-none shadow-2xs ${
                            isDarkTheme ? 'bg-[#005c4b]' : 'bg-[#d9fdd3]'
                          }`}
                        />
                      </div>
                      <div className="flex justify-start">
                        <div
                          className={`w-44 h-10 rounded-lg rounded-tl-none shadow-2xs ${
                            isDarkTheme ? 'bg-[#202c33]' : 'bg-white/90'
                          }`}
                        />
                      </div>
                      <div className="flex items-center justify-center gap-2 pt-2 text-xs text-gray-400 font-medium">
                        <RefreshCw className="w-3.5 h-3.5 animate-spin text-[#00a884]" />
                        <span>Carregando histórico da conversa...</span>
                      </div>
                    </div>
                  ) : messages.length === 0 && messagesFetchError ? (
                    <div className="flex flex-col items-center justify-center h-full text-center py-8 px-4">
                      <AlertCircle className="w-9 h-9 mb-2 text-amber-500 opacity-85" />
                      <p
                        className={`text-xs font-semibold max-w-xs mb-3 ${
                          isDarkTheme ? 'text-[#e9edef]' : 'text-gray-700'
                        }`}
                      >
                        {messagesFetchError}
                      </p>
                      <button
                        type="button"
                        onClick={() => {
                          if (selectedConversation?.id) {
                            void fetchMessages(String(selectedConversation.id), { background: false });
                          }
                        }}
                        className="inline-flex items-center gap-1.5 px-3.5 py-1.5 rounded-lg text-xs font-bold bg-[#00a884] hover:bg-[#008f6f] text-white shadow-xs transition-colors cursor-pointer"
                      >
                        <RefreshCw className="w-3.5 h-3.5" />
                        <span>Tentar novamente</span>
                      </button>
                    </div>
                  ) : messages.length === 0 ? (
                    <div className="flex flex-col items-center justify-center h-full text-gray-400 text-center py-8">
                      <MessageSquare className="w-10 h-10 mb-2 opacity-25" />
                      <p className="text-xs font-medium">
                        Nenhuma mensagem registrada nesta conversa ainda.
                      </p>
                    </div>
                  ) : null}

                  {messages.map((msg, index) => {
                    const currentDayKey = getLocalDayKey(msg.created_at);
                    const prevDayKey =
                      index > 0 ? getLocalDayKey(messages[index - 1]?.created_at) : null;
                    const showDateDivider = Boolean(
                      currentDayKey && (index === 0 || currentDayKey !== prevDayKey)
                    );
                    const dateDividerNode = showDateDivider ? (
                      <div className="flex justify-center my-3 select-none">
                        <span
                          className={`text-[11px] font-medium px-3 py-1 rounded-full shadow-sm border ${
                            isDarkTheme
                              ? 'bg-[#182229]/95 text-[#aebac1] border-[#2a3942]'
                              : 'bg-white/90 text-slate-600 border-slate-200/70'
                          }`}
                        >
                          {formatDateDividerLabel(msg.created_at)}
                        </span>
                      </div>
                    ) : null;

                    // Eventos internos discretos de atendimento (claim / takeover / transfer / fila)
                    // Nunca enviados ao WhatsApp e diferenciados visualmente dos balões de conversa
                    if (isInternalTimelineMessage(msg)) {
                      const evtTime = formatMessageBubbleTime(msg.created_at);
                      return (
                        <React.Fragment key={`${msg.id || 'sys'}_${index}`}>
                          {dateDividerNode}
                          <div className="flex justify-center my-2 px-4 select-none">
                            <div
                              title={formatFullDateTimeTooltip(msg.created_at)}
                              className={`inline-flex items-center gap-1.5 px-3 py-1 rounded-full text-[11px] font-medium border shadow-2xs ${
                                isDarkTheme
                                  ? 'bg-[#182229]/90 border-[#2a3942] text-[#aebac1]'
                                  : 'bg-gray-100/95 border-gray-200/90 text-gray-600'
                              }`}
                            >
                              <span>{msg.content}</span>
                              {evtTime && (
                                <span className="opacity-65 font-mono text-[10px]">
                                  • {evtTime}
                                </span>
                              )}
                            </div>
                          </div>
                        </React.Fragment>
                      );
                    }

                    const deleted = isMsgDeleted(msg);
                    const allowDelete = canDeleteMessage(msg);
                    const msgIdStr = String(msg.id || '').trim();
                    const loadedOnDemandUrl = msgIdStr ? onDemandMediaUrls[msgIdStr] : undefined;
                    const isMediaLoadFailed = Boolean(msgIdStr && failedMediaIds[msgIdStr]);
                    const isMediaLoading = Boolean(msgIdStr && loadingMediaIds[msgIdStr]);
                    const mediaLoadError = msgIdStr ? mediaLoadErrors[msgIdStr] : undefined;

                    const rawUrl = deleted
                      ? undefined
                      : loadedOnDemandUrl ||
                        (isMediaLoadFailed
                          ? undefined
                          : msg.mediaUrl || msg.media_url || msg.url || msg.file_url);
                    const isInternalWhatsApp =
                      typeof rawUrl === 'string' &&
                      (rawUrl.includes('whatsapp.net') || rawUrl.includes('whatsapp.com'));
                    const mediaUrl = isInternalWhatsApp ? undefined : rawUrl;
                    const msgType = (
                      msg.type ||
                      msg.mediaType ||
                      msg.media_type ||
                      ''
                    ).toLowerCase();

                    const isSticker =
                      !deleted &&
                      (msgType === 'sticker' ||
                        (!rawUrl?.startsWith('data:video') && msg.content === '[Figurinha]'));

                    const isImage =
                      !deleted &&
                      (msgType === 'image' ||
                        msgType === 'sticker' ||
                        (rawUrl &&
                          (rawUrl.startsWith('data:image') ||
                            /\.(jpg|jpeg|png|webp|gif|bmp|svg)($|\?)/i.test(rawUrl))) ||
                        (!msgType && (msg.content === '[Imagem]' || msg.content === '[Figurinha]')));

                    const isAudio =
                      !deleted &&
                      (msgType === 'audio' ||
                        (rawUrl &&
                          (rawUrl.startsWith('data:audio') ||
                            /\.(ogg|oga|opus|mp3|wav|m4a|aac)($|\?)/i.test(rawUrl))) ||
                        (!msgType && msg.content === '[Áudio]'));

                    const isVideo =
                      !deleted &&
                      (msgType === 'video' ||
                        (rawUrl &&
                          (rawUrl.startsWith('data:video') ||
                            /\.(mp4|webm|mov)($|\?)/i.test(rawUrl))) ||
                        (!msgType && (msg.content === '[Vídeo]' || msg.content === '[Video]')));
                    const isDocument =
                      !deleted &&
                      (msgType === 'document' ||
                        (rawUrl &&
                          /\.(pdf|doc|docx|xls|xlsx|xml|csv|txt)($|\?)/i.test(rawUrl)) ||
                        (!msgType && msg.content === '[Documento]'));

                    const renderLoadMediaCard = (fallbackLabel: string, kindIcon: React.ReactNode) => (
                      <div className="my-1 space-y-1.5">
                        <div
                          className={`flex items-center justify-between gap-2 p-2 rounded-lg border text-xs ${
                            isDarkTheme
                              ? 'bg-black/20 border-white/10 text-[#e9edef]'
                              : 'bg-black/5 border-black/10 text-gray-700'
                          }`}
                        >
                          <div className="flex items-center gap-1.5 min-w-0">
                            {kindIcon}
                            <span className="truncate font-medium">
                              {msg.content || fallbackLabel}
                            </span>
                          </div>
                          {msgIdStr && !isTempClientMessage(msg) && (
                            <button
                              type="button"
                              disabled={isMediaLoading}
                              onClick={() => handleLoadOnDemandMedia(msg)}
                              className={`shrink-0 inline-flex items-center gap-1 px-2.5 py-1 rounded-md text-[11px] font-bold transition-colors cursor-pointer disabled:opacity-60 ${
                                isDarkTheme
                                  ? 'bg-[#00a884] text-[#111b21] hover:bg-[#06cf9c]'
                                  : 'bg-emerald-600 text-white hover:bg-emerald-700'
                              }`}
                            >
                              {isMediaLoading ? (
                                <>
                                  <RefreshCw className="w-3 h-3 animate-spin" />
                                  <span>Carregando...</span>
                                </>
                              ) : (
                                <>
                                  <Download className="w-3 h-3" />
                                  <span>Carregar mídia</span>
                                </>
                              )}
                            </button>
                          )}
                        </div>
                        {mediaLoadError && (
                          <p className="text-[11px] text-red-500 font-medium px-1">
                            {mediaLoadError}
                          </p>
                        )}
                      </div>
                    );

                    const isCustomer = msg.sender_type === 'CUSTOMER';
                    const { text: displayTextContent, isEdited: isEditedMsg } =
                      parseEditedMessageContent(msg.content);
                    const locationDisplay = !deleted
                      ? extractLocationDisplay(displayTextContent)
                      : null;
                    const sharedContactsDisplay =
                      !deleted && !locationDisplay
                        ? extractSharedContactsDisplay(displayTextContent)
                        : null;

                    const isSearchMatch = Boolean(
                      isChatSearchOpen &&
                        chatSearchQuery.trim() &&
                        msgIdStr &&
                        chatSearchMatches.includes(msgIdStr)
                    );
                    const isActiveSearchMatch = Boolean(
                      isSearchMatch && activeChatSearchMatchId === msgIdStr
                    );
                    const allowEdit = canEditMessage(msg);

                    const isSelectedMsg = Boolean(msgIdStr && selectedMessageId === msgIdStr);
                    const isContextMenuMsg = Boolean(
                      msgIdStr && desktopContextMenu?.msgId === msgIdStr
                    );
                    const isHighlightedRow = isSelectedMsg || isContextMenuMsg;
                    const canSelectOrOpenMenu = Boolean(
                      !deleted && msgIdStr && (!msg.is_private || allowDelete)
                    );

                    return (
                      <React.Fragment key={`${msg.id || 'msg'}_${index}`}>
                        {dateDividerNode}
                        <div
                          ref={(el) => {
                            if (msgIdStr) {
                              messageBubbleRefs.current[msgIdStr] = el;
                            }
                          }}
                          data-chat-selected-bubble={isSelectedMsg ? 'true' : undefined}
                          className={`flex ${
                            isCustomer ? 'justify-start' : 'justify-end'
                          } group relative transition-colors ${
                            isHighlightedRow
                              ? isDarkTheme
                                ? '-mx-3 md:-mx-6 px-3 md:px-6 py-1 bg-[#00a884]/20 rounded-md'
                                : '-mx-3 md:-mx-6 px-3 md:px-6 py-1 bg-emerald-500/15 rounded-md'
                              : ''
                          }`}
                        >
                        <div
                          onTouchStart={(e) => {
                            if (!canSelectOrOpenMenu) return;
                            const targetEl = e.target as HTMLElement | null;
                            if (
                              targetEl?.closest(
                                'button, a, audio, video, input, textarea, select, [data-chat-interactive="true"]'
                              )
                            ) {
                              return;
                            }
                            const touch = e.touches?.[0];
                            if (!touch) return;
                            cancelLongPressTimer();
                            longPressTouchOriginRef.current = {
                              x: touch.clientX,
                              y: touch.clientY,
                            };
                            longPressTimerRef.current = window.setTimeout(() => {
                              longPressTimerRef.current = null;
                              suppressNextClickUntilRef.current = Date.now() + 450;
                              try {
                                navigator.vibrate?.(15);
                              } catch {
                                // ignore unsupported vibration
                              }
                              setDesktopContextMenu(null);
                              setSelectedMessageId(msgIdStr);
                            }, 380);
                          }}
                          onTouchMove={(e) => {
                            if (!longPressTouchOriginRef.current) return;
                            const touch = e.touches?.[0];
                            if (!touch) return;
                            const dx = touch.clientX - longPressTouchOriginRef.current.x;
                            const dy = touch.clientY - longPressTouchOriginRef.current.y;
                            if (Math.hypot(dx, dy) > 10) {
                              cancelLongPressTimer();
                            }
                          }}
                          onTouchEnd={cancelLongPressTimer}
                          onTouchCancel={cancelLongPressTimer}
                          onClickCapture={(e) => {
                            if (Date.now() < suppressNextClickUntilRef.current) {
                              e.preventDefault();
                              e.stopPropagation();
                            }
                          }}
                          onClick={(e) => {
                            if (isSelectedMsg) {
                              e.stopPropagation();
                            }
                          }}
                          onContextMenu={(e) => {
                            if (!canSelectOrOpenMenu) return;
                            const targetEl = e.target as HTMLElement | null;
                            if (targetEl?.closest('input, textarea')) return;
                            e.preventDefault();
                            e.stopPropagation();
                            cancelLongPressTimer();
                            const isCoarsePointer =
                              typeof window !== 'undefined' &&
                              window.matchMedia?.('(pointer: coarse)')?.matches;
                            if (isCoarsePointer) {
                              setDesktopContextMenu(null);
                              setSelectedMessageId(msgIdStr);
                            } else {
                              setSelectedMessageId(null);
                              setDesktopContextMenu({
                                msgId: msgIdStr,
                                x: e.clientX,
                                y: e.clientY,
                              });
                            }
                          }}
                          className={`max-w-[85%] md:max-w-[72%] px-3 py-1.5 rounded-lg shadow-xs relative break-words [overflow-wrap:anywhere] transition-shadow ${
                            !deleted ? 'select-none [-webkit-touch-callout:none]' : ''
                          } ${
                            isActiveSearchMatch
                              ? 'ring-2 ring-amber-400 shadow-md'
                              : isSearchMatch
                                ? 'ring-1 ring-amber-300/70'
                                : ''
                          } ${
                            msg.localStatus === 'failed'
                              ? 'bg-red-50 border border-red-300 text-gray-800 rounded-tr-none'
                              : msg.is_private
                                ? isDarkTheme
                                  ? 'bg-[#3b3216] border border-amber-500/60 text-amber-100 rounded-tr-none'
                                  : 'bg-[#fff9c4] border border-[#fbc02d] text-gray-800 rounded-tr-none'
                                : isCustomer
                                  ? isDarkTheme
                                    ? 'bg-[#202c33] text-[#e9edef] rounded-tl-none'
                                    : 'bg-white text-[#111b21] rounded-tl-none'
                                  : isDarkTheme
                                    ? 'bg-[#005c4b] text-[#e9edef] rounded-tr-none'
                                    : 'bg-[#d9fdd3] text-[#111b21] rounded-tr-none'
                          }`}
                        >
                          {/* Pontinha sutil estilo WhatsApp no topo do balão */}
                          {!msg.is_private && msg.localStatus !== 'failed' && (
                            <span
                              aria-hidden="true"
                              className={`pointer-events-none absolute top-0 w-2 h-2 ${
                                isCustomer
                                  ? `-left-1 ${
                                      isDarkTheme ? 'bg-[#202c33]' : 'bg-white'
                                    } [clip-path:polygon(100%_0,0_0,100%_100%)]`
                                  : `-right-1 ${
                                      isDarkTheme ? 'bg-[#005c4b]' : 'bg-[#d9fdd3]'
                                    } [clip-path:polygon(0_0,100%_0,0_100%)]`
                              }`}
                            />
                          )}

                          {msg.is_private && !deleted && (
                            <div className="flex items-center gap-1 text-[10px] font-black text-amber-600 dark:text-amber-400 uppercase mb-0.5">
                              <Lock className="w-3 h-3" /> Nota Interna
                            </div>
                          )}

                          {!isCustomer &&
                            !msg.is_private &&
                            !deleted &&
                            (msg.sender_type === 'BOT' || msg.metadata?.source === 'whatsapp_business_auto') && (
                              <div
                                className={`flex items-center gap-1 text-[10px] font-semibold mb-0.5 select-none ${
                                  isDarkTheme ? 'text-[#8696a0]' : 'text-emerald-800/75'
                                }`}
                              >
                                <Sparkles className="w-2.5 h-2.5 shrink-0" />
                                <span>
                                  {msg.metadata?.source === 'whatsapp_business_auto'
                                    ? 'Automática • WhatsApp Business'
                                    : 'Mensagem automática'}
                                </span>
                              </div>
                            )}

                          {/* Bloco de citação / resposta ao Status estilo WhatsApp no topo interno da bolha */}
                          {!deleted && (() => {
                            const quotedData = extractQuotedFromMsg(msg);
                            if (!quotedData) return null;
                            const quotedPreviewUrl =
                              (typeof quotedData.quotedImageUrl === 'string' && quotedData.quotedImageUrl.trim()) ||
                              (typeof quotedData.quotedThumbnail === 'string' && quotedData.quotedThumbnail.trim()) ||
                              null;
                            const quotedFallbackThumb =
                              typeof quotedData.quotedThumbnail === 'string' && quotedData.quotedThumbnail.trim()
                                ? quotedData.quotedThumbnail.trim()
                                : null;
                            const quotedLabelText =
                              quotedData.quotedCaption ||
                              quotedData.quotedText ||
                              (quotedData.quotedType === 'image'
                                ? quotedData.isStatus
                                  ? 'Foto do Status'
                                  : 'Imagem'
                                : quotedData.quotedType === 'video'
                                  ? 'Vídeo'
                                  : quotedData.quotedType === 'document'
                                    ? 'Documento'
                                    : quotedData.quotedType === 'product'
                                      ? 'Produto do catálogo'
                                      : quotedData.quotedType === 'audio'
                                        ? 'Áudio'
                                        : quotedData.isStatus
                                          ? 'Status do WhatsApp'
                                          : 'Mensagem citada');

                            return (
                              <div
                                className={`mb-1.5 rounded-md border-l-[3px] px-2.5 py-1.5 flex items-center justify-between gap-2.5 overflow-hidden ${
                                  quotedData.isStatus
                                    ? isDarkTheme
                                      ? 'border-[#00a884] bg-black/25'
                                      : 'border-emerald-600 bg-black/[0.06]'
                                    : isDarkTheme
                                      ? 'border-[#53bdeb] bg-black/25'
                                      : 'border-emerald-500 bg-black/[0.05]'
                                }`}
                              >
                                <div className="min-w-0 flex-1 space-y-0.5">
                                  <div className="flex items-center gap-1.5">
                                    {quotedData.isStatus ? (
                                      <span
                                        className={`inline-flex items-center px-1.5 py-0.5 rounded text-[10px] font-bold uppercase tracking-wide leading-none ${
                                          isDarkTheme
                                            ? 'bg-[#00a884]/25 text-[#06cf9c]'
                                            : 'bg-emerald-600/15 text-emerald-800'
                                        }`}
                                      >
                                        Status
                                      </span>
                                    ) : (
                                      <span
                                        className={`text-[10.5px] font-bold leading-tight ${
                                          isDarkTheme ? 'text-[#53bdeb]' : 'text-emerald-700'
                                        }`}
                                      >
                                        {quotedData.quotedAuthor || 'Respondendo a...'}
                                      </span>
                                    )}
                                  </div>
                                  <p
                                    className={`text-[12px] leading-snug line-clamp-3 break-words [overflow-wrap:anywhere] ${
                                      isDarkTheme ? 'text-[#aebac1]' : 'text-gray-700'
                                    }`}
                                  >
                                    {quotedLabelText}
                                  </p>
                                </div>

                                {quotedPreviewUrl && (
                                  <button
                                    type="button"
                                      onClick={(e) => {
                                        e.stopPropagation();
                                        setSelectedImagePreview({
                                          url: quotedPreviewUrl,
                                          fileName: quotedData.isStatus ? 'Status do WhatsApp' : 'Miniatura citada',
                                          msg,
                                        });
                                      }}
                                    title="Clique para ampliar a imagem"
                                    className="shrink-0 w-14 h-14 rounded overflow-hidden border border-black/10 bg-black/5 cursor-pointer hover:opacity-90 transition-opacity focus:outline-none"
                                  >
                                    <img
                                      src={quotedPreviewUrl}
                                      alt={quotedData.isStatus ? 'Miniatura do Status' : 'Miniatura citada'}
                                      className="w-full h-full object-cover"
                                      onError={(ev) => {
                                        const target = ev.currentTarget;
                                        if (quotedFallbackThumb && target.src !== quotedFallbackThumb) {
                                          target.src = quotedFallbackThumb;
                                        }
                                      }}
                                    />
                                  </button>
                                )}
                              </div>
                            );
                          })()}

                          {/* Renderização Condicional de Mídia / Texto / Mensagem Apagada */}
                          {deleted ? (
                            <p
                              className={`text-xs italic flex items-center gap-1.5 select-none ${
                                isDarkTheme ? 'text-[#8696a0]' : 'text-gray-500'
                              }`}
                            >
                              <span>🚫</span>
                              <span>
                                {msg.is_private ? 'Nota interna apagada' : 'Mensagem apagada'}
                              </span>
                            </p>
                          ) : isImage ? (
                            mediaUrl ? (
                              <div className="my-1">
                                <img
                                  src={mediaUrl}
                                  alt={isSticker ? 'Figurinha' : 'Imagem da Conversa'}
                                  className={
                                    isSticker
                                      ? 'w-32 h-32 sm:w-36 sm:h-36 object-contain cursor-pointer select-none hover:scale-105 transition-transform'
                                      : 'max-w-full sm:max-w-xs max-h-72 rounded-md cursor-pointer object-cover hover:opacity-95 transition-opacity border border-black/10 shadow-xs'
                                  }
                                  onClick={() =>
                                    setSelectedImagePreview({
                                      url: mediaUrl,
                                      fileName: sanitizeChatDownloadFilename(
                                        msg.fileName || msg.file_name || (isSticker ? 'figurinha.webp' : 'imagem.jpg'),
                                        isSticker ? 'figurinha.webp' : 'imagem.jpg'
                                      ),
                                      msg,
                                    })
                                  }
                                  onError={() => {
                                    if (msgIdStr && !loadedOnDemandUrl) {
                                      if (!autoRetriedMediaIdsRef.current.has(msgIdStr) && !isTempClientMessage(msg)) {
                                        autoRetriedMediaIdsRef.current.add(msgIdStr);
                                        void handleLoadOnDemandMedia(msg);
                                      } else {
                                        setFailedMediaIds((prev) => ({ ...prev, [msgIdStr]: true }));
                                      }
                                    }
                                  }}
                                />
                                {displayTextContent && displayTextContent !== '[Imagem]' && displayTextContent !== '[Figurinha]' && (
                                  <p className="text-[13.5px] leading-snug mt-1.5 whitespace-pre-wrap break-words [overflow-wrap:anywhere]">
                                    {renderWhatsAppFormattedText(displayTextContent)}
                                  </p>
                                )}
                              </div>
                            ) : (
                              renderLoadMediaCard(
                                isSticker ? '[Figurinha]' : '[Imagem Recebida]',
                                <ImageIcon className="w-4 h-4 text-[#00a884] shrink-0" />
                              )
                            )
                          ) : isAudio ? (
                            mediaUrl ? (
                              <div className="my-1">
                                <ChatAudioPlayer
                                  src={mediaUrl}
                                  isDarkTheme={isDarkTheme}
                                  isDownloading={Boolean(downloadingMediaIds[msgIdStr || mediaUrl])}
                                  onDownload={() =>
                                    void handleDownloadChatMedia(
                                      msg,
                                      mediaUrl,
                                      sanitizeChatDownloadFilename(msg.fileName || msg.file_name, 'audio.ogg')
                                    )
                                  }
                                  onError={() => {
                                    if (msgIdStr && !loadedOnDemandUrl) {
                                      if (!autoRetriedMediaIdsRef.current.has(msgIdStr) && !isTempClientMessage(msg)) {
                                        autoRetriedMediaIdsRef.current.add(msgIdStr);
                                        void handleLoadOnDemandMedia(msg);
                                      } else {
                                        setFailedMediaIds((prev) => ({ ...prev, [msgIdStr]: true }));
                                      }
                                    }
                                  }}
                                />
                                {msg.content && msg.content !== '[Áudio]' && (
                                  <p className="text-xs opacity-75 mt-1 italic break-words">
                                    {msg.content}
                                  </p>
                                )}
                              </div>
                            ) : (
                              renderLoadMediaCard(
                                '[Áudio Recebido]',
                                <Smartphone className="w-4 h-4 text-[#00a884] shrink-0" />
                              )
                            )
                          ) : isVideo ? (
                            mediaUrl ? (
                              <div className="my-1 space-y-1.5">
                                <video
                                  controls
                                  preload="metadata"
                                  src={mediaUrl}
                                  className="max-w-full sm:max-w-xs max-h-72 rounded-lg my-1 shadow-sm"
                                  onError={() => {
                                    if (msgIdStr && !loadedOnDemandUrl) {
                                      if (!autoRetriedMediaIdsRef.current.has(msgIdStr) && !isTempClientMessage(msg)) {
                                        autoRetriedMediaIdsRef.current.add(msgIdStr);
                                        void handleLoadOnDemandMedia(msg);
                                      } else {
                                        setFailedMediaIds((prev) => ({ ...prev, [msgIdStr]: true }));
                                      }
                                    }
                                  }}
                                />
                                <div className="flex items-center justify-end">
                                  <button
                                    type="button"
                                    disabled={Boolean(downloadingMediaIds[msgIdStr || mediaUrl])}
                                    onClick={(e) => {
                                      e.stopPropagation();
                                      void handleDownloadChatMedia(
                                        msg,
                                        mediaUrl,
                                        sanitizeChatDownloadFilename(msg.fileName || msg.file_name, 'video.mp4')
                                      );
                                    }}
                                    className={`inline-flex items-center gap-1 px-2 py-1 rounded-md text-[11px] font-bold transition-colors cursor-pointer disabled:opacity-60 ${
                                      isDarkTheme
                                        ? 'bg-black/25 text-[#aebac1] hover:text-white'
                                        : 'bg-black/[0.06] text-gray-700 hover:bg-black/10'
                                    }`}
                                  >
                                    <Download className="w-3 h-3" />
                                    <span>
                                      {downloadingMediaIds[msgIdStr || mediaUrl] ? 'Baixando...' : 'Baixar vídeo'}
                                    </span>
                                  </button>
                                </div>
                                {displayTextContent && displayTextContent !== '[Vídeo]' && displayTextContent !== '[Video]' && (
                                  <p className="text-[13.5px] leading-snug mt-1 whitespace-pre-wrap break-words [overflow-wrap:anywhere]">
                                    {renderWhatsAppFormattedText(displayTextContent)}
                                  </p>
                                )}
                              </div>
                            ) : (
                              renderLoadMediaCard(
                                '[Vídeo]',
                                <span className="shrink-0">🎬</span>
                              )
                            )
                          ) : isDocument ? (
                            (() => {
                              const docMeta = parseChatDocumentDisplay(
                                displayTextContent,
                                msg.fileName || msg.file_name
                              );
                              const docSizeLabel = formatChatFileSize(msg.fileSize || msg.file_size);
                              const downloadKey = String(msgIdStr || mediaUrl || 'doc');
                              const previewKey = `preview_${downloadKey}`;
                              const isDownloadingDoc = Boolean(downloadingMediaIds[downloadKey]);
                              const isPreviewingDoc = Boolean(downloadingMediaIds[previewKey]);
                              const hasDocSource = Boolean(mediaUrl || (msgIdStr && !isTempClientMessage(msg)));

                              return hasDocSource ? (
                                <div className="my-1 space-y-1.5">
                                  <div
                                    className={`rounded-lg border p-2.5 space-y-2 ${
                                      isDarkTheme
                                        ? 'bg-black/25 border-white/10 text-[#e9edef]'
                                        : 'bg-emerald-50/90 border-emerald-200 text-emerald-950'
                                    }`}
                                  >
                                    <div className="flex items-center gap-2.5 min-w-0">
                                      <div
                                        className={`w-9 h-9 rounded-lg flex flex-col items-center justify-center shrink-0 font-black text-[9px] tracking-tight ${
                                          docMeta.isPdf
                                            ? 'bg-red-500/15 text-red-600 dark:text-red-400 border border-red-500/25'
                                            : 'bg-emerald-600/15 text-emerald-700 dark:text-emerald-300 border border-emerald-600/25'
                                        }`}
                                      >
                                        <FileText className="w-3.5 h-3.5 mb-0.5" />
                                        <span>{docMeta.ext.slice(0, 4)}</span>
                                      </div>
                                      <div className="min-w-0 flex-1">
                                        <p className="text-xs font-bold leading-snug truncate" title={docMeta.fileName}>
                                          {docMeta.fileName}
                                        </p>
                                        <p
                                          className={`text-[10.5px] leading-tight ${
                                            isDarkTheme ? 'text-[#8696a0]' : 'text-emerald-800/75'
                                          }`}
                                        >
                                          {docMeta.ext}
                                          {docSizeLabel ? ` • ${docSizeLabel}` : ''}
                                        </p>
                                      </div>
                                    </div>
                                    <div className="flex items-center gap-1.5 flex-wrap">
                                      {docMeta.isPdf && (
                                        <button
                                          type="button"
                                          disabled={isPreviewingDoc || isDownloadingDoc}
                                          onClick={(e) => {
                                            e.stopPropagation();
                                            void handlePreviewChatPdf(msg, mediaUrl, docMeta.fileName);
                                          }}
                                          className={`inline-flex items-center gap-1 px-2.5 py-1 rounded-md text-[11px] font-bold border transition-colors cursor-pointer disabled:opacity-60 ${
                                            isDarkTheme
                                              ? 'bg-[#202c33] border-white/15 text-[#e9edef] hover:bg-[#2a3942]'
                                              : 'bg-white border-emerald-300 text-emerald-800 hover:bg-emerald-100'
                                          }`}
                                        >
                                          <Eye className="w-3.5 h-3.5" />
                                          <span>{isPreviewingDoc ? 'Abrindo...' : 'Visualizar'}</span>
                                        </button>
                                      )}
                                      <button
                                        type="button"
                                        disabled={isDownloadingDoc || isPreviewingDoc}
                                        onClick={(e) => {
                                          e.stopPropagation();
                                          void handleDownloadChatMedia(msg, mediaUrl, docMeta.fileName);
                                        }}
                                        className={`inline-flex items-center gap-1 px-2.5 py-1 rounded-md text-[11px] font-bold transition-colors cursor-pointer disabled:opacity-60 ${
                                          isDarkTheme
                                            ? 'bg-[#00a884] text-[#111b21] hover:bg-[#06cf9c]'
                                            : 'bg-emerald-600 text-white hover:bg-emerald-700'
                                        }`}
                                      >
                                        <Download className="w-3.5 h-3.5" />
                                        <span>{isDownloadingDoc ? 'Baixando...' : 'Baixar'}</span>
                                      </button>
                                    </div>
                                  </div>
                                  {docMeta.caption && (
                                    <p className="text-[13.5px] leading-snug whitespace-pre-wrap break-words [overflow-wrap:anywhere]">
                                      {renderWhatsAppFormattedText(docMeta.caption)}
                                    </p>
                                  )}
                                </div>
                              ) : (
                                renderLoadMediaCard(
                                  docMeta.fileName || '[Documento]',
                                  <FileText className="w-4 h-4 text-[#00a884] shrink-0" />
                                )
                              );
                            })()
                          ) : locationDisplay ? (
                            <div
                              className={`my-0.5 rounded-lg border p-2.5 space-y-1.5 ${
                                isDarkTheme
                                  ? 'bg-black/20 border-white/10'
                                  : 'bg-black/[0.04] border-black/10'
                              }`}
                            >
                              <div className="flex items-start gap-2">
                                <div className="w-8 h-8 rounded-full bg-emerald-500/15 text-emerald-600 dark:text-emerald-400 flex items-center justify-center shrink-0 mt-0.5">
                                  <MapPin className="w-4 h-4" />
                                </div>
                                <div className="min-w-0 flex-1 space-y-0.5">
                                  <p className="text-[12.5px] font-bold leading-snug">
                                    {locationDisplay.title}
                                  </p>
                                  {locationDisplay.details.map((detailLine, idxLine) => (
                                    <p
                                      key={idxLine}
                                      className={`text-[12px] leading-snug break-words [overflow-wrap:anywhere] ${
                                        isDarkTheme ? 'text-[#aebac1]' : 'text-gray-700'
                                      }`}
                                    >
                                      {renderWhatsAppFormattedText(detailLine)}
                                    </p>
                                  ))}
                                </div>
                              </div>
                              <a
                                href={locationDisplay.mapsUrl}
                                target="_blank"
                                rel="noopener noreferrer"
                                onClick={(e) => e.stopPropagation()}
                                className={`inline-flex items-center gap-1.5 px-2.5 py-1 rounded-md text-[11.5px] font-bold transition-colors ${
                                  isDarkTheme
                                    ? 'bg-[#00a884]/20 text-[#06cf9c] hover:bg-[#00a884]/30'
                                    : 'bg-emerald-600 text-white hover:bg-emerald-700'
                                }`}
                              >
                                <MapPin className="w-3.5 h-3.5 shrink-0" />
                                <span>Abrir no Google Maps</span>
                                <ExternalLink className="w-3 h-3 shrink-0" />
                              </a>
                            </div>
                          ) : sharedContactsDisplay ? (
                            <div
                              className={`my-0.5 rounded-lg border p-2.5 space-y-2 ${
                                isDarkTheme
                                  ? 'bg-black/20 border-white/10'
                                  : 'bg-black/[0.04] border-black/10'
                              }`}
                            >
                              <p
                                className={`text-[10.5px] font-bold uppercase tracking-wide ${
                                  isDarkTheme ? 'text-[#8696a0]' : 'text-gray-500'
                                }`}
                              >
                                {sharedContactsDisplay.entries.length > 1
                                  ? 'Contatos compartilhados'
                                  : 'Contato compartilhado'}
                              </p>
                              <div className="space-y-1.5">
                                {sharedContactsDisplay.entries.map((entry, entryIdx) => (
                                  <div key={entryIdx} className="flex items-center gap-2 min-w-0">
                                    <div
                                      className={`w-8 h-8 rounded-full flex items-center justify-center shrink-0 ${
                                        isDarkTheme
                                          ? 'bg-[#2a3942] text-[#aebac1]'
                                          : 'bg-emerald-100 text-emerald-700'
                                      }`}
                                    >
                                      <User className="w-4 h-4" />
                                    </div>
                                    <div className="min-w-0 flex-1">
                                      <p className="text-[13px] font-bold leading-tight truncate">
                                        {entry.name}
                                      </p>
                                      {entry.phone && (() => {
                                        const cleanTel = String(entry.phone).replace(/[^\d+]/g, '');
                                        return (
                                          <div className="flex items-center gap-1.5 mt-0.5 flex-wrap">
                                            <a
                                              href={`tel:${cleanTel || entry.phone}`}
                                              onClick={(e) => e.stopPropagation()}
                                              className={`inline-flex items-center gap-1 text-[12px] font-semibold leading-tight hover:underline ${
                                                isDarkTheme ? 'text-[#53bdeb]' : 'text-emerald-700'
                                              }`}
                                            >
                                              <Phone className="w-3 h-3 shrink-0" />
                                              <span>{entry.phone}</span>
                                            </a>
                                            <button
                                              type="button"
                                              onClick={(e) => {
                                                e.stopPropagation();
                                                navigator.clipboard?.writeText(String(entry.phone)).then(
                                                  () => toast.success('Telefone copiado!'),
                                                  () => toast.error('Não foi possível copiar o telefone.')
                                                );
                                              }}
                                              title="Copiar número"
                                              className={`p-0.5 rounded hover:bg-black/10 transition-colors cursor-pointer ${
                                                isDarkTheme ? 'text-[#8696a0] hover:text-white' : 'text-gray-500 hover:text-gray-800'
                                              }`}
                                            >
                                              <Copy className="w-3 h-3" />
                                            </button>
                                          </div>
                                        );
                                      })()}
                                    </div>
                                  </div>
                                ))}
                              </div>
                            </div>
                          ) : (
                            <p className="text-[13.5px] leading-snug whitespace-pre-wrap break-words [overflow-wrap:anywhere]">
                              {isChatSearchOpen && chatSearchQuery.trim()
                                ? renderSearchHighlightedText(displayTextContent, chatSearchQuery)
                                : renderWhatsAppFormattedText(displayTextContent)}
                            </p>
                          )}

                          {/* Horário + Check de Envio no canto inferior direito do próprio balão */}
                          <div className="flex items-center justify-end gap-1 mt-0.5 select-none">
                            {msg.localStatus === 'sending' && (
                              <span
                                className={`text-[10px] italic ${
                                  isDarkTheme ? 'text-[#8696a0]' : 'text-[#667781]'
                                }`}
                              >
                                Enviando...
                              </span>
                            )}
                            {!deleted && isEditedMsg && (
                              <span
                                className={`text-[10px] italic leading-none ${
                                  isDarkTheme ? 'text-[#8696a0]' : 'text-[#667781]'
                                }`}
                              >
                                Editada
                              </span>
                            )}
                            <span
                              title={formatFullDateTimeTooltip(msg.created_at)}
                              className={`text-[10px] leading-none ${
                                isDarkTheme ? 'text-[#8696a0]' : 'text-[#667781]'
                              }`}
                            >
                              {formatMessageBubbleTime(msg.created_at)}
                            </span>
                            {!isCustomer && !deleted && msg.localStatus !== 'failed' && (
                              <CheckCheck
                                className={`w-3.5 h-3.5 ${
                                  msg.localStatus === 'sending'
                                    ? 'opacity-40'
                                    : isDarkTheme
                                      ? 'text-[#53bdeb]'
                                      : 'text-[#53bdeb]'
                                }`}
                              />
                            )}
                          </div>

                          {!deleted && msg.localStatus === 'failed' && (
                            <div className="mt-2 pt-2 border-t border-red-200/80 flex flex-col gap-1.5">
                              <div className="flex items-center justify-between gap-2">
                                <span className="inline-flex items-center gap-1 text-[11px] font-bold text-red-600">
                                  <AlertCircle className="w-3.5 h-3.5 shrink-0" />
                                  Falha ao enviar
                                </span>
                                <button
                                  type="button"
                                  onClick={() => handleRetryMessage(msg)}
                                  className="inline-flex items-center gap-1 text-[11px] font-bold text-red-700 hover:text-red-900 bg-red-100 hover:bg-red-200 px-2.5 py-1 rounded-lg transition-colors"
                                >
                                  <RotateCcw className="w-3 h-3" />
                                  Tentar novamente
                                </button>
                              </div>
                              {msg.errorMessage && (
                                <p className="text-[11px] text-red-600/90 leading-snug break-words">
                                  {msg.errorMessage}
                                </p>
                              )}
                            </div>
                          )}

                          {/* WhatsApp-Native Reaction Floating Badge */}
                          {!deleted && (() => {
                            const visibleReactions = splitMsgReactions(msg.reactions).realReactions;
                            if (visibleReactions.length === 0 && !msg.reaction) return null;
                            return (
                              <div
                                className={`absolute -bottom-2.5 ${
                                  isCustomer ? 'left-3' : 'right-3'
                                } flex items-center gap-0.5 bg-white dark:bg-gray-800 border border-gray-200 dark:border-gray-700 shadow-sm rounded-full px-1.5 py-0.5 z-10 cursor-pointer select-none hover:scale-110 transition-transform`}
                                title={
                                  visibleReactions.length > 0
                                    ? visibleReactions
                                        .map(
                                          (r: any) =>
                                            `${r.emoji} (${r.fromMe ? 'Atendente' : 'Cliente'})`
                                        )
                                        .join(', ')
                                    : `Reação: ${msg.reaction}`
                                }
                                onClick={(e) => {
                                  e.stopPropagation();
                                  if (msgIdStr) {
                                    setDesktopContextMenu(null);
                                    setSelectedMessageId(
                                      selectedMessageId === msgIdStr ? null : msgIdStr
                                    );
                                  }
                                }}
                              >
                                {visibleReactions.length > 0 ? (
                                  <>
                                    {Array.from(
                                      new Set(visibleReactions.map((r: any) => r.emoji))
                                    )
                                      .slice(0, 3)
                                      .map((em: any, emIdx) => (
                                        <span key={emIdx} className="text-xs leading-none">
                                          {em}
                                        </span>
                                      ))}
                                    {visibleReactions.length > 1 && (
                                      <span className="text-[10px] font-semibold text-gray-500 ml-0.5">
                                        {visibleReactions.length}
                                      </span>
                                    )}
                                  </>
                                ) : (
                                  <span className="text-xs leading-none">{msg.reaction}</span>
                                )}
                              </div>
                            );
                          })()}

                          {/* Seta discreta ⌄ estilo WhatsApp Web no canto superior direito do balão */}
                          {canSelectOrOpenMenu && !isSelectedMsg && (
                            <button
                              type="button"
                              data-chat-selection-ui="true"
                              aria-label="Opções da mensagem"
                              title="Opções da mensagem"
                              onClick={(e) => {
                                e.stopPropagation();
                                const rect = e.currentTarget.getBoundingClientRect();
                                setSelectedMessageId(null);
                                setDesktopContextMenu({
                                  msgId: msgIdStr,
                                  x: rect.right - 224,
                                  y: rect.bottom + 4,
                                });
                              }}
                              className={`absolute top-1 right-1 z-20 w-6 h-6 rounded-full flex items-center justify-center transition-opacity cursor-pointer ${
                                isContextMenuMsg
                                  ? 'opacity-100'
                                  : 'opacity-45 md:opacity-0 md:group-hover:opacity-100 focus-visible:opacity-100'
                              } ${
                                msg.is_private
                                  ? isDarkTheme
                                    ? 'bg-[#3b3216]/90 text-amber-200 hover:bg-[#4c401d]'
                                    : 'bg-[#fff9c4]/95 text-amber-800 hover:bg-amber-200/80'
                                  : isCustomer
                                    ? isDarkTheme
                                      ? 'bg-[#202c33]/90 text-[#aebac1] hover:bg-[#2a3942] hover:text-white'
                                      : 'bg-white/95 text-gray-500 hover:bg-gray-100 hover:text-gray-800'
                                    : isDarkTheme
                                      ? 'bg-[#005c4b]/90 text-[#d1f4eb] hover:bg-[#00735e]'
                                      : 'bg-[#d9fdd3]/95 text-emerald-800 hover:bg-emerald-200/80'
                              }`}
                            >
                              <ChevronDown className="w-3.5 h-3.5" />
                            </button>
                          )}

                          {/* Pílula flutuante de reações ao selecionar a mensagem (ex.: toque longo no mobile) */}
                          {isSelectedMsg && !msg.is_private && !desktopContextMenu && (
                            <ChatFloatingReactionPill
                              align={isCustomer ? 'left' : 'right'}
                              placeBelow={index === 0}
                              currentReaction={msg.reaction}
                              isDarkTheme={isDarkTheme}
                              onReact={(emoji) => handleSelectedMsgReact(msg, emoji)}
                            />
                          )}
                        </div>
                        </div>
                      </React.Fragment>
                    );
                  })}
                </div>
                {showNewMessageJumpBtn && (
                  <button
                    type="button"
                    onClick={() => scrollMessagesToBottom(true)}
                    className={`absolute bottom-3 left-1/2 -translate-x-1/2 z-20 px-3 py-1.5 rounded-full text-xs font-bold shadow-md border transition-all cursor-pointer flex items-center gap-1.5 ${
                      isDarkTheme
                        ? 'bg-[#202c33] border-[#2a3942] text-[#00a884] hover:bg-[#2a3942]'
                        : 'bg-white border-emerald-200 text-emerald-700 hover:bg-emerald-50'
                    }`}
                  >
                    <span>Nova mensagem ↓</span>
                  </button>
                )}
                </div>

                {/* Banner contextual de abandono (sem retorno humano) com botão Retomar conversa */}
                {(() => {
                  const selectedSlaAlert = computeConversationSlaAlert(
                    selectedConversation,
                    nowTs,
                    slaSettings
                  );
                  if (!selectedSlaAlert?.isAbandonedAlert || selectedIsClosed) return null;
                  return (
                    <div
                      className={`px-3.5 py-2 border-t flex flex-col sm:flex-row sm:items-center justify-between gap-2 flex-shrink-0 ${
                        isDarkTheme
                          ? 'bg-orange-950/60 border-orange-500/40 text-orange-100'
                          : 'bg-orange-50 border-orange-200 text-orange-950'
                      }`}
                    >
                      <div className="flex items-center gap-2 min-w-0">
                        <AlertCircle
                          className={`w-4 h-4 shrink-0 ${
                            isDarkTheme ? 'text-orange-400' : 'text-orange-600'
                          }`}
                        />
                        <p className="text-xs font-bold truncate">
                          Cliente sem retorno há {selectedSlaAlert.abandonLabel} — deseja retomar este atendimento?
                        </p>
                      </div>
                      <div className="flex items-center gap-2 shrink-0 flex-wrap">
                        <button
                          type="button"
                          disabled={isAssignmentActionLoading}
                          onClick={async () => {
                            if (!selectedConversation || selectedIsClosed || isAssignmentActionLoading) {
                              return;
                            }
                            if (selectedIsAssignedToOther) {
                              pendingReengageAfterTakeoverRef.current = selectedConversation.id;
                              setTakeoverConfirmTarget({
                                conversationId: selectedConversation.id,
                                assignedUserName: selectedAssigneeFullName,
                              });
                              return;
                            }
                            if (!selectedIsAssignedToMe) {
                              const claimed = await handleAssumeConversation();
                              if (claimed) {
                                populateReengageComposer(selectedConversation);
                              }
                              return;
                            }
                            populateReengageComposer(selectedConversation);
                          }}
                          className="px-3 py-1.5 rounded-lg text-[11px] font-black bg-orange-600 hover:bg-orange-700 text-white shadow-2xs transition-colors flex items-center gap-1.5 cursor-pointer disabled:opacity-60"
                        >
                          <RotateCcw className="w-3.5 h-3.5" />
                          <span>Retomar conversa</span>
                        </button>
                        <button
                          type="button"
                          disabled={isFinalizing || isAssignmentActionLoading}
                          onClick={(e) => {
                            e.stopPropagation();
                            void executeFinalize(selectedConversation, 'cliente_parou_responder');
                          }}
                          className={`px-3 py-1.5 rounded-lg text-[11px] font-bold border transition-colors cursor-pointer disabled:opacity-60 ${
                            isDarkTheme
                              ? 'bg-[#202c33] border-orange-500/40 text-orange-200 hover:bg-[#2a3942]'
                              : 'bg-white border-orange-300 text-orange-800 hover:bg-orange-100'
                          }`}
                        >
                          {isFinalizing && pendingFinalizeReason === 'cliente_parou_responder'
                            ? 'Finalizando...'
                            : 'Finalizar como abandono'}
                        </button>
                      </div>
                    </div>
                  );
                })()}

                {/* Área de envio (rodapé) compacta estilo WhatsApp Web com Trava Visual (Estados A / B / C) */}
                {selectedIsAssignedToMe ? (
                  <div
                    className={`px-3 py-2 border-t pb-safe flex-shrink-0 ${
                      isDarkTheme
                        ? 'bg-[#202c33] border-[#2a3942]'
                        : 'bg-[#f0f2f5] border-gray-200'
                    }`}
                  >
                    {/* Barra superior fininha (~30px) integrada ao rodapé */}
                    <div className="flex items-center justify-between gap-2 mb-1.5 flex-wrap">
                      <div className="flex items-center gap-1.5 flex-wrap">
                        <button
                          type="button"
                          onClick={() => setIsPrivateNote(false)}
                          className={`px-2.5 py-1 rounded-md text-[11px] font-bold transition-all cursor-pointer flex items-center gap-1 ${
                            !isPrivateNote
                              ? 'bg-[#00a884] text-white shadow-2xs'
                              : isDarkTheme
                                ? 'text-[#8696a0] hover:bg-[#2a3942]'
                                : 'text-gray-600 hover:bg-gray-200/80'
                          }`}
                        >
                          <MessageSquare className="w-3 h-3" /> Cliente
                        </button>
                        <button
                          type="button"
                          onClick={() => setIsPrivateNote(true)}
                          className={`px-2.5 py-1 rounded-md text-[11px] font-bold transition-all cursor-pointer flex items-center gap-1 ${
                            isPrivateNote
                              ? 'bg-amber-500 text-white shadow-2xs'
                              : isDarkTheme
                                ? 'text-[#8696a0] hover:bg-[#2a3942]'
                                : 'text-gray-600 hover:bg-gray-200/80'
                          }`}
                        >
                          <Lock className="w-3 h-3" /> Interna
                        </button>
                        {!isPrivateNote && (
                          <button
                            type="button"
                            disabled={!!otherUserViewing}
                            onClick={() => setIsPushInviteOpen((prev) => !prev)}
                            title="Enviar link rápido para o cliente ativar notificações de ofertas no celular"
                            className={`px-2.5 py-1 rounded-md text-[11px] font-bold transition-all flex items-center gap-1 border cursor-pointer ${
                              isPushInviteOpen
                                ? 'bg-indigo-600 text-white border-indigo-600 shadow-2xs'
                                : pushInviteStatus.subscribed
                                  ? isDarkTheme
                                    ? 'bg-[#111b21] text-[#00a884] border-[#00a884]/40'
                                    : 'bg-emerald-50 text-emerald-700 border-emerald-200 hover:bg-emerald-100'
                                  : isDarkTheme
                                    ? 'bg-[#111b21] text-indigo-300 border-indigo-500/40 hover:bg-[#2a3942]'
                                    : 'bg-white text-indigo-700 border-indigo-200 hover:bg-indigo-50'
                            } ${otherUserViewing ? 'opacity-50 cursor-not-allowed' : ''}`}
                          >
                            <BellRing className="w-3 h-3" />
                            <span>
                              {pushInviteStatus.subscribed
                                ? 'Ofertas Ativas ✓'
                                : 'Convidar p/ Ofertas'}
                            </span>
                          </button>
                        )}
                      </div>

                      {/* Assistente de IA para Atendentes (Copilot) */}
                      <AiChatCopilot
                        tenantId={tenantId}
                        currentMessage={messageInput}
                        onApplyText={(newText) => setMessageInput(newText)}
                        disabled={!!otherUserViewing}
                      />
                    </div>

                    {/* Barra de pré-visualização da mensagem citada (Responder / Quote) */}
                    {replyingToMessage && !isPrivateNote && (() => {
                      const replyInfo = buildQuotedPayloadFromMessage(replyingToMessage);
                      if (!replyInfo) return null;
                      return (
                        <div
                          className={`mb-2 px-3 py-2 rounded-xl border-l-[3px] border-[#00a884] flex items-center justify-between gap-2 animate-in fade-in slide-in-from-bottom-1 duration-150 ${
                            isDarkTheme
                              ? 'bg-[#111b21] text-[#e9edef]'
                              : 'bg-white border border-gray-200 text-gray-800 shadow-2xs'
                          }`}
                        >
                          <div className="min-w-0 flex-1">
                            <p className="text-[11px] font-black text-[#00a884] truncate">
                              Respondendo a {replyInfo.quotedAuthor || 'Mensagem'}
                            </p>
                            <p
                              className={`text-xs truncate ${
                                isDarkTheme ? 'text-[#aebac1]' : 'text-gray-600'
                              }`}
                            >
                              {replyInfo.quotedText || 'Mensagem citada'}
                            </p>
                          </div>
                          <button
                            type="button"
                            onClick={() => setReplyingToMessage(null)}
                            title="Cancelar resposta"
                            className={`p-1 rounded-lg transition-colors shrink-0 cursor-pointer ${
                              isDarkTheme
                                ? 'text-[#8696a0] hover:bg-[#2a3942] hover:text-white'
                                : 'text-gray-400 hover:bg-gray-100 hover:text-gray-700'
                            }`}
                          >
                            <X className="w-4 h-4" />
                          </button>
                        </div>
                      );
                    })()}

                    {/* Indicador rápido enquanto otimiza foto da câmera/galeria */}
                    {isProcessingPhoto && (
                      <div
                        className={`mb-2 px-3 py-2.5 rounded-xl border flex items-center gap-2.5 text-xs font-medium animate-in fade-in duration-150 ${
                          isDarkTheme
                            ? 'bg-[#182229] border-[#00a884]/50 text-[#e9edef]'
                            : 'bg-emerald-50/80 border-emerald-200 text-emerald-900'
                        }`}
                      >
                        <RefreshCw className="w-4 h-4 animate-spin text-[#00a884] shrink-0" />
                        <span>Preparando foto com nitidez para envio...</span>
                      </div>
                    )}

                    {/* Pré-visualização de anexo pendente (Câmera, Galeria, Documento, Print Ctrl+V ou Drag & Drop) com legenda */}
                    {pendingAttachment && (
                      <div
                        className={`mb-2 p-2.5 sm:p-3 rounded-xl border flex flex-col gap-2.5 animate-in fade-in slide-in-from-bottom-2 duration-150 ${
                          isDarkTheme
                            ? 'bg-[#182229] border-[#00a884]/50 text-[#e9edef]'
                            : 'bg-white border-emerald-200 text-gray-900 shadow-xs'
                        }`}
                      >
                        {pendingAttachment.mediaType === 'image' ? (
                          <>
                            <div className="flex flex-col sm:flex-row sm:items-center gap-3">
                              <button
                                type="button"
                                onClick={() =>
                                  setSelectedImagePreview({
                                    url: pendingAttachment.dataUrl,
                                    fileName: pendingAttachment.fileName,
                                  })
                                }
                                title="Toque para ampliar e conferir a nitidez da foto"
                                className={`w-full sm:w-36 h-44 sm:h-24 rounded-lg overflow-hidden border flex items-center justify-center shrink-0 cursor-zoom-in relative group ${
                                  isDarkTheme
                                    ? 'bg-[#0b141a] border-[#2a3942]'
                                    : 'bg-gray-100 border-gray-200'
                                }`}
                              >
                                <img
                                  src={pendingAttachment.dataUrl}
                                  alt={pendingAttachment.fileName}
                                  className="w-full h-full object-contain"
                                />
                                <span className="absolute bottom-1.5 right-1.5 px-1.5 py-0.5 rounded bg-black/60 text-white text-[10px] font-medium flex items-center gap-1 opacity-90 sm:opacity-0 sm:group-hover:opacity-100 transition-opacity">
                                  <Eye className="w-3 h-3" />
                                  Ampliar
                                </span>
                              </button>

                              <div className="flex-1 min-w-0 flex flex-col gap-2">
                                <div className="flex items-start justify-between gap-2">
                                  <div className="min-w-0">
                                    <p className="text-xs font-bold truncate" title={pendingAttachment.fileName}>
                                      {pendingAttachment.fileName}
                                    </p>
                                    <p className="text-[11px] opacity-75">
                                      {formatChatFileSize(pendingAttachment.fileSize)}
                                      {pendingAttachment.originalFileSize &&
                                      pendingAttachment.originalFileSize > pendingAttachment.fileSize
                                        ? ` · otimizada de ${formatChatFileSize(pendingAttachment.originalFileSize)}`
                                        : ''}
                                    </p>
                                  </div>
                                  <button
                                    type="button"
                                    onClick={() => setPendingAttachment(null)}
                                    title="Descartar foto"
                                    aria-label="Descartar foto"
                                    className={`p-1.5 rounded-lg transition-colors shrink-0 cursor-pointer ${
                                      isDarkTheme
                                        ? 'text-[#8696a0] hover:bg-[#2a3942] hover:text-white'
                                        : 'text-gray-400 hover:bg-gray-100 hover:text-gray-700'
                                    }`}
                                  >
                                    <X className="w-4 h-4" />
                                  </button>
                                </div>

                                <input
                                  type="text"
                                  value={pendingAttachment.caption}
                                  onChange={(e) =>
                                    setPendingAttachment((prev) =>
                                      prev ? { ...prev, caption: e.target.value } : null
                                    )
                                  }
                                  onKeyDown={(e) => {
                                    if (e.key === 'Enter' && !e.shiftKey) {
                                      e.preventDefault();
                                      void handleSendPendingAttachment();
                                    } else if (e.key === 'Escape') {
                                      setPendingAttachment(null);
                                    }
                                  }}
                                  placeholder="Adicionar legenda (ex.: Qual desses você prefere?)..."
                                  className={`w-full px-3 py-2 rounded-lg border text-xs outline-none ${
                                    isDarkTheme
                                      ? 'bg-[#2a3942] border-[#3b4a54] text-[#e9edef] placeholder-[#8696a0]'
                                      : 'bg-gray-50 border-gray-200 text-gray-800 placeholder-gray-500 focus:border-emerald-400'
                                  }`}
                                />

                                <div className="flex items-center justify-end gap-2 flex-wrap">
                                  <button
                                    type="button"
                                    onClick={triggerNativeCamera}
                                    disabled={!!otherUserViewing || isProcessingPhoto}
                                    className={`px-3 py-1.5 min-h-[36px] rounded-lg text-xs font-semibold border flex items-center gap-1.5 transition-colors cursor-pointer disabled:opacity-50 ${
                                      isDarkTheme
                                        ? 'border-[#3b4a54] bg-[#202c33] text-[#e9edef] hover:bg-[#2a3942]'
                                        : 'border-gray-200 bg-gray-50 text-gray-700 hover:bg-gray-100'
                                    }`}
                                  >
                                    <Camera className="w-3.5 h-3.5" />
                                    Tirar outra
                                  </button>
                                  <button
                                    type="button"
                                    onClick={() => setPendingAttachment(null)}
                                    className={`px-3 py-1.5 min-h-[36px] rounded-lg text-xs font-semibold transition-colors cursor-pointer ${
                                      isDarkTheme
                                        ? 'text-[#aebac1] hover:bg-[#2a3942]'
                                        : 'text-gray-600 hover:bg-gray-100'
                                    }`}
                                  >
                                    Descartar
                                  </button>
                                  <button
                                    type="button"
                                    onClick={() => void handleSendPendingAttachment()}
                                    disabled={!!otherUserViewing || isProcessingPhoto}
                                    className="px-4 py-1.5 min-h-[36px] rounded-lg text-xs font-bold bg-[#00a884] hover:bg-[#008f6f] text-white flex items-center gap-1.5 transition-colors shrink-0 cursor-pointer disabled:opacity-50"
                                  >
                                    <Send className="w-3.5 h-3.5" />
                                    Enviar
                                  </button>
                                </div>
                              </div>
                            </div>
                          </>
                        ) : (
                          <div className="flex flex-col sm:flex-row sm:items-center gap-3">
                            <div className="flex items-center gap-2.5 min-w-0 shrink-0">
                              {pendingAttachment.mediaType === 'video' ? (
                                <video
                                  src={pendingAttachment.dataUrl}
                                  className="w-14 h-14 rounded-lg object-cover border border-black/10 shrink-0"
                                />
                              ) : (
                                <div className="w-12 h-12 rounded-lg bg-emerald-500/15 text-emerald-600 dark:text-emerald-400 border border-emerald-500/30 flex items-center justify-center shrink-0">
                                  <FileText className="w-6 h-6" />
                                </div>
                              )}
                              <div className="min-w-0 max-w-[200px]">
                                <p className="text-xs font-bold truncate" title={pendingAttachment.fileName}>
                                  {pendingAttachment.fileName}
                                </p>
                                <p className="text-[11px] opacity-70">
                                  {formatChatFileSize(pendingAttachment.fileSize) || pendingAttachment.mediaType.toUpperCase()}
                                </p>
                              </div>
                            </div>

                            <div className="flex-1 flex items-center gap-2 min-w-0">
                              <input
                                type="text"
                                value={pendingAttachment.caption}
                                onChange={(e) =>
                                  setPendingAttachment((prev) =>
                                    prev ? { ...prev, caption: e.target.value } : null
                                  )
                                }
                                onKeyDown={(e) => {
                                  if (e.key === 'Enter' && !e.shiftKey) {
                                    e.preventDefault();
                                    void handleSendPendingAttachment();
                                  } else if (e.key === 'Escape') {
                                    setPendingAttachment(null);
                                  }
                                }}
                                placeholder="Adicionar legenda (opcional)..."
                                className={`flex-1 min-w-0 px-3 py-1.5 rounded-lg border text-xs outline-none ${
                                  isDarkTheme
                                    ? 'bg-[#2a3942] border-[#3b4a54] text-[#e9edef] placeholder-[#8696a0]'
                                    : 'bg-gray-50 border-gray-200 text-gray-800 placeholder-gray-500 focus:border-emerald-400'
                                }`}
                              />
                              <button
                                type="button"
                                onClick={() => void handleSendPendingAttachment()}
                                disabled={!!otherUserViewing}
                                className="px-3 py-1.5 rounded-lg text-xs font-bold bg-[#00a884] hover:bg-[#008f6f] text-white transition-colors shrink-0 cursor-pointer disabled:opacity-50"
                              >
                                Enviar
                              </button>
                              <button
                                type="button"
                                onClick={() => setPendingAttachment(null)}
                                title="Cancelar anexo"
                                className={`p-1.5 rounded-lg transition-colors shrink-0 cursor-pointer ${
                                  isDarkTheme
                                    ? 'text-[#8696a0] hover:bg-[#2a3942] hover:text-white'
                                    : 'text-gray-400 hover:bg-gray-100 hover:text-gray-700'
                                }`}
                              >
                                <X className="w-4 h-4" />
                              </button>
                            </div>
                          </div>
                        )}
                      </div>
                    )}

                    {isRecordingAudio && !otherUserViewing ? (
                      <ChatVoiceRecorderBar
                        isDarkTheme={isDarkTheme}
                        disabled={!!otherUserViewing}
                        onCancel={() => setIsRecordingAudio(false)}
                        onAudioReady={handleSendRecordedAudio}
                      />
                    ) : (
                    <div className="flex items-end gap-2" onPaste={handleComposerPaste}>
                      <div
                        className={`flex-1 rounded-xl border flex items-end px-1.5 py-1 relative ${
                          isPrivateNote
                            ? isDarkTheme
                              ? 'bg-[#3b3216] border-amber-500/50'
                              : 'bg-[#fffde7] border-amber-300'
                            : isDarkTheme
                              ? 'bg-[#2a3942] border-[#2a3942]'
                              : 'bg-white border-gray-200'
                        }`}
                      >
                        {/* Popover de Convite Web Push no Chat */}
                        {isPushInviteOpen && (
                          <div className="absolute bottom-full left-0 right-0 mb-2 bg-white border border-indigo-200 rounded-2xl shadow-2xl z-50 p-3.5 space-y-2.5 animate-in fade-in slide-in-from-bottom-2 duration-150">
                            <div className="flex items-center justify-between gap-2">
                              <div className="flex items-center gap-2 min-w-0">
                                <span className="w-7 h-7 rounded-lg bg-indigo-100 text-indigo-700 flex items-center justify-center shrink-0">
                                  <BellRing className="w-4 h-4" />
                                </span>
                                <div className="min-w-0">
                                  <p className="text-xs font-black text-gray-900 truncate">
                                    Convite de Ofertas no Celular (Web Push)
                                  </p>
                                  <p className="text-[11px] text-gray-500 truncate">
                                    {pushInviteStatus.checking
                                      ? 'Verificando inscrição do cliente...'
                                      : pushInviteStatus.subscribed
                                        ? `Cliente já possui ${pushInviteStatus.deviceCount || 1} dispositivo(s) inscrito(s)`
                                        : 'Envia 1 link nesta conversa para o cliente ativar ofertas'}
                                  </p>
                                </div>
                              </div>
                              <button
                                type="button"
                                onClick={() => setIsPushInviteOpen(false)}
                                aria-label="Fechar convite push"
                                className="p-1 text-gray-400 hover:text-gray-700 rounded-lg hover:bg-gray-100"
                              >
                                <X className="w-4 h-4" />
                              </button>
                            </div>

                            <div className="bg-gray-50 border border-gray-200 rounded-xl p-2.5 text-[11px] text-gray-700 whitespace-pre-wrap max-h-28 overflow-y-auto leading-relaxed">
                              {buildPushInviteMessage()}
                            </div>

                            <div className="flex flex-wrap items-center justify-end gap-2">
                              <button
                                type="button"
                                onClick={handleCopyPushInviteLink}
                                className="px-2.5 py-1.5 rounded-lg text-[11px] font-bold text-gray-600 bg-gray-100 hover:bg-gray-200 flex items-center gap-1 transition-colors"
                              >
                                <Copy className="w-3.5 h-3.5" />
                                Copiar Link
                              </button>
                              <button
                                type="button"
                                onClick={handleInsertPushInviteInInput}
                                className="px-3 py-1.5 rounded-lg text-[11px] font-bold text-indigo-700 bg-indigo-50 hover:bg-indigo-100 border border-indigo-200 transition-colors"
                              >
                                Editar no Campo
                              </button>
                              <button
                                type="button"
                                disabled={isSendingPushInvite || !!otherUserViewing}
                                onClick={() => void handleSendPushInviteNow()}
                                className="px-3.5 py-1.5 rounded-lg text-[11px] font-black text-white bg-indigo-600 hover:bg-indigo-700 shadow-xs flex items-center gap-1.5 transition-colors disabled:opacity-50"
                              >
                                <Send className="w-3.5 h-3.5" />
                                {isSendingPushInvite ? 'Enviando...' : 'Enviar Agora'}
                              </button>
                            </div>
                          </div>
                        )}

                        {/* Canned Responses Autocomplete Overlay */}
                        {isCannedDropdownOpen && filteredCanned.length > 0 && (
                          <div className="absolute bottom-full left-0 right-0 mb-2 bg-white border border-gray-200 rounded-xl shadow-xl z-50 max-h-48 overflow-y-auto divide-y divide-gray-100">
                            <div className="px-3 py-1.5 bg-gray-50 text-[10px] font-bold text-gray-500 uppercase tracking-wider flex justify-between">
                              <span>Respostas Rápidas</span>
                              <span>Navegue com ↑↓ e pressione Enter</span>
                            </div>
                            {filteredCanned.map((cr, idx) => (
                              <div
                                key={cr.id}
                                onClick={() => selectCannedResponse(cr)}
                                className={`px-3 py-2 text-sm cursor-pointer transition-colors flex flex-col ${
                                  idx === activeCannedIndex
                                    ? 'bg-emerald-50 text-emerald-900 font-medium'
                                    : 'hover:bg-gray-50 text-gray-700'
                                }`}
                              >
                                <span className="text-xs font-bold font-mono text-emerald-600">
                                  /{cr.shortcut}
                                </span>
                                <span className="text-xs text-gray-500 truncate">{cr.text}</span>
                              </div>
                            ))}
                          </div>
                        )}

                        {/* Inputs dedicados: Câmera traseira nativa, Galeria e Documentos */}
                        <input
                          ref={cameraInputRef}
                          type="file"
                          accept="image/*"
                          capture="environment"
                          className="hidden"
                          onChange={handleCameraPhotoUpload}
                        />
                        <input
                          ref={galleryInputRef}
                          type="file"
                          accept="image/*,video/*"
                          className="hidden"
                          onChange={handleGalleryAttachmentUpload}
                        />
                        <input
                          ref={fileInputRef}
                          type="file"
                          accept=".pdf,.doc,.docx,.xls,.xlsx,.xml,.txt,audio/*"
                          className="hidden"
                          onChange={handleFileAttachmentUpload}
                        />

                        <div ref={attachMenuContainerRef} className="relative flex items-center gap-0.5 shrink-0">
                          {isAttachMenuOpen && (
                            <div
                              role="menu"
                              aria-label="Opções de anexo"
                              className={`absolute bottom-full left-0 mb-2 w-60 rounded-2xl border shadow-2xl z-50 p-1.5 space-y-0.5 animate-in fade-in slide-in-from-bottom-2 duration-150 ${
                                isDarkTheme
                                  ? 'bg-[#233138] border-[#374852] text-[#e9edef]'
                                  : 'bg-white border-gray-200 text-gray-800'
                              }`}
                            >
                              <button
                                type="button"
                                role="menuitem"
                                onClick={triggerNativeCamera}
                                className={`w-full px-2.5 py-2 min-h-[42px] rounded-xl flex items-center gap-2.5 text-left transition-colors cursor-pointer ${
                                  isDarkTheme ? 'hover:bg-[#2a3942]' : 'hover:bg-gray-50'
                                }`}
                              >
                                <span className="w-8 h-8 rounded-full bg-emerald-500/15 text-emerald-600 dark:text-emerald-400 flex items-center justify-center shrink-0">
                                  <Camera className="w-4 h-4" />
                                </span>
                                <span className="min-w-0">
                                  <span className="block text-xs font-bold leading-tight">Câmera</span>
                                  <span className="block text-[10px] opacity-70 truncate">Tirar foto da gôndola ou produto</span>
                                </span>
                              </button>

                              <button
                                type="button"
                                role="menuitem"
                                onClick={triggerGalleryPicker}
                                className={`w-full px-2.5 py-2 min-h-[42px] rounded-xl flex items-center gap-2.5 text-left transition-colors cursor-pointer ${
                                  isDarkTheme ? 'hover:bg-[#2a3942]' : 'hover:bg-gray-50'
                                }`}
                              >
                                <span className="w-8 h-8 rounded-full bg-sky-500/15 text-sky-600 dark:text-sky-400 flex items-center justify-center shrink-0">
                                  <ImageIcon className="w-4 h-4" />
                                </span>
                                <span className="min-w-0">
                                  <span className="block text-xs font-bold leading-tight">Galeria / Fotos e Vídeos</span>
                                  <span className="block text-[10px] opacity-70 truncate">Escolher mídia salva no aparelho</span>
                                </span>
                              </button>

                              <button
                                type="button"
                                role="menuitem"
                                onClick={triggerDocumentPicker}
                                className={`w-full px-2.5 py-2 min-h-[42px] rounded-xl flex items-center gap-2.5 text-left transition-colors cursor-pointer ${
                                  isDarkTheme ? 'hover:bg-[#2a3942]' : 'hover:bg-gray-50'
                                }`}
                              >
                                <span className="w-8 h-8 rounded-full bg-violet-500/15 text-violet-600 dark:text-violet-400 flex items-center justify-center shrink-0">
                                  <FileText className="w-4 h-4" />
                                </span>
                                <span className="min-w-0">
                                  <span className="block text-xs font-bold leading-tight">Documento (PDF / Arquivo)</span>
                                  <span className="block text-[10px] opacity-70 truncate">PDF, receita, planilha, XML ou áudio</span>
                                </span>
                              </button>
                            </div>
                          )}

                          <button
                            type="button"
                            onClick={() => {
                              if (otherUserViewing || isProcessingPhoto) return;
                              setIsPushInviteOpen(false);
                              setIsAttachMenuOpen((prev) => !prev);
                            }}
                            disabled={!!otherUserViewing || isProcessingPhoto}
                            aria-expanded={isAttachMenuOpen}
                            aria-haspopup="menu"
                            aria-label="Anexar mídia ou documento"
                            title="Anexar câmera, galeria ou documento (ou cole print com Ctrl+V)"
                            className={`w-[38px] h-[38px] sm:w-9 sm:h-9 rounded-lg flex items-center justify-center transition-colors cursor-pointer disabled:opacity-40 ${
                              isAttachMenuOpen
                                ? 'bg-[#00a884]/15 text-[#00a884]'
                                : isDarkTheme
                                  ? 'text-[#8696a0] hover:text-[#e9edef] hover:bg-[#202c33]'
                                  : 'text-gray-500 hover:text-[#00a884] hover:bg-gray-100'
                            }`}
                          >
                            <Paperclip className="w-5 h-5" />
                          </button>

                          <button
                            type="button"
                            onClick={triggerNativeCamera}
                            disabled={!!otherUserViewing || isProcessingPhoto}
                            aria-label="Tirar foto com a câmera"
                            title="Câmera (1 toque): tirar foto da gôndola ou produto"
                            className={`w-[38px] h-[38px] sm:w-9 sm:h-9 rounded-lg flex items-center justify-center transition-colors cursor-pointer disabled:opacity-40 ${
                              isDarkTheme
                                ? 'bg-[#00a884]/20 text-[#00a884] sm:bg-transparent sm:text-[#8696a0] hover:text-[#00a884] hover:bg-[#202c33]'
                                : 'bg-emerald-50 text-[#00a884] sm:bg-transparent sm:text-gray-500 hover:text-[#00a884] hover:bg-emerald-50'
                            }`}
                          >
                            <Camera className="w-5 h-5" />
                          </button>
                        </div>
                        <textarea
                          ref={messageTextareaRef}
                          value={messageInput}
                          onChange={handleMessageInputChange}
                          onPaste={handleComposerPaste}
                          placeholder={
                            otherUserViewing
                              ? `Aguarde, ${otherUserViewing} está digitando...`
                              : isPrivateNote
                                ? 'Digite uma nota interna...'
                                : "Digite uma mensagem, '/' para atalhos ou Ctrl+V para colar print"
                          }
                          disabled={!!otherUserViewing}
                          className={`flex-1 max-h-28 px-2 py-1.5 outline-none resize-none text-sm bg-transparent ${
                            isDarkTheme
                              ? 'text-[#e9edef] placeholder-[#8696a0]'
                              : 'text-gray-800 placeholder-gray-500'
                          } ${otherUserViewing ? 'cursor-not-allowed opacity-50' : ''}`}
                          rows={1}
                          onKeyDown={handleCannedKeyDown}
                        />
                      </div>

                      {!messageInput.trim() && !pendingAttachment && !otherUserViewing ? (
                        <button
                          type="button"
                          onClick={() => setIsRecordingAudio(true)}
                          className={`w-10 h-10 rounded-full flex items-center justify-center transition-all shadow-sm shrink-0 cursor-pointer ${
                            isPrivateNote
                              ? 'bg-amber-500 hover:bg-amber-600 text-white'
                              : 'bg-[#00a884] hover:bg-[#008f6f] text-white'
                          }`}
                          title="Gravar nota de voz (áudio PTT)"
                        >
                          <Mic className="w-4 h-4" />
                        </button>
                      ) : (
                        <button
                          type="button"
                          onClick={handleSendMessage}
                          disabled={(!messageInput.trim() && !pendingAttachment) || !!otherUserViewing}
                          className={`w-10 h-10 rounded-full flex items-center justify-center transition-all shadow-sm shrink-0 cursor-pointer ${
                            (messageInput.trim() || pendingAttachment) && !otherUserViewing
                              ? isPrivateNote
                                ? 'bg-amber-500 hover:bg-amber-600 text-white'
                                : 'bg-[#00a884] hover:bg-[#008f6f] text-white'
                              : isDarkTheme
                                ? 'bg-[#2a3942] text-[#8696a0] cursor-not-allowed'
                                : 'bg-gray-200 text-gray-400 cursor-not-allowed'
                          }`}
                          title="Enviar mensagem"
                        >
                          <Send className="w-4 h-4" />
                        </button>
                      )}
                    </div>
                    )}
                  </div>
                ) : selectedIsAssignedToOther ? (
                  <div
                    className={`px-4 py-3.5 border-t pb-safe flex-shrink-0 flex flex-col sm:flex-row items-center justify-between gap-3 ${
                      isDarkTheme
                        ? 'bg-[#202c33] border-[#2a3942] text-[#e9edef]'
                        : 'bg-[#f0f2f5] border-gray-200 text-gray-700'
                    }`}
                  >
                    <div className="flex items-center gap-2.5 min-w-0">
                      <div
                        className={`w-8 h-8 rounded-full flex items-center justify-center shrink-0 ${
                          isDarkTheme ? 'bg-[#2a3942] text-amber-300' : 'bg-amber-100 text-amber-700'
                        }`}
                      >
                        <Lock className="w-4 h-4" />
                      </div>
                      <div className="min-w-0">
                        <p className="text-xs font-bold truncate">
                          Em atendimento com{' '}
                          <span className={isDarkTheme ? 'text-white' : 'text-gray-900'}>
                            {selectedAssigneeFullName}
                          </span>
                          {selectedAssignedAtLabel ? ` desde ${selectedAssignedAtLabel}` : ''}
                        </p>
                        <p
                          className={`text-[11px] truncate ${
                            isDarkTheme ? 'text-[#8696a0]' : 'text-gray-500'
                          }`}
                        >
                          Modo somente leitura — puxe o atendimento para assumir e responder ao cliente.
                        </p>
                      </div>
                    </div>

                    <button
                      type="button"
                      disabled={isAssignmentActionLoading}
                      onClick={() =>
                        setTakeoverConfirmTarget({
                          conversationId: selectedConversation.id,
                          assignedUserName: selectedAssigneeFullName,
                        })
                      }
                      className={`px-4 py-2 rounded-xl text-xs font-bold border transition-colors shrink-0 cursor-pointer disabled:opacity-60 flex items-center gap-1.5 ${
                        isDarkTheme
                          ? 'bg-[#111b21] border-[#2a3942] text-[#e9edef] hover:bg-[#2a3942]'
                          : 'bg-white border-gray-300 text-gray-800 hover:bg-gray-100 shadow-2xs'
                      }`}
                    >
                      <UserPlus className="w-3.5 h-3.5" />
                      <span>Puxar atendimento</span>
                    </button>
                  </div>
                ) : (
                  <div
                    className={`p-4 border-t text-center flex flex-col items-center justify-center pb-safe flex-shrink-0 ${
                      isDarkTheme
                        ? 'bg-[#202c33] border-[#2a3942] text-[#e9edef]'
                        : 'bg-[#f0f2f5] border-gray-200 text-gray-600'
                    }`}
                  >
                    <p className="text-xs font-bold mb-2">
                      Esta conversa está aguardando na fila de atendimento.
                    </p>
                    <button
                      type="button"
                      disabled={isAssignmentActionLoading}
                      onClick={handleAssumeConversation}
                      className="px-5 py-2 bg-[#00a884] hover:bg-[#008f6f] text-white text-xs font-bold rounded-xl shadow-sm transition-all flex items-center gap-2 cursor-pointer disabled:opacity-60"
                    >
                      <UserPlus className="w-4 h-4" />
                      <span>{isAssignmentActionLoading ? 'Assumindo atendimento...' : 'Assumir atendimento'}</span>
                    </button>
                  </div>
                )}
              </>
            ) : (
              <div
                className={`flex-1 flex flex-col items-center justify-center p-8 text-center border-b-[6px] border-[#00a884] ${
                  isDarkTheme
                    ? 'bg-[#222e35] text-[#8696a0]'
                    : 'bg-[#f0f2f5] text-[#667781]'
                }`}
              >
                <div className="w-16 h-16 rounded-full bg-[#00a884]/15 flex items-center justify-center mb-4">
                  <MessageSquare className="w-8 h-8 text-[#00a884]" />
                </div>
                <h3
                  className={`text-lg font-bold mb-1 ${
                    isDarkTheme ? 'text-[#e9edef]' : 'text-[#41525d]'
                  }`}
                >
                  Central de Atendimento WhatsApp Web
                </h3>
                <p className="text-xs max-w-sm">
                  Selecione uma conversa na lista para visualizar as mensagens, consultar o catálogo ou montar o pedido do cliente.
                </p>
                <button
                  type="button"
                  onClick={handleBackToList}
                  className="md:hidden mt-4 px-4 py-2 rounded-xl bg-[#00a884] hover:bg-[#008f6f] text-white text-xs font-bold flex items-center gap-1.5 shadow-sm cursor-pointer"
                >
                  <ChevronLeft className="w-4 h-4" />
                  <span>Voltar para a lista de conversas</span>
                </button>
              </div>
            )}
          </div>

          {/* COLUMN 3: Painel Direito Retrátil no Desktop (Cliente / Catálogo / Pedido) */}
          <div
            className={`${activeView === 'SIDEBAR' ? 'flex' : 'hidden'} ${
              isRightPanelOpen ? 'md:flex' : 'md:hidden'
            } w-full md:w-[340px] lg:w-[360px] shrink-0 h-full min-h-0 bg-white border-l border-gray-200 flex-col absolute inset-0 md:relative z-30`}
          >
            {/* Mobile Header for Sidebar */}
            <div className="md:hidden h-14 px-4 border-b border-gray-200 flex items-center justify-between bg-gray-50 flex-shrink-0">
              <div className="flex items-center">
                <button
                  type="button"
                  onClick={() => setActiveView('CHAT')}
                  className="p-2 -ml-2 text-gray-500 hover:bg-gray-200 rounded-full mr-2"
                >
                  <ChevronLeft className="w-6 h-6" />
                </button>
                <h2 className="font-bold text-gray-800 text-sm">
                  {sidebarTab === 'cliente'
                    ? 'Cliente'
                    : sidebarTab === 'catalogo'
                      ? 'Catálogo da Loja'
                      : 'Fechar Pedido'}
                </h2>
              </div>
              {activeCartCount > 0 && sidebarTab !== 'pedido' && (
                <button
                  type="button"
                  onClick={() => setSidebarTab('pedido')}
                  className="px-2.5 py-1 rounded-lg bg-emerald-600 text-white text-[11px] font-black flex items-center gap-1"
                >
                  <ShoppingCart className="w-3 h-3" /> {activeCartCount}
                </button>
              )}
            </div>

            {/* 3 Abas Compactas da Lateral Direita + Botão X para recolher no Desktop */}
            <div className="flex items-center gap-1 p-2 border-b border-gray-200 bg-gray-50/80 flex-shrink-0">
              <div className="grid grid-cols-3 gap-1 flex-1">
                <button
                  type="button"
                  onClick={() => setSidebarTab('cliente')}
                  className={`py-1.5 px-2 rounded-lg text-[11px] font-bold flex items-center justify-center gap-1 transition-all cursor-pointer ${
                    sidebarTab === 'cliente'
                      ? 'bg-white text-emerald-700 shadow-xs border border-emerald-200'
                      : 'text-gray-600 hover:bg-white/70'
                  }`}
                >
                  <User className="w-3.5 h-3.5 shrink-0" />
                  <span className="truncate">Cliente</span>
                </button>
                <button
                  type="button"
                  onClick={() => setSidebarTab('catalogo')}
                  className={`py-1.5 px-2 rounded-lg text-[11px] font-bold flex items-center justify-center gap-1 transition-all cursor-pointer ${
                    sidebarTab === 'catalogo'
                      ? 'bg-white text-emerald-700 shadow-xs border border-emerald-200'
                      : 'text-gray-600 hover:bg-white/70'
                  }`}
                >
                  <Pill className="w-3.5 h-3.5 shrink-0" />
                  <span className="truncate">Catálogo</span>
                </button>
                <button
                  type="button"
                  onClick={() => setSidebarTab('pedido')}
                  className={`py-1.5 px-2 rounded-lg text-[11px] font-bold flex items-center justify-center gap-1 transition-all cursor-pointer ${
                    sidebarTab === 'pedido'
                      ? 'bg-white text-emerald-700 shadow-xs border border-emerald-200'
                      : 'text-gray-600 hover:bg-white/70'
                  }`}
                >
                  <ShoppingCart className="w-3.5 h-3.5 shrink-0" />
                  <span className="truncate">Pedido</span>
                  {activeCartCount > 0 && (
                    <span className="px-1.5 py-0.2 rounded-full bg-emerald-600 text-white text-[9px] font-black leading-tight">
                      {activeCartCount}
                    </span>
                  )}
                </button>
              </div>

              <button
                type="button"
                onClick={() => setIsRightPanelOpen(false)}
                title="Recolher painel lateral para ampliar o chat"
                className="hidden md:flex p-1.5 rounded-lg text-gray-400 hover:text-gray-700 hover:bg-gray-200/70 transition-colors cursor-pointer shrink-0"
              >
                <X className="w-4 h-4" />
              </button>
            </div>

            <div className="flex-1 min-h-0 overflow-y-auto p-3.5">
              {sidebarTab === 'catalogo' ? (
                <ChatCatalogTab
                  tenantId={tenantId}
                  conversationId={selectedConversation?.id}
                  cartItems={activeDraft.items}
                  getAuthHeaders={getChatAuthHeaders}
                  onSendPhotoAndPrice={handleSendCatalogPhotoAndPrice}
                  onSendPriceText={handleSendCatalogPriceText}
                  onAddToCart={handleAddProductToChatCart}
                  onUpdateCartQty={handleUpdateChatCartQty}
                  onImagePreview={(url) =>
                    setSelectedImagePreview({ url, fileName: 'produto.jpg' })
                  }
                  onGoToOrderTab={() => {
                    setSidebarTab('pedido');
                    setIsRightPanelOpen(true);
                  }}
                />
              ) : sidebarTab === 'pedido' && selectedConversation ? (
                <ChatOrderTab
                  tenantId={tenantId}
                  tenant={tenant}
                  conversation={selectedConversation}
                  draft={activeDraft}
                  onUpdateDraft={updateActiveDraft}
                  onClearDraft={clearActiveDraft}
                  onGoToCatalogTab={() => {
                    setSidebarTab('catalogo');
                    setIsRightPanelOpen(true);
                  }}
                  getAuthHeaders={getChatAuthHeaders}
                  onOrderSuccess={(createdOrder, meta) => {
                    if (selectedConversation?.id) {
                      conversationsWithOrderRef.current.add(String(selectedConversation.id));
                    }
                    if (typeof onOrderCreatedLocally === 'function' && createdOrder?.id) {
                      onOrderCreatedLocally(createdOrder);
                    }
                    if (meta.whatsappSummarySent) {
                      toast.success(`Pedido #${createdOrder?.id} registrado e resumo enviado no WhatsApp!`);
                    } else if (meta.whatsappError) {
                      toast.warning(`Pedido #${createdOrder?.id} salvo! (${meta.whatsappError})`);
                    } else {
                      toast.success(`Pedido #${createdOrder?.id} registrado com sucesso!`);
                    }
                    setSidebarTab('cliente');
                    if (selectedConversation?.id) {
                      const ctxKey = getContactCacheKey(selectedConversation);
                      if (ctxKey) customerContextCacheRef.current.delete(ctxKey);
                      fetchCustomerContext(selectedConversation, { background: false });
                      fetchMessages(selectedConversation.id, { background: true });
                    }
                  }}
                />
              ) : sidebarTab === 'pedido' ? (
                <div className="flex h-full items-center justify-center text-center p-4">
                  <p className="text-gray-400 text-sm">Selecione uma conversa para montar e fechar um pedido.</p>
                </div>
              ) : selectedConversation ? (
                <div className="space-y-5">
                  <div className="text-center">
                    <div className="w-16 h-16 bg-emerald-100 rounded-full mx-auto flex items-center justify-center mb-2">
                      <User className="w-8 h-8 text-emerald-600" />
                    </div>
                    <h2 className="text-base font-bold text-gray-800">{selectedConversation.contact.name}</h2>
                    <p className="text-xs text-gray-500">
                      {String(selectedConversation.contact?.phone_number || '')
                        .trim()
                        .toLowerCase()
                        .endsWith('@lid')
                        ? 'Contato WhatsApp'
                        : selectedConversation.contact?.phone_number}
                    </p>
                    {customerOrders.length > 0 && (
                      <div className="mt-2 inline-block px-2 py-0.5 bg-emerald-50 text-emerald-600 text-[11px] font-bold rounded-lg border border-emerald-100">
                        Já comprou na loja
                      </div>
                    )}
                  </div>

                  {continuousUseData && (
                    <div className="space-y-2.5">
                      <h3 className="font-black text-xs uppercase tracking-widest text-gray-400 flex items-center gap-2">
                        <AlertCircle className="w-4 h-4 text-amber-500" /> Uso Contínuo (Ficha Cadastral)
                      </h3>
                      <div className="bg-amber-50/70 p-3 rounded-xl border border-amber-200/80 shadow-xs">
                        <div className="flex items-center justify-between">
                          <p className="font-bold text-gray-800 text-sm">{continuousUseData.medicamento_nome || 'Medicamento de Uso Contínuo'}</p>
                          <span className="px-2 py-0.5 bg-amber-100 text-amber-700 text-[10px] font-extrabold rounded-md flex items-center gap-1">
                            <Pill className="w-3 h-3" /> Cadastrado
                          </span>
                        </div>
                        <p className="text-xs text-gray-600 mt-1">
                          Última compra: {continuousUseData.ultimo_pedido_at ? new Date(continuousUseData.ultimo_pedido_at).toLocaleDateString('pt-BR') : 'N/A'}
                        </p>
                        <p className="text-xs font-bold text-amber-700 mt-1">
                          Ciclo de recompra: {continuousUseData.dias_intervalo || 30} dias
                        </p>
                        <button
                          type="button"
                          onClick={() => {
                            const med = continuousUseData.medicamento_nome || 'seu medicamento de uso contínuo';
                            setMessageInput(`Olá, ${selectedConversation?.contact?.name || 'Cliente'}! Notamos que o ciclo do seu tratamento com *${med}* está na época de renovação. Deseja que separemos o seu pedido para entrega hoje?`);
                            setActiveView('CHAT');
                          }}
                          className="mt-2 w-full py-1.5 bg-white border border-amber-300 text-amber-800 text-xs font-bold rounded-lg hover:bg-amber-100 transition-colors shadow-xs flex items-center justify-center gap-1.5 cursor-pointer"
                        >
                          <Sparkles className="w-3.5 h-3.5 text-amber-600" /> Oferecer Reposição
                        </button>
                      </div>
                    </div>
                  )}

                  <div className="space-y-3">
                    <div className="flex items-center justify-between">
                      <h3 className="font-black text-xs uppercase tracking-widest text-gray-400 flex items-center gap-2">
                        <ShoppingBag className="w-4 h-4 text-emerald-600" /> Últimos Pedidos ({isFetchingContext ? '...' : customerOrders.length})
                      </h3>
                      {!isFetchingContext && customerOrders.length > 0 && (
                        <span className="text-[10px] text-gray-400 font-medium">Toque para ver itens</span>
                      )}
                    </div>

                    {isFetchingContext && customerOrders.length === 0 ? (
                      <div className="space-y-2.5">
                        <div className="p-3 bg-gray-50 rounded-xl border border-gray-100 animate-pulse space-y-2">
                          <div className="h-3.5 w-28 bg-gray-200 rounded" />
                          <div className="h-3 w-40 bg-gray-200/80 rounded" />
                        </div>
                        <div className="p-3 bg-gray-50 rounded-xl border border-gray-100 animate-pulse space-y-2">
                          <div className="h-3.5 w-24 bg-gray-200 rounded" />
                          <div className="h-3 w-36 bg-gray-200/80 rounded" />
                        </div>
                        <div className="flex items-center justify-center gap-2 py-2">
                          <RefreshCw className="w-4 h-4 text-emerald-500 animate-spin" />
                          <p className="text-xs text-gray-400">Carregando pedidos e receitas...</p>
                        </div>
                      </div>
                    ) : customerOrders.length > 0 ? (
                      <div className="space-y-2.5">
                        {customerOrders.map((order: any, idx: number) => {
                          const orderId = String(order.id || idx);
                          const isExpanded = expandedOrderIds.includes(orderId);
                          const orderDate = order.created_at || order.date;
                          const formattedDate = orderDate ? new Date(orderDate).toLocaleDateString('pt-BR') : 'Data recente';
                          const items: any[] = Array.isArray(order.items) ? order.items : [];
                          const continuousItemsCount = items.filter((it) => isProductContinuousUse(it)).length;

                          return (
                            <div
                              key={orderId}
                              className="bg-white rounded-xl border border-gray-200 overflow-hidden shadow-xs transition-all hover:border-gray-300"
                            >
                              <div
                                onClick={() => toggleOrderAccordion(orderId)}
                                className="p-3 bg-gray-50/70 hover:bg-gray-100/70 cursor-pointer flex items-center justify-between transition-colors select-none"
                              >
                                <div className="flex-1 min-w-0 pr-2">
                                  <div className="flex items-center gap-1.5 flex-wrap">
                                    <span className="text-xs font-black text-gray-800">
                                      #{order.id ? String(order.id).substring(0, 6).toUpperCase() : `PED-${idx + 1}`}
                                    </span>
                                    <span className="text-[10px] px-1.5 py-0.2 bg-gray-200 text-gray-700 font-bold rounded">
                                      {formattedDate}
                                    </span>
                                    {continuousItemsCount > 0 && (
                                      <span className="text-[10px] px-1.5 py-0.2 bg-emerald-100 text-emerald-800 font-bold rounded flex items-center gap-1">
                                        <Pill className="w-2.5 h-2.5" /> {continuousItemsCount} Uso Contínuo
                                      </span>
                                    )}
                                  </div>
                                  <p className="text-[11px] text-gray-500 mt-0.5 truncate">
                                    {items.length > 0 ? `${items.length} ${items.length === 1 ? 'item' : 'itens'}` : 'Detalhes do pedido'} - <span className="capitalize">{order.status || 'Finalizado'}</span>
                                  </p>
                                </div>

                                <div className="flex items-center gap-2">
                                  <span className="text-sm font-extrabold text-emerald-600 whitespace-nowrap">
                                    R$ {Number(order.total || 0).toFixed(2).replace('.', ',')}
                                  </span>
                                  <div className="p-1 rounded-full text-gray-400 hover:text-gray-600">
                                    {isExpanded ? <ChevronUp className="w-4 h-4" /> : <ChevronDown className="w-4 h-4" />}
                                  </div>
                                </div>
                              </div>

                              {isExpanded && (
                                <div className="p-3 bg-white border-t border-gray-100 space-y-3">
                                  {items.length > 0 ? (
                                    <div className="space-y-2.5">
                                      {items.map((item: any, iIdx: number) => {
                                        const forecast = calculateItemDepletionForecast(orderDate, item);
                                        const itemQty = Math.max(1, Number(item.quantity) || 1);
                                        const itemPrice = Number(item.price || item.unit_price || 0);

                                        return (
                                          <div
                                            key={item.id || iIdx}
                                            className={`p-2.5 rounded-lg border text-xs ${
                                              forecast.isContinuousUse
                                                ? 'bg-emerald-50/40 border-emerald-200/70'
                                                : 'bg-gray-50/50 border-gray-100'
                                            }`}
                                          >
                                            <div className="flex items-start justify-between gap-2">
                                              <div className="flex-1">
                                                <div className="flex items-center gap-1.5 flex-wrap">
                                                  <span className="font-extrabold text-gray-800">
                                                    {itemQty}x {item.name || item.product_name || 'Produto'}
                                                  </span>
                                                  {forecast.isContinuousUse && (
                                                    <span className="px-1.5 py-0.2 bg-emerald-600 text-white text-[9px] font-black uppercase tracking-wider rounded flex items-center gap-0.5 shadow-2xs">
                                                      <Pill className="w-2.5 h-2.5" /> Uso Contínuo
                                                    </span>
                                                  )}
                                                </div>
                                                {item.presentation && (
                                                  <p className="text-[10px] text-gray-500 mt-0.5">{item.presentation}</p>
                                                )}
                                              </div>
                                              <span className="font-bold text-gray-700 whitespace-nowrap">
                                                R$ {(itemPrice * itemQty).toFixed(2).replace('.', ',')}
                                              </span>
                                            </div>

                                            {forecast.isContinuousUse && (
                                              <div
                                                className={`mt-2 p-2 rounded-md border flex flex-col gap-1.5 ${
                                                  forecast.urgency === 'OVERDUE'
                                                    ? 'bg-red-50 border-red-200 text-red-800'
                                                    : forecast.urgency === 'URGENT'
                                                      ? 'bg-amber-50 border-amber-200 text-amber-800'
                                                      : forecast.urgency === 'UPCOMING'
                                                        ? 'bg-blue-50 border-blue-200 text-blue-800'
                                                        : 'bg-emerald-50 border-emerald-200 text-emerald-800'
                                                }`}
                                              >
                                                <div className="flex items-center justify-between gap-1">
                                                  <div className="flex items-center gap-1.5 font-bold text-[11px]">
                                                    <Clock className="w-3.5 h-3.5 shrink-0" />
                                                    <span>{forecast.statusText}</span>
                                                  </div>
                                                  <span className="text-[10px] font-semibold opacity-80 whitespace-nowrap">
                                                    Término: {forecast.endDateFormatted}
                                                  </span>
                                                </div>

                                                <div className="flex items-center justify-between pt-1 border-t border-black/5 gap-2">
                                                  <span className="text-[10px] opacity-75">
                                                    Estimativa: {forecast.durationDays} dias ({itemQty > 1 ? `${itemQty} caixas` : '1 caixa'})
                                                  </span>
                                                  <button
                                                    type="button"
                                                    onClick={(e) => {
                                                      e.stopPropagation();
                                                      setMessageInput(forecast.suggestedMessage);
                                                      setActiveView('CHAT');
                                                    }}
                                                    className="px-2 py-0.5 bg-white font-bold text-[10px] rounded shadow-2xs hover:bg-gray-50 transition-colors border border-current shrink-0 cursor-pointer flex items-center gap-1"
                                                  >
                                                    <Sparkles className="w-2.5 h-2.5" /> Oferecer Reposição
                                                  </button>
                                                </div>
                                              </div>
                                            )}
                                          </div>
                                        );
                                      })}
                                    </div>
                                  ) : (
                                    <p className="text-xs text-gray-400 text-center py-1">Itens não detalhados neste pedido.</p>
                                  )}
                                </div>
                              )}
                            </div>
                          );
                        })}
                      </div>
                    ) : (
                      <div className="text-center py-6 px-4 bg-gray-50 rounded-xl border border-gray-100">
                        <ShoppingBag className="w-8 h-8 mx-auto text-gray-300 mb-1" />
                        <p className="text-xs text-gray-500 font-medium">Nenhum pedido anterior localizado para este telefone.</p>
                      </div>
                    )}
                  </div>
                </div>
              ) : (
                <div className="flex h-full items-center justify-center text-center p-4">
                  <p className="text-gray-400 text-sm">O contexto do cliente aparecerá aqui ao selecionar uma conversa.</p>
                </div>
              )}
            </div>
          </div>
        </div>
      )}

      <ChatTransferModal 
        isOpen={isTransferModalOpen}
        onClose={() => setIsTransferModalOpen(false)}
        onTransfer={handleTransfer}
        onReturnToQueue={selectedIsAssignedToMe ? handleReturnToQueue : undefined}
        tenantId={tenantId}
        currentAssigneeId={selectedConversation?.assigned_user_id || null}
      />

      {/* Modal de Confirmação para Puxar Atendimento (Takeover) */}
      {takeoverConfirmTarget && (
        <div
          className="fixed inset-0 z-50 bg-black/50 backdrop-blur-[1px] flex items-center justify-center p-4 animate-in fade-in duration-150"
          onClick={() => {
            if (!isAssignmentActionLoading) setTakeoverConfirmTarget(null);
          }}
        >
          <div
            className="bg-white rounded-2xl shadow-2xl border border-gray-200 w-full max-w-sm p-5 space-y-4 animate-in zoom-in-95 duration-150"
            onClick={(e) => e.stopPropagation()}
          >
            <div className="flex items-start gap-3">
              <div className="w-10 h-10 rounded-full bg-amber-100 text-amber-700 flex items-center justify-center shrink-0">
                <UserPlus className="w-5 h-5" />
              </div>
              <div className="min-w-0">
                <h3 className="text-sm font-black text-gray-900">Puxar atendimento?</h3>
                <p className="text-xs text-gray-600 mt-1 leading-relaxed">
                  Tem certeza que deseja puxar este atendimento de{' '}
                  <strong className="text-gray-900">{takeoverConfirmTarget.assignedUserName}</strong>?
                  O histórico permanecerá visível e você passará a responder ao cliente.
                </p>
              </div>
            </div>

            <div className="flex items-center justify-end gap-2 pt-1">
              <button
                type="button"
                disabled={isAssignmentActionLoading}
                onClick={() => {
                  pendingReengageAfterTakeoverRef.current = null;
                  setTakeoverConfirmTarget(null);
                }}
                className="px-3.5 py-2 rounded-xl text-xs font-bold text-gray-600 hover:bg-gray-100 transition-colors cursor-pointer disabled:opacity-50"
              >
                Cancelar
              </button>
              <button
                type="button"
                disabled={isAssignmentActionLoading}
                onClick={handleConfirmTakeover}
                className="px-4 py-2 rounded-xl text-xs font-black bg-[#00a884] hover:bg-[#008f6f] text-white transition-colors cursor-pointer disabled:opacity-60 flex items-center gap-1.5"
              >
                <UserPlus className="w-3.5 h-3.5" />
                <span>{isAssignmentActionLoading ? 'Puxando...' : 'Puxar atendimento'}</span>
              </button>
            </div>
          </div>
        </div>
      )}

      {!isOperador && !isChatOnly && (
        <WhatsAppConnectModal
          isOpen={isConnectModalOpen}
          onClose={() => {
            setIsConnectModalOpen(false);
            fetchConversations();
            fetchInboxes();
          }}
          onHistorySynced={() => {
            fetchConversations();
          }}
          tenantId={tenantId}
        />
      )}

      {/* Modal de Confirmação de Exclusão de Mensagem */}
      {deleteTargetMsg && (
        <div
          className="fixed inset-0 z-50 bg-black/50 backdrop-blur-[1px] flex items-center justify-center p-4 animate-in fade-in duration-150"
          onClick={() => {
            if (!isDeletingMsg) {
              setDeleteTargetMsg(null);
              setDeleteLocalOnlyPrompt(null);
            }
          }}
        >
          <div
            className="bg-white rounded-2xl shadow-2xl border border-gray-100 max-w-sm w-full p-5 space-y-4"
            onClick={(e) => e.stopPropagation()}
          >
            <div className="flex items-start gap-3">
              <div className="w-10 h-10 rounded-full bg-red-50 text-red-600 flex items-center justify-center shrink-0">
                <Trash2 className="w-5 h-5" />
              </div>
              <div className="flex-1 min-w-0">
                <h3 className="text-sm font-black text-gray-900">
                  {deleteTargetMsg.is_private
                    ? 'Excluir esta nota interna?'
                    : deleteTargetMsg.sender_type === 'CUSTOMER'
                      ? 'Remover mensagem apenas no FarmaFlow?'
                      : deleteLocalOnlyPrompt
                        ? 'Não foi possível apagar no WhatsApp'
                        : 'Apagar esta mensagem para todos no WhatsApp?'}
                </h3>
                <p className="text-xs text-gray-500 mt-1 leading-relaxed">
                  {deleteTargetMsg.is_private
                    ? 'Esta nota interna será removida apenas da Central de Chat (nunca é enviada ao cliente).'
                    : deleteTargetMsg.sender_type === 'CUSTOMER'
                      ? 'Por limitação do WhatsApp, mensagens enviadas pelo cliente não podem ser apagadas no aparelho dele.'
                      : deleteLocalOnlyPrompt
                        ? deleteLocalOnlyPrompt
                        : 'A mensagem será removida da conversa no WhatsApp do cliente e marcada como apagada aqui.'}
                </p>
              </div>
            </div>

            <div className="flex items-center justify-end gap-2 pt-1">
              <button
                type="button"
                disabled={isDeletingMsg}
                onClick={() => {
                  setDeleteTargetMsg(null);
                  setDeleteLocalOnlyPrompt(null);
                }}
                className="px-3.5 py-2 rounded-xl text-xs font-bold text-gray-600 hover:bg-gray-100 transition-colors cursor-pointer disabled:opacity-50"
              >
                Cancelar
              </button>

              {deleteLocalOnlyPrompt || deleteTargetMsg.sender_type === 'CUSTOMER' ? (
                <button
                  type="button"
                  disabled={isDeletingMsg}
                  onClick={() => handleConfirmDeleteMessage(true)}
                  className="px-4 py-2 rounded-xl text-xs font-black bg-red-600 hover:bg-red-700 text-white transition-colors cursor-pointer disabled:opacity-60 flex items-center gap-1.5"
                >
                  {isDeletingMsg ? 'Apagando...' : 'Apagar apenas no FarmaFlow'}
                </button>
              ) : (
                <button
                  type="button"
                  disabled={isDeletingMsg}
                  onClick={() => handleConfirmDeleteMessage(false)}
                  className="px-4 py-2 rounded-xl text-xs font-black bg-red-600 hover:bg-red-700 text-white transition-colors cursor-pointer disabled:opacity-60 flex items-center gap-1.5"
                >
                  {isDeletingMsg
                    ? (deleteTargetMsg.is_private ? 'Excluindo...' : 'Apagando...')
                    : (deleteTargetMsg.is_private ? 'Excluir' : 'Apagar para todos')}
                </button>
              )}
            </div>
          </div>
        </div>
      )}

      {/* Modal de Pré-visualização de Imagem / Lightbox (Zoom, Rotação 90° e Download) */}
      <ChatImageLightbox
        image={selectedImagePreview}
        onClose={() => setSelectedImagePreview(null)}
        isDownloading={Boolean(
          selectedImagePreview &&
            downloadingMediaIds[String(selectedImagePreview.msg?.id || selectedImagePreview.url)]
        )}
        onDownload={(img) => {
          void handleDownloadChatMedia(img.msg, img.url, img.fileName);
        }}
      />

      {/* Modal de Visualização Autenticada de PDF */}
      <ChatPdfPreviewModal
        pdf={pdfPreviewModal}
        onClose={closePdfPreviewModal}
        isDownloading={Boolean(
          pdfPreviewModal &&
            downloadingMediaIds[String(pdfPreviewModal.msg?.id || pdfPreviewModal.blobUrl)]
        )}
        onDownload={() => {
          if (pdfPreviewModal) {
            void handleDownloadChatMedia(
              pdfPreviewModal.msg,
              pdfPreviewModal.blobUrl,
              pdfPreviewModal.fileName
            );
          }
        }}
      />

      {/* Modais Fase 2: Nova Conversa, Encaminhar Mensagem e Editar Mensagem */}
      <ChatNewConversationModal
        isOpen={isNewConversationModalOpen}
        isDarkTheme={isDarkTheme}
        isSubmitting={isStartingConversation}
        onClose={() => setIsNewConversationModalOpen(false)}
        onSubmit={handleStartNewConversation}
      />

      <ChatForwardMessageModal
        message={forwardModalMessage}
        conversations={conversations}
        currentConversationId={selectedConversation?.id || null}
        isDarkTheme={isDarkTheme}
        isSubmitting={isForwardingMessage}
        onClose={() => setForwardModalMessage(null)}
        onConfirm={handleConfirmForwardMessage}
      />

      <ChatEditMessageModal
        message={editingMessage}
        initialText={editingMessage ? parseEditedMessageContent(editingMessage.content).text : ''}
        isDarkTheme={isDarkTheme}
        isSubmitting={isSavingEditedMessage}
        onClose={() => setEditingMessage(null)}
        onConfirm={handleConfirmEditMessage}
      />

      {/* Menu contextual flutuante estilo WhatsApp Web (aberto pela seta ⌄ ou botão direito no desktop) */}
      {desktopContextMenu && desktopContextMenuMsgObj && (
        <ChatDesktopMessageContextMenu
          position={{ x: desktopContextMenu.x, y: desktopContextMenu.y }}
          capabilities={getMessageCapabilities(desktopContextMenuMsgObj)}
          isDarkTheme={isDarkTheme}
          onClose={clearMessageSelection}
          onReact={(emoji) => handleSelectedMsgReact(desktopContextMenuMsgObj, emoji)}
          onReply={() => handleSelectedMsgReply(desktopContextMenuMsgObj)}
          onForward={() => handleSelectedMsgForward(desktopContextMenuMsgObj)}
          onCopy={() => void handleSelectedMsgCopy(desktopContextMenuMsgObj)}
          onDownloadMedia={() => handleSelectedMsgDownloadMedia(desktopContextMenuMsgObj)}
          onEdit={() => handleSelectedMsgEdit(desktopContextMenuMsgObj)}
          onDelete={() => handleSelectedMsgDelete(desktopContextMenuMsgObj)}
        />
      )}
      {/* Modal / Bottom Sheet Global de Motivo de Encerramento (Desktop + Mobile) */}
      {finalizeModalConversation && (
        <div
          className="fixed inset-0 z-[9999] bg-black/55 backdrop-blur-[1px] flex items-end sm:items-center justify-center p-0 sm:p-4 animate-in fade-in duration-150"
          onClick={() => {
            if (!isFinalizing) {
              setFinalizeModalConversation(null);
            }
          }}
        >
          <div
            onClick={(e) => e.stopPropagation()}
            className={`w-full sm:max-w-md rounded-t-2xl sm:rounded-2xl shadow-2xl border overflow-hidden pb-safe ${
              isDarkTheme
                ? 'bg-[#202c33] border-[#2a3942] text-[#e9edef]'
                : 'bg-white border-gray-200 text-gray-900'
            }`}
          >
            <div
              className={`px-4 py-3.5 border-b flex items-center justify-between gap-2 ${
                isDarkTheme ? 'border-[#2a3942] bg-[#111b21]' : 'border-gray-100 bg-gray-50'
              }`}
            >
              <div className="min-w-0">
                <h3 className="text-sm font-black truncate">
                  Motivo do encerramento
                </h3>
                <p
                  className={`text-[11px] truncate ${
                    isDarkTheme ? 'text-[#8696a0]' : 'text-gray-500'
                  }`}
                >
                  {finalizeModalConversation.contact?.name ||
                    finalizeModalConversation.contact?.phone_number ||
                    'Cliente'}{' '}
                  • selecione em 1 clique
                </p>
              </div>
              <button
                type="button"
                disabled={isFinalizing}
                onClick={() => setFinalizeModalConversation(null)}
                aria-label="Fechar seleção de motivo"
                className={`p-1.5 rounded-lg transition-colors cursor-pointer disabled:opacity-50 ${
                  isDarkTheme
                    ? 'text-[#8696a0] hover:bg-[#2a3942] hover:text-white'
                    : 'text-gray-400 hover:bg-gray-200/70 hover:text-gray-700'
                }`}
              >
                <X className="w-4 h-4" />
              </button>
            </div>

            <div className="p-3 space-y-1.5 max-h-[70vh] overflow-y-auto">
              {[
                { code: 'retirada_loja', label: 'Vai retirar na loja', badge: 'text-teal-600' },
                { code: 'cliente_parou_responder', label: 'Cliente parou de responder', badge: 'text-amber-600' },
                { code: 'falta_estoque', label: 'Falta de estoque', badge: 'text-red-600' },
                { code: 'preco_frete', label: 'Preço / Frete', badge: 'text-orange-600' },
                { code: 'duvida_informacao', label: 'Apenas dúvida / Informação', badge: 'text-blue-600' },
                { code: 'sem_motivo', label: 'Finalizar sem motivo', badge: 'text-gray-500' },
              ].map((opt) => {
                const isSubmittingOption =
                  isFinalizing && pendingFinalizeReason === opt.code;
                return (
                  <button
                    key={opt.code}
                    type="button"
                    disabled={isFinalizing}
                    onClick={() => void executeFinalize(finalizeModalConversation, opt.code)}
                    className={`w-full text-left px-3.5 py-3 rounded-xl border text-xs font-bold flex items-center justify-between gap-2 transition-colors cursor-pointer disabled:opacity-60 ${
                      isDarkTheme
                        ? 'bg-[#111b21] border-[#2a3942] hover:bg-[#2a3942] text-[#e9edef]'
                        : 'bg-white border-gray-200 hover:bg-gray-50 text-gray-800 active:bg-gray-100'
                    }`}
                  >
                    <span>
                      {isSubmittingOption ? `${opt.label} — Finalizando...` : opt.label}
                    </span>
                    {isSubmittingOption ? (
                      <RefreshCw className="w-4 h-4 animate-spin text-[#00a884] shrink-0" />
                    ) : (
                      <CheckCircle2 className={`w-4 h-4 shrink-0 ${opt.badge}`} />
                    )}
                  </button>
                );
              })}
            </div>

            <div
              className={`px-4 py-2.5 border-t flex justify-end ${
                isDarkTheme ? 'border-[#2a3942] bg-[#111b21]' : 'border-gray-100 bg-gray-50'
              }`}
            >
              <button
                type="button"
                disabled={isFinalizing}
                onClick={() => setFinalizeModalConversation(null)}
                className={`px-4 py-2 rounded-xl text-xs font-bold transition-colors cursor-pointer disabled:opacity-50 ${
                  isDarkTheme
                    ? 'text-[#aebac1] hover:bg-[#2a3942]'
                    : 'text-gray-600 hover:bg-gray-200/70'
                }`}
              >
                Cancelar
              </button>
            </div>
          </div>
        </div>
      )}

      {/* Menu contextual de conversa (Lista Lateral e Cards do Kanban) */}
      <ChatConversationContextMenu
        isOpen={Boolean(conversationContextMenu)}
        anchorX={conversationContextMenu?.x || 0}
        anchorY={conversationContextMenu?.y || 0}
        openedAt={conversationContextMenu?.openedAt || 0}
        contactName={
          conversationContextMenu?.conv?.contact?.name ||
          conversationContextMenu?.conv?.contact?.phone_number ||
          'Cliente'
        }
        contactPhone={conversationContextMenu?.conv?.contact?.phone_number || ''}
        canDelete={isManagerOrAdmin}
        isDarkTheme={isDarkTheme}
        onClose={() => setConversationContextMenu(null)}
        onOpenConversation={() => {
          if (conversationContextMenu?.conv) {
            if (chatDisplayMode === 'KANBAN') {
              handleOpenFromKanban(conversationContextMenu.conv);
            } else {
              handleSelectConversation(conversationContextMenu.conv);
            }
          }
        }}
        onRequestDelete={() => {
          if (conversationContextMenu?.conv) {
            handleRequestDeleteConversation(conversationContextMenu.conv);
          }
        }}
      />

      {/* Modal de confirmação — Excluir conversa (somente FarmaFlow) */}
      <ChatDeleteConversationModal
        isOpen={Boolean(deleteConversationTarget)}
        contactName={
          deleteConversationTarget?.contact?.name ||
          deleteConversationTarget?.contact?.phone_number ||
          'Cliente'
        }
        contactPhone={deleteConversationTarget?.contact?.phone_number || ''}
        isDeleting={isDeletingConversation}
        isDarkTheme={isDarkTheme}
        onCancel={() => {
          if (!isDeletingConversation) {
            setDeleteConversationTarget(null);
          }
        }}
        onConfirm={() => void handleConfirmDeleteConversation()}
      />
    </div>
  );
};
