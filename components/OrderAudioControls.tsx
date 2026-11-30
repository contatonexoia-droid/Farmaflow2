import React, { useEffect, useState } from 'react';
import { Volume2, VolumeX, BellRing, Play } from 'lucide-react';
import {
  isAudioUnlocked,
  isAudioMuted,
  setAudioMuted,
  unlockAudio,
  playTenantOrderAlert,
  initAudioUnlockListeners,
  subscribeAudioState,
} from '../utils/orderAlertAudio';

interface OrderAudioControlsProps {
  onTestOrderAlert?: () => void;
  audioBlocked?: boolean;
  compact?: boolean;
  soundType?: string;
  soundVolume?: number;
  showTestButton?: boolean;
  headerIconOnly?: boolean;
}

export const OrderAudioControls: React.FC<OrderAudioControlsProps> = ({
  onTestOrderAlert,
  audioBlocked = false,
  compact = false,
  soundType,
  soundVolume,
  showTestButton = true,
  headerIconOnly = false,
}) => {
  const [unlocked, setUnlocked] = useState(isAudioUnlocked());
  const [muted, setMuted] = useState(isAudioMuted());

  useEffect(() => {
    const sync = () => {
      setUnlocked(isAudioUnlocked());
      setMuted(isAudioMuted());
    };
    initAudioUnlockListeners(sync);
    const unsub = subscribeAudioState(sync);
    return () => unsub();
  }, []);

  const needsActivation = (!unlocked || audioBlocked) && !muted;

  const handlePrimaryClick = async () => {
    if (needsActivation) {
      const ok = await unlockAudio();
      if (ok) {
        await playTenantOrderAlert({
          soundType,
          volume: soundVolume,
        });
      }
      return;
    }

    const nextMuted = !muted;
    setAudioMuted(nextMuted);
    setMuted(nextMuted);
    if (!nextMuted) {
      const ok = await unlockAudio();
      if (ok) {
        await playTenantOrderAlert({
          soundType,
          volume: soundVolume,
        });
      }
    }
  };

  const handleTestClick = async () => {
    await unlockAudio();
    if (isAudioMuted()) {
      setAudioMuted(false);
      setMuted(false);
    }
    if (onTestOrderAlert) {
      onTestOrderAlert();
    } else {
      await playTenantOrderAlert({
        soundType,
        volume: soundVolume,
        bypassMute: true,
      });
    }
  };

  if (headerIconOnly) {
    return (
      <button
        type="button"
        onClick={handlePrimaryClick}
        className={`flex items-center justify-center gap-1.5 rounded-xl font-black transition-all active:scale-95 border shrink-0 ${
          needsActivation
            ? 'px-2.5 py-1.5 text-[11px] bg-amber-100 hover:bg-amber-200 text-amber-900 border-amber-300 animate-pulse shadow-sm whitespace-nowrap'
            : muted
              ? 'p-2 bg-gray-100 hover:bg-gray-200 text-gray-500 border-gray-200'
              : 'p-2 bg-emerald-50 hover:bg-emerald-100 text-emerald-700 border-emerald-200'
        }`}
        aria-label={
          needsActivation
            ? 'Ativar som de pedidos'
            : muted
              ? 'Som silenciado — clique para ativar'
              : 'Som de pedidos ativo — clique para silenciar'
        }
        title={
          needsActivation
            ? 'Clique para desbloquear o som de novos pedidos no navegador'
            : muted
              ? 'Som silenciado — clique para ativar'
              : 'Som de pedidos ativo — clique para silenciar'
        }
      >
        {needsActivation ? (
          <>
            <VolumeX size={14} className="text-amber-800 shrink-0" />
            <span>Ativar som</span>
          </>
        ) : muted ? (
          <VolumeX size={16} className="text-gray-500 shrink-0" />
        ) : (
          <Volume2 size={16} className="text-emerald-600 shrink-0" />
        )}
      </button>
    );
  }

  return (
    <div className="flex flex-wrap items-center gap-2">
      <button
        type="button"
        onClick={handlePrimaryClick}
        className={`flex items-center gap-1.5 rounded-xl font-black transition-all active:scale-95 border ${
          compact ? 'px-2.5 py-1.5 text-[11px]' : 'px-3 py-2 text-xs'
        } ${
          needsActivation
            ? 'bg-amber-100 hover:bg-amber-200 text-amber-900 border-amber-300 animate-pulse shadow-sm'
            : muted
              ? 'bg-gray-100 hover:bg-gray-200 text-gray-600 border-gray-200'
              : 'bg-emerald-50 hover:bg-emerald-100 text-emerald-700 border-emerald-200'
        }`}
        title={
          needsActivation
            ? 'Clique para desbloquear o som de novos pedidos no navegador'
            : muted
              ? 'Som desativado — clique para ativar'
              : 'Som de pedidos ativo — clique para silenciar'
        }
      >
        {needsActivation ? (
          <>
            <BellRing size={14} className="text-amber-700 shrink-0" />
            <span>Ativar som de pedidos</span>
          </>
        ) : muted ? (
          <>
            <VolumeX size={14} className="text-gray-500 shrink-0" />
            <span>Som OFF</span>
          </>
        ) : (
          <>
            <Volume2 size={14} className="text-emerald-600 shrink-0" />
            <span>Som ON</span>
          </>
        )}
      </button>

      {showTestButton && (
        <button
          type="button"
          onClick={handleTestClick}
          className={`flex items-center gap-1.5 rounded-xl font-black bg-red-50 hover:bg-red-100 text-red-600 border border-red-200 transition-all active:scale-95 ${
            compact ? 'px-2.5 py-1.5 text-[11px]' : 'px-3 py-2 text-xs'
          }`}
          title="Tocar campainha e abrir alerta visual de teste"
        >
          <Play size={13} className="shrink-0 fill-current" />
          <span>Testar Alerta</span>
        </button>
      )}
    </div>
  );
};
