import { RefObject, useEffect, useRef } from 'react';

/**
 * Sanitiza um código lido por câmera ou leitor USB/Bluetooth,
 * removendo caracteres invisíveis/quebras de linha e preservando zeros à esquerda.
 */
export function sanitizeScannedBarcode(raw: string): string {
  return String(raw || '')
    .replace(/[\u0000-\u001F\u007F\u200B-\u200D\uFEFF]/g, '')
    .replace(/\s+/g, '')
    .trim();
}

/**
 * Verifica se o texto parece um código de barras/código interno típico de farmácia
 * (usado para feedback discreto ao pressionar Enter com foco no campo).
 */
export function isLikelyScannedCode(value: string): boolean {
  const clean = sanitizeScannedBarcode(value);
  return clean.length >= 6 && /^[0-9A-Za-z._/-]+$/.test(clean) && /\d{4,}/.test(clean);
}

/**
 * Bip sonoro curto e suave via Web Audio API (nunca interrompe o fluxo em caso de erro/bloqueio).
 */
export function playSubtleScanBeep(): void {
  try {
    if (typeof window === 'undefined') return;
    const AudioCtx =
      window.AudioContext ||
      (window as unknown as { webkitAudioContext?: typeof AudioContext }).webkitAudioContext;
    if (!AudioCtx) return;

    const ctx = new AudioCtx();
    const osc = ctx.createOscillator();
    const gain = ctx.createGain();

    osc.type = 'sine';
    osc.frequency.setValueAtTime(1180, ctx.currentTime);

    gain.gain.setValueAtTime(0.001, ctx.currentTime);
    gain.gain.exponentialRampToValueAtTime(0.045, ctx.currentTime + 0.01);
    gain.gain.exponentialRampToValueAtTime(0.001, ctx.currentTime + 0.07);

    osc.connect(gain);
    gain.connect(ctx.destination);

    osc.start();
    osc.stop(ctx.currentTime + 0.075);
    osc.onended = () => {
      try {
        void ctx.close();
      } catch {
        // ignore
      }
    };
  } catch {
    // ignore audio errors
  }
}

function isElementVisible(el: HTMLElement | null): boolean {
  if (!el) return true;
  if (el.offsetParent === null) return false;
  const rect = el.getBoundingClientRect();
  return rect.width > 0 && rect.height > 0;
}

function isEditableOtherThanCatalogInput(
  activeEl: Element | null,
  catalogInputEl: HTMLInputElement | null
): boolean {
  if (!activeEl || !(activeEl instanceof HTMLElement)) return false;
  if (catalogInputEl && activeEl === catalogInputEl) return false;

  const tag = activeEl.tagName.toLowerCase();
  if (tag === 'textarea' || tag === 'select' || tag === 'input') return true;
  if (activeEl.isContentEditable) return true;
  if (activeEl.closest('[contenteditable="true"]')) return true;

  return false;
}

interface UseBarcodeWedgeOptions {
  /** Ativo somente enquanto a aba Catálogo estiver visível e o modal de câmera estiver fechado */
  enabled: boolean;
  /** Container da aba Catálogo para verificar visibilidade real no DOM (evita captura se painel estiver recolhido via CSS) */
  containerRef?: RefObject<HTMLElement | null>;
  /** Input de busca do catálogo (quando o foco já está nele, o próprio onKeyDown trata o Enter) */
  searchInputRef?: RefObject<HTMLInputElement | null>;
  /** Callback acionado quando uma rajada de leitor USB/Bluetooth válida é concluída */
  onScan: (code: string) => void;
  /** Intervalo máximo entre teclas da rajada do leitor (ms) */
  maxInterKeyMs?: number;
  /** Quantidade mínima de caracteres alfanuméricos/numéricos */
  minLength?: number;
  /** Tempo máximo de inatividade antes de descartar o buffer (ms) */
  resetIdleMs?: number;
}

/**
 * Detecta leitura de código de barras via leitor USB/Bluetooth (keyboard wedge)
 * mesmo quando o campo de busca do catálogo não está focado, sem jamais interceptar
 * digitação humana ou campos do compositor do chat.
 */
export function useBarcodeWedge({
  enabled,
  containerRef,
  searchInputRef,
  onScan,
  maxInterKeyMs = 55,
  minLength = 6,
  resetIdleMs = 100,
}: UseBarcodeWedgeOptions): void {
  const onScanRef = useRef(onScan);
  onScanRef.current = onScan;

  useEffect(() => {
    if (!enabled) return;

    let buffer = '';
    let lastKeyTs = 0;
    let idleTimer: ReturnType<typeof setTimeout> | null = null;

    const clearBuffer = () => {
      buffer = '';
      lastKeyTs = 0;
      if (idleTimer !== null) {
        clearTimeout(idleTimer);
        idleTimer = null;
      }
    };

    const scheduleIdleClear = () => {
      if (idleTimer !== null) {
        clearTimeout(idleTimer);
      }
      idleTimer = setTimeout(() => {
        buffer = '';
        lastKeyTs = 0;
        idleTimer = null;
      }, resetIdleMs);
    };

    const handleKeyDown = (e: KeyboardEvent) => {
      // 1) Nunca captura se o painel do Catálogo estiver recolhido/oculto no DOM
      if (containerRef && !isElementVisible(containerRef.current)) {
        clearBuffer();
        return;
      }

      // 2) Ignora combinações com modificadores (atalhos Ctrl+C, Alt+..., Cmd+...)
      if (e.ctrlKey || e.altKey || e.metaKey) {
        clearBuffer();
        return;
      }

      // 3) Nunca intercepta compositor do chat (<textarea>), outros <input>, <select> ou contentEditable
      const activeEl = document.activeElement;
      const catalogInput = searchInputRef?.current ?? null;
      if (isEditableOtherThanCatalogInput(activeEl, catalogInput)) {
        clearBuffer();
        return;
      }

      // Se o foco já estiver no input do Catálogo, deixa o próprio input + onKeyDown(Enter) tratar
      if (catalogInput && activeEl === catalogInput) {
        clearBuffer();
        return;
      }

      // Ignora teclas modificadoras isoladas (ex.: Shift antes de letra maiúscula em CODE_128/CODE_39)
      if (e.key === 'Shift' || e.key === 'CapsLock') {
        return;
      }

      const now = Date.now();

      // 4) Finalização da leitura pelo leitor (Enter ou Tab após rajada rápida)
      if (e.key === 'Enter' || e.key === 'Tab') {
        const withinInterval = lastKeyTs > 0 && now - lastKeyTs <= resetIdleMs;
        const candidate = sanitizeScannedBarcode(buffer);
        clearBuffer();

        if (withinInterval && candidate.length >= minLength) {
          e.preventDefault();
          e.stopPropagation();
          onScanRef.current(candidate);
        }
        return;
      }

      // 5) Acumula apenas caracteres imprimíveis típicos de códigos de barras
      if (e.key.length === 1 && /^[0-9A-Za-z._/-]$/.test(e.key)) {
        if (lastKeyTs > 0 && now - lastKeyTs > maxInterKeyMs) {
          // Intervalo longo demais -> reinicia buffer com este caractere (digitação humana lenta não acumula)
          buffer = e.key;
        } else {
          buffer += e.key;
        }
        lastKeyTs = now;
        scheduleIdleClear();
        return;
      }

      // Qualquer outra tecla de navegação/controle invalida o buffer
      clearBuffer();
    };

    window.addEventListener('keydown', handleKeyDown, true);
    return () => {
      window.removeEventListener('keydown', handleKeyDown, true);
      clearBuffer();
    };
  }, [enabled, containerRef, searchInputRef, maxInterKeyMs, minLength, resetIdleMs]);
}
