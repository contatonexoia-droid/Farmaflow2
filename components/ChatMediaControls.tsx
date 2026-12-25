import React, { useEffect, useRef, useState } from 'react';
import {
  Download,
  FileText,
  RotateCw,
  X,
  ZoomIn,
  ZoomOut,
  RotateCcw,
} from 'lucide-react';

export function formatChatFileSize(bytes?: number | null): string {
  if (!bytes || !Number.isFinite(bytes) || bytes <= 0) return '';
  if (bytes < 1024) return `${bytes} B`;
  if (bytes < 1024 * 1024) return `${(bytes / 1024).toFixed(1)} KB`;
  return `${(bytes / (1024 * 1024)).toFixed(1)} MB`;
}

export function sanitizeChatDownloadFilename(rawName?: string | null, fallback = 'documento.pdf'): string {
  const cleaned = String(rawName || '')
    .split(/\r?\n/)[0]
    .trim()
    .replace(/[/\\:*?"<>|\r\n\t\x00-\x1f]/g, '_')
    .replace(/\.json$/i, '')
    .trim();
  if (!cleaned || /^\[(documento|arquivo|pdf|imagem|foto|figurinha|[aá]udio|v[ií]deo|video)\]$/i.test(cleaned)) {
    return fallback;
  }
  return cleaned.slice(0, 140);
}

export function parseChatDocumentDisplay(
  rawContent?: string | null,
  explicitFileName?: string | null
): { fileName: string; caption: string; ext: string; isPdf: boolean } {
  const contentStr = String(rawContent || '').trim();
  const lines = contentStr ? contentStr.split(/\r?\n/) : [];
  const firstLine = (lines[0] || '').trim();
  const isPlaceholder = /^\[(documento|arquivo|pdf)\]$/i.test(firstLine);

  let fileName = String(explicitFileName || '').trim();
  let caption = '';

  if (fileName) {
    if (contentStr && !isPlaceholder) {
      if (firstLine === fileName) {
        caption = lines.slice(1).join('\n').trim();
      } else if (contentStr !== fileName) {
        caption = contentStr;
      }
    }
  } else if (firstLine && !isPlaceholder) {
    fileName = firstLine;
    caption = lines.slice(1).join('\n').trim();
  } else {
    fileName = 'Documento';
  }

  const extMatch = fileName.match(/\.([a-z0-9]{2,6})$/i);
  const ext = extMatch ? extMatch[1].toUpperCase() : 'ARQ';
  const isPdf = ext === 'PDF' || /\.pdf$/i.test(fileName);

  return { fileName, caption, ext, isPdf };
}

interface ChatAudioPlayerProps {
  src: string;
  isDarkTheme: boolean;
  onError?: () => void;
  onDownload?: () => void;
  isDownloading?: boolean;
}

const PLAYBACK_SPEEDS = [1, 1.5, 2] as const;

export const ChatAudioPlayer: React.FC<ChatAudioPlayerProps> = ({
  src,
  isDarkTheme,
  onError,
  onDownload,
  isDownloading,
}) => {
  const audioRef = useRef<HTMLAudioElement | null>(null);
  const [speedIndex, setSpeedIndex] = useState(0);
  const currentSpeed = PLAYBACK_SPEEDS[speedIndex];

  useEffect(() => {
    if (audioRef.current) {
      audioRef.current.playbackRate = currentSpeed;
    }
  }, [currentSpeed, src]);

  const cycleSpeed = (e: React.MouseEvent) => {
    e.stopPropagation();
    setSpeedIndex((prev) => (prev + 1) % PLAYBACK_SPEEDS.length);
  };

  return (
    <div className="my-1 flex flex-col gap-1.5 max-w-full">
      <div className="flex items-center gap-1.5">
        <audio
          ref={audioRef}
          controls
          src={src}
          preload="metadata"
          onPlay={() => {
            if (audioRef.current) {
              audioRef.current.playbackRate = currentSpeed;
            }
          }}
          onError={onError}
          className="h-9 max-w-[235px] sm:max-w-[270px] rounded-lg"
        />
        <button
          type="button"
          onClick={cycleSpeed}
          title="Alterar velocidade de reprodução (1x / 1.5x / 2x)"
          className={`shrink-0 px-2 py-1 rounded-full text-[11px] font-black tabular-nums border transition-colors cursor-pointer ${
            currentSpeed > 1
              ? 'bg-[#00a884] text-white border-[#00a884]'
              : isDarkTheme
                ? 'bg-[#2a3942] text-[#e9edef] border-[#3b4a54] hover:bg-[#364752]'
                : 'bg-white text-gray-700 border-gray-300 hover:bg-gray-100'
          }`}
        >
          {currentSpeed}x
        </button>
        {onDownload && (
          <button
            type="button"
            disabled={isDownloading}
            onClick={(e) => {
              e.stopPropagation();
              onDownload();
            }}
            title="Baixar áudio"
            className={`shrink-0 p-1.5 rounded-full border transition-colors cursor-pointer disabled:opacity-50 ${
              isDarkTheme
                ? 'bg-[#2a3942] text-[#aebac1] border-[#3b4a54] hover:text-white'
                : 'bg-white text-gray-600 border-gray-300 hover:text-emerald-700'
            }`}
          >
            <Download className="w-3.5 h-3.5" />
          </button>
        )}
      </div>
    </div>
  );
};

export interface ChatImageLightboxData {
  url: string;
  fileName?: string;
  msg?: any;
}

interface ChatImageLightboxProps {
  image: ChatImageLightboxData | null;
  onClose: () => void;
  onDownload?: (image: ChatImageLightboxData) => void;
  isDownloading?: boolean;
}

export const ChatImageLightbox: React.FC<ChatImageLightboxProps> = ({
  image,
  onClose,
  onDownload,
  isDownloading,
}) => {
  const [zoom, setZoom] = useState(1);
  const [rotation, setRotation] = useState(0);

  useEffect(() => {
    setZoom(1);
    setRotation(0);
  }, [image?.url]);

  useEffect(() => {
    if (!image) return;
    const onKeyDown = (e: KeyboardEvent) => {
      if (e.key === 'Escape') onClose();
      else if (e.key === '+' || e.key === '=') setZoom((z) => Math.min(4, Number((z + 0.25).toFixed(2))));
      else if (e.key === '-') setZoom((z) => Math.max(0.5, Number((z - 0.25).toFixed(2))));
      else if (e.key.toLowerCase() === 'r') setRotation((r) => (r + 90) % 360);
    };
    window.addEventListener('keydown', onKeyDown);
    return () => window.removeEventListener('keydown', onKeyDown);
  }, [image, onClose]);

  if (!image) return null;

  return (
    <div
      className="fixed inset-0 z-[100] bg-black/90 flex flex-col backdrop-blur-xs animate-in fade-in duration-150"
      onClick={onClose}
    >
      {/* Toolbar superior */}
      <div
        className="flex items-center justify-between gap-2 px-4 py-3 bg-black/70 border-b border-white/10 text-white shrink-0"
        onClick={(e) => e.stopPropagation()}
      >
        <div className="min-w-0 flex items-center gap-2">
          <span className="text-xs font-bold text-white/90 truncate max-w-[180px] sm:max-w-xs">
            {image.fileName || 'Visualização de Imagem'}
          </span>
          <span className="px-2 py-0.5 rounded bg-white/10 text-[11px] font-mono text-white/80">
            {Math.round(zoom * 100)}%
          </span>
        </div>

        <div className="flex items-center gap-1.5 flex-wrap justify-end">
          <button
            type="button"
            onClick={() => setZoom((z) => Math.max(0.5, Number((z - 0.25).toFixed(2))))}
            title="Diminuir zoom (-)"
            className="p-2 rounded-lg bg-white/10 hover:bg-white/20 text-white transition-colors cursor-pointer"
          >
            <ZoomOut className="w-4 h-4" />
          </button>
          <button
            type="button"
            onClick={() => setZoom((z) => Math.min(4, Number((z + 0.25).toFixed(2))))}
            title="Aumentar zoom (+)"
            className="p-2 rounded-lg bg-white/10 hover:bg-white/20 text-white transition-colors cursor-pointer"
          >
            <ZoomIn className="w-4 h-4" />
          </button>
          <button
            type="button"
            onClick={() => setRotation((r) => (r + 90) % 360)}
            title="Girar 90° (tecla R)"
            className="inline-flex items-center gap-1 px-2.5 py-2 rounded-lg bg-white/10 hover:bg-white/20 text-white text-xs font-semibold transition-colors cursor-pointer"
          >
            <RotateCw className="w-4 h-4" />
            <span className="hidden sm:inline">Girar 90°</span>
          </button>
          {(zoom !== 1 || rotation !== 0) && (
            <button
              type="button"
              onClick={() => {
                setZoom(1);
                setRotation(0);
              }}
              title="Resetar zoom e rotação"
              className="p-2 rounded-lg bg-white/10 hover:bg-white/20 text-white transition-colors cursor-pointer"
            >
              <RotateCcw className="w-4 h-4" />
            </button>
          )}
          {onDownload && (
            <button
              type="button"
              disabled={isDownloading}
              onClick={() => onDownload(image)}
              title="Baixar imagem"
              className="inline-flex items-center gap-1.5 px-3 py-2 rounded-lg bg-[#00a884] hover:bg-[#06cf9c] text-white text-xs font-bold transition-colors cursor-pointer disabled:opacity-60"
            >
              <Download className="w-4 h-4" />
              <span>{isDownloading ? 'Baixando...' : 'Baixar'}</span>
            </button>
          )}
          <button
            type="button"
            onClick={onClose}
            title="Fechar (Esc)"
            className="p-2 rounded-lg bg-white/10 hover:bg-red-500/80 text-white transition-colors cursor-pointer"
          >
            <X className="w-5 h-5" />
          </button>
        </div>
      </div>

      {/* Área de visualização rolável com zoom/rotação */}
      <div
        className="flex-1 overflow-auto flex items-center justify-center p-4 sm:p-8"
        onClick={onClose}
      >
        <div
          onClick={(e) => e.stopPropagation()}
          className="transition-transform duration-150 ease-out"
          style={{
            transform: `scale(${zoom}) rotate(${rotation}deg)`,
            transformOrigin: 'center center',
          }}
        >
          <img
            src={image.url}
            alt={image.fileName || 'Visualização da Imagem'}
            className="max-w-[90vw] max-h-[80vh] object-contain rounded-lg shadow-2xl border border-white/15 select-none"
            draggable={false}
          />
        </div>
      </div>
    </div>
  );
};

export interface ChatPdfPreviewData {
  blobUrl: string;
  fileName: string;
  msg?: any;
}

interface ChatPdfPreviewModalProps {
  pdf: ChatPdfPreviewData | null;
  onClose: () => void;
  onDownload?: () => void;
  isDownloading?: boolean;
}

export const ChatPdfPreviewModal: React.FC<ChatPdfPreviewModalProps> = ({
  pdf,
  onClose,
  onDownload,
  isDownloading,
}) => {
  useEffect(() => {
    if (!pdf) return;
    const onKeyDown = (e: KeyboardEvent) => {
      if (e.key === 'Escape') onClose();
    };
    window.addEventListener('keydown', onKeyDown);
    return () => window.removeEventListener('keydown', onKeyDown);
  }, [pdf, onClose]);

  if (!pdf) return null;

  return (
    <div
      className="fixed inset-0 z-[100] bg-black/80 flex items-center justify-center p-2 sm:p-5 backdrop-blur-xs animate-in fade-in duration-150"
      onClick={onClose}
    >
      <div
        className="w-full max-w-5xl h-[90vh] bg-white dark:bg-[#111b21] rounded-2xl shadow-2xl border border-gray-200 dark:border-[#2a3942] overflow-hidden flex flex-col"
        onClick={(e) => e.stopPropagation()}
      >
        <div className="flex items-center justify-between gap-3 px-4 py-3 bg-gray-900 text-white shrink-0">
          <div className="flex items-center gap-2 min-w-0">
            <FileText className="w-4 h-4 text-emerald-400 shrink-0" />
            <span className="text-sm font-bold truncate">{pdf.fileName}</span>
          </div>
          <div className="flex items-center gap-2 shrink-0">
            {onDownload && (
              <button
                type="button"
                disabled={isDownloading}
                onClick={onDownload}
                className="inline-flex items-center gap-1.5 px-3 py-1.5 rounded-lg bg-[#00a884] hover:bg-[#06cf9c] text-white text-xs font-bold transition-colors cursor-pointer disabled:opacity-60"
              >
                <Download className="w-3.5 h-3.5" />
                <span>{isDownloading ? 'Baixando...' : 'Baixar PDF'}</span>
              </button>
            )}
            <button
              type="button"
              onClick={onClose}
              title="Fechar visualização"
              className="p-1.5 rounded-lg bg-white/10 hover:bg-red-500/80 text-white transition-colors cursor-pointer"
            >
              <X className="w-4 h-4" />
            </button>
          </div>
        </div>
        <div className="flex-1 bg-gray-100 relative">
          <iframe
            src={pdf.blobUrl}
            title={`Pré-visualização: ${pdf.fileName}`}
            className="w-full h-full border-0"
          />
        </div>
      </div>
    </div>
  );
};
