import { useEffect, useRef, useState } from 'react'
import { LoaderCircle, Lock, Pencil, Plus, Trash2, X } from 'lucide-react'
import { Button } from '@/components/ui/button'
import { Input } from '@/components/ui/input'
import { checkQbittorrentAuth, type TargetDetails } from '@/lib/pending'

export type TargetFormValue = {
  label: string
  origin: string
  username: string
  password: string
}

const EMPTY_FORM: TargetFormValue = {
  label: '',
  origin: '',
  username: '',
  password: '',
}

/**
 * 보낼 곳 목록을 보고 고치는 창의 본문.
 * - 환경 변수에서 온 대상(source=env)은 보여 주기만 합니다.
 * - 화면에서 추가한 대상(source=manual)은 고치거나 지울 수 있습니다.
 * 비밀번호는 서버가 보내 주지 않으므로, 고칠 때 비워 두면 그대로 둡니다.
 */
export function TargetManager({
  targets,
  busy,
  error,
  onAdd,
  onUpdate,
  onRemove,
}: {
  targets: TargetDetails[]
  /** 저장·삭제 요청이 진행 중인가 */
  busy: boolean
  error: string | null
  onAdd: (value: TargetFormValue) => Promise<void>
  onUpdate: (id: string, value: TargetFormValue) => Promise<void>
  onRemove: (id: string, label: string) => Promise<void>
}) {
  // null이면 목록 보기, 'new'면 추가, 그 밖은 그 id를 고치는 중입니다.
  const [editing, setEditing] = useState<'new' | string | null>(null)
  const [form, setForm] = useState<TargetFormValue>(EMPTY_FORM)
  const [formError, setFormError] = useState<string | null>(null)
  const [authState, setAuthState] = useState<
    'idle' | 'checking' | 'needed' | 'open' | 'error'
  >('idle')
  const [authNote, setAuthNote] = useState('')
  const firstFieldRef = useRef<HTMLInputElement>(null)

  // 폼이 열리면 첫 칸에 바로 입력할 수 있게 초점을 둡니다.
  useEffect(() => {
    if (editing) {
      firstFieldRef.current?.focus()
    }
  }, [editing])

  const editingTarget =
    editing && editing !== 'new'
      ? (targets.find((target) => target.id === editing) ?? null)
      : null

  function openAdd() {
    setForm(EMPTY_FORM)
    setFormError(null)
    setAuthState('idle')
    setAuthNote('')
    setEditing('new')
  }

  function openEdit(target: TargetDetails) {
    setForm({
      label: target.label,
      origin: target.origin,
      username: target.username ?? '',
      // 비밀번호는 받을 수 없으니 비워 두고, 비워 두면 유지됩니다.
      password: '',
    })
    setFormError(null)
    setAuthState('idle')
    setAuthNote('')
    setEditing(target.id)
  }

  function closeForm() {
    setEditing(null)
    setFormError(null)
    setAuthState('idle')
    setAuthNote('')
  }

  // 주소를 적으면 로그인 없이 붙어 보고, 인증이 필요할 때만 계정 칸을 엽니다.
  useEffect(() => {
    if (!editing) {
      return
    }
    const origin = form.origin.trim()
    if (!origin) {
      setAuthState('idle')
      setAuthNote('')
      return
    }
    const controller = new AbortController()
    setAuthState('checking')
    setAuthNote('인증이 필요한지 확인하는 중…')
    const timer = window.setTimeout(() => {
      void checkQbittorrentAuth(origin, controller.signal)
        .then((result) => {
          if (controller.signal.aborted) {
            return
          }
          if (!result.reachable) {
            setAuthState('error')
            setAuthNote(
              result.error || '이 주소에 연결하지 못했어요. 주소와 포트를 확인해 주세요.',
            )
            return
          }
          if (result.authRequired) {
            setAuthState('needed')
            setAuthNote('이 Web UI는 사용자 이름과 비밀번호가 필요해요.')
            return
          }
          setAuthState('open')
          setAuthNote(
            result.version
              ? `인증 없이 연결됩니다 · qBittorrent ${result.version}`
              : '인증 없이 연결됩니다.',
          )
        })
        .catch((cause) => {
          if (controller.signal.aborted) {
            return
          }
          setAuthState('error')
          setAuthNote(
            cause instanceof Error
              ? cause.message
              : '인증이 필요한지 확인하지 못했어요.',
          )
        })
    }, 400)
    return () => {
      controller.abort()
      window.clearTimeout(timer)
    }
  }, [editing, form.origin])

  function edit(key: keyof TargetFormValue, value: string) {
    setForm((current) => ({ ...current, [key]: value }))
    setFormError(null)
  }

  async function submit() {
    setFormError(null)
    try {
      if (editing === 'new') {
        await onAdd(form)
      } else if (editing) {
        await onUpdate(editing, form)
      }
      closeForm()
    } catch (cause) {
      setFormError(
        cause instanceof Error ? cause.message : '저장하지 못했어요.',
      )
    }
  }

  return (
    <div className="space-y-2" data-testid="qbit-target-manager">
      {error ? (
        <p role="alert" className="text-sm text-destructive">
          {error}
        </p>
      ) : null}
      <ul className="divide-y rounded-lg border">
        {targets.map((target) => {
          // source를 보내지 않는 옛 서버일 수 있으므로, env라고 명시한 경우만 잠급니다.
          const locked = target.source === 'env'
          return (
            <li
              key={target.id}
              className="flex items-center gap-2 px-3 py-2"
              data-testid="qbit-target-row"
              data-source={target.source ?? 'env'}
            >
              <div className="min-w-0 flex-1">
                <p className="flex items-center gap-1.5 truncate text-sm">
                  <span className="font-medium">{target.label}</span>
                  {locked ? (
                    <span
                      className="inline-flex items-center gap-0.5 text-xs text-muted-foreground"
                      title="환경 변수에서 온 대상이라 화면에서 고칠 수 없어요"
                    >
                      <Lock className="size-3" />
                      환경 변수
                    </span>
                  ) : null}
                </p>
                <p className="truncate font-mono text-xs text-muted-foreground">
                  {target.origin}
                </p>
              </div>
              {locked ? null : (
                <div className="flex shrink-0 gap-1">
                  <Button
                    type="button"
                    variant="ghost"
                    size="xs"
                    disabled={busy}
                    onClick={() => openEdit(target)}
                    data-testid="qbit-target-edit"
                  >
                    <Pencil data-icon="inline-start" />
                    수정
                  </Button>
                  <Button
                    type="button"
                    variant="ghost"
                    size="icon"
                    className="size-6 text-muted-foreground hover:text-destructive"
                    aria-label={`${target.label} 지우기`}
                    title="지우기"
                    disabled={busy}
                    onClick={() => void onRemove(target.id, target.label)}
                    data-testid="qbit-target-remove"
                  >
                    <Trash2 />
                  </Button>
                </div>
              )}
            </li>
          )
        })}
      </ul>
      {targets.length === 0 ? (
        <p className="text-sm text-muted-foreground">
          보낼 곳이 없어요. 아래에서 직접 추가하세요.
        </p>
      ) : null}

      {editing ? (
        <div
          className="space-y-2 rounded-lg border bg-muted/40 p-3"
          data-testid="qbit-target-form"
        >
          <p className="text-xs font-medium text-muted-foreground">
            {editing === 'new' ? '보낼 곳 직접 추가' : `"${editingTarget?.label}" 고치기`}
          </p>
          <Field
            ref={firstFieldRef}
            id="qbit-target-label"
            label="이름"
            hint="목록에 보이는 이름"
            value={form.label}
            placeholder="거실 NAS"
            onChange={(value) => edit('label', value)}
            onSubmit={() => void submit()}
          />
          <Field
            id="qbit-target-origin"
            label="Web UI 주소"
            hint="qBittorrent 설정의 Web UI 주소. http:// 는 빼도 됩니다."
            value={form.origin}
            placeholder="http://192.168.0.50:8080"
            onChange={(value) => edit('origin', value)}
            onSubmit={() => void submit()}
          />
          {authNote ? (
            <p
              className={
                authState === 'error'
                  ? 'text-xs text-destructive'
                  : 'text-xs text-muted-foreground'
              }
              data-testid="qbit-target-auth-note"
            >
              {authNote}
            </p>
          ) : null}
          {authState === 'needed' || authState === 'error' ? (
            <div className="grid gap-2 sm:grid-cols-2" data-testid="qbit-target-auth">
              <Field
                id="qbit-target-username"
                label="사용자 이름"
                hint="비워 두면 기본 계정"
                value={form.username}
                placeholder="admin"
                autoComplete="username"
                onChange={(value) => edit('username', value)}
                onSubmit={() => void submit()}
              />
              <Field
                id="qbit-target-password"
                label="비밀번호"
                hint={
                  editing === 'new'
                    ? '비워 두면 기본 비밀번호'
                    : editingTarget?.hasPassword
                      ? '비워 두면 지금 비밀번호를 그대로 둡니다'
                      : '비워 두면 기본 비밀번호'
                }
                value={form.password}
                placeholder={
                  editing !== 'new' && editingTarget?.hasPassword
                    ? '저장된 비밀번호 있음'
                    : ''
                }
                type="password"
                autoComplete="new-password"
                onChange={(value) => edit('password', value)}
              />
            </div>
          ) : null}
          {formError ? (
            <p role="alert" className="text-sm text-destructive">
              {formError}
            </p>
          ) : null}
          <div className="flex justify-end gap-2">
            <Button
              type="button"
              variant="ghost"
              size="sm"
              disabled={busy}
              onClick={closeForm}
            >
              <X data-icon="inline-start" />
              취소
            </Button>
            <Button
              type="button"
              size="sm"
              disabled={busy}
              onClick={() => void submit()}
              data-testid="qbit-target-submit"
            >
              {busy ? (
                <LoaderCircle data-icon="inline-start" className="animate-spin" />
              ) : null}
              {editing === 'new' ? '추가' : '저장'}
            </Button>
          </div>
        </div>
      ) : (
        <Button
          type="button"
          variant="outline"
          size="sm"
          className="w-full"
          disabled={busy}
          onClick={openAdd}
          data-testid="qbit-target-add-open"
        >
          <Plus data-icon="inline-start" />
          직접 추가
        </Button>
      )}
    </div>
  )
}

const FIELD_CLASS = 'mt-1 font-mono text-xs'

type FieldProps = {
  id: string
  label: string
  hint: string
  value: string
  placeholder: string
  onChange: (value: string) => void
  type?: 'text' | 'password'
  autoComplete?: string
  onSubmit?: () => void
}

function Field({
  id,
  label,
  hint,
  value,
  placeholder,
  onChange,
  type = 'text',
  autoComplete,
  onSubmit,
  ref,
}: FieldProps & { ref?: React.Ref<HTMLInputElement> }) {
  return (
    <div>
      <label htmlFor={id} className="text-xs font-medium text-muted-foreground">
        {label}
      </label>
      <Input
        ref={ref}
        id={id}
        type={type}
        value={value}
        placeholder={placeholder}
        autoComplete={autoComplete}
        onChange={(event) => onChange(event.target.value)}
        onKeyDown={(event) => {
          if (event.key === 'Enter' && onSubmit) {
            event.preventDefault()
            onSubmit()
          }
        }}
        className={FIELD_CLASS}
      />
      <span className="mt-0.5 block text-xs text-muted-foreground">{hint}</span>
    </div>
  )
}
