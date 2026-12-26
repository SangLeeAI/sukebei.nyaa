import { readFileSync } from 'node:fs'
import path from 'node:path'
import tailwindcss from '@tailwindcss/vite'
import react from '@vitejs/plugin-react'
import type { IncomingMessage, ServerResponse } from 'node:http'
import type { Plugin } from 'vite'
import { defineConfig } from 'vite'
import { SearchError, searchRecentListings } from './server/sukebei-search.ts'
import {
  contentDisposition,
  fetchTorrentFile,
  parseTorrentId,
} from './server/sukebei-torrent.ts'
import { parseSaveItems, saveTorrentsToDownloads, findExistingDownloads, parseConflictActions } from './server/save-torrents.ts'
import {
  browseDirectories,
  clearDownloadDir,
  getDownloadDirConfig,
  setDownloadDir,
} from './server/download-dir.ts'
import { getProxyConfig, setProxyConfig } from './server/outbound.ts'
import {
  deleteLastDownload,
  getLastDownload,
  listLastDownloads,
  parseLastDownloadInput,
  updateLastDownloadNote,
  updateLastDownloadSortOrder,
  updateLastDownloadWorking,
  upsertLastDownload,
} from './server/last-download-db.ts'
import {
  countPendingTorrents,
  deletePendingByIds,
  getPendingByIds,
  listPendingTorrents,
  parsePendingIds,
  parsePendingInputs,
  upsertPendingTorrents,
} from './server/pending-db.ts'
import {
  addTorrentFilesToQbittorrent,
  checkQbittorrentAuth,
  forgetQbittorrentSession,
  probeQbittorrentTargets,
} from './server/qbittorrent.ts'
import {
  addQbittorrentTarget,
  listPublicTargets,
  parseTargetUrl,
  removeQbittorrentTarget,
  saveTargetCredentials,
  updateQbittorrentTarget,
} from './server/qbittorrent-targets.ts'
import { parseStashItems, removeStashedTorrentFiles, stashTorrentFiles } from './server/torrent-stash.ts'
import {
  listDownloadedIds,
  parseDownloadedIds,
  rememberDownloaded,
} from './server/downloaded-db.ts'
import { translateTexts } from './server/translate-ko.ts'
import { findCover, lookupCachedCover } from './server/cover.ts'
import { isProductCode } from './server/product-code.ts'

function sendJson(res: ServerResponse, status: number, payload: unknown) {
  res.statusCode = status
  res.setHeader('Content-Type', 'application/json; charset=utf-8')
  res.setHeader('Cache-Control', 'no-store')
  res.end(JSON.stringify(payload))
}

/**
 * 요청 본문을 JSON으로 읽습니다. 못 읽는 본문은 사용자 실수이므로
 * 내부 파서 메시지를 드러내지 않고 400으로 거절합니다.
 */
async function readJsonBody(req: IncomingMessage) {
  const raw = await readBody(req)
  if (!raw.trim()) {
    return {}
  }
  try {
    return JSON.parse(raw) as unknown
  } catch {
    throw new SearchError('요청 본문이 올바른 JSON이 아니에요.', 400)
  }
}

function sendFile(
  res: ServerResponse,
  body: Buffer,
  headers: Record<string, string>,
  cacheControl = 'no-store',
) {
  res.statusCode = 200
  for (const [key, value] of Object.entries(headers)) {
    res.setHeader(key, value)
  }
  res.setHeader('Cache-Control', cacheControl)
  res.end(body)
}

function parseCoverCode(searchParams: URLSearchParams): string | null {
  const code = (searchParams.get('code') ?? '').trim().toUpperCase()
  return isProductCode(code) ? code : null
}

const TORRENT_PATH = /^\/api\/torrent\/([^/]+)$/

function readBody(req: IncomingMessage) {
  return new Promise<string>((resolve, reject) => {
    const chunks: Buffer[] = []
    req.on('data', (chunk) => {
      chunks.push(Buffer.isBuffer(chunk) ? chunk : Buffer.from(chunk))
      const size = chunks.reduce((sum, part) => sum + part.length, 0)
      if (size > 8_000_000) {
        reject(new Error('요청이 너무 커요.'))
        req.destroy()
      }
    })
    req.on('end', () => resolve(Buffer.concat(chunks).toString('utf8')))
    req.on('error', reject)
  })
}

function localApiPlugin(): Plugin {
  return {
    name: 'nyaa-local-api',
    configureServer(server) {
      server.middlewares.use(async (req, res, next) => {
        const url = req.url ? new URL(req.url, 'http://127.0.0.1') : null
        if (!url) {
          next()
          return
        }

        if (url.pathname === '/api/search') {
          if (req.method !== 'GET') {
            res.statusCode = 405
            res.setHeader('Allow', 'GET')
            res.end()
            return
          }

          const controller = new AbortController()
          req.on('aborted', () => controller.abort())

          try {
            const result = await searchRecentListings(
              url.searchParams.get('q') ?? '',
              controller.signal,
              url.searchParams.get('since'),
              url.searchParams.get('span'),
            )
            sendJson(res, 200, result)
          } catch (cause) {
            if (controller.signal.aborted) {
              res.statusCode = 499
              res.end()
              return
            }
            const status = cause instanceof SearchError ? cause.status : 500
            const message =
              cause instanceof Error
                ? cause.message
                : '검색 중 알 수 없는 오류가 났어요.'
            sendJson(res, status, { error: message })
          }
          return
        }

        const torrentMatch = TORRENT_PATH.exec(url.pathname)
        if (torrentMatch) {
          if (req.method !== 'GET') {
            res.statusCode = 405
            res.setHeader('Allow', 'GET')
            res.end()
            return
          }

          const id = parseTorrentId(
            decodeURIComponent(torrentMatch[1]).replace(/\.torrent$/i, ''),
          )
          if (!id) {
            sendJson(res, 400, { error: '토렌트 번호가 올바르지 않아요.' })
            return
          }

          const controller = new AbortController()
          req.on('aborted', () => controller.abort())

          try {
            const body = await fetchTorrentFile(id, controller.signal)
            sendFile(res, body, {
              'Content-Type': 'application/x-bittorrent',
              'Content-Disposition': contentDisposition(`${id}.torrent`),
              'Content-Length': String(body.byteLength),
            })
          } catch (cause) {
            if (controller.signal.aborted) {
              res.statusCode = 499
              res.end()
              return
            }
            const status = cause instanceof SearchError ? cause.status : 500
            const message =
              cause instanceof Error
                ? cause.message
                : '토렌트 파일을 받지 못했어요.'
            sendJson(res, status, { error: message })
          }
          return
        }

        if (url.pathname === '/api/download-dir/browse') {
          if (req.method !== 'GET') {
            res.statusCode = 405
            res.setHeader('Allow', 'GET')
            res.end()
            return
          }
          try {
            sendJson(res, 200, browseDirectories(url.searchParams.get('path')))
          } catch (cause) {
            const status = cause instanceof SearchError ? cause.status : 500
            const message =
              cause instanceof Error
                ? cause.message
                : '폴더 목록을 읽지 못했어요.'
            sendJson(res, status, { error: message })
          }
          return
        }

        if (url.pathname === '/api/download-dir') {
          if (req.method === 'GET') {
            try {
              sendJson(res, 200, { config: getDownloadDirConfig() })
            } catch (cause) {
              const message =
                cause instanceof Error
                  ? cause.message
                  : '저장 폴더 설정을 읽지 못했어요.'
              sendJson(res, 500, { error: message })
            }
            return
          }

          if (req.method === 'DELETE') {
            try {
              sendJson(res, 200, { config: clearDownloadDir() })
            } catch (cause) {
              const message =
                cause instanceof Error
                  ? cause.message
                  : '저장 폴더 설정을 지우지 못했어요.'
              sendJson(res, 500, { error: message })
            }
            return
          }

          if (req.method !== 'PUT' && req.method !== 'POST') {
            res.statusCode = 405
            res.setHeader('Allow', 'GET, PUT, POST, DELETE')
            res.end()
            return
          }

          try {
            const parsed: unknown = JSON.parse((await readBody(req)) || '{}')
            const directory =
              parsed && typeof parsed === 'object' && 'directory' in parsed
                ? (parsed as { directory: unknown }).directory
                : undefined
            sendJson(res, 200, { config: setDownloadDir(directory) })
          } catch (cause) {
            const status = cause instanceof SearchError ? cause.status : 500
            const message =
              cause instanceof Error
                ? cause.message
                : '저장 폴더를 저장하지 못했어요.'
            sendJson(res, status, { error: message })
          }
          return
        }

        if (url.pathname === '/api/torrents/check') {
          if (req.method !== 'POST') {
            res.statusCode = 405
            res.setHeader('Allow', 'POST')
            res.end()
            return
          }

          try {
            const items = parseSaveItems(JSON.parse((await readBody(req)) || '{}'))
            const result = await findExistingDownloads(items)
            sendJson(res, 200, result)
          } catch (cause) {
            const status = cause instanceof SearchError ? cause.status : 500
            const message =
              cause instanceof Error
                ? cause.message
                : '기존 파일을 확인하지 못했어요.'
            sendJson(res, status, { error: message })
          }
          return
        }

        if (url.pathname === '/api/torrents/save') {
          if (req.method !== 'POST') {
            res.statusCode = 405
            res.setHeader('Allow', 'POST')
            res.end()
            return
          }

          const controller = new AbortController()
          req.on('aborted', () => controller.abort())

          try {
            const body: unknown = JSON.parse((await readBody(req)) || '{}')
            const items = parseSaveItems(body)
            const result = await saveTorrentsToDownloads(
              items,
              controller.signal,
              parseConflictActions(body),
            )
            sendJson(res, 200, result)
          } catch (cause) {
            if (controller.signal.aborted) {
              res.statusCode = 499
              res.end()
              return
            }
            const status = cause instanceof SearchError ? cause.status : 500
            const message =
              cause instanceof Error
                ? cause.message
                : '토렌트 파일을 저장하지 못했어요.'
            sendJson(res, status, { error: message })
          }
          return
        }

        if (url.pathname === '/api/last-downloads') {
          if (req.method !== 'GET') {
            res.statusCode = 405
            res.setHeader('Allow', 'GET')
            res.end()
            return
          }
          try {
            sendJson(res, 200, { records: listLastDownloads() })
          } catch (cause) {
            const message =
              cause instanceof Error
                ? cause.message
                : '저장된 검색어를 읽지 못했어요.'
            sendJson(res, 500, { error: message })
          }
          return
        }

        if (url.pathname === '/api/last-download') {
          if (req.method === 'GET') {
            try {
              const record = getLastDownload(url.searchParams.get('q') ?? '')
              sendJson(res, 200, { record })
            } catch (cause) {
              const message =
                cause instanceof Error
                  ? cause.message
                  : '마지막 받은 글을 읽지 못했어요.'
              sendJson(res, 500, { error: message })
            }
            return
          }

          if (req.method === 'DELETE') {
            try {
              const result = deleteLastDownload(url.searchParams.get('q') ?? '')
              sendJson(res, 200, result)
            } catch (cause) {
              const status = cause instanceof SearchError ? cause.status : 500
              const message =
                cause instanceof Error
                  ? cause.message
                  : '저장된 검색어를 지우지 못했어요.'
              sendJson(res, status, { error: message })
            }
            return
          }

          if (req.method === 'PATCH') {
            try {
              const parsed: unknown = JSON.parse((await readBody(req)) || '{}')
              const source = (parsed ?? {}) as Record<string, unknown>
              const patchQuery =
                url.searchParams.get('q') ??
                (typeof source.query === 'string' ? source.query : '')
              let record = null
              if ('note' in source) {
                record = updateLastDownloadNote(patchQuery, source.note)
              } else if ('working' in source) {
                record = updateLastDownloadWorking(patchQuery, source.working)
              } else {
                record = updateLastDownloadSortOrder(
                  patchQuery,
                  typeof source.sortOrder === 'number' ||
                    typeof source.sortOrder === 'string'
                    ? source.sortOrder
                    : url.searchParams.get('sortOrder'),
                )
              }
              sendJson(res, 200, { record })
            } catch (cause) {
              const status = cause instanceof SearchError ? cause.status : 500
              const message =
                cause instanceof Error
                  ? cause.message
                  : '저장하지 못했어요.'
              sendJson(res, status, { error: message })
            }
            return
          }

          if (req.method !== 'PUT' && req.method !== 'POST') {
            res.statusCode = 405
            res.setHeader('Allow', 'GET, PUT, POST, PATCH, DELETE')
            res.end()
            return
          }

          try {
            const input = parseLastDownloadInput(
              JSON.parse((await readBody(req)) || '{}'),
            )
            const record = upsertLastDownload(input)
            sendJson(res, 200, { record })
          } catch (cause) {
            const status = cause instanceof SearchError ? cause.status : 500
            const message =
              cause instanceof Error
                ? cause.message
                : '마지막 받은 글을 저장하지 못했어요.'
            sendJson(res, status, { error: message })
          }
          return
        }

        if (url.pathname === '/api/torrents/stash') {
          if (req.method !== 'POST') {
            res.statusCode = 405
            res.setHeader('Allow', 'POST')
            res.end()
            return
          }
          const controller = new AbortController()
          req.on('aborted', () => controller.abort())
          try {
            const items = parseStashItems(JSON.parse((await readBody(req)) || '{}'))
            const stashed = await stashTorrentFiles(items, controller.signal)
            sendJson(res, 200, { items: stashed })
          } catch (cause) {
            if (controller.signal.aborted) {
              res.statusCode = 499
              res.end()
              return
            }
            const status = cause instanceof SearchError ? cause.status : 500
            const message =
              cause instanceof Error
                ? cause.message
                : '토렌트 파일을 보관하지 못했어요.'
            sendJson(res, status, { error: message })
          }
          return
        }

        if (url.pathname === '/api/downloaded') {
          if (req.method === 'GET') {
            try {
              sendJson(res, 200, { ids: listDownloadedIds() })
            } catch (cause) {
              const message =
                cause instanceof Error
                  ? cause.message
                  : '받은 글 목록을 읽지 못했어요.'
              sendJson(res, 500, { error: message })
            }
            return
          }
          if (req.method === 'POST') {
            try {
              const ids = parseDownloadedIds(await readJsonBody(req))
              rememberDownloaded(ids)
              sendJson(res, 200, { ids: listDownloadedIds() })
            } catch (cause) {
              const status = cause instanceof SearchError ? cause.status : 500
              const message =
                cause instanceof Error
                  ? cause.message
                  : '받은 글을 기록하지 못했어요.'
              sendJson(res, status, { error: message })
            }
            return
          }
          res.statusCode = 405
          res.setHeader('Allow', 'GET, POST')
          res.end()
          return
        }

        if (url.pathname === '/api/pending') {
          if (req.method === 'GET') {
            try {
              sendJson(res, 200, {
                items: listPendingTorrents(),
                count: countPendingTorrents(),
              })
            } catch (cause) {
              const message =
                cause instanceof Error
                  ? cause.message
                  : '미추가 목록을 읽지 못했어요.'
              sendJson(res, 500, { error: message })
            }
            return
          }

          if (req.method === 'DELETE') {
            try {
              const ids = parsePendingIds(
                JSON.parse((await readBody(req)) || '{}'),
              )
              const rows = getPendingByIds(ids)
              if (rows.length === 0) {
                sendJson(res, 400, { error: '고른 미추가 항목이 없어요.' })
                return
              }
              const removedFiles = removeStashedTorrentFiles(
                rows.map((row) => row.filePath),
              )
              const removed = deletePendingByIds(rows.map((row) => row.id))
              sendJson(res, 200, {
                removed,
                removedFiles,
                items: listPendingTorrents(),
                count: countPendingTorrents(),
              })
            } catch (cause) {
              const status = cause instanceof SearchError ? cause.status : 500
              const message =
                cause instanceof Error
                  ? cause.message
                  : '미추가 목록을 지우지 못했어요.'
              sendJson(res, status, {
                error: message,
                items: listPendingTorrents(),
                count: countPendingTorrents(),
              })
            }
            return
          }

          if (req.method !== 'POST') {
            res.statusCode = 405
            res.setHeader('Allow', 'GET, POST, DELETE')
            res.end()
            return
          }

          try {
            const items = parsePendingInputs(JSON.parse((await readBody(req)) || '{}'))
            sendJson(res, 200, {
              items: upsertPendingTorrents(items),
              count: countPendingTorrents(),
            })
          } catch (cause) {
            const status = cause instanceof SearchError ? cause.status : 500
            const message =
              cause instanceof Error
                ? cause.message
                : '미추가 목록을 저장하지 못했어요.'
            sendJson(res, status, { error: message })
          }
          return
        }

        if (url.pathname === '/api/qbittorrent/targets') {
          if (req.method === 'GET') {
            try {
              sendJson(res, 200, { targets: listPublicTargets() })
            } catch (cause) {
              const message =
                cause instanceof Error
                  ? cause.message
                  : 'qBittorrent 대상을 읽지 못했어요.'
              sendJson(res, 500, { error: message })
            }
            return
          }

          if (req.method === 'POST') {
            // 화면에서 보낼 곳을 직접 추가합니다. 비밀번호는 응답에 넣지 않습니다.
            const controller = new AbortController()
            req.on('aborted', () => controller.abort())
            try {
              const added = addQbittorrentTarget(
                await readJsonBody(req),
              )
              sendJson(res, 200, {
                added: {
                  id: added.id,
                  label: added.label,
                  origin: added.origin,
                  source: added.source,
                },
                targets: listPublicTargets(),
              })
            } catch (cause) {
              const status = cause instanceof SearchError ? cause.status : 500
              const message =
                cause instanceof Error
                  ? cause.message
                  : 'qBittorrent 대상을 추가하지 못했어요.'
              sendJson(res, status, { error: message })
            }
            return
          }

          res.statusCode = 405
          res.setHeader('Allow', 'GET, POST')
          res.end()
          return
        }

        // `/api/qbittorrent/targets/<id>` — 수동으로 추가한 대상을 고치거나 지웁니다.
        if (url.pathname.startsWith('/api/qbittorrent/targets/')) {
          try {
            const rawId = decodeURIComponent(
              url.pathname.slice('/api/qbittorrent/targets/'.length),
            )
            const credentialsMatch = /^(.*)\/credentials$/.exec(rawId)
            if (credentialsMatch) {
              if (req.method !== 'PUT') {
                res.statusCode = 405
                res.setHeader('Allow', 'PUT')
                res.end()
                return
              }
              const updated = saveTargetCredentials(
                credentialsMatch[1],
                await readJsonBody(req),
              )
              forgetQbittorrentSession(updated.origin)
              sendJson(res, 200, {
                updated: {
                  id: updated.id,
                  label: updated.label,
                  origin: updated.origin,
                  source: updated.source,
                },
                targets: listPublicTargets(),
              })
              return
            }
            const targetId = rawId
            const body: unknown =
              req.method === 'PUT' ? await readJsonBody(req) : {}

            if (req.method === 'PUT') {
              const { previousOrigin, ...updated } =
                updateQbittorrentTarget(targetId, body)
              // 계정이 바뀌었을 수 있으니 로그인 세션을 버립니다. 주소가 바뀌면 옛 주소도 버립니다.
              forgetQbittorrentSession(updated.origin)
              if (previousOrigin !== updated.origin) {
                forgetQbittorrentSession(previousOrigin)
              }
              sendJson(res, 200, {
                updated: {
                  id: updated.id,
                  label: updated.label,
                  origin: updated.origin,
                  source: updated.source,
                },
                targets: listPublicTargets(),
              })
              return
            }

            if (req.method === 'DELETE') {
              const { removedOrigin, targets } =
                removeQbittorrentTarget(targetId)
              // 지운 대상의 로그인 세션도 버립니다.
              forgetQbittorrentSession(removedOrigin)
              sendJson(res, 200, { targets })
              return
            }

            res.statusCode = 405
            res.setHeader('Allow', 'PUT, DELETE')
            res.end()
          } catch (cause) {
            // 잘못된 퍼센트 인코딩(%ZZ 등)은 사용자 쪽 문제이므로 400으로 돌려줍니다.
            if (cause instanceof URIError) {
              sendJson(res, 400, { error: '대상 id가 올바르지 않아요.' })
              return
            }
            const status = cause instanceof SearchError ? cause.status : 500
            const message =
              cause instanceof Error
                ? cause.message
                : 'qBittorrent 대상을 고치지 못했어요.'
            sendJson(res, status, { error: message })
          }
          return
        }

        if (url.pathname === '/api/qbittorrent/auth-check') {
          if (req.method !== 'POST') {
            res.statusCode = 405
            res.setHeader('Allow', 'POST')
            res.end()
            return
          }
          const controller = new AbortController()
          req.on('aborted', () => controller.abort())
          try {
            const body = (await readJsonBody(req)) as Record<string, unknown>
            const raw = typeof body.origin === 'string' ? body.origin : ''
            const parsed = parseTargetUrl(raw)
            if (!parsed || (parsed.protocol !== 'http:' && parsed.protocol !== 'https:')) {
              sendJson(res, 400, {
                error:
                  'Web UI 주소를 http:// 또는 https:// 로 시작하게 적어 주세요. (예: http://192.168.0.5:8080)',
              })
              return
            }
            const result = await checkQbittorrentAuth(parsed.origin, controller.signal)
            if (controller.signal.aborted) {
              res.statusCode = 499
              res.end()
              return
            }
            sendJson(res, 200, {
              origin: parsed.origin,
              authRequired: result.status === 'auth',
              reachable: result.status !== 'unreachable',
              version: result.version,
              error: 'error' in result ? result.error : '',
            })
          } catch (cause) {
            if (controller.signal.aborted) {
              res.statusCode = 499
              res.end()
              return
            }
            const message =
              cause instanceof Error
                ? cause.message
                : '인증이 필요한지 확인하지 못했어요.'
            sendJson(res, 500, { error: message })
          }
          return
        }

        if (url.pathname === '/api/qbittorrent/probe') {
          if (req.method !== 'GET') {
            res.statusCode = 405
            res.setHeader('Allow', 'GET')
            res.end()
            return
          }
          const controller = new AbortController()
          req.on('aborted', () => controller.abort())
          try {
            const targets = await probeQbittorrentTargets(controller.signal)
            if (controller.signal.aborted) {
              res.statusCode = 499
              res.end()
              return
            }
            sendJson(res, 200, { targets })
          } catch (cause) {
            if (controller.signal.aborted) {
              res.statusCode = 499
              res.end()
              return
            }
            const message =
              cause instanceof Error
                ? cause.message
                : 'qBittorrent 연결을 확인하지 못했어요.'
            sendJson(res, 500, { error: message })
          }
          return
        }

        if (url.pathname === '/api/qbittorrent/add') {
          if (req.method !== 'POST') {
            res.statusCode = 405
            res.setHeader('Allow', 'POST')
            res.end()
            return
          }

          const controller = new AbortController()
          req.on('aborted', () => controller.abort())
          try {
            const body: unknown = JSON.parse((await readBody(req)) || '{}')
            const ids = parsePendingIds(body)
            const rows = getPendingByIds(ids)
            if (rows.length === 0) {
              sendJson(res, 400, { error: '고른 미추가 항목이 없어요.' })
              return
            }
            const targetRaw =
              body && typeof body === 'object' && 'target' in body
                ? (body as { target: unknown }).target
                : ''
            const targetId =
              typeof targetRaw === 'string' ? targetRaw.trim() : ''
            const added = await addTorrentFilesToQbittorrent(
              rows.map((row) => row.filePath),
              targetId || null,
              controller.signal,
            )
            deletePendingByIds(rows.map((row) => row.id))
            sendJson(res, 200, {
              added: added.added,
              origin: added.origin,
              target: added.target,
              items: listPendingTorrents(),
              count: countPendingTorrents(),
            })
          } catch (cause) {
            if (controller.signal.aborted) {
              res.statusCode = 499
              res.end()
              return
            }
            const status = cause instanceof SearchError ? cause.status : 500
            const message =
              cause instanceof Error
                ? cause.message
                : 'qBittorrent에 넣지 못했어요.'
            sendJson(res, status, {
              error: message,
              items: listPendingTorrents(),
              count: countPendingTorrents(),
            })
          }
          return
        }

        if (url.pathname === '/api/cover/file') {
          if (req.method !== 'GET') {
            res.statusCode = 405
            res.setHeader('Allow', 'GET')
            res.end()
            return
          }

          const code = parseCoverCode(url.searchParams)
          if (!code) {
            sendJson(res, 400, { error: '품번이 올바르지 않아요.' })
            return
          }

          const cached = lookupCachedCover(code)
          if (!cached || cached.status !== 'found') {
            sendJson(res, 404, { error: '캐시된 표지가 없어요.' })
            return
          }

          try {
            const body = readFileSync(cached.file)
            sendFile(
              res,
              body,
              {
                'Content-Type': 'image/jpeg',
                'Content-Length': String(body.byteLength),
              },
              'public, max-age=86400',
            )
          } catch (cause) {
            const message =
              cause instanceof Error
                ? cause.message
                : '표지 파일을 읽지 못했어요.'
            sendJson(res, 500, { error: message })
          }
          return
        }

        if (url.pathname === '/api/cover') {
          if (req.method !== 'GET') {
            res.statusCode = 405
            res.setHeader('Allow', 'GET')
            res.end()
            return
          }

          const code = parseCoverCode(url.searchParams)
          if (!code) {
            sendJson(res, 400, { error: '품번이 올바르지 않아요.' })
            return
          }

          const controller = new AbortController()
          req.on('aborted', () => controller.abort())

          try {
            const result = await findCover(code, controller.signal)
            if (controller.signal.aborted) {
              res.statusCode = 499
              res.end()
              return
            }
            if (result.status === 'found') {
              sendJson(res, 200, {
                status: 'found',
                url: `/api/cover/file?code=${encodeURIComponent(code)}`,
              })
              return
            }
            if (result.status === 'unavailable') {
              sendJson(res, 200, {
                status: 'unavailable',
                reason: result.reason,
              })
              return
            }
            sendJson(res, 200, { status: result.status })
          } catch (cause) {
            if (controller.signal.aborted) {
              res.statusCode = 499
              res.end()
              return
            }
            const message =
              cause instanceof Error
                ? cause.message
                : '표지를 찾지 못했어요.'
            sendJson(res, 500, { error: message })
          }
          return
        }

        if (url.pathname === '/api/proxy') {
          if (req.method === 'GET') {
            try {
              sendJson(res, 200, { config: getProxyConfig() })
            } catch (cause) {
              const message =
                cause instanceof Error
                  ? cause.message
                  : '프록시 설정을 읽지 못했어요.'
              sendJson(res, 500, { error: message })
            }
            return
          }

          if (req.method === 'PUT') {
            try {
              const parsed: unknown = JSON.parse((await readBody(req)) || '{}')
              const source = (parsed ?? {}) as Record<string, unknown>
              const config = setProxyConfig(source.mode, source.url)
              sendJson(res, 200, { config })
            } catch (cause) {
              const message =
                cause instanceof Error
                  ? cause.message
                  : '프록시 설정을 저장하지 못했어요.'
              sendJson(res, 400, { error: message })
            }
            return
          }

          res.statusCode = 405
          res.setHeader('Allow', 'GET, PUT')
          res.end()
          return
        }

        if (url.pathname === '/api/translate') {
          if (req.method !== 'POST') {
            res.statusCode = 405
            res.setHeader('Allow', 'POST')
            res.end()
            return
          }

          const controller = new AbortController()
          req.on('aborted', () => controller.abort())

          try {
            const parsed: unknown = JSON.parse((await readBody(req)) || '{}')
            const texts =
              parsed &&
              typeof parsed === 'object' &&
              'texts' in parsed &&
              Array.isArray(parsed.texts)
                ? parsed.texts.filter((item): item is string => typeof item === 'string')
                : []
            if (texts.length > 80) {
              sendJson(res, 400, { error: '한 번에 옮길 문장이 너무 많아요.' })
              return
            }
            const translations = await translateTexts(texts, controller.signal)
            sendJson(res, 200, { translations })
          } catch (cause) {
            if (controller.signal.aborted) {
              res.statusCode = 499
              res.end()
              return
            }
            const message =
              cause instanceof Error
                ? cause.message
                : '번역에 실패했어요. 원문을 그대로 보여 줄게요.'
            sendJson(res, 200, { translations: [], error: message })
          }
          return
        }

        next()
      })
    },
  }
}

/**
 * 개발 서버가 듣는 주소.
 * - NYAA_HOST 미설정(기본): 127.0.0.1 — 이 컴퓨터에서만 접속
 * - NYAA_HOST=0.0.0.0       : 같은 네트워크의 다른 기기에서도 접속
 * - NYAA_HOST=192.168.2.250 : 그 주소에서만 접속
 * 빈 값이 아닌 다른 값은 Vite가 그대로 씁니다. 빈 문자열은 기본값으로 돌아갑니다.
 */
const serverHost = process.env.NYAA_HOST?.trim() || '127.0.0.1'

export default defineConfig({
  plugins: [react(), tailwindcss(), localApiPlugin()],
  resolve: {
    alias: {
      '@': path.resolve(import.meta.dirname, './src'),
    },
  },
  server: {
    host: serverHost,
    port: 48621,
    strictPort: true,
    open: true,
  },
})
