export const PAGE_SIZE_OPTIONS = [25, 50, 100, 200] as const
export const DEFAULT_PAGE_SIZE = 50

const PAGE_SIZE_KEY = 'nyaa.pageSize'

/** 브라우저에 기억해 둔 페이지당 표시 개수. 없거나 목록에 없는 값이면 기본값입니다. */
export function readPageSize(): number {
  try {
    const saved = Number(window.localStorage.getItem(PAGE_SIZE_KEY))
    return (PAGE_SIZE_OPTIONS as readonly number[]).includes(saved)
      ? saved
      : DEFAULT_PAGE_SIZE
  } catch {
    return DEFAULT_PAGE_SIZE
  }
}

export function savePageSize(size: number) {
  try {
    window.localStorage.setItem(PAGE_SIZE_KEY, String(size))
  } catch {
    // 저장하지 못해도 이번 화면에서는 그대로 씁니다.
  }
}
