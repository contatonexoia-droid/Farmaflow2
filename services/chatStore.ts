import { createClient } from "@supabase/supabase-js";
import fs from "fs";
import path from "path";
import crypto from "crypto";
import { inboxStore } from "./inboxStore.js";
import { evolutionApiService, resolveStoreCandidateIds, type EvolutionContactInfo } from "./evolutionApiService.js";
import { isWeblojaOrderMessage, isBotSentOrEcho, registerBotSentMessage, botSentMessageIds } from "./botHandoffManager.js";
import { realtimeHub } from "./realtimeHub.js";

function isReadableContactLabel(candidate?: string | null, rawJidOrPhone?: string | null): boolean {
  const clean = String(candidate || "").trim();
  if (!clean) return false;
  const lower = clean.toLowerCase();
  if (lower.endsWith("@lid") || lower.endsWith("@s.whatsapp.net") || lower.endsWith("@g.us")) {
    return false;
  }
  if (lower === "contato whatsapp" || lower === "grupo whatsapp" || lower === "participante") {
    return false;
  }
  // Ignora valores puramente numéricos (ex: telefones crus ou códigos LID de 14-15 dígitos)
  if (/^\+?[\d\s().-]+$/.test(clean)) {
    return false;
  }
  const ref = String(rawJidOrPhone || "").trim();
  if (ref && lower === ref.toLowerCase()) {
    return false;
  }
  return true;
}

function normalizeRealPhoneJid(candidate?: unknown, excludeLidDigits?: string): string {
  const clean = String(candidate || "").trim();
  if (!clean) return "";
  const lower = clean.toLowerCase();
  if (lower.endsWith("@lid") || lower.endsWith("@g.us") || lower.endsWith("@broadcast") || lower.endsWith("@newsletter")) {
    return "";
  }
  if (lower.endsWith("@s.whatsapp.net")) {
    const digits = clean.replace(/@s\.whatsapp\.net$/i, "").split(":")[0].replace(/\D/g, "");
    if (digits.length >= 6) {
      return `${digits}@s.whatsapp.net`;
    }
    return "";
  }
  if (!clean.includes("@")) {
    const digits = clean.replace(/\D/g, "");
    if (digits.length >= 10 && digits.length <= 13 && (!excludeLidDigits || digits !== excludeLidDigits)) {
      return `${digits}@s.whatsapp.net`;
    }
  }
  return "";
}

function lookupContactInMap(
  contactsMap: Map<string, EvolutionContactInfo> | null | undefined,
  rawKeys: Array<string | null | undefined>
): EvolutionContactInfo | null {
  if (!contactsMap || contactsMap.size === 0) return null;
  let fallbackMatch: EvolutionContactInfo | null = null;
  for (const rawKey of rawKeys) {
    const clean = String(rawKey || "").trim().toLowerCase();
    if (!clean) continue;
    const keysToTry = [clean];
    const prefixDigits = clean.split("@")[0].split(":")[0].replace(/\D/g, "");
    if (prefixDigits.length >= 6 && prefixDigits !== clean) {
      keysToTry.push(prefixDigits);
    }
    for (const k of keysToTry) {
      const entry = contactsMap.get(k);
      if (!entry) continue;
      if ((entry.name || entry.pushName) && entry.realPhoneJid) {
        return entry;
      }
      if (!fallbackMatch || (!fallbackMatch.name && (entry.name || entry.pushName)) || (!fallbackMatch.realPhoneJid && entry.realPhoneJid)) {
        fallbackMatch = entry;
      }
    }
  }
  return fallbackMatch;
}

function lookupLidPhoneInMap(
  lidPhoneMap: Map<string, string> | null | undefined,
  rawKeys: Array<string | null | undefined>
): string {
  if (!lidPhoneMap || lidPhoneMap.size === 0) return "";
  for (const rawKey of rawKeys) {
    const clean = String(rawKey || "").trim().toLowerCase();
    if (!clean) continue;
    const direct = lidPhoneMap.get(clean);
    if (direct && direct.toLowerCase().endsWith("@s.whatsapp.net")) {
      return direct;
    }
    const prefixDigits = clean.split("@")[0].split(":")[0].replace(/\D/g, "");
    if (prefixDigits.length >= 6) {
      const byPrefix = lidPhoneMap.get(prefixDigits);
      if (byPrefix && byPrefix.toLowerCase().endsWith("@s.whatsapp.net")) {
        return byPrefix;
      }
    }
  }
  return "";
}

function resolveGroupSenderLabel(params: {
  pushName?: string | null;
  verifiedName?: string | null;
  participantAlt?: string | null;
  participantPn?: string | null;
  senderPn?: string | null;
  participant?: string | null;
  sender?: string | null;
  contactsMap?: Map<string, EvolutionContactInfo> | null;
  groupLidPhoneMap?: Map<string, string> | null;
}): string {
  const rawPush = String(params.pushName || params.verifiedName || "").trim();
  const participantAlt = String(params.participantAlt || "").trim();
  const participantPn = String(params.participantPn || "").trim();
  const senderPn = String(params.senderPn || "").trim();
  const participant = String(params.participant || "").trim();
  const sender = String(params.sender || "").trim();

  // a) msg.pushName na raiz da mensagem (quando não for numérico nem @lid)
  if (isReadableContactLabel(rawPush, participant || participantAlt)) {
    return rawPush;
  }

  // b) Nome encontrado em fetchContactsMap pelo participant (@lid ou chave)
  const map = params.contactsMap;
  const directEntry = lookupContactInMap(map, [participant, sender]);
  if (directEntry) {
    const directLabel = directEntry.name || directEntry.pushName;
    if (isReadableContactLabel(directLabel, participant || sender)) {
      return directLabel;
    }
  }

  // c) Telefone real descoberto via participantAlt / participantPn / senderPn / fetchGroupParticipantsMap / contactsMap
  const lidPrefix = participant.toLowerCase().endsWith("@lid")
    ? participant.split("@")[0].split(":")[0].replace(/\D/g, "")
    : "";

  const realPhoneJid =
    normalizeRealPhoneJid(participantAlt, lidPrefix) ||
    normalizeRealPhoneJid(participantPn, lidPrefix) ||
    normalizeRealPhoneJid(senderPn, lidPrefix) ||
    lookupLidPhoneInMap(params.groupLidPhoneMap, [participant, sender]) ||
    normalizeRealPhoneJid(directEntry?.realPhoneJid, lidPrefix) ||
    normalizeRealPhoneJid(participant, lidPrefix);

  if (realPhoneJid) {
    const realPhoneDigits = realPhoneJid.replace(/@s\.whatsapp\.net$/i, "").split(":")[0].replace(/\D/g, "");
    // Busca nome desse telefone real no fetchContactsMap
    const phoneEntry = lookupContactInMap(map, [realPhoneJid, realPhoneDigits]);
    if (phoneEntry) {
      const phoneLabel = phoneEntry.name || phoneEntry.pushName;
      if (isReadableContactLabel(phoneLabel, realPhoneDigits)) {
        return phoneLabel;
      }
    }
    if (realPhoneDigits) {
      return realPhoneDigits;
    }
  }

  // d) Último caso: identificador original
  const fallbackRaw = participant || participantAlt || sender;
  if (fallbackRaw) {
    if (fallbackRaw.toLowerCase().endsWith("@s.whatsapp.net")) {
      const digits = fallbackRaw.replace(/@s\.whatsapp\.net$/i, "").split(":")[0].replace(/\D/g, "");
      if (digits) return digits;
    }
    return fallbackRaw;
  }

  return "Participante";
}

function normalizeDeptLabel(val?: unknown): string {
  return String(val || "")
    .trim()
    .toLowerCase()
    .normalize("NFD")
    .replace(/[\u0300-\u036f]/g, "");
}

export const UUID_REGEX = /^[0-9a-f]{8}-[0-9a-f]{4}-[0-9a-f]{4}-[0-9a-f]{4}-[0-9a-f]{12}$/i;

export function isValidUuid(value?: unknown): value is string {
  return typeof value === "string" && UUID_REGEX.test(value.trim());
}

function stringToUuid(str: string): string {
  const hash = crypto.createHash('md5').update(str).digest('hex');
  return `${hash.substring(0, 8)}-${hash.substring(8, 12)}-4${hash.substring(13, 16)}-${(parseInt(hash.substring(16, 18), 16) & 0x3f | 0x80).toString(16)}${hash.substring(18, 20)}-${hash.substring(20, 32)}`;
}

export function extractEvolutionMessageKeyId(evoRes: any): string | null {
  const candidates = [
    evoRes?.data?.key?.id,
    evoRes?.data?.message?.key?.id,
    evoRes?.data?.messages?.[0]?.key?.id,
    evoRes?.data?.id,
    evoRes?.data?.messageId,
    evoRes?.key?.id,
    evoRes?.id,
  ];
  for (const c of candidates) {
    if (typeof c === "string" && c.trim().length > 0) {
      return c.trim();
    }
  }
  return null;
}

export function normalizeMessageContentForDedup(text?: string | null): string {
  return String(text || "").replace(/\s+/g, " ").trim();
}

interface InFlightOutboundEntry {
  tempUuid: string;
  conversationId: string;
  content: string;
  mediaType: string;
  createdAtMs: number;
  claimedRemoteId?: string;
  persistedMsgId?: string;
}

const inFlightOutboundSends = new Map<string, InFlightOutboundEntry[]>();

function registerInFlightOutboundSend(entry: InFlightOutboundEntry): void {
  const nowMs = Date.now();
  const list = (inFlightOutboundSends.get(entry.conversationId) || []).filter(
    (item) => nowMs - item.createdAtMs < 30000
  );
  list.push(entry);
  inFlightOutboundSends.set(entry.conversationId, list);
}

function findMatchingInFlightOutboundSend(
  conversationId: string,
  content: string,
  mediaType: string
): InFlightOutboundEntry | null {
  const nowMs = Date.now();
  const list = (inFlightOutboundSends.get(conversationId) || []).filter(
    (item) => nowMs - item.createdAtMs < 15000
  );
  if (list.length === 0) {
    inFlightOutboundSends.delete(conversationId);
    return null;
  }
  inFlightOutboundSends.set(conversationId, list);

  const normIncoming = normalizeMessageContentForDedup(content);
  for (let i = list.length - 1; i >= 0; i--) {
    const item = list[i];
    const normItem = normalizeMessageContentForDedup(item.content);
    const sameText = normIncoming.length > 0 && normItem === normIncoming;
    const sameMedia = mediaType !== "text" && item.mediaType === mediaType;
    if (sameText || sameMedia) {
      return item;
    }
  }
  return null;
}

function clearInFlightOutboundSend(conversationId: string, tempUuid: string): void {
  const nowMs = Date.now();
  const list = (inFlightOutboundSends.get(conversationId) || []).filter(
    (item) => item.tempUuid !== tempUuid && nowMs - item.createdAtMs < 30000
  );
  if (list.length > 0) {
    inFlightOutboundSends.set(conversationId, list);
  } else {
    inFlightOutboundSends.delete(conversationId);
  }
}

const OPTIONAL_CHAT_MESSAGE_COLUMNS = ["remote_id", "sender_id", "message_ack", "reaction", "reactions", "is_deleted", "deleted_at", "deleted_by", "metadata"] as const;
const REVOKE_EXTERNAL_ID_COLUMNS = ["remote_id", "external_id", "whatsapp_message_id", "provider_message_id"] as const;
const detectedMissingChatMessageCols = new Set<string>();
const recentRemoteKeyToMsgId = new Map<string, { msgId: string; ts: number }>();

interface MirroredOnlineOrderRemoteEntry {
  storeId: string;
  conversationId: string;
  messageId: string;
  orderId: string;
  kind: "customer" | "store_copy";
  expiresAt: number;
}

interface MirroredOnlineOrderSummaryEntry {
  storeId: string;
  conversationId: string;
  messageId: string;
  orderId: string;
  customerPhone: string;
  storeOwnPhones: string[];
  expiresAt: number;
}

const MIRRORED_ORDER_TTL_MS = 10 * 60 * 1000; // 10 minutos
const MAX_MIRRORED_ORDER_CACHE_ENTRIES = 500;
const mirroredOnlineOrderRemoteIds = new Map<string, MirroredOnlineOrderRemoteEntry>();
const mirroredOnlineOrdersByStoreOrderId = new Map<string, MirroredOnlineOrderSummaryEntry>();

function normalizeBrPhoneDigits(raw: string): string {
  const digits = String(raw || "").replace(/\D/g, "");
  if (digits.length < 10) return "";
  if (digits.length >= 12 && digits.startsWith("55")) return digits;
  if (digits.length === 10 || digits.length === 11) return `55${digits}`;
  return digits;
}

function isSameBrPhoneDigits(aRaw: string, bRaw: string): boolean {
  const a = normalizeBrPhoneDigits(aRaw);
  const b = normalizeBrPhoneDigits(bRaw);
  if (!a || !b) return false;
  if (a === b) return true;
  const aCore = a.startsWith("55") ? a.slice(2) : a;
  const bCore = b.startsWith("55") ? b.slice(2) : b;
  if (aCore.length >= 10 && bCore.length >= 10) {
    return aCore.slice(0, 2) === bCore.slice(0, 2) && aCore.slice(-8) === bCore.slice(-8);
  }
  return false;
}

function extractOrderCustomerPhoneFromText(text: string): string {
  if (!text || typeof text !== "string") return "";
  const match =
    text.match(/\*?(?:Tel|Telefone|WhatsApp|Celular):\*?\s*([+\d()\s.-]{8,25})/i) ||
    text.match(/\*?Contato:\*?\s*([+\d()\s.-]{8,25})/i);
  if (!match || !match[1]) return "";
  return normalizeBrPhoneDigits(match[1]);
}

function pruneMirroredOrderCaches(nowMs: number): void {
  if (mirroredOnlineOrderRemoteIds.size > MAX_MIRRORED_ORDER_CACHE_ENTRIES) {
    for (const [k, v] of mirroredOnlineOrderRemoteIds.entries()) {
      if (v.expiresAt <= nowMs) mirroredOnlineOrderRemoteIds.delete(k);
    }
    while (mirroredOnlineOrderRemoteIds.size > MAX_MIRRORED_ORDER_CACHE_ENTRIES) {
      const oldest = mirroredOnlineOrderRemoteIds.keys().next().value;
      if (!oldest) break;
      mirroredOnlineOrderRemoteIds.delete(oldest);
    }
  }
  if (mirroredOnlineOrdersByStoreOrderId.size > MAX_MIRRORED_ORDER_CACHE_ENTRIES) {
    for (const [k, v] of mirroredOnlineOrdersByStoreOrderId.entries()) {
      if (v.expiresAt <= nowMs) mirroredOnlineOrdersByStoreOrderId.delete(k);
    }
    while (mirroredOnlineOrdersByStoreOrderId.size > MAX_MIRRORED_ORDER_CACHE_ENTRIES) {
      const oldest = mirroredOnlineOrdersByStoreOrderId.keys().next().value;
      if (!oldest) break;
      mirroredOnlineOrdersByStoreOrderId.delete(oldest);
    }
  }
}

const CHAT_MEDIA_BUCKET = "chat-media";
let chatMediaBucketVerified = false;
const quotedHighResUrlCache = new Map<string, { url: string; ts: number }>();
const QUOTED_HIGHRES_CACHE_TTL_MS = 12 * 60 * 60 * 1000;

const AUXILIARY_MESSAGE_KEYS = new Set([
  "messageContextInfo",
  "senderKeyDistributionMessage",
  "deviceListMetadata",
  "deviceListMetadataVersion",
]);

export function unwrapMessageContent(msg: any): Record<string, any> {
  if (!msg || typeof msg !== "object") return {};
  let cur: any = msg;
  for (let depth = 0; depth < 10 && cur && typeof cur === "object"; depth++) {
    if (cur.deviceSentMessage?.message && typeof cur.deviceSentMessage.message === "object") {
      cur = cur.deviceSentMessage.message;
      continue;
    }
    if (cur.ephemeralMessage?.message && typeof cur.ephemeralMessage.message === "object") {
      cur = cur.ephemeralMessage.message;
      continue;
    }
    if (cur.viewOnceMessage?.message && typeof cur.viewOnceMessage.message === "object") {
      cur = cur.viewOnceMessage.message;
      continue;
    }
    if (cur.viewOnceMessageV2?.message && typeof cur.viewOnceMessageV2.message === "object") {
      cur = cur.viewOnceMessageV2.message;
      continue;
    }
    if (cur.viewOnceMessageV2Extension?.message && typeof cur.viewOnceMessageV2Extension.message === "object") {
      cur = cur.viewOnceMessageV2Extension.message;
      continue;
    }
    if (cur.documentWithCaptionMessage?.message && typeof cur.documentWithCaptionMessage.message === "object") {
      cur = cur.documentWithCaptionMessage.message;
      continue;
    }
    if (cur.associatedChildMessage?.message && typeof cur.associatedChildMessage.message === "object") {
      cur = cur.associatedChildMessage.message;
      continue;
    }
    if (cur.groupStatusMessage?.message && typeof cur.groupStatusMessage.message === "object") {
      cur = cur.groupStatusMessage.message;
      continue;
    }
    if (cur.groupStatusMessageV2?.message && typeof cur.groupStatusMessageV2.message === "object") {
      cur = cur.groupStatusMessageV2.message;
      continue;
    }
    if (cur.botInvokeMessage?.message && typeof cur.botInvokeMessage.message === "object") {
      cur = cur.botInvokeMessage.message;
      continue;
    }
    if (cur.editedMessage?.message && typeof cur.editedMessage.message === "object") {
      const innerEdited = cur.editedMessage.message;
      if (innerEdited.protocolMessage?.editedMessage && typeof innerEdited.protocolMessage.editedMessage === "object") {
        cur = innerEdited.protocolMessage.editedMessage;
      } else {
        cur = innerEdited;
      }
      continue;
    }
    break;
  }
  return cur && typeof cur === "object" ? cur : {};
}

function getMeaningfulMessageKeys(unwrapped: Record<string, any>): string[] {
  if (!unwrapped || typeof unwrapped !== "object") return [];
  return Object.keys(unwrapped).filter(
    (k) => !AUXILIARY_MESSAGE_KEYS.has(k) && unwrapped[k] !== undefined && unwrapped[k] !== null
  );
}

function extractPhoneFromVcard(vcard?: string | null): string {
  const raw = String(vcard || "");
  if (!raw) return "";
  const waidMatch = raw.match(/waid=(\d{8,15})/i);
  if (waidMatch?.[1]) return waidMatch[1];
  const telMatch = raw.match(/^TEL[^:]*:([^\r\n]+)/im);
  if (telMatch?.[1]) {
    return telMatch[1].trim();
  }
  return "";
}

/**
 * Identifica saudações automáticas e mensagens de ausência enviadas pelo próprio
 * aplicativo WhatsApp Business do aparelho da loja (fromMe = true).
 * Essas mensagens DEVEM ser persistidas em chat_messages para aparecer na timeline,
 * mas classificadas como automáticas (sender_type = "BOT") para não mascarar o SLA
 * de primeira resposta humana nem zerar o contador de não lidas da fila Aguardando.
 */
export function isWhatsAppBusinessAutoMessage(text?: string | null): boolean {
  const raw = String(text || "").trim();
  if (!raw || raw.length < 12) return false;
  const normalized = raw
    .toLowerCase()
    .normalize("NFD")
    .replace(/[\u0300-\u036f]/g, "");

  return (
    /\bseja[m]?\s+bem[\s-]?vind[oa]s?\b/.test(normalized) ||
    /\bbem[\s-]?vind[oa]s?\s+[aà]\s+(?:nossa\s+)?(?:farmacia|drogaria|loja|rede)\b/.test(normalized) ||
    /\bobrigad[oa]\s+por\s+entrar\s+em\s+contato\b/.test(normalized) ||
    /\bagradecemos\s+(?:o\s+|seu\s+|pelo\s+)?(?:contato|sua\s+mensagem)\b/.test(normalized) ||
    /\bmensagem\s+automatica\b/.test(normalized) ||
    /\bresposta\s+automatica\b/.test(normalized) ||
    /\bfora\s+do\s+horario\s+de\s+atendimento\b/.test(normalized) ||
    /\bno\s+momento\s+(?:estamos\s+ausentes|nao\s+estamos\s+disponiveis|nao\s+podemos\s+responder|estamos\s+fora\s+do\s+horario)\b/.test(normalized) ||
    /\bretornaremos\s+(?:assim\s+que\s+possivel|o\s+mais\s+breve|em\s+breve)\b/.test(normalized) ||
    /\bem\s+breve\s+(?:retornaremos|responderemos|um\s+de\s+nossos\s+atendentes)\b/.test(normalized) ||
    /\bacesse\s+(?:nossa|a)\s+(?:loja|farmacia)\s+online\b/.test(normalized) ||
    /\bfaca\s+seu\s+pedido\s+(?:online|pelo\s+site|pelo\s+link)\b/.test(normalized)
  );
}

export function extractStructuredTextFromUnwrappedMessage(unwrapped: Record<string, any>): string | null {
  if (!unwrapped || typeof unwrapped !== "object") return null;

  // Texto direto / estendido (inclui link preview do WhatsApp Business)
  if (typeof unwrapped.conversation === "string" && unwrapped.conversation.trim()) {
    return unwrapped.conversation.trim();
  }
  if (unwrapped.extendedTextMessage && typeof unwrapped.extendedTextMessage === "object") {
    const ext = unwrapped.extendedTextMessage;
    if (typeof ext.text === "string" && ext.text.trim()) {
      return ext.text.trim();
    }
    const fallbackParts = [
      String(ext.title || "").trim(),
      String(ext.description || "").trim(),
      String(ext.canonicalUrl || ext.matchedText || "").trim(),
    ].filter(Boolean);
    if (fallbackParts.length > 0) {
      return fallbackParts.join("\n");
    }
  }

  // Localização e localização em tempo real
  if (unwrapped.locationMessage && typeof unwrapped.locationMessage === "object") {
    const loc = unwrapped.locationMessage;
    const lat = loc.degreesLatitude;
    const lng = loc.degreesLongitude;
    const name = String(loc.name || "").trim();
    const address = String(loc.address || "").trim();
    const comment = String(loc.comment || loc.caption || "").trim();
    const hasCoords = typeof lat === "number" && typeof lng === "number" && Number.isFinite(lat) && Number.isFinite(lng);
    const lines: string[] = ["📍 Localização compartilhada"];
    const placeLine = [name, address].filter(Boolean).join(" — ");
    if (placeLine) lines.push(placeLine);
    if (comment) lines.push(comment);
    if (hasCoords) {
      lines.push(`https://www.google.com/maps?q=${lat},${lng}`);
    }
    return lines.join("\n");
  }
  if (unwrapped.liveLocationMessage && typeof unwrapped.liveLocationMessage === "object") {
    const loc = unwrapped.liveLocationMessage;
    const lat = loc.degreesLatitude;
    const lng = loc.degreesLongitude;
    const comment = String(loc.caption || loc.comment || "").trim();
    const hasCoords = typeof lat === "number" && typeof lng === "number" && Number.isFinite(lat) && Number.isFinite(lng);
    const lines: string[] = ["📍 Localização em tempo real"];
    if (comment) lines.push(comment);
    if (hasCoords) {
      lines.push(`https://www.google.com/maps?q=${lat},${lng}`);
    }
    return lines.join("\n");
  }

  // Contato único e lista de contatos
  if (unwrapped.contactMessage && typeof unwrapped.contactMessage === "object") {
    const ct = unwrapped.contactMessage;
    const displayName = String(ct.displayName || "").trim() || "Contato";
    const phone = extractPhoneFromVcard(ct.vcard);
    return `Contato compartilhado: ${displayName}${phone ? ` — ${phone}` : ""}`;
  }
  if (unwrapped.contactsArrayMessage && typeof unwrapped.contactsArrayMessage === "object") {
    const arr = Array.isArray(unwrapped.contactsArrayMessage.contacts) ? unwrapped.contactsArrayMessage.contacts : [];
    const formatted = arr
      .slice(0, 10)
      .map((ct: any) => {
        const displayName = String(ct?.displayName || "").trim() || "Contato";
        const phone = extractPhoneFromVcard(ct?.vcard);
        return `${displayName}${phone ? ` — ${phone}` : ""}`;
      })
      .filter(Boolean);
    if (formatted.length === 1) {
      return `Contato compartilhado: ${formatted[0]}`;
    }
    if (formatted.length > 1) {
      return `Contatos compartilhados:\n${formatted.map((c: string) => `• ${c}`).join("\n")}`;
    }
    return `Contato compartilhado: ${String(unwrapped.contactsArrayMessage.displayName || "Contatos")}`;
  }

  // Mensagens interativas, botões, templates e listas
  if (unwrapped.interactiveMessage && typeof unwrapped.interactiveMessage === "object") {
    const im = unwrapped.interactiveMessage;
    const headerTitle = String(im.header?.title || im.header?.subtitle || "").trim();
    const bodyText = String(im.body?.text || "").trim();
    const footerText = String(im.footer?.text || "").trim();
    const parts = [headerTitle, bodyText, footerText].filter(Boolean);
    if (parts.length > 0) return parts.join("\n");
    const buttons = im.nativeFlowMessage?.buttons;
    if (Array.isArray(buttons) && buttons.length > 0) {
      const btnLabels = buttons
        .map((b: any) => {
          if (b?.name) return String(b.name);
          if (typeof b?.buttonParamsJson === "string") {
            try {
              const parsed = JSON.parse(b.buttonParamsJson);
              return String(parsed?.display_text || parsed?.title || "").trim();
            } catch {
              return "";
            }
          }
          return "";
        })
        .filter(Boolean);
      if (btnLabels.length > 0) return btnLabels.join(" • ");
    }
    return "Mensagem interativa";
  }
  if (unwrapped.buttonsMessage && typeof unwrapped.buttonsMessage === "object") {
    const bm = unwrapped.buttonsMessage;
    const parts = [
      String(bm.contentText || "").trim(),
      String(bm.footerText || "").trim(),
    ].filter(Boolean);
    if (parts.length > 0) return parts.join("\n");
    const btnTexts = Array.isArray(bm.buttons)
      ? bm.buttons.map((b: any) => String(b?.buttonText?.displayText || "").trim()).filter(Boolean)
      : [];
    if (btnTexts.length > 0) return btnTexts.join(" • ");
  }
  if (unwrapped.templateMessage && typeof unwrapped.templateMessage === "object") {
    const tm = unwrapped.templateMessage;
    const hydrated = tm.hydratedTemplate || tm.hydratedFourRowTemplate || tm.fourRowTemplate || {};
    const parts = [
      String(hydrated.hydratedTitleText || hydrated.title || "").trim(),
      String(hydrated.hydratedContentText || hydrated.content || "").trim(),
      String(hydrated.hydratedFooterText || hydrated.footer || "").trim(),
    ].filter(Boolean);
    if (parts.length > 0) return parts.join("\n");
  }
  if (unwrapped.listMessage && typeof unwrapped.listMessage === "object") {
    const lm = unwrapped.listMessage;
    const parts = [
      String(lm.title || "").trim(),
      String(lm.description || "").trim(),
      String(lm.buttonText || "").trim(),
      String(lm.footerText || "").trim(),
    ].filter(Boolean);
    if (parts.length > 0) return parts.join("\n");
  }
  if (unwrapped.buttonsResponseMessage && typeof unwrapped.buttonsResponseMessage === "object") {
    const br = unwrapped.buttonsResponseMessage;
    const label = String(br.selectedDisplayText || br.selectedButtonId || "").trim();
    if (label) return label;
  }
  if (unwrapped.listResponseMessage && typeof unwrapped.listResponseMessage === "object") {
    const lr = unwrapped.listResponseMessage;
    const parts = [
      String(lr.title || "").trim(),
      String(lr.description || "").trim(),
    ].filter(Boolean);
    if (parts.length > 0) return parts.join(" — ");
    const rowId = String(lr.singleSelectReply?.selectedRowId || "").trim();
    if (rowId) return rowId;
  }
  if (unwrapped.templateButtonReplyMessage && typeof unwrapped.templateButtonReplyMessage === "object") {
    const tr = unwrapped.templateButtonReplyMessage;
    const label = String(tr.selectedDisplayText || tr.selectedId || "").trim();
    if (label) return label;
  }
  if (unwrapped.interactiveResponseMessage && typeof unwrapped.interactiveResponseMessage === "object") {
    const ir = unwrapped.interactiveResponseMessage;
    const bodyText = String(ir.body?.text || "").trim();
    if (bodyText) return bodyText;
    const paramsJson = ir.nativeFlowResponseMessage?.paramsJson;
    if (typeof paramsJson === "string" && paramsJson.trim()) {
      try {
        const parsed = JSON.parse(paramsJson);
        const label = String(parsed?.display_text || parsed?.id || parsed?.flow_token || "").trim();
        if (label) return label;
      } catch {
        // ignore invalid json
      }
    }
  }

  // Enquetes (V1 / V2 / V3)
  const pollMsg =
    unwrapped.pollCreationMessage ||
    unwrapped.pollCreationMessageV2 ||
    unwrapped.pollCreationMessageV3;
  if (pollMsg && typeof pollMsg === "object") {
    const title = String(pollMsg.name || "").trim() || "Enquete";
    const opts = Array.isArray(pollMsg.options)
      ? pollMsg.options.map((o: any) => String(o?.optionName || "").trim()).filter(Boolean)
      : [];
    return opts.length > 0
      ? `📊 Enquete: ${title}\n${opts.map((o: string) => `• ${o}`).join("\n")}`
      : `📊 Enquete: ${title}`;
  }
  if (unwrapped.pollUpdateMessage && typeof unwrapped.pollUpdateMessage === "object") {
    return "📊 Voto em enquete";
  }

  // Pedido WhatsApp (orderMessage)
  if (unwrapped.orderMessage && typeof unwrapped.orderMessage === "object") {
    const om = unwrapped.orderMessage;
    const title = String(om.orderTitle || "").trim();
    const itemCount = Number(om.itemCount);
    const totalRaw = Number(om.totalAmount1000);
    const totalLabel = Number.isFinite(totalRaw) && totalRaw > 0
      ? `${om.totalCurrencyCode || "R$"} ${(totalRaw / 1000).toFixed(2).replace(".", ",")}`
      : "";
    const note = String(om.message || "").trim();
    const parts = [
      `🛒 Pedido WhatsApp${title ? `: ${title}` : ""}`,
      Number.isFinite(itemCount) && itemCount > 0 ? `${itemCount} ${itemCount === 1 ? "item" : "itens"}` : "",
      totalLabel,
      note,
    ].filter(Boolean);
    return parts.join(" • ");
  }

  // Evento (eventMessage)
  if (unwrapped.eventMessage && typeof unwrapped.eventMessage === "object") {
    const ev = unwrapped.eventMessage;
    const name = String(ev.name || "").trim() || "Evento";
    const desc = String(ev.description || "").trim();
    const locName = String(ev.location?.name || "").trim();
    const parts = [`📅 Evento: ${name}`, desc, locName ? `Local: ${locName}` : ""].filter(Boolean);
    return parts.join("\n");
  }

  // Legendas de mídia quando editadas dentro de protocolMessage.editedMessage
  if (typeof unwrapped.imageMessage?.caption === "string" && unwrapped.imageMessage.caption.trim()) {
    return unwrapped.imageMessage.caption.trim();
  }
  if (typeof unwrapped.videoMessage?.caption === "string" && unwrapped.videoMessage.caption.trim()) {
    return unwrapped.videoMessage.caption.trim();
  }
  if (typeof unwrapped.documentMessage?.caption === "string" && unwrapped.documentMessage.caption.trim()) {
    return unwrapped.documentMessage.caption.trim();
  }

  return null;
}

export function normalizeJpegThumbnailToDataUri(rawThumb: unknown, mime = "image/jpeg"): string | null {
  if (!rawThumb) return null;

  // (a) String base64 direta ou Data URI
  if (typeof rawThumb === "string") {
    const trimmed = rawThumb.trim();
    if (!trimmed) return null;
    if (/^data:image\/[a-zA-Z0-9.+-]+;base64,/i.test(trimmed)) {
      return trimmed;
    }
    const cleanB64 = trimmed.replace(/\s+/g, "");
    if (cleanB64.length < 24) return null;
    return `data:${mime};base64,${cleanB64}`;
  }

  // Buffer / Uint8Array nativo
  if (Buffer.isBuffer(rawThumb)) {
    if (rawThumb.length < 16) return null;
    return `data:${mime};base64,${rawThumb.toString("base64")}`;
  }
  if (rawThumb instanceof Uint8Array) {
    if (rawThumb.length < 16) return null;
    return `data:${mime};base64,${Buffer.from(rawThumb).toString("base64")}`;
  }

  // Array de números direto
  if (Array.isArray(rawThumb)) {
    if (rawThumb.length < 16) return null;
    const buf = Buffer.from(rawThumb.map((n) => Number(n) & 0xff));
    return `data:${mime};base64,${buf.toString("base64")}`;
  }

  if (typeof rawThumb === "object") {
    const obj = rawThumb as Record<string, any>;

    // (b) Objeto serializado { type: "Buffer", data: number[] }
    if (obj.type === "Buffer" && Array.isArray(obj.data) && obj.data.length >= 16) {
      const buf = Buffer.from(obj.data.map((n: any) => Number(n) & 0xff));
      return `data:${mime};base64,${buf.toString("base64")}`;
    }

    // (c) Objeto indexado por números { "0": 255, "1": 216, ... }
    const keys = Object.keys(obj);
    if (keys.length >= 16) {
      const numericKeys = keys.filter((k) => /^\d+$/.test(k));
      if (numericKeys.length >= 16 && numericKeys.length === keys.length) {
        numericKeys.sort((a, b) => Number(a) - Number(b));
        const bytes = new Uint8Array(numericKeys.length);
        for (let i = 0; i < numericKeys.length; i++) {
          bytes[i] = Number(obj[numericKeys[i]]) & 0xff;
        }
        return `data:${mime};base64,${Buffer.from(bytes).toString("base64")}`;
      }
    }
  }

  return null;
}

function extractContextInfoFromMessage(unwrappedMsg: Record<string, any>, rawOuterMsg?: any): Record<string, any> | null {
  const knownKeys = [
    "extendedTextMessage",
    "imageMessage",
    "videoMessage",
    "audioMessage",
    "stickerMessage",
    "documentMessage",
    "productMessage",
    "buttonsResponseMessage",
    "listResponseMessage",
    "templateButtonReplyMessage",
    "interactiveResponseMessage",
    "contactMessage",
    "contactsArrayMessage",
    "locationMessage",
    "liveLocationMessage",
  ];
  for (const k of knownKeys) {
    const ci = unwrappedMsg?.[k]?.contextInfo;
    if (ci && typeof ci === "object") return ci;
  }
  if (unwrappedMsg && typeof unwrappedMsg === "object") {
    for (const val of Object.values(unwrappedMsg)) {
      if (val && typeof val === "object" && (val as any).contextInfo && typeof (val as any).contextInfo === "object") {
        return (val as any).contextInfo;
      }
    }
  }
  const fallbackCandidates = [
    unwrappedMsg?.contextInfo,
    rawOuterMsg?.contextInfo,
    rawOuterMsg?.message?.contextInfo,
    rawOuterMsg?.data?.contextInfo,
  ];
  for (const cand of fallbackCandidates) {
    if (cand && typeof cand === "object") return cand;
  }
  return null;
}

function extractQuotedDataFromContextInfo(contextInfo: Record<string, any> | null): {
  quoted: ChatMessageQuoted;
  unwrappedQuotedMsg: Record<string, any>;
} | null {
  if (!contextInfo || typeof contextInfo !== "object" || !contextInfo.quotedMessage || typeof contextInfo.quotedMessage !== "object") {
    return null;
  }

  const unwrappedQuoted = unwrapMessageContent(contextInfo.quotedMessage);
  const stanzaId = String(contextInfo.stanzaId || "").trim() || null;
  const ctxRemoteJid = String(contextInfo.remoteJid || "").trim() || null;
  const participant = String(contextInfo.participant || "").trim() || null;

  const isStatus = Boolean(
    ctxRemoteJid === "status@broadcast" ||
    (ctxRemoteJid && ctxRemoteJid.toLowerCase().includes("status@broadcast")) ||
    Boolean(contextInfo.statusAttributionType) ||
    Boolean((contextInfo.quotedMessage as any)?.statusMessage)
  );

  let quotedType: ChatMessageQuoted["quotedType"] = "text";
  let quotedCaption: string | null = null;
  let quotedText: string | null = null;
  let quotedThumbnail: string | null = null;

  if (unwrappedQuoted.imageMessage && typeof unwrappedQuoted.imageMessage === "object") {
    const img = unwrappedQuoted.imageMessage;
    quotedType = "image";
    quotedCaption = String(img.caption || "").trim() || null;
    quotedText = quotedCaption;
    quotedThumbnail = normalizeJpegThumbnailToDataUri(img.jpegThumbnail, img.mimetype?.startsWith("image/") ? "image/jpeg" : "image/jpeg");
  } else if (unwrappedQuoted.videoMessage && typeof unwrappedQuoted.videoMessage === "object") {
    const vid = unwrappedQuoted.videoMessage;
    quotedType = "video";
    quotedCaption = String(vid.caption || "").trim() || null;
    quotedText = quotedCaption;
    quotedThumbnail = normalizeJpegThumbnailToDataUri(vid.jpegThumbnail);
  } else if (unwrappedQuoted.documentMessage && typeof unwrappedQuoted.documentMessage === "object") {
    const doc = unwrappedQuoted.documentMessage;
    quotedType = "document";
    quotedCaption = String(doc.caption || doc.fileName || doc.title || "").trim() || null;
    quotedText = quotedCaption;
    quotedThumbnail = normalizeJpegThumbnailToDataUri(doc.jpegThumbnail);
  } else if (unwrappedQuoted.productMessage && typeof unwrappedQuoted.productMessage === "object") {
    const pm = unwrappedQuoted.productMessage;
    const prod = pm.product && typeof pm.product === "object" ? pm.product : {};
    quotedType = "product";
    const title = String(prod.title || pm.title || "").trim();
    const desc = String(prod.description || pm.body || "").trim();
    const priceRaw = Number(prod.priceAmount1000);
    const priceLabel = Number.isFinite(priceRaw) && priceRaw > 0
      ? `${prod.currencyCode || "R$"} ${(priceRaw / 1000).toFixed(2).replace(".", ",")}`
      : "";
    const parts = [title, priceLabel, desc].filter(Boolean);
    quotedCaption = parts.join(" • ").slice(0, 260) || "Produto do catálogo";
    quotedText = quotedCaption;
    quotedThumbnail = normalizeJpegThumbnailToDataUri(
      prod.productImage?.jpegThumbnail || pm.productImage?.jpegThumbnail || pm.jpegThumbnail
    );
  } else if (unwrappedQuoted.audioMessage && typeof unwrappedQuoted.audioMessage === "object") {
    quotedType = "audio";
    quotedText = "[Áudio]";
  } else if (unwrappedQuoted.stickerMessage && typeof unwrappedQuoted.stickerMessage === "object") {
    const stk = unwrappedQuoted.stickerMessage;
    quotedType = "image";
    quotedCaption = "[Figurinha]";
    quotedText = quotedCaption;
    quotedThumbnail = normalizeJpegThumbnailToDataUri(stk.jpegThumbnail || stk.pngThumbnail);
  } else {
    quotedType = "text";
    const rawTxt =
      unwrappedQuoted.conversation ||
      unwrappedQuoted.extendedTextMessage?.text ||
      unwrappedQuoted.buttonsMessage?.contentText ||
      unwrappedQuoted.templateMessage?.hydratedTemplate?.hydratedContentText ||
      unwrappedQuoted.listMessage?.description ||
      "";
    quotedText = String(rawTxt || "").trim() || (isStatus ? "Status do WhatsApp" : null);
    quotedCaption = quotedText;
  }

  return {
    quoted: {
      isStatus,
      quotedType,
      quotedCaption,
      quotedText,
      stanzaId,
      remoteJid: ctxRemoteJid,
      participant,
      quotedThumbnail,
      quotedImageUrl: null,
    },
    unwrappedQuotedMsg: unwrappedQuoted,
  };
}

function extractQuotedFromRow(row: any): ChatMessageQuoted | null {
  if (!row || typeof row !== "object") return null;
  if (row.quoted && typeof row.quoted === "object") return row.quoted as ChatMessageQuoted;
  let parsedMeta = row.metadata;
  if (typeof parsedMeta === "string") {
    try {
      parsedMeta = JSON.parse(parsedMeta);
    } catch {
      parsedMeta = null;
    }
  }
  if (parsedMeta && typeof parsedMeta === "object") {
    const fromMeta = parsedMeta.quoted || parsedMeta.quotedMessage;
    if (fromMeta && typeof fromMeta === "object") return fromMeta as ChatMessageQuoted;
  }
  let parsedReactions = row.reactions;
  if (typeof parsedReactions === "string") {
    try {
      parsedReactions = JSON.parse(parsedReactions);
    } catch {
      parsedReactions = null;
    }
  }
  if (Array.isArray(parsedReactions)) {
    const sentinel = parsedReactions.find((r: any) => r && typeof r === "object" && r._kind === "__quoted__" && r.quoted);
    if (sentinel?.quoted && typeof sentinel.quoted === "object") {
      return sentinel.quoted as ChatMessageQuoted;
    }
  }
  return null;
}

function splitReactionsAndQuotedSentinel(rawReactions: any): {
  realReactions: ChatMessageReaction[];
  quotedSentinel: any | null;
} {
  let list = rawReactions;
  if (typeof list === "string") {
    try {
      list = JSON.parse(list);
    } catch {
      list = [];
    }
  }
  if (!Array.isArray(list)) {
    return { realReactions: [], quotedSentinel: null };
  }
  const realReactions: ChatMessageReaction[] = [];
  let quotedSentinel: any | null = null;
  for (const item of list) {
    if (item && typeof item === "object" && item._kind === "__quoted__") {
      quotedSentinel = item;
    } else if (item && typeof item === "object" && item.emoji) {
      realReactions.push(item as ChatMessageReaction);
    }
  }
  return { realReactions, quotedSentinel };
}

function sanitizePostgrestFilterVal(raw: string): string {
  return String(raw || "").replace(/[,()]/g, "").trim();
}

function unwrapProtocolMessageInStore(raw: any): any | null {
  if (!raw || typeof raw !== "object") return null;
  const candidates = [raw.message, raw.data?.message, raw.update, raw];
  for (const start of candidates) {
    let cur = start;
    for (let depth = 0; depth < 8 && cur && typeof cur === "object"; depth++) {
      if (cur.protocolMessage && typeof cur.protocolMessage === "object") {
        return cur.protocolMessage;
      }
      cur =
        cur.deviceSentMessage?.message ||
        cur.ephemeralMessage?.message ||
        cur.editedMessage?.message ||
        cur.viewOnceMessage?.message ||
        cur.viewOnceMessageV2?.message ||
        cur.viewOnceMessageV2Extension?.message ||
        cur.documentWithCaptionMessage?.message ||
        cur.associatedChildMessage?.message ||
        cur.groupStatusMessage?.message ||
        cur.groupStatusMessageV2?.message ||
        cur.botInvokeMessage?.message ||
        null;
    }
  }
  return null;
}

function isProtocolRevokeInStore(proto: any): boolean {
  if (!proto || typeof proto !== "object") return false;
  const tUpper = String(proto.type ?? "").trim().toUpperCase();
  return proto.type === 0 || proto.type === "0" || tUpper === "REVOKE" || tUpper === "MESSAGE_REVOKE";
}

function isProtocolEditInStore(proto: any): boolean {
  if (!proto || typeof proto !== "object") return false;
  const tUpper = String(proto.type ?? "").trim().toUpperCase();
  return (
    proto.type === 14 ||
    proto.type === "14" ||
    tUpper === "MESSAGE_EDIT" ||
    Boolean(proto.editedMessage && typeof proto.editedMessage === "object")
  );
}

function rememberRemoteKeyMapping(conversationId: string, remoteId?: string | null, msgId?: string | null): void {
  const cleanRemote = typeof remoteId === "string" ? remoteId.trim() : "";
  const cleanMsg = typeof msgId === "string" ? msgId.trim() : "";
  if (!conversationId || !cleanRemote || !cleanMsg) return;
  const nowMs = Date.now();
  recentRemoteKeyToMsgId.set(`${conversationId}::${cleanRemote}`, { msgId: cleanMsg, ts: nowMs });
  if (recentRemoteKeyToMsgId.size > 4000) {
    for (const [k, v] of recentRemoteKeyToMsgId.entries()) {
      if (nowMs - v.ts > 3600000) recentRemoteKeyToMsgId.delete(k);
    }
  }
}

function lookupRemoteKeyMapping(conversationId: string, remoteId?: string | null): string | null {
  const cleanRemote = typeof remoteId === "string" ? remoteId.trim() : "";
  if (!conversationId || !cleanRemote) return null;
  const entry = recentRemoteKeyToMsgId.get(`${conversationId}::${cleanRemote}`);
  if (!entry) return null;
  if (Date.now() - entry.ts > 3600000) {
    recentRemoteKeyToMsgId.delete(`${conversationId}::${cleanRemote}`);
    return null;
  }
  return entry.msgId;
}

function isMessageIdMappedInMemory(conversationId: string, msgId?: string | null): boolean {
  if (!conversationId || !msgId) return false;
  const prefix = `${conversationId}::`;
  for (const [k, v] of recentRemoteKeyToMsgId.entries()) {
    if (k.startsWith(prefix) && v.msgId === msgId) return true;
  }
  return false;
}

function extractMissingColumnFromPgError(error: any): string | null {
  if (!error) return null;
  const code = String(error.code || "").toUpperCase();
  const msg = String(error.message || "") + " " + String(error.details || "") + " " + String(error.hint || "");
  const isMissingColErr =
    code === "42703" ||
    code === "PGRST204" ||
    /schema cache/i.test(msg) ||
    /does not exist/i.test(msg) ||
    /Could not find the/i.test(msg);
  if (!isMissingColErr) return null;

  const singleQuoteMatch = msg.match(/Could not find the '([^']+)' column/i);
  if (singleQuoteMatch?.[1]) return singleQuoteMatch[1];

  const doubleQuoteMatch = msg.match(/column "([^"]+)" (?:of relation "[^"]+" )?does not exist/i);
  if (doubleQuoteMatch?.[1]) return doubleQuoteMatch[1];

  const dotMatch = msg.match(/column [a-zA-Z0-9_]+\.([a-zA-Z0-9_]+) does not exist/i);
  if (dotMatch?.[1]) return dotMatch[1];

  for (const col of OPTIONAL_CHAT_MESSAGE_COLUMNS) {
    if (msg.includes(col)) return col;
  }
  return "__UNKNOWN_OPTIONAL__";
}

const supabaseUrl = process.env.VITE_SUPABASE_URL || process.env.SUPABASE_URL || "https://nalshjhoiecxooejpiaw.supabase.co";
const supabaseKey = process.env.SUPABASE_SERVICE_ROLE_KEY || process.env.VITE_SUPABASE_ANON_KEY || "sb_publishable_Y2lAqlvDUhdjSNtv80GkJA_SiOgynYy";
const supabaseAdmin = createClient(supabaseUrl, supabaseKey);
const isSupabaseActive = Boolean(
  supabaseAdmin &&
  supabaseUrl &&
  supabaseKey &&
  process.env.CHAT_STORE_LOCAL_ONLY !== "true"
);

const isServerless = Boolean(process.env.VERCEL || process.env.NOW_REGION || process.env.AWS_LAMBDA_FUNCTION_NAME);
const DATA_FILE = isServerless
  ? path.join("/tmp", "chat_data.json")
  : path.join(typeof __dirname !== "undefined" ? __dirname : process.cwd(), "chat_data.json");

export interface ChatContact {
  id: string;
  store_id: string;
  name: string;
  phone_number: string;
  avatar_url?: string;
  created_at: string;
}

export interface ChatConversation {
  id: string;
  store_id: string;
  contact_id: string;
  inbox_id?: string | null;
  team_id?: string | null;
  assigned_user_id?: string | null;
  assigned_to?: string | null;
  is_human_controlled?: boolean;
  status: "OPEN" | "PENDING" | "finalizado" | "BOT" | string;
  kanban_stage?: "novos_triagem" | "ia_atendendo" | "aguardando_pagamento" | "em_atendimento" | "finalizado" | string;
  stage?: string;
  last_message_at: string;
  last_message_content: string;
  unread_count?: number;
  is_bot_active?: boolean;
  ai_enabled?: boolean;
  bot_interaction_count?: number;
  bot_handoff_reason?: string;
  bot_handoff_at?: string;
  contact?: ChatContact;
  labels?: ChatLabel[];
  created_at: string;
  updated_at?: string;
}

export interface ChatMessageReaction {
  emoji: string;
  sender?: "CUSTOMER" | "USER" | "SYSTEM" | string;
  fromMe?: boolean;
  created_at?: string;
}

export interface ChatMessageQuoted {
  isStatus: boolean;
  quotedType: "image" | "video" | "document" | "product" | "audio" | "text";
  quotedCaption?: string | null;
  quotedText?: string | null;
  stanzaId?: string | null;
  remoteJid?: string | null;
  participant?: string | null;
  quotedThumbnail?: string | null;
  quotedImageUrl?: string | null;
}

export interface ChatMessage {
  id: string;
  conversation_id: string;
  sender_type: "CUSTOMER" | "USER" | "BOT" | "SYSTEM";
  sender_id?: string | null;
  content: string;
  is_private: boolean;
  media_url?: string;
  media_type?: string;
  mediaUrl?: string;
  mediaType?: string;
  type?: string;
  reaction?: string | null;
  reactions?: ChatMessageReaction[];
  remote_id?: string | null;
  message_ack?: string;
  is_deleted?: boolean;
  deleted_at?: string | null;
  deleted_by?: string | null;
  quoted?: ChatMessageQuoted | null;
  metadata?: Record<string, any> | null;
  created_at: string;
}

export interface ChatLabel {
  id: string;
  store_id: string;
  name: string;
  color: string;
  created_at: string;
}

export interface ChatConversationLabel {
  conversation_id: string;
  label_id: string;
}

export interface CannedResponse {
  id: string;
  store_id: string;
  shortcut: string;
  text: string;
  created_at: string;
}

export const VALID_CHAT_MESSAGE_COLUMNS = new Set([
  "id",
  "conversation_id",
  "sender_type",
  "sender_id",
  "content",
  "media_url",
  "media_type",
  "is_private",
  "message_ack",
  "reaction",
  "reactions",
  "remote_id",
  "is_deleted",
  "deleted_at",
  "deleted_by",
  "metadata",
  "created_at"
]);

export function sanitizeChatMessagePayload(data: Record<string, any>): Record<string, any> {
  const sanitized: Record<string, any> = {};
  for (const [key, value] of Object.entries(data)) {
    if (!VALID_CHAT_MESSAGE_COLUMNS.has(key) || value === undefined) continue;

    // Nunca enviar reaction vazio/null no payload padrão (evita falhas em diferenças de schema)
    if (key === "reaction") {
      if (typeof value === "string" && value.trim() !== "") {
        sanitized[key] = value.trim();
      }
      continue;
    }

    // Só envia reactions se houver reações reais definidas (ou sentinel de citação quando fallback ativo)
    if (key === "reactions") {
      if (Array.isArray(value) && value.length > 0) {
        sanitized[key] = value;
      }
      continue;
    }

    // Só envia metadata se for objeto não vazio
    if (key === "metadata") {
      if (value && typeof value === "object" && Object.keys(value).length > 0) {
        sanitized[key] = value;
      }
      continue;
    }

    // Valida colunas UUID em chat_messages
    if (key === "sender_id") {
      sanitized[key] = isValidUuid(value) ? value.trim() : null;
      continue;
    }

    sanitized[key] = value;
  }
  return sanitized;
}

export const VALID_CHAT_CONVERSATION_COLUMNS = new Set([
  "id",
  "store_id",
  "contact_id",
  "assigned_user_id",
  "inbox_id",
  "team_id",
  "status",
  "unread_count",
  "last_message_at",
  "created_at",
  "updated_at",
  "last_message_content",
  "last_welcome_sent_at",
  "kanban_stage",
  "stage",
  "is_bot_active",
  "is_human_controlled",
  "bot_interaction_count",
  "bot_handoff_reason",
  "bot_handoff_at"
]);

export function sanitizeChatConversationPayload(data: Record<string, any>): Record<string, any> {
  const sanitized: Record<string, any> = {};
  for (const [key, value] of Object.entries(data)) {
    if (VALID_CHAT_CONVERSATION_COLUMNS.has(key) && value !== undefined) {
      sanitized[key] = value;
    }
  }

  // Se assigned_to foi passado mas assigned_user_id não, mapeia para a coluna correta do banco
  if (data.assigned_to !== undefined && sanitized.assigned_user_id === undefined) {
    sanitized.assigned_user_id = data.assigned_to;
  }

  // Garante que colunas UUID nunca recebam strings sintéticas (ex: inbox_default_*, admin_*)
  if (sanitized.inbox_id !== undefined && sanitized.inbox_id !== null) {
    sanitized.inbox_id = isValidUuid(sanitized.inbox_id) ? sanitized.inbox_id.trim() : null;
  }
  if (sanitized.team_id !== undefined && sanitized.team_id !== null) {
    sanitized.team_id = isValidUuid(sanitized.team_id) ? sanitized.team_id.trim() : null;
  }
  if (sanitized.assigned_user_id !== undefined && sanitized.assigned_user_id !== null) {
    sanitized.assigned_user_id = isValidUuid(sanitized.assigned_user_id) ? sanitized.assigned_user_id.trim() : null;
  }

  return sanitized;
}

export function resolveConversationKanbanStage(conv: any): string {
  const isExplicitlyHuman =
    conv.is_human_controlled === true ||
    conv.is_bot_active === false ||
    conv.ai_enabled === false ||
    Boolean(conv.assigned_user_id) ||
    Boolean(conv.assigned_to) ||
    conv.status === "human" ||
    conv.status === "human_takeover" ||
    conv.status === "HUMAN" ||
    conv.status === "em_atendimento" ||
    conv.kanban_stage === "em_atendimento";

  const raw = conv.kanban_stage || conv.stage;
  if (raw) {
    const s = String(raw).toLowerCase().trim();
    if (s === "finalizado" || s === "concluido" || s === "concluida" || s === "finalizada" || s === "closed" || s === "encerrado" || s === "encerrada") {
      return "finalizado";
    }
    if (s === "saiu_entrega" || s === "delivery" || s === "em_separacao" || s === "separacao" || s === "rota" || s === "em_rota" || s === "enviado" || s === "saiu_para_entrega") {
      return "saiu_entrega";
    }
    if (s === "aguardando_pagamento" || s === "pagamento" || s === "enviado_webloja" || s === "aguardando_resposta" || s === "store_redirect" || s === "waiting" || s === "pending") {
      return "aguardando_pagamento";
    }
    if (s === "em_atendimento" || s === "atendimento_humano" || s === "humano" || s === "human" || s === "human_takeover" || s === "balcao" || isExplicitlyHuman) {
      return "em_atendimento";
    }
    if (s === "novos_triagem" || s === "triagem" || s === "novos" || s === "novos_clientes" || s === "new" || s === "open") {
      return "novos_triagem";
    }
    if (s === "ia_atendendo" || s === "bot" || s === "ia" || s === "bot_atendendo") {
      return "ia_atendendo";
    }
    return s;
  }

  if (conv.status === "CLOSED" || conv.status === "finalizado" || conv.status === "concluido" || conv.status === "encerrado") {
    return "finalizado";
  }
  if (conv.status === "PENDING" || conv.status === "WAITING" || conv.status === "aguardando_pagamento" || conv.bot_handoff_reason === "STORE_REDIRECT") {
    return "aguardando_pagamento";
  }
  if (conv.status === "saiu_entrega" || conv.status === "delivery" || conv.status === "em_separacao") {
    return "saiu_entrega";
  }

  if (isExplicitlyHuman) {
    return "em_atendimento";
  }

  if (conv.is_bot_active === true || conv.status === "bot" || conv.status === "BOT" || conv.status === "ia_atendendo") {
    return "ia_atendendo";
  }

  return "novos_triagem";
}

class ChatStore {
  private contacts: ChatContact[] = [];
  private conversations: ChatConversation[] = [];
  private messages: ChatMessage[] = [];
  private labels: ChatLabel[] = [];
  private conversation_labels: ChatConversationLabel[] = [];
  private canned_responses: CannedResponse[] = [];
  private webhookContactsCache = new Map<
    string,
    { expiresAt: number; map: Map<string, EvolutionContactInfo> }
  >();
  private static readonly WEBHOOK_CONTACTS_CACHE_TTL_MS = 5 * 60 * 1000;
  private static readonly MAX_WEBHOOK_CONTACTS_CACHE_ENTRIES = 30;
  private static readonly MAX_MEMORY_MESSAGES = 500;
  private static readonly MAX_MEMORY_CONVERSATIONS = 200;
  private static readonly MAX_MEMORY_CONTACTS = 300;

  private async getCachedWebhookContactsMap(
    instanceName?: string | null,
    timeoutMs = 2500
  ): Promise<Map<string, EvolutionContactInfo>> {
    const cleanInst = String(instanceName || "").trim();
    if (!cleanInst) return new Map();
    const cacheKey = cleanInst.toLowerCase();
    const now = Date.now();
    const cached = this.webhookContactsCache.get(cacheKey);
    if (cached && cached.expiresAt > now) {
      return cached.map;
    }
    const freshMap = await evolutionApiService.fetchContactsMap({
      instanceName: cleanInst,
      timeoutMs,
    });
    if (freshMap.size > 0) {
      if (this.webhookContactsCache.size >= ChatStore.MAX_WEBHOOK_CONTACTS_CACHE_ENTRIES) {
        for (const [k, v] of this.webhookContactsCache.entries()) {
          if (v.expiresAt <= now) this.webhookContactsCache.delete(k);
        }
        while (this.webhookContactsCache.size >= ChatStore.MAX_WEBHOOK_CONTACTS_CACHE_ENTRIES) {
          const oldestKey = this.webhookContactsCache.keys().next().value;
          if (!oldestKey) break;
          this.webhookContactsCache.delete(oldestKey);
        }
      }
      this.webhookContactsCache.set(cacheKey, {
        expiresAt: now + ChatStore.WEBHOOK_CONTACTS_CACHE_TTL_MS,
        map: freshMap,
      });
    }
    return freshMap;
  }

  private pruneMemoryCache() {
    if (this.messages.length > ChatStore.MAX_MEMORY_MESSAGES) {
      this.messages = this.messages.slice(-ChatStore.MAX_MEMORY_MESSAGES);
    }
    if (this.conversations.length > ChatStore.MAX_MEMORY_CONVERSATIONS) {
      this.conversations.sort((a, b) => {
        const ta = new Date(a.last_message_at || a.updated_at || a.created_at || 0).getTime();
        const tb = new Date(b.last_message_at || b.updated_at || b.created_at || 0).getTime();
        return tb - ta;
      });
      this.conversations = this.conversations.slice(0, ChatStore.MAX_MEMORY_CONVERSATIONS);
    }
    if (this.contacts.length > ChatStore.MAX_MEMORY_CONTACTS) {
      this.contacts = this.contacts.slice(-ChatStore.MAX_MEMORY_CONTACTS);
    }
  }

  constructor() {
    this.loadFromFile();
    this.ensureDefaultData();
    this.pruneMemoryCache();
  }

  private loadFromFile() {
    if (isSupabaseActive) return;
    try {
      if (fs.existsSync(DATA_FILE)) {
        const raw = fs.readFileSync(DATA_FILE, "utf-8");
        const parsed = JSON.parse(raw);
        this.contacts = parsed.contacts || [];
        this.conversations = parsed.conversations || [];
        this.messages = parsed.messages || [];
        this.labels = parsed.labels || [];
        this.conversation_labels = parsed.conversation_labels || [];
        this.canned_responses = parsed.canned_responses || [];
      }
    } catch (err) {
      console.warn("[ChatStore] Could not load local chat_data.json:", err);
    }
  }

  private saveToFile() {
    // Sempre aplica teto seguro em memória para evitar crescimento ilimitado de RAM
    this.pruneMemoryCache();

    // Em produção com Supabase configurado e ativo, não bloqueia o event loop com escrita síncrona em disco
    if (isSupabaseActive) {
      return;
    }

    try {
      fs.writeFileSync(
        DATA_FILE,
        JSON.stringify(
          {
            contacts: this.contacts,
            conversations: this.conversations,
            messages: this.messages,
            labels: this.labels,
            conversation_labels: this.conversation_labels,
            canned_responses: this.canned_responses,
          },
          null,
          2
        ),
        "utf-8"
      );
    } catch (err) {
      console.warn("[ChatStore] Could not save local chat_data.json:", err);
    }
  }

  private ensureDefaultData() {
    // Add default labels if empty
    if (this.labels.length === 0) {
      this.labels = [
        { id: "lbl_demo_1", store_id: "default", name: "Dúvida", color: "#3B82F6", created_at: new Date().toISOString() },
        { id: "lbl_demo_2", store_id: "default", name: "Orçamento", color: "#F59E0B", created_at: new Date().toISOString() },
        { id: "lbl_demo_3", store_id: "default", name: "Urgente", color: "#EF4444", created_at: new Date().toISOString() },
        { id: "lbl_demo_4", store_id: "default", name: "Finalizado", color: "#10B981", created_at: new Date().toISOString() },
      ];
    }

    // Add default canned responses if empty
    if (this.canned_responses.length === 0) {
      this.canned_responses = [
        {
          id: "canned_demo_1",
          store_id: "default",
          shortcut: "pix",
          text: "Olá! Segue nossa chave PIX para pagamento: CNPJ 12.345.678/0001-90 (FarmaFlow S.A.). Por favor, envie o comprovante por aqui.",
          created_at: new Date().toISOString()
        },
        {
          id: "canned_demo_2",
          store_id: "default",
          shortcut: "entrega",
          text: "Olá! Nossas entregas saem em três períodos: manhã (9h às 11h), tarde (14h às 16h) e noite (18h às 20h). O prazo médio de entrega na sua região é de até 2 horas.",
          created_at: new Date().toISOString()
        },
        {
          id: "canned_demo_3",
          store_id: "default",
          shortcut: "cadastro",
          text: "Para realizar o seu cadastro e agilizar o seu atendimento, por favor envie: Nome Completo, CPF, Endereço de Entrega com CEP e Convênio (se houver).",
          created_at: new Date().toISOString()
        }
      ];
    }

    if (this.conversations.length === 0) {
      const defaultContact: ChatContact = {
        id: "contact_demo_1",
        store_id: "default",
        name: "Cliente Demonstração",
        phone_number: "5511999998888",
        created_at: new Date().toISOString()
      };
      const defaultConv: ChatConversation = {
        id: "conv_demo_1",
        store_id: "default",
        contact_id: defaultContact.id,
        inbox_id: "inbox_default_default",
        assigned_user_id: null,
        status: "OPEN",
        last_message_at: new Date().toISOString(),
        last_message_content: "Olá, gostaria de consultar a disponibilidade de medicamentos.",
        unread_count: 1,
        contact: defaultContact,
        created_at: new Date().toISOString()
      };
      const defaultMsg1: ChatMessage = {
        id: "msg_demo_1",
        conversation_id: defaultConv.id,
        sender_type: "CUSTOMER",
        content: "Olá, gostaria de consultar a disponibilidade de medicamentos.",
        is_private: false,
        created_at: new Date(Date.now() - 3600000).toISOString()
      };
      const defaultMsg2: ChatMessage = {
        id: "msg_demo_2",
        conversation_id: defaultConv.id,
        sender_type: "BOT",
        content: "Olá! Sou o assistente da farmácia. Em que posso ajudar hoje?",
        is_private: false,
        created_at: new Date(Date.now() - 3500000).toISOString()
      };

      this.contacts.push(defaultContact);
      this.conversations.push(defaultConv);
      this.messages.push(defaultMsg1, defaultMsg2);
      
      // Associate demo label with demo conversation
      this.conversation_labels.push({
        conversation_id: "conv_demo_1",
        label_id: "lbl_demo_2" // Orçamento
      });
    }
    this.saveToFile();
  }

  public async getConversations(
    storeId: string,
    inboxId?: string,
    allowedInboxIds?: string[],
    operatorFilter?: {
      allowedTeamIds?: string[];
      allowedDepartmentNames?: string[];
      operatorIdentifiers?: string[];
      selectedInboxName?: string;
    }
  ): Promise<ChatConversation[]> {
    const candidateStoreIds = await resolveStoreCandidateIds(storeId);
    const effectiveStoreIds = candidateStoreIds.length > 0 ? candidateStoreIds : [storeId];

    const matchesOperatorVisibility = (conv: any): boolean => {
      if (allowedInboxIds === undefined) return true;
      const validAllowedInboxes = new Set(allowedInboxIds.filter(Boolean));
      const validAllowedTeams = new Set((operatorFilter?.allowedTeamIds || []).filter(Boolean));
      const validAllowedDepts = new Set(
        (operatorFilter?.allowedDepartmentNames || []).map(normalizeDeptLabel).filter(Boolean)
      );
      const opIds = (operatorFilter?.operatorIdentifiers || []).map((v) => String(v).trim().toLowerCase()).filter(Boolean);

      // Condição A: conversa atribuída diretamente ao operador
      const assignedCandidates = [
        conv.assigned_user_id,
        conv.assigned_to,
        typeof conv.bot_handoff_reason === "string" && conv.bot_handoff_reason.startsWith("ASSIGNED:")
          ? conv.bot_handoff_reason.slice("ASSIGNED:".length).trim()
          : null,
      ]
        .filter(Boolean)
        .map((v) => String(v).trim().toLowerCase());

      if (opIds.length > 0 && assignedCandidates.some((id) => opIds.includes(id))) {
        return true;
      }

      // Condição B: acesso à caixa de entrada atual
      if (conv.inbox_id && validAllowedInboxes.has(conv.inbox_id)) {
        return true;
      }

      // Condição C: acesso ao departamento / setor / time atual
      if (conv.team_id && validAllowedTeams.has(conv.team_id)) {
        return true;
      }
      if (conv.department && validAllowedDepts.has(normalizeDeptLabel(conv.department))) {
        return true;
      }

      return false;
    };

    const matchesSelectedInbox = (conv: any): boolean => {
      if (!inboxId || inboxId === "all") return true;
      if (!isValidUuid(inboxId)) return true;
      const targetId = inboxId.trim();
      if (conv.inbox_id === targetId) return true;

      // Compatibilidade caso conversa transferida por nome de departamento tenha department preenchido
      if (
        operatorFilter?.selectedInboxName &&
        conv.department &&
        normalizeDeptLabel(conv.department) === normalizeDeptLabel(operatorFilter.selectedInboxName)
      ) {
        return true;
      }

      return false;
    };

    try {
      let query = supabaseAdmin
        .from("chat_conversations")
        .select("*, contact:chat_contacts(*)")
        .in("store_id", effectiveStoreIds)
        .order("last_message_at", { ascending: false });

      // Quando NÃO há filtro complexo de operador (admin/gerente) e um inboxId UUID é passado sem nome alternativo,
      // aplica filtro direto no banco; para operador/departamento, filtramos em memória após restaurar assigned_user_id
      // para garantir que conversas atribuídas ao operador ou com department correspondente nunca desapareçam.
      if (inboxId && inboxId !== "all" && !operatorFilter?.selectedInboxName && allowedInboxIds === undefined) {
        if (isValidUuid(inboxId)) {
          query = query.eq("inbox_id", inboxId.trim());
        } else {
          console.warn(`[ChatStore] Ignorando filtro inbox_id não-UUID em getConversations: "${inboxId}"`);
        }
      }

      const { data, error } = await query;
      if (!error && data) {
        const rawConversations = data as any[];

        // Restaura assigned_user_id antes de filtrar por permissão do operador
        for (const conv of rawConversations) {
          if (
            !conv.assigned_user_id &&
            typeof conv.bot_handoff_reason === "string" &&
            conv.bot_handoff_reason.startsWith("ASSIGNED:")
          ) {
            const extractedUser = conv.bot_handoff_reason.slice("ASSIGNED:".length).trim();
            if (extractedUser) {
              conv.assigned_user_id = extractedUser;
              conv.assigned_to = extractedUser;
            }
          }
        }

        const conversations = rawConversations.filter(
          (conv) => matchesOperatorVisibility(conv) && matchesSelectedInbox(conv)
        );

        // Batch-fetch labels for all conversations to avoid N+1 queries
        const convIds = conversations.map((c: any) => c.id).filter(Boolean);
        const convLabelsMap = new Map<string, ChatLabel[]>();
        if (convIds.length > 0) {
          try {
            const { data: relRows } = await supabaseAdmin
              .from("chat_conversation_labels")
              .select("conversation_id, label_id")
              .in("conversation_id", convIds);

            const allLabels = await this.getLabels(storeId);
            const labelById = new Map<string, ChatLabel>();
            allLabels.forEach((l) => labelById.set(l.id, l));
            this.labels.forEach((l) => {
              if (!labelById.has(l.id)) labelById.set(l.id, l);
            });

            if (Array.isArray(relRows)) {
              for (const row of relRows) {
                const lbl = labelById.get(row.label_id);
                if (lbl) {
                  const arr = convLabelsMap.get(row.conversation_id) || [];
                  if (!arr.some((x) => x.id === lbl.id)) arr.push(lbl);
                  convLabelsMap.set(row.conversation_id, arr);
                }
              }
            }

            // Merge in-memory label associations (supports default labels)
            for (const memRel of this.conversation_labels) {
              if (convIds.includes(memRel.conversation_id)) {
                const lbl = labelById.get(memRel.label_id);
                if (lbl) {
                  const arr = convLabelsMap.get(memRel.conversation_id) || [];
                  if (!arr.some((x) => x.id === lbl.id)) arr.push(lbl);
                  convLabelsMap.set(memRel.conversation_id, arr);
                }
              }
            }
          } catch (lblBatchErr) {
            console.warn("[ChatStore] Batch label fetch fallback:", lblBatchErr);
          }
        }

        for (const conv of conversations) {
          // Restore assigned_user_id from bot_handoff_reason if DB FK prevented direct column write
          if (
            !conv.assigned_user_id &&
            typeof conv.bot_handoff_reason === "string" &&
            conv.bot_handoff_reason.startsWith("ASSIGNED:")
          ) {
            const extractedUser = conv.bot_handoff_reason.slice("ASSIGNED:".length).trim();
            if (extractedUser) {
              conv.assigned_user_id = extractedUser;
              conv.assigned_to = extractedUser;
            }
          }

          // Also check in-memory conversation state if assigned_user_id was set locally
          const memConv = this.conversations.find((mc) => mc.id === conv.id);
          if (!conv.assigned_user_id && memConv?.assigned_user_id && conv.status !== "OPEN" && conv.status !== "bot") {
            conv.assigned_user_id = memConv.assigned_user_id;
            conv.assigned_to = memConv.assigned_user_id;
          }

          const resolvedStage = resolveConversationKanbanStage(conv);
          conv.kanban_stage = resolvedStage;
          conv.stage = resolvedStage;

          if (resolvedStage === "finalizado") {
            conv.is_bot_active = false;
            conv.status = "CLOSED";
          } else if (resolvedStage === "saiu_entrega") {
            conv.is_bot_active = false;
            if (!conv.status || conv.status === "CLOSED") conv.status = "OPEN";
          } else if (resolvedStage === "aguardando_pagamento") {
            if (!conv.status || conv.status === "CLOSED") conv.status = "PENDING";
          } else if (resolvedStage === "ia_atendendo") {
            // Preservação estrita do estágio de IA: mantém bot ativo
            conv.is_human_controlled = false;
            conv.is_bot_active = true;
            conv.assigned_user_id = null;
            conv.assigned_to = null;
            if (!conv.status || conv.status === "OPEN" || conv.status === "human_takeover") {
              conv.status = "bot";
            }
          } else if (resolvedStage === "novos_triagem") {
            conv.is_bot_active = false;
            conv.is_human_controlled = false;
            conv.assigned_user_id = null;
            conv.assigned_to = null;
            if (!conv.status || conv.status === "CLOSED") conv.status = "OPEN";
          } else {
            const isHumanControlled =
              conv.is_human_controlled === true ||
              Boolean(conv.assigned_user_id) ||
              Boolean(conv.assigned_to) ||
              conv.status === "human_takeover" ||
              conv.status === "em_atendimento" ||
              resolvedStage === "em_atendimento";

            if (isHumanControlled) {
              conv.is_human_controlled = true;
              conv.is_bot_active = false;
              if (conv.status === "bot" || conv.status === "BOT" || !conv.status || conv.status === "CLOSED") {
                conv.status = "human_takeover";
              }
            }
          }

          conv.labels = convLabelsMap.get(conv.id) || [];
        }
        return conversations;
      }
    } catch (err) {
      console.warn("[ChatStore] Supabase conversations query fallback:", err);
    }

    // Memory Fallback
    const filtered = this.conversations.filter(c => {
      const matchStore = effectiveStoreIds.includes(c.store_id) || c.store_id === storeId;
      if (!matchStore) return false;
      if (!matchesOperatorVisibility(c)) return false;
      if (!matchesSelectedInbox(c)) return false;
      return true;
    });

    for (const conv of filtered) {
      // populate contact from this.contacts if missing
      if (!conv.contact && conv.contact_id) {
        conv.contact = this.contacts.find(c => c.id === conv.contact_id);
      }
      const resolvedStage = resolveConversationKanbanStage(conv);
      conv.kanban_stage = resolvedStage;
      conv.stage = resolvedStage;

      if (resolvedStage === "ia_atendendo") {
        conv.is_human_controlled = false;
        conv.is_bot_active = true;
        conv.assigned_user_id = null;
        conv.assigned_to = null;
        if (!conv.status || conv.status === "OPEN" || conv.status === "human_takeover") {
          conv.status = "bot";
        }
      } else {
        const isHumanControlled = 
          conv.is_human_controlled === true ||
          Boolean(conv.assigned_user_id) ||
          Boolean(conv.assigned_to) ||
          conv.status === "human_takeover" ||
          conv.status === "em_atendimento" ||
          resolvedStage === "em_atendimento";

        if (isHumanControlled) {
          conv.is_human_controlled = true;
          conv.is_bot_active = false;
          if (conv.status === "bot" || conv.status === "BOT" || !conv.status) {
            conv.status = "human_takeover";
          }
        } else if (resolvedStage === "finalizado") {
          conv.is_bot_active = false;
          conv.status = "CLOSED";
        } else if (resolvedStage === "aguardando_pagamento") {
          if (!conv.status) conv.status = "PENDING";
        } else if (resolvedStage === "saiu_entrega") {
          conv.is_bot_active = false;
          if (!conv.status) conv.status = "OPEN";
        } else if (resolvedStage === "novos_triagem") {
          conv.is_bot_active = false;
          conv.is_human_controlled = false;
          if (!conv.status) conv.status = "OPEN";
        }
      }

      conv.labels = await this.getConversationLabels(conv.id);
    }
    return filtered;
  }

  public async getMessages(conversationId: string): Promise<ChatMessage[]> {
    try {
      const { data, error } = await supabaseAdmin
        .from("chat_messages")
        .select("*")
        .eq("conversation_id", conversationId)
        .order("created_at", { ascending: false })
        .limit(200);

      if (error) {
        console.error("[ChatStore] Erro ao consultar chat_messages no Supabase:", error.code, error.message);
      } else if (data) {
        const chronological = [...data].reverse();
        return chronological.map((row: any) => this.formatDbMessageRow(row));
      }
    } catch (err: any) {
      console.error("[ChatStore] Exceção ao consultar chat_messages no Supabase:", err?.message || err);
    }

    // Memory Fallback
    const localMsgs = this.messages.filter(m => m.conversation_id === conversationId);
    return [...localMsgs]
      .sort((a, b) => new Date(a.created_at).getTime() - new Date(b.created_at).getTime())
      .slice(-200);
  }

  private formatDbMessageRow(row: any): ChatMessage {
    const isDeleted =
      row.is_deleted === true ||
      (row.is_deleted === undefined &&
        (row.content === "🚫 Mensagem apagada" || row.content === "🚫 Nota interna apagada"));
    const mediaUrl = isDeleted ? undefined : (row.media_url || row.mediaUrl);
    const mediaType = isDeleted
      ? "text"
      : (row.media_type ||
        row.mediaType ||
        row.type ||
        (mediaUrl
          ? mediaUrl.startsWith("data:audio") || /\.(ogg|oga|opus|mp3|wav|m4a)/i.test(mediaUrl)
            ? "audio"
            : "image"
          : "text"));
    const quoted = isDeleted ? null : extractQuotedFromRow(row);
    const { realReactions } = splitReactionsAndQuotedSentinel(row.reactions);
    const parsedReactions =
      realReactions.length > 0
        ? realReactions
        : (row.reaction ? [{ emoji: row.reaction, created_at: row.created_at }] : []);
    const baseMeta =
      row.metadata && typeof row.metadata === "object" ? row.metadata : undefined;
    return {
      ...row,
      is_deleted: isDeleted,
      content: isDeleted ? (row.is_private ? "🚫 Nota interna apagada" : "🚫 Mensagem apagada") : row.content,
      reaction: isDeleted ? null : (row.reaction || (parsedReactions.length > 0 ? parsedReactions[parsedReactions.length - 1].emoji : null)),
      reactions: isDeleted ? [] : parsedReactions,
      remote_id: row.remote_id || null,
      media_url: mediaUrl,
      mediaUrl: mediaUrl,
      media_type: mediaType,
      mediaType: mediaType,
      type: mediaType,
      ...(quoted ? { quoted, metadata: { ...(baseMeta || {}), quoted } } : (baseMeta ? { metadata: baseMeta } : {})),
    };
  }

  private async ensureChatMediaBucketExists(): Promise<boolean> {
    if (chatMediaBucketVerified) return true;
    try {
      const { data: buckets, error } = await supabaseAdmin.storage.listBuckets();
      if (!error && Array.isArray(buckets)) {
        const exists = buckets.some((b: any) => b.name === CHAT_MEDIA_BUCKET || b.id === CHAT_MEDIA_BUCKET);
        if (exists) {
          chatMediaBucketVerified = true;
          return true;
        }
        const { error: createErr } = await supabaseAdmin.storage.createBucket(CHAT_MEDIA_BUCKET, {
          public: true,
          fileSizeLimit: 10 * 1024 * 1024,
        });
        if (!createErr || /already exists/i.test(String(createErr.message || ""))) {
          chatMediaBucketVerified = true;
          return true;
        }
      }
    } catch (err: any) {
      console.warn("[ChatStore] Aviso ao garantir bucket chat-media:", err?.message || err);
    }
    return false;
  }

  /**
   * Resolve e faz cache em alta resolução (1 única vez por stanzaId) da imagem de um Status
   * ou mensagem citada usando POST /chat/getBase64FromMediaMessage/{instance} (timeout 4s)
   * e Supabase Storage determinístico: chat-media/{tenantId}/status-{stanzaId}.jpg.
   * Nunca lança exceção e preserva o quotedThumbnail como fallback garantido.
   */
  private async resolveHighResQuotedImage(params: {
    storeId: string;
    instanceName?: string | null;
    quoted: ChatMessageQuoted;
    unwrappedQuotedMsg: Record<string, any>;
    conversationRemoteJid?: string | null;
  }): Promise<string | null> {
    const { storeId, instanceName, quoted, unwrappedQuotedMsg, conversationRemoteJid } = params;
    const cleanStanzaId = String(quoted.stanzaId || "").trim();
    if (!cleanStanzaId) return null;
    if (quoted.quotedType !== "image" && quoted.quotedType !== "product") return null;

    const cleanStore = String(storeId || "default").trim().replace(/^store_/, "") || "default";
    const safeStoreSlug = cleanStore.replace(/[^a-zA-Z0-9_-]/g, "_").slice(0, 64) || "default";
    const safeStanzaSlug = cleanStanzaId.replace(/[^a-zA-Z0-9_-]/g, "_").slice(0, 96);
    const cacheKey = `${safeStoreSlug}::${safeStanzaSlug}`;

    // 1. Cache em memória por stanzaId (O(1) — múltiplos clientes respondendo ao mesmo Status)
    const memHit = quotedHighResUrlCache.get(cacheKey);
    if (memHit && Date.now() - memHit.ts < QUOTED_HIGHRES_CACHE_TTL_MS) {
      return memHit.url;
    }

    // 2. Se for mensagem citada comum (não Status) que já existe em chat_messages com media_url direto, reaproveita
    if (!quoted.isStatus && !detectedMissingChatMessageCols.has("remote_id")) {
      try {
        const { data: existingQuotedRow } = await supabaseAdmin
          .from("chat_messages")
          .select("media_url")
          .eq("remote_id", cleanStanzaId)
          .limit(1)
          .maybeSingle();
        const existingUrl = String(existingQuotedRow?.media_url || "").trim();
        if (existingUrl && (existingUrl.startsWith("https://") || existingUrl.startsWith("http://") || existingUrl.startsWith("data:image/"))) {
          if (!existingUrl.includes("whatsapp.net") && !existingUrl.includes("whatsapp.com")) {
            quotedHighResUrlCache.set(cacheKey, { url: existingUrl, ts: Date.now() });
            return existingUrl;
          }
        }
      } catch (_) {}
    }

    const filePrefix = quoted.isStatus ? "status" : "quoted";
    const fileName = `${filePrefix}-${safeStanzaSlug}.jpg`;
    const storagePath = `${safeStoreSlug}/${fileName}`;

    const bucketReady = await this.ensureChatMediaBucketExists();
    if (bucketReady) {
      // 3. Verifica se o arquivo determinístico já foi salvo no Supabase Storage por outro cliente
      try {
        const { data: existingFiles } = await supabaseAdmin.storage
          .from(CHAT_MEDIA_BUCKET)
          .list(safeStoreSlug, { search: fileName, limit: 5 });
        const alreadyStored = Array.isArray(existingFiles) && existingFiles.some((f: any) => f?.name === fileName);
        if (alreadyStored) {
          const { data: pubData } = supabaseAdmin.storage.from(CHAT_MEDIA_BUCKET).getPublicUrl(storagePath);
          if (pubData?.publicUrl) {
            quotedHighResUrlCache.set(cacheKey, { url: pubData.publicUrl, ts: Date.now() });
            return pubData.publicUrl;
          }
        }
      } catch (_) {}
    }

    // 4. Download sob demanda em alta resolução via Evolution API com timeout curto de 4s (sem religar webhookBase64)
    const cleanInstance = String(instanceName || "").trim();
    if (!cleanInstance || /^[0-9a-f-]{36}$/i.test(cleanInstance)) {
      return null;
    }

    let evoUrl = "";
    let evoKey = "";
    try {
      const cfg = await evolutionApiService.getInstanceConfig(cleanInstance);
      evoUrl = String(cfg?.url || "").trim().replace(/\/+$/, "");
      evoKey = String(cfg?.key || "").trim();
    } catch (_) {
      return null;
    }
    if (!evoUrl || !evoKey) return null;

    const endpoint = `${evoUrl}/chat/getBase64FromMediaMessage/${encodeURIComponent(cleanInstance)}`;
    const quotedRemoteJid = quoted.isStatus
      ? "status@broadcast"
      : (quoted.remoteJid || conversationRemoteJid || "");
    const payload = {
      message: {
        key: {
          id: cleanStanzaId,
          ...(quotedRemoteJid ? { remoteJid: quotedRemoteJid } : {}),
          fromMe: quoted.isStatus ? true : false,
          ...(quoted.participant ? { participant: quoted.participant } : {}),
        },
        message: unwrappedQuotedMsg,
      },
      convertToMp4: false,
    };

    const controller = typeof AbortController !== "undefined" ? new AbortController() : null;
    const timer = controller ? setTimeout(() => controller.abort(), 4000) : null;

    try {
      const response = await fetch(endpoint, {
        method: "POST",
        headers: {
          "Content-Type": "application/json",
          "apikey": evoKey,
        },
        body: JSON.stringify(payload),
        ...(controller ? { signal: controller.signal } : {}),
      });
      if (timer) clearTimeout(timer);
      if (!response.ok) return null;

      const parsed: any = await response.json().catch(() => null);
      let rawBase64: string =
        parsed?.base64 ||
        parsed?.data?.base64 ||
        (typeof parsed?.data === "string" && parsed.data.length > 50 ? parsed.data : "") ||
        "";
      let mimetype = String(parsed?.mimetype || parsed?.data?.mimetype || "image/jpeg").trim();

      if (typeof rawBase64 !== "string" || rawBase64.trim().length < 50) {
        return null;
      }

      rawBase64 = rawBase64.trim();
      if (rawBase64.startsWith("data:")) {
        const commaIdx = rawBase64.indexOf(",");
        if (commaIdx > 0) {
          const headerMime = rawBase64.slice(5, commaIdx).split(";")[0]?.trim();
          if (headerMime) mimetype = headerMime;
          rawBase64 = rawBase64.slice(commaIdx + 1);
        }
      }
      const cleanBase64 = rawBase64.replace(/\s+/g, "");
      if (!cleanBase64 || !mimetype.toLowerCase().startsWith("image/")) {
        return null;
      }

      if (bucketReady) {
        const fileBuffer = Buffer.from(cleanBase64, "base64");
        if (fileBuffer.length > 100 && fileBuffer.length <= 8 * 1024 * 1024) {
          const { error: upErr } = await supabaseAdmin.storage
            .from(CHAT_MEDIA_BUCKET)
            .upload(storagePath, fileBuffer, {
              contentType: mimetype || "image/jpeg",
              upsert: true,
              cacheControl: "86400",
            });
          if (!upErr) {
            const { data: pubData } = supabaseAdmin.storage.from(CHAT_MEDIA_BUCKET).getPublicUrl(storagePath);
            if (pubData?.publicUrl) {
              quotedHighResUrlCache.set(cacheKey, { url: pubData.publicUrl, ts: Date.now() });
              return pubData.publicUrl;
            }
          }
        }
      }
    } catch (err: any) {
      if (timer) clearTimeout(timer);
      const isTimeout = err?.name === "AbortError";
      console.warn(
        `[ChatStore] Fallback para thumbnail na mídia citada (stanzaId=${cleanStanzaId}):`,
        isTimeout ? "timeout 4s" : (err?.message || err)
      );
    }

    return null;
  }

  private async safeInsertChatMessage(
    rawPayload: Record<string, any>
  ): Promise<{ inserted: boolean; duplicate: boolean; error?: any }> {
    const pendingQuoted: ChatMessageQuoted | null =
      rawPayload?.metadata?.quoted && typeof rawPayload.metadata.quoted === "object"
        ? rawPayload.metadata.quoted
        : null;
    const attemptPayload = sanitizeChatMessagePayload(rawPayload);
    for (const missing of detectedMissingChatMessageCols) {
      delete attemptPayload[missing];
    }

    // Se a coluna 'metadata' já foi detectada como ausente neste banco, persiste o quoted
    // na coluna JSONB 'reactions' existente como entrada sentinel {_kind: "__quoted__", quoted}
    if (
      pendingQuoted &&
      detectedMissingChatMessageCols.has("metadata") &&
      !detectedMissingChatMessageCols.has("reactions")
    ) {
      const currentReacts = Array.isArray(attemptPayload.reactions) ? [...attemptPayload.reactions] : [];
      if (!currentReacts.some((r: any) => r?._kind === "__quoted__")) {
        currentReacts.push({ _kind: "__quoted__", quoted: pendingQuoted });
      }
      attemptPayload.reactions = currentReacts;
    }

    for (let attempt = 0; attempt <= OPTIONAL_CHAT_MESSAGE_COLUMNS.length + 1; attempt++) {
      const { error } = await supabaseAdmin.from("chat_messages").insert([attemptPayload]);
      if (!error) {
        return { inserted: true, duplicate: false };
      }

      if (error.code === "23505" || String(error.message || "").toLowerCase().includes("duplicate")) {
        return { inserted: false, duplicate: true };
      }

      const missingCol = extractMissingColumnFromPgError(error);
      if (missingCol) {
        if (missingCol !== "__UNKNOWN_OPTIONAL__" && missingCol in attemptPayload) {
          detectedMissingChatMessageCols.add(missingCol);
          console.warn(
            `[ChatStore] Coluna '${missingCol}' ausente em chat_messages (${error.code || "schema"}). Inserindo com fallback automático.`
          );
          delete attemptPayload[missingCol];
          if (
            missingCol === "metadata" &&
            pendingQuoted &&
            !detectedMissingChatMessageCols.has("reactions")
          ) {
            const currentReacts = Array.isArray(attemptPayload.reactions) ? [...attemptPayload.reactions] : [];
            if (!currentReacts.some((r: any) => r?._kind === "__quoted__")) {
              currentReacts.push({ _kind: "__quoted__", quoted: pendingQuoted });
            }
            attemptPayload.reactions = currentReacts;
          }
          continue;
        }

        let strippedAny = false;
        for (const optCol of OPTIONAL_CHAT_MESSAGE_COLUMNS) {
          if (optCol in attemptPayload) {
            detectedMissingChatMessageCols.add(optCol);
            delete attemptPayload[optCol];
            strippedAny = true;
          }
        }
        if (strippedAny) {
          console.warn(
            `[ChatStore] Colunas opcionais ausentes em chat_messages (${error.code || "schema"}). Inserindo apenas com colunas principais.`
          );
          continue;
        }
      }

      console.error("[ChatStore] ❌ ERRO CRÍTICO ao inserir mensagem em chat_messages:", {
        code: error.code,
        message: error.message,
        details: error.details,
        hint: error.hint,
        payloadKeys: Object.keys(attemptPayload),
      });
      return { inserted: false, duplicate: false, error };
    }

    return { inserted: false, duplicate: false, error: new Error("Limite de tentativas de fallback atingido ao inserir em chat_messages") };
  }

  private async safeUpdateChatMessage(messageId: string, rawPayload: Record<string, any>): Promise<boolean> {
    if (!messageId) return false;
    const attemptPayload = sanitizeChatMessagePayload(rawPayload);
    for (const missing of detectedMissingChatMessageCols) {
      delete attemptPayload[missing];
    }
    if (Object.keys(attemptPayload).length === 0) return true;

    for (let attempt = 0; attempt <= OPTIONAL_CHAT_MESSAGE_COLUMNS.length + 1; attempt++) {
      if (Object.keys(attemptPayload).length === 0) return true;
      const { error } = await supabaseAdmin.from("chat_messages").update(attemptPayload).eq("id", messageId);
      if (!error) return true;

      const missingCol = extractMissingColumnFromPgError(error);
      if (missingCol) {
        if (missingCol !== "__UNKNOWN_OPTIONAL__" && missingCol in attemptPayload) {
          detectedMissingChatMessageCols.add(missingCol);
          delete attemptPayload[missingCol];
          continue;
        }
        let strippedAny = false;
        for (const optCol of OPTIONAL_CHAT_MESSAGE_COLUMNS) {
          if (optCol in attemptPayload) {
            detectedMissingChatMessageCols.add(optCol);
            delete attemptPayload[optCol];
            strippedAny = true;
          }
        }
        if (strippedAny) continue;
      }

      console.error("[ChatStore] Erro ao atualizar chat_messages:", error.code, error.message);
      return false;
    }
    return false;
  }

  private async findExistingMessageByRemoteId(
    conversationId: string,
    remoteId?: string | null,
    deterministicId?: string | null
  ): Promise<any | null> {
    const cleanRemoteId = typeof remoteId === "string" ? remoteId.trim() : "";
    const cleanDetId = typeof deterministicId === "string" && isValidUuid(deterministicId) ? deterministicId.trim() : "";
    if (!cleanRemoteId && !cleanDetId) return null;

    try {
      const memMappedId = cleanRemoteId ? lookupRemoteKeyMapping(conversationId, cleanRemoteId) : null;
      if (memMappedId && isValidUuid(memMappedId)) {
        const { data: mappedRow } = await supabaseAdmin
          .from("chat_messages")
          .select("*")
          .eq("id", memMappedId)
          .maybeSingle();
        if (mappedRow) return mappedRow;
      }

      const canQueryRemoteCol = !detectedMissingChatMessageCols.has("remote_id");
      const orParts: string[] = [];
      if (cleanRemoteId) {
        if (canQueryRemoteCol) {
          orParts.push(`remote_id.eq.${cleanRemoteId}`);
        }
        if (isValidUuid(cleanRemoteId)) {
          orParts.push(`id.eq.${cleanRemoteId}`);
        }
      }
      if (cleanDetId) {
        orParts.push(`id.eq.${cleanDetId}`);
      }

      if (orParts.length > 0 && conversationId) {
        const { data: scopedMatch, error: scopedErr } = await supabaseAdmin
          .from("chat_messages")
          .select("*")
          .eq("conversation_id", conversationId)
          .or(orParts.join(","))
          .order("created_at", { ascending: false })
          .limit(1)
          .maybeSingle();

        if (scopedErr && extractMissingColumnFromPgError(scopedErr)) {
          detectedMissingChatMessageCols.add("remote_id");
          if (cleanDetId) {
            const { data: idOnlyMatch } = await supabaseAdmin
              .from("chat_messages")
              .select("*")
              .eq("conversation_id", conversationId)
              .eq("id", cleanDetId)
              .maybeSingle();
            if (idOnlyMatch) return idOnlyMatch;
          }
        } else if (scopedMatch) {
          return scopedMatch;
        }
      }

      if (cleanRemoteId && !detectedMissingChatMessageCols.has("remote_id")) {
        const { data: globalMatch, error: globalErr } = await supabaseAdmin
          .from("chat_messages")
          .select("*")
          .eq("remote_id", cleanRemoteId)
          .order("created_at", { ascending: false })
          .limit(1)
          .maybeSingle();

        if (globalErr && extractMissingColumnFromPgError(globalErr)) {
          detectedMissingChatMessageCols.add("remote_id");
        } else if (globalMatch) {
          return globalMatch;
        }
      }
    } catch (err: any) {
      console.warn("[ChatStore] Aviso ao verificar remote_id existente:", err?.message || err);
    }
    return null;
  }

  private async findRecentUnlinkedOutboundMessage(
    conversationId: string,
    content: string,
    mediaType: string
  ): Promise<any | null> {
    if (!conversationId) return null;
    try {
      const fifteenSecondsAgo = new Date(Date.now() - 15000).toISOString();
      const { data: recentRows, error } = await supabaseAdmin
        .from("chat_messages")
        .select("*")
        .eq("conversation_id", conversationId)
        .in("sender_type", ["USER", "BOT"])
        .gte("created_at", fifteenSecondsAgo)
        .order("created_at", { ascending: false })
        .limit(15);

      if (error) {
        console.warn("[ChatStore] Aviso na consulta de mensagem recente para deduplicação:", error.message);
        return null;
      }
      if (!recentRows || recentRows.length === 0) return null;

      const normTarget = normalizeMessageContentForDedup(content);
      for (const row of recentRows) {
        const hasExternalId =
          Boolean(row.remote_id && String(row.remote_id).trim().length > 0) ||
          isMessageIdMappedInMemory(conversationId, row.id);
        if (hasExternalId) continue;

        const normRow = normalizeMessageContentForDedup(row.content);
        const sameText = normTarget.length > 0 && normRow === normTarget;
        const rowMediaType = String(row.media_type || "text").toLowerCase();
        const sameMedia = mediaType !== "text" && rowMediaType === mediaType.toLowerCase();

        if (sameText || sameMedia) {
          return row;
        }
      }
    } catch (err: any) {
      console.warn("[ChatStore] Aviso ao verificar mensagem recente sem remote_id:", err?.message || err);
    }
    return null;
  }

  public async addMessage(
    storeId: string,
    conversationId: string,
    senderType: "CUSTOMER" | "USER" | "BOT" | "SYSTEM",
    content: string,
    isPrivate = false,
    mediaUrlOrInstanceName?: string,
    mediaType?: string,
    explicitInstanceName?: string,
    skipWhatsAppDispatch = false,
    assignedUserId?: string,
    options?: {
      strictDelivery?: boolean;
      remoteId?: string | null;
      senderId?: string | null;
      fileName?: string | null;
      quoted?: {
        stanzaId?: string | null;
        remoteJid?: string | null;
        fromMe?: boolean;
        participant?: string | null;
        quotedType?: string;
        quotedText?: string | null;
        quotedCaption?: string | null;
        quotedAuthor?: string | null;
        quotedThumbnail?: string | null;
        quotedImageUrl?: string | null;
      } | null;
    }
  ): Promise<{ message: ChatMessage; conversation: ChatConversation; deduplicated?: boolean }> {
    const now = new Date().toISOString();
    const tempUuid = crypto.randomUUID();

    let actualMediaUrl: string | undefined = undefined;
    let actualInstanceName: string | undefined = explicitInstanceName;

    if (mediaUrlOrInstanceName) {
      if (
        mediaUrlOrInstanceName.startsWith("http://") ||
        mediaUrlOrInstanceName.startsWith("https://") ||
        mediaUrlOrInstanceName.startsWith("data:") ||
        mediaUrlOrInstanceName.startsWith("/storage") ||
        mediaUrlOrInstanceName.startsWith("blob:")
      ) {
        actualMediaUrl = mediaUrlOrInstanceName;
      } else if (!actualInstanceName) {
        actualInstanceName = mediaUrlOrInstanceName;
      }
    }

    const resolvedType = mediaType || (actualMediaUrl ? (actualMediaUrl.startsWith("data:audio") || /\.(ogg|oga|opus|mp3|wav|m4a)/i.test(actualMediaUrl) ? "audio" : "image") : "text");
    let resolvedRemoteId: string | null = options?.remoteId ? String(options.remoteId).trim() : null;
    const resolvedSenderId = options?.senderId || (isValidUuid(assignedUserId) ? assignedUserId : null);

    if (senderType === "BOT" && resolvedRemoteId) {
      registerBotSentMessage(resolvedRemoteId, conversationId);
    }

    const inFlightEntry: InFlightOutboundEntry = {
      tempUuid,
      conversationId,
      content,
      mediaType: resolvedType,
      createdAtMs: Date.now(),
    };

    if ((senderType === "USER" || senderType === "BOT") && !isPrivate) {
      registerInFlightOutboundSend(inFlightEntry);
    }

    // Evolution API Dispatch (for USER/BOT messages, if not private and not already dispatched)
    const strictDelivery = Boolean(options?.strictDelivery);
    try {
      if ((senderType === "USER" || senderType === "BOT") && !isPrivate && !skipWhatsAppDispatch) {
        let phoneToSend: string | null = null;
        let convInboxId: string | null = null;
        let convStoreId: string = storeId;

        try {
          const { data: convData } = await supabaseAdmin
            .from("chat_conversations")
            .select("contact_id, inbox_id, store_id")
            .eq("id", conversationId)
            .maybeSingle();

          if (convData?.inbox_id) convInboxId = convData.inbox_id;
          if (convData?.store_id) convStoreId = convData.store_id;

          if (convData?.contact_id) {
            const { data: contactData } = await supabaseAdmin
              .from("chat_contacts")
              .select("phone_number")
              .eq("id", convData.contact_id)
              .maybeSingle();
            if (contactData?.phone_number) phoneToSend = contactData.phone_number;
          }
        } catch (_) {}

        if (!phoneToSend) {
          const match = conversationId.match(/_(\d{10,15})_/);
          if (match) phoneToSend = match[1];
        }

        // Resolução blindada: 1) inbox.whatsapp_instance_id (CONNECTED); 2) fallback store_id (CONNECTED); 3) NUNCA inventar inbox_<uuid>
        const resolvedConnected = await evolutionApiService.resolveConnectedInstanceForSending({
          storeId: convStoreId || storeId,
          conversationId,
          inboxId: convInboxId,
          explicitInstanceName: actualInstanceName,
        });

        const targetInstance = resolvedConnected?.instance_name || null;

        if (!targetInstance) {
          const noInstErr = "Nenhuma instância do WhatsApp conectada encontrada para esta loja/caixa de entrada. Conecte o WhatsApp via QR Code antes de enviar mensagens.";
          console.warn("[ChatStore] [AVISO EVOLUTION] Instância CONNECTED não localizada:", {
            storeId: convStoreId || storeId,
            conversationId,
            convInboxId,
          });
          if (strictDelivery) {
            const err: any = new Error(noInstErr);
            err.statusCode = 422;
            throw err;
          }
        } else if (!phoneToSend) {
          const noPhoneErr = "Número de WhatsApp do contato não localizado nesta conversa.";
          console.warn("[ChatStore] [AVISO EVOLUTION] Telefone do contato não localizado:", { conversationId });
          if (strictDelivery) {
            const err: any = new Error(noPhoneErr);
            err.statusCode = 422;
            throw err;
          }
        } else {
          const cleanContent = String(content || "").trim();
          const explicitFileName = options?.fileName ? String(options.fileName).trim() : "";
          const contentLines = cleanContent ? cleanContent.split(/\r?\n/) : [];
          const firstLine = (contentLines[0] || "").trim();
          const inferredDocFileName =
            resolvedType === "document" && !explicitFileName && /\.[a-z0-9]{2,6}$/i.test(firstLine)
              ? firstLine
              : "";
          const resolvedFileName = explicitFileName || inferredDocFileName || undefined;

          let mediaCaption = "";
          if (cleanContent && !/^\[(imagem|foto|figurinha|[aá]udio|v[ií]deo|video|documento|arquivo)\]$/i.test(cleanContent)) {
            if (resolvedType === "document" && resolvedFileName) {
              if (cleanContent === resolvedFileName) {
                mediaCaption = "";
              } else if (firstLine === resolvedFileName && contentLines.length > 1) {
                mediaCaption = contentLines.slice(1).join("\n").trim();
              } else {
                mediaCaption = cleanContent;
              }
            } else {
              mediaCaption = cleanContent;
            }
          }

          let evolutionQuotedPayload: Record<string, any> | undefined = undefined;
          const rawQuoted = options?.quoted;
          if (rawQuoted && typeof rawQuoted === "object" && rawQuoted.stanzaId) {
            const qDigits = String(phoneToSend || "").replace(/\D/g, "");
            const qRemoteJid =
              rawQuoted.remoteJid && String(rawQuoted.remoteJid).includes("@")
                ? String(rawQuoted.remoteJid).trim()
                : qDigits
                  ? `${qDigits}@s.whatsapp.net`
                  : undefined;
            evolutionQuotedPayload = {
              key: {
                id: String(rawQuoted.stanzaId).trim(),
                ...(qRemoteJid ? { remoteJid: qRemoteJid } : {}),
                ...(typeof rawQuoted.fromMe === "boolean" ? { fromMe: rawQuoted.fromMe } : {}),
                ...(rawQuoted.participant ? { participant: String(rawQuoted.participant).trim() } : {}),
              },
              ...(rawQuoted.quotedText
                ? { message: { conversation: String(rawQuoted.quotedText).slice(0, 500) } }
                : {}),
            };
          }

          const dispatchPromise =
            actualMediaUrl && (resolvedType === "image" || resolvedType === "audio" || resolvedType === "video" || resolvedType === "document")
              ? evolutionApiService.sendMediaMessage(
                  targetInstance,
                  phoneToSend,
                  actualMediaUrl,
                  resolvedType as any,
                  mediaCaption,
                  resolvedFileName,
                  evolutionQuotedPayload ? { quoted: evolutionQuotedPayload } : undefined
                )
              : evolutionApiService.sendTextMessage(targetInstance, phoneToSend, content, {
                  delay: 1000,
                  linkPreview: true,
                  ...(evolutionQuotedPayload ? { quoted: evolutionQuotedPayload } : {}),
                });

          if (strictDelivery) {
            const evoRes = await dispatchPromise;
            if (!evoRes || !evoRes.success) {
              const detail = evoRes?.error || `HTTP ${evoRes?.status || 502}`;
              console.error(`[ChatStore] [ERRO EVOLUTION] Falha ao enviar para "${targetInstance}":`, detail);
              const err: any = new Error(`Falha ao enviar mensagem pelo WhatsApp (${targetInstance}): ${detail}`);
              err.statusCode = evoRes?.status === 404 || evoRes?.status === 400 ? 422 : 502;
              throw err;
            }
            const extractedKeyId = extractEvolutionMessageKeyId(evoRes);
            if (extractedKeyId) {
              resolvedRemoteId = extractedKeyId;
              if (senderType === "BOT") {
                registerBotSentMessage(extractedKeyId, conversationId, phoneToSend);
              }
            }
          } else {
            dispatchPromise
              .then(async (evoRes) => {
                const asyncKeyId = evoRes?.success ? extractEvolutionMessageKeyId(evoRes) : null;
                if (!asyncKeyId) return;
                if (senderType === "BOT") {
                  registerBotSentMessage(asyncKeyId, conversationId, phoneToSend || undefined);
                }
                try {
                  const existingWithKey = await this.findExistingMessageByRemoteId(conversationId, asyncKeyId);
                  if (existingWithKey && existingWithKey.id !== tempUuid) {
                    // Se o webhook chegou antes e já gravou com esse remote_id, remove a linha provisória sem remote_id se existir
                    if (!detectedMissingChatMessageCols.has("remote_id")) {
                      await supabaseAdmin
                        .from("chat_messages")
                        .delete()
                        .eq("id", tempUuid)
                        .is("remote_id", null);
                    } else {
                      await supabaseAdmin.from("chat_messages").delete().eq("id", tempUuid);
                    }
                  } else {
                    rememberRemoteKeyMapping(conversationId, asyncKeyId, tempUuid);
                    await this.safeUpdateChatMessage(tempUuid, { remote_id: asyncKeyId, message_ack: "SENT" });
                  }
                } catch (_) {}
              })
              .catch(err => {
                console.error(`[ChatStore] [ERRO EVOLUTION] Falha assíncrona ao despachar para WhatsApp:`, err.message || err);
              });
          }
        }
      }

      if (!resolvedRemoteId && inFlightEntry.claimedRemoteId) {
        resolvedRemoteId = inFlightEntry.claimedRemoteId;
      }

      const deterministicId = resolvedRemoteId
        ? isValidUuid(resolvedRemoteId)
          ? resolvedRemoteId
          : stringToUuid(`msg_${resolvedRemoteId}_${conversationId}`)
        : tempUuid;

      let msgUuid = inFlightEntry.persistedMsgId || deterministicId;
      let existingRow: any = null;
      let wasDeduplicated = false;

      if (resolvedRemoteId || inFlightEntry.persistedMsgId) {
        existingRow = await this.findExistingMessageByRemoteId(
          conversationId,
          resolvedRemoteId,
          inFlightEntry.persistedMsgId || deterministicId
        );
      }

      if (existingRow) {
        wasDeduplicated = true;
        msgUuid = existingRow.id;
        rememberRemoteKeyMapping(conversationId, resolvedRemoteId, existingRow.id);
        console.log(`[ChatStore] 🛡️ Deduplicação ativa no addMessage: registro já gravado pelo webhook (id=${existingRow.id}, remote_id=${resolvedRemoteId}). Atualizando metadados.`);
        const patchUpdates: Record<string, any> = {};
        if (resolvedRemoteId && !existingRow.remote_id) patchUpdates.remote_id = resolvedRemoteId;
        if (actualMediaUrl && !existingRow.media_url) patchUpdates.media_url = actualMediaUrl;
        if (resolvedSenderId && !existingRow.sender_id) patchUpdates.sender_id = resolvedSenderId;
        if (senderType && existingRow.sender_type !== senderType) patchUpdates.sender_type = senderType;
        if (Object.keys(patchUpdates).length > 0) {
          await this.safeUpdateChatMessage(existingRow.id, patchUpdates);
          existingRow = { ...existingRow, ...patchUpdates };
        }
      }

      const normalizedQuoted =
        options?.quoted && typeof options.quoted === "object"
          ? {
              stanzaId: options.quoted.stanzaId ? String(options.quoted.stanzaId).trim() : null,
              remoteJid: options.quoted.remoteJid ? String(options.quoted.remoteJid).trim() : null,
              fromMe: typeof options.quoted.fromMe === "boolean" ? options.quoted.fromMe : undefined,
              participant: options.quoted.participant ? String(options.quoted.participant).trim() : null,
              quotedType: options.quoted.quotedType ? String(options.quoted.quotedType).trim() : "text",
              quotedText: options.quoted.quotedText ? String(options.quoted.quotedText).slice(0, 500) : null,
              quotedCaption: options.quoted.quotedCaption ? String(options.quoted.quotedCaption).slice(0, 500) : null,
              quotedAuthor: options.quoted.quotedAuthor ? String(options.quoted.quotedAuthor).slice(0, 120) : null,
              quotedThumbnail: options.quoted.quotedThumbnail || null,
              quotedImageUrl: options.quoted.quotedImageUrl || null,
            }
          : null;

      if (existingRow && normalizedQuoted) {
        const existingReactionsArr = Array.isArray(existingRow.reactions) ? existingRow.reactions : [];
        const hasQuotedMarker = existingReactionsArr.some((r: any) => r && r._kind === "__quoted__");
        if (!hasQuotedMarker) {
          const updatedReactions = [...existingReactionsArr, { _kind: "__quoted__", quoted: normalizedQuoted }];
          await this.safeUpdateChatMessage(existingRow.id, { reactions: updatedReactions });
          existingRow = { ...existingRow, reactions: updatedReactions };
        }
      }

      const initialReactionsWithQuoted = normalizedQuoted
        ? [{ _kind: "__quoted__", quoted: normalizedQuoted }]
        : undefined;

      const newMsg: ChatMessage = existingRow
        ? this.formatDbMessageRow(existingRow)
        : ({
            id: msgUuid,
            conversation_id: conversationId,
            sender_type: senderType,
            sender_id: resolvedSenderId,
            content,
            is_private: isPrivate,
            media_url: actualMediaUrl,
            media_type: resolvedType,
            mediaUrl: actualMediaUrl,
            mediaType: resolvedType,
            type: resolvedType,
            remote_id: resolvedRemoteId,
            message_ack: resolvedRemoteId ? "SENT" : undefined,
            ...(normalizedQuoted
              ? {
                  quoted: normalizedQuoted,
                  reactions: initialReactionsWithQuoted,
                  metadata: { quoted: normalizedQuoted },
                }
              : {}),
            created_at: now
          } as any);

      if (senderType === "BOT") {
        registerBotSentMessage(msgUuid, conversationId);
      }

      // Persiste em chat_messages ANTES de atualizar chat_conversations (nunca mascara falha de gravação)
      if (!existingRow) {
        const insertPayload: Record<string, any> = {
          id: msgUuid,
          conversation_id: conversationId,
          sender_type: senderType,
          sender_id: resolvedSenderId,
          content,
          is_private: isPrivate,
          media_url: actualMediaUrl,
          media_type: resolvedType,
          remote_id: resolvedRemoteId,
          message_ack: resolvedRemoteId ? "SENT" : undefined,
          ...(initialReactionsWithQuoted ? { reactions: initialReactionsWithQuoted } : {}),
          created_at: now
        };

        const insertRes = await this.safeInsertChatMessage(insertPayload);
        if (insertRes.duplicate) {
          const dupRow = await this.findExistingMessageByRemoteId(conversationId, resolvedRemoteId, msgUuid);
          if (dupRow) {
            wasDeduplicated = true;
            Object.assign(newMsg, this.formatDbMessageRow(dupRow));
          }
        } else if (!insertRes.inserted) {
          const dbErr: any = new Error(
            `Falha ao salvar mensagem no banco de dados (chat_messages): ${insertRes.error?.message || "Erro desconhecido"}`
          );
          dbErr.statusCode = 500;
          throw dbErr;
        }

        if (resolvedRemoteId) {
          rememberRemoteKeyMapping(conversationId, resolvedRemoteId, newMsg.id);
        }
      }

      try {

        const convUpdates: any = {
          last_message_at: now,
          last_message_content: content,
          updated_at: now
        };

        // Se um operador humano enviou mensagem manual externa, assumir controle da conversa atomicamente
        if (senderType === "USER" && !isPrivate) {
          convUpdates.is_human_controlled = true;
          convUpdates.is_bot_active = false;
          convUpdates.status = "human_takeover";
          convUpdates.kanban_stage = "em_atendimento";
          convUpdates.stage = "em_atendimento";
          convUpdates.unread_count = 0;
          convUpdates.bot_handoff_reason = assignedUserId ? `ASSIGNED:${assignedUserId}` : "HUMAN_OPERATOR_MESSAGE";
          convUpdates.bot_handoff_at = now;
          if (assignedUserId) {
            convUpdates.assigned_user_id = assignedUserId;
          }
        }

        const sanitizedConvUpdates = sanitizeChatConversationPayload(convUpdates);
        const { error: convErr } = await supabaseAdmin.from("chat_conversations").update(sanitizedConvUpdates).eq("id", conversationId);

        if (convErr) {
          // Fallback without assigned_user_id if foreign key constraint / UUID error occurred
          if (sanitizedConvUpdates.assigned_user_id) {
            const retryPayload = { ...sanitizedConvUpdates };
            delete retryPayload.assigned_user_id;
            await supabaseAdmin.from("chat_conversations").update(retryPayload).eq("id", conversationId);
          } else {
            console.error('[ERRO CRITICO NO BACKGROUND]: Erro ao atualizar conversa no addMessage', convErr.message, convErr);
          }
        }
      } catch (err: any) {
        console.error('[ERRO CRITICO NO BACKGROUND]: Exceção ao adicionar mensagem', err.message, err.stack);
      }

      // Local fallback update (sem duplicar em memória)
      const memIdx = this.messages.findIndex(
        (m) => m.id === newMsg.id || (resolvedRemoteId && m.remote_id === resolvedRemoteId)
      );
      if (memIdx >= 0) {
        this.messages[memIdx] = { ...this.messages[memIdx], ...newMsg };
      } else {
        this.messages.push(newMsg);
      }

      let convIndex = this.conversations.findIndex(c => c.id === conversationId);
      if (convIndex < 0) {
        const defaultContactId = stringToUuid(`contact_${Date.now()}_${storeId}`);
        const defaultInboxId = stringToUuid(`inbox_default_${storeId}`);
        const defaultContact: ChatContact = {
          id: defaultContactId,
          store_id: storeId,
          name: "Contato WhatsApp",
          phone_number: "WhatsApp",
          created_at: now
        };
        const newConv: ChatConversation = {
          id: conversationId,
          store_id: storeId,
          contact_id: defaultContact.id,
          inbox_id: defaultInboxId,
          assigned_user_id: (senderType === "USER" && !isPrivate && assignedUserId) ? assignedUserId : null,
          status: senderType === "USER" && !isPrivate ? "human_takeover" : "OPEN",
          is_human_controlled: senderType === "USER" && !isPrivate ? true : false,
          is_bot_active: senderType === "USER" && !isPrivate ? false : true,
          kanban_stage: senderType === "USER" && !isPrivate ? "em_atendimento" : "novos_triagem",
          last_message_at: now,
          last_message_content: content,
          unread_count: 0,
          contact: defaultContact,
          created_at: now
        };
        this.contacts.push(defaultContact);
        this.conversations.push(newConv);
        convIndex = this.conversations.length - 1;
      } else {
        const prevConv = this.conversations[convIndex];
        this.conversations[convIndex] = {
          ...prevConv,
          last_message_at: now,
          last_message_content: content,
          ...(senderType === "USER" && !isPrivate ? {
            is_human_controlled: true,
            is_bot_active: false,
            status: "human_takeover",
            kanban_stage: "em_atendimento",
            stage: "em_atendimento",
            unread_count: 0,
            assigned_user_id: assignedUserId || prevConv.assigned_user_id || null,
            bot_handoff_reason: assignedUserId ? `ASSIGNED:${assignedUserId}` : "HUMAN_OPERATOR_MESSAGE",
            bot_handoff_at: now
          } : {})
        };
      }

      this.saveToFile();
      return { message: newMsg, conversation: this.conversations[convIndex], deduplicated: wasDeduplicated };
    } finally {
      clearInFlightOutboundSend(conversationId, tempUuid);
    }
  }

  public async processWhatsAppMessage(
    storeId: string,
    msg: any,
    instanceName?: string
  ): Promise<{ conversation: ChatConversation; message: ChatMessage; deduplicated?: boolean } | null> {
    if (!msg) return null;

    const cleanStoreId = typeof storeId === 'string' ? storeId.trim().replace(/^store_/, '') : (storeId || 'default');

    // Robust extraction for Evolution API and other providers
    let fromMe = Boolean(msg.key?.fromMe ?? msg.fromMe ?? false);
    const rawRemoteJid = String(msg.key?.remoteJid || msg.remoteJid || msg.sender || msg.participant || "").trim();
    if (!rawRemoteJid || rawRemoteJid === "status@broadcast") {
       if (!rawRemoteJid) console.error('[WEBHOOK EXTRACT ERROR] No remoteJid found in message:', JSON.stringify(msg, null, 2));
       return null;
    }

    const isGroup = Boolean(rawRemoteJid && rawRemoteJid.toLowerCase().endsWith("@g.us"));
    const isRawLid = Boolean(!isGroup && rawRemoteJid.toLowerCase().endsWith("@lid"));
    const rawLidPrefix = isRawLid ? rawRemoteJid.split("@")[0].split(":")[0].replace(/\D/g, "") : "";

    let resolvedRemoteJid = rawRemoteJid;
    let inboundContactsMap: Map<string, EvolutionContactInfo> | null = null;
    let profileFallbackResult: { name: string; wuid: string; realPhoneJid: string } | null = null;

    if (isRawLid) {
      const altPhoneCandidates = [
        msg.key?.remoteJidAlt,
        msg.remoteJidAlt,
        msg.key?.senderPn,
        msg.senderPn,
        msg.key?.participantAlt,
        msg.participantAlt,
        msg.key?.participantPn,
        msg.participantPn,
        msg.phoneNumber,
        msg.key?.phoneNumber,
      ];
      for (const cand of altPhoneCandidates) {
        const normalizedReal = normalizeRealPhoneJid(cand, rawLidPrefix);
        if (normalizedReal) {
          resolvedRemoteJid = normalizedReal;
          break;
        }
      }

      if (resolvedRemoteJid.toLowerCase().endsWith("@lid") && instanceName) {
        inboundContactsMap = await this.getCachedWebhookContactsMap(instanceName, 2500);
        const mappedContact = lookupContactInMap(inboundContactsMap, [rawRemoteJid]);
        if (mappedContact?.realPhoneJid && mappedContact.realPhoneJid.toLowerCase().endsWith("@s.whatsapp.net")) {
          resolvedRemoteJid = mappedContact.realPhoneJid;
        }
      }

      if (resolvedRemoteJid.toLowerCase().endsWith("@lid") && instanceName) {
        const knownGroupLids = evolutionApiService.getKnownGroupLidPhoneMap(instanceName);
        const fromGroupParticipants = lookupLidPhoneInMap(knownGroupLids, [rawRemoteJid]);
        if (fromGroupParticipants) {
          resolvedRemoteJid = fromGroupParticipants;
        }
      }
    }

    const rawMsgPushName = !fromMe ? String(msg.pushName || msg.verifiedName || "").trim() : "";

    // Se ainda precisarmos de mapa de contatos para resolver nome legível (ex: fromMe, @lid ou sem pushName legível)
    if (!isGroup && !inboundContactsMap && instanceName && (isRawLid || fromMe || !isReadableContactLabel(rawMsgPushName, resolvedRemoteJid))) {
      inboundContactsMap = await this.getCachedWebhookContactsMap(instanceName, 2500);
    }

    // Último recurso para @lid ainda sem telefone ou sem nome legível: fetchProfileName (defensivo, cache em memória)
    if (isRawLid && instanceName) {
      const prelimContact = lookupContactInMap(inboundContactsMap, [rawRemoteJid, resolvedRemoteJid]);
      const prelimName = prelimContact?.name || prelimContact?.pushName || "";
      const hasPrelimReadable =
        isReadableContactLabel(prelimName, resolvedRemoteJid) ||
        isReadableContactLabel(rawMsgPushName, resolvedRemoteJid);

      if (resolvedRemoteJid.toLowerCase().endsWith("@lid") || !hasPrelimReadable) {
        profileFallbackResult = await evolutionApiService.fetchProfileName({
          instanceName,
          jid: rawRemoteJid,
          timeoutMs: 4000,
        });
        if (
          resolvedRemoteJid.toLowerCase().endsWith("@lid") &&
          profileFallbackResult?.realPhoneJid &&
          profileFallbackResult.realPhoneJid.toLowerCase().endsWith("@s.whatsapp.net")
        ) {
          resolvedRemoteJid = profileFallbackResult.realPhoneJid;
        }
      }
    }

    const remoteJid = resolvedRemoteJid;
    const isUnresolvedLid = Boolean(!isGroup && remoteJid.toLowerCase().endsWith("@lid"));

    let phone = "";
    if (isGroup || isUnresolvedLid) {
      // Grupos (@g.us) e @lid sem telefone real exposto: preserva integralmente o JID completo (nunca salva 14-15 dígitos crus)
      phone = remoteJid;
    } else {
      // Evolution API multi-device format often includes a colon, e.g., 5511988887777:2@s.whatsapp.net
      phone = remoteJid.replace(/@s\.whatsapp\.net$/i, "").replace(/@g\.us$/i, "");
      if (phone.includes(":")) {
        phone = phone.split(":")[0];
      }
      // Garante que a string do telefone só contenha números
      phone = phone.replace(/\D/g, "");
    }

    // Prioridade de nome legível:
    // a) fetchContactsMap (tanto pelo @lid quanto pelo telefone @s.whatsapp.net resolvido)
    // b) msg.pushName quando fromMe === false (NUNCA usar pushName de mensagem fromMe: true)
    // c) fetchProfileName
    const mappedInboundContact = lookupContactInMap(inboundContactsMap, [rawRemoteJid, remoteJid, phone]);
    const mappedInboundName = mappedInboundContact?.name || mappedInboundContact?.pushName || "";
    const cleanMappedInboundName = isReadableContactLabel(mappedInboundName, phone) ? mappedInboundName : "";
    const cleanMsgPushName = !fromMe && isReadableContactLabel(rawMsgPushName, phone) ? rawMsgPushName : "";
    const cleanProfileName =
      profileFallbackResult?.name && isReadableContactLabel(profileFallbackResult.name, phone)
        ? profileFallbackResult.name
        : "";

    const resolvedReadablePrivateName = cleanMappedInboundName || cleanMsgPushName || cleanProfileName || "";
    const pushName = isGroup
      ? "Grupo WhatsApp"
      : (resolvedReadablePrivateName || phone || "Contato WhatsApp");
    
    // Extração estruturada de Mídia, Citação/Status e Texto (Evolution API v2 + wrappers Baileys)
    const rawMsgEnvelope = msg.message || msg.data?.message || msg.data || {};
    let rawMsg = unwrapMessageContent(rawMsgEnvelope);

    // 0. Detecção imediata de protocolMessage (REVOKE, MESSAGE_EDIT ou pacotes internos sem conteúdo)
    const inlineProto = unwrapProtocolMessageInStore(msg);
    const inlineIsRevoke =
      isProtocolRevokeInStore(inlineProto) ||
      msg.messageStubType === 1 ||
      msg.messageStubType === 68 ||
      msg.update?.messageStubType === 1 ||
      msg.update?.messageStubType === 68;
    if (inlineIsRevoke) {
      const revokeKeyId = String(
        inlineProto?.key?.id || inlineProto?.targetKey?.id || msg.key?.id || msg.id || ""
      ).trim();
      if (revokeKeyId) {
        await this.processMessageRevoke(cleanStoreId, revokeKeyId, {
          remoteJid: inlineProto?.key?.remoteJid || remoteJid,
          fromMe: Boolean(inlineProto?.key?.fromMe ?? fromMe),
          instanceName: instanceName || null,
        });
      }
      return null;
    }

    // 0.0.1 Edição de mensagem (protocolMessage.type === 14 ou presence de protocolMessage.editedMessage)
    let isEditedMessageEvent = false;
    if (inlineProto && isProtocolEditInStore(inlineProto)) {
      const editedUnwrapped = unwrapMessageContent(inlineProto.editedMessage || {});
      const editedReadable = extractStructuredTextFromUnwrappedMessage(editedUnwrapped);
      const targetEditKeyId = String(inlineProto.key?.id || "").trim();

      if (editedReadable) {
        const formattedEditedText = editedReadable.endsWith("(editada)")
          ? editedReadable
          : `${editedReadable} (editada)`;
        const convIdForEdit = stringToUuid(`conv_${phone}_${cleanStoreId}`);
        if (targetEditKeyId) {
          const targetDetId = /^[0-9a-f-]{36}$/i.test(targetEditKeyId)
            ? targetEditKeyId
            : stringToUuid(`msg_${targetEditKeyId}_${convIdForEdit}`);
          const existingToEdit = await this.findExistingMessageByRemoteId(convIdForEdit, targetEditKeyId, targetDetId);
          if (existingToEdit?.id) {
            await this.safeUpdateChatMessage(existingToEdit.id, { content: formattedEditedText });
            const updatedEditedMsg = this.formatDbMessageRow({
              ...existingToEdit,
              content: formattedEditedText,
            });
            const memIdx = this.messages.findIndex((m) => m.id === existingToEdit.id);
            if (memIdx >= 0) {
              this.messages[memIdx] = { ...this.messages[memIdx], ...updatedEditedMsg };
            }
            const existingConv = this.conversations.find((c) => c.id === convIdForEdit) || {
              id: convIdForEdit,
              store_id: storeId,
              contact_id: stringToUuid(`contact_${phone}_${cleanStoreId}`),
              status: "OPEN",
              last_message_at: new Date().toISOString(),
              last_message_content: formattedEditedText,
              created_at: new Date().toISOString(),
            };
            return { conversation: existingConv as ChatConversation, message: updatedEditedMsg, deduplicated: true };
          }
        }
        // Mensagem original não encontrada no banco: salva a versão editada legível normalmente
        rawMsg = editedUnwrapped;
        isEditedMessageEvent = true;
      } else {
        return null;
      }
    } else if (inlineProto) {
      // Outros tipos internos de protocolMessage (sync de histórico, chaves, config efêmera): ignora silenciosamente
      const nonProtoKeys = getMeaningfulMessageKeys(rawMsg).filter((k) => k !== "protocolMessage");
      if (nonProtoKeys.length === 0) {
        return null;
      }
    }

    // 0.0.2 Ignora silenciosamente pacotes internos contendo apenas metadados auxiliares (senderKeyDistributionMessage / messageContextInfo)
    const meaningfulKeys = getMeaningfulMessageKeys(rawMsg);
    const hasTopLevelFallbackText = Boolean(
      (typeof msg.text === "string" && msg.text.trim()) ||
      (typeof msg.body === "string" && msg.body.trim()) ||
      (typeof msg.caption === "string" && msg.caption.trim())
    );
    const hasExplicitTopLevelMedia = Boolean(
      msg.messageType &&
      ["imageMessage", "audioMessage", "videoMessage", "documentMessage", "stickerMessage", "ptvMessage", "lottieStickerMessage", "productMessage"].includes(
        String(msg.messageType)
      )
    );
    if (meaningfulKeys.length === 0 && !hasTopLevelFallbackText && !hasExplicitTopLevelMedia) {
      return null;
    }

    // Captura contextInfo de qualquer tipo de mensagem (extendedTextMessage, imageMessage, videoMessage, etc.)
    const extractedContextInfo = extractContextInfoFromMessage(rawMsg, msg);
    const extractedQuotedBundle = extractQuotedDataFromContextInfo(extractedContextInfo);
    const extractedQuoted: ChatMessageQuoted | null = extractedQuotedBundle?.quoted || null;
    const unwrappedQuotedMsg: Record<string, any> | null = extractedQuotedBundle?.unwrappedQuotedMsg || null;

    // 0.1 Detecção imediata de Mensagem de Reação (WhatsApp Reaction Message)
    const isReactionMessage = Boolean(
      rawMsg.reactionMessage || 
      msg.messageType === "reactionMessage" || 
      msg.type === "reaction" || 
      msg.reaction || 
      rawMsg.reaction
    );
    if (isReactionMessage) {
      console.log(`[ChatStore] Mensagem identificada como ReactionMessage. Delegando para processMessageReaction...`);
      const reactionResult = await this.processMessageReaction(cleanStoreId, msg, instanceName);
      if (reactionResult?.message && reactionResult.conversationId) {
        const conv = this.conversations.find(c => c.id === reactionResult.conversationId) || {
          id: reactionResult.conversationId,
          store_id: cleanStoreId,
          contact_id: "",
          status: "OPEN",
          last_message_at: new Date().toISOString(),
          last_message_content: `[Reação: ${reactionResult.message.reaction || ''}]`,
          created_at: new Date().toISOString()
        };
        return { conversation: conv as ChatConversation, message: reactionResult.message };
      }
      return null;
    }

    let extractedMediaType = "text";
    let extractedMediaUrl: string | undefined = undefined;
    let fallbackInlineThumb: string | null = null;
    let text = "";

    // Helper para verificar se a URL é consumível diretamente pelo navegador sem headers/criptografia
    const isValidDirectMedia = (urlStr?: string) => {
      if (!urlStr || typeof urlStr !== 'string') return false;
      if (urlStr.startsWith('data:image/') || urlStr.startsWith('data:audio/') || urlStr.startsWith('data:video/') || urlStr.startsWith('data:application/')) return true;
      // URLs externas públicas acessíveis diretamente (ex: Supabase Storage, S3, Cloudinary)
      if (urlStr.startsWith('http://') || urlStr.startsWith('https://')) {
        const isInternalWhatsApp = urlStr.includes('whatsapp.net') || urlStr.includes('whatsapp.com') || urlStr.includes('localhost') || urlStr.includes('127.0.0.1');
        return !isInternalWhatsApp;
      }
      return false;
    };

    if (rawMsg.imageMessage || msg.messageType === "imageMessage" || msg.type === "image") {
      extractedMediaType = "image";
      const img = rawMsg.imageMessage || {};
      text = img.caption || msg.caption || msg.text || msg.body || "[Imagem]";
      fallbackInlineThumb = normalizeJpegThumbnailToDataUri(img.jpegThumbnail);
      
      const rawMedia = img.base64 || msg.base64 || img.url || img.mediaUrl || msg.mediaUrl || msg.url || "";
      if (rawMedia && typeof rawMedia === "string") {
        if (rawMedia.startsWith("data:image/")) {
          extractedMediaUrl = rawMedia;
        } else if (!rawMedia.startsWith("http") && rawMedia.length > 50) {
          const mime = img.mimetype || "image/jpeg";
          extractedMediaUrl = `data:${mime};base64,${rawMedia.replace(/\s/g, '')}`;
        } else if (isValidDirectMedia(rawMedia)) {
          extractedMediaUrl = rawMedia;
        }
      }
    } else if (rawMsg.productMessage || msg.messageType === "productMessage") {
      const pm = rawMsg.productMessage || {};
      const prod = pm.product && typeof pm.product === "object" ? pm.product : {};
      const prodTitle = String(prod.title || pm.title || "").trim();
      const prodDesc = String(prod.description || pm.body || "").trim();
      const prodPrice = Number(prod.priceAmount1000);
      const prodPriceText = Number.isFinite(prodPrice) && prodPrice > 0
        ? `${prod.currencyCode || "R$"} ${(prodPrice / 1000).toFixed(2).replace(".", ",")}`
        : "";
      const prodParts = [prodTitle, prodPriceText, prodDesc].filter(Boolean);
      text = prodParts.length > 0 ? prodParts.join(" — ") : "[Produto do Catálogo]";

      const prodImg = prod.productImage || pm.productImage || {};
      fallbackInlineThumb = normalizeJpegThumbnailToDataUri(prodImg.jpegThumbnail || pm.jpegThumbnail);
      const rawMedia = prodImg.base64 || prodImg.url || msg.base64 || "";
      if (rawMedia && typeof rawMedia === "string") {
        if (rawMedia.startsWith("data:image/")) {
          extractedMediaUrl = rawMedia;
        } else if (!rawMedia.startsWith("http") && rawMedia.length > 50) {
          const mime = prodImg.mimetype || "image/jpeg";
          extractedMediaUrl = `data:${mime};base64,${rawMedia.replace(/\s/g, '')}`;
        } else if (isValidDirectMedia(rawMedia)) {
          extractedMediaUrl = rawMedia;
        }
      }
      if (extractedMediaUrl || fallbackInlineThumb) {
        extractedMediaType = "image";
      } else {
        extractedMediaType = "text";
      }
    } else if (rawMsg.audioMessage || msg.messageType === "audioMessage" || msg.type === "audio") {
      extractedMediaType = "audio";
      const aud = rawMsg.audioMessage || {};
      text = "[Áudio]";
      
      const rawMedia = aud.base64 || msg.base64 || aud.url || aud.mediaUrl || msg.mediaUrl || msg.url || "";
      if (rawMedia && typeof rawMedia === "string") {
        if (rawMedia.startsWith("data:audio/")) {
          extractedMediaUrl = rawMedia;
        } else if (!rawMedia.startsWith("http") && rawMedia.length > 50) {
          const mime = aud.mimetype || "audio/ogg; codecs=opus";
          extractedMediaUrl = `data:${mime};base64,${rawMedia.replace(/\s/g, '')}`;
        } else if (isValidDirectMedia(rawMedia)) {
          extractedMediaUrl = rawMedia;
        }
      }
    } else if (rawMsg.videoMessage || rawMsg.ptvMessage || msg.messageType === "videoMessage" || msg.messageType === "ptvMessage" || msg.type === "video") {
      extractedMediaType = "video";
      const vid = rawMsg.videoMessage || rawMsg.ptvMessage || {};
      text = vid.caption || (rawMsg.ptvMessage || msg.messageType === "ptvMessage" ? "🎥 Recado de vídeo" : "[Vídeo]");
      fallbackInlineThumb = normalizeJpegThumbnailToDataUri(vid.jpegThumbnail);
      const rawMedia = vid.base64 || msg.base64 || vid.url || vid.mediaUrl || msg.mediaUrl || "";
      if (rawMedia && typeof rawMedia === "string") {
        if (rawMedia.startsWith("data:video/")) {
          extractedMediaUrl = rawMedia;
        } else if (!rawMedia.startsWith("http") && rawMedia.length > 50) {
          const mime = vid.mimetype || "video/mp4";
          extractedMediaUrl = `data:${mime};base64,${rawMedia.replace(/\s/g, '')}`;
        } else if (isValidDirectMedia(rawMedia)) {
          extractedMediaUrl = rawMedia;
        }
      }
    } else if (rawMsg.documentMessage || msg.messageType === "documentMessage" || msg.type === "document") {
      extractedMediaType = "document";
      const doc = rawMsg.documentMessage || {};
      text = doc.caption || doc.fileName || doc.title || "[Documento]";
      const rawMedia = doc.base64 || msg.base64 || doc.url || doc.mediaUrl || msg.mediaUrl || "";
      if (rawMedia && typeof rawMedia === "string") {
        if (rawMedia.startsWith("data:application/")) {
          extractedMediaUrl = rawMedia;
        } else if (!rawMedia.startsWith("http") && rawMedia.length > 50) {
          const mime = doc.mimetype || "application/pdf";
          extractedMediaUrl = `data:${mime};base64,${rawMedia.replace(/\s/g, '')}`;
        } else if (isValidDirectMedia(rawMedia)) {
          extractedMediaUrl = rawMedia;
        }
      }
    } else if (
      rawMsg.stickerMessage ||
      rawMsg.lottieStickerMessage ||
      msg.messageType === "stickerMessage" ||
      msg.messageType === "lottieStickerMessage" ||
      msg.type === "sticker"
    ) {
      extractedMediaType = "sticker";
      const lottieInner = rawMsg.lottieStickerMessage?.message?.stickerMessage || rawMsg.lottieStickerMessage || {};
      const stk = rawMsg.stickerMessage || lottieInner || {};
      text = "[Figurinha]";
      fallbackInlineThumb = normalizeJpegThumbnailToDataUri(stk.jpegThumbnail || stk.pngThumbnail);
      const rawMedia = stk.base64 || msg.base64 || stk.url || stk.mediaUrl || msg.mediaUrl || "";
      if (rawMedia && typeof rawMedia === "string") {
        if (rawMedia.startsWith("data:image/")) {
          extractedMediaUrl = rawMedia;
        } else if (!rawMedia.startsWith("http") && rawMedia.length > 50) {
          const mime = stk.mimetype || "image/webp";
          extractedMediaUrl = `data:${mime};base64,${rawMedia.replace(/\s/g, '')}`;
        } else if (isValidDirectMedia(rawMedia)) {
          extractedMediaUrl = rawMedia;
        }
      }
    } else {
      extractedMediaType = "text";
      const structuredText = extractStructuredTextFromUnwrappedMessage(rawMsg);
      const resolvedFallbackText =
        structuredText ||
        (typeof msg.text === "string" && msg.text.trim() ? msg.text.trim() : "") ||
        (typeof msg.body === "string" && msg.body.trim() ? msg.body.trim() : "");

      if (resolvedFallbackText) {
        text = resolvedFallbackText;
      } else {
        console.warn("[ChatStore] Tipo de mensagem não mapeado:", Object.keys(rawMsg));
        text = "[Mensagem WhatsApp]";
      }
    }

    if (isEditedMessageEvent && text && !text.endsWith("(editada)")) {
      text = `${text} (editada)`;
    }

    // Robust self-message / owner-message check to avoid contact name pollution
    let instancePhoneNumber = "";
    let instanceNameFromDb = "";
    try {
      // Find instance to get its phone number and check if message was sent by the owner/instance
      const query = supabaseAdmin.from("whatsapp_instances").select("phone_number, instance_name");
      if (instanceName) {
        query.eq("instance_name", instanceName);
      } else {
        query.or(`store_id.eq.${cleanStoreId},store_id.eq.${storeId}`);
      }
      const { data: inst } = await query.limit(1).maybeSingle();
      if (inst) {
        instancePhoneNumber = inst.phone_number ? inst.phone_number.replace(/\D/g, "") : "";
        instanceNameFromDb = inst.instance_name || "";
      }
    } catch (e: any) {
      console.warn("Error fetching whatsapp_instance for fromMe check:", e.message);
    }

    // Apenas considera fromMe se o WhatsApp marcou key.fromMe = true ou se o telefone emissor for o próprio número da instância
    const isSelfChatPhone = Boolean(
      !isGroup && instancePhoneNumber && phone && isSameBrPhoneDigits(phone, instancePhoneNumber)
    );
    if (isSelfChatPhone) {
      fromMe = true;
    }

    // BLINDAGEM DE PEDIDOS ONLINE (AUTO-ENVIO + SELF-CHAT / CÓPIA DA LOJA):
    // 1. Suprime ecos de cópia enviada ao aparelho/self-chat da própria loja (ex.: "farmácia trevo")
    // 2. Deduplica ecos do envio ao cliente (mesmo se a Evolution retornar @lid ou variante sem 9º dígito)
    if (!isGroup) {
      const nowMs = Date.now();
      const earlyMsgKey =
        (typeof msg.key?.id === "string" && msg.key.id.trim()) ||
        (typeof msg.message?.key?.id === "string" && msg.message.key.id.trim()) ||
        (typeof msg.id === "string" && !msg.id.startsWith("msg_") ? msg.id.trim() : "") ||
        null;

      const remoteOrderEntry = earlyMsgKey ? mirroredOnlineOrderRemoteIds.get(earlyMsgKey) : undefined;
      if (remoteOrderEntry && remoteOrderEntry.expiresAt > nowMs) {
        if (remoteOrderEntry.kind === "store_copy") {
          console.log(
            `[ChatStore] 🛡️ [SELF-CHAT ORDER DEDUP] Ignorando eco de cópia da loja (remote_id=${earlyMsgKey}, pedido=#${remoteOrderEntry.orderId}) para não poluir self-chat (${phone}).`
          );
          return null;
        }
        if (remoteOrderEntry.kind === "customer") {
          try {
            const existingConv = await this.getConversationById(remoteOrderEntry.conversationId);
            const { data: existingMsgRow } = await supabaseAdmin
              .from("chat_messages")
              .select("*")
              .eq("id", remoteOrderEntry.messageId)
              .maybeSingle();
            if (existingConv && existingMsgRow) {
              if (earlyMsgKey && !existingMsgRow.remote_id) {
                await this.safeUpdateChatMessage(existingMsgRow.id, {
                  remote_id: earlyMsgKey,
                  message_ack: "SENT",
                });
                existingMsgRow.remote_id = earlyMsgKey;
              }
              rememberRemoteKeyMapping(remoteOrderEntry.conversationId, earlyMsgKey, existingMsgRow.id);
              console.log(
                `[ChatStore] 🛡️ [ONLINE ORDER DEDUP] Eco do pedido #${remoteOrderEntry.orderId} (remote_id=${earlyMsgKey}) deduplicado na conversa do cliente (${remoteOrderEntry.conversationId}).`
              );
              return {
                conversation: existingConv,
                message: this.formatDbMessageRow(existingMsgRow),
                deduplicated: true,
              };
            }
          } catch (_) {}
        }
      }

      const earlyOrderCheck = typeof text === "string" ? isWeblojaOrderMessage(text) : { isOrder: false };
      if (earlyOrderCheck.isOrder) {
        const orderKey = earlyOrderCheck.orderId
          ? `${cleanStoreId}:${String(earlyOrderCheck.orderId).trim().toUpperCase()}`
          : "";
        const mirroredEntry = orderKey ? mirroredOnlineOrdersByStoreOrderId.get(orderKey) : undefined;
        const activeMirrored =
          mirroredEntry && mirroredEntry.expiresAt > nowMs ? mirroredEntry : null;

        if (activeMirrored) {
          const isTargetCustomer = isSameBrPhoneDigits(activeMirrored.customerPhone, phone);
          const isTargetStoreOwn =
            isSelfChatPhone ||
            activeMirrored.storeOwnPhones.some((sp) => isSameBrPhoneDigits(sp, phone));

          // Cópia enviada ao próprio número da loja / número extra de notificação: ignora no chat
          if (isTargetStoreOwn && !isTargetCustomer) {
            if (earlyMsgKey) {
              mirroredOnlineOrderRemoteIds.set(earlyMsgKey, {
                storeId: cleanStoreId,
                conversationId: activeMirrored.conversationId,
                messageId: activeMirrored.messageId,
                orderId: activeMirrored.orderId,
                kind: "store_copy",
                expiresAt: nowMs + MIRRORED_ORDER_TTL_MS,
              });
            }
            console.log(
              `[ChatStore] 🛡️ [SELF-CHAT ORDER DEDUP] Cópia do pedido #${activeMirrored.orderId} recebida no self-chat/loja (${phone}) suprimida; pedido já registrado na conversa do cliente (${activeMirrored.conversationId}).`
            );
            return null;
          }

          // Eco do envio ao cliente (inclusive @lid, variante com/sem 9º dígito ou wa.me duplicado)
          if (isTargetCustomer || isUnresolvedLid || fromMe) {
            try {
              const existingConv = await this.getConversationById(activeMirrored.conversationId);
              const { data: existingMsgRow } = await supabaseAdmin
                .from("chat_messages")
                .select("*")
                .eq("id", activeMirrored.messageId)
                .maybeSingle();
              if (existingConv && existingMsgRow) {
                if (earlyMsgKey && !existingMsgRow.remote_id) {
                  await this.safeUpdateChatMessage(existingMsgRow.id, {
                    remote_id: earlyMsgKey,
                    message_ack: "SENT",
                  });
                  existingMsgRow.remote_id = earlyMsgKey;
                }
                if (earlyMsgKey) {
                  rememberRemoteKeyMapping(activeMirrored.conversationId, earlyMsgKey, existingMsgRow.id);
                  mirroredOnlineOrderRemoteIds.set(earlyMsgKey, {
                    storeId: cleanStoreId,
                    conversationId: activeMirrored.conversationId,
                    messageId: activeMirrored.messageId,
                    orderId: activeMirrored.orderId,
                    kind: "customer",
                    expiresAt: nowMs + MIRRORED_ORDER_TTL_MS,
                  });
                }
                console.log(
                  `[ChatStore] 🛡️ [ONLINE ORDER DEDUP] Webhook do pedido #${activeMirrored.orderId} deduplicado na conversa do cliente (${activeMirrored.conversationId}, phone=${phone}, fromMe=${fromMe}).`
                );
                return {
                  conversation: existingConv,
                  message: this.formatDbMessageRow(existingMsgRow),
                  deduplicated: true,
                };
              }
            } catch (_) {}
          }
        } else if (isSelfChatPhone) {
          // Fallback resiliente mesmo após reinício do servidor: se chegar um pedido Webloja no self-chat
          // contendo *Tel:* de um cliente diferente da loja, redireciona para a conversa do cliente e ignora o self-chat!
          const extractedCustomerPhone = extractOrderCustomerPhoneFromText(String(text || ""));
          if (
            extractedCustomerPhone.length >= 12 &&
            !isSameBrPhoneDigits(extractedCustomerPhone, phone)
          ) {
            const fallbackOrderId = earlyOrderCheck.orderId || earlyMsgKey || `${Date.now()}`;
            console.log(
              `[ChatStore] 🔀 [SELF-CHAT ORDER REDIRECT] Pedido #${fallbackOrderId} chegou no self-chat (${phone}), mas pertence ao cliente ${extractedCustomerPhone}. Redirecionando para a conversa do cliente.`
            );
            try {
              const redirected = await this.mirrorOnlineOrderToChat({
                storeId: cleanStoreId,
                orderId: fallbackOrderId,
                customerPhone: extractedCustomerPhone,
                customerName: earlyOrderCheck.customerName,
                messageContent: String(text || ""),
                senderType: "CUSTOMER",
                preferredInstanceName: instanceName || instanceNameFromDb || null,
                storeOwnPhones: [phone, instancePhoneNumber].filter(Boolean),
              });
              return {
                conversation: redirected.conversation,
                message: redirected.message,
                deduplicated: redirected.deduplicated,
              };
            } catch (redirectErr: any) {
              console.warn(
                "[ChatStore] Aviso ao redirecionar pedido do self-chat para conversa do cliente:",
                redirectErr?.message || redirectErr
              );
              return null;
            }
          }
        }
      }
    }

    // Em grupos WhatsApp, identifica visualmente o remetente no conteúdo salvo (sem alterar schema de chat_messages)
    // Ordem: pushName (fromMe=false) -> nome no fetchContactsMap pelo participant -> telefone real via participantAlt/participantPn/fetchGroupParticipantsMap (e seu nome no contactsMap) -> fallback
    if (isGroup && !fromMe) {
      const rawSenderPushName = String(msg.pushName || msg.verifiedName || "").trim();
      const rawParticipantAlt = String(msg.key?.participantAlt || msg.participantAlt || "").trim();
      const rawParticipantPn = String(msg.key?.participantPn || msg.participantPn || "").trim();
      const rawSenderPn = String(msg.key?.senderPn || msg.senderPn || "").trim();
      const rawParticipant = String(msg.key?.participant || msg.participant || "").trim();
      const rawSender = String(msg.sender || "").trim();

      let groupContactsMap: Map<string, EvolutionContactInfo> | null = inboundContactsMap;
      let groupLidPhoneMap: Map<string, string> | null = null;
      if (!isReadableContactLabel(rawSenderPushName, rawParticipant || rawParticipantAlt)) {
        const targetInstForLookup = instanceName || instanceNameFromDb;
        if (targetInstForLookup) {
          if (!groupContactsMap) {
            groupContactsMap = await this.getCachedWebhookContactsMap(targetInstForLookup, 2500);
          }
          groupLidPhoneMap = await evolutionApiService.fetchGroupParticipantsMap({
            instanceName: targetInstForLookup,
            groupJid: remoteJid,
            timeoutMs: 4000,
          });
        }
      }

      const groupSenderLabel = resolveGroupSenderLabel({
        pushName: rawSenderPushName,
        participantAlt: rawParticipantAlt,
        participantPn: rawParticipantPn,
        senderPn: rawSenderPn,
        participant: rawParticipant,
        sender: rawSender,
        contactsMap: groupContactsMap,
        groupLidPhoneMap,
      });
      const safeTextStr = typeof text === "string" ? text : String(text || "");
      const expectedPrefix = `[${groupSenderLabel}]:`;
      if (!safeTextStr.startsWith(expectedPrefix)) {
        text = `${expectedPrefix} ${safeTextStr}`.trim();
      }
    }

    console.log('[PAYLOAD EXTRAÍDO COM SUCESSO]:', { phone, isGroup, pushName, text: typeof text === 'string' ? text.slice(0, 60) : '', fromMe, instanceName });

    const now = new Date().toISOString();

    // Deterministic valid UUIDs for Supabase PK/FK compliance
    const contactId = stringToUuid(`contact_${phone}_${cleanStoreId}`);
    const convId = stringToUuid(`conv_${phone}_${cleanStoreId}`);
    const explicitMsgKey =
      (typeof msg.key?.id === "string" && msg.key.id.trim()) ||
      (typeof msg.message?.key?.id === "string" && msg.message.key.id.trim()) ||
      (typeof msg.id === "string" && !msg.id.startsWith("msg_") ? msg.id.trim() : "") ||
      null;
    const rawMsgKey = explicitMsgKey || `${Date.now()}`;
    const msgId = /^[0-9a-f-]{36}$/i.test(rawMsgKey) ? rawMsgKey : stringToUuid(`msg_${rawMsgKey}_${convId}`);

    // 1. Busca ou criação do contato (chat_contacts)
    let finalContactName = pushName;
    try {
      const { data: existingContact } = await supabaseAdmin
        .from("chat_contacts")
        .select("name")
        .eq("id", contactId)
        .maybeSingle();

      if (isGroup) {
        // Grupos: NUNCA sobrescreve nome do grupo com pushName do remetente.
        const currentStoredName = String(existingContact?.name || "").trim();
        const needsGroupSubjectLookup =
          !existingContact ||
          !currentStoredName ||
          currentStoredName === remoteJid ||
          currentStoredName === "Grupo WhatsApp";

        let resolvedGroupSubject: string | null = null;
        if (needsGroupSubjectLookup) {
          const targetInstForGroup = instanceName || instanceNameFromDb;
          if (targetInstForGroup) {
            try {
              const groupInfo = await evolutionApiService.fetchGroupInfo(targetInstForGroup, remoteJid, 3500);
              if (groupInfo?.subject && groupInfo.subject.trim()) {
                resolvedGroupSubject = groupInfo.subject.trim();
              }
            } catch (grpErr: any) {
              console.warn(`[ChatStore] Aviso não-bloqueante ao buscar subject do grupo ${remoteJid}:`, grpErr?.message || grpErr);
            }
          }
        }

        if (existingContact) {
          if (resolvedGroupSubject && needsGroupSubjectLookup) {
            finalContactName = resolvedGroupSubject;
            await supabaseAdmin.from("chat_contacts").update({
              name: finalContactName,
            }).eq("id", contactId);
          } else {
            finalContactName = currentStoredName || "Grupo WhatsApp";
          }
        } else {
          finalContactName = resolvedGroupSubject || "Grupo WhatsApp";
          await supabaseAdmin.from("chat_contacts").insert([{
            id: contactId,
            store_id: cleanStoreId,
            phone_number: phone,
            name: finalContactName,
            created_at: now
          }]);
        }
      } else if (existingContact) {
        // Atualização obrigatória de nomes provisórios em chat_contacts (vazio, numérico ou @lid) quando há nome legível real
        const existingStoredName = String(existingContact.name || "").trim();
        const existingNameIsPlaceholder = !isReadableContactLabel(existingStoredName, phone);

        // Para contatos @s.whatsapp.net salvos com nome vazio/numérico/@lid (inclusive fromMe), consulta cache da agenda (TTL 5 min)
        let effectiveReadableName = resolvedReadablePrivateName;
        if (!isUnresolvedLid && (existingNameIsPlaceholder || !effectiveReadableName)) {
          const targetInstForAgenda = instanceName || instanceNameFromDb;
          if (!inboundContactsMap && targetInstForAgenda) {
            inboundContactsMap = await this.getCachedWebhookContactsMap(targetInstForAgenda, 2500);
          }
          if (inboundContactsMap && inboundContactsMap.size > 0) {
            const agendaContact = lookupContactInMap(inboundContactsMap, [
              rawRemoteJid,
              remoteJid,
              `${phone}@s.whatsapp.net`,
              phone,
            ]);
            const agendaCandidate = String(agendaContact?.name || agendaContact?.pushName || "").trim();
            if (isReadableContactLabel(agendaCandidate, phone)) {
              effectiveReadableName = agendaCandidate;
            }
          }
        }

        const hasNewReadableName = Boolean(effectiveReadableName);

        if (hasNewReadableName && (existingNameIsPlaceholder || (!fromMe && Boolean(cleanMsgPushName)))) {
          finalContactName = effectiveReadableName;
          await supabaseAdmin.from("chat_contacts").update({
            name: finalContactName,
          }).eq("id", contactId);
        } else {
          finalContactName = existingStoredName || effectiveReadableName || phone;
        }
      } else {
        let effectiveNewContactName = resolvedReadablePrivateName;
        if (!isUnresolvedLid && !effectiveNewContactName) {
          const targetInstForAgenda = instanceName || instanceNameFromDb;
          if (!inboundContactsMap && targetInstForAgenda) {
            inboundContactsMap = await this.getCachedWebhookContactsMap(targetInstForAgenda, 2500);
          }
          if (inboundContactsMap && inboundContactsMap.size > 0) {
            const agendaContact = lookupContactInMap(inboundContactsMap, [
              rawRemoteJid,
              remoteJid,
              `${phone}@s.whatsapp.net`,
              phone,
            ]);
            const agendaCandidate = String(agendaContact?.name || agendaContact?.pushName || "").trim();
            if (isReadableContactLabel(agendaCandidate, phone)) {
              effectiveNewContactName = agendaCandidate;
            }
          }
        }
        finalContactName = effectiveNewContactName || phone;
        await supabaseAdmin.from("chat_contacts").insert([{
          id: contactId,
          store_id: cleanStoreId,
          phone_number: phone,
          name: finalContactName,
          created_at: now
        }]);
      }

      // Se um @lid foi resolvido para telefone real (55...), unifica eventual registro antigo salvo como @lid sem duplicar
      if (isRawLid && !isUnresolvedLid && rawRemoteJid !== phone) {
        await this.reconcileResolvedLidContact({
          cleanStoreId,
          rawLidJid: rawRemoteJid,
          realPhone: phone,
          realContactId: contactId,
          realConvId: convId,
          readableName: resolvedReadablePrivateName,
        });
      }
    } catch (error: any) {
      console.error('[ERRO CRITICO NO BACKGROUND]: Exceção ao buscar ou criar contato (chat_contacts)', error.message, error.stack);
    }
    
    const contact: ChatContact = {
      id: contactId,
      store_id: cleanStoreId,
      name: finalContactName,
      phone_number: phone,
      created_at: now
    };

    // 2. Obtenção do inbox_id e estado atual da conversa
    let resolvedInboxId: string | null = null;
    let convInfo: any = null;

    try {
      const { data, error } = await supabaseAdmin
        .from("chat_conversations")
        .select("*, contact:chat_contacts(*)")
        .eq("id", convId)
        .maybeSingle();
      
      if (error && error.code !== 'PGRST116') {
        console.error('[ERRO CRITICO NO BACKGROUND]: Erro ao consultar conversa existente', error.message, error);
      } else {
        convInfo = data;
      }
    } catch (error: any) {
      console.error('[ERRO CRITICO NO BACKGROUND]: Exceção ao buscar dados da conversa', error.message, error.stack);
    }

    // 1. Determina a caixa de entrada (inbox_id) baseada prioritariamente na instância do WhatsApp que recebeu a mensagem
    if (instanceName) {
      try {
        const { data: inst } = await supabaseAdmin
          .from("whatsapp_instances")
          .select("id, instance_name")
          .eq("instance_name", instanceName)
          .maybeSingle();
          
        if (inst) {
          const orFilters: string[] = [];
          if (isValidUuid(inst.id)) orFilters.push(`whatsapp_instance_id.eq.${inst.id}`);
          if (inst.instance_name && isValidUuid(inst.instance_name)) {
            orFilters.push(`whatsapp_instance_id.eq.${inst.instance_name}`);
          }
          if (orFilters.length > 0) {
            const { data: inbox } = await supabaseAdmin
              .from("inboxes")
              .select("id")
              .or(orFilters.join(","))
              .maybeSingle();

            if (isValidUuid(inbox?.id)) {
              resolvedInboxId = inbox.id;
              console.log(`[ChatStore] Mensagem recebida na instância ${instanceName} vinculada à caixa ${resolvedInboxId}`);
            }
          }
        }

        if (!isValidUuid(resolvedInboxId)) {
          // Fallback em memória/arquivo apenas para inboxes com UUID válido
          const inboxes = await inboxStore.getInboxes(storeId);
          const matched = inboxes.find(i =>
            isValidUuid(i.id) && (
              i.whatsapp_instance_id === instanceName ||
              (inst?.id && i.whatsapp_instance_id === inst.id) ||
              i.id.toLowerCase().includes(instanceName.replace(/^inbox_/, '').toLowerCase())
            )
          );
          if (matched && isValidUuid(matched.id)) {
            resolvedInboxId = matched.id;
          }
        }
      } catch (routingErr: any) {
        console.warn("[ChatStore] Erro ao rotear mensagem por instanceName:", routingErr.message);
      }
    }

    if (!isValidUuid(resolvedInboxId) && isValidUuid(convInfo?.inbox_id)) {
      resolvedInboxId = convInfo.inbox_id;
    }

    if (!isValidUuid(resolvedInboxId)) {
      resolvedInboxId = null;
      try {
        const candidateStoreIds = Array.from(new Set([storeId, cleanStoreId].filter(Boolean)));
        const { data: firstInbox, error: fetchInboxError } = await supabaseAdmin
          .from("inboxes")
          .select("id")
          .in("store_id", candidateStoreIds)
          .order("created_at", { ascending: true })
          .limit(1)
          .maybeSingle();

        if (fetchInboxError && fetchInboxError.code !== 'PGRST116') {
          console.error('[ERRO CRITICO NO BACKGROUND]: Erro na obtenção do inbox_id da loja', fetchInboxError.message, fetchInboxError);
        }

        if (isValidUuid(firstInbox?.id)) {
          resolvedInboxId = firstInbox.id;
        } else {
          // Cria automaticamente a caixa de entrada principal com UUID válido (crypto.randomUUID)
          const generatedInboxUuid = crypto.randomUUID();
          const { data: createdInbox, error: insertInboxError } = await supabaseAdmin
            .from("inboxes")
            .insert([{
              id: generatedInboxUuid,
              store_id: cleanStoreId || storeId,
              name: "Caixa de Entrada Principal",
              description: "Caixa de entrada principal da loja"
            }])
            .select("id")
            .maybeSingle();

          if (insertInboxError) {
            console.error('[ERRO CRITICO NO BACKGROUND]: Erro ao criar caixa de entrada padrão (inbox_id)', insertInboxError.message, insertInboxError);
            resolvedInboxId = null;
          } else if (isValidUuid(createdInbox?.id)) {
            resolvedInboxId = createdInbox.id;
          } else {
            resolvedInboxId = isValidUuid(generatedInboxUuid) ? generatedInboxUuid : null;
          }
        }
      } catch (error: any) {
        console.error('[ERRO CRITICO NO BACKGROUND]: Exceção na obtenção do inbox_id', error.message, error.stack);
        resolvedInboxId = null;
      }
    }

    // Garantia final: inbox_id sempre será um UUID válido ou null
    if (!isValidUuid(resolvedInboxId)) {
      resolvedInboxId = null;
    }

    const currentUnreadCount = convInfo?.unread_count || 0;

    // 0. CLASSIFICAÇÃO DE MENSAGEM AUTOMÁTICA vs ECO DO BOT FARMAFLOW vs OPERADOR HUMANO:
    // - isConfirmedBotEcho: ID registrado pelo próprio bot do FarmaFlow ou já salvo como BOT/SYSTEM no banco.
    // - isWhatsAppBusinessAuto: mensagem automática enviada pelo aparelho WhatsApp Business da farmácia
    //   (saudação automática, mensagem de ausência, link da loja) que NÃO foi inserida pelo backend do FarmaFlow.
    // IMPORTANTE: Mensagens automáticas do WhatsApp Business SEMPRE devem ser persistidas em chat_messages
    // (com sender_type = "BOT") para aparecer na timeline, sem zerar unread_count nem mascarar SLA humano.
    let isConfirmedBotEcho = false;
    let isWhatsAppBusinessAuto = false;
    if (fromMe) {
      const isRegisteredId = Boolean(
        (rawMsgKey && botSentMessageIds.has(rawMsgKey)) ||
        (msg.key?.id && botSentMessageIds.has(msg.key.id))
      );
      if (isRegisteredId) {
        isConfirmedBotEcho = true;
      } else {
        try {
          const botLookupOr =
            !detectedMissingChatMessageCols.has("remote_id") && rawMsgKey
              ? `id.eq.${msgId},remote_id.eq.${rawMsgKey}`
              : `id.eq.${msgId}`;
          const { data: existingBotMsg, error: botLookupErr } = await supabaseAdmin
            .from("chat_messages")
            .select("id, sender_type")
            .or(botLookupOr)
            .eq("conversation_id", convId)
            .maybeSingle();

          if (botLookupErr && extractMissingColumnFromPgError(botLookupErr)) {
            detectedMissingChatMessageCols.add("remote_id");
          } else if (existingBotMsg && (existingBotMsg.sender_type === "BOT" || existingBotMsg.sender_type === "SYSTEM")) {
            isConfirmedBotEcho = true;
          }
        } catch (_) {}

        if (!isConfirmedBotEcho) {
          const matchesHeuristicBotOrBusiness =
            isBotSentOrEcho(rawMsgKey, text, convId, phone) ||
            isBotSentOrEcho(msg.key?.id, text, convId, phone) ||
            isWhatsAppBusinessAutoMessage(text);
          if (matchesHeuristicBotOrBusiness) {
            isWhatsAppBusinessAuto = true;
          }
        }
      }

      if (isConfirmedBotEcho) {
        console.log(`[ChatStore] 🤖 [BLINDAGEM ANTI-ECO] Mensagem fromMe confirmada como eco do BOT FarmaFlow: "${typeof text === 'string' ? text.slice(0, 50) : ''}"`);
      } else if (isWhatsAppBusinessAuto) {
        console.log(`[ChatStore] 📲 [WHATSAPP BUSINESS AUTO] Mensagem automática do aparelho detectada (será persistida na timeline sem mascarar SLA): "${typeof text === 'string' ? text.slice(0, 50) : ''}"`);
      }
    }

    const isAutomaticOutbound = isConfirmedBotEcho || isWhatsAppBusinessAuto;
    const isBotEcho = isConfirmedBotEcho;

    // Preserva unread_count quando a saída é automática (WhatsApp Business ou BOT) para não esconder cliente aguardando humano
    const newUnreadCount = !fromMe
      ? currentUnreadCount + 1
      : (isAutomaticOutbound ? currentUnreadCount : 0);

    // 1. PRESERVAÇÃO E REABERTURA DE ESTÁGIO:
    // Verifica se a conversa anterior existia e estava finalizada/fechada.
    const isPreviouslyClosed = Boolean(convInfo && (
      convInfo.status === 'CLOSED' || 
      convInfo.status === 'closed' || 
      convInfo.status === 'finalizado' || 
      convInfo.status === 'finalizada' || 
      convInfo.status === 'RESOLVED' || 
      convInfo.status === 'resolved' ||
      convInfo.kanban_stage === 'finalizado' || 
      convInfo.kanban_stage === 'finalizada' || 
      convInfo.kanban_stage === 'fechado' || 
      convInfo.kanban_stage === 'resolvido' ||
      convInfo.stage === 'finalizado' ||
      convInfo.stage === 'finalizada'
    ));

    // Preserva a caixa de entrada já atribuída quando a conversa ainda está aberta (ex: transferida pela IA Orquestradora ou manualmente para outro atendente)
    const effectiveInboxId: string | null =
      (!isPreviouslyClosed && isValidUuid(convInfo?.inbox_id))
        ? convInfo.inbox_id.trim()
        : (resolvedInboxId || (isValidUuid(convInfo?.inbox_id) ? convInfo.inbox_id.trim() : null));

    const isWaitingRouting = Boolean(!isPreviouslyClosed && convInfo?.status === "waiting_routing");

    // Se a última mensagem foi há mais de 2 horas ou saudação nova, consideramos uma nova sessão de atendimento da IA
    // Só permite reativação automática por saudação se a última mensagem tiver mais de 12 horas de inatividade (12 * 60 * 60 * 1000)
    // E NUNCA sobrescreve uma conversa aberta já em atendimento humano ou aguardando na fila
    const lastMsgTime = convInfo?.last_message_at ? new Date(convInfo.last_message_at).getTime() : 0;
    const isGreetingText = /^(boa\s+noite|bom\s+dia|boa\s+tarde|ol[aá]|oi|oii|oiii|hello|hey|opa)\b/i.test(String(text || "").trim());

    const alreadyInHumanMode = Boolean(
      convInfo && !isWaitingRouting && (
        convInfo.is_bot_active === false ||
        convInfo.is_human_controlled === true ||
        convInfo.kanban_stage === "em_atendimento" ||
        convInfo.status === "human" ||
        convInfo.status === "human_takeover" ||
        Boolean(convInfo.assigned_user_id)
      )
    );

    const isNewSessionAfterInactivity =
      !fromMe &&
      !alreadyInHumanMode &&
      !isWaitingRouting &&
      lastMsgTime > 0 &&
      (Date.now() - lastMsgTime > 12 * 60 * 60 * 1000) &&
      isGreetingText;

    let finalStage = convInfo
      ? (isWaitingRouting
          ? (convInfo.kanban_stage || "novos_triagem")
          : (alreadyInHumanMode ? "em_atendimento" : (convInfo.kanban_stage || convInfo.stage || resolveConversationKanbanStage(convInfo))))
      : (fromMe ? (isWhatsAppBusinessAuto ? "novos_triagem" : (isBotEcho ? "ia_atendendo" : "em_atendimento")) : "ia_atendendo");
    let isBotActive = convInfo
      ? (isWaitingRouting ? false : (alreadyInHumanMode ? false : (convInfo.is_bot_active ?? (finalStage === "ia_atendendo"))))
      : (!fromMe || isBotEcho);
    let isHuman = convInfo
      ? (isWaitingRouting ? false : (alreadyInHumanMode ? true : (convInfo.is_human_controlled ?? (finalStage === "em_atendimento" || Boolean(convInfo.assigned_user_id)))))
      : (fromMe && !isAutomaticOutbound);
    let finalStatus = convInfo
      ? (isWaitingRouting ? "waiting_routing" : (alreadyInHumanMode ? (convInfo.status === "human" || convInfo.status === "human_takeover" ? convInfo.status : "human") : (convInfo.status || (isBotActive ? "bot" : (isHuman ? "human" : "OPEN")))))
      : (fromMe ? (isWhatsAppBusinessAuto ? "OPEN" : (isBotEcho ? "bot" : "human")) : "bot");

    if (fromMe && isBotEcho && !alreadyInHumanMode) {
      isHuman = false;
      isBotActive = true;
      finalStage = "ia_atendendo";
      finalStatus = "bot";
    }

    // 2. DETECÇÃO AUTOMÁTICA DE PEDIDO DA WEBLOJA / LOJA ONLINE
    const orderCheck = !fromMe ? isWeblojaOrderMessage(text) : { isOrder: false };
    let isWeblojaOrder = Boolean(orderCheck.isOrder);

    if (isWeblojaOrder) {
      console.log(`[ChatStore] 🛒 [PEDIDO WEBLOJA DETECTADO] Mensagem recebida de ${remoteJid} é um pedido finalizado da Loja Online FarmaFlow (Pedido: ${orderCheck.orderId || 'N/A'}). Movendo automaticamente para "saiu_entrega" (Em Separação / Delivery) e desativando a IA.`);
      finalStage = "saiu_entrega";
      finalStatus = "em_separacao";
      isBotActive = false;
      isHuman = true;
    }

    // Reabertura Automática de Conversas Finalizadas quando o cliente envia nova mensagem (se não for pedido da webloja)
    let wasReopened = false;
    if (!fromMe && isPreviouslyClosed && !isWeblojaOrder) {
      console.log(`[ChatStore] 🔄 [REABERTURA AUTOMÁTICA] Conversa ${convId} estava finalizada. Reabrindo ticket para "novos_triagem" no Kanban.`);
      wasReopened = true;
      finalStage = "novos_triagem";
      finalStatus = "OPEN";
      isBotActive = true;
      isHuman = false;
    }

    if (fromMe && isBotEcho) {
      // Se for eco confirmado do BOT FarmaFlow: se a conversa já foi transferida para humano (alreadyInHumanMode), preserva em_atendimento!
      if (alreadyInHumanMode) {
        isHuman = true;
        isBotActive = false;
        finalStage = "em_atendimento";
        finalStatus = convInfo?.status === "human" || convInfo?.status === "human_takeover" ? convInfo.status : "human";
      } else {
        isHuman = false;
        isBotActive = true;
        finalStage = convInfo?.kanban_stage || convInfo?.stage || "ia_atendendo";
        finalStatus = convInfo?.status || "bot";
      }
    } else if (fromMe && isWhatsAppBusinessAuto) {
      // Saudação/ausência automática do aparelho WhatsApp Business:
      // NÃO promove para atendimento humano nem força bot; preserva exatamente o estado atual da conversa (ex.: Aguardando / OPEN / waiting_routing).
      if (convInfo) {
        isHuman = Boolean(convInfo.is_human_controlled);
        isBotActive = Boolean(convInfo.is_bot_active);
        finalStage = convInfo.kanban_stage || convInfo.stage || resolveConversationKanbanStage(convInfo);
        finalStatus = convInfo.status || "OPEN";
      } else {
        isHuman = false;
        isBotActive = false;
        finalStage = "novos_triagem";
        finalStatus = "OPEN";
      }
    } else if (fromMe && !isAutomaticOutbound && (!convInfo || convInfo.is_bot_active === false || Boolean(convInfo.assigned_user_id))) {
      // Mensagem enviada manualmente por operador humano no WhatsApp
      isHuman = true;
      isBotActive = false;
      finalStage = "em_atendimento";
      finalStatus = "human";
    }

    if (isNewSessionAfterInactivity && !isWeblojaOrder && !fromMe) {
      console.log(`[ChatStore] ⏰ Nova sessão iniciada por saudação após >12h de inatividade na conversa ${convId}. Reativando IA e reiniciando contador.`);
      isHuman = false;
      isBotActive = true;
      finalStage = "ia_atendendo";
      finalStatus = "bot";
    }

    // Trava absoluta para grupos (@g.us): atendimento 100% manual, nunca ativa bot nem fluxo de pedido Webloja
    if (isGroup) {
      isWeblojaOrder = false;
      isBotActive = false;
      isHuman = true;
      finalStage = "em_atendimento";
      finalStatus = "human";
    }

    const conv: ChatConversation = {
      id: convId,
      store_id: storeId,
      contact_id: contactId,
      inbox_id: effectiveInboxId,
      status: finalStatus,
      is_human_controlled: isHuman,
      is_bot_active: isBotActive,
      kanban_stage: finalStage,
      stage: finalStage,
      bot_interaction_count: (wasReopened || isWeblojaOrder || isNewSessionAfterInactivity) ? 0 : (convInfo?.bot_interaction_count || 0),
      bot_handoff_reason: isGroup ? "GROUP_MANUAL_ONLY" : (isWeblojaOrder ? "WEBLOJA_ORDER_RECEIVED" : ((fromMe && !isAutomaticOutbound && isHuman) ? "HUMAN_OPERATOR_MESSAGE" : (wasReopened ? null : (convInfo?.bot_handoff_reason || null)))),
      bot_handoff_at: (isWeblojaOrder || (fromMe && !isAutomaticOutbound && isHuman)) ? now : (wasReopened ? null : (convInfo?.bot_handoff_at || null)),
      assigned_user_id: wasReopened ? null : (isHuman ? (convInfo?.assigned_user_id || null) : (convInfo?.assigned_user_id || null)),
      last_message_at: now,
      last_message_content: text,
      unread_count: newUnreadCount,
      contact: contact,
      created_at: convInfo?.created_at || now,
      updated_at: now
    };
    (conv as any)._was_reopened = wasReopened;
    (conv as any)._is_webloja_order = isWeblojaOrder;
    (conv as any)._order_id = orderCheck.orderId;
    (conv as any)._is_whatsapp_business_auto = isWhatsAppBusinessAuto;
    (conv as any)._is_confirmed_bot_echo = isConfirmedBotEcho;

    // 3A. Garante que conversa nova exista antes de gravar chat_messages (FK obrigatória)
    if (!convInfo) {
      try {
        const convInsertData: any = {
          id: convId,
          store_id: storeId,
          contact_id: contactId,
          inbox_id: effectiveInboxId,
          last_message_at: now,
          last_message_content: text,
          unread_count: newUnreadCount,
          updated_at: now,
          created_at: now,
          is_bot_active: isGroup ? false : (isWeblojaOrder ? false : (fromMe ? isBotEcho : true)),
          is_human_controlled: isGroup ? true : (isWeblojaOrder ? true : (fromMe ? !isAutomaticOutbound : false)),
          status: isGroup ? "human" : (isWeblojaOrder ? "em_separacao" : (fromMe ? (isWhatsAppBusinessAuto ? "OPEN" : (isBotEcho ? "bot" : "human_takeover")) : "bot")),
          kanban_stage: isGroup ? "em_atendimento" : (isWeblojaOrder ? "saiu_entrega" : (fromMe ? (isWhatsAppBusinessAuto ? "novos_triagem" : (isBotEcho ? "ia_atendendo" : "em_atendimento")) : "ia_atendendo")),
          stage: isGroup ? "em_atendimento" : (isWeblojaOrder ? "saiu_entrega" : (fromMe ? (isWhatsAppBusinessAuto ? "novos_triagem" : (isBotEcho ? "ia_atendendo" : "em_atendimento")) : "ia_atendendo")),
          bot_interaction_count: 0,
          bot_handoff_reason: isGroup ? "GROUP_MANUAL_ONLY" : (isWeblojaOrder ? "WEBLOJA_ORDER_RECEIVED" : (fromMe && !isAutomaticOutbound ? "HUMAN_OPERATOR_MESSAGE" : null)),
          bot_handoff_at: (isWeblojaOrder || (fromMe && !isAutomaticOutbound)) ? now : null
        };

        const sanitizedInsert = sanitizeChatConversationPayload(convInsertData);
        const { error: convInsertErr } = await supabaseAdmin
          .from("chat_conversations")
          .insert([sanitizedInsert]);

        if (convInsertErr) {
          console.error('[ERRO CRITICO NO BACKGROUND]: Erro na criação da nova conversa (chat_conversations)', convInsertErr.message, convInsertErr);
        }
      } catch (error: any) {
        console.error('[ERRO CRITICO NO BACKGROUND]: Exceção na criação da nova conversa (chat_conversations)', error.message, error.stack);
      }
    }

    // 4. Deduplicação e Inserção da mensagem (chat_messages)
    const senderType = fromMe ? (isAutomaticOutbound ? "BOT" : "USER") : "CUSTOMER";

    // 4.1 Primeiro: deduplicação obrigatória por remote_id (data.key.id) ou id determinístico
    let existingMessageRow: any = null;
    if (explicitMsgKey) {
      existingMessageRow = await this.findExistingMessageByRemoteId(convId, explicitMsgKey, msgId);
    }

    // 4.2 Segundo: proteção contra race condition para eventos fromMe (send.message / messages.upsert)
    if (!existingMessageRow && fromMe) {
      const recentUnlinked = await this.findRecentUnlinkedOutboundMessage(convId, text, extractedMediaType);
      if (recentUnlinked) {
        const keyToLink = explicitMsgKey || rawMsgKey;
        rememberRemoteKeyMapping(convId, keyToLink, recentUnlinked.id);
        const updateFields: Record<string, any> = {
          remote_id: keyToLink,
          message_ack: "SENT"
        };
        if (extractedMediaUrl && !recentUnlinked.media_url) {
          updateFields.media_url = extractedMediaUrl;
        }
        await this.safeUpdateChatMessage(recentUnlinked.id, updateFields);
        existingMessageRow = { ...recentUnlinked, ...updateFields };
        console.log(`[ChatStore] 🛡️ Race-condition evitada: webhook fromMe vinculado à mensagem recente (${recentUnlinked.id}) com remote_id=${keyToLink}`);
      } else {
        // Verifica também se addMessage está em voo neste exato milissegundo aguardando a Evolution API
        const inFlight = findMatchingInFlightOutboundSend(convId, text, extractedMediaType);
        if (inFlight) {
          const keyToClaim = explicitMsgKey || rawMsgKey;
          if (inFlight.claimedRemoteId && inFlight.claimedRemoteId === keyToClaim && inFlight.persistedMsgId) {
            existingMessageRow = await this.findExistingMessageByRemoteId(convId, keyToClaim, inFlight.persistedMsgId);
          } else if (!inFlight.claimedRemoteId) {
            inFlight.claimedRemoteId = keyToClaim;
            inFlight.persistedMsgId = msgId;
            rememberRemoteKeyMapping(convId, keyToClaim, msgId);
            console.log(`[ChatStore] 🛡️ Webhook chegou antes do retorno HTTP do addMessage: reivindicando envio em voo (id=${msgId}, remote_id=${keyToClaim}).`);
          }
        }
      }
    }

    const applyConversationUpdateIfExisting = async () => {
      if (!convInfo) return;
      try {
        const convUpdateData: any = {
          last_message_at: now,
          last_message_content: text,
          unread_count: newUnreadCount,
          updated_at: now
        };

        if (wasReopened && resolvedInboxId) {
          convUpdateData.inbox_id = resolvedInboxId;
        } else if (effectiveInboxId && !convInfo.inbox_id) {
          convUpdateData.inbox_id = effectiveInboxId;
        }

        if (isGroup) {
          convUpdateData.is_bot_active = false;
          convUpdateData.is_human_controlled = true;
          convUpdateData.status = "human";
          convUpdateData.kanban_stage = "em_atendimento";
          convUpdateData.stage = "em_atendimento";
          if (wasReopened) {
            convUpdateData.assigned_user_id = null;
          }
        } else if (isWeblojaOrder) {
          convUpdateData.kanban_stage = "saiu_entrega";
          convUpdateData.stage = "saiu_entrega";
          convUpdateData.status = "em_separacao";
          convUpdateData.is_bot_active = false;
          convUpdateData.is_human_controlled = true;
          convUpdateData.bot_handoff_reason = "WEBLOJA_ORDER_RECEIVED";
          convUpdateData.bot_handoff_at = now;
        } else if (wasReopened) {
          convUpdateData.kanban_stage = "novos_triagem";
          convUpdateData.stage = "novos_triagem";
          convUpdateData.status = "OPEN";
          convUpdateData.is_bot_active = true;
          convUpdateData.is_human_controlled = false;
          convUpdateData.assigned_user_id = null;
          convUpdateData.bot_handoff_reason = null;
          convUpdateData.bot_interaction_count = 0;
        } else if (isWaitingRouting) {
          convUpdateData.status = "waiting_routing";
          convUpdateData.is_bot_active = false;
          convUpdateData.is_human_controlled = false;
        } else if (isNewSessionAfterInactivity) {
          convUpdateData.kanban_stage = "ia_atendendo";
          convUpdateData.stage = "ia_atendendo";
          convUpdateData.status = "bot";
          convUpdateData.is_bot_active = true;
          convUpdateData.is_human_controlled = false;
          convUpdateData.assigned_user_id = null;
          convUpdateData.bot_handoff_reason = null;
          convUpdateData.bot_interaction_count = 0;
        } else if (fromMe && isBotEcho) {
          if (alreadyInHumanMode) {
            convUpdateData.is_bot_active = false;
            convUpdateData.is_human_controlled = true;
            convUpdateData.status = convInfo.status === "human" || convInfo.status === "human_takeover" ? convInfo.status : "human";
            convUpdateData.kanban_stage = "em_atendimento";
            convUpdateData.stage = "em_atendimento";
          } else {
            convUpdateData.is_bot_active = true;
            convUpdateData.is_human_controlled = false;
            convUpdateData.status = "bot";
            convUpdateData.kanban_stage = "ia_atendendo";
            convUpdateData.stage = "ia_atendendo";
          }
        } else if (fromMe && isWhatsAppBusinessAuto) {
          // Mensagem automática do WhatsApp Business: atualiza apenas preview/horário mantendo fila, status e SLA intactos
        } else if (fromMe && !isAutomaticOutbound && convInfo.is_human_controlled === true) {
          convUpdateData.is_human_controlled = true;
          convUpdateData.is_bot_active = false;
          convUpdateData.status = "human";
          convUpdateData.kanban_stage = "em_atendimento";
          convUpdateData.stage = "em_atendimento";
          convUpdateData.bot_handoff_reason = "HUMAN_OPERATOR_MESSAGE";
          convUpdateData.bot_handoff_at = now;
        }

        const sanitizedUpdate = sanitizeChatConversationPayload(convUpdateData);
        const { error } = await supabaseAdmin
          .from("chat_conversations")
          .update(sanitizedUpdate)
          .eq("id", convId);

        if (error) {
          console.error('[ERRO CRITICO NO BACKGROUND]: Erro ao atualizar conversa existente (chat_conversations)', error.message, error);
        }
      } catch (error: any) {
        console.error('[ERRO CRITICO NO BACKGROUND]: Exceção ao atualizar conversa existente (chat_conversations)', error.message, error.stack);
      }
    };

    if (existingMessageRow) {
      const formattedExisting = this.formatDbMessageRow(existingMessageRow);
      rememberRemoteKeyMapping(convId, explicitMsgKey || rawMsgKey, existingMessageRow.id);
      if (explicitMsgKey && !existingMessageRow.remote_id) {
        await this.safeUpdateChatMessage(existingMessageRow.id, { remote_id: explicitMsgKey, message_ack: "SENT" });
        formattedExisting.remote_id = explicitMsgKey;
      }

      const memIdx = this.messages.findIndex(
        (m) => m.id === formattedExisting.id || (formattedExisting.remote_id && m.remote_id === formattedExisting.remote_id)
      );
      if (memIdx >= 0) {
        this.messages[memIdx] = { ...this.messages[memIdx], ...formattedExisting };
      } else {
        this.messages.push(formattedExisting);
      }

      const existingConvIdx = this.conversations.findIndex(c => c.id === convId);
      if (existingConvIdx >= 0) {
        this.conversations[existingConvIdx] = conv;
      } else {
        this.conversations.push(conv);
      }

      console.log(`[ChatStore] ✅ Mensagem deduplicada no webhook (id=${formattedExisting.id}, remote_id=${formattedExisting.remote_id || explicitMsgKey}). Nenhuma linha duplicada inserida.`);
      return { conversation: conv, message: formattedExisting, deduplicated: true };
    }

    // Se for mídia (imagem, áudio, vídeo, documento, figurinha) e não tiver uma Data URI válida ou URL pública consumível
    const hasValidDirectMedia = isValidDirectMedia(extractedMediaUrl);
    if ((extractedMediaType === "image" || extractedMediaType === "audio" || extractedMediaType === "video" || extractedMediaType === "document" || extractedMediaType === "sticker") && !hasValidDirectMedia) {
      const targetInst = instanceName || instanceNameFromDb;
      if (targetInst) {
        try {
          console.log(`[ChatStore] ⏳ Baixando mídia (${extractedMediaType}) em Base64 via Evolution API (instância: ${targetInst})...`);
          const fetchedMedia = await evolutionApiService.getBase64FromMediaMessage(targetInst, msg);
          if (fetchedMedia) {
            extractedMediaUrl = fetchedMedia;
            console.log(`[ChatStore] ✅ Mídia (${extractedMediaType}) convertida com sucesso para Data URI (tamanho: ${extractedMediaUrl.length} chars)!`);
          } else {
            console.warn(`[ChatStore] ⚠️ Evolution API não retornou base64 para mídia (${extractedMediaType}).`);
          }
        } catch (mediaErr: any) {
          console.warn("[ChatStore] Aviso ao buscar mídia na Evolution API:", mediaErr.message);
        }
      }
      // Fallback garantido para viewOnce/ephemeral/productMessage com miniatura embutida
      if (!extractedMediaUrl && fallbackInlineThumb && (extractedMediaType === "image" || extractedMediaType === "sticker")) {
        extractedMediaUrl = fallbackInlineThumb;
      }
    }

    // Alta resolução com cache por stanzaId para respostas a Status ou imagem citada (timeout curto 4s, mantendo thumbnail garantido)
    if (extractedQuoted && unwrappedQuotedMsg && (extractedQuoted.quotedType === "image" || extractedQuoted.quotedType === "product")) {
      const targetInstForQuoted = instanceName || instanceNameFromDb;
      try {
        const highResUrl = await this.resolveHighResQuotedImage({
          storeId: cleanStoreId || storeId,
          instanceName: targetInstForQuoted,
          quoted: extractedQuoted,
          unwrappedQuotedMsg,
          conversationRemoteJid: remoteJid,
        });
        if (highResUrl) {
          extractedQuoted.quotedImageUrl = highResUrl;
        }
      } catch (quotedErr: any) {
        console.warn("[ChatStore] Aviso ao resolver imagem citada em alta resolução (usando thumbnail):", quotedErr?.message || quotedErr);
      }
    }

    const messageSource = fromMe
      ? (isWhatsAppBusinessAuto ? "whatsapp_business_auto" : (isConfirmedBotEcho ? "bot" : "whatsapp_device"))
      : undefined;
    const messageMetadata =
      extractedQuoted || messageSource
        ? {
            ...(extractedQuoted ? { quoted: extractedQuoted } : {}),
            ...(messageSource ? { source: messageSource } : {}),
          }
        : undefined;

    const newMsg: ChatMessage = {
      id: msgId,
      conversation_id: convId,
      sender_type: senderType,
      content: text,
      media_url: extractedMediaUrl,
      media_type: extractedMediaType,
      mediaUrl: extractedMediaUrl,
      mediaType: extractedMediaType,
      type: extractedMediaType,
      remote_id: explicitMsgKey || rawMsgKey,
      message_ack: fromMe ? "SENT" : undefined,
      reaction: null,
      reactions: [],
      is_private: false,
      ...(extractedQuoted ? { quoted: extractedQuoted } : {}),
      ...(messageMetadata ? { metadata: messageMetadata } : {}),
      created_at: now
    };

    // SEMPRE persiste em chat_messages quando !existingMessageRow (mesmo se for mensagem automática do WhatsApp Business
    // ou mensagem do bot ainda não persistida). Ecos reais de mensagens já gravadas pelo FarmaFlow são deduplicados antes
    // por remote_id (passo 4.1), conteúdo recente sem remote_id (passo 4.2), in-flight claim ou constraint unique abaixo.
    let insertedAsDuplicate = false;
    let messagePersisted = false;
    const msgInsertData: Record<string, any> = {
      id: msgId,
      conversation_id: convId,
      sender_type: senderType,
      content: text,
      media_url: extractedMediaUrl || null,
      media_type: extractedMediaType || "text",
      remote_id: explicitMsgKey || rawMsgKey,
      message_ack: fromMe ? "SENT" : undefined,
      is_private: false,
      ...(messageMetadata ? { metadata: messageMetadata } : {}),
      created_at: now
    };

    const insertRes = await this.safeInsertChatMessage(msgInsertData);
    if (insertRes.duplicate) {
      insertedAsDuplicate = true;
      messagePersisted = true;
      const dupRow = await this.findExistingMessageByRemoteId(convId, explicitMsgKey || rawMsgKey, msgId);
      if (dupRow) {
        Object.assign(newMsg, this.formatDbMessageRow(dupRow));
      }
    } else if (insertRes.inserted) {
      messagePersisted = true;
      rememberRemoteKeyMapping(convId, explicitMsgKey || rawMsgKey, newMsg.id);
    } else {
      console.error(
        `[ChatStore] ❌ ERRO CRÍTICO NO WEBHOOK: Mensagem NÃO foi persistida em chat_messages (conv=${convId}, sender=${senderType}). chat_conversations não será atualizada para evitar divergência.`,
        insertRes.error
      );
    }

    if (messagePersisted) {
      await applyConversationUpdateIfExisting();

      const memMsgIdx = this.messages.findIndex(
        (m) => m.id === newMsg.id || (newMsg.remote_id && m.remote_id === newMsg.remote_id)
      );
      if (memMsgIdx >= 0) {
        this.messages[memMsgIdx] = { ...this.messages[memMsgIdx], ...newMsg };
      } else {
        this.messages.push(newMsg);
      }
    }

    // Atualiza cache em memória local apenas para fallback / dev (sem duplicar)
    if (!this.contacts.find(c => c.id === contactId)) this.contacts.push(contact);

    const existingConvIdx = this.conversations.findIndex(c => c.id === convId);
    if (existingConvIdx >= 0) {
      this.conversations[existingConvIdx] = conv;
    } else {
      this.conversations.push(conv);
    }

    return {
      conversation: conv,
      message: newMsg,
      deduplicated: insertedAsDuplicate,
      ...(messagePersisted ? {} : { persistError: "MESSAGE_NOT_PERSISTED" })
    };
  }

  /**
   * Atualiza ou cria o nome (subject) de um grupo WhatsApp (@g.us) em chat_contacts
   * ao receber eventos GROUPS_UPSERT / GROUPS_UPDATE da Evolution API.
   */
  public async upsertGroupSubject(
    storeId: string,
    groupJid: string,
    subject: string
  ): Promise<boolean> {
    try {
      const cleanStoreId = typeof storeId === "string" ? storeId.trim().replace(/^store_/, "") : "";
      const cleanJid = String(groupJid || "").trim();
      const cleanSubject = String(subject || "").trim();
      if (!cleanStoreId || !cleanJid.endsWith("@g.us") || !cleanSubject) {
        return false;
      }

      const contactId = stringToUuid(`contact_${cleanJid}_${cleanStoreId}`);
      const now = new Date().toISOString();

      const { data: existingContact } = await supabaseAdmin
        .from("chat_contacts")
        .select("id, name")
        .eq("id", contactId)
        .maybeSingle();

      if (existingContact) {
        if (String(existingContact.name || "").trim() !== cleanSubject) {
          await supabaseAdmin
            .from("chat_contacts")
            .update({ name: cleanSubject })
            .eq("id", contactId);
        }
      } else {
        const { data: byPhone } = await supabaseAdmin
          .from("chat_contacts")
          .select("id, name")
          .eq("store_id", cleanStoreId)
          .eq("phone_number", cleanJid)
          .limit(1)
          .maybeSingle();

        if (byPhone?.id) {
          if (String(byPhone.name || "").trim() !== cleanSubject) {
            await supabaseAdmin
              .from("chat_contacts")
              .update({ name: cleanSubject })
              .eq("id", byPhone.id);
          }
        } else {
          await supabaseAdmin.from("chat_contacts").insert([{
            id: contactId,
            store_id: cleanStoreId,
            phone_number: cleanJid,
            name: cleanSubject,
            created_at: now,
          }]);
        }
      }

      const memContact = this.contacts.find(
        (c) => c.id === contactId || (c.store_id === cleanStoreId && c.phone_number === cleanJid)
      );
      if (memContact) {
        memContact.name = cleanSubject;
      }
      for (const conv of this.conversations) {
        if (conv.contact && (conv.contact.id === contactId || conv.contact.phone_number === cleanJid)) {
          conv.contact.name = cleanSubject;
        }
      }

      return true;
    } catch (err: any) {
      console.warn(`[ChatStore] Aviso não-bloqueante em upsertGroupSubject (${groupJid}):`, err?.message || err);
      return false;
    }
  }

  /**
   * Processa evento ou payload de reação (messages.reaction ou reactionMessage)
   */
  public async processMessageReaction(
    storeId: string,
    rawPayload: any,
    instanceName?: string
  ): Promise<{ message: ChatMessage | null; conversationId: string | null } | null> {
    if (!rawPayload) return null;

    const cleanStoreId = typeof storeId === 'string' ? storeId.trim().replace(/^store_/, '') : (storeId || 'default');

    // Extração flexível para suportar múltiplos formatos da Evolution API v1, v2 e Baileys
    const reactionObj = rawPayload.reaction || 
                        rawPayload.message?.reactionMessage || 
                        rawPayload.reactionMessage || 
                        rawPayload.data?.reaction || 
                        rawPayload.data?.message?.reactionMessage || 
                        rawPayload;

    const targetKey = reactionObj?.key || rawPayload.key || {};
    const targetMsgKeyId = targetKey.id || reactionObj?.id || rawPayload.id || rawPayload.messageId || rawPayload.targetMessageId;
    const remoteJid = targetKey.remoteJid || reactionObj?.remoteJid || rawPayload.remoteJid || rawPayload.sender || "";
    
    // Emoji enviado (ou string vazia se a reação foi removida no WhatsApp)
    const emojiRaw = reactionObj?.text !== undefined 
      ? reactionObj.text 
      : (reactionObj?.emoji !== undefined 
        ? reactionObj.emoji 
        : (rawPayload.emoji !== undefined ? rawPayload.emoji : (rawPayload.text !== undefined ? rawPayload.text : "")));
    const emoji = typeof emojiRaw === "string" ? emojiRaw.trim() : "";

    const fromMe = Boolean(targetKey.fromMe ?? reactionObj?.fromMe ?? rawPayload.fromMe ?? false);
    const timestamp = reactionObj?.senderTimestampMs || rawPayload.senderTimestampMs || Date.now();

    if (!targetMsgKeyId) {
      console.warn("[ChatStore] [REACTION] targetMsgKeyId não localizado no payload de reação:", JSON.stringify(rawPayload));
      return null;
    }

    const trimmedRemoteJid = String(remoteJid || "").trim();
    let effectiveReactionJid = trimmedRemoteJid;
    if (effectiveReactionJid.toLowerCase().endsWith("@lid")) {
      const altReactionJid = String(targetKey.remoteJidAlt || rawPayload.key?.remoteJidAlt || rawPayload.remoteJidAlt || "").trim();
      if (altReactionJid.toLowerCase().endsWith("@s.whatsapp.net")) {
        effectiveReactionJid = altReactionJid;
      }
    }
    const isGroupOrLidReaction =
      effectiveReactionJid.toLowerCase().endsWith("@g.us") ||
      effectiveReactionJid.toLowerCase().endsWith("@lid");
    let phone = "";
    if (isGroupOrLidReaction) {
      phone = effectiveReactionJid;
    } else {
      phone = effectiveReactionJid.replace(/@s\.whatsapp\.net$/i, "").replace(/@g\.us$/i, "");
      if (phone.includes(":")) {
        phone = phone.split(":")[0];
      }
      phone = phone.replace(/\D/g, "");
    }

    const convId = phone ? stringToUuid(`conv_${phone}_${cleanStoreId}`) : null;
    const deterministicMsgUuid = convId ? stringToUuid(`msg_${targetMsgKeyId}_${convId}`) : null;

    console.log(`[ChatStore] [REACTION] Alvo: msgId="${targetMsgKeyId}" (uuid: ${deterministicMsgUuid}), convId="${convId}", phone="${phone}", emoji="${emoji}", fromMe=${fromMe}`);

    // 1. Busca a mensagem correspondente no Supabase
    let matchedDbMessage: any = null;
    try {
      // 1.1 Tenta buscar pelo remote_id, id determinístico ou id direto
      const queryOr = [
        `id.eq.${targetMsgKeyId}`,
        ...(deterministicMsgUuid ? [`id.eq.${deterministicMsgUuid}`] : []),
        `remote_id.eq.${targetMsgKeyId}`
      ].join(',');

      let query = supabaseAdmin.from("chat_messages").select("*").or(queryOr);
      if (convId) {
        query = query.eq("conversation_id", convId);
      }

      const { data: dbMatches, error: dbErr } = await query.limit(1).maybeSingle();
      if (!dbErr && dbMatches) {
        matchedDbMessage = dbMatches;
      } else {
        // 1.2 Se não filtrou por convId ou não achou com convId, busca globalmente pelo targetMsgKeyId
        const { data: globalMatch } = await supabaseAdmin
          .from("chat_messages")
          .select("*")
          .or(`id.eq.${targetMsgKeyId},remote_id.eq.${targetMsgKeyId}${deterministicMsgUuid ? `,id.eq.${deterministicMsgUuid}` : ''}`)
          .limit(1)
          .maybeSingle();

        if (globalMatch) {
          matchedDbMessage = globalMatch;
        }
      }
    } catch (e: any) {
      console.warn("[ChatStore] Erro ao consultar mensagem no Supabase para reação:", e.message);
    }

    // 1.3 Se não encontrou no Supabase, tenta buscar na memória local
    let matchedMemoryMsg = this.messages.find(m => 
      m.id === targetMsgKeyId || 
      (deterministicMsgUuid && m.id === deterministicMsgUuid) || 
      m.remote_id === targetMsgKeyId
    );

    const targetMessageId = matchedDbMessage?.id || matchedMemoryMsg?.id || deterministicMsgUuid || targetMsgKeyId;
    const resolvedConvId = matchedDbMessage?.conversation_id || matchedMemoryMsg?.conversation_id || convId;

    if (!resolvedConvId) {
      console.warn("[ChatStore] [REACTION] Impossível determinar conversation_id para a reação.");
      return null;
    }

    // 2. Calcula a nova lista de reações (preservando eventual entrada sentinel _kind === "__quoted__")
    const splitDbReactions = splitReactionsAndQuotedSentinel(matchedDbMessage?.reactions);
    const splitMemReactions = splitReactionsAndQuotedSentinel(matchedMemoryMsg?.reactions);
    const preservedQuotedSentinel = splitDbReactions.quotedSentinel || splitMemReactions.quotedSentinel;

    let existingReactions: ChatMessageReaction[] = [];
    if (splitDbReactions.realReactions.length > 0) {
      existingReactions = [...splitDbReactions.realReactions];
    } else if (splitMemReactions.realReactions.length > 0) {
      existingReactions = [...splitMemReactions.realReactions];
    } else if (matchedDbMessage?.reaction) {
      existingReactions = [{ emoji: matchedDbMessage.reaction, fromMe: false, sender: "CUSTOMER", created_at: new Date().toISOString() }];
    } else if (matchedMemoryMsg?.reaction) {
      existingReactions = [{ emoji: matchedMemoryMsg.reaction, fromMe: false, sender: "CUSTOMER", created_at: new Date().toISOString() }];
    }

    const senderIdentifier = fromMe ? "USER" : (phone || "CUSTOMER");

    if (!emoji) {
      // Reação removida
      existingReactions = existingReactions.filter(r => r.fromMe !== fromMe && r.sender !== senderIdentifier);
    } else {
      // Reação adicionada ou atualizada
      existingReactions = existingReactions.filter(r => r.fromMe !== fromMe && r.sender !== senderIdentifier);
      existingReactions.push({
        emoji,
        sender: senderIdentifier,
        fromMe,
        created_at: new Date(timestamp).toISOString()
      });
    }

    const finalReaction = existingReactions.length > 0 ? existingReactions[existingReactions.length - 1].emoji : null;
    const reactionsPayloadForDb: any[] = preservedQuotedSentinel
      ? [...existingReactions, preservedQuotedSentinel]
      : existingReactions;

    console.log(`[ChatStore] [REACTION] Reação atualizada: "${finalReaction}" | Total reações: ${existingReactions.length} | Alvo: ${targetMessageId}`);

    // 3. Atualiza no Supabase
    if (matchedDbMessage?.id || targetMessageId) {
      try {
        const { error: updateErr } = await supabaseAdmin
          .from("chat_messages")
          .update({
            reaction: finalReaction,
            reactions: reactionsPayloadForDb
          })
          .eq("id", targetMessageId);

        if (updateErr) {
          console.warn("[ChatStore] Aviso ao atualizar reações no Supabase (tentando apenas coluna reaction):", updateErr.message);
          await supabaseAdmin
            .from("chat_messages")
            .update({ reaction: finalReaction })
            .eq("id", targetMessageId);
        }
      } catch (err: any) {
        console.warn("[ChatStore] Exceção ao gravar reação no Supabase:", err.message);
      }
    }

    // 4. Atualiza no cache em memória
    if (matchedMemoryMsg) {
      matchedMemoryMsg.reaction = finalReaction;
      matchedMemoryMsg.reactions = existingReactions;
    } else if (matchedDbMessage) {
      const memoryObj: ChatMessage = {
        ...this.formatDbMessageRow(matchedDbMessage),
        reaction: finalReaction,
        reactions: existingReactions
      };
      this.messages.push(memoryObj);
    }
    this.saveToFile();

    const updatedChatMessage: ChatMessage = {
      ...(matchedDbMessage || matchedMemoryMsg || {
        id: targetMessageId,
        conversation_id: resolvedConvId,
        sender_type: fromMe ? "USER" : "CUSTOMER",
        content: "",
        is_private: false,
        created_at: new Date().toISOString()
      }),
      reaction: finalReaction,
      reactions: existingReactions,
      remote_id: targetMsgKeyId
    };

    // 5. Broadcast instantâneo via RealtimeHub
    realtimeHub.broadcastToStore(cleanStoreId, "message_reaction", {
      conversationId: resolvedConvId,
      messageId: targetMessageId,
      remote_id: targetMsgKeyId,
      reaction: finalReaction,
      reactions: existingReactions,
      emoji: emoji || null,
      fromMe
    });

    realtimeHub.broadcastToStore(cleanStoreId, "chat_message_updated", {
      conversationId: resolvedConvId,
      message: updatedChatMessage
    });

    return {
      message: updatedChatMessage,
      conversationId: resolvedConvId
    };
  }

  /**
   * Adiciona ou atualiza reação enviada manualmente por um operador via Web UI
   */
  public async addOrUpdateReaction(
    storeId: string,
    conversationId: string,
    messageId: string,
    emoji: string,
    fromMe = true,
    explicitInstanceName?: string
  ): Promise<{ success: boolean; message: ChatMessage | null; error?: string }> {
    const cleanStoreId = typeof storeId === 'string' ? storeId.trim().replace(/^store_/, '') : (storeId || 'default');

    try {
      // 1. Busca a mensagem
      let msgToReact: any = null;
      try {
        const { data } = await supabaseAdmin
          .from("chat_messages")
          .select("*")
          .eq("id", messageId)
          .maybeSingle();
        if (data) msgToReact = data;
      } catch (_) {}

      if (!msgToReact) {
        msgToReact = this.messages.find(m => m.id === messageId);
      }

      if (!msgToReact) {
        return { success: false, message: null, error: "Mensagem não encontrada" };
      }

      // 2. Despacha para o WhatsApp via Evolution API se tiver remote_id ou se pudermos resolver
      const remoteMsgId = msgToReact.remote_id || msgToReact.id;
      let phoneToSend: string | null = null;
      try {
        const { data: convData } = await supabaseAdmin
          .from("chat_conversations")
          .select("contact_id")
          .eq("id", conversationId)
          .maybeSingle();

        if (convData?.contact_id) {
          const { data: contactData } = await supabaseAdmin
            .from("chat_contacts")
            .select("phone_number")
            .eq("id", convData.contact_id)
            .maybeSingle();
          if (contactData?.phone_number) phoneToSend = contactData.phone_number;
        }
      } catch (_) {}

      if (!phoneToSend) {
        const match = conversationId.match(/_(\d{10,15})_/);
        if (match) phoneToSend = match[1];
      }

      const resolvedInst = await evolutionApiService.resolveConnectedInstanceForSending({
        storeId: cleanStoreId,
        conversationId,
        explicitInstanceName,
      });
      const targetInstance = resolvedInst?.instance_name || null;
      if (targetInstance && phoneToSend && remoteMsgId) {
        const trimmedPhoneForReaction = String(phoneToSend).trim();
        const lowerPhoneForReaction = trimmedPhoneForReaction.toLowerCase();
        const cleanJid = (lowerPhoneForReaction.endsWith("@g.us") || lowerPhoneForReaction.endsWith("@lid"))
          ? trimmedPhoneForReaction
          : `${trimmedPhoneForReaction.replace(/\D/g, '')}@s.whatsapp.net`;
        evolutionApiService.sendReaction(targetInstance, {
          remoteJid: cleanJid,
          id: remoteMsgId,
          fromMe: msgToReact.sender_type === "USER" || msgToReact.sender_type === "BOT"
        }, emoji).catch(err => {
          console.warn("[ChatStore] Falha assíncrona ao despachar reação para Evolution API:", err.message || err);
        });
      }

      // 3. Atualiza localmente no banco e memória (preservando sentinel _kind === "__quoted__" se existir)
      const splitTargetReactions = splitReactionsAndQuotedSentinel(msgToReact.reactions);
      let existingReactions: ChatMessageReaction[] = [...splitTargetReactions.realReactions];
      if (existingReactions.length === 0 && msgToReact.reaction) {
        existingReactions = [{ emoji: msgToReact.reaction, fromMe: false, sender: "CUSTOMER", created_at: new Date().toISOString() }];
      }

      const senderIdentifier = fromMe ? "USER" : (phoneToSend || "CUSTOMER");

      if (!emoji) {
        existingReactions = existingReactions.filter(r => r.fromMe !== fromMe);
      } else {
        existingReactions = existingReactions.filter(r => r.fromMe !== fromMe);
        existingReactions.push({
          emoji,
          sender: senderIdentifier,
          fromMe,
          created_at: new Date().toISOString()
        });
      }

      const finalReaction = existingReactions.length > 0 ? existingReactions[existingReactions.length - 1].emoji : null;
      const reactionsPayloadForDb: any[] = splitTargetReactions.quotedSentinel
        ? [...existingReactions, splitTargetReactions.quotedSentinel]
        : existingReactions;

      try {
        const { error: updateErr } = await supabaseAdmin
          .from("chat_messages")
          .update({
            reaction: finalReaction,
            reactions: reactionsPayloadForDb
          })
          .eq("id", messageId);

        if (updateErr) {
          await supabaseAdmin
            .from("chat_messages")
            .update({ reaction: finalReaction })
            .eq("id", messageId);
        }
      } catch (err: any) {
        console.warn("[ChatStore] Exceção ao atualizar reação:", err.message);
      }

      const memMsg = this.messages.find(m => m.id === messageId);
      if (memMsg) {
        memMsg.reaction = finalReaction;
        memMsg.reactions = existingReactions;
      }
      this.saveToFile();

      const updatedMsg: ChatMessage = {
        ...this.formatDbMessageRow(msgToReact),
        reaction: finalReaction,
        reactions: existingReactions
      };

      // Broadcast
      realtimeHub.broadcastToStore(cleanStoreId, "message_reaction", {
        conversationId,
        messageId,
        remote_id: remoteMsgId,
        reaction: finalReaction,
        reactions: existingReactions,
        emoji: emoji || null,
        fromMe
      });

      realtimeHub.broadcastToStore(cleanStoreId, "chat_message_updated", {
        conversationId,
        message: updatedMsg
      });

      return { success: true, message: updatedMsg };
    } catch (err: any) {
      console.error("[ChatStore] Erro em addOrUpdateReaction:", err);
      return { success: false, message: null, error: err.message };
    }
  }

  // --- LABELS SYSTEM ---
  public async getLabels(storeId: string): Promise<ChatLabel[]> {
    const defaultStoreLabels = this.labels.filter(l => l.store_id === storeId || l.store_id === "default");
    try {
      const { data, error } = await supabaseAdmin
        .from("chat_labels")
        .select("*")
        .eq("store_id", storeId)
        .order("name", { ascending: true });
      if (!error && data && data.length > 0) {
        return data as ChatLabel[];
      }
    } catch (err) {
      console.warn("[ChatStore] Supabase labels query fallback:", err);
    }
    return defaultStoreLabels;
  }

  public async saveLabel(label: { id?: string; store_id: string; name: string; color: string }): Promise<ChatLabel> {
    const id = label.id || crypto.randomUUID();
    const newLabel: ChatLabel = {
      id,
      store_id: label.store_id,
      name: label.name,
      color: label.color,
      created_at: new Date().toISOString()
    };

    try {
      const { error } = await supabaseAdmin
        .from("chat_labels")
        .upsert([newLabel]);
      if (error) {
        console.warn("[ChatStore] Supabase saveLabel error:", error.message);
      }
    } catch (err) {
      console.warn("[ChatStore] Supabase saveLabel fallback:", err);
    }

    const idx = this.labels.findIndex(l => l.id === id);
    if (idx >= 0) {
      this.labels[idx] = newLabel;
    } else {
      this.labels.push(newLabel);
    }
    this.saveToFile();
    return newLabel;
  }

  public async deleteLabel(id: string, storeId: string): Promise<boolean> {
    try {
      const { error } = await supabaseAdmin
        .from("chat_labels")
        .delete()
        .eq("id", id)
        .eq("store_id", storeId);
      if (error) {
        console.warn("[ChatStore] Supabase deleteLabel error:", error.message);
      }
    } catch (err) {
      console.warn("[ChatStore] Supabase deleteLabel fallback:", err);
    }

    this.labels = this.labels.filter(l => !(l.id === id && (l.store_id === storeId || l.store_id === "default")));
    this.conversation_labels = this.conversation_labels.filter(cl => cl.label_id !== id);
    this.saveToFile();
    return true;
  }

  public async getConversationLabels(conversationId: string): Promise<ChatLabel[]> {
    const matchedLabels = new Map<string, ChatLabel>();
    try {
      const { data, error } = await supabaseAdmin
        .from("chat_conversation_labels")
        .select("label_id")
        .eq("conversation_id", conversationId);
      
      if (!error && data && data.length > 0) {
        const labelIds = data.map((r: any) => r.label_id);
        const { data: labelsData, error: labelsError } = await supabaseAdmin
          .from("chat_labels")
          .select("*")
          .in("id", labelIds);
        if (!labelsError && labelsData) {
          for (const l of labelsData as ChatLabel[]) {
            matchedLabels.set(l.id, l);
          }
        }
        for (const id of labelIds) {
          if (!matchedLabels.has(id)) {
            const memLbl = this.labels.find(l => l.id === id);
            if (memLbl) matchedLabels.set(id, memLbl);
          }
        }
      }
    } catch (err) {
      console.warn("[ChatStore] Supabase conversation labels fallback:", err);
    }

    const memLabelIds = this.conversation_labels
      .filter(cl => cl.conversation_id === conversationId)
      .map(cl => cl.label_id);
    for (const id of memLabelIds) {
      if (!matchedLabels.has(id)) {
        const memLbl = this.labels.find(l => l.id === id);
        if (memLbl) matchedLabels.set(id, memLbl);
      }
    }

    return Array.from(matchedLabels.values());
  }

  public async setConversationLabels(conversationId: string, labelIds: string[]): Promise<boolean> {
    try {
      await supabaseAdmin
        .from("chat_conversation_labels")
        .delete()
        .eq("conversation_id", conversationId);
      
      if (labelIds.length > 0) {
        const rows = labelIds.map(labelId => ({
          conversation_id: conversationId,
          label_id: labelId
        }));
        await supabaseAdmin
          .from("chat_conversation_labels")
          .insert(rows);
      }
    } catch (err) {
      console.warn("[ChatStore] Supabase setConversationLabels fallback:", err);
    }

    this.conversation_labels = this.conversation_labels.filter(cl => cl.conversation_id !== conversationId);
    labelIds.forEach(labelId => {
      this.conversation_labels.push({
        conversation_id: conversationId,
        label_id: labelId
      });
    });
    this.saveToFile();
    return true;
  }

  // --- CANNED RESPONSES SYSTEM ---
  public async getCannedResponses(storeId: string): Promise<CannedResponse[]> {
    try {
      const { data, error } = await supabaseAdmin
        .from("canned_responses")
        .select("*")
        .eq("store_id", storeId)
        .order("shortcut", { ascending: true });
      if (!error && data) {
        return data as CannedResponse[];
      }
    } catch (err) {
      console.warn("[ChatStore] Supabase canned responses fallback:", err);
    }
    return this.canned_responses.filter(cr => cr.store_id === storeId || cr.store_id === "default");
  }

  public async saveCannedResponse(response: { id?: string; store_id: string; shortcut: string; text: string }): Promise<CannedResponse> {
    const id = response.id || crypto.randomUUID();
    const newResponse: CannedResponse = {
      id,
      store_id: response.store_id,
      shortcut: response.shortcut.replace(/^\//, ""),
      text: response.text,
      created_at: new Date().toISOString()
    };

    try {
      const { error } = await supabaseAdmin
        .from("canned_responses")
        .upsert([newResponse]);
      if (error) {
        console.warn("[ChatStore] Supabase saveCannedResponse error:", error.message);
      }
    } catch (err) {
      console.warn("[ChatStore] Supabase saveCannedResponse fallback:", err);
    }

    const idx = this.canned_responses.findIndex(cr => cr.id === id);
    if (idx >= 0) {
      this.canned_responses[idx] = newResponse;
    } else {
      this.canned_responses.push(newResponse);
    }
    this.saveToFile();
    return newResponse;
  }

  public async deleteCannedResponse(id: string, storeId: string): Promise<boolean> {
    try {
      const { error } = await supabaseAdmin
        .from("canned_responses")
        .delete()
        .eq("id", id)
        .eq("store_id", storeId);
      if (error) {
        console.warn("[ChatStore] Supabase deleteCannedResponse error:", error.message);
      }
    } catch (err) {
      console.warn("[ChatStore] Supabase deleteCannedResponse fallback:", err);
    }

    this.canned_responses = this.canned_responses.filter(cr => !(cr.id === id && cr.store_id === storeId));
    this.saveToFile();
    return true;
  }

  public async getConversationById(conversationId: string): Promise<ChatConversation | null> {
    let conv: any = null;
    try {
      const { data, error } = await supabaseAdmin
        .from("chat_conversations")
        .select("*, contact:chat_contacts(*)")
        .eq("id", conversationId)
        .maybeSingle();
      if (!error && data) {
        conv = data;
      }
    } catch (err) {
      console.warn("[ChatStore] getConversationById fallback:", err);
    }
    if (!conv) {
      conv = this.conversations.find(c => c.id === conversationId) || null;
    }
    if (conv) {
      if (
        !conv.assigned_user_id &&
        typeof conv.bot_handoff_reason === "string" &&
        conv.bot_handoff_reason.startsWith("ASSIGNED:")
      ) {
        const extractedUser = conv.bot_handoff_reason.slice("ASSIGNED:".length).trim();
        if (extractedUser) {
          conv.assigned_user_id = extractedUser;
          conv.assigned_to = extractedUser;
        }
      }

      const memConv = this.conversations.find((mc) => mc.id === conv.id);
      if (!conv.assigned_user_id && memConv?.assigned_user_id && conv.status !== "OPEN" && conv.status !== "bot") {
        conv.assigned_user_id = memConv.assigned_user_id;
        conv.assigned_to = memConv.assigned_user_id;
      }

      const resolvedStage = resolveConversationKanbanStage(conv);
      conv.kanban_stage = resolvedStage;
      conv.stage = resolvedStage;

      if (resolvedStage === "finalizado") {
        conv.is_bot_active = false;
        conv.ai_enabled = false;
        conv.status = "CLOSED";
      } else if (resolvedStage === "saiu_entrega") {
        conv.is_bot_active = false;
        conv.ai_enabled = false;
        if (!conv.status || conv.status === "CLOSED") conv.status = "OPEN";
      } else if (resolvedStage === "aguardando_pagamento") {
        if (!conv.status || conv.status === "CLOSED") conv.status = "PENDING";
      } else if (resolvedStage === "ia_atendendo") {
        conv.is_human_controlled = false;
        conv.is_bot_active = true;
        conv.ai_enabled = true;
        conv.assigned_user_id = null;
        conv.assigned_to = null;
        if (!conv.status || conv.status === "OPEN" || conv.status === "human_takeover" || conv.status === "human") {
          conv.status = "bot";
        }
      } else if (resolvedStage === "novos_triagem") {
        conv.is_bot_active = false;
        conv.is_human_controlled = false;
        conv.assigned_user_id = null;
        conv.assigned_to = null;
        if (!conv.status || conv.status === "CLOSED") conv.status = "OPEN";
      } else {
        const sLower = String(conv.status || "").toLowerCase();
        const isHuman = 
          conv.is_human_controlled === true ||
          conv.is_bot_active === false ||
          conv.ai_enabled === false ||
          Boolean(conv.assigned_user_id) ||
          Boolean(conv.assigned_to) ||
          sLower === "human" ||
          sLower === "human_takeover" ||
          sLower === "em_atendimento" ||
          resolvedStage === "em_atendimento";

        if (isHuman) {
          conv.is_human_controlled = true;
          conv.is_bot_active = false;
          conv.ai_enabled = false;
          conv.kanban_stage = "em_atendimento";
          conv.stage = "em_atendimento";
          if (conv.status === "bot" || conv.status === "BOT" || !conv.status || conv.status === "CLOSED") {
            conv.status = "human_takeover";
          }
        }
      }
    }
    return conv as ChatConversation | null;
  }

  public async updateConversationBotStatus(
    conversationId: string,
    updates: {
      is_bot_active?: boolean;
      ai_enabled?: boolean;
      is_human_controlled?: boolean;
      bot_interaction_count?: number;
      bot_handoff_reason?: string | null;
      bot_handoff_at?: string | null;
      status?: "OPEN" | "PENDING" | "finalizado" | "BOT" | "human_takeover" | "human" | "bot" | "em_atendimento";
      kanban_stage?: "novos_triagem" | "ia_atendendo" | "aguardando_pagamento" | "em_atendimento" | "finalizado";
      stage?: string;
      assigned_user_id?: string | null;
      assigned_to?: string | null;
      last_message_at?: string;
      last_message_content?: string;
    }
  ): Promise<void> {
    const finalUpdates: any = { ...updates, updated_at: new Date().toISOString() };

    if (updates.is_bot_active === true) {
      finalUpdates.is_bot_active = true;
      finalUpdates.ai_enabled = true;
      finalUpdates.is_human_controlled = false;
      finalUpdates.assigned_user_id = null;
      finalUpdates.assigned_to = null;
      finalUpdates.status = "bot";
      finalUpdates.kanban_stage = "ia_atendendo";
      finalUpdates.stage = "ia_atendendo";
      finalUpdates.bot_interaction_count = updates.bot_interaction_count !== undefined ? updates.bot_interaction_count : 0;
      finalUpdates.bot_handoff_reason = updates.bot_handoff_reason !== undefined ? updates.bot_handoff_reason : null;
      finalUpdates.bot_handoff_at = updates.bot_handoff_at !== undefined ? updates.bot_handoff_at : null;
    } else if (updates.is_bot_active === false || updates.is_human_controlled === true || updates.ai_enabled === false) {
      const targetStage = updates.kanban_stage || updates.stage || "em_atendimento";
      finalUpdates.is_bot_active = false;
      finalUpdates.ai_enabled = false;
      finalUpdates.is_human_controlled = true;
      finalUpdates.status = updates.status || "human_takeover";
      finalUpdates.kanban_stage = targetStage;
      finalUpdates.stage = targetStage;
      const effectiveAssigned = updates.assigned_user_id ?? updates.assigned_to;
      finalUpdates.bot_handoff_reason =
        updates.bot_handoff_reason ||
        (effectiveAssigned ? `ASSIGNED:${effectiveAssigned}` : "OPERATOR_TAKEOVER");
      finalUpdates.bot_handoff_at = updates.bot_handoff_at || new Date().toISOString();
      if (updates.bot_interaction_count !== undefined) {
        finalUpdates.bot_interaction_count = updates.bot_interaction_count;
      }
    }

    try {
      const sanitizedPayload = sanitizeChatConversationPayload(finalUpdates);
      const { error } = await supabaseAdmin
        .from("chat_conversations")
        .update(sanitizedPayload)
        .eq("id", conversationId);
      if (error) {
        if (sanitizedPayload.assigned_user_id) {
          const retryPayload = { ...sanitizedPayload };
          delete retryPayload.assigned_user_id;
          await supabaseAdmin
            .from("chat_conversations")
            .update(retryPayload)
            .eq("id", conversationId);
        } else {
          console.error("[ChatStore] updateConversationBotStatus Supabase error:", error.message, error);
        }
      }
    } catch (err: any) {
      console.warn("[ChatStore] updateConversationBotStatus error:", err);
    }
    const idx = this.conversations.findIndex(c => c.id === conversationId);
    if (idx >= 0) {
      this.conversations[idx] = {
        ...this.conversations[idx],
        ...finalUpdates
      };
      this.saveToFile();
    }
  }

  public async updateConversationStage(
    conversationId: string,
    storeId: string,
    targetStage: string,
    assignedUserId?: string | null,
    isManual?: boolean
  ): Promise<ChatConversation | null> {
    const nowIso = new Date().toISOString();
    
    // Normalização estrita do estágio para o novo padrão de delivery
    let normalizedStage = "novos_triagem";
    const s = String(targetStage || "").toLowerCase().trim();
    if (s === "novos_triagem" || s === "triagem" || s === "novos" || s === "novos_clientes" || s === "new" || s === "open") {
      normalizedStage = "novos_triagem";
    } else if (s === "ia_atendendo" || s === "bot" || s === "ia") {
      normalizedStage = "ia_atendendo";
    } else if (s === "em_atendimento" || s === "atendimento_humano" || s === "humano" || s === "human" || s === "human_takeover" || s === "balcao") {
      normalizedStage = "em_atendimento";
    } else if (s === "aguardando_pagamento" || s === "pagamento" || s === "enviado_webloja" || s === "aguardando_resposta" || s === "store_redirect" || s === "waiting" || s === "pending") {
      normalizedStage = "aguardando_pagamento";
    } else if (s === "saiu_entrega" || s === "delivery" || s === "em_separacao" || s === "separacao" || s === "rota") {
      normalizedStage = "saiu_entrega";
    } else if (s === "finalizado" || s === "concluido" || s === "concluida" || s === "closed") {
      normalizedStage = "finalizado";
    }

    const updates: any = {
      kanban_stage: normalizedStage,
      stage: normalizedStage,
      updated_at: nowIso
    };

    if (assignedUserId !== undefined) {
      updates.assigned_user_id = assignedUserId;
      updates.assigned_to = assignedUserId;
    }

    switch (normalizedStage) {
      case "novos_triagem":
        updates.status = "OPEN";
        updates.is_bot_active = false;
        updates.is_human_controlled = false;
        updates.assigned_user_id = null;
        updates.assigned_to = null;
        updates.bot_interaction_count = 0;
        updates.bot_handoff_reason = null;
        updates.bot_handoff_at = null;
        break;
      case "ia_atendendo":
        updates.status = "bot";
        updates.is_bot_active = true;
        updates.is_human_controlled = false;
        updates.assigned_user_id = null;
        updates.assigned_to = null;
        updates.bot_interaction_count = 0;
        updates.bot_handoff_reason = null;
        updates.bot_handoff_at = null;
        break;
      case "em_atendimento":
        updates.status = "human_takeover";
        updates.is_bot_active = false;
        updates.is_human_controlled = true;
        updates.unread_count = 0;
        updates.bot_handoff_reason = assignedUserId
          ? `ASSIGNED:${assignedUserId}`
          : "OPERATOR_ASSIGNED_OR_HANDOFF";
        updates.bot_handoff_at = nowIso;
        break;
      case "aguardando_pagamento":
        updates.status = "PENDING";
        break;
      case "saiu_entrega":
        updates.status = "OPEN";
        updates.is_bot_active = false;
        break;
      case "finalizado":
        updates.status = "CLOSED";
        updates.is_bot_active = false;
        updates.is_human_controlled = false;
        updates.unread_count = 0;
        break;
    }

    try {
      const sanitizedUpdates = sanitizeChatConversationPayload(updates);
      const { error } = await supabaseAdmin
        .from("chat_conversations")
        .update(sanitizedUpdates)
        .eq("id", conversationId);
      if (error) {
        if (sanitizedUpdates.assigned_user_id) {
          const retryPayload = { ...sanitizedUpdates };
          delete retryPayload.assigned_user_id;
          const { error: retryErr } = await supabaseAdmin
            .from("chat_conversations")
            .update(retryPayload)
            .eq("id", conversationId);
          if (retryErr) {
            console.error("[ChatStore] updateConversationStage retry error:", retryErr.message);
          }
        } else {
          console.error("[ChatStore] updateConversationStage Supabase error:", error.message, error);
        }
      }
    } catch (err: any) {
      console.warn("[ChatStore] updateConversationStage Supabase fallback:", err.message);
    }

    const idx = this.conversations.findIndex(c => c.id === conversationId);
    if (idx >= 0) {
      this.conversations[idx] = {
        ...this.conversations[idx],
        ...updates
      };
      this.saveToFile();
      return this.conversations[idx];
    }

    const fetched = await this.getConversationById(conversationId);
    if (fetched) {
      if (assignedUserId && !fetched.assigned_user_id) {
        fetched.assigned_user_id = assignedUserId;
        fetched.assigned_to = assignedUserId;
      }
      fetched.kanban_stage = normalizedStage;
      fetched.stage = normalizedStage;
      if (updates.status) fetched.status = updates.status;
      if (updates.is_bot_active !== undefined) fetched.is_bot_active = updates.is_bot_active;
      if (updates.is_human_controlled !== undefined) fetched.is_human_controlled = updates.is_human_controlled;
    }
    return fetched;
  }

  public async transferConversation(
    conversationId: string,
    storeId: string,
    options: {
      inboxId?: string | null;
      teamId?: string | null;
      department?: string | null;
      userId?: string | null;
      fromUserId?: string | null;
      reason?: string | null;
    }
  ): Promise<{ success: boolean; conversation: ChatConversation | null; message?: ChatMessage | null }> {
    const nowIso = new Date().toISOString();
    const updates: any = {
      updated_at: nowIso
    };

    let logMessageText = "";

    if (options.inboxId) {
      updates.inbox_id = isValidUuid(options.inboxId) ? options.inboxId.trim() : null;
      if (!options.userId) {
        updates.assigned_user_id = null;
        updates.assigned_to = null;
        updates.status = "OPEN";
        updates.is_human_controlled = false;
        updates.is_bot_active = false;
        updates.kanban_stage = "novos_triagem";
        updates.stage = "novos_triagem";
        updates.bot_handoff_reason = null;
      }
    }

    if (options.teamId !== undefined) {
      updates.team_id = options.teamId && isValidUuid(options.teamId) ? options.teamId.trim() : null;
      if (!options.userId && !updates.kanban_stage) {
        updates.kanban_stage = "novos_triagem";
        updates.stage = "novos_triagem";
      }
    }

    if (options.userId) {
      updates.assigned_user_id = isValidUuid(options.userId) ? options.userId.trim() : null;
      updates.assigned_to = options.userId;
      updates.is_human_controlled = true;
      updates.is_bot_active = false;
      updates.status = "human_takeover";
      updates.kanban_stage = "em_atendimento";
      updates.stage = "em_atendimento";
      updates.bot_handoff_reason = `ASSIGNED:${options.userId}`;
      updates.bot_handoff_at = nowIso;
    }

    // Garante que conversas transferidas sempre possuam um estágio Kanban válido
    if (!updates.kanban_stage) {
      updates.kanban_stage = options.userId ? "em_atendimento" : "novos_triagem";
      updates.stage = updates.kanban_stage;
    }

    let targetName = "";
    let resolvedDepartmentName = options.department ? String(options.department).trim() : "";
    if (options.inboxId && isValidUuid(options.inboxId)) {
      try {
        const { data: ib } = await supabaseAdmin.from("inboxes").select("name").eq("id", options.inboxId.trim()).maybeSingle();
        if (ib?.name) {
          targetName = `departamento "${ib.name}"`;
          if (!resolvedDepartmentName) resolvedDepartmentName = String(ib.name).trim();
        }
      } catch (_) {}
    } else if (resolvedDepartmentName) {
      targetName = `departamento "${resolvedDepartmentName}"`;
    }

    if (options.userId) {
      if (isValidUuid(options.userId)) {
        try {
          const { data: tu } = await supabaseAdmin.from("tenant_users").select("name, email").eq("id", options.userId.trim()).maybeSingle();
          const userName = tu?.name || tu?.email || options.userId;
          targetName = targetName ? `${targetName} e atendente ${userName}` : `atendente ${userName}`;
        } catch (_) {}
      } else {
        const fallbackLabel = /^admin_/i.test(options.userId) ? "Administrador" : options.userId;
        targetName = targetName ? `${targetName} e atendente ${fallbackLabel}` : `atendente ${fallbackLabel}`;
      }
    }

    logMessageText = `Conversa transferida com sucesso para ${targetName || "novo destino"}.`;

    try {
      const sanitizedUpdates = sanitizeChatConversationPayload(updates);
      const { error } = await supabaseAdmin
        .from("chat_conversations")
        .update(sanitizedUpdates)
        .eq("id", conversationId);
      if (error) {
        // Retry degradando campos opcionais (FK de assigned_user_id ou ausência de team_id)
        const retryPayload = { ...sanitizedUpdates };
        if (retryPayload.assigned_user_id) {
          delete retryPayload.assigned_user_id;
        }
        if (String(error.message || "").toLowerCase().includes("team_id")) {
          delete retryPayload.team_id;
        }
        const { error: retryErr } = await supabaseAdmin
          .from("chat_conversations")
          .update(retryPayload)
          .eq("id", conversationId);
        if (retryErr) {
          console.error("[ChatStore] transferConversation Supabase error:", retryErr.message, retryErr);
        }
      }

      // Atualiza coluna `department` de forma segura caso ela exista no schema da tabela chat_conversations
      if (resolvedDepartmentName) {
        try {
          await supabaseAdmin
            .from("chat_conversations")
            .update({ department: resolvedDepartmentName } as any)
            .eq("id", conversationId);
        } catch (_) {}
      }
    } catch (err: any) {
      console.warn("[ChatStore] transferConversation Supabase fallback:", err.message);
    }

    let sysMsg: ChatMessage | null = null;
    try {
      const { message } = await this.addMessage(
        storeId,
        conversationId,
        "SYSTEM",
        logMessageText,
        true
      );
      sysMsg = message;
    } catch (msgErr: any) {
      console.warn("[ChatStore] Error creating transfer log message:", msgErr.message);
    }

    const idx = this.conversations.findIndex(c => c.id === conversationId);
    let updatedConv: ChatConversation | null = null;
    if (idx >= 0) {
      this.conversations[idx] = {
        ...this.conversations[idx],
        ...updates,
        ...(resolvedDepartmentName ? { department: resolvedDepartmentName } : {})
      };
      this.saveToFile();
      updatedConv = this.conversations[idx];
    } else {
      updatedConv = await this.getConversationById(conversationId);
      if (updatedConv && options.userId && !updatedConv.assigned_user_id) {
        updatedConv.assigned_user_id = options.userId;
        updatedConv.assigned_to = options.userId;
      }
      if (updatedConv && resolvedDepartmentName && !(updatedConv as any).department) {
        (updatedConv as any).department = resolvedDepartmentName;
      }
    }

    return {
      success: true,
      conversation: updatedConv,
      message: sysMsg
    };
  }

  /**
   * Soft-delete seguro de mensagem ou nota interna, sincronizando preview da conversa e broadcast Realtime
   */
  public async softDeleteMessage(params: {
    storeId?: string | null;
    messageRow: any;
    deletedBy?: string | null;
    isInternal?: boolean;
  }): Promise<{ message: ChatMessage; conversationUpdated: boolean; lastMessageContent: string | null }> {
    const msgRow = params.messageRow;
    const messageId = String(msgRow.id);
    const convId = String(msgRow.conversation_id || "");
    const isInternal = Boolean(params.isInternal ?? msgRow.is_private);
    const deletedLabel = isInternal ? "🚫 Nota interna apagada" : "🚫 Mensagem apagada";
    const now = new Date().toISOString();
    const deletedBy = params.deletedBy ? String(params.deletedBy).slice(0, 120) : null;

    await this.safeUpdateChatMessage(messageId, {
      is_deleted: true,
      deleted_at: now,
      deleted_by: deletedBy,
      content: deletedLabel,
      media_url: null,
      media_type: "text",
      reaction: null,
      reactions: [],
    });

    const updatedMsg: ChatMessage = this.formatDbMessageRow({
      ...msgRow,
      is_deleted: true,
      deleted_at: now,
      deleted_by: deletedBy,
      content: deletedLabel,
      media_url: null,
      media_type: "text",
      reaction: null,
      reactions: [],
    });

    const memIdx = this.messages.findIndex(
      (m) => m.id === messageId || (msgRow.remote_id && m.remote_id === msgRow.remote_id)
    );
    if (memIdx >= 0) {
      const mergedMem: any = { ...this.messages[memIdx], ...updatedMsg };
      delete mergedMem.media_url;
      delete mergedMem.mediaUrl;
      delete mergedMem.url;
      delete mergedMem.file_url;
      this.messages[memIdx] = mergedMem;
    } else {
      this.messages.push(updatedMsg);
    }

    let conversationUpdated = false;
    let updatedLastMessageContent: string | null = null;
    let resolvedStoreId = params.storeId ? String(params.storeId).trim().replace(/^store_/, "") : "";

    if (convId) {
      try {
        const [{ data: convData }, { data: latestRows }] = await Promise.all([
          supabaseAdmin
            .from("chat_conversations")
            .select("id, store_id, last_message_content")
            .eq("id", convId)
            .maybeSingle(),
          supabaseAdmin
            .from("chat_messages")
            .select("id, content, is_private, created_at")
            .eq("conversation_id", convId)
            .order("created_at", { ascending: false })
            .limit(5),
        ]);

        if (!resolvedStoreId && convData?.store_id) {
          resolvedStoreId = String(convData.store_id).trim().replace(/^store_/, "");
        }

        const latestAny = Array.isArray(latestRows) && latestRows.length > 0 ? latestRows[0] : null;
        const latestPublic = Array.isArray(latestRows) ? latestRows.find((r: any) => !r?.is_private) : null;
        const isLatestRow = Boolean(
          (latestAny && latestAny.id === messageId) ||
          (!isInternal && latestPublic && latestPublic.id === messageId)
        );
        const matchesLastPreview = Boolean(
          convData?.last_message_content &&
          msgRow.content &&
          convData.last_message_content === msgRow.content
        );

        if (isLatestRow || matchesLastPreview) {
          const { error: convUpdErr } = await supabaseAdmin
            .from("chat_conversations")
            .update({
              last_message_content: deletedLabel,
              updated_at: now,
            })
            .eq("id", convId);

          if (!convUpdErr) {
            conversationUpdated = true;
            updatedLastMessageContent = deletedLabel;
          }
        }
      } catch (convErr: any) {
        console.warn("[ChatStore] Aviso ao atualizar preview de conversa após exclusão:", convErr?.message || convErr);
      }

      const memConvIdx = this.conversations.findIndex((c) => c.id === convId);
      if (memConvIdx >= 0) {
        if (!resolvedStoreId && this.conversations[memConvIdx].store_id) {
          resolvedStoreId = String(this.conversations[memConvIdx].store_id).trim().replace(/^store_/, "");
        }
        if (conversationUpdated || this.conversations[memConvIdx].last_message_content === msgRow.content) {
          this.conversations[memConvIdx].last_message_content = deletedLabel;
          this.conversations[memConvIdx].updated_at = now;
          conversationUpdated = true;
          updatedLastMessageContent = deletedLabel;
        }
      }
    }

    this.saveToFile();

    if (resolvedStoreId) {
      realtimeHub.broadcastToStore(resolvedStoreId, "chat_message_updated", {
        conversationId: convId,
        message: updatedMsg,
        last_message_content: updatedLastMessageContent,
      });
    }

    return {
      message: updatedMsg,
      conversationUpdated,
      lastMessageContent: updatedLastMessageContent,
    };
  }

  /**
   * Processa revogação/exclusão vinda do WhatsApp via Webhook (messages.delete / messages.update / protocolMessage REVOKE)
   */
  public async processMessageRevoke(
    storeId: string | null,
    targetKeyId: string,
    opts?: { remoteJid?: string | null; fromMe?: boolean; instanceName?: string | null }
  ): Promise<{ updated: boolean; message?: ChatMessage; conversationId?: string }> {
    const cleanKey = sanitizePostgrestFilterVal(String(targetKeyId || ""));
    if (!cleanKey) return { updated: false };

    const cleanStoreId = storeId ? String(storeId).trim().replace(/^store_/, "") : "";
    const candidateStoreIds = cleanStoreId ? await resolveStoreCandidateIds(cleanStoreId) : [];

    const rawJid = String(opts?.remoteJid || "").trim();
    const isGroupRevoke = rawJid.endsWith("@g.us");
    const isLid = rawJid.includes("@lid");
    let phone = "";
    if (isGroupRevoke) {
      phone = rawJid;
    } else {
      phone = rawJid
        .replace("@s.whatsapp.net", "")
        .replace("@g.us", "")
        .replace("@lid", "");
      if (phone.includes(":")) phone = phone.split(":")[0];
      phone = phone.replace(/\D/g, "");
    }

    const convId = !isLid && phone && cleanStoreId ? stringToUuid(`conv_${phone}_${cleanStoreId}`) : null;
    const deterministicUuid = convId ? stringToUuid(`msg_${cleanKey}_${convId}`) : null;

    const buildMatchOrParts = (includeDetUuid: string | null): string[] => {
      const parts: string[] = [];
      if (isValidUuid(cleanKey)) parts.push(`id.eq.${cleanKey}`);
      if (includeDetUuid && isValidUuid(includeDetUuid)) parts.push(`id.eq.${includeDetUuid}`);
      for (const col of REVOKE_EXTERNAL_ID_COLUMNS) {
        if (!detectedMissingChatMessageCols.has(col)) {
          parts.push(`${col}.eq.${cleanKey}`);
        }
      }
      return Array.from(new Set(parts));
    };

    const runQueryWithMissingColGuard = async (
      execQuery: (orFilter: string) => Promise<{ data: any; error: any }>,
      includeDetUuid: string | null
    ): Promise<any | null> => {
      for (let attempt = 0; attempt <= REVOKE_EXTERNAL_ID_COLUMNS.length + 1; attempt++) {
        const orParts = buildMatchOrParts(includeDetUuid);
        if (orParts.length === 0) return null;
        const { data, error } = await execQuery(orParts.join(","));
        if (!error) return data || null;

        const missingCol = extractMissingColumnFromPgError(error);
        if (missingCol && missingCol !== "__UNKNOWN_OPTIONAL__") {
          detectedMissingChatMessageCols.add(missingCol);
          continue;
        }
        if (missingCol === "__UNKNOWN_OPTIONAL__") {
          for (const col of REVOKE_EXTERNAL_ID_COLUMNS) {
            if (col !== "remote_id" && !detectedMissingChatMessageCols.has(col)) {
              detectedMissingChatMessageCols.add(col);
            }
          }
          continue;
        }
        console.warn("[ChatStore] Aviso na consulta de revogação em chat_messages:", error.code, error.message);
        return null;
      }
      return null;
    };

    let matchedRow: any = null;
    try {
      // 0. Lookup em cache de correlação recente em memória (útil para envios recentes ainda sem remote_id sincronizado)
      if (convId) {
        const mappedMsgId = lookupRemoteKeyMapping(convId, cleanKey);
        if (mappedMsgId && isValidUuid(mappedMsgId)) {
          const { data: mappedRow } = await supabaseAdmin
            .from("chat_messages")
            .select("*")
            .eq("id", mappedMsgId)
            .maybeSingle();
          if (mappedRow) matchedRow = mappedRow;
        }
      } else if (candidateStoreIds.length > 0) {
        for (const [k, v] of recentRemoteKeyToMsgId.entries()) {
          if (k.endsWith(`::${cleanKey}`) && isValidUuid(v.msgId)) {
            const { data: mappedRow } = await supabaseAdmin
              .from("chat_messages")
              .select("*, chat_conversations!inner(store_id)")
              .eq("id", v.msgId)
              .in("chat_conversations.store_id", candidateStoreIds)
              .maybeSingle();
            if (mappedRow) {
              const { chat_conversations: _drop, ...cleanRow } = mappedRow as any;
              matchedRow = cleanRow;
              break;
            }
          }
        }
      }

      // 1. Busca prioritária dentro da conversa determinística (quando remoteJid normal está disponível)
      if (!matchedRow && convId) {
        matchedRow = await runQueryWithMissingColGuard(
          async (orFilter) =>
            supabaseAdmin
              .from("chat_messages")
              .select("*")
              .eq("conversation_id", convId)
              .or(orFilter)
              .order("created_at", { ascending: false })
              .limit(1)
              .maybeSingle(),
          deterministicUuid
        );
      }

      // 2. Busca tolerante em TODAS as conversas da loja (ex.: @lid, messages.delete sem remoteJid, ou slug alternativo de store_id)
      if (!matchedRow && candidateStoreIds.length > 0) {
        const joinedMatch = await runQueryWithMissingColGuard(
          async (orFilter) =>
            supabaseAdmin
              .from("chat_messages")
              .select("*, chat_conversations!inner(store_id)")
              .in("chat_conversations.store_id", candidateStoreIds)
              .or(orFilter)
              .order("created_at", { ascending: false })
              .limit(1)
              .maybeSingle(),
          null
        );
        if (joinedMatch) {
          const { chat_conversations: _drop, ...cleanRow } = joinedMatch as any;
          matchedRow = cleanRow;
        }
      }

      // 3. Fallback adicional via UUID determinístico por conversas recentes da loja ou coluna metadata (quando existir)
      if (!matchedRow && candidateStoreIds.length > 0 && !detectedMissingChatMessageCols.has("metadata")) {
        const { data: metaMatch, error: metaErr } = await supabaseAdmin
          .from("chat_messages")
          .select("*, chat_conversations!inner(store_id)")
          .in("chat_conversations.store_id", candidateStoreIds)
          .or(`metadata->>id.eq.${cleanKey},metadata->key->>id.eq.${cleanKey},metadata->>key_id.eq.${cleanKey}`)
          .order("created_at", { ascending: false })
          .limit(1)
          .maybeSingle();
        if (metaErr && extractMissingColumnFromPgError(metaErr)) {
          detectedMissingChatMessageCols.add("metadata");
        } else if (metaMatch) {
          const { chat_conversations: _drop, ...cleanRow } = metaMatch as any;
          matchedRow = cleanRow;
        }
      }
    } catch (err: any) {
      console.warn("[ChatStore] Aviso ao localizar mensagem revogada no Supabase:", err?.message || err);
    }

    if (!matchedRow) {
      const storeConvSet = new Set(
        this.conversations
          .filter((c) => candidateStoreIds.length === 0 || candidateStoreIds.includes(String(c.store_id || "").trim()))
          .map((c) => c.id)
      );
      matchedRow =
        this.messages.find((m) => {
          if (candidateStoreIds.length > 0 && m.conversation_id && convId !== m.conversation_id && !storeConvSet.has(m.conversation_id)) {
            return false;
          }
          const anyM = m as any;
          return (
            (isValidUuid(cleanKey) && m.id === cleanKey) ||
            (deterministicUuid && m.id === deterministicUuid) ||
            m.remote_id === cleanKey ||
            anyM.external_id === cleanKey ||
            anyM.whatsapp_message_id === cleanKey ||
            anyM.provider_message_id === cleanKey
          );
        }) || null;
    }

    if (!matchedRow) {
      return { updated: false };
    }

    if (matchedRow.is_deleted === true || matchedRow.content === "🚫 Mensagem apagada") {
      return {
        updated: false,
        message: this.formatDbMessageRow(matchedRow),
        conversationId: matchedRow.conversation_id,
      };
    }

    const fromMe = Boolean(opts?.fromMe ?? (matchedRow.sender_type === "USER" || matchedRow.sender_type === "BOT"));
    const delRes = await this.softDeleteMessage({
      storeId: cleanStoreId || null,
      messageRow: matchedRow,
      deletedBy: fromMe ? "WhatsApp (aparelho)" : "Cliente (WhatsApp)",
      isInternal: Boolean(matchedRow.is_private),
    });

    console.log(`[ChatStore] 🚫 Mensagem revogada sincronizada (id=${delRes.message.id}, remote_id=${cleanKey}, conv=${matchedRow.conversation_id})`);
    return {
      updated: true,
      message: delRes.message,
      conversationId: matchedRow.conversation_id,
    };
  }

  /**
   * Sincronização sob demanda do histórico recente via Evolution API v2.
   * Limites rígidos: máximo 100 conversas recentes x 20 mensagens por conversa.
   * Deduplicação obrigatória por key.id (remote_id / UUID determinístico).
   * ZERO disparo de IA, bot, boas-vindas, CSAT, áudio ou notificações.
   */
  public async syncRecentHistoryFromEvolution(params: {
    storeId: string;
    evolutionUrl: string;
    evolutionKey: string;
    instanceName: string;
    inboxId?: string | null;
    maxChats?: number;
    maxMessagesPerChat?: number;
  }): Promise<{ syncedChats: number; syncedMessages: number; skippedDuplicates: number }> {
    const storeId = String(params.storeId || "").trim();
    const cleanStoreId = storeId.replace(/^store_/, "").trim();
    const baseUrl = String(params.evolutionUrl || "").trim().replace(/\/+$/, "");
    const apiKey = String(params.evolutionKey || "").trim();
    const cleanInstance = String(params.instanceName || "").trim();

    if (!cleanStoreId || !baseUrl || !apiKey || !cleanInstance) {
      throw new Error("Configuração da Evolution API incompleta para sincronização de histórico.");
    }

    // Limites rígidos server-side para proteção de memória e Supabase
    const MAX_CHATS = Math.min(Math.max(1, Number(params.maxChats || 100)), 100);
    const MAX_MESSAGES_PER_CHAT = Math.min(Math.max(1, Number(params.maxMessagesPerChat || 20)), 20);
    const BATCH_SIZE = 4;

    const parseTimestampMs = (raw: any): number => {
      if (raw === null || raw === undefined) return 0;
      if (typeof raw === "object" && typeof raw.low === "number") {
        const val = Number(raw.low);
        if (!Number.isFinite(val) || val <= 0) return 0;
        return val < 1e12 ? val * 1000 : val;
      }
      if (typeof raw === "number") {
        if (!Number.isFinite(raw) || raw <= 0) return 0;
        return raw < 1e12 ? raw * 1000 : raw;
      }
      const str = String(raw).trim();
      if (!str) return 0;
      if (/^\d+$/.test(str)) {
        const num = Number(str);
        if (!Number.isFinite(num) || num <= 0) return 0;
        return num < 1e12 ? num * 1000 : num;
      }
      const parsed = Date.parse(str);
      return Number.isFinite(parsed) && parsed > 0 ? parsed : 0;
    };

    const evoPostJson = async (endpointPath: string, bodyObj: Record<string, any>, timeoutMs: number): Promise<any> => {
      const controller = new AbortController();
      const timer = setTimeout(() => controller.abort(), timeoutMs);
      try {
        const resp = await fetch(`${baseUrl}${endpointPath}`, {
          method: "POST",
          headers: {
            "Content-Type": "application/json",
            apikey: apiKey,
          },
          body: JSON.stringify(bodyObj),
          signal: controller.signal,
        });
        const text = await resp.text().catch(() => "");
        let parsed: any = null;
        try {
          parsed = text ? JSON.parse(text) : null;
        } catch {
          parsed = null;
        }
        if (!resp.ok) {
          const detail = parsed?.message || parsed?.error || text.slice(0, 180) || `HTTP ${resp.status}`;
          throw new Error(`Evolution API retornou HTTP ${resp.status}: ${detail}`);
        }
        return parsed;
      } finally {
        clearTimeout(timer);
      }
    };

    const unwrapInnerMessage = (msgNode: any): any => {
      let cur = msgNode;
      for (let depth = 0; depth < 6 && cur && typeof cur === "object"; depth++) {
        if (cur.ephemeralMessage?.message) {
          cur = cur.ephemeralMessage.message;
        } else if (cur.viewOnceMessage?.message) {
          cur = cur.viewOnceMessage.message;
        } else if (cur.viewOnceMessageV2?.message) {
          cur = cur.viewOnceMessageV2.message;
        } else if (cur.viewOnceMessageV2Extension?.message) {
          cur = cur.viewOnceMessageV2Extension.message;
        } else if (cur.documentWithCaptionMessage?.message) {
          cur = cur.documentWithCaptionMessage.message;
        } else if (cur.editedMessage?.message) {
          cur = cur.editedMessage.message;
        } else {
          break;
        }
      }
      return cur && typeof cur === "object" ? cur : {};
    };

    const isDirectPublicMediaUrl = (urlStr?: string): boolean => {
      if (!urlStr || typeof urlStr !== "string") return false;
      if (urlStr.startsWith("http://") || urlStr.startsWith("https://")) {
        return !(
          urlStr.includes("whatsapp.net") ||
          urlStr.includes("whatsapp.com") ||
          urlStr.includes("localhost") ||
          urlStr.includes("127.0.0.1")
        );
      }
      return false;
    };

    // Resolve inbox_id padrão para conversas novas criadas pelo histórico (sem alterar conversas existentes)
    let defaultInboxId: string | null = isValidUuid(params.inboxId) ? String(params.inboxId).trim() : null;
    if (!defaultInboxId) {
      try {
        const { data: instRow } = await supabaseAdmin
          .from("whatsapp_instances")
          .select("id")
          .eq("instance_name", cleanInstance)
          .limit(1)
          .maybeSingle();

        if (instRow?.id && isValidUuid(instRow.id)) {
          const { data: linkedInbox } = await supabaseAdmin
            .from("inboxes")
            .select("id")
            .eq("whatsapp_instance_id", instRow.id)
            .limit(1)
            .maybeSingle();
          if (isValidUuid(linkedInbox?.id)) {
            defaultInboxId = linkedInbox.id;
          }
        }
      } catch (_) {}
    }
    if (!defaultInboxId) {
      try {
        const candidateStoreIds = Array.from(new Set([storeId, cleanStoreId].filter(Boolean)));
        const { data: firstInbox } = await supabaseAdmin
          .from("inboxes")
          .select("id")
          .in("store_id", candidateStoreIds)
          .order("created_at", { ascending: true })
          .limit(1)
          .maybeSingle();
        if (isValidUuid(firstInbox?.id)) {
          defaultInboxId = firstInbox.id;
        }
      } catch (_) {}
    }

    // PASSO A.0: Mapa auxiliar defensivo de contatos (POST /chat/findContacts/{instance}) dentro de try/catch com timeout curto
    let contactsMap = new Map<string, EvolutionContactInfo>();
    try {
      contactsMap = await evolutionApiService.fetchContactsMap({
        instanceName: cleanInstance,
        evolutionUrl: baseUrl,
        evolutionKey: apiKey,
        timeoutMs: 5000,
        forceRefresh: true,
      });
    } catch (_) {
      contactsMap = new Map<string, EvolutionContactInfo>();
    }

    // Dicionário agregado lid -> telefone real (@s.whatsapp.net) alimentado por fetchGroupParticipantsMap durante a Fase 1
    const aggregatedGroupLidPhoneMap = new Map<string, string>(
      evolutionApiService.getKnownGroupLidPhoneMap(cleanInstance)
    );

    // PASSO A: Buscar lista de conversas recentes na Evolution API v2
    const findChatsRaw = await evoPostJson(
      `/chat/findChats/${encodeURIComponent(cleanInstance)}`,
      {},
      12000
    );

    const rawChatList: any[] = Array.isArray(findChatsRaw)
      ? findChatsRaw
      : Array.isArray(findChatsRaw?.chats)
        ? findChatsRaw.chats
        : Array.isArray(findChatsRaw?.records)
          ? findChatsRaw.records
          : Array.isArray(findChatsRaw?.data)
            ? findChatsRaw.data
            : [];

    const normalizedChatsMap = new Map<string, {
      queryJid: string;
      remoteJid: string;
      isGroup: boolean;
      isLid: boolean;
      nameHint: string;
      sortTs: number;
      rawChatKeys: string[];
    }>();

    for (const chat of rawChatList) {
      if (!chat || typeof chat !== "object") continue;

      const rawJidCandidate = String(
        chat.remoteJid ||
        chat.jid ||
        (typeof chat.id === "string" && chat.id.includes("@") ? chat.id : "") ||
        chat.lastMessage?.key?.remoteJid ||
        ""
      ).trim();

      if (!rawJidCandidate) continue;
      const lowerJid = rawJidCandidate.toLowerCase();
      if (
        lowerJid === "status@broadcast" ||
        lowerJid.endsWith("@broadcast") ||
        lowerJid.endsWith("@newsletter")
      ) {
        continue;
      }

      const isGroup = lowerJid.endsWith("@g.us");
      const isPrivate = lowerJid.endsWith("@s.whatsapp.net");
      const isLid = lowerJid.endsWith("@lid");
      if (!isGroup && !isPrivate && !isLid) continue;

      // Resolução inicial para @lid: campos do chat/lastMessage -> contactsMap -> aggregatedGroupLidPhoneMap
      let resolvedJid = rawJidCandidate;
      if (isLid) {
        const lidPrefix = rawJidCandidate.split("@")[0].split(":")[0].replace(/\D/g, "");
        const chatPhoneCandidates = [
          chat.remoteJidAlt,
          chat.lastMessage?.key?.remoteJidAlt,
          chat.senderPn,
          chat.lastMessage?.key?.senderPn,
          chat.participantAlt,
          chat.lastMessage?.key?.participantAlt,
          chat.participantPn,
          chat.lastMessage?.key?.participantPn,
          chat.phoneNumber,
        ];
        for (const cand of chatPhoneCandidates) {
          const normalizedReal = normalizeRealPhoneJid(cand, lidPrefix);
          if (normalizedReal) {
            resolvedJid = normalizedReal;
            break;
          }
        }
        if (resolvedJid.toLowerCase().endsWith("@lid")) {
          const mappedChatContact = lookupContactInMap(contactsMap, [rawJidCandidate]);
          if (mappedChatContact?.realPhoneJid && mappedChatContact.realPhoneJid.toLowerCase().endsWith("@s.whatsapp.net")) {
            resolvedJid = mappedChatContact.realPhoneJid;
          }
        }
        if (resolvedJid.toLowerCase().endsWith("@lid")) {
          const fromGroupMap = lookupLidPhoneInMap(aggregatedGroupLidPhoneMap, [rawJidCandidate]);
          if (fromGroupMap) {
            resolvedJid = fromGroupMap;
          }
        }
      }

      if (!isGroup && !resolvedJid.toLowerCase().endsWith("@lid")) {
        const digitsOnly = resolvedJid.split("@")[0].split(":")[0].replace(/\D/g, "");
        if (digitsOnly.length < 6) continue;
      }

      // Ordenação pelo timestamp real mais recente (normalizando segundos vs milissegundos)
      const sortTs = Math.max(
        parseTimestampMs(chat.lastMessage?.messageTimestamp),
        parseTimestampMs(chat.lastMessage?.timestamp),
        parseTimestampMs(chat.conversationTimestamp),
        parseTimestampMs(chat.lastMsgTimestamp),
        parseTimestampMs(chat.updatedAt),
        parseTimestampMs(chat.timestamp),
        parseTimestampMs(chat.t)
      );

      const rawNameHint = isGroup
        ? String(chat.subject || chat.name || "").trim()
        : String(chat.name || chat.pushName || chat.verifiedName || "").trim();

      const dedupKey = isGroup
        ? resolvedJid
        : (resolvedJid.toLowerCase().endsWith("@s.whatsapp.net")
            ? resolvedJid.split("@")[0].split(":")[0].replace(/\D/g, "")
            : resolvedJid.toLowerCase());

      const existing = normalizedChatsMap.get(dedupKey);
      if (!existing || sortTs > existing.sortTs) {
        normalizedChatsMap.set(dedupKey, {
          queryJid: rawJidCandidate,
          remoteJid: resolvedJid,
          isGroup,
          isLid,
          nameHint: rawNameHint || existing?.nameHint || "",
          sortTs,
          rawChatKeys: Object.keys(chat).slice(0, 25),
        });
      }
    }

    const selectedChats = Array.from(normalizedChatsMap.values())
      .sort((a, b) => b.sortTs - a.sortTs)
      .slice(0, MAX_CHATS);

    // REGRA 1: Processa conversas reais (@s.whatsapp.net e @g.us) PRIMEIRO, deixando @lid para o FINAL do lote
    const realChats = selectedChats.filter((c) => !c.remoteJid.toLowerCase().endsWith("@lid"));
    const lidChats = selectedChats.filter((c) => c.remoteJid.toLowerCase().endsWith("@lid"));

    const resolvedStoreIds = await resolveStoreCandidateIds(cleanStoreId).catch(() => [] as string[]);
    const candidateStoreIds = Array.from(
      new Set([storeId, cleanStoreId, ...resolvedStoreIds].filter(Boolean))
    );

    // Mapa em memória (remote_id -> conversation_id) populado pela Fase 1 para match instantâneo na Fase 2 (@lid)
    const syncedRemoteIdToConvId = new Map<string, string>();

    let syncedChats = 0;
    let syncedMessages = 0;
    let skippedDuplicates = 0;
    let ignoredUnresolvedLidChats = 0;
    let fetchProfileCallsCount = 0;
    const MAX_FETCH_PROFILE_CALLS = 10;
    let loggedUnresolvedLidDiagnostic = false;

    // PASSO B & C: Processa em pequenos lotes com try/catch individual por conversa
    const processSingleChat = async (chatItem: {
      queryJid: string;
      remoteJid: string;
      isGroup: boolean;
      isLid: boolean;
      nameHint: string;
      sortTs: number;
      rawChatKeys: string[];
    }) => {
      try {
        const { queryJid, isGroup, isLid, nameHint } = chatItem;
        let resolvedRemoteJid = chatItem.remoteJid;

        // Para grupos, busca defensivamente o mapa de participantes (lid -> @s.whatsapp.net) com cache 5 min
        // e alimenta o dicionário agregado reutilizado tanto no grupo quanto nos chats @lid da Fase 2.
        let groupLidPhoneMap: Map<string, string> | null = null;
        if (isGroup) {
          try {
            groupLidPhoneMap = await evolutionApiService.fetchGroupParticipantsMap({
              instanceName: cleanInstance,
              groupJid: resolvedRemoteJid,
              evolutionUrl: baseUrl,
              evolutionKey: apiKey,
              timeoutMs: 8000,
            });
            for (const [lidKey, phoneJidVal] of groupLidPhoneMap.entries()) {
              if (!aggregatedGroupLidPhoneMap.has(lidKey)) {
                aggregatedGroupLidPhoneMap.set(lidKey, phoneJidVal);
              }
            }
          } catch (_) {
            groupLidPhoneMap = null;
          }
        }

        const findMsgsRaw = await evoPostJson(
          `/chat/findMessages/${encodeURIComponent(cleanInstance)}`,
          {
            where: { key: { remoteJid: queryJid } },
            limit: MAX_MESSAGES_PER_CHAT,
            offset: MAX_MESSAGES_PER_CHAT,
            page: 1,
          },
          9000
        );

        const rawMsgList: any[] = Array.isArray(findMsgsRaw)
          ? findMsgsRaw
          : Array.isArray(findMsgsRaw?.messages?.records)
            ? findMsgsRaw.messages.records
            : Array.isArray(findMsgsRaw?.messages)
              ? findMsgsRaw.messages
              : Array.isArray(findMsgsRaw?.records)
                ? findMsgsRaw.records
                : Array.isArray(findMsgsRaw?.data)
                  ? findMsgsRaw.data
                  : [];

        // Resolução completa de @lid -> @s.whatsapp.net inspecionando TODAS as mensagens, contactsMap e participantes de grupos
        const lidPrefix = queryJid.toLowerCase().endsWith("@lid")
          ? queryJid.split("@")[0].split(":")[0].replace(/\D/g, "")
          : "";

        if (isLid && resolvedRemoteJid.toLowerCase().endsWith("@lid")) {
          for (const m of rawMsgList) {
            const msgCandidates = [
              m?.key?.remoteJidAlt,
              m?.remoteJidAlt,
              m?.key?.senderPn,
              m?.senderPn,
              m?.key?.participantAlt,
              m?.participantAlt,
              m?.key?.participantPn,
              m?.participantPn,
              m?.phoneNumber,
              m?.key?.phoneNumber,
              m?.key?.remoteJid,
              m?.remoteJid,
            ];
            let matchedReal = "";
            for (const cand of msgCandidates) {
              const normalized = normalizeRealPhoneJid(cand, lidPrefix);
              if (normalized) {
                matchedReal = normalized;
                break;
              }
            }
            if (matchedReal) {
              resolvedRemoteJid = matchedReal;
              break;
            }
          }
        }

        if (isLid && resolvedRemoteJid.toLowerCase().endsWith("@lid")) {
          const contactEntry = lookupContactInMap(contactsMap, [queryJid, resolvedRemoteJid]);
          if (contactEntry?.realPhoneJid && contactEntry.realPhoneJid.toLowerCase().endsWith("@s.whatsapp.net")) {
            resolvedRemoteJid = contactEntry.realPhoneJid;
          }
        }

        if (isLid && resolvedRemoteJid.toLowerCase().endsWith("@lid")) {
          const fromGroupParticipants = lookupLidPhoneInMap(aggregatedGroupLidPhoneMap, [queryJid, resolvedRemoteJid]);
          if (fromGroupParticipants) {
            resolvedRemoteJid = fromGroupParticipants;
          }
        }

        // Varre TODAS as mensagens com key.fromMe === false para extrair msg.pushName na raiz do objeto (NUNCA fromMe: true)
        let bestInboundRootPushName = "";
        if (!isGroup) {
          const sortedRawInbound = rawMsgList
            .filter((m) => m && typeof m === "object" && !Boolean(m.key?.fromMe ?? m.fromMe ?? false))
            .map((m) => ({
              pushName: String(m.pushName || m.verifiedName || "").trim(),
              tsMs:
                parseTimestampMs(m.messageTimestamp) ||
                parseTimestampMs(m.timestamp) ||
                parseTimestampMs(m.createdAt) ||
                0,
            }))
            .sort((a, b) => b.tsMs - a.tsMs);

          for (const item of sortedRawInbound) {
            if (isReadableContactLabel(item.pushName, resolvedRemoteJid) && isReadableContactLabel(item.pushName, queryJid)) {
              bestInboundRootPushName = item.pushName;
              break;
            }
          }
        }

        // Prioridade de nome legível para chats privados:
        // a) fetchContactsMap (tanto pelo @lid quanto pelo telefone @s.whatsapp.net resolvido)
        // b) chat.name / chat.pushName (somente se não for numérico nem terminar em @lid)
        // c) msg.pushName (raiz da mensagem) percorrendo todas as mensagens com fromMe === false
        // d) fetchProfileName (último recurso, limitado por sync)
        let profileFallback: { name: string; wuid: string; realPhoneJid: string } | null = null;
        const resolveCurrentReadableName = (currentRemoteJid: string, currentPhone: string): string => {
          const mapped = lookupContactInMap(contactsMap, [queryJid, currentRemoteJid, currentPhone]);
          const mappedNameCand = mapped?.name || mapped?.pushName || "";
          if (isReadableContactLabel(mappedNameCand, currentPhone) && isReadableContactLabel(mappedNameCand, queryJid)) {
            return mappedNameCand;
          }
          if (isReadableContactLabel(nameHint, currentPhone) && isReadableContactLabel(nameHint, queryJid)) {
            return nameHint;
          }
          if (isReadableContactLabel(bestInboundRootPushName, currentPhone) && isReadableContactLabel(bestInboundRootPushName, queryJid)) {
            return bestInboundRootPushName;
          }
          if (profileFallback?.name && isReadableContactLabel(profileFallback.name, currentPhone)) {
            return profileFallback.name;
          }
          return "";
        };

        const prelimPhone = resolvedRemoteJid.toLowerCase().endsWith("@s.whatsapp.net")
          ? resolvedRemoteJid.replace(/@s\.whatsapp\.net$/i, "").split(":")[0].replace(/\D/g, "")
          : resolvedRemoteJid;

        if (
          !isGroup &&
          fetchProfileCallsCount < MAX_FETCH_PROFILE_CALLS &&
          (resolvedRemoteJid.toLowerCase().endsWith("@lid") || !resolveCurrentReadableName(resolvedRemoteJid, prelimPhone))
        ) {
          const needsProfileForLid = resolvedRemoteJid.toLowerCase().endsWith("@lid");
          const needsProfileForName = !resolveCurrentReadableName(resolvedRemoteJid, prelimPhone);
          if (needsProfileForLid || needsProfileForName) {
            fetchProfileCallsCount++;
            profileFallback = await evolutionApiService.fetchProfileName({
              instanceName: cleanInstance,
              jid: resolvedRemoteJid.toLowerCase().endsWith("@lid") ? queryJid : resolvedRemoteJid,
              evolutionUrl: baseUrl,
              evolutionKey: apiKey,
              timeoutMs: 5000,
            });
            if (
              resolvedRemoteJid.toLowerCase().endsWith("@lid") &&
              profileFallback?.realPhoneJid &&
              profileFallback.realPhoneJid.toLowerCase().endsWith("@s.whatsapp.net")
            ) {
              resolvedRemoteJid = profileFallback.realPhoneJid;
            }
          }
        }

        const remoteJid = resolvedRemoteJid;
        const isUnresolvedLid = !isGroup && remoteJid.toLowerCase().endsWith("@lid");

        // Preserva JID completo para @g.us e extrai dígitos reais para @s.whatsapp.net
        let phone = "";
        if (isGroup || isUnresolvedLid) {
          phone = remoteJid;
        } else {
          phone = remoteJid.replace(/@s\.whatsapp\.net$/i, "").replace(/@g\.us$/i, "");
          if (phone.includes(":")) {
            phone = phone.split(":")[0];
          }
          phone = phone.replace(/\D/g, "");
        }
        if (!phone) return;

        const bestReadablePrivateName = !isGroup ? resolveCurrentReadableName(remoteJid, phone) : "";

        interface ParsedHistMsg {
          externalId: string;
          fromMe: boolean;
          senderType: "USER" | "CUSTOMER";
          content: string;
          mediaType: string;
          mediaUrl: string | null;
          tsMs: number;
          createdAtIso: string;
          inboundPushName: string;
        }

        const parsedMsgs: ParsedHistMsg[] = [];
        for (const m of rawMsgList) {
          if (!m || typeof m !== "object") continue;
          const externalId = String(m.key?.id || m.id || "").trim();
          if (!externalId) continue;

          if (m.messageStubType === 1 || m.messageStubType === 68) continue;

          const inner = unwrapInnerMessage(m.message || {});
          if (
            inner.protocolMessage ||
            inner.reactionMessage ||
            m.messageType === "reactionMessage" ||
            m.messageType === "protocolMessage"
          ) {
            continue;
          }

          let mediaType = "text";
          let mediaUrl: string | null = null;
          let text = "";
          const rawMsgType = String(m.messageType || m.type || "").trim();

          if (inner.imageMessage || rawMsgType === "imageMessage") {
            mediaType = "image";
            const img = inner.imageMessage || {};
            text = String(img.caption || m.caption || "[Imagem]").trim() || "[Imagem]";
            if (isDirectPublicMediaUrl(img.url)) mediaUrl = img.url;
          } else if (inner.audioMessage || rawMsgType === "audioMessage" || rawMsgType === "pttMessage") {
            mediaType = "audio";
            const aud = inner.audioMessage || {};
            text = "[Áudio]";
            if (isDirectPublicMediaUrl(aud.url)) mediaUrl = aud.url;
          } else if (
            inner.videoMessage ||
            inner.ptvMessage ||
            rawMsgType === "videoMessage" ||
            rawMsgType === "ptvMessage"
          ) {
            mediaType = "video";
            const vid = inner.videoMessage || inner.ptvMessage || {};
            text = String(vid.caption || m.caption || "[Vídeo]").trim() || "[Vídeo]";
            if (isDirectPublicMediaUrl(vid.url)) mediaUrl = vid.url;
          } else if (
            inner.documentMessage ||
            rawMsgType === "documentMessage" ||
            rawMsgType === "documentWithCaptionMessage"
          ) {
            mediaType = "document";
            const doc = inner.documentMessage || {};
            const docName = String(doc.fileName || doc.title || "").trim();
            const docCaption = String(doc.caption || m.caption || "").trim();
            text = docName
              ? (docCaption && docCaption !== docName ? `${docName} — ${docCaption}` : docName)
              : (docCaption || "[Documento]");
            if (isDirectPublicMediaUrl(doc.url)) mediaUrl = doc.url;
          } else if (inner.stickerMessage || rawMsgType === "stickerMessage") {
            mediaType = "sticker";
            text = "[Figurinha]";
          } else {
            mediaType = "text";
            text = String(
              inner.conversation ||
              inner.extendedTextMessage?.text ||
              inner.buttonsResponseMessage?.selectedDisplayText ||
              inner.listResponseMessage?.title ||
              inner.templateButtonReplyMessage?.selectedDisplayText ||
              m.text ||
              m.body ||
              ""
            ).trim();
            if (!text) continue; // Pula eventos internos sem texto nem mídia
          }

          const fromMe = Boolean(m.key?.fromMe ?? m.fromMe ?? false);
          const rawSenderPush = !fromMe ? String(m.pushName || m.verifiedName || "").trim() : "";

          if (isGroup && !fromMe) {
            const senderLabel = resolveGroupSenderLabel({
              pushName: rawSenderPush,
              participantAlt: String(m.key?.participantAlt || m.participantAlt || "").trim(),
              participantPn: String(m.key?.participantPn || m.participantPn || "").trim(),
              senderPn: String(m.key?.senderPn || m.senderPn || "").trim(),
              participant: String(m.key?.participant || m.participant || "").trim(),
              sender: String(m.sender || "").trim(),
              contactsMap,
              groupLidPhoneMap: groupLidPhoneMap || aggregatedGroupLidPhoneMap,
            });
            const expectedPrefix = `[${senderLabel}]:`;
            if (!text.startsWith(expectedPrefix)) {
              text = `${expectedPrefix} ${text}`.trim();
            }
          }

          const tsMs =
            parseTimestampMs(m.messageTimestamp) ||
            parseTimestampMs(m.timestamp) ||
            parseTimestampMs(m.createdAt) ||
            chatItem.sortTs ||
            Date.now();

          parsedMsgs.push({
            externalId,
            fromMe,
            senderType: fromMe ? "USER" : "CUSTOMER",
            content: text,
            mediaType,
            mediaUrl,
            tsMs,
            createdAtIso: new Date(tsMs).toISOString(),
            inboundPushName: !fromMe ? rawSenderPush : "",
          });
        }

        // Garante limite rígido das 20 mensagens mais recentes e ordena cronologicamente (antiga -> recente)
        const latestMsgs = parsedMsgs
          .sort((a, b) => b.tsMs - a.tsMs)
          .slice(0, MAX_MESSAGES_PER_CHAT)
          .reverse();

        if (latestMsgs.length === 0) return;

        const newestMsg = latestMsgs[latestMsgs.length - 1];
        const oldestMsg = latestMsgs[0];
        const nowIso = new Date().toISOString();

        let convId = "";
        let existingConv: {
          id: string;
          contact_id?: string | null;
          status?: string | null;
          kanban_stage?: string | null;
          stage?: string | null;
          last_message_at?: string | null;
          last_message_content?: string | null;
          unread_count?: number | null;
        } | null = null;

        if (isUnresolvedLid) {
          // REGRA 2: Deduplicação por key.id (remote_id) em chat_messages da MESMA loja ANTES de criar qualquer contato @lid
          const candidateRemoteIds = Array.from(
            new Set([
              ...latestMsgs.map((m) => m.externalId),
              ...rawMsgList
                .map((m) => String(m?.key?.id || m?.id || "").trim())
                .filter(Boolean),
            ])
          ).slice(0, 40);

          let matchedConvIdFromMemory: string | null = null;
          for (const rid of candidateRemoteIds) {
            const hitConvId = syncedRemoteIdToConvId.get(rid);
            if (hitConvId) {
              matchedConvIdFromMemory = hitConvId;
              break;
            }
          }

          if (matchedConvIdFromMemory) {
            const { data: memConv } = await supabaseAdmin
              .from("chat_conversations")
              .select("id, contact_id, status, kanban_stage, stage, last_message_at, last_message_content, unread_count")
              .eq("id", matchedConvIdFromMemory)
              .in("store_id", candidateStoreIds)
              .maybeSingle();
            if (memConv?.id) {
              existingConv = memConv;
              convId = memConv.id;
            }
          }

          if (!existingConv && candidateRemoteIds.length > 0) {
            const { data: matchedMsgs } = await supabaseAdmin
              .from("chat_messages")
              .select("conversation_id, remote_id")
              .in("remote_id", candidateRemoteIds)
              .limit(30);

            const matchedConvIds = Array.from(
              new Set(
                (matchedMsgs || [])
                  .map((r: any) => String(r?.conversation_id || "").trim())
                  .filter(Boolean)
              )
            );

            if (matchedConvIds.length > 0) {
              const { data: storeConvs } = await supabaseAdmin
                .from("chat_conversations")
                .select("id, contact_id, status, kanban_stage, stage, last_message_at, last_message_content, unread_count")
                .in("id", matchedConvIds)
                .in("store_id", candidateStoreIds)
                .limit(10);

              if (Array.isArray(storeConvs) && storeConvs.length > 0) {
                let chosenConv: any = storeConvs[0];
                if (storeConvs.length > 1) {
                  const contactIds = storeConvs
                    .map((c: any) => String(c?.contact_id || "").trim())
                    .filter(Boolean);
                  if (contactIds.length > 0) {
                    const { data: contactRows } = await supabaseAdmin
                      .from("chat_contacts")
                      .select("id, phone_number")
                      .in("id", contactIds);
                    const nonLidContactIds = new Set(
                      (contactRows || [])
                        .filter((ct: any) => {
                          const p = String(ct?.phone_number || "").trim().toLowerCase();
                          return p && !p.endsWith("@lid");
                        })
                        .map((ct: any) => String(ct.id))
                    );
                    const realPhoneConv = storeConvs.find((c: any) => nonLidContactIds.has(String(c?.contact_id || "")));
                    if (realPhoneConv) chosenConv = realPhoneConv;
                  }
                }
                existingConv = chosenConv;
                convId = chosenConv.id;
              }
            }
          }

          // Atualiza nome provisório (vazio, numérico ou @lid) no contato já vinculado à conversa reaproveitada
          if (existingConv?.contact_id && bestReadablePrivateName) {
            try {
              const { data: linkedCt } = await supabaseAdmin
                .from("chat_contacts")
                .select("id, name, phone_number")
                .eq("id", existingConv.contact_id)
                .maybeSingle();
              if (linkedCt?.id && !isReadableContactLabel(linkedCt.name, linkedCt.phone_number)) {
                await supabaseAdmin
                  .from("chat_contacts")
                  .update({ name: bestReadablePrivateName })
                  .eq("id", linkedCt.id);
              }
            } catch (_) {}
          }

          // REGRA 3: Se ainda continuar como @lid sem telefone @s.whatsapp.net e sem conversa existente na loja,
          // atualiza eventual contato @lid pré-existente com nome legível e ignora criação de novo fantasma.
          if (!existingConv || !convId) {
            if (bestReadablePrivateName) {
              try {
                const legacyLidContactId = stringToUuid(`contact_${queryJid}_${cleanStoreId}`);
                const { data: legacyCt } = await supabaseAdmin
                  .from("chat_contacts")
                  .select("id, name, phone_number")
                  .eq("id", legacyLidContactId)
                  .maybeSingle();
                if (legacyCt?.id && !isReadableContactLabel(legacyCt.name, legacyCt.phone_number)) {
                  await supabaseAdmin
                    .from("chat_contacts")
                    .update({ name: bestReadablePrivateName })
                    .eq("id", legacyCt.id);
                }
              } catch (_) {}
            }

            if (!loggedUnresolvedLidDiagnostic && (!bestReadablePrivateName || isUnresolvedLid)) {
              loggedUnresolvedLidDiagnostic = true;
              const firstMsg = rawMsgList[0];
              console.log(
                `[HistorySync][DiagnosticoLID] chatKeys=${JSON.stringify(chatItem.rawChatKeys)} ` +
                `firstMsgKeyKeys=${JSON.stringify(Object.keys(firstMsg?.key || {}))} ` +
                `contactsMapSize=${contactsMap.size} ` +
                `firstMsgHasPushName=${Boolean(String(firstMsg?.pushName || "").trim())} ` +
                `resolvedNameFound=${Boolean(bestReadablePrivateName)}`
              );
            }

            ignoredUnresolvedLidChats++;
            skippedDuplicates++;
            return;
          }
        } else {
          const contactId = stringToUuid(`contact_${phone}_${cleanStoreId}`);
          convId = stringToUuid(`conv_${phone}_${cleanStoreId}`);

          // 1. Upsert seguro em chat_contacts (respeitando store_id e sem sobrescrever nome real de grupo com pushName)
          let finalContactName = "";
          const { data: existingContact } = await supabaseAdmin
            .from("chat_contacts")
            .select("id, name")
            .eq("id", contactId)
            .maybeSingle();

          if (isGroup) {
            const currentName = String(existingContact?.name || "").trim();
            const needsLookup =
              !currentName ||
              currentName === remoteJid ||
              currentName === "Grupo WhatsApp";

            let resolvedSubject = nameHint && nameHint !== remoteJid && nameHint !== "Grupo WhatsApp" ? nameHint : "";
            if (!resolvedSubject && needsLookup) {
              try {
                const groupInfo = await evolutionApiService.fetchGroupInfo(cleanInstance, remoteJid, 3000);
                if (groupInfo?.subject && groupInfo.subject.trim()) {
                  resolvedSubject = groupInfo.subject.trim();
                }
              } catch (_) {}
            }

            if (existingContact) {
              if (needsLookup && resolvedSubject) {
                finalContactName = resolvedSubject;
                await supabaseAdmin.from("chat_contacts").update({ name: finalContactName }).eq("id", contactId);
              } else {
                finalContactName = currentName || "Grupo WhatsApp";
              }
            } else {
              finalContactName = resolvedSubject || "Grupo WhatsApp";
              await supabaseAdmin.from("chat_contacts").insert([{
                id: contactId,
                store_id: cleanStoreId,
                phone_number: phone,
                name: finalContactName,
                created_at: oldestMsg.createdAtIso || nowIso,
              }]);
            }
          } else {
            const bestPrivateName = bestReadablePrivateName || phone;
            if (existingContact) {
              const currentName = String(existingContact.name || "").trim();
              const currentNameIsPlaceholder = !isReadableContactLabel(currentName, phone);
              if ((!currentName || currentNameIsPlaceholder) && bestReadablePrivateName) {
                if (bestReadablePrivateName !== currentName) {
                  finalContactName = bestReadablePrivateName;
                  await supabaseAdmin.from("chat_contacts").update({ name: finalContactName }).eq("id", contactId);
                } else {
                  finalContactName = currentName || phone;
                }
              } else {
                finalContactName = currentName || bestPrivateName;
              }
            } else {
              finalContactName = bestPrivateName;
              await supabaseAdmin.from("chat_contacts").insert([{
                id: contactId,
                store_id: cleanStoreId,
                phone_number: phone,
                name: finalContactName,
                created_at: oldestMsg.createdAtIso || nowIso,
              }]);
            }
          }

          // 2. Upsert seguro em chat_conversations (sem reabrir conversas finalizadas e sem ativar bot/IA)
          const { data: fetchedExistingConv } = await supabaseAdmin
            .from("chat_conversations")
            .select("id, contact_id, status, kanban_stage, stage, last_message_at, last_message_content, unread_count")
            .eq("id", convId)
            .maybeSingle();

          existingConv = fetchedExistingConv || null;

          if (!existingConv) {
            const newConvPayload = sanitizeChatConversationPayload({
              id: convId,
              store_id: storeId,
              contact_id: contactId,
              inbox_id: defaultInboxId,
              last_message_at: newestMsg.createdAtIso,
              last_message_content: newestMsg.content.slice(0, 500),
              unread_count: 0,
              is_bot_active: false,
              is_human_controlled: true,
              status: "human",
              kanban_stage: "em_atendimento",
              stage: "em_atendimento",
              bot_interaction_count: 0,
              bot_handoff_reason: isGroup ? "GROUP_MANUAL_ONLY" : "HISTORY_SYNC_IMPORT",
              created_at: oldestMsg.createdAtIso || newestMsg.createdAtIso,
              updated_at: newestMsg.createdAtIso,
            });

            const { error: convInsErr } = await supabaseAdmin
              .from("chat_conversations")
              .insert([newConvPayload]);

            if (convInsErr && convInsErr.code !== "23505") {
              console.warn(`[HistorySync] Aviso ao criar conversa ${convId}:`, convInsErr.message);
              return;
            }
          }

          // Se este chat começou como @lid e foi resolvido para telefone real (55...), unifica eventual registro antigo @lid
          if (isLid && !isUnresolvedLid && queryJid !== phone) {
            await this.reconcileResolvedLidContact({
              cleanStoreId,
              rawLidJid: queryJid,
              realPhone: phone,
              realContactId: contactId,
              realConvId: convId,
              readableName: bestReadablePrivateName,
            });
          }
        }

        if (existingConv) {
          // Conversa já existe: NÃO reabre finalizadas e NÃO altera status/bot; atualiza preview apenas se a mensagem importada for mais recente
          const existingLastMs = parseTimestampMs(existingConv.last_message_at);
          if (!existingLastMs || newestMsg.tsMs > existingLastMs) {
            const updatePayload = sanitizeChatConversationPayload({
              last_message_at: newestMsg.createdAtIso,
              last_message_content: newestMsg.content.slice(0, 500),
              updated_at: newestMsg.createdAtIso,
            });
            await supabaseAdmin
              .from("chat_conversations")
              .update(updatePayload)
              .eq("id", convId);
          }
        }

        // 3. Inserção deduplicada de cada mensagem preservando created_at original (sem disparar IA nem notificações)
        let chatHadAnyActivity = false;
        for (const msgItem of latestMsgs) {
          if (!isUnresolvedLid) {
            syncedRemoteIdToConvId.set(msgItem.externalId, convId);
          }

          const deterministicMsgId = /^[0-9a-f-]{36}$/i.test(msgItem.externalId)
            ? msgItem.externalId
            : stringToUuid(`msg_${msgItem.externalId}_${convId}`);

          const alreadyExists = await this.findExistingMessageByRemoteId(
            convId,
            msgItem.externalId,
            deterministicMsgId
          );

          if (alreadyExists) {
            skippedDuplicates++;
            continue;
          }

          const insertRes = await this.safeInsertChatMessage({
            id: deterministicMsgId,
            conversation_id: convId,
            sender_type: msgItem.senderType,
            content: msgItem.content,
            media_url: msgItem.mediaUrl,
            media_type: msgItem.mediaType,
            remote_id: msgItem.externalId,
            message_ack: msgItem.fromMe ? "SENT" : undefined,
            is_private: false,
            created_at: msgItem.createdAtIso,
          });

          if (insertRes.duplicate) {
            skippedDuplicates++;
          } else if (insertRes.inserted) {
            syncedMessages++;
            chatHadAnyActivity = true;
            rememberRemoteKeyMapping(convId, msgItem.externalId, deterministicMsgId);
          }
        }

        if (!isUnresolvedLid) {
          for (const rawM of rawMsgList) {
            const rawExtId = String(rawM?.key?.id || rawM?.id || "").trim();
            if (rawExtId && !syncedRemoteIdToConvId.has(rawExtId)) {
              syncedRemoteIdToConvId.set(rawExtId, convId);
            }
          }
        }

        if (chatHadAnyActivity || !existingConv) {
          syncedChats++;
        }
      } catch (chatErr: any) {
        console.warn(`[HistorySync] Falha isolada ao sincronizar conversa ${chatItem.remoteJid}:`, chatErr?.message || chatErr);
      }
    };

    // Fase 1: Conversas reais (@s.whatsapp.net e @g.us) primeiro
    for (let i = 0; i < realChats.length; i += BATCH_SIZE) {
      const batch = realChats.slice(i, i + BATCH_SIZE);
      await Promise.all(batch.map((c) => processSingleChat(c)));
    }

    // Fase 2: Conversas @lid somente ao final, após todas as conversas reais e seus remote_id já estarem no banco/mapa
    for (let i = 0; i < lidChats.length; i += BATCH_SIZE) {
      const batch = lidChats.slice(i, i + BATCH_SIZE);
      await Promise.all(batch.map((c) => processSingleChat(c)));
    }

    console.log(
      `[HistorySync] ✅ Sincronização sob demanda concluída para loja "${storeId}" (instância "${cleanInstance}"): ` +
      `syncedChats=${syncedChats}, syncedMessages=${syncedMessages}, skippedDuplicates=${skippedDuplicates}, ignoredUnresolvedLidChats=${ignoredUnresolvedLidChats}`
    );

    return {
      syncedChats,
      syncedMessages,
      skippedDuplicates,
    };
  }

  /**
   * Unifica defensivamente um contato salvo anteriormente como `@lid` quando o telefone real `55...`
   * é descoberto, evitando duplicatas e preservando eventual nome legível já existente.
   */
  private async reconcileResolvedLidContact(params: {
    cleanStoreId: string;
    rawLidJid: string;
    realPhone: string;
    realContactId: string;
    realConvId: string;
    readableName?: string;
  }): Promise<void> {
    try {
      const { cleanStoreId, rawLidJid, realPhone, realContactId, realConvId, readableName } = params;
      if (!rawLidJid || !rawLidJid.toLowerCase().endsWith("@lid") || !realPhone) return;

      const lidContactId = stringToUuid(`contact_${rawLidJid}_${cleanStoreId}`);
      if (lidContactId === realContactId) return;

      const { data: oldLidContact } = await supabaseAdmin
        .from("chat_contacts")
        .select("id, name, phone_number")
        .eq("id", lidContactId)
        .maybeSingle();

      if (!oldLidContact?.id) return;

      // Se o contato real ainda estiver com nome provisório e o contato antigo @lid tinha nome legível, herda-o
      const inheritedName =
        (readableName && isReadableContactLabel(readableName, realPhone) ? readableName : "") ||
        (isReadableContactLabel(oldLidContact.name, rawLidJid) ? String(oldLidContact.name).trim() : "");

      if (inheritedName) {
        const { data: realCt } = await supabaseAdmin
          .from("chat_contacts")
          .select("id, name")
          .eq("id", realContactId)
          .maybeSingle();
        if (realCt?.id && !isReadableContactLabel(realCt.name, realPhone)) {
          await supabaseAdmin
            .from("chat_contacts")
            .update({ name: inheritedName })
            .eq("id", realContactId);
        }
      }

      // Verifica se há conversa antiga vinculada ao contato @lid e migra mensagens não duplicadas para a conversa real
      const { data: oldLidConvs } = await supabaseAdmin
        .from("chat_conversations")
        .select("id")
        .eq("contact_id", lidContactId);

      const { data: realConvExists } = await supabaseAdmin
        .from("chat_conversations")
        .select("id")
        .eq("id", realConvId)
        .maybeSingle();

      if (Array.isArray(oldLidConvs) && oldLidConvs.length > 0 && realConvExists?.id) {
        for (const oldConv of oldLidConvs) {
          if (!oldConv?.id || oldConv.id === realConvId) continue;

          const { data: oldMsgs } = await supabaseAdmin
            .from("chat_messages")
            .select("id, remote_id")
            .eq("conversation_id", oldConv.id)
            .limit(100);

          for (const om of oldMsgs || []) {
            if (om?.remote_id) {
              const dup = await this.findExistingMessageByRemoteId(realConvId, om.remote_id, om.id);
              if (dup) continue;
            }
            await supabaseAdmin
              .from("chat_messages")
              .update({ conversation_id: realConvId })
              .eq("id", om.id);
          }

          // Remove eventual duplicata vazia de chat_conversations vinculada ao @lid
          const { count: remainingMsgs } = await supabaseAdmin
            .from("chat_messages")
            .select("id", { count: "exact", head: true })
            .eq("conversation_id", oldConv.id);

          if (!remainingMsgs || remainingMsgs === 0) {
            await supabaseAdmin.from("chat_conversations").delete().eq("id", oldConv.id);
          }
        }
      }

      // Só remove o contato antigo @lid se não houver mais nenhuma conversa apontando para ele
      const { count: remainingConvs } = await supabaseAdmin
        .from("chat_conversations")
        .select("id", { count: "exact", head: true })
        .eq("contact_id", lidContactId);

      if (!remainingConvs || remainingConvs === 0) {
        await supabaseAdmin.from("chat_contacts").delete().eq("id", lidContactId);
      }
    } catch (_) {
      // Operação defensiva — nunca interrompe o fluxo principal
    }
  }

  /**
   * Sincroniza contatos salvos na agenda da Evolution API (POST /chat/findContacts/{instance})
   * exclusivamente na tabela `chat_contacts` da loja atual (`store_id`).
   * - Nunca cria registros em `chat_conversations` nem dispara mensagens/notificações/IA.
   * - Filtra apenas contatos reais `@s.whatsapp.net` com número válido e nome legível
   *   (ignora `@g.us`, `@lid`, `status@broadcast` e entradas sem nome legível).
   * - Nunca sobrescreve nomes já legíveis/editados em `chat_contacts`.
   */
  public async syncContactsFromEvolution(params: {
    storeId: string;
    evolutionUrl: string;
    evolutionKey: string;
    instanceName: string;
  }): Promise<{ success: true; totalFound: number; created: number; updated: number }> {
    const cleanStoreId = String(params.storeId || "").trim().replace(/^store_/, "") || "default";
    const cleanInstance = String(params.instanceName || "").trim();

    if (!cleanInstance) {
      return { success: true, totalFound: 0, created: 0, updated: 0 };
    }

    // 1. Leitura fresca da agenda na Evolution API
    const contactsMap = await evolutionApiService.fetchContactsMap({
      instanceName: cleanInstance,
      evolutionUrl: params.evolutionUrl,
      evolutionKey: params.evolutionKey,
      timeoutMs: 8000,
      forceRefresh: true,
    });

    if (contactsMap.size > 0) {
      this.webhookContactsCache.set(cleanInstance.toLowerCase(), {
        expiresAt: Date.now() + ChatStore.WEBHOOK_CONTACTS_CACHE_TTL_MS,
        map: contactsMap,
      });
    }

    // 2. Filtra APENAS contatos reais @s.whatsapp.net com número válido e nome legível
    const validContactsByPhone = new Map<
      string,
      { phone: string; name: string; avatarUrl: string }
    >();

    for (const info of contactsMap.values()) {
      if (!info) continue;
      const rawJid = String(info.jid || "").trim().toLowerCase();
      if (
        !rawJid ||
        !rawJid.endsWith("@s.whatsapp.net") ||
        rawJid === "status@broadcast" ||
        rawJid.endsWith("@g.us") ||
        rawJid.endsWith("@lid") ||
        rawJid.endsWith("@broadcast") ||
        rawJid.endsWith("@newsletter")
      ) {
        continue;
      }

      const phoneDigits = rawJid
        .replace(/@s\.whatsapp\.net$/i, "")
        .split(":")[0]
        .replace(/\D/g, "");

      if (phoneDigits.length < 10 || phoneDigits.length > 15) {
        continue;
      }

      const candidateName = String(info.name || info.pushName || "").trim();
      if (
        !isReadableContactLabel(candidateName, rawJid) ||
        !isReadableContactLabel(candidateName, phoneDigits)
      ) {
        continue;
      }

      const rawPic = String(info.profilePicUrl || "").trim();
      const avatarUrl =
        rawPic.startsWith("http://") || rawPic.startsWith("https://") ? rawPic : "";

      const prev = validContactsByPhone.get(phoneDigits);
      if (!prev) {
        validContactsByPhone.set(phoneDigits, {
          phone: phoneDigits,
          name: candidateName,
          avatarUrl,
        });
      } else {
        const chosenName =
          candidateName.length > prev.name.length ? candidateName : prev.name;
        const chosenAvatar = prev.avatarUrl || avatarUrl;
        validContactsByPhone.set(phoneDigits, {
          phone: phoneDigits,
          name: chosenName,
          avatarUrl: chosenAvatar,
        });
      }
    }

    const totalFound = validContactsByPhone.size;
    if (totalFound === 0) {
      return { success: true, totalFound: 0, created: 0, updated: 0 };
    }

    // 3. Carrega contatos existentes em chat_contacts para a loja atual (detectando coluna avatar_url defensivamente)
    type ExistingContactRow = {
      id: string;
      phone_number: string;
      name?: string | null;
      avatar_url?: string | null;
    };

    let hasAvatarUrlColumn = true;
    const existingRows: ExistingContactRow[] = [];
    const PAGE_SIZE = 1000;

    for (let offset = 0; offset < 50_000; offset += PAGE_SIZE) {
      let queryRes: { data: any[] | null; error: any };
      if (hasAvatarUrlColumn) {
        queryRes = await supabaseAdmin
          .from("chat_contacts")
          .select("id, phone_number, name, avatar_url")
          .eq("store_id", cleanStoreId)
          .range(offset, offset + PAGE_SIZE - 1);

        if (
          queryRes.error &&
          /avatar_url/i.test(String(queryRes.error.message || queryRes.error.details || ""))
        ) {
          hasAvatarUrlColumn = false;
          queryRes = await supabaseAdmin
            .from("chat_contacts")
            .select("id, phone_number, name")
            .eq("store_id", cleanStoreId)
            .range(offset, offset + PAGE_SIZE - 1);
        }
      } else {
        queryRes = await supabaseAdmin
          .from("chat_contacts")
          .select("id, phone_number, name")
          .eq("store_id", cleanStoreId)
          .range(offset, offset + PAGE_SIZE - 1);
      }

      if (queryRes.error) {
        console.warn(
          "[ChatStore][syncContactsFromEvolution] Aviso ao listar contatos existentes:",
          queryRes.error.message || queryRes.error
        );
        break;
      }

      const batch = Array.isArray(queryRes.data) ? queryRes.data : [];
      existingRows.push(...batch);
      if (batch.length < PAGE_SIZE) break;
    }

    const existingById = new Map<string, ExistingContactRow>();
    const existingByPhone = new Map<string, ExistingContactRow>();

    for (const row of existingRows) {
      if (!row?.id) continue;
      existingById.set(String(row.id), row);
      const rawPhone = String(row.phone_number || "").trim();
      if (!rawPhone) continue;
      const lowerPhone = rawPhone.toLowerCase();
      if (lowerPhone.endsWith("@g.us") || lowerPhone.endsWith("@lid")) continue;
      existingByPhone.set(rawPhone, row);
      const digitsOnly = rawPhone.replace(/@s\.whatsapp\.net$/i, "").split(":")[0].replace(/\D/g, "");
      if (digitsOnly.length >= 10 && digitsOnly.length <= 15 && !existingByPhone.has(digitsOnly)) {
        existingByPhone.set(digitsOnly, row);
      }
    }

    const isProvisionalName = (currentName: string | null | undefined, phone: string): boolean => {
      const trimmed = String(currentName || "").trim();
      if (!trimmed) return true;
      const lower = trimmed.toLowerCase();
      if (lower.endsWith("@lid") || lower.endsWith("@s.whatsapp.net")) return true;
      if (trimmed === phone) return true;
      if (/^\+?[\d\s().-]+$/.test(trimmed)) return true;
      if (lower === "contato whatsapp") return true;
      return false;
    };

    const nowIso = new Date().toISOString();
    const toUpdate: Array<{ id: string; name: string; avatarUrl?: string }> = [];
    const toInsert: Array<Record<string, any>> = [];

    for (const item of validContactsByPhone.values()) {
      const deterministicId = stringToUuid(`contact_${item.phone}_${cleanStoreId}`);
      const existing =
        existingByPhone.get(item.phone) ||
        existingById.get(deterministicId) ||
        null;

      if (existing) {
        if (isProvisionalName(existing.name, item.phone)) {
          const shouldSetAvatar =
            hasAvatarUrlColumn &&
            !String(existing.avatar_url || "").trim() &&
            Boolean(item.avatarUrl);
          toUpdate.push({
            id: existing.id,
            name: item.name,
            ...(shouldSetAvatar ? { avatarUrl: item.avatarUrl } : {}),
          });
        }
      } else {
        const newRow: Record<string, any> = {
          id: deterministicId,
          store_id: cleanStoreId,
          phone_number: item.phone,
          name: item.name,
          created_at: nowIso,
        };
        if (hasAvatarUrlColumn && item.avatarUrl) {
          newRow.avatar_url = item.avatarUrl;
        }
        toInsert.push(newRow);
      }
    }

    // 4. Atualiza nomes provisórios existentes (em lotes controlados de concorrência)
    let updated = 0;
    const UPDATE_CONCURRENCY = 15;
    for (let i = 0; i < toUpdate.length; i += UPDATE_CONCURRENCY) {
      const slice = toUpdate.slice(i, i + UPDATE_CONCURRENCY);
      await Promise.all(
        slice.map(async (entry) => {
          const patch: Record<string, any> = { name: entry.name };
          if (hasAvatarUrlColumn && entry.avatarUrl) {
            patch.avatar_url = entry.avatarUrl;
          }
          let { error } = await supabaseAdmin
            .from("chat_contacts")
            .update(patch)
            .eq("id", entry.id)
            .eq("store_id", cleanStoreId);

          if (
            error &&
            patch.avatar_url &&
            /avatar_url/i.test(String(error.message || error.details || ""))
          ) {
            hasAvatarUrlColumn = false;
            const retryRes = await supabaseAdmin
              .from("chat_contacts")
              .update({ name: entry.name })
              .eq("id", entry.id)
              .eq("store_id", cleanStoreId);
            error = retryRes.error;
          }

          if (!error) {
            updated++;
          }
        })
      );
    }

    // 5. Insere novos contatos em lotes seguros (batch upsert) APENAS em chat_contacts
    let created = 0;
    const INSERT_BATCH_SIZE = 100;
    for (let i = 0; i < toInsert.length; i += INSERT_BATCH_SIZE) {
      let chunk = toInsert.slice(i, i + INSERT_BATCH_SIZE);
      if (!hasAvatarUrlColumn) {
        chunk = chunk.map(({ avatar_url: _drop, ...rest }) => rest);
      }

      let { error } = await supabaseAdmin
        .from("chat_contacts")
        .upsert(chunk, { onConflict: "id", ignoreDuplicates: true });

      if (
        error &&
        /avatar_url/i.test(String(error.message || error.details || ""))
      ) {
        hasAvatarUrlColumn = false;
        chunk = chunk.map(({ avatar_url: _drop, ...rest }) => rest);
        const retryNoAvatar = await supabaseAdmin
          .from("chat_contacts")
          .upsert(chunk, { onConflict: "id", ignoreDuplicates: true });
        error = retryNoAvatar.error;
      }

      if (!error) {
        created += chunk.length;
        continue;
      }

      // Fallback se houver conflito na constraint (phone_number, store_id)
      const conflictFallback = await supabaseAdmin
        .from("chat_contacts")
        .upsert(chunk, { onConflict: "phone_number,store_id", ignoreDuplicates: true });

      if (!conflictFallback.error) {
        created += chunk.length;
        continue;
      }

      // Último fallback por item para evitar que um único registro bloqueie o lote
      for (const singleRow of chunk) {
        const singleRes = await supabaseAdmin
          .from("chat_contacts")
          .upsert([singleRow], { onConflict: "id", ignoreDuplicates: true });
        if (!singleRes.error) {
          created++;
        }
      }
    }

    console.log(
      `[ChatStore][syncContactsFromEvolution] Loja=${cleanStoreId} | Instância="${cleanInstance}" | Encontrados=${totalFound} | Criados=${created} | Atualizados=${updated}`
    );

    return {
      success: true,
      totalFound,
      created,
      updated,
    };
  }

  /**
   * Localiza conversa existente para um número de telefone na loja (considerando variantes com/sem 9º dígito no BR)
   * ou cria contato + conversa prontos para atendimento humano na unidade atual.
   */
  public async startOrFindConversation(params: {
    storeId: string;
    phone: string;
    customerName?: string;
    assignedUserId?: string | null;
    assignedUserName?: string | null;
    inboxId?: string | null;
  }): Promise<{ conversation: any; created: boolean }> {
    const cleanStoreId = String(params.storeId || "default").trim().replace(/^store_/, "") || "default";
    const cleanPhone = String(params.phone || "").replace(/\D/g, "");
    if (!cleanPhone || cleanPhone.length < 10 || cleanPhone.length > 15) {
      const err: any = new Error("Número de telefone inválido. Informe DDD + número (10 a 15 dígitos).");
      err.statusCode = 400;
      throw err;
    }

    const cleanName = String(params.customerName || "").trim().slice(0, 120);
    const now = new Date().toISOString();

    // Gera variantes possíveis do número no Brasil (com/sem 9º dígito) para evitar duplicidade
    const phoneVariants = new Set<string>([cleanPhone]);
    if (cleanPhone.startsWith("55") && cleanPhone.length === 13 && cleanPhone[4] === "9") {
      phoneVariants.add(`${cleanPhone.slice(0, 4)}${cleanPhone.slice(5)}`);
    } else if (cleanPhone.startsWith("55") && cleanPhone.length === 12) {
      phoneVariants.add(`${cleanPhone.slice(0, 4)}9${cleanPhone.slice(4)}`);
    }
    const candidateStoreIds = Array.from(new Set([params.storeId, cleanStoreId].filter(Boolean)));
    const variantArr = Array.from(phoneVariants);

    // 1. Procura contato existente nessa loja
    let existingContact: any = null;
    try {
      const { data: contacts } = await supabaseAdmin
        .from("chat_contacts")
        .select("*")
        .in("store_id", candidateStoreIds)
        .in("phone_number", variantArr)
        .limit(5);
      if (Array.isArray(contacts) && contacts.length > 0) {
        existingContact = contacts.find((c: any) => c.phone_number === cleanPhone) || contacts[0];
      }
    } catch (_) {}

    // 2. Se encontrou contato, procura conversa existente para esse contato na loja
    if (existingContact?.id) {
      try {
        const { data: existingConvs } = await supabaseAdmin
          .from("chat_conversations")
          .select("*, contact:chat_contacts(*)")
          .in("store_id", candidateStoreIds)
          .eq("contact_id", existingContact.id)
          .order("last_message_at", { ascending: false })
          .limit(1);

        if (Array.isArray(existingConvs) && existingConvs.length > 0) {
          let conv = existingConvs[0];
          // Atualiza nome do contato se estava vazio/numérico e um nome legível foi informado
          if (cleanName && (!existingContact.name || /^\d+$/.test(String(existingContact.name).trim()))) {
            await supabaseAdmin
              .from("chat_contacts")
              .update({ name: cleanName })
              .eq("id", existingContact.id);
            if (conv.contact) conv.contact.name = cleanName;
          }

          // Reabre se estava finalizada e atribui ao atendente atual se livre
          const stLower = String(conv.status || "").toLowerCase();
          const ksLower = String(conv.kanban_stage || "").toLowerCase();
          const isClosed = stLower === "closed" || stLower === "finalizado" || ksLower === "closed" || ksLower === "finalizado";
          const patch: Record<string, any> = {};
          if (isClosed) {
            patch.status = "human_takeover";
            patch.kanban_stage = "em_atendimento";
            patch.is_human_controlled = true;
            patch.is_bot_active = false;
            patch.updated_at = now;
          }
          if (!conv.assigned_user_id && params.assignedUserId && isValidUuid(params.assignedUserId)) {
            patch.assigned_user_id = params.assignedUserId;
          }
          if (Object.keys(patch).length > 0) {
            await supabaseAdmin.from("chat_conversations").update(patch).eq("id", conv.id);
            conv = { ...conv, ...patch };
          }
          return { conversation: conv, created: false };
        }
      } catch (_) {}
    }

    // 3. Cria contato (se ainda não existir) e conversa determinística compatível com o webhook
    const contactId = existingContact?.id || stringToUuid(`contact_${cleanPhone}_${cleanStoreId}`);
    const convId = stringToUuid(`conv_${cleanPhone}_${cleanStoreId}`);
    const finalName = cleanName || existingContact?.name || cleanPhone;

    if (!existingContact) {
      const { error: contactErr } = await supabaseAdmin
        .from("chat_contacts")
        .upsert(
          [
            {
              id: contactId,
              store_id: cleanStoreId,
              phone_number: cleanPhone,
              name: finalName,
              created_at: now,
            },
          ],
          { onConflict: "id", ignoreDuplicates: true }
        );
      if (contactErr) {
        console.warn("[ChatStore][startOrFindConversation] Aviso upsert chat_contacts:", contactErr.message);
      }
    }

    // Resolve inbox_id padrão da loja
    let resolvedInboxId: string | null = isValidUuid(params.inboxId) ? String(params.inboxId) : null;
    if (!resolvedInboxId) {
      try {
        const { data: firstInbox } = await supabaseAdmin
          .from("inboxes")
          .select("id")
          .in("store_id", candidateStoreIds)
          .order("created_at", { ascending: true })
          .limit(1)
          .maybeSingle();
        if (isValidUuid(firstInbox?.id)) {
          resolvedInboxId = firstInbox.id;
        }
      } catch (_) {}
    }

    // Verifica novamente por convId determinístico antes de inserir
    const { data: existingById } = await supabaseAdmin
      .from("chat_conversations")
      .select("*, contact:chat_contacts(*)")
      .eq("id", convId)
      .maybeSingle();

    if (existingById) {
      return { conversation: existingById, created: false };
    }

    const insertConv: Record<string, any> = {
      id: convId,
      store_id: cleanStoreId,
      contact_id: contactId,
      inbox_id: resolvedInboxId,
      status: "human_takeover",
      kanban_stage: "em_atendimento",
      is_human_controlled: true,
      is_bot_active: false,
      unread_count: 0,
      last_message_content: "",
      last_message_at: now,
      created_at: now,
      updated_at: now,
    };
    if (params.assignedUserId && isValidUuid(params.assignedUserId)) {
      insertConv.assigned_user_id = params.assignedUserId;
    }

    const { data: insertedConv, error: convErr } = await supabaseAdmin
      .from("chat_conversations")
      .insert([insertConv])
      .select("*, contact:chat_contacts(*)")
      .maybeSingle();

    if (convErr) {
      // Fallback caso alguma coluna opcional (ex: kanban_stage) difira ou já exista
      const { data: fallbackConv } = await supabaseAdmin
        .from("chat_conversations")
        .select("*, contact:chat_contacts(*)")
        .eq("id", convId)
        .maybeSingle();
      if (fallbackConv) {
        return { conversation: fallbackConv, created: false };
      }
      const minimalInsert: Record<string, any> = {
        id: convId,
        store_id: cleanStoreId,
        contact_id: contactId,
        inbox_id: resolvedInboxId,
        status: "human_takeover",
        is_human_controlled: true,
        is_bot_active: false,
        unread_count: 0,
        last_message_content: "",
        last_message_at: now,
        created_at: now,
        updated_at: now,
      };
      if (params.assignedUserId && isValidUuid(params.assignedUserId)) {
        minimalInsert.assigned_user_id = params.assignedUserId;
      }
      const { data: retryConv, error: retryErr } = await supabaseAdmin
        .from("chat_conversations")
        .insert([minimalInsert])
        .select("*, contact:chat_contacts(*)")
        .maybeSingle();
      if (retryErr || !retryConv) {
        const err: any = new Error(retryErr?.message || convErr.message || "Falha ao criar nova conversa.");
        err.statusCode = 500;
        throw err;
      }
      return { conversation: retryConv, created: true };
    }

    return {
      conversation: insertedConv || {
        ...insertConv,
        contact: {
          id: contactId,
          store_id: cleanStoreId,
          name: finalName,
          phone_number: cleanPhone,
          created_at: now,
        },
      },
      created: true,
    };
  }

  /**
   * Espelha um pedido finalizado da Loja Online diretamente na conversa do CLIENTE na Central de Chat,
   * sem depender de webhook/self-chat nem de o cliente enviar manualmente via wa.me.
   * - Localiza conversa existente pelo telefone normalizado (tolerando 9º dígito BR) ou cria contato+conversa.
   * - Mantém atribuição se a conversa já estiver aberta em atendimento; caso contrário coloca em Aguardando (topo da lista).
   * - Atualiza last_message_at, last_customer_message_at e unread_count com o horário real do pedido (SLA zerado/atual).
   */
  public async mirrorOnlineOrderToChat(params: {
    storeId: string;
    orderId: string;
    customerPhone: string;
    customerName?: string;
    messageContent: string;
    senderType?: "BOT" | "CUSTOMER";
    remoteId?: string | null;
    preferredInstanceName?: string | null;
    preferredInboxId?: string | null;
    storeOwnPhones?: string[];
  }): Promise<{
    conversation: ChatConversation;
    message: ChatMessage;
    createdConversation: boolean;
    deduplicated: boolean;
  }> {
    const cleanStoreId =
      String(params.storeId || "default").trim().replace(/^store_/, "") || "default";
    const cleanOrderId = String(params.orderId || "").trim();
    const cleanPhone = normalizeBrPhoneDigits(params.customerPhone);
    if (!cleanPhone || cleanPhone.length < 10 || cleanPhone.length > 15) {
      throw new Error("Telefone do cliente inválido para espelhamento no chat.");
    }

    const cleanName = String(params.customerName || "").trim().slice(0, 120);
    const content = String(params.messageContent || "").trim();
    const senderType: "BOT" | "CUSTOMER" = params.senderType === "BOT" ? "BOT" : "CUSTOMER";
    const remoteId = params.remoteId ? String(params.remoteId).trim() : null;
    const now = new Date().toISOString();
    const nowMs = Date.now();
    const storeOwnPhones = Array.from(
      new Set((params.storeOwnPhones || []).map((p) => normalizeBrPhoneDigits(p)).filter(Boolean))
    );

    // Variantes do telefone BR (com e sem 9º dígito) para localizar conversa existente sem duplicar
    const phoneVariants = new Set<string>([cleanPhone]);
    if (cleanPhone.startsWith("55") && cleanPhone.length === 13 && cleanPhone[4] === "9") {
      phoneVariants.add(`${cleanPhone.slice(0, 4)}${cleanPhone.slice(5)}`);
    } else if (cleanPhone.startsWith("55") && cleanPhone.length === 12) {
      phoneVariants.add(`${cleanPhone.slice(0, 4)}9${cleanPhone.slice(4)}`);
    }
    const candidateStoreIds = Array.from(new Set([params.storeId, cleanStoreId].filter(Boolean)));
    const variantArr = Array.from(phoneVariants);

    // 1. Localiza contato existente na loja
    let existingContact: any = null;
    try {
      const { data: contacts } = await supabaseAdmin
        .from("chat_contacts")
        .select("*")
        .in("store_id", candidateStoreIds)
        .in("phone_number", variantArr)
        .limit(5);
      if (Array.isArray(contacts) && contacts.length > 0) {
        existingContact =
          contacts.find((c: any) => String(c.phone_number) === cleanPhone) || contacts[0];
      }
    } catch (_) {}

    // 2. Localiza conversa existente do cliente na loja
    let existingConv: any = null;
    if (existingContact?.id) {
      try {
        const { data: existingConvs } = await supabaseAdmin
          .from("chat_conversations")
          .select("*, contact:chat_contacts(*)")
          .in("store_id", candidateStoreIds)
          .eq("contact_id", existingContact.id)
          .order("last_message_at", { ascending: false })
          .limit(1);
        if (Array.isArray(existingConvs) && existingConvs.length > 0) {
          existingConv = existingConvs[0];
        }
      } catch (_) {}
    }

    const effectivePhone = String(existingContact?.phone_number || cleanPhone).trim() || cleanPhone;
    const contactId =
      existingContact?.id || stringToUuid(`contact_${effectivePhone}_${cleanStoreId}`);
    const deterministicConvId = stringToUuid(`conv_${effectivePhone}_${cleanStoreId}`);
    const convId = existingConv?.id || deterministicConvId;

    if (!existingConv) {
      try {
        const { data: convById } = await supabaseAdmin
          .from("chat_conversations")
          .select("*, contact:chat_contacts(*)")
          .eq("id", convId)
          .maybeSingle();
        if (convById) {
          existingConv = convById;
        }
      } catch (_) {}
    }

    const existingContactName = String(
      existingContact?.name || existingConv?.contact?.name || ""
    ).trim();
    const shouldUpgradeName =
      Boolean(cleanName) &&
      (!existingContactName || !isReadableContactLabel(existingContactName, effectivePhone));
    const finalContactName = shouldUpgradeName
      ? cleanName
      : existingContactName || cleanName || effectivePhone;

    if (!existingContact) {
      const { error: contactErr } = await supabaseAdmin
        .from("chat_contacts")
        .upsert(
          [
            {
              id: contactId,
              store_id: cleanStoreId,
              phone_number: effectivePhone,
              name: finalContactName,
              created_at: now,
            },
          ],
          { onConflict: "id", ignoreDuplicates: true }
        );
      if (contactErr) {
        console.warn("[ChatStore][mirrorOnlineOrderToChat] Aviso upsert chat_contacts:", contactErr.message);
      }
    } else if (shouldUpgradeName) {
      try {
        await supabaseAdmin
          .from("chat_contacts")
          .update({ name: finalContactName })
          .eq("id", contactId);
      } catch (_) {}
    }

    // 3. Resolve inbox_id (mantém existente se conversa aberta, ou resolve via instância/loja)
    let resolvedInboxId: string | null = isValidUuid(existingConv?.inbox_id)
      ? String(existingConv.inbox_id)
      : isValidUuid(params.preferredInboxId)
        ? String(params.preferredInboxId)
        : null;

    if (!resolvedInboxId && params.preferredInstanceName) {
      try {
        const { data: inst } = await supabaseAdmin
          .from("whatsapp_instances")
          .select("id, instance_name")
          .eq("instance_name", params.preferredInstanceName)
          .maybeSingle();
        if (inst) {
          const orFilters: string[] = [];
          if (isValidUuid(inst.id)) orFilters.push(`whatsapp_instance_id.eq.${inst.id}`);
          if (isValidUuid(inst.instance_name)) {
            orFilters.push(`whatsapp_instance_id.eq.${inst.instance_name}`);
          }
          if (orFilters.length > 0) {
            const { data: matchedInbox } = await supabaseAdmin
              .from("inboxes")
              .select("id")
              .or(orFilters.join(","))
              .maybeSingle();
            if (isValidUuid(matchedInbox?.id)) {
              resolvedInboxId = matchedInbox.id;
            }
          }
        }
      } catch (_) {}
    }

    if (!resolvedInboxId) {
      try {
        const { data: storeInboxes } = await supabaseAdmin
          .from("inboxes")
          .select("id, is_exclusive")
          .in("store_id", candidateStoreIds)
          .order("created_at", { ascending: true })
          .limit(10);
        const nonExclusive = (storeInboxes || []).find((ib: any) => ib?.is_exclusive !== true);
        const firstValid = nonExclusive || (storeInboxes || [])[0];
        if (isValidUuid(firstValid?.id)) {
          resolvedInboxId = firstValid.id;
        }
      } catch (_) {}
    }

    // 4. Define estado da conversa:
    // - Se já está aberta e atribuída a um atendente, mantém a atribuição (não interrompe atendimento)
    // - Se é nova, estava livre ou finalizada, posiciona no topo em "Aguardando" (assigned_user_id = null)
    const prevStatusLower = String(existingConv?.status || "").toLowerCase();
    const prevStageLower = String(existingConv?.kanban_stage || existingConv?.stage || "").toLowerCase();
    const isPreviouslyClosed = Boolean(
      existingConv &&
        ["closed", "finalizado", "finalizada", "resolved", "fechado", "resolvido"].some(
          (s) => prevStatusLower === s || prevStageLower === s
        )
    );
    const keepCurrentAssignee = Boolean(
      existingConv && !isPreviouslyClosed && existingConv.assigned_user_id
    );
    const finalAssignedUserId = keepCurrentAssignee ? existingConv.assigned_user_id : null;
    const finalStatus = keepCurrentAssignee
      ? existingConv.status === "human" || existingConv.status === "human_takeover"
        ? existingConv.status
        : "em_separacao"
      : "em_separacao";
    const finalStage = keepCurrentAssignee
      ? existingConv.kanban_stage || existingConv.stage || "em_atendimento"
      : "saiu_entrega";
    const nextUnreadCount = (Number(existingConv?.unread_count) || 0) + 1;

    let createdConversation = false;
    if (!existingConv) {
      createdConversation = true;
      const insertConvPayload: Record<string, any> = {
        id: convId,
        store_id: cleanStoreId,
        contact_id: contactId,
        inbox_id: resolvedInboxId,
        status: finalStatus,
        kanban_stage: finalStage,
        stage: finalStage,
        is_human_controlled: true,
        is_bot_active: false,
        assigned_user_id: null,
        unread_count: 1,
        last_message_content: content,
        last_message_at: now,
        last_customer_message_at: now,
        reengaged_at: null,
        bot_interaction_count: 0,
        bot_handoff_reason: "WEBLOJA_ORDER_RECEIVED",
        bot_handoff_at: now,
        created_at: now,
        updated_at: now,
      };
      const sanitizedInsert = sanitizeChatConversationPayload(insertConvPayload);
      const { error: convInsertErr } = await supabaseAdmin
        .from("chat_conversations")
        .insert([sanitizedInsert]);
      if (convInsertErr) {
        // Fallback seguro caso alguma coluna opcional (ex.: last_customer_message_at) não exista
        const minimalConv: Record<string, any> = {
          id: convId,
          store_id: cleanStoreId,
          contact_id: contactId,
          inbox_id: resolvedInboxId,
          status: finalStatus,
          is_human_controlled: true,
          is_bot_active: false,
          unread_count: 1,
          last_message_content: content,
          last_message_at: now,
          created_at: now,
          updated_at: now,
        };
        const { error: retryErr } = await supabaseAdmin
          .from("chat_conversations")
          .upsert([minimalConv], { onConflict: "id" });
        if (retryErr) {
          throw new Error(`Falha ao criar conversa do pedido online: ${retryErr.message}`);
        }
      }
    }

    // 5. Deduplicação e gravação da mensagem do pedido em chat_messages
    const deterministicOrderMsgId = cleanOrderId
      ? stringToUuid(`online_order_${cleanOrderId.toUpperCase()}_${convId}`)
      : crypto.randomUUID();

    let existingMsgRow: any = await this.findExistingMessageByRemoteId(
      convId,
      remoteId,
      deterministicOrderMsgId
    );
    let deduplicated = false;
    let savedMsg: ChatMessage;

    if (existingMsgRow) {
      deduplicated = true;
      if (remoteId && !existingMsgRow.remote_id) {
        await this.safeUpdateChatMessage(existingMsgRow.id, {
          remote_id: remoteId,
          message_ack: "SENT",
        });
        existingMsgRow = { ...existingMsgRow, remote_id: remoteId, message_ack: "SENT" };
      }
      savedMsg = this.formatDbMessageRow(existingMsgRow);
    } else {
      const msgInsertData: Record<string, any> = {
        id: deterministicOrderMsgId,
        conversation_id: convId,
        sender_type: senderType,
        content,
        is_private: false,
        media_type: "text",
        remote_id: remoteId,
        message_ack: remoteId ? "SENT" : undefined,
        metadata: {
          source: "online_store",
          order_id: cleanOrderId || null,
          origin_label: "Loja Online",
        },
        created_at: now,
      };
      const insertRes = await this.safeInsertChatMessage(msgInsertData);
      if (insertRes.error) {
        const dupRow = await this.findExistingMessageByRemoteId(
          convId,
          remoteId,
          deterministicOrderMsgId
        );
        if (dupRow) {
          deduplicated = true;
          savedMsg = this.formatDbMessageRow(dupRow);
        } else {
          throw new Error(`Falha ao salvar mensagem do pedido online: ${insertRes.error.message}`);
        }
      } else {
        savedMsg = {
          id: deterministicOrderMsgId,
          conversation_id: convId,
          sender_type: senderType,
          content,
          is_private: false,
          media_type: "text",
          mediaType: "text",
          type: "text",
          remote_id: remoteId,
          message_ack: remoteId ? "SENT" : undefined,
          created_at: now,
        } as any;
      }
    }

    // 6. Atualiza a conversa existente (topo da lista, horário real do pedido e SLA atualizado)
    if (!createdConversation) {
      const convUpdate: Record<string, any> = {
        last_message_at: now,
        last_message_content: content,
        unread_count: nextUnreadCount,
        updated_at: now,
        is_bot_active: false,
        is_human_controlled: true,
        status: finalStatus,
        kanban_stage: finalStage,
        stage: finalStage,
        bot_handoff_reason: "WEBLOJA_ORDER_RECEIVED",
        bot_handoff_at: now,
        last_customer_message_at: now,
        reengaged_at: null,
      };
      if (resolvedInboxId && !existingConv?.inbox_id) {
        convUpdate.inbox_id = resolvedInboxId;
      }
      if (!keepCurrentAssignee) {
        convUpdate.assigned_user_id = null;
      }
      if (isPreviouslyClosed) {
        convUpdate.first_human_response_at = null;
        convUpdate.bot_interaction_count = 0;
      }

      const sanitizedUpdate = sanitizeChatConversationPayload(convUpdate);
      const { error: updErr } = await supabaseAdmin
        .from("chat_conversations")
        .update(sanitizedUpdate)
        .eq("id", convId);
      if (updErr) {
        // Fallback sem colunas opcionais de SLA caso ainda não existam na tabela
        const {
          last_customer_message_at: _a,
          reengaged_at: _b,
          first_human_response_at: _c,
          ...basicUpdate
        } = sanitizedUpdate;
        await supabaseAdmin
          .from("chat_conversations")
          .update(basicUpdate)
          .eq("id", convId);
      }
    }

    // 7. Registra nos caches de deduplicação (evita duplicação no webhook e suprime cópia no self-chat)
    pruneMirroredOrderCaches(nowMs);
    if (cleanOrderId) {
      mirroredOnlineOrdersByStoreOrderId.set(`${cleanStoreId}:${cleanOrderId.toUpperCase()}`, {
        storeId: cleanStoreId,
        conversationId: convId,
        messageId: savedMsg.id,
        orderId: cleanOrderId,
        customerPhone: effectivePhone,
        storeOwnPhones,
        expiresAt: nowMs + MIRRORED_ORDER_TTL_MS,
      });
    }
    if (remoteId) {
      rememberRemoteKeyMapping(convId, remoteId, savedMsg.id);
      mirroredOnlineOrderRemoteIds.set(remoteId, {
        storeId: cleanStoreId,
        conversationId: convId,
        messageId: savedMsg.id,
        orderId: cleanOrderId,
        kind: "customer",
        expiresAt: nowMs + MIRRORED_ORDER_TTL_MS,
      });
    }

    // 8. Atualiza caches em memória do ChatStore
    const contactObj: ChatContact = {
      id: contactId,
      store_id: cleanStoreId,
      name: finalContactName,
      phone_number: effectivePhone,
      created_at: existingContact?.created_at || now,
    };

    const updatedConv: ChatConversation = {
      ...(existingConv || {}),
      id: convId,
      store_id: existingConv?.store_id || cleanStoreId,
      contact_id: contactId,
      inbox_id: resolvedInboxId,
      status: finalStatus,
      is_human_controlled: true,
      is_bot_active: false,
      kanban_stage: finalStage,
      stage: finalStage,
      assigned_user_id: finalAssignedUserId,
      bot_handoff_reason: "WEBLOJA_ORDER_RECEIVED",
      bot_handoff_at: now,
      last_message_at: now,
      last_message_content: content,
      unread_count: createdConversation ? 1 : nextUnreadCount,
      contact: contactObj,
      created_at: existingConv?.created_at || now,
      updated_at: now,
    } as any;
    (updatedConv as any).last_customer_message_at = now;
    (updatedConv as any).reengaged_at = null;
    if (isPreviouslyClosed) {
      (updatedConv as any).first_human_response_at = null;
    }

    const memConvIdx = this.conversations.findIndex((c) => String(c.id) === String(convId));
    if (memConvIdx >= 0) {
      this.conversations[memConvIdx] = updatedConv;
    } else {
      this.conversations.unshift(updatedConv);
    }

    const memMsgIdx = this.messages.findIndex((m) => String(m.id) === String(savedMsg.id));
    if (memMsgIdx >= 0) {
      this.messages[memMsgIdx] = savedMsg;
    } else {
      this.messages.push(savedMsg);
    }

    return {
      conversation: updatedConv,
      message: savedMsg,
      createdConversation,
      deduplicated,
    };
  }

  /**
   * Registra os messageIds retornados pela Evolution API para o envio ao cliente (dedup)
   * e para a cópia enviada ao aparelho/self-chat da loja (supressão no webhook).
   */
  public async registerOnlineOrderDispatchIds(params: {
    storeId: string;
    orderId: string;
    conversationId: string;
    messageId: string;
    customerPhone: string;
    customerMessageIds?: string[];
    storeCopyMessageIds?: string[];
    storeOwnPhones?: string[];
  }): Promise<void> {
    const cleanStoreId =
      String(params.storeId || "default").trim().replace(/^store_/, "") || "default";
    const cleanOrderId = String(params.orderId || "").trim();
    const nowMs = Date.now();
    pruneMirroredOrderCaches(nowMs);

    const storeOwnPhones = Array.from(
      new Set((params.storeOwnPhones || []).map((p) => normalizeBrPhoneDigits(p)).filter(Boolean))
    );

    if (cleanOrderId) {
      mirroredOnlineOrdersByStoreOrderId.set(`${cleanStoreId}:${cleanOrderId.toUpperCase()}`, {
        storeId: cleanStoreId,
        conversationId: params.conversationId,
        messageId: params.messageId,
        orderId: cleanOrderId,
        customerPhone: normalizeBrPhoneDigits(params.customerPhone),
        storeOwnPhones,
        expiresAt: nowMs + MIRRORED_ORDER_TTL_MS,
      });
    }

    const cleanCustomerIds = (params.customerMessageIds || [])
      .map((x) => String(x || "").trim())
      .filter(Boolean);
    for (const idStr of cleanCustomerIds) {
      rememberRemoteKeyMapping(params.conversationId, idStr, params.messageId);
      mirroredOnlineOrderRemoteIds.set(idStr, {
        storeId: cleanStoreId,
        conversationId: params.conversationId,
        messageId: params.messageId,
        orderId: cleanOrderId,
        kind: "customer",
        expiresAt: nowMs + MIRRORED_ORDER_TTL_MS,
      });
    }

    if (cleanCustomerIds.length > 0 && params.messageId) {
      try {
        await this.safeUpdateChatMessage(params.messageId, {
          remote_id: cleanCustomerIds[0],
          message_ack: "SENT",
        });
      } catch (_) {}
    }

    const cleanStoreCopyIds = (params.storeCopyMessageIds || [])
      .map((x) => String(x || "").trim())
      .filter(Boolean);
    for (const idStr of cleanStoreCopyIds) {
      mirroredOnlineOrderRemoteIds.set(idStr, {
        storeId: cleanStoreId,
        conversationId: params.conversationId,
        messageId: params.messageId,
        orderId: cleanOrderId,
        kind: "store_copy",
        expiresAt: nowMs + MIRRORED_ORDER_TTL_MS,
      });
    }
  }

  /**
   * Exclui uma conversa exclusivamente do FarmaFlow (Supabase + caches em memória),
   * removendo registros dependentes em ordem segura contra violação de FK (23503)
   * e preservando o cadastro do contato (chat_contacts) e o histórico no WhatsApp da loja.
   */
  public async deleteConversation(params: {
    storeId: string;
    conversationId: string;
  }): Promise<{ deleted: boolean; notFound?: boolean; removedMessagesCount: number }> {
    const cleanConvId = String(params.conversationId || "").trim();
    if (!cleanConvId) {
      return { deleted: false, notFound: true, removedMessagesCount: 0 };
    }

    const isMissingTableError = (err: any): boolean => {
      if (!err) return false;
      const code = String(err.code || "").trim().toUpperCase();
      const msg = String(err.message || "").toLowerCase();
      return (
        code === "42P01" ||
        code === "PGRST205" ||
        msg.includes("does not exist") ||
        msg.includes("could not find the table") ||
        msg.includes("schema cache")
      );
    };

    const existsInMemory = this.conversations.some((c) => String(c.id) === cleanConvId);
    let existsInDb = false;

    const { data: existingRow, error: lookupErr } = await supabaseAdmin
      .from("chat_conversations")
      .select("id")
      .eq("id", cleanConvId)
      .maybeSingle();

    if (lookupErr) {
      throw new Error(`Falha ao verificar conversa antes da exclusão: ${lookupErr.message}`);
    }
    existsInDb = Boolean(existingRow?.id);

    if (!existsInDb && !existsInMemory) {
      return { deleted: false, notFound: true, removedMessagesCount: 0 };
    }

    let removedMessagesCount = 0;

    if (existsInDb) {
      // 1. Remover mensagens dependentes (chat_messages)
      const { error: msgDelErr, count: msgCount } = await supabaseAdmin
        .from("chat_messages")
        .delete({ count: "exact" })
        .eq("conversation_id", cleanConvId);

      if (msgDelErr && !isMissingTableError(msgDelErr)) {
        throw new Error(`Falha ao excluir mensagens da conversa: ${msgDelErr.message}`);
      }
      if (typeof msgCount === "number") {
        removedMessagesCount = msgCount;
      }

      // 2. Remover vínculos de etiquetas (chat_conversation_labels)
      const { error: labelDelErr } = await supabaseAdmin
        .from("chat_conversation_labels")
        .delete()
        .eq("conversation_id", cleanConvId);

      if (labelDelErr && !isMissingTableError(labelDelErr)) {
        throw new Error(`Falha ao excluir etiquetas da conversa: ${labelDelErr.message}`);
      }

      // 3. Remover pesquisas CSAT vinculadas (chat_csat_surveys)
      const { error: csatDelErr } = await supabaseAdmin
        .from("chat_csat_surveys")
        .delete()
        .eq("conversation_id", cleanConvId);

      if (csatDelErr && !isMissingTableError(csatDelErr)) {
        throw new Error(`Falha ao excluir pesquisas CSAT da conversa: ${csatDelErr.message}`);
      }

      // 4. Remover o registro principal da conversa (chat_conversations)
      const { error: convDelErr } = await supabaseAdmin
        .from("chat_conversations")
        .delete()
        .eq("id", cleanConvId);

      if (convDelErr) {
        throw new Error(`Falha ao excluir registro da conversa: ${convDelErr.message}`);
      }
    }

    // 5. Limpar caches em memória do ChatStore para impedir ressurreição por leitura em cache
    const memMsgsBefore = this.messages.length;
    this.messages = this.messages.filter((m) => String(m.conversation_id) !== cleanConvId);
    const memRemovedMsgs = memMsgsBefore - this.messages.length;
    if (removedMessagesCount === 0 && memRemovedMsgs > 0) {
      removedMessagesCount = memRemovedMsgs;
    }

    this.conversation_labels = this.conversation_labels.filter(
      (cl) => String(cl.conversation_id) !== cleanConvId
    );
    this.conversations = this.conversations.filter((c) => String(c.id) !== cleanConvId);
    inFlightOutboundSends.delete(cleanConvId);

    return {
      deleted: true,
      removedMessagesCount,
    };
  }
}

export const chatStore = new ChatStore();
