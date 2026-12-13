const JST_OFFSET_MS = 9 * 60 * 60 * 1000

export interface Clock {
  now(): Date
}

function validTimestamp(date: Date): number {
  const timestamp = date.getTime()
  if (!Number.isFinite(timestamp)) throw new Error('INVALID_TIMESTAMP')
  return timestamp
}

export function getJstDayKey(date: Date): string {
  return new Date(validTimestamp(date) + JST_OFFSET_MS)
    .toISOString()
    .slice(0, 10)
}

export function getPreviousMonthRange(date: Date): {
  start: Date
  end: Date
  monthKey: string
} {
  const jst = new Date(validTimestamp(date) + JST_OFFSET_MS)
  const year = jst.getUTCFullYear()
  const month = jst.getUTCMonth()
  const start = new Date(Date.UTC(year, month - 1, 1) - JST_OFFSET_MS)
  const end = new Date(Date.UTC(year, month, 1) - JST_OFFSET_MS)
  return { start, end, monthKey: getJstDayKey(start).slice(0, 7) }
}
