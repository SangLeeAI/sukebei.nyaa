import {
  mkdirSync,
  readFileSync,
  renameSync,
  writeFileSync,
} from 'node:fs'
import path from 'node:path'
import { SearchError } from './sukebei-search.ts'

export type QbitTarget = {
  /** 클라이언트가 대상을 고를 때 쓰는 고유한 이름 */
  id: string
  /** 화면에 보이는 이름 */
  label: string
  origin: string
  username: string
  password: string
  /** 환경 변수에서 온 대상은 화면에서 고치거나 지울 수 없습니다. */
  source: 'env' | 'manual'
}

/** 화면에서 추가·수정할 때 받는 값입니다. */
export type TargetInput = {
  label: string
  origin: string
  username: string
  /** 수정 때 빈 문자열이면 저장된 비밀번호를 그대로 둡니다. */
  password: string
}

const CONFIG_PATH = path.join(
  import.meta.dirname,
  '..',
  'data',
  'qbittorrent-targets.json',
)

/** 환경 변수 대상에 화면에서 넣은 계정. 주소·이름은 바꾸지 않습니다. */
const CREDENTIALS_PATH = path.join(
  import.meta.dirname,
  '..',
  'data',
  'qbittorrent-credentials.json',
)

const DEFAULT_LOCAL = ['http://127.0.0.1:8080', 'http://127.0.0.1:8081']
const LABEL_MAX = 60
const URL_MAX = 2048
const TARGET_MAX = 50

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
export function envTargets(): QbitTarget[] {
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
      source: 'env',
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

type StoredTarget = {
  id: string
  label: string
  origin: string
  username: string
  password: string
}

function readStoredTargets(): StoredTarget[] {
  let parsed: unknown
  try {
    parsed = JSON.parse(readFileSync(CONFIG_PATH, 'utf8'))
  } catch {
    return []
  }
  if (!parsed || typeof parsed !== 'object' || !('targets' in parsed)) {
    return []
  }
  const raw = (parsed as { targets: unknown }).targets
  if (!Array.isArray(raw)) {
    return []
  }
  const rows: StoredTarget[] = []
  for (const entry of raw) {
    if (!entry || typeof entry !== 'object') {
      continue
    }
    const row = entry as Record<string, unknown>
    if (
      typeof row.id !== 'string' ||
      !row.id ||
      typeof row.label !== 'string' ||
      !row.label.trim() ||
      typeof row.origin !== 'string' ||
      typeof row.username !== 'string' ||
      typeof row.password !== 'string'
    ) {
      continue
    }
    const url = parseTargetUrl(row.origin)
    if (!url) {
      continue
    }
    rows.push({
      id: row.id,
      label: row.label.trim(),
      origin: url.origin,
      username: row.username,
      password: row.password,
    })
  }
  return rows
}

function writeStoredTargets(targets: StoredTarget[]) {
  mkdirSync(path.dirname(CONFIG_PATH), { recursive: true, mode: 0o700 })
  // 비밀번호가 들어 있으니 소유자만 읽을 수 있게 저장합니다.
  // 임시 파일을 0600으로 만들어 옮기면 이미 있는 파일의 옛 권한도 함께 사라집니다.
  const temporary = `${CONFIG_PATH}.${process.pid}.tmp`
  try {
    writeFileSync(temporary, JSON.stringify({ targets }, null, 2) + '\n', {
      mode: 0o600,
    })
    renameSync(temporary, CONFIG_PATH)
  } catch (cause) {
    throw new SearchError(
      cause instanceof Error
        ? `qBittorrent 대상을 저장하지 못했어요. ${cause.message}`
        : 'qBittorrent 대상을 저장하지 못했어요.',
      500,
    )
  }
}

/** `192.168.0.5:8080` 처럼 스킴을 빼고 적은 주소에 http://를 붙여 줍니다. */
export function parseTargetUrl(raw: string): URL | null {
  const trimmed = raw.trim()
  if (!trimmed || trimmed.length > URL_MAX) {
    return null
  }
  const withScheme = /^[a-z][a-z0-9+.-]*:\/\//i.test(trimmed)
    ? trimmed
    : `http://${trimmed}`
  let parsed: URL
  try {
    parsed = new URL(withScheme)
  } catch {
    return null
  }
  if (parsed.protocol !== 'http:' && parsed.protocol !== 'https:') {
    return null
  }
  return parsed
}

/** 화면에서 추가한 대상. 파일이 없으면 빈 목록입니다. */
export function manualTargets(): QbitTarget[] {
  return readStoredTargets().map((row) => ({ ...row, source: 'manual' }))
}

type CredentialOverride = {
  username: string
  password: string
}

function readCredentialOverrides(): Record<string, CredentialOverride> {
  try {
    const parsed: unknown = JSON.parse(readFileSync(CREDENTIALS_PATH, 'utf8'))
    if (!parsed || typeof parsed !== 'object' || !('byId' in parsed)) {
      return {}
    }
    const raw = (parsed as { byId: unknown }).byId
    if (!raw || typeof raw !== 'object') {
      return {}
    }
    const rows: Record<string, CredentialOverride> = {}
    for (const [id, value] of Object.entries(raw as Record<string, unknown>)) {
      if (!value || typeof value !== 'object') {
        continue
      }
      const row = value as Record<string, unknown>
      if (typeof row.username !== 'string' || typeof row.password !== 'string') {
        continue
      }
      rows[id] = { username: row.username, password: row.password }
    }
    return rows
  } catch {
    return {}
  }
}

function writeCredentialOverrides(byId: Record<string, CredentialOverride>) {
  mkdirSync(path.dirname(CREDENTIALS_PATH), { recursive: true, mode: 0o700 })
  const temporary = `${CREDENTIALS_PATH}.${process.pid}.tmp`
  writeFileSync(temporary, JSON.stringify({ byId }, null, 2) + '\n', {
    mode: 0o600,
  })
  renameSync(temporary, CREDENTIALS_PATH)
}

function applyCredentialOverrides(targets: QbitTarget[]) {
  const overrides = readCredentialOverrides()
  return targets.map((target) => {
    const override = overrides[target.id]
    if (!override) {
      return target
    }
    return {
      ...target,
      username: override.username || target.username,
      password: override.password || target.password,
    }
  })
}

/** 최종 목록 = 환경 변수 대상 + 화면에서 추가한 대상. 환경 변수 쪽이 먼저 옵니다. */
export function listQbittorrentTargets(): QbitTarget[] {
  return applyCredentialOverrides([...envTargets(), ...manualTargets()])
}

/**
 * 접속에 쓸 계정을 저장합니다.
 * 환경 변수 대상은 주소·이름을 그대로 두고 계정만 덮어씁니다.
 * 비밀번호를 비우면 지금 비밀번호를 그대로 둡니다.
 */
export function saveTargetCredentials(
  id: string,
  payload: unknown,
): QbitTarget {
  const target = findTarget(id)
  if (!target) {
    throw new SearchError('보낼 곳을 찾을 수 없어요.', 404)
  }
  if (!payload || typeof payload !== 'object') {
    throw new SearchError('계정 정보를 보내 주세요.', 400)
  }
  const row = payload as Record<string, unknown>
  const username =
    typeof row.username === 'string' ? row.username.trim() : ''
  const password = typeof row.password === 'string' ? row.password : ''
  if (username.length > 128) {
    throw new SearchError('사용자 이름이 너무 길어요.', 400)
  }
  if (password.length > 512) {
    throw new SearchError('비밀번호가 너무 길어요.', 400)
  }
  const nextUsername = username || target.username
  const nextPassword = password || target.password
  if (!nextUsername) {
    throw new SearchError('사용자 이름을 적어 주세요.', 400)
  }

  if (target.source === 'manual') {
    const stored = readStoredTargets()
    const index = stored.findIndex((item) => item.id === id)
    if (index === -1) {
      throw new SearchError('보낼 곳을 찾을 수 없어요.', 404)
    }
    stored[index] = {
      ...stored[index],
      username: nextUsername,
      password: nextPassword,
    }
    writeStoredTargets(stored)
  } else {
    const overrides = readCredentialOverrides()
    overrides[id] = { username: nextUsername, password: nextPassword }
    writeCredentialOverrides(overrides)
  }

  const updated = findTarget(id)
  if (!updated) {
    throw new SearchError('보낼 곳을 찾을 수 없어요.', 404)
  }
  return updated
}

/** 브라우저로 보내도 되는 모양. 비밀번호는 보내지 않고, 있는지만 알립니다. */
export function publicTarget(target: QbitTarget) {
  return {
    id: target.id,
    label: target.label,
    origin: target.origin,
    source: target.source,
    username: target.username,
    hasPassword: target.password !== '',
  }
}

export function listPublicTargets() {
  return listQbittorrentTargets().map(publicTarget)
}

export function findTarget(id: string | null | undefined) {
  const targets = listQbittorrentTargets()
  if (!id) {
    return targets[0]
  }
  // id는 목록에 든 대상이어야 하며, 없는 값은 거절합니다.
  return targets.find((target) => target.id === id) ?? null
}

/** 요청 본문에서 추가·수정에 쓸 값을 꺼냅니다. */
export function parseTargetInput(payload: unknown): TargetInput {
  if (!payload || typeof payload !== 'object') {
    throw new SearchError('대상 정보를 보내 주세요.', 400)
  }
  const row = payload as Record<string, unknown>
  const pick = (key: string) =>
    typeof row[key] === 'string' ? (row[key] as string).trim() : ''
  return {
    label: pick('label'),
    origin: pick('origin'),
    username: pick('username'),
    // 비밀번호는 좌우 공백도 값의 일부이므로 다듬지 않습니다.
    password: typeof row.password === 'string' ? row.password : '',
  }
}

/** 주소·이름·계정을 검사하고 정리된 주소를 돌려줍니다. */
function validateInput(input: TargetInput) {
  const url = parseTargetUrl(input.origin)
  if (!url) {
    throw new SearchError(
      'Web UI 주소를 http:// 또는 https:// 로 시작하게 적어 주세요. (예: http://192.168.0.5:8080)',
      400,
    )
  }
  if (url.username || url.password || url.search || url.hash) {
    throw new SearchError(
      '주소에는 계정을 섞어 쓰지 말고 호스트와 포트만 적어 주세요. (예: http://192.168.0.5:8080)',
      400,
    )
  }
  // 뒤에 붙은 경로는 떼어 냅니다. `http://host:8080/` 처럼 적어도 같은 대상이 되도록요.
  url.pathname = '/'
  if (!input.label) {
    throw new SearchError('이름을 적어 주세요.', 400)
  }
  if (input.label.length > LABEL_MAX) {
    throw new SearchError(`이름은 ${LABEL_MAX}자까지예요.`, 400)
  }
  if (/[<>[\]\r\n]/.test(input.label)) {
    throw new SearchError('이름에 <, >, [, ] 는 쓸 수 없어요.', 400)
  }
  if (input.username.length > 128) {
    throw new SearchError('사용자 이름이 너무 길어요.', 400)
  }
  if (input.password.length > 512) {
    throw new SearchError('비밀번호가 너무 길어요.', 400)
  }
  return url.origin
}

const CLASH_MESSAGE = '같은 주소의 보낼 곳이 이미 있어요.'

function newId() {
  // 수동 대상은 `m-`로 시작하는 id를 써서 환경 변수 대상의 id와 겹치지 않게 합니다.
  return `m-${Date.now().toString(36)}-${Math.random().toString(36).slice(2, 8)}`
}

/** 계정을 비워 두면 환경 변수의 기본 계정을 씁니다. (env 대상과 같은 규칙) */
function resolveCredentials(username: string, password: string) {
  return {
    username: username || defaultUser(),
    password: password || defaultPassword(),
  }
}

export function addQbittorrentTarget(payload: unknown): QbitTarget {
  const input = parseTargetInput(payload)
  const origin = validateInput(input)
  const stored = readStoredTargets()
  if (stored.length >= TARGET_MAX) {
    throw new SearchError(`보낼 곳은 ${TARGET_MAX}개까지 추가할 수 있어요.`, 400)
  }
  if (listQbittorrentTargets().some((target) => target.origin === origin)) {
    throw new SearchError(CLASH_MESSAGE, 400)
  }
  const credentials = resolveCredentials(input.username, input.password)
  const target: StoredTarget = {
    id: newId(),
    label: input.label,
    origin,
    username: credentials.username,
    password: credentials.password,
  }
  writeStoredTargets([...stored, target])
  return { ...target, source: 'manual' }
}

/** 고친 대상과, 고치기 전의 주소를 돌려줍니다. 주소가 바뀌면 옛 세션을 버리는 데 씁니다. */
export function updateQbittorrentTarget(
  id: string,
  payload: unknown,
): QbitTarget & { previousOrigin: string } {
  const stored = readStoredTargets()
  const index = stored.findIndex((row) => row.id === id)
  if (index === -1) {
    if (envTargets().some((target) => target.id === id)) {
      throw new SearchError(ENV_LOCKED_EDIT, 400)
    }
    throw new SearchError('고칠 보낼 곳을 찾을 수 없어요.', 404)
  }
  const input = parseTargetInput(payload)
  const origin = validateInput(input)
  if (
    listQbittorrentTargets().some(
      (target) => target.id !== id && target.origin === origin,
    )
  ) {
    throw new SearchError(CLASH_MESSAGE, 400)
  }
  const current = stored[index]
  // 비밀번호를 비워 보내면(빈 문자열) 저장된 비밀번호를 그대로 둡니다.
  // 단, 사용자 이름을 바꿨다면 빈 비밀번호는 "기본 비밀번호"를 뜻하는 것으로 봅니다.
  // 바뀐 계정에 옛 계정의 비밀번호를 섞어 쓰지 않도록요.
  const nextUsername = input.username || defaultUser()
  const keepsPassword =
    input.password === '' && nextUsername === current.username
  const credentials = keepsPassword
    ? { username: current.username, password: current.password }
    : resolveCredentials(input.username, input.password)
  stored[index] = {
    id,
    label: input.label,
    origin,
    username: credentials.username,
    password: credentials.password,
  }
  writeStoredTargets(stored)
  return { ...stored[index], source: 'manual', previousOrigin: current.origin }
}

const ENV_LOCKED_EDIT =
  '환경 변수에 든 보낼 곳은 화면에서 고칠 수 없어요. 환경 변수를 고친 뒤 서버를 다시 시작해 주세요.'
const ENV_LOCKED_REMOVE =
  '환경 변수에 든 보낼 곳은 화면에서 지울 수 없어요. 환경 변수를 고친 뒤 서버를 다시 시작해 주세요.'

/** 지운 대상의 주소와 남은 목록을 돌려줍니다. */
export function removeQbittorrentTarget(id: string): {
  removedOrigin: string
  targets: ReturnType<typeof publicTarget>[]
} {
  const stored = readStoredTargets()
  const index = stored.findIndex((row) => row.id === id)
  if (index === -1) {
    if (envTargets().some((target) => target.id === id)) {
      throw new SearchError(ENV_LOCKED_REMOVE, 400)
    }
    throw new SearchError('지울 보낼 곳을 찾을 수 없어요.', 404)
  }
  const [removed] = stored.splice(index, 1)
  writeStoredTargets(stored)
  return {
    removedOrigin: removed.origin,
    targets: listQbittorrentTargets().map(publicTarget),
  }
}

