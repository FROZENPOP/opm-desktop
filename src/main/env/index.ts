// Stub from the architect: the panels task replaces it. Contract in ARCHITECTURE.md (EnvironmentInfo).
export interface EnvironmentInfo {
  cwd: string
  git?: { branch: string; changedFiles: number }
  piVersion?: string
  providers: { name: string; baseUrl?: string; api?: string; models: string[] }[]
}

export async function getEnvironment(cwd: string): Promise<EnvironmentInfo | { error: string }> {
  return { cwd, providers: [] }
}
