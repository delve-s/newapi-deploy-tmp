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
import { act, render, screen, within } from '@testing-library/react'
import userEvent from '@testing-library/user-event'
import { afterEach, beforeEach, describe, expect, it, vi } from 'vitest'

import { GlobalNoticeBanner } from '@/components/global-notice-banner'
import type { SiteNoticeBanner } from '@/lib/api'
import { useNotificationStore } from '@/stores/notification-store'

describe('GlobalNoticeBanner', () => {
  const config: SiteNoticeBanner = {
    text: 'Banner-only summary',
    show_details: true,
    button_text: 'Read the update',
    dialog_title: 'Service windows',
    dialog_body: '**Saturday**: planned downtime',
  }
  beforeEach(() => {
    useNotificationStore.setState({ closedUntilDate: null, lastReadNotice: '' })
  })

  afterEach(() => {
    useNotificationStore.setState({ closedUntilDate: null, lastReadNotice: '' })
    useNotificationStore.persist.clearStorage()
    vi.useRealTimers()
  })

  it('leaves no banner or actions when no notice is configured', () => {
    render(<GlobalNoticeBanner notice='  ' />)

    expect(screen.queryByRole('region', { name: 'System Notice' })).toBeNull()
  })

  it('shows a plain summary and opens the full notice by keyboard', async () => {
    const user = userEvent.setup()
    render(
      <GlobalNoticeBanner
        notice={
          '**Scheduled maintenance**\n\n[Status page](https://example.com)'
        }
      />
    )
    const banner = screen.getByRole('region', { name: 'System Notice' })
    expect(
      within(banner).getByText('Scheduled maintenance Status page')
    ).toBeVisible()
    expect(within(banner).queryByRole('link')).toBeNull()

    await user.tab()
    expect(screen.getByRole('button', { name: 'View details' })).toHaveFocus()
    await user.keyboard('{Enter}')
    const details = await screen.findByRole('dialog', { name: 'System Notice' })
    expect(
      within(details).getByRole('link', { name: 'Status page' })
    ).toHaveAttribute('href', 'https://example.com')
  })

  it('keeps a dismissed notice hidden after a layout remount', async () => {
    const user = userEvent.setup()
    const { unmount } = render(<GlobalNoticeBanner notice='Maintenance' />)
    await user.click(screen.getByRole('button', { name: 'Close Today' }))
    unmount()
    await useNotificationStore.persist.rehydrate()
    render(<GlobalNoticeBanner notice='Maintenance' />)

    expect(screen.queryByRole('region', { name: 'System Notice' })).toBeNull()
  })

  it('shows configured copy and opens the configured dialog without relying on a legacy notice', async () => {
    const user = userEvent.setup()
    render(<GlobalNoticeBanner notice='' config={config} />)

    expect(screen.getByText('Banner-only summary')).toBeVisible()
    await user.click(screen.getByRole('button', { name: 'Read the update' }))
    const dialog = await screen.findByRole('dialog', {
      name: 'Service windows',
    })
    expect(within(dialog).getByText('Saturday')).toBeVisible()
  })

  it('keeps the banner visible without a details trigger when the switch is off', () => {
    render(
      <GlobalNoticeBanner
        notice='Legacy notice'
        config={{ ...config, show_details: false }}
      />
    )

    expect(screen.getByText('Banner-only summary')).toBeVisible()
    expect(screen.queryByRole('button', { name: 'Read the update' })).toBeNull()
  })

  it('shows the notice again at the next local midnight', () => {
    vi.useFakeTimers()
    const now = new Date(2026, 10, 21, 23, 59, 59)
    vi.setSystemTime(now)
    useNotificationStore.getState().setClosedUntilDate(now.toDateString())
    render(<GlobalNoticeBanner notice='Maintenance' />)

    act(() => vi.advanceTimersByTime(1000))

    expect(screen.getByRole('region', { name: 'System Notice' })).toBeVisible()
  })
})
