const DEFAULT_LOOKBACK_DAYS = 30
const YMD = /^(\d{4})-(\d{2})-(\d{2})$/

/** 시작일부터 볼 기간. 끝 날짜는 시작일에 더합니다. */
export const SINCE_SPANS = [
  { id: 'day', label: '하루까지' },
  { id: 'week', label: '일주일후' },
  { id: 'month', label: '한달후까지' },
  { id: 'today', label: '오늘까지' },
] as const

export type SinceSpanId = (typeof SINCE_SPANS)[number]['id']

export const DEFAULT_SINCE_SPAN: SinceSpanId = 'month'

export function formatYmd(date: Date) {
  const year = date.getFullYear()
  const month = String(date.getMonth() + 1).padStart(2, '0')
  const day = String(date.getDate()).padStart(2, '0')
  return `${year}-${month}-${day}`
}

export function todayYmd(now = new Date()) {
  return formatYmd(now)
}

export function defaultSinceYmd(now = new Date()) {
  return formatYmd(
    new Date(now.getFullYear(), now.getMonth(), now.getDate() - DEFAULT_LOOKBACK_DAYS),
  )
}

function parseYmd(ymd: string) {
  const match = YMD.exec(ymd)
  if (!match) {
    return null
  }
  return {
    year: Number(match[1]),
    month: Number(match[2]),
    day: Number(match[3]),
  }
}

export function addDaysYmd(ymd: string, days: number) {
  const parsed = parseYmd(ymd)
  if (!parsed) {
    return ymd
  }
  return formatYmd(new Date(parsed.year, parsed.month - 1, parsed.day + days))
}

/** 달을 더합니다. 대상 달에 그 날짜가 없으면 그 달의 마지막 날로 맞춥니다. */
export function addMonthsYmd(ymd: string, months: number) {
  const parsed = parseYmd(ymd)
  if (!parsed) {
    return ymd
  }
  const cursor = new Date(parsed.year, parsed.month - 1 + months, 1)
  const lastDay = new Date(cursor.getFullYear(), cursor.getMonth() + 1, 0).getDate()
  return formatYmd(
    new Date(cursor.getFullYear(), cursor.getMonth(), Math.min(parsed.day, lastDay)),
  )
}

export function resolveSpan(raw: string | null | undefined): SinceSpanId {
  if (raw === 'day' || raw === 'week' || raw === 'month' || raw === 'today') {
    return raw
  }
  return DEFAULT_SINCE_SPAN
}

/**
 * 시작일과 기간으로 끝 날짜를 구합니다. 끝 날짜도 포함합니다.
 * 하루까지는 시작일 하루, 일주일후는 7일 뒤, 한달후까지는 한 달 뒤,
 * 오늘까지는 시작일부터 오늘입니다.
 * 오늘보다 뒤면 오늘로 맞춥니다.
 */
export function untilYmd(since: string, span: SinceSpanId, now = new Date()) {
  const today = todayYmd(now)
  if (span === 'today') {
    return today
  }
  let end = since
  if (span === 'week') {
    end = addDaysYmd(since, 7)
  } else if (span === 'month') {
    end = addMonthsYmd(since, 1)
  }
  return end > today ? today : end
}

export function resolveSince(raw: string | null | undefined, now = new Date()) {
  const today = todayYmd(now)
  const fallback = defaultSinceYmd(now)
  const value = raw?.trim() ?? ''
  const match = YMD.exec(value)
  if (!match) {
    return fallback
  }
  const year = Number(match[1])
  const month = Number(match[2])
  const day = Number(match[3])
  const parsed = new Date(year, month - 1, day)
  if (Number.isNaN(parsed.getTime()) || formatYmd(parsed) !== value) {
    return fallback
  }
  if (value > today) {
    return today
  }
  return value
}

export function sinceCutoffUnix(ymd: string) {
  const match = YMD.exec(ymd)
  if (!match) {
    return sinceCutoffUnix(defaultSinceYmd())
  }
  const year = Number(match[1])
  const month = Number(match[2])
  const day = Number(match[3])
  return Math.floor(new Date(year, month - 1, day).getTime() / 1000)
}

/** 끝 날짜 다음 날 0시. 이 시각부터는 기간 밖입니다. */
export function untilExclusiveUnix(until: string) {
  return sinceCutoffUnix(addDaysYmd(until, 1))
}
