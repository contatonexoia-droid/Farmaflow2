import React, { useState, useEffect } from 'react';
import { Order } from '../types';
import { BellRing, Check, Volume2, VolumeX, Play, Clock, Eye } from 'lucide-react';
import {
  playTenantOrderAlert,
  isAudioMuted,
  setAudioMuted,
  unlockAudio,
  isAudioUnlocked,
  initAudioUnlockListeners,
  subscribeAudioState,
} from '../utils/orderAlertAudio';

interface OrderAlertProps {
  unacknowledgedOrders: Order[];
  onAcknowledge: () => void;
  onSilence?: () => void;
  primaryColor?: string;
  soundType?: string;
  soundVolume?: number;
}

export const OrderAlert: React.FC<OrderAlertProps> = ({
  unacknowledgedOrders,
  onAcknowledge,
  onSilence,
  primaryColor = '#10b981',
  soundType,
  soundVolume,
}) => {
  const [muted, setMuted] = useState(isAudioMuted());
  const [unlocked, setUnlocked] = useState(isAudioUnlocked());

  useEffect(() => {
    const syncState = () => {
      setMuted(isAudioMuted());
      setUnlocked(isAudioUnlocked());
    };
    initAudioUnlockListeners(syncState);
    const unsubscribe = subscribeAudioState(syncState);
    return () => {
      unsubscribe();
    };
  }, []);

  const handleToggleMute = (e: React.MouseEvent) => {
    e.stopPropagation();
    const next = !muted;
    setMuted(next);
    setAudioMuted(next);
    if (!next) {
      unlockAudio().then(() =>
        playTenantOrderAlert({
          soundType,
          volume: soundVolume,
        }),
      );
    }
  };

  const handleTestSound = (e: React.MouseEvent) => {
    e.stopPropagation();
    if (isAudioMuted()) {
      setAudioMuted(false);
    }
    unlockAudio().then(() =>
      playTenantOrderAlert({
        soundType,
        volume: soundVolume,
        bypassMute: true,
      }),
    );
  };

  if (unacknowledgedOrders.length === 0) return null;

  const latestOrder = unacknowledgedOrders[unacknowledgedOrders.length - 1];
  const isTestOrder = String(latestOrder.id || '').startsWith('TEST-');

  return (
    <div className="fixed inset-0 z-[9999] bg-black/65 backdrop-blur-sm flex items-center justify-center p-4 animate-in fade-in duration-300">
      <div className="bg-white rounded-[2.5rem] shadow-2xl border-4 border-red-500 max-w-lg w-full overflow-hidden flex flex-col relative animate-in zoom-in-95 duration-300">
        
        {/* Top Warning Banner */}
        <div className="bg-red-600 text-white px-5 sm:px-6 py-4 flex items-center justify-between gap-2">
          <div className="flex items-center gap-3 min-w-0">
            <div className="w-10 h-10 bg-white/20 rounded-2xl flex items-center justify-center animate-bounce shrink-0">
              <BellRing size={22} className="text-white" />
            </div>
            <div className="min-w-0">
              <div className="flex items-center gap-2 flex-wrap">
                <h3 className="text-base sm:text-lg font-black leading-tight tracking-tight">
                  {unacknowledgedOrders.length === 1 ? 'NOVO PEDIDO RECEBIDO!' : `${unacknowledgedOrders.length} NOVOS PEDIDOS!`}
                </h3>
                {isTestOrder && (
                  <span className="px-2 py-0.5 bg-amber-300 text-amber-950 rounded-md text-[10px] font-black uppercase tracking-wider">
                    MODO TESTE
                  </span>
                )}
              </div>
              <p className="text-[11px] font-bold text-red-100 uppercase tracking-widest">
                Ação necessária no balcão
              </p>
            </div>
          </div>

          <div className="flex items-center gap-1.5 shrink-0">
            <button
              type="button"
              onClick={handleTestSound}
              className="px-2.5 py-1.5 bg-white/15 hover:bg-white/25 text-white rounded-xl text-xs font-bold transition-colors flex items-center gap-1"
              title="Testar som de alerta"
            >
              <Play size={14} /> <span className="hidden sm:inline">Testar</span>
            </button>
            <button
              type="button"
              onClick={handleToggleMute}
              className="p-2 bg-white/15 hover:bg-white/25 text-white rounded-xl transition-colors"
              title={muted ? "Ativar som" : "Silenciar som"}
            >
              {muted ? <VolumeX size={18} /> : <Volume2 size={18} />}
            </button>
          </div>
        </div>

        {/* Content Body */}
        <div className="p-5 sm:p-6 space-y-4 max-h-[60vh] overflow-y-auto custom-scrollbar">
          {!unlocked && !muted && (
            <button
              type="button"
              onClick={() =>
                unlockAudio().then(() =>
                  playTenantOrderAlert({
                    soundType,
                    volume: soundVolume,
                  }),
                )
              }
              className="w-full bg-amber-50 border-2 border-amber-300 text-amber-900 p-3 rounded-2xl text-xs font-bold flex items-center justify-between gap-2 cursor-pointer hover:bg-amber-100 transition-colors text-left"
            >
              <span className="flex items-center gap-2">
                <BellRing size={16} className="text-amber-600 shrink-0" />
                <span>Clique aqui para ativar o som de pedidos neste aparelho</span>
              </span>
              <span className="bg-amber-600 text-white px-2.5 py-1 rounded-xl text-[10px] font-black uppercase tracking-wider shrink-0">
                Ativar Som
              </span>
            </button>
          )}

          <div className="bg-gray-50 border border-gray-100 rounded-3xl p-4 sm:p-5 space-y-3">
            <div className="flex items-center justify-between">
              <span className="text-xs font-black text-gray-400 uppercase tracking-widest">
                Pedido #{String(latestOrder.id || '').slice(-6).toUpperCase()}
              </span>
              <span className="px-3 py-1 bg-emerald-100 text-emerald-800 rounded-full text-xs font-black uppercase tracking-wide">
                R$ {Number(latestOrder.total || 0).toFixed(2)}
              </span>
            </div>

            <div>
              <h4 className="text-base font-black text-gray-900">
                {latestOrder.customer?.name || 'Cliente'}
              </h4>
              <p className="text-xs font-bold text-gray-500 flex items-center gap-1.5 mt-0.5">
                <Clock size={12} /> {latestOrder.date ? new Date(latestOrder.date).toLocaleTimeString([], { hour: '2-digit', minute: '2-digit' }) : 'Agora'} • {latestOrder.deliveryMode === 'delivery' ? 'Entrega em Domicílio' : 'Retirada na Loja'}
              </p>
            </div>

            {/* Items summary */}
            <div className="border-t border-gray-200/60 pt-3 space-y-1.5">
              <span className="text-[10px] font-black text-gray-400 uppercase tracking-widest">Itens do Pedido ({latestOrder.items?.length || 0}):</span>
              <div className="max-h-32 overflow-y-auto space-y-1 pr-1">
                {(latestOrder.items || []).map((item, idx) => (
                  <div key={idx} className="flex justify-between items-center text-xs font-bold text-gray-800 bg-white p-2 rounded-xl border border-gray-100">
                    <span className="line-clamp-1">{item.quantity}x {item.name || (item as any).product?.name || 'Produto'}</span>
                    <span className="text-gray-500 font-mono">R$ {((item.price || (item as any).product?.price || 0) * item.quantity).toFixed(2)}</span>
                  </div>
                ))}
              </div>
            </div>
          </div>

          {unacknowledgedOrders.length > 1 && (
            <p className="text-center text-xs font-bold text-gray-500">
              E mais {unacknowledgedOrders.length - 1} {unacknowledgedOrders.length === 2 ? 'outro pedido pendente' : 'outros pedidos pendentes'}.
            </p>
          )}
        </div>

        {/* Footer Actions */}
        <div className="p-5 sm:p-6 bg-gray-50 border-t border-gray-100 flex flex-col sm:flex-row gap-3">
          <button
            type="button"
            onClick={onAcknowledge}
            className="flex-1 py-4 px-5 rounded-2xl font-black text-white text-sm uppercase tracking-widest shadow-xl transition-all hover:scale-[1.02] active:scale-95 flex items-center justify-center gap-2"
            style={{ backgroundColor: primaryColor || '#10b981' }}
          >
            <Eye size={18} strokeWidth={3} /> Ver Pedido
          </button>
          <button
            type="button"
            onClick={onSilence || onAcknowledge}
            className="py-4 px-5 rounded-2xl font-black text-gray-700 bg-white hover:bg-gray-100 border border-gray-200 text-xs uppercase tracking-widest shadow-sm transition-all active:scale-95 flex items-center justify-center gap-2"
          >
            <Check size={16} strokeWidth={3} /> Silenciar
          </button>
        </div>

      </div>
    </div>
  );
};
