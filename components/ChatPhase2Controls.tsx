import React, { useEffect, useMemo, useRef, useState } from 'react';
import { createPortal } from 'react-dom';
import {
  AlertTriangle,
  ArrowLeft,
  Check,
  ChevronDown,
  ChevronUp,
  Copy,
  Download,
  FileText,
  Forward,
  Image as ImageIcon,
  MessageSquare,
  MessageSquarePlus,
  Mic,
  MoreVertical,
  Pencil,
  Phone,
  Plus,
  RefreshCw,
  Reply,
  Search,
  Send,
  Trash2,
  User,
  Video,
  X,
} from 'lucide-react';
import { toast } from 'sonner';

export const CHAT_QUICK_EMOJIS = ['👍', '❤️', '😂', '😮', '😢', '🙏'] as const;

export const CHAT_EXTENDED_EMOJIS = [
  '👍',
  '❤️',
  '😂',
  '🙏',
  '✅',
  '💊',
  '🚚',
  '⏰',
  '🎉',
  '😢',
  '😮',
  '👌',
] as const;

export const CHAT_AUDIO_MIME_CANDIDATES = [
  'audio/ogg;codecs=opus',
  'audio/webm;codecs=opus',
  'audio/webm',
  'audio/mp4',
] as const;

export function normalizeManualPhonePreview(rawInput: string): {
  normalized: string;
  formatted: string;
  valid: boolean;
} {
  const raw = String(rawInput || '').trim();
  const hasPlus = raw.startsWith('+');
  let digits = raw.replace(/\D/g, '');
  if (!digits) {
    return { normalized: '', formatted: '', valid: false };
  }
  digits = digits.replace(/^0+/, '');
  if (!hasPlus && (digits.length === 10 || digits.length === 11)) {
    digits = `55${digits}`;
  }
  const valid = digits.length >= 10 && digits.length <= 15;
  let formatted = `+${digits}`;
  if (digits.startsWith('55') && (digits.length === 12 || digits.length === 13)) {
    const ddd = digits.slice(2, 4);
    const local = digits.slice(4);
    formatted =
      local.length === 9
        ? `+55 (${ddd}) ${local.slice(0, 5)}-${local.slice(5)}`
        : `+55 (${ddd}) ${local.slice(0, 4)}-${local.slice(4)}`;
  }
  return { normalized: digits, formatted, valid };
}

export function formatVoiceDuration(totalSeconds: number): string {
  const safe = Math.max(0, Math.floor(totalSeconds));
  const mins = Math.floor(safe / 60);
  const secs = safe % 60;
  return `${String(mins).padStart(2, '0')}:${String(secs).padStart(2, '0')}`;
}

function resolveAudioExtension(mimeType: string): string {
  const lower = String(mimeType || '').toLowerCase();
  if (lower.includes('ogg')) return 'ogg';
  if (lower.includes('webm')) return 'webm';
  if (lower.includes('mp4') || lower.includes('m4a') || lower.includes('aac')) return 'm4a';
  if (lower.includes('mpeg') || lower.includes('mp3')) return 'mp3';
  return 'ogg';
}

export interface RecordedAudioPayload {
  dataUrl: string;
  mimeType: string;
  fileName: string;
  durationSec: number;
}

interface ChatVoiceRecorderBarProps {
  isDarkTheme: boolean;
  disabled?: boolean;
  onCancel: () => void;
  onAudioReady: (payload: RecordedAudioPayload) => Promise<void> | void;
}

export const ChatVoiceRecorderBar: React.FC<ChatVoiceRecorderBarProps> = ({
  isDarkTheme,
  disabled = false,
  onCancel,
  onAudioReady,
}) => {
  const [elapsedSec, setElapsedSec] = useState(0);
  const [isInitializing, setIsInitializing] = useState(true);
  const [isFinalizing, setIsFinalizing] = useState(false);

  const mediaRecorderRef = useRef<MediaRecorder | null>(null);
  const streamRef = useRef<MediaStream | null>(null);
  const chunksRef = useRef<Blob[]>([]);
  const actionRef = useRef<'none' | 'cancel' | 'send'>('none');
  const startTimeRef = useRef<number>(Date.now());
  const timerRef = useRef<number | null>(null);
  const isMountedRef = useRef(true);
  const onCancelRef = useRef(onCancel);
  const onAudioReadyRef = useRef(onAudioReady);

  onCancelRef.current = onCancel;
  onAudioReadyRef.current = onAudioReady;

  const stopTracksAndTimer = () => {
    if (timerRef.current !== null) {
      window.clearInterval(timerRef.current);
      timerRef.current = null;
    }
    if (streamRef.current) {
      streamRef.current.getTracks().forEach((track) => {
        try {
          track.stop();
        } catch {
          // ignore
        }
      });
      streamRef.current = null;
    }
  };

  useEffect(() => {
    isMountedRef.current = true;
    let aborted = false;

    const startRecording = async () => {
      if (
        typeof navigator === 'undefined' ||
        !navigator.mediaDevices ||
        typeof navigator.mediaDevices.getUserMedia !== 'function' ||
        typeof MediaRecorder === 'undefined'
      ) {
        toast.error('Seu navegador não suporta gravação de áudio nativa.');
        onCancelRef.current();
        return;
      }

      try {
        const stream = await navigator.mediaDevices.getUserMedia({
          audio: {
            echoCancellation: true,
            noiseSuppression: true,
            autoGainControl: true,
          },
        });

        if (aborted || !isMountedRef.current) {
          stream.getTracks().forEach((t) => t.stop());
          return;
        }

        streamRef.current = stream;

        let chosenMime = '';
        if (typeof MediaRecorder.isTypeSupported === 'function') {
          for (const candidate of CHAT_AUDIO_MIME_CANDIDATES) {
            if (MediaRecorder.isTypeSupported(candidate)) {
              chosenMime = candidate;
              break;
            }
          }
        }

        const recorder = chosenMime
          ? new MediaRecorder(stream, { mimeType: chosenMime })
          : new MediaRecorder(stream);

        mediaRecorderRef.current = recorder;
        chunksRef.current = [];

        recorder.ondataavailable = (ev: BlobEvent) => {
          if (ev.data && ev.data.size > 0) {
            chunksRef.current.push(ev.data);
          }
        };

        recorder.onerror = () => {
          stopTracksAndTimer();
          if (isMountedRef.current) {
            toast.error('Erro durante a gravação do áudio.');
            onCancelRef.current();
          }
        };

        recorder.onstop = () => {
          const action = actionRef.current;
          const finalDuration = Math.max(1, Math.round((Date.now() - startTimeRef.current) / 1000));
          const finalMime = recorder.mimeType || chosenMime || 'audio/webm';
          stopTracksAndTimer();

          if (action !== 'send' || !isMountedRef.current) {
            return;
          }

          const blob = new Blob(chunksRef.current, { type: finalMime });
          if (blob.size < 200) {
            toast.error('Áudio muito curto. Segure um pouco mais antes de enviar.');
            onCancelRef.current();
            return;
          }

          const reader = new FileReader();
          reader.onloadend = () => {
            const dataUrl = typeof reader.result === 'string' ? reader.result : '';
            if (!dataUrl || !dataUrl.startsWith('data:')) {
              toast.error('Falha ao processar o áudio gravado.');
              onCancelRef.current();
              return;
            }
            const cleanMime = finalMime.split(';')[0].trim() || 'audio/webm';
            const ext = resolveAudioExtension(cleanMime);
            void onAudioReadyRef.current({
              dataUrl,
              mimeType: cleanMime,
              fileName: `audio-${Date.now()}.${ext}`,
              durationSec: finalDuration,
            });
          };
          reader.onerror = () => {
            toast.error('Não foi possível ler o áudio gravado.');
            onCancelRef.current();
          };
          reader.readAsDataURL(blob);
        };

        recorder.start(250);
        startTimeRef.current = Date.now();
        setIsInitializing(false);
        setElapsedSec(0);

        timerRef.current = window.setInterval(() => {
          if (!isMountedRef.current) return;
          const secs = Math.floor((Date.now() - startTimeRef.current) / 1000);
          setElapsedSec(secs);
          if (secs >= 300 && mediaRecorderRef.current?.state === 'recording') {
            actionRef.current = 'send';
            setIsFinalizing(true);
            try {
              mediaRecorderRef.current.stop();
            } catch {
              stopTracksAndTimer();
              onCancelRef.current();
            }
          }
        }, 250);
      } catch (err: any) {
        stopTracksAndTimer();
        if (aborted || !isMountedRef.current) return;
        const errName = String(err?.name || '');
        if (errName === 'NotAllowedError' || errName === 'PermissionDeniedError' || errName === 'SecurityError') {
          toast.error(
            'Permissão de microfone negada. Clique no ícone de cadeado do navegador para liberar o microfone.'
          );
        } else if (errName === 'NotFoundError' || errName === 'DevicesNotFoundError') {
          toast.error('Nenhum microfone encontrado neste dispositivo.');
        } else if (errName === 'NotReadableError' || errName === 'TrackStartError') {
          toast.error('O microfone está em uso por outro aplicativo.');
        } else {
          toast.error('Não foi possível iniciar a gravação de áudio.');
        }
        onCancelRef.current();
      }
    };

    void startRecording();

    return () => {
      aborted = true;
      isMountedRef.current = false;
      actionRef.current = 'cancel';
      if (mediaRecorderRef.current && mediaRecorderRef.current.state !== 'inactive') {
        try {
          mediaRecorderRef.current.stop();
        } catch {
          // ignore
        }
      }
      stopTracksAndTimer();
    };
  }, []);

  const handleCancelClick = () => {
    actionRef.current = 'cancel';
    if (mediaRecorderRef.current && mediaRecorderRef.current.state !== 'inactive') {
      try {
        mediaRecorderRef.current.stop();
      } catch {
        // ignore
      }
    }
    stopTracksAndTimer();
    onCancel();
  };

  const handleSendClick = () => {
    if (isInitializing || isFinalizing || disabled) return;
    const recorder = mediaRecorderRef.current;
    if (!recorder || recorder.state === 'inactive') {
      onCancel();
      return;
    }
    actionRef.current = 'send';
    setIsFinalizing(true);
    try {
      recorder.stop();
    } catch {
      stopTracksAndTimer();
      toast.error('Não foi possível finalizar a gravação.');
      onCancel();
    }
  };

  return (
    <div className="flex items-center gap-2 w-full">
      <button
        type="button"
        onClick={handleCancelClick}
        disabled={isFinalizing}
        title="Cancelar gravação"
        className={`w-10 h-10 rounded-full flex items-center justify-center transition-colors shrink-0 cursor-pointer disabled:opacity-50 ${
          isDarkTheme
            ? 'bg-[#2a3942] text-red-400 hover:bg-red-500/20'
            : 'bg-red-50 text-red-600 hover:bg-red-100 border border-red-200'
        }`}
      >
        <Trash2 className="w-4 h-4" />
      </button>

      <div
        className={`flex-1 rounded-xl border px-3.5 py-2.5 flex items-center justify-between gap-3 ${
          isDarkTheme
            ? 'bg-[#2a3942] border-red-500/40 text-[#e9edef]'
            : 'bg-white border-red-200 text-gray-800 shadow-2xs'
        }`}
      >
        <div className="flex items-center gap-2.5 min-w-0">
          <span className="relative flex h-2.5 w-2.5 shrink-0">
            <span className="animate-ping absolute inline-flex h-full w-full rounded-full bg-red-500 opacity-75" />
            <span className="relative inline-flex rounded-full h-2.5 w-2.5 bg-red-600" />
          </span>
          <Mic className="w-4 h-4 text-red-500 shrink-0" />
          <span className="text-xs font-bold truncate">
            {isInitializing
              ? 'Ativando microfone...'
              : isFinalizing
                ? 'Processando áudio...'
                : 'Gravando áudio...'}
          </span>
        </div>

        <span
          className={`font-mono text-xs font-black tabular-nums px-2 py-0.5 rounded-md ${
            isDarkTheme ? 'bg-[#111b21] text-red-400' : 'bg-red-50 text-red-600'
          }`}
        >
          {formatVoiceDuration(elapsedSec)}
        </span>
      </div>

      <button
        type="button"
        onClick={handleSendClick}
        disabled={isInitializing || isFinalizing || disabled}
        title="Enviar nota de voz"
        className="w-10 h-10 rounded-full bg-[#00a884] hover:bg-[#008f6f] text-white flex items-center justify-center transition-all shadow-sm shrink-0 cursor-pointer disabled:opacity-50"
      >
        {isFinalizing ? (
          <RefreshCw className="w-4 h-4 animate-spin" />
        ) : (
          <Send className="w-4 h-4" />
        )}
      </button>
    </div>
  );
};

interface ChatNewConversationModalProps {
  isOpen: boolean;
  isDarkTheme: boolean;
  isSubmitting: boolean;
  onClose: () => void;
  onSubmit: (payload: {
    phone: string;
    customerName?: string;
    initialMessage?: string;
  }) => Promise<void> | void;
}

export const ChatNewConversationModal: React.FC<ChatNewConversationModalProps> = ({
  isOpen,
  isDarkTheme,
  isSubmitting,
  onClose,
  onSubmit,
}) => {
  const [phoneInput, setPhoneInput] = useState('');
  const [customerName, setCustomerName] = useState('');
  const [initialMessage, setInitialMessage] = useState('');
  const phoneRef = useRef<HTMLInputElement | null>(null);

  useEffect(() => {
    if (isOpen) {
      setPhoneInput('');
      setCustomerName('');
      setInitialMessage('');
      setTimeout(() => phoneRef.current?.focus(), 40);
    }
  }, [isOpen]);

  if (!isOpen) return null;

  const phonePreview = normalizeManualPhonePreview(phoneInput);

  const handleFormSubmit = (e: React.FormEvent) => {
    e.preventDefault();
    if (!phonePreview.valid) {
      toast.error('Informe um número de WhatsApp válido com DDD (ex.: 11 99999-8888).');
      return;
    }
    void onSubmit({
      phone: phoneInput.trim(),
      customerName: customerName.trim() || undefined,
      initialMessage: initialMessage.trim() || undefined,
    });
  };

  return (
    <div
      className="fixed inset-0 z-[130] bg-black/60 backdrop-blur-[2px] flex items-center justify-center p-4"
      onClick={() => !isSubmitting && onClose()}
    >
      <div
        className={`w-full max-w-md rounded-2xl border shadow-2xl overflow-hidden animate-in fade-in zoom-in-95 duration-150 ${
          isDarkTheme
            ? 'bg-[#202c33] border-[#2a3942] text-[#e9edef]'
            : 'bg-white border-gray-200 text-gray-900'
        }`}
        onClick={(e) => e.stopPropagation()}
      >
        <div
          className={`px-4 py-3.5 border-b flex items-center justify-between gap-2 ${
            isDarkTheme ? 'border-[#2a3942] bg-[#111b21]' : 'border-gray-100 bg-gray-50'
          }`}
        >
          <div className="flex items-center gap-2">
            <span className="w-8 h-8 rounded-xl bg-[#00a884]/15 text-[#00a884] flex items-center justify-center">
              <MessageSquarePlus className="w-4 h-4" />
            </span>
            <div>
              <h3 className="text-sm font-black leading-tight">Nova Conversa</h3>
              <p className={`text-[11px] ${isDarkTheme ? 'text-[#8696a0]' : 'text-gray-500'}`}>
                Inicie um atendimento digitando o número do cliente
              </p>
            </div>
          </div>
          <button
            type="button"
            disabled={isSubmitting}
            onClick={onClose}
            aria-label="Fechar modal de nova conversa"
            className={`p-1.5 rounded-lg transition-colors cursor-pointer disabled:opacity-50 ${
              isDarkTheme
                ? 'text-[#8696a0] hover:bg-[#2a3942] hover:text-white'
                : 'text-gray-400 hover:bg-gray-200/70 hover:text-gray-700'
            }`}
          >
            <X className="w-4 h-4" />
          </button>
        </div>

        <form onSubmit={handleFormSubmit} className="p-4 space-y-3.5">
          <div className="space-y-1.5">
            <label className="text-xs font-bold flex items-center gap-1.5">
              <Phone className="w-3.5 h-3.5 text-[#00a884]" />
              <span>Telefone / WhatsApp *</span>
            </label>
            <input
              ref={phoneRef}
              type="tel"
              value={phoneInput}
              onChange={(e) => setPhoneInput(e.target.value)}
              placeholder="(11) 99999-8888 ou +5511999998888"
              disabled={isSubmitting}
              className={`w-full px-3 py-2 rounded-xl border text-sm outline-none transition-colors ${
                isDarkTheme
                  ? 'bg-[#111b21] border-[#2a3942] text-[#e9edef] placeholder-[#8696a0] focus:border-[#00a884]'
                  : 'bg-gray-50 border-gray-200 text-gray-900 placeholder-gray-400 focus:bg-white focus:border-[#00a884]'
              }`}
            />
            {phoneInput.trim().length > 0 && (
              <p
                className={`text-[11px] font-semibold ${
                  phonePreview.valid
                    ? 'text-[#00a884]'
                    : isDarkTheme
                      ? 'text-amber-400'
                      : 'text-amber-600'
                }`}
              >
                {phonePreview.valid
                  ? `Número formatado: ${phonePreview.formatted}`
                  : 'Informe DDD + número (10 ou 11 dígitos no Brasil, ou +código internacional)'}
              </p>
            )}
          </div>

          <div className="space-y-1.5">
            <label className="text-xs font-bold flex items-center gap-1.5">
              <User className="w-3.5 h-3.5 opacity-70" />
              <span>Nome do cliente (opcional)</span>
            </label>
            <input
              type="text"
              value={customerName}
              onChange={(e) => setCustomerName(e.target.value)}
              placeholder="Ex.: Maria Silva"
              disabled={isSubmitting}
              className={`w-full px-3 py-2 rounded-xl border text-sm outline-none transition-colors ${
                isDarkTheme
                  ? 'bg-[#111b21] border-[#2a3942] text-[#e9edef] placeholder-[#8696a0] focus:border-[#00a884]'
                  : 'bg-gray-50 border-gray-200 text-gray-900 placeholder-gray-400 focus:bg-white focus:border-[#00a884]'
              }`}
            />
          </div>

          <div className="space-y-1.5">
            <label className="text-xs font-bold">Mensagem inicial (opcional)</label>
            <textarea
              rows={3}
              value={initialMessage}
              onChange={(e) => setInitialMessage(e.target.value)}
              placeholder="Ex.: Olá! Aqui é da farmácia, seu pedido está pronto."
              disabled={isSubmitting}
              className={`w-full px-3 py-2 rounded-xl border text-sm outline-none resize-none transition-colors ${
                isDarkTheme
                  ? 'bg-[#111b21] border-[#2a3942] text-[#e9edef] placeholder-[#8696a0] focus:border-[#00a884]'
                  : 'bg-gray-50 border-gray-200 text-gray-900 placeholder-gray-400 focus:bg-white focus:border-[#00a884]'
              }`}
            />
          </div>

          <div className="flex items-center justify-end gap-2 pt-1">
            <button
              type="button"
              disabled={isSubmitting}
              onClick={onClose}
              className={`px-3.5 py-2 rounded-xl text-xs font-bold transition-colors cursor-pointer disabled:opacity-50 ${
                isDarkTheme
                  ? 'text-[#aebac1] hover:bg-[#2a3942]'
                  : 'text-gray-600 hover:bg-gray-100'
              }`}
            >
              Cancelar
            </button>
            <button
              type="submit"
              disabled={isSubmitting || !phonePreview.valid}
              className="px-4 py-2 rounded-xl text-xs font-black bg-[#00a884] hover:bg-[#008f6f] text-white shadow-xs flex items-center gap-1.5 transition-colors cursor-pointer disabled:opacity-50"
            >
              {isSubmitting ? (
                <>
                  <RefreshCw className="w-3.5 h-3.5 animate-spin" />
                  <span>Abrindo...</span>
                </>
              ) : (
                <>
                  <Send className="w-3.5 h-3.5" />
                  <span>{initialMessage.trim() ? 'Iniciar e Enviar' : 'Abrir Conversa'}</span>
                </>
              )}
            </button>
          </div>
        </form>
      </div>
    </div>
  );
};

interface ChatForwardMessageModalProps {
  message: any | null;
  conversations: any[];
  currentConversationId?: string | null;
  isDarkTheme: boolean;
  isSubmitting: boolean;
  onClose: () => void;
  onConfirm: (payload: {
    targetConversationIds: string[];
    manualPhones: string[];
  }) => Promise<void> | void;
}

export const ChatForwardMessageModal: React.FC<ChatForwardMessageModalProps> = ({
  message,
  conversations,
  currentConversationId,
  isDarkTheme,
  isSubmitting,
  onClose,
  onConfirm,
}) => {
  const [searchQuery, setSearchQuery] = useState('');
  const [selectedConvIds, setSelectedConvIds] = useState<string[]>([]);
  const [manualPhoneInput, setManualPhoneInput] = useState('');
  const [manualPhones, setManualPhones] = useState<Array<{ normalized: string; formatted: string }>>([]);

  useEffect(() => {
    if (message) {
      setSearchQuery('');
      setSelectedConvIds([]);
      setManualPhoneInput('');
      setManualPhones([]);
    }
  }, [message?.id]);

  const filteredConversations = useMemo(() => {
    const q = searchQuery.trim().toLowerCase();
    const digitsQ = q.replace(/\D/g, '');
    return (conversations || [])
      .filter((c) => {
        if (!c || !c.id) return false;
        if (!q) return true;
        const name = String(c.contact?.name || c.customer_name || '').toLowerCase();
        const phone = String(c.contact?.phone_number || c.customer_phone || '').replace(/\D/g, '');
        return name.includes(q) || (digitsQ.length > 0 && phone.includes(digitsQ));
      })
      .slice(0, 60);
  }, [conversations, searchQuery]);

  if (!message) return null;

  const totalSelected = selectedConvIds.length + manualPhones.length;

  const toggleConversation = (convId: string) => {
    if (selectedConvIds.includes(convId)) {
      setSelectedConvIds((prev) => prev.filter((id) => id !== convId));
      return;
    }
    if (totalSelected >= 5) {
      toast.error('Você pode encaminhar para no máximo 5 destinos por vez.');
      return;
    }
    setSelectedConvIds((prev) => [...prev, convId]);
  };

  const handleAddManualPhone = () => {
    const parsed = normalizeManualPhonePreview(manualPhoneInput);
    if (!parsed.valid) {
      toast.error('Digite um número válido com DDD (ex.: 11 99999-8888).');
      return;
    }
    if (manualPhones.some((p) => p.normalized === parsed.normalized)) {
      toast.info('Este número já foi adicionado.');
      setManualPhoneInput('');
      return;
    }
    if (totalSelected >= 5) {
      toast.error('Limite máximo de 5 destinos atingido.');
      return;
    }
    setManualPhones((prev) => [...prev, { normalized: parsed.normalized, formatted: parsed.formatted }]);
    setManualPhoneInput('');
  };

  const rawType = String(message.media_type || message.type || 'text').toLowerCase();
  const hasMedia = Boolean(message.media_url || message.mediaUrl) || ['image', 'video', 'audio', 'document'].includes(rawType);
  const previewText =
    String(message.content || '').replace(/\s*\(editada\)\s*$/i, '').trim() ||
    message.fileName ||
    message.file_name ||
    (rawType === 'image'
      ? '[Imagem]'
      : rawType === 'audio'
        ? '[Áudio]'
        : rawType === 'video'
          ? '[Vídeo]'
          : rawType === 'document'
            ? '[Documento]'
            : 'Mensagem');

  return (
    <div
      className="fixed inset-0 z-[130] bg-black/60 backdrop-blur-[2px] flex items-center justify-center p-4"
      onClick={() => !isSubmitting && onClose()}
    >
      <div
        className={`w-full max-w-lg rounded-2xl border shadow-2xl overflow-hidden flex flex-col max-h-[85vh] animate-in fade-in zoom-in-95 duration-150 ${
          isDarkTheme
            ? 'bg-[#202c33] border-[#2a3942] text-[#e9edef]'
            : 'bg-white border-gray-200 text-gray-900'
        }`}
        onClick={(e) => e.stopPropagation()}
      >
        <div
          className={`px-4 py-3.5 border-b flex items-center justify-between gap-2 shrink-0 ${
            isDarkTheme ? 'border-[#2a3942] bg-[#111b21]' : 'border-gray-100 bg-gray-50'
          }`}
        >
          <div className="flex items-center gap-2">
            <span className="w-8 h-8 rounded-xl bg-[#00a884]/15 text-[#00a884] flex items-center justify-center">
              <Forward className="w-4 h-4" />
            </span>
            <div>
              <h3 className="text-sm font-black leading-tight">Encaminhar mensagem</h3>
              <p className={`text-[11px] ${isDarkTheme ? 'text-[#8696a0]' : 'text-gray-500'}`}>
                Selecione até 5 conversas ou adicione números manualmente ({totalSelected}/5)
              </p>
            </div>
          </div>
          <button
            type="button"
            disabled={isSubmitting}
            onClick={onClose}
            aria-label="Fechar modal de encaminhamento"
            className={`p-1.5 rounded-lg transition-colors cursor-pointer disabled:opacity-50 ${
              isDarkTheme
                ? 'text-[#8696a0] hover:bg-[#2a3942] hover:text-white'
                : 'text-gray-400 hover:bg-gray-200/70 hover:text-gray-700'
            }`}
          >
            <X className="w-4 h-4" />
          </button>
        </div>

        {/* Preview da mensagem sendo encaminhada */}
        <div
          className={`mx-4 mt-3 px-3 py-2 rounded-xl border-l-[3px] border-[#00a884] flex items-center gap-2.5 shrink-0 ${
            isDarkTheme ? 'bg-[#111b21] text-[#aebac1]' : 'bg-emerald-50/70 text-gray-700'
          }`}
        >
          {hasMedia && (
            <span className="w-7 h-7 rounded-lg bg-[#00a884]/15 text-[#00a884] flex items-center justify-center shrink-0">
              {rawType === 'image' ? (
                <ImageIcon className="w-4 h-4" />
              ) : rawType === 'video' ? (
                <Video className="w-4 h-4" />
              ) : rawType === 'audio' ? (
                <Mic className="w-4 h-4" />
              ) : (
                <FileText className="w-4 h-4" />
              )}
            </span>
          )}
          <p className="text-xs line-clamp-2 break-words flex-1">{previewText}</p>
        </div>

        {/* Busca de conversas + número manual */}
        <div className="px-4 pt-3 pb-2 space-y-2 shrink-0">
          <div className="relative">
            <Search className="w-3.5 h-3.5 absolute left-3 top-1/2 -translate-y-1/2 opacity-50" />
            <input
              type="text"
              value={searchQuery}
              onChange={(e) => setSearchQuery(e.target.value)}
              placeholder="Buscar conversa por nome ou telefone..."
              disabled={isSubmitting}
              className={`w-full pl-8 pr-3 py-2 rounded-xl border text-xs outline-none ${
                isDarkTheme
                  ? 'bg-[#111b21] border-[#2a3942] text-[#e9edef] placeholder-[#8696a0] focus:border-[#00a884]'
                  : 'bg-gray-50 border-gray-200 text-gray-900 placeholder-gray-400 focus:bg-white focus:border-[#00a884]'
              }`}
            />
          </div>

          <div className="flex items-center gap-2">
            <input
              type="tel"
              value={manualPhoneInput}
              onChange={(e) => setManualPhoneInput(e.target.value)}
              onKeyDown={(e) => {
                if (e.key === 'Enter') {
                  e.preventDefault();
                  handleAddManualPhone();
                }
              }}
              placeholder="Ou digite um número avulso (ex.: 11 99999-8888)"
              disabled={isSubmitting || totalSelected >= 5}
              className={`flex-1 px-3 py-1.5 rounded-xl border text-xs outline-none ${
                isDarkTheme
                  ? 'bg-[#111b21] border-[#2a3942] text-[#e9edef] placeholder-[#8696a0] focus:border-[#00a884]'
                  : 'bg-gray-50 border-gray-200 text-gray-900 placeholder-gray-400 focus:bg-white focus:border-[#00a884]'
              }`}
            />
            <button
              type="button"
              onClick={handleAddManualPhone}
              disabled={isSubmitting || !manualPhoneInput.trim() || totalSelected >= 5}
              className={`px-3 py-1.5 rounded-xl text-xs font-bold border flex items-center gap-1 transition-colors cursor-pointer disabled:opacity-40 ${
                isDarkTheme
                  ? 'bg-[#2a3942] border-[#3b4a54] text-[#e9edef] hover:bg-[#374852]'
                  : 'bg-white border-gray-200 text-gray-700 hover:bg-gray-100'
              }`}
            >
              <Plus className="w-3.5 h-3.5" />
              <span>Adicionar</span>
            </button>
          </div>

          {/* Chips dos destinos selecionados */}
          {totalSelected > 0 && (
            <div className="flex flex-wrap gap-1.5 pt-1">
              {selectedConvIds.map((cid) => {
                const c = conversations.find((item) => item.id === cid);
                const label = c?.contact?.name || c?.contact?.phone_number || 'Conversa';
                return (
                  <span
                    key={cid}
                    className={`inline-flex items-center gap-1 px-2 py-0.5 rounded-full text-[11px] font-bold ${
                      isDarkTheme
                        ? 'bg-[#00a884]/20 text-[#06cf9c] border border-[#00a884]/40'
                        : 'bg-emerald-50 text-emerald-800 border border-emerald-200'
                    }`}
                  >
                    <span className="max-w-[140px] truncate">{label}</span>
                    <button
                      type="button"
                      onClick={() => toggleConversation(cid)}
                      className="hover:opacity-75 cursor-pointer"
                    >
                      <X className="w-3 h-3" />
                    </button>
                  </span>
                );
              })}
              {manualPhones.map((mp) => (
                <span
                  key={mp.normalized}
                  className={`inline-flex items-center gap-1 px-2 py-0.5 rounded-full text-[11px] font-bold ${
                    isDarkTheme
                      ? 'bg-indigo-500/20 text-indigo-300 border border-indigo-400/40'
                      : 'bg-indigo-50 text-indigo-700 border border-indigo-200'
                  }`}
                >
                  <span>{mp.formatted}</span>
                  <button
                    type="button"
                    onClick={() =>
                      setManualPhones((prev) => prev.filter((item) => item.normalized !== mp.normalized))
                    }
                    className="hover:opacity-75 cursor-pointer"
                  >
                    <X className="w-3 h-3" />
                  </button>
                </span>
              ))}
            </div>
          )}
        </div>

        {/* Lista de conversas */}
        <div className="flex-1 overflow-y-auto px-4 pb-3 space-y-1 min-h-[160px]">
          {filteredConversations.length === 0 ? (
            <p className={`text-xs text-center py-8 ${isDarkTheme ? 'text-[#8696a0]' : 'text-gray-400'}`}>
              Nenhuma conversa encontrada. Use o campo acima para adicionar um número avulso.
            </p>
          ) : (
            filteredConversations.map((conv) => {
              const isSelected = selectedConvIds.includes(conv.id);
              const isCurrent = conv.id === currentConversationId;
              const displayName = conv.contact?.name || conv.contact?.phone_number || 'Cliente';
              const displayPhone = conv.contact?.phone_number || '';
              return (
                <button
                  key={conv.id}
                  type="button"
                  disabled={isSubmitting}
                  onClick={() => toggleConversation(conv.id)}
                  className={`w-full text-left px-3 py-2 rounded-xl border flex items-center justify-between gap-2.5 transition-colors cursor-pointer ${
                    isSelected
                      ? isDarkTheme
                        ? 'bg-[#00a884]/15 border-[#00a884]/50'
                        : 'bg-emerald-50 border-emerald-300'
                      : isDarkTheme
                        ? 'bg-[#111b21] border-[#2a3942] hover:bg-[#2a3942]/70'
                        : 'bg-white border-gray-100 hover:bg-gray-50'
                  }`}
                >
                  <div className="min-w-0 flex-1">
                    <div className="flex items-center gap-1.5">
                      <p className="text-xs font-bold truncate">{displayName}</p>
                      {isCurrent && (
                        <span className="text-[10px] px-1.5 py-0.2 rounded bg-gray-500/15 opacity-75 shrink-0">
                          Atual
                        </span>
                      )}
                    </div>
                    {displayPhone && (
                      <p className={`text-[11px] truncate ${isDarkTheme ? 'text-[#8696a0]' : 'text-gray-500'}`}>
                        {displayPhone}
                      </p>
                    )}
                  </div>
                  <span
                    className={`w-5 h-5 rounded-md border flex items-center justify-center shrink-0 transition-colors ${
                      isSelected
                        ? 'bg-[#00a884] border-[#00a884] text-white'
                        : isDarkTheme
                          ? 'border-[#3b4a54]'
                          : 'border-gray-300'
                    }`}
                  >
                    {isSelected && <Check className="w-3.5 h-3.5" />}
                  </span>
                </button>
              );
            })
          )}
        </div>

        <div
          className={`px-4 py-3 border-t flex items-center justify-between gap-2 shrink-0 ${
            isDarkTheme ? 'border-[#2a3942] bg-[#111b21]' : 'border-gray-100 bg-gray-50'
          }`}
        >
          <span className={`text-[11px] font-bold ${isDarkTheme ? 'text-[#8696a0]' : 'text-gray-500'}`}>
            {totalSelected} de 5 destino(s) selecionado(s)
          </span>
          <div className="flex items-center gap-2">
            <button
              type="button"
              disabled={isSubmitting}
              onClick={onClose}
              className={`px-3.5 py-2 rounded-xl text-xs font-bold transition-colors cursor-pointer disabled:opacity-50 ${
                isDarkTheme
                  ? 'text-[#aebac1] hover:bg-[#2a3942]'
                  : 'text-gray-600 hover:bg-gray-200/70'
              }`}
            >
              Cancelar
            </button>
            <button
              type="button"
              disabled={isSubmitting || totalSelected === 0}
              onClick={() =>
                void onConfirm({
                  targetConversationIds: selectedConvIds,
                  manualPhones: manualPhones.map((m) => m.normalized),
                })
              }
              className="px-4 py-2 rounded-xl text-xs font-black bg-[#00a884] hover:bg-[#008f6f] text-white shadow-xs flex items-center gap-1.5 transition-colors cursor-pointer disabled:opacity-50"
            >
              {isSubmitting ? (
                <>
                  <RefreshCw className="w-3.5 h-3.5 animate-spin" />
                  <span>Encaminhando...</span>
                </>
              ) : (
                <>
                  <Forward className="w-3.5 h-3.5" />
                  <span>Encaminhar ({totalSelected})</span>
                </>
              )}
            </button>
          </div>
        </div>
      </div>
    </div>
  );
};

interface ChatEditMessageModalProps {
  message: any | null;
  initialText: string;
  isDarkTheme: boolean;
  isSubmitting: boolean;
  onClose: () => void;
  onConfirm: (newText: string) => Promise<void> | void;
}

export const ChatEditMessageModal: React.FC<ChatEditMessageModalProps> = ({
  message,
  initialText,
  isDarkTheme,
  isSubmitting,
  onClose,
  onConfirm,
}) => {
  const [draft, setDraft] = useState(initialText);
  const textareaRef = useRef<HTMLTextAreaElement | null>(null);

  useEffect(() => {
    if (message) {
      setDraft(initialText);
      setTimeout(() => {
        if (textareaRef.current) {
          textareaRef.current.focus();
          const len = textareaRef.current.value.length;
          textareaRef.current.setSelectionRange(len, len);
        }
      }, 40);
    }
  }, [message?.id, initialText]);

  if (!message) return null;

  const trimmedDraft = draft.trim();
  const isChanged = trimmedDraft.length > 0 && trimmedDraft !== initialText.trim();

  const handleSave = () => {
    if (!isChanged || isSubmitting) return;
    void onConfirm(trimmedDraft);
  };

  return (
    <div
      className="fixed inset-0 z-[130] bg-black/60 backdrop-blur-[2px] flex items-center justify-center p-4"
      onClick={() => !isSubmitting && onClose()}
    >
      <div
        className={`w-full max-w-md rounded-2xl border shadow-2xl overflow-hidden animate-in fade-in zoom-in-95 duration-150 ${
          isDarkTheme
            ? 'bg-[#202c33] border-[#2a3942] text-[#e9edef]'
            : 'bg-white border-gray-200 text-gray-900'
        }`}
        onClick={(e) => e.stopPropagation()}
      >
        <div
          className={`px-4 py-3.5 border-b flex items-center justify-between gap-2 ${
            isDarkTheme ? 'border-[#2a3942] bg-[#111b21]' : 'border-gray-100 bg-gray-50'
          }`}
        >
          <div className="flex items-center gap-2">
            <span className="w-8 h-8 rounded-xl bg-[#00a884]/15 text-[#00a884] flex items-center justify-center">
              <Pencil className="w-4 h-4" />
            </span>
            <div>
              <h3 className="text-sm font-black leading-tight">Editar mensagem</h3>
              <p className={`text-[11px] ${isDarkTheme ? 'text-[#8696a0]' : 'text-gray-500'}`}>
                A alteração será atualizada também no WhatsApp do cliente
              </p>
            </div>
          </div>
          <button
            type="button"
            disabled={isSubmitting}
            onClick={onClose}
            aria-label="Fechar modal de edição"
            className={`p-1.5 rounded-lg transition-colors cursor-pointer disabled:opacity-50 ${
              isDarkTheme
                ? 'text-[#8696a0] hover:bg-[#2a3942] hover:text-white'
                : 'text-gray-400 hover:bg-gray-200/70 hover:text-gray-700'
            }`}
          >
            <X className="w-4 h-4" />
          </button>
        </div>

        <div className="p-4 space-y-3">
          <textarea
            ref={textareaRef}
            rows={4}
            value={draft}
            disabled={isSubmitting}
            onChange={(e) => setDraft(e.target.value)}
            onKeyDown={(e) => {
              if (e.key === 'Enter' && !e.shiftKey) {
                e.preventDefault();
                handleSave();
              } else if (e.key === 'Escape' && !isSubmitting) {
                onClose();
              }
            }}
            placeholder="Digite o novo texto da mensagem..."
            className={`w-full px-3 py-2.5 rounded-xl border text-sm outline-none resize-none transition-colors ${
              isDarkTheme
                ? 'bg-[#111b21] border-[#2a3942] text-[#e9edef] placeholder-[#8696a0] focus:border-[#00a884]'
                : 'bg-gray-50 border-gray-200 text-gray-900 placeholder-gray-400 focus:bg-white focus:border-[#00a884]'
            }`}
          />

          <div className="flex items-center justify-end gap-2">
            <button
              type="button"
              disabled={isSubmitting}
              onClick={onClose}
              className={`px-3.5 py-2 rounded-xl text-xs font-bold transition-colors cursor-pointer disabled:opacity-50 ${
                isDarkTheme
                  ? 'text-[#aebac1] hover:bg-[#2a3942]'
                  : 'text-gray-600 hover:bg-gray-100'
              }`}
            >
              Cancelar
            </button>
            <button
              type="button"
              disabled={isSubmitting || !isChanged}
              onClick={handleSave}
              className="px-4 py-2 rounded-xl text-xs font-black bg-[#00a884] hover:bg-[#008f6f] text-white shadow-xs flex items-center gap-1.5 transition-colors cursor-pointer disabled:opacity-50"
            >
              {isSubmitting ? (
                <>
                  <RefreshCw className="w-3.5 h-3.5 animate-spin" />
                  <span>Salvando...</span>
                </>
              ) : (
                <>
                  <Check className="w-3.5 h-3.5" />
                  <span>Salvar edição</span>
                </>
              )}
            </button>
          </div>
        </div>
      </div>
    </div>
  );
};

interface ChatInConversationSearchBarProps {
  isOpen: boolean;
  query: string;
  matchCount: number;
  activeMatchIndex: number;
  isDarkTheme: boolean;
  onQueryChange: (q: string) => void;
  onPrev: () => void;
  onNext: () => void;
  onClose: () => void;
}

export const ChatInConversationSearchBar: React.FC<ChatInConversationSearchBarProps> = ({
  isOpen,
  query,
  matchCount,
  activeMatchIndex,
  isDarkTheme,
  onQueryChange,
  onPrev,
  onNext,
  onClose,
}) => {
  const inputRef = useRef<HTMLInputElement | null>(null);

  useEffect(() => {
    if (isOpen) {
      setTimeout(() => inputRef.current?.focus(), 30);
    }
  }, [isOpen]);

  if (!isOpen) return null;

  const hasQuery = query.trim().length > 0;

  return (
    <div
      className={`px-3 py-2 border-b flex items-center gap-2 shrink-0 animate-in slide-in-from-top-1 duration-150 ${
        isDarkTheme
          ? 'bg-[#202c33] border-[#2a3942] text-[#e9edef]'
          : 'bg-[#f8fafc] border-gray-200 text-gray-800'
      }`}
    >
      <div className="relative flex-1 min-w-0">
        <Search className="w-3.5 h-3.5 absolute left-2.5 top-1/2 -translate-y-1/2 opacity-50" />
        <input
          ref={inputRef}
          type="text"
          value={query}
          onChange={(e) => onQueryChange(e.target.value)}
          onKeyDown={(e) => {
            if (e.key === 'Enter') {
              e.preventDefault();
              if (e.shiftKey) onPrev();
              else onNext();
            } else if (e.key === 'Escape') {
              e.preventDefault();
              onClose();
            }
          }}
          placeholder="Buscar nesta conversa (texto ou arquivo)..."
          className={`w-full pl-8 pr-3 py-1.5 rounded-lg border text-xs outline-none ${
            isDarkTheme
              ? 'bg-[#111b21] border-[#2a3942] text-[#e9edef] placeholder-[#8696a0] focus:border-[#00a884]'
              : 'bg-white border-gray-200 text-gray-900 placeholder-gray-400 focus:border-[#00a884]'
          }`}
        />
      </div>

      {hasQuery && (
        <span
          className={`text-[11px] font-bold tabular-nums whitespace-nowrap px-1.5 ${
            matchCount > 0
              ? isDarkTheme
                ? 'text-[#00a884]'
                : 'text-emerald-700'
              : isDarkTheme
                ? 'text-[#8696a0]'
                : 'text-gray-400'
          }`}
        >
          {matchCount > 0 ? `${activeMatchIndex + 1} de ${matchCount}` : '0 resultados'}
        </span>
      )}

      <div className="flex items-center gap-0.5 shrink-0">
        <button
          type="button"
          onClick={onPrev}
          disabled={matchCount === 0}
          title="Resultado anterior (Shift+Enter)"
          className={`p-1.5 rounded-lg transition-colors cursor-pointer disabled:opacity-35 ${
            isDarkTheme ? 'hover:bg-[#2a3942]' : 'hover:bg-gray-200/80'
          }`}
        >
          <ChevronUp className="w-4 h-4" />
        </button>
        <button
          type="button"
          onClick={onNext}
          disabled={matchCount === 0}
          title="Próximo resultado (Enter)"
          className={`p-1.5 rounded-lg transition-colors cursor-pointer disabled:opacity-35 ${
            isDarkTheme ? 'hover:bg-[#2a3942]' : 'hover:bg-gray-200/80'
          }`}
        >
          <ChevronDown className="w-4 h-4" />
        </button>
        <button
          type="button"
          onClick={onClose}
          title="Fechar busca (Esc)"
          className={`p-1.5 rounded-lg transition-colors cursor-pointer ${
            isDarkTheme
              ? 'text-[#8696a0] hover:bg-[#2a3942] hover:text-white'
              : 'text-gray-500 hover:bg-gray-200/80 hover:text-gray-800'
          }`}
        >
          <X className="w-4 h-4" />
        </button>
      </div>
    </div>
  );
};

export interface ChatMessageCapabilities {
  canReact: boolean;
  canReply: boolean;
  canForward: boolean;
  canCopyText: boolean;
  copyableText: string;
  canDownloadMedia: boolean;
  canEdit: boolean;
  canDelete: boolean;
  isPrivateNote: boolean;
  currentReaction?: string | null;
}

interface ChatSelectedMessageHeaderBarProps {
  capabilities: ChatMessageCapabilities;
  isDarkTheme: boolean;
  onExitSelection: () => void;
  onReply: () => void;
  onForward: () => void;
  onCopy: () => void;
  onDownloadMedia: () => void;
  onEdit: () => void;
  onDelete: () => void;
}

export const ChatSelectedMessageHeaderBar: React.FC<ChatSelectedMessageHeaderBarProps> = ({
  capabilities,
  isDarkTheme,
  onExitSelection,
  onReply,
  onForward,
  onCopy,
  onDownloadMedia,
  onEdit,
  onDelete,
}) => {
  const [isMoreOpen, setIsMoreOpen] = useState(false);

  const hasMoreMenuItems =
    capabilities.canEdit ||
    capabilities.canCopyText ||
    capabilities.canDownloadMedia ||
    capabilities.canDelete ||
    capabilities.canReply ||
    capabilities.canForward;

  const iconBtnCls = `p-2 rounded-full transition-colors cursor-pointer ${
    isDarkTheme
      ? 'text-[#e9edef] hover:bg-[#2a3942]'
      : 'text-gray-700 hover:bg-black/[0.07]'
  }`;

  return (
    <div
      data-chat-selection-ui="true"
      onClick={(e) => e.stopPropagation()}
      className={`h-14 px-3 border-b flex items-center justify-between gap-2 z-30 relative flex-shrink-0 animate-in fade-in duration-150 ${
        isDarkTheme
          ? 'bg-[#182229] border-[#00a884]/35 text-[#e9edef]'
          : 'bg-[#e7f7f2] border-emerald-200 text-gray-900'
      }`}
    >
      {/* Esquerda: Voltar / Sair da seleção + contador "1" */}
      <div className="flex items-center gap-2.5 min-w-0">
        <button
          type="button"
          onClick={onExitSelection}
          title="Sair da seleção (Esc)"
          aria-label="Sair da seleção"
          className={iconBtnCls}
        >
          <ArrowLeft className="w-5 h-5" />
        </button>
        <span className="text-sm font-black tabular-nums select-none">1</span>
        <span
          className={`hidden sm:inline text-xs font-semibold truncate select-none ${
            isDarkTheme ? 'text-[#8696a0]' : 'text-emerald-800/80'
          }`}
        >
          {capabilities.isPrivateNote ? 'Nota interna selecionada' : 'Mensagem selecionada'}
        </span>
      </div>

      {/* Direita: Somente ações válidas para esta mensagem + Menu ⋮ */}
      <div className="flex items-center gap-0.5 sm:gap-1 shrink-0">
        {capabilities.canReply && (
          <button
            type="button"
            onClick={onReply}
            title="Responder mensagem"
            aria-label="Responder mensagem"
            className={iconBtnCls}
          >
            <Reply className="w-[18px] h-[18px]" />
          </button>
        )}

        {capabilities.canForward && (
          <button
            type="button"
            onClick={onForward}
            title="Encaminhar mensagem"
            aria-label="Encaminhar mensagem"
            className={iconBtnCls}
          >
            <Forward className="w-[18px] h-[18px]" />
          </button>
        )}

        {capabilities.canDownloadMedia && (
          <button
            type="button"
            onClick={onDownloadMedia}
            title="Baixar mídia"
            aria-label="Baixar mídia"
            className={iconBtnCls}
          >
            <Download className="w-[18px] h-[18px]" />
          </button>
        )}

        {capabilities.canCopyText && (
          <button
            type="button"
            onClick={onCopy}
            title="Copiar texto"
            aria-label="Copiar texto"
            className={iconBtnCls}
          >
            <Copy className="w-[18px] h-[18px]" />
          </button>
        )}

        {capabilities.canEdit && (
          <button
            type="button"
            onClick={onEdit}
            title="Editar mensagem (até 15 min)"
            aria-label="Editar mensagem"
            className={`hidden sm:inline-flex ${iconBtnCls}`}
          >
            <Pencil className="w-[18px] h-[18px]" />
          </button>
        )}

        {capabilities.canDelete && (
          <button
            type="button"
            onClick={onDelete}
            title={capabilities.isPrivateNote ? 'Excluir nota interna' : 'Apagar para todos'}
            aria-label={capabilities.isPrivateNote ? 'Excluir nota interna' : 'Apagar para todos'}
            className={`hidden sm:inline-flex p-2 rounded-full transition-colors cursor-pointer ${
              isDarkTheme
                ? 'text-red-400 hover:bg-red-500/15'
                : 'text-red-600 hover:bg-red-500/10'
            }`}
          >
            <Trash2 className="w-[18px] h-[18px]" />
          </button>
        )}

        {hasMoreMenuItems && (
          <div className="relative">
            <button
              type="button"
              onClick={() => setIsMoreOpen((prev) => !prev)}
              title="Mais opções"
              aria-label="Mais opções"
              className={iconBtnCls}
            >
              <MoreVertical className="w-[18px] h-[18px]" />
            </button>

            {isMoreOpen && (
              <>
                <div
                  className="fixed inset-0 z-40"
                  onClick={() => setIsMoreOpen(false)}
                />
                <div
                  className={`absolute right-0 top-full mt-1.5 w-52 max-w-[calc(100vw-1.5rem)] rounded-xl border shadow-2xl py-1.5 z-50 animate-in fade-in zoom-in-95 duration-150 ${
                    isDarkTheme
                      ? 'bg-[#233138] border-[#2a3942] text-[#e9edef]'
                      : 'bg-white border-gray-200 text-gray-800'
                  }`}
                >
                  {capabilities.canEdit && (
                    <button
                      type="button"
                      onClick={() => {
                        setIsMoreOpen(false);
                        onEdit();
                      }}
                      className={`w-full text-left px-3.5 py-2.5 text-xs font-semibold flex items-center gap-2.5 transition-colors cursor-pointer ${
                        isDarkTheme ? 'hover:bg-[#182229]' : 'hover:bg-gray-50'
                      }`}
                    >
                      <Pencil className="w-4 h-4 text-[#00a884] shrink-0" />
                      <span>Editar mensagem</span>
                    </button>
                  )}

                  {capabilities.canCopyText && (
                    <button
                      type="button"
                      onClick={() => {
                        setIsMoreOpen(false);
                        onCopy();
                      }}
                      className={`w-full text-left px-3.5 py-2.5 text-xs font-semibold flex items-center gap-2.5 transition-colors cursor-pointer ${
                        isDarkTheme ? 'hover:bg-[#182229]' : 'hover:bg-gray-50'
                      }`}
                    >
                      <Copy className="w-4 h-4 opacity-75 shrink-0" />
                      <span>Copiar texto</span>
                    </button>
                  )}

                  {capabilities.canDownloadMedia && (
                    <button
                      type="button"
                      onClick={() => {
                        setIsMoreOpen(false);
                        onDownloadMedia();
                      }}
                      className={`w-full text-left px-3.5 py-2.5 text-xs font-semibold flex items-center gap-2.5 transition-colors cursor-pointer ${
                        isDarkTheme ? 'hover:bg-[#182229]' : 'hover:bg-gray-50'
                      }`}
                    >
                      <Download className="w-4 h-4 opacity-75 shrink-0" />
                      <span>Baixar mídia</span>
                    </button>
                  )}

                  {capabilities.canForward && (
                    <button
                      type="button"
                      onClick={() => {
                        setIsMoreOpen(false);
                        onForward();
                      }}
                      className={`w-full text-left px-3.5 py-2.5 text-xs font-semibold flex items-center gap-2.5 transition-colors cursor-pointer ${
                        isDarkTheme ? 'hover:bg-[#182229]' : 'hover:bg-gray-50'
                      }`}
                    >
                      <Forward className="w-4 h-4 opacity-75 shrink-0" />
                      <span>Encaminhar</span>
                    </button>
                  )}

                  {capabilities.canReply && (
                    <button
                      type="button"
                      onClick={() => {
                        setIsMoreOpen(false);
                        onReply();
                      }}
                      className={`w-full text-left px-3.5 py-2.5 text-xs font-semibold flex items-center gap-2.5 transition-colors cursor-pointer ${
                        isDarkTheme ? 'hover:bg-[#182229]' : 'hover:bg-gray-50'
                      }`}
                    >
                      <Reply className="w-4 h-4 opacity-75 shrink-0" />
                      <span>Responder</span>
                    </button>
                  )}

                  {capabilities.canDelete && (
                    <>
                      <div
                        className={`my-1 border-t ${
                          isDarkTheme ? 'border-[#2a3942]' : 'border-gray-100'
                        }`}
                      />
                      <button
                        type="button"
                        onClick={() => {
                          setIsMoreOpen(false);
                          onDelete();
                        }}
                        className={`w-full text-left px-3.5 py-2.5 text-xs font-bold flex items-center gap-2.5 transition-colors cursor-pointer ${
                          isDarkTheme
                            ? 'text-red-400 hover:bg-red-500/15'
                            : 'text-red-600 hover:bg-red-50'
                        }`}
                      >
                        <Trash2 className="w-4 h-4 shrink-0" />
                        <span>
                          {capabilities.isPrivateNote
                            ? 'Excluir nota interna'
                            : 'Apagar para todos'}
                        </span>
                      </button>
                    </>
                  )}
                </div>
              </>
            )}
          </div>
        )}
      </div>
    </div>
  );
};

interface ChatFloatingReactionPillProps {
  align: 'left' | 'right';
  placeBelow?: boolean;
  currentReaction?: string | null;
  isDarkTheme: boolean;
  onReact: (emoji: string) => void;
}

export const ChatFloatingReactionPill: React.FC<ChatFloatingReactionPillProps> = ({
  align,
  placeBelow = false,
  currentReaction,
  isDarkTheme,
  onReact,
}) => {
  const [expanded, setExpanded] = useState(false);

  return (
    <div
      data-chat-selection-ui="true"
      onClick={(e) => e.stopPropagation()}
      onTouchStart={(e) => e.stopPropagation()}
      className={`absolute z-40 ${
        placeBelow ? 'top-full mt-1.5' : 'bottom-full mb-1.5'
      } ${
        align === 'left' ? 'left-0' : 'right-0'
      } max-w-[calc(100vw-2rem)] shadow-xl border animate-in zoom-in-95 duration-150 ${
        expanded ? 'rounded-2xl p-2' : 'rounded-full px-2 py-1'
      } ${
        isDarkTheme
          ? 'bg-[#233138] border-[#2a3942] text-[#e9edef]'
          : 'bg-white border-gray-200 text-gray-800'
      }`}
    >
      {expanded ? (
        <div className="space-y-1.5">
          <div className="grid grid-cols-6 gap-1">
            {CHAT_EXTENDED_EMOJIS.map((emoji) => (
              <button
                key={emoji}
                type="button"
                onClick={() => onReact(emoji)}
                className={`text-lg sm:text-base p-1 hover:scale-125 transition-transform rounded-lg cursor-pointer ${
                  currentReaction === emoji
                    ? 'bg-emerald-500/20 ring-1 ring-[#00a884]'
                    : isDarkTheme
                      ? 'hover:bg-[#182229]'
                      : 'hover:bg-gray-100'
                }`}
              >
                {emoji}
              </button>
            ))}
          </div>
          {currentReaction && (
            <div
              className={`flex justify-end pt-1 border-t ${
                isDarkTheme ? 'border-[#2a3942]' : 'border-gray-100'
              }`}
            >
              <button
                type="button"
                onClick={() => onReact('')}
                className="text-[11px] text-red-500 hover:underline px-1.5 py-0.5 font-bold cursor-pointer"
              >
                Remover reação ✕
              </button>
            </div>
          )}
        </div>
      ) : (
        <div className="flex items-center gap-1">
          {CHAT_QUICK_EMOJIS.map((emoji) => (
            <button
              key={emoji}
              type="button"
              onClick={() => onReact(emoji)}
              className={`text-lg sm:text-base p-1 hover:scale-125 transition-transform rounded-full cursor-pointer ${
                currentReaction === emoji
                  ? 'bg-emerald-500/20 ring-1 ring-[#00a884]'
                  : isDarkTheme
                    ? 'hover:bg-[#182229]'
                    : 'hover:bg-gray-100'
              }`}
            >
              {emoji}
            </button>
          ))}
          <button
            type="button"
            onClick={() => setExpanded(true)}
            title="Mais emojis"
            aria-label="Mais emojis"
            className={`w-7 h-7 rounded-full flex items-center justify-center transition-colors cursor-pointer ${
              isDarkTheme
                ? 'bg-[#182229] text-[#aebac1] hover:bg-[#00a884]/25 hover:text-[#00a884]'
                : 'bg-gray-100 text-gray-600 hover:bg-emerald-100 hover:text-emerald-700'
            }`}
          >
            <Plus className="w-4 h-4" />
          </button>
          {currentReaction && (
            <button
              type="button"
              onClick={() => onReact('')}
              title="Remover reação"
              aria-label="Remover reação"
              className="text-[11px] text-gray-400 hover:text-red-500 px-1 py-0.5 font-bold cursor-pointer"
            >
              ✕
            </button>
          )}
        </div>
      )}
    </div>
  );
};

interface ChatDesktopMessageContextMenuProps {
  position: { x: number; y: number } | null;
  capabilities: ChatMessageCapabilities;
  isDarkTheme: boolean;
  onClose: () => void;
  onReact: (emoji: string) => void;
  onReply: () => void;
  onForward: () => void;
  onCopy: () => void;
  onDownloadMedia: () => void;
  onEdit: () => void;
  onDelete: () => void;
}

export const ChatDesktopMessageContextMenu: React.FC<ChatDesktopMessageContextMenuProps> = ({
  position,
  capabilities,
  isDarkTheme,
  onClose,
  onReact,
  onReply,
  onForward,
  onCopy,
  onDownloadMedia,
  onEdit,
  onDelete,
}) => {
  const [expandedEmojis, setExpandedEmojis] = useState(false);

  useEffect(() => {
    setExpandedEmojis(false);
  }, [position?.x, position?.y]);

  if (!position) return null;

  const menuWidth = 236;
  const estimatedHeight = 310;
  const vw = typeof window !== 'undefined' ? window.innerWidth : 1024;
  const vh = typeof window !== 'undefined' ? window.innerHeight : 768;
  const safeLeft = Math.max(12, Math.min(position.x, vw - menuWidth - 12));
  const safeTop = Math.max(12, Math.min(position.y, vh - estimatedHeight - 12));

  const itemCls = `w-full text-left px-3.5 py-2.5 text-xs font-semibold flex items-center gap-2.5 transition-colors cursor-pointer ${
    isDarkTheme ? 'hover:bg-[#182229] text-[#e9edef]' : 'hover:bg-gray-50 text-gray-800'
  }`;

  return (
    <>
      <div
        data-chat-selection-ui="true"
        className="fixed inset-0 z-[115]"
        onClick={onClose}
        onContextMenu={(e) => {
          e.preventDefault();
          onClose();
        }}
      />
      <div
        data-chat-selection-ui="true"
        onClick={(e) => e.stopPropagation()}
        style={{ left: safeLeft, top: safeTop, width: menuWidth }}
        className={`fixed z-[120] rounded-2xl border shadow-2xl overflow-hidden animate-in fade-in zoom-in-95 duration-150 ${
          isDarkTheme
            ? 'bg-[#233138] border-[#2a3942] text-[#e9edef]'
            : 'bg-white border-gray-200 text-gray-800'
        }`}
      >
        {/* Pílula de reações rápidas integrada ao topo do menu */}
        {capabilities.canReact && (
          <div
            className={`px-2.5 py-2 border-b ${
              isDarkTheme ? 'border-[#2a3942] bg-[#182229]/60' : 'border-gray-100 bg-gray-50/70'
            }`}
          >
            {expandedEmojis ? (
              <div className="space-y-1.5">
                <div className="grid grid-cols-6 gap-1">
                  {CHAT_EXTENDED_EMOJIS.map((emoji) => (
                    <button
                      key={emoji}
                      type="button"
                      onClick={() => onReact(emoji)}
                      className={`text-base p-1 hover:scale-125 transition-transform rounded-lg cursor-pointer ${
                        capabilities.currentReaction === emoji
                          ? 'bg-emerald-500/20 ring-1 ring-[#00a884]'
                          : isDarkTheme
                            ? 'hover:bg-[#233138]'
                            : 'hover:bg-white'
                      }`}
                    >
                      {emoji}
                    </button>
                  ))}
                </div>
                {capabilities.currentReaction && (
                  <div className="flex justify-end">
                    <button
                      type="button"
                      onClick={() => onReact('')}
                      className="text-[10px] text-red-500 hover:underline font-bold cursor-pointer"
                    >
                      Remover reação ✕
                    </button>
                  </div>
                )}
              </div>
            ) : (
              <div className="flex items-center justify-between gap-0.5">
                {CHAT_QUICK_EMOJIS.map((emoji) => (
                  <button
                    key={emoji}
                    type="button"
                    onClick={() => onReact(emoji)}
                    className={`text-base p-1 hover:scale-125 transition-transform rounded-full cursor-pointer ${
                      capabilities.currentReaction === emoji
                        ? 'bg-emerald-500/20 ring-1 ring-[#00a884]'
                        : isDarkTheme
                          ? 'hover:bg-[#233138]'
                          : 'hover:bg-white'
                    }`}
                  >
                    {emoji}
                  </button>
                ))}
                <button
                  type="button"
                  onClick={() => setExpandedEmojis(true)}
                  title="Mais emojis"
                  aria-label="Mais emojis"
                  className={`w-6 h-6 rounded-full flex items-center justify-center transition-colors cursor-pointer ${
                    isDarkTheme
                      ? 'bg-[#233138] text-[#aebac1] hover:text-[#00a884]'
                      : 'bg-white border border-gray-200 text-gray-500 hover:text-emerald-700'
                  }`}
                >
                  <Plus className="w-3.5 h-3.5" />
                </button>
              </div>
            )}
          </div>
        )}

        {/* Lista de ações válidas */}
        <div className="py-1">
          {capabilities.canReply && (
            <button type="button" onClick={onReply} className={itemCls}>
              <Reply className="w-4 h-4 text-[#00a884] shrink-0" />
              <span>Responder</span>
            </button>
          )}

          {capabilities.canForward && (
            <button type="button" onClick={onForward} className={itemCls}>
              <Forward className="w-4 h-4 opacity-75 shrink-0" />
              <span>Encaminhar</span>
            </button>
          )}

          {capabilities.canCopyText && (
            <button type="button" onClick={onCopy} className={itemCls}>
              <Copy className="w-4 h-4 opacity-75 shrink-0" />
              <span>Copiar texto</span>
            </button>
          )}

          {capabilities.canDownloadMedia && (
            <button type="button" onClick={onDownloadMedia} className={itemCls}>
              <Download className="w-4 h-4 opacity-75 shrink-0" />
              <span>Baixar mídia</span>
            </button>
          )}

          {capabilities.canEdit && (
            <button type="button" onClick={onEdit} className={itemCls}>
              <Pencil className="w-4 h-4 text-indigo-500 shrink-0" />
              <span>Editar mensagem</span>
            </button>
          )}

          {capabilities.canDelete && (
            <>
              <div
                className={`my-1 border-t ${
                  isDarkTheme ? 'border-[#2a3942]' : 'border-gray-100'
                }`}
              />
              <button
                type="button"
                onClick={onDelete}
                className={`w-full text-left px-3.5 py-2.5 text-xs font-bold flex items-center gap-2.5 transition-colors cursor-pointer ${
                  isDarkTheme
                    ? 'text-red-400 hover:bg-red-500/15'
                    : 'text-red-600 hover:bg-red-50'
                }`}
              >
                <Trash2 className="w-4 h-4 shrink-0" />
                <span>
                  {capabilities.isPrivateNote ? 'Excluir nota interna' : 'Apagar para todos'}
                </span>
              </button>
            </>
          )}
        </div>
      </div>
    </>
  );
};

// =========================================================================
// 11. MENU CONTEXTUAL DE CONVERSA (LISTA LATERAL E KANBAN)
// =========================================================================

export interface ChatConversationContextMenuProps {
  isOpen: boolean;
  anchorX: number;
  anchorY: number;
  openedAt?: number;
  contactName: string;
  contactPhone?: string;
  canDelete: boolean;
  isDarkTheme: boolean;
  onClose: () => void;
  onOpenConversation: () => void;
  onRequestDelete: () => void;
}

export const ChatConversationContextMenu: React.FC<ChatConversationContextMenuProps> = ({
  isOpen,
  anchorX,
  anchorY,
  openedAt,
  contactName,
  contactPhone,
  canDelete,
  isDarkTheme,
  onClose,
  onOpenConversation,
  onRequestDelete,
}) => {
  const menuRef = useRef<HTMLDivElement>(null);
  const openedAtRef = useRef<number>(0);
  const [coords, setCoords] = useState<{ left: number; top: number }>({
    left: anchorX,
    top: anchorY,
  });

  // Registra instante de abertura para ignorar cliques/eventos sintéticos nos primeiros 480ms
  useEffect(() => {
    if (isOpen) {
      openedAtRef.current = Math.max(openedAt || 0, Date.now());
    }
  }, [isOpen, openedAt, anchorX, anchorY]);

  useEffect(() => {
    if (!isOpen) return;
    const handleKey = (e: KeyboardEvent) => {
      if (e.key === 'Escape') onClose();
    };
    window.addEventListener('keydown', handleKey);
    return () => window.removeEventListener('keydown', handleKey);
  }, [isOpen, onClose]);

  useEffect(() => {
    if (!isOpen) return;
    const updatePosition = () => {
      const vw = window.innerWidth;
      const vh = window.innerHeight;
      const rect = menuRef.current?.getBoundingClientRect();
      const menuW = rect?.width || 224;
      const menuH = rect?.height || 136;
      const pad = 12;
      let left = anchorX;
      let top = anchorY;
      if (left + menuW > vw - pad) left = Math.max(pad, anchorX - menuW);
      if (top + menuH > vh - pad) top = Math.max(pad, vh - menuH - pad);
      if (left < pad) left = pad;
      if (top < pad) top = pad;
      setCoords({ left, top });
    };
    updatePosition();
    const raf = requestAnimationFrame(updatePosition);
    return () => cancelAnimationFrame(raf);
  }, [isOpen, anchorX, anchorY, canDelete]);

  if (!isOpen) return null;

  const isWithinOpenGuard = () => Date.now() - openedAtRef.current < 480;

  const handleBackdropClick = (e: React.MouseEvent) => {
    e.preventDefault();
    e.stopPropagation();
    if (isWithinOpenGuard()) return;
    onClose();
  };

  const cleanPhone = String(contactPhone || '').trim();
  const displayPhone =
    cleanPhone && !cleanPhone.toLowerCase().endsWith('@lid') ? cleanPhone : '';

  const content = (
    <>
      {/* Backdrop: nunca fecha em contextmenu, touchstart, pointerdown nem nos primeiros 480ms após abertura */}
      <div
        className="fixed inset-0 z-[9990] bg-black/50 backdrop-blur-[1px] md:bg-transparent md:backdrop-blur-none select-none [-webkit-touch-callout:none]"
        onClick={handleBackdropClick}
        onMouseDown={(e) => {
          e.stopPropagation();
        }}
        onPointerDown={(e) => {
          e.stopPropagation();
        }}
        onTouchStart={(e) => {
          e.stopPropagation();
        }}
        onTouchEnd={(e) => {
          e.stopPropagation();
          if (isWithinOpenGuard()) {
            e.preventDefault();
          }
        }}
        onContextMenu={(e) => {
          e.preventDefault();
          e.stopPropagation();
        }}
      />

      {/* MOBILE (< md): Bottom Sheet confortável no rodapé com área de toque ampla */}
      <div
        role="dialog"
        aria-modal="true"
        aria-label={`Ações para ${contactName || 'Cliente'}`}
        onClick={(e) => e.stopPropagation()}
        onMouseDown={(e) => e.stopPropagation()}
        onPointerDown={(e) => e.stopPropagation()}
        onTouchStart={(e) => e.stopPropagation()}
        onContextMenu={(e) => {
          e.preventDefault();
          e.stopPropagation();
        }}
        className={`md:hidden fixed inset-x-0 bottom-0 z-[9995] rounded-t-2xl shadow-2xl border-t overflow-hidden select-none [-webkit-touch-callout:none] pb-[max(1rem,env(safe-area-inset-bottom))] animate-in slide-in-from-bottom duration-200 ${
          isDarkTheme
            ? 'bg-[#202c33] border-[#2a3942] text-[#e9edef]'
            : 'bg-white border-gray-200 text-gray-800'
        }`}
      >
        <div className="flex justify-center pt-2.5 pb-1">
          <div
            className={`w-10 h-1 rounded-full ${
              isDarkTheme ? 'bg-[#3b4a54]' : 'bg-gray-300'
            }`}
          />
        </div>

        <div
          className={`px-5 py-3 border-b ${
            isDarkTheme ? 'border-[#2a3942]' : 'border-gray-100'
          }`}
        >
          <p className="text-sm font-bold truncate">{contactName || 'Cliente'}</p>
          {displayPhone && (
            <p
              className={`text-xs font-mono truncate mt-0.5 ${
                isDarkTheme ? 'text-[#8696a0]' : 'text-gray-500'
              }`}
            >
              {displayPhone}
            </p>
          )}
        </div>

        <div className="p-3 space-y-2">
          <button
            type="button"
            onClick={(e) => {
              e.preventDefault();
              e.stopPropagation();
              onClose();
              onOpenConversation();
            }}
            className={`w-full min-h-[48px] px-4 py-3 rounded-xl text-sm font-semibold flex items-center gap-3 transition-colors cursor-pointer ${
              isDarkTheme
                ? 'bg-[#2a3942]/70 text-[#e9edef] active:bg-[#2a3942]'
                : 'bg-gray-50 text-gray-800 active:bg-gray-100'
            }`}
          >
            <MessageSquare className="w-5 h-5 text-[#00a884] shrink-0" />
            <span>Abrir conversa</span>
          </button>

          {canDelete && (
            <button
              type="button"
              onClick={(e) => {
                e.preventDefault();
                e.stopPropagation();
                onClose();
                onRequestDelete();
              }}
              className={`w-full min-h-[48px] px-4 py-3 rounded-xl text-sm font-bold flex items-center gap-3 transition-colors cursor-pointer ${
                isDarkTheme
                  ? 'bg-red-500/15 text-red-400 active:bg-red-500/25 border border-red-500/25'
                  : 'bg-red-50 text-red-600 active:bg-red-100 border border-red-200/80'
              }`}
            >
              <Trash2 className="w-5 h-5 shrink-0" />
              <span>Excluir conversa</span>
            </button>
          )}

          <button
            type="button"
            onClick={(e) => {
              e.preventDefault();
              e.stopPropagation();
              onClose();
            }}
            className={`w-full min-h-[46px] px-4 py-2.5 rounded-xl text-sm font-semibold flex items-center justify-center transition-colors cursor-pointer mt-1 ${
              isDarkTheme
                ? 'text-[#aebac1] hover:bg-[#2a3942]/60 active:bg-[#2a3942]'
                : 'text-gray-600 hover:bg-gray-100 active:bg-gray-200/70'
            }`}
          >
            Cancelar
          </button>
        </div>
      </div>

      {/* DESKTOP (>= md): Menu contextual flutuante ancorado ao clique direito / botão ⋮ */}
      <div
        ref={menuRef}
        role="menu"
        style={{ left: coords.left, top: coords.top }}
        onClick={(e) => e.stopPropagation()}
        onMouseDown={(e) => e.stopPropagation()}
        onPointerDown={(e) => e.stopPropagation()}
        onContextMenu={(e) => {
          e.preventDefault();
          e.stopPropagation();
        }}
        className={`hidden md:block fixed z-[9995] w-56 rounded-xl shadow-2xl border overflow-hidden animate-in fade-in zoom-in-95 ${
          isDarkTheme
            ? 'bg-[#233138] border-[#2a3942] text-[#e9edef]'
            : 'bg-white border-gray-200 text-gray-800'
        }`}
      >
        <div
          className={`px-3.5 py-2 border-b ${
            isDarkTheme ? 'border-[#2a3942] bg-[#182229]' : 'border-gray-100 bg-gray-50'
          }`}
        >
          <p className="text-xs font-bold truncate">{contactName || 'Cliente'}</p>
          {displayPhone && (
            <p
              className={`text-[10px] font-mono truncate ${
                isDarkTheme ? 'text-[#8696a0]' : 'text-gray-500'
              }`}
            >
              {displayPhone}
            </p>
          )}
        </div>

        <div className="py-1">
          <button
            type="button"
            onClick={(e) => {
              e.stopPropagation();
              onClose();
              onOpenConversation();
            }}
            className={`w-full text-left px-3.5 py-2.5 text-xs font-semibold flex items-center gap-2.5 transition-colors cursor-pointer ${
              isDarkTheme
                ? 'text-[#e9edef] hover:bg-[#2a3942]'
                : 'text-gray-700 hover:bg-gray-100'
            }`}
          >
            <MessageSquare className="w-4 h-4 text-[#00a884] shrink-0" />
            <span>Abrir conversa</span>
          </button>

          {canDelete && (
            <>
              <div
                className={`my-1 border-t ${
                  isDarkTheme ? 'border-[#2a3942]' : 'border-gray-100'
                }`}
              />
              <button
                type="button"
                onClick={(e) => {
                  e.stopPropagation();
                  onClose();
                  onRequestDelete();
                }}
                className={`w-full text-left px-3.5 py-2.5 text-xs font-bold flex items-center gap-2.5 transition-colors cursor-pointer ${
                  isDarkTheme
                    ? 'text-red-400 hover:bg-red-500/15'
                    : 'text-red-600 hover:bg-red-50'
                }`}
              >
                <Trash2 className="w-4 h-4 shrink-0" />
                <span>Excluir conversa</span>
              </button>
            </>
          )}
        </div>
      </div>
    </>
  );

  if (typeof document !== 'undefined' && document.body) {
    return createPortal(content, document.body);
  }
  return content;
};

// =========================================================================
// 12. MODAL DE CONFIRMAÇÃO — EXCLUIR CONVERSA (APENAS FARMAFLOW)
// =========================================================================

export interface ChatDeleteConversationModalProps {
  isOpen: boolean;
  contactName: string;
  contactPhone?: string;
  isDeleting: boolean;
  isDarkTheme: boolean;
  onCancel: () => void;
  onConfirm: () => void;
}

export const ChatDeleteConversationModal: React.FC<ChatDeleteConversationModalProps> = ({
  isOpen,
  contactName,
  contactPhone,
  isDeleting,
  isDarkTheme,
  onCancel,
  onConfirm,
}) => {
  const modalOpenedAtRef = useRef<number>(0);

  useEffect(() => {
    if (isOpen) {
      modalOpenedAtRef.current = Date.now();
    }
  }, [isOpen]);

  useEffect(() => {
    if (!isOpen) return;
    const handleKey = (e: KeyboardEvent) => {
      if (e.key === 'Escape' && !isDeleting) {
        onCancel();
      }
    };
    window.addEventListener('keydown', handleKey);
    return () => window.removeEventListener('keydown', handleKey);
  }, [isOpen, isDeleting, onCancel]);

  if (!isOpen) return null;

  const cleanPhone = String(contactPhone || '').trim();
  const displayPhone =
    cleanPhone && !cleanPhone.toLowerCase().endsWith('@lid')
      ? cleanPhone
      : 'Contato WhatsApp';

  const modalContent = (
    <div
      className="fixed inset-0 z-[9998] bg-black/60 backdrop-blur-xs flex items-center justify-center p-4 animate-in fade-in"
      onClick={(e) => {
        e.stopPropagation();
        if (Date.now() - modalOpenedAtRef.current < 350) return;
        if (!isDeleting) onCancel();
      }}
      onTouchStart={(e) => e.stopPropagation()}
    >
      <div
        role="dialog"
        aria-modal="true"
        aria-labelledby="chat-delete-conversation-title"
        onClick={(e) => e.stopPropagation()}
        className={`w-full max-w-md rounded-2xl shadow-2xl border overflow-hidden animate-in zoom-in-95 ${
          isDarkTheme
            ? 'bg-[#202c33] border-[#2a3942] text-[#e9edef]'
            : 'bg-white border-gray-200 text-gray-800'
        }`}
      >
        {/* Header */}
        <div
          className={`px-5 py-4 border-b flex items-center justify-between gap-3 ${
            isDarkTheme ? 'border-[#2a3942] bg-[#182229]' : 'border-gray-100 bg-red-50/40'
          }`}
        >
          <div className="flex items-center gap-2.5 min-w-0">
            <div
              className={`w-9 h-9 rounded-xl flex items-center justify-center shrink-0 ${
                isDarkTheme
                  ? 'bg-red-500/20 text-red-400'
                  : 'bg-red-100 text-red-600'
              }`}
            >
              <Trash2 className="w-4 h-4" />
            </div>
            <div className="min-w-0">
              <h3
                id="chat-delete-conversation-title"
                className="text-sm font-bold leading-tight"
              >
                Excluir conversa?
              </h3>
              <p
                className={`text-[11px] truncate ${
                  isDarkTheme ? 'text-[#8696a0]' : 'text-gray-500'
                }`}
              >
                Ação irreversível na Central do FarmaFlow
              </p>
            </div>
          </div>

          <button
            type="button"
            disabled={isDeleting}
            onClick={onCancel}
            aria-label="Fechar modal de exclusão"
            className={`p-1.5 rounded-lg transition-colors cursor-pointer disabled:opacity-40 ${
              isDarkTheme
                ? 'text-[#8696a0] hover:bg-[#2a3942] hover:text-white'
                : 'text-gray-400 hover:bg-gray-200/70 hover:text-gray-700'
            }`}
          >
            <X className="w-4 h-4" />
          </button>
        </div>

        {/* Body */}
        <div className="p-5 space-y-4">
          {/* Card do contato */}
          <div
            className={`px-3.5 py-2.5 rounded-xl border flex items-center gap-3 ${
              isDarkTheme
                ? 'bg-[#111b21] border-[#2a3942]'
                : 'bg-gray-50 border-gray-200'
            }`}
          >
            <div
              className={`w-9 h-9 rounded-full flex items-center justify-center shrink-0 font-bold text-xs ${
                isDarkTheme
                  ? 'bg-[#2a3942] text-[#e9edef]'
                  : 'bg-[#dfe5e7] text-gray-700'
              }`}
            >
              {String(contactName || 'C').trim().charAt(0).toUpperCase() || (
                <User className="w-4 h-4" />
              )}
            </div>
            <div className="min-w-0 flex-1">
              <p className="text-xs font-bold truncate">{contactName || 'Cliente'}</p>
              <p
                className={`text-[11px] font-mono truncate ${
                  isDarkTheme ? 'text-[#8696a0]' : 'text-gray-500'
                }`}
              >
                {displayPhone}
              </p>
            </div>
          </div>

          {/* Aviso explicativo obrigatório */}
          <div
            className={`p-3.5 rounded-xl border flex items-start gap-2.5 text-xs leading-relaxed ${
              isDarkTheme
                ? 'bg-amber-950/35 border-amber-800/50 text-amber-200'
                : 'bg-amber-50 border-amber-200 text-amber-900'
            }`}
          >
            <AlertTriangle className="w-4 h-4 shrink-0 mt-0.5 text-amber-500" />
            <p>
              Esta ação exclui a conversa e suas mensagens/notas apenas da Central do FarmaFlow. O
              histórico no WhatsApp do celular da loja não será apagado. Se o cliente enviar uma
              nova mensagem no futuro, uma nova conversa será aberta.
            </p>
          </div>
        </div>

        {/* Footer */}
        <div
          className={`px-5 py-3.5 border-t flex items-center justify-end gap-2.5 ${
            isDarkTheme ? 'border-[#2a3942] bg-[#111b21]' : 'border-gray-100 bg-gray-50'
          }`}
        >
          <button
            type="button"
            disabled={isDeleting}
            onClick={onCancel}
            className={`px-4 py-2 rounded-xl text-xs font-bold border transition-colors cursor-pointer disabled:opacity-50 ${
              isDarkTheme
                ? 'bg-[#202c33] border-[#2a3942] text-[#e9edef] hover:bg-[#2a3942]'
                : 'bg-white border-gray-200 text-gray-700 hover:bg-gray-100'
            }`}
          >
            Cancelar
          </button>

          <button
            type="button"
            disabled={isDeleting}
            onClick={onConfirm}
            className="px-4 py-2 rounded-xl text-xs font-bold bg-red-600 hover:bg-red-700 text-white shadow-sm transition-colors flex items-center gap-1.5 cursor-pointer disabled:opacity-60"
          >
            {isDeleting ? (
              <>
                <RefreshCw className="w-3.5 h-3.5 animate-spin" />
                <span>Excluindo...</span>
              </>
            ) : (
              <>
                <Trash2 className="w-3.5 h-3.5" />
                <span>Excluir conversa</span>
              </>
            )}
          </button>
        </div>
      </div>
    </div>
  );

  if (typeof document !== 'undefined' && document.body) {
    return createPortal(modalContent, document.body);
  }
  return modalContent;
};


