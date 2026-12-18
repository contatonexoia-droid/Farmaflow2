import crypto from "node:crypto";
import dns from "node:dns/promises";
import net from "node:net";
import { SupabaseClient } from "@supabase/supabase-js";
import { GoogleGenAI, Type, ThinkingLevel } from "@google/genai";
import {
  resolveGeminiCandidateModels,
  isLegacyOrDeprecatedGeminiName,
  blacklistUnavailableGeminiModel,
} from "./aiProviderService.js";

/**
 * Serviço de Alta Precisão para Busca, Validação e Armazenamento de Imagens por EAN/GTIN.
 *
 * Princípio de produção:
 * "Melhor não salvar foto do que salvar a foto do produto errado."
 *
 * Funil de 5 camadas:
 * 1. Validação estrita de GTIN/EAN (8/12/13/14 dígitos + Módulo-10 GS1 + bloqueio de internos/fictícios)
 * 2. Busca estruturada multi-candidato + ranking ponderado por fonte e correspondência exata de EAN
 * 3. Filtros técnicos (MIME real jpeg/png/webp, >= 4KB, dimensões, proporção, SHA-256) e lexicais (nome, marca/lab, dosagem, forma, qtd)
 * 4. Validação visual obrigatória via Gemini Vision (@google/genai) com corte >= 80 e bloqueio de conflitos
 * 5. Cache EAN verificado em Supabase Storage (`ean/{ean}.jpg` + `ean/{ean}.meta.json`) com blacklist por EAN
 *    e ação de correção rápida ("Foto errada / Refazer busca").
 */

const STORAGE_BUCKET = "products";
const EAN_FOLDER = "ean";
const MANUAL_FOLDER = "manual";
const DEFAULT_TIMEOUT_MS = 8000;
const VISION_TIMEOUT_MS = 13000;
const ITEM_PIPELINE_TIMEOUT_MS = 30000;
const MIN_VALID_IMAGE_BYTES = 4096; // 4KB mínimo (rejeita thumbnails quebrados e placeholders)
const MAX_VALID_IMAGE_BYTES = 10 * 1024 * 1024; // 10MB máximo
const MIN_IMAGE_DIMENSION_PX = 120;
const VISION_AUTO_APPROVE_MIN_CONFIDENCE = 80;
const META_CACHE_TTL_MS = 60 * 1000;
const VISION_MAX_CONCURRENCY = 2;
const ML_CIRCUIT_BREAKER_THRESHOLD = 2;
const ML_CIRCUIT_BREAKER_COOLDOWN_MS = 10 * 60 * 1000; // 10 minutos

let activeVisionCalls = 0;
const visionWaitQueue: Array<() => void> = [];

async function withVisionSemaphore<T>(task: () => Promise<T>): Promise<T> {
  if (activeVisionCalls >= VISION_MAX_CONCURRENCY) {
    await new Promise<void>((resolve) => visionWaitQueue.push(resolve));
  }
  activeVisionCalls++;
  try {
    return await task();
  } finally {
    activeVisionCalls--;
    const next = visionWaitQueue.shift();
    if (next) next();
  }
}

let mlConsecutiveAuthFailures = 0;
let mlCircuitOpenUntil = 0;

export type EanSearchStatus =
  | "reused_verified_cache"
  | "updated_high_confidence"
  | "invalid_ean"
  | "rejected_low_confidence"
  | "skipped_generic"
  | "not_found"
  | "error";

export type VisionTriState = "true" | "false" | "unknown";

export interface VisionValidationResult {
  isProductPhoto: boolean;
  matchesProduct: boolean;
  matchesDosageAndQuantity: VisionTriState;
  matchesBrandOrLab: VisionTriState;
  confidence: number;
  reason: string;
  modelUsed?: string;
}

export interface EanCandidatePreview {
  id: string;
  url: string;
  source: string;
  sourceTier: CandidateSourceTier;
  title?: string;
  brand?: string;
  eanMatched: boolean;
  lexicalScore: number;
  lexicalWarnings: string[];
  width?: number;
  height?: number;
  sizeBytes?: number;
  sha256?: string;
  vision?: VisionValidationResult;
  approved: boolean;
  rejectionReason?: string;
}

export type CandidateSourceTier =
  | "pharmacy_vtex"
  | "cosmos"
  | "open_facts"
  | "marketplace"
  | "web_search"
  | "external";

export interface EanImageMeta {
  ean: string;
  verified: boolean;
  confidence: number;
  source: string;
  sourceUrl?: string;
  sha256?: string;
  reason?: string;
  verifiedBy?: "vision" | "manual" | "vtex_exact";
  verifiedAt?: string;
  invalidatedAt?: string;
  rejectedUrls: string[];
  rejectedHashes: string[];
}

export interface EanImageResult {
  success: boolean;
  status: EanSearchStatus;
  imageUrl?: string;
  source?: string;
  cached?: boolean;
  confidence?: number;
  reason?: string;
  error?: string;
  ean?: string;
  vision?: VisionValidationResult;
  candidates?: EanCandidatePreview[];
}

export interface BatchSyncRejectedItem {
  productId: string;
  name: string;
  ean: string;
  status: "invalid_ean" | "rejected_low_confidence" | "not_found" | "skipped_generic" | "error";
  reason: string;
  confidence?: number;
}

export interface BatchSyncReviewSuggestion {
  productId: string;
  name: string;
  ean: string;
  candidateUrl: string;
  source: string;
  confidence: number;
  reason: string;
}

export interface BatchSyncSummary {
  total: number;
  processed: number;
  updated: number;
  updatedHighConfidence: number;
  reusedVerifiedCache: number;
  cached: number;
  invalidEan: number;
  rejectedLowConfidence: number;
  skippedGeneric: number;
  aiErrors: number;
  failed: number;
  rejectedDetails: BatchSyncRejectedItem[];
  reviewSuggestions: BatchSyncReviewSuggestion[];
  results: Array<{
    productId: string;
    ean: string;
    name?: string;
    status: EanSearchStatus;
    imageUrl?: string;
    source?: string;
    confidence?: number;
    reason?: string;
  }>;
}

export interface ProductSearchContext {
  productName?: string;
  manufacturer?: string;
  presentation?: string;
  drugType?: string;
  tenantId?: string;
  productId?: string;
  externalUrl?: string;
  forceRefresh?: boolean;
  skipGenericCheck?: boolean;
  returnCandidates?: boolean;
}

interface RawCandidate {
  id: string;
  url: string;
  source: string;
  sourceTier: CandidateSourceTier;
  title?: string;
  brand?: string;
  eanMatched: boolean;
  sourceScore: number;
}

interface RankedCandidate extends RawCandidate {
  lexicalScore: number;
  lexicalWarnings: string[];
  lexicalHardConflict: boolean;
  lexicalConflictReason?: string;
  combinedPreScore: number;
}

interface DownloadedImageInfo {
  buffer: Buffer;
  contentType: "image/jpeg" | "image/png" | "image/webp";
  width: number;
  height: number;
  sizeBytes: number;
  sha256: string;
}

// Cache em memória de metadados (TTL 60s) para reduzir leituras repetidas em lote
const metaMemoryCache = new Map<string, { meta: EanImageMeta | null; ts: number }>();

// Cache em memória para buckets já verificados durante o ciclo de vida do servidor
let bucketVerified = false;

// ============================================================================
// DETECÇÃO DE MEDICAMENTOS GENÉRICOS E NORMALIZAÇÃO
// ============================================================================

const KNOWN_GENERIC_MANUFACTURERS = [
  "ems",
  "medley",
  "neo quimica",
  "neoquimica",
  "eurofarma",
  "ache",
  "biosintetica",
  "germed",
  "prati",
  "prati donaduzzi",
  "prati-donaduzzi",
  "cimed",
  "legrand",
  "sandoz",
  "teuto",
  "geolab",
  "nova quimica",
  "novaquimica",
  "vitamedic",
  "globo",
  "ranbaxy",
  "mylan",
  "viatris",
  "accord",
  "torrent",
  "glenmark",
  "pharlab",
  "brainfarma",
  "hypera",
  "mantecorp",
  "cosmed",
  "multilab",
  "cazi",
  "bayer",
  "sanofi",
  "pfizer",
  "novartis",
  "astrazeneca",
  "roche",
  "merck",
  "msd",
  "gsk",
  "abbott",
  "takeda",
  "libbs",
  "apsen",
  "biolab",
  "cristalia",
  "uniao quimica",
  "uniaoquimica",
  "momenta",
  "farma",
  "boehringer",
  "janssen",
  "servier",
  "alcon",
  "allergan",
  "supera",
  "fqm",
  "farmoquimica",
  "marjan",
  "herbarium",
  "kley hertz",
  "hertz",
  "natulab",
  "airela",
  "cifarma",
  "bunker",
  "myralis",
  "catarinense",
  "esmeralda",
];

function normalizeText(value?: string | null): string {
  if (!value) return "";
  return String(value)
    .normalize("NFD")
    .replace(/[\u0300-\u036f]/g, "")
    .toLowerCase()
    .trim();
}

export function isGenericMedicationProduct(product?: {
  drug_type?: string | null;
  drugType?: string | null;
  name?: string | null;
  category?: string | null;
}): boolean {
  if (!product) return false;
  const drugType = normalizeText(product.drug_type || product.drugType);
  if (drugType.includes("generico")) return true;

  const category = normalizeText(product.category);
  if (category.includes("generico")) return true;

  const name = normalizeText(product.name);
  if (/\bgenerico\b/.test(name)) return true;
  if (/\bgen\b/.test(name)) return true;
  if (/\(\s*g\s*\)/.test(name)) return true;
  if (/\s-\s*g\b/.test(name)) return true;
  if (/\s+g\s*$/.test(name)) return true;

  return false;
}

function isGenericProductWithoutKnownLab(product?: {
  drug_type?: string | null;
  drugType?: string | null;
  name?: string | null;
  manufacturer?: string | null;
  category?: string | null;
}): boolean {
  if (!isGenericMedicationProduct(product)) return false;
  const combined = normalizeText(`${product?.name || ""} ${product?.manufacturer || ""}`);
  const hasKnownLab = KNOWN_GENERIC_MANUFACTURERS.some((lab) => {
    const escaped = lab.replace(/[.*+?^${}()|[\]\\]/g, "\\$&");
    return new RegExp(`\\b${escaped}\\b`, "i").test(combined);
  });
  return !hasKnownLab;
}

// ============================================================================
// CAMADA 1: VALIDAÇÃO ESTRITA DE GTIN / EAN (MÓDULO-10 GS1)
// ============================================================================

const SEQUENTIAL_PATTERNS = [
  "01234567",
  "12345678",
  "23456789",
  "98765432",
  "87654321",
  "0123456789",
  "1234567890",
  "9876543210",
];

function computeGs1CheckDigit(payloadDigits: string): number {
  let sum = 0;
  let weight = 3;
  for (let i = payloadDigits.length - 1; i >= 0; i--) {
    sum += Number(payloadDigits[i]) * weight;
    weight = weight === 3 ? 1 : 3;
  }
  return (10 - (sum % 10)) % 10;
}

export function isValidGtin(rawEan: string | null | undefined): {
  valid: boolean;
  cleanEan: string | null;
  reason?: string;
} {
  if (!rawEan) {
    return { valid: false, cleanEan: null, reason: "EAN não informado" };
  }

  const digits = String(rawEan).replace(/\D/g, "").trim();
  if (!digits) {
    return { valid: false, cleanEan: null, reason: "EAN vazio ou sem dígitos" };
  }

  if (![8, 12, 13, 14].includes(digits.length)) {
    return {
      valid: false,
      cleanEan: null,
      reason: `EAN fora do padrão GTIN (${digits.length} dígitos; aceito apenas 8, 12, 13 ou 14)`,
    };
  }

  // Rejeita todos os dígitos iguais (0000000000000, 1111111111111, 9999999999999)
  if (/^(\d)\1+$/.test(digits)) {
    return { valid: false, cleanEan: null, reason: "EAN fictício (dígitos repetidos)" };
  }

  // Rejeita códigos fictícios com muitos zeros ou padrão de teste brasileiro
  if (/^7890{7,}/.test(digits) || /^7900{7,}/.test(digits) || /0{8,}/.test(digits)) {
    return { valid: false, cleanEan: null, reason: "EAN fictício ou de teste (sequência de zeros)" };
  }

  // Rejeita padrões sequenciais comuns
  if (SEQUENTIAL_PATTERNS.some((seq) => digits.includes(seq))) {
    return { valid: false, cleanEan: null, reason: "EAN fictício (sequência numérica)" };
  }

  // Rejeita prefixos de circulação restrita / internos de balança ou ERP (padrão GS1)
  if (digits.length === 13 && (digits.startsWith("2") || digits.startsWith("02"))) {
    return {
      valid: false,
      cleanEan: null,
      reason: "Código interno de loja/balança (prefixo GS1 restrito 2 ou 02)",
    };
  }
  if (digits.length === 8 && (digits.startsWith("0") || digits.startsWith("2"))) {
    return {
      valid: false,
      cleanEan: null,
      reason: "Código EAN-8 interno/restrito (prefixo 0 ou 2)",
    };
  }
  if (digits.length === 12 && (digits.startsWith("2") || digits.startsWith("4"))) {
    return {
      valid: false,
      cleanEan: null,
      reason: "Código UPC-12 interno/restrito (prefixo 2 ou 4)",
    };
  }

  // Validação obrigatória do dígito verificador GS1 Módulo-10
  const payload = digits.slice(0, -1);
  const actualCheckDigit = Number(digits[digits.length - 1]);
  const expectedCheckDigit = computeGs1CheckDigit(payload);
  if (actualCheckDigit !== expectedCheckDigit) {
    return {
      valid: false,
      cleanEan: null,
      reason: `Dígito verificador GS1 inválido (esperado ${expectedCheckDigit}, recebido ${actualCheckDigit})`,
    };
  }

  return { valid: true, cleanEan: digits };
}

export function validateAndCleanEan(rawEan: string | null | undefined): string | null {
  const check = isValidGtin(rawEan);
  return check.valid ? check.cleanEan : null;
}

// ============================================================================
// DETECÇÃO DE PLACEHOLDERS E JUNK URLs
// ============================================================================

const JUNK_IMAGE_KEYWORDS = [
  "placeholder",
  "sem-imagem",
  "sem_imagem",
  "semimagem",
  "sem-foto",
  "sem_foto",
  "semfoto",
  "no-image",
  "no_image",
  "noimage",
  "no-photo",
  "no_photo",
  "nophoto",
  "not-found",
  "not_found",
  "notfound",
  "indisponivel",
  "unavailable",
  "default-product",
  "default_product",
  "default-image",
  "default_image",
  "product-default",
  "imagem-padrao",
  "foto-padrao",
  "padrao.png",
  "padrao.jpg",
  "default.jpg",
  "default.png",
  "logo",
  "banner",
  "favicon",
  "avatar",
  "sprite",
  "loading",
  "spinner",
  "blank",
  "spacer",
  "pixel",
  "watermark",
  "coming-soon",
  "coming_soon",
  "missing",
  "empty",
  "broken",
  "bluesoft.com.br/assets/product-placeholder",
  "assets/no-image",
  "s3.amazonaws.com/cosmos-placeholder",
  "static.openfoodfacts.org/images/misc",
];

// Hashes SHA-256 conhecidos de imagens genéricas/placeholder de CDNs
const KNOWN_PLACEHOLDER_HASHES = new Set<string>([
  "e3b0c44298fc1c149afbf4c8996fb92427ae41e4649b934ca495991b7852b855", // 0 bytes
]);

export function isPlaceholderImageUrl(url?: string | null): boolean {
  if (!url) return true;
  const trimmed = String(url).trim();
  if (!trimmed || trimmed === "IGNORE") return true;
  const lower = trimmed.toLowerCase();
  if (lower.startsWith("data:image/svg")) return true;
  if (/\.(svg|ico|gif)(\?|$|#)/i.test(lower)) return true;

  for (const kw of JUNK_IMAGE_KEYWORDS) {
    if (lower.includes(kw)) {
      // Evita falso positivo em URLs do nosso próprio Supabase Storage bucket products/ean/{ean}.jpg
      if (lower.includes("/storage/v1/object/public/products/ean/") && kw === "default") {
        continue;
      }
      return true;
    }
  }
  return false;
}

// ============================================================================
// UTILITÁRIOS HTTP + PARSE DE DIMENSÕES E ASSINATURA DE IMAGEM
// ============================================================================

// ============================================================================
// PROTEÇÃO ANTI-SSRF PARA DOWNLOAD DE IMAGENS EXTERNAS
// ============================================================================

const MAX_EXTERNAL_IMAGE_REDIRECTS = 2;

function ipv4ToUint32(ip: string): number | null {
  const parts = ip.split(".");
  if (parts.length !== 4) return null;
  let value = 0;
  for (const part of parts) {
    if (!/^\d{1,3}$/.test(part)) return null;
    const num = Number(part);
    if (!Number.isInteger(num) || num < 0 || num > 255) return null;
    value = ((value << 8) | num) >>> 0;
  }
  return value >>> 0;
}

function isPrivateOrReservedIpv4(ip: string): boolean {
  const num = ipv4ToUint32(ip);
  if (num === null) return true;
  const inCidr = (baseIp: string, prefixLen: number): boolean => {
    const base = ipv4ToUint32(baseIp);
    if (base === null) return false;
    const mask = prefixLen === 0 ? 0 : (0xffffffff << (32 - prefixLen)) >>> 0;
    return (num & mask) === (base & mask);
  };

  return (
    inCidr("0.0.0.0", 8) ||       // Current network
    inCidr("10.0.0.0", 8) ||      // RFC 1918 private
    inCidr("100.64.0.0", 10) ||   // CGNAT / Shared Address Space (RFC 6598)
    inCidr("127.0.0.0", 8) ||     // Loopback
    inCidr("169.254.0.0", 16) ||  // Link-local / Cloud Metadata (169.254.169.254)
    inCidr("172.16.0.0", 12) ||   // RFC 1918 private
    inCidr("192.0.0.0", 24) ||    // IETF Protocol Assignments
    inCidr("192.0.2.0", 24) ||    // TEST-NET-1
    inCidr("192.168.0.0", 16) ||  // RFC 1918 private
    inCidr("198.18.0.0", 15) ||   // Benchmarking
    inCidr("198.51.100.0", 24) || // TEST-NET-2
    inCidr("203.0.113.0", 24) ||  // TEST-NET-3
    inCidr("224.0.0.0", 4) ||     // Multicast
    inCidr("240.0.0.0", 4)        // Reserved / Broadcast (255.255.255.255)
  );
}

function expandIpv6ToGroups(rawIp: string): number[] | null {
  const clean = rawIp.split("%")[0].replace(/^\[|\]$/g, "").toLowerCase();
  if (!clean) return null;

  // Handle dotted IPv4 tail (e.g. ::ffff:127.0.0.1 or ::127.0.0.1)
  let normalized = clean;
  const lastColon = normalized.lastIndexOf(":");
  if (lastColon !== -1 && normalized.slice(lastColon + 1).includes(".")) {
    const ipv4Tail = normalized.slice(lastColon + 1);
    const v4 = ipv4ToUint32(ipv4Tail);
    if (v4 === null) return null;
    const hi = ((v4 >>> 16) & 0xffff).toString(16);
    const lo = (v4 & 0xffff).toString(16);
    normalized = `${normalized.slice(0, lastColon)}:${hi}:${lo}`;
  }

  const doubleColonParts = normalized.split("::");
  if (doubleColonParts.length > 2) return null;

  const left = doubleColonParts[0] ? doubleColonParts[0].split(":").filter(Boolean) : [];
  const right =
    doubleColonParts.length === 2 && doubleColonParts[1]
      ? doubleColonParts[1].split(":").filter(Boolean)
      : [];

  let groupsStr: string[];
  if (doubleColonParts.length === 2) {
    const missing = 8 - (left.length + right.length);
    if (missing < 1) return null;
    groupsStr = [...left, ...Array(missing).fill("0"), ...right];
  } else {
    if (left.length !== 8) return null;
    groupsStr = left;
  }

  const groups: number[] = [];
  for (const g of groupsStr) {
    if (!/^[0-9a-f]{1,4}$/.test(g)) return null;
    groups.push(parseInt(g, 16));
  }
  return groups.length === 8 ? groups : null;
}

export function isPrivateOrReservedIp(rawIp: string): boolean {
  const clean = String(rawIp || "").trim().replace(/^\[|\]$/g, "").split("%")[0];
  const ipVersion = net.isIP(clean);
  if (ipVersion === 4) {
    return isPrivateOrReservedIpv4(clean);
  }
  if (ipVersion === 6) {
    const groups = expandIpv6ToGroups(clean);
    if (!groups) return true;

    const allZero = groups.every((g) => g === 0);
    if (allZero) return true; // :: (unspecified)

    const isLoopback =
      groups[0] === 0 &&
      groups[1] === 0 &&
      groups[2] === 0 &&
      groups[3] === 0 &&
      groups[4] === 0 &&
      groups[5] === 0 &&
      groups[6] === 0 &&
      groups[7] === 1;
    if (isLoopback) return true; // ::1

    // IPv4-mapped IPv6 (::ffff:0:0/96) ou IPv4-compatible (::/96)
    const isIpv4Mapped =
      groups[0] === 0 &&
      groups[1] === 0 &&
      groups[2] === 0 &&
      groups[3] === 0 &&
      groups[4] === 0 &&
      (groups[5] === 0xffff || groups[5] === 0);
    // NAT64 well-known prefix (64:ff9b::/96)
    const isNat64 =
      groups[0] === 0x0064 &&
      groups[1] === 0xff9b &&
      groups[2] === 0 &&
      groups[3] === 0 &&
      groups[4] === 0 &&
      groups[5] === 0;
    if (isIpv4Mapped || isNat64) {
      const a = (groups[6] >>> 8) & 0xff;
      const b = groups[6] & 0xff;
      const c = (groups[7] >>> 8) & 0xff;
      const d = groups[7] & 0xff;
      return isPrivateOrReservedIpv4(`${a}.${b}.${c}.${d}`);
    }

    // fc00::/7 (Unique Local Address fc00:: - fdff::)
    if ((groups[0] & 0xfe00) === 0xfc00) return true;
    // fe80::/10 (Link-local)
    if ((groups[0] & 0xffc0) === 0xfe80) return true;
    // fec0::/10 (Deprecated site-local)
    if ((groups[0] & 0xffc0) === 0xfec0) return true;
    // ff00::/8 (Multicast)
    if ((groups[0] & 0xff00) === 0xff00) return true;
    // 2001:db8::/32 (Documentation)
    if (groups[0] === 0x2001 && groups[1] === 0x0db8) return true;
    // 100::/64 (Discard-Only)
    if (groups[0] === 0x0100 && groups[1] === 0 && groups[2] === 0 && groups[3] === 0) return true;

    return false;
  }
  return true;
}

export interface ExternalUrlValidationResult {
  ok: boolean;
  url?: URL;
  reason?: string;
}

export async function validateSafeExternalUrl(
  rawUrl: string
): Promise<ExternalUrlValidationResult> {
  const trimmed = String(rawUrl || "").trim();
  if (!trimmed) {
    return { ok: false, reason: "URL externa ausente." };
  }

  let parsed: URL;
  try {
    parsed = new URL(trimmed);
  } catch {
    return { ok: false, reason: "URL externa inválida." };
  }

  if (parsed.protocol !== "https:") {
    return { ok: false, reason: "Protocolo não permitido. Utilize exclusivamente URLs HTTPS." };
  }

  if (parsed.username || parsed.password) {
    return { ok: false, reason: "Credenciais embutidas na URL não são permitidas." };
  }

  if (parsed.port && parsed.port !== "443") {
    return { ok: false, reason: "Porta não permitida. Apenas a porta padrão HTTPS (443) é aceita." };
  }

  const rawHost = parsed.hostname.replace(/^\[|\]$/g, "").toLowerCase().replace(/\.+$/, "");
  if (!rawHost) {
    return { ok: false, reason: "Hostname inválido na URL externa." };
  }

  if (
    rawHost === "localhost" ||
    rawHost.endsWith(".localhost") ||
    rawHost.endsWith(".local") ||
    rawHost.endsWith(".internal") ||
    rawHost === "metadata" ||
    rawHost === "metadata.google.internal" ||
    rawHost === "instance-data"
  ) {
    return { ok: false, reason: "Destino local ou interno bloqueado por segurança." };
  }

  const literalIpVersion = net.isIP(rawHost);
  if (literalIpVersion !== 0) {
    if (isPrivateOrReservedIp(rawHost)) {
      return { ok: false, reason: "Endereço IP privado ou reservado bloqueado por segurança." };
    }
    return { ok: true, url: parsed };
  }

  if (!rawHost.includes(".")) {
    return { ok: false, reason: "Hostname interno ou incompleto bloqueado por segurança." };
  }

  let records: Array<{ address: string; family: number }>;
  try {
    records = await dns.lookup(rawHost, { all: true, verbatim: true });
  } catch {
    return { ok: false, reason: "Não foi possível resolver o domínio da URL externa." };
  }

  if (!Array.isArray(records) || records.length === 0) {
    return { ok: false, reason: "Domínio da URL externa não retornou endereço válido." };
  }

  for (const rec of records) {
    if (!rec?.address || isPrivateOrReservedIp(rec.address)) {
      return { ok: false, reason: "O domínio informado resolve para um endereço IP privado ou reservado." };
    }
  }

  return { ok: true, url: parsed };
}

async function fetchWithTimeout(
  url: string,
  options: RequestInit = {},
  timeoutMs: number = DEFAULT_TIMEOUT_MS
): Promise<Response> {
  const controller = new AbortController();
  const id = setTimeout(() => controller.abort(), timeoutMs);
  try {
    const response = await fetch(url, {
      ...options,
      signal: controller.signal,
      headers: {
        "User-Agent":
          "Mozilla/5.0 (Windows NT 10.0; Win64; x64) AppleWebKit/537.36 (KHTML, like Gecko) Chrome/126.0.0.0 Safari/537.36",
        Accept: "application/json, text/html, image/webp, image/jpeg, image/png, */*;q=0.8",
        "Accept-Language": "pt-BR,pt;q=0.9,en;q=0.8",
        ...(options.headers || {}),
      },
    });
    return response;
  } finally {
    clearTimeout(id);
  }
}

function detectImageSignature(
  buffer: Buffer
): "image/jpeg" | "image/png" | "image/webp" | null {
  if (!buffer || buffer.length < 16) return null;

  // JPEG: FF D8 FF
  if (buffer[0] === 0xff && buffer[1] === 0xd8 && buffer[2] === 0xff) {
    return "image/jpeg";
  }
  // PNG: 89 50 4E 47 0D 0A 1A 0A
  if (
    buffer[0] === 0x89 &&
    buffer[1] === 0x50 &&
    buffer[2] === 0x4e &&
    buffer[3] === 0x47 &&
    buffer[4] === 0x0d &&
    buffer[5] === 0x0a &&
    buffer[6] === 0x1a &&
    buffer[7] === 0x0a
  ) {
    return "image/png";
  }
  // WEBP: RIFF....WEBP
  if (
    buffer[0] === 0x52 &&
    buffer[1] === 0x49 &&
    buffer[2] === 0x46 &&
    buffer[3] === 0x46 &&
    buffer[8] === 0x57 &&
    buffer[9] === 0x45 &&
    buffer[10] === 0x42 &&
    buffer[11] === 0x50
  ) {
    return "image/webp";
  }
  return null;
}

function getImageDimensions(
  buffer: Buffer,
  contentType: "image/jpeg" | "image/png" | "image/webp"
): { width: number; height: number } | null {
  try {
    if (contentType === "image/png" && buffer.length >= 24) {
      const width = buffer.readUInt32BE(16);
      const height = buffer.readUInt32BE(20);
      if (width > 0 && height > 0) return { width, height };
    }

    if (contentType === "image/jpeg") {
      let offset = 2;
      while (offset + 9 < buffer.length) {
        if (buffer[offset] !== 0xff) {
          offset++;
          continue;
        }
        const marker = buffer[offset + 1];
        // Ignora padding 0xFF
        if (marker === 0xff) {
          offset++;
          continue;
        }
        // Marcadores SOF0..SOF3, SOF5..SOF7, SOF9..SOF11, SOF13..SOF15
        if (
          (marker >= 0xc0 && marker <= 0xc3) ||
          (marker >= 0xc5 && marker <= 0xc7) ||
          (marker >= 0xc9 && marker <= 0xcb) ||
          (marker >= 0xcd && marker <= 0xcf)
        ) {
          const height = buffer.readUInt16BE(offset + 5);
          const width = buffer.readUInt16BE(offset + 7);
          if (width > 0 && height > 0) return { width, height };
          break;
        }
        if (marker === 0xd9 || marker === 0xda) break;
        const segmentLength = buffer.readUInt16BE(offset + 2);
        if (segmentLength < 2) break;
        offset += 2 + segmentLength;
      }
    }

    if (contentType === "image/webp" && buffer.length >= 30) {
      const chunkHeader = buffer.toString("ascii", 12, 16);
      if (chunkHeader === "VP8 " && buffer.length >= 30) {
        const width = buffer.readUInt16LE(26) & 0x3fff;
        const height = buffer.readUInt16LE(28) & 0x3fff;
        if (width > 0 && height > 0) return { width, height };
      } else if (chunkHeader === "VP8L" && buffer.length >= 25) {
        const bits = buffer.readUInt32LE(21);
        const width = (bits & 0x3fff) + 1;
        const height = ((bits >> 14) & 0x3fff) + 1;
        if (width > 0 && height > 0) return { width, height };
      } else if (chunkHeader === "VP8X" && buffer.length >= 30) {
        const width = 1 + buffer.readUIntLE(24, 3);
        const height = 1 + buffer.readUIntLE(27, 3);
        if (width > 0 && height > 0) return { width, height };
      }
    }
  } catch {
    return null;
  }
  return null;
}

async function downloadAndValidateImageTechnical(
  imageUrl: string,
  rejectedHashes?: Set<string>
): Promise<{ ok: boolean; data?: DownloadedImageInfo; reason?: string }> {
  if (!imageUrl) {
    return { ok: false, reason: "URL de imagem inválida" };
  }
  if (isPlaceholderImageUrl(imageUrl)) {
    return { ok: false, reason: "URL bloqueada pelo filtro anti-placeholder/banner" };
  }

  try {
    let currentUrl = imageUrl.trim();
    let res: Response | null = null;

    for (let redirectCount = 0; redirectCount <= MAX_EXTERNAL_IMAGE_REDIRECTS; redirectCount++) {
      const safeCheck = await validateSafeExternalUrl(currentUrl);
      if (!safeCheck.ok) {
        return { ok: false, reason: safeCheck.reason };
      }

      const attemptRes = await fetchWithTimeout(
        safeCheck.url.toString(),
        {
          redirect: "manual",
          headers: {
            Accept: "image/jpeg,image/png,image/webp;q=0.9,*/*;q=0.1",
          },
        },
        9000
      );

      if ([301, 302, 303, 307, 308].includes(attemptRes.status)) {
        if (redirectCount >= MAX_EXTERNAL_IMAGE_REDIRECTS) {
          return {
            ok: false,
            reason: `Número máximo de redirecionamentos excedido (máx. ${MAX_EXTERNAL_IMAGE_REDIRECTS})`,
          };
        }
        const location = attemptRes.headers.get("location");
        if (!location) {
          return { ok: false, reason: "Redirecionamento sem cabeçalho Location" };
        }
        try {
          currentUrl = new URL(location, safeCheck.url).toString();
        } catch {
          return { ok: false, reason: "URL de redirecionamento inválida" };
        }
        continue;
      }

      res = attemptRes;
      break;
    }

    if (!res) {
      return { ok: false, reason: "Não foi possível completar o download seguro da imagem" };
    }

    if (!res.ok) {
      return { ok: false, reason: `HTTP ${res.status} ao baixar imagem` };
    }

    const rawContentType = (res.headers.get("content-type") || "").toLowerCase();
    // Rejeita HTML, JSON, SVG, GIF explícitos
    if (
      rawContentType.includes("text/html") ||
      rawContentType.includes("application/json") ||
      rawContentType.includes("image/svg") ||
      rawContentType.includes("image/gif") ||
      rawContentType.includes("image/x-icon")
    ) {
      return { ok: false, reason: `Tipo MIME rejeitado (${rawContentType.split(";")[0]})` };
    }

    const arrayBuffer = await res.arrayBuffer();
    const buffer = Buffer.from(arrayBuffer);

    if (buffer.length < MIN_VALID_IMAGE_BYTES) {
      return {
        ok: false,
        reason: `Arquivo muito pequeno (${buffer.length} bytes < 4KB)`,
      };
    }
    if (buffer.length > MAX_VALID_IMAGE_BYTES) {
      return {
        ok: false,
        reason: `Arquivo excede limite (${Math.round(buffer.length / 1024 / 1024)}MB > 10MB)`,
      };
    }

    // Valida assinatura binária real (rejeita HTML disfarçado, SVG, GIF animado)
    const detectedMime = detectImageSignature(buffer);
    if (!detectedMime) {
      return {
        ok: false,
        reason: "Assinatura binária inválida (aceito apenas JPEG, PNG ou WEBP reais)",
      };
    }

    // Valida dimensões e proporção
    const dims = getImageDimensions(buffer, detectedMime);
    if (!dims || dims.width < MIN_IMAGE_DIMENSION_PX || dims.height < MIN_IMAGE_DIMENSION_PX) {
      return {
        ok: false,
        reason: dims
          ? `Resolução insuficiente (${dims.width}x${dims.height}px < ${MIN_IMAGE_DIMENSION_PX}px)`
          : "Não foi possível ler dimensões válidas da imagem",
      };
    }

    const aspectRatio = dims.width / dims.height;
    if (aspectRatio > 1.75 || aspectRatio < 0.38) {
      return {
        ok: false,
        reason: `Proporção extrema de banner/strip (${dims.width}x${dims.height}px)`,
      };
    }

    const sha256 = crypto.createHash("sha256").update(buffer).digest("hex");
    if (KNOWN_PLACEHOLDER_HASHES.has(sha256)) {
      return { ok: false, reason: "Imagem corresponde a placeholder conhecido" };
    }
    if (rejectedHashes && rejectedHashes.has(sha256)) {
      return { ok: false, reason: "Imagem previamente marcada como incorreta para este EAN" };
    }

    return {
      ok: true,
      data: {
        buffer,
        contentType: detectedMime,
        width: dims.width,
        height: dims.height,
        sizeBytes: buffer.length,
        sha256,
      },
    };
  } catch (err: any) {
    return {
      ok: false,
      reason: err?.name === "AbortError" ? "Timeout ao baixar imagem" : `Erro no download: ${err?.message || "desconhecido"}`,
    };
  }
}

// ============================================================================
// CAMADA 2B: FILTRO LEXICAL DE FARMÁCIA (DOSAGEM, FORMA, QUANTIDADE, MARCA/LAB)
// ============================================================================

interface ExtractedPharmaTokens {
  dosages: Set<string>;
  packCounts: Set<string>;
  forms: Set<string>;
  labs: Set<string>;
  coreWords: Set<string>;
}

const STOPWORDS = new Set([
  "de",
  "da",
  "do",
  "das",
  "dos",
  "com",
  "sem",
  "para",
  "por",
  "em",
  "na",
  "no",
  "nas",
  "nos",
  "a",
  "o",
  "e",
  "ou",
  "um",
  "uma",
  "uso",
  "adulto",
  "infantil",
  "oral",
  "topico",
  "generico",
  "gen",
  "similar",
  "medicamento",
  "caixa",
  "cx",
  "frasco",
  "fr",
  "embalagem",
  "emb",
  "kit",
  "leve",
  "pague",
  "oferta",
  "promocao",
  "unidade",
  "unidades",
  "un",
  "unid",
  "c",
  "s",
]);

const FORM_GROUPS: Array<{ group: string; patterns: RegExp[] }> = [
  { group: "comprimido", patterns: [/\b(cpr|comp|comprimidos?|drg|drageas?|caplets?)\b/] },
  { group: "capsula", patterns: [/\b(caps?|capsulas?)\b/] },
  { group: "gotas", patterns: [/\b(gotas?|gts|solucao\s+oral\s+gotas?)\b/] },
  { group: "xarope", patterns: [/\b(xarope|xpe|suspensao|solucao\s+oral|elixir)\b/] },
  { group: "creme_pomada", patterns: [/\b(creme|pomada|gel\s+creme|gel\b|locao|ungueto|balsamo)\b/] },
  { group: "spray", patterns: [/\b(spray|aerosol|aerossol|nasal)\b/] },
  { group: "injetavel", patterns: [/\b(injetavel|inj|ampola|ampolas|seringa)\b/] },
  { group: "colirio", patterns: [/\b(colirio|oftalmico|oftalmica)\b/] },
  { group: "supositorio", patterns: [/\b(supositorio|supositorios)\b/] },
  { group: "shampoo", patterns: [/\b(shampoo|xampu)\b/] },
  { group: "condicionador", patterns: [/\b(condicionador)\b/] },
  { group: "sabonete", patterns: [/\b(sabonete)\b/] },
  { group: "desodorante", patterns: [/\b(desodorante|antitranspirante)\b/] },
  { group: "protetor_solar", patterns: [/\b(protetor\s+solar|bloqueador\s+solar|fps\s*\d+)\b/] },
  { group: "fralda", patterns: [/\b(fralda|fraldas)\b/] },
  { group: "absorvente", patterns: [/\b(absorvente|absorventes)\b/] },
];

function normalizeDosageToken(rawNum: string, rawUnit: string): string {
  const num = parseFloat(rawNum.replace(",", "."));
  const unit = rawUnit.toLowerCase().replace("µ", "mc").replace("u", "mc");
  if (!Number.isFinite(num) || num <= 0) return `${rawNum}${rawUnit}`;

  // Normaliza g <-> mg para evitar falso conflito entre "1g" e "1000mg" ou "0,5g" e "500mg"
  if (unit === "g" || unit === "gr") {
    if (num <= 5) {
      const mg = Math.round(num * 1000 * 100) / 100;
      return `${mg}mg`;
    }
    return `${num}g`;
  }
  if (unit === "l") {
    const ml = Math.round(num * 1000);
    return `${ml}ml`;
  }
  if (unit === "iu") return `${num}ui`;
  return `${num}${unit}`;
}

function extractPharmaTokens(text: string): ExtractedPharmaTokens {
  const norm = normalizeText(text);
  const dosages = new Set<string>();
  const packCounts = new Set<string>();
  const forms = new Set<string>();
  const labs = new Set<string>();
  const coreWords = new Set<string>();

  // 1. Dosagens e concentrações (ex: 500mg, 1g, 20mg/ml, 100mcg, 200ml, 500ui, 2%)
  const dosageRegex = /(\d+(?:[.,]\d+)?)\s*(mg\/ml|mg\/g|mcg\/ml|mg|mcg|ug|µg|gr|g|ml|l|ui|iu|%)\b/g;
  let m: RegExpExecArray | null;
  while ((m = dosageRegex.exec(norm)) !== null) {
    dosages.add(normalizeDosageToken(m[1], m[2]));
  }

  // 2. Quantidade na embalagem (ex: 10 cpr, 30 caps, 20 envelopes, 60 un)
  const packRegex =
    /(?:\bc\/?\s*|\bcom\s+)?(\d{1,4})\s*(cpr|comp|comprimidos?|caps?|capsulas?|drg|drageas?|env|envelopes?|saches?|amp|ampolas?|flaconetes?|tiras?|unid|unidades?|un|frascos?|fr|blisters?)\b/g;
  while ((m = packRegex.exec(norm)) !== null) {
    const qty = parseInt(m[1], 10);
    if (qty > 0 && qty <= 2000) {
      packCounts.add(String(qty));
    }
  }

  // 3. Forma farmacêutica / tipo de produto
  for (const fg of FORM_GROUPS) {
    if (fg.patterns.some((p) => p.test(norm))) {
      forms.add(fg.group);
    }
  }

  // 4. Laboratórios conhecidos
  for (const lab of KNOWN_GENERIC_MANUFACTURERS) {
    const escaped = lab.replace(/[.*+?^${}()|[\]\\]/g, "\\$&");
    if (new RegExp(`\\b${escaped}\\b`, "i").test(norm)) {
      // Normaliza sinônimos de laboratório
      const canonical =
        lab === "neoquimica"
          ? "neo quimica"
          : lab === "novaquimica"
          ? "nova quimica"
          : lab === "uniaoquimica"
          ? "uniao quimica"
          : lab === "prati" || lab === "prati-donaduzzi"
          ? "prati donaduzzi"
          : lab === "hertz"
          ? "kley hertz"
          : lab === "fqm"
          ? "farmoquimica"
          : lab;
      labs.add(canonical);
    }
  }

  // 5. Palavras centrais (substâncias/marcas)
  const stripped = norm
    .replace(dosageRegex, " ")
    .replace(/[^a-z0-9\s]/g, " ")
    .split(/\s+/)
    .filter((w) => w.length >= 3 && !/^\d+$/.test(w) && !STOPWORDS.has(w));
  for (const w of stripped) {
    coreWords.add(w);
  }

  return { dosages, packCounts, forms, labs, coreWords };
}

function setsOverlap<T>(a: Set<T>, b: Set<T>): boolean {
  for (const item of a) {
    if (b.has(item)) return true;
  }
  return false;
}

const PHARMA_LAB_EQUIVALENCE_GROUPS: string[][] = [
  ["medley", "sanofi"],
  ["neo quimica", "hypera", "brainfarma", "mantecorp", "cosmed"],
  ["ems", "germed", "legrand", "nova quimica"],
  ["viatris", "mylan"],
];

function getLabEquivalenceGroupIndex(lab: string): number {
  return PHARMA_LAB_EQUIVALENCE_GROUPS.findIndex((grp) => grp.includes(lab));
}

function labsMatchOrEquivalent(a: Set<string>, b: Set<string>): boolean {
  if (setsOverlap(a, b)) return true;
  for (const labA of a) {
    const grpA = getLabEquivalenceGroupIndex(labA);
    if (grpA === -1) continue;
    for (const labB of b) {
      if (getLabEquivalenceGroupIndex(labB) === grpA) return true;
    }
  }
  return false;
}

function evaluateLexicalMatch(
  target: { productName?: string; manufacturer?: string; presentation?: string; drugType?: string },
  candidate: { title?: string; brand?: string; url?: string; eanMatched?: boolean; sourceTier: CandidateSourceTier },
  cleanEan: string
): {
  lexicalScore: number;
  warnings: string[];
  hardConflict: boolean;
  conflictReason?: string;
} {
  const targetText = [target.productName, target.presentation, target.manufacturer]
    .filter(Boolean)
    .join(" ");
  const candidateText = [candidate.title, candidate.brand].filter(Boolean).join(" ");

  if (!targetText.trim()) {
    return { lexicalScore: 0, warnings: [], hardConflict: false };
  }

  // Quando a fonte é CDN por EAN direto (ex: Cosmos CDN sem texto), não dá para pontuar lexicalmente
  // — nesse caso, a validação visual do Gemini Vision decidirá.
  if (!candidateText.trim()) {
    if (candidate.eanMatched) {
      return {
        lexicalScore: 0,
        warnings: ["Fonte sem título textual (depende de validação visual)"],
        hardConflict: false,
      };
    }
    return {
      lexicalScore: -40,
      warnings: ["Candidato sem título e sem confirmação de EAN"],
      hardConflict: true,
      conflictReason: "Candidato web sem título nem confirmação de EAN",
    };
  }

  const tTokens = extractPharmaTokens(targetText);
  const cTokens = extractPharmaTokens(candidateText);
  const warnings: string[] = [];
  let score = 0;
  let hardConflict = false;
  let conflictReason: string | undefined;

  // 1. Correspondência de dosagem (CRÍTICO)
  if (tTokens.dosages.size > 0 && cTokens.dosages.size > 0) {
    if (setsOverlap(tTokens.dosages, cTokens.dosages)) {
      score += 22;
    } else {
      const msg = `Dosagem conflitante (esperado ${Array.from(tTokens.dosages).join("/")}, candidato ${Array.from(cTokens.dosages).join("/")})`;
      warnings.push(msg);
      score -= 60;
      hardConflict = true;
      conflictReason = msg;
    }
  }

  // 2. Correspondência de forma farmacêutica (CRÍTICO)
  if (tTokens.forms.size > 0 && cTokens.forms.size > 0) {
    const formsOverlap = setsOverlap(tTokens.forms, cTokens.forms);
    const isDesodoranteSprayCompatible =
      !formsOverlap &&
      ((tTokens.forms.has("desodorante") && cTokens.forms.has("spray")) ||
        (tTokens.forms.has("spray") && cTokens.forms.has("desodorante")));
    if (formsOverlap) {
      score += 15;
    } else if (isDesodoranteSprayCompatible) {
      // Muitos ERPs omitem "aerosol/spray" em desodorantes e o site inclui (ou vice-versa)
      score += 8;
    } else {
      const msg = `Forma farmacêutica incompatível (esperado ${Array.from(tTokens.forms).join("/")}, candidato ${Array.from(cTokens.forms).join("/")})`;
      warnings.push(msg);
      score -= 55;
      hardConflict = true;
      conflictReason = conflictReason || msg;
    }
  }

  // 3. Correspondência de quantidade na embalagem (ex: 10cpr vs 30cpr)
  if (tTokens.packCounts.size > 0 && cTokens.packCounts.size > 0) {
    if (setsOverlap(tTokens.packCounts, cTokens.packCounts)) {
      score += 12;
    } else {
      const msg = `Quantidade divergente (esperado ${Array.from(tTokens.packCounts).join("/")}, candidato ${Array.from(cTokens.packCounts).join("/")})`;
      warnings.push(msg);
      score -= 32;
      // Para fontes web/marketplace sem EAN confirmado, divergência de quantidade é conflito rígido
      if (!candidate.eanMatched) {
        hardConflict = true;
        conflictReason = conflictReason || msg;
      }
    }
  }

  // 4. Correspondência de laboratório / marca (com equivalência de grupos farmacêuticos)
  if (tTokens.labs.size > 0 && cTokens.labs.size > 0) {
    if (labsMatchOrEquivalent(tTokens.labs, cTokens.labs)) {
      score += 18;
    } else {
      const msg = `Laboratório conflitante (esperado ${Array.from(tTokens.labs).join("/")}, candidato ${Array.from(cTokens.labs).join("/")})`;
      warnings.push(msg);
      score -= 55;
      hardConflict = true;
      conflictReason = conflictReason || msg;
    }
  }

  // 5. Sobreposição de palavras centrais do nome do produto
  const tCore = Array.from(tTokens.coreWords);
  if (tCore.length > 0) {
    let matchedWords = 0;
    for (const w of tCore) {
      if (
        cTokens.coreWords.has(w) ||
        Array.from(cTokens.coreWords).some((cw) => cw.startsWith(w) || w.startsWith(cw))
      ) {
        matchedWords++;
      }
    }
    const overlapRatio = matchedWords / tCore.length;
    if (matchedWords === 0) {
      const eanInText = normalizeText(candidateText).includes(cleanEan);
      if (!eanInText) {
        const msg = "Nome do candidato não corresponde ao produto cadastrado";
        warnings.push(msg);
        score -= 50;
        hardConflict = true;
        conflictReason = conflictReason || msg;
      }
    } else if (overlapRatio >= 0.6) {
      score += 20;
    } else if (overlapRatio >= 0.35) {
      score += 10;
    } else {
      score -= 10;
      warnings.push("Baixa correspondência nominal com o título do candidato");
      if (candidate.sourceTier === "web_search" && !candidate.eanMatched && matchedWords < 2 && tCore.length >= 3) {
        hardConflict = true;
        conflictReason = conflictReason || "Baixa correspondência nominal em busca web";
      }
    }
  }

  return { lexicalScore: score, warnings, hardConflict, conflictReason };
}

// ============================================================================
// CAMADA 2A: PROVEDORES MULTI-CANDIDATO (VTEX, COSMOS, OPEN FACTS, ML, BING)
// ============================================================================

const VTEX_PHARMACY_ENDPOINTS = [
  {
    name: "Drogaria São Paulo",
    baseUrl: "https://www.drogariasaopaulo.com.br/api/catalog_system/pub/products/search?fq=alternateIds_Ean:",
    score: 96,
  },
  {
    name: "Drogarias Pacheco",
    baseUrl: "https://www.drogariaspacheco.com.br/api/catalog_system/pub/products/search?fq=alternateIds_Ean:",
    score: 96,
  },
  {
    name: "Pague Menos",
    baseUrl: "https://www.paguemenos.com.br/api/catalog_system/pub/products/search?fq=alternateIds_Ean:",
    score: 95,
  },
  {
    name: "Drogaria Araújo",
    baseUrl: "https://www.araujo.com.br/api/catalog_system/pub/products/search?fq=alternateIds_Ean:",
    score: 95,
  },
  {
    name: "Farmácias Nissei",
    baseUrl: "https://www.farmaciasnissei.com.br/api/catalog_system/pub/products/search?fq=alternateIds_Ean:",
    score: 93,
  },
  {
    name: "Panvel",
    baseUrl: "https://www.panvel.com/api/catalog_system/pub/products/search?fq=alternateIds_Ean:",
    score: 94,
  },
  {
    name: "Drogaria Venancio",
    baseUrl: "https://www.drogariavenancio.com.br/api/catalog_system/pub/products/search?fq=alternateIds_Ean:",
    score: 93,
  },
];

const TRUSTED_PHARMACY_DOMAINS = [
  "drogasil.com.br",
  "drogaraia.com.br",
  "drogariasaopaulo.com.br",
  "drogariaspacheco.com.br",
  "paguemenos.com.br",
  "panvel.com",
  "araujo.com.br",
  "farmaciasnissei.com.br",
  "drogariavenancio.com.br",
  "ultrafarma.com.br",
  "farmadelivery.com.br",
  "drogariasaojoao.com.br",
  "farmaciasapp.com.br",
  "onofre.com.br",
  "drogariacatarinense.com.br",
  "drogariaminasbrasil.com.br",
  "drogariaglobo.com.br",
  "drogariaiguatemi.com.br",
  "cdn-cosmos.bluesoft.com.br",
  "vteximg.com.br",
  "vtexassets.com",
];

function isTrustedPharmacyDomain(urlStr?: string): boolean {
  if (!urlStr) return false;
  const lower = urlStr.toLowerCase();
  return TRUSTED_PHARMACY_DOMAINS.some((d) => lower.includes(d));
}

async function collectVtexPharmacyCandidates(cleanEan: string): Promise<RawCandidate[]> {
  const queries = VTEX_PHARMACY_ENDPOINTS.map(async (pharmacy): Promise<RawCandidate | null> => {
    try {
      const res = await fetchWithTimeout(
        `${pharmacy.baseUrl}${encodeURIComponent(cleanEan)}`,
        { headers: { Accept: "application/json" } },
        3500
      );
      if (!res.ok) return null;
      const data = await res.json();
      if (!Array.isArray(data) || data.length === 0) return null;

      for (const product of data) {
        if (!Array.isArray(product?.items)) continue;
        // CRÍTICO: localiza exatamente o SKU (item) cujo EAN corresponde a cleanEan
        const exactItem = product.items.find((it: any) => {
          const itemEan = String(it?.ean || "").replace(/\D/g, "");
          return itemEan === cleanEan;
        });
        if (!exactItem) continue;

        const images = Array.isArray(exactItem.images) ? exactItem.images : [];
        const validImg = images.find(
          (img: any) => img?.imageUrl && !isPlaceholderImageUrl(img.imageUrl)
        );
        if (!validImg?.imageUrl) continue;

        const cleanUrl = String(validImg.imageUrl).trim().replace(/^http:\/\//i, "https://");
        const title = String(exactItem.nameComplete || product.productName || exactItem.name || "").trim();
        const brand = String(product.brand || "").trim();

        return {
          id: `vtex_${pharmacy.name}_${crypto.createHash("md5").update(cleanUrl).digest("hex").slice(0, 8)}`,
          url: cleanUrl,
          source: `Rede ${pharmacy.name}`,
          sourceTier: "pharmacy_vtex",
          title,
          brand,
          eanMatched: true,
          sourceScore: pharmacy.score,
        };
      }
      return null;
    } catch {
      return null;
    }
  });

  const settled = await Promise.allSettled(queries);
  const out: RawCandidate[] = [];
  for (const s of settled) {
    if (s.status === "fulfilled" && s.value) {
      out.push(s.value);
    }
  }
  return out;
}

async function collectCosmosCandidates(cleanEan: string): Promise<RawCandidate[]> {
  const results: RawCandidate[] = [];
  const token = String(process.env.COSMOS_API_TOKEN || "").trim();

  if (token) {
    try {
      const res = await fetchWithTimeout(
        `https://api.cosmos.bluesoft.com.br/gtins/${encodeURIComponent(cleanEan)}.json`,
        {
          headers: {
            "X-Cosmos-Token": token,
            Accept: "application/json",
          },
        },
        3500
      );
      if (res.ok) {
        const data: any = await res.json();
        const thumb = String(data?.thumbnail || "").trim();
        if (thumb && !isPlaceholderImageUrl(thumb)) {
          results.push({
            id: `cosmos_api_${cleanEan}`,
            url: thumb.replace(/^http:\/\//i, "https://"),
            source: "Cosmos Bluesoft API",
            sourceTier: "cosmos",
            title: String(data?.description || "").trim(),
            brand: String(data?.brand?.name || "").trim(),
            eanMatched: true,
            sourceScore: 91,
          });
        }
      }
    } catch {
      // segue para CDN
    }
  }

  // Cosmos CDN público (sempre validado depois por filtros técnicos + Gemini Vision!)
  const cdnUrl = `https://cdn-cosmos.bluesoft.com.br/products/${cleanEan}`;
  if (!results.some((r) => r.url === cdnUrl)) {
    results.push({
      id: `cosmos_cdn_${cleanEan}`,
      url: cdnUrl,
      source: "Cosmos Bluesoft CDN",
      sourceTier: "cosmos",
      eanMatched: true,
      sourceScore: 80,
    });
  }

  return results;
}

async function collectOpenFactsCandidates(cleanEan: string): Promise<RawCandidate[]> {
  const endpoints = [
    {
      name: "OpenBeautyFacts",
      url: `https://world.openbeautyfacts.org/api/v0/product/${encodeURIComponent(cleanEan)}.json`,
      score: 79,
    },
    {
      name: "OpenFoodFacts",
      url: `https://world.openfoodfacts.org/api/v0/product/${encodeURIComponent(cleanEan)}.json`,
      score: 77,
    },
  ];

  const settled = await Promise.allSettled(
    endpoints.map(async (ep): Promise<RawCandidate | null> => {
      try {
        const res = await fetchWithTimeout(ep.url, { headers: { Accept: "application/json" } }, 3500);
        if (!res.ok) return null;
        const data: any = await res.json();
        if (data?.status !== 1 || !data?.product) return null;
        const p = data.product;
        const img = p.image_front_url || p.image_url || p.selected_images?.front?.display?.pt || p.selected_images?.front?.display?.en;
        if (!img || isPlaceholderImageUrl(img)) return null;
        const title = [p.product_name_pt || p.product_name, p.quantity].filter(Boolean).join(" ").trim();
        const brand = String(p.brands || "").trim();
        return {
          id: `${ep.name.toLowerCase()}_${cleanEan}`,
          url: String(img).trim().replace(/^http:\/\//i, "https://"),
          source: ep.name,
          sourceTier: "open_facts",
          title,
          brand,
          eanMatched: true,
          sourceScore: ep.score,
        };
      } catch {
        return null;
      }
    })
  );

  const out: RawCandidate[] = [];
  for (const s of settled) {
    if (s.status === "fulfilled" && s.value) out.push(s.value);
  }
  return out;
}

async function collectMercadoLivreCandidates(cleanEan: string): Promise<RawCandidate[]> {
  if (Date.now() < mlCircuitOpenUntil) {
    return [];
  }

  const urls = [
    {
      url: `https://api.mercadolibre.com/sites/MLB/search?product_identifier=${encodeURIComponent(cleanEan)}&limit=3`,
      exactId: true,
      score: 76,
    },
    {
      url: `https://api.mercadolibre.com/sites/MLB/search?q=${encodeURIComponent(cleanEan)}&limit=3`,
      exactId: false,
      score: 64,
    },
  ];

  const out: RawCandidate[] = [];
  for (const entry of urls) {
    if (Date.now() < mlCircuitOpenUntil) break;
    try {
      const res = await fetchWithTimeout(entry.url, { headers: { Accept: "application/json" } }, 3500);
      if (res.status === 401 || res.status === 403) {
        mlConsecutiveAuthFailures++;
        if (mlConsecutiveAuthFailures >= ML_CIRCUIT_BREAKER_THRESHOLD) {
          mlCircuitOpenUntil = Date.now() + ML_CIRCUIT_BREAKER_COOLDOWN_MS;
          console.warn(
            `[EAN Image] Circuit-breaker ativado para Mercado Livre após ${mlConsecutiveAuthFailures} respostas HTTP ${res.status} seguidas (pausa de 10 min).`
          );
        }
        break;
      }
      if (!res.ok) continue;
      mlConsecutiveAuthFailures = 0;
      const data: any = await res.json();
      const items = Array.isArray(data?.results) ? data.results : [];
      for (const item of items.slice(0, 2)) {
        const rawThumb = String(item?.thumbnail || "").trim();
        if (!rawThumb || isPlaceholderImageUrl(rawThumb)) continue;
        const highResUrl = rawThumb
          .replace(/^http:\/\//i, "https://")
          .replace(/-I\.(jpg|jpeg|webp|png)$/i, "-O.$1");
        const title = String(item?.title || "").trim();
        const permalink = String(item?.permalink || "");
        const hasEanInItem = entry.exactId || title.includes(cleanEan) || permalink.includes(cleanEan);
        out.push({
          id: `ml_${crypto.createHash("md5").update(highResUrl).digest("hex").slice(0, 8)}`,
          url: highResUrl,
          source: "Mercado Livre",
          sourceTier: "marketplace",
          title,
          eanMatched: hasEanInItem,
          sourceScore: hasEanInItem ? entry.score : entry.score - 8,
        });
      }
      if (out.length >= 2) break;
    } catch {
      // ignora erro de rede do ML
    }
  }
  return out;
}

async function collectBingImageCandidates(
  cleanEan: string,
  productName?: string
): Promise<RawCandidate[]> {
  const out: RawCandidate[] = [];
  const shortName = String(productName || "")
    .replace(/[^\p{L}\p{N}\s]/gu, " ")
    .trim()
    .split(/\s+/)
    .slice(0, 5)
    .join(" ");
  const query = shortName ? `"${cleanEan}" ${shortName}` : `"${cleanEan}"`;

  try {
    const bingUrl = `https://www.bing.com/images/search?q=${encodeURIComponent(query)}&form=HDRSC2&first=1`;
    const res = await fetchWithTimeout(bingUrl, {}, 4500);
    if (!res.ok) return out;
    const html = await res.text();

    const regex = /m="({[^"]+})"/g;
    let match: RegExpExecArray | null;
    while ((match = regex.exec(html)) !== null && out.length < 5) {
      try {
        const decoded = match[1]
          .replace(/&quot;/g, '"')
          .replace(/&amp;/g, "&")
          .replace(/&#39;/g, "'");
        const json = JSON.parse(decoded);
        const murl = String(json?.murl || "").trim();
        const title = String(json?.t || "").trim();
        const purl = String(json?.purl || "").trim();

        if (!murl || !murl.startsWith("http") || isPlaceholderImageUrl(murl)) continue;

        const eanInMeta =
          murl.includes(cleanEan) || purl.includes(cleanEan) || title.includes(cleanEan);
        const trustedDomain = isTrustedPharmacyDomain(murl) || isTrustedPharmacyDomain(purl);

        // Regra anti-lixo: sem título E sem EAN na URL/domínio confiável -> descarta!
        if (!title && !eanInMeta && !trustedDomain) continue;

        out.push({
          id: `bing_${crypto.createHash("md5").update(murl).digest("hex").slice(0, 8)}`,
          url: murl.replace(/^http:\/\//i, "https://"),
          source: trustedDomain ? "Busca Web (Farmácia)" : "Busca Web (Bing)",
          sourceTier: "web_search",
          title,
          eanMatched: eanInMeta,
          sourceScore: (trustedDomain ? 72 : 55) + (eanInMeta ? 12 : 0),
        });
      } catch {
        // ignora JSON malformado no HTML do Bing
      }
    }
  } catch {
    // falha silenciosa na busca web
  }

  return out;
}

async function collectAndRankCandidates(
  cleanEan: string,
  context: ProductSearchContext,
  rejectedUrls: Set<string>,
  options?: { restrictToVtexExact?: boolean }
): Promise<{
  ranked: RankedCandidate[];
  discardedConflicts: Array<{ source: string; url: string; reason: string }>;
  hadVtexExactBeforeFilter: boolean;
}> {
  const allRaw: RawCandidate[] = [];
  let hadVtexExactBeforeFilter = false;

  // Se o chamador passou uma URL externa explícita (ex: /api/products/save-external-image),
  // ainda assim passa pela proteção anti-SSRF + funil técnico + lexical + Gemini Vision!
  if (context.externalUrl && /^https:\/\//i.test(context.externalUrl.trim())) {
    allRaw.push({
      id: `ext_${crypto.createHash("md5").update(context.externalUrl).digest("hex").slice(0, 8)}`,
      url: context.externalUrl.trim(),
      source: "URL Externa",
      sourceTier: "external",
      title: context.productName,
      brand: context.manufacturer,
      eanMatched: context.externalUrl.includes(cleanEan),
      sourceScore: 70,
    });
  } else if (options?.restrictToVtexExact) {
    // Genérico sem laboratório identificado: consulta APENAS redes farmacêuticas VTEX por EAN exato ANVISA/GS1
    // (nunca cai para busca web aberta Bing/ML sem laboratório)
    const vtexRes = await collectVtexPharmacyCandidates(cleanEan);
    hadVtexExactBeforeFilter = vtexRes.some((c) => c.eanMatched);
    allRaw.push(...vtexRes);
  } else {
    // Executa provedores em paralelo por ondas para máxima velocidade e precisão:
    // Onda 1: Redes farmacêuticas VTEX + Cosmos + OpenFacts
    const [vtexRes, cosmosRes, openFactsRes] = await Promise.all([
      collectVtexPharmacyCandidates(cleanEan),
      collectCosmosCandidates(cleanEan),
      collectOpenFactsCandidates(cleanEan),
    ]);
    hadVtexExactBeforeFilter = vtexRes.some((c) => c.eanMatched);
    allRaw.push(...vtexRes, ...cosmosRes, ...openFactsRes);

    // Onda 2: Mercado Livre + Bing Images (só se ainda temos menos de 3 candidatos fortes de farmácia)
    const strongPharmacyCount = vtexRes.length + openFactsRes.length;
    if (strongPharmacyCount < 3) {
      const [mlRes, bingRes] = await Promise.all([
        collectMercadoLivreCandidates(cleanEan),
        collectBingImageCandidates(cleanEan, context.productName),
      ]);
      allRaw.push(...mlRes, ...bingRes);
    }
  }

  // Deduplica URLs e remove URLs da blacklist deste EAN
  const seenUrls = new Set<string>();
  const deduped: RawCandidate[] = [];
  for (const c of allRaw) {
    const cleanUrl = c.url.trim();
    const normUrl = cleanUrl.toLowerCase();
    if (!cleanUrl || seenUrls.has(normUrl)) continue;
    if (rejectedUrls.has(cleanUrl) || rejectedUrls.has(normUrl)) continue;
    if (isPlaceholderImageUrl(cleanUrl)) continue;
    seenUrls.add(normUrl);
    deduped.push({ ...c, url: cleanUrl });
  }

  const ranked: RankedCandidate[] = [];
  const discardedConflicts: Array<{ source: string; url: string; reason: string }> = [];

  for (const c of deduped) {
    const lex = evaluateLexicalMatch(
      {
        productName: context.productName,
        manufacturer: context.manufacturer,
        presentation: context.presentation,
        drugType: context.drugType,
      },
      c,
      cleanEan
    );

    if (lex.hardConflict) {
      discardedConflicts.push({
        source: c.source,
        url: c.url,
        reason: lex.conflictReason || "Conflito lexical com o produto",
      });
      continue;
    }

    ranked.push({
      ...c,
      lexicalScore: lex.lexicalScore,
      lexicalWarnings: lex.warnings,
      lexicalHardConflict: false,
      combinedPreScore: c.sourceScore + lex.lexicalScore + (c.eanMatched ? 8 : 0),
    });
  }

  ranked.sort((a, b) => b.combinedPreScore - a.combinedPreScore);
  return { ranked: ranked.slice(0, 5), discardedConflicts, hadVtexExactBeforeFilter };
}

// ============================================================================
// CAMADA 3: VALIDAÇÃO VISUAL COM GEMINI VISION (@google/genai)
// ============================================================================

async function resolveVisionModelCandidates(apiKey: string): Promise<string[]> {
  const ordered: string[] = [];
  const seen = new Set<string>();

  const pushSafe = (m?: string | null) => {
    const clean = String(m || "").trim();
    if (!clean) return;
    const lower = clean.toLowerCase();
    if (isLegacyOrDeprecatedGeminiName(lower)) return;
    if (seen.has(lower)) return;
    seen.add(lower);
    ordered.push(clean);
  };

  // Preferência para modelos rápidos/multimodais suportados
  try {
    const discovered = await resolveGeminiCandidateModels({
      apiKey,
      includePro: false,
    });
    for (const m of discovered) {
      pushSafe(m);
    }
  } catch {
    // fallback estático moderno abaixo
  }

  // Adiciona modelos padrão recomendados no final se ainda não estiverem presentes
  pushSafe("gemini-4-hydrogen");
  pushSafe("gemini-3.1-flash-lite");
  pushSafe("gemini-flash-latest");

  return ordered.slice(0, 3);
}

function normalizeTriState(val: unknown): VisionTriState {
  if (val === true) return "true";
  if (val === false) return "false";
  const s = String(val || "").toLowerCase().trim();
  if (s === "true" || s === "match" || s === "sim") return "true";
  if (s === "false" || s === "mismatch" || s === "nao" || s === "não") return "false";
  return "unknown";
}

function isVisionApproved(vision?: VisionValidationResult | null): boolean {
  if (!vision) return false;
  return (
    vision.isProductPhoto === true &&
    vision.matchesProduct === true &&
    vision.matchesDosageAndQuantity !== "false" &&
    vision.matchesBrandOrLab !== "false" &&
    Number(vision.confidence) >= VISION_AUTO_APPROVE_MIN_CONFIDENCE
  );
}

export async function validateProductImageWithVision(params: {
  buffer: Buffer;
  contentType: "image/jpeg" | "image/png" | "image/webp";
  ean: string;
  productName?: string;
  manufacturer?: string;
  presentation?: string;
  drugType?: string;
  candidateSource?: string;
  candidateTitle?: string;
  candidateBrand?: string;
}): Promise<{ ok: boolean; result?: VisionValidationResult; reason?: string }> {
  const apiKey = String(process.env.GEMINI_API_KEY || "").trim();
  if (!apiKey) {
    return {
      ok: false,
      reason: "Chave GEMINI_API_KEY não configurada para validação visual",
    };
  }

  const models = await resolveVisionModelCandidates(apiKey);
  if (models.length === 0) {
    return {
      ok: false,
      reason: "Nenhum modelo Gemini Vision disponível no momento",
    };
  }

  const ai = new GoogleGenAI({
    apiKey,
    httpOptions: { headers: { "User-Agent": "aistudio-build" } },
  });

  const base64Image = params.buffer.toString("base64");
  const promptText = [
    "Você é um auditor farmacêutico rigoroso de catálogo de drogarias no Brasil.",
    "Analise a imagem enviada e decida se ela é REALMENTE a foto da embalagem/produto abaixo.",
    "",
    "DADOS DO PRODUTO CADASTRADO NA LOJA:",
    `- EAN/GTIN: ${params.ean}`,
    `- Nome: ${params.productName || "(não informado)"}`,
    `- Marca / Laboratório: ${params.manufacturer || "(não informado)"}`,
    `- Apresentação / Embalagem: ${params.presentation || "(não informado)"}`,
    `- Tipo: ${params.drugType || "(não informado)"}`,
    "",
    "METADADOS DO CANDIDATO ENCONTRADO:",
    `- Fonte: ${params.candidateSource || "desconhecida"}`,
    `- Título da fonte: ${params.candidateTitle || "(sem título)"}`,
    `- Marca da fonte: ${params.candidateBrand || "(não informada)"}`,
    "",
    "SIGLAS PADRÃO DE ERP BRASILEIRO (CONSIDERE EQUIVALENTES):",
    "- COMP/CPR = comprimidos | CAPS = cápsulas | C/30 = 30 unidades | GEN = genérico | GTS = gotas | SOL OR = solução oral | SUSP = suspensão | POM = pomada | CR = creme | ENV = envelopes | CX = caixa | FR = frasco | UN = unidades | 1G = 1000MG.",
    "",
    "REGRAS ESTRITAS (NA DÚVIDA, REPROVE):",
    "1. isProductPhoto = false se for logo de farmácia, banner promocional, ícone, texto genérico, ilustração artificial estranha, imagem corrompida, ou foto de prateleira/pessoa sem foco claro no produto.",
    "2. matchesProduct = false se for outro produto, outro princípio ativo, outra linha/versão (ex.: adulto vs infantil, dia vs noite, shampoo vs condicionador, versão diferente).",
    "3. matchesDosageAndQuantity: retorne 'false' se na embalagem estiver legível uma dosagem diferente (ex.: 500mg vs 1g, 20mg vs 40mg, 120ml vs 240ml), quantidade diferente (ex.: 10 cpr vs 30 cpr) ou forma farmacêutica diferente (ex.: gotas vs comprimidos, creme vs pomada). Retorne 'true' se confirmar na embalagem. Retorne 'unknown' apenas se não for legível na imagem.",
    "4. matchesBrandOrLab: retorne 'false' se na embalagem aparecer outro laboratório ou outra marca (especialmente em genéricos/similares: Medley vs EMS vs Neo Química vs Eurofarma vs Cimed). Retorne 'true' se confirmar. Retorne 'unknown' se não estiver legível ou não tiver sido informado.",
    "5. confidence (0 a 100): dê >= 85 APENAS quando tiver alta certeza visual de que é exatamente este produto. Se houver qualquer divergência de dosagem, quantidade, forma ou laboratório, confidence DEVE ser <= 35.",
    "6. reason: explicação curta e direta em português (máximo 130 caracteres).",
  ].join("\n");

  const responseSchema = {
    type: Type.OBJECT,
    properties: {
      isProductPhoto: { type: Type.BOOLEAN },
      matchesProduct: { type: Type.BOOLEAN },
      matchesDosageAndQuantity: {
        type: Type.STRING,
        enum: ["true", "false", "unknown"],
      },
      matchesBrandOrLab: {
        type: Type.STRING,
        enum: ["true", "false", "unknown"],
      },
      confidence: { type: Type.NUMBER },
      reason: { type: Type.STRING },
    },
    required: [
      "isProductPhoto",
      "matchesProduct",
      "matchesDosageAndQuantity",
      "matchesBrandOrLab",
      "confidence",
      "reason",
    ],
  };

  return withVisionSemaphore(async () => {
    let lastError = "Falha na validação visual";

    for (const model of models) {
      try {
        const isGemini4 = /^gemini-4/i.test(model);
        const config: Record<string, any> = {
          responseMimeType: "application/json",
          responseSchema,
        };
        if (isGemini4) {
          config.thinkingConfig = { thinkingLevel: ThinkingLevel.LOW };
        }

        const callPromise = ai.models.generateContent({
          model,
          contents: [
            {
              role: "user",
              parts: [
                {
                  inlineData: {
                    data: base64Image,
                    mimeType: params.contentType,
                  },
                },
                { text: promptText },
              ],
            },
          ],
          config,
        });

        const response = await Promise.race([
          callPromise,
          new Promise<never>((_, reject) =>
            setTimeout(() => reject(new Error("Timeout na validação visual Gemini")), VISION_TIMEOUT_MS)
          ),
        ]);

        const rawText = String((response as any)?.text || "").trim();
        if (!rawText) {
          lastError = `Resposta vazia do modelo ${model}`;
          continue;
        }

        const cleanedJson = rawText
          .replace(/^```json\s*/i, "")
          .replace(/^```\s*/i, "")
          .replace(/```$/i, "")
          .trim();
        const parsed = JSON.parse(cleanedJson);

        const confidence = Math.max(
          0,
          Math.min(100, Math.round(Number(parsed.confidence) || 0))
        );

        const result: VisionValidationResult = {
          isProductPhoto: Boolean(parsed.isProductPhoto),
          matchesProduct: Boolean(parsed.matchesProduct),
          matchesDosageAndQuantity: normalizeTriState(parsed.matchesDosageAndQuantity),
          matchesBrandOrLab: normalizeTriState(parsed.matchesBrandOrLab),
          confidence,
          reason: String(parsed.reason || "Avaliação visual concluída").trim().slice(0, 180),
          modelUsed: model,
        };

        return { ok: true, result };
      } catch (err: any) {
        const msg = String(err?.message || err || "erro desconhecido");
        lastError = msg;
        if (/404|not found|not supported|deprecated/i.test(msg)) {
          blacklistUnavailableGeminiModel(model, msg, apiKey);
        }
        // tenta próximo modelo candidato
      }
    }

    return {
      ok: false,
      reason: `Validação visual indisponível (${lastError.slice(0, 90)}) — foto não salva automaticamente para evitar produto errado`,
    };
  });
}

// ============================================================================
// CAMADA 4: STORAGE SUPABASE, METADADOS VERIFICADOS E BLACKLIST POR EAN
// ============================================================================

async function ensureProductsBucketExists(supabaseAdmin: SupabaseClient): Promise<void> {
  if (bucketVerified) return;
  try {
    const { data: buckets } = await supabaseAdmin.storage.listBuckets();
    const exists = buckets?.some((b: any) => b.name === STORAGE_BUCKET || b.id === STORAGE_BUCKET);
    if (!exists) {
      await supabaseAdmin.storage.createBucket(STORAGE_BUCKET, {
        public: true,
        fileSizeLimit: MAX_VALID_IMAGE_BYTES,
        allowedMimeTypes: [
          "image/jpeg",
          "image/png",
          "image/webp",
          "application/json",
        ],
      });
    }
    bucketVerified = true;
  } catch {
    // bucket provavelmente já existe
  }
}

function getEanImageStoragePath(cleanEan: string): string {
  return `${EAN_FOLDER}/${cleanEan}.jpg`;
}

function getEanMetaStoragePath(cleanEan: string): string {
  return `${EAN_FOLDER}/${cleanEan}.meta.json`;
}

export async function readEanImageMeta(
  supabaseAdmin: SupabaseClient,
  cleanEan: string,
  bypassMemoryCache = false
): Promise<EanImageMeta | null> {
  const now = Date.now();
  if (!bypassMemoryCache) {
    const cached = metaMemoryCache.get(cleanEan);
    if (cached && now - cached.ts < META_CACHE_TTL_MS) {
      return cached.meta;
    }
  }

  try {
    const metaPath = getEanMetaStoragePath(cleanEan);
    const { data, error } = await supabaseAdmin.storage.from(STORAGE_BUCKET).download(metaPath);
    if (error || !data) {
      metaMemoryCache.set(cleanEan, { meta: null, ts: now });
      return null;
    }
    const text = await data.text();
    const parsed = JSON.parse(text);
    const meta: EanImageMeta = {
      ean: cleanEan,
      verified: Boolean(parsed?.verified),
      confidence: Number(parsed?.confidence) || 0,
      source: String(parsed?.source || ""),
      sourceUrl: parsed?.sourceUrl ? String(parsed.sourceUrl) : undefined,
      sha256: parsed?.sha256 ? String(parsed.sha256) : undefined,
      reason: parsed?.reason ? String(parsed.reason) : undefined,
      verifiedBy: parsed?.verifiedBy === "manual" ? "manual" : parsed?.verifiedBy === "vision" ? "vision" : undefined,
      verifiedAt: parsed?.verifiedAt ? String(parsed.verifiedAt) : undefined,
      invalidatedAt: parsed?.invalidatedAt ? String(parsed.invalidatedAt) : undefined,
      rejectedUrls: Array.isArray(parsed?.rejectedUrls)
        ? parsed.rejectedUrls.map((u: any) => String(u)).filter(Boolean)
        : [],
      rejectedHashes: Array.isArray(parsed?.rejectedHashes)
        ? parsed.rejectedHashes.map((h: any) => String(h)).filter(Boolean)
        : [],
    };
    metaMemoryCache.set(cleanEan, { meta, ts: now });
    return meta;
  } catch {
    metaMemoryCache.set(cleanEan, { meta: null, ts: now });
    return null;
  }
}

async function writeEanImageMeta(
  supabaseAdmin: SupabaseClient,
  meta: EanImageMeta
): Promise<void> {
  try {
    await ensureProductsBucketExists(supabaseAdmin);
    const metaPath = getEanMetaStoragePath(meta.ean);
    const payload = Buffer.from(JSON.stringify(meta, null, 2), "utf-8");
    const { error } = await supabaseAdmin.storage
      .from(STORAGE_BUCKET)
      .upload(metaPath, payload, {
        contentType: "application/json",
        upsert: true,
        cacheControl: "60",
      });
    if (error) {
      console.warn(`[EAN Image] Aviso ao gravar sidecar meta.json para ${meta.ean}:`, error.message);
    }
    metaMemoryCache.set(meta.ean, { meta, ts: Date.now() });
  } catch (err: any) {
    console.warn(`[EAN Image] Falha ao gravar meta.json para ${meta.ean}:`, err?.message);
  }
}

function isMetaVerified(meta: EanImageMeta | null | undefined): boolean {
  if (!meta || !meta.verified) return false;
  if (meta.sha256 && meta.rejectedHashes.includes(meta.sha256)) return false;
  if (meta.sourceUrl && meta.rejectedUrls.includes(meta.sourceUrl)) return false;
  if (meta.verifiedBy === "manual") return true;
  return Number(meta.confidence || 0) >= VISION_AUTO_APPROVE_MIN_CONFIDENCE;
}

async function checkVerifiedSupabaseCache(
  supabaseAdmin: SupabaseClient,
  cleanEan: string,
  meta: EanImageMeta | null
): Promise<{ publicUrl: string; meta: EanImageMeta } | null> {
  if (!isMetaVerified(meta) || !meta) return null;

  try {
    const filePath = getEanImageStoragePath(cleanEan);
    const { data: urlData } = supabaseAdmin.storage.from(STORAGE_BUCKET).getPublicUrl(filePath);
    if (!urlData?.publicUrl) return null;

    // Confirma via HEAD rápido que o objeto existe no Storage e >= 4KB
    const headRes = await fetchWithTimeout(urlData.publicUrl, { method: "HEAD" }, 4000);
    if (!headRes.ok) return null;
    const len = Number(headRes.headers.get("content-length") || 0);
    if (len > 0 && len < MIN_VALID_IMAGE_BYTES) return null;

    return { publicUrl: urlData.publicUrl, meta };
  } catch {
    return null;
  }
}

async function checkVerifiedCrossTenantDbImage(
  supabaseAdmin: SupabaseClient,
  cleanEan: string,
  meta: EanImageMeta | null
): Promise<{ imageUrl: string; confidence: number; source: string } | null> {
  // BLINDAGEM DE CACHE COMPARTILHADO:
  // Jamais propaga imagem de outra loja sem verificação confirmada!
  const rejectedUrls = new Set(meta?.rejectedUrls || []);

  // Caso 1: a tabela products já tem colunas image_verified / image_confidence (SQL aditivo aplicado)
  try {
    const { data, error } = await supabaseAdmin
      .from("products")
      .select("image, image_verified, image_confidence, image_source")
      .eq("barcode", cleanEan)
      .eq("image_verified", true)
      .not("image", "is", null)
      .neq("image", "")
      .limit(5);

    if (!error && Array.isArray(data)) {
      for (const row of data) {
        const img = String(row?.image || "").trim();
        const conf = Number(row?.image_confidence ?? 0);
        if (!img || isPlaceholderImageUrl(img)) continue;
        if (rejectedUrls.has(img) || rejectedUrls.has(img.toLowerCase())) continue;
        if (!img.includes("/storage/v1/object/public/")) continue;
        if (conf >= VISION_AUTO_APPROVE_MIN_CONFIDENCE || conf === 100) {
          return {
            imageUrl: img,
            confidence: conf || 90,
            source: String(row?.image_source || "Cache EAN Verificado (Rede)"),
          };
        }
      }
    }
  } catch {
    // Colunas opcionais ainda não existem — fallback seguro via meta.json acima
  }

  // Caso 2: ean_master_catalog com image_verified = true (se tabela existir)
  try {
    const { data, error } = await supabaseAdmin
      .from("ean_master_catalog")
      .select("image_url, image_verified, image_confidence, source")
      .eq("ean", cleanEan)
      .eq("image_verified", true)
      .maybeSingle();

    if (!error && data?.image_url) {
      const img = String(data.image_url).trim();
      const conf = Number(data.image_confidence ?? 0);
      if (
        img &&
        !isPlaceholderImageUrl(img) &&
        !rejectedUrls.has(img) &&
        img.includes("/storage/v1/object/public/") &&
        conf >= VISION_AUTO_APPROVE_MIN_CONFIDENCE
      ) {
        return {
          imageUrl: img,
          confidence: conf,
          source: String(data.source || "Cache EAN Master Verificado"),
        };
      }
    }
  } catch {
    // Tabela/colunas opcionais não existem
  }

  return null;
}

/**
 * Usado pela sincronização ERP em lote (server.ts): retorna SOMENTE imagens
 * de EANs GTIN válidos que possuem verificação confirmada (nunca propaga foto não verificada!).
 */
export async function resolveVerifiedEanImagesBatch(
  supabaseAdmin: SupabaseClient,
  rawBarcodes: string[]
): Promise<Map<string, string>> {
  const resultMap = new Map<string, string>();
  const validPairs: Array<{ raw: string; clean: string }> = [];
  const uniqueClean = new Set<string>();

  for (const raw of rawBarcodes) {
    const check = isValidGtin(raw);
    if (check.valid && check.cleanEan) {
      validPairs.push({ raw, clean: check.cleanEan });
      uniqueClean.add(check.cleanEan);
    }
  }

  const cleanList = Array.from(uniqueClean);
  if (cleanList.length === 0) return resultMap;

  // 1. Consulta em lote por coluna image_verified = true (quando existir no banco)
  const verifiedByClean = new Map<string, string>();
  try {
    const { data, error } = await supabaseAdmin
      .from("products")
      .select("barcode, image, image_verified, image_confidence")
      .in("barcode", cleanList)
      .eq("image_verified", true)
      .not("image", "is", null)
      .neq("image", "")
      .limit(cleanList.length * 2);

    if (!error && Array.isArray(data)) {
      for (const row of data) {
        const clean = validateAndCleanEan(row.barcode);
        const img = String(row.image || "").trim();
        const conf = Number(row.image_confidence ?? 0);
        if (
          clean &&
          img &&
          !isPlaceholderImageUrl(img) &&
          img.includes("/storage/v1/object/public/") &&
          conf >= VISION_AUTO_APPROVE_MIN_CONFIDENCE &&
          !verifiedByClean.has(clean)
        ) {
          verifiedByClean.set(clean, img);
        }
      }
    }
  } catch {
    // Coluna opcional não existe — segue para sidecar Storage
  }

  // 2. Para EANs ainda não resolvidos, consulta sidecar meta.json em paralelo (concorrência controlada)
  const remaining = cleanList.filter((c) => !verifiedByClean.has(c)).slice(0, 60);
  const CONCURRENCY = 6;
  for (let i = 0; i < remaining.length; i += CONCURRENCY) {
    const slice = remaining.slice(i, i + CONCURRENCY);
    await Promise.all(
      slice.map(async (cleanEan) => {
        const meta = await readEanImageMeta(supabaseAdmin, cleanEan);
        if (isMetaVerified(meta)) {
          const { data: urlData } = supabaseAdmin.storage
            .from(STORAGE_BUCKET)
            .getPublicUrl(getEanImageStoragePath(cleanEan));
          if (urlData?.publicUrl) {
            verifiedByClean.set(cleanEan, urlData.publicUrl);
          }
        }
      })
    );
  }

  for (const pair of validPairs) {
    const img = verifiedByClean.get(pair.clean);
    if (img) {
      resultMap.set(pair.raw, img);
      resultMap.set(pair.clean, img);
    }
  }

  return resultMap;
}

async function uploadImageToSupabaseStorage(
  supabaseAdmin: SupabaseClient,
  storagePath: string,
  buffer: Buffer,
  contentType: "image/jpeg" | "image/png" | "image/webp"
): Promise<string | null> {
  await ensureProductsBucketExists(supabaseAdmin);

  const { error: uploadError } = await supabaseAdmin.storage
    .from(STORAGE_BUCKET)
    .upload(storagePath, buffer, {
      contentType,
      upsert: true,
      cacheControl: "31536000",
    });

  if (uploadError) {
    console.error(`[EAN Image] Falha ao subir imagem ${storagePath}:`, uploadError.message);
    return null;
  }

  const { data: urlData } = supabaseAdmin.storage.from(STORAGE_BUCKET).getPublicUrl(storagePath);
  return urlData?.publicUrl || null;
}

async function persistProductImageUpdate(
  supabaseAdmin: SupabaseClient,
  params: {
    tenantId?: string;
    productId?: string;
    imageUrl: string | null;
    verified: boolean;
    confidence?: number | null;
    source?: string | null;
  }
): Promise<void> {
  if (!params.tenantId || !params.productId) return;

  // Tenta gravar com colunas estruturadas (image_verified, image_confidence, image_source).
  // Se as colunas opcionais não existirem no banco, faz fallback transparente apenas para { image }.
  const extendedPayload: Record<string, any> = {
    image: params.imageUrl,
    image_verified: params.verified,
    image_confidence: params.confidence ?? null,
    image_source: params.source ?? null,
  };

  const { error } = await supabaseAdmin
    .from("products")
    .update(extendedPayload)
    .eq("id", params.productId)
    .eq("tenant_id", params.tenantId);

  if (error) {
    const msg = String(error.message || "").toLowerCase();
    if (msg.includes("column") || error.code === "42703" || msg.includes("schema cache")) {
      await supabaseAdmin
        .from("products")
        .update({ image: params.imageUrl })
        .eq("id", params.productId)
        .eq("tenant_id", params.tenantId);
    } else {
      console.warn("[EAN Image] Erro ao atualizar produto no banco:", error.message);
    }
  }
}

async function upsertEanMasterCatalogSafe(
  supabaseAdmin: SupabaseClient,
  params: {
    ean: string;
    imageUrl: string;
    verified: boolean;
    confidence: number;
    source: string;
  }
): Promise<void> {
  try {
    await supabaseAdmin.from("ean_master_catalog").upsert(
      {
        ean: params.ean,
        image_url: params.imageUrl,
        image_verified: params.verified,
        image_confidence: params.confidence,
        source: params.source,
        updated_at: new Date().toISOString(),
      },
      { onConflict: "ean" }
    );
  } catch {
    // Tabela opcional — sidecar Storage meta.json já garante persistência
  }
}

// ============================================================================
// FUNIL PRINCIPAL: BUSCA, VALIDAÇÃO VISUAL E PERSISTÊNCIA SEGURA
// ============================================================================

async function runEanSearchPipelineInternal(
  supabaseAdmin: SupabaseClient,
  rawEan: string,
  context: ProductSearchContext = {}
): Promise<EanImageResult> {
  // 1. VALIDAÇÃO ESTRITA DE GTIN/EAN (Módulo-10 GS1)
  const gtinCheck = isValidGtin(rawEan);
  if (!gtinCheck.valid || !gtinCheck.cleanEan) {
    return {
      success: false,
      status: "invalid_ean",
      ean: String(rawEan || "").trim(),
      reason: gtinCheck.reason || "EAN inválido",
      error: gtinCheck.reason || "EAN inválido",
    };
  }
  const cleanEan = gtinCheck.cleanEan;

  // Genérico sem laboratório identificado: NÃO bloqueia antes da Onda 1 (EAN-13 GS1 ANVISA já identifica o laboratório nas redes VTEX).
  // Só retorna skipped_generic se não houver candidato VTEX exato e o fluxo precisasse cair para busca web aberta (Bing/ML).
  const isGenericWithoutLab =
    !context.skipGenericCheck &&
    !context.externalUrl &&
    isGenericProductWithoutKnownLab({
      name: context.productName,
      manufacturer: context.manufacturer,
      drugType: context.drugType,
    });

  // Carrega metadados / blacklist deste EAN
  const existingMeta = await readEanImageMeta(supabaseAdmin, cleanEan, Boolean(context.forceRefresh));
  const rejectedUrls = new Set<string>(
    (existingMeta?.rejectedUrls || []).flatMap((u) => [u, u.toLowerCase()])
  );
  const rejectedHashes = new Set<string>(existingMeta?.rejectedHashes || []);

  // 2. CACHE EAN VERIFICADO (0 chamadas externas / 0 chamadas Vision!)
  if (!context.forceRefresh && !context.externalUrl && !context.returnCandidates) {
    const cachedStorage = await checkVerifiedSupabaseCache(supabaseAdmin, cleanEan, existingMeta);
    if (cachedStorage) {
      await persistProductImageUpdate(supabaseAdmin, {
        tenantId: context.tenantId,
        productId: context.productId,
        imageUrl: cachedStorage.publicUrl,
        verified: true,
        confidence: cachedStorage.meta.confidence || 95,
        source: cachedStorage.meta.source || "Cache EAN Verificado",
      });
      return {
        success: true,
        status: "reused_verified_cache",
        imageUrl: cachedStorage.publicUrl,
        source: cachedStorage.meta.source || "Cache EAN Verificado",
        cached: true,
        confidence: cachedStorage.meta.confidence || 95,
        reason: "Foto reaproveitada do cache EAN verificado",
        ean: cleanEan,
      };
    }

    const crossTenant = await checkVerifiedCrossTenantDbImage(supabaseAdmin, cleanEan, existingMeta);
    if (crossTenant) {
      await persistProductImageUpdate(supabaseAdmin, {
        tenantId: context.tenantId,
        productId: context.productId,
        imageUrl: crossTenant.imageUrl,
        verified: true,
        confidence: crossTenant.confidence,
        source: crossTenant.source,
      });
      return {
        success: true,
        status: "reused_verified_cache",
        imageUrl: crossTenant.imageUrl,
        source: crossTenant.source,
        cached: true,
        confidence: crossTenant.confidence,
        reason: "Foto verificada reaproveitada da base EAN da rede",
        ean: cleanEan,
      };
    }
  }

  // 3. COLETA MULTI-CANDIDATO + RANKING + FILTRO LEXICAL
  const { ranked, discardedConflicts, hadVtexExactBeforeFilter } = await collectAndRankCandidates(
    cleanEan,
    context,
    rejectedUrls,
    { restrictToVtexExact: isGenericWithoutLab }
  );

  if (ranked.length === 0) {
    if (isGenericWithoutLab && !hadVtexExactBeforeFilter) {
      return {
        success: false,
        status: "skipped_generic",
        ean: cleanEan,
        reason:
          "Medicamento genérico sem laboratório identificado e sem correspondência VTEX exata por EAN — informe o laboratório ou use busca manual.",
        error: "Medicamento genérico sem laboratório identificado.",
        candidates: [],
      };
    }
    if (discardedConflicts.length > 0) {
      const topReason = discardedConflicts[0].reason;
      return {
        success: false,
        status: "rejected_low_confidence",
        ean: cleanEan,
        confidence: 0,
        reason: `Candidatos descartados por divergência: ${topReason}`,
        error: `Candidatos descartados por divergência: ${topReason}`,
        candidates: [],
      };
    }
    if (isGenericWithoutLab) {
      return {
        success: false,
        status: "skipped_generic",
        ean: cleanEan,
        reason:
          "Medicamento genérico sem laboratório identificado e sem candidato VTEX elegível — informe o laboratório ou use busca manual.",
        error: "Medicamento genérico sem laboratório identificado.",
        candidates: [],
      };
    }
    return {
      success: false,
      status: "not_found",
      ean: cleanEan,
      reason: "Nenhuma imagem elegível encontrada para este EAN",
      error: "Nenhuma imagem encontrada para este EAN",
      candidates: [],
    };
  }

  // 4. DOWNLOAD + FILTRO TÉCNICO + FAST-PATH VTEX SEGURO + VALIDAÇÃO VISUAL GEMINI VISION
  const evaluatedPreviews: EanCandidatePreview[] = [];
  const seenHashes = new Set<string>();
  let bestRejectedReason = "";
  let bestRejectedConfidence = 0;
  let visionApiFailureCount = 0;
  let realVisionEvaluationsCount = 0;
  let lastVisionApiError = "";

  // Redes VTEX distintas que retornaram o mesmo EAN exato sem conflito lexical
  const distinctVtexExactSources = new Set(
    ranked
      .filter((c) => c.sourceTier === "pharmacy_vtex" && c.eanMatched && !c.lexicalHardConflict)
      .map((c) => c.source)
  );

  // No modo automático limita a 2 candidatos no Vision (mantendo 3 no modo manual)
  const maxToVisionCheck = context.returnCandidates ? 3 : 2;
  let visionChecksDone = 0;

  for (const candidate of ranked) {
    if (visionChecksDone >= maxToVisionCheck) break;

    const dl = await downloadAndValidateImageTechnical(candidate.url, rejectedHashes);
    if (!dl.ok) {
      continue;
    }

    if (seenHashes.has(dl.data.sha256)) {
      continue;
    }
    seenHashes.add(dl.data.sha256);

    // FAST-PATH SEGURO PARA EAN EXATO EM REDES FARMACÊUTICAS VTEX (SEM CHAMAR GEMINI VISION):
    // (a) >= 2 redes VTEX distintas retornaram o mesmo EAN sem conflito lexical, OU
    // (b) 1 rede VTEX retornou eanMatched=true com lexicalScore >= 18 e lexicalWarnings.length === 0.
    // Gemini Vision permanece OBRIGATÓRIO para cosmos, open_facts, marketplace, web_search, external
    // e para qualquer candidato VTEX com lexicalWarnings > 0 ou lexicalScore < 18 (com apenas 1 rede).
    const qualifiesVtexFastPath =
      !context.returnCandidates &&
      candidate.sourceTier === "pharmacy_vtex" &&
      candidate.eanMatched === true &&
      candidate.lexicalHardConflict === false &&
      (distinctVtexExactSources.size >= 2 ||
        (candidate.lexicalScore >= 18 && candidate.lexicalWarnings.length === 0));

    if (qualifiesVtexFastPath) {
      const storagePath = getEanImageStoragePath(cleanEan);
      const uploadedUrl = await uploadImageToSupabaseStorage(
        supabaseAdmin,
        storagePath,
        dl.data.buffer,
        dl.data.contentType
      );

      if (!uploadedUrl) {
        return {
          success: false,
          status: "error",
          ean: cleanEan,
          reason: "Erro ao salvar imagem aprovada no Supabase Storage",
          error: "Erro ao salvar imagem aprovada no Supabase Storage",
        };
      }

      const versionedUrl = context.forceRefresh
        ? `${uploadedUrl}?v=${Date.now()}`
        : uploadedUrl;
      const fastPathSource = `${candidate.source} (EAN Exato)`;
      const fastPathReason =
        distinctVtexExactSources.size >= 2
          ? `EAN exato confirmado em ${distinctVtexExactSources.size} redes farmacêuticas VTEX sem conflito lexical`
          : "EAN exato confirmado em rede farmacêutica VTEX com alta correspondência lexical";

      const updatedMeta: EanImageMeta = {
        ean: cleanEan,
        verified: true,
        confidence: 92,
        source: fastPathSource,
        sourceUrl: candidate.url,
        sha256: dl.data.sha256,
        reason: fastPathReason,
        verifiedBy: "vtex_exact",
        verifiedAt: new Date().toISOString(),
        rejectedUrls: existingMeta?.rejectedUrls || [],
        rejectedHashes: existingMeta?.rejectedHashes || [],
      };
      await writeEanImageMeta(supabaseAdmin, updatedMeta);

      await Promise.all([
        persistProductImageUpdate(supabaseAdmin, {
          tenantId: context.tenantId,
          productId: context.productId,
          imageUrl: versionedUrl,
          verified: true,
          confidence: 92,
          source: fastPathSource,
        }),
        upsertEanMasterCatalogSafe(supabaseAdmin, {
          ean: cleanEan,
          imageUrl: versionedUrl,
          verified: true,
          confidence: 92,
          source: fastPathSource,
        }),
      ]);

      return {
        success: true,
        status: "updated_high_confidence",
        imageUrl: versionedUrl,
        source: fastPathSource,
        cached: false,
        confidence: 92,
        reason: fastPathReason,
        ean: cleanEan,
        candidates: evaluatedPreviews,
      };
    }

    visionChecksDone++;
    const visionRes = await validateProductImageWithVision({
      buffer: dl.data.buffer,
      contentType: dl.data.contentType,
      ean: cleanEan,
      productName: context.productName,
      manufacturer: context.manufacturer,
      presentation: context.presentation,
      drugType: context.drugType,
      candidateSource: candidate.source,
      candidateTitle: candidate.title,
      candidateBrand: candidate.brand,
    });

    if (!visionRes.ok) {
      visionApiFailureCount++;
      lastVisionApiError = visionRes.reason || "Validação visual indisponível";
      bestRejectedReason = lastVisionApiError;
      evaluatedPreviews.push({
        id: candidate.id,
        url: candidate.url,
        source: candidate.source,
        sourceTier: candidate.sourceTier,
        title: candidate.title,
        brand: candidate.brand,
        eanMatched: candidate.eanMatched,
        lexicalScore: candidate.lexicalScore,
        lexicalWarnings: candidate.lexicalWarnings,
        width: dl.data.width,
        height: dl.data.height,
        sizeBytes: dl.data.sizeBytes,
        sha256: dl.data.sha256,
        approved: false,
        rejectionReason: visionRes.reason,
      });
      continue;
    }

    realVisionEvaluationsCount++;
    const vision = visionRes.result;
    const approved = isVisionApproved(vision);
    let rejectionReason: string | undefined;
    if (!approved) {
      if (!vision.isProductPhoto) {
        rejectionReason = vision.reason || "Imagem não parece foto real de embalagem de produto";
      } else if (!vision.matchesProduct) {
        rejectionReason = vision.reason || "Foto pertence a outro produto";
      } else if (vision.matchesDosageAndQuantity === "false") {
        rejectionReason = vision.reason || "Dosagem, forma ou quantidade diverge na embalagem";
      } else if (vision.matchesBrandOrLab === "false") {
        rejectionReason = vision.reason || "Marca ou laboratório diverge na embalagem";
      } else {
        rejectionReason = `${vision.reason || "Confiança visual abaixo do corte seguro"} (${vision.confidence}%)`;
      }

      if (vision.confidence >= bestRejectedConfidence) {
        bestRejectedConfidence = vision.confidence;
        bestRejectedReason = rejectionReason;
      }
    }

    evaluatedPreviews.push({
      id: candidate.id,
      url: candidate.url,
      source: candidate.source,
      sourceTier: candidate.sourceTier,
      title: candidate.title,
      brand: candidate.brand,
      eanMatched: candidate.eanMatched,
      lexicalScore: candidate.lexicalScore,
      lexicalWarnings: candidate.lexicalWarnings,
      width: dl.data.width,
      height: dl.data.height,
      sizeBytes: dl.data.sizeBytes,
      sha256: dl.data.sha256,
      vision,
      approved,
      rejectionReason,
    });

    // NO MODO AUTOMÁTICO: se aprovou com confiança >= 80 e zero conflitos, salva no Supabase Storage e encerra!
    if (approved && !context.returnCandidates) {
      const storagePath = getEanImageStoragePath(cleanEan);
      const uploadedUrl = await uploadImageToSupabaseStorage(
        supabaseAdmin,
        storagePath,
        dl.data.buffer,
        dl.data.contentType
      );

      if (!uploadedUrl) {
        return {
          success: false,
          status: "error",
          ean: cleanEan,
          reason: "Erro ao salvar imagem aprovada no Supabase Storage",
          error: "Erro ao salvar imagem aprovada no Supabase Storage",
        };
      }

      // Grava cache verificado com bust de versão para substituir eventual foto antiga invalidada
      const versionedUrl = context.forceRefresh
        ? `${uploadedUrl}?v=${Date.now()}`
        : uploadedUrl;

      const updatedMeta: EanImageMeta = {
        ean: cleanEan,
        verified: true,
        confidence: vision.confidence,
        source: candidate.source,
        sourceUrl: candidate.url,
        sha256: dl.data.sha256,
        reason: vision.reason,
        verifiedBy: "vision",
        verifiedAt: new Date().toISOString(),
        rejectedUrls: existingMeta?.rejectedUrls || [],
        rejectedHashes: existingMeta?.rejectedHashes || [],
      };
      await writeEanImageMeta(supabaseAdmin, updatedMeta);

      await Promise.all([
        persistProductImageUpdate(supabaseAdmin, {
          tenantId: context.tenantId,
          productId: context.productId,
          imageUrl: versionedUrl,
          verified: true,
          confidence: vision.confidence,
          source: candidate.source,
        }),
        upsertEanMasterCatalogSafe(supabaseAdmin, {
          ean: cleanEan,
          imageUrl: versionedUrl,
          verified: true,
          confidence: vision.confidence,
          source: candidate.source,
        }),
      ]);

      return {
        success: true,
        status: "updated_high_confidence",
        imageUrl: versionedUrl,
        source: candidate.source,
        cached: false,
        confidence: vision.confidence,
        reason: vision.reason,
        vision,
        ean: cleanEan,
        candidates: evaluatedPreviews,
      };
    }
  }

  // Ordena previews por aprovação e confiança decrescente para seleção visual do gestor
  evaluatedPreviews.sort((a, b) => {
    if (a.approved !== b.approved) return a.approved ? -1 : 1;
    const confDiff = (b.vision?.confidence || 0) - (a.vision?.confidence || 0);
    if (confDiff !== 0) return confDiff;
    return b.lexicalScore - a.lexicalScore;
  });

  // Se o modo era returnCandidates (ex: "Foto errada / Refazer busca"), retorna os top 3 para escolha manual
  if (context.returnCandidates) {
    const topApproved = evaluatedPreviews.find((c) => c.approved);
    const onlyApiFailures =
      evaluatedPreviews.length > 0 && realVisionEvaluationsCount === 0 && visionApiFailureCount > 0;
    return {
      success: evaluatedPreviews.length > 0,
      status: topApproved
        ? "updated_high_confidence"
        : onlyApiFailures
          ? "error"
          : "rejected_low_confidence",
      ean: cleanEan,
      confidence: topApproved?.vision?.confidence ?? bestRejectedConfidence,
      reason:
        topApproved?.vision?.reason ||
        bestRejectedReason ||
        (evaluatedPreviews.length > 0
          ? "Candidatos encontrados abaixo do corte automático (80%) — selecione manualmente se corresponder."
          : "Nenhuma imagem tecnicamente válida encontrada após descartar fotos incorretas."),
      candidates: evaluatedPreviews.slice(0, 3),
    };
  }

  // Modo automático sem nenhum candidato tecnicamente baixável
  if (evaluatedPreviews.length === 0) {
    if (isGenericWithoutLab) {
      return {
        success: false,
        status: "skipped_generic",
        ean: cleanEan,
        reason:
          "Medicamento genérico sem laboratório identificado e sem foto VTEX válida — informe o laboratório ou use busca manual.",
        error: "Medicamento genérico sem laboratório identificado.",
        candidates: [],
      };
    }
    return {
      success: false,
      status: "not_found",
      ean: cleanEan,
      reason: "Nenhuma imagem baixável e tecnicamente válida encontrada para este EAN",
      error: "Nenhuma imagem tecnicamente válida encontrada",
      candidates: [],
    };
  }

  // Separa falha técnica de IA (timeout, 429, API indisponível) de recusa visual real
  if (realVisionEvaluationsCount === 0 && visionApiFailureCount > 0) {
    const apiErrReason =
      lastVisionApiError || "Falha técnica na validação visual IA (Gemini indisponível)";
    return {
      success: false,
      status: "error",
      ean: cleanEan,
      reason: apiErrReason,
      error: apiErrReason,
      candidates: evaluatedPreviews.slice(0, 3),
    };
  }

  const finalReason =
    bestRejectedReason ||
    "Nenhum candidato atingiu confiança mínima de 80% na validação visual";

  return {
    success: false,
    status: "rejected_low_confidence",
    ean: cleanEan,
    confidence: bestRejectedConfidence,
    reason: finalReason,
    error: finalReason,
    candidates: evaluatedPreviews.slice(0, 3),
  };
}

export async function fetchAndStoreProductImageByEan(
  supabaseAdmin: SupabaseClient,
  rawEan: string,
  tenantId?: string,
  productId?: string,
  externalUrl?: string,
  productName?: string,
  options?: {
    manufacturer?: string;
    presentation?: string;
    drugType?: string;
    forceRefresh?: boolean;
    skipGenericCheck?: boolean;
    returnCandidates?: boolean;
  }
): Promise<EanImageResult> {
  try {
    return await Promise.race([
      runEanSearchPipelineInternal(supabaseAdmin, rawEan, {
        tenantId,
        productId,
        externalUrl,
        productName,
        manufacturer: options?.manufacturer,
        presentation: options?.presentation,
        drugType: options?.drugType,
        forceRefresh: options?.forceRefresh,
        skipGenericCheck: options?.skipGenericCheck,
        returnCandidates: options?.returnCandidates,
      }),
      new Promise<EanImageResult>((resolve) =>
        setTimeout(
          () =>
            resolve({
              success: false,
              status: "error",
              ean: String(rawEan || "").trim(),
              reason: "Tempo limite excedido ao validar imagem do produto",
              error: "Tempo limite excedido ao validar imagem do produto",
            }),
          ITEM_PIPELINE_TIMEOUT_MS
        )
      ),
    ]);
  } catch (err: any) {
    return {
      success: false,
      status: "error",
      ean: String(rawEan || "").trim(),
      reason: err?.message || "Erro inesperado na busca por EAN",
      error: err?.message || "Erro inesperado na busca por EAN",
    };
  }
}

/**
 * Busca até 3 candidatos validados visualmente para escolha manual em 1 clique
 * (sem auto-salvar no produto).
 */
export async function searchEanImageCandidates(
  supabaseAdmin: SupabaseClient,
  params: {
    ean: string;
    productName?: string;
    manufacturer?: string;
    presentation?: string;
    drugType?: string;
  }
): Promise<EanImageResult> {
  return fetchAndStoreProductImageByEan(
    supabaseAdmin,
    params.ean,
    undefined,
    undefined,
    undefined,
    params.productName,
    {
      manufacturer: params.manufacturer,
      presentation: params.presentation,
      drugType: params.drugType,
      forceRefresh: true,
      skipGenericCheck: true,
      returnCandidates: true,
    }
  );
}

/**
 * Aprova manualmente uma imagem escolhida pelo gestor dentre os candidatos
 * e grava definitivamente no Supabase Storage como foto verificada.
 */
export async function approveSelectedEanCandidate(
  supabaseAdmin: SupabaseClient,
  params: {
    tenantId: string;
    productId?: string;
    ean?: string;
    candidateUrl: string;
    source?: string;
  }
): Promise<EanImageResult> {
  const cleanUrl = String(params.candidateUrl || "").trim();
  const safeCheck = await validateSafeExternalUrl(cleanUrl);
  if (!safeCheck.ok) {
    return {
      success: false,
      status: "error",
      reason: safeCheck.reason,
      error: safeCheck.reason,
    };
  }

  const dl = await downloadAndValidateImageTechnical(safeCheck.url.toString());
  if (!dl.ok) {
    return {
      success: false,
      status: "error",
      reason: `Imagem selecionada não passou na validação técnica: ${dl.reason}`,
      error: dl.reason,
    };
  }

  const gtin = isValidGtin(params.ean);
  const cleanEan = gtin.valid && gtin.cleanEan ? gtin.cleanEan : null;
  const storagePath = cleanEan
    ? getEanImageStoragePath(cleanEan)
    : `${MANUAL_FOLDER}/${params.productId || crypto.randomUUID()}.jpg`;

  const uploadedUrl = await uploadImageToSupabaseStorage(
    supabaseAdmin,
    storagePath,
    dl.data.buffer,
    dl.data.contentType
  );
  if (!uploadedUrl) {
    return {
      success: false,
      status: "error",
      reason: "Erro ao salvar imagem aprovada no Supabase Storage",
      error: "Erro ao salvar imagem aprovada no Supabase Storage",
    };
  }

  const versionedUrl = `${uploadedUrl}?v=${Date.now()}`;
  const sourceLabel = params.source ? `${params.source} (Aprovação Manual)` : "Aprovação Manual";

  if (cleanEan) {
    const prevMeta = await readEanImageMeta(supabaseAdmin, cleanEan, true);
    // Remove da blacklist caso o gestor tenha aprovado explicitamente essa imagem
    const filteredUrls = (prevMeta?.rejectedUrls || []).filter(
      (u) => u.toLowerCase() !== cleanUrl.toLowerCase()
    );
    const filteredHashes = (prevMeta?.rejectedHashes || []).filter((h) => h !== dl.data.sha256);

    await writeEanImageMeta(supabaseAdmin, {
      ean: cleanEan,
      verified: true,
      confidence: 100,
      source: sourceLabel,
      sourceUrl: cleanUrl,
      sha256: dl.data.sha256,
      reason: "Confirmada visualmente pelo gestor da loja",
      verifiedBy: "manual",
      verifiedAt: new Date().toISOString(),
      rejectedUrls: filteredUrls,
      rejectedHashes: filteredHashes,
    });

    await upsertEanMasterCatalogSafe(supabaseAdmin, {
      ean: cleanEan,
      imageUrl: versionedUrl,
      verified: true,
      confidence: 100,
      source: sourceLabel,
    });
  }

  await persistProductImageUpdate(supabaseAdmin, {
    tenantId: params.tenantId,
    productId: params.productId,
    imageUrl: versionedUrl,
    verified: true,
    confidence: 100,
    source: sourceLabel,
  });

  return {
    success: true,
    status: "updated_high_confidence",
    imageUrl: versionedUrl,
    source: sourceLabel,
    cached: false,
    confidence: 100,
    reason: "Imagem confirmada e salva permanentemente no Supabase Storage",
    ean: cleanEan || undefined,
  };
}

/**
 * Fluxo "Foto errada / Refazer busca":
 * 1. Remove a imagem errada do produto no banco
 * 2. Registra URL + SHA-256 na lista de rejeição por EAN e invalida o cache compartilhado (`ean/{ean}.jpg` + `ean_master_catalog`)
 * 3. Opcionalmente refaz a busca retornando até 3 candidatos novos (excluindo a foto errada) para escolha visual em 1 clique.
 */
export async function reportWrongProductImage(
  supabaseAdmin: SupabaseClient,
  params: {
    tenantId: string;
    productId?: string;
    ean?: string;
    currentImageUrl?: string | null;
    productName?: string;
    manufacturer?: string;
    presentation?: string;
    drugType?: string;
    searchReplacements?: boolean;
  }
): Promise<{
  success: boolean;
  cacheInvalidated: boolean;
  ean?: string;
  candidates: EanCandidatePreview[];
  reason: string;
}> {
  // 1. Remove a imagem errada do produto imediatamente
  if (params.tenantId && params.productId) {
    await persistProductImageUpdate(supabaseAdmin, {
      tenantId: params.tenantId,
      productId: params.productId,
      imageUrl: null,
      verified: false,
      confidence: null,
      source: null,
    });
  }

  const gtin = isValidGtin(params.ean);
  const cleanEan = gtin.valid && gtin.cleanEan ? gtin.cleanEan : null;
  let cacheInvalidated = false;

  if (cleanEan) {
    const prevMeta = await readEanImageMeta(supabaseAdmin, cleanEan, true);
    const rejectedUrls = new Set<string>(prevMeta?.rejectedUrls || []);
    const rejectedHashes = new Set<string>(prevMeta?.rejectedHashes || []);

    const currentUrl = String(params.currentImageUrl || "").trim();
    if (currentUrl && currentUrl !== "IGNORE") {
      rejectedUrls.add(currentUrl);
      rejectedUrls.add(currentUrl.split("?")[0]);
    }
    if (prevMeta?.sourceUrl) {
      rejectedUrls.add(prevMeta.sourceUrl);
    }
    if (prevMeta?.sha256) {
      rejectedHashes.add(prevMeta.sha256);
    }

    // Tenta calcular o SHA-256 da imagem atual antes de removê-la do Storage para bloquear re-download idêntico
    if (currentUrl && /^https?:\/\//i.test(currentUrl)) {
      try {
        const res = await fetchWithTimeout(currentUrl, {}, 4000);
        if (res.ok) {
          const buf = Buffer.from(await res.arrayBuffer());
          if (buf.length > 0 && buf.length <= MAX_VALID_IMAGE_BYTES) {
            rejectedHashes.add(crypto.createHash("sha256").update(buf).digest("hex"));
          }
        }
      } catch {
        // segue normalmente
      }
    }

    // 2. Grava metadados invalidados com lista de rejeição atualizada
    await writeEanImageMeta(supabaseAdmin, {
      ean: cleanEan,
      verified: false,
      confidence: 0,
      source: "",
      sourceUrl: undefined,
      sha256: undefined,
      reason: "Imagem reportada como incorreta pelo operador",
      invalidatedAt: new Date().toISOString(),
      rejectedUrls: Array.from(rejectedUrls).slice(-50),
      rejectedHashes: Array.from(rejectedHashes).slice(-50),
    });

    // 3. Remove o arquivo do cache compartilhado no Supabase Storage
    try {
      await supabaseAdmin.storage
        .from(STORAGE_BUCKET)
        .remove([getEanImageStoragePath(cleanEan)]);
      cacheInvalidated = true;
    } catch {
      // ignora se arquivo já não existir
    }

    // 4. Invalida registro em ean_master_catalog se existir
    try {
      await supabaseAdmin.from("ean_master_catalog").delete().eq("ean", cleanEan);
    } catch {
      // tabela opcional
    }
  }

  // 5. Se solicitado e EAN for válido, busca até 3 candidatos alternativos
  let candidates: EanCandidatePreview[] = [];
  let reason = cleanEan
    ? "Foto incorreta removida e bloqueada no cache deste EAN."
    : "Foto removida do produto (EAN não é um GTIN válido para nova busca automática).";

  if (params.searchReplacements !== false && cleanEan) {
    const searchRes = await searchEanImageCandidates(supabaseAdmin, {
      ean: cleanEan,
      productName: params.productName,
      manufacturer: params.manufacturer,
      presentation: params.presentation,
      drugType: params.drugType,
    });
    candidates = searchRes.candidates || [];
    if (candidates.length > 0) {
      reason = `Foto incorreta removida e bloqueada. Encontramos ${candidates.length} opção(ões) alternativa(s) para você escolher.`;
    } else {
      reason =
        "Foto incorreta removida e bloqueada no cache. Nenhum candidato alternativo seguro foi encontrado — você pode fazer upload manual.";
    }
  }

  return {
    success: true,
    cacheInvalidated,
    ean: cleanEan || undefined,
    candidates,
    reason,
  };
}

// ============================================================================
// CAMADA 5: PROCESSAMENTO EM LOTE COM CONCORRÊNCIA SEGURA E RELATÓRIO DETALHADO
// ============================================================================

export async function syncEanImagesBatch(
  supabaseAdmin: SupabaseClient,
  tenantId: string,
  options?: {
    limit?: number;
    concurrency?: number;
    productIds?: string[];
    items?: Array<{
      id: string;
      barcode: string;
      name?: string;
      manufacturer?: string;
      presentation?: string;
      drugType?: string;
      drug_type?: string;
    }>;
  }
): Promise<BatchSyncSummary> {
  const limit = Math.min(options?.limit || 50, 200);
  // Concorrência do lote aumentada (padrão 5, máximo 6) com semáforo interno do Vision em máx 2 simultâneos
  const concurrency = Math.max(1, Math.min(options?.concurrency || 5, 6));

  let targetProducts: Array<{
    id: string;
    barcode: string;
    name: string;
    manufacturer?: string;
    presentation?: string;
    drug_type?: string;
  }> = [];

  if (options?.items && options.items.length > 0) {
    targetProducts = options.items.slice(0, limit).map((it) => ({
      id: it.id,
      barcode: it.barcode,
      name: it.name || "",
      manufacturer: it.manufacturer,
      presentation: it.presentation,
      drug_type: it.drug_type || it.drugType,
    }));
  } else {
    let query = supabaseAdmin
      .from("products")
      .select("id, name, barcode, image, drug_type, manufacturer, presentation, category")
      .eq("tenant_id", tenantId)
      .not("barcode", "is", null)
      .neq("barcode", "");

    if (options?.productIds && options.productIds.length > 0) {
      query = query.in("id", options.productIds);
    }

    const { data, error } = await query.limit(500);
    if (error || !data) {
      return {
        total: 0,
        processed: 0,
        updated: 0,
        updatedHighConfidence: 0,
        reusedVerifiedCache: 0,
        cached: 0,
        invalidEan: 0,
        rejectedLowConfidence: 0,
        skippedGeneric: 0,
        aiErrors: 0,
        failed: 0,
        rejectedDetails: [],
        reviewSuggestions: [],
        results: [],
      };
    }

    targetProducts = data
      .filter((p: any) => !p.image || isPlaceholderImageUrl(p.image))
      .slice(0, limit)
      .map((p: any) => ({
        id: p.id,
        barcode: String(p.barcode || ""),
        name: String(p.name || ""),
        manufacturer: p.manufacturer || undefined,
        presentation: p.presentation || undefined,
        drug_type: p.drug_type || undefined,
      }));
  }

  const summary: BatchSyncSummary = {
    total: targetProducts.length,
    processed: 0,
    updated: 0,
    updatedHighConfidence: 0,
    reusedVerifiedCache: 0,
    cached: 0,
    invalidEan: 0,
    rejectedLowConfidence: 0,
    skippedGeneric: 0,
    aiErrors: 0,
    failed: 0,
    rejectedDetails: [],
    reviewSuggestions: [],
    results: [],
  };

  if (targetProducts.length === 0) return summary;

  // Pré-consulta em lote no cache verificado da rede (aplica imediatamente todas as fotos já verificadas)
  const batchVerifiedMap = await resolveVerifiedEanImagesBatch(
    supabaseAdmin,
    targetProducts.map((p) => p.barcode)
  );

  const cacheHitProducts: Array<{
    prod: (typeof targetProducts)[number];
    cleanEan: string;
    imageUrl: string;
  }> = [];
  const externalQueue: typeof targetProducts = [];

  for (const prod of targetProducts) {
    const cleanEan = validateAndCleanEan(prod.barcode) || prod.barcode;
    const cachedUrl = batchVerifiedMap.get(prod.barcode) || batchVerifiedMap.get(cleanEan);
    if (cachedUrl) {
      cacheHitProducts.push({ prod, cleanEan, imageUrl: cachedUrl });
    } else {
      externalQueue.push(prod);
    }
  }

  // Persiste os acertos do pré-cache em lote controlado
  const CACHE_PERSIST_BATCH = 10;
  for (let i = 0; i < cacheHitProducts.length; i += CACHE_PERSIST_BATCH) {
    const slice = cacheHitProducts.slice(i, i + CACHE_PERSIST_BATCH);
    await Promise.all(
      slice.map(async ({ prod, cleanEan, imageUrl }) => {
        await persistProductImageUpdate(supabaseAdmin, {
          tenantId,
          productId: prod.id,
          imageUrl,
          verified: true,
          confidence: 95,
          source: "Cache EAN Verificado (Rede)",
        });
        summary.processed++;
        summary.reusedVerifiedCache++;
        summary.cached++;
        summary.updated++;
        summary.results.push({
          productId: prod.id,
          ean: cleanEan,
          name: prod.name,
          status: "reused_verified_cache",
          imageUrl,
          source: "Cache EAN Verificado (Rede)",
          confidence: 95,
          reason: "Foto verificada reaproveitada em lote da base EAN da rede",
        });
      })
    );
  }

  if (externalQueue.length === 0) return summary;

  let index = 0;
  const worker = async () => {
    while (index < externalQueue.length) {
      const currentIdx = index++;
      const prod = externalQueue[currentIdx];

      const res = await fetchAndStoreProductImageByEan(
        supabaseAdmin,
        prod.barcode,
        tenantId,
        prod.id,
        undefined,
        prod.name,
        {
          manufacturer: prod.manufacturer,
          presentation: prod.presentation,
          drugType: prod.drug_type,
        }
      );

      summary.processed++;

      if (res.status === "reused_verified_cache") {
        summary.reusedVerifiedCache++;
        summary.cached++;
        summary.updated++;
      } else if (res.status === "updated_high_confidence") {
        summary.updatedHighConfidence++;
        summary.updated++;
      } else if (res.status === "invalid_ean") {
        summary.invalidEan++;
        summary.rejectedDetails.push({
          productId: prod.id,
          name: prod.name || prod.barcode,
          ean: prod.barcode,
          status: "invalid_ean",
          reason: res.reason || "EAN fora do padrão GTIN",
        });
      } else if (res.status === "rejected_low_confidence") {
        summary.rejectedLowConfidence++;
        summary.rejectedDetails.push({
          productId: prod.id,
          name: prod.name || prod.barcode,
          ean: prod.barcode,
          status: "rejected_low_confidence",
          reason: res.reason || "Baixa confiança visual — foto não salva para evitar erro",
          confidence: res.confidence,
        });

        // Resgata melhor candidato de confiança média (55% a 79%) sem conflitos para revisão rápida
        const bestSuggestion = (res.candidates || []).find(
          (c) =>
            c.vision &&
            c.vision.isProductPhoto === true &&
            c.vision.matchesDosageAndQuantity !== "false" &&
            c.vision.matchesBrandOrLab !== "false" &&
            Number(c.vision.confidence) >= 55 &&
            Number(c.vision.confidence) <= 79
        );
        if (bestSuggestion && bestSuggestion.vision) {
          summary.reviewSuggestions.push({
            productId: prod.id,
            name: prod.name || prod.barcode,
            ean: res.ean || prod.barcode,
            candidateUrl: bestSuggestion.url,
            source: bestSuggestion.source,
            confidence: bestSuggestion.vision.confidence,
            reason:
              bestSuggestion.vision.reason ||
              bestSuggestion.rejectionReason ||
              "Confiança média — confirmar visualmente",
          });
        }
      } else if (res.status === "skipped_generic") {
        summary.skippedGeneric++;
        summary.rejectedDetails.push({
          productId: prod.id,
          name: prod.name || prod.barcode,
          ean: prod.barcode,
          status: "skipped_generic",
          reason: res.reason || "Genérico sem laboratório identificado",
        });
      } else if (res.status === "error") {
        summary.aiErrors++;
        summary.failed++;
        summary.rejectedDetails.push({
          productId: prod.id,
          name: prod.name || prod.barcode,
          ean: prod.barcode,
          status: "error",
          reason: res.reason || res.error || "Falha técnica na validação visual IA",
        });
      } else {
        summary.failed++;
        summary.rejectedDetails.push({
          productId: prod.id,
          name: prod.name || prod.barcode,
          ean: prod.barcode,
          status: "not_found",
          reason: res.reason || res.error || "Não encontrada",
        });
      }

      summary.results.push({
        productId: prod.id,
        ean: prod.barcode,
        name: prod.name,
        status: res.status,
        imageUrl: res.imageUrl,
        source: res.source,
        confidence: res.confidence,
        reason: res.reason || res.error,
      });
    }
  };

  const workers = Array.from({ length: Math.min(concurrency, externalQueue.length) }, () => worker());
  await Promise.all(workers);

  return summary;
}

// ============================================================================
// AUDITORIA E LIMPEZA DE IMAGENS CORROMPIDAS NO STORAGE (MANTIDA E APRIMORADA)
// ============================================================================

export async function cleanupCorruptedEanImages(
  supabaseAdmin: SupabaseClient,
  tenantId?: string
): Promise<{
  checked: number;
  corrupted: number;
  cleanedProducts: number;
  cleanedStorageFiles: number;
  details: Array<{ ean: string; url: string; reason: string }>;
}> {
  const details: Array<{ ean: string; url: string; reason: string }> = [];
  let checked = 0;
  let corrupted = 0;
  let cleanedProducts = 0;
  let cleanedStorageFiles = 0;

  try {
    let query = supabaseAdmin
      .from("products")
      .select("id, tenant_id, barcode, image")
      .not("image", "is", null)
      .neq("image", "");

    if (tenantId) {
      query = query.eq("tenant_id", tenantId);
    }

    const { data: products, error } = await query.limit(2000);
    if (error || !products) {
      return { checked, corrupted, cleanedProducts, cleanedStorageFiles, details };
    }

    const uniqueUrlMap = new Map<string, { ean: string; productIds: string[] }>();
    for (const p of products) {
      const url = String(p.image || "").trim();
      if (!url || !url.includes("/storage/v1/object/public/products/ean/")) continue;
      const eanMatch = url.match(/\/ean\/(\d+)\.jpg/i);
      const ean = eanMatch ? eanMatch[1] : String(p.barcode || "").replace(/\D/g, "");
      if (!uniqueUrlMap.has(url)) {
        uniqueUrlMap.set(url, { ean, productIds: [] });
      }
      uniqueUrlMap.get(url)!.productIds.push(p.id);
    }

    const entries = Array.from(uniqueUrlMap.entries());
    const CONCURRENCY = 5;
    let idx = 0;

    const auditWorker = async () => {
      while (idx < entries.length) {
        const current = entries[idx++];
        const [url, info] = current;
        checked++;

        let badReason: string | null = null;
        try {
          const dl = await downloadAndValidateImageTechnical(url);
          if (!dl.ok) {
            badReason = dl.reason;
          }
        } catch (err: any) {
          badReason = err?.message || "Erro ao auditar imagem";
        }

        if (badReason) {
          corrupted++;
          details.push({ ean: info.ean, url, reason: badReason });

          const { error: updErr } = await supabaseAdmin
            .from("products")
            .update({ image: null })
            .in("id", info.productIds);
          if (!updErr) {
            cleanedProducts += info.productIds.length;
          }

          if (info.ean) {
            const { error: rmErr } = await supabaseAdmin.storage
              .from(STORAGE_BUCKET)
              .remove([getEanImageStoragePath(info.ean), getEanMetaStoragePath(info.ean)]);
            if (!rmErr) cleanedStorageFiles++;

            try {
              await supabaseAdmin.from("ean_master_catalog").delete().eq("ean", info.ean);
            } catch {
              // tabela opcional
            }
          }
        }
      }
    };

    const workers = Array.from({ length: Math.min(CONCURRENCY, entries.length) }, () => auditWorker());
    await Promise.all(workers);

    return { checked, corrupted, cleanedProducts, cleanedStorageFiles, details };
  } catch (err: any) {
    console.error("[Cleanup EAN] Erro na auditoria:", err?.message);
    return { checked, corrupted, cleanedProducts, cleanedStorageFiles, details };
  }
}
