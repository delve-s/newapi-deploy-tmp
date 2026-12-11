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
import { Shield01Icon, Wrench01Icon } from '@hugeicons/core-free-icons'
import { HugeiconsIcon } from '@hugeicons/react'
import { useQueryClient } from '@tanstack/react-query'
import { useState } from 'react'
import { useTranslation } from 'react-i18next'
import { toast } from 'sonner'

import { Dialog } from '@/components/dialog'
import { StatusBadge } from '@/components/status-badge'
import { CopyButton } from '@/components/copy-button'
import { Button } from '@/components/ui/button'
import { Label } from '@/components/ui/label'
import { Textarea } from '@/components/ui/textarea'
import { formatLogQuota, formatTimestampToDate } from '@/lib/format'
import { translateServerText } from '@/lib/server-error-message'
import { cn } from '@/lib/utils'

import { updateTaskMetricStatus, updateTaskPublicError } from '../../api'
import { taskActionMapper, taskStatusMapper } from '../../lib/mappers'
import {
  resolveTaskDetailAccess,
  resolveTaskUpstreamResultUrl,
} from '../../lib/task-details'
import type { TaskLog } from '../../types'
import { PluginAuthorLink } from '../plugin-author-link'
import { VideoRequestRecord } from '../video-request-record'

function DetailRow(props: {
  label: React.ReactNode
  value: React.ReactNode
  mono?: boolean
}) {
  return (
    <div className='grid min-w-0 grid-cols-[6rem_minmax(0,1fr)] gap-2 text-sm sm:grid-cols-[8rem_minmax(0,1fr)]'>
      <span className='text-muted-foreground text-xs'>{props.label}</span>
      <span
        className={cn(
          'min-w-0 text-xs break-all sm:wrap-break-word',
          props.mono && 'font-mono'
        )}
      >
        {props.value}
      </span>
    </div>
  )
}

function DetailSection(props: {
  label: string
  icon?: React.ReactNode
  children: React.ReactNode
}) {
  return (
    <section className='min-w-0 space-y-1.5'>
      <Label className='flex items-center gap-1.5 text-xs font-semibold'>
        {props.icon}
        {props.label}
      </Label>
      <div className='bg-muted/30 min-w-0 space-y-1.5 rounded-md border p-2.5'>
        {props.children}
      </div>
    </section>
  )
}

function formatTaskTimestamp(value?: number): string {
  return value ? formatTimestampToDate(value, 'seconds') : '-'
}

// Administrators classify a failed task as user-caused so the model-square
// success rate ignores it. The task status, fail reason and billing that the
// user sees never change; the decision is audited on the server.
function TaskMetricStatusSection(props: { log: TaskLog }) {
  const { t } = useTranslation()
  const queryClient = useQueryClient()
  const [reason, setReason] = useState('')
  const [pending, setPending] = useState(false)
  const metric = props.log.admin_info
  const excluded = metric?.metric_status === 'excluded'

  const submit = async () => {
    setPending(true)
    try {
      await updateTaskMetricStatus(
        props.log.task_id,
        excluded ? 'counted' : 'excluded',
        reason.trim()
      )
      toast.success(
        excluded
          ? t('Restored to the success-rate sample')
          : t('Excluded from the success-rate sample')
      )
      setReason('')
      await queryClient.invalidateQueries({ queryKey: ['logs'] })
    } catch (error) {
      toast.error(error instanceof Error ? error.message : String(error))
    } finally {
      setPending(false)
    }
  }

  return (
    <DetailSection
      label={t('Success-rate classification')}
      icon={
        <HugeiconsIcon
          icon={Shield01Icon}
          className='size-3.5 text-violet-500'
          strokeWidth={2}
        />
      }
    >
      <DetailRow
        label={t('Status')}
        value={
          excluded ? t('Excluded as user-side error') : t('Counted as a failure')
        }
      />
      {metric?.metric_reason ? (
        <DetailRow label={t('Reason')} value={metric.metric_reason} />
      ) : null}
      {metric?.metric_operator && metric.metric_updated_at ? (
        <DetailRow
          label={t('Operator')}
          value={`${metric.metric_operator} · ${formatTaskTimestamp(metric.metric_updated_at)}`}
        />
      ) : null}
      {excluded ? null : (
        <Textarea
          value={reason}
          onChange={(event) => setReason(event.target.value)}
          rows={2}
          maxLength={200}
          placeholder={t(
            'Describe why this failure is user-caused (required, 2-200 characters)'
          )}
        />
      )}
      <div className='flex flex-wrap items-center gap-2'>
        <Button
          type='button'
          size='sm'
          variant={excluded ? 'outline' : 'default'}
          disabled={pending || (!excluded && reason.trim().length < 2)}
          onClick={submit}
        >
          {excluded
            ? t('Restore to success rate')
            : t('Mark as user-side error')}
        </Button>
        <span className='text-muted-foreground text-xs'>
          {t(
            'Only changes the model-square success rate. The user still sees this task as failed.'
          )}
        </span>
      </div>
    </DetailSection>
  )
}

function publicErrorModeLabel(
  t: (key: string) => string,
  mode?: string
): string {
  if (mode === 'upstream') return t('Expose stored reason')
  if (mode === 'custom') return t('Custom message')
  return t('Neutral default')
}
// Administrators choose the failure message this task's owner sees. The
// default interception stays unchanged; the server re-checks every exposed
// message for addresses and credentials, and records the decision.
function TaskPublicErrorSection(props: { log: TaskLog }) {
  const { t } = useTranslation()
  const queryClient = useQueryClient()
  const admin = props.log.admin_info
  const [mode, setMode] = useState<'default' | 'upstream' | 'custom'>(
    admin?.public_error_mode || 'default'
  )
  const [message, setMessage] = useState(admin?.public_error_message || '')
  const defaultReason = t('User parameter issue')
  const [reason, setReason] = useState(defaultReason)
  const [pending, setPending] = useState(false)
  const modes: Array<{ value: 'default' | 'upstream' | 'custom'; label: string }> = [
    { value: 'default', label: t('Neutral default') },
    { value: 'upstream', label: t('Expose stored reason') },
    { value: 'custom', label: t('Custom message') }
  ]

  const submit = async () => {
    setPending(true)
    try {
      await updateTaskPublicError(
        props.log.task_id,
        mode,
        mode === 'custom' ? message.trim() : '',
        reason.trim()
      )
      toast.success(t('Saved the user-visible failure message'))
      setReason(defaultReason)
      await queryClient.invalidateQueries({ queryKey: ['logs'] })
    } catch (error) {
      toast.error(error instanceof Error ? error.message : String(error))
    } finally {
      setPending(false)
    }
  }

  return (
    <DetailSection
      label={t('User-visible failure message')}
      icon={
        <HugeiconsIcon
          icon={Shield01Icon}
          className='size-3.5 text-cyan-500'
          strokeWidth={2}
        />
      }
    >
      {admin?.public_error_mode ? (
        <>
          <DetailRow
            label={t('Current mode')}
            value={publicErrorModeLabel(t, admin.public_error_mode)}
          />
          <DetailRow
            label={t('Current message')}
            value={admin.public_error_message || '-'}
          />
          {admin.public_error_reason ? (
            <DetailRow label={t('Reason')} value={admin.public_error_reason} />
          ) : null}
          {admin.public_error_operator && admin.public_error_updated_at ? (
            <DetailRow
              label={t('Operator')}
              value={`${admin.public_error_operator} · ${formatTaskTimestamp(admin.public_error_updated_at)}`}
            />
          ) : null}
        </>
      ) : null}
      <div className='flex flex-wrap gap-2'>
        {modes.map((item) => (
          <Button
            key={item.value}
            type='button'
            size='sm'
            variant={mode === item.value ? 'default' : 'outline'}
            onClick={() => setMode(item.value)}
          >
            {item.label}
          </Button>
        ))}
      </div>
      {mode === 'upstream' ? (
        <div className='text-muted-foreground space-y-1 text-xs'>
          <p>
            {t(
              'The stored reason is re-checked for addresses and credentials before the user sees it.'
            )}
          </p>
          {props.log.fail_reason ? (
            <p className='bg-muted/60 rounded-md p-2 break-all'>
              {props.log.fail_reason}
            </p>
          ) : null}
        </div>
      ) : null}
      {mode === 'custom' ? (
        <Textarea
          value={message}
          onChange={(event) => setMessage(event.target.value)}
          rows={3}
          maxLength={500}
          placeholder={t(
            'Custom message shown to the user (required, 2-500 characters)'
          )}
        />
      ) : null}
      <Textarea
        value={reason}
        onChange={(event) => setReason(event.target.value)}
        rows={2}
        maxLength={200}
        placeholder={t(
          'Describe why this message is safe to show (required, 2-200 characters)'
        )}
      />
      <div className='flex flex-wrap items-center gap-2'>
        <Button
          type='button'
          size='sm'
          disabled={
            pending ||
            reason.trim().length < 2 ||
            (mode === 'custom' && message.trim().length < 2)
          }
          onClick={submit}
        >
          {t('Save user-visible message')}
        </Button>
        <span className='text-muted-foreground text-xs'>
          {t(
            'Only changes the failure message this task owner sees. Diagnostics, status and billing are unchanged.'
          )}
        </span>
      </div>
    </DetailSection>
  )
}

interface TaskDetailsDialogProps {
  log: TaskLog
  isAdmin: boolean
  isRoot: boolean
  open: boolean
  onOpenChange: (open: boolean) => void
}

export function TaskDetailsDialog(props: TaskDetailsDialogProps) {
  const { t } = useTranslation()
  const access = resolveTaskDetailAccess(props.log, props.isAdmin, props.isRoot)
  const upstreamResultUrl = props.isAdmin
    ? resolveTaskUpstreamResultUrl(props.log)
    : ''
  const plugin = access.plugin
  const runtime = access.runtime
  const properties = props.log.properties

  return (
    <Dialog
      open={props.open}
      onOpenChange={props.onOpenChange}
      title={
        <span className='flex items-center gap-2'>
          {t('Task Details')}
          <StatusBadge
            label={t(
              taskStatusMapper.getLabel(
                props.log.status,
                props.log.status || 'Submitting'
              )
            )}
            variant={taskStatusMapper.getVariant(props.log.status)}
            size='sm'
            copyable={false}
          />
        </span>
      }
      description={t('View the complete details for this task')}
      contentClassName='min-w-0 overflow-hidden sm:max-w-2xl'
      contentHeight='min(72dvh, 720px)'
      bodyClassName='pr-2 sm:pr-4'
    >
      <div className='space-y-3'>
        <DetailSection label={t('Basic Information')}>
          <DetailRow label={t('Task ID')} value={props.log.task_id} mono />
          <DetailRow label={t('Platform')} value={props.log.platform} mono />
          <DetailRow
            label={t('Action')}
            value={t(taskActionMapper.getLabel(props.log.action))}
          />
          <DetailRow
            label={t('Progress')}
            value={props.log.progress || '-'}
            mono
          />
          <DetailRow
            label={t('Submit Time')}
            value={formatTaskTimestamp(props.log.submit_time)}
            mono
          />
          <DetailRow
            label={t('Start Time')}
            value={formatTaskTimestamp(props.log.start_time)}
            mono
          />
          <DetailRow
            label={t('Finish Time')}
            value={formatTaskTimestamp(props.log.finish_time)}
            mono
          />
          {properties?.origin_model_name ? (
            <DetailRow
              label={t('Original Model')}
              value={properties.origin_model_name}
              mono
            />
          ) : null}
          {properties?.upstream_model_name ? (
            <DetailRow
              label={t('Actual Model')}
              value={properties.upstream_model_name}
              mono
            />
          ) : null}
          {props.log.fail_reason ? (
            <DetailRow
              label={t('Fail Reason')}
              value={translateServerText(t, props.log.fail_reason)}
            />
          ) : null}
        </DetailSection>

        {props.isAdmin ? (
          <DetailSection
            label={t('Admin Only')}
            icon={
              <HugeiconsIcon
                icon={Shield01Icon}
                className='size-3.5 text-blue-500'
                strokeWidth={2}
              />
            }
          >
            <DetailRow
              label={t('User')}
              value={props.log.username || String(props.log.user_id)}
            />
            <DetailRow
              label={t('Channel')}
              value={`#${props.log.channel_id}`}
              mono
            />
            <DetailRow label={t('Group')} value={props.log.group || '-'} />
            <DetailRow
              label={t('Quota')}
              value={formatLogQuota(props.log.quota)}
              mono
            />
            {props.log.admin_info?.request_id ? (
              <DetailRow
                label={t('Request ID')}
                value={props.log.admin_info.request_id}
                mono
              />
            ) : null}
            {props.log.admin_info?.request_path ? (
              <DetailRow
                label={t('Request Path')}
                value={props.log.admin_info.request_path}
                mono
              />
            ) : null}
            {plugin ? (
              <>
                <DetailRow
                  label={t('Task Plugin')}
                  value={plugin.name || plugin.key}
                />
                <DetailRow label={t('Plugin key')} value={plugin.key} mono />
                <DetailRow
                  label={t('Version')}
                  value={plugin.version || '-'}
                  mono
                />
                {plugin.author ? (
                  <DetailRow
                    label={t('Plugin author')}
                    value={<PluginAuthorLink author={plugin.author} showUrl />}
                  />
                ) : null}
              </>
            ) : null}
            {upstreamResultUrl ? (
              <DetailRow
                label={t('Upstream result URL')}
                value={
                  <span className='flex min-w-0 items-start gap-1'>
                    <span className='min-w-0 flex-1' title={upstreamResultUrl}>
                      {upstreamResultUrl.length > 120
                        ? `${upstreamResultUrl.slice(0, 120)}…`
                        : upstreamResultUrl}
                    </span>
                    <CopyButton
                      value={upstreamResultUrl}
                      className='size-6'
                      iconClassName='size-3.5'
                      tooltip={t('Copy upstream result URL')}
                    />
                  </span>
                }
                mono
              />
            ) : null}
          </DetailSection>
        ) : null}

        {props.isAdmin && props.log.status === 'FAILURE' ? (
          <TaskMetricStatusSection log={props.log} />
        ) : null}

        {props.isAdmin && props.log.status === 'FAILURE' ? (
          <TaskPublicErrorSection log={props.log} />
        ) : null}

        {props.isRoot && props.log.root_info ? (
          <DetailSection
            label={t('Root Diagnostics')}
            icon={
              <HugeiconsIcon
                icon={Wrench01Icon}
                className='size-3.5 text-amber-500'
                strokeWidth={2}
              />
            }
          >
            {runtime ? (
              <>
                <DetailRow
                  label={t('API Version')}
                  value={String(runtime.api_version)}
                  mono
                />
                <DetailRow
                  label={t('Plugin Generation')}
                  value={String(runtime.generation)}
                  mono
                />
              </>
            ) : null}
            {access.upstreamTaskId ? (
              <DetailRow
                label={t('Upstream Task ID')}
                value={access.upstreamTaskId}
                mono
              />
            ) : null}
            {access.nodeName ? (
              <DetailRow label={t('Node Name')} value={access.nodeName} mono />
            ) : null}
          </DetailSection>
        ) : null}
        {props.isRoot ? (
          <VideoRequestRecord
            taskId={props.log.task_id}
            requestId={props.log.admin_info?.request_id}
            active={props.open}
          />
        ) : null}
      </div>
    </Dialog>
  )
}
