export type CoverUnavailableReason = 'blocked' | 'error'

export type CoverLookup =
  | { status: 'found'; url: string }
  | { status: 'missing' }
  | { status: 'unavailable'; reason: CoverUnavailableReason }

export async function fetchCover(
  code: string,
  signal?: AbortSignal,
): Promise<CoverLookup> {
  const params = new URLSearchParams({ code })
  const response = await fetch(`/api/cover?${params.toString()}`, {
    signal,
    cache: 'no-store',
  })
  const payload: unknown = await response.json().catch(() => null)
  if (!response.ok) {
    const message =
      payload &&
      typeof payload === 'object' &&
      'error' in payload &&
      typeof (payload as { error: unknown }).error === 'string'
        ? (payload as { error: string }).error
        : `표지를 가져오지 못했어요. (${response.status})`
    throw new Error(message)
  }
  if (!payload || typeof payload !== 'object' || !('status' in payload)) {
    throw new Error('표지 응답이 올바르지 않아요.')
  }
  const status = (payload as { status: unknown }).status
  if (status === 'found') {
    const urlField =
      'url' in payload ? (payload as { url: unknown }).url : undefined
    const url = typeof urlField === 'string' ? urlField : ''
    if (!url) {
      throw new Error('표지 주소가 없어요.')
    }
    return { status: 'found', url }
  }
  if (status === 'missing') {
    return { status: 'missing' }
  }
  // 이유를 알 수 없으면 오류로 둡니다. "막힘"이라고 단정하지 않게요.
  const reasonField =
    'reason' in payload ? (payload as { reason: unknown }).reason : null
  return {
    status: 'unavailable',
    reason: reasonField === 'blocked' ? 'blocked' : 'error',
  }
}