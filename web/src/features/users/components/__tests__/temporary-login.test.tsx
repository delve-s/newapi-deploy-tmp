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
import { cleanup, render, screen, waitFor } from '@testing-library/react'
import userEvent from '@testing-library/user-event'
import { afterEach, expect, it, vi } from 'vitest'

import { api } from '@/lib/api'

import { TemporaryLoginDialog } from '../temporary-login-dialog'

const requestVerification = vi.fn()
vi.mock('../users-provider', () => ({
  useUsers: () => ({ requestVerification, verificationActive: false }),
}))

afterEach(() => {
  cleanup()
  vi.restoreAllMocks()
  requestVerification.mockReset()
})

it('issues a user-bound credential only after step-up and clears it on close', async () => {
  vi.spyOn(api, 'get').mockResolvedValue({ data: { success: true, data: [] } })
  const post = vi.spyOn(api, 'post').mockResolvedValue({
    data: {
      success: true,
      data: {
        id: 8,
        password: 'one-use-secret',
        expires_at: Math.floor(Date.now() / 1000) + 300,
      },
    },
  })
  requestVerification.mockResolvedValue({ proof_token: 'bound-proof' })
  const close = vi.fn()
  render(
    <TemporaryLoginDialog
      user={{ id: 2, username: 'managed-user' }}
      onClose={close}
    />
  )
  expect(screen.getByText(/managed-user/)).toBeInTheDocument()
  expect(post).not.toHaveBeenCalled()
  await userEvent.click(
    screen.getByRole('button', { name: 'Generate temporary password' })
  )
  await waitFor(() =>
    expect(post).toHaveBeenCalledWith(
      '/api/user/2/temporary-login',
      undefined,
      expect.objectContaining({
        headers: { 'X-Security-Proof': 'bound-proof' },
        singleUseAuthorization: true,
      })
    )
  )
  expect(requestVerification).toHaveBeenCalledWith(
    expect.objectContaining({
      scope: 'admin.user.temporary_login.create',
      context: { user_id: 2 },
    })
  )
  expect(await screen.findByLabelText('Temporary password')).toHaveValue(
    'one-use-secret'
  )
  await userEvent.click(screen.getAllByRole('button', { name: 'Close' })[0])
  expect(close).toHaveBeenCalled()
})

it('does not issue a password when administrator verification is cancelled', async () => {
  vi.spyOn(api, 'get').mockResolvedValue({ data: { success: true, data: [] } })
  const post = vi.spyOn(api, 'post')
  requestVerification.mockResolvedValue(null)
  render(
    <TemporaryLoginDialog
      user={{ id: 2, username: 'managed-user' }}
      onClose={vi.fn()}
    />
  )
  await userEvent.click(
    screen.getByRole('button', { name: 'Generate temporary password' })
  )
  await waitFor(() => expect(requestVerification).toHaveBeenCalled())
  expect(post).not.toHaveBeenCalled()
})

it('revokes a specific grant using a proof bound to that grant', async () => {
  vi.spyOn(api, 'get').mockResolvedValue({
    data: {
      success: true,
      data: [
        {
          id: 8,
          created_by: 1,
          created_at: 1,
          expires_at: Math.floor(Date.now() / 1000) + 300,
          session_active: true,
        },
      ],
    },
  })
  const remove = vi
    .spyOn(api, 'delete')
    .mockResolvedValue({ data: { success: true } })
  requestVerification.mockResolvedValue({ proof_token: 'revoke-proof' })
  render(
    <TemporaryLoginDialog
      user={{ id: 2, username: 'managed-user' }}
      onClose={vi.fn()}
    />
  )
  await userEvent.click(await screen.findByRole('button', { name: 'Revoke' }))
  await waitFor(() =>
    expect(remove).toHaveBeenCalledWith(
      '/api/user/2/temporary-login/8',
      expect.objectContaining({
        headers: { 'X-Security-Proof': 'revoke-proof' },
        singleUseAuthorization: true,
      })
    )
  )
  expect(requestVerification).toHaveBeenCalledWith(
    expect.objectContaining({
      scope: 'admin.user.temporary_login.revoke',
      context: { user_id: 2, grant_id: 8 },
    })
  )
})
