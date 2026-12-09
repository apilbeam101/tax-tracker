export interface PriceRefreshTime {
  hour: number
  minute: number
}

const CLOCK_TIME = /^([01]\d|2[0-3]):([0-5]\d)$/

export function parsePriceRefreshTime(raw: string): PriceRefreshTime | undefined {
  const match = CLOCK_TIME.exec(raw)
  return match ? { hour: Number(match[1]), minute: Number(match[2]) } : undefined
}

export function msUntilNext(from: Date, at: PriceRefreshTime): number {
  const next = new Date(from)
  next.setHours(at.hour, at.minute, 0, 0)
  if (next.getTime() <= from.getTime()) next.setDate(next.getDate() + 1)
  return next.getTime() - from.getTime()
}

// A refresh counts as missed when nothing was fetched since the most recent time one was due.
export function isRefreshMissed(
  lastFetchedAt: Date | null,
  now: Date,
  at: PriceRefreshTime,
): boolean {
  const lastDue = new Date(now)
  lastDue.setHours(at.hour, at.minute, 0, 0)
  if (lastDue.getTime() > now.getTime()) lastDue.setDate(lastDue.getDate() - 1)
  return lastFetchedAt === null || lastFetchedAt.getTime() < lastDue.getTime()
}

export interface PriceRefreshScheduler {
  stop(): void
}

// Fires once a day at the given local time. Each run is armed from the later of "now" and the time
// the previous one was due, because a timer can fire a few milliseconds early and would otherwise
// be rearmed for the same minute.
export function startPriceRefreshSchedule(options: {
  at: PriceRefreshTime
  run: () => Promise<void>
  warn: (message: string) => void
  now?: () => number
}): PriceRefreshScheduler {
  const { at, run, warn } = options
  const now = options.now ?? Date.now
  let timer: NodeJS.Timeout | undefined
  let stopped = false

  function arm(after: number) {
    const delay = msUntilNext(new Date(after), at)
    const due = after + delay
    timer = setTimeout(async () => {
      try {
        await run()
      } catch (err) {
        warn(`Scheduled price refresh failed: ${(err as Error).message}`)
      }
      if (!stopped) arm(Math.max(now(), due))
    }, delay)
    timer.unref()
  }

  arm(now())

  return {
    stop() {
      stopped = true
      clearTimeout(timer)
    },
  }
}
