export type DownloadDirSource = 'default' | 'env' | 'setting'

export type DownloadDirConfig = {
  /** 서버 컴퓨터 기준 절대 경로 */
  directory: string
  source: DownloadDirSource
  /** true면 환경 변수(NYAA_TORRENT_DIR)로 고정되어 화면에서 바꿀 수 없습니다. */
  locked: boolean
}

export type BrowseEntry = {
  name: string
  path: string
}

export type BrowseResult = {
  path: string
  parent: string | null
  entries: BrowseEntry[]
  truncated: boolean
}

type Payload = Record<string, unknown> | null

/** 응답 본문을 한 번만 읽고 파싱합니다. 실패하면 null. */
async function readPayload(response: Response): Promise<Payload> {
  const payload: unknown = await response.json().catch(() => null)
  return payload && typeof payload === 'object'
    ? (payload as Record<string, unknown>)
    : null
}

/** 응답이 실패면 서버가 보낸 error 메시지로 Error를 만듭니다. */
function failure(response: Response, payload: Payload, fallback: string) {
  const detail =
    payload && typeof payload.error === 'string' ? payload.error : ''
  return new Error(detail || `${fallback} (${response.status})`)
}

function asConfig(value: unknown): DownloadDirConfig | null {
  if (!value || typeof value !== 'object') {
    return null
  }
  const row = value as Record<string, unknown>
  if (typeof row.directory !== 'string') {
    return null
  }
  const source: DownloadDirSource =
    row.source === 'env' || row.source === 'setting' ? row.source : 'default'
  return {
    directory: row.directory,
    source,
    locked: row.locked === true,
  }
}

function configFrom(payload: Payload): DownloadDirConfig | null {
  return payload ? asConfig(payload.config) : null
}

export async function fetchDownloadDir(signal?: AbortSignal) {
  const response = await fetch('/api/download-dir', { signal })
  const payload = await readPayload(response)
  if (!response.ok) {
    throw failure(response, payload, '저장 폴더 설정을 읽지 못했어요.')
  }
  const config = configFrom(payload)
  if (!config) {
    throw new Error('저장 폴더 설정을 읽지 못했어요.')
  }
  return config
}

/** 폴더가 실제로 서버에 있어야 저장됩니다. 없는 폴더면 서버가 거절합니다. */
export async function saveDownloadDir(directory: string) {
  const response = await fetch('/api/download-dir', {
    method: 'PUT',
    headers: { 'Content-Type': 'application/json' },
    body: JSON.stringify({ directory }),
  })
  const payload = await readPayload(response)
  if (!response.ok) {
    throw failure(response, payload, '저장 폴더를 저장하지 못했어요.')
  }
  const config = configFrom(payload)
  if (!config) {
    throw new Error('저장 폴더를 저장하지 못했어요.')
  }
  return config
}

/** 화면에서 지정한 폴더를 지우고 기본값(서버의 ~/Downloads)으로 돌아갑니다. */
export async function resetDownloadDir() {
  const response = await fetch('/api/download-dir', { method: 'DELETE' })
  const payload = await readPayload(response)
  if (!response.ok) {
    throw failure(response, payload, '저장 폴더를 초기화하지 못했어요.')
  }
  const config = configFrom(payload)
  if (!config) {
    throw new Error('저장 폴더를 초기화하지 못했어요.')
  }
  return config
}

/**
 * 서버 컴퓨터의 폴더를 탐색합니다. path를 생략하면 홈 폴더부터 시작합니다.
 * 하위 폴더 이름만 돌아옵니다(파일 이름은 주지 않습니다).
 */
export async function browseServerDirectories(
  path?: string | null,
  signal?: AbortSignal,
) {
  const query = path ? `?path=${encodeURIComponent(path)}` : ''
  const response = await fetch(`/api/download-dir/browse${query}`, { signal })
  const payload = await readPayload(response)
  if (!response.ok) {
    throw failure(response, payload, '폴더 목록을 읽지 못했어요.')
  }
  if (
    !payload ||
    typeof payload.path !== 'string' ||
    !Array.isArray(payload.entries)
  ) {
    throw new Error('폴더 목록을 읽지 못했어요.')
  }
  return {
    path: payload.path,
    parent: typeof payload.parent === 'string' ? payload.parent : null,
    truncated: payload.truncated === true,
    entries: payload.entries
      .map((entry) => {
        if (
          !entry ||
          typeof entry !== 'object' ||
          typeof (entry as BrowseEntry).name !== 'string' ||
          typeof (entry as BrowseEntry).path !== 'string'
        ) {
          return null
        }
        return {
          name: (entry as BrowseEntry).name,
          path: (entry as BrowseEntry).path,
        }
      })
      .filter((entry): entry is BrowseEntry => entry !== null),
  } satisfies BrowseResult
}
