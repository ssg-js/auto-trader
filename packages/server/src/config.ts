const bool = (v: string | undefined, d: boolean) => (v === undefined || v === '' ? d : ['1', 'true', 'yes'].includes(v.toLowerCase()));

const production = process.env.NODE_ENV === 'production';
const list = (v: string | undefined) => (v ?? '').split(',').map((x) => x.trim()).filter(Boolean);

/** 운영 서버에 접속을 허용할 화면 주소 (CORS). 개발 중엔 아무 곳이나 허용 */
const DEFAULT_ORIGINS = [
  'https://auto-trader-rust.vercel.app', // 웹 (Vercel)
  'capacitor://localhost', // iOS 앱
  'https://localhost', // Android 앱
];

export const config = {
  production,
  port: Number(process.env.PORT ?? 8787),
  appToken: process.env.APP_TOKEN || '',
  /** null = 모두 허용 (개발용) */
  allowedOrigins: process.env.ALLOWED_ORIGINS ? list(process.env.ALLOWED_ORIGINS) : production ? DEFAULT_ORIGINS : null,
  dataDir: process.env.DATA_DIR || './data',
  /** 모든 봇이 메모리에 들고 있을 수 있는 봉 수 합계. 넘으면 서버가 메모리 부족으로 꺼져 다른 봇까지 멈춤 (기본값 = 512MB 서버에서 측정) */
  maxTotalCandles: Number(process.env.MAX_TOTAL_CANDLES || 700_000),
  binance: {
    apiKey: process.env.BINANCE_API_KEY || '',
    apiSecret: process.env.BINANCE_API_SECRET || '',
    testnet: bool(process.env.BINANCE_TESTNET, true),
  },
  live: {
    enabled: bool(process.env.LIVE_TRADING_ENABLED, false),
    maxOrderQuote: Number(process.env.MAX_ORDER_QUOTE ?? 100),
  },
};

export const BINANCE_URLS = {
  mainnet: { rest: 'https://api.binance.com', ws: 'wss://stream.binance.com:9443' },
  testnet: { rest: 'https://testnet.binance.vision', ws: 'wss://stream.testnet.binance.vision' },
};
