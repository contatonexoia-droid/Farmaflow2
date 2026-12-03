import React, { useCallback, useEffect, useMemo, useState } from 'react';
import {
  BellRing,
  CheckCircle2,
  Copy,
  ExternalLink,
  Share,
  ShieldAlert,
  Sparkles,
  X,
} from 'lucide-react';
import { PharmacyConfig } from '../types';
import {
  areApplicationServerKeysEqual,
  isRealPushEndpoint,
  notifyServiceWorkerPushContext,
  urlBase64ToUint8Array,
} from '../lib/webPushClient';
import {
  clearPushPromptCooldown,
  dispatchPushSubscribedEvent,
  getNotificationPermissionSafe,
  isEmbeddedWebView,
  isIosSafariNonStandalone,
  isNativePushApiAvailable,
  saveStorefrontCustomerHint,
} from '../lib/pushEnvironment';

interface PushOptInPromptProps {
  tenant: PharmacyConfig;
  customerPhone?: string;
  customerName?: string;
  onClose: () => void;
  onSubscribed?: () => void;
}

type PromptStatus =
  | 'ready'
  | 'subscribing'
  | 'subscribed'
  | 'denied'
  | 'ios_pwa_required'
  | 'webview_required'
  | 'error';

export const PushOptInPrompt: React.FC<PushOptInPromptProps> = ({
  tenant,
  customerPhone = '',
  customerName = '',
  onClose,
  onSubscribed,
}) => {
  const cleanPhone = useMemo(
    () => String(customerPhone || '').replace(/\D/g, '').slice(0, 20),
    [customerPhone]
  );
  const cleanName = useMemo(
    () => String(customerName || '').trim().slice(0, 120),
    [customerName]
  );
  const firstName = useMemo(() => {
    const part = cleanName.split(/\s+/)[0] || '';
    return part && !/^\d+$/.test(part) ? part : '';
  }, [cleanName]);

  const [status, setStatus] = useState<PromptStatus>(() => {
    if (isIosSafariNonStandalone()) return 'ios_pwa_required';
    if (isEmbeddedWebView() || !isNativePushApiAvailable()) return 'webview_required';
    const perm = getNotificationPermissionSafe();
    if (perm === 'denied') return 'denied';
    return 'ready';
  });
  const [errorDetail, setErrorDetail] = useState<string | null>(null);
  const [copiedLink, setCopiedLink] = useState(false);

  const primaryColor = tenant?.primaryColor || '#059669';
  const secondaryColor = tenant?.secondaryColor || primaryColor;

  const registerSubscriptionWithChatInvite = useCallback(
    async (requestPermissionIfNeeded: boolean): Promise<boolean> => {
      if (!tenant?.id) return false;

      if (isIosSafariNonStandalone()) {
        setStatus('ios_pwa_required');
        return false;
      }
      if (isEmbeddedWebView() || !isNativePushApiAvailable()) {
        setStatus('webview_required');
        return false;
      }

      if (cleanPhone || cleanName) {
        saveStorefrontCustomerHint(tenant.id, {
          phone: cleanPhone || undefined,
          name: cleanName || undefined,
        });
      }

      setErrorDetail(null);
      setStatus('subscribing');

      try {
        let permission = Notification.permission;
        if (permission === 'default' && requestPermissionIfNeeded) {
          permission = await Promise.race([
            Notification.requestPermission(),
            new Promise<NotificationPermission>((resolve) =>
              setTimeout(() => resolve(Notification.permission || 'default'), 12000)
            ),
          ]);
        }

        if (permission === 'denied') {
          setStatus('denied');
          return false;
        }
        if (permission !== 'granted') {
          setStatus('ready');
          return false;
        }

        const registration = await (async () => {
          await navigator.serviceWorker
            .register('/sw.js', { scope: '/' })
            .catch(() => null);
          return Promise.race([
            navigator.serviceWorker.ready,
            new Promise<ServiceWorkerRegistration | null>((resolve) =>
              setTimeout(() => resolve(null), 5000)
            ),
          ]);
        })();

        if (!registration || !registration.pushManager) {
          setErrorDetail('Não foi possível inicializar o serviço de notificações neste navegador.');
          setStatus('error');
          return false;
        }

        const keyRes = await Promise.race([
          fetch(`/api/v1/push/vapid-public-key?tenantId=${encodeURIComponent(tenant.id)}`, {
            headers: { Accept: 'application/json' },
          }),
          new Promise<Response>((_, reject) =>
            setTimeout(() => reject(new Error('VAPID_TIMEOUT')), 5000)
          ),
        ]);
        const keyCt = (keyRes.headers.get('content-type') || '').toLowerCase();
        if (!keyRes.ok || !keyCt.includes('application/json')) {
          setErrorDetail('Serviço de notificações indisponível no momento.');
          setStatus('error');
          return false;
        }

        const keyData = await keyRes.json();
        const vapidPublicKey = String(keyData?.publicKey || '').trim();
        if (!vapidPublicKey) {
          setErrorDetail('Chave de notificação da loja não configurada.');
          setStatus('error');
          return false;
        }

        const expectedKeyBytes = urlBase64ToUint8Array(vapidPublicKey);
        let sub = await registration.pushManager.getSubscription();
        const oldEndpoint = sub?.endpoint || undefined;

        if (
          sub &&
          (!isRealPushEndpoint(sub.endpoint) ||
            !areApplicationServerKeysEqual(sub, expectedKeyBytes, vapidPublicKey, tenant.id))
        ) {
          await sub.unsubscribe().catch(() => {});
          await new Promise((resolve) => setTimeout(resolve, 120));
          sub = null;
        }

        if (!sub) {
          try {
            sub = await Promise.race([
              registration.pushManager.subscribe({
                userVisibleOnly: true,
                applicationServerKey: expectedKeyBytes,
              }),
              new Promise<PushSubscription | null>((resolve) =>
                setTimeout(() => resolve(null), 6000)
              ),
            ]);
          } catch (subErr: any) {
            if (
              subErr?.name === 'InvalidStateError' ||
              String(subErr?.message || '').toLowerCase().includes('different')
            ) {
              const stale = await registration.pushManager.getSubscription().catch(() => null);
              if (stale) {
                await stale.unsubscribe().catch(() => {});
                await new Promise((resolve) => setTimeout(resolve, 150));
              }
              sub = await registration.pushManager.subscribe({
                userVisibleOnly: true,
                applicationServerKey: expectedKeyBytes,
              });
            } else {
              throw subErr;
            }
          }
        }

        if (!sub || !isRealPushEndpoint(sub.endpoint)) {
          setErrorDetail('Não foi possível registrar este aparelho para notificações.');
          setStatus('error');
          return false;
        }

        const subJson = sub.toJSON();
        if (!subJson?.endpoint || !subJson?.keys?.p256dh || !subJson?.keys?.auth) {
          setErrorDetail('Assinatura Push incompleta retornada pelo navegador.');
          setStatus('error');
          return false;
        }

        const saveRes = await fetch('/api/v1/push/subscribe', {
          method: 'POST',
          headers: {
            'Content-Type': 'application/json',
            Accept: 'application/json',
          },
          body: JSON.stringify({
            tenantId: tenant.id,
            oldEndpoint: oldEndpoint && oldEndpoint !== subJson.endpoint ? oldEndpoint : undefined,
            subscription: subJson,
            userAgent: typeof navigator !== 'undefined' ? navigator.userAgent : 'FarmaFlow-PWA',
            customerPhone: cleanPhone || undefined,
            customerName: cleanName || undefined,
            source: 'chat_invite',
          }),
        });

        if (!saveRes.ok) {
          setErrorDetail('Falha ao salvar sua ativação no servidor da farmácia.');
          setStatus('error');
          return false;
        }

        try {
          (window as any).currentPushEndpoint = subJson.endpoint;
          localStorage.setItem(`ff_push_endpoint_${tenant.id}`, subJson.endpoint);
          localStorage.setItem('ff_push_endpoint', subJson.endpoint);
          localStorage.setItem(`ff_push_vapid_key_${tenant.id}`, vapidPublicKey);
          localStorage.setItem(`push_subscribed_${tenant.id}`, 'true');
          localStorage.setItem(`ff_push_subscribed_${tenant.id}`, 'true');
          clearPushPromptCooldown(tenant.id);
          dispatchPushSubscribedEvent(tenant.id);
        } catch {
          // ignore storage restrictions
        }

        notifyServiceWorkerPushContext(registration, tenant.id, vapidPublicKey);
        setStatus('subscribed');
        onSubscribed?.();
        return true;
      } catch (err: any) {
        console.warn('[PushOptInPrompt] Erro ao ativar notificações:', err);
        setErrorDetail('Não foi possível concluir a ativação. Tente novamente.');
        setStatus('error');
        return false;
      }
    },
    [tenant?.id, cleanPhone, cleanName, onSubscribed]
  );

  // Se o cliente já concedeu permissão anteriormente, garante o vínculo com telefone e origem 'chat_invite'
  useEffect(() => {
    if (
      status === 'ready' &&
      typeof window !== 'undefined' &&
      'Notification' in window &&
      Notification.permission === 'granted'
    ) {
      void registerSubscriptionWithChatInvite(false);
    }
  }, []);

  const handleCopyLink = async () => {
    try {
      await navigator.clipboard.writeText(window.location.href);
      setCopiedLink(true);
      setTimeout(() => setCopiedLink(false), 2500);
    } catch {
      setCopiedLink(false);
    }
  };

  return (
    <div
      className="fixed inset-0 z-[120] flex items-end sm:items-center justify-center bg-black/55 backdrop-blur-xs p-0 sm:p-4 animate-in fade-in duration-200"
      role="dialog"
      aria-modal="true"
      aria-labelledby="push-optin-title"
    >
      <div className="w-full sm:max-w-md bg-white rounded-t-3xl sm:rounded-3xl shadow-2xl overflow-hidden border border-gray-100 animate-in slide-in-from-bottom-6 duration-300">
        {/* Header colorido da Farmácia */}
        <div
          className="relative px-6 pt-6 pb-5 text-white"
          style={{
            background: `linear-gradient(135deg, ${primaryColor}, ${secondaryColor})`,
          }}
        >
          <button
            type="button"
            onClick={onClose}
            aria-label="Fechar convite de notificações"
            className="absolute top-4 right-4 w-9 h-9 rounded-full bg-white/20 hover:bg-white/30 text-white flex items-center justify-center transition-colors"
          >
            <X className="w-4 h-4" />
          </button>

          <div className="flex items-center gap-3.5 pr-10">
            {tenant?.logo ? (
              <img
                src={tenant.logo}
                alt={tenant.name}
                className="w-12 h-12 rounded-2xl object-cover bg-white border-2 border-white/40 shadow-md shrink-0"
              />
            ) : (
              <div className="w-12 h-12 rounded-2xl bg-white/20 border border-white/30 flex items-center justify-center shrink-0">
                <BellRing className="w-6 h-6 text-white" />
              </div>
            )}
            <div className="min-w-0">
              <span className="inline-flex items-center gap-1 text-[10px] font-black uppercase tracking-wider bg-white/20 px-2 py-0.5 rounded-full mb-1">
                <Sparkles className="w-3 h-3" /> Avisos no Celular
              </span>
              <h2 id="push-optin-title" className="text-lg font-black leading-tight truncate">
                {tenant?.name || 'Farmácia'}
              </h2>
            </div>
          </div>
        </div>

        {/* Corpo */}
        <div className="p-6 space-y-4">
          {status === 'subscribed' ? (
            <div className="text-center space-y-3 py-2">
              <div className="w-14 h-14 mx-auto rounded-2xl bg-emerald-100 text-emerald-600 flex items-center justify-center">
                <CheckCircle2 className="w-8 h-8" />
              </div>
              <h3 className="text-lg font-black text-gray-900">
                Ofertas ativadas{firstName ? `, ${firstName}` : ''}!
              </h3>
              <p className="text-sm text-gray-600 leading-relaxed">
                Pronto! Você vai receber promoções exclusivas, ofertas relâmpago e atualizações dos seus pedidos direto na tela do seu celular.
              </p>
              <button
                type="button"
                onClick={onClose}
                className="w-full py-3.5 px-5 rounded-2xl text-white font-black text-sm shadow-lg transition-transform active:scale-[0.98]"
                style={{ backgroundColor: primaryColor }}
              >
                Explorar Ofertas da Loja
              </button>
            </div>
          ) : status === 'ios_pwa_required' ? (
            <div className="space-y-4">
              <div className="flex items-start gap-3 bg-amber-50 border border-amber-200 rounded-2xl p-4">
                <Share className="w-5 h-5 text-amber-600 shrink-0 mt-0.5" />
                <div className="text-xs text-amber-950 space-y-1.5 leading-relaxed">
                  <p className="font-black text-sm">Quase lá no iPhone / iPad!</p>
                  <p>
                    No Safari do iPhone, as notificações só funcionam após adicionar a farmácia na sua Tela de Início:
                  </p>
                  <ol className="list-decimal pl-4 space-y-1 font-semibold">
                    <li>Toque no botão <strong>Compartilhar (↑)</strong> na barra do Safari.</li>
                    <li>Escolha <strong>&ldquo;Adicionar à Tela de Início&rdquo;</strong>.</li>
                    <li>Abra o ícone criado e toque em <strong>Ativar Ofertas</strong>.</li>
                  </ol>
                </div>
              </div>
              <button
                type="button"
                onClick={onClose}
                className="w-full py-3 rounded-2xl bg-gray-100 hover:bg-gray-200 text-gray-700 font-bold text-sm transition-colors"
              >
                Continuar na Loja
              </button>
            </div>
          ) : status === 'webview_required' ? (
            <div className="space-y-4">
              <div className="flex items-start gap-3 bg-blue-50 border border-blue-200 rounded-2xl p-4">
                <ExternalLink className="w-5 h-5 text-blue-600 shrink-0 mt-0.5" />
                <div className="text-xs text-blue-950 space-y-1.5 leading-relaxed">
                  <p className="font-black text-sm">Abra no navegador do celular</p>
                  <p>
                    Este link abriu dentro de um navegador interno (como o do WhatsApp). Para ativar notificações na tela de bloqueio, toque nos <strong>3 pontinhos (⋮)</strong> no topo e escolha <strong>&ldquo;Abrir no Chrome&rdquo;</strong> ou copie o link abaixo:
                  </p>
                </div>
              </div>
              <div className="flex flex-col gap-2">
                <button
                  type="button"
                  onClick={handleCopyLink}
                  className="w-full py-3.5 px-5 rounded-2xl text-white font-black text-sm shadow-md flex items-center justify-center gap-2"
                  style={{ backgroundColor: primaryColor }}
                >
                  <Copy className="w-4 h-4" />
                  {copiedLink ? 'Link Copiado! Cole no Chrome/Safari' : 'Copiar Link de Ativação'}
                </button>
                <button
                  type="button"
                  onClick={onClose}
                  className="w-full py-2.5 rounded-xl text-gray-500 hover:text-gray-700 font-semibold text-xs"
                >
                  Continuar navegando aqui
                </button>
              </div>
            </div>
          ) : status === 'denied' ? (
            <div className="space-y-4">
              <div className="flex items-start gap-3 bg-rose-50 border border-rose-200 rounded-2xl p-4">
                <ShieldAlert className="w-5 h-5 text-rose-600 shrink-0 mt-0.5" />
                <div className="text-xs text-rose-950 space-y-1.5 leading-relaxed">
                  <p className="font-black text-sm">Notificações bloqueadas neste navegador</p>
                  <p>
                    Para liberar, toque no <strong>ícone de cadeado / configurações</strong> ao lado do endereço do site, acesse <strong>Permissões → Notificações → Permitir</strong> e tente novamente.
                  </p>
                </div>
              </div>
              <div className="flex flex-col gap-2">
                <button
                  type="button"
                  onClick={() => void registerSubscriptionWithChatInvite(true)}
                  className="w-full py-3.5 px-5 rounded-2xl text-white font-black text-sm shadow-md"
                  style={{ backgroundColor: primaryColor }}
                >
                  Já liberei, tentar novamente
                </button>
                <button
                  type="button"
                  onClick={onClose}
                  className="w-full py-2.5 rounded-xl text-gray-500 hover:text-gray-700 font-semibold text-xs"
                >
                  Agora não
                </button>
              </div>
            </div>
          ) : (
            <div className="space-y-4">
              <div className="space-y-2">
                <h3 className="text-base sm:text-lg font-black text-gray-900 leading-snug">
                  {firstName ? `Olá, ${firstName}! ` : ''}Receba ofertas e avisos direto no seu celular
                </h3>
                <p className="text-sm text-gray-600 leading-relaxed">
                  Ative gratuitamente em 1 toque para receber cupons, ofertas relâmpago e acompanhar o andamento dos seus pedidos — sem precisar baixar aplicativo.
                </p>
              </div>

              {errorDetail && (
                <div className="text-xs font-semibold text-rose-700 bg-rose-50 border border-rose-200 rounded-xl px-3 py-2">
                  {errorDetail}
                </div>
              )}

              <div className="flex flex-col gap-2 pt-1">
                <button
                  type="button"
                  disabled={status === 'subscribing'}
                  onClick={() => void registerSubscriptionWithChatInvite(true)}
                  className="w-full py-3.5 px-5 rounded-2xl text-white font-black text-sm shadow-lg hover:opacity-95 active:scale-[0.99] transition-all flex items-center justify-center gap-2 disabled:opacity-60"
                  style={{ backgroundColor: primaryColor }}
                >
                  <BellRing className="w-4 h-4" />
                  {status === 'subscribing' ? 'Ativando notificações...' : 'Ativar Ofertas e Avisos'}
                </button>
                <button
                  type="button"
                  onClick={onClose}
                  className="w-full py-2.5 rounded-xl text-gray-500 hover:bg-gray-100 hover:text-gray-700 font-semibold text-xs transition-colors"
                >
                  Agora não, só ver a loja
                </button>
              </div>
            </div>
          )}
        </div>
      </div>
    </div>
  );
};
