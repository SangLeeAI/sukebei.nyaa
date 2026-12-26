import { useCallback, useEffect, useRef, useState } from 'react'
import { Check, Copy, LoaderCircle, X, ZoomIn, ZoomOut } from 'lucide-react'
import { Button } from '@/components/ui/button'
import { copyText } from '@/lib/clipboard'
import { cn } from '@/lib/utils'

/** 줌 버튼을 눌렀을 때 확대하는 배율. */
const ZOOM_SCALE = 2
/** "복사됨" 표시를 유지하는 시간. */
const COPIED_LABEL_MS = 1500

export function CoverDialog({
  open,
  code,
  imageUrl,
  busy,
  onClose,
}: {
  open: boolean
  code: string
  imageUrl: string | null
  busy: boolean
  onClose: () => void
}) {
  // 줌 상태. 창이 닫히면 반드시 원래 크기로 돌아가야 하므로 불리언 하나로 둡니다.
  const [zoomed, setZoomed] = useState(false)
  // 확대하기 직전의 화면 표시 폭. 이 두 배가 "200%"입니다.
  const [shownWidth, setShownWidth] = useState(0)
  const imageRef = useRef<HTMLImageElement>(null)
  // 복사 결과: null = 아직 안 누름, true = 성공, false = 실패.
  const [copied, setCopied] = useState<boolean | null>(null)
  // "복사됨"을 되돌리는 타이머.
  const copiedTimer = useRef<number | undefined>(undefined)
  // 복사 요청의 세대. 창이 닫히거나 다시 누르면 올라가서,
  // 그 전에 시작한 복사의 늦은 응답을 무시합니다.
  const copyGeneration = useRef(0)

  // 복사 표시를 지웁니다. 세대를 올려 진행 중이던 복사의 결과도 버립니다.
  const resetCopied = useCallback(() => {
    copyGeneration.current += 1
    window.clearTimeout(copiedTimer.current)
    setCopied(null)
  }, [])

  async function copyCode() {
    const generation = ++copyGeneration.current
    window.clearTimeout(copiedTimer.current)
    const ok = await copyText(code)
    // 기다리는 동안 창이 닫혔거나 다시 눌렀으면 이 응답은 버립니다.
    if (generation !== copyGeneration.current) {
      return
    }
    setCopied(ok)
    copiedTimer.current = window.setTimeout(() => {
      setCopied(null)
    }, COPIED_LABEL_MS)
  }

  // 모든 닫기 경로(X 버튼, 배경 클릭, Escape)가 여기를 지납니다.
  // 닫을 때 줌과 복사 표시를 함께 지워서 다음에 열면 늘 처음 상태부터 시작합니다.
  const close = useCallback(() => {
    setZoomed(false)
    resetCopied()
    onClose()
  }, [onClose, resetCopied])

  function toggleZoom() {
    if (zoomed) {
      setZoomed(false)
      return
    }
    // 지금 화면에 보이는 크기를 기준으로 두 배로 늘립니다.
    setShownWidth(imageRef.current?.getBoundingClientRect().width ?? 0)
    setZoomed(true)
  }

  useEffect(() => {
    if (!open) {
      return
    }
    const onKey = (event: KeyboardEvent) => {
      if (event.key === 'Escape') {
        // 확대해 둔 상태면 먼저 원래 크기로 돌아오고, 다시 누르면 창을 닫습니다.
        if (zoomed) {
          setZoomed(false)
        } else {
          close()
        }
      }
    }
    window.addEventListener('keydown', onKey)
    return () => window.removeEventListener('keydown', onKey)
  }, [open, zoomed, close])

  // 컴포넌트가 사라질 때 남은 타이머를 정리합니다.
  useEffect(
    () => () => window.clearTimeout(copiedTimer.current),
    [],
  )

  if (!open) {
    return null
  }

  const zoomLabel = zoomed
    ? '원래 크기로'
    : `줌 (${ZOOM_SCALE * 100}%)`

  return (
    <div
      className="fixed inset-0 z-50 flex items-end justify-center bg-black/50 p-4 sm:items-center"
      role="presentation"
      onClick={close}
    >
      <div
        role="dialog"
        aria-modal="true"
        aria-labelledby="cover-title"
        data-testid="cover-dialog"
        className="flex max-h-[92vh] w-full max-w-lg flex-col rounded-xl border bg-card shadow-lg"
        onClick={(event) => event.stopPropagation()}
      >
        <div className="flex items-center justify-between gap-2 border-b px-4 py-3">
          <h2 id="cover-title" className="font-heading text-lg">
            {code}
            <span className="ml-2 text-sm font-normal text-muted-foreground">
              타이틀 이미지
            </span>
          </h2>
          <div className="flex shrink-0 items-center gap-1">
            <Button
              type="button"
              variant="outline"
              size="sm"
              className="h-7 px-2 text-xs"
              aria-pressed={zoomed}
              aria-label={zoomLabel}
              data-testid="cover-zoom"
              disabled={!imageUrl}
              onClick={toggleZoom}
            >
              {zoomed ? (
                <ZoomOut data-icon="inline-start" />
              ) : (
                <ZoomIn data-icon="inline-start" />
              )}
              <span data-zoom-label>
                {zoomed ? `${ZOOM_SCALE * 100}%` : `줌 ${ZOOM_SCALE * 100}%`}
              </span>
            </Button>
            <Button
              type="button"
              variant="outline"
              size="sm"
              className={cn(
                'h-7 px-2 text-xs',
                copied === true && 'text-emerald-600',
                copied === false && 'text-destructive',
              )}
              title={`${code} 품번을 클립보드로 복사합니다.`}
              aria-label={`${code} 품번 복사`}
              data-testid="cover-copy"
              data-copy-state={copied === null ? 'idle' : copied ? 'copied' : 'failed'}
              onClick={() => void copyCode()}
            >
              {copied === true ? (
                <Check data-icon="inline-start" />
              ) : (
                <Copy data-icon="inline-start" />
              )}
              <span data-copy-label>
                {copied === null ? '복사' : copied ? '복사됨' : '복사 실패'}
              </span>
            </Button>
            <Button
              type="button"
              variant="ghost"
              size="icon"
              className="size-8 shrink-0"
              aria-label="닫기"
              onClick={close}
            >
              <X />
            </Button>
          </div>
        </div>
        <div
          className={cn(
            'overflow-auto p-4',
            zoomed
              ? // 확대하면 그림이 창보다 커지므로 스크롤로 살펴봅니다.
                'min-h-48'
              : 'flex min-h-48 items-center justify-center',
          )}
          data-testid="cover-scroll"
        >
          {busy ? (
            <p className="flex items-center gap-2 text-sm text-muted-foreground">
              <LoaderCircle className="size-5 animate-spin" />
              표지를 가져오는 중…
            </p>
          ) : imageUrl ? (
            <img
              ref={imageRef}
              src={imageUrl}
              alt={`${code} 표지`}
              className={cn(
                'rounded-md',
                zoomed ? 'max-w-none' : 'max-h-[70vh] w-auto max-w-full object-contain',
              )}
              // 확대할 때는 버튼을 누른 순간의 표시 폭의 두 배로 고정합니다.
              style={
                zoomed && shownWidth > 0
                  ? { width: `${shownWidth * ZOOM_SCALE}px` }
                  : undefined
              }
              data-testid="cover-image"
              data-zoomed={zoomed ? 'true' : 'false'}
            />
          ) : (
            <p className="text-sm text-muted-foreground">표지를 불러오지 못했어요.</p>
          )}
        </div>
      </div>
    </div>
  )
}
