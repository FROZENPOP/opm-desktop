import { useEffect, useState, type ReactNode } from 'react'

/** Shows `before` first, and its children once they have been there for a moment: most actions are done by then. */
export function Late({ before, children }: { before?: ReactNode; children: ReactNode }): ReactNode {
  const [late, setLate] = useState(false)
  useEffect(() => {
    const t = setTimeout(() => setLate(true), 300)
    return () => clearTimeout(t)
  }, [])
  return late ? children : before
}
