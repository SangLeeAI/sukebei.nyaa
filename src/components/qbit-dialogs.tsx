import { useEffect, useState } from 'react'
import { ListPlus, LoaderCircle, RefreshCw } from 'lucide-react'
import { Button } from '@/components/ui/button'
import { Checkbox } from '@/components/ui/checkbox'
import { Input } from '@/components/ui/input'
import { Select } from '@/components/ui/select'
import type { PendingTorrent, ProbedTarget, TargetDetails } from '@/lib/pending'
import { TargetManager, type TargetFormValue } from '@/components/qbit-target-manager'
import { cn } from '@/lib/utils'

function queryKoOf(queryKoMap: Record<string, string>, raw: string) {
  const query = raw.trim().normalize('NFC')
  const translated = query ? queryKoMap[query] : undefined
  return translated && translated !== query ? translated : null
}

/**
 * 어느 qBittorrent로 보낼지 고릅니다.
 * - 대상이 하나뿐이면 선택창 없이 그 대상만 보여 줍니다.
 * - 대상이 없으면(서버가 목록을 못 읽음) 추가를 막습니다.
 */
export function TargetSelect({
  targets,
  value,
  onChange,
  disabled,
  probing,
  probeError,
  onProbe,
  onManage,
  onSaveCredentials,
}: {
  targets: ProbedTarget[]
  value: string
  onChange: (id: string) => void
  disabled?: boolean
  probing?: boolean
  probeError?: string | null
  onProbe?: () => void
  /** "직접 추가·관리" 버튼. 누르면 보낼 곳을 편집하는 창을 엽니다. */
  onManage?: () => void
  /** 인증이 필요한 대상의 계정을 저장합니다. */
  onSaveCredentials?: (
    id: string,
    username: string,
    password: string,
  ) => Promise<void>
}) {
  const current = targets.find((target) => target.id === value) ?? targets[0]
  const [username, setUsername] = useState(current?.username ?? '')
  const [password, setPassword] = useState('')
  const [savingAuth, setSavingAuth] = useState(false)
  const [authError, setAuthError] = useState<string | null>(null)

  useEffect(() => {
    setUsername(current?.username ?? '')
    setPassword('')
    setAuthError(null)
  }, [current?.id, current?.username])

  if (targets.length === 0 || !current) {
    return (
      <div className="rounded-lg border bg-muted/40 p-3">
        <p className="text-sm text-destructive" data-testid="qbit-target-none">
          보낼 qBittorrent가 없어요.
        </p>
        {onManage ? (
          <Button
            type="button"
            variant="outline"
            size="sm"
            className="mt-2 w-full"
            onClick={onManage}
            data-testid="qbit-target-manage"
          >
            <ListPlus data-icon="inline-start" />
            직접 추가
          </Button>
        ) : null}
      </div>
    )
  }

  const state = probeState(current)

  return (
    <div className="rounded-lg border bg-muted/40 p-3">
      <div className="flex items-center justify-between gap-2">
        <span className="text-xs font-medium text-muted-foreground">
          보낼 곳
        </span>
        <div className="flex items-center gap-1">
          {onManage ? (
            <Button
              type="button"
              variant="ghost"
              size="xs"
              onClick={onManage}
              disabled={disabled}
              data-testid="qbit-target-manage"
            >
              <ListPlus data-icon="inline-start" />
              직접 추가
            </Button>
          ) : null}
          {onProbe ? (
            <Button
              type="button"
              variant="ghost"
              size="xs"
              onClick={onProbe}
              disabled={disabled || probing}
              data-testid="qbit-target-probe"
            >
              {probing ? (
                <LoaderCircle data-icon="inline-start" className="animate-spin" />
              ) : (
                <RefreshCw data-icon="inline-start" />
              )}
              {probing ? '확인 중…' : '연결 확인'}
            </Button>
          ) : null}
        </div>
      </div>
      {targets.length === 1 ? (
        <p
          className="mt-1 truncate text-sm font-medium"
          data-testid="qbit-target-single"
        >
          {current.label}
          <span className="ml-1.5 font-normal text-muted-foreground">
            {current.origin}
          </span>
        </p>
      ) : (
        <Select
          aria-label="보낼 qBittorrent"
          data-testid="qbit-target-select"
          value={current.id}
          disabled={disabled}
          onChange={(event) => onChange(event.target.value)}
          className="mt-1.5"
        >
          {targets.map((target) => (
            <option key={target.id} value={target.id}>
              {target.label}
              {target.error ? ' (연결 안 됨)' : ''}
            </option>
          ))}
        </Select>
      )}
      {state ? (
        <p
          className={cn(
            'mt-1.5 break-all text-xs',
            state.failed ? 'text-destructive' : 'text-emerald-600',
          )}
          data-testid="qbit-target-status"
          data-state={state.failed ? 'failed' : 'ok'}
        >
          {state.text}
        </p>
      ) : null}
      {probeError ? (
        <p className="mt-1.5 text-xs text-destructive">{probeError}</p>
      ) : null}
      {current.authRequired && onSaveCredentials ? (
        <div className="mt-2 space-y-2" data-testid="qbit-auth-fields">
          <p className="text-xs text-muted-foreground">
            이 Web UI는 사용자 이름과 비밀번호가 필요해요.
          </p>
          <div className="grid gap-2 sm:grid-cols-2">
            <label className="text-xs font-medium text-muted-foreground">
              사용자 이름
              <Input
                data-testid="qbit-auth-username"
                className="mt-1 font-mono text-xs"
                value={username}
                autoComplete="username"
                disabled={disabled || savingAuth}
                onChange={(event) => setUsername(event.target.value)}
              />
            </label>
            <label className="text-xs font-medium text-muted-foreground">
              비밀번호
              <Input
                data-testid="qbit-auth-password"
                className="mt-1 font-mono text-xs"
                type="password"
                value={password}
                placeholder="비워 두면 저장된 비밀번호"
                autoComplete="current-password"
                disabled={disabled || savingAuth}
                onChange={(event) => setPassword(event.target.value)}
              />
            </label>
          </div>
          {authError ? (
            <p role="alert" className="text-xs text-destructive">
              {authError}
            </p>
          ) : null}
          <Button
            type="button"
            size="sm"
            variant="outline"
            data-testid="qbit-auth-save"
            disabled={disabled || savingAuth}
            onClick={() => {
              setSavingAuth(true)
              setAuthError(null)
              void onSaveCredentials(current.id, username, password)
                .catch((cause) => {
                  setAuthError(
                    cause instanceof Error
                      ? cause.message
                      : '계정을 저장하지 못했어요.',
                  )
                })
                .finally(() => setSavingAuth(false))
            }}
          >
            {savingAuth ? (
              <LoaderCircle data-icon="inline-start" className="animate-spin" />
            ) : null}
            계정 저장
          </Button>
        </div>
      ) : null}
    </div>
  )
}

/** 아직 확인 전이면 null, 확인 결과가 있으면 상태 문구를 줍니다. */
function probeState(target: ProbedTarget) {
  if (target.error) {
    return { text: target.error, failed: true }
  }
  if (target.version) {
    return { text: `연결됨 · qBittorrent ${target.version}`, failed: false }
  }
  return null
}

/**
 * 보낼 곳을 직접 추가·수정·삭제하는 창.
 * 실제 저장은 부모가 하고, 결과 목록을 다시 받아 보여 줍니다.
 */
export function QbitTargetDialog({
  open,
  targets,
  busy,
  error,
  onClose,
  onAdd,
  onUpdate,
  onRemove,
}: {
  open: boolean
  targets: TargetDetails[]
  busy: boolean
  error: string | null
  onClose: () => void
  onAdd: (value: TargetFormValue) => Promise<void>
  onUpdate: (id: string, value: TargetFormValue) => Promise<void>
  onRemove: (id: string, label: string) => Promise<void>
}) {
  if (!open) {
    return null
  }
  return (
    <div
      className="fixed inset-0 z-[60] flex items-end justify-center bg-black/40 p-4 sm:items-center"
      role="presentation"
    >
      <div
        role="dialog"
        aria-modal="true"
        aria-labelledby="qbit-targets-title"
        data-testid="qbit-target-dialog"
        className="flex max-h-[90vh] w-full max-w-lg flex-col rounded-xl border bg-card shadow-lg"
      >
        <div className="border-b p-4">
          <h2 id="qbit-targets-title" className="font-heading text-lg">
            보낼 곳
          </h2>
          <p className="mt-1 text-sm text-muted-foreground">
            토렌트를 보낼 qBittorrent Web UI를 직접 추가하거나 고칩니다.
            환경 변수로 넣은 곳은 여기서 고칠 수 없어요.
          </p>
        </div>
        <div className="min-h-0 flex-1 overflow-y-auto p-4">
          <TargetManager
            targets={targets}
            busy={busy}
            error={error}
            onAdd={onAdd}
            onUpdate={onUpdate}
            onRemove={onRemove}
          />
        </div>
        <div className="flex justify-end border-t p-4">
          <Button type="button" variant="outline" onClick={onClose} disabled={busy}>
            닫기
          </Button>
        </div>
      </div>
    </div>
  )
}

export function QbitPromptDialog({
  open,
  count,
  busy,
  error,
  targets,
  targetId,
  probing,
  probeError,
  onTargetChange,
  onProbe,
  onManage,
  onSaveCredentials,
  onAdd,
  onLater,
}: {
  open: boolean
  count: number
  busy: boolean
  error: string | null
  targets: ProbedTarget[]
  targetId: string
  probing?: boolean
  probeError?: string | null
  onTargetChange: (id: string) => void
  onProbe?: () => void
  onManage?: () => void
  onSaveCredentials?: (
    id: string,
    username: string,
    password: string,
  ) => Promise<void>
  onAdd: () => void
  onLater: () => void
}) {
  if (!open) {
    return null
  }
  return (
    <div
      className="fixed inset-0 z-50 flex items-end justify-center bg-black/40 p-4 sm:items-center"
      role="presentation"
    >
      <div
        role="dialog"
        aria-modal="true"
        aria-labelledby="qbit-prompt-title"
        data-testid="qbit-prompt"
        className="w-full max-w-md rounded-xl border bg-card p-4 shadow-lg"
      >
        <h2 id="qbit-prompt-title" className="font-heading text-lg">
          qBittorrent에 추가할까요?
        </h2>
        <p className="mt-2 text-sm text-muted-foreground">
          받은 토렌트 {count}개를 고른 qBittorrent에 넣을까요? 나중에 하면
          미추가 목록에 남겨 둡니다. 파일은 디스크에 그대로 있습니다.
        </p>
        <div className="mt-3">
          <TargetSelect
            targets={targets}
            value={targetId}
            onChange={onTargetChange}
            disabled={busy}
            probing={probing}
            probeError={probeError}
            onProbe={onProbe}
            onManage={onManage}
            onSaveCredentials={onSaveCredentials}
          />
        </div>
        {error ? (
          <p role="alert" className="mt-3 text-sm text-destructive">
            {error}
          </p>
        ) : null}
        <div className="mt-4 flex flex-col-reverse gap-2 sm:flex-row sm:justify-end">
          <Button
            type="button"
            variant="outline"
            data-testid="qbit-later"
            onClick={onLater}
            disabled={busy}
          >
            나중에
          </Button>
          <Button
            type="button"
            data-testid="qbit-add-now"
            onClick={onAdd}
            disabled={busy || targets.length === 0}
          >
            {busy ? (
              <LoaderCircle data-icon="inline-start" className="animate-spin" />
            ) : null}
            추가
          </Button>
        </div>
      </div>
    </div>
  )
}

export function PendingQbitDialog({
  open,
  items,
  queryKoMap,
  selected,
  busy,
  error,
  targets,
  targetId,
  probing,
  probeError,
  onClose,
  onToggle,
  onSelectAll,
  onClear,
  onTargetChange,
  onProbe,
  onManage,
  onSaveCredentials,
  onAdd,
  onDelete,
}: {
  open: boolean
  items: PendingTorrent[]
  queryKoMap: Record<string, string>
  selected: Set<number>
  busy: boolean
  error: string | null
  targets: ProbedTarget[]
  targetId: string
  probing?: boolean
  probeError?: string | null
  onClose: () => void
  onToggle: (id: number, checked: boolean) => void
  onSelectAll: () => void
  onClear: () => void
  onTargetChange: (id: string) => void
  onProbe?: () => void
  onManage?: () => void
  onSaveCredentials?: (
    id: string,
    username: string,
    password: string,
  ) => Promise<void>
  onAdd: () => void
  onDelete: () => void
}) {
  if (!open) {
    return null
  }
  const selectedCount = selected.size
  return (
    <div
      className="fixed inset-0 z-50 flex items-end justify-center bg-black/40 p-4 sm:items-center"
      role="presentation"
    >
      <div
        role="dialog"
        aria-modal="true"
        aria-labelledby="pending-title"
        data-testid="pending-dialog"
        className="flex max-h-[85vh] w-full max-w-lg flex-col rounded-xl border bg-card shadow-lg"
      >
        <div className="border-b p-4">
          <h2 id="pending-title" className="font-heading text-lg">
            미추가 파일
          </h2>
          <p className="mt-1 text-sm text-muted-foreground">
            qBittorrent에 아직 넣지 않은 토렌트입니다. 고른 뒤 추가하세요.
          </p>
        </div>
        <div className="flex flex-wrap gap-2 border-b px-4 py-2">
          <Button
            type="button"
            variant="outline"
            size="sm"
            onClick={onSelectAll}
            disabled={items.length === 0 || selectedCount === items.length || busy}
          >
            전체 선택
          </Button>
          <Button
            type="button"
            variant="outline"
            size="sm"
            onClick={onClear}
            disabled={selectedCount === 0 || busy}
          >
            선택 해제
          </Button>
          <Button
            type="button"
            variant="destructive"
            size="sm"
            data-testid="pending-delete"
            onClick={onDelete}
            disabled={selectedCount === 0 || busy}
          >
            선택 지움
            {selectedCount > 0 ? ` (${selectedCount})` : ''}
          </Button>
        </div>
        <ul className="min-h-0 flex-1 overflow-y-auto divide-y">
          {items.length === 0 ? (
            <li className="p-4 text-sm text-muted-foreground">
              미추가 파일이 없어요.
            </li>
          ) : (
            items.map((item) => (
              <li key={item.id} className="flex items-start gap-3 p-4">
                <Checkbox
                  data-testid={`pending-checkbox-${item.id}`}
                  checked={selected.has(item.id)}
                  onCheckedChange={(value) => onToggle(item.id, value === true)}
                  aria-label={`${item.titleKo} 선택`}
                  className="mt-1"
                />
                <div className="min-w-0 flex-1">
                  <p className="font-medium leading-snug">{item.titleKo}</p>
                  {item.titleKo !== item.title ? (
                    <p className="break-all text-xs text-muted-foreground">
                      {item.title}
                    </p>
                  ) : null}
                  <p className="mt-1 text-xs text-muted-foreground">
                    {item.query}
                    {queryKoOf(queryKoMap, item.query) ? (
                      <span
                        data-testid={`pending-query-ko-${item.id}`}
                        className="ml-1.5"
                      >
                        ({queryKoOf(queryKoMap, item.query)})
                      </span>
                    ) : null}{' '}
                    · {item.date}
                  </p>
                </div>
              </li>
            ))
          )}
        </ul>
        {error ? (
          <p role="alert" className="px-4 pt-3 text-sm text-destructive">
            {error}
          </p>
        ) : null}
        <div className="border-t p-4">
          <TargetSelect
            targets={targets}
            value={targetId}
            onChange={onTargetChange}
            disabled={busy}
            probing={probing}
            probeError={probeError}
            onProbe={onProbe}
            onManage={onManage}
            onSaveCredentials={onSaveCredentials}
          />
          <div className="mt-3 flex flex-col-reverse gap-2 sm:flex-row sm:justify-end">
            <Button
              type="button"
              variant="outline"
              onClick={onClose}
              disabled={busy}
            >
              닫기
            </Button>
            <Button
              type="button"
              data-testid="pending-add"
              onClick={onAdd}
              disabled={selectedCount === 0 || busy || targets.length === 0}
            >
              {busy ? (
                <LoaderCircle data-icon="inline-start" className="animate-spin" />
              ) : null}
              qBittorrent에 추가
              {selectedCount > 0 ? ` (${selectedCount})` : ''}
            </Button>
          </div>
        </div>
      </div>
    </div>
  )
}
