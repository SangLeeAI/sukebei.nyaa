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

async function readError(response: Response) {
  const payload: unknown = await response.json().catch(() => null)
  if (
    payload &&
    typeof payload === 'object' &&
    'error' in payload &&
    typeof payload.error === 'string'
  ) {
    return payload.error
  }
  return `요청이 실패했어요. (${response.status})`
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
    throw new Error(await readError(response))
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
    throw new Error(await readError(response))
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
    throw new Error(await readError(response))
  }
  return asPendingList(payload)
}

export type QbitTarget = {
  id: string
  label: string
  origin: string
}

export type ProbedTarget = QbitTarget & {
  version: string
  /** 비어 있지 않으면 연결·로그인에 실패한 것입니다. */
  error: string
}

export async function fetchQbittorrentTargets(signal?: AbortSignal) {
  const response = await fetch('/api/qbittorrent/targets', { signal })
  const payload: unknown = await response.json().catch(() => null)
  if (!response.ok) {
    throw new Error(await readError(response))
  }
  const raw =
    payload && typeof payload === 'object' && 'targets' in payload
      ? (payload as { targets: unknown }).targets
      : []
  return (Array.isArray(raw) ? raw : []).filter(
    (row): row is QbitTarget =>
      Boolean(row) &&
      typeof row === 'object' &&
      typeof (row as QbitTarget).id === 'string' &&
      typeof (row as QbitTarget).origin === 'string',
  )
}

/** 각 대상에 실제로 접속되는지 서버가 확인합니다. 대상 수 × 시간만큼 걸릴 수 있어요. */
export async function probeQbittorrentTargets(signal?: AbortSignal) {
  const response = await fetch('/api/qbittorrent/probe', { signal })
  const payload: unknown = await response.json().catch(() => null)
  if (!response.ok) {
    throw new Error(await readError(response))
  }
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
    throw new Error(await readError(response))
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
    throw new Error(await readError(response))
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
