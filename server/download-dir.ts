import { readdirSync, readFileSync, rmSync, statSync, writeFileSync, mkdirSync } from 'node:fs'
import os from 'node:os'
import path from 'node:path'
import { SearchError } from './sukebei-search.ts'

const CONFIG_PATH = path.join(
  import.meta.dirname,
  '..',
  'data',
  'download-dir.json',
)

export type DownloadDirSource = 'default' | 'env' | 'setting'

export type DownloadDirConfig = {
  /** 절대 경로. 기본값·환경 변수·설정 중 하나에서 옵니다. */
  directory: string
  source: DownloadDirSource
  /** true면 현재 경로가 환경 변수로 고정되어 있어 화면에서 바꿀 수 없습니다. */
  locked: boolean
}

const PATH_MAX = 4096
/** 한 번에 보여 주는 하위 폴더 수 */
const LIST_MAX = 500

function defaultDirectory() {
  return path.join(os.homedir(), 'Downloads')
}

function envDirectory() {
  return process.env.NYAA_TORRENT_DIR?.trim() ?? ''
}

/** `~` 로 시작하면 홈 디렉터리로 펼칩니다. 상대 경로는 현재 작업 폴더 기준으로 둡니다. */
export function expandPath(raw: string): string {
  const trimmed = raw.trim()
  if (!trimmed) {
    return ''
  }
  if (trimmed === '~') {
    return os.homedir()
  }
  if (trimmed.startsWith('~/')) {
    // `path.resolve` 에 절대 경로를 넘기면 앞의 홈이 무시되므로 `/`를 떼고 이어 붙입니다.
    return path.join(os.homedir(), trimmed.slice(2))
  }
  return path.resolve(trimmed)
}

function readSetting(): string {
  try {
    const parsed: unknown = JSON.parse(readFileSync(CONFIG_PATH, 'utf8'))
    if (
      parsed &&
      typeof parsed === 'object' &&
      'directory' in parsed &&
      typeof (parsed as { directory: unknown }).directory === 'string'
    ) {
      return expandPath((parsed as { directory: string }).directory)
    }
  } catch {
    // 설정 파일이 없거나 읽을 수 없으면 env·기본값 사용
  }
  return ''
}

export function getDownloadDirConfig(): DownloadDirConfig {
  const env = envDirectory()
  if (env) {
    // 환경 변수가 있으면 그게 우선이고, 화면에서 바꾸지 못합니다.
    return {
      directory: expandPath(env),
      source: 'env',
      locked: true,
    }
  }
  const setting = readSetting()
  if (setting) {
    return { directory: setting, source: 'setting', locked: false }
  }
  return { directory: defaultDirectory(), source: 'default', locked: false }
}

/** 저장에 쓰는 폴더. 항상 절대 경로입니다. */
export function downloadsDirectory() {
  return getDownloadDirConfig().directory
}

/**
 * 폴더가 실제로 있는지 확인합니다.
 * - 없으면 만들지 않고 거절합니다 (오타로 엉뚱한 폴더를 만드는 일을 막습니다).
 * - 폴더가 아니면(파일 등) 거절합니다.
 */
function assertDirectory(directory: string) {
  let stats
  try {
    stats = statSync(directory)
  } catch {
    throw new SearchError(
      `폴더가 없어요: ${directory}\n먼저 폴더를 만든 뒤 다시 지정해 주세요.`,
      400,
    )
  }
  if (!stats.isDirectory()) {
    throw new SearchError('폴더가 아닌 경로예요. 폴더를 지정해 주세요.', 400)
  }
}

export function setDownloadDir(rawDirectory: unknown): DownloadDirConfig {
  if (typeof rawDirectory !== 'string' || !rawDirectory.trim()) {
    throw new SearchError('폴더 경로를 입력해 주세요.', 400)
  }
  const directory = expandPath(rawDirectory)
  if (directory.includes('\0') || directory.length > PATH_MAX) {
    throw new SearchError('폴더 경로가 올바르지 않아요.', 400)
  }
  if (envDirectory()) {
    throw new SearchError(
      'NYAA_TORRENT_DIR 환경 변수가 지정되어 있어 화면에서 바꿀 수 없어요. 환경 변수를 지운 뒤 서버를 다시 시작해 주세요.',
      400,
    )
  }
  assertDirectory(directory)

  mkdirSync(path.dirname(CONFIG_PATH), { recursive: true })
  writeFileSync(
    CONFIG_PATH,
    JSON.stringify({ directory }, null, 2) + '\n',
  )
  return getDownloadDirConfig()
}

/** 화면에서 지정한 폴더를 지우고 기본값(~/Downloads)으로 돌아갑니다. 실제 폴더는 건드리지 않습니다. */
export function clearDownloadDir(): DownloadDirConfig {
  rmSync(CONFIG_PATH, { force: true })
  return getDownloadDirConfig()
}

export type BrowseEntry = {
  name: string
  /** 절대 경로 */
  path: string
}

/**
 * 지정한 경로의 하위 폴더 이름만 나열합니다.
 * 파일 이름은 주지 않습니다. 이 API는 서버의 어느 폴더든 볼 수 있게 되는 기능이라
 * 노출 범위를 "폴더 이름"으로만 제한합니다.
 */
export function browseDirectories(rawPath: string | null): {
  path: string
  parent: string | null
  entries: BrowseEntry[]
  /** 하위 폴더가 너무 많아 일부만 보여 줬다면 true */
  truncated: boolean
} {
  const directory = rawPath ? expandPath(rawPath) : os.homedir()
  assertDirectory(directory)

  let names: string[]
  try {
    names = readdirSync(directory).sort((a, b) => a.localeCompare(b, 'ko'))
  } catch (cause) {
    const code = (cause as NodeJS.ErrnoException)?.code
    if (code === 'EACCES' || code === 'EPERM') {
      throw new SearchError(`접근 권한이 없어요: ${directory}`, 403)
    }
    throw new SearchError(`폴더를 읽지 못했어요: ${directory}`, 500)
  }

  const entries: BrowseEntry[] = []
  let truncated = false
  for (const name of names) {
    if (name.startsWith('.')) {
      // 숨긴 폴더는 기본적으로 보여 주지 않습니다.
      continue
    }
    const full = path.join(directory, name)
    try {
      if (!statSync(full).isDirectory()) {
        continue
      }
    } catch {
      // 권한이 없거나 깨진 링크는 건너뜁니다.
      continue
    }
    if (entries.length >= LIST_MAX) {
      truncated = true
      break
    }
    entries.push({ name, path: full })
  }

  const parent = path.dirname(directory)
  return {
    path: directory,
    parent: parent === directory ? null : parent,
    entries,
    truncated,
  }
}
