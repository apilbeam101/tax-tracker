import { afterEach, describe, expect, it, vi } from 'vitest'
import type { Instrument, Price } from '../../../shared/types.ts'
import { LockedError } from '../../errors.ts'
import { parseSqliteUtc, startAutoRefresh } from './auto-refresh.ts'
import type { PriceService } from './cache.ts'
import type { PriceRefreshScheduler } from './scheduler.ts'

const NOW = new Date(2026, 11, 9, 9, 0, 0)
const AT = { hour: 22, minute: 30 }

function sqliteUtc(date: Date): string {
  return date.toISOString().slice(0, 19).replace('T', ' ')
}

const BEFORE_LAST_DUE = sqliteUtc(new Date(2026, 11, 8, 10, 0, 0))
const AFTER_LAST_DUE = sqliteUtc(new Date(2026, 11, 8, 23, 0, 0))

const instrument = { id: 1, ticker: 'ACME', currency: 'USD' } as Instrument

let schedulers: PriceRefreshScheduler[] = []
afterEach(() => {
  for (const s of schedulers) s.stop()
  schedulers = []
})

function setup(
  options: {
    locked?: boolean
    lastFetchedAt?: string | null
    refreshLatest?: () => Promise<Price>
    listInstruments?: () => Instrument[]
  } = {},
) {
  const state = { locked: options.locked ?? false }
  const unlockListeners: Array<() => void> = []
  const refreshLatest = vi.fn(
    options.refreshLatest ?? (async () => ({ priceDate: '2026-12-08', closePrice: '1' }) as Price),
  )
  const log = { info: vi.fn(), warn: vi.fn() }
  const scheduler = startAutoRefresh({
    at: AT,
    isLocked: () => state.locked,
    onUnlock: (listener) => unlockListeners.push(listener),
    listInstruments: options.listInstruments ?? (() => [instrument]),
    priceService: { refreshLatest } as unknown as PriceService,
    lastFetchedAt: () => options.lastFetchedAt ?? null,
    log,
    now: () => NOW.getTime(),
  })
  schedulers.push(scheduler)
  return {
    state,
    refreshLatest,
    log,
    unlock() {
      state.locked = false
      for (const l of unlockListeners) l()
    },
  }
}

describe('parseSqliteUtc', () => {
  it('reads the SQLite timestamp as UTC whatever the local time zone', () => {
    expect(parseSqliteUtc('2026-12-08 22:30:00')?.toISOString()).toBe('2026-12-08T22:30:00.000Z')
    expect(parseSqliteUtc(null)).toBeNull()
  })
})

describe('startAutoRefresh catch-up', () => {
  it('refreshes at start when the last due time was missed', async () => {
    const { refreshLatest, log } = setup({ lastFetchedAt: BEFORE_LAST_DUE })
    await vi.waitFor(() =>
      expect(log.info).toHaveBeenCalledWith('Catch-up price refresh: 1 updated, 0 failed'),
    )
    expect(refreshLatest).toHaveBeenCalledTimes(1)
  })

  it('does nothing at start when prices were fetched since the last due time', async () => {
    const { refreshLatest } = setup({ lastFetchedAt: AFTER_LAST_DUE })
    await new Promise((resolve) => setImmediate(resolve))
    expect(refreshLatest).not.toHaveBeenCalled()
  })

  it('waits while locked, then catches up on unlock', async () => {
    const { refreshLatest, unlock } = setup({ locked: true, lastFetchedAt: BEFORE_LAST_DUE })
    await new Promise((resolve) => setImmediate(resolve))
    expect(refreshLatest).not.toHaveBeenCalled()

    unlock()
    await vi.waitFor(() => expect(refreshLatest).toHaveBeenCalledTimes(1))
  })

  it('does not refresh on unlock when nothing was missed', async () => {
    const { refreshLatest, unlock } = setup({ locked: true, lastFetchedAt: AFTER_LAST_DUE })
    unlock()
    await new Promise((resolve) => setImmediate(resolve))
    expect(refreshLatest).not.toHaveBeenCalled()
  })

  it('treats a database with no prices yet as missed', async () => {
    const { refreshLatest } = setup({ lastFetchedAt: null })
    await vi.waitFor(() => expect(refreshLatest).toHaveBeenCalledTimes(1))
  })

  it('does not start a second refresh while one is running', async () => {
    let release: () => void = () => {}
    const { refreshLatest, unlock } = setup({ locked: true, lastFetchedAt: BEFORE_LAST_DUE })
    refreshLatest.mockImplementation(
      () =>
        new Promise<Price>((resolve) => {
          release = () => resolve({ priceDate: '2026-12-08', closePrice: '1' } as Price)
        }),
    )
    unlock()
    unlock()
    await vi.waitFor(() => expect(refreshLatest).toHaveBeenCalledTimes(1))
    await new Promise((resolve) => setImmediate(resolve))
    expect(refreshLatest).toHaveBeenCalledTimes(1)
    release()
  })

  it('stops querying providers once the app locks mid-run', async () => {
    const { refreshLatest, log } = setup({
      lastFetchedAt: BEFORE_LAST_DUE,
      listInstruments: () => [instrument, { ...instrument, id: 2 }, { ...instrument, id: 3 }],
      refreshLatest: async () => {
        throw new LockedError()
      },
    })
    await vi.waitFor(() =>
      expect(log.info).toHaveBeenCalledWith('Catch-up price refresh stopped: the app was locked'),
    )
    expect(refreshLatest).toHaveBeenCalledTimes(1)
  })

  it('can run again after a refresh that threw before fetching anything', async () => {
    let calls = 0
    const { refreshLatest, log, unlock } = setup({
      locked: true,
      lastFetchedAt: BEFORE_LAST_DUE,
      listInstruments: () => {
        if (++calls === 1) throw new Error('read failed')
        return [instrument]
      },
    })
    unlock()
    await vi.waitFor(() =>
      expect(log.warn).toHaveBeenCalledWith('Catch-up price refresh failed: read failed'),
    )
    unlock()
    await vi.waitFor(() => expect(refreshLatest).toHaveBeenCalledTimes(1))
  })

  it('logs a failed instrument without its ticker', async () => {
    const { log } = setup({
      lastFetchedAt: BEFORE_LAST_DUE,
      refreshLatest: async () => {
        throw new Error('Yahoo Finance HTTP 429')
      },
    })
    await vi.waitFor(() =>
      expect(log.warn).toHaveBeenCalledWith('Price refresh failed: Yahoo Finance HTTP 429'),
    )
    expect(log.info).toHaveBeenCalledWith('Catch-up price refresh: 0 updated, 1 failed')
  })
})
