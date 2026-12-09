import type { PiModel } from '../../store'

export const keyOf = (m: { provider: string; id: string }): string => `${m.provider}/${m.id}`

/** Round thousands count in 1000s, the rest in 1024s: 128000 and 131072 -> "128K", 40960 -> "40K", 1048576 -> "1M". */
export function contextLabel(n: number): string {
  const unit = n % 1000 === 0 ? 1000 : 1024
  return n >= unit * unit ? `${Math.round(n / unit / unit)}M` : `${Math.round(n / unit)}K`
}

/** provider · context window · vision · reasoning */
export const describeModel = (m: PiModel): string =>
  [
    m.provider,
    m.contextWindow ? contextLabel(m.contextWindow) : '',
    m.input?.includes('image') ? 'vision' : '',
    m.reasoning ? 'reasoning' : ''
  ]
    .filter(Boolean)
    .join(' · ')
