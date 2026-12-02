import { existsSync, lstatSync, readdirSync, readFileSync } from 'node:fs'
import { basename, dirname, join, posix, relative, sep } from 'node:path'

import { checkSkill } from './skill-rules.mjs'
export { frontmatter, parse, slug } from './skill-rules.mjs'

export interface Heading {
  readonly depth: number
  readonly text: string
  readonly slug: string
  readonly line: number
}

export interface Link {
  readonly target: string
  readonly line: number
}

export interface Page {
  readonly prose: readonly { readonly text: string; readonly line: number }[]
  readonly headings: readonly Heading[]
  readonly links: readonly Link[]
}

export function skillProblems(dir: string): string[] {
  return checkSkill(dir, { existsSync, lstatSync, readdirSync, readFileSync, basename, join, posix, relative, sep })
}

if (import.meta.main) {
  const dir = process.argv[2] ?? join(dirname(import.meta.dirname), 'skills', 'acdev')
  const problems = skillProblems(dir)
  for (const problem of problems) console.error(problem)
  if (problems.length > 0) process.exit(1)
  console.log(`${dir}: a valid skill`)
}
