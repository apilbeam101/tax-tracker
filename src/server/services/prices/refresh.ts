import type { Instrument } from '../../../shared/types.ts'
import { LockedError } from '../../errors.ts'
import type { PriceService } from './cache.ts'

export interface PriceRefreshResult {
  ticker: string
  priceDate: string | null
  closePrice: string | null
  error: string | null
}

export async function refreshAllPrices(
  instruments: Instrument[],
  priceService: PriceService,
  today: string,
): Promise<PriceRefreshResult[]> {
  const results: PriceRefreshResult[] = []
  for (const inst of instruments) {
    try {
      const price = await priceService.refreshLatest(inst.id, inst.ticker, inst.currency, today)
      results.push({
        ticker: inst.ticker,
        priceDate: price?.priceDate ?? null,
        closePrice: price?.closePrice ?? null,
        error: price ? null : 'no price available',
      })
    } catch (err) {
      // Once the app locks, every remaining instrument would still query providers, then fail to save.
      if (err instanceof LockedError) throw err
      results.push({
        ticker: inst.ticker,
        priceDate: null,
        closePrice: null,
        error: (err as Error).message,
      })
    }
  }
  return results
}
