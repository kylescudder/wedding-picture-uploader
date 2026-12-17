// `bun run test:hygiene`: refuses committed focused, skipped or placeholder
// tests, and test files the runners would not discover.
import { readFileSync } from 'node:fs'

const problems: string[] = []
const sources = [
  ...new Bun.Glob('{tests,e2e}/**/*.{ts,tsx}').scanSync('.')
].sort()

// Both patterns run over the whole file, because Prettier splits a call with
// a long name over several lines.
const focusedOrSkipped =
  /\b(?:test|it|describe)(?:\s*\.\s*\w+)*\s*\.\s*(only|skip|todo|fixme|skipIf|todoIf|failing)\b/g
// A test or describe whose body is empty: test('name', () => {}).
const emptyBody =
  /\b(?:test|it|describe)\s*\(\s*(['"`])(?:\\.|(?!\1)[^\\])*\1\s*,\s*(?:async\s*)?(?:\([^)]*\)|\w+)\s*=>\s*\{\s*\}\s*,?\s*\)/g

for (const file of sources) {
  const source = readFileSync(file, 'utf8')
  const line = (index: number) => source.slice(0, index).split('\n').length
  for (const match of source.matchAll(focusedOrSkipped))
    problems.push(`${file}:${line(match.index)}: committed .${match[1]} test`)
  for (const match of source.matchAll(emptyBody))
    problems.push(`${file}:${line(match.index)}: test with an empty body`)
}

// bun run test only runs tests/*.test.ts, and Playwright only tests/e2e/*.spec.ts.
const tracked = Bun.spawnSync([
  'git',
  'ls-files',
  '--cached',
  '--others',
  '--exclude-standard'
])
if (tracked.exitCode !== 0) throw new Error('git ls-files failed')
for (const file of tracked.stdout.toString().split('\n')) {
  if (!/\.(test|spec)\.tsx?$/.test(file)) continue
  const discovered =
    /^tests\/[^/]+\.test\.ts$/.test(file) ||
    /^tests\/e2e\/[^/]+\.spec\.ts$/.test(file)
  if (!discovered) problems.push(`${file}: not found by either test runner`)
}

if (problems.length) {
  console.error(problems.join('\n'))
  process.exit(1)
}
console.log(`Test hygiene: ${sources.length} files checked, no problems.`)
