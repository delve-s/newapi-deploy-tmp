/*
Copyright (C) 2023-2026 QuantumNous

This program is free software: you can redistribute it and/or modify
it under the terms of the GNU Affero General Public License as
published by the Free Software Foundation, either version 3 of the
License, or (at your option) any later version.

This program is distributed in the hope that it will be useful,
but WITHOUT ANY WARRANTY; without even the implied warranty of
MERCHANTABILITY or FITNESS FOR A PARTICULAR PURPOSE. See the
GNU Affero General Public License for more details.

You should have received a copy of the GNU Affero General Public License
along with this program. If not, see <https://www.gnu.org/licenses/>.

For commercial licensing, please contact support@quantumnous.com
*/
import DOMPurify from 'dompurify'
import { ArrowUpRight, Megaphone, X } from 'lucide-react'
import { marked } from 'marked'
import { useEffect, useMemo } from 'react'
import { useTranslation } from 'react-i18next'

import { Dialog } from '@/components/dialog'
import { RichContent } from '@/components/rich-content'
import { Button } from '@/components/ui/button'
import type { SiteNoticeBanner } from '@/lib/api'
import { cn } from '@/lib/utils'
import { useNotificationStore } from '@/stores/notification-store'

function getNoticeSummary(notice: string) {
  if (!notice) return ''

  // Read text from a sanitized, detached fragment. Links only belong in details.
  const fragment = DOMPurify.sanitize(marked.parse(notice, { async: false }), {
    RETURN_DOM_FRAGMENT: true,
  })
  for (const block of fragment.querySelectorAll(
    'br, p, div, li, td, th, h1, h2, h3, h4, h5, h6'
  )) {
    block.after(' ')
  }
  return (fragment.textContent ?? '').replaceAll(/\s+/g, ' ').trim()
}

export function GlobalNoticeBanner({
  notice,
  config,
  className,
}: {
  notice: string
  config?: SiteNoticeBanner
  className?: string
}) {
  const { t } = useTranslation()
  const closedUntilDate = useNotificationStore((s) => s.closedUntilDate)
  const setClosedUntilDate = useNotificationStore((s) => s.setClosedUntilDate)
  const markNoticeRead = useNotificationStore((s) => s.markNoticeRead)
  const title = t('System Notice')
  const dialogBody = config?.dialog_body || notice
  const showDetails = (config?.show_details ?? true) && !!dialogBody.trim()
  const customText = config?.text
  const summary = useMemo(
    () => customText || getNoticeSummary(notice),
    [customText, notice]
  )
  const closedToday = closedUntilDate === new Date().toDateString()

  useEffect(() => {
    if (!closedToday) return

    const now = new Date()
    const tomorrow = new Date(now)
    tomorrow.setHours(24, 0, 0, 0)
    const timeout = window.setTimeout(
      () => setClosedUntilDate(null),
      tomorrow.getTime() - now.getTime()
    )
    return () => window.clearTimeout(timeout)
  }, [closedToday, setClosedUntilDate])

  if ((!customText && !notice.trim()) || closedToday) return null

  return (
    <section
      data-global-notice=''
      aria-label={title}
      className={cn(
        'site-notice pointer-events-auto relative flex h-(--notice-height) items-center justify-center px-2 text-[#fff0d0] sm:px-14',
        className
      )}
    >
      <div className='flex max-w-5xl min-w-0 flex-1 items-center justify-center gap-2 sm:gap-4'>
        <span className='flex size-7 shrink-0 items-center justify-center rounded-md border border-[#b9975266] bg-[#f9d18412] text-[#f6d79c] sm:size-8'>
          <Megaphone aria-hidden='true' className='size-4' />
        </span>
        <p className='max-w-2xl min-w-0 truncate text-xs font-semibold sm:text-sm'>
          {summary || title}
        </p>
        {showDetails ? (
          <Dialog
            title={config?.dialog_title || title}
            onOpenChange={(open) => {
              if (open && notice && dialogBody === notice) {
                markNoticeRead(notice)
              }
            }}
            trigger={
              <Button
                variant='ghost'
                size='sm'
                className='h-8 max-w-[40%] cursor-pointer rounded-full bg-[#f4d69e] px-2.5 text-xs font-semibold text-[#2b1a09] hover:bg-[#ffe9bb] hover:text-[#2b1a09] focus-visible:ring-[#f8deb0] motion-reduce:transition-none sm:px-3'
              >
                <span className='truncate'>
                  {config?.button_text || t('View details')}
                </span>
                <ArrowUpRight
                  aria-hidden='true'
                  className='hidden size-3.5 sm:block'
                />
              </Button>
            }
          >
            <RichContent breaks content={dialogBody} />
          </Dialog>
        ) : null}
      </div>
      <Button
        type='button'
        variant='ghost'
        size='icon'
        aria-label={t('Close Today')}
        title={t('Close Today')}
        onClick={() => setClosedUntilDate(new Date().toDateString())}
        className='ms-1 size-8 shrink-0 cursor-pointer text-[#f8ddb0] hover:bg-[#f9d18420] hover:text-[#fff5de] focus-visible:ring-[#f8deb0] motion-reduce:transition-none sm:absolute sm:end-4'
      >
        <X aria-hidden='true' className='size-4' />
      </Button>
    </section>
  )
}
