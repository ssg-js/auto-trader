import { mapLimit, type Strategy, type UniverseEntry } from '@auto-trader/core';
import { marketData } from './rest';

/** 대상 종목 고르기 — 로직은 core/market.ts (브라우저 모드와 공유) */
export function resolveUniverse(strategy: Pick<Strategy, 'universe' | 'symbol'>, net: 'mainnet' | 'testnet' = 'mainnet'): Promise<UniverseEntry[]> {
  return marketData(net).resolveUniverse(strategy);
}

export { mapLimit, type UniverseEntry };
