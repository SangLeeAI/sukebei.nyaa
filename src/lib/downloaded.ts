function readError(payload: unknown, status: number) {
  if (
    payload &&
    typeof payload === 'object' &&
    'error' in payload &&
    typeof payload.error === 'string'
  ) {
    return payload.error
  }
  return `요청이 실패했어요. (${status})`
}

function asIds(payload: unknown) {
  if (!payload || typeof payload !== 'object' || !('ids' in payload)) {
    return []
  }
  const raw = (payload as { ids: unknown }).ids
  if (!Array.isArray(raw)) {
    return []
  }
  return raw.filter((id): id is string => typeof id === 'string' && /^\d+$/.test(id))
}

/** 예전에 받은 sukebei 글 번호입니다. */
export async function fetchDownloadedIds(signal?: AbortSignal) {
  const response = await fetch('/api/downloaded', { signal })
  const payload: unknown = await response.json().catch(() => null)
  if (!response.ok) {
    throw new Error(readError(payload, response.status))
  }
  return asIds(payload)
}

/** 방금 받은 글 번호를 기록하고, 지금까지 받은 번호 전체를 돌려줍니다. */
export async function rememberDownloadedIds(ids: string[]) {
  const response = await fetch('/api/downloaded', {
    method: 'POST',
    headers: { 'Content-Type': 'application/json' },
    body: JSON.stringify({ ids }),
  })
  const payload: unknown = await response.json().catch(() => null)
  if (!response.ok) {
    throw new Error(readError(payload, response.status))
  }
  return asIds(payload)
}
