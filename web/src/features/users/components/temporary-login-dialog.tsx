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
import { useCallback, useEffect, useState } from 'react'
import { useTranslation } from 'react-i18next'

import { Dialog } from '@/components/dialog'
import { Button } from '@/components/ui/button'
import { Input } from '@/components/ui/input'
import { useCopyToClipboard } from '@/hooks/use-copy-to-clipboard'
import { handleServerError } from '@/lib/handle-server-error'
import { AuthOperationError } from '@/lib/secure-verification'

import {
  createTemporaryLogin,
  listTemporaryLogins,
  revokeTemporaryLogin,
  type TemporaryLoginGrant,
} from '../api'
import { useUsers } from './users-provider'

export function TemporaryLoginDialog({
  user,
  onClose,
  canIssue = true,
}: {
  user: { id: number; username: string }
  onClose: () => void
  canIssue?: boolean
}) {
  const { t } = useTranslation()
  const { requestVerification, verificationActive } = useUsers()
  const { copyToClipboard } = useCopyToClipboard()
  const [grants, setGrants] = useState<TemporaryLoginGrant[]>([])
  const [issued, setIssued] = useState<TemporaryLoginGrant | null>(null)
  const [busy, setBusy] = useState(false)
  const [loadError, setLoadError] = useState(false)
  const reload = useCallback(async () => {
    try {
      setGrants(await listTemporaryLogins(user.id))
      setLoadError(false)
    } catch (error) {
      setLoadError(true)
      handleServerError(AuthOperationError.from(error))
    }
  }, [user.id])
  useEffect(() => {
    void reload()
  }, [reload])

  async function issue() {
    setBusy(true)
    try {
      const proof = await requestVerification({
        scope: 'admin.user.temporary_login.create',
        context: { user_id: user.id },
        title: t('Generate temporary password'),
      })
      if (!proof) return
      setIssued(await createTemporaryLogin(user.id, proof.proof_token))
      await reload()
    } catch (error) {
      handleServerError(AuthOperationError.from(error))
    } finally {
      setBusy(false)
    }
  }

  async function revoke(grantID: number) {
    setBusy(true)
    try {
      const proof = await requestVerification({
        scope: 'admin.user.temporary_login.revoke',
        context: { user_id: user.id, grant_id: grantID },
        title: t('Revoke temporary login'),
      })
      if (!proof) return
      await revokeTemporaryLogin(user.id, grantID, proof.proof_token)
      if (issued?.id === grantID) setIssued(null)
      await reload()
    } catch (error) {
      handleServerError(AuthOperationError.from(error))
    } finally {
      setBusy(false)
    }
  }

  return (
    <Dialog
      open={!verificationActive}
      onOpenChange={(open) => {
        if (!open && !busy) {
          setIssued(null)
          onClose()
        }
      }}
      title={t('Temporary login')}
      description={t('Account: {{username}} (ID: {{id}})', {
        username: user.username,
        id: user.id,
      })}
      contentClassName='sm:max-w-lg'
      bodyClassName='space-y-4'
      footer={
        <Button
          variant='outline'
          onClick={() => {
            setIssued(null)
            onClose()
          }}
        >
          {t('Close')}
        </Button>
      }
    >
      <p className='text-sm'>
        {t(
          'Temporary login grants full user permissions, including spending balance and managing API keys. The original password and existing sessions stay unchanged.'
        )}
      </p>
      <p className='text-muted-foreground text-sm'>
        {t(
          'The password expires in 5 minutes and works once. The session lasts at most 30 minutes. Closing this dialog does not revoke it. Use a separate browser profile to avoid switching your administrator session.'
        )}
      </p>
      {canIssue && (
        <Button onClick={() => void issue()} disabled={busy}>
          {t('Generate temporary password')}
        </Button>
      )}
      {issued?.password && (
        <div className='space-y-2'>
          <label htmlFor='temporary-password'>{t('Temporary password')}</label>
          <Input
            id='temporary-password'
            value={issued.password}
            readOnly
            autoComplete='off'
          />
          <p className='text-muted-foreground text-xs'>
            {t('Expires at')}:{' '}
            {new Date(issued.expires_at * 1000).toLocaleString()}
          </p>
          <Button
            variant='outline'
            onClick={() => {
              if (issued.password) void copyToClipboard(issued.password)
            }}
          >
            {t('Copy')}
          </Button>
        </div>
      )}
      {loadError && (
        <Button variant='outline' onClick={() => void reload()}>
          {t('Retry')}
        </Button>
      )}
      <ul className='space-y-2'>
        {grants.map((grant) => {
          let status = t('Pending')
          if (grant.revoked_at) status = t('Revoked')
          else if (grant.session_active) status = t('Active session')
          else if (grant.used_at) status = t('Used')
          else if (grant.expires_at * 1000 <= Date.now()) status = t('Expired')
          return (
            <li
              key={grant.id}
              className='flex items-center justify-between gap-2 rounded-md border p-2 text-sm'
            >
              <span>
                #{grant.id} · {status}
                <span className='text-muted-foreground block text-xs'>
                  {new Date(grant.created_at * 1000).toLocaleString()} ·{' '}
                  {t('Created by')}: {grant.created_by}
                </span>
              </span>
              {(!grant.revoked_at || grant.session_active) &&
                (grant.session_active ||
                  (!grant.used_at && grant.expires_at * 1000 > Date.now())) && (
                  <Button
                    variant='outline'
                    size='sm'
                    disabled={busy}
                    onClick={() => void revoke(grant.id)}
                  >
                    {t('Revoke')}
                  </Button>
                )}
            </li>
          )
        })}
      </ul>
    </Dialog>
  )
}
