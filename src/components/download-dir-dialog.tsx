import { useEffect, useState } from 'react'
import {
  ArrowUp,
  FolderOpen,
  Home,
  LoaderCircle,
  RotateCcw,
} from 'lucide-react'
import { Button } from '@/components/ui/button'
import { Input } from '@/components/ui/input'
import {
  browseServerDirectories,
  fetchDownloadDir,
  resetDownloadDir,
  saveDownloadDir,
  type BrowseResult,
  type DownloadDirConfig,
} from '@/lib/download-dir'

const SOURCE_LABEL: Record<DownloadDirConfig['source'], string> = {
  default: '기본값',
  env: '환경 변수',
  setting: '직접 지정',
}

/**
 * 토렌트 파일을 받을 **서버 컴퓨터의** 폴더을 고르는 창.
 * 브라우저는 서버의 폴더 창을 열 수 없어서, 서버에 하위 폴더 목록을 물어 클릭으로 이동합니다.
 */
export function DownloadDirDialog({
  open,
  onClose,
  onSaved,
}: {
  open: boolean
  onClose: () => void
  /** 저장 폴더가 바뀌면 부모에게 알립니다 (표시 갱신용). */
  onSaved?: (config: DownloadDirConfig) => void
}) {
  const [config, setConfig] = useState<DownloadDirConfig | null>(null)
  const [loading, setLoading] = useState(false)
  const [saving, setSaving] = useState(false)
  const [error, setError] = useState<string | null>(null)
  const [saved, setSaved] = useState<string | null>(null)

  // 탐색기 상태
  const [browse, setBrowse] = useState<BrowseResult | null>(null)
  const [browsing, setBrowsing] = useState(false)
  const [browseError, setBrowseError] = useState<string | null>(null)
  // 입력 칸. 탐색 중인 폴더와 따로 움직입니다.
  const [draft, setDraft] = useState('')

  useEffect(() => {
    if (!open) {
      return
    }
    const controller = new AbortController()
    setLoading(true)
    setError(null)
    setSaved(null)
    setBrowseError(null)
    fetchDownloadDir(controller.signal)
      .then((next) => {
        if (controller.signal.aborted) {
          return
        }
        setConfig(next)
        setDraft(next.directory)
        // 탐색기는 현재 저장 폴더에서 시작합니다.
        return browseServerDirectories(next.directory, controller.signal)
      })
      .then((result) => {
        if (controller.signal.aborted || !result) {
          return
        }
        setBrowse(result)
      })
      .catch((cause) => {
        if (controller.signal.aborted) {
          return
        }
        setError(
          cause instanceof Error
            ? cause.message
            : '저장 폴더 설정을 읽지 못했어요.',
        )
      })
      .finally(() => {
        if (!controller.signal.aborted) {
          setLoading(false)
        }
      })
    return () => controller.abort()
  }, [open])

  if (!open) {
    return null
  }

  async function goTo(target: string | null) {
    // null이면 홈 폴더
    setBrowsing(true)
    setBrowseError(null)
    try {
      setBrowse(await browseServerDirectories(target))
    } catch (cause) {
      setBrowseError(
        cause instanceof Error ? cause.message : '폴더를 열지 못했어요.',
      )
    } finally {
      setBrowsing(false)
    }
  }

  async function handleSave() {
    const directory = draft.trim()
    if (!directory) {
      setError('폴더 경로를 입력해 주세요.')
      return
    }
    setSaving(true)
    setError(null)
    setSaved(null)
    try {
      const next = await saveDownloadDir(directory)
      setConfig(next)
      setDraft(next.directory)
      setSaved('저장했습니다. 다음부터 받는 토렌트는 이 폴더에 들어갑니다.')
      onSaved?.(next)
      // 저장된 폴더로 탐색기도 옮겨 두면 다음에 바로 보입니다.
      void goTo(next.directory)
    } catch (cause) {
      setError(
        cause instanceof Error
          ? cause.message
          : '저장 폴더를 저장하지 못했어요.',
      )
    } finally {
      setSaving(false)
    }
  }

  async function handleReset() {
    setSaving(true)
    setError(null)
    setSaved(null)
    try {
      const next = await resetDownloadDir()
      setConfig(next)
      setDraft(next.directory)
      setSaved('기본값으로 돌렸습니다. 서버 컴퓨터의 기본 다운로드 폴더에 저장됩니다.')
      onSaved?.(next)
      void goTo(next.directory)
    } catch (cause) {
      setError(
        cause instanceof Error
          ? cause.message
          : '저장 폴더를 초기화하지 못했어요.',
      )
    } finally {
      setSaving(false)
    }
  }

  const locked = config?.locked ?? false
  const dirty = config ? draft.trim() !== config.directory : false

  return (
    <div
      className="fixed inset-0 z-50 flex items-end justify-center bg-black/40 p-4 sm:items-center"
      role="presentation"
    >
      <div
        role="dialog"
        aria-modal="true"
        aria-labelledby="download-dir-title"
        data-testid="download-dir-dialog"
        className="flex max-h-[90vh] w-full max-w-lg flex-col rounded-xl border bg-card shadow-lg"
      >
        <div className="border-b p-4">
          <h2
            id="download-dir-title"
            className="flex items-center gap-2 font-heading text-lg"
          >
            <FolderOpen className="size-4" />
            토렌트 저장 폴더
          </h2>
          <p className="mt-1 text-sm text-muted-foreground">
            토렌트 파일을{' '}
            <strong className="font-medium text-foreground">
              서버가 도는 컴퓨터
            </strong>{' '}
            의 이 폴더에 저장합니다. 폴더는 미리 만들어 져 있어야 합니다.
          </p>
        </div>

        {loading || !config ? (
          <div className="flex items-center justify-center gap-2 py-10 text-sm text-muted-foreground">
            <LoaderCircle className="size-4 animate-spin" />
            설정을 불러오는 중…
          </div>
        ) : (
          <>
            <div className="border-b p-4">
              <p className="text-xs font-medium text-muted-foreground">
                현재 저장 폴더
                <span className="ml-1.5 rounded bg-muted px-1.5 py-0.5 font-normal">
                  {SOURCE_LABEL[config.source]}
                </span>
              </p>
              <p
                className="mt-1 break-all text-sm font-medium"
                data-testid="download-dir-current"
              >
                {config.directory}
              </p>
              {locked ? (
                <p
                  className="mt-2 rounded-lg bg-muted p-2 text-xs text-muted-foreground"
                  data-testid="download-dir-locked"
                >
                  <code>NYAA_TORRENT_DIR</code> 환경 변수로 지정되어 있어
                  화면에서는 바꿀 수 없어요. 환경 변수를 지운 뒤 서버를 다시
                  시작해 주세요.
                </p>
              ) : null}

              <div className="mt-3 flex gap-2">
                <Input
                  aria-label="저장 폴더 경로"
                  data-testid="download-dir-input"
                  value={draft}
                  placeholder="/home/user/Downloads 또는 ~/Downloads"
                  disabled={locked || saving}
                  onChange={(event) => {
                    setDraft(event.target.value)
                    setSaved(null)
                  }}
                  onKeyDown={(event) => {
                    if (event.key === 'Enter' && !locked && !saving) {
                      event.preventDefault()
                      void handleSave()
                    }
                  }}
                  className="flex-1 font-mono text-xs"
                />
                <Button
                  type="button"
                  data-testid="download-dir-save"
                  disabled={locked || saving || !dirty}
                  onClick={() => void handleSave()}
                >
                  {saving ? (
                    <LoaderCircle data-icon="inline-start" className="animate-spin" />
                  ) : (
                    <FolderOpen data-icon="inline-start" />
                  )}
                  이 폴더로 저장
                </Button>
              </div>
            </div>

            {/* 서버 폴더 탐색기 */}
            <div className="min-h-0 flex-1 border-b">
              <div className="flex items-center gap-1 border-b px-4 py-2">
                <Button
                  type="button"
                  variant="ghost"
                  size="icon-sm"
                  aria-label="홈 폴더"
                  title="홈 폴더"
                  data-testid="download-dir-home"
                  disabled={browsing}
                  onClick={() => void goTo(null)}
                >
                  <Home />
                </Button>
                <Button
                  type="button"
                  variant="ghost"
                  size="icon-sm"
                  aria-label="상위 폴더"
                  title="상위 폴더"
                  data-testid="download-dir-up"
                  disabled={browsing || !browse?.parent}
                  onClick={() => void goTo(browse?.parent ?? null)}
                >
                  <ArrowUp />
                </Button>
                <p
                  className="min-w-0 flex-1 truncate font-mono text-xs text-muted-foreground"
                  data-testid="download-dir-browse-path"
                >
                  {browse?.path ?? ''}
                </p>
              </div>
              {browseError ? (
                <p role="alert" className="px-4 py-3 text-sm text-destructive">
                  {browseError}
                </p>
              ) : (
                <ul className="max-h-56 overflow-y-auto divide-y">
                  {browsing ? (
                    <li className="flex items-center gap-2 px-4 py-3 text-sm text-muted-foreground">
                      <LoaderCircle className="size-4 animate-spin" />
                      불러오는 중…
                    </li>
                  ) : browse && browse.entries.length === 0 ? (
                    <li className="px-4 py-3 text-sm text-muted-foreground">
                      하위 폴더가 없어요. 이 폴더를 그대로 쓰려면 위 칸에
                      경로를 넣고 저장하세요.
                    </li>
                  ) : (
                    browse?.entries.map((entry) => (
                      <li key={entry.path}>
                        <button
                          type="button"
                          className="flex w-full items-center gap-2 px-4 py-2 text-left text-sm hover:bg-accent"
                          data-testid="download-dir-entry"
                          onClick={() => {
                            setDraft(entry.path)
                            setSaved(null)
                            void goTo(entry.path)
                          }}
                        >
                          <FolderOpen className="size-4 shrink-0 text-muted-foreground" />
                          <span className="truncate">{entry.name}</span>
                        </button>
                      </li>
                    ))
                  )}
                  {browse?.truncated ? (
                    <li className="px-4 py-2 text-xs text-muted-foreground">
                      폴더가 너무 많아 일부만 보여 줍니다. 직접 경로를 입력해
                      주세요.
                    </li>
                  ) : null}
                </ul>
              )}
            </div>

            {error ? (
              <p role="alert" className="px-4 pt-3 text-sm text-destructive">
                {error}
              </p>
            ) : null}
            {saved ? (
              <p
                className="px-4 pt-3 text-sm text-emerald-600"
                data-testid="download-dir-saved"
              >
                {saved}
              </p>
            ) : null}

            <div className="flex flex-col-reverse gap-2 p-4 sm:flex-row sm:justify-end">
              <Button
                type="button"
                variant="outline"
                data-testid="download-dir-reset"
                disabled={saving || locked || config.source === 'default'}
                onClick={() => void handleReset()}
              >
                <RotateCcw data-icon="inline-start" />
                기본값으로
              </Button>
              <Button type="button" onClick={onClose} disabled={saving}>
                닫기
              </Button>
            </div>
          </>
        )}
      </div>
    </div>
  )
}
