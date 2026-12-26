/**
 * 토렌트 제목에서 작품 품번(예: FNS-257)을 찾습니다.
 *
 * - 앞의 [..] 【..】 표시와 장식(+++, ★)은 건너뜁니다.
 *   `[MP4/720p] FNS-257 …`, `+++ [FHD] FNS-248 …`
 * - 앞쪽에 없으면 제목 뒤쪽에 단어로 따로 있는 품번을 찾습니다.
 *   `배우이름 - 제목 ROE-555 (Madonna) 2026 WEB-DL`
 * - 동인지 `(C108) [서클 (작가)] …` 는 품번이 아니므로 건너뜁니다.
 *
 * 못 찾으면 null입니다. 틀린 품번을 만드는 것보다 못 찾는 것이 낫습니다.
 */

const CODE_CHARS = '[A-Za-z]{2,8}'
const CODE_DIGITS = '\\d{2,6}'

/** 앞쪽: 표시를 걷어 낸 뒤 바로 시작하는 품번. */
const HEAD_CODE = new RegExp(`^(${CODE_CHARS})[-_ ]?(${CODE_DIGITS})(?![A-Za-z0-9])`)
/** 뒤쪽: 제목 어디든 있되, 앞이 단어 경계여야 합니다. */
const TAIL_CODE = new RegExp(`(${CODE_CHARS})[-_ ]?(${CODE_DIGITS})(?![A-Za-z0-9])`, 'g')

/** 맨 앞이 이 모양이면 동인지·회지라 품번이 없습니다. */
const DOUJIN = [
  /^\s*[(（]\s*(?:C\d{2,3}|COMIC\d+|FF\d{2,3}|SC\d{2,3})\b/i,
  /^\s*[[【]\s*\d{6}\s*[\]】]/,
]

/** 품번처럼 보이지만 메이커 코드가 아닌 것들 (코덱·해상도·화질 표기). */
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

/**
 * 품번처럼 보이는 것이 주소·파일 이름의 일부인지 봅니다.
 * `hhd800.com@ABC-123` 의 `hhd800` 은 품번이 아니라 도메인입니다.
 * 기준: 바로 뒤에 `.` `@` `/` `\` 가 붙었거나, 바로 앞에 글자·숫자가 붙은 경우.
 * (`@` 나 `-` 가 앞에 오는 것은 구분자일 뿐이라 허용합니다. `@ABC-123`, `-ADN-814`)
 */
function isPartOfAddress(text: string, match: RegExpExecArray) {
  const start = match.index
  const end = start + match[0].length
  const before = text[start - 1] ?? ''
  const after = text[end] ?? ''
  return /[A-Za-z0-9]/.test(before) || /[.@/\\]/.test(after)
}

/** 브라우저가 보낸 품번이 이 서버가 만드는 꼴인지 검사합니다. */
export function isProductCode(value: string): boolean {
  return /^[A-Z]{2,8}-\d{2,6}$/.test(value)
}
