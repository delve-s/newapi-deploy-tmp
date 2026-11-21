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
import { zodResolver } from '@hookform/resolvers/zod'
import { useEffect, useId, useMemo } from 'react'
import { useForm, useWatch } from 'react-hook-form'
import { useTranslation } from 'react-i18next'
import { z } from 'zod'

import {
  Form,
  FormControl,
  FormDescription,
  FormField,
  FormItem,
  FormLabel,
  FormMessage,
} from '@/components/ui/form'
import { Input } from '@/components/ui/input'
import { Textarea } from '@/components/ui/textarea'

import {
  SettingsForm,
  SettingsSwitchField,
} from '../components/settings-form-layout'
import { SettingsPageFormActions } from '../components/settings-page-context'
import { SettingsSection } from '../components/settings-section'
import { useUpdateOption } from '../hooks/use-update-option'

const bannerFormSchema = z.object({
  text: z.string().trim().max(160),
  show_details: z.boolean(),
  button_text: z.string().trim().max(24),
  dialog_title: z.string().trim().max(90),
  dialog_body: z.string().trim().max(8000),
})

type BannerFormValues = z.infer<typeof bannerFormSchema>
const defaultValues: BannerFormValues = {
  text: '',
  show_details: true,
  button_text: '',
  dialog_title: '',
  dialog_body: '',
}

export function NoticeBannerSection({ savedValue }: { savedValue: string }) {
  const { t } = useTranslation()
  const switchId = useId()
  const updateOption = useUpdateOption()
  const savedConfig = useMemo(() => {
    if (!savedValue) return defaultValues
    try {
      return {
        ...defaultValues,
        ...bannerFormSchema.partial().parse(JSON.parse(savedValue)),
      }
    } catch {
      return defaultValues
    }
  }, [savedValue])
  const form = useForm<BannerFormValues>({
    resolver: zodResolver(bannerFormSchema),
    defaultValues: savedConfig,
  })
  const showDetails = useWatch({ control: form.control, name: 'show_details' })

  useEffect(() => {
    form.reset(savedConfig)
  }, [form, savedConfig])

  const onSubmit = async (values: BannerFormValues) => {
    const serialized = JSON.stringify(values)
    if (serialized === JSON.stringify(savedConfig)) return
    await updateOption.mutateAsync({
      key: 'SiteNoticeBanner',
      value: serialized,
    })
  }

  const detailFields = [
    {
      name: 'button_text',
      label: t('Details button text'),
      placeholder: t('View details'),
      maxLength: 24,
    },
    {
      name: 'dialog_title',
      label: t('Notice dialog title'),
      placeholder: t('System Notice'),
      maxLength: 90,
    },
  ] as const

  return (
    <SettingsSection title={t('Top notice banner')}>
      <Form {...form}>
        <SettingsForm onSubmit={form.handleSubmit(onSubmit)}>
          <SettingsPageFormActions
            onSave={form.handleSubmit(onSubmit)}
            isSaving={updateOption.isPending}
            saveLabel='Save notice'
          />
          <FormField
            control={form.control}
            name='text'
            render={({ field }) => (
              <FormItem>
                <FormLabel>{t('Banner text')}</FormLabel>
                <FormControl>
                  <Input maxLength={160} {...field} />
                </FormControl>
                <FormDescription>
                  {t('Leave blank to use a summary of the system notice.')}
                </FormDescription>
                <FormMessage />
              </FormItem>
            )}
          />
          <FormField
            control={form.control}
            name='show_details'
            render={({ field }) => (
              <SettingsSwitchField
                controlId={switchId}
                checked={field.value}
                onCheckedChange={field.onChange}
                label={t('Show details button')}
              />
            )}
          />
          {showDetails &&
            detailFields.map(({ name, label, placeholder, maxLength }) => (
              <FormField
                key={name}
                control={form.control}
                name={name}
                render={({ field }) => (
                  <FormItem>
                    <FormLabel>{label}</FormLabel>
                    <FormControl>
                      <Input
                        placeholder={placeholder}
                        maxLength={maxLength}
                        {...field}
                      />
                    </FormControl>
                    <FormMessage />
                  </FormItem>
                )}
              />
            ))}
          {showDetails && (
            <FormField
              control={form.control}
              name='dialog_body'
              render={({ field }) => (
                <FormItem>
                  <FormLabel>{t('Notice dialog content')}</FormLabel>
                  <FormControl>
                    <Textarea rows={8} maxLength={8000} {...field} />
                  </FormControl>
                  <FormDescription>
                    {t(
                      'Supports Markdown. Leave blank to use the system notice.'
                    )}
                  </FormDescription>
                  <FormMessage />
                </FormItem>
              )}
            />
          )}
        </SettingsForm>
      </Form>
    </SettingsSection>
  )
}
