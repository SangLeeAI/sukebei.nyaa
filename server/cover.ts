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
 * JavBus는 품번이 곧 작품 주소입니다. 예: https://www.javbus.com/FNS-257
 * 검색 페이지를 거치지 않아서, JavDB처럼 몇 번 보면 검색이 막히지 않습니다.
 * 연령 확인 쿠키만 붙이면 됩니다.
 *
 * - 품번 하나당 작품 페이지는 한 번만 봅니다. 결과(없다는 것까지)는 디스크에 남깁니다.
 * - 같은 품번을 동시에 찾으면 하나의 요청으로 합칩니다.
 * - 요청 사이에 짧은 간격을 둡니다.
 */

const JAVBUS_ORIGIN = 'https://www.javbus.com'
const USER_AGENT =
  'Mozilla/5.0 (X11; Linux x86_64) AppleWebKit/537.36 (KHTML, like Gecko) Chrome/120.0.0.0 Safari/537.36'
/** 연령 확인을 통과한 것으로 보는 쿠키. 로그인 계정은 쓰지 않습니다. */
const JAVBUS_COOKIE = 'age=verified; dv=1; existmag=all'
const FETCH_TIMEOUT_MS = 12_000
const IMAGE_TIMEOUT_MS = 20_000
/** 작품 페이지 요청 사이의 최소 간격. */
const REQUEST_GAP_MS = 400
/** 표지 그림 최대 크기. 이보다 크면 받지 않습니다. */
const IMAGE_MAX_BYTES = 8 * 1024 * 1024
const CACHE_SOURCE = 'javbus'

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

/** JavBus가 연령 확인 페이지로 보냈습니다. */
class SearchBlocked extends Error {
  constructor() {
    super('JavBus가 잠시 표지 조회를 막았어요.')
    this.name = 'SearchBlocked'
  }
}

let lastRequestAt = 0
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
      // 예전 JavDB에서 "없다"고 적어 둔 기록은 JavBus에서 다시 찾습니다.
      if (row.source !== CACHE_SOURCE) {
        return null
      }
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
  writeFileSync(
    metaFile(code),
    JSON.stringify({ code, status, source: CACHE_SOURCE, at: Date.now() }),
  )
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

/** 직전 요청과 최소 간격을 둡니다. */
async function waitTurn(signal?: AbortSignal) {
  const wait = REQUEST_GAP_MS - (Date.now() - lastRequestAt)
  if (wait > 0) {
    await sleep(wait, signal)
  }
  lastRequestAt = Date.now()
}

function absoluteCoverUrl(raw: string) {
  const trimmed = raw.trim()
  if (!trimmed) {
    return ''
  }
  try {
    return new URL(trimmed, JAVBUS_ORIGIN).toString()
  } catch {
    return ''
  }
}

function isJavbusCoverUrl(url: string) {
  return /^https:\/\/www\.javbus\.com\/(?:pics|imgs)\/cover\/[a-z0-9]+_b\.(?:jpe?g|png|webp)$/i.test(
    url,
  )
}

type CoverHit = { coverUrl: string }

/**
 * JavBus 작품 페이지에서 표지 주소를 찾습니다.
 * 페이지의 품번이 요청한 품번과 같을 때만 씁니다.
 */
async function lookupJavbus(
  code: string,
  signal?: AbortSignal,
): Promise<CoverHit | null> {
  await waitTurn(signal)
  const response = await outboundFetch(
    `${JAVBUS_ORIGIN}/${encodeURIComponent(code)}`,
    {
      headers: {
        'User-Agent': USER_AGENT,
        Accept: 'text/html,application/xhtml+xml',
        Cookie: JAVBUS_COOKIE,
      },
      redirect: 'manual',
      signal: withTimeout(signal, FETCH_TIMEOUT_MS),
    },
  )
  const location = response.headers.get('location') ?? ''
  if (response.status === 404) {
    await response.body?.cancel()
    return null
  }
  if (
    response.status === 302 ||
    response.status === 401 ||
    response.status === 403 ||
    response.status === 429
  ) {
    await response.body?.cancel()
    if (/driver-verify|challenge|cdn-cgi/i.test(location) || response.status !== 302) {
      throw new SearchBlocked()
    }
    throw new Error(`JavBus가 다른 곳으로 보냈어요. (${location})`)
  }
  if (!response.ok) {
    await response.body?.cancel()
    throw new Error(`JavBus HTTP ${response.status}`)
  }

  const html = await response.text()
  if (/driver-verify|Age Verification JavBus/i.test(html)) {
    throw new SearchBlocked()
  }

  const root = parse(html)
  const wanted = code.toUpperCase()
  let found = ''
  for (const row of root.querySelectorAll('.info p')) {
    const label = row.querySelector('.header')?.text.trim() ?? ''
    if (label === '識別碼:' || label === '品番:' || label === 'ID:') {
      found = row.querySelector('span:not(.header)')?.text.trim().toUpperCase() ?? ''
      break
    }
  }
  // 주소의 품번과 페이지 품번이 다르면 다른 작품일 수 있어 쓰지 않습니다.
  if (found !== wanted) {
    return null
  }

  const href =
    root.querySelector('a.bigImage')?.getAttribute('href') ??
    root.querySelector('a.bigImage img')?.getAttribute('src') ??
    ''
  const coverUrl = absoluteCoverUrl(href)
  return isJavbusCoverUrl(coverUrl) ? { coverUrl } : null
}

/** 표지 그림을 받아 디스크에 저장합니다. */
async function downloadCover(
  code: string,
  coverUrl: string,
  signal?: AbortSignal,
) {
  const response = await outboundFetch(coverUrl, {
    headers: {
      'User-Agent': USER_AGENT,
      Accept: 'image/jpeg,image/webp,image/png',
      Referer: `${JAVBUS_ORIGIN}/`,
    },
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
 * - missing: JavBus에 그 품번이 없습니다. (기록되어 다시 찾지 않습니다)
 * - unavailable: 지금은 찾을 수 없습니다.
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
      const hit = await lookupJavbus(code, signal)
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
      if (!(cause instanceof SearchBlocked)) {
        console.error(`[cover] ${code} 표지를 찾지 못했어요.`, cause)
        return { status: 'unavailable', reason: 'error' } as CoverResult
      }
      console.warn(`[cover] ${code} — JavBus가 표지 조회를 막았어요.`)
      return { status: 'unavailable', reason: 'blocked' } as CoverResult
    } finally {
      inFlight.delete(code)
    }
  })()

  inFlight.set(code, task)
  return task
}

/** 디스크에만 있는 결과를 봅니다. JavBus에는 요청하지 않습니다. */
export function lookupCachedCover(code: string): CoverResult | null {
  return readCached(code)
}
