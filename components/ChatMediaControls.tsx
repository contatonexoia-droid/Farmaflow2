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

const LIGHTBOX_MIN_SCALE = 1;
const LIGHTBOX_MAX_SCALE = 5;
const LIGHTBOX_DOUBLE_TAP_SCALE = 2.5;
const LIGHTBOX_SNAP_BACK_THRESHOLD = 1.03;

interface LightboxTransform {
  scale: number;
  panX: number;
  panY: number;
  rotation: number;
}

export const ChatImageLightbox: React.FC<ChatImageLightboxProps> = ({
  image,
  onClose,
  onDownload,
  isDownloading,
}) => {
  const [zoomPercent, setZoomPercent] = useState(100);
  const [rotationState, setRotationState] = useState(0);
  const [isZoomed, setIsZoomed] = useState(false);
  const [isMouseDragging, setIsMouseDragging] = useState(false);

  const stageRef = useRef<HTMLDivElement | null>(null);
  const transformLayerRef = useRef<HTMLDivElement | null>(null);
  const imgRef = useRef<HTMLImageElement | null>(null);
  const zoomBadgeRef = useRef<HTMLSpanElement | null>(null);

  const transformRef = useRef<LightboxTransform>({
    scale: 1,
    panX: 0,
    panY: 0,
    rotation: 0,
  });

  const rafIdRef = useRef<number | null>(null);
  const pendingAnimateRef = useRef<boolean>(false);
  const lastTapRef = useRef<{ time: number; x: number; y: number } | null>(null);
  const singleTapCloseTimerRef = useRef<number | null>(null);
  const suppressSyntheticClickUntilRef = useRef<number>(0);
  const didMouseDragRef = useRef<boolean>(false);
  const onCloseRef = useRef(onClose);
  onCloseRef.current = onClose;

  const clampValue = (val: number, min: number, max: number) =>
    Math.min(max, Math.max(min, val));

  const clampPan = (
    panX: number,
    panY: number,
    scale: number,
    rotation: number
  ): { panX: number; panY: number } => {
    if (scale <= LIGHTBOX_MIN_SCALE + 0.001) {
      return { panX: 0, panY: 0 };
    }
    const stage = stageRef.current;
    const img = imgRef.current;
    if (!stage || !img) {
      return { panX: 0, panY: 0 };
    }

    const stageW = stage.clientWidth;
    const stageH = stage.clientHeight;
    const imgW = img.offsetWidth;
    const imgH = img.offsetHeight;

    if (!stageW || !stageH || !imgW || !imgH) {
      return { panX: 0, panY: 0 };
    }

    const normalizedRot = ((rotation % 360) + 360) % 360;
    const isQuarterTurn = normalizedRot === 90 || normalizedRot === 270;
    const visualBaseW = isQuarterTurn ? imgH : imgW;
    const visualBaseH = isQuarterTurn ? imgW : imgH;

    const scaledW = visualBaseW * scale;
    const scaledH = visualBaseH * scale;

    const maxPanX = Math.max(0, (scaledW - stageW) / 2);
    const maxPanY = Math.max(0, (scaledH - stageH) / 2);

    return {
      panX: clampValue(panX, -maxPanX, maxPanX),
      panY: clampValue(panY, -maxPanY, maxPanY),
    };
  };

  const applyTransformToDom = (t: LightboxTransform, animate: boolean) => {
    const layer = transformLayerRef.current;
    if (layer) {
      layer.style.transition = animate ? 'transform 200ms ease-out' : 'none';
      layer.style.transform = `translate3d(${t.panX}px, ${t.panY}px, 0) scale(${t.scale}) rotate(${t.rotation}deg)`;
    }
    const pct = Math.round(t.scale * 100);
    if (zoomBadgeRef.current) {
      zoomBadgeRef.current.textContent = `${pct}%`;
    }
  };

  const syncUiFromTransform = (t: LightboxTransform) => {
    const pct = Math.round(t.scale * 100);
    setZoomPercent((prev) => (prev === pct ? prev : pct));
    setRotationState((prev) => (prev === t.rotation ? prev : t.rotation));
    const zoomed = t.scale > 1.01;
    setIsZoomed((prev) => (prev === zoomed ? prev : zoomed));
  };

  const scheduleDomApply = (animate: boolean) => {
    if (animate) {
      pendingAnimateRef.current = true;
    }
    if (rafIdRef.current !== null) return;
    rafIdRef.current = window.requestAnimationFrame(() => {
      rafIdRef.current = null;
      const shouldAnimate = pendingAnimateRef.current;
      pendingAnimateRef.current = false;
      applyTransformToDom(transformRef.current, shouldAnimate);
    });
  };

  const commitTransform = (
    next: LightboxTransform,
    options: { animate?: boolean; syncReact?: boolean } = {}
  ) => {
    const { animate = false, syncReact = true } = options;
    const safeScale = clampValue(next.scale, LIGHTBOX_MIN_SCALE, LIGHTBOX_MAX_SCALE);
    const clamped = clampPan(next.panX, next.panY, safeScale, next.rotation);
    const finalTransform: LightboxTransform = {
      scale: safeScale,
      panX: clamped.panX,
      panY: clamped.panY,
      rotation: next.rotation,
    };
    transformRef.current = finalTransform;

    if (animate) {
      if (rafIdRef.current !== null) {
        window.cancelAnimationFrame(rafIdRef.current);
        rafIdRef.current = null;
      }
      pendingAnimateRef.current = false;
      applyTransformToDom(finalTransform, true);
    } else {
      scheduleDomApply(false);
    }

    if (syncReact) {
      syncUiFromTransform(finalTransform);
    } else {
      const zoomed = finalTransform.scale > 1.01;
      setIsZoomed((prev) => (prev === zoomed ? prev : zoomed));
    }
  };

  const handleResetZoomAndPan = () => {
    const cur = transformRef.current;
    commitTransform(
      { scale: 1, panX: 0, panY: 0, rotation: cur.rotation },
      { animate: true, syncReact: true }
    );
  };

  const handleResetAll = () => {
    commitTransform(
      { scale: 1, panX: 0, panY: 0, rotation: 0 },
      { animate: true, syncReact: true }
    );
  };

  const handleStepZoom = (delta: number) => {
    const cur = transformRef.current;
    const rawNext = Number((cur.scale + delta).toFixed(2));
    const nextScale = clampValue(rawNext, LIGHTBOX_MIN_SCALE, LIGHTBOX_MAX_SCALE);
    if (nextScale <= LIGHTBOX_MIN_SCALE + 0.001) {
      commitTransform(
        { scale: 1, panX: 0, panY: 0, rotation: cur.rotation },
        { animate: true, syncReact: true }
      );
      return;
    }
    const ratio = nextScale / cur.scale;
    commitTransform(
      {
        scale: nextScale,
        panX: cur.panX * ratio,
        panY: cur.panY * ratio,
        rotation: cur.rotation,
      },
      { animate: true, syncReact: true }
    );
  };

  const handleRotate90 = () => {
    const cur = transformRef.current;
    const nextRotation = (cur.rotation + 90) % 360;
    const nextPan =
      cur.scale <= LIGHTBOX_MIN_SCALE + 0.001
        ? { panX: 0, panY: 0 }
        : clampPan(cur.panX, cur.panY, cur.scale, nextRotation);
    commitTransform(
      {
        scale: cur.scale,
        panX: nextPan.panX,
        panY: nextPan.panY,
        rotation: nextRotation,
      },
      { animate: true, syncReact: true }
    );
  };

  const toggleDoubleTapZoomAt = (clientX: number, clientY: number) => {
    const stage = stageRef.current;
    const cur = transformRef.current;
    if (!stage) return;

    if (cur.scale > 1.05) {
      commitTransform(
        { scale: 1, panX: 0, panY: 0, rotation: cur.rotation },
        { animate: true, syncReact: true }
      );
      return;
    }

    const rect = stage.getBoundingClientRect();
    const focalX = clientX - (rect.left + rect.width / 2);
    const focalY = clientY - (rect.top + rect.height / 2);
    const targetScale = LIGHTBOX_DOUBLE_TAP_SCALE;

    // Centraliza o ponto tocado na tela (com clamp automático nos limites reais da imagem)
    commitTransform(
      {
        scale: targetScale,
        panX: -focalX * targetScale,
        panY: -focalY * targetScale,
        rotation: cur.rotation,
      },
      { animate: true, syncReact: true }
    );
  };

  const actionsRef = useRef({
    handleStepZoom,
    handleRotate90,
    toggleDoubleTapZoomAt,
    commitTransform,
    clampPan,
    syncUiFromTransform,
  });
  actionsRef.current = {
    handleStepZoom,
    handleRotate90,
    toggleDoubleTapZoomAt,
    commitTransform,
    clampPan,
    syncUiFromTransform,
  };

  // Reseta estado ao abrir nova imagem
  useEffect(() => {
    if (!image) return;
    const initial: LightboxTransform = { scale: 1, panX: 0, panY: 0, rotation: 0 };
    transformRef.current = initial;
    setZoomPercent(100);
    setRotationState(0);
    setIsZoomed(false);
    setIsMouseDragging(false);
    lastTapRef.current = null;
    if (singleTapCloseTimerRef.current !== null) {
      window.clearTimeout(singleTapCloseTimerRef.current);
      singleTapCloseTimerRef.current = null;
    }
    applyTransformToDom(initial, false);
  }, [image?.url]);

  // Limpa timers e rAF ao desmontar
  useEffect(() => {
    return () => {
      if (rafIdRef.current !== null) {
        window.cancelAnimationFrame(rafIdRef.current);
        rafIdRef.current = null;
      }
      if (singleTapCloseTimerRef.current !== null) {
        window.clearTimeout(singleTapCloseTimerRef.current);
        singleTapCloseTimerRef.current = null;
      }
    };
  }, []);

  // Revalida limites ao redimensionar tela / girar aparelho
  useEffect(() => {
    if (!image) return;
    const handleResize = () => {
      const cur = transformRef.current;
      actionsRef.current.commitTransform(cur, { animate: false, syncReact: false });
    };
    window.addEventListener('resize', handleResize);
    window.addEventListener('orientationchange', handleResize);
    return () => {
      window.removeEventListener('resize', handleResize);
      window.removeEventListener('orientationchange', handleResize);
    };
  }, [image]);

  // Atalhos de teclado preservados (Esc, +, -, R)
  useEffect(() => {
    if (!image) return;
    const onKeyDown = (e: KeyboardEvent) => {
      if (e.key === 'Escape') onCloseRef.current();
      else if (e.key === '+' || e.key === '=') actionsRef.current.handleStepZoom(0.25);
      else if (e.key === '-') actionsRef.current.handleStepZoom(-0.25);
      else if (e.key.toLowerCase() === 'r') actionsRef.current.handleRotate90();
    };
    window.addEventListener('keydown', onKeyDown);
    return () => window.removeEventListener('keydown', onKeyDown);
  }, [image]);

  // Gestos nativos de toque (pinça ancorada no ponto médio, pan com 1 dedo, double-tap) + wheel desktop
  useEffect(() => {
    if (!image) return;
    const stage = stageRef.current;
    if (!stage) return;

    let pinchAnchor: {
      startDist: number;
      startScale: number;
      startPanX: number;
      startPanY: number;
      startMidX: number;
      startMidY: number;
    } | null = null;

    let panAnchor: {
      startX: number;
      startY: number;
      originPanX: number;
      originPanY: number;
    } | null = null;

    let gestureStartTouch: { x: number; y: number; target: EventTarget | null } | null = null;
    let hadMultiTouch = false;
    let didMoveBeyondTap = false;

    const getStageCenter = () => {
      const rect = stage.getBoundingClientRect();
      return {
        cx: rect.left + rect.width / 2,
        cy: rect.top + rect.height / 2,
      };
    };

    const beginPinch = (t1: Touch, t2: Touch) => {
      const { cx, cy } = getStageCenter();
      const dist = Math.max(1, Math.hypot(t2.clientX - t1.clientX, t2.clientY - t1.clientY));
      const midX = (t1.clientX + t2.clientX) / 2 - cx;
      const midY = (t1.clientY + t2.clientY) / 2 - cy;
      const cur = transformRef.current;
      pinchAnchor = {
        startDist: dist,
        startScale: cur.scale,
        startPanX: cur.panX,
        startPanY: cur.panY,
        startMidX: midX,
        startMidY: midY,
      };
      panAnchor = null;
    };

    const beginSinglePan = (t: Touch) => {
      const cur = transformRef.current;
      panAnchor = {
        startX: t.clientX,
        startY: t.clientY,
        originPanX: cur.panX,
        originPanY: cur.panY,
      };
      pinchAnchor = null;
    };

    const onTouchStart = (e: TouchEvent) => {
      if (e.touches.length >= 2) {
        // Impede zoom nativo da página inteira no Safari iOS / Chrome Android
        e.preventDefault();
        hadMultiTouch = true;
        didMoveBeyondTap = true;
        if (singleTapCloseTimerRef.current !== null) {
          window.clearTimeout(singleTapCloseTimerRef.current);
          singleTapCloseTimerRef.current = null;
        }
        beginPinch(e.touches[0], e.touches[1]);
        return;
      }

      if (e.touches.length === 1) {
        const t = e.touches[0];
        hadMultiTouch = false;
        didMoveBeyondTap = false;
        gestureStartTouch = { x: t.clientX, y: t.clientY, target: e.target };
        beginSinglePan(t);
      }
    };

    const onTouchMove = (e: TouchEvent) => {
      // Crítico no mobile: bloqueia scroll de fundo, pull-to-refresh e zoom do navegador
      if (e.cancelable) {
        e.preventDefault();
      }

      if (e.touches.length >= 2) {
        hadMultiTouch = true;
        didMoveBeyondTap = true;
        const t1 = e.touches[0];
        const t2 = e.touches[1];
        if (!pinchAnchor) {
          beginPinch(t1, t2);
          return;
        }

        const { cx, cy } = getStageCenter();
        const curDist = Math.max(1, Math.hypot(t2.clientX - t1.clientX, t2.clientY - t1.clientY));
        const curMidX = (t1.clientX + t2.clientX) / 2 - cx;
        const curMidY = (t1.clientY + t2.clientY) / 2 - cy;

        const nextScale = clampValue(
          pinchAnchor.startScale * (curDist / pinchAnchor.startDist),
          LIGHTBOX_MIN_SCALE,
          LIGHTBOX_MAX_SCALE
        );
        const scaleRatio = nextScale / pinchAnchor.startScale;
        const nextPanX = curMidX - (pinchAnchor.startMidX - pinchAnchor.startPanX) * scaleRatio;
        const nextPanY = curMidY - (pinchAnchor.startMidY - pinchAnchor.startPanY) * scaleRatio;

        actionsRef.current.commitTransform(
          {
            scale: nextScale,
            panX: nextPanX,
            panY: nextPanY,
            rotation: transformRef.current.rotation,
          },
          { animate: false, syncReact: false }
        );
        return;
      }

      if (e.touches.length === 1 && panAnchor) {
        const t = e.touches[0];
        const dx = t.clientX - panAnchor.startX;
        const dy = t.clientY - panAnchor.startY;

        if (
          !didMoveBeyondTap &&
          gestureStartTouch &&
          Math.hypot(t.clientX - gestureStartTouch.x, t.clientY - gestureStartTouch.y) > 10
        ) {
          didMoveBeyondTap = true;
        }

        const cur = transformRef.current;
        if (cur.scale > LIGHTBOX_MIN_SCALE + 0.01) {
          actionsRef.current.commitTransform(
            {
              scale: cur.scale,
              panX: panAnchor.originPanX + dx,
              panY: panAnchor.originPanY + dy,
              rotation: cur.rotation,
            },
            { animate: false, syncReact: false }
          );
        }
      }
    };

    const onTouchEndOrCancel = (e: TouchEvent) => {
      suppressSyntheticClickUntilRef.current = Date.now() + 450;

      // Transição suave de 2 dedos -> 1 dedo: reinicia âncora no dedo restante para evitar salto
      if (e.touches.length === 1) {
        beginSinglePan(e.touches[0]);
        actionsRef.current.syncUiFromTransform(transformRef.current);
        return;
      }

      if (e.touches.length >= 2) {
        beginPinch(e.touches[0], e.touches[1]);
        return;
      }

      // Todos os dedos levantados
      pinchAnchor = null;
      panAnchor = null;

      const cur = transformRef.current;
      const isCancel = e.type === 'touchcancel';

      // Snap-back suave para 100% se ficou muito próximo de 1x após pinça
      if (cur.scale <= LIGHTBOX_SNAP_BACK_THRESHOLD && (cur.scale !== 1 || cur.panX !== 0 || cur.panY !== 0)) {
        actionsRef.current.commitTransform(
          { scale: 1, panX: 0, panY: 0, rotation: cur.rotation },
          { animate: true, syncReact: true }
        );
      } else {
        actionsRef.current.syncUiFromTransform(cur);
      }

      // Detecção de toque duplo (< 300ms e < 24px) e toque simples fora da imagem para fechar
      if (!isCancel && !hadMultiTouch && !didMoveBeyondTap && gestureStartTouch) {
        const changed = e.changedTouches[0];
        const tapX = changed ? changed.clientX : gestureStartTouch.x;
        const tapY = changed ? changed.clientY : gestureStartTouch.y;
        const now = Date.now();
        const prevTap = lastTapRef.current;

        if (
          prevTap &&
          now - prevTap.time < 300 &&
          Math.hypot(tapX - prevTap.x, tapY - prevTap.y) < 24
        ) {
          if (singleTapCloseTimerRef.current !== null) {
            window.clearTimeout(singleTapCloseTimerRef.current);
            singleTapCloseTimerRef.current = null;
          }
          lastTapRef.current = null;
          actionsRef.current.toggleDoubleTapZoomAt(tapX, tapY);
        } else {
          lastTapRef.current = { time: now, x: tapX, y: tapY };

          const tappedBackdrop =
            gestureStartTouch.target !== imgRef.current &&
            !(imgRef.current && gestureStartTouch.target instanceof Node && imgRef.current.contains(gestureStartTouch.target));

          if (cur.scale <= LIGHTBOX_SNAP_BACK_THRESHOLD && tappedBackdrop) {
            if (singleTapCloseTimerRef.current !== null) {
              window.clearTimeout(singleTapCloseTimerRef.current);
            }
            singleTapCloseTimerRef.current = window.setTimeout(() => {
              singleTapCloseTimerRef.current = null;
              if (transformRef.current.scale <= LIGHTBOX_SNAP_BACK_THRESHOLD) {
                onCloseRef.current();
              }
            }, 220);
          }
        }
      }

      gestureStartTouch = null;
      hadMultiTouch = false;
      didMoveBeyondTap = false;
    };

    const onWheel = (e: WheelEvent) => {
      e.preventDefault();
      const cur = transformRef.current;
      const clampedDelta = clampValue(e.deltaY, -120, 120);
      const sensitivity = e.ctrlKey ? 0.01 : 0.0028;
      const factor = Math.exp(-clampedDelta * sensitivity);
      const rawNext = clampValue(cur.scale * factor, LIGHTBOX_MIN_SCALE, LIGHTBOX_MAX_SCALE);
      const nextScale = rawNext <= 1.015 ? 1 : rawNext;

      if (nextScale <= LIGHTBOX_MIN_SCALE + 0.001) {
        actionsRef.current.commitTransform(
          { scale: 1, panX: 0, panY: 0, rotation: cur.rotation },
          { animate: false, syncReact: true }
        );
        return;
      }

      const { cx, cy } = getStageCenter();
      const fx = e.clientX - cx;
      const fy = e.clientY - cy;
      const ratio = nextScale / cur.scale;
      const nextPanX = fx - (fx - cur.panX) * ratio;
      const nextPanY = fy - (fy - cur.panY) * ratio;

      actionsRef.current.commitTransform(
        {
          scale: nextScale,
          panX: nextPanX,
          panY: nextPanY,
          rotation: cur.rotation,
        },
        { animate: false, syncReact: true }
      );
    };

    stage.addEventListener('touchstart', onTouchStart, { passive: false });
    stage.addEventListener('touchmove', onTouchMove, { passive: false });
    stage.addEventListener('touchend', onTouchEndOrCancel, { passive: true });
    stage.addEventListener('touchcancel', onTouchEndOrCancel, { passive: true });
    stage.addEventListener('wheel', onWheel, { passive: false });

    return () => {
      stage.removeEventListener('touchstart', onTouchStart);
      stage.removeEventListener('touchmove', onTouchMove);
      stage.removeEventListener('touchend', onTouchEndOrCancel);
      stage.removeEventListener('touchcancel', onTouchEndOrCancel);
      stage.removeEventListener('wheel', onWheel);
    };
  }, [image]);

  // Arrasto com o mouse no desktop quando scale > 1
  const handleStageMouseDown = (e: React.MouseEvent<HTMLDivElement>) => {
    if (e.button !== 0) return;
    if (Date.now() < suppressSyntheticClickUntilRef.current) return;
    const cur = transformRef.current;
    if (cur.scale <= LIGHTBOX_MIN_SCALE + 0.01) {
      didMouseDragRef.current = false;
      return;
    }

    e.preventDefault();
    const startX = e.clientX;
    const startY = e.clientY;
    const originPanX = cur.panX;
    const originPanY = cur.panY;
    didMouseDragRef.current = false;
    setIsMouseDragging(true);

    const onMouseMove = (moveEvent: MouseEvent) => {
      const dx = moveEvent.clientX - startX;
      const dy = moveEvent.clientY - startY;
      if (!didMouseDragRef.current && Math.hypot(dx, dy) > 4) {
        didMouseDragRef.current = true;
      }
      const latest = transformRef.current;
      actionsRef.current.commitTransform(
        {
          scale: latest.scale,
          panX: originPanX + dx,
          panY: originPanY + dy,
          rotation: latest.rotation,
        },
        { animate: false, syncReact: false }
      );
    };

    const onMouseUp = () => {
      setIsMouseDragging(false);
      window.removeEventListener('mousemove', onMouseMove);
      window.removeEventListener('mouseup', onMouseUp);
      actionsRef.current.syncUiFromTransform(transformRef.current);
    };

    window.addEventListener('mousemove', onMouseMove);
    window.addEventListener('mouseup', onMouseUp);
  };

  const handleStageClick = (e: React.MouseEvent<HTMLDivElement>) => {
    if (Date.now() < suppressSyntheticClickUntilRef.current) return;
    if (didMouseDragRef.current) {
      didMouseDragRef.current = false;
      return;
    }
    if (transformRef.current.scale > LIGHTBOX_SNAP_BACK_THRESHOLD) return;

    const clickedOnImage =
      imgRef.current && (e.target === imgRef.current || imgRef.current.contains(e.target as Node));
    if (!clickedOnImage) {
      onClose();
    }
  };

  const handleStageDoubleClick = (e: React.MouseEvent<HTMLDivElement>) => {
    if (Date.now() < suppressSyntheticClickUntilRef.current) return;
    e.stopPropagation();
    toggleDoubleTapZoomAt(e.clientX, e.clientY);
  };

  if (!image) return null;

  const hasCustomTransform = isZoomed || zoomPercent !== 100 || rotationState !== 0;

  return (
    <div
      className="fixed inset-0 z-[100] bg-black/95 flex flex-col backdrop-blur-xs overscroll-contain animate-in fade-in duration-150"
    >
      {/* Toolbar superior */}
      <div
        className="flex items-center justify-between gap-2 px-3 sm:px-4 py-3 bg-black/75 border-b border-white/10 text-white shrink-0 z-10"
        onClick={(e) => e.stopPropagation()}
      >
        <div className="min-w-0 flex items-center gap-2">
          <span className="text-xs font-bold text-white/90 truncate max-w-[140px] sm:max-w-xs">
            {image.fileName || 'Visualização de Imagem'}
          </span>
          <button
            type="button"
            onClick={handleResetZoomAndPan}
            title="Toque para voltar a 100% centralizado"
            className="px-2 py-0.5 rounded bg-white/10 hover:bg-white/20 text-[11px] font-mono text-white/90 tabular-nums transition-colors cursor-pointer shrink-0"
          >
            <span ref={zoomBadgeRef}>100%</span>
          </button>
        </div>

        <div className="flex items-center gap-1.5 flex-wrap justify-end">
          <button
            type="button"
            onClick={() => handleStepZoom(-0.25)}
            title="Diminuir zoom (-)"
            className="p-2 rounded-lg bg-white/10 hover:bg-white/20 text-white transition-colors cursor-pointer"
          >
            <ZoomOut className="w-4 h-4" />
          </button>
          <button
            type="button"
            onClick={() => handleStepZoom(0.25)}
            title="Aumentar zoom (+)"
            className="p-2 rounded-lg bg-white/10 hover:bg-white/20 text-white transition-colors cursor-pointer"
          >
            <ZoomIn className="w-4 h-4" />
          </button>
          <button
            type="button"
            onClick={handleRotate90}
            title="Girar 90° (tecla R)"
            className="inline-flex items-center gap-1 px-2.5 py-2 rounded-lg bg-white/10 hover:bg-white/20 text-white text-xs font-semibold transition-colors cursor-pointer"
          >
            <RotateCw className="w-4 h-4" />
            <span className="hidden sm:inline">Girar 90°</span>
          </button>
          {hasCustomTransform && (
            <button
              type="button"
              onClick={handleResetAll}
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

      {/* Área de visualização fullscreen com pinça (2 dedos), arrasto (1 dedo / mouse), double-tap e wheel */}
      <div
        ref={stageRef}
        onMouseDown={handleStageMouseDown}
        onClick={handleStageClick}
        onDoubleClick={handleStageDoubleClick}
        className={`flex-1 relative w-full h-full overflow-hidden flex items-center justify-center touch-none overscroll-contain select-none ${
          isZoomed ? (isMouseDragging ? 'cursor-grabbing' : 'cursor-grab') : 'cursor-default'
        }`}
      >
        <div
          ref={transformLayerRef}
          className="flex items-center justify-center will-change-transform origin-center"
        >
          <img
            ref={imgRef}
            src={image.url}
            alt={image.fileName || 'Visualização da Imagem'}
            onLoad={() => {
              actionsRef.current.commitTransform(transformRef.current, {
                animate: false,
                syncReact: false,
              });
            }}
            className="max-w-[96vw] max-h-[calc(100vh-76px)] sm:max-w-[92vw] sm:max-h-[calc(100vh-88px)] object-contain select-none pointer-events-auto shadow-2xl"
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
