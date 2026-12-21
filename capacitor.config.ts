import type { CapacitorConfig } from '@capacitor/cli';

const config: CapacitorConfig = {
  appId: 'de.hainbuch.technicaladvisor',
  appName: 'HAINBUCH Technical Advisor',
  webDir: 'dist',
  server: {
    androidScheme: 'https',
  },
  android: {
    allowMixedContent: false,
    backgroundColor: '#ffffff',
  },
  ios: {
    backgroundColor: '#ffffff',
    contentInset: 'automatic',
    allowsLinkPreview: false,
  },
  plugins: {
    LocalNotifications: {
      smallIcon: 'ic_stat_hainbuch',
      iconColor: '#D40511',
      presentationOptions: ['badge', 'sound', 'banner', 'list'],
    },
    PushNotifications: {
      presentationOptions: ['badge', 'sound', 'banner', 'list'],
    },
  },
};

export default config;
