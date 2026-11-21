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
import { useState, type FormEvent } from 'react'
import { useTranslation } from 'react-i18next'

import { Dialog } from '@/components/dialog'
import { PasswordInput } from '@/components/password-input'
import { Button } from '@/components/ui/button'
import { Input } from '@/components/ui/input'
import { Label } from '@/components/ui/label'
import { login } from '@/features/auth/api'
import { useAuthRedirect } from '@/features/auth/hooks/use-auth-redirect'
import { useStatus } from '@/hooks/use-status'
import { handleServerError } from '@/lib/handle-server-error'
import { AuthOperationError } from '@/lib/secure-verification'
import { requireServerSuccess } from '@/lib/server-error-message'

export function TemporaryLoginForm({ redirectTo }: { redirectTo?: string }) {
  const { t } = useTranslation()
  const { status } = useStatus()
  const { handleLoginResult } = useAuthRedirect()
  const [open, setOpen] = useState(false)
  const [username, setUsername] = useState('')
  const [password, setPassword] = useState('')
  const [busy, setBusy] = useState(false)

  async function submit(event: FormEvent) {
    event.preventDefault()
    setBusy(true)
    try {
      const result = await login(
        {
          username: username.trim(),
          password,
          passwordEncryptionEnabled: Boolean(
            status?.password_login_encryption_enabled ??
            status?.data?.password_login_encryption_enabled
          ),
        },
        true
      )
      requireServerSuccess(result)
      setPassword('')
      await handleLoginResult(result.data, redirectTo)
    } catch (error) {
      handleServerError(AuthOperationError.from(error))
    } finally {
      setBusy(false)
    }
  }

  return (
    <>
      <Button
        type='button'
        variant='ghost'
        className='w-full'
        onClick={() => setOpen(true)}
      >
        {t('Sign in with temporary password')}
      </Button>
      <Dialog
        open={open}
        onOpenChange={(value) => {
          if (!busy) {
            setOpen(value)
            setPassword('')
            setUsername('')
          }
        }}
        title={t('Temporary login')}
        description={t(
          'Use the username and one-time password issued by an administrator.'
        )}
        contentClassName='sm:max-w-sm'
        bodyClassName='space-y-4'
      >
        <form onSubmit={(event) => void submit(event)} className='space-y-4'>
          <div className='space-y-2'>
            <Label htmlFor='temporary-username'>{t('Username')}</Label>
            <Input
              id='temporary-username'
              value={username}
              onChange={(event) => setUsername(event.target.value)}
              autoComplete='off'
              required
              disabled={busy}
            />
          </div>
          <div className='space-y-2'>
            <Label htmlFor='temporary-login-password'>
              {t('Temporary password')}
            </Label>
            <PasswordInput
              id='temporary-login-password'
              value={password}
              onChange={(event) => setPassword(event.target.value)}
              autoComplete='off'
              required
              disabled={busy}
            />
          </div>
          <Button type='submit' disabled={busy} className='w-full'>
            {t('Sign in')}
          </Button>
        </form>
      </Dialog>
    </>
  )
}
