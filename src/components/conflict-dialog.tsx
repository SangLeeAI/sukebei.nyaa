import { AlertTriangle } from 'lucide-react'
import { Button } from '@/components/ui/button'
import { Checkbox } from '@/components/ui/checkbox'
import type { ConflictDecisions, ConflictItem } from '@/lib/torrents'

export function ConflictDialog({
  open,
  items,
  selected,
  onToggle,
  onSelectAll,
  onClear,
  onResolve,
}: {
  open: boolean
  items: ConflictItem[]
  selected: Set<string>
  onToggle: (id: string, checked: boolean) => void
  onSelectAll: () => void
  onClear: () => void
  onResolve: (decisions: ConflictDecisions) => void
}) {
  if (!open) {
    return null
  }
  const selectedCount = selected.size
  const allSelected = items.length > 0 && selectedCount === items.length
  const unselectedCount = items.length - selectedCount

  const decide = (action: 'rename' | 'skip', ids: string[]) => {
    const decisions: Record<string, 'rename' | 'skip'> = {}
    for (const id of ids) {
      decisions[id] = action
    }
    onResolve(decisions)
  }

  return (
    <div
      className="fixed inset-0 z-50 flex items-end justify-center bg-black/40 p-4 sm:items-center"
      role="presentation"
    >
      <div
        role="dialog"
        aria-modal="true"
        aria-labelledby="conflict-title"
        data-testid="conflict-dialog"
        className="flex max-h-[85vh] w-full max-w-lg flex-col rounded-xl border bg-card shadow-lg"
      >
        <div className="border-b p-4">
          <h2
            id="conflict-title"
            className="flex items-center gap-2 font-heading text-lg"
          >
            <AlertTriangle className="size-5 text-amber-500" />
            같은 이름의 파일이 이미 있어요
          </h2>
          <p className="mt-1 text-sm text-muted-foreground">
            저장하려는 토렌트 {items.length}개가 대상 폴더에 이미 있습니다. 새
            이름으로 받으면 이름 뒤에 (1), (2)…를 붙입니다.
          </p>
        </div>
        <div className="flex flex-wrap gap-2 border-b px-4 py-2">
          <Button
            type="button"
            variant="outline"
            size="sm"
            onClick={onSelectAll}
            disabled={allSelected}
          >
            전체 선택
          </Button>
          <Button
            type="button"
            variant="outline"
            size="sm"
            onClick={onClear}
            disabled={selectedCount === 0}
          >
            선택 해제
          </Button>
        </div>
        <ul className="min-h-0 flex-1 overflow-y-auto divide-y">
          {items.map((item) => (
            <li key={item.id} className="flex items-start gap-3 p-4">
              <Checkbox
                data-testid={`conflict-checkbox-${item.id}`}
                checked={selected.has(item.id)}
                onCheckedChange={(value) => onToggle(item.id, value === true)}
                aria-label={`${item.title} 선택`}
                className="mt-1"
              />
              <div className="min-w-0 flex-1">
                <p className="break-all font-medium leading-snug">{item.title}</p>
                <p className="mt-1 break-all text-xs text-muted-foreground">
                  {item.filename}
                </p>
              </div>
            </li>
          ))}
        </ul>
        <div className="border-t p-4">
          <div className="flex flex-col-reverse gap-2 sm:flex-row sm:justify-end">
            <Button
              type="button"
              variant="outline"
              data-testid="conflict-cancel"
              onClick={() => onResolve(null)}
            >
              취소
            </Button>
            <Button
              type="button"
              variant="outline"
              data-testid="conflict-skip-all"
              onClick={() => decide('skip', items.map((item) => item.id))}
            >
              모두 건너뛰기
            </Button>
            <Button
              type="button"
              data-testid="conflict-rename-all"
              onClick={() => decide('rename', items.map((item) => item.id))}
            >
              모두 새 이름으로
            </Button>
          </div>
          <div className="mt-2 flex flex-col-reverse gap-2 sm:flex-row sm:justify-end">
            <Button
              type="button"
              variant="ghost"
              size="sm"
              data-testid="conflict-skip-selected"
              onClick={() => decide('skip', [...selected])}
              disabled={selectedCount === 0}
            >
              선택만 건너뛰기
              {selectedCount > 0 ? ` (${selectedCount})` : ''}
            </Button>
            <Button
              type="button"
              variant="ghost"
              size="sm"
              data-testid="conflict-rename-selected"
              onClick={() => decide('rename', [...selected])}
              disabled={selectedCount === 0}
            >
              선택만 새 이름으로
              {selectedCount > 0 ? ` (${selectedCount})` : ''}
            </Button>
          </div>
          {selectedCount > 0 && unselectedCount > 0 ? (
            <p className="mt-2 text-right text-xs text-muted-foreground">
              선택하지 않은 {unselectedCount}개는 이번에 받지 않아요.
            </p>
          ) : null}
        </div>
      </div>
    </div>
  )
}
