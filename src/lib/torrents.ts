import type { Listing } from '@/lib/search'

export type ConflictItem = {
  id: string
  title: string
  filename: string
}

/** 항목별 처리 방식. null은 취소, 빈 객체는 모두 건너뜀. */
export type ConflictDecisions = Record<string, 'rename' | 'skip'> | null

export type DownloadOutcome = {
  saved: number
  skipped: number
  conflictSkipped?: number
  cancelled?: boolean
  directory?: string
  method?: 'blob' | 'blob-dir' | 'folder' | 'downloads'
  savedItems: Listing[]
  torrentBase64ById: Record<string, string>
}

function sanitizeFilenamePart(title: string) {
  let cleaned = ''
  for (const char of title) {
    const code = char.charCodeAt(0)
    if (code < 32 || '<>:"/\\|?*'.includes(char)) {
      cleaned += '_'
    } else {
      cleaned += char
    }
  }
  return cleaned.replace(/\s+/g, ' ').trim().slice(0, 120)
}

export function torrentFilename(title: string, id: string) {
  return `${sanitizeFilenamePart(title) || id}.torrent`
}

function saveBlob(blob: Blob, filename: string) {
  const url = URL.createObjectURL(blob)
  const anchor = document.createElement('a')
  anchor.href = url
  anchor.download = filename
  anchor.rel = 'noopener'
  document.body.append(anchor)
  anchor.click()
  anchor.remove()
  window.setTimeout(() => URL.revokeObjectURL(url), 10_000)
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
  return `토렌트 요청이 실패했어요. (${response.status})`
}

async function blobToBase64(blob: Blob) {
  const bytes = new Uint8Array(await blob.arrayBuffer())
  let binary = ''
  const chunk = 0x8000
  for (let offset = 0; offset < bytes.length; offset += chunk) {
    binary += String.fromCharCode(...bytes.subarray(offset, offset + chunk))
  }
  return btoa(binary)
}

async function fetchTorrentBlob(id: string, signal?: AbortSignal) {
  const response = await fetch(`/api/torrent/${id}.torrent`, { signal })
  if (!response.ok) {
    throw new Error(await readError(response))
  }
  return response.blob()
}

function isAbortError(cause: unknown) {
  return cause instanceof DOMException && cause.name === 'AbortError'
}

async function fileExistsInDirectory(
  directory: FileSystemDirectoryHandle,
  name: string,
) {
  try {
    await directory.getFileHandle(name)
    return true
  } catch {
    return false
  }
}

/**
 * 저장 전에 대상 위치에서 이름이 겹치는 파일을 미리 찾습니다.
 * 찾으면 onConflict로 사용자에게 물어보고, 항목별 결정을 돌려줍니다.
 * - decisions가 null이면 취소
 * - 결정에 없는 항목은 건너뜁니다 (덮어쓰지 않음)
 */
async function resolveConflicts(
  onConflict:
    | ((items: ConflictItem[]) => Promise<ConflictDecisions>)
    | undefined,
  existing: ConflictItem[],
) {
  if (existing.length === 0) {
    return { cancelled: false, decisions: {} as Record<string, 'rename' | 'skip'>, all: existing }
  }
  if (!onConflict) {
    // 묻을 수 없으면 종전처럼 모두 새 이름으로 저장합니다.
    return {
      cancelled: false,
      decisions: Object.fromEntries(
        existing.map((item) => [item.id, 'rename' as const]),
      ),
      all: existing,
    }
  }
  const decisions = await onConflict(existing)
  if (decisions === null) {
    return { cancelled: true, decisions: {}, all: existing }
  }
  return { cancelled: false, decisions, all: existing }
}

async function uniqueDirectoryFilename(
  directory: FileSystemDirectoryHandle,
  used: Set<string>,
  title: string,
  id: string,
) {
  let name = torrentFilename(title, id)
  let index = 2
  const stem = name.replace(/\.torrent$/i, '')
  while (used.has(name) || (await fileExistsInDirectory(directory, name))) {
    name = `${stem} (${index}).torrent`
    index += 1
  }
  used.add(name)
  return name
}

async function writeBlobToDirectory(
  directory: FileSystemDirectoryHandle,
  filename: string,
  blob: Blob,
) {
  const handle = await directory.getFileHandle(filename, { create: true })
  const writable = await handle.createWritable()
  try {
    await writable.write(await blob.arrayBuffer())
  } finally {
    await writable.close()
  }
}

type DirectoryPickerOptions = {
  id?: string
  mode?: 'read' | 'readwrite'
  startIn?: 'downloads' | 'desktop' | 'documents' | FileSystemHandle
}

type DirectoryPickerWindow = Window & {
  showDirectoryPicker?: (
    options?: DirectoryPickerOptions,
  ) => Promise<FileSystemDirectoryHandle>
}

async function pickSaveDirectory() {
  const picker = (window as DirectoryPickerWindow).showDirectoryPicker
  if (typeof picker !== 'function') {
    return null
  }
  try {
    return await picker({
      id: 'nyaa-torrents',
      mode: 'readwrite',
      startIn: 'downloads',
    })
  } catch (cause) {
    if (isAbortError(cause)) {
      throw cause
    }
    return null
  }
}

async function saveWithFolderPicker(
  items: Listing[],
  directory: FileSystemDirectoryHandle,
  options?: {
    signal?: AbortSignal
    onProgress?: (done: number, total: number) => void
    onConflict?: (items: ConflictItem[]) => Promise<ConflictDecisions>
  },
) {
  // 저장 전에 겹치는 파일을 먼저 찾아 사용자에게 묻습니다.
  const existing: ConflictItem[] = []
  for (const item of items) {
    const name = torrentFilename(item.title, item.id)
    if (await fileExistsInDirectory(directory, name)) {
      existing.push({ id: item.id, title: item.title, filename: name })
    }
  }
  const resolution = await resolveConflicts(options?.onConflict, existing)
  if (resolution.cancelled) {
    return {
      saved: 0,
      skipped: 0,
      conflictSkipped: 0,
      cancelled: true,
      method: 'folder' as const,
      savedItems: [],
      torrentBase64ById: {},
    }
  }
  // 새 이름으로 받기로 한 항목만 번호를 붙입니다. 나머지(건너뛰기·미결정)는 받지 않습니다.
  const skipIds = new Set<string>()
  for (const item of existing) {
    if (resolution.decisions[item.id] !== 'rename') {
      skipIds.add(item.id)
    }
  }

  const used = new Set<string>()
  const savedItems: Listing[] = []
  const torrentBase64ById: Record<string, string> = {}
  let skipped = 0
  let conflictSkipped = 0

  for (let index = 0; index < items.length; index += 1) {
    const item = items[index]
    if (skipIds.has(item.id)) {
      conflictSkipped += 1
      options?.onProgress?.(index + 1, items.length)
      continue
    }
    try {
      const blob = await fetchTorrentBlob(item.id, options?.signal)
      const name = await uniqueDirectoryFilename(
        directory,
        used,
        item.title,
        item.id,
      )
      await writeBlobToDirectory(directory, name, blob)
      torrentBase64ById[item.id] = await blobToBase64(blob)
      savedItems.push(item)
    } catch (cause) {
      if (isAbortError(cause)) {
        throw cause
      }
      skipped += 1
    }
    options?.onProgress?.(index + 1, items.length)
  }

  if (savedItems.length === 0 && conflictSkipped === 0) {
    throw new Error(
      '선택한 항목에서 토렌트 파일을 받지 못했어요. 마그넷만 있는 글일 수 있어요.',
    )
  }

  return {
    saved: savedItems.length,
    skipped,
    conflictSkipped,
    method: 'folder' as const,
    savedItems,
    torrentBase64ById,
  }
}

async function saveWithLocalDownloads(
  items: Listing[],
  signal?: AbortSignal,
  onConflict?: (items: ConflictItem[]) => Promise<ConflictDecisions>,
) {
  // 저장 전에 서버에 겹치는 파일이 있는지 물어봅니다.
  const checkResponse = await fetch('/api/torrents/check', {
    method: 'POST',
    headers: { 'Content-Type': 'application/json' },
    signal,
    body: JSON.stringify({
      items: items.map((item) => ({ id: item.id, title: item.title })),
    }),
  })
  const checkPayload: unknown = await checkResponse.json().catch(() => null)
  if (!checkResponse.ok) {
    throw new Error(await readError(checkResponse))
  }
  const existingRaw =
    checkPayload &&
    typeof checkPayload === 'object' &&
    'existing' in checkPayload &&
    Array.isArray(checkPayload.existing)
      ? checkPayload.existing
      : []
  const existing: ConflictItem[] = existingRaw
    .filter((row): row is { id: string; filename: string } => {
      return (
        Boolean(row) &&
        typeof row === 'object' &&
        typeof (row as { id?: unknown }).id === 'string' &&
        typeof (row as { filename?: unknown }).filename === 'string'
      )
    })
    .map((row) => {
      const item = items.find((entry) => entry.id === row.id)
      return {
        id: row.id,
        title: item?.title ?? row.id,
        filename: row.filename,
      }
    })
  const resolution = await resolveConflicts(onConflict, existing)
  if (resolution.cancelled) {
    return {
      saved: 0,
      skipped: 0,
      conflictSkipped: 0,
      cancelled: true,
      method: 'downloads' as const,
      savedItems: [],
      torrentBase64ById: {},
    }
  }
  // 결정되지 않은 충돌 항목도 받지 않도록 모두 'skip'으로 보냅니다.
  const conflicts: Record<string, 'rename' | 'skip'> = {}
  for (const item of existing) {
    conflicts[item.id] =
      resolution.decisions[item.id] === 'rename' ? 'rename' : 'skip'
  }

  const response = await fetch('/api/torrents/save', {
    method: 'POST',
    headers: { 'Content-Type': 'application/json' },
    signal,
    body: JSON.stringify({
      items: items.map((item) => ({ id: item.id, title: item.title })),
      conflicts,
    }),
  })
  const payload: unknown = await response.json().catch(() => null)
  if (!response.ok) {
    throw new Error(await readError(response))
  }
  const saved =
    payload &&
    typeof payload === 'object' &&
    'saved' in payload &&
    typeof payload.saved === 'number'
      ? payload.saved
      : items.length
  const skipped =
    payload &&
    typeof payload === 'object' &&
    'skipped' in payload &&
    typeof payload.skipped === 'number'
      ? payload.skipped
      : 0
  const conflictSkipped =
    payload &&
    typeof payload === 'object' &&
    'conflictSkipped' in payload &&
    typeof payload.conflictSkipped === 'number'
      ? payload.conflictSkipped
      : 0
  const savedIds =
    payload &&
    typeof payload === 'object' &&
    'savedIds' in payload &&
    Array.isArray(payload.savedIds)
      ? payload.savedIds.filter((id): id is string => typeof id === 'string')
      : items.map((item) => item.id)
  const savedItems = items.filter((item) => savedIds.includes(item.id))
  const directory =
    payload &&
    typeof payload === 'object' &&
    'directory' in payload &&
    typeof payload.directory === 'string'
      ? payload.directory
      : undefined
  return {
    saved,
    skipped,
    conflictSkipped,
    directory,
    method: 'downloads' as const,
    savedItems,
    torrentBase64ById: {},
  }
}

export async function downloadSelectedTorrents(
  items: Listing[],
  options?: {
    signal?: AbortSignal
    onProgress?: (done: number, total: number) => void
    onConflict?: (items: ConflictItem[]) => Promise<ConflictDecisions>
  },
): Promise<DownloadOutcome> {
  const signal = options?.signal
  if (items.length === 0) {
    return { saved: 0, skipped: 0, savedItems: [], torrentBase64ById: {} }
  }

  // 폴더 선택기를 쓸 수 있으면 개수와 관계없이 그쪽으로 보냅니다.
  // 그래야 저장 전에 같은 이름의 파일이 있는지 확인하고 물어볼 수 있습니다.
  const canPickDirectory =
    typeof (window as DirectoryPickerWindow).showDirectoryPicker === 'function'

  if (items.length === 1 && !canPickDirectory) {
    const item = items[0]
    const blob = await fetchTorrentBlob(item.id, signal)
    saveBlob(blob, torrentFilename(item.title, item.id))
    options?.onProgress?.(1, 1)
    return {
      saved: 1,
      skipped: 0,
      method: 'blob',
      savedItems: [item],
      torrentBase64ById: { [item.id]: await blobToBase64(blob) },
    }
  }

  let directory: FileSystemDirectoryHandle | null = null
  try {
    directory = await pickSaveDirectory()
  } catch (cause) {
    if (isAbortError(cause)) {
      if (signal?.aborted) {
        throw cause
      }
      return {
        saved: 0,
        skipped: 0,
        cancelled: true,
        savedItems: [],
        torrentBase64ById: {},
      }
    }
    throw cause
  }

  if (directory) {
    return saveWithFolderPicker(items, directory, options)
  }

  const confirmed = window.confirm(
    `선택한 ${items.length}개 토렌트를 다운로드 폴더에 각각 저장할까요?`,
  )
  if (!confirmed) {
    return {
      saved: 0,
      skipped: 0,
      cancelled: true,
      savedItems: [],
      torrentBase64ById: {},
    }
  }

  options?.onProgress?.(0, items.length)
  return saveWithLocalDownloads(items, signal, options?.onConflict)
}
