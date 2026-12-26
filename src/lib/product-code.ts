/**
 * 토렌트 제목에서 작품 품번(예: FNS-257)을 찾습니다.
 * 서버의 server/product-code.ts 와 같은 규칙입니다.
 */

const CODE_CHARS = '[A-Za-z]{2,8}'
const CODE_DIGITS = '\\d{2,6}'

const HEAD_CODE = new RegExp(`^(${CODE_CHARS})[-_ ]?(${CODE_DIGITS})(?![A-Za-z0-9])`)
const TAIL_CODE = new RegExp(`(${CODE_CHARS})[-_ ]?(${CODE_DIGITS})(?![A-Za-z0-9])`, 'g')

const DOUJIN = [
  /^\s*[(（]\s*(?:C\d{2,3}|COMIC\d+|FF\d{2,3}|SC\d{2,3})\b/i,
  /^\s*[[【]\s*\d{6}\s*[\]】]/,
]

const NOT_A_CODE = new Set([
  'HTTP', 'HTTPS', 'WWW', 'MP4', 'MKV', 'AVI',
  'FHD', 'UHD', 'QHD', 'HEVC', 'X264', 'X265', 'H264', 'H265', 'AVC', 'AV1',
  'DDP', 'AAC', 'AC3', 'FLAC', 'WEB', 'DL', 'GB', 'MB', 'KB',
  'CD', 'DISC', 'PART', 'EP', 'VOL', 'NO', 'ID', 'TOP', 'NEW', 'FULL',
])

const MAX_TITLE = 1000

function normalize(prefix: string, digits: string) {
  return `${prefix.toUpperCase()}-${digits}`
}

function stripLeadingTags(title: string) {
  let rest = title.replace(/^[\s+★☆●◆■・:：\-—~~=]+/, '')
  for (let count = 0; count < 4; count += 1) {
    const next = rest.replace(/^[[【(（][^】\]）)]{0,40}[】\]）)]\s*/, '')
    if (next === rest) {
      break
    }
    rest = next
  }
  return rest
}

function isPartOfAddress(text: string, match: RegExpExecArray) {
  const start = match.index
  const end = start + match[0].length
  const before = text[start - 1] ?? ''
  const after = text[end] ?? ''
  return /[A-Za-z0-9]/.test(before) || /[.@/\\]/.test(after)
}

/** 품번을 찾으면 `FNS-257` 꼴로 돌려주고, 없으면 null입니다. */
export function extractProductCode(title: string): string | null {
  const text = title.slice(0, MAX_TITLE)
  if (!text || DOUJIN.some((pattern) => pattern.test(text))) {
    return null
  }

  const head = HEAD_CODE.exec(stripLeadingTags(text))
  if (head && !NOT_A_CODE.has(head[1].toUpperCase())) {
    if (!isPartOfAddress(text, head)) {
      return normalize(head[1], head[2])
    }
  }

  for (const match of text.matchAll(TAIL_CODE)) {
    const prefix = match[1].toUpperCase()
    if (NOT_A_CODE.has(prefix)) {
      continue
    }
    if (isPartOfAddress(text, match)) {
      continue
    }
    return normalize(match[1], match[2])
  }
  return null
}