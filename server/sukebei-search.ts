import { parse } from 'node-html-parser'
import { outboundFetch } from './outbound.ts'
import {
  resolveSince,
  resolveSpan,
  sinceCutoffUnix,
  untilExclusiveUnix,
  untilYmd,
} from './since.ts'

export const SUKEBEI_ORIGIN = 'https://sukebei.nyaa.si'
const PAGE_SIZE = 75
const MAX_PAGES = 16
const PAGE_DELAY_MS = 250
const QUERY_MAX = 200
const FETCH_TIMEOUT_MS = 20_000

export type Listing = {
  id: string
  title: string
  date: string
  timestamp: number
  size: string
  seeders: number
  leechers: number
  category: string
  magnet: string | null
  torrent: string | null
  viewUrl: string
  trusted: boolean
}

export type SearchResponse = {
  query: string
  since: string
  until: string
  span: 'day' | 'week' | 'month' | 'today'
  pagesFetched: number
  itemCount: number
  items: Listing[]
  stoppedReason: 'window' | 'no-more' | 'page-limit'
}

export class SearchError extends Error {
  status: number

  constructor(message: string, status = 502) {
    super(message)
    this.name = 'SearchError'
    this.status = status
  }
}

function sleep(ms: number, signal?: AbortSignal) {
  return new Promise<void>((resolve, reject) => {
    if (signal?.aborted) {
      reject(new DOMException('Aborted', 'AbortError'))
      return
    }
    const timer = setTimeout(resolve, ms)
    const onAbort = () => {
      clearTimeout(timer)
      reject(new DOMException('Aborted', 'AbortError'))
    }
    signal?.addEventListener('abort', onAbort, { once: true })
  })
}

function textContent(el: { text?: string } | null | undefined) {
  return (el?.text ?? '').replace(/\s+/g, ' ').trim()
}

function absUrl(href: string | undefined) {
  if (!href) {
    return null
  }
  try {
    return new URL(href, SUKEBEI_ORIGIN).toString()
  } catch {
    return null
  }
}

function decodeHref(href: string | undefined) {
  if (!href) {
    return null
  }
  return href.replaceAll('&amp;', '&')
}

export function parseSearchPage(html: string): Listing[] {
  const root = parse(html)
  const rows = root.querySelectorAll('table.torrent-list tbody tr')
  const items: Listing[] = []

  for (const row of rows) {
    const view = row.querySelector('a[href^="/view/"]')
    const href = view?.getAttribute('href') ?? ''
    const idMatch = href.match(/\/view\/(\d+)/)
    if (!idMatch) {
      continue
    }
    const id = idMatch[1]
    const title =
      view?.getAttribute('title')?.trim() || textContent(view)
    if (!title) {
      continue
    }

    const category =
      row.querySelector('a[href^="/?c="]')?.getAttribute('title')?.trim() ||
      '기타'

    const dateTd = row.querySelector('td[data-timestamp]')
    const timestamp = Number(dateTd?.getAttribute('data-timestamp'))
    if (!Number.isFinite(timestamp) || timestamp <= 0) {
      continue
    }

    const cells = row.querySelectorAll('td')
    const dateIndex = cells.findIndex((cell) => cell.getAttribute('data-timestamp'))
    const size =
      dateIndex > 0 ? textContent(cells[dateIndex - 1]) : ''
    const seeders =
      dateIndex >= 0 ? Number(textContent(cells[dateIndex + 1])) || 0 : 0
    const leechers =
      dateIndex >= 0 ? Number(textContent(cells[dateIndex + 2])) || 0 : 0

    const torrentHref = row
      .querySelector('a[href*="/download/"]')
      ?.getAttribute('href')
    const magnetHref = decodeHref(
      row.querySelector('a[href^="magnet:"]')?.getAttribute('href'),
    )
    const trusted = /\bsuccess\b/.test(row.getAttribute('class') ?? '')

    items.push({
      id,
      title,
      date: new Date(timestamp * 1000).toISOString(),
      timestamp,
      size,
      seeders,
      leechers,
      category,
      magnet: magnetHref,
      torrent: absUrl(torrentHref ?? undefined),
      viewUrl: absUrl(`/view/${id}`) ?? `${SUKEBEI_ORIGIN}/view/${id}`,
      trusted,
    })
  }

  return items
}

type WindowScan = {
  items: Listing[]
  titles: string[]
  pagesFetched: number
  stoppedReason: SearchResponse['stoppedReason']
  /** 받아 본 글 가운데 가장 오래된 시각. 글이 없으면 null. */
  oldestTimestamp: number | null
}

/** 제목에서 검색을 나눌 말을 고릅니다. 라틴 단어와 한자·가나 2~3글자입니다. */
function titleTokens(title: string) {
  const tokens = new Set<string>()
  for (const word of title.match(/[A-Za-z0-9]{2,}/g) ?? []) {
    tokens.add(word)
  }
  for (const run of title.match(/[\u3040-\u30ff\u3400-\u9fff]{2,}/g) ?? []) {
    tokens.add(run)
    for (const size of [2, 3]) {
      for (let i = 0; i + size <= run.length; i += 1) {
        tokens.add(run.slice(i, i + size))
      }
    }
  }
  return tokens
}

/**
 * 최근 1000건 한도에 막혔을 때 검색을 둘로 나눌 말입니다.
 * 너무 흔하거나 너무 드문 말은 한쪽이 그대로 한도에 걸리므로 피합니다.
 */
function pickSplitToken(titles: string[], query: string) {
  if (titles.length < 8) {
    return ''
  }
  const queryFold = query.toLocaleLowerCase()
  const counts = new Map<string, number>()
  for (const title of titles) {
    for (const token of titleTokens(title)) {
      if (queryFold.includes(token.toLocaleLowerCase())) {
        continue
      }
      counts.set(token, (counts.get(token) ?? 0) + 1)
    }
  }

  let best = ''
  let bestScore = Number.POSITIVE_INFINITY
  for (const [token, count] of counts) {
    const share = count / titles.length
    if (share < 0.12 || share > 0.88) {
      continue
    }
    const score = Math.abs(share - 0.5)
    if (score < bestScore || (score === bestScore && token.length > best.length)) {
      best = token
      bestScore = score
    }
  }
  return best
}

function quoteToken(token: string) {
  return /[\s"|-]/.test(token) ? `"${token.replaceAll('"', '')}"` : token
}

function readResultTotal(html: string) {
  const match = /out of (\d+) results/i.exec(html)
  return match ? Number(match[1]) : null
}

async function scanQueryWindow(
  query: string,
  cutoff: number,
  untilCutoff: number,
  signal?: AbortSignal,
): Promise<WindowScan> {
  const items: Listing[] = []
  const titles: string[] = []
  const seenPages = new Map<number, { items: Listing[]; capped: boolean; total: number | null }>()
  let pagesFetched = 0
  let stoppedReason: SearchResponse['stoppedReason'] = 'no-more'
  let oldestTimestamp: number | null = null

  async function loadPage(page: number) {
    const cached = seenPages.get(page)
    if (cached) {
      return cached
    }
    if (pagesFetched > 0) {
      await sleep(PAGE_DELAY_MS, signal)
    }
    const html = await fetchSearchPage(query, page, signal)
    pagesFetched += 1
    const loaded = {
      items: parseSearchPage(html),
      capped: /out of 1000 results/i.test(html),
      total: readResultTotal(html),
    }
    seenPages.set(page, loaded)
    for (const item of loaded.items) {
      titles.push(item.title)
      oldestTimestamp =
        oldestTimestamp == null
          ? item.timestamp
          : Math.min(oldestTimestamp, item.timestamp)
    }
    return loaded
  }

  function takeWindow(pageItems: Listing[]) {
    let reachedWindow = false
    for (const item of pageItems) {
      // 최신순이라 끝 날짜보다 새로운 글이 먼저 나옵니다. 기간에 들어올 때까지 버립니다.
      if (item.timestamp >= untilCutoff) {
        continue
      }
      if (item.timestamp >= cutoff) {
        items.push(item)
      } else {
        reachedWindow = true
      }
    }
    return reachedWindow
  }

  const first = await loadPage(1)
  if (first.items.length === 0) {
    return {
      items,
      titles,
      pagesFetched,
      stoppedReason: first.capped ? 'page-limit' : 'no-more',
      oldestTimestamp,
    }
  }
  if (takeWindow(first.items)) {
    return { items, titles, pagesFetched, stoppedReason: 'window', oldestTimestamp }
  }
  if (first.items.length < PAGE_SIZE) {
    return {
      items,
      titles,
      pagesFetched,
      stoppedReason: first.capped ? 'page-limit' : 'no-more',
      oldestTimestamp,
    }
  }

  const total = first.total
  const lastPage =
    total && total > 0
      ? Math.min(MAX_PAGES, Math.max(1, Math.ceil(total / PAGE_SIZE)))
      : MAX_PAGES

  // 1페이지가 전부 기간보다 새면, 기간이 시작되는 페이지를 건너뛰어 찾습니다.
  let page = 2
  const firstOldest = first.items[first.items.length - 1]?.timestamp ?? 0
  if (firstOldest >= untilCutoff && lastPage > 2) {
    let low = 2
    let high = lastPage
    let found = lastPage
    while (low <= high) {
      const mid = Math.floor((low + high) / 2)
      const loaded = await loadPage(mid)
      const oldest = loaded.items[loaded.items.length - 1]?.timestamp
      if (loaded.items.length === 0 || oldest == null || oldest >= untilCutoff) {
        low = mid + 1
      } else {
        found = mid
        high = mid - 1
      }
    }
    page = found
  }

  for (; page <= lastPage; page += 1) {
    const loaded = await loadPage(page)
    if (loaded.items.length === 0) {
      stoppedReason = loaded.capped || first.capped ? 'page-limit' : 'no-more'
      break
    }
    if (takeWindow(loaded.items)) {
      stoppedReason = 'window'
      break
    }
    if (loaded.items.length < PAGE_SIZE || page === lastPage) {
      stoppedReason = loaded.capped || first.capped ? 'page-limit' : 'no-more'
      break
    }
  }

  return { items, titles, pagesFetched, stoppedReason, oldestTimestamp }
}

/** 시작일까지 못 내려가고 사이트 1000건 한도에 걸렸으면 더 좁혀 찾아야 합니다. */
function blockedBeforeWindow(scan: WindowScan, cutoff: number) {
  if (scan.stoppedReason !== 'page-limit') {
    return false
  }
  return scan.oldestTimestamp == null || scan.oldestTimestamp >= cutoff
}

const MAX_SPLIT_DEPTH = 5
const MAX_SPLIT_SEARCHES = 18

async function searchWindowMaybeSplit(
  query: string,
  cutoff: number,
  untilCutoff: number,
  signal: AbortSignal | undefined,
  depth: number,
  budget: { left: number },
): Promise<WindowScan> {
  const scan = await scanQueryWindow(query, cutoff, untilCutoff, signal)
  if (!blockedBeforeWindow(scan, cutoff) || depth >= MAX_SPLIT_DEPTH || budget.left < 2) {
    return scan
  }

  const token = pickSplitToken(scan.titles, query)
  if (!token) {
    return scan
  }
  const quoted = quoteToken(token)
  const withToken = `${query} ${quoted}`.trim()
  const withoutToken = `${query} -${quoted}`.trim()
  if (withToken.length > QUERY_MAX || withoutToken.length > QUERY_MAX) {
    return scan
  }

  budget.left -= 2
  await sleep(PAGE_DELAY_MS, signal)
  const included = await searchWindowMaybeSplit(
    withToken,
    cutoff,
    untilCutoff,
    signal,
    depth + 1,
    budget,
  )
  await sleep(PAGE_DELAY_MS, signal)
  const excluded = await searchWindowMaybeSplit(
    withoutToken,
    cutoff,
    untilCutoff,
    signal,
    depth + 1,
    budget,
  )

  const merged = new Map<string, Listing>()
  for (const item of [...scan.items, ...included.items, ...excluded.items]) {
    merged.set(item.id, item)
  }
  const items = [...merged.values()].sort(
    (a, b) => b.timestamp - a.timestamp || Number(b.id) - Number(a.id),
  )
  const blocked =
    blockedBeforeWindow(included, cutoff) || blockedBeforeWindow(excluded, cutoff)
  return {
    items,
    titles: scan.titles,
    pagesFetched: scan.pagesFetched + included.pagesFetched + excluded.pagesFetched,
    stoppedReason: blocked
      ? 'page-limit'
      : included.stoppedReason === 'window' || excluded.stoppedReason === 'window'
        ? 'window'
        : 'no-more',
    oldestTimestamp: scan.oldestTimestamp,
  }
}

async function fetchSearchPage(
  query: string,
  page: number,
  signal?: AbortSignal,
) {
  const url = new URL(SUKEBEI_ORIGIN)
  url.searchParams.set('f', '0')
  url.searchParams.set('c', '0_0')
  url.searchParams.set('q', query)
  url.searchParams.set('s', 'id')
  url.searchParams.set('o', 'desc')
  if (page > 1) {
    url.searchParams.set('p', String(page))
  }

  const response = await outboundFetch(url, {
    headers: {
      Accept: 'text/html,application/xhtml+xml',
      'User-Agent':
        'NyaaLocalSearch/1.0 (personal Vite proxy; sequential public search)',
    },
    signal: AbortSignal.any(
      [signal, AbortSignal.timeout(FETCH_TIMEOUT_MS)].filter(
        (value): value is AbortSignal => Boolean(value),
      ),
    ),
  })

  if (!response.ok) {
    throw new SearchError(
      `sukebei.nyaa.si가 HTTP ${response.status}로 응답했어요.`,
      502,
    )
  }

  return response.text()
}

export async function searchRecentListings(
  rawQuery: string,
  signal?: AbortSignal,
  sinceRaw?: string | null,
  spanRaw?: string | null,
): Promise<SearchResponse> {
  const query = rawQuery.trim()
  if (!query) {
    throw new SearchError('검색어를 입력하세요.', 400)
  }
  if (query.length > QUERY_MAX) {
    throw new SearchError('검색어가 너무 길어요. 200자 이하로 줄여 주세요.', 400)
  }

  const since = resolveSince(sinceRaw)
  const span = resolveSpan(spanRaw)
  const until = untilYmd(since, span)
  const cutoff = sinceCutoffUnix(since)
  // 끝 날짜의 다음 날 0시. 그보다 새로운 글은 아직 기간 앞이라 건너뜁니다.
  const untilCutoff = untilExclusiveUnix(until)
  // 사이트가 검색어마다 최신 1000건만 보여 주므로, 그 한도보다 오래된 날은 검색을 나눠 찾습니다.
  const scan = await searchWindowMaybeSplit(
    query,
    cutoff,
    untilCutoff,
    signal,
    0,
    { left: MAX_SPLIT_SEARCHES },
  )

  return {
    query,
    since,
    until,
    span,
    pagesFetched: scan.pagesFetched,
    itemCount: scan.items.length,
    items: scan.items,
    stoppedReason: scan.stoppedReason,
  }
}
