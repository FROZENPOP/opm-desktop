import { partsOf } from './visible-text'

/** A folder or file as a person has to see it: hidden characters spelled out, its parts from left to right, and each
 * name the way its letters are read. The text is the path's own, so that it can be copied. */
export function VisiblePath({ path }: { path: string }): React.ReactNode {
  const parts = partsOf(path)
  if (typeof parts === 'string') return parts
  return parts.map((part, i) =>
    typeof part === 'string' ? (
      part
    ) : (
      <bdi key={i}>
        {part.map((p, j) =>
          j % 2 ? (
            <bdi key={j} dir="ltr">
              {p}
            </bdi>
          ) : (
            p
          )
        )}
      </bdi>
    )
  )
}
