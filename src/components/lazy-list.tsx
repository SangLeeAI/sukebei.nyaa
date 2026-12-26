import { useEffect, useRef, useState, type ReactNode } from 'react'
import { LoaderCircle } from 'lucide-react'
import { Button } from '@/components/ui/button'

/** 목록 끝이 이만큼 가까워지면 미리 다음 묶음을 붙입니다. */
const PRELOAD_MARGIN = '600px 0px'

/**
 * 항목을 pageSize 개씩 나눠 그립니다. 목록 끝이 화면에 가까워지면 다음 묶음을 붙입니다.
 * 처음 상태로 되돌리려면 부모에서 key 를 바꿔 주세요.
 */
export function LazyList<T>({
  items,
  pageSize,
  renderItem,
  className,
}: {
  items: T[]
  pageSize: number
  renderItem: (item: T) => ReactNode
  className?: string
}) {
  const [shown, setShown] = useState(pageSize)
  const sentinelRef = useRef<HTMLLIElement>(null)
  const count = Math.min(shown, items.length)
  const hasMore = count < items.length

  useEffect(() => {
    const node = sentinelRef.current
    if (!hasMore || !node) {
      return
    }
    // 묶음을 붙인 뒤에도 끝이 여전히 보이면(짧은 묶음) 다시 관찰해야 이어서 붙습니다.
    // 그래서 count 가 바뀔 때마다 새로 관찰합니다.
    const observer = new IntersectionObserver(
      (entries) => {
        if (entries.some((entry) => entry.isIntersecting)) {
          setShown((current) => current + pageSize)
        }
      },
      { rootMargin: PRELOAD_MARGIN },
    )
    observer.observe(node)
    return () => observer.disconnect()
  }, [hasMore, pageSize, count])

  return (
    <ul className={className} data-testid="lazy-list" data-shown={count}>
      {items.slice(0, count).map(renderItem)}
      {hasMore ? (
        <li
          ref={sentinelRef}
          className="flex flex-col items-center gap-2 p-4 text-sm text-muted-foreground sm:flex-row sm:justify-center"
          data-testid="lazy-list-more"
        >
          <span className="inline-flex items-center gap-2">
            <LoaderCircle className="size-4 animate-spin" />
            {items.length}건 중 {count}건 표시 중
          </span>
          <Button
            type="button"
            variant="outline"
            size="sm"
            onClick={() => setShown((current) => current + pageSize)}
          >
            {Math.min(pageSize, items.length - count)}건 더 보기
          </Button>
        </li>
      ) : null}
    </ul>
  )
}
