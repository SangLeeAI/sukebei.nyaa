import fs from 'node:fs'
import path from 'node:path'
import { SearchError } from './sukebei-search.ts'
import {
  findTarget,
  listQbittorrentTargets,
  publicTarget,
  type QbitTarget,
} from './qbittorrent-targets.ts'

type QbitSession = {
  origin: string
  sid: string
}

const TIMEOUT_MS = 15_000

/** origin → 로그인 세션. 대상을 지우거나 고치면 버려야 합니다. */
const sessions = new Map<string, QbitSession>()

/** 대상을 고치거나 지운 뒤 호출합니다. 그 대상의 로그인 세션을 버립니다. */
export function forgetQbittorrentSession(origin: string) {
  sessions.delete(origin)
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
    // 비밀번호는 보내지 않습니다. 화면은 id·이름·주소와 어디서 왔는지만 봅니다.
    result.push({
      ...publicTarget(target),
      version,
      error,
    })
  }
  return result
}
