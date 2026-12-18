import crypto from "crypto";
import type { SupabaseClient } from "@supabase/supabase-js";

export const INOVAFARMA_DEFAULT_API_URL = "https://integracao.portalps.app";
export const INOVAFARMA_DEFAULT_ROUTE_ID = "homologacao";
export const INOVAFARMA_MAX_LIMIT = 500;
export const INOVAFARMA_MIN_OFFSET = 1;
export const INOVAFARMA_MAX_DATE_WINDOW_DAYS = 31;
export const INOVAFARMA_TOKEN_VALIDITY_DAYS = 30;

export const INOVAFARMA_HOMOLOGACAO_CNPJ = "02433981097173";

export const INOVAFARMA_HOMOLOGACAO_PRESET = {
  erp_base_url: "https://integracao.portalps.app",
  erp_route_id: "homologacao",
  erp_cnpj: INOVAFARMA_HOMOLOGACAO_CNPJ,
  erp_login: "homologacao@inovafarma.com.br",
  erp_password: "",
} as const;

export interface InovafarmaTenantConfig {
  erp_base_url: string;
  erpBaseUrl: string;
  erp_route_id: string;
  erpRouteId: string;
  erp_cnpj: string;
  erpCnpj: string;
  erp_login: string;
  erpLogin: string;
  erp_password: string;
  has_erp_password: boolean;
  erp_api_key: string;
  erpApiKey: string;
  erp_access_token: string;
  erp_token_expiration: string;
  last_product_sync: string;
  last_customer_sync: string;
  ignore_erp_prices: boolean;
}

const RESERVED_INOVAFARMA_PATH_SEGMENTS = new Set([
  "api",
  "v1",
  "login",
  "server",
  "produtos",
  "produtosalterados",
  "clientes",
  "clientesalterados",
  "funcionarios",
  "metodospagamentos",
  "venda",
  "vendaporid",
]);

/**
 * Parser oficial da URL e do Slug (`{integracao}`) do Inovafarma (Portal PS):
 * 1. Higieniza colchetes acidentais de Markdown (ex: `[https://...](...)` ou `[https://...]`), parênteses e aspas.
 * 2. Extrai SEMPRE apenas a origem (`https://integracao.portalps.app`) para chamar o `POST {origin}/api/login`,
 *    evitando o erro HTTP 405 causado por concatenar `/api/login` no final de `/api/v1/homologacao`.
 * 3. Extrai o `{slug}` do campo `erp_route_id` (padrão `homologacao`) ou do final da URL caso o usuário
 *    tenha colado `https://integracao.portalps.app/api/v1/homologacao`, montando sempre
 *    `https://integracao.portalps.app/api/v1/{slug}/{recurso}` para as demais rotas (`server`, `produtos`, `Venda`, etc.).
 */
export function parseInovafarmaUrlAndRoute(
  rawUrl?: string | null,
  rawRouteId?: string | null,
): {
  origin: string;
  slug: string;
  routeId: string;
  loginUrl: string;
  v1BaseUrl: string;
} {
  let cleanUrlStr = String(rawUrl ?? "").trim();

  // Remove formatação Markdown acidental: [texto](https://...) ou [https://...]
  const urlMatch = cleanUrlStr.match(/https?:\/\/[^\s\])"'>]+/i);
  if (urlMatch && urlMatch[0]) {
    cleanUrlStr = urlMatch[0];
  } else {
    cleanUrlStr = cleanUrlStr.replace(/[\[\]()<>"']/g, "").trim();
  }

  if (cleanUrlStr && !/^https?:\/\//i.test(cleanUrlStr)) {
    cleanUrlStr = `https://${cleanUrlStr}`;
  }

  let origin = INOVAFARMA_DEFAULT_API_URL;
  let slugFromUrl = "";

  if (cleanUrlStr) {
    try {
      const parsed = new URL(cleanUrlStr);
      // Se o usuário colou o domínio da documentação (guiaintegracao.portalps.app), usa o host oficial da API
      if (parsed.hostname.toLowerCase().includes("guiaintegracao.portalps.app")) {
        origin = INOVAFARMA_DEFAULT_API_URL;
      } else {
        origin = parsed.origin.replace(/\/+$/, "");
      }

      const pathname = (parsed.pathname || "").replace(/\/+$/, "");
      const v1Match = pathname.match(/\/api\/v1\/([^/?#]+)/i);
      if (v1Match && v1Match[1]) {
        const candidate = v1Match[1].trim();
        if (
          candidate &&
          !RESERVED_INOVAFARMA_PATH_SEGMENTS.has(candidate.toLowerCase())
        ) {
          slugFromUrl = candidate;
        }
      } else if (pathname && pathname !== "/") {
        const segments = pathname
          .split("/")
          .map((s) => s.trim())
          .filter(Boolean);
        if (
          segments.length === 1 &&
          !RESERVED_INOVAFARMA_PATH_SEGMENTS.has(segments[0].toLowerCase())
        ) {
          slugFromUrl = segments[0];
        }
      }
    } catch {
      origin = INOVAFARMA_DEFAULT_API_URL;
    }
  }

  // Higieniza o campo erp_route_id caso o usuário também tenha colado URL ou barras nele
  let cleanRouteStr = String(rawRouteId ?? "")
    .replace(/[\[\]()<>"']/g, "")
    .trim();
  if (cleanRouteStr) {
    const routeV1Match = cleanRouteStr.match(/\/api\/v1\/([^/?#\s]+)/i);
    if (routeV1Match && routeV1Match[1]) {
      cleanRouteStr = routeV1Match[1].trim();
    } else if (/^https?:\/\//i.test(cleanRouteStr)) {
      try {
        const parsedRouteUrl = new URL(cleanRouteStr);
        const segs = parsedRouteUrl.pathname
          .split("/")
          .map((s) => s.trim())
          .filter(
            (s) => s && !RESERVED_INOVAFARMA_PATH_SEGMENTS.has(s.toLowerCase()),
          );
        cleanRouteStr = segs[0] || "";
      } catch {
        cleanRouteStr = "";
      }
    } else {
      cleanRouteStr = cleanRouteStr
        .replace(/^\/+|\/+$/g, "")
        .replace(/^api\/v1\//i, "")
        .split("/")[0]
        .trim();
    }
  }

  if (
    cleanRouteStr &&
    RESERVED_INOVAFARMA_PATH_SEGMENTS.has(cleanRouteStr.toLowerCase())
  ) {
    cleanRouteStr = "";
  }

  // Prioriza o slug explícito de erp_route_id; se estiver vazio ou no padrão e a URL trouxer um slug, usa o da URL
  let finalSlug = INOVAFARMA_DEFAULT_ROUTE_ID;
  if (cleanRouteStr && cleanRouteStr !== INOVAFARMA_DEFAULT_ROUTE_ID) {
    finalSlug = cleanRouteStr;
  } else if (slugFromUrl) {
    finalSlug = slugFromUrl;
  } else if (cleanRouteStr) {
    finalSlug = cleanRouteStr;
  }

  return {
    origin,
    slug: finalSlug,
    routeId: finalSlug,
    loginUrl: `${origin}/api/login`,
    v1BaseUrl: `${origin}/api/v1/${finalSlug}`,
  };
}

export interface InovafarmaRawProduct {
  // Campos oficiais API Pública E-commerce v1 Inovafarma
  CODIGOPRODUTO?: string | number | null;
  CODIGOBARRAS?: string | number | null;
  EANADICIONAL?: string | number | string[] | null;
  DESCRICAO?: string | null;
  NOME?: string | null;
  APRESENTACAO?: string | null;
  UNIDADEMEDIDA?: string | null;
  PRECOVENDA?: number | string | null;
  MENORPRECOVENDA?: number | string | null;
  PRECOPROMOCIONAL?: number | string | null;
  PRECOCUSTO?: number | string | null;
  ESTOQUE?: number | string | null;
  SALDOESTOQUE?: number | string | null;
  DATAATUALIZACAOPRODUTO?: string | null;
  PRINCIPIOATIVO?: string | null;
  FABRICANTE?: string | null;
  LABORATORIO?: string | null;
  CATEGORIA?: string | null;
  GRUPO?: string | null;
  SECAO?: string | null;
  ATIVO?: boolean | number | string | null;

  // Aliases camelCase / snake_case legados
  ean?: string | number | null;
  eanAdicional?: string | number | string[] | null;
  ean_adicional?: string | number | string[] | null;
  codigoBarras?: string | number | null;
  codBarras?: string | number | null;
  codigo_barras?: string | number | null;
  gtin?: string | number | null;
  barcode?: string | number | null;
  ean13?: string | number | null;
  codigoProduto?: string | number | null;
  codigo_produto?: string | number | null;
  codigo?: string | number | null;
  codigoInterno?: string | number | null;
  codigo_interno?: string | number | null;
  codProduto?: string | number | null;
  idProduto?: string | number | null;
  id?: string | number | null;
  sku?: string | number | null;
  nome?: string | null;
  descricao?: string | null;
  nomeProduto?: string | null;
  descricaoProduto?: string | null;
  produto?: string | null;
  name?: string | null;
  title?: string | null;
  unidadeMedida?: string | null;
  unidade_medida?: string | null;
  unidade?: string | null;
  precoVenda?: number | string | null;
  preco_venda?: number | string | null;
  menorPrecoVenda?: number | string | null;
  menor_preco_venda?: number | string | null;
  valorVenda?: number | string | null;
  preco?: number | string | null;
  valor?: number | string | null;
  price?: number | string | null;
  salePrice?: number | string | null;
  precoPromocional?: number | string | null;
  preco_promocional?: number | string | null;
  valorPromocao?: number | string | null;
  precoOferta?: number | string | null;
  promotionalPrice?: number | string | null;
  precoCusto?: number | string | null;
  preco_custo?: number | string | null;
  valorCusto?: number | string | null;
  custo?: number | string | null;
  costPrice?: number | string | null;
  estoque?: number | string | null;
  saldo?: number | string | null;
  saldoEstoque?: number | string | null;
  qtdEstoque?: number | string | null;
  quantidade?: number | string | null;
  estoqueAtual?: number | string | null;
  stock?: number | string | null;
  qty?: number | string | null;
  dataAtualizacaoProduto?: string | null;
  data_atualizacao_produto?: string | null;
  categoria?: string | null;
  departamento?: string | null;
  grupo?: string | null;
  secao?: string | null;
  category?: string | null;
  fabricante?: string | null;
  laboratorio?: string | null;
  marca?: string | null;
  principioAtivo?: string | null;
  principio_ativo?: string | null;
  substancia?: string | null;
  ativo?: boolean | number | string | null;
}

export interface NormalizedInovafarmaProduct {
  tenant_id?: string;
  barcode: string;
  internalCode: string; // CODIGOPRODUTO obrigatório para POST /Venda
  internal_code: string;
  erpProductId: string; // CODIGOPRODUTO
  additionalEans: string[];
  unitMeasure: string; // UNIDADEMEDIDA (2 ou 3 chars: UN, CX, etc.)
  presentation?: string; // APRESENTACAO textual quando enviada pelo ERP
  description?: string; // Descricao / apresentacao
  name: string;
  price: number; // Preço final de venda (MENORPRECOVENDA / Preco_Bruto ou Preco_Liquido quando Bruto=0)
  originalPrice: number | null; // Preço "De" (PRECOVENDA quando maior que MENORPRECOVENDA)
  original_price: number | null;
  promotionalPrice: number | null;
  promotional_price: number | null;
  costPrice: number | null;
  stock: number;
  category: string;
  manufacturer?: string;
  activeIngredient?: string;
  active_principle?: string;
  drugType?: string; // Classificação / Genérico / Similar / Referência
  drug_type?: string;
  requiresPrescription?: boolean; // PSICOTROPICO / RETENCAO_RECEITA
  requires_prescription?: boolean;
  pbmList?: string; // LISTA_PBM
  updatedAtErp?: string; // DATAATUALIZACAOPRODUTO
}

export interface InovafarmaFuncionario {
  codigoFuncionario: string;
  cpf: string;
  nome: string;
  ativo?: boolean;
}

export interface InovafarmaMetodoPagamento {
  codigo: string;
  descricao: string;
  tipo: "D" | "C" | string; // D = Dinheiro/À vista, C = Cartão/PIX/Crediário
  formaPagamento: string;
  permiteParcelamento?: boolean;
  ativo?: boolean;
}

export interface InovafarmaSyncOptions {
  tenantId: string;
  apiToken?: string;
  apiLogin?: string;
  apiPassword?: string;
  apiKey?: string;
  erpUrl?: string;
  erpRouteId?: string;
  cnpj?: string;
  ignoreErpPrices?: boolean;
  /** Modo de sincronização: completo (/produtos) ou apenas alterados (/produtosalterados) */
  mode?: "full" | "delta";
  /** Data inicial (AAAA-MM-DD) para /produtosalterados */
  inicial?: string;
  /** Data final (AAAA-MM-DD) para /produtosalterados */
  final?: string;
  /** Offset inicial (padrão: 1) */
  offset?: number;
  /** Limite por página (máximo: 500) */
  limit?: number;
  /** Máximo de páginas de 500 itens por chamada HTTP (padrão: 3 páginas = 1.500 produtos, < 20s) */
  maxPages?: number;
  /** Acumulado de lotes anteriores (para consolidar histórico multi-lote) */
  cumulativeReceived?: number;
  cumulativeCreated?: number;
  cumulativeUpdated?: number;
  cumulativeSkipped?: number;
  /** Permite enviar uma lista de produtos diretamente caso o agente local / ponte envie via push */
  productsOverride?: InovafarmaRawProduct[];
}

export interface InovafarmaAuditItem {
  name: string;
  code: string;
  status: "updated" | "created" | "no-change";
  details: string;
}

export interface InovafarmaSyncResult {
  success: boolean;
  partial?: boolean;
  nextOffset?: number | null;
  receivedCount: number;
  createdCount: number;
  updatedCount: number;
  tenantId: string;
  endpointUsed: string;
  httpStatus?: number;
  cnpjSent?: string;
  rawResponsePreview?: string;
  totalFetched: number;
  totalValid: number;
  insertedCount: number;
  skippedCount: number;
  ignoreErpPrices: boolean;
  syncedAt: string;
  lastProductSync?: string;
  auditItems?: InovafarmaAuditItem[];
  message: string;
  error?: string;
}

export interface InovafarmaVendaItemInput {
  ean?: string | number;
  codigoProduto?: string | number;
  codigoInterno?: string | number;
  unidadeMedida?: string;
  nome?: string;
  quantidade: number;
  precoUnitario: number;
  valorUnitario?: number;
  descontoUnitario?: number;
  descontoTotalItem?: number;
}

export interface InovafarmaVendaPagamentoInput {
  tipo?: "D" | "C" | string;
  formaPagamento: string;
  valor: number;
  parcelas?: number;
  bandeira?: string;
  codigoAutorizacao?: string;
}

export interface InovafarmaVendaInput {
  ent?: string | number | any;
  pedidoId?: string;
  codigoVendaOnLine?: string;
  cnpj?: string;
  vendedor?: string | number;
  retirarNaLoja?: boolean;
  cliente?: {
    nome?: string;
    cpf?: string;
    telefone?: string;
    endereco?: {
      logradouro?: string;
      endereco?: string;
      numero?: string;
      complemento?: string;
      bairro?: string;
      cidade?: string;
      uf?: string;
      cep?: string;
    };
  };
  itens: InovafarmaVendaItemInput[];
  /** Desconto global do pedido (distribuído obrigatoriamente no campo descontoUnitario de cada item) */
  descontoGlobal?: number;
  taxaEntrega?: number;
  pagamentos?: InovafarmaVendaPagamentoInput[];
  formaPagamentoPadrao?: string;
  observacao?: string;
}

export interface InovafarmaVendaItemPayload {
  codigoBarras?: string;
  ean?: string | null;
  codigoProduto: string;
  nomeProduto: string;
  unidade: string;
  unidadeMedida: string;
  quantidade: number;
  valorUnitario: number;
  precoUnitario: number;
  descontoUnitario: number;
  valorLiquidoUnitario: number;
  subtotalLiquido: number;
  imagem?: string | null;
}

export interface InovafarmaVendaEnderecoEntregaPayload {
  endereco: string;
  numero: string;
  complemento?: string;
  cep: string;
  referencia?: string;
  bairro: string;
  cidade: string;
  estado: string;
  destinatario: string;
}

export interface InovafarmaVendaPayload {
  ent: string | number | any;
  cnpj?: string;
  cnpjEmpresa: string;
  codigoVendaOnLine: string;
  numeroPedido?: string;
  dataVenda: string;
  dataHora: string;
  dataAdicionaVendaPendente?: string;
  nomeCliente: string;
  cpfCnpj: string;
  vendedor: string;
  retirarNaLoja: boolean;
  mensagem?: string;
  taxaEntrega: number;
  entrega: {
    dataAgendamento: string;
    contato: string;
    trocoPara: number;
    taxa: number;
    telefone: string;
    celular: string;
    permitirEnvioMensagemWhatsApp: boolean;
    retirarNaLoja?: boolean;
    endereco: InovafarmaVendaEnderecoEntregaPayload;
  };
  cliente?: {
    nome: string;
    cpf: string;
    telefone: string;
    endereco?: {
      logradouro: string;
      endereco: string;
      numero: string;
      complemento?: string;
      bairro: string;
      cidade: string;
      uf?: string;
      cep?: string;
    };
  };
  produtos: Array<{
    codigoProduto: string;
    nomeProduto: string;
    quantidade: number;
    valorUnitario: number;
    descontoUnitario: number;
    unidade: string;
    ean: string | null;
    imagem: string | null;
  }>;
  itens: InovafarmaVendaItemPayload[];
  pagamentos: Array<{
    tipo: "D" | "C";
    nsu?: string;
    bandeiraCartao?: string;
    receberNaEntrega?: boolean;
    observacao?: string;
    formaPagamento: string;
    valor: number;
    parcelas: number;
    dataVencimento?: string;
  }>;
  valorTotalItens: number;
  valorTotalVenda: number;
  total: number;
  observacao?: string;
}

export interface InovafarmaVendaReconciliationResult {
  found: boolean;
  httpStatus: number;
  codigoVendaOnLine: string;
  codigoVendaInova: string | null;
  sentInThisRun?: boolean;
  sendError?: string | null;
  numeroNotaFiscal: string | null;
  chaveAcessoNotaFiscal: string | null;
  valorNotaFiscal: number | null;
  valorPedidoFarmaFlow: number | null;
  divergenciaNotaFiscal: boolean;
  diferencaValorNotaFiscal: number;
  enviadoParaEntrega: boolean;
  entregaFinalizada: boolean;
  vendaEliminada: boolean;
  statusFarmaFlowSugerido: string;
  rawErpData?: any;
}

export function roundCurrency(value: number): number {
  return Math.round((Number(value) + Number.EPSILON) * 100) / 100;
}

/**
 * Higieniza o CNPJ deixando apenas os 14 dígitos numéricos
 */
export function sanitizeCnpj(rawCnpj: unknown): string {
  if (!rawCnpj) return "";
  return String(rawCnpj).replace(/\D+/g, "").trim();
}

/**
 * Resolve o CNPJ efetivo (apenas dígitos numéricos limpos, sem pontuação) para o header `cnpj` do Inovafarma.
 * Regra crítica de Homologação: Quando o slug for `homologacao`, o Inovafarma retorna HTTP 204 (vazio)
 * caso o header `cnpj` seja diferente de `02433981097173`. Portanto, se o slug for `homologacao` e o `erp_cnpj`
 * estiver vazio ou com outro CNPJ, força o fallback para `02433981097173`.
 */
export function resolveEffectiveInovafarmaCnpj(
  rawCnpj?: unknown,
  routeSlug?: unknown,
): string {
  const cleanSlug = String(routeSlug || INOVAFARMA_DEFAULT_ROUTE_ID)
    .trim()
    .toLowerCase();
  const cleanCnpj = sanitizeCnpj(rawCnpj);
  if (cleanSlug === "homologacao") {
    return INOVAFARMA_HOMOLOGACAO_CNPJ;
  }
  return cleanCnpj || INOVAFARMA_HOMOLOGACAO_CNPJ;
}

/**
 * Higieniza CPF deixando apenas os 11 dígitos numéricos
 */
export function sanitizeCpf(rawCpf: unknown): string {
  if (!rawCpf) return "";
  return String(rawCpf).replace(/\D+/g, "").trim();
}

/**
 * Normaliza UNIDADEMEDIDA do Inovafarma (2 ou 3 caracteres maiúsculos: UN, CX, FR, CP, etc.)
 */
export function normalizeUnidadeMedida(raw: unknown): string {
  const clean = String(raw ?? "")
    .trim()
    .toUpperCase()
    .replace(/[^A-Z0-9]/g, "");
  if (!clean) return "UN";
  if (clean.length >= 2 && clean.length <= 3) return clean;
  if (clean.startsWith("CX") || clean.startsWith("CAIX")) return "CX";
  if (clean.startsWith("FR")) return "FR";
  if (clean.startsWith("CP") || clean.startsWith("COMP")) return "CP";
  if (clean.startsWith("PCT") || clean.startsWith("PAC")) return "PCT";
  if (clean.startsWith("KIT")) return "KIT";
  return clean.slice(0, 3).padEnd(2, "N");
}

const ERP_PASSWORD_ENC_PREFIX = "enc:v1:";

function getErpEncryptionSecret(): Buffer {
  const rawSecret =
    (typeof process !== "undefined" &&
      (process.env.ERP_CREDENTIALS_SECRET ||
        process.env.SUPABASE_SERVICE_ROLE_KEY ||
        process.env.SUPABASE_ANON_KEY)) ||
    "farmaflow-inovafarma-tenant-secret-key-2026";
  return crypto.createHash("sha256").update(String(rawSecret)).digest();
}

/**
 * Verifica se o valor enviado de senha é apenas uma máscara visual (ex: "********" ou "••••••••")
 */
export function isMaskedErpPassword(raw: unknown): boolean {
  if (raw === null || raw === undefined) return true;
  const str = String(raw).trim();
  if (!str) return true;
  if (/^[*•]+$/.test(str)) return true;
  if (str.includes("...") && str.length <= 20) return true;
  return false;
}

/**
 * Criptografa a senha da API do Inovafarma em repouso (AES-256-GCM) vinculada ao tenant_id
 */
export function encryptErpPassword(plainPassword: string, tenantId = ""): string {
  const clean = String(plainPassword ?? "");
  if (!clean || isMaskedErpPassword(clean)) return "";
  if (clean.startsWith(ERP_PASSWORD_ENC_PREFIX)) return clean;

  try {
    const key = getErpEncryptionSecret();
    const iv = crypto.randomBytes(12);
    const cipher = crypto.createCipheriv("aes-256-gcm", key, iv);
    if (tenantId) {
      cipher.setAAD(Buffer.from(String(tenantId), "utf8"));
    }
    const encrypted = Buffer.concat([cipher.update(clean, "utf8"), cipher.final()]);
    const authTag = cipher.getAuthTag();
    return `${ERP_PASSWORD_ENC_PREFIX}${iv.toString("base64")}:${authTag.toString("base64")}:${encrypted.toString("base64")}`;
  } catch {
    return clean;
  }
}

/**
 * Descriptografa a senha da API do Inovafarma exclusivamente no backend para autenticar em POST /api/login
 */
export function decryptErpPassword(storedValue: string, tenantId = ""): string {
  const raw = String(storedValue ?? "").trim();
  if (!raw || isMaskedErpPassword(raw)) return "";
  if (!raw.startsWith(ERP_PASSWORD_ENC_PREFIX)) {
    return raw;
  }

  const payload = raw.slice(ERP_PASSWORD_ENC_PREFIX.length);
  const parts = payload.split(":");
  if (parts.length !== 3) return "";

  const [ivB64, tagB64, dataB64] = parts;
  const tryDecrypt = (aadTenantId: string): string | null => {
    try {
      const key = getErpEncryptionSecret();
      const iv = Buffer.from(ivB64, "base64");
      const authTag = Buffer.from(tagB64, "base64");
      const encrypted = Buffer.from(dataB64, "base64");
      const decipher = crypto.createDecipheriv("aes-256-gcm", key, iv);
      if (aadTenantId) {
        decipher.setAAD(Buffer.from(String(aadTenantId), "utf8"));
      }
      decipher.setAuthTag(authTag);
      const decrypted = Buffer.concat([decipher.update(encrypted), decipher.final()]);
      return decrypted.toString("utf8");
    } catch {
      return null;
    }
  };

  if (tenantId) {
    const withAad = tryDecrypt(tenantId);
    if (withAad !== null) return withAad;
  }
  return tryDecrypt("") || "";
}

/**
 * Extrai o Login da API do Inovafarma salvo no registro da farmácia (tenants)
 */
export function extractTenantErpLogin(tenant: any): string {
  if (!tenant || typeof tenant !== "object") return "";
  const creds =
    tenant.smart_banners?._erpCredentials ||
    tenant.delivery_settings?._erpCredentials ||
    {};
  const candidate =
    tenant.erp_login ??
    tenant.erpLogin ??
    tenant.erp_api_login ??
    tenant.erpApiLogin ??
    tenant.erpapilogin ??
    creds.erp_login ??
    creds.erp_api_login ??
    creds.login ??
    "";
  return String(candidate || "").trim();
}

/**
 * Extrai e descriptografa a Senha da API do Inovafarma salva no registro da farmácia (apenas uso interno no servidor)
 */
export function extractTenantErpPassword(tenant: any): string {
  if (!tenant || typeof tenant !== "object") return "";
  const tenantId = String(tenant.id || "");
  const creds =
    tenant.smart_banners?._erpCredentials ||
    tenant.delivery_settings?._erpCredentials ||
    {};
  const rawStored =
    tenant.erp_password ||
    tenant.erpPassword ||
    tenant.erp_api_password ||
    tenant.erpApiPassword ||
    creds.erp_password_enc ||
    creds.erp_api_password_enc ||
    creds.erp_password ||
    creds.erp_api_password ||
    "";
  if (!rawStored || isMaskedErpPassword(rawStored)) return "";
  return decryptErpPassword(String(rawStored), tenantId);
}

/**
 * Verifica se a farmácia possui uma senha da API configurada no banco
 */
export function hasTenantErpPassword(tenant: any): boolean {
  if (!tenant || typeof tenant !== "object") return false;
  if (
    tenant.has_erp_password === true ||
    tenant.hasErpPassword === true ||
    tenant.has_erp_api_password === true ||
    tenant.hasErpApiPassword === true
  ) {
    return true;
  }
  const creds =
    tenant.smart_banners?._erpCredentials ||
    tenant.delivery_settings?._erpCredentials ||
    {};
  const rawStored =
    tenant.erp_password ||
    tenant.erpPassword ||
    tenant.erp_api_password ||
    tenant.erpApiPassword ||
    creds.erp_password_enc ||
    creds.erp_api_password_enc ||
    creds.erp_password ||
    creds.erp_api_password ||
    "";
  return Boolean(rawStored && !isMaskedErpPassword(rawStored));
}

/**
 * Extrai toda a configuração estruturada do Inovafarma de um registro `tenant`
 */
export function extractTenantErpConfig(tenant: any): InovafarmaTenantConfig {
  if (!tenant || typeof tenant !== "object") {
    return {
      erp_base_url: INOVAFARMA_DEFAULT_API_URL,
      erpBaseUrl: INOVAFARMA_DEFAULT_API_URL,
      erp_route_id: INOVAFARMA_DEFAULT_ROUTE_ID,
      erpRouteId: INOVAFARMA_DEFAULT_ROUTE_ID,
      erp_cnpj: "",
      erpCnpj: "",
      erp_login: "",
      erpLogin: "",
      erp_password: "",
      has_erp_password: false,
      erp_api_key: "",
      erpApiKey: "",
      erp_access_token: "",
      erp_token_expiration: "",
      last_product_sync: "",
      last_customer_sync: "",
      ignore_erp_prices: false,
    };
  }

  const creds =
    tenant.smart_banners?._erpCredentials ||
    tenant.delivery_settings?._erpCredentials ||
    {};
  const regData = tenant.smart_banners?._regulatoryData || {};

  const rawBaseUrl = String(
    tenant.erp_base_url ||
      tenant.erpBaseUrl ||
      creds.erp_base_url ||
      tenant.erp_url ||
      tenant.erpUrl ||
      INOVAFARMA_DEFAULT_API_URL,
  ).trim();

  const rawRouteId = String(
    tenant.erp_route_id ||
      tenant.erpRouteId ||
      creds.erp_route_id ||
      "",
  ).trim();

  const parsedUrlAndRoute = parseInovafarmaUrlAndRoute(rawBaseUrl, rawRouteId);
  const normalizedBaseUrl = parsedUrlAndRoute.origin;
  const routeId = parsedUrlAndRoute.slug;

  const explicitErpCnpj = sanitizeCnpj(
    tenant.erp_cnpj ||
      tenant.erpCnpj ||
      creds.erp_cnpj ||
      "",
  );
  const storeFallbackCnpj = sanitizeCnpj(
    tenant.cnpj ||
      regData.cnpj ||
      "",
  );
  const erpCnpj = resolveEffectiveInovafarmaCnpj(
    explicitErpCnpj || storeFallbackCnpj,
    routeId,
  );

  const erpLogin = extractTenantErpLogin(tenant);
  const erpPassword = extractTenantErpPassword(tenant);
  const hasPassword = hasTenantErpPassword(tenant);

  const erpApiKey = String(
    tenant.erp_api_key ??
      tenant.erpApiKey ??
      creds.erp_api_key ??
      "",
  ).trim();

  const rawStoredToken =
    tenant.erp_access_token ||
    tenant.erpAccessToken ||
    creds.erp_access_token_enc ||
    creds.erp_access_token ||
    "";
  const erpAccessToken = rawStoredToken
    ? decryptErpPassword(String(rawStoredToken), String(tenant.id || ""))
    : "";

  const erpTokenExpiration = String(
    tenant.erp_token_expiration ||
      tenant.erpTokenExpiration ||
      creds.erp_token_expiration ||
      "",
  ).trim();

  const rawLastProductSync = String(
    tenant.last_product_sync ||
      tenant.lastProductSync ||
      creds.last_product_sync ||
      "",
  ).trim();
  const lastProductSync = rawLastProductSync
    ? (() => {
        const parsed = new Date(rawLastProductSync);
        if (Number.isNaN(parsed.getTime())) return "";
        if (parsed.getTime() > Date.now()) return new Date().toISOString();
        return parsed.toISOString();
      })()
    : "";

  const lastCustomerSync = String(
    tenant.last_customer_sync ||
      tenant.lastCustomerSync ||
      creds.last_customer_sync ||
      "",
  ).trim();

  const ignoreErpPrices = Boolean(
    tenant.ignore_erp_prices ??
      tenant.delivery_settings?.ignore_erp_prices ??
      false,
  );

  return {
    erp_base_url: normalizedBaseUrl || INOVAFARMA_DEFAULT_API_URL,
    erpBaseUrl: normalizedBaseUrl || INOVAFARMA_DEFAULT_API_URL,
    erp_route_id: routeId || INOVAFARMA_DEFAULT_ROUTE_ID,
    erpRouteId: routeId || INOVAFARMA_DEFAULT_ROUTE_ID,
    erp_cnpj: erpCnpj,
    erpCnpj: erpCnpj,
    erp_login: erpLogin,
    erpLogin: erpLogin,
    erp_password: erpPassword,
    has_erp_password: hasPassword,
    erp_api_key: erpApiKey,
    erpApiKey: erpApiKey,
    erp_access_token: erpAccessToken,
    erp_token_expiration: erpTokenExpiration,
    last_product_sync: lastProductSync,
    last_customer_sync: lastCustomerSync,
    ignore_erp_prices: ignoreErpPrices,
  };
}

/**
 * Higieniza o objeto da farmácia antes de enviá-lo ao frontend:
 * - Garante que a senha da API (`erp_password` / `erp_api_password`) e o `erp_access_token` NUNCA sejam expostos em texto plano nas listagens
 * - Preenche todos os metadados estruturados do Inovafarma v1
 */
export function sanitizeTenantErpCredentialsForClient<T extends Record<string, any>>(
  tenant: T,
): T {
  if (!tenant || typeof tenant !== "object") return tenant;
  const copy: any = { ...tenant };
  const cfg = extractTenantErpConfig(tenant);

  copy.erp_base_url = cfg.erp_base_url;
  copy.erpBaseUrl = cfg.erp_base_url;
  copy.erp_url = copy.erp_url || cfg.erp_base_url;
  copy.erpUrl = copy.erpUrl || cfg.erp_base_url;

  copy.erp_route_id = cfg.erp_route_id;
  copy.erpRouteId = cfg.erp_route_id;

  copy.erp_cnpj = cfg.erp_cnpj;
  copy.erpCnpj = cfg.erp_cnpj;

  copy.erp_login = cfg.erp_login;
  copy.erpLogin = cfg.erp_login;
  copy.erp_api_login = cfg.erp_login;
  copy.erpApiLogin = cfg.erp_login;

  copy.has_erp_password = cfg.has_erp_password;
  copy.hasErpPassword = cfg.has_erp_password;
  copy.has_erp_api_password = cfg.has_erp_password;
  copy.hasErpApiPassword = cfg.has_erp_password;

  copy.erp_api_key = cfg.erp_api_key;
  copy.erpApiKey = cfg.erp_api_key;

  copy.has_erp_access_token = Boolean(cfg.erp_access_token);
  copy.hasErpAccessToken = Boolean(cfg.erp_access_token);
  copy.erp_token_expiration = cfg.erp_token_expiration;
  copy.erpTokenExpiration = cfg.erp_token_expiration;

  copy.last_product_sync = cfg.last_product_sync;
  copy.lastProductSync = cfg.last_product_sync;
  copy.last_customer_sync = cfg.last_customer_sync;
  copy.lastCustomerSync = cfg.last_customer_sync;

  // Nunca retorna a senha ou o accessToken em texto plano para o cliente
  delete copy.erp_password;
  delete copy.erpPassword;
  delete copy.erp_api_password;
  delete copy.erpApiPassword;
  delete copy.erp_access_token;
  delete copy.erpAccessToken;

  if (copy.smart_banners && typeof copy.smart_banners === "object") {
    copy.smart_banners = { ...copy.smart_banners };
    if (
      copy.smart_banners._erpCredentials &&
      typeof copy.smart_banners._erpCredentials === "object"
    ) {
      copy.smart_banners._erpCredentials = {
        erp_base_url: cfg.erp_base_url,
        erp_route_id: cfg.erp_route_id,
        erp_cnpj: cfg.erp_cnpj,
        erp_login: cfg.erp_login,
        erp_api_login: cfg.erp_login,
        erp_api_key: cfg.erp_api_key,
        has_erp_password: cfg.has_erp_password,
        has_erp_api_password: cfg.has_erp_password,
        has_erp_access_token: Boolean(cfg.erp_access_token),
        erp_token_expiration: cfg.erp_token_expiration,
        last_product_sync: cfg.last_product_sync,
        last_customer_sync: cfg.last_customer_sync,
        last_seen:
          tenant.smart_banners?._erpCredentials?.last_seen ||
          tenant.agent_last_seen ||
          tenant.last_seen ||
          cfg.last_product_sync ||
          null,
      };
    }
  }

  return copy;
}

/**
 * Normaliza qualquer timestamp para UTC real (`new Date().toISOString()` com sufixo `Z`).
 * Se o valor informado for inválido ou estiver no futuro (`new Date(ts) > new Date()`),
 * retorna imediatamente `new Date().toISOString()`.
 */
export function ensureRealUtcIsoTimestamp(candidate?: string | null): string {
  const now = new Date();
  if (!candidate || !String(candidate).trim()) {
    return now.toISOString();
  }
  let raw = String(candidate).trim();
  if (/^\d{4}-\d{2}-\d{2}\s+\d{2}:\d{2}/.test(raw)) {
    raw = raw.replace(/\s+/, "T");
  }
  if (/^\d{4}-\d{2}-\d{2}T\d{2}:\d{2}/.test(raw) && !/(Z|[+-]\d{2}:?\d{2})$/i.test(raw)) {
    raw = `${raw}Z`;
  }
  const parsed = new Date(raw);
  if (Number.isNaN(parsed.getTime()) || parsed.getTime() > now.getTime()) {
    return now.toISOString();
  }
  return parsed.toISOString();
}

function isTimestampInFuture(candidate?: string | null): boolean {
  if (!candidate || !String(candidate).trim()) return false;
  let raw = String(candidate).trim();
  if (/^\d{4}-\d{2}-\d{2}\s+\d{2}:\d{2}/.test(raw)) {
    raw = raw.replace(/\s+/, "T");
  }
  if (/^\d{4}-\d{2}-\d{2}T\d{2}:\d{2}/.test(raw) && !/(Z|[+-]\d{2}:?\d{2})$/i.test(raw)) {
    raw = `${raw}Z`;
  }
  const parsed = new Date(raw);
  return !Number.isNaN(parsed.getTime()) && parsed.getTime() > Date.now();
}

/**
 * Persiste estado/credenciais do Inovafarma (token em cache de 30 dias, watermarks de sync, etc.)
 * com fallback resiliente em `smart_banners._erpCredentials` caso alguma coluna ainda não exista no banco SQL.
 */
export async function saveTenantInovafarmaState(
  supabaseClient: SupabaseClient,
  tenantId: string,
  stateUpdates: Partial<{
    erp_base_url: string;
    erpBaseUrl: string;
    erp_route_id: string;
    erpRouteId: string;
    erp_cnpj: string;
    erpCnpj: string;
    erp_login: string;
    erpLogin: string;
    erp_password_plain: string;
    erpPassword: string;
    erp_api_key: string;
    erpApiKey: string;
    erp_access_token: string;
    erp_token_expiration: string;
    last_product_sync: string | null;
    last_customer_sync: string | null;
    last_seen: string | null;
    agent_last_seen: string | null;
    last_api_error: string | null;
    last_api_error_at: string | null;
  }>,
): Promise<void> {
  if (!tenantId) return;
  try {
    const nowUtcIso = new Date().toISOString();
    const { data: currentTenant } = await supabaseClient
      .from("tenants")
      .select("*")
      .eq("id", tenantId)
      .maybeSingle();

    const existingBanners =
      currentTenant?.smart_banners && typeof currentTenant.smart_banners === "object"
        ? { ...currentTenant.smart_banners }
        : {};
    const existingCreds =
      existingBanners._erpCredentials && typeof existingBanners._erpCredentials === "object"
        ? { ...existingBanners._erpCredentials }
        : {};

    const topLevelUpdates: Record<string, any> = {};

    const incomingBaseUrl = stateUpdates.erp_base_url ?? stateUpdates.erpBaseUrl;
    const incomingRouteId = stateUpdates.erp_route_id ?? stateUpdates.erpRouteId;
    const incomingCnpj = stateUpdates.erp_cnpj ?? stateUpdates.erpCnpj;
    const incomingLogin = stateUpdates.erp_login ?? stateUpdates.erpLogin;
    const incomingPasswordPlain =
      stateUpdates.erp_password_plain ?? stateUpdates.erpPassword;
    const incomingApiKey = stateUpdates.erp_api_key ?? stateUpdates.erpApiKey;

    if (incomingBaseUrl !== undefined || incomingRouteId !== undefined) {
      const parsed = parseInovafarmaUrlAndRoute(
        incomingBaseUrl ?? existingCreds.erp_base_url ?? currentTenant?.erp_base_url ?? currentTenant?.erp_url,
        incomingRouteId ?? existingCreds.erp_route_id ?? currentTenant?.erp_route_id,
      );
      if (incomingBaseUrl !== undefined) {
        existingCreds.erp_base_url = parsed.origin;
        topLevelUpdates.erp_base_url = parsed.origin;
        topLevelUpdates.erp_url = parsed.origin;
      }
      if (incomingRouteId !== undefined || incomingBaseUrl !== undefined) {
        existingCreds.erp_route_id = parsed.slug;
        topLevelUpdates.erp_route_id = parsed.slug;
      }
    }
    if (incomingCnpj !== undefined) {
      const cleanCnpj = sanitizeCnpj(incomingCnpj);
      existingCreds.erp_cnpj = cleanCnpj;
      topLevelUpdates.erp_cnpj = cleanCnpj;
      // Preserva o CNPJ principal da loja se já existir, permitindo testar com 02433981097173 na homologação sem alterar o CNPJ da farmácia
      if (cleanCnpj.length >= 11 && !currentTenant?.cnpj) {
        topLevelUpdates.cnpj = cleanCnpj;
      }
    }
    if (incomingLogin !== undefined) {
      const cleanLogin = incomingLogin.trim();
      existingCreds.erp_login = cleanLogin;
      existingCreds.erp_api_login = cleanLogin;
      topLevelUpdates.erp_login = cleanLogin;
      topLevelUpdates.erp_api_login = cleanLogin;
    }
    if (
      incomingPasswordPlain !== undefined &&
      incomingPasswordPlain &&
      !isMaskedErpPassword(incomingPasswordPlain)
    ) {
      const encPass = encryptErpPassword(incomingPasswordPlain.trim(), tenantId);
      existingCreds.erp_password_enc = encPass;
      existingCreds.erp_api_password_enc = encPass;
      delete existingCreds.erp_password;
      delete existingCreds.erp_api_password;
      topLevelUpdates.erp_password = encPass;
      topLevelUpdates.erp_api_password = encPass;
    }
    if (incomingApiKey !== undefined) {
      const cleanApiKey = incomingApiKey.trim();
      existingCreds.erp_api_key = cleanApiKey;
      topLevelUpdates.erp_api_key = cleanApiKey;
    }
    if (stateUpdates.erp_access_token !== undefined) {
      const rawTok = stateUpdates.erp_access_token.trim();
      const encTok = rawTok ? encryptErpPassword(rawTok, tenantId) : "";
      existingCreds.erp_access_token_enc = encTok;
      delete existingCreds.erp_access_token;
      topLevelUpdates.erp_access_token = encTok;
    }
    if (stateUpdates.erp_token_expiration !== undefined) {
      existingCreds.erp_token_expiration = stateUpdates.erp_token_expiration;
      topLevelUpdates.erp_token_expiration = stateUpdates.erp_token_expiration || null;
    }

    // Só atualiza last_product_sync quando informado explicitamente; se houver timestamp futuro legado, limpa para null sem fabricar heartbeat falso
    if (stateUpdates.last_product_sync !== undefined) {
      const safeProdSync = stateUpdates.last_product_sync
        ? ensureRealUtcIsoTimestamp(stateUpdates.last_product_sync)
        : null;
      existingCreds.last_product_sync = safeProdSync;
      topLevelUpdates.last_product_sync = safeProdSync;
    } else if (
      isTimestampInFuture(existingCreds.last_product_sync) ||
      isTimestampInFuture(currentTenant?.last_product_sync)
    ) {
      existingCreds.last_product_sync = null;
      topLevelUpdates.last_product_sync = null;
    }

    if (stateUpdates.last_customer_sync !== undefined) {
      const safeCustSync = stateUpdates.last_customer_sync
        ? ensureRealUtcIsoTimestamp(stateUpdates.last_customer_sync)
        : null;
      existingCreds.last_customer_sync = safeCustSync;
      topLevelUpdates.last_customer_sync = safeCustSync;
    }

    // Só atualiza last_seen / agent_last_seen quando informado explicitamente por uma chamada HTTP 200/204 real; nunca fabrica nowUtcIso em salvamentos comuns
    if (
      stateUpdates.last_seen !== undefined ||
      stateUpdates.agent_last_seen !== undefined
    ) {
      const rawSeen = stateUpdates.last_seen ?? stateUpdates.agent_last_seen;
      const seenIso = rawSeen ? ensureRealUtcIsoTimestamp(rawSeen) : null;
      existingCreds.last_seen = seenIso;
      topLevelUpdates.last_seen = seenIso;
      topLevelUpdates.agent_last_seen = seenIso;
    } else if (
      isTimestampInFuture(existingCreds.last_seen) ||
      isTimestampInFuture(currentTenant?.last_seen) ||
      isTimestampInFuture(currentTenant?.agent_last_seen)
    ) {
      existingCreds.last_seen = null;
      topLevelUpdates.last_seen = null;
      topLevelUpdates.agent_last_seen = null;
    }

    if (stateUpdates.last_api_error !== undefined) {
      existingCreds.last_api_error = stateUpdates.last_api_error
        ? String(stateUpdates.last_api_error).slice(0, 400)
        : null;
    }
    if (stateUpdates.last_api_error_at !== undefined) {
      existingCreds.last_api_error_at = stateUpdates.last_api_error_at || null;
    }

    existingCreds.updated_at = nowUtcIso;
    existingBanners._erpCredentials = existingCreds;
    topLevelUpdates.smart_banners = existingBanners;

    const { error } = await supabaseClient
      .from("tenants")
      .update(topLevelUpdates)
      .eq("id", tenantId);

    if (error && (error.code === "42703" || error.message?.includes("does not exist") || error.message?.includes("schema cache"))) {
      const safeFallbackUpdates: Record<string, any> = {
        smart_banners: existingBanners,
      };
      if (topLevelUpdates.erp_url) safeFallbackUpdates.erp_url = topLevelUpdates.erp_url;
      if (topLevelUpdates.cnpj) safeFallbackUpdates.cnpj = topLevelUpdates.cnpj;
      if (topLevelUpdates.last_seen) {
        try {
          await supabaseClient
            .from("tenants")
            .update({
              ...safeFallbackUpdates,
              last_seen: topLevelUpdates.last_seen,
              agent_last_seen: topLevelUpdates.last_seen,
            })
            .eq("id", tenantId);
          return;
        } catch {}
      }
      await supabaseClient
        .from("tenants")
        .update(safeFallbackUpdates)
        .eq("id", tenantId);
    }
  } catch (err) {
    console.warn("[Inovafarma] Aviso ao persistir estado do ERP no tenant:", err);
  }
}

/**
 * Atualiza o sinal de atividade (heartbeat) da loja Inovafarma no banco de dados sempre em UTC real (`new Date().toISOString()`):
 * - Registra `machine_id = "API Cloud (Inovafarma)"` e `last_seen = new Date().toISOString()` na tabela `agent_integrations`
 * - Atualiza `last_seen` / `agent_last_seen` (e opcionalmente `last_product_sync`) na tabela `tenants` e em `smart_banners._erpCredentials`
 */
export async function touchInovafarmaHeartbeat(
  supabaseClient?: SupabaseClient,
  tenantId?: string,
  options?: { lastProductSync?: string },
): Promise<string> {
  const nowIso = new Date().toISOString();
  if (!supabaseClient || !tenantId) return nowIso;
  const cleanTenantId = String(tenantId).trim();
  if (!cleanTenantId) return nowIso;

  try {
    const agentPayload: Record<string, any> = {
      tenant_id: cleanTenantId,
      machine_id: "API Cloud (Inovafarma)",
      last_seen: nowIso,
      is_active: true,
    };

    const { data: updatedRows, error: updateErr } = await supabaseClient
      .from("agent_integrations")
      .update(agentPayload)
      .eq("tenant_id", cleanTenantId)
      .select();

    if (updateErr || !updatedRows || updatedRows.length === 0) {
      const { error: upsertErr } = await supabaseClient
        .from("agent_integrations")
        .upsert(agentPayload, { onConflict: "tenant_id" });
      if (upsertErr) {
        await supabaseClient.from("agent_integrations").insert(agentPayload);
      }
    }
  } catch (e) {
    console.warn("[Inovafarma Heartbeat] Aviso ao atualizar agent_integrations:", e);
  }

  try {
    await saveTenantInovafarmaState(supabaseClient, cleanTenantId, {
      last_seen: nowIso,
      agent_last_seen: nowIso,
      last_api_error: null,
      last_api_error_at: null,
      ...(options?.lastProductSync !== undefined
        ? { last_product_sync: nowIso }
        : {}),
    });
  } catch (e) {
    console.warn("[Inovafarma Heartbeat] Aviso ao atualizar estado no tenant:", e);
  }

  return nowIso;
}

/**
 * Registra falha recente da API Cloud (Inovafarma) em smart_banners._erpCredentials
 * SEM gravar last_seen / heartbeat falso, para o Monitor exibir o erro/offline corretamente.
 */
export async function recordInovafarmaApiError(
  supabaseClient?: SupabaseClient,
  tenantId?: string,
  errorMessage?: string,
): Promise<void> {
  if (!supabaseClient || !tenantId) return;
  const cleanTenantId = String(tenantId).trim();
  if (!cleanTenantId) return;
  try {
    await saveTenantInovafarmaState(supabaseClient, cleanTenantId, {
      last_api_error: String(errorMessage || "Falha de comunicação com a API Inovafarma").slice(0, 400),
      last_api_error_at: new Date().toISOString(),
    });
  } catch (e) {
    console.warn("[Inovafarma Heartbeat] Aviso ao registrar erro de API:", e);
  }
}

/**
 * Constrói e valida os headers obrigatórios para requisições à API do Inovafarma (Portal PS):
 * - Authorization: Bearer <accessToken>
 * - cnpj: <erp_cnpj> (obrigatório nas rotas GET)
 * - ApiKey: <erp_api_key> (se configurado no credenciamento)
 */
export function buildInovafarmaHeaders(
  token: string,
  cnpj: string,
  apiKey?: string,
  options?: { includeCnpjHeader?: boolean },
): Record<string, string> {
  const cleanToken = (token || "").trim();
  if (!cleanToken) {
    throw new Error(
      "Header 'Authorization' (Bearer Token) é obrigatório para comunicar com a API do Inovafarma. Configure o Login/Senha da API ou o Token de Integração da farmácia.",
    );
  }

  const includeCnpj = options?.includeCnpjHeader !== false;
  const cleanCnpj = sanitizeCnpj(cnpj);
  if (includeCnpj && (!cleanCnpj || cleanCnpj.length < 11)) {
    throw new Error(
      "Header 'cnpj' é obrigatório em todas as requisições para a API do Inovafarma. Cadastre um CNPJ válido nas configurações da farmácia.",
    );
  }

  const bearerValue = cleanToken.toLowerCase().startsWith("bearer ")
    ? cleanToken
    : `Bearer ${cleanToken}`;
  const rawTokenValue = cleanToken.replace(/^Bearer\s+/i, "").trim();
  const cleanApiKey = (apiKey || "").trim();

  return {
    Accept: "application/json",
    "Content-Type": "application/json",
    Authorization: bearerValue,
    ...(cleanCnpj
      ? {
          cnpj: cleanCnpj,
          "x-cnpj": cleanCnpj,
        }
      : {}),
    ...(cleanApiKey ? { ApiKey: cleanApiKey } : {}),
    "x-api-key": cleanApiKey || rawTokenValue,
  };
}

/**
 * Verifica se o token salvo em cache (`erp_access_token`) ainda está válido e longe de expirar (margem de 12h)
 */
export function isCachedInovafarmaTokenValid(
  accessToken?: string | null,
  tokenExpiration?: string | null,
): boolean {
  const cleanToken = String(accessToken || "").trim();
  if (!cleanToken) return false;
  const expStr = String(tokenExpiration || "").trim();
  if (!expStr) return false;

  const expTime = new Date(expStr).getTime();
  if (Number.isNaN(expTime)) return false;

  const safetyMarginMs = 12 * 60 * 60 * 1000; // 12 horas antes de expirar
  return Date.now() + safetyMarginMs < expTime;
}

/**
 * Autentica na API do Inovafarma (`POST /api/login`) buscando dinamicamente o login e a senha
 * salvos no cadastro da farmácia específica (`tenant_id`) para gerar o `accessToken` (válido por 30 dias).
 * Reutiliza o token em cache (`erp_access_token`) enquanto estiver válido, a menos que `forceRefresh: true` seja passado.
 */
export async function authenticateInovafarma(params: {
  supabaseClient?: SupabaseClient;
  tenantId?: string;
  baseUrl?: string;
  routeId?: string;
  cnpj?: string;
  login?: string;
  password?: string;
  apiKey?: string;
  forceRefresh?: boolean;
}): Promise<{
  accessToken: string;
  tokenExpiration: string;
  endpointUsed: string;
  fromCache?: boolean;
}> {
  let effectiveLogin = (params.login || "").trim();
  let effectivePassword =
    params.password && !isMaskedErpPassword(params.password)
      ? String(params.password).trim()
      : "";
  let effectiveBaseUrl = (params.baseUrl || "").trim();
  let effectiveRouteId = (params.routeId || "").trim();
  let effectiveCnpj = sanitizeCnpj(params.cnpj || "");
  let effectiveApiKey = (params.apiKey || "").trim();
  let cachedToken = "";
  let cachedExpiration = "";

  if (params.supabaseClient && params.tenantId) {
    const { data: tenantRow, error: tenantErr } = await params.supabaseClient
      .from("tenants")
      .select("*")
      .eq("id", params.tenantId)
      .maybeSingle();

    if (tenantErr) {
      throw new Error(
        `Erro ao consultar credenciais da farmácia (${params.tenantId}): ${tenantErr.message}`,
      );
    }

    if (tenantRow) {
      const cfg = extractTenantErpConfig(tenantRow);
      if (!effectiveLogin) effectiveLogin = cfg.erp_login;
      if (!effectivePassword) effectivePassword = cfg.erp_password;
      if (!effectiveBaseUrl) effectiveBaseUrl = cfg.erp_base_url;
      if (!effectiveRouteId) effectiveRouteId = cfg.erp_route_id;
      if (!effectiveCnpj) effectiveCnpj = cfg.erp_cnpj;
      if (!effectiveApiKey) effectiveApiKey = cfg.erp_api_key;
      cachedToken = cfg.erp_access_token;
      cachedExpiration = cfg.erp_token_expiration;
    }
  }

  // Reutiliza o token salvo durante os 30 dias de validade se não for forçada renovação
  if (
    !params.forceRefresh &&
    !params.password &&
    isCachedInovafarmaTokenValid(cachedToken, cachedExpiration)
  ) {
    return {
      accessToken: cachedToken,
      tokenExpiration: cachedExpiration,
      endpointUsed: "cached_erp_access_token",
      fromCache: true,
    };
  }

  if (!effectiveLogin || !effectivePassword) {
    throw new Error(
      "Credenciais de Login da API e Senha da API não encontradas para esta farmácia. Configure o 'Login da API' e a 'Senha da API' no painel da drogaria.",
    );
  }

  // Extrai SEMPRE apenas a origem (ex: https://integracao.portalps.app) para o POST /api/login,
  // mesmo que o usuário tenha digitado https://integracao.portalps.app/api/v1/homologacao (ou com colchetes),
  // evitando o erro HTTP 405 Method Not Allowed.
  const { origin, slug: parsedSlug, loginUrl } = parseInovafarmaUrlAndRoute(
    effectiveBaseUrl || INOVAFARMA_DEFAULT_API_URL,
    effectiveRouteId || INOVAFARMA_DEFAULT_ROUTE_ID,
  );
  effectiveCnpj = resolveEffectiveInovafarmaCnpj(effectiveCnpj, parsedSlug);

  const candidateUrls: string[] = [loginUrl];
  if (!candidateUrls.includes(`${origin}/api/login`)) {
    candidateUrls.push(`${origin}/api/login`);
  }

  const headers: Record<string, string> = {
    Accept: "application/json",
    "Content-Type": "application/json",
    ...(effectiveCnpj
      ? {
          cnpj: effectiveCnpj,
          "x-cnpj": effectiveCnpj,
        }
      : {}),
    ...(effectiveApiKey ? { ApiKey: effectiveApiKey } : {}),
  };

  const payloadVariants = [
    {
      login: effectiveLogin,
      senha: effectivePassword,
      ...(effectiveCnpj ? { cnpj: effectiveCnpj } : {}),
    },
    {
      usuario: effectiveLogin,
      senha: effectivePassword,
      login: effectiveLogin,
      password: effectivePassword,
      ...(effectiveCnpj ? { cnpj: effectiveCnpj } : {}),
    },
  ];

  const errors: string[] = [];

  for (const endpoint of candidateUrls) {
    for (const bodyPayload of payloadVariants) {
      try {
        const controller = new AbortController();
        const timeoutId = setTimeout(() => controller.abort(), 20000);

        const response = await fetch(endpoint, {
          method: "POST",
          headers,
          body: JSON.stringify(bodyPayload),
          signal: controller.signal,
        });
        clearTimeout(timeoutId);

        const contentType = response.headers.get("content-type") || "";
        if (!response.ok) {
          const errText = await response.text().catch(() => "");
          errors.push(
            `${endpoint} -> HTTP ${response.status}${errText ? ` (${errText.slice(0, 2000)})` : ""}`,
          );
          if (response.status === 401 || response.status === 403) {
            break;
          }
          continue;
        }

        if (contentType.includes("text/html")) {
          errors.push(`${endpoint} -> Retornou HTML em vez de JSON de autenticação`);
          break;
        }

        const data = await response.json().catch(() => null);

        // Verifica regra crítica do Inovafarma: HTTP 200 com { sucesso: false, mensagem: "..." }
        if (
          data &&
          typeof data === "object" &&
          !Array.isArray(data) &&
          (data.sucesso === false || data.Sucesso === false)
        ) {
          const apiMsg =
            data.mensagem || data.Mensagem || data.erro || data.message || "Falha de autenticação no Inovafarma";
          errors.push(`${endpoint} -> ${apiMsg}`);
          break;
        }

        const extractedToken =
          data?.accessToken ||
          data?.access_token ||
          data?.token ||
          data?.bearer ||
          data?.jwt ||
          data?.data?.accessToken ||
          data?.data?.access_token ||
          data?.data?.token ||
          (typeof data === "string" && data.trim().length > 10 ? data.trim() : "");

        if (extractedToken && String(extractedToken).trim()) {
          const cleanAccessToken = String(extractedToken).replace(/^Bearer\s+/i, "").trim();

          // Calcula validade de 30 dias (ou usa data de expiração retornada pela API)
          let expirationIso = new Date(
            Date.now() + INOVAFARMA_TOKEN_VALIDITY_DAYS * 24 * 60 * 60 * 1000,
          ).toISOString();
          const rawExp =
            data?.expiration ||
            data?.expiresAt ||
            data?.dataExpiracao ||
            data?.validade ||
            data?.data?.expiration;
          if (rawExp) {
            const parsedExp = new Date(rawExp);
            if (!Number.isNaN(parsedExp.getTime()) && parsedExp.getTime() > Date.now()) {
              expirationIso = parsedExp.toISOString();
            }
          }

          if (params.supabaseClient && params.tenantId) {
            await saveTenantInovafarmaState(params.supabaseClient, params.tenantId, {
              erp_access_token: cleanAccessToken,
              erp_token_expiration: expirationIso,
            });
            await touchInovafarmaHeartbeat(params.supabaseClient, params.tenantId);
          }

          return {
            accessToken: cleanAccessToken,
            tokenExpiration: expirationIso,
            endpointUsed: endpoint,
            fromCache: false,
          };
        }

        errors.push(`${endpoint} -> Resposta 200 sem campo accessToken/token`);
      } catch (err: any) {
        errors.push(`${endpoint} -> ${err?.message || "Erro de conexão"}`);
        break;
      }
    }
  }

  throw new Error(
    `Falha ao autenticar no Inovafarma (POST /api/login) para gerar o accessToken. Verifique o Login da API e a Senha da API cadastrados. Detalhes: ${errors.slice(0, 2).join(" | ")}`,
  );
}

/**
 * Resolve dinamicamente as credenciais e obtém (ou reutiliza dos 30 dias de validade) o `accessToken`
 * via `POST /api/login` para uma farmácia específica (`tenantId`).
 */
export async function resolveTenantInovafarmaToken(params: {
  supabaseClient: SupabaseClient;
  tenantId: string;
  baseUrlOverride?: string;
  routeIdOverride?: string;
  cnpjOverride?: string;
  tokenOverride?: string;
  loginOverride?: string;
  passwordOverride?: string;
  apiKeyOverride?: string;
  forceRefresh?: boolean;
}): Promise<{
  token: string;
  tokenExpiration?: string;
  cnpj: string;
  baseUrl: string;
  routeId: string;
  apiKey: string;
  authMethod: "api_login" | "cached_token" | "integration_token";
  tenant: any;
}> {
  const { data: tenant, error: tenantError } = await params.supabaseClient
    .from("tenants")
    .select("*")
    .eq("id", params.tenantId)
    .maybeSingle();

  if (tenantError || !tenant) {
    throw new Error(
      `Farmácia não encontrada no banco de dados (${tenantError?.message || params.tenantId}).`,
    );
  }

  const cfg = extractTenantErpConfig(tenant);

  const parsedUrlAndRoute = parseInovafarmaUrlAndRoute(
    params.baseUrlOverride || cfg.erp_base_url || INOVAFARMA_DEFAULT_API_URL,
    params.routeIdOverride || cfg.erp_route_id || INOVAFARMA_DEFAULT_ROUTE_ID,
  );
  const baseUrl = parsedUrlAndRoute.origin;
  const routeId = parsedUrlAndRoute.slug;
  const cnpj = resolveEffectiveInovafarmaCnpj(
    params.cnpjOverride || cfg.erp_cnpj || "",
    routeId,
  );
  const apiKey = (params.apiKeyOverride ?? cfg.erp_api_key ?? "").trim();

  const loginToUse = (params.loginOverride || cfg.erp_login).trim();
  const passwordToUse =
    params.passwordOverride && !isMaskedErpPassword(params.passwordOverride)
      ? String(params.passwordOverride).trim()
      : cfg.erp_password;

  // 1. Reutiliza o token salvo em cache se válido (30 dias) e não for forçada renovação
  if (
    !params.forceRefresh &&
    !params.passwordOverride &&
    isCachedInovafarmaTokenValid(cfg.erp_access_token, cfg.erp_token_expiration)
  ) {
    return {
      token: cfg.erp_access_token,
      tokenExpiration: cfg.erp_token_expiration,
      cnpj,
      baseUrl,
      routeId,
      apiKey,
      authMethod: "cached_token",
      tenant,
    };
  }

  // 2. Autentica em POST /api/login se houver Login e Senha configurados
  if (loginToUse && passwordToUse) {
    const authResult = await authenticateInovafarma({
      supabaseClient: params.supabaseClient,
      tenantId: params.tenantId,
      baseUrl,
      routeId,
      cnpj,
      login: loginToUse,
      password: passwordToUse,
      apiKey,
      forceRefresh: true,
    });
    return {
      token: authResult.accessToken,
      tokenExpiration: authResult.tokenExpiration,
      cnpj,
      baseUrl,
      routeId,
      apiKey,
      authMethod: "api_login",
      tenant,
    };
  }

  // 3. Fallback para token manual / cached token caso Login/Senha não estejam preenchidos
  const fallbackToken = (
    params.tokenOverride ||
    cfg.erp_access_token ||
    tenant.integration_token ||
    ""
  ).trim();

  return {
    token: fallbackToken,
    tokenExpiration: cfg.erp_token_expiration || undefined,
    cnpj,
    baseUrl,
    routeId,
    apiKey,
    authMethod: "integration_token",
    tenant,
  };
}

/**
 * Normaliza e valida os parâmetros de paginação do Inovafarma:
 * - offset: começa obrigatoriamente em 1 (mínimo 1)
 * - limit: máximo de 500 (entre 1 e 500)
 */
export function normalizeInovafarmaPagination(
  offset?: number | string,
  limit?: number | string,
): { offset: number; limit: number } {
  const parsedOffset = Number(offset);
  const parsedLimit = Number(limit);

  const safeOffset =
    Number.isFinite(parsedOffset) && parsedOffset >= INOVAFARMA_MIN_OFFSET
      ? Math.floor(parsedOffset)
      : INOVAFARMA_MIN_OFFSET;

  const safeLimit =
    Number.isFinite(parsedLimit) && parsedLimit >= 1
      ? Math.min(Math.floor(parsedLimit), INOVAFARMA_MAX_LIMIT)
      : INOVAFARMA_MAX_LIMIT;

  return { offset: safeOffset, limit: safeLimit };
}

/**
 * Calcula intervalo padrão de datas AAAA-MM-DD (janela máxima de 31 dias) a partir de um watermark opcional
 */
export function deriveInovafarmaDateRange(
  inicial?: string,
  final?: string,
  watermarkIsoOrDate?: string,
): { inicial: string; final: string } {
  const todayStr = new Date().toISOString().slice(0, 10);
  const endStr = (final || "").trim().slice(0, 10) || todayStr;

  let startStr = (inicial || "").trim().slice(0, 10);
  if (!startStr && watermarkIsoOrDate) {
    const matchDate = String(watermarkIsoOrDate).trim().match(/^(\d{4}-\d{2}-\d{2})/);
    if (matchDate) {
      startStr = matchDate[1];
    }
  }

  if (!startStr) {
    const d = new Date(`${endStr}T00:00:00Z`);
    d.setUTCDate(d.getUTCDate() - 7);
    startStr = d.toISOString().slice(0, 10);
  }

  // Garante janela máxima de 31 dias exigida pelo Inovafarma para não estourar erro
  const startDate = new Date(`${startStr}T00:00:00Z`);
  const endDate = new Date(`${endStr}T00:00:00Z`);
  if (!Number.isNaN(startDate.getTime()) && !Number.isNaN(endDate.getTime())) {
    if (startDate.getTime() > endDate.getTime()) {
      startStr = endStr;
    } else {
      const diffDays = Math.round(
        (endDate.getTime() - startDate.getTime()) / (1000 * 60 * 60 * 24),
      );
      if (diffDays > INOVAFARMA_MAX_DATE_WINDOW_DAYS) {
        const clampedStart = new Date(endDate.getTime());
        clampedStart.setUTCDate(clampedStart.getUTCDate() - INOVAFARMA_MAX_DATE_WINDOW_DAYS);
        startStr = clampedStart.toISOString().slice(0, 10);
      }
    }
  }

  return { inicial: startStr, final: endStr };
}

/**
 * Valida o par de datas obrigatório `inicial` e `final` para `/produtosalterados` e `/clientesalterados`:
 * - Formato estrito AAAA-MM-DD
 * - `inicial` <= `final`
 * - Janela máxima de 31 dias
 */
export function validateInovafarmaDateRange(
  inicial?: string,
  final?: string,
): { inicial: string; final: string; diffDays: number } {
  const startStr = (inicial || "").trim().slice(0, 10);
  const endStr = (final || "").trim().slice(0, 10);

  if (!startStr || !endStr) {
    throw new Error(
      "Os parâmetros de data 'inicial' e 'final' (formato AAAA-MM-DD) são obrigatórios nas rotas /produtosalterados e /clientesalterados para evitar erro de variável escalar @INICIAL.",
    );
  }

  const isoDateRegex = /^\d{4}-\d{2}-\d{2}$/;
  if (!isoDateRegex.test(startStr) || !isoDateRegex.test(endStr)) {
    throw new Error(
      `Formato de data inválido (recebido inicial='${startStr}', final='${endStr}'). Utilize obrigatoriamente o formato AAAA-MM-DD.`,
    );
  }

  const startDate = new Date(`${startStr}T00:00:00Z`);
  const endDate = new Date(`${endStr}T00:00:00Z`);

  if (Number.isNaN(startDate.getTime()) || Number.isNaN(endDate.getTime())) {
    throw new Error(
      "Datas 'inicial' ou 'final' inválidas. Verifique o calendário no formato AAAA-MM-DD.",
    );
  }

  if (startDate.getTime() > endDate.getTime()) {
    throw new Error(
      `A data 'inicial' (${startStr}) não pode ser posterior à data 'final' (${endStr}).`,
    );
  }

  const diffMs = endDate.getTime() - startDate.getTime();
  const diffDays = Math.round(diffMs / (1000 * 60 * 60 * 24));

  if (diffDays > INOVAFARMA_MAX_DATE_WINDOW_DAYS) {
    throw new Error(
      `A janela entre 'inicial' (${startStr}) e 'final' (${endStr}) é de ${diffDays} dias, excedendo o limite máximo de ${INOVAFARMA_MAX_DATE_WINDOW_DAYS} dias permitido pelo Inovafarma.`,
    );
  }

  return { inicial: startStr, final: endStr, diffDays };
}

/**
 * Higieniza códigos EAN/GTIN vindos do Inovafarma / PDV ou planilhas:
 * - Converte notação científica (ex: 7.896094e+12) para string numérica exata
 * - Remove pontos decimais finais (.0) e quaisquer caracteres não numéricos
 */
export function sanitizeInovafarmaEan(raw: unknown): string {
  if (raw === null || raw === undefined) return "";

  if (typeof raw === "number") {
    if (!Number.isFinite(raw) || raw <= 0) return "";
    return Math.round(raw).toLocaleString("fullwide", { useGrouping: false });
  }

  let str = String(raw).trim();
  if (!str) return "";

  const normalizedNumStr = str.replace(",", ".");
  if (/^[+-]?\d+(\.\d+)?[eE][+-]?\d+$/.test(normalizedNumStr)) {
    const parsed = Number(normalizedNumStr);
    if (Number.isFinite(parsed) && parsed > 0) {
      return Math.round(parsed).toLocaleString("fullwide", { useGrouping: false });
    }
  }

  if (/^\d+\.0+$/.test(normalizedNumStr)) {
    str = normalizedNumStr.split(".")[0];
  }

  const digitsOnly = str.replace(/\D+/g, "");
  if (!digitsOnly || /^0+$/.test(digitsOnly)) return "";
  return digitsOnly;
}

/**
 * Converte valores monetários ou de estoque vindos da API do Inovafarma (number ou string pt-BR)
 */
export function parseInovafarmaNumber(raw: unknown, fallback = 0): number {
  if (raw === null || raw === undefined || raw === "") return fallback;
  if (typeof raw === "number") {
    return Number.isFinite(raw) ? raw : fallback;
  }
  const str = String(raw).trim();
  if (!str) return fallback;

  if (str.includes(",") && str.includes(".")) {
    const cleaned = str.replace(/\./g, "").replace(",", ".");
    const parsed = Number(cleaned);
    return Number.isFinite(parsed) ? parsed : fallback;
  }
  if (str.includes(",")) {
    const parsed = Number(str.replace(",", "."));
    return Number.isFinite(parsed) ? parsed : fallback;
  }

  const parsed = Number(str);
  return Number.isFinite(parsed) ? parsed : fallback;
}

/**
 * Normaliza um item bruto retornado pela API Pública de E-commerce v1 do Inovafarma (Portal PS):
 * - Salva obrigatoriamente o `CODIGOPRODUTO` (`internalCode` / `erpProductId`)
 * - Trata `EANADICIONAL` preservando o `CODIGOPRODUTO`
 * - Usa `MENORPRECOVENDA` como preço final de venda (`price`) e `PRECOVENDA` como preço "De" (`originalPrice`) quando maior
 * - Copia `UNIDADEMEDIDA` (2 ou 3 caracteres: `UN`, `CX`, etc.)
 */
/**
 * Busca um campo em um objeto de forma case-insensitive (suportando UPPERCASE, PascalCase, camelCase e snake_case)
 */
function getProductFieldCI(raw: Record<string, any>, candidateNames: string[]): any {
  for (const name of candidateNames) {
    if (raw[name] !== undefined && raw[name] !== null && raw[name] !== "") {
      return raw[name];
    }
  }
  const lowerMap = new Map<string, any>();
  for (const [k, v] of Object.entries(raw)) {
    if (v !== undefined && v !== null && v !== "") {
      lowerMap.set(k.toLowerCase().replace(/[^a-z0-9]/g, ""), v);
    }
  }
  for (const name of candidateNames) {
    const cleanKey = name.toLowerCase().replace(/[^a-z0-9]/g, "");
    if (lowerMap.has(cleanKey)) {
      return lowerMap.get(cleanKey);
    }
  }
  return undefined;
}

export interface ProductPriceDivisorRule {
  id?: string;
  tenant_id?: string | null;
  internal_code?: string | null;
  barcode?: string | null;
  name_pattern?: string | null;
  divisor: number;
  min_raw_price?: number | null;
  active?: boolean;
}

/**
 * Verifica se o produto é vendido em unidade avulsa / frasco unitário (e não como caixa fechada/fardo/atacado).
 */
export function isSingleUnitRetailProduct(
  name: string,
  unitOrPresentation?: string | null,
): boolean {
  const normName = String(name || "")
    .toUpperCase()
    .normalize("NFD")
    .replace(/[\u0300-\u036f]/g, "");
  const normUnit = String(unitOrPresentation || "")
    .toUpperCase()
    .normalize("NFD")
    .replace(/[\u0300-\u036f]/g, "")
    .trim();

  // Se o próprio nome do produto indicar claramente que é um fardo/caixa com 12 unidades, não é avulso
  if (
    /\b(CX|CAIXA|FARDO|DISPLAY|PACK|KIT)\s*(C\/|COM\s*)?(12|012)\b/.test(normName) ||
    /\bC\s*\/\s*12\s*(UN|UND|FR|UNID)\b/.test(normName)
  ) {
    return false;
  }

  // Unidades típicas de frasco/item unitário
  const singleUnits = new Set([
    "UN",
    "UND",
    "UNI",
    "UNID",
    "UNIDADE",
    "FR",
    "FRS",
    "FRASCO",
    "RL",
    "ROL",
    "AE",
    "AER",
    "AEROSSOL",
    "TB",
    "TUB",
    "BS",
    "BIS",
    "PT",
    "POT",
    "LT",
    "LAT",
    "PC",
    "PCA",
  ]);

  if (!normUnit || singleUnits.has(normUnit)) {
    return true;
  }

  // Se no nome do produto constar volume/peso de frasco individual (ex: 150ML, 50ML, 90G, AER, ROLL ON)
  if (/\b(\d+\s*(ML|G|GR|MG)|AER|AEROSSOL|ROLL\s*ON|ROLLON|SPRAY|CREME|LOCAO|FRASCO)\b/.test(normName)) {
    return true;
  }

  return false;
}

/**
 * Determina o divisor de correção de preço (ex: 12) quando:
 * 1. Há regra configurada para o produto/tenant (por código interno, EAN ou padrão de nome/marca)
 * 2. O payload traz `divisor_preco` / `price_divisor` explícito
 * 3. O payload traz `fracao` / `qtd_embalagem` = 12 (ou > 1) mas a unidade de venda é frasco unitário
 * 4. Regra nativa para desodorantes Dryon (cadastrados com fração 12 no Inovafarma onde a View envia preço multiplicado)
 */
export function resolveProductPriceDivisor(params: {
  internalCode?: string | null;
  barcode?: string | null;
  name?: string | null;
  manufacturer?: string | null;
  unit?: string | null;
  presentation?: string | null;
  rawFraction?: number | null;
  explicitDivisor?: number | null;
  rawPriceBruto?: number | null;
  rawPrecoLiquido?: number | null;
  customRules?: ProductPriceDivisorRule[];
}): number {
  const internalCode = String(params.internalCode || "").trim();
  const barcode = String(params.barcode || "").trim();
  const name = String(params.name || "").trim();
  const manufacturer = String(params.manufacturer || "").trim();
  const normName = `${name} ${manufacturer}`
    .toLowerCase()
    .normalize("NFD")
    .replace(/[\u0300-\u036f]/g, "");

  const referencePrice = Math.max(
    Number(params.rawPriceBruto) || 0,
    Number(params.rawPrecoLiquido) || 0,
  );

  // 1. Divisor explícito enviado diretamente no payload
  if (
    params.explicitDivisor &&
    Number.isFinite(params.explicitDivisor) &&
    params.explicitDivisor > 1
  ) {
    return Number(params.explicitDivisor);
  }

  // 2. Regras customizadas do tenant ou globais (vindas do banco/configuração)
  if (Array.isArray(params.customRules) && params.customRules.length > 0) {
    for (const rule of params.customRules) {
      if (rule.active === false) continue;
      const divisor = Number(rule.divisor);
      if (!Number.isFinite(divisor) || divisor <= 1) continue;

      const minPrice = Number(rule.min_raw_price) || 0;
      if (minPrice > 0 && referencePrice > 0 && referencePrice < minPrice) {
        continue;
      }

      const ruleCode = String(rule.internal_code || "").trim();
      const ruleBarcode = String(rule.barcode || "").trim();
      const rulePattern = String(rule.name_pattern || "")
        .trim()
        .toLowerCase()
        .normalize("NFD")
        .replace(/[\u0300-\u036f]/g, "");

      if (ruleCode && internalCode && ruleCode === internalCode) {
        return divisor;
      }
      if (ruleBarcode && barcode && ruleBarcode === barcode) {
        return divisor;
      }
      if (rulePattern && normName.includes(rulePattern)) {
        return divisor;
      }
    }
  }

  const fraction = Number(params.rawFraction) || 0;
  const isSingleUnit = isSingleUnitRetailProduct(
    name,
    params.unit || params.presentation,
  );

  // 3. Regra específica para linha Dryon (com fração 12 no ERP):
  // Se vier com fração > 1 usa a fração; se a View não expuser a coluna de fração mas o preço bruto/líquido vier multiplicado (>= R$ 45,00 para 1 frasco), divide por 12.
  if (/\bdryon\b/i.test(normName) && isSingleUnit) {
    if (fraction > 1) {
      return fraction;
    }
    if (referencePrice >= 45) {
      return 12;
    }
  }

  // 4. Regra geral de Fração no payload: se a fração enviada for 12 (ou > 1) mas a unidade for de frasco unitário avulso
  if (fraction > 1 && isSingleUnit) {
    if (fraction === 12) {
      return 12;
    }
    // Para outras frações de caixa de embarque (ex: 6, 12, 24) em itens de perfumaria/desodorante/frasco unitário cujo preço esteja multiplicado
    if (
      (fraction === 6 || fraction === 24 || fraction === 10) &&
      referencePrice >= fraction * 8
    ) {
      return fraction;
    }
  }

  return 1;
}

/**
 * Normaliza um item bruto retornado pela API Pública de E-commerce v1 do Inovafarma (Portal PS):
 * - Salva obrigatoriamente o `CODIGOPRODUTO` (`internalCode` / `erpProductId`)
 * - Trata `EANADICIONAL` preservando o `CODIGOPRODUTO`
 * - Usa `MENORPRECOVENDA` como preço final de venda (`price`) e `PRECOVENDA` como preço "De" (`originalPrice`) quando maior
 * - Copia `UNIDADEMEDIDA` (2 ou 3 caracteres: `UN`, `CX`, etc.)
 */
export function normalizeInovafarmaProduct(
  raw: InovafarmaRawProduct | Record<string, any>,
  tenantId?: string,
  customPriceRules?: ProductPriceDivisorRule[],
): NormalizedInovafarmaProduct | null {
  if (!raw || typeof raw !== "object") return null;

  const rawEan =
    getProductFieldCI(raw as any, [
      "codigo_barras",
      "EAN",
      "ean",
      "gtin",
      "CodigoBarras",
      "CODIGOBARRAS",
      "codigoBarras",
      "COD_BARRAS",
      "cod_barras",
      "codBarras",
      "BARRAS",
      "barras",
      "barcode",
      "ean13",
    ]) ?? "";

  const rawCodigoProduto =
    getProductFieldCI(raw as any, [
      "codigo",
      "cod_produto",
      "Id_do_produto",
      "id_do_produto",
      "SKU",
      "sku",
      "Id_do_Sku",
      "id_do_sku",
      "CodigoProduto",
      "CODIGOPRODUTO",
      "codigoProduto",
      "codigo_produto",
      "CODIGO",
      "ID_PRODUTO",
      "id_produto",
      "idProduto",
      "id",
      "codProduto",
      "codigoInterno",
      "codigo_interno",
      "internal_code",
      "internalCode",
    ]) ?? "";

  const rawEanAdicional =
    getProductFieldCI(raw as any, [
      "EANADICIONAL",
      "EanAdicional",
      "eanAdicional",
      "ean_adicional",
    ]) ?? null;

  const additionalEans: string[] = [];
  if (Array.isArray(rawEanAdicional)) {
    for (const item of rawEanAdicional) {
      const cleaned = sanitizeInovafarmaEan(item);
      if (cleaned && !additionalEans.includes(cleaned)) {
        additionalEans.push(cleaned);
      }
    }
  } else if (rawEanAdicional !== null && rawEanAdicional !== undefined) {
    const parts = String(rawEanAdicional).split(/[;,|\s]+/);
    for (const part of parts) {
      const cleaned = sanitizeInovafarmaEan(part);
      if (cleaned && !additionalEans.includes(cleaned)) {
        additionalEans.push(cleaned);
      }
    }
  }

  const primaryBarcode = sanitizeInovafarmaEan(rawEan) || additionalEans[0] || "";
  const erpProductId = String(rawCodigoProduto ?? "").trim();
  const internalCode = erpProductId || primaryBarcode;

  if (!primaryBarcode && !internalCode) {
    return null;
  }

  const rawApresentacao = String(
    getProductFieldCI(raw as any, [
      "APRESENTACAO",
      "Apresentacao",
      "apresentacao",
      "presentation",
      "embalagem",
    ]) ?? "",
  ).trim();

  const rawDescricaoField = String(
    getProductFieldCI(raw as any, [
      "Descricao",
      "apresentacao",
      "description",
      "descricao_longa",
      "detalhes",
      "APRESENTACAO",
      "Apresentacao",
    ]) ?? "",
  ).trim();

  const rawName =
    getProductFieldCI(raw as any, [
      "descricao_produto",
      "nome",
      "Nome_do_Produto",
      "nome_do_produto",
      "Nome_do_Sku",
      "nome_do_sku",
      "NomeProduto",
      "NOMEPRODUTO",
      "nomeProduto",
      "DESCRICAO",
      "Descricao",
      "descricao",
      "NOME",
      "Nome",
      "PRODUTO",
      "Produto",
      "produto",
      "descricaoProduto",
      "name",
      "title",
      "APRESENTACAO",
      "apresentacao",
    ]) ?? "";

  const name = String(rawName ?? "").trim();
  const finalName = name || `Produto (${primaryBarcode || internalCode})`;

  const unitMeasure = normalizeUnidadeMedida(
    getProductFieldCI(raw as any, [
      "UNIDADEMEDIDA",
      "UnidadeMedida",
      "unidadeMedida",
      "unidade_medida",
      "unidade",
      "APRESENTACAO",
      "apresentacao",
    ]) ?? "UN",
  );

  const rawPrecoBruto = getProductFieldCI(raw as any, [
    "preco",
    "preco_venda",
    "Preco_Bruto",
    "preco_bruto",
    "PrecoBruto",
    "PRECO_BRUTO",
    "PrecoVenda",
    "PRECOVENDA",
    "PRECO_VENDA",
    "precoVenda",
    "PRECO",
    "VALOR",
    "valor",
    "valorVenda",
    "price",
    "salePrice",
  ]);

  const rawPrecoLiquido = getProductFieldCI(raw as any, [
    "Preco_Liquido",
    "preco_liquido",
    "PrecoLiquido",
    "PRECO_LIQUIDO",
    "PRECO_LIQUido",
  ]);

  const rawMenorPrecoVenda = getProductFieldCI(raw as any, [
    "MENORPRECOVENDA",
    "MenorPrecoVenda",
    "menorPrecoVenda",
    "menor_preco_venda",
  ]);

  const rawPrecoOriginal = getProductFieldCI(raw as any, [
    "preco_original",
    "Preco_Original",
    "PRECO_ORIGINAL",
    "PrecoOriginal",
    "precoOriginal",
    "original_price",
    "originalPrice",
    "pmc",
    "PMC",
    "preco_pmc",
    "PRECO_PMC",
    "preco_tabela",
    "Preco_Tabela",
    "PRECO_TABELA",
    "preco_de",
    "valor_original",
  ]);

  const rawPromo = getProductFieldCI(raw as any, [
    "preco_promocional",
    "Preco_Liquido",
    "preco_liquido",
    "PrecoLiquido",
    "PrecoPromocao",
    "PRECOPROMOCAO",
    "PRECO_PROMOCAO",
    "preco_promocao",
    "precoPromocao",
    "PRECO_DESCONTO",
    "preco_desconto",
    "precoDesconto",
    "PRECO_LIQUido",
    "PRECO_LIQUIDO",
    "VL_PROMOCAO",
    "vl_promocao",
    "vlPromocao",
    "PRECOPROMOCIONAL",
    "PrecoPromocional",
    "precoPromocional",
    "PRECOVITRINE",
    "PrecoVitrine",
    "precoVitrine",
    "valorPromocao",
    "precoOferta",
    "promotionalPrice",
    "promotional_price",
  ]);

  const rawCost = getProductFieldCI(raw as any, [
    "PRECOCUSTO",
    "PrecoCusto",
    "precoCusto",
    "preco_custo",
    "valorCusto",
    "custo",
    "costPrice",
  ]);

  const rawStock = getProductFieldCI(raw as any, [
    "estoque",
    "Quantidade_do_estoque",
    "quantidade_do_estoque",
    "EstoqueAtual",
    "ESTOQUEATUAL",
    "estoque_atual",
    "estoqueAtual",
    "SALDO_ESTOQUE",
    "SALDOESTOQUE",
    "SaldoEstoque",
    "saldo_estoque",
    "saldoEstoque",
    "ESTOQUE",
    "Estoque",
    "QTD_ESTOQUE",
    "qtd_estoque",
    "qtdEstoque",
    "QUANTIDADE",
    "Quantidade",
    "quantidade",
    "saldo",
    "stock",
    "qty",
  ]);

  const rawFractionField = getProductFieldCI(raw as any, [
    "fracao",
    "Fracao",
    "FRACAO",
    "qtd_embalagem",
    "Qtd_Embalagem",
    "QTD_EMBALAGEM",
    "quantidade_embalagem",
    "Quantidade_Embalagem",
    "fator_conversao",
    "Fator_Conversao",
    "multiplo",
    "Multiplo",
    "embalagem_venda",
  ]);
  const rawExplicitDivisor = getProductFieldCI(raw as any, [
    "divisor_preco",
    "price_divisor",
    "divisorPreco",
    "priceDivisor",
  ]);

  let precoBrutoVal = Math.max(0, roundCurrency(parseInovafarmaNumber(rawPrecoBruto, 0)));
  let precoLiquidoVal = Math.max(0, roundCurrency(parseInovafarmaNumber(rawPrecoLiquido, 0)));
  let menorPrecoVal = Math.max(0, roundCurrency(parseInovafarmaNumber(rawMenorPrecoVenda, 0)));
  let precoOriginalVal = Math.max(0, roundCurrency(parseInovafarmaNumber(rawPrecoOriginal, 0)));
  let promoExplicitVal = parseInovafarmaNumber(rawPromo, -1);
  const costPriceVal = parseInovafarmaNumber(rawCost, -1);
  let costPrice = costPriceVal >= 0 ? roundCurrency(costPriceVal) : null;

  const priceDivisor = resolveProductPriceDivisor({
    internalCode,
    barcode: primaryBarcode,
    name: finalName,
    unit: unitMeasure,
    presentation: rawApresentacao,
    rawFraction: parseInovafarmaNumber(rawFractionField, 0),
    explicitDivisor: parseInovafarmaNumber(rawExplicitDivisor, 0),
    rawPriceBruto: precoBrutoVal > 0 ? precoBrutoVal : precoOriginalVal,
    rawPrecoLiquido: precoLiquidoVal > 0 ? precoLiquidoVal : menorPrecoVal,
    customRules: customPriceRules,
  });

  if (priceDivisor > 1) {
    if (precoBrutoVal > 0) precoBrutoVal = roundCurrency(precoBrutoVal / priceDivisor);
    if (precoLiquidoVal > 0) precoLiquidoVal = roundCurrency(precoLiquidoVal / priceDivisor);
    if (menorPrecoVal > 0) menorPrecoVal = roundCurrency(menorPrecoVal / priceDivisor);
    if (precoOriginalVal > 0) precoOriginalVal = roundCurrency(precoOriginalVal / priceDivisor);
    if (promoExplicitVal > 0) promoExplicitVal = roundCurrency(promoExplicitVal / priceDivisor);
    if (costPrice !== null && costPrice > 0) costPrice = roundCurrency(costPrice / priceDivisor);
  }

  // Fallback inteligente de preço: se preco_venda / Preco_Bruto vier <= 0, usa Preco_Liquido, MENORPRECOVENDA ou preco_original (PMC)
  const precoVendaVal =
    precoBrutoVal > 0
      ? precoBrutoVal
      : precoLiquidoVal > 0
        ? precoLiquidoVal
        : menorPrecoVal > 0
          ? menorPrecoVal
          : precoOriginalVal;

  // Regra Inovafarma v1 / Catalogo:
  // - Quando MENORPRECOVENDA é informado (API Portal PS), usa MENORPRECOVENDA como preço final e PRECOVENDA como originalPrice
  // - Quando Preco_Liquido / preco_promocional > 0 e < Preco_Bruto, define promotionalPrice
  let finalSellingPrice = menorPrecoVal > 0 ? menorPrecoVal : precoVendaVal;
  let originalCompareAtPrice: number | null = precoOriginalVal > 0 ? precoOriginalVal : null;
  let promotionalPrice: number | null = null;

  if (menorPrecoVal > 0 && precoVendaVal > menorPrecoVal) {
    finalSellingPrice = menorPrecoVal;
    originalCompareAtPrice = precoVendaVal;
    promotionalPrice = roundCurrency(menorPrecoVal);
  } else if (promoExplicitVal > 0 && precoVendaVal > promoExplicitVal) {
    finalSellingPrice = roundCurrency(promoExplicitVal);
    originalCompareAtPrice = precoVendaVal;
    promotionalPrice = roundCurrency(promoExplicitVal);
  } else if (precoLiquidoVal > 0 && precoBrutoVal > precoLiquidoVal) {
    finalSellingPrice = roundCurrency(precoLiquidoVal);
    originalCompareAtPrice = precoBrutoVal;
    promotionalPrice = roundCurrency(precoLiquidoVal);
  } else if (promoExplicitVal > 0 && finalSellingPrice <= 0) {
    finalSellingPrice = roundCurrency(promoExplicitVal);
    promotionalPrice = roundCurrency(promoExplicitVal);
  } else if (finalSellingPrice <= 0 && precoOriginalVal > 0) {
    finalSellingPrice = precoOriginalVal;
  }

  if (finalSellingPrice <= 0 && costPrice !== null && costPrice > 0) {
    finalSellingPrice = roundCurrency(costPrice * 1.5);
  }

  const stock = Math.max(0, Math.floor(parseInovafarmaNumber(rawStock, 0)));

  const manufacturer = String(
    getProductFieldCI(raw as any, [
      "fabricante",
      "laboratorio",
      "Marca",
      "marca",
      "NomeFabricante",
      "NOMEFABRICANTE",
      "NOME_FABRICANTE",
      "nome_fabricante",
      "nomeFabricante",
      "FABRICANTE",
      "Fabricante",
      "LABORATORIO",
      "Laboratorio",
      "MARCA",
      "manufacturer",
    ]) ?? "",
  ).trim();

  const activeIngredient = String(
    getProductFieldCI(raw as any, [
      "PRINCIPIOATIVO",
      "PrincipioAtivo",
      "principioAtivo",
      "principio_ativo",
      "substancia",
      "active_principle",
      "activePrinciple",
    ]) ?? "",
  ).trim();

  // Classificação / Genérico / Receita (Classificacao, TIPO, GENERICO, LISTA_PBM, PSICOTROPICO, RETENCAO_RECEITA)
  const rawClassificacao = String(
    getProductFieldCI(raw as any, [
      "Classificacao",
      "CLASSIFICACAO",
      "classificacao",
      "TIPO",
      "Tipo",
      "tipo",
      "tipo_produto",
      "drug_type",
      "drugType",
    ]) ?? "",
  ).trim();

  const rawGenerico = getProductFieldCI(raw as any, [
    "GENERICO",
    "Generico",
    "generico",
    "eh_generico",
    "is_generic",
  ]);

  const rawListaPbm = String(
    getProductFieldCI(raw as any, [
      "LISTA_PBM",
      "ListaPbm",
      "lista_pbm",
      "listaPbm",
      "PBM",
      "pbm",
    ]) ?? "",
  ).trim();

  const rawPsicotropico = getProductFieldCI(raw as any, [
    "PSICOTROPICO",
    "Psicotropico",
    "psicotropico",
    "CONTROLADO",
    "controlado",
    "portaria_344",
  ]);

  const rawRetencaoReceita = getProductFieldCI(raw as any, [
    "RETENCAO_RECEITA",
    "RetencaoReceita",
    "retencao_receita",
    "retencaoReceita",
    "RECEITA",
    "exige_receita",
    "requires_prescription",
  ]);

  const isTruthyErpFlag = (val: unknown): boolean => {
    if (val === true || val === 1) return true;
    if (val === false || val === 0 || val === null || val === undefined) return false;
    const s = String(val)
      .trim()
      .toLowerCase()
      .normalize("NFD")
      .replace(/[\u0300-\u036f]/g, "");
    return (
      s === "1" ||
      s === "s" ||
      s === "sim" ||
      s === "true" ||
      s === "y" ||
      s === "yes" ||
      s === "ativo" ||
      s === "g" ||
      s === "generico"
    );
  };

  const normClass = rawClassificacao
    .toLowerCase()
    .normalize("NFD")
    .replace(/[\u0300-\u036f]/g, "");

  let drugType: string | undefined;
  if (
    isTruthyErpFlag(rawGenerico) ||
    normClass.includes("generico") ||
    normClass === "g"
  ) {
    drugType = "Genérico";
  } else if (normClass.includes("similar") || normClass === "s") {
    drugType = "Similar";
  } else if (
    normClass.includes("referencia") ||
    normClass.includes("etico") ||
    normClass === "r"
  ) {
    drugType = "Referência";
  } else if (rawClassificacao) {
    drugType = rawClassificacao;
  }

  const requiresPrescription =
    isTruthyErpFlag(rawPsicotropico) ||
    isTruthyErpFlag(rawRetencaoReceita) ||
    normClass.includes("psicotropico") ||
    normClass.includes("controlado") ||
    normClass.includes("retencao") ||
    normClass.includes("tarja preta") ||
    normClass.includes("antimicrobiano") ||
    normClass.includes("antibiotico");

  // Extrai todas as propriedades possíveis enviadas pelo ERP para indicar grupo, seção, departamento ou categoria
  const erpCategoryCandidateKeys = [
    "NomeGrupo",
    "NOMEGRUPO",
    "nomeGrupo",
    "nome_grupo",
    "GRUPO",
    "grupo",
    "SECAO",
    "secao",
    "DEPARTAMENTO",
    "departamento",
    "CATEGORIA",
    "categoria",
    "SUBGRUPO",
    "subgrupo",
    "grupoProduto",
    "family",
    "subgrupo",
    "NOMEGRUPO",
    "NomeGrupo",
    "nome_grupo",
    "GRUPOPRODUTO",
    "GrupoProduto",
    "grupo_produto",
    "NOMESECAO",
    "NomeSecao",
    "nomeSecao",
    "nome_secao",
    "NOMEDEPARTAMENTO",
    "NomeDepartamento",
    "nomeDepartamento",
    "NOMESUBGRUPO",
    "NomeSubgrupo",
    "nomeSubgrupo",
    "GRUPO",
    "Grupo",
    "SECAO",
    "Secao",
    "DEPARTAMENTO",
    "Departamento",
    "CATEGORIA",
    "Categoria",
    "SUBGRUPO",
    "Subgrupo",
    "FAMILIA",
    "Familia",
    "familia",
    "FAMILY",
    "category",
    "department",
    "section",
  ];

  const isGenericErpCategory = (val: string): boolean => {
    const clean = val
      .toLowerCase()
      .normalize("NFD")
      .replace(/[\u0300-\u036f]/g, "")
      .trim();
    return (
      !clean ||
      clean === "geral" ||
      clean === "outros" ||
      clean === "outro" ||
      clean === "diversos" ||
      clean === "sem grupo" ||
      clean === "sem secao" ||
      clean === "sem categoria" ||
      clean === "padrao" ||
      clean === "nao informado" ||
      clean === "n/a" ||
      clean === "null" ||
      clean === "undefined" ||
      /^\d+$/.test(clean)
    );
  };

  let erpProvidedCategory = "";
  for (const key of erpCategoryCandidateKeys) {
    const val = getProductFieldCI(raw as any, [key]);
    if (val !== undefined && val !== null) {
      const strVal = String(val).trim();
      if (strVal && !isGenericErpCategory(strVal)) {
        erpProvidedCategory = strVal;
        break;
      }
    }
  }

  // Heurística inteligente baseada no nome do produto caso o ERP não envie grupo/categoria (ou envie vazio/genérico)
  const inferCategoryByHeuristic = (
    productName: string,
    activePrinciple: string,
  ): string => {
    const norm = `${productName} ${activePrinciple}`
      .toLowerCase()
      .normalize("NFD")
      .replace(/[\u0300-\u036f]/g, "")
      .replace(/[^a-z0-9\s-]/g, " ")
      .replace(/\s+/g, " ")
      .trim();

    const hasAny = (keywords: string[]): boolean =>
      keywords.some((kw) => {
        const cleanKw = kw
          .toLowerCase()
          .normalize("NFD")
          .replace(/[\u0300-\u036f]/g, "")
          .trim();
        if (!cleanKw) return false;
        const regex = new RegExp(`(^|\\s)${cleanKw}(\\s|$)`, "i");
        return regex.test(norm) || norm.includes(cleanKw);
      });

    // 1. Higiene Pessoal, Bucal, Sabonetes, Desodorantes, Absorventes e Fraldas
    if (
      hasAny([
        "fralda",
        "huggies",
        "pampers",
        "babysec",
        "personal baby",
        "pompom",
        "mamadeira",
        "chupeta",
        "mordedor",
        "lenco umedecido",
        "toalha umedecida",
        "sabonete",
        "desodorante",
        "antitranspirante",
        "roll on",
        "roll-on",
        "rexona",
        "dove",
        "nivea",
        "above",
        "monange",
        "suave",
        "herbissimo",
        "old spice",
        "axe",
        "protex",
        "lux",
        "palmolive",
        "phebo",
        "granado",
        "colgate",
        "oral-b",
        "oral b",
        "sorriso",
        "closeup",
        "close up",
        "sensodyne",
        "parodontax",
        "elmex",
        "curaprox",
        "listerine",
        "corega",
        "creme dental",
        "gel dental",
        "pasta de dente",
        "escova dental",
        "escova de dente",
        "fio dental",
        "fita dental",
        "enxaguante bucal",
        "antisseptico bucal",
        "absorvente",
        "intimus",
        "sempre livre",
        "kotex",
        "sym",
        "carefree",
        "protetor diario",
        "sabonete intimo",
        "dermacyd",
        "lucretin",
        "cotonete",
        "hastes flexiveis",
        "algodao",
        "papel higienico",
        "lenco de papel",
        "prestobarba",
        "gillette",
        "mach3",
        "aparelho de barbear",
        "lamina de barbear",
        "plenitud",
        "bigfral",
        "cotidian",
        "tena",
      ])
    ) {
      return "Higiene";
    }

    // 2. Perfumaria, Cabelos, Dermocosméticos, Beleza e Cuidados com a Pele
    if (
      hasAny([
        "shampoo",
        "condicionador",
        "mascara capilar",
        "creme de pentear",
        "creme para pentear",
        "leave in",
        "leave-in",
        "oleo capilar",
        "reparador de pontas",
        "tonico capilar",
        "tintura",
        "coloracao",
        "tonalizante",
        "descolorante",
        "agua oxigenada cremosa",
        "elseve",
        "pantene",
        "seda",
        "tresemme",
        "clear anticaspa",
        "head shoulders",
        "salon line",
        "skala",
        "novex",
        "garnier",
        "koleston",
        "biocolor",
        "cor ton",
        "imedia",
        "esmalte",
        "acetona",
        "removedor de esmalte",
        "risque",
        "impala",
        "colorama",
        "dailus",
        "alicate de unha",
        "lixa de unha",
        "cuticula",
        "protetor solar",
        "bloqueador solar",
        "fps",
        "sundown",
        "anthelios",
        "minesol",
        "episol",
        "anasol",
        "isdin",
        "vichy",
        "la roche",
        "laroche",
        "cerave",
        "cetaphil",
        "neutrogena",
        "bioderma",
        "avene",
        "mantecorp",
        "principia",
        "sallve",
        "cicatricure",
        "asepxia",
        "agua micelar",
        "hidratante",
        "locao corporal",
        "locao hidratante",
        "creme corporal",
        "creme facial",
        "oleo corporal",
        "paixao",
        "antirrugas",
        "anti-idade",
        "acido hialuronico",
        "retinol",
        "serum",
        "perfume",
        "colonia",
        "deo colonia",
        "body splash",
        "eau de parfum",
        "eau de toilette",
        "maquiagem",
        "batom",
        "rimel",
        "mascara de cilios",
        "base facial",
        "corretivo",
        "po compacto",
        "blush",
        "delineador",
        "gloss",
        "manteiga de cacau",
        "hidratante labial",
        "depilatorio",
        "veet",
        "depil bella",
        "espuma de barbear",
        "pos barba",
        "bozzano",
        "escova de cabelo",
        "pente",
        "pinca",
        "touca",
      ])
    ) {
      return "Perfumaria";
    }

    // 3. Vitaminas e Suplementos
    if (
      hasAny([
        "vitamina",
        "polivitaminico",
        "multivitaminico",
        "lavitan",
        "centrum",
        "pharmaton",
        "supradyn",
        "targifor",
        "suplemento",
        "whey",
        "creatina",
        "bcaa",
        "glutamina",
        "colageno",
        "omega 3",
        "melatonina",
        "propolis",
        "coenzima q10",
        "biotina",
      ]) &&
      !hasAny(["dipirona", "paracetamol", "amoxicilina", "losartana", "omeprazol"])
    ) {
      return "Suplementos";
    }

    // 4. Primeiros Socorros, Ortopedia e Aparelhos
    if (
      hasAny([
        "curativo",
        "band-aid",
        "band aid",
        "esparadrapo",
        "micropore",
        "gaze",
        "atadura",
        "merthiolate",
        "alcool 70",
        "aparelho de pressao",
        "termometro",
        "nebulizador",
        "inalador",
        "oximetro",
        "glicosimetro",
        "tiras reagentes",
        "lanceta",
        "joelheira",
        "tornozeleira",
        "munhequeira",
        "tipoia",
        "cinta lombar",
        "meia de compressao",
        "preservativo",
        "camisinha",
        "jontex",
        "prudence",
        "blowtex",
        "olla",
        "lubrificante",
        "teste de gravidez",
        "clearblue",
        "seringa",
        "agulha",
      ])
    ) {
      return "Primeiros Socorros";
    }

    // 5. Conveniência
    if (
      hasAny([
        "bala",
        "chiclete",
        "halls",
        "trident",
        "mentos",
        "tic tac",
        "chocolate",
        "bombom",
        "barra de cereal",
        "refrigerante",
        "energetico",
        "red bull",
        "monster",
        "agua mineral",
        "pilha",
        "bateria",
        "adocante",
        "zero cal",
        "repelente",
        "exposis",
      ])
    ) {
      return "Conveniência";
    }

    return "Medicamentos";
  };

  const category =
    erpProvidedCategory || inferCategoryByHeuristic(finalName, activeIngredient);

  const updatedAtErp = String(
    getProductFieldCI(raw as any, [
      "DATAATUALIZACAOPRODUTO",
      "DataAtualizacaoProduto",
      "dataAtualizacaoProduto",
      "data_atualizacao_produto",
    ]) ?? "",
  ).trim();

  const finalInternalCode = internalCode || primaryBarcode;
  const finalBarcode = primaryBarcode || internalCode;

  return {
    ...(tenantId ? { tenant_id: tenantId } : {}),
    barcode: finalBarcode,
    internalCode: finalInternalCode,
    internal_code: finalInternalCode,
    erpProductId: erpProductId || finalInternalCode,
    additionalEans,
    unitMeasure,
    presentation: rawApresentacao || unitMeasure,
    description: rawDescricaoField || rawApresentacao || undefined,
    name: finalName,
    price: finalSellingPrice,
    originalPrice: originalCompareAtPrice,
    original_price: originalCompareAtPrice,
    promotionalPrice,
    promotional_price: promotionalPrice,
    costPrice,
    stock,
    category,
    manufacturer: manufacturer || undefined,
    activeIngredient: activeIngredient || undefined,
    active_principle: activeIngredient || undefined,
    drugType: drugType || undefined,
    drug_type: drugType || undefined,
    requiresPrescription: requiresPrescription || undefined,
    requires_prescription: requiresPrescription || undefined,
    pbmList: rawListaPbm && !["0", "n", "nao", "não", "false"].includes(rawListaPbm.toLowerCase()) ? rawListaPbm : undefined,
    updatedAtErp: updatedAtErp || undefined,
  };
}

/**
 * Extrai um array de registros de qualquer formato retornado pelo Inovafarma / Portal PS:
 * - Array direto `[...]`
 * - String JSON serializada contendo array ou objeto
 * - Objeto envelopado (`{ data: [...] }`, `{ dados: [...] }`, `{ produtos: [...] }`, `{ items: [...] }`, etc., case-insensitive)
 */
export function extractArrayFromInovafarmaResponse<T = any>(payload: any): T[] | null {
  if (payload === null || payload === undefined) return null;
  if (Array.isArray(payload)) return payload;

  if (typeof payload === "string") {
    const trimmed = payload.trim();
    if (
      (trimmed.startsWith("[") && trimmed.endsWith("]")) ||
      (trimmed.startsWith("{") && trimmed.endsWith("}"))
    ) {
      try {
        const parsed = JSON.parse(trimmed);
        return extractArrayFromInovafarmaResponse<T>(parsed);
      } catch {
        return null;
      }
    }
    return null;
  }

  if (typeof payload === "object") {
    const candidateKeys = [
      "produtos",
      "products",
      "dados",
      "data",
      "items",
      "itens",
      "results",
      "result",
      "resultado",
      "retorno",
      "content",
      "registros",
      "lista",
      "value",
      "values",
      "objeto",
      "clientes",
      "funcionarios",
      "vendedores",
      "metodospagamentos",
      "formaspagamento",
    ];

    const keys = Object.keys(payload);
    // 1. Busca case-insensitive nas chaves conhecidas de envelope
    for (const candidate of candidateKeys) {
      const matchedKey = keys.find(
        (k) => k.toLowerCase() === candidate.toLowerCase(),
      );
      if (matchedKey !== undefined) {
        const val = payload[matchedKey];
        if (Array.isArray(val)) {
          return val;
        }
        if (val && typeof val === "object") {
          const nested = extractArrayFromInovafarmaResponse<T>(val);
          if (nested) return nested;
        }
      }
    }

    // 2. Fallback genérico: se qualquer propriedade do objeto for um Array
    for (const k of keys) {
      if (Array.isArray(payload[k])) {
        return payload[k];
      }
    }
  }
  return null;
}

/**
 * Monta URL com query params explícitos (offset começando em 1, limit <= 500 e datas se aplicável)
 */
function buildUrlWithQueryParams(
  baseEndpoint: string,
  queryParams?: Record<string, string | number | undefined>,
): string {
  const url = new URL(baseEndpoint);
  if (queryParams) {
    for (const [key, val] of Object.entries(queryParams)) {
      if (val !== undefined && val !== null && String(val) !== "") {
        url.searchParams.set(key, String(val));
      }
    }
  }
  return url.toString();
}

/**
 * Constrói a lista priorizada de URLs candidatas para um recurso da API Pública v1 do Inovafarma:
 * Padrão oficial: `{erp_base_url}/api/v1/{erp_route_id}/{resourcePath}`
 */
export function buildInovafarmaCandidateUrls(params: {
  baseUrl?: string;
  routeId?: string;
  resourcePaths: string[];
}): string[] {
  const { origin, slug } = parseInovafarmaUrlAndRoute(
    params.baseUrl,
    params.routeId,
  );

  const candidateUrls: string[] = [];
  const addUnique = (u: string) => {
    if (u && !candidateUrls.includes(u)) candidateUrls.push(u);
  };

  for (const rawPath of params.resourcePaths) {
    const cleanResource = rawPath
      .trim()
      .replace(/^\/+/, "")
      .replace(/^api\/v1\/[^/]+\//i, "")
      .replace(/^api\/v1\//i, "")
      .replace(/^api\//i, "");
    if (!cleanResource) continue;

    // Monta SEMPRE https://integracao.portalps.app/api/v1/{slug}/{recurso}
    addUnique(`${origin}/api/v1/${slug}/${cleanResource}`);
  }

  return candidateUrls;
}

/**
 * WRAPPER HTTP GLOBAL E TRATAMENTO DE ERROS DO INOVAFARMA (Portal PS v1):
 * - Injeta automaticamente `Authorization: Bearer <accessToken>`, `cnpj: <erp_cnpj>` e `ApiKey: <erp_api_key>` (se configurado).
 * - Trata HTTP 204 como "Sem resultados" (retornando `empty: true` e `data: null`), nunca como erro.
 * - Trata HTTP 401 renovando o token automaticamente em `POST /api/login` e refazendo a chamada.
 * - Trata HTTP 429 aguardando 60 segundos (ou `rateLimitWaitMs`) antes de tentar novamente.
 * - Verifica se o JSON retornado em HTTP 200 possui `{ sucesso: false, mensagem: "..." }`. Se possuir, grava no log de integração e dispara erro claro com a `mensagem` da API.
 */
export async function inovafarmaHttpRequest<T = any>(params: {
  method: "GET" | "POST";
  baseUrl?: string;
  routeId?: string;
  token: string;
  cnpj: string;
  apiKey?: string;
  resourcePaths: string[];
  queryParams?: Record<string, string | number | undefined>;
  body?: any;
  supabaseClient?: SupabaseClient;
  tenantId?: string;
  login?: string;
  password?: string;
  rateLimitWaitMs?: number;
  timeoutMs?: number;
}): Promise<{
  status: number;
  data: T | null;
  empty: boolean;
  endpointUsed: string;
  cnpjSent: string;
  rawPreview?: string;
  refreshedToken?: string;
}> {
  let currentToken = (params.token || "").trim();
  const parsedRoute = parseInovafarmaUrlAndRoute(params.baseUrl, params.routeId);
  const cleanCnpj = resolveEffectiveInovafarmaCnpj(params.cnpj, parsedRoute.slug);
  const candidateEndpoints = buildInovafarmaCandidateUrls({
    baseUrl: parsedRoute.origin,
    routeId: parsedRoute.slug,
    resourcePaths: params.resourcePaths,
  });

  const errors: string[] = [];
  let hasRetried401 = false;
  let refreshedToken: string | undefined;

  for (let i = 0; i < candidateEndpoints.length; i++) {
    const baseEndpoint = candidateEndpoints[i];
    const fullUrl = buildUrlWithQueryParams(baseEndpoint, params.queryParams);
    const headers = buildInovafarmaHeaders(currentToken, cleanCnpj, params.apiKey, {
      includeCnpjHeader: true,
    });

    try {
      const controller = new AbortController();
      const timeoutId = setTimeout(() => controller.abort(), params.timeoutMs ?? 25000);

      let response = await fetch(fullUrl, {
        method: params.method,
        headers,
        ...(params.method === "POST" && params.body !== undefined
          ? { body: JSON.stringify(params.body) }
          : {}),
        signal: controller.signal,
      });
      clearTimeout(timeoutId);

      // Tratamento de Rate Limit HTTP 429: aguarda 60 segundos antes de tentar novamente
      if (response.status === 429) {
        const waitMs = params.rateLimitWaitMs ?? 60000;
        console.warn(
          `[Inovafarma HTTP 429] Rate limit atingido em ${fullUrl}. Aguardando ${Math.round(waitMs / 1000)}s antes de tentar novamente...`,
        );
        await new Promise((resolve) => setTimeout(resolve, waitMs));

        const retryController = new AbortController();
        const retryTimeout = setTimeout(() => retryController.abort(), params.timeoutMs ?? 25000);
        response = await fetch(fullUrl, {
          method: params.method,
          headers,
          ...(params.method === "POST" && params.body !== undefined
            ? { body: JSON.stringify(params.body) }
            : {}),
          signal: retryController.signal,
        });
        clearTimeout(retryTimeout);
      }

      // Tratamento de Token Expirado HTTP 401: renova automaticamente em POST /api/login e refaz a chamada
      if (
        response.status === 401 &&
        !hasRetried401 &&
        ((params.supabaseClient && params.tenantId) || (params.login && params.password))
      ) {
        hasRetried401 = true;
        try {
          const reAuth = await authenticateInovafarma({
            supabaseClient: params.supabaseClient,
            tenantId: params.tenantId,
            baseUrl: parsedRoute.origin,
            routeId: parsedRoute.slug,
            cnpj: cleanCnpj,
            login: params.login,
            password: params.password,
            apiKey: params.apiKey,
            forceRefresh: true,
          });
          currentToken = reAuth.accessToken;
          refreshedToken = reAuth.accessToken;
          // Repete a mesma URL com o novo token recém-gerado
          i--;
          continue;
        } catch (reAuthErr: any) {
          errors.push(`Renovação 401 falhou: ${reAuthErr?.message || "Não autorizado"}`);
        }
      }

      // Tratamento de HTTP 204 (No Content): significa "Sem resultados", NUNCA um erro
      if (response.status === 204) {
        console.log(
          `[Inovafarma HTTP] ${params.method} ${fullUrl} | Header cnpj=${cleanCnpj} -> HTTP 204 (No Content / Sem registros)`,
        );
        if (params.supabaseClient && params.tenantId) {
          touchInovafarmaHeartbeat(params.supabaseClient, params.tenantId).catch(() => {});
        }
        return {
          status: 204,
          data: null,
          empty: true,
          endpointUsed: fullUrl,
          cnpjSent: cleanCnpj,
          rawPreview: "",
          refreshedToken,
        };
      }

      const contentType = response.headers.get("content-type") || "";
      if (!response.ok) {
        const errText = await response.text().catch(() => "");
        const fullErrSlice = errText ? errText.slice(0, 2000) : "";
        console.warn(
          `[Inovafarma HTTP] ${params.method} ${fullUrl} | Header cnpj=${cleanCnpj} -> HTTP ${response.status} (${fullErrSlice})`,
        );
        if (params.method === "POST" && params.body !== undefined) {
          console.error(
            `[Inovafarma HTTP POST Error Payload] URL=${fullUrl} | Status=${response.status} | Resposta=${fullErrSlice} | Payload enviado:`,
            JSON.stringify(params.body),
          );
        }
        errors.push(
          `${fullUrl} -> HTTP ${response.status}${fullErrSlice ? ` (${fullErrSlice})` : ""}`,
        );
        continue;
      }

      if (contentType.includes("text/html")) {
        errors.push(`${fullUrl} -> Retornou página HTML de documentação em vez de JSON da API`);
        continue;
      }

      const rawText = await response.text();
      const rawPreview = rawText ? rawText.slice(0, 2000) : "";
      console.log(
        `[Inovafarma HTTP] ${params.method} ${fullUrl} | Header cnpj=${cleanCnpj} -> HTTP ${response.status} | Body (${rawText.length} bytes): ${rawPreview.slice(0, 500)}`,
      );

      if (!rawText || !rawText.trim()) {
        if (params.supabaseClient && params.tenantId) {
          touchInovafarmaHeartbeat(params.supabaseClient, params.tenantId).catch(() => {});
        }
        return {
          status: response.status,
          data: null,
          empty: true,
          endpointUsed: fullUrl,
          cnpjSent: cleanCnpj,
          rawPreview: "",
          refreshedToken,
        };
      }

      let data: any;
      try {
        data = JSON.parse(rawText);
      } catch {
        // Rotas como GET /api/v1/{integracao}/server podem retornar texto puro ou status simples com HTTP 200
        data = { statusText: rawText.trim() };
      }

      // Regra Crítica do Inovafarma: HTTP 200 NÃO significa sucesso garantido!
      // Erros de consulta, parâmetros ausentes (@INICIAL) e vendas rejeitadas retornam HTTP 200 com { sucesso: false, mensagem: "..." }
      if (
        data &&
        typeof data === "object" &&
        !Array.isArray(data) &&
        (data.sucesso === false || data.Sucesso === false)
      ) {
        const apiErrorMessage = String(
          data.mensagem ||
            data.Mensagem ||
            data.erro ||
            data.message ||
            JSON.stringify(data).slice(0, 2000) ||
            "A API do Inovafarma rejeitou a operação (sucesso: false).",
        )
          .trim()
          .slice(0, 2000);

        if (params.supabaseClient && params.tenantId) {
          try {
            await params.supabaseClient.from("integration_logs").insert({
              tenant_id: params.tenantId,
              endpoint: fullUrl,
              payload: {
                method: params.method,
                cnpjSent: cleanCnpj,
                queryParams: params.queryParams,
                requestBody: params.body,
                erpResponse: data,
              },
              status: "FAILED",
              error_message: apiErrorMessage.slice(0, 2000),
            });
          } catch (_) {}
        }

        throw new Error(`Erro retornado pelo Inovafarma: ${apiErrorMessage}`);
      }

      if (params.supabaseClient && params.tenantId) {
        touchInovafarmaHeartbeat(params.supabaseClient, params.tenantId).catch(() => {});
      }

      return {
        status: response.status,
        data: data as T,
        empty: false,
        endpointUsed: fullUrl,
        cnpjSent: cleanCnpj,
        rawPreview,
        refreshedToken,
      };
    } catch (err: any) {
      if (err?.message?.startsWith("Erro retornado pelo Inovafarma:")) {
        throw err;
      }
      errors.push(`${fullUrl} -> ${(err?.message || "Falha de conexão").slice(0, 2000)}`);
    }
  }

  const detailedErrorsStr = errors.slice(0, 3).join(" | ").slice(0, 2000);
  const finalErrorMsg = `Não foi possível consultar a API do Inovafarma (Portal PS). Verifique se a URL Base, a Rota ({integracao}), o CNPJ (${cleanCnpj}) e as credenciais estão ativos. Detalhes: ${detailedErrorsStr}`;
  if (params.supabaseClient && params.tenantId) {
    try {
      await params.supabaseClient.from("integration_logs").insert({
        tenant_id: params.tenantId,
        endpoint: params.resourcePaths[0] || "/inovafarma",
        payload: {
          method: params.method,
          cnpjSent: cleanCnpj,
          queryParams: params.queryParams,
          ...(params.body !== undefined ? { requestBody: params.body } : {}),
          errors: errors.slice(0, 5),
        },
        status: "FAILED",
        error_message: finalErrorMsg.slice(0, 2000),
      });
    } catch (_) {}
  }
  throw new Error(finalErrorMsg);
}

/**
 * Executa requisição GET autenticada para endpoints de listagem do Inovafarma,
 * tratando HTTP 204 como lista vazia `[]` e preservando o HTTP status exato (200 ou 204) e o CNPJ enviado.
 */
async function performInovafarmaGet<T = any>(params: {
  baseUrl?: string;
  routeId?: string;
  token: string;
  cnpj: string;
  apiKey?: string;
  paths: string[];
  queryParams?: Record<string, string | number | undefined>;
  supabaseClient?: SupabaseClient;
  tenantId?: string;
  login?: string;
  password?: string;
  rateLimitWaitMs?: number;
  timeoutMs?: number;
}): Promise<{
  items: T[];
  endpointUsed: string;
  status: number;
  cnpjSent: string;
  rawPreview?: string;
  refreshedToken?: string;
}> {
  const res = await inovafarmaHttpRequest<any>({
    method: "GET",
    baseUrl: params.baseUrl,
    routeId: params.routeId,
    token: params.token,
    cnpj: params.cnpj,
    apiKey: params.apiKey,
    resourcePaths: params.paths,
    queryParams: params.queryParams,
    supabaseClient: params.supabaseClient,
    tenantId: params.tenantId,
    login: params.login,
    password: params.password,
    rateLimitWaitMs: params.rateLimitWaitMs ?? 4000,
    timeoutMs: params.timeoutMs ?? 12000,
  });

  if (res.empty || res.status === 204 || res.data === null) {
    return {
      items: [],
      endpointUsed: res.endpointUsed,
      status: res.status,
      cnpjSent: res.cnpjSent,
      rawPreview: res.rawPreview,
      refreshedToken: res.refreshedToken,
    };
  }

  const extracted = extractArrayFromInovafarmaResponse<T>(res.data);
  if (extracted) {
    return {
      items: extracted,
      endpointUsed: res.endpointUsed,
      status: res.status,
      cnpjSent: res.cnpjSent,
      rawPreview: res.rawPreview,
      refreshedToken: res.refreshedToken,
    };
  }

  if (typeof res.data === "object") {
    return {
      items: [res.data as T],
      endpointUsed: res.endpointUsed,
      status: res.status,
      cnpjSent: res.cnpjSent,
      rawPreview: res.rawPreview,
      refreshedToken: res.refreshedToken,
    };
  }

  return {
    items: [],
    endpointUsed: res.endpointUsed,
    status: res.status,
    cnpjSent: res.cnpjSent,
    rawPreview: res.rawPreview,
    refreshedToken: res.refreshedToken,
  };
}

/**
 * Testa a conectividade oficial com o servidor do Inovafarma (`GET /api/v1/{integracao}/server`):
 * Trata qualquer retorno HTTP 200 ou 204 de `/server` como sucesso (conectado),
 * sem exigir um array de produtos nem acessar `.length` em propriedades indefinidas.
 */
export async function checkInovafarmaServerConnectivity(params: {
  baseUrl?: string;
  routeId?: string;
  token: string;
  cnpj: string;
  apiKey?: string;
  supabaseClient?: SupabaseClient;
  tenantId?: string;
  login?: string;
  password?: string;
}): Promise<{
  success: boolean;
  connected: boolean;
  status: number;
  httpStatus: number;
  cnpjSent: string;
  endpointUsed: string;
  serverInfo: any[];
  servers: any[];
  rawResponse?: any;
  message: string;
}> {
  const res = await inovafarmaHttpRequest<any>({
    method: "GET",
    baseUrl: params.baseUrl,
    routeId: params.routeId,
    token: params.token,
    cnpj: params.cnpj,
    apiKey: params.apiKey,
    resourcePaths: ["server"],
    supabaseClient: params.supabaseClient,
    tenantId: params.tenantId,
    login: params.login,
    password: params.password,
  });

  const extracted = extractArrayFromInovafarmaResponse<any>(res.data);
  const safeServers: any[] = Array.isArray(extracted)
    ? extracted
    : res.data !== null && res.data !== undefined
      ? [res.data]
      : [];

  const isConnected = res.status === 200 || res.status === 204;
  if (isConnected && params.supabaseClient && params.tenantId) {
    await touchInovafarmaHeartbeat(params.supabaseClient, params.tenantId);
  }
  return {
    success: isConnected,
    connected: isConnected,
    status: res.status,
    httpStatus: res.status,
    cnpjSent: res.cnpjSent,
    endpointUsed: res.endpointUsed,
    serverInfo: safeServers,
    servers: safeServers,
    rawResponse: res.data,
    message: isConnected
      ? `Conectividade com Inovafarma (/server) validada com sucesso (HTTP ${res.status} | Header cnpj: ${res.cnpjSent}).`
      : `Servidor respondeu com HTTP ${res.status} (Header cnpj: ${res.cnpjSent}).`,
  };
}

/**
 * Busca produtos paginados (`GET /api/v1/{integracao}/produtos?offset=1&limit=500`):
 * - `offset` começa em 1 e avança somando `limit` (+500) a cada página.
 * - Processa no máximo 3 páginas de 500 itens (1.500 produtos) ou até 15 segundos por chamada HTTP
 *   para nunca ultrapassar o limite de 25s por requisição e evitar HTTP 524 na Cloudflare.
 */
export async function fetchInovafarmaProducts(params: {
  baseUrl?: string;
  routeId?: string;
  token: string;
  cnpj: string;
  apiKey?: string;
  offset?: number;
  limit?: number;
  maxPages?: number;
  maxDurationMs?: number;
  fetchAllPages?: boolean;
  supabaseClient?: SupabaseClient;
  tenantId?: string;
  login?: string;
  password?: string;
}): Promise<{
  products: InovafarmaRawProduct[];
  endpointUsed: string;
  httpStatus: number;
  cnpjSent: string;
  rawPreview?: string;
  highestUpdatedAt?: string;
  partial: boolean;
  nextOffset: number | null;
}> {
  const { offset: initialOffset, limit } = normalizeInovafarmaPagination(
    params.offset,
    params.limit,
  );
  const allowMultiPage = params.fetchAllPages !== false;
  const maxPages = allowMultiPage
    ? Math.max(1, Math.min(3, Number(params.maxPages) || 3))
    : 1;
  const maxDurationMs = params.maxDurationMs ?? 15000;
  const batchStartMs = Date.now();

  const allProducts: InovafarmaRawProduct[] = [];
  let currentOffset = initialOffset;
  let lastEndpointUsed = "";
  let firstHttpStatus = 200;
  let cnpjSent = resolveEffectiveInovafarmaCnpj(params.cnpj, params.routeId);
  let firstRawPreview = "";
  let currentToken = params.token;
  let highestUpdatedAt = "";
  let partial = false;
  let nextOffset: number | null = null;

  for (let page = 0; page < maxPages; page++) {
    if (page > 0 && Date.now() - batchStartMs >= maxDurationMs) {
      partial = true;
      nextOffset = currentOffset;
      break;
    }

    const {
      items,
      endpointUsed,
      status,
      cnpjSent: pageCnpj,
      rawPreview,
      refreshedToken,
    } = await performInovafarmaGet<InovafarmaRawProduct>({
      baseUrl: params.baseUrl,
      routeId: params.routeId,
      token: currentToken,
      cnpj: params.cnpj,
      apiKey: params.apiKey,
      paths: ["produtos"],
      queryParams: {
        offset: currentOffset,
        limit,
      },
      supabaseClient: params.supabaseClient,
      tenantId: params.tenantId,
      login: params.login,
      password: params.password,
      timeoutMs: 11000,
    });

    if (refreshedToken) currentToken = refreshedToken;
    lastEndpointUsed = endpointUsed;
    if (page === 0) {
      firstHttpStatus = status;
      cnpjSent = pageCnpj;
      firstRawPreview = rawPreview || "";
    }

    // Para a paginação ao receber HTTP 204 ou array vazio (fim do catálogo)
    if (status === 204 || !items || items.length === 0) {
      partial = false;
      nextOffset = null;
      break;
    }

    for (const item of items) {
      allProducts.push(item);
      const rawUpdated = String(
        item.DATAATUALIZACAOPRODUTO ??
          item.dataAtualizacaoProduto ??
          item.data_atualizacao_produto ??
          "",
      ).trim();
      if (rawUpdated && (!highestUpdatedAt || rawUpdated > highestUpdatedAt)) {
        highestUpdatedAt = rawUpdated;
      }
    }

    // Se vieram menos itens que o limit (500), chegou à última página do catálogo
    if (items.length < limit) {
      partial = false;
      nextOffset = null;
      break;
    }

    // Página cheia (500 itens): verifica se ainda cabe mais uma página neste lote (< 3 páginas e < 15s)
    const candidateNextOffset = currentOffset + limit;
    const elapsedMs = Date.now() - batchStartMs;
    if (!allowMultiPage || page + 1 >= maxPages || elapsedMs >= maxDurationMs) {
      partial = true;
      nextOffset = candidateNextOffset;
      break;
    }

    currentOffset = candidateNextOffset;
  }

  return {
    products: allProducts,
    endpointUsed: lastEndpointUsed,
    httpStatus: firstHttpStatus,
    cnpjSent,
    rawPreview: firstRawPreview || undefined,
    highestUpdatedAt: highestUpdatedAt || undefined,
    partial,
    nextOffset,
  };
}

/**
 * Busca produtos alterados (`GET /api/v1/{integracao}/produtosalterados?offset=1&limit=500&inicial=AAAA-MM-DD&final=AAAA-MM-DD`):
 * - Sempre envia `inicial` e `final` juntos (janela máx 31 dias) para evitar erro de variável escalar `@INICIAL`.
 * - Processa no máximo 3 páginas de 500 itens (1.500 produtos) ou até 15s por chamada HTTP.
 * - Retorna a maior `DATAATUALIZACAOPRODUTO` recebida para salvar em `last_product_sync`.
 */
export async function fetchInovafarmaProdutosAlterados(params: {
  baseUrl?: string;
  routeId?: string;
  token: string;
  cnpj: string;
  apiKey?: string;
  inicial?: string;
  final?: string;
  lastProductSyncWatermark?: string;
  offset?: number;
  limit?: number;
  maxPages?: number;
  maxDurationMs?: number;
  fetchAllPages?: boolean;
  supabaseClient?: SupabaseClient;
  tenantId?: string;
  login?: string;
  password?: string;
}): Promise<{
  products: InovafarmaRawProduct[];
  endpointUsed: string;
  httpStatus: number;
  cnpjSent: string;
  rawPreview?: string;
  inicialUsed: string;
  finalUsed: string;
  highestUpdatedAt?: string;
  partial: boolean;
  nextOffset: number | null;
}> {
  const derivedDates =
    params.inicial && params.final
      ? { inicial: params.inicial, final: params.final }
      : deriveInovafarmaDateRange(
          params.inicial,
          params.final,
          params.lastProductSyncWatermark,
        );

  const { inicial, final } = validateInovafarmaDateRange(
    derivedDates.inicial,
    derivedDates.final,
  );
  const { offset: initialOffset, limit } = normalizeInovafarmaPagination(
    params.offset,
    params.limit,
  );
  const allowMultiPage = params.fetchAllPages !== false;
  const maxPages = allowMultiPage
    ? Math.max(1, Math.min(3, Number(params.maxPages) || 3))
    : 1;
  const maxDurationMs = params.maxDurationMs ?? 15000;
  const batchStartMs = Date.now();

  const allProducts: InovafarmaRawProduct[] = [];
  let currentOffset = initialOffset;
  let lastEndpointUsed = "";
  let firstHttpStatus = 200;
  let cnpjSent = resolveEffectiveInovafarmaCnpj(params.cnpj, params.routeId);
  let firstRawPreview = "";
  let currentToken = params.token;
  let highestUpdatedAt = "";
  let partial = false;
  let nextOffset: number | null = null;

  for (let page = 0; page < maxPages; page++) {
    if (page > 0 && Date.now() - batchStartMs >= maxDurationMs) {
      partial = true;
      nextOffset = currentOffset;
      break;
    }

    const {
      items,
      endpointUsed,
      status,
      cnpjSent: pageCnpj,
      rawPreview,
      refreshedToken,
    } = await performInovafarmaGet<InovafarmaRawProduct>({
      baseUrl: params.baseUrl,
      routeId: params.routeId,
      token: currentToken,
      cnpj: params.cnpj,
      apiKey: params.apiKey,
      paths: ["produtosalterados"],
      queryParams: {
        offset: currentOffset,
        limit,
        inicial,
        final,
      },
      supabaseClient: params.supabaseClient,
      tenantId: params.tenantId,
      login: params.login,
      password: params.password,
      timeoutMs: 11000,
    });

    if (refreshedToken) currentToken = refreshedToken;
    lastEndpointUsed = endpointUsed;
    if (page === 0) {
      firstHttpStatus = status;
      cnpjSent = pageCnpj;
      firstRawPreview = rawPreview || "";
    }

    if (status === 204 || !items || items.length === 0) {
      partial = false;
      nextOffset = null;
      break;
    }

    for (const item of items) {
      allProducts.push(item);
      const rawUpdated = String(
        item.DATAATUALIZACAOPRODUTO ??
          item.dataAtualizacaoProduto ??
          item.data_atualizacao_produto ??
          "",
      ).trim();
      if (rawUpdated && (!highestUpdatedAt || rawUpdated > highestUpdatedAt)) {
        highestUpdatedAt = rawUpdated;
      }
    }

    if (items.length < limit) {
      partial = false;
      nextOffset = null;
      break;
    }

    const candidateNextOffset = currentOffset + limit;
    const elapsedMs = Date.now() - batchStartMs;
    if (!allowMultiPage || page + 1 >= maxPages || elapsedMs >= maxDurationMs) {
      partial = true;
      nextOffset = candidateNextOffset;
      break;
    }

    currentOffset = candidateNextOffset;
  }

  return {
    products: allProducts,
    endpointUsed: lastEndpointUsed,
    httpStatus: firstHttpStatus,
    cnpjSent,
    rawPreview: firstRawPreview || undefined,
    inicialUsed: inicial,
    finalUsed: final,
    highestUpdatedAt: highestUpdatedAt || undefined,
    partial,
    nextOffset,
  };
}

/**
 * Busca clientes (`GET /api/v1/{integracao}/clientes?offset=1&limit=500`)
 */
export async function fetchInovafarmaClientes(params: {
  baseUrl?: string;
  routeId?: string;
  token: string;
  cnpj: string;
  apiKey?: string;
  offset?: number;
  limit?: number;
  supabaseClient?: SupabaseClient;
  tenantId?: string;
}): Promise<{ clientes: any[]; endpointUsed: string; highestUpdatedAt?: string }> {
  const { offset, limit } = normalizeInovafarmaPagination(params.offset, params.limit);
  const { items, endpointUsed } = await performInovafarmaGet<any>({
    baseUrl: params.baseUrl,
    routeId: params.routeId,
    token: params.token,
    cnpj: params.cnpj,
    apiKey: params.apiKey,
    paths: ["clientes"],
    queryParams: { offset, limit },
    supabaseClient: params.supabaseClient,
    tenantId: params.tenantId,
  });

  let highestUpdatedAt = "";
  for (const c of items) {
    const dt = String(
      c?.DATAATUALIZACAOCLIENTE ?? c?.dataAtualizacaoCliente ?? "",
    ).trim();
    if (dt && (!highestUpdatedAt || dt > highestUpdatedAt)) {
      highestUpdatedAt = dt;
    }
  }

  if (highestUpdatedAt && params.supabaseClient && params.tenantId) {
    await saveTenantInovafarmaState(params.supabaseClient, params.tenantId, {
      last_customer_sync: highestUpdatedAt,
    });
  }

  return {
    clientes: items,
    endpointUsed,
    highestUpdatedAt: highestUpdatedAt || undefined,
  };
}

/**
 * Busca clientes alterados (`GET /api/v1/{integracao}/clientesalterados?offset=1&limit=500&inicial=AAAA-MM-DD&final=AAAA-MM-DD`)
 */
export async function fetchInovafarmaClientesAlterados(params: {
  baseUrl?: string;
  routeId?: string;
  token: string;
  cnpj: string;
  apiKey?: string;
  inicial: string;
  final: string;
  offset?: number;
  limit?: number;
  supabaseClient?: SupabaseClient;
  tenantId?: string;
}): Promise<{ clientes: any[]; endpointUsed: string; highestUpdatedAt?: string }> {
  const { inicial, final } = validateInovafarmaDateRange(params.inicial, params.final);
  const { offset, limit } = normalizeInovafarmaPagination(params.offset, params.limit);
  const { items, endpointUsed } = await performInovafarmaGet<any>({
    baseUrl: params.baseUrl,
    routeId: params.routeId,
    token: params.token,
    cnpj: params.cnpj,
    apiKey: params.apiKey,
    paths: ["clientesalterados"],
    queryParams: { offset, limit, inicial, final },
    supabaseClient: params.supabaseClient,
    tenantId: params.tenantId,
  });

  let highestUpdatedAt = "";
  for (const c of items) {
    const dt = String(
      c?.DATAATUALIZACAOCLIENTE ?? c?.dataAtualizacaoCliente ?? "",
    ).trim();
    if (dt && (!highestUpdatedAt || dt > highestUpdatedAt)) {
      highestUpdatedAt = dt;
    }
  }

  if (highestUpdatedAt && params.supabaseClient && params.tenantId) {
    await saveTenantInovafarmaState(params.supabaseClient, params.tenantId, {
      last_customer_sync: highestUpdatedAt,
    });
  }

  return {
    clientes: items,
    endpointUsed,
    highestUpdatedAt: highestUpdatedAt || undefined,
  };
}

/**
 * Busca funcionários/vendedores (`GET /api/v1/{integracao}/funcionarios?offset=1&limit=500`)
 */
export async function fetchInovafarmaFuncionarios(params: {
  baseUrl?: string;
  routeId?: string;
  token: string;
  cnpj: string;
  apiKey?: string;
  offset?: number;
  limit?: number;
  supabaseClient?: SupabaseClient;
  tenantId?: string;
}): Promise<{ funcionarios: InovafarmaFuncionario[]; endpointUsed: string }> {
  const { offset, limit } = normalizeInovafarmaPagination(params.offset, params.limit);
  const { items, endpointUsed } = await performInovafarmaGet<any>({
    baseUrl: params.baseUrl,
    routeId: params.routeId,
    token: params.token,
    cnpj: params.cnpj,
    apiKey: params.apiKey,
    paths: ["funcionarios"],
    queryParams: { offset, limit },
    supabaseClient: params.supabaseClient,
    tenantId: params.tenantId,
  });

  const funcionarios: InovafarmaFuncionario[] = (items || [])
    .map((raw: any) => {
      const codigoFuncionario = String(
        raw.CODIGOFUNCIONARIO ??
          raw.codigoFuncionario ??
          raw.codigo_funcionario ??
          raw.codigo ??
          raw.idFuncionario ??
          raw.id ??
          "",
      ).trim();
      const cpf = sanitizeCpf(raw.cpf ?? raw.CPF ?? raw.documento ?? "");
      const nome = String(
        raw.nome ?? raw.NOME ?? raw.nomeFuncionario ?? raw.vendedor ?? "",
      ).trim();
      const ativo = raw.ativo !== undefined ? Boolean(raw.ativo) : true;
      return { codigoFuncionario, cpf, nome, ativo };
    })
    .filter((f) => Boolean(f.codigoFuncionario || f.cpf));

  return { funcionarios, endpointUsed };
}

/**
 * Consulta o dicionário de métodos de pagamento da loja (`GET /api/v1/{integracao}/metodospagamentos`)
 */
export async function fetchInovafarmaMetodosPagamentos(params: {
  baseUrl?: string;
  routeId?: string;
  token: string;
  cnpj: string;
  apiKey?: string;
  supabaseClient?: SupabaseClient;
  tenantId?: string;
}): Promise<{ metodos: InovafarmaMetodoPagamento[]; endpointUsed: string }> {
  const { items, endpointUsed } = await performInovafarmaGet<any>({
    baseUrl: params.baseUrl,
    routeId: params.routeId,
    token: params.token,
    cnpj: params.cnpj,
    apiKey: params.apiKey,
    paths: ["metodospagamentos"],
    supabaseClient: params.supabaseClient,
    tenantId: params.tenantId,
  });

  const metodos: InovafarmaMetodoPagamento[] = (items || []).map((raw: any) => {
    const codigo = String(
      raw.CODIGOPLANO ??
        raw.codigoPlano ??
        raw.CODIGO ??
        raw.codigo ??
        raw.CODIGOMETODOPAGAMENTO ??
        raw.formaPagamento ??
        raw.id ??
        "",
    ).trim();
    const descricao = String(
      raw.NOMEPLANO ??
        raw.nomePlano ??
        raw.DESCRICAO ??
        raw.descricao ??
        raw.NOME ??
        raw.nome ??
        codigo,
    ).trim();
    const isPixOrCard =
      /pix|cartao|cartão|credito|crédito|debito|débito|carteira/i.test(descricao) ||
      String(raw.TIPO ?? raw.tipo ?? "").toUpperCase() === "C";
    const tipo = String(raw.TIPO ?? raw.tipo ?? (isPixOrCard ? "C" : "D"))
      .trim()
      .toUpperCase();

    return {
      codigo: codigo || descricao,
      descricao,
      tipo: tipo === "C" ? "C" : "D",
      formaPagamento: descricao || codigo,
      ativo: raw.ATIVO !== undefined ? Boolean(raw.ATIVO) : true,
    };
  });

  return { metodos, endpointUsed };
}

/**
 * Resolve o método de pagamento seguindo a Regra Oficial do PIX no Inovafarma:
 * - No Inovafarma, o PIX é classificado como Cartão (`tipo: "C"`, `formaPagamento: "PIX"` ou código equivalente em `/metodospagamentos`, ex: `"3"`).
 * - Dinheiro usa `tipo: "D"`, `formaPagamento: "DINHEIRO"` (ou `"1"`).
 */
export function resolveInovafarmaFormaPagamento(
  rawMethod: string,
  metodosCadastrados?: InovafarmaMetodoPagamento[],
  rawTipo?: string,
): { tipo: "D" | "C"; formaPagamento: string } {
  const clean = String(rawMethod || "PIX").trim();
  const upper = clean.toUpperCase();

  const isPix =
    upper.includes("PIX") || upper === "3" || upper.includes("MERCADO PAGO");
  const isCash =
    upper.includes("DINHEIRO") ||
    upper.includes("ESPECIE") ||
    upper.includes("ESPÉCIE") ||
    upper === "1";

  if (Array.isArray(metodosCadastrados) && metodosCadastrados.length > 0) {
    if (isPix) {
      const matchedPix = metodosCadastrados.find(
        (m) =>
          m.descricao.toUpperCase().includes("PIX") ||
          m.codigo.toUpperCase() === "PIX" ||
          m.codigo === "3",
      );
      if (matchedPix) {
        return {
          tipo: "C",
          formaPagamento: matchedPix.formaPagamento || "PIX",
        };
      }
    }
    if (isCash) {
      const matchedCash = metodosCadastrados.find(
        (m) =>
          m.descricao.toUpperCase().includes("DINHEIRO") ||
          m.codigo.toUpperCase() === "DINHEIRO" ||
          m.codigo === "1",
      );
      if (matchedCash) {
        return {
          tipo: "D",
          formaPagamento: matchedCash.formaPagamento || "DINHEIRO",
        };
      }
    }
    const matchedOther = metodosCadastrados.find(
      (m) =>
        m.codigo.toUpperCase() === upper ||
        m.descricao.toUpperCase() === upper,
    );
    if (matchedOther) {
      return {
        tipo: matchedOther.tipo === "C" ? "C" : "D",
        formaPagamento: matchedOther.formaPagamento,
      };
    }
  }

  if (isPix) {
    return {
      tipo: "C",
      formaPagamento: upper === "3" ? "3" : "PIX",
    };
  }

  if (isCash) {
    return {
      tipo: "D",
      formaPagamento: upper === "1" ? "1" : "DINHEIRO",
    };
  }

  const explicitTipo = String(rawTipo || "").trim().toUpperCase();
  return {
    tipo: explicitTipo === "D" ? "D" : "C",
    formaPagamento: upper || "CARTAO",
  };
}

/**
 * Resolve e valida o identificador do `vendedor` para o payload `POST /Venda`:
 * - NUNCA permite enviar um nome no campo `vendedor`
 * - Retorna exclusivamente o CPF (11 dígitos) ou o CODIGOFUNCIONARIO numérico mapeado de `/funcionarios`
 */
export async function resolveInovafarmaVendedor(params: {
  rawSeller?: string | number | null;
  baseUrl?: string;
  routeId?: string;
  token?: string;
  cnpj?: string;
  apiKey?: string;
  funcionariosPreloaded?: InovafarmaFuncionario[];
}): Promise<string> {
  const rawStr = String(params.rawSeller ?? "").trim();

  if (rawStr && !/[a-zA-ZÀ-ÿ]/.test(rawStr)) {
    const digitsOnly = rawStr.replace(/\D+/g, "");
    if (digitsOnly.length > 0) {
      return digitsOnly;
    }
  }

  let funcionarios: InovafarmaFuncionario[] = params.funcionariosPreloaded || [];
  if (
    funcionarios.length === 0 &&
    params.token &&
    params.cnpj &&
    sanitizeCnpj(params.cnpj).length >= 11
  ) {
    try {
      const fetched = await fetchInovafarmaFuncionarios({
        baseUrl: params.baseUrl,
        routeId: params.routeId,
        token: params.token,
        cnpj: params.cnpj,
        apiKey: params.apiKey,
      });
      funcionarios = fetched.funcionarios;
    } catch {
      funcionarios = [];
    }
  }

  if (rawStr && funcionarios.length > 0) {
    const normalizedSearch = rawStr
      .normalize("NFD")
      .replace(/[\u0300-\u036f]/g, "")
      .toLowerCase();

    const matched = funcionarios.find((f) => {
      const fName = (f.nome || "")
        .normalize("NFD")
        .replace(/[\u0300-\u036f]/g, "")
        .toLowerCase();
      return (
        fName === normalizedSearch ||
        fName.includes(normalizedSearch) ||
        normalizedSearch.includes(fName)
      );
    });

    if (matched) {
      return matched.codigoFuncionario || matched.cpf;
    }
  }

  if (!rawStr && funcionarios.length > 0) {
    const firstActive = funcionarios.find((f) => f.ativo !== false) || funcionarios[0];
    if (firstActive) {
      return firstActive.codigoFuncionario || firstActive.cpf;
    }
  }

  if (rawStr && /[a-zA-ZÀ-ÿ]/.test(rawStr)) {
    throw new Error(
      `O campo 'vendedor' no Inovafarma não aceita nome ('${rawStr}'). Informe exclusivamente o CPF ou o CODIGOFUNCIONARIO obtido em /funcionarios.`,
    );
  }

  return "1";
}

/**
 * Gera um `codigoVendaOnLine` único, determinístico e imutável para deduplicação de pedidos no Inovafarma
 */
export function buildImmutableCodigoVendaOnLine(orderId?: string | number): string {
  const clean = String(orderId || "")
    .trim()
    .replace(/[^a-zA-Z0-9_-]/g, "");
  if (clean) return clean.slice(0, 50);
  return `FF-${Date.now()}-${Math.random().toString(36).slice(2, 8).toUpperCase()}`;
}

/**
 * Monta e valida o payload oficial do `POST /api/v1/{integracao}/Venda` do Inovafarma (Portal PS):
 * 1. Garante `codigoVendaOnLine` único e imutável e `cnpj` no corpo.
 * 2. Garante que `vendedor` contenha apenas CPF ou CODIGOFUNCIONARIO (nunca nome).
 * 3. Garante que todos os itens possuam `codigoProduto` (`CODIGOPRODUTO`) e `unidadeMedida` (`UN`, `CX`, etc.),
 *    distribuindo qualquer desconto no `descontoUnitario` de cada item (nunca `>= valorUnitario`).
 * 4. Fechamento Financeiro Exato (Centavo a Centavo):
 *    `total = Σ (quantidade * (valorUnitario - descontoUnitario)) + entrega.taxa` arredondado em 2 casas decimais.
 *    A soma de `pagamentos[].valor` DEVE ser exatamente igual ao `total`.
 * 5. Regra do PIX: classifica PIX como Cartão (`tipo: "C"`, `formaPagamento: "PIX"` ou `"3"`).
 * 6. Endereço de Entrega: se `retirarNaLoja` for `false`, valida obrigatoriamente `endereco`, `cep` e `cidade`.
 */
export async function buildInovafarmaVendaPayload(
  input: InovafarmaVendaInput,
  authContext?: {
    baseUrl?: string;
    routeId?: string;
    token?: string;
    cnpj?: string;
    apiKey?: string;
    funcionariosPreloaded?: InovafarmaFuncionario[];
    metodosPagamentoPreloaded?: InovafarmaMetodoPagamento[];
  },
): Promise<InovafarmaVendaPayload> {
  if (!input.itens || !Array.isArray(input.itens) || input.itens.length === 0) {
    throw new Error(
      "O pedido deve conter pelo menos um item para envio ao Inovafarma (POST /Venda).",
    );
  }

  // A plataforma opera exclusivamente com entrega (delivery), portanto retirarNaLoja é sempre false no envio ao Inovafarma
  const retirarNaLoja = false;
  const rawEndereco = input.cliente?.endereco;
  const logradouro = String(
    rawEndereco?.endereco || rawEndereco?.logradouro || "",
  ).trim();
  const cep = String(rawEndereco?.cep || "").replace(/\D+/g, "").trim();
  const cidade = String(rawEndereco?.cidade || "").trim();

  // Regra 6: Valida que endereco, cep e cidade estão preenchidos quando cliente.endereco é fornecido
  if (input.cliente?.endereco) {
    if (!logradouro || !cep || !cidade) {
      throw new Error(
        `Para pedidos de entrega (retirarNaLoja: false), os campos 'endereco' (${logradouro || "vazio"}), 'cep' (${cep || "vazio"}) e 'cidade' (${cidade || "vazio"}) são obrigatórios para evitar que o Inovafarma sobrescreva com o endereço da própria farmácia.`,
      );
    }
  }

  // 1. Resolve vendedor (apenas CPF ou CODIGOFUNCIONARIO, nunca nome)
  const vendedorCodigoOuCpf = await resolveInovafarmaVendedor({
    rawSeller: input.vendedor,
    baseUrl: authContext?.baseUrl,
    routeId: authContext?.routeId,
    token: authContext?.token,
    cnpj: authContext?.cnpj || input.cnpj,
    apiKey: authContext?.apiKey,
    funcionariosPreloaded: authContext?.funcionariosPreloaded,
  });

  // 2. Prepara itens brutos e valida codigoProduto e unidadeMedida
  const preparedItems = input.itens.map((raw, idx) => {
    const quantidade = Math.max(1, Math.floor(parseInovafarmaNumber(raw.quantidade, 1)));
    const valorUnitario = roundCurrency(
      Math.max(0, parseInovafarmaNumber(raw.valorUnitario ?? raw.precoUnitario, 0)),
    );
    const descontoUnitarioDireto = roundCurrency(
      Math.max(0, parseInovafarmaNumber(raw.descontoUnitario, 0)),
    );
    const descontoTotalItemDireto = roundCurrency(
      Math.max(0, parseInovafarmaNumber(raw.descontoTotalItem, 0)),
    );

    const itemBaseDiscountTotal =
      descontoUnitarioDireto > 0
        ? roundCurrency(descontoUnitarioDireto * quantidade)
        : descontoTotalItemDireto;

    const ean = sanitizeInovafarmaEan(raw.ean);
    const codigoProduto = String(
      raw.codigoProduto ?? raw.codigoInterno ?? ean ?? idx + 1,
    ).trim();
    const nomeProduto = String(
      raw.nome || `PRODUTO ${codigoProduto}`,
    ).trim();
    const unidadeMedida = normalizeUnidadeMedida(raw.unidadeMedida || "UN");

    if (!codigoProduto) {
      throw new Error(
        `O item #${idx + 1} não possui 'codigoProduto' (CODIGOPRODUTO do ERP) válido para envio ao Inovafarma.`,
      );
    }

    return {
      ean: ean || undefined,
      codigoBarras: ean || undefined,
      codigoProduto,
      nomeProduto,
      unidadeMedida,
      quantidade,
      valorUnitario,
      itemBaseDiscountTotal,
      grossSubtotal: roundCurrency(valorUnitario * quantidade),
    };
  });

  const totalGrossItems = roundCurrency(
    preparedItems.reduce((acc, it) => acc + it.grossSubtotal, 0),
  );

  const globalDiscountToDistribute = roundCurrency(
    Math.max(0, parseInovafarmaNumber(input.descontoGlobal, 0)),
  );

  // 3. Distribui o desconto global diretamente no `descontoUnitario` de cada item (nunca >= valorUnitario)
  let remainingGlobalDiscount = globalDiscountToDistribute;

  const finalItems: InovafarmaVendaItemPayload[] = preparedItems.map((it, index) => {
    let allocatedGlobalDiscount = 0;
    if (globalDiscountToDistribute > 0 && totalGrossItems > 0) {
      if (index === preparedItems.length - 1) {
        allocatedGlobalDiscount = roundCurrency(Math.max(0, remainingGlobalDiscount));
      } else {
        const share = (it.grossSubtotal / totalGrossItems) * globalDiscountToDistribute;
        const unitShare = roundCurrency(share / it.quantidade);
        allocatedGlobalDiscount = roundCurrency(unitShare * it.quantidade);
        remainingGlobalDiscount = roundCurrency(
          remainingGlobalDiscount - allocatedGlobalDiscount,
        );
      }
    }

    const totalDiscountForItem = roundCurrency(
      it.itemBaseDiscountTotal + allocatedGlobalDiscount,
    );
    let descontoUnitario = roundCurrency(totalDiscountForItem / it.quantidade);

    // Garante que descontoUnitario NUNCA seja maior ou igual ao valorUnitario
    if (it.valorUnitario > 0 && descontoUnitario >= it.valorUnitario) {
      descontoUnitario = roundCurrency(Math.max(0, it.valorUnitario - 0.01));
    } else if (it.valorUnitario === 0) {
      descontoUnitario = 0;
    }

    const valorLiquidoUnitario = roundCurrency(
      Math.max(0, it.valorUnitario - descontoUnitario),
    );
    const subtotalLiquido = roundCurrency(it.quantidade * valorLiquidoUnitario);

    return {
      ...(it.codigoBarras ? { codigoBarras: it.codigoBarras, ean: it.ean } : { ean: null }),
      codigoProduto: it.codigoProduto,
      nomeProduto: it.nomeProduto,
      unidade: it.unidadeMedida,
      unidadeMedida: it.unidadeMedida,
      quantidade: it.quantidade,
      valorUnitario: it.valorUnitario,
      precoUnitario: it.valorUnitario,
      descontoUnitario,
      valorLiquidoUnitario,
      subtotalLiquido,
      imagem: null,
    };
  });

  // 4. Fechamento Financeiro Exato (Centavo a Centavo):
  // total = Σ (quantidade * (valorUnitario - descontoUnitario)) + entrega.taxa
  const valorTotalItens = roundCurrency(
    finalItems.reduce(
      (acc, it) =>
        acc + roundCurrency(it.quantidade * (it.valorUnitario - it.descontoUnitario)),
      0,
    ),
  );
  const taxaEntrega = roundCurrency(
    Math.max(0, parseInovafarmaNumber(input.taxaEntrega, 0)),
  );
  const valorTotalVenda = roundCurrency(valorTotalItens + taxaEntrega);

  // 5. Dicionário de Pagamentos (Regra do PIX)
  let metodosCadastrados = authContext?.metodosPagamentoPreloaded || [];
  if (
    metodosCadastrados.length === 0 &&
    authContext?.token &&
    authContext?.cnpj &&
    sanitizeCnpj(authContext.cnpj).length >= 11
  ) {
    try {
      const fetchedMetodos = await fetchInovafarmaMetodosPagamentos({
        baseUrl: authContext.baseUrl,
        routeId: authContext.routeId,
        token: authContext.token,
        cnpj: authContext.cnpj,
        apiKey: authContext.apiKey,
      });
      metodosCadastrados = fetchedMetodos.metodos;
    } catch {
      metodosCadastrados = [];
    }
  }

  const nowIso = new Date().toISOString();

  const rawPagamentos =
    Array.isArray(input.pagamentos) && input.pagamentos.length > 0
      ? input.pagamentos.map((p) => {
          const resolved = resolveInovafarmaFormaPagamento(
            p.formaPagamento || input.formaPagamentoPadrao || "DINHEIRO",
            metodosCadastrados,
            p.tipo,
          );
          return {
            tipo: resolved.tipo,
            nsu: String(p.codigoAutorizacao || "").trim(),
            bandeiraCartao: String(
              p.bandeira || (resolved.tipo === "D" ? "DINHEIRO" : "VISA"),
            ).trim(),
            receberNaEntrega: resolved.tipo === "D",
            observacao: "",
            formaPagamento: resolved.formaPagamento,
            valor: roundCurrency(parseInovafarmaNumber(p.valor, 0)),
            parcelas: Math.max(1, Math.floor(parseInovafarmaNumber(p.parcelas, 1))),
            dataVencimento: nowIso,
          };
        })
      : (() => {
          const resolved = resolveInovafarmaFormaPagamento(
            input.formaPagamentoPadrao || "PIX",
            metodosCadastrados,
          );
          return [
            {
              tipo: resolved.tipo,
              nsu: "",
              bandeiraCartao: resolved.tipo === "D" ? "DINHEIRO" : "VISA",
              receberNaEntrega: resolved.tipo === "D",
              observacao: "",
              formaPagamento: resolved.formaPagamento,
              valor: valorTotalVenda,
              parcelas: 1,
              dataVencimento: nowIso,
            },
          ];
        })();

  const somaPagamentos = roundCurrency(
    rawPagamentos.reduce((acc, p) => acc + p.valor, 0),
  );

  const diferencaFinanceira = roundCurrency(Math.abs(somaPagamentos - valorTotalVenda));
  if (diferencaFinanceira > 0.001) {
    throw new Error(
      `Divergência financeira bloqueada no envio para o PDV Inovafarma: o somatório dos pagamentos (R$ ${somaPagamentos.toFixed(2)}) não bate com o cálculo líquido dos itens (R$ ${valorTotalItens.toFixed(2)}) + taxa de entrega (R$ ${taxaEntrega.toFixed(2)}) = R$ ${valorTotalVenda.toFixed(2)}.`,
    );
  }

  const codigoVendaOnLine = buildImmutableCodigoVendaOnLine(
    input.codigoVendaOnLine || input.pedidoId,
  );
  const cleanCnpj = resolveEffectiveInovafarmaCnpj(
    input.cnpj || authContext?.cnpj || "",
    authContext?.routeId,
  );
  const resolvedEnt =
    input.ent !== undefined &&
    input.ent !== null &&
    String(input.ent).trim() !== ""
      ? input.ent
      : cleanCnpj || "1";

  const customerName = String(
    input.cliente?.nome || "Cliente Consumidor",
  ).trim();
  const customerCpf = sanitizeCpf(input.cliente?.cpf) || "0";
  const customerPhone = String(input.cliente?.telefone || "")
    .replace(/\D+/g, "")
    .trim();

  const numeroEndereco = String(rawEndereco?.numero || "S/N").trim();
  const complementoEndereco = rawEndereco?.complemento
    ? String(rawEndereco.complemento).trim()
    : "";
  const bairroEndereco = String(rawEndereco?.bairro || "CENTRO").trim();
  const ufEndereco = String(rawEndereco?.uf || "SP")
    .trim()
    .toUpperCase();
  const cepFinal = cep && cep.length >= 8 ? cep : "00000000";
  const logradouroFinal = logradouro || "ENDERECO DE ENTREGA";
  const cidadeFinal = cidade || "CIDADE";
  const mensagemPedido = String(
    input.observacao || `Pedido FarmaFlow #${codigoVendaOnLine}`,
  ).trim();

  // Monta produtos[] exatamente no formato AdicionarVendaPendenteProdutoCommand do Portal PS
  const produtosOficiais = finalItems.map((it) => ({
    codigoProduto: it.codigoProduto,
    nomeProduto: it.nomeProduto,
    quantidade: it.quantidade,
    valorUnitario: it.valorUnitario,
    descontoUnitario: it.descontoUnitario,
    unidade: it.unidadeMedida,
    ean: it.ean || null,
    imagem: null,
  }));

  // Monta entrega.endereco como objeto AdicionarVendaPendenteEntregaEnderecoCommand (nunca string solta!)
  const enderecoEntregaObj: InovafarmaVendaEnderecoEntregaPayload = {
    endereco: logradouroFinal,
    numero: numeroEndereco,
    complemento: complementoEndereco,
    cep: cepFinal,
    referencia: "",
    bairro: bairroEndereco,
    cidade: cidadeFinal,
    estado: ufEndereco,
    destinatario: customerName,
  };

  const payload: InovafarmaVendaPayload = {
    ent: resolvedEnt,
    ...(cleanCnpj ? { cnpj: cleanCnpj } : {}),
    cnpjEmpresa: cleanCnpj,
    codigoVendaOnLine,
    ...(input.pedidoId
      ? { numeroPedido: String(input.pedidoId) }
      : { numeroPedido: codigoVendaOnLine }),
    dataVenda: nowIso,
    dataHora: nowIso,
    dataAdicionaVendaPendente: nowIso,
    nomeCliente: customerName,
    cpfCnpj: customerCpf,
    vendedor: vendedorCodigoOuCpf,
    retirarNaLoja: false,
    mensagem: mensagemPedido,
    taxaEntrega,
    entrega: {
      dataAgendamento: nowIso,
      contato: customerName,
      trocoPara: 0,
      taxa: taxaEntrega,
      telefone: customerPhone,
      celular: customerPhone,
      permitirEnvioMensagemWhatsApp: true,
      retirarNaLoja: false,
      endereco: enderecoEntregaObj,
    },
    ...(input.cliente
      ? {
          cliente: {
            nome: customerName,
            cpf: sanitizeCpf(input.cliente.cpf),
            telefone: customerPhone,
            ...(rawEndereco
              ? {
                  endereco: {
                    logradouro: logradouroFinal,
                    endereco: logradouroFinal,
                    numero: numeroEndereco,
                    ...(complementoEndereco
                      ? { complemento: complementoEndereco }
                      : {}),
                    bairro: bairroEndereco,
                    cidade: cidadeFinal,
                    ...(ufEndereco ? { uf: ufEndereco } : {}),
                    ...(cep ? { cep } : {}),
                  },
                }
              : {}),
          },
        }
      : {}),
    produtos: produtosOficiais,
    itens: finalItems,
    pagamentos: rawPagamentos,
    valorTotalItens,
    valorTotalVenda,
    total: valorTotalVenda,
    ...(input.observacao ? { observacao: String(input.observacao).trim() } : {}),
  };

  return payload;
}

/**
 * Consulta uma venda pelo `codigoVendaOnLine` (ou `erpOrderId`) no Inovafarma (`GET /api/v1/{integracao}/vendaporid/{codigoVendaOnLine}`):
 * - HTTP 204 = venda ainda não registrada no ERP (`found: false`)
 * - HTTP 200 = venda localizada no ERP (`found: true`), extraindo `CODIGOVENDAINOVA`, NF-e, entrega e cancelamento
 */
export async function fetchInovafarmaVendaPorId(params: {
  baseUrl?: string;
  routeId?: string;
  token: string;
  cnpj: string;
  apiKey?: string;
  codigoVendaOnLine: string;
  erpOrderId?: string | number | null;
  valorPedidoFarmaFlow?: number;
  supabaseClient?: SupabaseClient;
  tenantId?: string;
}): Promise<InovafarmaVendaReconciliationResult> {
  const cleanCodigo = String(
    params.codigoVendaOnLine || params.erpOrderId || "",
  ).trim();
  if (!cleanCodigo) {
    throw new Error("codigoVendaOnLine é obrigatório para consultar /vendaporid.");
  }

  const effectiveCnpj = resolveEffectiveInovafarmaCnpj(
    params.cnpj,
    params.routeId,
  );

  const candidatePaths: string[] = [
    `vendaporid/${encodeURIComponent(cleanCodigo)}`,
  ];
  const cleanErpId = String(params.erpOrderId || "").trim();
  if (cleanErpId && cleanErpId !== "0" && cleanErpId !== cleanCodigo) {
    candidatePaths.push(`vendaporid/${encodeURIComponent(cleanErpId)}`);
  }

  let res: {
    status: number;
    data: any;
    empty: boolean;
    endpointUsed: string;
    cnpjSent: string;
    rawPreview?: string;
  };

  try {
    res = await inovafarmaHttpRequest<any>({
      method: "GET",
      baseUrl: params.baseUrl,
      routeId: params.routeId,
      token: params.token,
      cnpj: effectiveCnpj,
      apiKey: params.apiKey,
      resourcePaths: candidatePaths,
      supabaseClient: params.supabaseClient,
      tenantId: params.tenantId,
    });
  } catch (firstErr: any) {
    // Fallback com query string (?id=... / ?codigoVendaOnLine=...) caso o endpoint customizado exija query params
    try {
      res = await inovafarmaHttpRequest<any>({
        method: "GET",
        baseUrl: params.baseUrl,
        routeId: params.routeId,
        token: params.token,
        cnpj: effectiveCnpj,
        apiKey: params.apiKey,
        resourcePaths: ["vendaporid"],
        queryParams: {
          ...(cleanErpId && /^\d+$/.test(cleanErpId)
            ? { id: Number(cleanErpId) }
            : {}),
          codigoVendaOnLine: cleanCodigo,
        },
        supabaseClient: params.supabaseClient,
        tenantId: params.tenantId,
      });
    } catch {
      throw firstErr;
    }
  }

  if (res.empty || res.status === 204 || !res.data) {
    return {
      found: false,
      httpStatus: 204,
      codigoVendaOnLine: cleanCodigo,
      codigoVendaInova: null,
      numeroNotaFiscal: null,
      chaveAcessoNotaFiscal: null,
      valorNotaFiscal: null,
      valorPedidoFarmaFlow:
        params.valorPedidoFarmaFlow !== undefined
          ? roundCurrency(params.valorPedidoFarmaFlow)
          : null,
      divergenciaNotaFiscal: false,
      diferencaValorNotaFiscal: 0,
      enviadoParaEntrega: false,
      entregaFinalizada: false,
      vendaEliminada: false,
      statusFarmaFlowSugerido: "enviado_ao_pdv",
    };
  }

  const record = Array.isArray(res.data) ? res.data[0] : res.data;
  if (!record || typeof record !== "object") {
    return {
      found: false,
      httpStatus: 204,
      codigoVendaOnLine: cleanCodigo,
      codigoVendaInova: null,
      numeroNotaFiscal: null,
      chaveAcessoNotaFiscal: null,
      valorNotaFiscal: null,
      valorPedidoFarmaFlow:
        params.valorPedidoFarmaFlow !== undefined
          ? roundCurrency(params.valorPedidoFarmaFlow)
          : null,
      divergenciaNotaFiscal: false,
      diferencaValorNotaFiscal: 0,
      enviadoParaEntrega: false,
      entregaFinalizada: false,
      vendaEliminada: false,
      statusFarmaFlowSugerido: "enviado_ao_pdv",
    };
  }

  const rawCodigoVendaInova = String(
    record.CODIGOVENDAINOVA ??
      record.codigoVendaInova ??
      record.codigo_venda_inova ??
      record.CODIGOVENDA ??
      record.codigoVenda ??
      "",
  ).trim();
  const codigoVendaInova =
    rawCodigoVendaInova && rawCodigoVendaInova !== "0"
      ? rawCodigoVendaInova
      : null;

  const numeroNotaFiscal =
    String(
      record.NUMERONOTAFISCAL ??
        record.numeroNotaFiscal ??
        record.numero_nota_fiscal ??
        "",
    ).trim() || null;

  const chaveAcessoNotaFiscal =
    String(
      record.CHAVEACESSONOTAFISCAL ??
        record.chaveAcessoNotaFiscal ??
        record.chave_acesso_nota_fiscal ??
        "",
    ).trim() || null;

  const rawValorNf =
    record.VALORNOTAFISCAL ??
    record.valorNotaFiscal ??
    record.valor_nota_fiscal ??
    record.VALORTOTAL ??
    record.valorTotal;
  const parsedValorNf = parseInovafarmaNumber(rawValorNf, -1);
  const valorNotaFiscal = parsedValorNf >= 0 ? roundCurrency(parsedValorNf) : null;

  const enviadoParaEntrega = Boolean(
    record.ENVIADOPARAENTREGA ?? record.enviadoParaEntrega ?? false,
  );
  const entregaFinalizada = Boolean(
    record.ENTREGAFINALIZADA ?? record.entregaFinalizada ?? false,
  );
  const vendaEliminada = Boolean(
    record.VENDAELIMINADA ?? record.vendaEliminada ?? false,
  );

  const valorEsperado =
    params.valorPedidoFarmaFlow !== undefined && params.valorPedidoFarmaFlow !== null
      ? roundCurrency(Number(params.valorPedidoFarmaFlow))
      : null;

  let divergenciaNotaFiscal = false;
  let diferencaValorNotaFiscal = 0;
  if (valorNotaFiscal !== null && valorEsperado !== null && valorNotaFiscal > 0) {
    diferencaValorNotaFiscal = roundCurrency(Math.abs(valorNotaFiscal - valorEsperado));
    divergenciaNotaFiscal = diferencaValorNotaFiscal > 0.01;
  }

  let statusFarmaFlowSugerido = "enviado_ao_pdv";
  if (vendaEliminada) {
    statusFarmaFlowSugerido = "cancelled";
  } else if (entregaFinalizada) {
    statusFarmaFlowSugerido = "concluido_no_pdv";
  } else if (enviadoParaEntrega) {
    statusFarmaFlowSugerido = "dispatched";
  } else if (codigoVendaInova || numeroNotaFiscal) {
    statusFarmaFlowSugerido = "impresso_no_pdv";
  }

  return {
    found: true,
    httpStatus: 200,
    codigoVendaOnLine: cleanCodigo,
    codigoVendaInova,
    numeroNotaFiscal,
    chaveAcessoNotaFiscal,
    valorNotaFiscal,
    valorPedidoFarmaFlow: valorEsperado,
    divergenciaNotaFiscal,
    diferencaValorNotaFiscal,
    enviadoParaEntrega,
    entregaFinalizada,
    vendaEliminada,
    statusFarmaFlowSugerido,
    rawErpData: record,
  };
}

/**
 * Executa o checklist completo e envia uma venda (`POST /api/v1/{integracao}/Venda`) para o Inovafarma:
 * 1. Verifica conectividade em `GET /api/v1/{integracao}/server` (quando `checkServerConnectivity !== false`).
 * 2. Deduplicação: consulta `GET /api/v1/{integracao}/vendaporid/{codigoVendaOnLine}` antes de enviar/reenviar.
 * 3. Envia `POST /api/v1/{integracao}/Venda` (case-sensitive oficial com V maiúsculo) passando pelo wrapper global (que valida `{ sucesso: false }`).
 */
export async function sendInovafarmaVenda(params: {
  baseUrl?: string;
  routeId?: string;
  token: string;
  cnpj: string;
  apiKey?: string;
  venda: InovafarmaVendaInput;
  checkServerConnectivity?: boolean;
  skipDeduplicationCheck?: boolean;
  supabaseClient?: SupabaseClient;
  tenantId?: string;
}): Promise<{
  success: boolean;
  alreadyExistsInErp?: boolean;
  endpointUsed: string;
  codigoVendaOnLine: string;
  codigoVendaInova?: string | null;
  payloadEnviado: InovafarmaVendaPayload;
  response: any;
}> {
  const effectiveCnpj = resolveEffectiveInovafarmaCnpj(
    params.venda.cnpj || params.cnpj,
    params.routeId,
  );
  const payloadEnviado = await buildInovafarmaVendaPayload(
    {
      ...params.venda,
      cnpj: effectiveCnpj,
      ent: params.venda.ent ?? effectiveCnpj ?? "1",
    },
    {
      baseUrl: params.baseUrl,
      routeId: params.routeId,
      token: params.token,
      cnpj: effectiveCnpj,
      apiKey: params.apiKey,
    },
  );

  // 1. Checklist de Conectividade: GET /api/v1/{integracao}/server
  if (params.checkServerConnectivity) {
    try {
      await checkInovafarmaServerConnectivity({
        baseUrl: params.baseUrl,
        routeId: params.routeId,
        token: params.token,
        cnpj: effectiveCnpj,
        apiKey: params.apiKey,
        supabaseClient: params.supabaseClient,
        tenantId: params.tenantId,
      });
    } catch (serverErr: any) {
      console.warn(
        "[Inovafarma Venda] Aviso na verificação prévia de /server:",
        serverErr?.message,
      );
    }
  }

  // 2. Checklist de Deduplicação: consulta GET /vendaporid/{codigoVendaOnLine} antes de enviar/reenviar
  if (!params.skipDeduplicationCheck && payloadEnviado.codigoVendaOnLine) {
    try {
      const existingCheck = await fetchInovafarmaVendaPorId({
        baseUrl: params.baseUrl,
        routeId: params.routeId,
        token: params.token,
        cnpj: effectiveCnpj,
        apiKey: params.apiKey,
        codigoVendaOnLine: payloadEnviado.codigoVendaOnLine,
        valorPedidoFarmaFlow: payloadEnviado.valorTotalVenda,
        supabaseClient: params.supabaseClient,
        tenantId: params.tenantId,
      });

      if (existingCheck.found && existingCheck.httpStatus === 200) {
        return {
          success: true,
          alreadyExistsInErp: true,
          endpointUsed: `/vendaporid/${payloadEnviado.codigoVendaOnLine}`,
          codigoVendaOnLine: payloadEnviado.codigoVendaOnLine,
          codigoVendaInova: existingCheck.codigoVendaInova,
          payloadEnviado,
          response: existingCheck.rawErpData,
        };
      }
    } catch {
      // Se o servidor mock/custom não implementar /vendaporid, prossegue para o POST /Venda
    }
  }

  // 3. Garante explicitamente a propriedade `ent` e `cnpjEmpresa` na raiz do JSON e registra console.log para depuração antes do POST /Venda
  const explicitRootPayload: InovafarmaVendaPayload = {
    ent:
      payloadEnviado.ent !== undefined &&
      payloadEnviado.ent !== null &&
      String(payloadEnviado.ent).trim() !== ""
        ? payloadEnviado.ent
        : effectiveCnpj || "1",
    ...payloadEnviado,
    cnpjEmpresa: effectiveCnpj,
  };
  explicitRootPayload.ent =
    payloadEnviado.ent !== undefined &&
    payloadEnviado.ent !== null &&
    String(payloadEnviado.ent).trim() !== ""
      ? payloadEnviado.ent
      : effectiveCnpj || "1";

  console.log(
    `[Inovafarma Venda] Payload exato antes do envio (POST /api/v1/${params.routeId || INOVAFARMA_DEFAULT_ROUTE_ID}/Venda):`,
    JSON.stringify(explicitRootPayload, null, 2),
  );

  // Dispara POST /api/v1/{integracao}/Venda (rota case-sensitive oficial com V maiúsculo)
  const res = await inovafarmaHttpRequest<any>({
    method: "POST",
    baseUrl: params.baseUrl,
    routeId: params.routeId,
    token: params.token,
    cnpj: effectiveCnpj,
    apiKey: params.apiKey,
    resourcePaths: ["Venda"],
    body: explicitRootPayload,
    supabaseClient: params.supabaseClient,
    tenantId: params.tenantId,
  });

  const rawCodigoVendaInova = String(
    res.data?.CODIGOVENDAINOVA ??
      res.data?.codigoVendaInova ??
      res.data?.codigo_venda_inova ??
      res.data?.codigoVenda ??
      "",
  ).trim();
  const codigoVendaInova =
    rawCodigoVendaInova && rawCodigoVendaInova !== "0"
      ? rawCodigoVendaInova
      : null;

  return {
    success: true,
    alreadyExistsInErp: false,
    endpointUsed: res.endpointUsed,
    codigoVendaOnLine: explicitRootPayload.codigoVendaOnLine,
    codigoVendaInova,
    payloadEnviado: explicitRootPayload,
    response: res.data ?? { ok: true },
  };
}

/**
 * Converte um registro de pedido (`orders`) do banco Supabase em `InovafarmaVendaInput` e envia para `POST /api/v1/{integracao}/Venda`.
 * Usado tanto pela rota `/api/integration/inovafarma/venda` quanto pela conciliação `/reconcile` para pedidos pendentes sem `codigo_venda_inova`.
 */
export async function sendDatabaseOrderToInovafarma(params: {
  supabaseClient: SupabaseClient;
  tenantId: string;
  order: any;
  tenantSettings?: any;
  baseUrl: string;
  routeId: string;
  token: string;
  cnpj: string;
  apiKey?: string;
}): Promise<{
  success: boolean;
  codigoVendaOnLine: string;
  codigoVendaInova: string | null;
  endpointUsed?: string;
  error?: string;
}> {
  const { supabaseClient, tenantId, order, tenantSettings } = params;
  const effectiveCnpj = resolveEffectiveInovafarmaCnpj(
    params.cnpj,
    params.routeId,
  );

  // Carrega order_items + products se ainda não vieram no objeto order
  let targetOrder = order;
  if (
    !Array.isArray(targetOrder.order_items) &&
    !Array.isArray(targetOrder.items)
  ) {
    const { data: fullOrder } = await supabaseClient
      .from("orders")
      .select(
        `
        *,
        order_items (
          quantity,
          unit_price,
          products (
            name,
            barcode,
            internal_code
          )
        ),
        customers (
          name,
          phone,
          cpf,
          address,
          address_number,
          neighborhood,
          city,
          cep
        )
      `,
      )
      .eq("id", order.id)
      .eq("tenant_id", tenantId)
      .maybeSingle();
    if (fullOrder) {
      targetOrder = fullOrder;
    }
  }

  const customer = targetOrder.customers || targetOrder.customer || {};
  const items = targetOrder.order_items || targetOrder.items || [];

  if (!Array.isArray(items) || items.length === 0) {
    return {
      success: false,
      codigoVendaOnLine: buildImmutableCodigoVendaOnLine(
        targetOrder.codigo_venda_online ||
          targetOrder.codigoVendaOnLine ||
          targetOrder.id,
      ),
      codigoVendaInova: null,
      error: `Pedido #${targetOrder.id} não possui itens para envio ao Inovafarma.`,
    };
  }

  const rawItemsForVenda: InovafarmaVendaItemInput[] = items.map(
    (item: any, idx: number) => {
      const barcode =
        item.products?.barcode ||
        item.barcode ||
        item.product?.barcode ||
        item.ean ||
        "";
      const internalCode =
        item.products?.internal_code ||
        item.internal_code ||
        item.internalCode ||
        item.product?.internalCode ||
        item.erpProductId ||
        barcode ||
        String(idx + 1);
      const nomeItem =
        item.products?.name ||
        item.name ||
        item.productName ||
        item.product?.name ||
        `PRODUTO ${internalCode}`;
      const unidadeMedida =
        item.unidadeMedida ||
        item.unitMeasure ||
        item.unit_measure ||
        item.product?.unitMeasure ||
        "UN";
      const quantidade = Math.max(
        1,
        Number(item.quantity || item.quantidade || 1),
      );
      const precoUnitario = Math.max(
        0.01,
        Number(item.unit_price ?? item.price ?? item.preco_unitario ?? 0.01),
      );
      const descontoUnitario = Math.max(
        0,
        Number(
          item.descontoUnitario ??
            item.unit_discount ??
            item.discount_per_unit ??
            0,
        ),
      );
      return {
        ean: sanitizeInovafarmaEan(barcode),
        codigoProduto: String(internalCode || barcode || idx + 1).trim(),
        nome: String(nomeItem).trim(),
        unidadeMedida,
        quantidade,
        precoUnitario,
        descontoUnitario,
      };
    },
  );

  const taxaEntrega = roundCurrency(
    Math.max(
      0,
      Number(
        targetOrder.deliveryFee ??
          targetOrder.delivery_fee ??
          targetOrder.taxa_entrega ??
          0,
      ),
    ),
  );

  const somaBrutaItens = roundCurrency(
    rawItemsForVenda.reduce(
      (acc: number, it) =>
        acc +
        roundCurrency(
          (it.precoUnitario - (it.descontoUnitario || 0)) * it.quantidade,
        ),
      0,
    ),
  );

  const valorTotalPedido = roundCurrency(
    Number(
      targetOrder.total ??
        targetOrder.total_amount ??
        targetOrder.valor_total ??
        somaBrutaItens + taxaEntrega,
    ),
  );

  const explicitOrderDiscount = roundCurrency(
    Number(
      targetOrder.discount ??
        targetOrder.discount_amount ??
        targetOrder.coupon_discount ??
        targetOrder.desconto ??
        0,
    ),
  );
  const implicitDiscount = roundCurrency(
    Math.max(0, somaBrutaItens + taxaEntrega - valorTotalPedido),
  );
  const descontoGlobalParaDistribuir =
    explicitOrderDiscount > 0 ? explicitOrderDiscount : implicitDiscount;

  const codigoVendaOnLine = buildImmutableCodigoVendaOnLine(
    targetOrder.codigo_venda_online ||
      targetOrder.codigoVendaOnLine ||
      targetOrder.id,
  );

  const formaPagamento = String(
    targetOrder.paymentMethod ||
      targetOrder.payment_method ||
      targetOrder.forma_pagamento ||
      customer.paymentMethod ||
      "PIX",
  ).trim();

  const rawAddress =
    customer.address ||
    customer.street ||
    customer.rua ||
    targetOrder.address ||
    tenantSettings?.street ||
    tenantSettings?.full_address ||
    "ENDERECO DE ENTREGA";

  const rawCep =
    String(
      customer.cep ||
        customer.zipCode ||
        tenantSettings?.cep ||
        "00000000",
    )
      .replace(/\D+/g, "")
      .trim() || "00000000";

  const rawCity =
    customer.city ||
    customer.cidade ||
    tenantSettings?.city ||
    "CIDADE";

  const vendaInput: InovafarmaVendaInput = {
    ent: effectiveCnpj || "1",
    cnpj: effectiveCnpj,
    pedidoId: codigoVendaOnLine,
    codigoVendaOnLine,
    vendedor:
      targetOrder.seller_code ??
      targetOrder.seller_cpf ??
      targetOrder.vendedor_codigo ??
      targetOrder.vendedor_cpf ??
      targetOrder.vendedor,
    retirarNaLoja: false,
    cliente: {
      nome:
        customer.name ||
        customer.nome ||
        targetOrder.customer_name ||
        "Cliente Consumidor",
      cpf: customer.cpf || targetOrder.customer_cpf || "",
      telefone:
        customer.phone ||
        customer.telefone ||
        targetOrder.customer_phone ||
        "",
      endereco: {
        logradouro: rawAddress,
        endereco: rawAddress,
        numero:
          customer.address_number ||
          customer.addressNumber ||
          customer.number ||
          customer.numero ||
          "S/N",
        bairro:
          customer.neighborhood ||
          customer.bairro ||
          tenantSettings?.neighborhood ||
          "CENTRO",
        cidade: rawCity,
        uf:
          customer.state ||
          customer.uf ||
          tenantSettings?.state ||
          "SP",
        cep: rawCep,
      },
    },
    itens: rawItemsForVenda,
    descontoGlobal: descontoGlobalParaDistribuir,
    taxaEntrega,
    formaPagamentoPadrao: formaPagamento,
    observacao:
      targetOrder.observation ||
      targetOrder.notes ||
      targetOrder.observacao ||
      `Pedido FarmaFlow #${codigoVendaOnLine}`,
  };

  try {
    const sent = await sendInovafarmaVenda({
      baseUrl: params.baseUrl,
      routeId: params.routeId,
      token: params.token,
      cnpj: effectiveCnpj,
      apiKey: params.apiKey,
      tenantId,
      supabaseClient,
      venda: vendaInput,
    });

    const updatePayload: Record<string, any> = {
      codigo_venda_online: sent.codigoVendaOnLine,
    };
    if (sent.codigoVendaInova) {
      updatePayload.codigo_venda_inova = sent.codigoVendaInova;
    }

    await supabaseClient
      .from("orders")
      .update(updatePayload)
      .eq("id", targetOrder.id)
      .eq("tenant_id", tenantId);

    return {
      success: true,
      codigoVendaOnLine: sent.codigoVendaOnLine,
      codigoVendaInova: sent.codigoVendaInova || null,
      endpointUsed: sent.endpointUsed,
    };
  } catch (err: any) {
    const errMsg = String(err?.message || "Erro ao enviar POST /Venda").slice(
      0,
      2000,
    );
    return {
      success: false,
      codigoVendaOnLine,
      codigoVendaInova: null,
      error: errMsg,
    };
  }
}

export interface ReconcileInovafarmaParams {
  supabaseClient?: SupabaseClient;
  tenantId: string;
  orderId?: string;
  orderIds?: string[];
  codigoVendaOnLine?: string;
  baseUrl?: string;
  routeId?: string;
  cnpj?: string;
  apiKey?: string;
}

/**
 * Concilia os pedidos enviados de uma farmácia (`GET /api/v1/{integracao}/vendaporid/{codigoVendaOnLine}`):
 * - Se um pedido com status `enviado_ao_pdv` (ou `confirmed`/`dispatched`) ainda não possuir `codigo_venda_inova` / `erp_order_id`,
 *   tenta PRIMEIRO enviar o pedido pendente via `POST /api/v1/{integracao}/Venda`!
 * - Em seguida, consulta `GET /api/v1/{integracao}/vendaporid/{codigoVendaOnLine}` para atualizar `CODIGOVENDAINOVA`,
 *   dados da Nota Fiscal (`NUMERONOTAFISCAL`, `CHAVEACESSONOTAFISCAL`), status de entrega (`ENVIADOPARAENTREGA`, `ENTREGAFINALIZADA`)
 *   e cancelamento (`VENDAELIMINADA: true`).
 * - Aceita tanto `reconcilePendingInovafarmaOrders(params)` quanto `reconcilePendingInovafarmaOrders(supabaseClient, params)`.
 */
export async function reconcilePendingInovafarmaOrders(
  firstArg:
    | SupabaseClient
    | (ReconcileInovafarmaParams & { supabaseClient: SupabaseClient }),
  secondArg?: ReconcileInovafarmaParams,
): Promise<{
  success: boolean;
  tenantId: string;
  totalChecked: number;
  sentPendingCount: number;
  reconciledCount: number;
  cancelledInErpCount: number;
  eliminatedCount: number;
  divergentInvoicesCount: number;
  divergenceCount: number;
  sendErrors: string[];
  details: string;
  results: Array<InovafarmaVendaReconciliationResult & { orderId?: string }>;
}> {
  const params: ReconcileInovafarmaParams & { supabaseClient: SupabaseClient } =
    secondArg
      ? {
          ...secondArg,
          supabaseClient: firstArg as SupabaseClient,
        }
      : (firstArg as ReconcileInovafarmaParams & {
          supabaseClient: SupabaseClient;
        });

  const supabaseClient = params.supabaseClient;
  const tenantId = String(params.tenantId || "").trim();

  if (!supabaseClient || !tenantId) {
    throw new Error(
      "O identificador da farmácia (tenantId) é obrigatório para conciliar vendas no Inovafarma.",
    );
  }

  const resolved = await resolveTenantInovafarmaToken({
    supabaseClient,
    tenantId,
    baseUrlOverride: params.baseUrl,
    routeIdOverride: params.routeId,
    cnpjOverride: params.cnpj,
    apiKeyOverride: params.apiKey,
  });

  if (!resolved.token || !resolved.cnpj) {
    throw new Error(
      "Credenciais do Inovafarma (Login/Senha ou Token + CNPJ) não configuradas para conciliar vendas.",
    );
  }

  if (params.codigoVendaOnLine && !params.orderId) {
    const singleCheck = await fetchInovafarmaVendaPorId({
      baseUrl: resolved.baseUrl,
      routeId: resolved.routeId,
      token: resolved.token,
      cnpj: resolved.cnpj,
      apiKey: resolved.apiKey,
      codigoVendaOnLine: params.codigoVendaOnLine,
      supabaseClient,
      tenantId,
    });
    return {
      success: true,
      tenantId,
      totalChecked: 1,
      sentPendingCount: 0,
      reconciledCount: singleCheck.found ? 1 : 0,
      cancelledInErpCount: singleCheck.vendaEliminada ? 1 : 0,
      eliminatedCount: singleCheck.vendaEliminada ? 1 : 0,
      divergentInvoicesCount: singleCheck.divergenciaNotaFiscal ? 1 : 0,
      divergenceCount: singleCheck.divergenciaNotaFiscal ? 1 : 0,
      sendErrors: [],
      details: singleCheck.found
        ? `Venda ${params.codigoVendaOnLine} localizada no Inovafarma (CODIGOVENDAINOVA: ${singleCheck.codigoVendaInova || "processando"}).`
        : `Venda ${params.codigoVendaOnLine} ainda em processamento na fila do Inovafarma (HTTP 204).`,
      results: [singleCheck],
    };
  }

  let ordersToReconcile: any[] = [];
  if (params.orderId) {
    const { data: singleOrder } = await supabaseClient
      .from("orders")
      .select("*")
      .eq("id", params.orderId)
      .eq("tenant_id", tenantId)
      .maybeSingle();
    if (singleOrder) ordersToReconcile = [singleOrder];
  } else if (Array.isArray(params.orderIds) && params.orderIds.length > 0) {
    const { data: selectedOrders } = await supabaseClient
      .from("orders")
      .select("*")
      .eq("tenant_id", tenantId)
      .in("id", params.orderIds);
    ordersToReconcile = selectedOrders || [];
  } else {
    const { data: candidateOrders } = await supabaseClient
      .from("orders")
      .select("*")
      .eq("tenant_id", tenantId)
      .in("status", [
        "enviado_ao_pdv",
        "impresso_no_pdv",
        "confirmed",
        "dispatched",
      ])
      .order("created_at", { ascending: false })
      .limit(30);

    ordersToReconcile = (candidateOrders || []).filter((o: any) => {
      const isFinalized =
        o.status === "concluido_no_pdv" || o.status === "cancelled";
      return !isFinalized;
    });
  }

  const results: Array<
    InovafarmaVendaReconciliationResult & { orderId?: string }
  > = [];
  let sentPendingCount = 0;
  let reconciledCount = 0;
  let cancelledInErpCount = 0;
  let divergentInvoicesCount = 0;
  const sendErrors: string[] = [];

  for (const order of ordersToReconcile) {
    let codigoOnline = buildImmutableCodigoVendaOnLine(
      order.codigo_venda_online || order.codigoVendaOnLine || order.id,
    );
    let currentErpOrderId = String(
      order.codigo_venda_inova ??
        order.codigoVendaInova ??
        order.erp_order_id ??
        order.erpOrderId ??
        "",
    ).trim();
    if (currentErpOrderId === "0") {
      currentErpOrderId = "";
    }

    let sentInThisRun = false;
    let sendErrorForOrder: string | null = null;

    // Se o pedido ainda não possui ID definitivo do ERP (codigo_venda_inova / erp_order_id),
    // tenta PRIMEIRO enviar o pedido pendente via POST /api/v1/{integracao}/Venda!
    if (!currentErpOrderId) {
      const sendAttempt = await sendDatabaseOrderToInovafarma({
        supabaseClient,
        tenantId,
        order,
        tenantSettings: resolved.tenant,
        baseUrl: resolved.baseUrl,
        routeId: resolved.routeId,
        token: resolved.token,
        cnpj: resolved.cnpj,
        apiKey: resolved.apiKey,
      });

      codigoOnline = sendAttempt.codigoVendaOnLine || codigoOnline;
      if (sendAttempt.success) {
        sentPendingCount++;
        sentInThisRun = true;
        if (sendAttempt.codigoVendaInova) {
          currentErpOrderId = sendAttempt.codigoVendaInova;
        }
      } else if (sendAttempt.error) {
        sendErrorForOrder = sendAttempt.error;
        sendErrors.push(`Pedido #${order.id}: ${sendAttempt.error}`);
      }
    }

    const orderTotal = roundCurrency(
      Number(order.total ?? order.total_amount ?? order.valor_total ?? 0),
    );

    try {
      const check = await fetchInovafarmaVendaPorId({
        baseUrl: resolved.baseUrl,
        routeId: resolved.routeId,
        token: resolved.token,
        cnpj: resolved.cnpj,
        apiKey: resolved.apiKey,
        codigoVendaOnLine: codigoOnline,
        erpOrderId: currentErpOrderId || undefined,
        valorPedidoFarmaFlow: orderTotal,
        supabaseClient,
        tenantId,
      });

      if (check.found) {
        reconciledCount++;
        if (check.vendaEliminada) cancelledInErpCount++;
        if (check.divergenciaNotaFiscal) divergentInvoicesCount++;

        const updateFields: Record<string, any> = {
          status: check.statusFarmaFlowSugerido,
          codigo_venda_online: codigoOnline,
          codigo_venda_inova: check.codigoVendaInova || currentErpOrderId || null,
          numero_nota_fiscal: check.numeroNotaFiscal,
          chave_acesso_nota_fiscal: check.chaveAcessoNotaFiscal,
          valor_nota_fiscal: check.valorNotaFiscal,
          divergencia_nota_fiscal: check.divergenciaNotaFiscal,
        };

        const { error: updErr } = await supabaseClient
          .from("orders")
          .update(updateFields)
          .eq("id", order.id)
          .eq("tenant_id", tenantId);

        if (updErr) {
          await supabaseClient
            .from("orders")
            .update({ status: check.statusFarmaFlowSugerido })
            .eq("id", order.id)
            .eq("tenant_id", tenantId);
        }

        await supabaseClient.from("integration_logs").insert({
          tenant_id: tenantId,
          endpoint: `/vendaporid/${codigoOnline}`,
          payload: {
            orderId: order.id,
            codigoVendaOnLine: codigoOnline,
            codigoVendaInova: check.codigoVendaInova,
            sentInThisRun,
            numeroNotaFiscal: check.numeroNotaFiscal,
            chaveAcessoNotaFiscal: check.chaveAcessoNotaFiscal,
            valorNotaFiscal: check.valorNotaFiscal,
            valorPedidoFarmaFlow: orderTotal,
            divergenciaNotaFiscal: check.divergenciaNotaFiscal,
            diferencaValorNotaFiscal: check.diferencaValorNotaFiscal,
            enviadoParaEntrega: check.enviadoParaEntrega,
            entregaFinalizada: check.entregaFinalizada,
            vendaEliminada: check.vendaEliminada,
          },
          status: check.divergenciaNotaFiscal ? "FAILED" : "SUCCESS",
          error_message: check.divergenciaNotaFiscal
            ? `Divergência financeira na Nota Fiscal: Pedido R$ ${orderTotal.toFixed(2)} vs NF-e R$ ${(check.valorNotaFiscal || 0).toFixed(2)}`
            : check.vendaEliminada
              ? "Venda eliminada/cancelada no balcão do PDV Inovafarma (VENDAELIMINADA: true)."
              : undefined,
        });
      }

      results.push({
        ...check,
        orderId: order.id,
        sentInThisRun,
        sendError: sendErrorForOrder,
      });
    } catch (reconcileErr: any) {
      const errDetail = String(
        reconcileErr?.message || "Erro ao consultar /vendaporid",
      ).slice(0, 2000);
      sendErrors.push(`Pedido #${order.id} (/vendaporid): ${errDetail}`);
      results.push({
        found: false,
        httpStatus: 400,
        codigoVendaOnLine: codigoOnline,
        codigoVendaInova: currentErpOrderId || null,
        sentInThisRun,
        sendError: sendErrorForOrder || errDetail,
        numeroNotaFiscal: null,
        chaveAcessoNotaFiscal: null,
        valorNotaFiscal: null,
        valorPedidoFarmaFlow: orderTotal,
        divergenciaNotaFiscal: false,
        diferencaValorNotaFiscal: 0,
        enviadoParaEntrega: false,
        entregaFinalizada: false,
        vendaEliminada: false,
        statusFarmaFlowSugerido: order.status || "enviado_ao_pdv",
        orderId: order.id,
      });
    }
  }

  const summaryParts = [
    `Pedidos verificados: ${ordersToReconcile.length}`,
    `Enviados agora (POST /Venda): ${sentPendingCount}`,
    `Confirmados no PDV (/vendaporid): ${reconciledCount}`,
    `Cancelados (VENDAELIMINADA): ${cancelledInErpCount}`,
    `Divergência de NF-e: ${divergentInvoicesCount}`,
  ];
  if (sendErrors.length > 0) {
    summaryParts.push(`Erros reportados pela API: ${sendErrors.join(" | ")}`);
  }

  // Só registra heartbeat real se houve pelo menos uma chamada bem-sucedida à API externa; em caso de falha total, registra erro
  if (
    ordersToReconcile.length > 0 &&
    (sentPendingCount > 0 || reconciledCount > 0 || cancelledInErpCount > 0)
  ) {
    await touchInovafarmaHeartbeat(supabaseClient, tenantId);
  } else if (
    sendErrors.length > 0 &&
    sentPendingCount === 0 &&
    reconciledCount === 0
  ) {
    await recordInovafarmaApiError(supabaseClient, tenantId, sendErrors[0]);
  }

  return {
    success: true,
    tenantId,
    totalChecked: ordersToReconcile.length,
    sentPendingCount,
    reconciledCount,
    cancelledInErpCount,
    eliminatedCount: cancelledInErpCount,
    divergentInvoicesCount,
    divergenceCount: divergentInvoicesCount,
    sendErrors,
    details: summaryParts.join(" | ").slice(0, 2000),
    results,
  };
}

/**
 * Sincroniza em lote (upsert) os produtos do Inovafarma (`/produtos` ou `/produtosalterados`)
 * na tabela `products` do Supabase, vinculando ao `tenant_id` da farmácia:
 * - Salva obrigatoriamente o `CODIGOPRODUTO` (`internal_code`), unificando produtos repetidos por `EANADICIONAL`.
 * - Usa `MENORPRECOVENDA` como preço final de venda e `PRECOVENDA` como preço "De" (`original_price`), respeitando `ignore_erp_prices`.
 * - Copia `UNIDADEMEDIDA` (2 ou 3 caracteres: `UN`, `CX`, etc.).
 * - Atualiza o watermark `last_product_sync` com a maior `DATAATUALIZACAOPRODUTO` recebida.
 */
export async function syncInovafarmaProductsToSupabase(
  supabaseClient: SupabaseClient,
  options: InovafarmaSyncOptions,
  classifyTaxonomyFn?: (
    name: string,
    category?: string,
  ) => { department?: string; category?: string; subcategory?: string },
): Promise<InovafarmaSyncResult> {
  const { tenantId } = options;
  const syncedAt = new Date().toISOString();

  if (!tenantId) {
    throw new Error(
      "tenant_id da farmácia é obrigatório para sincronização com o Inovafarma.",
    );
  }

  const { data: tenant, error: tenantError } = await supabaseClient
    .from("tenants")
    .select("*")
    .eq("id", tenantId)
    .single();

  if (tenantError || !tenant) {
    throw new Error(
      `Farmácia não encontrada no banco de dados (${tenantError?.message || tenantId}).`,
    );
  }

  const cfg = extractTenantErpConfig(tenant);
  const parsedUrlAndRoute = parseInovafarmaUrlAndRoute(
    options.erpUrl || cfg.erp_base_url || INOVAFARMA_DEFAULT_API_URL,
    options.erpRouteId || cfg.erp_route_id || INOVAFARMA_DEFAULT_ROUTE_ID,
  );
  const effectiveUrl = parsedUrlAndRoute.origin;
  const effectiveRouteId = parsedUrlAndRoute.slug;
  const effectiveCnpj = resolveEffectiveInovafarmaCnpj(
    options.cnpj || cfg.erp_cnpj || "",
    effectiveRouteId,
  );
  const effectiveApiKey = (options.apiKey ?? cfg.erp_api_key ?? "").trim();
  const ignoreErpPrices =
    options.ignoreErpPrices !== undefined
      ? Boolean(options.ignoreErpPrices)
      : cfg.ignore_erp_prices;

  const savedLogin = (options.apiLogin || cfg.erp_login).trim();
  const savedPassword =
    options.apiPassword && !isMaskedErpPassword(options.apiPassword)
      ? String(options.apiPassword).trim()
      : cfg.erp_password;

  let effectiveToken = (
    options.apiToken ||
    cfg.erp_access_token ||
    tenant.integration_token ||
    ""
  ).trim();

  let rawProducts: InovafarmaRawProduct[] = [];
  let endpointUsed = "payload_direto";
  let httpStatus = 200;
  let cnpjSent = effectiveCnpj;
  let rawResponsePreview: string | undefined;
  let highestUpdatedAtWatermark = "";
  let partial = false;
  let nextOffset: number | null = null;

  try {
    // Reutiliza o token válido por 30 dias em cache ou gera um novo em POST /api/login se ausente/expirado
    if (
      (!Array.isArray(options.productsOverride) || options.productsOverride.length === 0) &&
      savedLogin &&
      savedPassword
    ) {
      const loginResult = await authenticateInovafarma({
        supabaseClient,
        tenantId,
        baseUrl: effectiveUrl,
        routeId: effectiveRouteId,
        cnpj: effectiveCnpj,
        login: savedLogin,
        password: savedPassword,
        apiKey: effectiveApiKey,
      });
      effectiveToken = loginResult.accessToken;
    }

    const effectiveOffset =
      options.offset !== undefined && Number(options.offset) >= 1
        ? Math.floor(Number(options.offset))
        : 1;
    const effectiveLimit =
      options.limit !== undefined && Number(options.limit) >= 1
        ? Math.min(500, Math.floor(Number(options.limit)))
        : 500;
    const effectiveMaxPages =
      options.maxPages !== undefined && Number(options.maxPages) >= 1
        ? Math.min(3, Math.floor(Number(options.maxPages)))
        : 3;

    if (Array.isArray(options.productsOverride) && options.productsOverride.length > 0) {
      rawProducts = options.productsOverride;
      endpointUsed = "push_payload";
      httpStatus = 200;
      partial = false;
      nextOffset = null;
    } else if (options.mode === "delta" || (options.inicial && options.final)) {
      const fetched = await fetchInovafarmaProdutosAlterados({
        baseUrl: effectiveUrl,
        routeId: effectiveRouteId,
        token: effectiveToken,
        cnpj: effectiveCnpj,
        apiKey: effectiveApiKey,
        inicial: options.inicial,
        final: options.final,
        lastProductSyncWatermark: cfg.last_product_sync,
        offset: effectiveOffset,
        limit: effectiveLimit,
        maxPages: effectiveMaxPages,
        maxDurationMs: 14000,
        supabaseClient,
        tenantId,
        login: savedLogin,
        password: savedPassword,
      });
      rawProducts = fetched.products;
      endpointUsed = fetched.endpointUsed;
      httpStatus = fetched.httpStatus;
      cnpjSent = fetched.cnpjSent || effectiveCnpj;
      rawResponsePreview = fetched.rawPreview;
      partial = fetched.partial;
      nextOffset = fetched.nextOffset;
      if (fetched.highestUpdatedAt) {
        highestUpdatedAtWatermark = fetched.highestUpdatedAt;
      }
    } else {
      const fetched = await fetchInovafarmaProducts({
        baseUrl: effectiveUrl,
        routeId: effectiveRouteId,
        token: effectiveToken,
        cnpj: effectiveCnpj,
        apiKey: effectiveApiKey,
        offset: effectiveOffset,
        limit: effectiveLimit,
        maxPages: effectiveMaxPages,
        maxDurationMs: 14000,
        supabaseClient,
        tenantId,
        login: savedLogin,
        password: savedPassword,
      });
      rawProducts = fetched.products;
      endpointUsed = fetched.endpointUsed;
      httpStatus = fetched.httpStatus;
      cnpjSent = fetched.cnpjSent || effectiveCnpj;
      rawResponsePreview = fetched.rawPreview;
      partial = fetched.partial;
      nextOffset = fetched.nextOffset;
      if (fetched.highestUpdatedAt) {
        highestUpdatedAtWatermark = fetched.highestUpdatedAt;
      }
    }

    // 3. Normaliza e deduplica por CODIGOPRODUTO (quando o produto vem repetido por possuir EANADICIONAL) ou por EAN
    const normalizedMap = new Map<string, NormalizedInovafarmaProduct>();
    let skippedCount = 0;

    for (const rawItem of rawProducts) {
      const normalized = normalizeInovafarmaProduct(rawItem);
      if (!normalized) {
        skippedCount++;
        continue;
      }

      if (
        normalized.updatedAtErp &&
        (!highestUpdatedAtWatermark || normalized.updatedAtErp > highestUpdatedAtWatermark)
      ) {
        highestUpdatedAtWatermark = normalized.updatedAtErp;
      }

      // Chave primária de agrupamento: CODIGOPRODUTO se presente, evitando duplicar itens com EANADICIONAL
      const dedupKey = normalized.erpProductId
        ? `COD:${normalized.erpProductId}`
        : `EAN:${normalized.barcode}`;

      const prev = normalizedMap.get(dedupKey);
      if (prev) {
        const mergedAdditional = Array.from(
          new Set([
            ...prev.additionalEans,
            ...normalized.additionalEans,
            ...(normalized.barcode && normalized.barcode !== prev.barcode
              ? [normalized.barcode]
              : []),
          ]),
        );
        normalizedMap.set(dedupKey, {
          ...prev,
          ...normalized,
          barcode: prev.barcode || normalized.barcode,
          internalCode: normalized.erpProductId || prev.internalCode,
          erpProductId: normalized.erpProductId || prev.erpProductId,
          additionalEans: mergedAdditional,
        });
      } else {
        normalizedMap.set(dedupKey, normalized);
      }
    }

    const validProducts = Array.from(normalizedMap.values());
    // Grava SEMPRE em UTC real (new Date().toISOString()) sem usar data futura retornada pelo ERP
    const finalWatermark = new Date().toISOString();

    if (validProducts.length === 0) {
      await touchInovafarmaHeartbeat(supabaseClient, tenantId, {
        ...(!partial ? { lastProductSync: finalWatermark } : {}),
      });
      if (!partial) {
        await saveTenantInovafarmaState(supabaseClient, tenantId, {
          last_product_sync: finalWatermark,
        });
      }

      const emptyResult: InovafarmaSyncResult = {
        success: true,
        partial: false,
        nextOffset: null,
        receivedCount: rawProducts.length,
        createdCount: 0,
        updatedCount: 0,
        tenantId,
        endpointUsed,
        httpStatus,
        cnpjSent,
        rawResponsePreview,
        totalFetched: rawProducts.length,
        totalValid: 0,
        insertedCount: 0,
        skippedCount,
        ignoreErpPrices,
        syncedAt,
        lastProductSync: finalWatermark,
        message: `A API do Inovafarma respondeu com HTTP ${httpStatus} (Header cnpj enviado: ${cnpjSent}), mas nenhum produto novo/alterado foi retornado neste lote.`,
      };

      await supabaseClient.from("integration_logs").insert({
        tenant_id: tenantId,
        endpoint: options.mode === "delta" ? "/inovafarma/produtosalterados" : "/inovafarma/sync",
        payload: {
          endpointUsed,
          httpStatus,
          routeId: effectiveRouteId,
          cnpj: cnpjSent,
          offset: effectiveOffset,
          inicial: options.inicial,
          final: options.final,
          totalFetched: rawProducts.length,
          totalValid: 0,
          skippedCount,
          rawResponsePreview,
        },
        status: "SUCCESS",
      });

      return emptyResult;
    }

    // 4. Busca rápida no Supabase APENAS dos códigos/EANs presentes neste lote (sem varredura sequencial da tabela inteira!)
    const existingByBarcode = new Map<string, any>();
    const existingByInternalCode = new Map<string, any>();

    const batchBarcodes = Array.from(
      new Set(
        validProducts
          .map((p) => p.barcode)
          .filter((b): b is string => Boolean(b && b.trim())),
      ),
    );
    const batchInternalCodes = Array.from(
      new Set(
        validProducts
          .flatMap((p) => [p.erpProductId, p.internalCode, p.barcode])
          .filter((c): c is string => Boolean(c && String(c).trim()))
          .map((c) => String(c).trim()),
      ),
    );

    const registerExistingRows = (rows: any[] | null) => {
      if (!rows) return;
      for (const prod of rows) {
        const cleanBc = sanitizeInovafarmaEan(prod.barcode);
        if (cleanBc) existingByBarcode.set(cleanBc, prod);
        if (prod.barcode) existingByBarcode.set(String(prod.barcode).trim(), prod);
        if (prod.internal_code) {
          existingByInternalCode.set(String(prod.internal_code).trim(), prod);
        }
      }
    };

    const LOOKUP_CHUNK = 300;
    const lookupPromises: Promise<void>[] = [];

    for (let i = 0; i < batchBarcodes.length; i += LOOKUP_CHUNK) {
      const codeSlice = batchBarcodes.slice(i, i + LOOKUP_CHUNK);
      lookupPromises.push(
        (async () => {
          const { data } = await supabaseClient
            .from("products")
            .select(
              "id, barcode, internal_code, name, price, original_price, promotional_price, stock, category, department, subcategory, presentation, is_featured, is_ai_enriched",
            )
            .eq("tenant_id", tenantId)
            .in("barcode", codeSlice);
          registerExistingRows(data);
        })(),
      );
    }

    for (let i = 0; i < batchInternalCodes.length; i += LOOKUP_CHUNK) {
      const internalSlice = batchInternalCodes.slice(i, i + LOOKUP_CHUNK);
      lookupPromises.push(
        (async () => {
          const { data } = await supabaseClient
            .from("products")
            .select(
              "id, barcode, internal_code, name, price, original_price, promotional_price, stock, category, department, subcategory, presentation, is_featured, is_ai_enriched",
            )
            .eq("tenant_id", tenantId)
            .in("internal_code", internalSlice);
          registerExistingRows(data);
        })(),
      );
    }

    await Promise.all(lookupPromises);

    // 5. Prepara lote para batch upsert rápido e monta itens de auditoria para o "Histórico 24h"
    let insertedCount = 0;
    let updatedCount = 0;
    const upsertPayloads: any[] = [];
    const batchAuditItems: InovafarmaAuditItem[] = [];

    for (const item of validProducts) {
      const resolvedInternalCode = String(
        item.erpProductId || item.internalCode || item.barcode || "",
      ).trim();

      // Prioriza correspondência por internal_code para respeitar a constraint unique_product_internal_code_per_tenant
      const existing =
        (resolvedInternalCode && existingByInternalCode.get(resolvedInternalCode)) ||
        (item.internalCode && existingByInternalCode.get(item.internalCode)) ||
        (item.erpProductId && existingByInternalCode.get(item.erpProductId)) ||
        (item.barcode && existingByBarcode.get(item.barcode));

      let taxonomy: { department?: string; category?: string; subcategory?: string } = {};
      if (classifyTaxonomyFn) {
        try {
          taxonomy = classifyTaxonomyFn(item.name, item.category);
        } catch {
          taxonomy = {};
        }
      }

      // Usa exatamente a categoria enviada pelo ERP (ou inferida pela heurística de nome: Perfumaria, Higiene, etc.)
      const resolvedCategory =
        item.category && item.category !== "Geral"
          ? item.category
          : taxonomy.category || taxonomy.subcategory || "Medicamentos";
      const resolvedDepartment =
        taxonomy.department ||
        (resolvedCategory === "Perfumaria"
          ? "Dermocosméticos e Beleza"
          : resolvedCategory === "Higiene"
            ? "Higiene e Cuidados Pessoais"
            : "Medicamentos");
      const resolvedSubcategory =
        taxonomy.subcategory || resolvedCategory || "Outros Medicamentos";

      if (existing) {
        updatedCount++;
        const finalInternalCode = String(
          item.erpProductId ||
            item.internalCode ||
            existing.internal_code ||
            item.barcode ||
            "",
        ).trim();

        const existingCatNorm = String(existing.category || "")
          .toLowerCase()
          .normalize("NFD")
          .replace(/[\u0300-\u036f]/g, "")
          .trim();
        const shouldRefreshCategory =
          !existing.is_ai_enriched ||
          !existingCatNorm ||
          existingCatNorm === "geral" ||
          existingCatNorm === "outros" ||
          existingCatNorm === "outros medicamentos" ||
          existingCatNorm === "medicamentos";

        const updatedRow: any = {
          id: existing.id,
          tenant_id: tenantId,
          barcode: item.barcode || existing.barcode,
          internal_code: finalInternalCode,
          name: existing.name || item.name,
          stock: item.stock,
          category: shouldRefreshCategory
            ? resolvedCategory
            : existing.category || resolvedCategory,
          department: shouldRefreshCategory
            ? resolvedDepartment
            : existing.department || resolvedDepartment,
          subcategory: shouldRefreshCategory
            ? resolvedSubcategory
            : existing.subcategory || resolvedSubcategory,
          ...(item.manufacturer && (!existing.manufacturer || existing.manufacturer === "Outros")
            ? { manufacturer: item.manufacturer }
            : {}),
          ...(item.drugType ? { drug_type: item.drugType } : {}),
          ...(item.requiresPrescription !== undefined
            ? { requires_prescription: item.requiresPrescription }
            : {}),
          presentation: item.presentation || item.unitMeasure || existing.presentation || "UN",
          updated_at: syncedAt,
        };

        if (item.stock === 0 && existing.is_featured) {
          updatedRow.is_featured = false;
        }

        if (!ignoreErpPrices) {
          if (item.price > 0) {
            updatedRow.price = item.price;
          } else {
            updatedRow.price = existing.price ?? 0;
          }
          if (item.originalPrice !== null && item.originalPrice > updatedRow.price) {
            updatedRow.original_price = item.originalPrice;
          }
          if (item.promotionalPrice !== null) {
            updatedRow.promotional_price = item.promotionalPrice;
          }
        } else {
          updatedRow.price = existing.price ?? item.price ?? 0;
          updatedRow.promotional_price = existing.promotional_price ?? null;
        }

        upsertPayloads.push(updatedRow);

        if (batchAuditItems.length < 400) {
          const oldPrice = Number(existing.price ?? 0);
          const newPrice = Number(updatedRow.price ?? 0);
          const oldStock = Number(existing.stock ?? 0);
          const newStock = Number(item.stock ?? 0);
          const priceTxt =
            oldPrice !== newPrice
              ? `Preço: R$ ${oldPrice.toFixed(2)} -> R$ ${newPrice.toFixed(2)}`
              : `Preço: R$ ${newPrice.toFixed(2)}`;
          const stockTxt =
            oldStock !== newStock
              ? `Estoque: ${oldStock} -> ${newStock} un.`
              : `Estoque: ${newStock} un.`;
          batchAuditItems.push({
            name: String(updatedRow.name || item.name),
            code: String(finalInternalCode || updatedRow.barcode || ""),
            status: "updated",
            details: `Origem: API Inovafarma | Categoria: ${updatedRow.category} | ${priceTxt} | ${stockTxt}`,
          });
        }
      } else {
        insertedCount++;

        const finalInternalCode = String(
          item.erpProductId || item.internalCode || item.barcode || "",
        ).trim();

        const descParts: string[] = [];
        if (item.activeIngredient) descParts.push(`Princípio Ativo: ${item.activeIngredient}`);
        if (item.pbmList) descParts.push(`Lista PBM: ${item.pbmList}`);
        if (item.requiresPrescription) descParts.push("Medicamento sob retenção de receita / controle especial");

        const newRow: any = {
          id: crypto.randomUUID(),
          tenant_id: tenantId,
          barcode: item.barcode,
          internal_code: finalInternalCode,
          name: item.name,
          presentation: item.presentation || item.unitMeasure || "UN",
          description: descParts.join(" | "),
          price: item.price,
          ...(item.originalPrice !== null ? { original_price: item.originalPrice } : {}),
          promotional_price: item.promotionalPrice,
          stock: item.stock,
          category: resolvedCategory,
          department: resolvedDepartment,
          subcategory: resolvedSubcategory,
          ...(item.manufacturer ? { manufacturer: item.manufacturer } : {}),
          ...(item.drugType ? { drug_type: item.drugType } : {}),
          ...(item.requiresPrescription !== undefined
            ? { requires_prescription: item.requiresPrescription }
            : {}),
          is_featured: false,
          is_ai_enriched: false,
          updated_at: syncedAt,
        };

        upsertPayloads.push(newRow);

        if (batchAuditItems.length < 400) {
          batchAuditItems.push({
            name: String(newRow.name || item.name),
            code: String(finalInternalCode || newRow.barcode || ""),
            status: "created",
            details: `Origem: API Inovafarma | Novo item cadastrado | Preço: R$ ${Number(newRow.price ?? 0).toFixed(2)} | Estoque: ${Number(item.stock ?? 0)} un.`,
          });
        }
      }
    }

    // 6. Deduplica o lote pelo par (tenant_id, internal_code) mantendo o último item,
    // evitando conflito interno no comando ON CONFLICT (tenant_id, internal_code) DO UPDATE do PostgreSQL
    const dedupByTenantAndInternalCode = new Map<string, any>();
    for (const row of upsertPayloads) {
      const cleanCode = String(row.internal_code ?? "").trim();
      const dedupKey = `${row.tenant_id}::${cleanCode || row.barcode || row.id}`;
      const prevRow = dedupByTenantAndInternalCode.get(dedupKey);
      if (prevRow && prevRow.id && existingByInternalCode.has(cleanCode)) {
        row.id = prevRow.id;
      }
      dedupByTenantAndInternalCode.set(dedupKey, row);
    }
    const deduplicatedPayloads = Array.from(dedupByTenantAndInternalCode.values());

    // Executa batch upsert em lotes de 500 registros usando onConflict: 'tenant_id,internal_code'
    const BATCH_SIZE = 500;
    for (let i = 0; i < deduplicatedPayloads.length; i += BATCH_SIZE) {
      const chunk = deduplicatedPayloads.slice(i, i + BATCH_SIZE);
      const { error: upsertErr } = await supabaseClient
        .from("products")
        .upsert(chunk, { onConflict: "tenant_id,internal_code" });

      if (upsertErr) {
        const minimalChunk = chunk.map((row) => {
          const {
            department,
            subcategory,
            original_price,
            presentation,
            updated_at,
            ...rest
          } = row;
          return rest;
        });
        const { error: retryErr } = await supabaseClient
          .from("products")
          .upsert(minimalChunk, { onConflict: "tenant_id,internal_code" });

        if (retryErr) {
          const { error: fallbackIdErr } = await supabaseClient
            .from("products")
            .upsert(minimalChunk, { onConflict: "id" });

          if (fallbackIdErr) {
            throw new Error(
              `Falha ao gravar lote de produtos no Supabase: ${retryErr.message}`,
            );
          }
        }
      }
    }

    // 7. Salva o watermark last_product_sync e atualiza o heartbeat da loja ao concluir (ou a cada lote)
    await touchInovafarmaHeartbeat(supabaseClient, tenantId, {
      ...(!partial ? { lastProductSync: finalWatermark } : {}),
    });
    if (!partial) {
      await saveTenantInovafarmaState(supabaseClient, tenantId, {
        last_product_sync: finalWatermark,
      });
    }

    // 8. Consolida os contadores de todos os lotes quando a sincronização rodar em múltiplos lotes (offset > 1)
    let consolidatedReceived = rawProducts.length;
    let consolidatedCreated = insertedCount;
    let consolidatedUpdated = updatedCount;
    let consolidatedSkipped = skippedCount;
    let previousAuditItems: InovafarmaAuditItem[] = [];
    const existingHistoryRowIdsToDelete: string[] = [];

    const fifteenMinutesAgoIso = new Date(Date.now() - 15 * 60 * 1000).toISOString();

    if (effectiveOffset > 1) {
      const hasFrontendCumulatives =
        options.cumulativeReceived !== undefined &&
        Number(options.cumulativeReceived) > 0;

      if (hasFrontendCumulatives) {
        consolidatedReceived =
          Math.max(0, Number(options.cumulativeReceived || 0)) + rawProducts.length;
        consolidatedCreated =
          Math.max(0, Number(options.cumulativeCreated || 0)) + insertedCount;
        consolidatedUpdated =
          Math.max(0, Number(options.cumulativeUpdated || 0)) + updatedCount;
        consolidatedSkipped =
          Math.max(0, Number(options.cumulativeSkipped || 0)) + skippedCount;
      }

      try {
        const { data: recentLogsForConsolidation } = await supabaseClient
          .from("integration_logs")
          .select("id, endpoint, payload, created_at")
          .eq("tenant_id", tenantId)
          .in("endpoint", [
            "spreadsheet_import",
            "inovafarma_sync",
            "/inovafarma/sync",
            "/inovafarma/produtosalterados",
          ])
          .gte("created_at", fifteenMinutesAgoIso)
          .order("created_at", { ascending: false })
          .limit(30);

        const recentRows = recentLogsForConsolidation || [];

        // Coleta sessões anteriores de spreadsheet_import ou inovafarma_sync desta mesma execução multi-lote para substituir pela consolidada
        const prevSpreadsheetRows = recentRows.filter(
          (r: any) =>
            (r.endpoint === "spreadsheet_import" || r.endpoint === "inovafarma_sync") &&
            (r?.payload?.source === "API Inovafarma" ||
              r?.payload?.origin === "API Inovafarma" ||
              String(r?.payload?.id || "").startsWith("INOVA_")),
        );

        for (const row of prevSpreadsheetRows) {
          if (row.id) existingHistoryRowIdsToDelete.push(row.id);
          if (previousAuditItems.length === 0 && Array.isArray(row?.payload?.items)) {
            previousAuditItems = row.payload.items.filter(
              (it: any) =>
                !String(it?.name || "").startsWith("RESUMO DA SINCRONIZAÇÃO") &&
                !String(it?.name || "").startsWith("Resumo da Carga") &&
                !String(it?.name || "").startsWith("ORIGEM: API INOVAFARMA"),
            );
          }
        }

        // Se o chamador não enviou os acumulados dos lotes anteriores, soma a partir dos logs dos lotes da execução atual (desde offset = 1)
        if (!hasFrontendCumulatives) {
          const syncBatchRows = recentRows.filter(
            (r: any) =>
              r.endpoint === "/inovafarma/sync" ||
              r.endpoint === "/inovafarma/produtosalterados",
          );
          let sumPrevReceived = 0;
          let sumPrevCreated = 0;
          let sumPrevUpdated = 0;
          let sumPrevSkipped = 0;

          for (const bRow of syncBatchRows) {
            const bPay = bRow.payload || {};
            const bOffset = Number(bPay.offset || 1);
            const bRec = Number(
              bPay.batchReceivedCount ?? bPay.receivedCount ?? bPay.totalFetched ?? 0,
            );
            const bCre = Number(
              bPay.batchCreatedCount ?? bPay.createdCount ?? bPay.insertedCount ?? 0,
            );
            const bUpd = Number(bPay.batchUpdatedCount ?? bPay.updatedCount ?? 0);
            const bSkp = Number(bPay.batchSkippedCount ?? bPay.skippedCount ?? 0);

            if (bOffset < effectiveOffset) {
              sumPrevReceived += bRec;
              sumPrevCreated += bCre;
              sumPrevUpdated += bUpd;
              sumPrevSkipped += bSkp;
            }
            if (bOffset <= 1) {
              break;
            }
          }

          if (sumPrevReceived > 0 || sumPrevCreated > 0 || sumPrevUpdated > 0) {
            consolidatedReceived = sumPrevReceived + rawProducts.length;
            consolidatedCreated = sumPrevCreated + insertedCount;
            consolidatedUpdated = sumPrevUpdated + updatedCount;
            consolidatedSkipped = sumPrevSkipped + skippedCount;
          } else if (prevSpreadsheetRows.length > 0) {
            const latestPrevPay = prevSpreadsheetRows[0].payload || {};
            consolidatedReceived =
              Number(latestPrevPay.totalProcessed || 0) + rawProducts.length;
            consolidatedCreated =
              Number(latestPrevPay.newItems || 0) + insertedCount;
            consolidatedUpdated =
              Number(latestPrevPay.updatedItems || 0) + updatedCount;
            consolidatedSkipped =
              Number(latestPrevPay.skippedCount || 0) + skippedCount;
          }
        }
      } catch (consErr) {
        console.warn(
          "[Inovafarma Sync] Aviso ao consultar lotes anteriores para consolidação:",
          consErr,
        );
      }
    }

    // Registra a sessão consolidada em integration_logs (endpoint = 'spreadsheet_import')
    if (consolidatedCreated > 0 || consolidatedUpdated > 0) {
      try {
        if (existingHistoryRowIdsToDelete.length > 0) {
          await supabaseClient
            .from("integration_logs")
            .delete()
            .in("id", existingHistoryRowIdsToDelete);
        }

        const combinedAuditItems = [...previousAuditItems, ...batchAuditItems].slice(
          0,
          600,
        );

        const summaryItem: InovafarmaAuditItem = {
          name: "RESUMO DA SINCRONIZAÇÃO (ORIGEM: API INOVAFARMA)",
          code: cnpjSent || "INOVAFARMA",
          status: consolidatedCreated > 0 ? "created" : "updated",
          details: `Origem: API Inovafarma | Total recebidos: ${consolidatedReceived} | Novos cadastrados: ${consolidatedCreated} | Atualizados: ${consolidatedUpdated}${consolidatedSkipped > 0 ? ` | Ignorados: ${consolidatedSkipped}` : ""}`,
        };

        const sessionLogPayload = {
          id: `INOVA_${Date.now().toString(36).toUpperCase()}`,
          tenantId,
          source: "API Inovafarma",
          origin: "API Inovafarma",
          timestamp: Date.now(),
          totalProcessed: consolidatedReceived,
          totalSaved: consolidatedCreated + consolidatedUpdated,
          newItems: consolidatedCreated,
          updatedItems: consolidatedUpdated,
          skippedCount: consolidatedSkipped,
          partial,
          items: [summaryItem, ...combinedAuditItems],
        };

        await supabaseClient.from("integration_logs").insert([
          {
            tenant_id: tenantId,
            endpoint: "spreadsheet_import",
            payload: sessionLogPayload,
            status: "SUCCESS",
          },
          {
            tenant_id: tenantId,
            endpoint: "inovafarma_sync",
            payload: sessionLogPayload,
            status: "SUCCESS",
          },
        ]);
      } catch (histErr) {
        console.warn(
          "[Inovafarma Sync] Aviso ao gravar sessão consolidada no Histórico 24h:",
          histErr,
        );
      }
    }

    const result: InovafarmaSyncResult = {
      success: true,
      partial,
      nextOffset: partial ? nextOffset : null,
      receivedCount: rawProducts.length,
      createdCount: insertedCount,
      updatedCount,
      tenantId,
      endpointUsed,
      httpStatus,
      cnpjSent,
      rawResponsePreview,
      totalFetched: rawProducts.length,
      totalValid: validProducts.length,
      insertedCount,
      skippedCount,
      ignoreErpPrices,
      syncedAt,
      lastProductSync: finalWatermark,
      auditItems: batchAuditItems.slice(0, 150),
      message: partial
        ? `Lote sincronizado (offset ${effectiveOffset} -> próximo ${nextOffset}): ${consolidatedReceived} produtos acumulados (${consolidatedCreated} novos, ${consolidatedUpdated} atualizados).`
        : `Sincronização Inovafarma concluída (HTTP ${httpStatus} | Header cnpj: ${cnpjSent}): ${consolidatedReceived} produtos processados (${consolidatedCreated} novos, ${consolidatedUpdated} atualizados).`,
    };

    await supabaseClient.from("integration_logs").insert({
      tenant_id: tenantId,
      endpoint: options.mode === "delta" ? "/inovafarma/produtosalterados" : "/inovafarma/sync",
      payload: {
        source: "API Inovafarma",
        endpointUsed,
        httpStatus,
        routeId: effectiveRouteId,
        cnpj: cnpjSent,
        offset: effectiveOffset,
        partial,
        nextOffset: partial ? nextOffset : null,
        inicial: options.inicial,
        final: options.final,
        batchReceivedCount: rawProducts.length,
        batchCreatedCount: insertedCount,
        batchUpdatedCount: updatedCount,
        batchSkippedCount: skippedCount,
        receivedCount: !partial ? consolidatedReceived : rawProducts.length,
        createdCount: !partial ? consolidatedCreated : insertedCount,
        totalFetched: !partial ? consolidatedReceived : rawProducts.length,
        totalValid: !partial ? consolidatedCreated + consolidatedUpdated : validProducts.length,
        insertedCount: !partial ? consolidatedCreated : insertedCount,
        updatedCount: !partial ? consolidatedUpdated : updatedCount,
        skippedCount: !partial ? consolidatedSkipped : skippedCount,
        totalReceivedConsolidated: consolidatedReceived,
        totalCreatedConsolidated: consolidatedCreated,
        totalUpdatedConsolidated: consolidatedUpdated,
        ignoreErpPrices,
        lastProductSync: finalWatermark,
      },
      status: "SUCCESS",
    });

    return result;
  } catch (err: any) {
    const errorMessage = err?.message || "Erro desconhecido na sincronização com Inovafarma";
    await supabaseClient.from("integration_logs").insert({
      tenant_id: tenantId,
      endpoint: options.mode === "delta" ? "/inovafarma/produtosalterados" : "/inovafarma/sync",
      payload: {
        erpUrl: effectiveUrl,
        routeId: effectiveRouteId,
        cnpj: effectiveCnpj,
        inicial: options.inicial,
        final: options.final,
        endpointUsed,
      },
      status: "FAILED",
      error_message: errorMessage,
    });
    throw err;
  }
}

/**
 * Helper cliente (Frontend) para acionar a sincronização Inovafarma no servidor
 */
export async function triggerInovafarmaSync(params: {
  tenantId: string;
  erpUrl?: string;
  erpRouteId?: string;
  apiToken?: string;
  apiKey?: string;
  apiLogin?: string;
  apiPassword?: string;
  cnpj?: string;
  ignoreErpPrices?: boolean;
  mode?: "full" | "delta";
  inicial?: string;
  final?: string;
  offset?: number;
  limit?: number;
  maxPages?: number;
  cumulativeReceived?: number;
  cumulativeCreated?: number;
  cumulativeUpdated?: number;
  cumulativeSkipped?: number;
}): Promise<InovafarmaSyncResult> {
  const response = await fetch("/api/integration/inovafarma/sync", {
    method: "POST",
    headers: {
      "Content-Type": "application/json",
      ...(params.apiToken ? { "x-api-key": params.apiToken } : {}),
    },
    body: JSON.stringify(params),
  });

  const data = await response.json().catch(() => ({}));
  if (!response.ok || data.error) {
    throw new Error(
      data.error || data.details || `Falha na sincronização (HTTP ${response.status})`,
    );
  }
  return data as InovafarmaSyncResult;
}

/**
 * Helper cliente (Frontend) para testar a conectividade com o servidor do Inovafarma (`GET /api/v1/{integracao}/server`)
 */
export async function triggerInovafarmaConnectivityTest(params: {
  tenantId: string;
  erpUrl?: string;
  erpRouteId?: string;
  cnpj?: string;
  apiLogin?: string;
  apiPassword?: string;
  apiKey?: string;
  apiToken?: string;
}): Promise<{
  success: boolean;
  connected: boolean;
  status?: number;
  httpStatus?: number;
  cnpjSent?: string;
  endpointUsed: string;
  message: string;
  serverInfo?: any[];
  servers?: any[];
  rawResponse?: any;
  tokenExpiration?: string;
}> {
  const response = await fetch("/api/integration/inovafarma/server", {
    method: "POST",
    headers: {
      "Content-Type": "application/json",
    },
    body: JSON.stringify(params),
  });

  const data = await response.json().catch(() => ({}));
  if (!response.ok || data.error) {
    throw new Error(
      data.error || data.details || `Falha ao testar conectividade (/server) (HTTP ${response.status})`,
    );
  }
  return data;
}

/**
 * Helper cliente (Frontend) para acionar a conciliação de vendas enviadas ao Inovafarma (`GET /api/v1/{integracao}/vendaporid/{codigoVendaOnLine}`).
 * Aceita tanto uma string `tenantId` quanto o objeto `{ tenantId, orderId, codigoVendaOnLine, ... }`.
 */
export async function triggerInovafarmaReconciliation(
  paramsOrTenantId:
    | string
    | {
        tenantId: string;
        orderId?: string;
        orderIds?: string[];
        codigoVendaOnLine?: string;
        erpBaseUrl?: string;
        erpRouteId?: string;
        erpCnpj?: string;
        apiKey?: string;
      },
): Promise<{
  success: boolean;
  tenantId: string;
  totalChecked: number;
  sentPendingCount?: number;
  reconciledCount: number;
  cancelledInErpCount: number;
  eliminatedCount: number;
  divergentInvoicesCount: number;
  divergenceCount: number;
  sendErrors?: string[];
  details?: string;
  logs?: any[];
  results: Array<InovafarmaVendaReconciliationResult & { orderId?: string }>;
}> {
  const bodyPayload =
    typeof paramsOrTenantId === "string"
      ? { tenantId: paramsOrTenantId }
      : paramsOrTenantId;

  const response = await fetch("/api/integration/inovafarma/reconcile", {
    method: "POST",
    headers: {
      "Content-Type": "application/json",
    },
    body: JSON.stringify(bodyPayload),
  });

  const data = await response.json().catch(() => ({}));
  if (!response.ok || data.error) {
    const fullError =
      data.details && data.error && !String(data.error).includes(String(data.details))
        ? `${data.error} — Detalhes: ${data.details}`
        : data.details ||
          data.error ||
          `Falha ao conciliar vendas no Inovafarma (HTTP ${response.status})`;
    throw new Error(String(fullError).slice(0, 2000));
  }
  return data;
}
