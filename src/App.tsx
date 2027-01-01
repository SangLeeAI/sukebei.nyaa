import { useCallback, useEffect, useMemo, useRef, useState } from 'react'
import {
  ArrowDown,
  ArrowUp,
  ArrowUpDown,
  Bookmark,
  CalendarPlus,
  Download,
  FolderOpen,
  Globe,
  ListTodo,
  LoaderCircle,
  Magnet,
  Search,
  X,
} from 'lucide-react'
import { Badge } from '@/components/ui/badge'
import { Button } from '@/components/ui/button'
import { Checkbox } from '@/components/ui/checkbox'
import { Input } from '@/components/ui/input'
import {
  PendingQbitDialog,
  QbitPromptDialog,
  QbitTargetDialog,
} from '@/components/qbit-dialogs'
import type { TargetFormValue } from '@/components/qbit-target-manager'
import { ConflictDialog } from '@/components/conflict-dialog'
import { ProxySettingsDialog } from '@/components/proxy-settings-dialog'
import { DownloadDirDialog } from '@/components/download-dir-dialog'
import { CoverDialog } from '@/components/cover-dialog'
import { LazyList } from '@/components/lazy-list'
import { PAGE_SIZE_OPTIONS, readPageSize, savePageSize } from '@/lib/page-size'
import {
  SORT_ORDER_OPTIONS,
  readSortOrder,
  saveSortOrder,
  sortListings,
  type SortOrder,
} from '@/lib/sort-order'
import { Select } from '@/components/ui/select'
import { fetchDownloadDir, type DownloadDirConfig } from '@/lib/download-dir'
import { copyText } from '@/lib/clipboard'
import { fetchCover } from '@/lib/cover'
import { extractProductCode } from '@/lib/product-code'
import { SavedQueriesDialog } from '@/components/saved-queries-dialog'
import { categoryLabel } from '@/lib/categories'
import {
  deleteLastDownload,
  fetchLastDownload,
  fetchLastDownloads,
  queryKey,
  saveLastDownload,
  updateLastDownloadNote,
  updateLastDownloadSortOrder,
  updateLastDownloadWorking,
  type LastDownloadRecord,
} from '@/lib/last-download'
import {
  addPendingToQbittorrent,
  addQbittorrentTarget,
  deletePendingTorrents,
  fetchPendingTorrents,
  fetchQbittorrentTargets,
  probeQbittorrentTargets,
  saveQbittorrentCredentials,
  removeQbittorrentTarget,
  savePendingTorrents,
  stashDownloadedTorrents,
  updateQbittorrentTarget,
  type PendingTorrent,
  type ProbedTarget,
  type TargetDetails,
} from '@/lib/pending'
import { searchListings, type Listing, type SearchResponse } from '@/lib/search'
import {
  fetchDownloadedIds,
  rememberDownloadedIds,
} from '@/lib/downloaded'
import {
  formatYmd,
  resolveSince,
  resolveSpan,
  SINCE_SPANS,
  todayYmd,
  type SinceSpanId,
} from '@/lib/since'
import {
  downloadSelectedTorrents,
  type ConflictDecisions,
  type ConflictItem,
} from '@/lib/torrents'
import { isMostlyKorean, translateTexts } from '@/lib/translate'
import { cn } from '@/lib/utils'

const TRANSLATE_CHUNK = 20
const DEFAULT_MIN_SEEDERS = 3

function readQueryParam() {
  const q = new URLSearchParams(window.location.search).get('q')
  return q?.trim() ?? ''
}

function readSinceParam() {
  return resolveSince(new URLSearchParams(window.location.search).get('since'))
}

function readSpanParam() {
  return resolveSpan(new URLSearchParams(window.location.search).get('span'))
}

function rangeLabel(since: string, until: string) {
  return since === until ? since : `${since} – ${until}`
}

function parseMinSeeders(raw: string) {
  const trimmed = raw.trim()
  if (!trimmed) {
    return DEFAULT_MIN_SEEDERS
  }
  const parsed = Number.parseInt(trimmed, 10)
  if (!Number.isFinite(parsed) || parsed < 0) {
    return DEFAULT_MIN_SEEDERS
  }
  return parsed
}

function normalizeSeedDraft(raw: string) {
  return String(parseMinSeeders(raw))
}

function googleSearchUrl(query: string) {
  return `https://www.google.com/search?q=${encodeURIComponent(query)}`
}

function formatDate(iso: string) {
  const date = new Date(iso)
  if (Number.isNaN(date.getTime())) {
    return iso
  }
  return date.toLocaleString('ko-KR', {
    year: 'numeric',
    month: 'short',
    day: 'numeric',
    hour: '2-digit',
    minute: '2-digit',
  })
}

function newestListing(items: Listing[]) {
  return items.reduce((best, item) =>
    item.timestamp > best.timestamp ? item : best,
  )
}

function listingDateYmd(item: Listing) {
  return formatYmd(new Date(item.timestamp * 1000))
}

function stoppedCopy(result: SearchResponse) {
  if (result.stoppedReason === 'page-limit') {
    return '공개 검색이 최신 결과 한도에 닿아, 그날까지 다 보지 못했을 수 있어요. 검색어를 더 구체적으로 줄이면 빠짐없이 보기 쉬워요.'
  }
  if (result.stoppedReason === 'window') {
    return `${result.since}보다 오래된 항목이 나와 여기서 멈췄어요.`
  }
  return '더 이상 다음 페이지가 없어요.'
}

export default function App() {
  const [draft, setDraft] = useState(readQueryParam)
  const [result, setResult] = useState<SearchResponse | null>(null)
  const [status, setStatus] = useState<'idle' | 'loading' | 'error'>('idle')
  const [error, setError] = useState<string | null>(null)
  const [translated, setTranslated] = useState<Record<string, string>>({})
  const [translating, setTranslating] = useState(false)
  const [seedDraft, setSeedDraft] = useState(String(DEFAULT_MIN_SEEDERS))
  const [sinceDraft, setSinceDraft] = useState(readSinceParam)
  const [spanDraft, setSpanDraft] = useState(readSpanParam)
  const [selected, setSelected] = useState<Set<string>>(() => new Set())
  const [downloadedIds, setDownloadedIds] = useState<Set<string>>(() => new Set())
  const [downloading, setDownloading] = useState(false)
  const [downloadNote, setDownloadNote] = useState<string | null>(null)
  const [coverOpen, setCoverOpen] = useState(false)
  const [coverCode, setCoverCode] = useState('')
  const [coverUrl, setCoverUrl] = useState<string | null>(null)
  const [coverBusy, setCoverBusy] = useState(false)
  const [conflictOpen, setConflictOpen] = useState(false)
  const [conflictItems, setConflictItems] = useState<ConflictItem[]>([])
  const [conflictSelected, setConflictSelected] = useState<Set<string>>(
    () => new Set(),
  )
  const conflictResolverRef = useRef<
    ((decisions: ConflictDecisions) => void) | null
  >(null)
  const [lastDownload, setLastDownload] = useState<LastDownloadRecord | null>(
    null,
  )
  const [pendingItems, setPendingItems] = useState<PendingTorrent[]>([])
  const [pendingOpen, setPendingOpen] = useState(false)
  const [pendingSelected, setPendingSelected] = useState<Set<number>>(
    () => new Set(),
  )
  const [qbitPromptOpen, setQbitPromptOpen] = useState(false)
  const [promptIds, setPromptIds] = useState<number[]>([])
  const [qbitBusy, setQbitBusy] = useState(false)
  const [qbitError, setQbitError] = useState<string | null>(null)
  const [qbitTargets, setQbitTargets] = useState<ProbedTarget[]>([])
  const [qbitTargetId, setQbitTargetId] = useState(() => {
    try {
      return window.localStorage.getItem('nyaa.qbitTarget') ?? ''
    } catch {
      return ''
    }
  })
  const [pageSize, setPageSize] = useState(readPageSize)
  const [sortOrder, setSortOrder] = useState(readSortOrder)
  const [qbitProbing, setQbitProbing] = useState(false)
  const [qbitProbeError, setQbitProbeError] = useState<string | null>(null)
  const [proxyOpen, setProxyOpen] = useState(false)
  const [downloadDirOpen, setDownloadDirOpen] = useState(false)
  const [downloadDir, setDownloadDir] = useState<DownloadDirConfig | null>(
    null,
  )
  const [savedOpen, setSavedOpen] = useState(false)
  const [savedQueries, setSavedQueries] = useState<LastDownloadRecord[]>([])
  const [savedQueryCount, setSavedQueryCount] = useState(0)
  const [savedLoading, setSavedLoading] = useState(false)
  const [savedError, setSavedError] = useState<string | null>(null)
  const [deletingQuery, setDeletingQuery] = useState<string | null>(null)
  const [updatingOrderQuery, setUpdatingOrderQuery] = useState<string | null>(
    null,
  )
  const [updatingNoteQuery, setUpdatingNoteQuery] = useState<string | null>(
    null,
  )
  const [noteError, setNoteError] = useState<string | null>(null)
  const [workingBusyQuery, setWorkingBusyQuery] = useState<string | null>(null)
  const [queryKoMap, setQueryKoMap] = useState<Record<string, string>>({})
  const abortRef = useRef<AbortController | null>(null)
  const translateAbortRef = useRef<AbortController | null>(null)
  const downloadAbortRef = useRef<AbortController | null>(null)
  const queryKoRef = useRef<Record<string, string>>({})
  const queryKoInflight = useRef<Set<string>>(new Set())
  const minSeeders = parseMinSeeders(seedDraft)

  const fetchedItems = result?.items ?? []
  const visibleItems = useMemo(
    () =>
      sortListings(
        fetchedItems.filter((item) => item.seeders >= minSeeders),
        sortOrder,
      ),
    [fetchedItems, minSeeders, sortOrder],
  )
  const hasFetchedItems = fetchedItems.length > 0
  const hasVisibleItems = visibleItems.length > 0
  const selectedItems = useMemo(
    () => visibleItems.filter((item) => selected.has(item.id)),
    [selected, visibleItems],
  )
  const selectedCount = selectedItems.length
  const allVisibleSelected =
    hasVisibleItems && visibleItems.every((item) => selected.has(item.id))
  const summary = useMemo(() => {
    if (!result) {
      return null
    }
    if (visibleItems.length === result.itemCount) {
      return `${rangeLabel(result.since, result.until)} · ${visibleItems.length}건 · ${result.pagesFetched}페이지 · 시드 ${minSeeders}↑`
    }
    return `${rangeLabel(result.since, result.until)} · ${visibleItems.length}건 표시 · 전체 ${result.itemCount}건 · 시드 ${minSeeders}↑`
  }, [minSeeders, result, visibleItems.length])
  const matchingLastDownload =
    lastDownload && queryKey(lastDownload.query) === queryKey(draft)
      ? lastDownload
      : null

  const ensureQueryKo = useCallback((raw: string) => {
    const query = queryKey(raw)
    if (!query || isMostlyKorean(query)) {
      return
    }
    if (queryKoRef.current[query] || queryKoInflight.current.has(query)) {
      return
    }
    const controller = new AbortController()
    queryKoInflight.current.add(query)
    void translateTexts([query], controller.signal)
      .then((next) => {
        const translated = next[0]?.trim() ?? ''
        if (
          controller.signal.aborted ||
          !translated ||
          translated === query
        ) {
          return
        }
        if (queryKoRef.current[query] === translated) {
          return
        }
        queryKoRef.current[query] = translated
        setQueryKoMap({ ...queryKoRef.current })
      })
      .catch(() => {})
      .finally(() => {
        queryKoInflight.current.delete(query)
      })
  }, [])

  function queryKoOf(raw: string) {
    const query = queryKey(raw)
    const translated = query ? queryKoMap[query] : undefined
    return translated && translated !== query ? translated : null
  }

  useEffect(() => {
    const query = queryKey(draft)
    if (!query || isMostlyKorean(query)) {
      return
    }
    if (queryKoMap[query] || queryKoInflight.current.has(query)) {
      return
    }
    const timer = window.setTimeout(() => ensureQueryKo(draft), 300)
    return () => window.clearTimeout(timer)
  }, [draft, queryKoMap, ensureQueryKo])

  useEffect(() => {
    if (!result) {
      return
    }
    ensureQueryKo(result.query)
  }, [result, ensureQueryKo])

  useEffect(() => {
    for (const item of savedQueries) {
      ensureQueryKo(item.query)
    }
  }, [savedQueries, ensureQueryKo])

  useEffect(() => {
    for (const item of pendingItems) {
      ensureQueryKo(item.query)
    }
  }, [pendingItems, ensureQueryKo])

  function clearSelection() {
    setSelected(new Set())
  }

  function selectAllVisible() {
    setSelected(new Set(visibleItems.map((item) => item.id)))
    setDownloadNote(null)
  }

  function toggleSelected(id: string, checked: boolean) {
    setSelected((current) => {
      const next = new Set(current)
      if (checked) {
        next.add(id)
      } else {
        next.delete(id)
      }
      return next
    })
    setDownloadNote(null)
  }

  async function openCoverForCode(code: string) {
    setCoverCode(code)
    setCoverOpen(true)
    setCoverBusy(true)
    setCoverUrl(null)
    try {
      const result = await fetchCover(code)
      if (result.status === 'found') {
        setCoverUrl(result.url)
        return
      }
      const copied = await copyText(code)
      setCoverOpen(false)
      if (result.status === 'missing') {
        setDownloadNote(
          `JavBus에 ${code} 표지가 없어요. ${copyNote(code, copied)}`,
        )
      } else if (result.reason === 'blocked') {
        setDownloadNote(
          `JavBus가 잠시 표지 조회를 막고 있어 ${code} 표지를 가져올 수 없어요. 잠시 뒤 다시 눌러 주세요. ${copyNote(code, copied)}`,
        )
      } else {
        setDownloadNote(
          `지금은 ${code} 표지를 가져올 수 없어요. 잠시 뒤 다시 눌러 주세요. ${copyNote(code, copied)}`,
        )
      }
    } catch (cause) {
      setCoverOpen(false)
      const copied = await copyText(code)
      const message =
        cause instanceof Error ? cause.message : '표지를 가져오지 못했어요.'
      setDownloadNote(`${message} ${copyNote(code, copied)}`)
    } finally {
      setCoverBusy(false)
    }
  }

  async function downloadChecked() {
    if (selectedCount === 0 || downloading) {
      return
    }

    const items = selectedItems
    if (items.length === 0) {
      return
    }

    downloadAbortRef.current?.abort()
    const controller = new AbortController()
    downloadAbortRef.current = controller
    // 저장 폴더를 직접 지정했으면 서버 컴퓨터의 그 폴더에 넣습니다. 기본값이면 기존 방식 그대로.
    const saveToServer = downloadDir !== null && downloadDir.source !== 'default'
    setDownloading(true)
    setDownloadNote(
      saveToServer
        ? items.length === 1
          ? '서버 저장 폴더에 토렌트 파일을 받는 중…'
          : '서버 저장 폴더에 토렌트 파일을 각각 넣는 중…'
        : items.length === 1
          ? '토렌트 파일을 받는 중…'
          : '저장할 폴더를 고르면 토렌트 파일을 각각 넣습니다…',
    )

    try {
      const outcome = await downloadSelectedTorrents(items, {
        signal: controller.signal,
        saveToServer,
        serverDirectory: downloadDir?.directory,
        onProgress: (done, total) => {
          setDownloadNote(
            saveToServer
              ? `서버 저장 폴더에 넣는 중… ${done}/${total}`
              : `선택한 폴더에 저장하는 중… ${done}/${total}`,
          )
        },
        onConflict: (conflicts) =>
          new Promise<ConflictDecisions>((resolve) => {
            // 다이얼로그를 열고 사용자가 결정할 때까지 기다립니다.
            conflictResolverRef.current = resolve
            setConflictItems(conflicts)
            setConflictSelected(new Set(conflicts.map((item) => item.id)))
            setConflictOpen(true)
          }),
      })
      if (controller.signal.aborted) {
        return
      }
      if (outcome.cancelled) {
        setDownloadNote('저장을 취소했어요.')
        return
      }
      const conflictSkipped = outcome.conflictSkipped ?? 0
      if (outcome.conflictSkipped && outcome.saved === 0) {
        setDownloadNote(
          `이미 있는 파일 ${conflictSkipped}개를 건너뛰었어요. 새로 받은 파일은 없어요.`,
        )
        return
      }
      let doneNote: string
      if (outcome.skipped > 0) {
        doneNote = `${outcome.saved}개 토렌트를 저장했어요. ${outcome.skipped}개는 파일이 없어 건너뛰었어요.${
          conflictSkipped > 0 ? ` 이미 있는 ${conflictSkipped}개도 건너뛰었어요.` : ''
        }${outcome.directory ? ` (${outcome.directory})` : ''}`
      } else if (conflictSkipped > 0) {
        doneNote = `토렌트 파일 ${outcome.saved}개를 저장했어요. 이미 있는 ${conflictSkipped}개는 건너뛰었어요.${
          outcome.directory ? ` (${outcome.directory})` : ''
        }`
      } else if (outcome.method === 'downloads' && outcome.directory) {
        doneNote = `토렌트 파일 ${outcome.saved}개를 서버 컴퓨터의 ${outcome.directory} 에 저장했어요.`
      } else if (outcome.method === 'folder') {
        doneNote = `토렌트 파일 ${outcome.saved}개를 선택한 폴더에 저장했어요.`
      } else {
        doneNote =
          outcome.saved === 1
            ? '토렌트 파일 1개를 저장했어요.'
            : `토렌트 파일 ${outcome.saved}개를 저장했어요.`
      }

      const savedItems = outcome.savedItems ?? []
      const query = result?.query ?? draft.trim()
      if (savedItems.length > 0) {
        const savedIds = savedItems.map((item) => item.id)
        setDownloadedIds((current) => {
          const next = new Set(current)
          for (const id of savedIds) {
            next.add(id)
          }
          return next
        })
        try {
          const ids = await rememberDownloadedIds(savedIds)
          setDownloadedIds(new Set(ids))
        } catch {
          // 기록에 실패해도 방금 받은 표시는 이번 화면에 남깁니다.
        }
      }
      // 저장 뒤에도 기록·보관이 남아 있으니, 끝날 때까지 그렇다고 알려 둡니다.
      setDownloadNote(
        savedItems.length > 0 && query
          ? `${doneNote} qBittorrent 목록에 정리하는 중…`
          : doneNote,
      )
      if (savedItems.length > 0 && query) {
        const newest = newestListing(savedItems)
        try {
          const recorded = await saveLastDownload({
            query,
            title: newest.title,
            titleKo: translated[newest.title] ?? newest.title,
            date: listingDateYmd(newest),
            iso: newest.date,
            id: newest.id,
            timestamp: newest.timestamp,
          })
          if (recorded) {
            setLastDownload(recorded)
            try {
              const rows = await fetchLastDownloads()
              setSavedQueries(rows)
              setSavedQueryCount(rows.length)
            } catch {}
          }
        } catch (recordError) {
          console.warn('last download record failed', recordError)
        }
      }

      if (savedItems.length > 0 && query) {
        try {
          const stashed = await stashDownloadedTorrents(
            query,
            savedItems.map((item) => ({
              itemId: item.id,
              query,
              title: item.title,
              titleKo: translated[item.title] ?? item.title,
              date: listingDateYmd(item),
              iso: item.date,
              timestamp: item.timestamp,
              torrentBase64: outcome.torrentBase64ById?.[item.id],
              filePath: '',
            })),
          )
          const pendingRows = await savePendingTorrents(
            stashed.map((item) => ({
              itemId: item.itemId,
              query: item.query,
              title: item.title,
              titleKo: item.titleKo,
              date: item.date,
              iso: item.iso,
              timestamp: item.timestamp,
              filePath: item.filePath,
            })),
          )
          setPendingItems(pendingRows)
          setDownloadNote(doneNote)
          const justIds = pendingRows
            .filter((row) =>
              savedItems.some((item) => item.id === row.itemId),
            )
            .map((row) => row.id)
          setPromptIds(justIds)
          setQbitError(null)
          setQbitPromptOpen(true)
          void probeQbitTargets()
        } catch (stashError) {
          setDownloadNote(
            stashError instanceof Error
              ? `${stashError.message} 파일은 저장됐지만 qBittorrent 목록에 넣지 못했어요.`
              : '파일은 저장됐지만 qBittorrent 목록에 넣지 못했어요.',
          )
        }
      }
    } catch (cause) {
      if (controller.signal.aborted) {
        return
      }
      setDownloadNote(
        cause instanceof Error
          ? cause.message
          : '토렌트 파일을 받지 못했어요.',
      )
    } finally {
      if (!controller.signal.aborted) {
        setDownloading(false)
      }
    }
  }

  async function addIdsToQbittorrent(ids: number[]) {
    if (ids.length === 0 || qbitBusy) {
      return false
    }
    const target = qbitTargets.find((entry) => entry.id === qbitTargetId)
    setQbitBusy(true)
    setQbitError(null)
    try {
      const result = await addPendingToQbittorrent(ids, target?.id ?? null)
      setPendingItems(result.items)
      setPendingSelected((current) => {
        const remaining = new Set(result.items.map((item) => item.id))
        return new Set([...current].filter((id) => remaining.has(id)))
      })
      setDownloadNote(
        `${result.target?.label ?? 'qBittorrent'}에 토렌트 ${result.added}개를 추가했어요.`,
      )
      return true
    } catch (cause) {
      setQbitError(
        cause instanceof Error
          ? cause.message
          : 'qBittorrent에 넣지 못했어요.',
      )
      return false
    } finally {
      setQbitBusy(false)
    }
  }

  async function deletePendingSelection() {
    const ids = [...pendingSelected]
    if (ids.length === 0 || qbitBusy) {
      return
    }
    const ok = window.confirm(
      `고른 토렌트 ${ids.length}개를 미추가 목록에서 지울까요?\n보관 폴더의 토렌트 파일도 함께 지워집니다.`,
    )
    if (!ok) {
      return
    }
    setQbitBusy(true)
    setQbitError(null)
    try {
      const result = await deletePendingTorrents(ids)
      setPendingItems(result.items)
      setPendingSelected(new Set())
      setDownloadNote(
        `미추가 목록에서 토렌트 ${result.removed}개를 지웠어요.`,
      )
    } catch (cause) {
      setQbitError(
        cause instanceof Error
          ? cause.message
          : '미추가 목록을 지우지 못했어요.',
      )
    } finally {
      setQbitBusy(false)
    }
  }

  function applyLastDownloadSince() {
    if (!lastDownload) {
      return
    }
    applySinceDate(resolveSince(lastDownload.date))
  }

  /** 시작일을 바꾸고, 검색어가 있으면 그 날짜와 지금 기간으로 다시 찾습니다. */
  function applySinceDate(next: string) {
    const date = resolveSince(next)
    setSinceDraft(date)
    if (draft.trim()) {
      void runSearch(draft, date, spanDraft)
    }
  }

  /** 시작일은 그대로 두고, 시작일부터 볼 기간만 바꿉니다. */
  function applySinceSpan(id: SinceSpanId) {
    setSpanDraft(id)
    if (draft.trim()) {
      void runSearch(draft, resolveSince(sinceDraft), id)
    }
  }

  async function openSavedQueries() {
    setSavedOpen(true)
    setSavedLoading(true)
    setSavedError(null)
    try {
      const rows = await fetchLastDownloads()
      setSavedQueries(rows)
      setSavedQueryCount(rows.length)
    } catch (cause) {
      setSavedError(
        cause instanceof Error
          ? cause.message
          : '저장된 검색어를 읽지 못했어요.',
      )
    } finally {
      setSavedLoading(false)
    }
  }

  function applySavedQuery(record: LastDownloadRecord) {
    // 시작일은 마지막 받은 글이 아니라, 지금 지정한 시작일과 기간을 그대로 씁니다.
    setDraft(record.query)
    setLastDownload(record)
    setSavedOpen(false)
    void runSearch(record.query, resolveSince(sinceDraft), spanDraft)
  }

  async function handleDeleteSavedQuery(record: LastDownloadRecord) {
    setDeletingQuery(record.query)
    setSavedError(null)
    try {
      await deleteLastDownload(record.query)
      const rows = await fetchLastDownloads()
      setSavedQueries(rows)
      setSavedQueryCount(rows.length)
      setLastDownload((prev) =>
        prev && queryKey(prev.query) === queryKey(record.query) ? null : prev,
      )
    } catch (cause) {
      setSavedError(
        cause instanceof Error
          ? cause.message
          : '저장된 검색어를 지우지 못했어요.',
      )
    } finally {
      setDeletingQuery(null)
    }
  }

  async function handleUpdateOrder(
    record: LastDownloadRecord,
    sortOrder: number,
  ) {
    setUpdatingOrderQuery(record.query)
    setSavedError(null)
    try {
      const updated = await updateLastDownloadSortOrder(
        record.query,
        sortOrder,
      )
      const rows = await fetchLastDownloads()
      setSavedQueries(rows)
      if (
        updated &&
        lastDownload &&
        queryKey(lastDownload.query) === queryKey(record.query)
      ) {
        setLastDownload(updated)
      }
    } catch (cause) {
      setSavedError(
        cause instanceof Error
          ? cause.message
          : '오더 번호를 저장하지 못했어요.',
      )
    } finally {
      setUpdatingOrderQuery(null)
    }
  }

  async function handleUpdateNote(record: LastDownloadRecord, note: string) {
    setUpdatingNoteQuery(record.query)
    setNoteError(null)
    try {
      const updated = await updateLastDownloadNote(record.query, note)
      const rows = await fetchLastDownloads()
      setSavedQueries(rows)
      if (
        updated &&
        lastDownload &&
        queryKey(lastDownload.query) === queryKey(record.query)
      ) {
        setLastDownload(updated)
      }
    } catch (cause) {
      setNoteError(
        cause instanceof Error
          ? cause.message
          : '비고를 저장하지 못했어요.',
      )
    } finally {
      setUpdatingNoteQuery(null)
    }
  }

  async function handleToggleWorking(record: LastDownloadRecord) {
    setWorkingBusyQuery(record.query)
    setNoteError(null)
    try {
      const updated = await updateLastDownloadWorking(
        record.query,
        !record.working,
      )
      const rows = await fetchLastDownloads()
      setSavedQueries(rows)
      if (
        updated &&
        lastDownload &&
        queryKey(lastDownload.query) === queryKey(record.query)
      ) {
        setLastDownload(updated)
      }
    } catch (cause) {
      setNoteError(
        cause instanceof Error
          ? cause.message
          : '작업중 표시를 바꾸지 못했어요.',
      )
    } finally {
      setWorkingBusyQuery(null)
    }
  }

  async function runSearch(
    raw: string,
    sinceValue = resolveSince(sinceDraft),
    spanValue = spanDraft,
  ) {
    const query = raw.trim()
    if (!query) {
      setError('검색어를 입력하세요.')
      setStatus('error')
      setResult(null)
      setTranslated({})
      clearSelection()
      return
    }

    abortRef.current?.abort()
    translateAbortRef.current?.abort()
    downloadAbortRef.current?.abort()
    const controller = new AbortController()
    abortRef.current = controller

    const next = new URL(window.location.href)
    next.searchParams.set('q', query)
    next.searchParams.set('since', sinceValue)
    next.searchParams.set('span', spanValue)
    window.history.replaceState(
      {},
      '',
      `${next.pathname}?${next.searchParams.toString()}`,
    )

    setStatus('loading')
    setError(null)
    setTranslated({})
    setTranslating(false)
    clearSelection()
    setDownloadNote(null)
    setDownloading(false)

    try {
      const payload = await searchListings(
        query,
        sinceValue,
        spanValue,
        controller.signal,
      )
      setResult(payload)
      setStatus('idle')
    } catch (cause) {
      if (controller.signal.aborted) {
        return
      }
      setResult(null)
      setStatus('error')
      setError(
        cause instanceof Error
          ? cause.message
          : '목록을 불러오지 못했어요. 잠시 후 다시 시도해 주세요.',
      )
    }
  }

  useEffect(() => {
    const initial = readQueryParam()
    if (initial) {
      void runSearch(initial)
    }
    return () => {
      abortRef.current?.abort()
      translateAbortRef.current?.abort()
      downloadAbortRef.current?.abort()
    }
  }, [])

  useEffect(() => {
    void fetchPendingTorrents()
      .then(({ items }) => setPendingItems(items))
      .catch(() => {
        setPendingItems([])
      })
  }, [])

  // 예전에 받은 글 번호. 검색 결과에 다시 나오면 "받음"을 붙입니다.
  useEffect(() => {
    const controller = new AbortController()
    void fetchDownloadedIds(controller.signal)
      .then((ids) => {
        if (!controller.signal.aborted) {
          setDownloadedIds(new Set(ids))
        }
      })
      .catch(() => {
        // 기록을 못 읽어도 검색은 그대로 합니다.
      })
    return () => controller.abort()
  }, [])

  // 서버 컴퓨터의 토렌트 저장 폴더. 직접 지정했으면(기본값 아니면) 확인 문구와 저장 경로에 씁니다.
  useEffect(() => {
    const controller = new AbortController()
    void fetchDownloadDir(controller.signal)
      .then((config) => {
        if (!controller.signal.aborted) {
          setDownloadDir(config)
        }
      })
      .catch(() => {
        // 읽지 못해도 기존 방식(이 기기의 폴더 선택)으로 동작합니다.
      })
    return () => controller.abort()
  }, [])

  // 보낼 qBittorrent 목록(환경 변수 + 화면에서 추가한 곳). 실패해도 앱은 그대로 쓸 수 있습니다.
  const loadQbitTargets = useCallback(async (signal?: AbortSignal) => {
    try {
      const targets = await fetchQbittorrentTargets(signal)
      if (signal?.aborted) {
        return targets
      }
      setQbitTargets((current) => {
        // 이미 확인된 연결 상태는 주소가 같은 대상에 한해 유지합니다.
        const probed = new Map(
          current.map((row) => [`${row.id}|${row.origin}`, row]),
        )
        return targets.map((target) => ({
          ...(probed.get(`${target.id}|${target.origin}`) ?? {
            version: '',
            error: '',
          }),
          ...target,
        }))
      })
      // 골라 두었던 대상이 목록에서 없어졌으면 선택을 풉니다.
      setQbitTargetId((current) => {
        if (current && !targets.some((target) => target.id === current)) {
          return ''
        }
        return current
      })
      return targets
    } catch {
      if (signal?.aborted) {
        return []
      }
      // 목록을 못 읽으면 빈 목록이고, 대화상자에서 안내합니다.
      setQbitTargets([])
      return []
    }
  }, [])

  // 보낼 곳을 직접 추가·수정·삭제하는 창.
  const [qbitManageOpen, setQbitManageOpen] = useState(false)
  const [qbitManageTargets, setQbitManageTargets] = useState<TargetDetails[]>([])
  const [qbitManageBusy, setQbitManageBusy] = useState(false)
  const [qbitManageError, setQbitManageError] = useState<string | null>(null)

  /** 추가·수정·삭제 공통: 진행 중 표시를 맡습니다. 폼 안 오류는 폼이 직접 받도록 실패를 그대로 던집니다. */
  async function withQbitManage(task: () => Promise<void>) {
    setQbitManageBusy(true)
    setQbitManageError(null)
    try {
      await task()
    } catch (cause) {
      setQbitManageError(
        cause instanceof Error ? cause.message : '저장하지 못했어요.',
      )
      throw cause
    } finally {
      setQbitManageBusy(false)
    }
  }

  async function openQbitManage() {
    setQbitManageError(null)
    setQbitManageOpen(true)
    try {
      const targets = await fetchQbittorrentTargets()
      setQbitManageTargets(targets)
    } catch (cause) {
      setQbitManageError(
        cause instanceof Error
          ? cause.message
          : '보낼 곳 목록을 읽지 못했어요.',
      )
    }
  }

  async function qbitManageAdd(value: TargetFormValue) {
    const result = await addQbittorrentTarget(value)
    setQbitManageTargets(result.targets)
    await loadQbitTargets()
    // 새로 추가한 곳을 바로 골라 두고, 실제로 연결되는지 확인합니다.
    if (result.addedId) {
      setQbitTargetId(result.addedId)
      void probeQbitTargets()
    }
  }

  async function qbitManageUpdate(id: string, value: TargetFormValue) {
    const result = await updateQbittorrentTarget(id, value)
    setQbitManageTargets(result.targets)
    await loadQbitTargets()
    // 주소나 계정이 바뀌었을 수 있으니 연결 상태를 다시 확인합니다.
    void probeQbitTargets()
  }

  async function qbitManageRemove(id: string, label: string) {
    const ok = window.confirm(
      `"${label}" 을(를) 보낼 곳에서 지울까요?\n이미 qBittorrent에 들어 있는 토렌트는 그대로 있습니다.`,
    )
    if (!ok) {
      return
    }
    const result = await removeQbittorrentTarget(id)
    setQbitManageTargets(result.targets)
    await loadQbitTargets()
  }

  useEffect(() => {
    const controller = new AbortController()
    void loadQbitTargets(controller.signal)
    return () => controller.abort()
  }, [loadQbitTargets])

  // 마지막으로 고른 대상을 기억합니다.
  useEffect(() => {
    try {
      if (qbitTargetId) {
        window.localStorage.setItem('nyaa.qbitTarget', qbitTargetId)
      } else {
        window.localStorage.removeItem('nyaa.qbitTarget')
      }
    } catch {
      // 저장소를 쓸 수 없어도 동작에는 영향이 없습니다.
    }
  }, [qbitTargetId])

  async function saveQbitCredentials(
    id: string,
    username: string,
    password: string,
  ) {
    await saveQbittorrentCredentials(id, { username, password })
    await loadQbitTargets()
    await probeQbitTargets()
  }

  async function probeQbitTargets() {
    if (qbitProbing) {
      return
    }
    setQbitProbing(true)
    setQbitProbeError(null)
    const controller = new AbortController()
    try {
      const probed = await probeQbittorrentTargets(controller.signal)
      if (controller.signal.aborted) {
        return
      }
      setQbitTargets(probed)
    } catch (cause) {
      if (controller.signal.aborted) {
        return
      }
      setQbitProbeError(
        cause instanceof Error ? cause.message : '연결을 확인하지 못했어요.',
      )
    } finally {
      setQbitProbing(false)
    }
  }

  useEffect(() => {
    const controller = new AbortController()
    void fetchLastDownloads(controller.signal)
      .then((rows) => {
        if (controller.signal.aborted) {
          return
        }
        setSavedQueries(rows)
        setSavedQueryCount(rows.length)
      })
      .catch(() => {
        if (controller.signal.aborted) {
          return
        }
      })
    return () => controller.abort()
  }, [])

  useEffect(() => {
    const q = queryKey(draft)
    if (!q) {
      setLastDownload(null)
      return
    }

    const controller = new AbortController()
    const timer = window.setTimeout(() => {
      void fetchLastDownload(q, controller.signal)
        .then((record) => {
          if (controller.signal.aborted) {
            return
          }
          setLastDownload((current) => {
            if (record) {
              return record
            }
            if (current && queryKey(current.query) === q) {
              return current
            }
            return null
          })
        })
        .catch(() => {
          if (controller.signal.aborted) {
            return
          }
          setLastDownload((current) =>
            current && queryKey(current.query) === q ? current : null,
          )
        })
    }, 200)

    return () => {
      controller.abort()
      window.clearTimeout(timer)
    }
  }, [draft])

  useEffect(() => {
    if (!result?.items.length) {
      setTranslating(false)
      return
    }

    const unique = [...new Set(result.items.map((item) => item.title))]
    const categories = [
      ...new Set(
        result.items
          .map((item) => item.category)
          .filter((category) => categoryLabel(category) === category),
      ),
    ]
    const pending = [...unique, ...categories]
    if (pending.length === 0) {
      return
    }

    const controller = new AbortController()
    translateAbortRef.current?.abort()
    translateAbortRef.current = controller
    setTranslating(true)

    void (async () => {
      try {
        for (let offset = 0; offset < pending.length; offset += TRANSLATE_CHUNK) {
          if (controller.signal.aborted) {
            return
          }
          const slice = pending.slice(offset, offset + TRANSLATE_CHUNK)
          const next = await translateTexts(slice, controller.signal)
          setTranslated((current) => {
            const merged = { ...current }
            slice.forEach((original, index) => {
              merged[original] = next[index] ?? original
            })
            return merged
          })
        }
      } catch (cause) {
        if (controller.signal.aborted) {
          return
        }
        console.warn('translation fallback to original', cause)
      } finally {
        if (!controller.signal.aborted) {
          setTranslating(false)
        }
      }
    })()

    return () => {
      controller.abort()
    }
  }, [result])

  return (
    <div className="min-h-svh bg-muted/40">
      <div className="mx-auto flex w-full max-w-6xl flex-col gap-6 px-4 py-6 md:px-6 md:py-10">
        <header className="space-y-4">
          <div className="flex flex-col gap-3 sm:flex-row sm:items-start sm:justify-between">
            <div className="space-y-2">
              <p className="text-sm font-medium text-primary">Nyaa</p>
              <h1 className="font-heading text-3xl tracking-tight md:text-4xl">
                sukebei 검색
              </h1>
              <p className="max-w-2xl text-sm text-muted-foreground md:text-base">
                사이트 검색창에 넣는 것과 같은 검색어를 입력하세요. 시작일부터
                하루, 일주일 후, 한달 후, 오늘까지 공개 검색으로 모으고, 제목은 한국어로 옮겨 보여 줍니다.
              </p>
            </div>
            <div className="flex shrink-0 flex-col gap-2 sm:items-end">
              <Button
                type="button"
                variant="outline"
                data-testid="open-saved-queries"
                data-saved-query-count={savedQueryCount}
                onClick={() => void openSavedQueries()}
              >
                <Bookmark data-icon="inline-start" />
                저장된 검색어 ({savedQueryCount})
              </Button>
              <Button
                type="button"
                variant="outline"
                data-testid="open-pending"
                onClick={() => {
                  setQbitError(null)
                  setPendingOpen(true)
                  void probeQbitTargets()
                }}
              >
                <ListTodo data-icon="inline-start" />
                미추가 파일 다운로드
                {pendingItems.length > 0 ? ` (${pendingItems.length})` : ''}
              </Button>
              <Button
                type="button"
                variant="outline"
                data-testid="open-proxy-settings"
                onClick={() => setProxyOpen(true)}
              >
                <Globe data-icon="inline-start" />
                프록시 설정
              </Button>
              <Button
                type="button"
                variant="outline"
                data-testid="open-download-dir"
                title={
                  downloadDir
                    ? `서버 컴퓨터의 ${downloadDir.directory} 에 저장`
                    : '서버 컴퓨터의 저장 폴더를 정합니다'
                }
                onClick={() => setDownloadDirOpen(true)}
              >
                <FolderOpen data-icon="inline-start" />
                저장 폴더
              </Button>
            </div>
          </div>

          <form
            className="flex flex-col gap-2 sm:flex-row sm:items-stretch"
            onSubmit={(event) => {
              event.preventDefault()
              void runSearch(draft)
            }}
          >
            <label className="sr-only" htmlFor="nyaa-query">
              검색어
            </label>
            <Input
              id="nyaa-query"
              value={draft}
              onChange={(event) => setDraft(event.target.value)}
              placeholder="sukebei.nyaa.si와 같은 검색어"
              className="h-12 min-w-0 flex-1 text-base"
              autoComplete="off"
              autoFocus
              disabled={status === 'loading'}
            />
            <div className="flex min-h-12 shrink-0 flex-wrap items-center gap-2 rounded-lg border border-input px-3 py-1 sm:h-12 sm:flex-nowrap sm:py-0 sm:w-auto">
              <label
                htmlFor="since-preset"
                className="shrink-0 text-sm font-medium text-muted-foreground"
              >
                시작일
              </label>
              <div className="w-[8.75rem] shrink-0">
                <Select
                  id="since-preset"
                  data-testid="since-preset"
                  aria-label="시작일부터 볼 기간"
                  className="h-11 border-0 bg-transparent shadow-none focus-visible:ring-0"
                  value={spanDraft}
                  disabled={status === 'loading'}
                  onChange={(event) => {
                    applySinceSpan(resolveSpan(event.target.value))
                  }}
                >
                  {SINCE_SPANS.map((span) => (
                    <option key={span.id} value={span.id}>
                      {span.label}
                    </option>
                  ))}
                </Select>
              </div>
              <Input
                id="since-date"
                type="date"
                max={todayYmd()}
                value={sinceDraft}
                onChange={(event) => applySinceDate(event.target.value)}
                aria-label="검색 시작일"
                className="h-11 w-[11.5rem] border-0 bg-transparent px-0 text-base shadow-none focus-visible:ring-0 md:text-sm"
                disabled={status === 'loading'}
              />
            </div>
            <div className="flex h-12 shrink-0 items-center gap-2 rounded-lg border border-input px-3 sm:w-32">
              <label
                htmlFor="min-seeders"
                className="shrink-0 text-sm font-medium text-muted-foreground"
              >
                시드
              </label>
              <Input
                id="min-seeders"
                type="number"
                inputMode="numeric"
                min={0}
                step={1}
                value={seedDraft}
                onChange={(event) => setSeedDraft(event.target.value)}
                onBlur={() => setSeedDraft(normalizeSeedDraft(seedDraft))}
                aria-label="최소 시드 수"
                className="h-11 border-0 bg-transparent px-0 text-base shadow-none focus-visible:ring-0 md:text-base"
                disabled={status === 'loading'}
              />
            </div>
            <Button
              type="submit"
              size="lg"
              className="h-12 px-5 sm:w-auto"
              disabled={status === 'loading'}
            >
              {status === 'loading' ? (
                <LoaderCircle className="animate-spin" data-icon="inline-start" />
              ) : (
                <Search data-icon="inline-start" />
              )}
              검색
            </Button>
          </form>

          {queryKoOf(draft) ? (
            <p
              data-testid="query-translation"
              className="text-sm text-muted-foreground"
            >
              <a
                href={googleSearchUrl(draft.trim())}
                target="_blank"
                rel="noreferrer"
                data-testid="query-google-search"
                title={`${draft.trim()} 구글에서 검색`}
                className="font-medium text-foreground underline-offset-2 hover:underline"
              >
                {draft.trim()}
              </a>{' '}
              → {queryKoOf(draft)}
            </p>
          ) : null}

          {matchingLastDownload ? (
            <div
              data-testid="last-download-card"
              className="flex flex-col gap-3 rounded-xl border bg-card p-3 sm:flex-row sm:items-start sm:justify-between"
            >
              <div className="min-w-0 space-y-1">
                <div className="flex items-center gap-2">
                  <Checkbox
                    data-testid="query-working-toggle"
                    checked={matchingLastDownload.working}
                    disabled={workingBusyQuery === matchingLastDownload.query}
                    onCheckedChange={() =>
                      void handleToggleWorking(matchingLastDownload)
                    }
                    aria-label="이 검색어 작업중 표시"
                  />
                  <p
                    className={cn(
                      'text-xs font-medium',
                      matchingLastDownload.working
                        ? 'text-primary'
                        : 'text-muted-foreground',
                    )}
                  >
                    작업중
                  </p>
                </div>
                <p className="text-xs font-medium text-muted-foreground">
                  이 검색에서 마지막으로 받은 글 · {matchingLastDownload.date}
                </p>
                <p
                  className="font-medium leading-snug"
                  title={matchingLastDownload.title}
                  data-testid="last-download-title"
                >
                  {matchingLastDownload.titleKo}
                </p>
                {matchingLastDownload.titleKo !== matchingLastDownload.title ? (
                  <p className="break-all text-xs text-muted-foreground">
                    {matchingLastDownload.title}
                  </p>
                ) : null}
                <p className="text-xs text-muted-foreground">
                  {formatDate(matchingLastDownload.iso)} · 시작일로 넣으면 이 날짜부터
                  다시 찾습니다.
                </p>
                <QueryNoteInput
                  key={`${matchingLastDownload.query}:${matchingLastDownload.note}`}
                  record={matchingLastDownload}
                  saving={updatingNoteQuery === matchingLastDownload.query}
                  onSave={(note) =>
                    void handleUpdateNote(matchingLastDownload, note)
                  }
                />
              </div>
              <Button
                type="button"
                variant="outline"
                size="sm"
                data-testid="apply-since"
                className="shrink-0"
                onClick={applyLastDownloadSince}
                disabled={status === 'loading'}
              >
                <CalendarPlus data-icon="inline-start" />
                이 날짜를 시작일로
              </Button>
            </div>
          ) : null}

          {noteError ? (
            <p
              role="alert"
              data-testid="note-error"
              className="text-sm text-destructive"
            >
              {noteError}
            </p>
          ) : null}
        </header>

        {status === 'error' && error ? (
          <p
            role="alert"
            className="rounded-xl border border-destructive/30 bg-destructive/10 px-4 py-3 text-sm text-destructive"
          >
            {error}
          </p>
        ) : null}

        {status === 'loading' ? (
          <div className="flex flex-col items-center gap-3 rounded-xl border border-dashed bg-card px-4 py-16 text-center">
            <LoaderCircle className="size-8 animate-spin text-muted-foreground" />
            <p className="font-medium">목록을 불러오는 중…</p>
            <p className="max-w-md text-sm text-muted-foreground">
              최신 페이지부터 순서대로 확인합니다. 사이트가 최신 1000건만 보여 주면
              검색어를 나눠, 고른 시작일까지 다시 찾습니다.
            </p>
          </div>
        ) : null}

        {status !== 'loading' && status !== 'error' && !result ? (
          <div className="rounded-xl border border-dashed bg-card px-4 py-16 text-center">
            <Search className="mx-auto mb-3 size-8 text-muted-foreground" />
            <p className="font-medium">검색어를 입력하세요</p>
            <p className="mx-auto mt-1 max-w-md text-sm text-muted-foreground">
              예: 작품명, 제작사, 숫자 코드. 결과는 이 컴퓨터의 개발 서버가
              sukebei.nyaa.si 공개 검색을 대신 요청합니다.
            </p>
          </div>
        ) : null}

        {status !== 'loading' && result && !hasFetchedItems ? (
          <div className="rounded-xl border border-dashed bg-card px-4 py-16 text-center">
            <p className="font-medium">시작일 이후 맞는 결과가 없어요</p>
            <p className="mx-auto mt-1 max-w-md text-sm text-muted-foreground">
              “{result.query}”{queryKoOf(result.query) ? ` (${queryKoOf(result.query)})` : ''}
              에 해당하는 글이 {rangeLabel(result.since, result.until)} 사이에 없습니다.
              {result.stoppedReason === 'page-limit'
                ? ' 공개 검색 한도 때문에 그날 결과를 다 가져오지 못했을 수 있어요.'
                : ' 시작일을 바꾸거나 다른 검색어를 시도해 보세요.'}
            </p>
          </div>
        ) : null}

        {status !== 'loading' && result && hasFetchedItems && !hasVisibleItems ? (
          <div className="rounded-xl border border-dashed bg-card px-4 py-16 text-center">
            <p className="font-medium">시드 {minSeeders}개 이상인 항목이 없어요</p>
            <p className="mx-auto mt-1 max-w-md text-sm text-muted-foreground">
              최근 {result.itemCount}건 가운데 시드가 {minSeeders} 이상인 글이
              없습니다. 시드 숫자를 낮춰 보세요.
            </p>
          </div>
        ) : null}

        {status !== 'loading' && result && hasVisibleItems ? (
          <section className="space-y-3">
            <div className="flex flex-col gap-1 md:flex-row md:items-end md:justify-between">
              <div>
                <h2 className="font-heading text-lg">
                  “{result.query}” {rangeLabel(result.since, result.until)}
                  {queryKoOf(result.query) ? (
                    <span
                      data-testid="result-query-translation"
                      className="ml-2 align-middle text-sm font-normal text-muted-foreground"
                    >
                      {queryKoOf(result.query)}
                    </span>
                  ) : null}
                </h2>
                <p className="text-sm text-muted-foreground">{summary}</p>
              </div>
              <p className="text-xs text-muted-foreground md:max-w-sm md:text-right">
                {translating
                  ? '제목을 한국어로 옮기는 중… 실패하면 원문을 그대로 둡니다.'
                  : stoppedCopy(result)}
              </p>
            </div>

            <div className="flex flex-col gap-2 rounded-xl border bg-card p-3 sm:flex-row sm:flex-wrap sm:items-center">
              <Button
                type="button"
                variant="outline"
                size="sm"
                data-testid="select-all"
                onClick={selectAllVisible}
                disabled={!hasVisibleItems || allVisibleSelected || downloading}
              >
                전체 선택
              </Button>
              <Button
                type="button"
                variant="outline"
                size="sm"
                data-testid="deselect-all"
                onClick={() => {
                  clearSelection()
                  setDownloadNote(null)
                }}
                disabled={selectedCount === 0 || downloading}
              >
                선택 해제
              </Button>
              <Button
                type="button"
                size="sm"
                data-testid="download-selected"
                onClick={() => void downloadChecked()}
                disabled={selectedCount === 0 || downloading}
              >
                {downloading ? (
                  <LoaderCircle className="animate-spin" data-icon="inline-start" />
                ) : (
                  <Download data-icon="inline-start" />
                )}
                선택한 토렌트 받기
                {selectedCount > 0 ? ` (${selectedCount})` : ''}
              </Button>
              <label className="flex items-center gap-2 text-sm text-muted-foreground">
                <ArrowUpDown className="size-4" />
                정렬
                <div className="w-28">
                  <Select
                    data-testid="sort-order"
                    aria-label="정렬 순서"
                    value={sortOrder}
                    onChange={(event) => {
                      const next = event.target.value as SortOrder
                      setSortOrder(next)
                      saveSortOrder(next)
                    }}
                  >
                    {SORT_ORDER_OPTIONS.map((option) => (
                      <option key={option.value} value={option.value}>
                        {option.label}
                      </option>
                    ))}
                  </Select>
                </div>
              </label>
              <label className="flex items-center gap-2 text-sm text-muted-foreground">
                페이지당
                <div className="w-24">
                  <Select
                    data-testid="page-size"
                    aria-label="페이지당 표시 개수"
                    value={pageSize}
                    onChange={(event) => {
                      const next = Number(event.target.value)
                      setPageSize(next)
                      savePageSize(next)
                    }}
                  >
                    {PAGE_SIZE_OPTIONS.map((size) => (
                      <option key={size} value={size}>
                        {size}개
                      </option>
                    ))}
                  </Select>
                </div>
              </label>
              <p className="text-xs text-muted-foreground sm:ml-auto sm:max-w-md sm:text-right">
                {downloadNote ??
                  '기본은 선택 안 됨. 여러 개를 받으면 폴더를 한 번만 고르고, 그 안에 .torrent을 각각 저장합니다.'}
              </p>
            </div>

            <LazyList
              // 검색 결과·시드 기준·페이지 크기가 바뀌면 첫 묶음부터 다시 그립니다.
              key={`${result.query}|${result.since}|${result.until}|${minSeeders}|${pageSize}|${sortOrder}`}
              className="divide-y overflow-hidden rounded-xl border bg-card"
              items={visibleItems}
              pageSize={pageSize}
              renderItem={(item) => (
                <ResultRow
                  key={item.id}
                  item={item}
                  titleKo={translated[item.title] ?? item.title}
                  categoryKo={
                    translated[item.category] ?? categoryLabel(item.category)
                  }
                  checked={selected.has(item.id)}
                  downloaded={downloadedIds.has(item.id)}
                  onCheckedChange={(checked) => toggleSelected(item.id, checked)}
                  onProductCodeClick={(code) => void openCoverForCode(code)}
                />
              )}
            />
          </section>
        ) : null}
      </div>
      {selectedCount > 0 &&
      !coverOpen &&
      !conflictOpen &&
      !pendingOpen &&
      !qbitPromptOpen &&
      !qbitManageOpen &&
      !proxyOpen &&
      !downloadDirOpen &&
      !savedOpen ? (
        <div
          data-testid="selection-dock"
          className="fixed right-3 top-3 z-40 flex items-center gap-2 rounded-xl border bg-card/95 p-2 shadow-lg backdrop-blur sm:right-4 sm:top-4"
        >
          <Badge
            data-testid="selection-count"
            variant="secondary"
            className="px-2.5 py-1 text-sm tabular-nums"
            aria-live="polite"
            title="지금 선택한 글 개수. 스크롤해도 그대로 보입니다."
          >
            {selectedCount}개 선택
          </Badge>
          <Button
            type="button"
            variant="outline"
            size="sm"
            data-testid="dock-deselect-all"
            title="선택을 모두 지웁니다."
            aria-label="선택 해제"
            disabled={downloading}
            onClick={() => {
              clearSelection()
              setDownloadNote(null)
            }}
          >
            <X data-icon="inline-start" />
            <span className="hidden sm:inline">선택 해제</span>
          </Button>
          <Button
            type="button"
            size="sm"
            data-testid="dock-download-selected"
            title="선택한 토렌트 받기"
            aria-label={`선택한 토렌트 받기 (${selectedCount})`}
            disabled={downloading}
            onClick={() => void downloadChecked()}
          >
            {downloading ? (
              <LoaderCircle className="animate-spin" data-icon="inline-start" />
            ) : (
              <Download data-icon="inline-start" />
            )}
            받기
          </Button>
        </div>
      ) : null}
      <QbitPromptDialog
        open={qbitPromptOpen}
        count={promptIds.length}
        busy={qbitBusy}
        error={qbitError}
        targets={qbitTargets}
        targetId={qbitTargetId}
        probing={qbitProbing}
        probeError={qbitProbeError}
        onTargetChange={(id) => {
          setQbitTargetId(id)
          setQbitError(null)
        }}
        onProbe={() => void probeQbitTargets()}
        onManage={() => void openQbitManage()}
        onSaveCredentials={saveQbitCredentials}
        onLater={() => {
          setQbitPromptOpen(false)
          setQbitError(null)
          setDownloadNote(
            `토렌트 ${promptIds.length}개를 미추가 목록에 남겨 두었어요.`,
          )
        }}
        onAdd={() => {
          void addIdsToQbittorrent(promptIds).then((ok) => {
            if (ok) {
              setQbitPromptOpen(false)
            }
          })
        }}
      />
      <PendingQbitDialog
        open={pendingOpen}
        items={pendingItems}
        queryKoMap={queryKoMap}
        selected={pendingSelected}
        busy={qbitBusy}
        error={qbitError}
        targets={qbitTargets}
        targetId={qbitTargetId}
        probing={qbitProbing}
        probeError={qbitProbeError}
        onClose={() => {
          setPendingOpen(false)
          setQbitError(null)
        }}
        onToggle={(id, checked) => {
          setPendingSelected((current) => {
            const next = new Set(current)
            if (checked) {
              next.add(id)
            } else {
              next.delete(id)
            }
            return next
          })
        }}
        onSelectAll={() =>
          setPendingSelected(new Set(pendingItems.map((item) => item.id)))
        }
        onClear={() => setPendingSelected(new Set())}
        onTargetChange={(id) => {
          setQbitTargetId(id)
          setQbitError(null)
        }}
        onProbe={() => void probeQbitTargets()}
        onManage={() => void openQbitManage()}
        onSaveCredentials={saveQbitCredentials}
        onAdd={() => {
          void addIdsToQbittorrent([...pendingSelected]).then((ok) => {
            if (ok) {
              setPendingSelected(new Set())
            }
          })
        }}
        onDelete={() => void deletePendingSelection()}
      />
      <QbitTargetDialog
        open={qbitManageOpen}
        targets={qbitManageTargets}
        busy={qbitManageBusy}
        error={qbitManageError}
        onClose={() => {
          setQbitManageOpen(false)
          setQbitManageError(null)
        }}
        onAdd={(value) => withQbitManage(() => qbitManageAdd(value))}
        onUpdate={(id, value) =>
          withQbitManage(() => qbitManageUpdate(id, value))
        }
        onRemove={(id, label) =>
          withQbitManage(() => qbitManageRemove(id, label))
        }
      />
      <SavedQueriesDialog
        open={savedOpen}
        items={savedQueries}
        queryKoMap={queryKoMap}
        loading={savedLoading}
        error={savedError}
        deletingQuery={deletingQuery}
        updatingOrderQuery={updatingOrderQuery}
        onClose={() => setSavedOpen(false)}
        onPick={applySavedQuery}
        onDelete={(record) => void handleDeleteSavedQuery(record)}
        onUpdateOrder={(record, sortOrder) =>
          void handleUpdateOrder(record, sortOrder)
        }
        onToggleWorking={(record) => void handleToggleWorking(record)}
      />
      <ProxySettingsDialog open={proxyOpen} onClose={() => setProxyOpen(false)} />
      <DownloadDirDialog
        open={downloadDirOpen}
        onClose={() => setDownloadDirOpen(false)}
        onSaved={(next) => setDownloadDir(next)}
      />
      <CoverDialog
        open={coverOpen}
        code={coverCode}
        imageUrl={coverUrl}
        busy={coverBusy}
        onClose={() => setCoverOpen(false)}
      />
      <ConflictDialog
        open={conflictOpen}
        items={conflictItems}
        selected={conflictSelected}
        onToggle={(id, checked) => {
          setConflictSelected((current) => {
            const next = new Set(current)
            if (checked) {
              next.add(id)
            } else {
              next.delete(id)
            }
            return next
          })
        }}
        onSelectAll={() =>
          setConflictSelected(new Set(conflictItems.map((item) => item.id)))
        }
        onClear={() => setConflictSelected(new Set())}
        onResolve={(decisions) => {
          setConflictOpen(false)
          conflictResolverRef.current?.(decisions)
          conflictResolverRef.current = null
        }}
      />
    </div>
  )
}

function QueryNoteInput({
  record,
  saving,
  onSave,
}: {
  record: LastDownloadRecord
  saving: boolean
  onSave: (note: string) => void
}) {
  const [noteDraft, setNoteDraft] = useState(record.note)

  function commitNote() {
    const next = noteDraft.trim()
    if (next !== record.note) {
      onSave(next.slice(0, 500))
      return
    }
    setNoteDraft(record.note)
  }

  return (
    <div className="flex items-center gap-2 pt-1">
      <label
        htmlFor="query-note"
        className="shrink-0 text-xs font-medium text-muted-foreground"
      >
        비고
      </label>
      <Input
        id="query-note"
        value={noteDraft}
        data-testid="query-note-input"
        placeholder="이 검색어에 대한 메모 (없어도 됨)"
        title="검색어 메모. 바꾸고 엔터나 바깥 클릭으로 저장합니다."
        disabled={saving}
        onChange={(event) => setNoteDraft(event.target.value)}
        onBlur={commitNote}
        onKeyDown={(event) => {
          if (event.key === 'Enter') {
            event.preventDefault()
            event.currentTarget.blur()
          }
        }}
        className="h-8 flex-1 text-xs"
      />
    </div>
  )
}

/** 복사 결과에 맞는 안내 뒷부분. 복사에 실패했으면 성공했다고 쓰지 않습니다. */
function copyNote(code: string, copied: boolean) {
  return copied ? '품번을 복사했어요.' : `품번(${code})을 복사하지 못했어요.`
}

function copyMagnetToClipboard(item: Listing, button: HTMLButtonElement) {
  const magnetUrl = item.magnet
  if (!magnetUrl) {
    return
  }
  // 비-보안 컨텍스트(http:// 로 LAN 접속)에서는 navigator.clipboard가 없거나
  // 거부됩니다. 그 경우 사용자 제스처 안에서 바로 execCommand로 복사합니다.
  if (!window.isSecureContext) {
    fallbackCopyMagnet(magnetUrl, button)
    return
  }
  const write = navigator.clipboard?.writeText(magnetUrl)
  if (write && typeof write.then === 'function') {
    write
      .then(() => {
        markCopied(button)
      })
      .catch(() => {
        fallbackCopyMagnet(magnetUrl, button)
      })
    return
  }
  fallbackCopyMagnet(magnetUrl, button)
}

function fallbackCopyMagnet(magnetUrl: string, button: HTMLButtonElement) {
  try {
    const input = document.createElement('textarea')
    input.value = magnetUrl
    input.setAttribute('readonly', '')
    input.style.position = 'fixed'
    input.style.opacity = '0'
    document.body.appendChild(input)
    input.select()
    const ok = document.execCommand('copy')
    document.body.removeChild(input)
    if (ok) {
      markCopied(button)
    } else {
      markFailed(button)
    }
  } catch {
    markFailed(button)
  }
}

function markFailed(button: HTMLButtonElement) {
  const label = button.querySelector('[data-magnet-label]')
  if (label) {
    label.textContent = '복사 실패'
  }
  button.classList.add('text-destructive')
  window.setTimeout(() => {
    if (label) {
      label.textContent = '마그넷'
    }
    button.classList.remove('text-destructive')
  }, 1500)
}

function markCopied(button: HTMLButtonElement) {
  const label = button.querySelector('[data-magnet-label]')
  if (label) {
    label.textContent = '복사됨'
  }
  button.classList.add('text-emerald-600')
  window.setTimeout(() => {
    if (label) {
      label.textContent = '마그넷'
    }
    button.classList.remove('text-emerald-600')
  }, 1500)
}

function ResultRow({
  item,
  titleKo,
  categoryKo,
  checked,
  downloaded,
  onCheckedChange,
  onProductCodeClick,
}: {
  item: Listing
  titleKo: string
  categoryKo: string
  checked: boolean
  downloaded: boolean
  onCheckedChange: (checked: boolean) => void
  onProductCodeClick: (code: string) => void
}) {
  const showOriginal = titleKo !== item.title
  const productCode = extractProductCode(item.title)
  return (
    <li className="flex flex-col gap-3 p-4 md:flex-row md:items-start">
      <div className="flex min-w-0 flex-1 items-start gap-3">
        <Checkbox
          data-testid={`row-checkbox-${item.id}`}
          checked={checked}
          onCheckedChange={(value) => onCheckedChange(value === true)}
          aria-label={`${titleKo} 선택`}
          className="mt-1"
        />
        <div className="min-w-0 flex-1 space-y-2">
          <a
            href={item.viewUrl}
            target="_blank"
            rel="noreferrer"
            title={item.title}
            className={cn(
              'font-medium leading-snug hover:underline',
              item.trusted ? 'text-sukebei-trusted' : 'text-foreground',
            )}
          >
            {titleKo}
          </a>
          {showOriginal ? (
            <p
              className={cn(
                'break-all text-xs',
                item.trusted
                  ? 'text-sukebei-trusted'
                  : 'text-muted-foreground',
              )}
              title="원문"
            >
              {item.title}
            </p>
          ) : null}
          <div className="flex flex-wrap items-center gap-2 text-sm text-muted-foreground">
            {productCode ? (
              <Button
                type="button"
                variant="outline"
                size="sm"
                className="h-6 px-2 font-mono text-xs text-foreground"
                title={`${productCode} 타이틀 이미지 보기`}
                data-testid={`product-code-${item.id}`}
                onClick={(event) => {
                  event.preventDefault()
                  onProductCodeClick(productCode)
                }}
              >
                {productCode}
              </Button>
            ) : null}
            <Badge variant="secondary" title={item.category}>
              {categoryKo}
            </Badge>
            {downloaded ? (
              <Badge
                variant="outline"
                data-testid={`downloaded-${item.id}`}
                title="이전에 받은 토렌트예요."
              >
                받음
              </Badge>
            ) : null}
            <span>{formatDate(item.date)}</span>
            <span>{item.size || '용량 없음'}</span>
            <span className="inline-flex items-center gap-1">
              <ArrowUp className="size-3.5" />
              시드 {item.seeders}
            </span>
            <span className="inline-flex items-center gap-1">
              <ArrowDown className="size-3.5" />
              리치 {item.leechers}
            </span>
          </div>
        </div>
      </div>
      <div className="flex shrink-0 gap-2 pl-7 md:pl-0">
        {item.magnet ? (
          <Button
            variant="outline"
            size="sm"
            title={`${item.title} — 마그넷 주소를 클립보드로 복사합니다.`}
            onClick={(event) => {
              event.preventDefault()
              copyMagnetToClipboard(item, event.currentTarget)
            }}
          >
            <Magnet data-icon="inline-start" />
            <span data-magnet-label>마그넷</span>
          </Button>
        ) : null}
        {item.torrent ? (
          <Button asChild variant="outline" size="sm">
            <a href={item.torrent} title={item.title}>
              <Download data-icon="inline-start" />
              토렌트
            </a>
          </Button>
        ) : null}
      </div>
    </li>
  )
}
