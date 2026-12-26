import {
  mkdirSync,
  readFileSync,
  renameSync,
  rmSync,
  writeFileSync,
} from 'node:fs'
import path from 'node:path'
import { parse } from 'node-html-parser'
import { outboundFetch } from './outbound.ts'

/**
 * 품번으로 표지 그림을 찾아 서버에 저장해 둡니다.
 *
 * JavDB는 같은 곳에서 검색을 많이 하면 곧바로 검색을 막습니다(로그인 페이지로 보냄).
 * 그래서 이 모듈은 요청을 최소한으로 줄입니다.
 * - 품번 하나당 JavDB 검색은 한 번만 합니다. 결과(없다는 것까지)는 디스크에 남깁니다.
 * - 같은 품번을 동시에 찾으면 하나의 요청으로 합칩니다.
 * - 요청 사이에 간격을 둡니다.
 * - 막히면 잠시 동안 JavDB를 부르지 않습니다.
 */

const JAVDB_ORIGIN = 'https://javdb.com'
const USER_AGENT =
  'Mozilla/5.0 (X11; Linux x86_64) AppleWebKit/537.36 (KHTML, like Gecko) Chrome/120.0.0.0 Safari/537.36'
const FETCH_TIMEOUT_MS = 12_000
const IMAGE_TIMEOUT_MS = 20_000
/** JavDB 요청 사이의 최소 간격. */
const REQUEST_GAP_MS = 2_500
/** 검색이 막혔을 때 JavDB를 쉬는 시간. */
const BLOCKED_COOLDOWN_MS = 10 * 60_000
/** 표지 그림 최대 크기. 이보다 크면 받지 않습니다. */
const IMAGE_MAX_BYTES = 8 * 1024 * 1024

const CACHE_DIR = path.join(import.meta.dirname, '..', 'data', 'covers')

export type CoverResult =
  | { status: 'found'; file: string }
  | { status: 'missing' }
  | { status: 'unavailable'; reason: CoverUnavailableReason }

/** 지금 찾을 수 없는 이유. 화면 안내 문구가 이것을 따라 달라집니다. */
export type CoverUnavailableReason = 'blocked' | 'error'

/** 품번 → 디스크에 둘 파일 이름. 품번 글자만 쓰므로 경로를 벗어날 수 없습니다. */
function cacheFile(code: string) {
  return path.join(CACHE_DIR, `${code}.jpg`)
}

/** 품번별 찾기 결과를 적어 두는 파일. (찾았다/없다) */
function metaFile(code: string) {
  return path.join(CACHE_DIR, `${code}.json`)
}

/** JavDB가 로그인 페이지로 보내 검색을 거부했습니다. */
class SearchBlocked extends Error {
  constructor() {
    super('JavDB가 잠시 검색을 막았어요.')
    this.name = 'SearchBlocked'
  }
}

let lastRequestAt = 0
let blockedUntil = 0
/** 진행 중인 찾기. 같은 품번이 동시에 오면 이것에 합칩니다. */
const inFlight = new Map<string, Promise<CoverResult>>()

function ensureCacheDir() {
  mkdirSync(CACHE_DIR, { recursive: true })
}

/** 디스크에 이미 있는 결과가 있으면 돌려줍니다. 없으면 null입니다. */
function readCached(code: string): CoverResult | null {
  try {
    const parsed: unknown = JSON.parse(readFileSync(metaFile(code), 'utf8'))
    if (!parsed || typeof parsed !== 'object') {
      return null
    }
    const row = parsed as Record<string, unknown>
    if (row.status === 'missing') {
      return { status: 'missing' }
    }
    if (row.status === 'found') {
      // 그림 파일이 지워졌을 수 있으니 실제로 있는지 확인합니다.
      try {
        readFileSync(cacheFile(code))
        return { status: 'found', file: cacheFile(code) }
      } catch {
        return null
      }
    }
  } catch {
    // 기록 파일이 없으면 처음 찾는 품번입니다.
  }
  return null
}

function writeMeta(code: string, status: 'found' | 'missing') {
  ensureCacheDir()
  writeFileSync(metaFile(code), JSON.stringify({ code, status, at: Date.now() }))
}

function sleep(ms: number, signal?: AbortSignal) {
  return new Promise<void>((resolve, reject) => {
    if (signal?.aborted) {
      reject(new DOMException('Aborted', 'AbortError'))
      return
    }
    const timer = setTimeout(resolve, ms)
    signal?.addEventListener(
      'abort',
      () => {
        clearTimeout(timer)
        reject(new DOMException('Aborted', 'AbortError'))
      },
      { once: true },
    )
  })
}

function withTimeout(signal: AbortSignal | undefined, ms: number) {
  const timeout = AbortSignal.timeout(ms)
  return signal ? AbortSignal.any([signal, timeout]) : timeout
}

/** JavDB가 검색을 막는 동안은 true입니다. */
export function isJavdbBlocked() {
  return Date.now() < blockedUntil
}

/** 직전 요청과 최소 간격을 두고, 막힌 동안에는 요청하지 않습니다. */
async function waitTurn(signal?: AbortSignal) {
  if (isJavdbBlocked()) {
    throw new SearchBlocked()
  }
  const wait = REQUEST_GAP_MS - (Date.now() - lastRequestAt)
  if (wait > 0) {
    await sleep(wait, signal)
  }
  lastRequestAt = Date.now()
}

function markBlocked() {
  blockedUntil = Date.now() + BLOCKED_COOLDOWN_MS
}

/** JavDB 세션 쿠키. 검색은 이것이 없으면 로그인 페이지로 보냅니다. */
let sessionCookie = ''

/** JavDB 홈에서 세션 쿠키를 받아 둡니다. 이미 있으면 그대로 씁니다. */
async function ensureSession(signal?: AbortSignal) {
  if (sessionCookie) {
    return
  }
  await waitTurn(signal)
  const response = await outboundFetch(`${JAVDB_ORIGIN}/`, {
    headers: { 'User-Agent': USER_AGENT, Accept: 'text/html' },
    redirect: 'manual',
    signal: withTimeout(signal, FETCH_TIMEOUT_MS),
  })
  const cookies = typeof response.headers.getSetCookie === 'function'
    ? response.headers.getSetCookie()
    : []
  await response.body?.cancel()
  const names = cookies.map((cookie) => cookie.split(';')[0])
  sessionCookie = names.join('; ')
  if (!names.some((cookie) => cookie.startsWith('_jdb_session='))) {
    sessionCookie = ''
    throw new Error('JavDB 세션을 받지 못했어요.')
  }
}

/** 응답이 쿠키를 갱신하면 따라갑니다. */
function absorbCookies(response: Response) {
  const cookies =
    typeof response.headers.getSetCookie === 'function'
      ? response.headers.getSetCookie()
      : []
  if (cookies.length === 0) {
    return
  }
  const jar = new Map(
    sessionCookie.split('; ').filter(Boolean).map((cookie) => {
      const index = cookie.indexOf('=')
      return [cookie.slice(0, index), cookie]
    }),
  )
  for (const cookie of cookies) {
    const pair = cookie.split(';')[0]
    const name = pair.slice(0, pair.indexOf('='))
    // 빈 값이거나 바로 만료하라고 한 쿠키는 지웁니다.
    const expired =
      pair.endsWith('=') ||
      /;\s*max-age=0\b/i.test(cookie) ||
      /;\s*expires=\w{3},\s*0?1 jan 1970/i.test(cookie)
    if (expired) {
      jar.delete(name)
    } else {
      jar.set(name, pair)
    }
  }
  sessionCookie = [...jar.values()].join('; ')
}

type JavdbHit = { coverUrl: string }

/** JavDB에서 품번을 검색해, 품번이 정확히 같은 작품 하나의 표지 주소를 찾습니다. */
async function searchJavdb(
  code: string,
  signal?: AbortSignal,
): Promise<JavdbHit | null> {
  await ensureSession(signal)
  await waitTurn(signal)
  const url = `${JAVDB_ORIGIN}/search?q=${encodeURIComponent(code)}&f=all`
  const response = await outboundFetch(url, {
    headers: {
      'User-Agent': USER_AGENT,
      Accept: 'text/html,application/xhtml+xml',
      Cookie: sessionCookie,
    },
    redirect: 'manual',
    signal: withTimeout(signal, FETCH_TIMEOUT_MS),
  })
  absorbCookies(response)
  // 로그인 페이지로 보내면 검색을 막은 것입니다. 잠시 쉬어야 합니다.
  const location = response.headers.get('location') ?? ''
  if (
    response.status === 302 ||
    response.status === 401 ||
    response.status === 403 ||
    response.status === 429
  ) {
    await response.body?.cancel()
    if (response.status === 302 && !/\/login\b/.test(location)) {
      throw new Error(`JavDB가 다른 곳으로 보냈어요. (${location})`)
    }
    markBlocked()
    throw new SearchBlocked()
  }
  if (!response.ok) {
    await response.body?.cancel()
    throw new Error(`JavDB HTTP ${response.status}`)
  }

  const root = parse(await response.text())
  const wanted = code.toUpperCase()
  for (const item of root.querySelectorAll('.movie-list .item')) {
    const found = item
      .querySelector('.video-title strong')
      ?.text.trim()
      .toUpperCase()
    // 흐릿한 검색이라 다른 작품이 섞여 옵니다. 품번이 정확히 같은 것만 씁니다.
    if (found !== wanted) {
      continue
    }
    const image = item.querySelector('img')
    const coverUrl =
      image?.getAttribute('data-src') ?? image?.getAttribute('src') ?? ''
    return /^https:\/\/[a-z0-9.-]*jdbstatic\.com\/covers\//i.test(coverUrl)
      ? { coverUrl }
      : null
  }
  return null
}

/** 표지 그림을 받아 디스크에 저장합니다. */
async function downloadCover(
  code: string,
  coverUrl: string,
  signal?: AbortSignal,
) {
  const response = await outboundFetch(coverUrl, {
    headers: { 'User-Agent': USER_AGENT, Accept: 'image/jpeg,image/webp,image/png' },
    signal: withTimeout(signal, IMAGE_TIMEOUT_MS),
  })
  if (!response.ok) {
    throw new Error(`표지 HTTP ${response.status}`)
  }
  const type = response.headers.get('content-type') ?? ''
  if (!/^image\/(jpeg|png|webp)\b/i.test(type)) {
    throw new Error(`표지가 그림이 아니에요. (${type || '형식 없음'})`)
  }
  const declared = Number(response.headers.get('content-length') ?? '0')
  if (declared > IMAGE_MAX_BYTES) {
    throw new Error('표지가 너무 커요.')
  }
  const data = new Uint8Array(await response.arrayBuffer())
  if (data.byteLength === 0 || data.byteLength > IMAGE_MAX_BYTES) {
    throw new Error('표지가 너무 커요.')
  }

  ensureCacheDir()
  const temporary = `${cacheFile(code)}.${process.pid}.tmp`
  try {
    writeFileSync(temporary, data)
    renameSync(temporary, cacheFile(code))
  } catch (cause) {
    rmSync(temporary, { force: true })
    throw cause
  }
}

/**
 * 품번의 표지를 찾습니다. 이미 찾은 품번은 디스크에서 바로 읽습니다.
 * - found: 표지가 있습니다.
 * - missing: JavDB에 그 품번이 없습니다. (기록되어 다시 찾지 않습니다)
 * - unavailable: 지금은 찾을 수 없습니다 (JavDB가 검색을 막는 중).
 */
export function findCover(
  code: string,
  signal?: AbortSignal,
): Promise<CoverResult> {
  const cached = readCached(code)
  if (cached) {
    return Promise.resolve(cached)
  }

  const running = inFlight.get(code)
  if (running) {
    return running
  }

  const task = (async () => {
    try {
      const hit = await searchJavdb(code, signal)
      if (signal?.aborted) {
        return { status: 'unavailable', reason: 'error' } as CoverResult
      }
      if (!hit) {
        writeMeta(code, 'missing')
        return { status: 'missing' } as CoverResult
      }
      await downloadCover(code, hit.coverUrl, signal)
      writeMeta(code, 'found')
      return { status: 'found', file: cacheFile(code) } as CoverResult
    } catch (cause) {
      if (signal?.aborted) {
        return { status: 'unavailable', reason: 'error' } as CoverResult
      }
      // 막혔거나 네트워크가 안 되면 "없다"고 기록하지 않습니다. 다음에 다시 찾습니다.
      // 다만 조용히 넘기면 코드 오류까지 "표지 없음"으로 보이므로 로그에는 남깁니다.
      if (!(cause instanceof SearchBlocked)) {
        console.error(`[cover] ${code} 표지를 찾지 못했어요.`, cause)
        return { status: 'unavailable', reason: 'error' } as CoverResult
      }
      console.warn(
        `[cover] ${code} — JavDB가 검색을 막아 ${Math.round(BLOCKED_COOLDOWN_MS / 60_000)}분 동안 쉽니다.`,
      )
      return { status: 'unavailable', reason: 'blocked' } as CoverResult
    } finally {
      inFlight.delete(code)
    }
  })()

  inFlight.set(code, task)
  return task
}

/** 디스크에만 있는 결과를 봅니다. JavDB에는 요청하지 않습니다. */
export function lookupCachedCover(code: string): CoverResult | null {
  return readCached(code)
}
