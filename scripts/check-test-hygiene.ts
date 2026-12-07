// `bun run test:hygiene`: refuses committed focused, skipped or placeholder
// tests, and test files the runners would not discover.
import { readFileSync } from 'node:fs'

const problems: string[] = []
const sources = [
  ...new Bun.Glob('{tests,e2e}/**/*.{ts,tsx}').scanSync('.')
].sort()

const focusedOrSkipped =
  /\b(?:test|it|describe)(?:\.\w+)*\.(only|skip|todo|fixme|skipIf|todoIf|failing)\b/
// A test or describe whose body is empty: test('name', () => {}).
const emptyBody =
  /\b(?:test|it|describe)\s*\(\s*(['"`])[^]*?\1\s*,\s*(?:async\s*)?(?:\([^)]*\)|\w+)\s*=>\s*\{\s*\}\s*\)/

for (const file of sources) {
  const lines = readFileSync(file, 'utf8').split('\n')
  lines.forEach((line, index) => {
    const match = line.match(focusedOrSkipped)
    if (match)
      problems.push(`${file}:${index + 1}: committed .${match[1]} test`)
    if (emptyBody.test(line))
      problems.push(`${file}:${index + 1}: test with an empty body`)
  })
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
