import { Capacitor } from '@capacitor/core';

export function isNativeMobile(): boolean {
  try {
    return typeof window !== 'undefined' && Capacitor.isNativePlatform();
  } catch {
    return false;
  }
}

export async function configureNativeStatusBar(): Promise<void> {
  if (!isNativeMobile()) return;
  try {
    const { StatusBar, Style } = await import('@capacitor/status-bar');
    await StatusBar.setOverlaysWebView({ overlay: false }).catch(() => {});
    await StatusBar.setStyle({ style: Style.Light }).catch(() => {});
    if (Capacitor.getPlatform() === 'android') {
      await StatusBar.setBackgroundColor({ color: '#FFFFFF' }).catch(() => {});
    }
  } catch {
    // StatusBar plugin unavailable on this platform
  }
}

export async function triggerHaptic(kind: 'light' | 'medium' | 'success' = 'light'): Promise<void> {
  if (!isNativeMobile()) return;
  try {
    const { Haptics, ImpactStyle, NotificationType } = await import('@capacitor/haptics');
    if (kind === 'success') {
      await Haptics.notification({ type: NotificationType.Success });
    } else if (kind === 'medium') {
      await Haptics.impact({ style: ImpactStyle.Medium });
    } else {
      await Haptics.impact({ style: ImpactStyle.Light });
    }
  } catch {
    // Ignore if device has haptics disabled
  }
}

export async function openInAppBrowser(url: string): Promise<boolean> {
  if (!isNativeMobile()) return false;
  try {
    const { Browser } = await import('@capacitor/browser');
    await Browser.open({
      url,
      toolbarColor: '#D40511',
      presentationStyle: 'popover',
    });
    return true;
  } catch {
    return false;
  }
}

export async function registerAndroidBackHandler(
  onBack: () => boolean
): Promise<() => void> {
  if (!isNativeMobile()) return () => {};
  try {
    const { App } = await import('@capacitor/app');
    const handle = await App.addListener('backButton', () => {
      const handled = onBack();
      if (!handled) {
        void App.minimizeApp().catch(() => {});
      }
    });
    return () => {
      void handle.remove().catch(() => {});
    };
  } catch {
    return () => {};
  }
}
