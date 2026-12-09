import { afterEach, beforeEach, describe, expect, it, vi } from 'vitest'
import {
  isRefreshMissed,
  msUntilNext,
  parsePriceRefreshTime,
  startPriceRefreshSchedule,
} from './scheduler.ts'

const HOUR = 60 * 60 * 1000

describe('parsePriceRefreshTime', () => {
  it.each([
    ['22:30', { hour: 22, minute: 30 }],
    ['00:00', { hour: 0, minute: 0 }],
    ['23:59', { hour: 23, minute: 59 }],
  ])('accepts %s', (raw, expected) => {
    expect(parsePriceRefreshTime(raw)).toEqual(expected)
  })

  it.each(['24:00', '9:30', '12:60', '1230', 'noon', ''])('rejects %j', (raw) => {
    expect(parsePriceRefreshTime(raw)).toBeUndefined()
  })
})

describe('msUntilNext', () => {
  it('is later today when the time has not passed', () => {
    const from = new Date(2026, 11, 9, 9, 0, 0)
    expect(msUntilNext(from, { hour: 22, minute: 30 })).toBe(13.5 * HOUR)
  })

  it('is tomorrow when the time has passed', () => {
    const from = new Date(2026, 11, 9, 23, 0, 0)
    expect(msUntilNext(from, { hour: 22, minute: 30 })).toBe(23.5 * HOUR)
  })

  it('is tomorrow when it is exactly the time', () => {
    const from = new Date(2026, 11, 9, 22, 30, 0)
    expect(msUntilNext(from, { hour: 22, minute: 30 })).toBe(24 * HOUR)
  })
})

describe('isRefreshMissed', () => {
  const at = { hour: 22, minute: 30 }
  const morning = new Date(2026, 11, 9, 9, 0, 0)
  const night = new Date(2026, 11, 9, 23, 0, 0)

  it('is missed when nothing was ever fetched', () => {
    expect(isRefreshMissed(null, morning, at)).toBe(true)
  })

  it('is missed when the last fetch predates the most recent due time', () => {
    expect(isRefreshMissed(new Date(2026, 11, 8, 22, 29, 0), morning, at)).toBe(true)
    expect(isRefreshMissed(new Date(2026, 11, 9, 22, 29, 0), night, at)).toBe(true)
  })

  it('is not missed when fetched at or after the most recent due time', () => {
    expect(isRefreshMissed(new Date(2026, 11, 8, 22, 30, 0), morning, at)).toBe(false)
    expect(isRefreshMissed(new Date(2026, 11, 9, 8, 0, 0), morning, at)).toBe(false)
    expect(isRefreshMissed(new Date(2026, 11, 9, 22, 31, 0), night, at)).toBe(false)
  })
})

describe('startPriceRefreshSchedule', () => {
  beforeEach(() => {
    vi.useFakeTimers()
    vi.setSystemTime(new Date(2026, 11, 9, 9, 0, 0))
  })
  afterEach(() => {
    vi.useRealTimers()
  })

  it('runs at the configured time each day and not before', async () => {
    const run = vi.fn(async () => {})
    const schedule = startPriceRefreshSchedule({
      at: { hour: 22, minute: 30 },
      run,
      warn: vi.fn(),
    })

    await vi.advanceTimersByTimeAsync(13.5 * HOUR - 1000)
    expect(run).not.toHaveBeenCalled()
    await vi.advanceTimersByTimeAsync(1000)
    expect(run).toHaveBeenCalledTimes(1)
    await vi.advanceTimersByTimeAsync(24 * HOUR)
    expect(run).toHaveBeenCalledTimes(2)
    schedule.stop()
  })

  it('keeps running after a failed run and reports it', async () => {
    const run = vi.fn(async () => {
      throw new Error('boom')
    })
    const warn = vi.fn()
    const schedule = startPriceRefreshSchedule({ at: { hour: 22, minute: 30 }, run, warn })

    await vi.advanceTimersByTimeAsync(13.5 * HOUR)
    expect(warn).toHaveBeenCalledWith('Scheduled price refresh failed: boom')
    await vi.advanceTimersByTimeAsync(24 * HOUR)
    expect(run).toHaveBeenCalledTimes(2)
    schedule.stop()
  })

  it('does not run after stop', async () => {
    const run = vi.fn(async () => {})
    const schedule = startPriceRefreshSchedule({
      at: { hour: 22, minute: 30 },
      run,
      warn: vi.fn(),
    })
    schedule.stop()
    await vi.advanceTimersByTimeAsync(48 * HOUR)
    expect(run).not.toHaveBeenCalled()
  })
})
