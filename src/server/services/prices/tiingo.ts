import type { PriceProvider } from './provider.ts'

// Tiingo EOD API — free tier: 500 unique symbols, 50 req/hr, 1 000 req/day
// Docs: https://www.tiingo.com/documentation/end-of-day
// Note: Tiingo uses the ticker without exchange suffix (AAPL, not AAPL.US), so a bare ticker on a
// GBP or EUR listing can match an unrelated US symbol. Only USD instruments are looked up; the
// others fall through to the next provider.

const BASE = 'https://api.tiingo.com/tiingo/daily'

interface TiingoDayResponse {
  date: string // ISO 8601 with time, e.g. "2024-01-15T00:00:00+00:00"
  close: number
  adjClose: number
}

function toDateStr(isoWithTime: string): string {
  return isoWithTime.slice(0, 10)
}

// Reads the key on every call, so one entered in the UI applies without a restart. With no key it
// reports no data, which lets the price service fall through to the next provider.
export function createKeyedTiingoProvider(getApiKey: () => string | undefined): PriceProvider {
  return {
    name: 'tiingo',
    async getPrice(ticker, currency, date) {
      const key = getApiKey()
      return key ? createTiingoProvider(key).getPrice(ticker, currency, date) : null
    },
    async getHistoricalPrices(ticker, currency, from, to) {
      const key = getApiKey()
      return key ? createTiingoProvider(key).getHistoricalPrices(ticker, currency, from, to) : []
    },
  }
}

export function createTiingoProvider(apiKey: string): PriceProvider {
  if (!apiKey) throw new Error('Tiingo API key is required')

  async function fetchJson(url: string): Promise<unknown> {
    const res = await fetch(url, {
      headers: {
        Authorization: `Token ${apiKey}`,
        'Content-Type': 'application/json',
      },
    })
    if (res.status === 404) return null
    // The URL carries the API token, and this message now reaches API responses and logs.
    if (!res.ok) throw new Error(`Tiingo HTTP ${res.status}`)
    return res.json()
  }

  return {
    name: 'tiingo',

    async getPrice(ticker, currency, date) {
      if (currency !== 'USD') return null
      const url = `${BASE}/${encodeURIComponent(ticker)}/prices?startDate=${date}&endDate=${date}&token=${apiKey}`
      const rows = (await fetchJson(url)) as TiingoDayResponse[] | null
      if (!rows || rows.length === 0) return null
      const row = rows[0]!
      const price = row.adjClose ?? row.close
      // Tiingo returns 0.000001 as a sentinel when it has no data for the ticker
      if (!price || price < 0.01) return null
      return {
        priceDate: toDateStr(row.date),
        closePrice: String(price),
        source: 'tiingo',
      }
    },

    async getHistoricalPrices(ticker, currency, from, to) {
      if (currency !== 'USD') return []
      const url = `${BASE}/${encodeURIComponent(ticker)}/prices?startDate=${from}&endDate=${to}&token=${apiKey}`
      const rows = (await fetchJson(url)) as TiingoDayResponse[] | null
      if (!rows) return []
      return rows.flatMap((row) => {
        const price = row.adjClose ?? row.close
        if (!price || price < 0.01) return []
        return [
          { priceDate: toDateStr(row.date), closePrice: String(price), source: 'tiingo' as const },
        ]
      })
    },
  }
}
