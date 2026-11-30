import { useEffect, useMemo, useRef, useState } from 'react'
import { useQuery } from '@tanstack/react-query'
import {
  CheckCircle2,
  ChevronDown,
  ChevronLeft,
  ChevronRight,
  ChevronUp,
  Download,
  FileText,
  GitCommitHorizontal,
  ImageIcon,
  MinusCircle,
  XCircle,
} from 'lucide-react'
import { attachmentDownloadPath, fetchAttachmentBlob } from '@/features/attachments/api/attachments-api'
import { formatFileSize, truncateFileName } from '@/features/attachments/lib/display'
import { describeAttachmentError } from '@/features/attachments/lib/errors'
import type { AttachmentSummary } from '@/features/attachments/model/types'
import { AttachmentPreviewButton, resolveImageAttachmentMime } from '@/features/attachments/ui/attachment-preview'
import { formatDateTime } from '@/shared/lib/format'
import { Badge } from '@/shared/ui/controls/badge'
import { Button } from '@/shared/ui/controls/button'
import { Dialog, DialogContent, DialogHeader, DialogTitle } from '@/shared/ui/controls/dialog'
import { Skeleton } from '@/shared/ui/controls/skeleton'
import { StatusBadge } from '@/shared/ui/status-badge'
import { CHECK_STATUS_LABELS, VERDICT_LABELS, checkStatusTone, verdictTone } from '../model/labels'
import type { WorkItemVerification } from '../model/types'

/**
 * 通过受鉴权的下载接口拉取单张验证图片并生成对象 URL，支持卸载自动释放内存。
 * @param attachment 附件摘要。
 * @returns 图片对象 URL 与加载/错误状态。
 */
function useAuthenticatedImageUrl(attachment: AttachmentSummary | null) {
  const mime = attachment ? resolveImageAttachmentMime(attachment) : null
  const query = useQuery({
    queryKey: ['attachments', 'image-thumb', attachment?.id ?? ''],
    enabled: Boolean(attachment && mime && attachment.contentAvailable !== false),
    staleTime: 5 * 60_000,
    retry: false,
    queryFn: ({ signal }) => fetchAttachmentBlob(attachment?.id ?? '', signal),
  })

  const [url, setUrl] = useState<string | null>(null)
  useEffect(() => {
    if (!query.data || !mime) {
      setUrl(null)
      return
    }
    const objectUrl = URL.createObjectURL(query.data.slice(0, query.data.size, mime))
    setUrl(objectUrl)
    return () => {
      URL.revokeObjectURL(objectUrl)
    }
  }, [query.data, mime])

  return {
    url,
    isPending: query.isPending,
    isError: query.isError,
    error: query.error,
    refetch: query.refetch,
  }
}

function VerificationThumbnail({
  attachment,
  onOpen,
}: {
  attachment: AttachmentSummary
  onOpen: (trigger: HTMLButtonElement) => void
}) {
  const { url, isPending, isError } = useAuthenticatedImageUrl(attachment)
  return (
    <div className="overflow-hidden rounded-lg border border-border bg-card">
      <Button
        type="button"
        variant="ghost"
        className="group relative flex h-32 w-full flex-col items-center justify-center rounded-none bg-muted/40 p-0 hover:bg-muted/60"
        aria-label={`放大查看截图 ${attachment.fileName}`}
        onClick={(event) => onOpen(event.currentTarget)}
      >
        {attachment.contentAvailable === false ? (
          <span className="px-2 text-xs text-muted-foreground">文件已清理</span>
        ) : isPending ? (
          <Skeleton className="h-full w-full" borderRadius={0} />
        ) : isError || !url ? (
          <div className="flex flex-col items-center gap-1 px-2 text-xs text-muted-foreground">
            <ImageIcon className="size-5" aria-hidden="true" />
            <span>预览加载失败</span>
          </div>
        ) : (
          <img
            src={url}
            alt={attachment.fileName}
            className="h-full w-full object-cover transition-transform group-hover:scale-105"
          />
        )}
      </Button>
      <div className="flex items-center justify-between gap-2 border-t border-border px-2.5 py-1.5">
        <span className="min-w-0 flex-1 truncate text-xs text-muted-foreground" title={attachment.fileName}>
          {truncateFileName(attachment.fileName, 24)}
        </span>
        <a
          href={attachment.downloadUrl}
          download={attachment.fileName}
          className="shrink-0 text-xs text-primary hover:underline"
          aria-label={`下载 ${attachment.fileName}`}
        >
          <Download className="size-3.5" aria-hidden="true" />
        </a>
      </div>
    </div>
  )
}

function VerificationLightbox({
  images,
  index,
  onIndexChange,
  onClose,
  returnFocusTo,
}: {
  images: readonly AttachmentSummary[]
  index: number
  onIndexChange: (nextIndex: number) => void
  onClose: () => void
  returnFocusTo: HTMLButtonElement | null
}) {
  const current = images[index] ?? null
  const { url, isPending, isError, error, refetch } = useAuthenticatedImageUrl(current)
  const hasMultiple = images.length > 1

  if (!current) return null

  return (
    <Dialog open onOpenChange={(open) => !open && onClose()}>
      <DialogContent
        className="attachment-preview-dialog gap-3"
        aria-describedby={undefined}
        onCloseAutoFocus={(event) => {
          if (!returnFocusTo?.isConnected) return
          event.preventDefault()
          returnFocusTo.focus({ preventScroll: true })
        }}
        onKeyDown={(event) => {
          if (!hasMultiple) return
          if (event.key === 'ArrowLeft') {
            event.preventDefault()
            onIndexChange((index - 1 + images.length) % images.length)
          } else if (event.key === 'ArrowRight') {
            event.preventDefault()
            onIndexChange((index + 1) % images.length)
          }
        }}
      >
        <DialogHeader className="pr-8">
          <DialogTitle className="flex flex-wrap items-center gap-2 text-base wrap-anywhere">
            <span>{current.fileName}</span>
            {hasMultiple && (
              <span className="text-xs font-normal text-muted-foreground">
                {index + 1} / {images.length}
              </span>
            )}
          </DialogTitle>
        </DialogHeader>
        <div className="min-h-0 flex-1 overflow-auto rounded-lg bg-muted p-3 text-center text-sm">
          {isPending ? (
            <div className="py-12">
              <Skeleton className="mx-auto h-64 w-full max-w-xl" />
            </div>
          ) : isError || !url ? (
            <div className="space-y-3 py-8">
              <p role="alert" className="text-destructive">
                {error ? describeAttachmentError(error) : '图片无法预览，请下载后查看。'}
              </p>
              <Button type="button" variant="outline" size="sm" onClick={() => void refetch()}>
                重试
              </Button>
            </div>
          ) : (
            <img src={url} alt={current.fileName} className="mx-auto block h-auto max-w-full rounded-md" />
          )}
        </div>
        <div className="flex flex-wrap items-center justify-between gap-2">
          <div className="flex items-center gap-2">
            {hasMultiple && (
              <>
                <Button
                  type="button"
                  variant="outline"
                  size="sm"
                  aria-label="上一张截图"
                  onClick={() => onIndexChange((index - 1 + images.length) % images.length)}
                >
                  <ChevronLeft className="size-4" aria-hidden="true" />
                  上一张
                </Button>
                <Button
                  type="button"
                  variant="outline"
                  size="sm"
                  aria-label="下一张截图"
                  onClick={() => onIndexChange((index + 1) % images.length)}
                >
                  下一张
                  <ChevronRight className="size-4" aria-hidden="true" />
                </Button>
              </>
            )}
          </div>
          <Button asChild variant="outline" size="sm">
            <a href={attachmentDownloadPath(current.id)} download={current.fileName}>
              <Download className="size-4" aria-hidden="true" />
              下载原图
            </a>
          </Button>
        </div>
      </DialogContent>
    </Dialog>
  )
}

function VerificationRoundBody({
  verification,
  extraAttachments = [],
  onOpenLightbox,
}: {
  verification: WorkItemVerification
  extraAttachments?: readonly AttachmentSummary[]
  onOpenLightbox: (images: readonly AttachmentSummary[], index: number, trigger: HTMLButtonElement) => void
}) {
  const mergedAttachments = useMemo(() => {
    const map = new Map<string, AttachmentSummary>()
    for (const item of verification.attachments) map.set(item.id, item)
    for (const item of extraAttachments) {
      if (!map.has(item.id)) map.set(item.id, item)
    }
    return Array.from(map.values())
  }, [verification.attachments, extraAttachments])

  const imageAttachments = mergedAttachments.filter((file) => resolveImageAttachmentMime(file) !== null)
  const otherAttachments = mergedAttachments.filter((file) => resolveImageAttachmentMime(file) === null)

  return (
    <div className="space-y-4">
      <div className="flex flex-wrap items-center justify-between gap-2">
        <div className="flex flex-wrap items-center gap-2">
          <Badge variant="secondary">第 {verification.round} 轮验证</Badge>
          <StatusBadge tone={verdictTone(verification.verdict)}>{VERDICT_LABELS[verification.verdict]}</StatusBadge>
        </div>
        <span className="text-xs text-muted-foreground">
          {verification.submittedBy.name} 提交于 {formatDateTime(verification.createdAt)}
        </span>
      </div>

      <p className="text-sm leading-6 whitespace-pre-wrap wrap-anywhere">{verification.summary}</p>

      {verification.checks.length > 0 && (
        <div className="space-y-1.5">
          <p className="text-xs font-medium text-muted-foreground">检查项</p>
          <ul className="flex flex-wrap gap-2" aria-label="验证检查项">
            {verification.checks.map((check, idx) => (
              <li
                key={`${check.name}-${idx}`}
                className="flex flex-wrap items-center gap-1.5 rounded-lg border border-border bg-background px-2.5 py-1.5 text-xs"
              >
                {check.status === 'passed' ? (
                  <CheckCircle2 className="size-3.5 text-success" aria-hidden="true" />
                ) : check.status === 'failed' ? (
                  <XCircle className="size-3.5 text-destructive" aria-hidden="true" />
                ) : (
                  <MinusCircle className="size-3.5 text-muted-foreground" aria-hidden="true" />
                )}
                <span className="font-medium text-foreground">{check.name}</span>
                <StatusBadge tone={checkStatusTone(check.status)}>{CHECK_STATUS_LABELS[check.status]}</StatusBadge>
                {check.note && <span className="text-muted-foreground">· {check.note}</span>}
              </li>
            ))}
          </ul>
        </div>
      )}

      {(verification.commits.length > 0 || verification.diffStat) && (
        <div className="space-y-1.5 rounded-lg border border-border bg-muted/40 p-3">
          <div className="flex flex-wrap items-center justify-between gap-2 text-xs text-muted-foreground">
            <span className="inline-flex items-center gap-1 font-medium text-foreground">
              <GitCommitHorizontal className="size-3.5" aria-hidden="true" />
              代码变更证据（{verification.commits.length} 个提交）
            </span>
            {verification.diffStat && <span className="font-mono">{verification.diffStat}</span>}
          </div>
          {verification.commits.length > 0 && (
            <ul className="space-y-1" aria-label="关联提交记录">
              {verification.commits.map((commit) => (
                <li key={commit.sha} className="flex items-baseline gap-2 text-xs">
                  <code className="shrink-0 rounded bg-background px-1.5 py-0.5 font-mono text-foreground">
                    {commit.sha.slice(0, 7)}
                  </code>
                  <span className="min-w-0 flex-1 truncate text-foreground" title={commit.subject}>
                    {commit.subject}
                  </span>
                  <span className="shrink-0 text-muted-foreground">{commit.pushed ? '已推送' : '本地'}</span>
                </li>
              ))}
            </ul>
          )}
        </div>
      )}

      {imageAttachments.length > 0 && (
        <div className="space-y-2">
          <p className="text-xs font-medium text-muted-foreground">验证截图（{imageAttachments.length}）</p>
          <div className="grid grid-cols-2 gap-3 sm:grid-cols-3" aria-label="验证截图画廊">
            {imageAttachments.map((file, idx) => (
              <VerificationThumbnail
                key={file.id}
                attachment={file}
                onOpen={(trigger) => onOpenLightbox(imageAttachments, idx, trigger)}
              />
            ))}
          </div>
        </div>
      )}

      {otherAttachments.length > 0 && (
        <div className="space-y-1.5">
          <p className="text-xs font-medium text-muted-foreground">其他验证附件（{otherAttachments.length}）</p>
          <ul className="space-y-1.5">
            {otherAttachments.map((file) => (
              <li
                key={file.id}
                className="flex flex-wrap items-center justify-between gap-2 rounded-lg border border-border bg-background px-3 py-2 text-xs"
              >
                <span className="inline-flex min-w-0 flex-1 items-center gap-1.5">
                  <FileText className="size-3.5 shrink-0 text-muted-foreground" aria-hidden="true" />
                  <span className="truncate font-medium" title={file.fileName}>
                    {truncateFileName(file.fileName)}
                  </span>
                  <span className="shrink-0 text-muted-foreground">{formatFileSize(file.sizeBytes)}</span>
                </span>
                <span className="flex items-center gap-2">
                  <AttachmentPreviewButton file={file} />
                  <a
                    href={file.downloadUrl}
                    download={file.fileName}
                    className="font-medium text-primary hover:underline"
                  >
                    下载
                  </a>
                </span>
              </li>
            ))}
          </ul>
        </div>
      )}

      {verification.reviewedBy && (
        <div className="rounded-lg border border-border bg-background px-3 py-2 text-xs">
          <p className="font-medium text-foreground">
            {verification.reviewedBy.name} · {VERDICT_LABELS[verification.verdict]}
            {verification.reviewedAt ? `（${formatDateTime(verification.reviewedAt)}）` : ''}
          </p>
          {verification.reviewNote && (
            <p className="mt-1 whitespace-pre-wrap text-muted-foreground">{verification.reviewNote}</p>
          )}
        </div>
      )}
    </div>
  )
}

/**
 * 事项详情首屏验证证据卡：平铺展示最新一轮改动摘要、真实 Git 提交、检查项和验证截图画廊，历史轮次折叠收起。
 * @param props 验证记录数组与当前事项的全部验证阶段附件。
 * @returns 首屏验证卡片与可键盘切换的截图放大灯箱。
 */
export function WorkItemVerificationCard({
  verifications,
  verificationAttachments,
}: {
  verifications: readonly WorkItemVerification[]
  verificationAttachments: readonly AttachmentSummary[]
}) {
  const [historyOpen, setHistoryOpen] = useState(false)
  const [lightbox, setLightbox] = useState<{
    images: readonly AttachmentSummary[]
    index: number
  } | null>(null)
  const lightboxTrigger = useRef<HTMLButtonElement | null>(null)

  const openLightbox = (images: readonly AttachmentSummary[], index: number, trigger: HTMLButtonElement) => {
    lightboxTrigger.current = trigger
    setLightbox({ images, index })
  }

  // 验证轮次按 round 倒序排列，确保最新一轮始终位于首屏最上方。
  const sorted = useMemo(() => [...verifications].sort((a, b) => b.round - a.round), [verifications])
  const latest = sorted[0] ?? null
  const older = sorted.slice(1)

  // 将直接通过 `work attach --stage verification` 绑定但尚未归属到某轮的截图一并展示在最新轮次，避免遗漏。
  const referencedIds = useMemo(() => {
    const ids = new Set<string>()
    for (const v of sorted) {
      for (const att of v.attachments) ids.add(att.id)
    }
    return ids
  }, [sorted])
  const looseVerificationAttachments = useMemo(
    () => verificationAttachments.filter((att) => !referencedIds.has(att.id)),
    [verificationAttachments, referencedIds],
  )

  if (!latest && looseVerificationAttachments.length === 0) {
    return null
  }

  const looseImages = looseVerificationAttachments.filter((file) => resolveImageAttachmentMime(file) !== null)

  return (
    <section aria-label="验收证据与截图" className="space-y-4 rounded-xl border border-border bg-card p-4">
      <header className="flex flex-wrap items-center justify-between gap-2 border-b border-border pb-3">
        <h3 className="text-sm font-semibold">验证证据</h3>
        {older.length > 0 && (
          <Button type="button" variant="ghost" size="xs" onClick={() => setHistoryOpen((prev) => !prev)}>
            {historyOpen ? (
              <>
                <ChevronUp className="size-3.5" aria-hidden="true" />
                收起历史轮次（{older.length}）
              </>
            ) : (
              <>
                <ChevronDown className="size-3.5" aria-hidden="true" />
                查看历史验证（{older.length} 轮）
              </>
            )}
          </Button>
        )}
      </header>

      {latest ? (
        <VerificationRoundBody
          verification={latest}
          extraAttachments={looseVerificationAttachments}
          onOpenLightbox={openLightbox}
        />
      ) : (
        <div className="space-y-2">
          <p className="text-xs text-muted-foreground">已上传验证截图（尚未正式提交验证轮次）</p>
          {looseImages.length > 0 && (
            <div className="grid grid-cols-2 gap-3 sm:grid-cols-3" aria-label="验证截图画廊">
              {looseImages.map((file, idx) => (
                <VerificationThumbnail
                  key={file.id}
                  attachment={file}
                  onOpen={(trigger) => openLightbox(looseImages, idx, trigger)}
                />
              ))}
            </div>
          )}
        </div>
      )}

      {historyOpen && older.length > 0 && (
        <div className="space-y-4 border-t border-border pt-4">
          {older.map((round) => (
            <div key={round.id} className="rounded-lg border border-border bg-secondary/30 p-3">
              <VerificationRoundBody verification={round} onOpenLightbox={openLightbox} />
            </div>
          ))}
        </div>
      )}

      {lightbox && (
        <VerificationLightbox
          images={lightbox.images}
          index={lightbox.index}
          onIndexChange={(nextIndex) => setLightbox({ images: lightbox.images, index: nextIndex })}
          onClose={() => setLightbox(null)}
          returnFocusTo={lightboxTrigger.current}
        />
      )}
    </section>
  )
}
