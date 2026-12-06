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
import type { TaskLog, TaskPluginInfo, TaskPluginRuntimeInfo } from '../types'

export interface TaskDetailAccess {
  plugin?: TaskPluginInfo
  runtime?: TaskPluginRuntimeInfo
  upstreamTaskId?: string
  nodeName?: string
}

export function resolveTaskDetailAccess(
  log: TaskLog,
  isAdmin: boolean,
  isRoot: boolean
): TaskDetailAccess {
  if (!isAdmin) return {}

  const access: TaskDetailAccess = {
    plugin: log.admin_info?.task_plugin,
  }
  if (!isRoot) return access

  access.runtime = log.root_info?.task_plugin
  access.upstreamTaskId = log.root_info?.upstream_task_id
  access.nodeName = log.root_info?.node_name
  return access
}


// Administrators may copy the supplier result link that the gateway kept in the task
// snapshot for diagnostics. Public projections never carry that snapshot, and the row is
// rendered only inside the admin section. N16 keeps the vendor link in `upstream_url`;
// other drivers keep the first usable result URL in the remaining fields.
export function resolveTaskUpstreamResultUrl(log: TaskLog): string {
  const parsed = typeof log.data === 'string' ? parseSnapshot(log.data) : log.data
  if (!parsed || typeof parsed !== 'object' || Array.isArray(parsed)) return ''
  const record = parsed as Record<string, unknown>
  const metadata = record.metadata
  const candidates: unknown[] = [
    record.upstream_url,
    record.video_url,
    record.result_url,
    typeof metadata === 'object' && metadata !== null
      ? (metadata as Record<string, unknown>).url
      : undefined,
  ]
  return (
    candidates.find(
      (value): value is string =>
        typeof value === 'string' && /^https?:\/\/\S+$/i.test(value)
    ) ?? ''
  )
}

function parseSnapshot(value: string): unknown {
  try {
    return JSON.parse(value)
  } catch {
    return undefined
  }
}
