import fs from 'node:fs'
import path from 'node:path'
import { openLastDownloadDb } from './last-download-db.ts'
import { SearchError } from './sukebei-search.ts'

const TORRENT_STASH_DIR = path.resolve(import.meta.dirname, '../data/torrents')

const ID = /^\d+$/
const MAX_IDS = 500

function ensureTable() {
  openLastDownloadDb().exec(`
    CREATE TABLE IF NOT EXISTS downloaded_torrent (
      item_id TEXT PRIMARY KEY NOT NULL,
      downloaded_at TEXT NOT NULL
    )
  `)
}

function cleanIds(ids: string[]) {
  const unique: string[] = []
  const seen = new Set<string>()
  for (const raw of ids) {
    const id = raw.trim()
    if (!ID.test(id) || seen.has(id)) {
      continue
    }
    seen.add(id)
    unique.push(id)
  }
  return unique
}

/** 예전에 받아 둔 토렌트 사본과 마지막 받은 글 기록을 받은 목록에 채웁니다. */
function backfillDownloaded() {
  const ids: string[] = []
  try {
    for (const name of fs.readdirSync(TORRENT_STASH_DIR)) {
      if (name.endsWith('.torrent')) {
        ids.push(path.basename(name, '.torrent'))
      }
    }
  } catch {
    // 보관 폴더가 아직 없으면 다른 기록만 봅니다.
  }

  const db = openLastDownloadDb()
  const lastRows = db.prepare(`SELECT item_id FROM last_download`).all() as {
    item_id: string
  }[]
  for (const row of lastRows) {
    ids.push(row.item_id)
  }

  try {
    const pendingRows = db
      .prepare(`SELECT item_id FROM pending_qbittorrent`)
      .all() as { item_id: string }[]
    for (const row of pendingRows) {
      ids.push(row.item_id)
    }
  } catch {
    // 미추가 표가 아직 없어도 받은 표시는 남깁니다.
  }

  rememberDownloaded(ids)
}

export function rememberDownloaded(ids: string[]) {
  ensureTable()
  const cleaned = cleanIds(ids)
  if (cleaned.length === 0) {
    return
  }
  const insert = openLastDownloadDb().prepare(`
    INSERT INTO downloaded_torrent (item_id, downloaded_at)
    VALUES (?, ?)
    ON CONFLICT(item_id) DO NOTHING
  `)
  const now = new Date().toISOString()
  for (const id of cleaned) {
    insert.run(id, now)
  }
}

export function listDownloadedIds() {
  ensureTable()
  backfillDownloaded()
  const rows = openLastDownloadDb()
    .prepare(`SELECT item_id FROM downloaded_torrent ORDER BY item_id`)
    .all() as { item_id: string }[]
  return rows.map((row) => row.item_id)
}

export function parseDownloadedIds(payload: unknown) {
  if (!payload || typeof payload !== 'object' || !('ids' in payload)) {
    throw new SearchError('받은 글 번호가 없어요.', 400)
  }
  const raw = (payload as { ids: unknown }).ids
  if (!Array.isArray(raw)) {
    throw new SearchError('받은 글 번호가 없어요.', 400)
  }
  if (raw.length > MAX_IDS) {
    throw new SearchError('한 번에 기록할 글이 너무 많아요.', 400)
  }
  return cleanIds(raw.filter((id): id is string => typeof id === 'string'))
}
