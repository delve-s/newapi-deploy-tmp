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
import { QueryClient, QueryClientProvider } from '@tanstack/react-query'
import { render, screen } from '@testing-library/react'
import userEvent from '@testing-library/user-event'
import { afterEach, expect, test, vi } from 'vitest'

import { api } from '@/lib/api'

import { VideoRequestRecord } from '../components/video-request-record'

afterEach(() => vi.restoreAllMocks())

test('shows original and converted bodies as separate snapshots', async () => {
  vi.spyOn(api, 'get').mockResolvedValue({
    data: {
      success: true,
      data: {
        available: true,
        record: {
          request_id: 'request-reference',
          created_at: 1700000000,
          expires_at: 1700604800,
          original: {
            content_type: 'application/json',
            body: { image_urls: ['https://files.example/original.png'] },
          },
          attempts: [
            {
              number: 1,
              channel_id: 57,
              body: {
                content_type: 'application/json',
                body: { images: ['https://files.example/original.png'] },
              },
            },
          ],
        },
      },
    },
  })
  const client = new QueryClient({
    defaultOptions: { queries: { retry: false } },
  })
  render(
    <QueryClientProvider client={client}>
      <VideoRequestRecord requestId='request-reference' active />
    </QueryClientProvider>
  )
  await userEvent.click(
    screen.getByRole('button', { name: 'View video request bodies' })
  )
  expect(await screen.findByText('Client request body')).toBeInTheDocument()
  expect(
    screen.getByText('Outbound request · Attempt 1 · Channel #57')
  ).toBeInTheDocument()
  expect(screen.getByText(/"image_urls"/)).toBeInTheDocument()
  expect(screen.getByText(/"images"/)).toBeInTheDocument()
  client.clear()
})

test('loads video bodies only on demand and explains missing historical records', async () => {
  const get = vi.spyOn(api, 'get').mockResolvedValue({
    data: { success: true, data: { available: false } },
  })
  const client = new QueryClient({
    defaultOptions: { queries: { retry: false } },
  })
  render(
    <QueryClientProvider client={client}>
      <VideoRequestRecord requestId='request-example' active />
    </QueryClientProvider>
  )
  expect(get).not.toHaveBeenCalled()
  await userEvent.click(
    screen.getByRole('button', { name: 'View video request bodies' })
  )
  expect(
    await screen.findByText(
      'No video request record is available. It may predate recording, have expired, or have been removed by the storage limit.'
    )
  ).toBeInTheDocument()
  expect(get).toHaveBeenCalledWith(
    '/api/task/request-body',
    expect.objectContaining({ params: { request_id: 'request-example' } })
  )
  client.clear()
})

test('does not fetch while its parent dialog is closed', async () => {
  const get = vi.spyOn(api, 'get')
  const client = new QueryClient()
  render(
    <QueryClientProvider client={client}>
      <VideoRequestRecord requestId='private-request' active={false} />
    </QueryClientProvider>
  )
  await userEvent.click(
    screen.getByRole('button', { name: 'View video request bodies' })
  )
  expect(get).not.toHaveBeenCalled()
  client.clear()
})
