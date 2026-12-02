import React from "react";
import {
  Smartphone,
  Download,
  Share,
  PlusSquare,
  MoreVertical,
  X,
  CheckCircle2,
} from "lucide-react";
import { usePwaInstall } from "../hooks/usePwaInstall";

interface DeliveryPwaInstallModalProps {
  isOpen: boolean;
  onClose: () => void;
  isIOS: boolean;
  profileLabel?: string;
}

export const DeliveryPwaInstallModal: React.FC<DeliveryPwaInstallModalProps> = ({
  isOpen,
  onClose,
  isIOS,
  profileLabel = "App de Entregas",
}) => {
  if (!isOpen) return null;

  return (
    <div
      className="fixed inset-0 z-[200] bg-slate-900/60 backdrop-blur-xs flex items-end sm:items-center justify-center p-4"
      onClick={onClose}
    >
      <div
        className="bg-white rounded-3xl shadow-2xl border border-emerald-100 p-6 max-w-md w-full relative space-y-4"
        onClick={(e) => e.stopPropagation()}
      >
        <button
          type="button"
          onClick={onClose}
          className="absolute top-4 right-4 w-9 h-9 bg-gray-100 hover:bg-gray-200 text-gray-500 rounded-full flex items-center justify-center transition-colors cursor-pointer"
          aria-label="Fechar"
        >
          <X size={18} />
        </button>

        <div className="flex items-center gap-3 pr-8">
          <div className="w-12 h-12 rounded-2xl bg-emerald-50 text-emerald-600 border border-emerald-100 flex items-center justify-center shrink-0">
            <Smartphone size={24} />
          </div>
          <div>
            <p className="text-[11px] font-black uppercase tracking-wider text-emerald-600">
              Instalar {profileLabel}
            </p>
            <h3 className="text-lg font-black text-gray-900 leading-tight">
              Adicionar à Tela Inicial
            </h3>
          </div>
        </div>

        <p className="text-xs text-gray-600 font-medium leading-relaxed">
          Acesse mais rápido com ícone direto no celular, tela cheia e sem precisar abrir o navegador.
        </p>

        {isIOS ? (
          <div className="space-y-2.5 bg-slate-50 border border-slate-200 rounded-2xl p-4 text-xs text-slate-800">
            <div className="flex items-start gap-2.5">
              <span className="w-5 h-5 rounded-full bg-emerald-600 text-white font-black text-[11px] flex items-center justify-center shrink-0 mt-0.5">
                1
              </span>
              <p className="leading-relaxed">
                No Safari, toque no botão{" "}
                <span className="inline-flex items-center gap-1 font-black text-slate-900">
                  <Share size={13} className="text-blue-600" /> Compartilhar
                </span>{" "}
                na barra inferior (ou superior).
              </p>
            </div>
            <div className="flex items-start gap-2.5">
              <span className="w-5 h-5 rounded-full bg-emerald-600 text-white font-black text-[11px] flex items-center justify-center shrink-0 mt-0.5">
                2
              </span>
              <p className="leading-relaxed">
                Role as opções e toque em{" "}
                <span className="inline-flex items-center gap-1 font-black text-slate-900">
                  <PlusSquare size={13} className="text-emerald-600" /> Adicionar à Tela de Início
                </span>{" "}
                e confirme em <strong>Adicionar</strong>.
              </p>
            </div>
          </div>
        ) : (
          <div className="space-y-2.5 bg-slate-50 border border-slate-200 rounded-2xl p-4 text-xs text-slate-800">
            <div className="flex items-start gap-2.5">
              <span className="w-5 h-5 rounded-full bg-emerald-600 text-white font-black text-[11px] flex items-center justify-center shrink-0 mt-0.5">
                1
              </span>
              <p className="leading-relaxed">
                Toque no menu do navegador{" "}
                <span className="inline-flex items-center gap-1 font-black text-slate-900">
                  <MoreVertical size={13} className="text-slate-700" /> (⋮)
                </span>{" "}
                no canto superior direito (ou no ícone de instalar na barra de endereço).
              </p>
            </div>
            <div className="flex items-start gap-2.5">
              <span className="w-5 h-5 rounded-full bg-emerald-600 text-white font-black text-[11px] flex items-center justify-center shrink-0 mt-0.5">
                2
              </span>
              <p className="leading-relaxed">
                Escolha <strong>&ldquo;Instalar aplicativo&rdquo;</strong> ou{" "}
                <strong>&ldquo;Adicionar à tela inicial&rdquo;</strong>.
              </p>
            </div>
          </div>
        )}

        <button
          type="button"
          onClick={onClose}
          className="w-full py-3 bg-emerald-600 hover:bg-emerald-700 text-white rounded-2xl font-black text-xs uppercase tracking-wider transition-colors cursor-pointer"
        >
          Entendi
        </button>
      </div>
    </div>
  );
};

interface DeliveryPwaInstallControlProps {
  variant?: "banner" | "button";
  tenantId?: string;
  profileLabel?: string;
  showInstalledBadge?: boolean;
}

export const DeliveryPwaInstallControl: React.FC<DeliveryPwaInstallControlProps> = ({
  variant = "button",
  tenantId,
  profileLabel = "App de Entregas",
  showInstalledBadge = true,
}) => {
  const {
    isInstalled,
    isIOS,
    installing,
    showGuideModal,
    closeGuideModal,
    triggerInstall,
  } = usePwaInstall({ tenantId });

  if (isInstalled) {
    if (!showInstalledBadge) return null;
    return (
      <span
        className="inline-flex items-center gap-1.5 px-3 py-1.5 rounded-xl bg-emerald-50 border border-emerald-200 text-emerald-700 text-[11px] font-black tracking-wide"
        title="Aplicativo instalado em modo standalone"
      >
        <CheckCircle2 size={13} className="shrink-0" />
        📱 App Instalado
      </span>
    );
  }

  return (
    <>
      {variant === "banner" ? (
        <div className="bg-gradient-to-r from-emerald-50 to-teal-50 border border-emerald-200 rounded-2xl px-3.5 py-2.5 flex items-center justify-between gap-3 shadow-xs">
          <div className="flex items-center gap-2.5 min-w-0">
            <div className="w-9 h-9 rounded-xl bg-emerald-600 text-white flex items-center justify-center shrink-0 shadow-xs">
              <Smartphone size={18} />
            </div>
            <div className="min-w-0">
              <p className="text-xs font-black text-emerald-950 truncate">
                Baixar App de Entregas
              </p>
              <p className="text-[11px] text-emerald-800/80 font-medium truncate">
                Atalho direto na tela inicial do celular
              </p>
            </div>
          </div>
          <button
            type="button"
            disabled={installing}
            onClick={() => void triggerInstall()}
            className="shrink-0 px-3.5 py-2 bg-emerald-600 hover:bg-emerald-700 disabled:opacity-60 text-white rounded-xl text-[11px] font-black uppercase tracking-wider flex items-center gap-1.5 transition-colors shadow-xs cursor-pointer"
          >
            <Download size={13} />
            <span>📲 Baixar App</span>
          </button>
        </div>
      ) : (
        <button
          type="button"
          disabled={installing}
          onClick={() => void triggerInstall()}
          className="px-3.5 py-2.5 bg-emerald-50 hover:bg-emerald-100 border border-emerald-200 text-emerald-800 rounded-xl text-xs font-black uppercase tracking-wider flex items-center gap-2 transition-colors cursor-pointer"
        >
          <Download size={14} />
          <span>📲 Baixar App</span>
        </button>
      )}

      <DeliveryPwaInstallModal
        isOpen={showGuideModal}
        onClose={closeGuideModal}
        isIOS={isIOS}
        profileLabel={profileLabel}
      />
    </>
  );
};
