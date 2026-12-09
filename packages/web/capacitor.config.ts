import type { CapacitorConfig } from '@capacitor/cli';

/**
 * 모바일 앱 = 같은 React 코드를 Capacitor 로 감싼 네이티브 앱 (iOS / Android).
 *   npm run cap:ios      → Xcode 열기
 *   npm run cap:android  → Android Studio 열기
 * 앱에서는 설정 화면에서 서버 주소(예: https://my-server:8787)와 APP_TOKEN 을 입력해서 접속한다.
 */
const config: CapacitorConfig = {
  appId: 'com.autotrader.app',
  appName: 'Auto Trader',
  webDir: 'dist',
  server: { androidScheme: 'https' },
};

export default config;
