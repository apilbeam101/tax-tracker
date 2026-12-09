import type { Instrument } from '../../../shared/types.ts'
import { LockedError } from '../../errors.ts'
import type { PriceService } from './cache.ts'
import { refreshAllPrices } from './refresh.ts'
import {
  isRefreshMissed,
  type PriceRefreshScheduler,
  type PriceRefreshTime,
  startPriceRefreshSchedule,
} from './scheduler.ts'

export interface AutoRefreshOptions {
  at: PriceRefreshTime
  isLocked: () => boolean
  onUnlock: (listener: () => void) => void
  listInstruments: () => Instrument[]
  priceService: PriceService
  /** UTC "YYYY-MM-DD HH:MM:SS" of the most recent price fetch, as SQLite stores it. */
  lastFetchedAt: () => string | null
  log: { info: (message: string) => void; warn: (message: string) => void }
  now?: () => number
}

export function parseSqliteUtc(value: string | null): Date | null {
  return value ? new Date(`${value.replace(' ', 'T')}Z`) : null
}

// Refreshes prices daily at the configured time. Whatever is due while the app is locked (or not
// running) is made up for as soon as it is next unlocked or started, because the tickers are
// encrypted and a locked app cannot say what to fetch.
export function startAutoRefresh(options: AutoRefreshOptions): PriceRefreshScheduler {
  const { at, isLocked, listInstruments, priceService, log } = options
  const now = options.now ?? Date.now
  let running = false

  async function refresh(label: string): Promise<void> {
    if (running) {
      log.info(`${label} price refresh skipped: another is already running`)
      return
    }
    if (isLocked()) {
      log.info(`${label} price refresh skipped: the app is locked`)
      return
    }
    running = true
    try {
      const results = await refreshAllPrices(
        listInstruments(),
        priceService,
        new Date(now()).toISOString().slice(0, 10),
      )
      const failures = results.filter((r) => r.error)
      log.info(
        `${label} price refresh: ${results.length - failures.length} updated, ${failures.length} failed`,
      )
      for (const failure of failures) log.warn(`Price refresh failed: ${failure.error}`)
    } catch (err) {
      if (!(err instanceof LockedError)) throw err
      log.info(`${label} price refresh stopped: the app was locked`)
    } finally {
      running = false
    }
  }

  async function catchUp(): Promise<void> {
    if (isLocked()) return
    if (!isRefreshMissed(parseSqliteUtc(options.lastFetchedAt()), new Date(now()), at)) return
    await refresh('Catch-up')
  }

  function catchUpInBackground(): void {
    catchUp().catch((err) => log.warn(`Catch-up price refresh failed: ${(err as Error).message}`))
  }

  options.onUnlock(catchUpInBackground)
  catchUpInBackground()

  return startPriceRefreshSchedule({
    at,
    run: () => refresh('Scheduled'),
    warn: (message) => log.warn(message),
    now,
  })
}
