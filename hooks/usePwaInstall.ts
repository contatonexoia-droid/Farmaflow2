import { useState, useEffect, useCallback } from "react";

export interface BeforeInstallPromptEvent extends Event {
  prompt: () => Promise<void>;
  userChoice: Promise<{ outcome: "accepted" | "dismissed"; platform: string }>;
}

declare global {
  interface Window {
    deferredPWAInstallPrompt?: BeforeInstallPromptEvent | null;
  }
}

function checkIsStandalone(): boolean {
  if (typeof window === "undefined") return false;
  try {
    const standaloneMedia =
      window.matchMedia?.("(display-mode: standalone)")?.matches ||
      window.matchMedia?.("(display-mode: window-controls-overlay)")?.matches;
    const iosStandalone = (window.navigator as any)?.standalone === true;
    return Boolean(standaloneMedia || iosStandalone);
  } catch {
    return false;
  }
}

function detectPlatformFlags() {
  if (typeof window === "undefined") {
    return { isIOS: false, isAndroid: false, isSafari: false };
  }
  const ua = window.navigator.userAgent || "";
  const isIOS =
    /iphone|ipad|ipod/i.test(ua) ||
    (window.navigator.platform === "MacIntel" && (window.navigator.maxTouchPoints || 0) > 1);
  const isAndroid = /android/i.test(ua);
  const isSafari = /safari/i.test(ua) && !/chrome|crios|fxios|edg|opr|opera/i.test(ua);
  return { isIOS, isAndroid, isSafari };
}

export interface UsePwaInstallOptions {
  tenantId?: string;
}

export function usePwaInstall(options?: UsePwaInstallOptions) {
  const [deferredPrompt, setDeferredPrompt] = useState<BeforeInstallPromptEvent | null>(() => {
    if (typeof window !== "undefined" && window.deferredPWAInstallPrompt) {
      return window.deferredPWAInstallPrompt;
    }
    return null;
  });
  const [isInstalled, setIsInstalled] = useState<boolean>(() => checkIsStandalone());
  const [showGuideModal, setShowGuideModal] = useState(false);
  const [installing, setInstalling] = useState(false);

  const { isIOS, isAndroid, isSafari } = detectPlatformFlags();

  useEffect(() => {
    setIsInstalled(checkIsStandalone());

    if (window.deferredPWAInstallPrompt) {
      setDeferredPrompt(window.deferredPWAInstallPrompt);
    }

    const handleBeforeInstallPrompt = (e: Event) => {
      e.preventDefault();
      const promptEvent = e as BeforeInstallPromptEvent;
      window.deferredPWAInstallPrompt = promptEvent;
      setDeferredPrompt(promptEvent);
    };

    const handleCustomPromptReady = () => {
      if (window.deferredPWAInstallPrompt) {
        setDeferredPrompt(window.deferredPWAInstallPrompt);
      }
    };

    const handleAppInstalled = () => {
      setIsInstalled(true);
      setDeferredPrompt(null);
      window.deferredPWAInstallPrompt = null;
      setShowGuideModal(false);
    };

    const mediaQuery = window.matchMedia?.("(display-mode: standalone)");
    const handleDisplayModeChange = () => {
      setIsInstalled(checkIsStandalone());
    };

    window.addEventListener("beforeinstallprompt", handleBeforeInstallPrompt);
    window.addEventListener("pwa-prompt-ready", handleCustomPromptReady);
    window.addEventListener("appinstalled", handleAppInstalled);
    if (mediaQuery?.addEventListener) {
      mediaQuery.addEventListener("change", handleDisplayModeChange);
    }

    return () => {
      window.removeEventListener("beforeinstallprompt", handleBeforeInstallPrompt);
      window.removeEventListener("pwa-prompt-ready", handleCustomPromptReady);
      window.removeEventListener("appinstalled", handleAppInstalled);
      if (mediaQuery?.removeEventListener) {
        mediaQuery.removeEventListener("change", handleDisplayModeChange);
      }
    };
  }, []);

  const triggerInstall = useCallback(async (): Promise<"accepted" | "dismissed" | "manual"> => {
    if (options?.tenantId) {
      try {
        const targetHref = `/api/v1/manifest/${encodeURIComponent(options.tenantId)}?context=admin`;
        const manifestLink = document.getElementById("manifest-link") as HTMLLinkElement | null;
        if (manifestLink && manifestLink.getAttribute("href") !== targetHref) {
          manifestLink.href = targetHref;
        }
      } catch {}
    }

    const promptEvent = deferredPrompt || window.deferredPWAInstallPrompt;
    if (!promptEvent) {
      setShowGuideModal(true);
      return "manual";
    }

    setInstalling(true);
    try {
      await promptEvent.prompt();
      const choice = await promptEvent.userChoice;
      setDeferredPrompt(null);
      window.deferredPWAInstallPrompt = null;

      if (choice?.outcome === "accepted") {
        setIsInstalled(true);
        return "accepted";
      }
      return "dismissed";
    } catch {
      setDeferredPrompt(null);
      window.deferredPWAInstallPrompt = null;
      setShowGuideModal(true);
      return "manual";
    } finally {
      setInstalling(false);
    }
  }, [deferredPrompt, options?.tenantId]);

  const openGuideModal = useCallback(() => setShowGuideModal(true), []);
  const closeGuideModal = useCallback(() => setShowGuideModal(false), []);

  return {
    isInstalled,
    isIOS,
    isAndroid,
    isSafari,
    canNativeInstall: Boolean(deferredPrompt || (typeof window !== "undefined" && window.deferredPWAInstallPrompt)),
    installing,
    showGuideModal,
    openGuideModal,
    closeGuideModal,
    triggerInstall,
  };
}
