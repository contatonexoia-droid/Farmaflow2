// Motor Unificado de Alerta Sonoro de Pedidos (Web Audio API + Áudio Customizado por Loja)

export type PresetSoundType = "classic" | "digital" | "siren" | "beep";

export interface OrderAlertSoundOptions {
  soundType?: string;
  customSoundUrl?: string;
  volume?: number;
  bypassMute?: boolean;
}

let audioCtx: AudioContext | null = null;
let isUnlocked = false;
let isMuted = false;
let activeCustomAudio: HTMLAudioElement | null = null;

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
    const AudioContextClass =
      window.AudioContext || (window as any).webkitAudioContext;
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
  if (muted && activeCustomAudio) {
    try {
      activeCustomAudio.pause();
      activeCustomAudio.currentTime = 0;
    } catch {}
  }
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
      console.log(
        "[OrderAlert] Audio unlocked successfully (AudioContext running).",
      );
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

export function normalizeAlertVolume(volume?: number): number {
  if (volume === undefined || volume === null || !Number.isFinite(volume)) {
    return 0.5;
  }
  if (volume > 1) {
    return Math.min(1, Math.max(0, volume / 100));
  }
  return Math.min(1, Math.max(0, volume));
}

function isCustomAudioUrl(value?: string): boolean {
  if (!value) return false;
  const trimmed = value.trim();
  if (!trimmed) return false;
  if (["classic", "digital", "siren", "beep"].includes(trimmed)) return false;
  return (
    trimmed.startsWith("http://") ||
    trimmed.startsWith("https://") ||
    trimmed.startsWith("data:audio/") ||
    trimmed.startsWith("blob:")
  );
}

function resolveSoundChoice(options?: OrderAlertSoundOptions): {
  mode: "custom" | "preset";
  customUrl?: string;
  preset: PresetSoundType;
} {
  const explicitCustom = options?.customSoundUrl?.trim();
  const rawType = options?.soundType?.trim();

  if (explicitCustom && isCustomAudioUrl(explicitCustom)) {
    return { mode: "custom", customUrl: explicitCustom, preset: "classic" };
  }

  if (rawType && isCustomAudioUrl(rawType)) {
    return { mode: "custom", customUrl: rawType, preset: "classic" };
  }

  if (
    rawType === "classic" ||
    rawType === "digital" ||
    rawType === "siren" ||
    rawType === "beep"
  ) {
    return { mode: "preset", preset: rawType };
  }

  return { mode: "preset", preset: "classic" };
}

function scheduleTone(
  ctx: AudioContext,
  options: {
    freq: number;
    startOffset: number;
    duration: number;
    type: OscillatorType;
    peakGain: number;
    attack?: number;
    endFreq?: number;
  },
) {
  const now = ctx.currentTime;
  const startTime = now + options.startOffset;
  const stopTime = startTime + options.duration + 0.05;
  const attack = options.attack ?? 0.012;
  const safePeak = Math.max(0.0001, options.peakGain);

  const osc = ctx.createOscillator();
  const gain = ctx.createGain();

  osc.type = options.type;
  osc.frequency.setValueAtTime(options.freq, startTime);
  if (options.endFreq && options.endFreq !== options.freq) {
    osc.frequency.exponentialRampToValueAtTime(
      options.endFreq,
      startTime + options.duration,
    );
  }

  gain.gain.setValueAtTime(0.0001, startTime);
  gain.gain.linearRampToValueAtTime(safePeak, startTime + attack);
  gain.gain.exponentialRampToValueAtTime(0.0001, startTime + options.duration);

  osc.connect(gain);
  gain.connect(ctx.destination);

  osc.start(startTime);
  osc.stop(stopTime);
}

function synthesizePresetPattern(
  ctx: AudioContext,
  preset: PresetSoundType,
  volume: number,
) {
  if (volume <= 0.001) {
    return;
  }

  switch (preset) {
    case "classic": {
      // Alarme Curto: dois bipes curtos e claros de balcão (G5 -> C6)
      scheduleTone(ctx, {
        freq: 783.99,
        startOffset: 0,
        duration: 0.16,
        type: "triangle",
        peakGain: volume * 0.75,
      });
      scheduleTone(ctx, {
        freq: 1046.5,
        startOffset: 0.18,
        duration: 0.24,
        type: "triangle",
        peakGain: volume * 0.85,
      });
      break;
    }

    case "digital": {
      // Alerta Duplo: dois pares rápidos estilo alarme digital ("tu-tu ... tu-tu")
      const pulses = [
        { offset: 0, freq: 987.77 },
        { offset: 0.12, freq: 1318.51 },
        { offset: 0.36, freq: 987.77 },
        { offset: 0.48, freq: 1318.51 },
      ];
      pulses.forEach((p) => {
        scheduleTone(ctx, {
          freq: p.freq,
          startOffset: p.offset,
          duration: 0.1,
          type: "square",
          peakGain: volume * 0.38,
          attack: 0.008,
        });
      });
      break;
    }

    case "siren": {
      // Campainha: sequência melódica ascendente de loja + eco suave
      const notes = [
        { offset: 0, freq: 523.25, dur: 0.22, gain: 0.72 },
        { offset: 0.13, freq: 659.25, dur: 0.24, gain: 0.78 },
        { offset: 0.26, freq: 783.99, dur: 0.28, gain: 0.84 },
        { offset: 0.39, freq: 1046.5, dur: 0.42, gain: 0.9 },
        { offset: 0.68, freq: 783.99, dur: 0.22, gain: 0.45 },
        { offset: 0.8, freq: 1046.5, dur: 0.36, gain: 0.52 },
      ];
      notes.forEach((n) => {
        scheduleTone(ctx, {
          freq: n.freq,
          startOffset: n.offset,
          duration: n.dur,
          type: "sine",
          peakGain: volume * n.gain,
        });
      });
      break;
    }

    case "beep": {
      // Sino Digital: 3 toques agudos metálicos estilo relógio/campainha digital
      const chimes = [0, 0.19, 0.38];
      chimes.forEach((offset) => {
        scheduleTone(ctx, {
          freq: 1760,
          startOffset: offset,
          duration: 0.15,
          type: "sine",
          peakGain: volume * 0.72,
          attack: 0.005,
        });
        scheduleTone(ctx, {
          freq: 2637.02,
          startOffset: offset,
          duration: 0.11,
          type: "triangle",
          peakGain: volume * 0.28,
          attack: 0.005,
        });
      });
      break;
    }
  }
}

async function playLocalPreset(
  preset: PresetSoundType,
  volume: number,
): Promise<boolean> {
  const ctx = getAudioContext();
  if (!ctx) {
    console.warn("[OrderAlert] AudioContext indisponível.");
    return false;
  }

  try {
    if (ctx.state === "suspended" || (ctx.state as string) === "interrupted") {
      await ctx.resume();
    }

    if (ctx.state !== "running") {
      isUnlocked = false;
      notifyAudioStateChange();
      console.warn(
        `[OrderAlert] Bloqueado por autoplay (AudioContext state: ${ctx.state}).`,
      );
      return false;
    }

    isUnlocked = true;
    notifyAudioStateChange();

    synthesizePresetPattern(ctx, preset, volume);
    console.log(
      `[OrderAlert] Tocando preset="${preset}" volume=${Math.round(volume * 100)}%`,
    );
    return true;
  } catch (e) {
    console.warn("[OrderAlert] Erro ao sintetizar preset:", e);
    isUnlocked = false;
    notifyAudioStateChange();
    return false;
  }
}

export async function playTenantOrderAlert(
  options?: OrderAlertSoundOptions,
): Promise<boolean> {
  if (!options?.bypassMute && isAudioMuted()) {
    console.log("[OrderAlert] Som silenciado (mute ativo).");
    return false;
  }

  const volume = normalizeAlertVolume(options?.volume);
  const resolved = resolveSoundChoice(options);

  if (resolved.mode === "custom" && resolved.customUrl) {
    try {
      if (activeCustomAudio) {
        try {
          activeCustomAudio.pause();
          activeCustomAudio.currentTime = 0;
        } catch {}
      }

      const audio = new Audio(resolved.customUrl);
      audio.volume = volume;
      activeCustomAudio = audio;
      await audio.play();

      isUnlocked = true;
      notifyAudioStateChange();
      console.log(
        `[OrderAlert] Tocando áudio personalizado volume=${Math.round(volume * 100)}%`,
      );
      return true;
    } catch (err: any) {
      const errName = String(err?.name || "");
      if (errName === "NotAllowedError") {
        isUnlocked = false;
        notifyAudioStateChange();
        console.warn(
          "[OrderAlert] Áudio personalizado bloqueado por autoplay:",
          err,
        );
        return false;
      }
      console.warn(
        "[OrderAlert] Falha ao carregar/tocar áudio personalizado, usando fallback local:",
        err,
      );
      return playLocalPreset("classic", volume);
    }
  }

  return playLocalPreset(resolved.preset, volume);
}

// Compatibilidade retroativa para eventuais chamadas antigas
export async function playOrderAlertChime(
  volumeOrOptions: number | OrderAlertSoundOptions = 0.85,
  legacyOptions?: { bypassMute?: boolean },
): Promise<boolean> {
  if (typeof volumeOrOptions === "number") {
    return playTenantOrderAlert({
      volume: volumeOrOptions,
      bypassMute: legacyOptions?.bypassMute,
    });
  }
  return playTenantOrderAlert(volumeOrOptions);
}
