const bool = (v: string | undefined, d: boolean) => (v === undefined || v === '' ? d : ['1', 'true', 'yes'].includes(v.toLowerCase()));

export const config = {
  port: Number(process.env.PORT ?? 8787),
  appToken: process.env.APP_TOKEN || '',
  dataDir: process.env.DATA_DIR || './data',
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
