/**
 * 글을 클립보드에 복사합니다. 성공하면 true, 실패하면 false입니다.
 *
 * 이 앱은 같은 네트워크의 다른 기기에서 `http://` 로도 접근합니다.
 * 그 경우(비-보안 컨텍스트) `navigator.clipboard` 가 없거나 거부됩니다.
 * 또한 `execCommand('copy')` 는 브라우저가 사용자 제스처를 유효하다고
 * 보는 짧은 시간 안에서만 성공합니다. `await` 뒤에 부르면 제스처를
 * 놓쳐 실패하므로, **기다림 없이 동기적으로 먼저** 시도합니다.
 */
export async function copyText(text: string): Promise<boolean> {
  // 1) 사용자 제스처 안에서 바로 시도합니다. (http:// LAN 접근에서도 동작)
  if (legacyCopy(text)) {
    return true
  }
  // 2) 여기까지 왔으면 execCommand 가 막힌 경우입니다.
  //    보안 컨텍스트라면 비동기 API 를 다시 시도합니다.
  if (window.isSecureContext && navigator.clipboard?.writeText) {
    try {
      await navigator.clipboard.writeText(text)
      return true
    } catch {
      // 둘 다 실패했습니다.
    }
  }
  return false
}

function legacyCopy(text: string): boolean {
  try {
    const input = document.createElement('textarea')
    input.value = text
    input.setAttribute('readonly', '')
    // 화면 밖에 둡니다. opacity 0 만 쓰면 일부 브라우저가 스크롤을 움직입니다.
    input.style.position = 'fixed'
    input.style.top = '0'
    input.style.left = '-9999px'
    document.body.appendChild(input)
    input.select()
    const ok = document.execCommand('copy')
    document.body.removeChild(input)
    return ok
  } catch {
    return false
  }
}
