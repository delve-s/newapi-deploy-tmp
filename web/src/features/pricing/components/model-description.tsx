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

const PRICE_PHRASE =
  /(一秒低至\s*[¥￥]\d+(?:\.\d+)?|最低约\s*¥\d+(?:\.\d+)?\s*\/\s*s\s*起)/g

function renderDescription(description: string): ReactNode[] {
  const parts: ReactNode[] = []
  let start = 0
  for (const match of description.matchAll(PRICE_PHRASE)) {
    parts.push(description.slice(start, match.index))
    const phrase = match[0]
    const minimumPrice = /^一秒低至\s*([¥￥]\d+(?:\.\d+)?)$/.exec(phrase)
    if (minimumPrice) {
      parts.push(
        <span
          key={match.index}
          className='text-foreground inline-flex items-baseline gap-1 text-[15px] font-bold whitespace-nowrap'
        >
          {phrase.slice(0, phrase.indexOf(minimumPrice[1])).trimEnd()}
          <strong className='text-[19px] font-extrabold text-amber-700 dark:text-amber-300'>
            {minimumPrice[1]}
          </strong>
        </span>
      )
    } else {
      parts.push(
        <span
          key={match.index}
          className='text-primary text-[15px] leading-5 font-semibold'
        >
          {phrase}
        </span>
      )
    }
    start = match.index + phrase.length
  }
  parts.push(description.slice(start))
  return parts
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
