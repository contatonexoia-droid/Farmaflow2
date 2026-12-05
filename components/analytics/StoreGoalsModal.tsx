import React from 'react';
import { Target, X, Building2, Calendar } from 'lucide-react';
import { StoreGoalFormData, StoreOptionItem } from './types';

interface StoreGoalsModalProps {
  isOpen: boolean;
  onClose: () => void;
  effectiveIsNetworkCapable: boolean;
  availableStoresList: StoreOptionItem[];
  targetStoreId: string;
  onChangeTargetStore: (storeId: string) => void;
  monthRef: string;
  onChangeMonthRef: (monthRef: string) => void;
  goal: StoreGoalFormData;
  onChangeGoal: React.Dispatch<React.SetStateAction<StoreGoalFormData>>;
  isLoading: boolean;
  isSaving: boolean;
  onSubmit: (e: React.FormEvent) => void;
}

export const StoreGoalsModal: React.FC<StoreGoalsModalProps> = ({
  isOpen,
  onClose,
  effectiveIsNetworkCapable,
  availableStoresList,
  targetStoreId,
  onChangeTargetStore,
  monthRef,
  onChangeMonthRef,
  goal,
  onChangeGoal,
  isLoading,
  isSaving,
  onSubmit,
}) => {
  if (!isOpen) return null;

  return (
    <div className="fixed inset-0 z-50 bg-black/50 backdrop-blur-xs flex items-center justify-center p-4">
      <div className="bg-white rounded-2xl border border-slate-200 shadow-2xl max-w-lg w-full overflow-hidden animate-in zoom-in-95 duration-150">
        <div className="px-5 py-4 border-b border-slate-200 flex items-center justify-between bg-slate-50">
          <div className="flex items-center gap-2">
            <Target className="w-5 h-5 text-emerald-600" />
            <div>
              <h3 className="font-black text-slate-900 text-base">
                Metas Mensais & Capacidade
              </h3>
              <p className="text-[11px] text-slate-500">
                Defina metas de vendas, SLA, CSAT e capacidade para cálculo do ranking e escala
              </p>
            </div>
          </div>
          <button
            type="button"
            onClick={onClose}
            className="p-1.5 rounded-lg text-slate-400 hover:text-slate-700 hover:bg-slate-200/60 cursor-pointer"
          >
            <X className="w-4 h-4" />
          </button>
        </div>

        <form onSubmit={onSubmit} className="p-5 space-y-4">
          <div className="grid grid-cols-1 sm:grid-cols-2 gap-3 p-3.5 rounded-xl bg-emerald-50/60 border border-emerald-200">
            {effectiveIsNetworkCapable && availableStoresList.length > 1 ? (
              <div>
                <label className="text-xs font-black text-slate-800 flex items-center gap-1.5 mb-1">
                  <Building2 className="w-3.5 h-3.5 text-emerald-600" />
                  <span>Unidade</span>
                </label>
                <select
                  value={targetStoreId}
                  onChange={(e) => onChangeTargetStore(e.target.value)}
                  className="w-full rounded-xl border border-emerald-300 bg-white px-3 py-2 text-xs font-bold text-slate-900 focus:outline-none focus:ring-2 focus:ring-emerald-500 cursor-pointer"
                >
                  {availableStoresList.map((store) => (
                    <option key={store.id} value={store.id}>
                      {store.name}
                      {store.isMatrix ? ' (Matriz)' : ''}
                    </option>
                  ))}
                </select>
              </div>
            ) : (
              <div>
                <span className="text-xs font-black text-slate-800 flex items-center gap-1.5 mb-1">
                  <Building2 className="w-3.5 h-3.5 text-emerald-600" />
                  <span>Unidade</span>
                </span>
                <div className="rounded-xl border border-emerald-200 bg-white px-3 py-2 text-xs font-bold text-slate-800 truncate">
                  {availableStoresList[0]?.name || 'Loja Atual'}
                </div>
              </div>
            )}

            <div>
              <label className="text-xs font-black text-slate-800 flex items-center gap-1.5 mb-1">
                <Calendar className="w-3.5 h-3.5 text-emerald-600" />
                <span>Mês de referência</span>
              </label>
              <input
                type="month"
                value={monthRef}
                onChange={(e) => onChangeMonthRef(e.target.value)}
                required
                className="w-full rounded-xl border border-emerald-300 bg-white px-3 py-1.5 text-xs font-bold text-slate-900 focus:outline-none focus:ring-2 focus:ring-emerald-500"
              />
            </div>
          </div>

          {isLoading ? (
            <div className="py-8 text-center text-xs font-bold text-slate-500">
              Carregando metas da unidade...
            </div>
          ) : (
            <div className="grid grid-cols-1 sm:grid-cols-2 gap-3.5">
              <div className="sm:col-span-2">
                <label className="block text-xs font-bold text-slate-700 mb-1">
                  Meta Mensal de Vendas / Receita no Chat (R$)
                </label>
                <input
                  type="number"
                  min={0}
                  step="0.01"
                  value={goal.target_revenue}
                  onChange={(e) =>
                    onChangeGoal((prev) => ({
                      ...prev,
                      target_revenue: Math.max(0, Number(e.target.value) || 0),
                    }))
                  }
                  className="w-full rounded-xl border border-slate-300 px-3 py-2 text-sm font-black text-slate-900 focus:outline-none focus:ring-2 focus:ring-emerald-500"
                  placeholder="Ex.: 25000"
                />
                <span className="text-[10px] text-slate-400">
                  Deixe 0 caso queira avaliar apenas pela taxa de conversão
                </span>
              </div>

              <div>
                <label className="block text-xs font-bold text-slate-700 mb-1">
                  Meta de Conversão (%)
                </label>
                <input
                  type="number"
                  min={1}
                  max={100}
                  step="0.5"
                  value={goal.target_conversion_rate}
                  onChange={(e) =>
                    onChangeGoal((prev) => ({
                      ...prev,
                      target_conversion_rate: Math.max(
                        1,
                        Math.min(100, Number(e.target.value) || 30)
                      ),
                    }))
                  }
                  className="w-full rounded-xl border border-slate-300 px-3 py-2 text-xs font-bold text-slate-900 focus:outline-none focus:ring-2 focus:ring-emerald-500"
                />
                <span className="text-[10px] text-slate-400">Padrão sugerido: 30%</span>
              </div>

              <div>
                <label className="block text-xs font-bold text-slate-700 mb-1">
                  Tempo Máx. 1ª Resposta (min)
                </label>
                <input
                  type="number"
                  min={0.5}
                  max={240}
                  step="0.5"
                  value={goal.target_first_response_minutes}
                  onChange={(e) =>
                    onChangeGoal((prev) => ({
                      ...prev,
                      target_first_response_minutes: Math.max(
                        0.5,
                        Math.min(240, Number(e.target.value) || 5)
                      ),
                    }))
                  }
                  className="w-full rounded-xl border border-slate-300 px-3 py-2 text-xs font-bold text-slate-900 focus:outline-none focus:ring-2 focus:ring-emerald-500"
                />
                <span className="text-[10px] text-slate-400">SLA humano ideal (ex.: 5 min)</span>
              </div>

              <div>
                <label className="block text-xs font-bold text-slate-700 mb-1">
                  Meta Nota Média CSAT (1 a 5)
                </label>
                <input
                  type="number"
                  min={1}
                  max={5}
                  step="0.1"
                  value={goal.target_csat}
                  onChange={(e) =>
                    onChangeGoal((prev) => ({
                      ...prev,
                      target_csat: Math.max(1, Math.min(5, Number(e.target.value) || 4.5)),
                    }))
                  }
                  className="w-full rounded-xl border border-slate-300 px-3 py-2 text-xs font-bold text-slate-900 focus:outline-none focus:ring-2 focus:ring-emerald-500"
                />
                <span className="text-[10px] text-slate-400">Padrão sugerido: 4.5 ★</span>
              </div>

              <div>
                <label className="block text-xs font-bold text-slate-700 mb-1">
                  Chats/Hora por Atendente
                </label>
                <input
                  type="number"
                  min={1}
                  max={100}
                  step={1}
                  value={goal.chats_per_agent_hour}
                  onChange={(e) =>
                    onChangeGoal((prev) => ({
                      ...prev,
                      chats_per_agent_hour: Math.max(
                        1,
                        Math.min(100, Math.round(Number(e.target.value) || 8))
                      ),
                    }))
                  }
                  className="w-full rounded-xl border border-slate-300 px-3 py-2 text-xs font-bold text-slate-900 focus:outline-none focus:ring-2 focus:ring-emerald-500"
                />
                <span className="text-[10px] text-slate-400">Base para sugestão de escala</span>
              </div>
            </div>
          )}

          <div className="pt-2 flex items-center justify-end gap-2 border-t border-slate-100">
            <button
              type="button"
              onClick={onClose}
              className="px-4 py-2 rounded-xl border border-slate-200 text-slate-600 text-xs font-bold hover:bg-slate-50 cursor-pointer"
            >
              Cancelar
            </button>
            <button
              type="submit"
              disabled={isSaving || isLoading}
              className="px-4 py-2 rounded-xl bg-emerald-600 hover:bg-emerald-700 text-white text-xs font-bold cursor-pointer disabled:opacity-50"
            >
              {isSaving ? 'Salvando...' : 'Salvar Metas'}
            </button>
          </div>
        </form>
      </div>
    </div>
  );
};
