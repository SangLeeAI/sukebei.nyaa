export type PendingTorrent = {
  id: number
  itemId: string
  query: string
  title: string
  titleKo: string
  date: string
  iso: string
  timestamp: number
  filePath: string
  createdAt: string
}

export type StashItem = {
  itemId: string
  query: string
  title: string
  titleKo: string
  date: string
  iso: string
  timestamp: number
  torrentBase64?: string
  filePath: string
}

/** 이미 읽은 응답 본문에서 서버 error 문구를 꺼냅니다. 본문은 한 번만 읽을 수 있습니다. */
function readError(payload: unknown, status: number) {
  if (
    payload &&
    typeof payload === 'object' &&
    'error' in payload &&
    typeof payload.error === 'string'
  ) {
    return payload.error
  }
  return `요청이 실패했어요. (${status})`
}

function asPendingList(payload: unknown): PendingTorrent[] {
  if (!payload || typeof payload !== 'object' || !('items' in payload)) {
    return []
  }
  const raw = (payload as { items: unknown }).items
  if (!Array.isArray(raw)) {
    return []
  }
  return raw.filter((row): row is PendingTorrent => {
    return (
      Boolean(row) &&
      typeof row === 'object' &&
      typeof (row as PendingTorrent).id === 'number' &&
      typeof (row as PendingTorrent).itemId === 'string' &&
      typeof (row as PendingTorrent).title === 'string'
    )
  })
}

export async function stashDownloadedTorrents(
  query: string,
  items: StashItem[],
  signal?: AbortSignal,
) {
  const response = await fetch('/api/torrents/stash', {
    method: 'POST',
    headers: { 'Content-Type': 'application/json' },
    signal,
    body: JSON.stringify({ query, items }),
  })
  const payload: unknown = await response.json().catch(() => null)
  if (!response.ok) {
    throw new Error(readError(payload, response.status))
  }
  if (!payload || typeof payload !== 'object' || !('items' in payload)) {
    return []
  }
  const raw = (payload as { items: unknown }).items
  if (!Array.isArray(raw)) {
    return []
  }
  return raw.filter((row): row is StashItem => {
    return (
      Boolean(row) &&
      typeof row === 'object' &&
      typeof (row as StashItem).itemId === 'string' &&
      typeof (row as StashItem).filePath === 'string'
    )
  })
}

export async function fetchPendingTorrents(signal?: AbortSignal) {
  const response = await fetch('/api/pending', { signal })
  const payload: unknown = await response.json().catch(() => null)
  if (!response.ok) {
    throw new Error(readError(payload, response.status))
  }
  return {
    items: asPendingList(payload),
    count:
      payload &&
      typeof payload === 'object' &&
      'count' in payload &&
      typeof payload.count === 'number'
        ? payload.count
        : asPendingList(payload).length,
  }
}

export async function savePendingTorrents(
  items: Omit<StashItem, 'torrentBase64'>[],
  signal?: AbortSignal,
) {
  const response = await fetch('/api/pending', {
    method: 'POST',
    headers: { 'Content-Type': 'application/json' },
    signal,
    body: JSON.stringify({ items }),
  })
  const payload: unknown = await response.json().catch(() => null)
  if (!response.ok) {
    throw new Error(readError(payload, response.status))
  }
  return asPendingList(payload)
}

export type QbitTarget = {
  id: string
  label: string
  origin: string
  /** env: 환경 변수에서 온 대상(화면에서 고치거나 지울 수 없음). manual: 화면에서 추가한 대상. */
  source?: 'env' | 'manual'
}

export type ProbedTarget = QbitTarget & {
  version: string
  /** 비어 있지 않으면 연결·로그인에 실패한 것입니다. */
  error: string
  /** 로그인 없이 붙었을 때 401·403이면 true입니다. */
  authRequired?: boolean
  username?: string
}

/** 비밀번호는 서버가 브라우저로 보내지 않습니다. 있는지만 알립니다. */
export type TargetDetails = QbitTarget & {
  username: string
  hasPassword: boolean
}

function asTargetList(payload: unknown): TargetDetails[] {
  const raw =
    payload && typeof payload === 'object' && 'targets' in payload
      ? (payload as { targets: unknown }).targets
      : []
  return (Array.isArray(raw) ? raw : []).filter(
    (row): row is TargetDetails =>
      Boolean(row) &&
      typeof row === 'object' &&
      typeof (row as TargetDetails).id === 'string' &&
      typeof (row as TargetDetails).origin === 'string',
  )
}

/** 응답 본문을 한 번만 읽고, 실패면 서버가 보낸 error 메시지로 바꿉니다. */
async function readJsonOrThrow(response: Response, fallback: string) {
  const payload: unknown = await response.json().catch(() => null)
  if (!response.ok) {
    const detail =
      payload &&
      typeof payload === 'object' &&
      'error' in payload &&
      typeof (payload as { error: unknown }).error === 'string'
        ? (payload as { error: string }).error
        : ''
    throw new Error(detail || `${fallback} (${response.status})`)
  }
  return payload
}

/** 화면에서 보낼 곳을 직접 추가합니다. 비밀번호는 서버로만 갑니다. */
export async function addQbittorrentTarget(input: {
  label: string
  origin: string
  username: string
  password: string
}) {
  const response = await fetch('/api/qbittorrent/targets', {
    method: 'POST',
    headers: { 'Content-Type': 'application/json' },
    body: JSON.stringify(input),
  })
  const payload = await readJsonOrThrow(response, '보낼 곳을 추가하지 못했어요.')
  const targets = asTargetList(payload)
  const addedRow =
    payload && typeof payload === 'object' && 'added' in payload
      ? (payload as { added: unknown }).added
      : null
  const addedId =
    addedRow && typeof addedRow === 'object' && typeof (addedRow as TargetDetails).id === 'string'
      ? (addedRow as TargetDetails).id
      : ''
  return { targets, addedId }
}

/** 화면에서 추가한 보낼 곳을 고칩니다. 비밀번호를 빈 문자열로 보내면 그대로 둡니다. */
export async function updateQbittorrentTarget(
  id: string,
  input: {
    label: string
    origin: string
    username: string
    password: string
  },
) {
  const response = await fetch(
    `/api/qbittorrent/targets/${encodeURIComponent(id)}`,
    {
      method: 'PUT',
      headers: { 'Content-Type': 'application/json' },
      body: JSON.stringify(input),
    },
  )
  const payload = await readJsonOrThrow(response, '보낼 곳을 고치지 못했어요.')
  return { targets: asTargetList(payload) }
}

export async function removeQbittorrentTarget(id: string) {
  const response = await fetch(
    `/api/qbittorrent/targets/${encodeURIComponent(id)}`,
    { method: 'DELETE' },
  )
  const payload = await readJsonOrThrow(response, '보낼 곳을 지우지 못했어요.')
  return { targets: asTargetList(payload) }
}

export async function checkQbittorrentAuth(origin: string, signal?: AbortSignal) {
  const response = await fetch('/api/qbittorrent/auth-check', {
    method: 'POST',
    headers: { 'Content-Type': 'application/json' },
    signal,
    body: JSON.stringify({ origin }),
  })
  const payload = await readJsonOrThrow(
    response,
    '인증이 필요한지 확인하지 못했어요.',
  )
  const row = (payload ?? {}) as Record<string, unknown>
  return {
    authRequired: row.authRequired === true,
    reachable: row.reachable === true,
    version: typeof row.version === 'string' ? row.version : '',
    error: typeof row.error === 'string' ? row.error : '',
  }
}

export async function saveQbittorrentCredentials(
  id: string,
  input: { username: string; password: string },
) {
  const response = await fetch(
    `/api/qbittorrent/targets/${encodeURIComponent(id)}/credentials`,
    {
      method: 'PUT',
      headers: { 'Content-Type': 'application/json' },
      body: JSON.stringify(input),
    },
  )
  const payload = await readJsonOrThrow(response, '계정을 저장하지 못했어요.')
  return { targets: asTargetList(payload) }
}

export async function fetchQbittorrentTargets(signal?: AbortSignal) {
  const response = await fetch('/api/qbittorrent/targets', { signal })
  const payload = await readJsonOrThrow(
    response,
    '보낼 곳 목록을 읽지 못했어요.',
  )
  return asTargetList(payload)
}

/** 각 대상에 실제로 접속되는지 서버가 확인합니다. 대상 수 × 시간만큼 걸릴 수 있어요. */
export async function probeQbittorrentTargets(signal?: AbortSignal) {
  const response = await fetch('/api/qbittorrent/probe', { signal })
  const payload = await readJsonOrThrow(
    response,
    '연결을 확인하지 못했어요.',
  )
  const raw =
    payload && typeof payload === 'object' && 'targets' in payload
      ? (payload as { targets: unknown }).targets
      : []
  return (Array.isArray(raw) ? raw : []).filter(
    (row): row is ProbedTarget =>
      Boolean(row) &&
      typeof row === 'object' &&
      typeof (row as ProbedTarget).id === 'string' &&
      typeof (row as ProbedTarget).origin === 'string',
  )
}

export async function addPendingToQbittorrent(
  ids: number[],
  targetId?: string | null,
  signal?: AbortSignal,
) {
  const response = await fetch('/api/qbittorrent/add', {
    method: 'POST',
    headers: { 'Content-Type': 'application/json' },
    signal,
    body: JSON.stringify({ ids, target: targetId ?? null }),
  })
  const payload: unknown = await response.json().catch(() => null)
  if (!response.ok) {
    throw new Error(readError(payload, response.status))
  }
  const source = (payload ?? {}) as {
    added?: unknown
    target?: unknown
  }
  const targetRaw = source.target
  const target =
    targetRaw && typeof targetRaw === 'object'
      ? (targetRaw as Record<string, unknown>)
      : null
  const addedTarget: QbitTarget | null =
    target && typeof target.label === 'string'
      ? {
          id: typeof target.id === 'string' ? target.id : '',
          label: target.label,
          origin: typeof target.origin === 'string' ? target.origin : '',
        }
      : null
  return {
    added: typeof source.added === 'number' ? source.added : ids.length,
    target: addedTarget,
    items: asPendingList(payload),
  }
}

export async function deletePendingTorrents(
  ids: number[],
  signal?: AbortSignal,
) {
  const response = await fetch('/api/pending', {
    method: 'DELETE',
    headers: { 'Content-Type': 'application/json' },
    signal,
    body: JSON.stringify({ ids }),
  })
  const payload: unknown = await response.json().catch(() => null)
  if (!response.ok) {
    throw new Error(readError(payload, response.status))
  }
  return {
    removed:
      payload &&
      typeof payload === 'object' &&
      'removed' in payload &&
      typeof payload.removed === 'number'
        ? payload.removed
        : ids.length,
    items: asPendingList(payload),
  }
}
