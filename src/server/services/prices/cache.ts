import type { Price } from '../../../shared/types.ts'
import { LockedError } from '../../errors.ts'
import type { PriceStore } from '../../repositories/index.ts'
import type { PriceProvider } from './provider.ts'

export interface PriceService {
  /**
   * Return the closing price for a given instrument on a specific date.
   * Checks the local cache first; falls back to the configured provider chain.
   * Returns null if no price can be obtained (e.g. market closed, ticker unknown).
   */
  getPrice(
    instrumentId: number,
    ticker: string,
    currency: string,
    date: string,
  ): Promise<Price | null>

  /**
   * Fetch and cache a range of historical prices for an instrument.
   * Useful for bulk backfill — calls the first provider that returns data.
   */
  fetchRange(
    instrumentId: number,
    ticker: string,
    currency: string,
    from: string,
    to: string,
  ): Promise<Price[]>

  /**
   * Re-fetch the last few days of prices from the providers, ignoring and overwriting whatever is
   * cached, and return the latest price held afterwards. Returns null when no provider has data;
   * throws the last provider failure if none returned data and one failed.
   */
  refreshLatest(
    instrumentId: number,
    ticker: string,
    currency: string,
    today: string,
  ): Promise<Price | null>

  /**
   * Return the most recent cached price for an instrument (latest date in the price table).
   * Does NOT trigger a live fetch.
   */
  getLatestCached(instrumentId: number): Price | undefined

  /** Earliest cached price date for an instrument, or null if none. No live fetch. */
  earliestCachedDate(instrumentId: number): string | null

  /** Cached prices with from <= date <= to, oldest first. No live fetch. */
  listCached(instrumentId: number, from: string, to: string): Price[]
}

// Wide enough to span a long weekend and to correct any recent day cached while its market was
// still open (a provider's bar for the current day carries the live price in its close field).
const REFRESH_LOOKBACK_DAYS = 7

function subtractDays(date: string, n: number): string {
  const d = new Date(`${date}T00:00:00Z`)
  d.setUTCDate(d.getUTCDate() - n)
  return d.toISOString().slice(0, 10)
}

export function createPriceService(store: PriceStore, providers: PriceProvider[]): PriceService {
  return {
    async getPrice(instrumentId, ticker, currency, date) {
      const cached = store.get(instrumentId, date)
      if (cached) return cached

      // Try the requested date first, then walk back up to 5 days to handle
      // intraday requests (today's close not yet published) and weekends/holidays.
      for (let offset = 0; offset <= 5; offset++) {
        const d = offset === 0 ? date : subtractDays(date, offset)
        const cacheFallback = offset > 0 ? store.get(instrumentId, d) : null
        if (cacheFallback) return cacheFallback

        for (const provider of providers) {
          try {
            const result = await provider.getPrice(ticker, currency, d)
            if (result && parseFloat(result.closePrice) > 0) {
              return store.upsert({ instrumentId, ...result })
            }
          } catch (err) {
            // A locked store is a 423, not a provider failure to route around.
            if (err instanceof LockedError) throw err
            // Provider failed; try the next one
          }
        }
      }
      return null
    },

    async fetchRange(instrumentId, ticker, currency, from, to) {
      for (const provider of providers) {
        try {
          const results = await provider.getHistoricalPrices(ticker, currency, from, to)
          if (results.length > 0) {
            return results.map((r) => store.upsert({ instrumentId, ...r }))
          }
        } catch (err) {
          // A locked store is a 423, not a provider failure to route around.
          if (err instanceof LockedError) throw err
          // Provider failed; try the next one
        }
      }
      return []
    },

    async refreshLatest(instrumentId, ticker, currency, today) {
      const from = subtractDays(today, REFRESH_LOOKBACK_DAYS)
      const cachedNewest = store.getLatest(instrumentId)?.priceDate
      let failure: Error | undefined
      let stored = false
      for (const provider of providers) {
        try {
          const rows = (await provider.getHistoricalPrices(ticker, currency, from, today)).filter(
            (r) => parseFloat(r.closePrice) > 0,
          )
          if (rows.length === 0) continue
          for (const r of rows) store.upsert({ instrumentId, ...r })
          stored = true
          // A provider that stops short of the newest cached day (an end-of-day feed not yet
          // published) cannot correct that row, which may be an intraday price from another source.
          const newest = rows.reduce((max, r) => (r.priceDate > max ? r.priceDate : max), '')
          if (!cachedNewest || newest >= cachedNewest) break
        } catch (err) {
          if (err instanceof LockedError) throw err
          failure = err as Error
        }
      }
      if (stored) return store.getLatest(instrumentId) ?? null
      if (failure) throw failure
      return null
    },

    getLatestCached(instrumentId) {
      return store.getLatest(instrumentId)
    },

    earliestCachedDate(instrumentId) {
      return store.earliestDate(instrumentId)
    },

    listCached(instrumentId, from, to) {
      return store.listRange(instrumentId, from, to)
    },
  }
}
