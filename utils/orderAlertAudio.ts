// Motor de Alerta Sonoro Local via Web Audio API (100% imune a links externos quebrados)

let audioCtx: AudioContext | null = null;
let isUnlocked = false;
let isMuted = false;

type AudioStateListener = () => void;
const stateListeners = new Set<AudioStateListener>();

function notifyAudioStateChange() {
  stateListeners.forEach((listener) => {
    try {
      listener();
    } catch {}
  });
}

export function subscribeAudioState(listener: AudioStateListener): () => void {
  stateListeners.add(listener);
  return () => {
    stateListeners.delete(listener);
  };
}

function getAudioContext(): AudioContext | null {
  if (typeof window === "undefined") return null;
  if (!audioCtx) {
    const AudioContextClass = window.AudioContext || (window as any).webkitAudioContext;
    if (AudioContextClass) {
      try {
        audioCtx = new AudioContextClass();
        audioCtx.onstatechange = () => {
          if (audioCtx?.state === "running") {
            isUnlocked = true;
          }
          notifyAudioStateChange();
        };
      } catch (e) {
        console.warn("[OrderAlert] AudioContext init failed:", e);
      }
    }
  }
  return audioCtx;
}

export function isAudioUnlocked(): boolean {
  if (typeof window === "undefined") return false;
  return Boolean(isUnlocked && audioCtx && audioCtx.state === "running");
}

export function setAudioMuted(muted: boolean) {
  isMuted = muted;
  try {
    localStorage.setItem("ff_order_alert_muted", String(muted));
  } catch {}
  notifyAudioStateChange();
}

export function isAudioMuted(): boolean {
  if (typeof window === "undefined") return false;
  try {
    return localStorage.getItem("ff_order_alert_muted") === "true";
  } catch {
    return isMuted;
  }
}

export async function unlockAudio(): Promise<boolean> {
  const ctx = getAudioContext();
  if (!ctx) return false;
  try {
    if (ctx.state === "suspended" || (ctx.state as string) === "interrupted") {
      await ctx.resume();
    }
    // Toca um buffer silencioso de 1 sample para destravar iOS Safari e Android Chrome dentro do gesto
    if (ctx.state === "running") {
      try {
        const buffer = ctx.createBuffer(1, 1, 22050);
        const source = ctx.createBufferSource();
        source.buffer = buffer;
        source.connect(ctx.destination);
        source.start(0);
      } catch {}
      isUnlocked = true;
      notifyAudioStateChange();
      console.log("[OrderAlert] Audio unlocked successfully (AudioContext running).");
      return true;
    }
    notifyAudioStateChange();
    return false;
  } catch (e) {
    console.warn("[OrderAlert] Failed to resume AudioContext:", e);
    notifyAudioStateChange();
    return false;
  }
}

let unlockListenersInitialized = false;

export function initAudioUnlockListeners(onUnlock?: () => void) {
  if (typeof window === "undefined") return;

  const handleInteraction = async () => {
    const success = await unlockAudio();
    if (success) {
      if (onUnlock) {
        try {
          onUnlock();
        } catch {}
      }
      window.removeEventListener("click", handleInteraction, true);
      window.removeEventListener("keydown", handleInteraction, true);
      window.removeEventListener("touchstart", handleInteraction, true);
      window.removeEventListener("pointerdown", handleInteraction, true);
      unlockListenersInitialized = false;
    }
  };

  if (!unlockListenersInitialized && !isAudioUnlocked()) {
    unlockListenersInitialized = true;
    window.addEventListener("click", handleInteraction, true);
    window.addEventListener("keydown", handleInteraction, true);
    window.addEventListener("touchstart", handleInteraction, true);
    window.addEventListener("pointerdown", handleInteraction, true);
  }
}

// Toca uma campainha de balcão limpa (3 notas ascendentes repetidas)
export async function playOrderAlertChime(
  volume = 0.85,
  options?: { bypassMute?: boolean },
): Promise<boolean> {
  if (!options?.bypassMute && isAudioMuted()) {
    console.log("[OrderAlert] Som silenciado (mute ativo).");
    return false;
  }

  const ctx = getAudioContext();
  if (!ctx) {
    console.warn("[OrderAlert] Bloqueado por autoplay / AudioContext indisponível.");
    return false;
  }

  try {
    if (ctx.state === "suspended" || (ctx.state as string) === "interrupted") {
      await ctx.resume();
    }

    if (ctx.state !== "running") {
      isUnlocked = false;
      notifyAudioStateChange();
      console.warn(`[OrderAlert] Bloqueado por autoplay (AudioContext state: ${ctx.state}).`);
      return false;
    }

    isUnlocked = true;
    notifyAudioStateChange();

    // Frequências para notas de campainha de balcão (C5, E5, G5, C6)
    const notes = [523.25, 659.25, 783.99, 1046.5];
    const now = ctx.currentTime;

    notes.forEach((freq, index) => {
      const osc = ctx.createOscillator();
      const gain = ctx.createGain();

      osc.type = "sine";
      osc.frequency.setValueAtTime(freq, now + index * 0.12);

      const startTime = now + index * 0.12;
      gain.gain.setValueAtTime(0, startTime);
      gain.gain.linearRampToValueAtTime(volume * 0.8, startTime + 0.02);
      gain.gain.exponentialRampToValueAtTime(0.001, startTime + 0.35);

      osc.connect(gain);
      gain.connect(ctx.destination);

      osc.start(startTime);
      osc.stop(startTime + 0.4);
    });

    // Segunda batida em eco após 450ms para soar como campainha dupla de balcão
    setTimeout(() => {
      if (!ctx || ctx.state !== "running") return;
      const now2 = ctx.currentTime;
      [783.99, 1046.5].forEach((freq, index) => {
        const osc = ctx.createOscillator();
        const gain = ctx.createGain();
        osc.type = "triangle";
        osc.frequency.setValueAtTime(freq, now2 + index * 0.1);
        const startTime = now2 + index * 0.1;
        gain.gain.setValueAtTime(0, startTime);
        gain.gain.linearRampToValueAtTime(volume * 0.5, startTime + 0.02);
        gain.gain.exponentialRampToValueAtTime(0.001, startTime + 0.3);
        osc.connect(gain);
        gain.connect(ctx.destination);
        osc.start(startTime);
        osc.stop(startTime + 0.35);
      });
    }, 450);

    console.log("[OrderAlert] Tocando som");
    return true;
  } catch (e) {
    console.warn("[OrderAlert] Bloqueado por autoplay:", e);
    isUnlocked = false;
    notifyAudioStateChange();
    return false;
  }
}
