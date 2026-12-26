import { extractProductCode } from '@/lib/product-code'
import type { Listing } from '@/lib/search'

export type SortOrder = 'oldest' | 'newest' | 'code'

export const SORT_ORDER_OPTIONS: { value: SortOrder; label: string }[] = [
  { value: 'oldest', label: '오래된 순' },
  { value: 'newest', label: '최신 순' },
  { value: 'code', label: '품번순' },
]

export const DEFAULT_SORT_ORDER: SortOrder = 'oldest'

const SORT_ORDER_KEY = 'nyaa.sortOrder'

function isSortOrder(value: unknown): value is SortOrder {
  return SORT_ORDER_OPTIONS.some((option) => option.value === value)
}

/** 브라우저에 기억해 둔 정렬 순서. 없거나 모르는 값이면 기본값(오래된 순)입니다. */
export function readSortOrder(): SortOrder {
  try {
    const saved = window.localStorage.getItem(SORT_ORDER_KEY)
    return isSortOrder(saved) ? saved : DEFAULT_SORT_ORDER
  } catch {
    return DEFAULT_SORT_ORDER
  }
}

export function saveSortOrder(order: SortOrder) {
  try {
    window.localStorage.setItem(SORT_ORDER_KEY, order)
  } catch {
    // 저장하지 못해도 이번 화면에서는 그대로 씁니다.
  }
}

/** 올린 시각 순(오래된 것 먼저). 시각이 같으면 글 번호로 가립니다. */
function compareByDate(a: Listing, b: Listing) {
  return a.date.localeCompare(b.date) || Number(a.id) - Number(b.id)
}

/**
 * 품번 순. 제작사 기호는 알파벳순, 번호는 숫자순입니다(ABP-9 < ABP-10).
 * 품번이 없는 글은 맨 뒤로 보내고, 같은 품번끼리는 오래된 것 먼저입니다.
 */
function compareByCode(
  a: Listing,
  b: Listing,
  codes: Map<string, { prefix: string; number: number } | null>,
) {
  const codeA = codes.get(a.id) ?? null
  const codeB = codes.get(b.id) ?? null
  if (!codeA || !codeB) {
    if (codeA !== codeB) {
      return codeA ? -1 : 1
    }
    return compareByDate(a, b)
  }
  return (
    codeA.prefix.localeCompare(codeB.prefix) ||
    codeA.number - codeB.number ||
    compareByDate(a, b)
  )
}

/** 고른 순서로 정렬한 새 배열을 돌려줍니다. */
export function sortListings(items: Listing[], order: SortOrder): Listing[] {
  if (order === 'code') {
    // 비교할 때마다 제목을 다시 읽지 않도록 품번을 한 번만 뽑아 둡니다.
    const codes = new Map(
      items.map((item) => {
        const code = extractProductCode(item.title)
        const [prefix, digits] = code ? code.split('-') : []
        return [
          item.id,
          code ? { prefix, number: Number(digits) } : null,
        ] as const
      }),
    )
    return [...items].sort((a, b) => compareByCode(a, b, codes))
  }
  const direction = order === 'oldest' ? 1 : -1
  return [...items].sort((a, b) => compareByDate(a, b) * direction)
}
