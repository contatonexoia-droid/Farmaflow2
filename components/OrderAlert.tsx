import React, { useState, useEffect } from 'react';
import { Order } from '../types';
import { BellRing, Check, Volume2, VolumeX, Play, Clock } from 'lucide-react';
import { playOrderAlertChime, isAudioMuted, setAudioMuted, unlockAudio, isAudioUnlocked, initAudioUnlockListeners } from '../utils/orderAlertAudio';

interface OrderAlertProps {
  unacknowledgedOrders: Order[];
  onAcknowledge: () => void;
  primaryColor?: string;
}

export const OrderAlert: React.FC<OrderAlertProps> = ({ unacknowledgedOrders, onAcknowledge, primaryColor = '#10b981' }) => {
  const [muted, setMuted] = useState(isAudioMuted());
  const [unlocked, setUnlocked] = useState(isAudioUnlocked());

  useEffect(() => {
    initAudioUnlockListeners(() => setUnlocked(true));
    const checkUnlock = setInterval(() => {
      if (isAudioUnlocked() !== unlocked) {
        setUnlocked(isAudioUnlocked());
      }
    }, 1000);
    return () => clearInterval(checkUnlock);
  }, [unlocked]);

  const handleToggleMute = (e: React.MouseEvent) => {
    e.stopPropagation();
    const next = !muted;
    setMuted(next);
    setAudioMuted(next);
    if (!next) {
      unlockAudio().then(() => playOrderAlertChime(0.8));
    }
  };

  const handleTestSound = (e: React.MouseEvent) => {
    e.stopPropagation();
    unlockAudio().then(() => playOrderAlertChime(0.9));
  };

  if (unacknowledgedOrders.length === 0) return null;

  const latestOrder = unacknowledgedOrders[unacknowledgedOrders.length - 1];

  return (
    <div className="fixed inset-0 z-[99999] bg-black/60 backdrop-blur-sm flex items-center justify-center p-4 animate-in fade-in duration-300">
      <div className="bg-white rounded-[2.5rem] shadow-2xl border-4 border-red-500 max-w-lg w-full overflow-hidden flex flex-col relative animate-in zoom-in-95 duration-300">
        
        {/* Top Warning Banner */}
        <div className="bg-red-600 text-white px-6 py-4 flex items-center justify-between">
          <div className="flex items-center gap-3">
            <div className="w-10 h-10 bg-white/20 rounded-2xl flex items-center justify-center animate-bounce">
              <BellRing size={22} className="text-white" />
            </div>
            <div>
              <h3 className="text-lg font-black leading-tight tracking-tight">
                {unacknowledgedOrders.length === 1 ? 'NOVO PEDIDO RECEBIDO!' : `${unacknowledgedOrders.length} NOVOS PEDIDOS!`}
              </h3>
              <p className="text-xs font-bold text-red-100 uppercase tracking-widest">
                Ação necessária no balcão
              </p>
            </div>
          </div>

          <div className="flex items-center gap-2">
            <button
              onClick={handleTestSound}
              className="px-3 py-1.5 bg-white/10 hover:bg-white/20 text-white rounded-xl text-xs font-bold transition-colors flex items-center gap-1"
              title="Testar som de alerta"
            >
              <Play size={14} /> Testar Som
            </button>
            <button
              onClick={handleToggleMute}
              className="p-2 bg-white/10 hover:bg-white/20 text-white rounded-xl transition-colors"
              title={muted ? "Ativar som" : "Silenciar som"}
            >
              {muted ? <VolumeX size={18} /> : <Volume2 size={18} />}
            </button>
          </div>
        </div>

        {/* Content Body */}
        <div className="p-6 space-y-4 max-h-[60vh] overflow-y-auto custom-scrollbar">
          {!unlocked && (
            <div 
              onClick={() => unlockAudio().then(() => setUnlocked(true))}
              className="bg-amber-50 border-2 border-amber-200 text-amber-900 p-3 rounded-2xl text-xs font-bold flex items-center justify-between cursor-pointer hover:bg-amber-100 transition-colors"
            >
              <span className="flex items-center gap-2">
                <BellRing size={16} className="text-amber-600" /> Clique aqui para autorizar o alarme sonoro
              </span>
              <span className="bg-amber-600 text-white px-2.5 py-1 rounded-xl text-[10px] font-black uppercase tracking-wider">
                Ativar Som
              </span>
            </div>
          )}

          <div className="bg-gray-50 border border-gray-100 rounded-3xl p-5 space-y-3">
            <div className="flex items-center justify-between">
              <span className="text-xs font-black text-gray-400 uppercase tracking-widest">
                Pedido #{latestOrder.id.slice(-6).toUpperCase()}
              </span>
              <span className="px-3 py-1 bg-emerald-100 text-emerald-800 rounded-full text-xs font-black uppercase tracking-wide">
                R$ {latestOrder.total.toFixed(2)}
              </span>
            </div>

            <div>
              <h4 className="text-base font-black text-gray-900">
                {latestOrder.customer.name}
              </h4>
              <p className="text-xs font-bold text-gray-500 flex items-center gap-1.5 mt-0.5">
                <Clock size={12} /> {latestOrder.date ? new Date(latestOrder.date).toLocaleTimeString([], { hour: '2-digit', minute: '2-digit' }) : 'Agora'} • {latestOrder.deliveryMode === 'delivery' ? 'Entrega em Domicílio' : 'Retirada na Loja'}
              </p>
            </div>

            {/* Items summary */}
            <div className="border-t border-gray-200/60 pt-3 space-y-1.5">
              <span className="text-[10px] font-black text-gray-400 uppercase tracking-widest">Itens do Pedido ({latestOrder.items.length}):</span>
              <div className="max-h-32 overflow-y-auto space-y-1 pr-1">
                {latestOrder.items.map((item, idx) => (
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

        {/* Footer Action */}
        <div className="p-6 bg-gray-50 border-t border-gray-100">
          <button
            onClick={onAcknowledge}
            className="w-full py-4 rounded-2xl font-black text-white text-sm uppercase tracking-widest shadow-xl transition-all hover:scale-[1.02] active:scale-95 flex items-center justify-center gap-2"
            style={{ backgroundColor: primaryColor || '#10b981' }}
          >
            <Check size={20} strokeWidth={3} /> Visualizar e Silenciar Alerta
          </button>
        </div>

      </div>
    </div>
  );
};
