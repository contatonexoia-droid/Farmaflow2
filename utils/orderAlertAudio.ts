// Motor de Alerta Sonoro Local via Web Audio API (100% imune a links externos quebrados)

let audioCtx: AudioContext | null = null;
let isUnlocked = false;
let isMuted = false;

function getAudioContext(): AudioContext | null {
  if (typeof window === "undefined") return null;
  if (!audioCtx) {
    const AudioContextClass = window.AudioContext || (window as any).webkitAudioContext;
    if (AudioContextClass) {
      try {
        audioCtx = new AudioContextClass();
      } catch (e) {
        console.warn("[OrderAlertAudio] AudioContext init failed:", e);
      }
    }
  }
  return audioCtx;
}

export function isAudioUnlocked(): boolean {
  return isUnlocked;
}

export function setAudioMuted(muted: boolean) {
  isMuted = muted;
  try {
    localStorage.setItem("ff_order_alert_muted", String(muted));
  } catch {}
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
    if (ctx.state === "suspended") {
      await ctx.resume();
    }
    isUnlocked = true;
    console.log("[OrderAlertAudio] Audio unlocked successfully by user interaction.");
    return true;
  } catch (e) {
    console.warn("[OrderAlertAudio] Failed to resume AudioContext:", e);
    return false;
  }
}

export function initAudioUnlockListeners(onUnlock?: () => void) {
  if (typeof window === "undefined") return;
  const handleInteraction = async () => {
    if (isUnlocked) return;
    const success = await unlockAudio();
    if (success && onUnlock) {
      onUnlock();
    }
    if (success) {
      window.removeEventListener("click", handleInteraction);
      window.removeEventListener("keydown", handleInteraction);
      window.removeEventListener("touchstart", handleInteraction);
      window.removeEventListener("pointerdown", handleInteraction);
    }
  };

  window.addEventListener("click", handleInteraction, { once: true });
  window.addEventListener("keydown", handleInteraction, { once: true });
  window.addEventListener("touchstart", handleInteraction, { once: true });
  window.addEventListener("pointerdown", handleInteraction, { once: true });
}

// Toca uma campainha de balcão limpa (3 notas ascendentes repetidas)
export async function playOrderAlertChime(volume = 0.7): Promise<boolean> {
  if (isAudioMuted()) {
    console.log("[OrderAlertAudio] Chime skipped because audio is muted.");
    return false;
  }

  const ctx = getAudioContext();
  if (!ctx) {
    console.warn("[OrderAlertAudio] No AudioContext available.");
    return false;
  }

  try {
    if (ctx.state === "suspended") {
      await ctx.resume();
    }
    isUnlocked = true;

    // Frequências para notas de campainha de balcão (C5, E5, G5, C6)
    const notes = [523.25, 659.25, 783.99, 1046.5];
    const now = ctx.currentTime;

    notes.forEach((freq, index) => {
      const osc = ctx.createOscillator();
      const gain = ctx.createGain();

      osc.type = "sine";
      osc.frequency.setValueAtTime(freq, now + index * 0.12);

      // Envelope de volume (fade in rápido, decay suave)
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

    console.log("[OrderAlert] 🔔 Order alert chime played successfully.");
    return true;
  } catch (e) {
    console.warn("[OrderAlertAudio] Error playing Web Audio chime:", e);
    return false;
  }
}
