import fs from 'node:fs/promises'
import path from 'node:path'
import { downloadsDirectory } from './download-dir.ts'
import { SearchError } from './sukebei-search.ts'
import { fetchTorrentFile, parseTorrentId } from './sukebei-torrent.ts'

const SAVE_DELAY_MS = 250
const SAVE_MAX_ITEMS = 80
const TITLE_MAX = 200

export type TorrentSaveItem = {
  id: string
  title: string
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
  const base = `${sanitizeFilenamePart(title) || id}.torrent`
  return path.basename(base)
}

/**
 * 다운로드 폴더에 같은 이름의 파일이 이미 있는지 미리 확인합니다.
 */
export async function findExistingDownloads(items: TorrentSaveItem[]) {
  const directory = downloadsDirectory()
  const existing: { id: string; filename: string }[] = []
  for (const item of items) {
    const name = torrentFilename(item.title, item.id)
    try {
      await fs.access(path.join(directory, name))
      existing.push({ id: item.id, filename: name })
    } catch {
      // 없으면 충돌 아님
    }
  }
  return { directory, existing }
}

export type ConflictAction = 'rename' | 'skip'

export function parseConflictActions(payload: unknown): Record<string, ConflictAction> {
  if (!payload || typeof payload !== 'object' || !('conflicts' in payload)) {
    return {}
  }
  const raw = (payload as { conflicts: unknown }).conflicts
  if (!raw || typeof raw !== 'object' || Array.isArray(raw)) {
    return {}
  }
  const actions: Record<string, ConflictAction> = {}
  for (const [id, action] of Object.entries(raw as Record<string, unknown>)) {
    if (action === 'rename' || action === 'skip') {
      actions[id] = action
    }
  }
  return actions
}

async function uniqueFilename(
  directory: string,
  filename: string,
  used: Set<string>,
) {
  const ext = '.torrent'
  const stem = filename.endsWith(ext)
    ? filename.slice(0, -ext.length)
    : filename
  let name = filename.endsWith(ext) ? filename : `${filename}${ext}`
  let index = 2
  while (used.has(name)) {
    name = `${stem} (${index})${ext}`
    index += 1
  }
  while (true) {
    try {
      await fs.access(path.join(directory, name))
      name = `${stem} (${index})${ext}`
      index += 1
    } catch {
      break
    }
  }
  used.add(name)
  return name
}

export function parseSaveItems(payload: unknown): TorrentSaveItem[] {
  if (!payload || typeof payload !== 'object' || !('items' in payload)) {
    throw new SearchError('받을 항목이 없어요.', 400)
  }
  const raw = payload.items
  if (!Array.isArray(raw) || raw.length === 0) {
    throw new SearchError('받을 항목이 없어요.', 400)
  }
  if (raw.length > SAVE_MAX_ITEMS) {
    throw new SearchError(
      `한 번에 ${SAVE_MAX_ITEMS}개까지만 받을 수 있어요.`,
      400,
    )
  }

  const items: TorrentSaveItem[] = []
  const seen = new Set<string>()
  for (const entry of raw) {
    if (!entry || typeof entry !== 'object') {
      continue
    }
    const id =
      'id' in entry && typeof entry.id === 'string'
        ? parseTorrentId(entry.id)
        : null
    if (!id || seen.has(id)) {
      continue
    }
    seen.add(id)
    const title =
      'title' in entry && typeof entry.title === 'string'
        ? entry.title.slice(0, TITLE_MAX)
        : id
    items.push({ id, title })
  }

  if (items.length === 0) {
    throw new SearchError('받을 항목이 없어요.', 400)
  }
  return items
}

export async function saveTorrentsToDownloads(
  items: TorrentSaveItem[],
  signal?: AbortSignal,
  conflictActions: Record<string, ConflictAction> = {},
) {
  const directory = downloadsDirectory()
  await fs.mkdir(directory, { recursive: true })
  const used = new Set<string>()
  const files: string[] = []
  const savedIds: string[] = []
  // 받은 내용을 돌려줘서, 뒤이어 qBittorrent용으로 보관할 때 sukebei에서 다시 받지 않게 합니다.
  const torrentBase64ById: Record<string, string> = {}
  let skipped = 0
  let conflictSkipped = 0

  for (let index = 0; index < items.length; index += 1) {
    if (index > 0) {
      await sleep(SAVE_DELAY_MS, signal)
    }
    const item = items[index]
    if (conflictActions[item.id] === 'skip') {
      conflictSkipped += 1
      continue
    }
    try {
      const data = await fetchTorrentFile(item.id, signal)
      const name = await uniqueFilename(
        directory,
        torrentFilename(item.title, item.id),
        used,
      )
      await fs.writeFile(path.join(directory, name), data)
      files.push(name)
      savedIds.push(item.id)
      torrentBase64ById[item.id] = Buffer.from(data).toString('base64')
    } catch (cause) {
      if (cause instanceof DOMException && cause.name === 'AbortError') {
        throw cause
      }
      skipped += 1
    }
  }

  return {
    directory,
    files,
    savedIds,
    torrentBase64ById,
    saved: files.length,
    skipped,
    conflictSkipped,
  }
}
