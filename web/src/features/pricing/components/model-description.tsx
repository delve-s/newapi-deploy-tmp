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

For commercial licensing, contact support@quantumnous.com
*/

import { memo, type ReactNode } from 'react'

const PRICE_PHRASE = /(最低约\s*¥\d+(?:\.\d+)?\s*\/\s*s\s*起)/g

function renderDescription(description: string): ReactNode[] {
  return description.split(PRICE_PHRASE).map((part, index) => {
    if (!part) return null
    if (index % 2 === 1) {
      return (
        <span
          key={index}
          className='text-primary text-[15px] font-semibold leading-5'
        >
          {part}
        </span>
      )
    }
    return <span key={index}>{part}</span>
  })
}

export const ModelDescription = memo(function ModelDescription(props: {
  description?: string | null
  fallback?: string
  className?: string
}) {
  const description = props.description?.trim()
  if (!description) {
    if (!props.fallback) return null
    return <p className={props.className}>{props.fallback}</p>
  }
  return <p className={props.className}>{renderDescription(description)}</p>
})

