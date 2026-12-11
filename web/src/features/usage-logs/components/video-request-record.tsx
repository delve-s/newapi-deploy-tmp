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
import { useQuery } from '@tanstack/react-query'
import { useState } from 'react'
import { useTranslation } from 'react-i18next'

import { CodeBlock } from '@/components/ai-elements/code-block'
import { Button } from '@/components/ui/button'
import {
  Collapsible,
  CollapsibleContent,
  CollapsibleTrigger,
} from '@/components/ui/collapsible'
import { formatTimestampToDate } from '@/lib/format'

import { getVideoRequestRecord, type VideoRequestSnapshot } from '../api'

const omissionLabels: Record<string, string> = {
  empty_body: 'The request body was empty.',
  size_limit: 'The body exceeded the recording size limit and was omitted.',
  unsupported_content_type: 'This content type is not recorded.',
  unreadable_or_invalid_body:
    'The body could not be parsed safely and was omitted.',
  body_storage_unavailable: 'The request body was unavailable for recording.',
  non_replayable_body: 'This body cannot be copied safely and was omitted.',
}

function RequestSnapshot(props: {
  title: string
  snapshot: VideoRequestSnapshot
}) {
  const { t } = useTranslation()
  return (
    <section className='min-w-0 space-y-1.5'>
      <h4 className='text-xs font-medium'>{props.title}</h4>
      {props.snapshot.omitted ? (
        <p className='text-muted-foreground text-xs'>
          {t(
            omissionLabels[props.snapshot.omitted] ||
              'The request body was unavailable for recording.'
          )}
        </p>
      ) : (
        <CodeBlock
          code={JSON.stringify(props.snapshot.body, null, 2) ?? 'null'}
          language='json'
          collapsedLines={8}
          maxExpandedLines={24}
        />
      )}
    </section>
  )
}

// Mount only in root views. The server independently enforces root authorization.
export function VideoRequestRecord(props: {
  requestId?: string
  taskId?: string
  active: boolean
  kind?: 'video' | 'image'
}) {
  const image = props.kind === 'image'
  const { t } = useTranslation()
  const [expanded, setExpanded] = useState(false)
  const query = useQuery({
    queryKey: ['video-request-record', props.requestId, props.taskId],
    queryFn: () =>
      getVideoRequestRecord(
        props.requestId
          ? { request_id: props.requestId }
          : { task_id: props.taskId }
      ),
    enabled:
      props.active && expanded && Boolean(props.requestId || props.taskId),
    retry: false,
    gcTime: 0,
    refetchOnWindowFocus: false,
  })
  const record = query.data?.record

  return (
    <Collapsible
      open={expanded}
      onOpenChange={setExpanded}
      className='min-w-0 space-y-2'
    >
      <CollapsibleTrigger render={<Button variant='outline' size='sm' />}>
        {image
          ? t('View image request bodies')
          : t('View video request bodies')}
      </CollapsibleTrigger>
      <CollapsibleContent className='min-w-0 space-y-3'>
        <p className='text-muted-foreground text-xs'>
          {t(
            'Root only. Credentials and URL query parameters are redacted; file bytes are not retained.'
          )}
        </p>
        {query.isFetching ? <p role='status'>{t('Loading...')}</p> : null}
        {query.isError ? (
          <div role='alert' className='text-destructive space-y-1 text-xs'>
            <p>{t('Failed to read video request record')}</p>
            <Button
              variant='outline'
              size='sm'
              onClick={() => void query.refetch()}
            >
              {t('Retry')}
            </Button>
          </div>
        ) : null}
        {query.data && !query.data.available ? (
          <p className='text-muted-foreground text-xs'>
            {image
              ? t(
                  'No image request record is available. It may predate recording, have expired, or have been removed by the storage limit.'
                )
              : t(
                  'No video request record is available. It may predate recording, have expired, or have been removed by the storage limit.'
                )}
          </p>
        ) : null}
        {record ? (
          <>
            <p className='text-muted-foreground text-xs'>
              {t('Recorded at')}:{' '}
              {formatTimestampToDate(record.created_at, 'seconds')}
              {' · '}
              {t('Expires at')}:{' '}
              {formatTimestampToDate(record.expires_at, 'seconds')}
            </p>
            <RequestSnapshot
              title={t('Client request body')}
              snapshot={record.original}
            />
            {record.attempts?.map((attempt) => (
              <RequestSnapshot
                key={attempt.number}
                title={t(
                  'Outbound request · Attempt {{attempt}} · Channel #{{channel}}',
                  { attempt: attempt.number, channel: attempt.channel_id }
                )}
                snapshot={attempt.body}
              />
            ))}
            {!image && !record.attempts?.length ? (
              <p className='text-muted-foreground text-xs'>
                {t('No outbound video request was recorded.')}
              </p>
            ) : null}
            {record.attempts_limited ? (
              <p className='text-muted-foreground text-xs'>
                {t('Only the first eight outbound attempts are retained.')}
              </p>
            ) : null}
          </>
        ) : null}
      </CollapsibleContent>
    </Collapsible>
  )
}
