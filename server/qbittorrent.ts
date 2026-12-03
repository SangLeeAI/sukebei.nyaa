import fs from 'node:fs'
import path from 'node:path'
import { SearchError } from './sukebei-search.ts'

type QbitSession = {
  origin: string
  sid: string
}

type QbitTarget = {
  /** 클라이언트가 대상을 고를 때 쓰는 고유한 이름 */
  id: string
  /** 화면에 보이는 이름 */
  label: string
  origin: string
  username: string
  password: string
}

const DEFAULT_LOCAL = ['http://127.0.0.1:8080', 'http://127.0.0.1:8081']
const TIMEOUT_MS = 15_000

const sessions = new Map<string, QbitSession>()

function defaultUser() {
  return process.env.QBITTORRENT_USER?.trim() || 'admin'
}

function defaultPassword() {
  return (
    process.env.QBITTORRENT_PASSWORD ??
    process.env.QBITTORRENT_PASS ??
    'adminadmin'
  )
}

/**
 * QBITTORRENT_HOSTS 또는 QBITTORRENT_URL에 든 주소로 대상 목록을 만듭니다.
 * - 쉼표·줄바꿈으로 구분: `host1=http://192.168.0.10:8080, host2=http://192.168.0.11:8080`
 * - `이름=` 을 빼면 호스트명이 이름이 됩니다.
 * - `http://user:pass@host:port` 로 그 호스트만의 계정을 쓸 수 있습니다.
 * - 아무것도 없으면 로컬 8080·8081을 씁니다.
 */
export function listQbittorrentTargets(): QbitTarget[] {
  // QBITTORRENT_URL을 먼저 둡니다. 기존 방식으로 쓰던 대상이 기본 선택이 되도록요.
  const raw = [
    process.env.QBITTORRENT_URL ?? '',
    process.env.QBITTORRENT_HOSTS ?? '',
  ]
    .flatMap((value) => value.split(/[\n,]+/))
    .map((value) => value.trim())
    .filter(Boolean)

  const targets: QbitTarget[] = []
  const seenOrigins = new Set<string>()
  const usedIds = new Set<string>()

  const push = (label: string, parsed: URL) => {
    if (seenOrigins.has(parsed.origin)) {
      return
    }
    seenOrigins.add(parsed.origin)
    const base = label || parsed.host || parsed.origin
    let id = base
    let index = 2
    while (usedIds.has(id)) {
      id = `${base} (${index})`
      index += 1
    }
    usedIds.add(id)
    const ownUser = decodeURIComponent(parsed.username)
    const ownPassword = decodeURIComponent(parsed.password)
    targets.push({
      id,
      label: base,
      origin: parsed.origin,
      username: ownUser || defaultUser(),
      password: ownPassword || defaultPassword(),
    })
  }

  for (const entry of raw) {
    // `이름=http://...` 형식. 이름에는 공백이 있어도 되고 `=`는 안 됩니다. 이름이 비면 호스트가 이름이 됩니다.
    const match = /^([^=]*?)\s*=\s*(https?:\/\/.+)$/i.exec(entry)
    const labelPart = match ? match[1].trim() : ''
    const urlPart = match ? match[2].trim() : entry
    let parsed: URL
    try {
      parsed = new URL(urlPart)
    } catch {
      continue
    }
    if (parsed.protocol !== 'http:' && parsed.protocol !== 'https:') {
      continue
    }
    push(labelPart, parsed)
  }

  if (targets.length === 0) {
    for (const origin of DEFAULT_LOCAL) {
      push('', new URL(origin))
    }
  }
  return targets
}

function findTarget(id: string | null | undefined) {
  const targets = listQbittorrentTargets()
  if (!id) {
    return targets[0]
  }
  // id는 설정에 든 대상 이름이어야 하며, 없는 값이면 거절합니다.
  return targets.find((target) => target.id === id) ?? null
}

function takeSid(response: Response) {
  const cookies =
    typeof response.headers.getSetCookie === 'function'
      ? response.headers.getSetCookie()
      : []
  const fallback = response.headers.get('set-cookie')
  const list = cookies.length > 0 ? cookies : fallback ? [fallback] : []
  for (const cookie of list) {
    const match = /(?:^|;\s*)SID=([^;]+)/.exec(cookie)
    if (match) {
      return match[1]
    }
  }
  return ''
}

async function qbitRequest(
  origin: string,
  pathname: string,
  { sid, ...init }: RequestInit & { sid?: string } = {},
  signal?: AbortSignal,
) {
  const headers = new Headers(init.headers)
  headers.set('Referer', `${origin}/`)
  headers.set('Origin', origin)
  if (sid) {
    headers.set('Cookie', `SID=${sid}`)
  }
  // 요청마다 시간 제한을 걸고, 호출자가 취소하면 함께 끊깁니다.
  const timeout = AbortSignal.timeout(TIMEOUT_MS)
  return fetch(`${origin}${pathname}`, {
    ...init,
    signal: signal ? AbortSignal.any([signal, timeout]) : timeout,
    headers,
  })
}

async function login(target: QbitTarget, signal?: AbortSignal) {
  const body = new URLSearchParams({
    username: target.username,
    password: target.password,
  })
  let response: Response
  try {
    response = await qbitRequest(
      target.origin,
      '/api/v2/auth/login',
      {
        method: 'POST',
        headers: { 'Content-Type': 'application/x-www-form-urlencoded' },
        body,
      },
      signal,
    )
  } catch {
    throw unreachable(target)
  }
  const sid = takeSid(response)
  const text = (await response.text()).trim()
  if (!response.ok || (text && text !== 'Ok.' && !sid)) {
    throw new SearchError(
      `${target.label} Web UI 로그인에 실패했어요. 사용자 이름과 비밀번호를 확인해 주세요.`,
      502,
    )
  }
  return sid
}

async function fetchVersion(
  target: QbitTarget,
  sid?: string,
  signal?: AbortSignal,
) {
  let response: Response
  try {
    response = await qbitRequest(target.origin, '/api/v2/app/version', {
      sid,
    }, signal)
  } catch {
    throw unreachable(target)
  }
  if (!response.ok) {
    throw new SearchError(`HTTP ${response.status}`, response.status)
  }
  const text = (await response.text()).trim()
  // 인증 우회가 켜진 로컬 Web UI는 SID 없이도 버전을 주므로 빈 SID로 진행합니다.
  return { sid: takeSid(response) || sid || '', version: text }
}

export async function connectQbittorrent(
  targetId?: string | null,
  signal?: AbortSignal,
) {
  const target = findTarget(targetId)
  if (!target) {
    throw new SearchError('qBittorrent 대상을 찾을 수 없어요.', 400)
  }

  const cached = sessions.get(target.origin)
  if (cached) {
    try {
      const alive = await fetchVersion(target, cached.sid, signal)
      const next = { origin: target.origin, sid: alive.sid || cached.sid }
      sessions.set(target.origin, next)
      return { target, session: next }
    } catch {
      sessions.delete(target.origin)
    }
  }

  // 1) 로그인 없이 되는지(로컬 인증 우회) 먼저 보고 2) 안 되면 로그인합니다.
  try {
    const open = await fetchVersion(target, undefined, signal)
    const session = { origin: target.origin, sid: open.sid }
    sessions.set(target.origin, session)
    return { target, session }
  } catch (cause) {
    // 401·403은 로그인이 필요하다는 뜻이므로 아래서 로그인합니다. 그 외는 그대로 던집니다.
    if (
      !(cause instanceof SearchError) ||
      (cause.status !== 401 && cause.status !== 403)
    ) {
      throw cause
    }
  }

  const sid = await login(target, signal)
  if (!sid) {
    throw new SearchError(
      `${target.label} 로그인 응답에 SID가 없어요. Web UI 설정을 확인해 주세요.`,
      502,
    )
  }
  const session = { origin: target.origin, sid }
  sessions.set(target.origin, session)
  return { target, session }
}

function unreachable(target: QbitTarget) {
  return new SearchError(
    `${target.label}(${target.origin})에 연결하지 못했어요. 주소·포트·방화벽을 확인해 주세요.`,
    502,
  )
}

function buildForm(files: { name: string; data: Buffer }[]) {
  const form = new FormData()
  for (const file of files) {
    form.append(
      'torrents',
      new File([file.data], file.name, {
        type: 'application/x-bittorrent',
      }),
    )
  }
  return form
}

/** 네트워크 실패면 response가 null입니다. */
async function postTorrents(
  target: QbitTarget,
  sid: string,
  form: FormData,
  signal?: AbortSignal,
) {
  try {
    const response = await qbitRequest(
      target.origin,
      '/api/v2/torrents/add',
      { method: 'POST', body: form, sid },
      signal,
    )
    return { response, text: (await response.text()).trim() }
  } catch {
    return { response: null, text: '' }
  }
}

export async function addTorrentFilesToQbittorrent(
  filePaths: string[],
  targetId?: string | null,
  signal?: AbortSignal,
) {
  if (filePaths.length === 0) {
    throw new SearchError('추가할 토렌트 파일이 없어요.', 400)
  }

  const files = filePaths.map((filePath) => {
    const resolved = path.resolve(filePath)
    if (!resolved.endsWith('.torrent') || !fs.existsSync(resolved)) {
      throw new SearchError(`토렌트 파일이 없어요: ${filePath}`, 404)
    }
    const data = fs.readFileSync(resolved)
    if (data[0] !== 0x64) {
      throw new SearchError(`토렌트 파일이 아니에요: ${filePath}`, 400)
    }
    return { name: path.basename(resolved), data }
  })

  let { target, session } = await connectQbittorrent(targetId, signal)
  let result = await postTorrents(target, session.sid, buildForm(files), signal)
  // 세션이 풀렸으면(401·403) 다시 로그인해서 한 번만 재시도합니다.
  if (
    result.response &&
    (result.response.status === 401 || result.response.status === 403)
  ) {
    sessions.delete(target.origin)
    ;({ target, session } = await connectQbittorrent(targetId, signal))
    result = await postTorrents(target, session.sid, buildForm(files), signal)
  }

  if (!result.response) {
    sessions.delete(target.origin)
    throw unreachable(target)
  }
  const { response, text } = result
  if (!response.ok || (text && text !== 'Ok.')) {
    sessions.delete(target.origin)
    // qBittorrent는 이미 들어 있는 토렌트를 다시 보내면 "Fails."를 돌려줍니다.
    if (response.ok && text === 'Fails.') {
      throw new SearchError(
        `${target.label}에 이미 들어 있거나 추가할 수 없는 토렌트예요.`,
        409,
      )
    }
    throw new SearchError(
      text
        ? `qBittorrent(${target.label})가 토렌트를 받지 않았어요. (${text})`
        : `qBittorrent(${target.label})가 HTTP ${response.status}로 거절했어요.`,
      502,
    )
  }
  return {
    origin: target.origin,
    target: { id: target.id, label: target.label, origin: target.origin },
    added: files.length,
  }
}

/** 대상마다 연결되는지 확인합니다. 실제 추가에는 쓰지 않습니다. */
export async function probeQbittorrentTargets(signal?: AbortSignal) {
  const result = []
  for (const target of listQbittorrentTargets()) {
    let version = ''
    let error = ''
    try {
      if (signal?.aborted) {
        throw signal.reason
      }
      const { session } = await connectQbittorrent(target.id, signal)
      const checked = await fetchVersion(target, session.sid, signal)
      version = checked.version
    } catch (cause) {
      error =
        cause instanceof Error ? cause.message : '연결하지 못했어요.'
    }
    result.push({
      id: target.id,
      label: target.label,
      origin: target.origin,
      version,
      error,
    })
  }
  return result
}
