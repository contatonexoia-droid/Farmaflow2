import type { Request, Response, NextFunction } from "express";

export interface SecurityAuditEntry {
  timestamp: string;
  event: string;
  actorId: string | null;
  apiKeyPrefix?: string | null;
  tenantId: string | null;
  targetId: string | null;
  ip: string | null;
  path: string;
  method?: string;
  status: number;
  crossTenantSuspected?: boolean;
}

// Política CSP inicial em modo Report-Only: compatível com vitrine, PWA, Supabase Storage,
// Google Fonts, proxy wsrv.nl, mapas Leaflet e scripts inline existentes em index.html.
const COMPATIBLE_CSP_REPORT_ONLY = [
  "default-src 'self'",
  "base-uri 'self'",
  "object-src 'none'",
  "frame-ancestors 'self'",
  "img-src 'self' data: blob: https:",
  "media-src 'self' data: blob: https:",
  "font-src 'self' data: https:",
  "style-src 'self' 'unsafe-inline' https:",
  "script-src 'self' 'unsafe-inline' 'unsafe-eval' https:",
  "connect-src 'self' https: wss:",
  "worker-src 'self' blob:",
  "manifest-src 'self'",
].join("; ");

// Permissions-Policy restritiva preservando APENAS recursos efetivamente usados na própria origem:
// - camera=(self): leitor de código de barras (ProductScanner.tsx e OrderConferenceModal.tsx)
// - geolocation=(self): rastreamento GPS do entregador (hooks/useCourierGps.ts)
// Recursos não utilizados (microfone, pagamento nativo, USB, sensores) são bloqueados.
const PERMISSIONS_POLICY =
  "camera=(self), geolocation=(self), microphone=(self), payment=(), usb=(), magnetometer=(), gyroscope=(), accelerometer=()";

const HSTS_HEADER_VALUE = "max-age=31536000; includeSubDomains";

/**
 * Mascara qualquer chave de API/token mantendo no máximo os 6 primeiros caracteres.
 * Nunca retorna a chave completa.
 */
export function maskApiKeyPrefix(raw: unknown): string | null {
  if (typeof raw !== "string") return null;
  const trimmed = raw.trim();
  if (!trimmed) return null;
  if (trimmed.length <= 6) return "***";
  return `${trimmed.slice(0, 6)}***`;
}

/**
 * Remove qualquer possível padrão de segredo/JWT/credencial antes de serializar no log [AUDIT].
 */
export function sanitizeAuditValue(raw: unknown, maxLen = 160): string | null {
  if (raw === undefined || raw === null) return null;
  let str = String(raw).trim();
  if (!str) return null;

  // Bloqueia JWTs, chaves Supabase, chaves OpenAI/Google/Evolution ou Authorization headers
  if (
    /^bearer\s+/i.test(str) ||
    /^eyJ[A-Za-z0-9_-]+\.[A-Za-z0-9_-]+/.test(str) ||
    /^(sb_secret_|sb_publishable_|sk-|AIza|ghp_)/i.test(str)
  ) {
    return "[REDACTED]";
  }

  // Remove parâmetros sensíveis inline se existirem
  str = str.replace(
    /(authorization|x-api-key|apikey|api_key|password|senha|secret|supabase_key|service_role|evolution_key|token)=([^&\s]+)/gi,
    "$1=[REDACTED]"
  );

  // Remove quebras de linha para evitar log injection
  str = str.replace(/[\r\n\t]+/g, " ").trim();
  if (str.length > maxLen) {
    str = str.slice(0, maxLen);
  }
  return str || null;
}

function isHttpsRequest(req: Request): boolean {
  if (req.secure) return true;
  const xfProto = String(req.headers["x-forwarded-proto"] || "")
    .split(",")[0]
    .trim()
    .toLowerCase();
  return xfProto === "https";
}

/**
 * Middleware leve de hardening de cabeçalhos HTTP sem dependências externas.
 * Seguro para vitrine pública, PWA, imagens externas, SSE e APIs em produção.
 */
export function securityHeadersMiddleware(req: Request, res: Response, next: NextFunction): void {
  try {
    res.removeHeader("X-Powered-By");
    res.setHeader("X-Content-Type-Options", "nosniff");
    res.setHeader("Referrer-Policy", "strict-origin-when-cross-origin");
    res.setHeader("X-Frame-Options", "SAMEORIGIN");
    res.setHeader("Permissions-Policy", PERMISSIONS_POLICY);

    // HSTS aplicado apenas em HTTPS / produção (nunca quebra localhost HTTP)
    if (process.env.NODE_ENV === "production" && isHttpsRequest(req)) {
      res.setHeader("Strict-Transport-Security", HSTS_HEADER_VALUE);
    }

    // CSP em modo Report-Only para telemetria segura sem impacto visual ou funcional
    if (!req.path.startsWith("/api/")) {
      res.setHeader("Content-Security-Policy-Report-Only", COMPATIBLE_CSP_REPORT_ONLY);
    }
  } catch {
    // Hardening nunca derruba a requisição
  }
  next();
}

/**
 * Emite um registro de auditoria JSON padronizado em stdout com prefixo [AUDIT].
 * Totalmente não bloqueante e à prova de falhas.
 */
export function emitSecurityAudit(entry: Partial<SecurityAuditEntry>): void {
  try {
    const record: SecurityAuditEntry = {
      timestamp: entry.timestamp || new Date().toISOString(),
      event: sanitizeAuditValue(entry.event, 80) || "SECURITY_EVENT",
      actorId: sanitizeAuditValue(entry.actorId, 120),
      ...(entry.apiKeyPrefix ? { apiKeyPrefix: maskApiKeyPrefix(entry.apiKeyPrefix) } : {}),
      tenantId: sanitizeAuditValue(entry.tenantId, 120),
      targetId: sanitizeAuditValue(entry.targetId, 160),
      ip: sanitizeAuditValue(entry.ip, 80),
      path: sanitizeAuditValue(entry.path, 240) || "/",
      ...(entry.method ? { method: sanitizeAuditValue(entry.method, 16) || undefined } : {}),
      status: Number.isFinite(Number(entry.status)) ? Number(entry.status) : 0,
      ...(entry.crossTenantSuspected ? { crossTenantSuspected: true } : {}),
    };

    process.stdout.write(`[AUDIT] ${JSON.stringify(record)}\n`);
  } catch {
    // Nunca lança exceção nem interrompe a resposta HTTP
  }
}

function extractSafeApiKeyRaw(req: Request): string | null {
  const headerKey = req.headers["x-api-key"];
  if (typeof headerKey === "string" && headerKey.trim()) return headerKey.trim();
  const body: any = req.body;
  if (body && typeof body === "object") {
    if (typeof body.apiKey === "string" && body.apiKey.trim()) return body.apiKey.trim();
    if (typeof body.api_key === "string" && body.api_key.trim()) return body.api_key.trim();
  }
  return null;
}

function extractActorIdentity(req: any): { actorId: string | null; apiKeyPrefix: string | null } {
  const userId =
    req?.authCtx?.user?.id ||
    req?.user?.id ||
    req?.user?.sub ||
    null;

  const rawApiKey = extractSafeApiKeyRaw(req);
  const apiKeyPrefix = maskApiKeyPrefix(rawApiKey);

  if (userId) {
    return { actorId: String(userId), apiKeyPrefix };
  }
  if (apiKeyPrefix) {
    return { actorId: `apiKey:${apiKeyPrefix}`, apiKeyPrefix };
  }
  return { actorId: null, apiKeyPrefix: null };
}

function extractTenantIdFromRequest(req: any): string | null {
  const body = req?.body && typeof req.body === "object" ? req.body : null;
  const payload = body?.payload && typeof body.payload === "object" ? body.payload : null;
  const path = String(req?.path || "");

  // Extrai tenantId de rotas conhecidas sem depender de req.params (que pode variar em middleware global)
  const routeMatch =
    path.match(/^\/api\/v1\/tenants\/([^/]+)\//) ||
    path.match(/^\/api\/v1\/store\/([^/]+)\//) ||
    path.match(/^\/api\/backups\/(?:run|config|restore)\/([^/]+)/) ||
    path.match(/^\/api\/v1\/tenants\/admin\/([^/]+)/);

  const paramTenant =
    req?.resolvedTenantId ||
    req?.tenantId ||
    req?.params?.tenantId ||
    (routeMatch && routeMatch[1] && routeMatch[1] !== "admin" ? routeMatch[1] : null);

  const candidate =
    paramTenant ||
    body?.tenantId ||
    body?.tenant_id ||
    body?.storeId ||
    body?.store_id ||
    payload?.id ||
    payload?.tenant_id ||
    req?.headers?.["x-tenant-id"] ||
    null;

  return sanitizeAuditValue(candidate, 120);
}

function extractTargetIdFromRequest(req: any): string | null {
  const path = String(req?.path || "");
  const body = req?.body && typeof req.body === "object" ? req.body : null;
  const payload = body?.payload && typeof body.payload === "object" ? body.payload : null;

  const orderDeleteMatch = path.match(/^\/api\/v1\/orders\/admin\/([^/]+)/);
  if (orderDeleteMatch) return sanitizeAuditValue(orderDeleteMatch[1], 120);

  const orderSubMatch = path.match(/^\/api\/v1\/tenants\/[^/]+\/orders\/([^/]+)/);
  if (orderSubMatch) return sanitizeAuditValue(orderSubMatch[1], 120);

  const teamUserMatch = path.match(/^\/api\/v1\/team\/users\/([^/]+)/);
  if (teamUserMatch) return sanitizeAuditValue(teamUserMatch[1], 120);

  const tenantUserMatch = path.match(/^\/api\/v1\/tenants\/[^/]+\/users\/([^/]+)/);
  if (tenantUserMatch) return sanitizeAuditValue(tenantUserMatch[1], 120);

  const teamMatch = path.match(/^\/api\/v1\/teams\/([^/]+)/);
  if (teamMatch) return sanitizeAuditValue(teamMatch[1], 120);

  const tenantDeleteMatch = path.match(/^\/api\/v1\/tenants\/admin\/([^/]+)/);
  if (tenantDeleteMatch) return sanitizeAuditValue(tenantDeleteMatch[1], 120);

  const chatConvMatch = path.match(/^\/api\/v1\/chat\/conversations\/([^/]+)/);
  if (chatConvMatch) return sanitizeAuditValue(chatConvMatch[1], 120);

  const candidate =
    req?.params?.orderId ||
    req?.params?.userId ||
    req?.params?.id ||
    body?.orderId ||
    body?.order_id ||
    body?.userId ||
    body?.user_id ||
    body?.instanceName ||
    body?.instance_name ||
    payload?.id ||
    null;

  return sanitizeAuditValue(candidate, 160);
}

function detectCrossTenantSuspected(req: any, res: Response, requestedTenantId: string | null): boolean {
  if (res.locals?.auditCrossTenant === true) return true;
  if (res.statusCode !== 403 || !requestedTenantId) return false;

  const authCtx = req?.authCtx;
  if (authCtx && !authCtx.isSuperAdmin) {
    const allowedTenants = new Set<string>();
    if (authCtx.metaTenantId) allowedTenants.add(String(authCtx.metaTenantId).trim());
    if (Array.isArray(authCtx.tenantUserRows)) {
      for (const row of authCtx.tenantUserRows) {
        if (row?.tenant_id) allowedTenants.add(String(row.tenant_id).trim());
      }
    }
    if (allowedTenants.size > 0 && !allowedTenants.has(requestedTenantId)) {
      return true;
    }
  }

  const userMetaTenant = String(
    req?.user?.user_metadata?.tenant_id || req?.user?.user_metadata?.store_id || ""
  ).trim();
  if (userMetaTenant && userMetaTenant !== requestedTenantId) {
    return true;
  }

  return false;
}

const CANCELLED_ORDER_STATUSES = new Set([
  "cancelled",
  "canceled",
  "cancelado",
  "cancelada",
]);

const ERP_CONFIG_KEYS = [
  "erp_url",
  "erp_type",
  "erp_login",
  "erp_password",
  "erp_webhook_url",
  "erp_webhook_secret",
  "erp_branch_code",
  "erp_presale_enabled",
  "erp_config",
  "erp_settings",
  "inovafarma_url",
  "inovafarma_login",
  "inovafarma_password",
  "inovafarma_route_id",
  "inovafarma_cnpj",
];

const WHATSAPP_CONFIG_KEYS = [
  "whatsapp_instance",
  "evolution_url",
  "evolution_api_url",
  "evolution_api_key",
  "evolution_instance",
  "whatsapp_config",
];

function classifySensitiveEvents(
  req: any,
  res: Response
): Array<{ event: string; targetId?: string | null; crossTenantSuspected?: boolean }> {
  const path = String(req.path || "");
  if (!path.startsWith("/api/")) return [];

  const method = String(req.method || "GET").toUpperCase();
  const status = res.statusCode;
  const events: Array<{ event: string; targetId?: string | null; crossTenantSuspected?: boolean }> = [];

  // 1. Tentativas de acesso negado (401 / 403), com detecção de suspeita cross-tenant
  if (status === 401 || status === 403) {
    const requestedTenantId = extractTenantIdFromRequest(req);
    const crossTenant = detectCrossTenantSuspected(req, res, requestedTenantId);
    events.push({
      event: crossTenant
        ? "ACCESS_DENIED_CROSS_TENANT"
        : status === 401
          ? "ACCESS_DENIED_UNAUTHENTICATED"
          : "ACCESS_DENIED_FORBIDDEN",
      crossTenantSuspected: crossTenant || undefined,
    });
    return events;
  }

  // Ignora leituras (GET/HEAD/OPTIONS) quando autorizadas (2xx/3xx)
  if (method === "GET" || method === "HEAD" || method === "OPTIONS") {
    return events;
  }

  const body = req.body && typeof req.body === "object" ? req.body : null;
  const payload = body?.payload && typeof body.payload === "object" ? body.payload : null;

  // 2. Alteração / regeneração de integration_token / chaves de API
  if (method === "POST" && path === "/api/v1/agent/generate-token") {
    events.push({ event: "INTEGRATION_TOKEN_GENERATED" });
  }
  if (
    method === "POST" &&
    (path === "/api/integration/inovafarma/sync" || path === "/api/v1/integration/inovafarma/sync") &&
    body &&
    (body.apiToken || body.integration_token)
  ) {
    events.push({ event: "INTEGRATION_TOKEN_UPDATED" });
  }

  // 3. Alteração de usuários, cargos ou permissões administrativas
  if (path === "/api/v1/team/users" && method === "POST") {
    events.push({ event: "ADMIN_USER_CREATED" });
  } else if (/^\/api\/v1\/team\/users\/[^/]+$/.test(path) && method === "PATCH") {
    events.push({ event: "ADMIN_USER_PERMISSIONS_UPDATED" });
  } else if (/^\/api\/v1\/team\/users\/[^/]+$/.test(path) && method === "DELETE") {
    events.push({ event: "ADMIN_USER_DELETED" });
  } else if (/^\/api\/v1\/tenants\/[^/]+\/users$/.test(path) && method === "POST") {
    events.push({ event: "TENANT_USER_CREATED" });
  } else if (/^\/api\/v1\/tenants\/[^/]+\/users\/[^/]+$/.test(path) && method === "PATCH") {
    events.push({ event: "TENANT_USER_PERMISSIONS_UPDATED" });
  } else if (
    path === "/api/v1/teams" ||
    /^\/api\/v1\/teams\/[^/]+(\/members\/toggle)?$/.test(path) ||
    /^\/api\/v1\/inboxes\/[^/]+\/teams$/.test(path)
  ) {
    events.push({ event: "TEAM_PERMISSIONS_UPDATED" });
  }

  // 4. Exclusão ou cancelamento de pedidos
  if (method === "DELETE" && /^\/api\/v1\/orders\/admin\/[^/]+$/.test(path)) {
    events.push({ event: "ORDER_DELETED" });
  } else if (method === "PUT" && /^\/api\/v1\/tenants\/[^/]+\/orders$/.test(path)) {
    const orderList = Array.isArray(req.body) ? req.body : req.body ? [req.body] : [];
    const cancelledIds = orderList
      .filter((o: any) => o && CANCELLED_ORDER_STATUSES.has(String(o.status || "").toLowerCase().trim()))
      .map((o: any) => String(o.id || "").trim())
      .filter(Boolean);
    if (cancelledIds.length > 0) {
      events.push({
        event: "ORDER_CANCELLED",
        targetId: cancelledIds.slice(0, 10).join(","),
      });
    }
  } else if (/\/orders\/[^/]+\/cancel$/i.test(path)) {
    events.push({ event: "ORDER_CANCELLED" });
  }

  // 4b. Exclusão de conversa na Central de Chat
  if (
    method === "DELETE" &&
    /^\/api\/v1\/chat\/conversations\/[^/]+$/.test(path) &&
    status >= 200 &&
    status < 300
  ) {
    events.push({ event: "CONVERSATION_DELETED" });
  }

  // 5. Alterações de configuração de integração ERP ou instância WhatsApp
  if (method === "POST" && path === "/api/v1/chat/instance/save-config") {
    events.push({ event: "WHATSAPP_INSTANCE_CONFIG_UPDATED" });
  } else if (method === "POST" && path === "/api/v1/chat/instance/create") {
    events.push({ event: "WHATSAPP_INSTANCE_CREATED" });
  } else if (method === "POST" && path === "/api/v1/chat/instance/configure-webhook") {
    events.push({ event: "WHATSAPP_WEBHOOK_CONFIGURED" });
  } else if (method === "POST" && path === "/api/v1/chat/instance/confirm") {
    events.push({ event: "WHATSAPP_INSTANCE_CONFIRMED" });
  } else if (method === "POST" && path === "/api/v1/chat/instance/disconnect") {
    events.push({ event: "WHATSAPP_INSTANCE_DISCONNECTED" });
  } else if (method === "POST" && path === "/api/v1/agent/promotion-settings") {
    events.push({ event: "ERP_AGENT_CONFIG_UPDATED" });
  } else if (
    method === "POST" &&
    (path === "/api/integration/inovafarma/login" ||
      path === "/api/v1/integration/inovafarma/login" ||
      path === "/api/integration/inovafarma/server" ||
      path === "/api/v1/integration/inovafarma/server")
  ) {
    events.push({ event: "ERP_INTEGRATION_CONFIG_UPDATED" });
  } else if (method === "POST" && /^\/api\/v1\/tenants\/[^/]+\/payment-gateways$/.test(path)) {
    events.push({ event: "PAYMENT_GATEWAY_CONFIG_UPDATED" });
  } else if (method === "DELETE" && /^\/api\/v1\/tenants\/admin\/[^/]+$/.test(path)) {
    events.push({ event: "TENANT_DELETED" });
  } else if (method === "POST" && /^\/api\/backups\/(?:config|restore)\/[^/]+$/.test(path)) {
    events.push({ event: "BACKUP_ADMIN_ACTION" });
  } else if (method === "POST" && path === "/api/v1/tenants/admin" && payload) {
    const keys = Object.keys(payload);
    if (
      payload.integration_token !== undefined ||
      payload.integrationToken !== undefined
    ) {
      events.push({ event: "INTEGRATION_TOKEN_UPDATED" });
    }
    if (keys.some((k) => ERP_CONFIG_KEYS.includes(k))) {
      events.push({ event: "ERP_INTEGRATION_CONFIG_UPDATED" });
    }
    if (keys.some((k) => WHATSAPP_CONFIG_KEYS.includes(k))) {
      events.push({ event: "WHATSAPP_INSTANCE_CONFIG_UPDATED" });
    }
  }

  return events;
}

/**
 * Middleware global não bloqueante de trilha de auditoria de segurança.
 * Escuta o evento 'finish' da resposta HTTP e registra eventos críticos em JSON ([AUDIT]) no stdout.
 */
export function securityAuditMiddleware(req: Request, res: Response, next: NextFunction): void {
  try {
    if (req.path.startsWith("/api/")) {
      res.on("finish", () => {
        try {
          const detected = classifySensitiveEvents(req, res);
          if (detected.length === 0) return;

          const { actorId, apiKeyPrefix } = extractActorIdentity(req);
          const tenantId = extractTenantIdFromRequest(req);
          const defaultTargetId = extractTargetIdFromRequest(req);
          const ip = req.ip || req.socket?.remoteAddress || null;
          const cleanPath = req.path || "/";
          const method = req.method || "GET";
          const status = res.statusCode;

          for (const item of detected) {
            emitSecurityAudit({
              event: item.event,
              actorId,
              apiKeyPrefix,
              tenantId,
              targetId: item.targetId !== undefined ? item.targetId : defaultTargetId,
              ip,
              path: cleanPath,
              method,
              status,
              crossTenantSuspected: item.crossTenantSuspected,
            });
          }
        } catch {
          // Nunca interrompe ou derruba o processo
        }
      });
    }
  } catch {
    // Nunca impede o fluxo normal da requisição
  }
  next();
}
