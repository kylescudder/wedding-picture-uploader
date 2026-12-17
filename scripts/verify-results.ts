// Fails a full test run that passed with tests missing, skipped or retried,
// so coverage can't silently disappear (a typo once turned a spec into
// "0 passed" with exit code 0).
import { readFileSync } from 'node:fs'

// Raise these when adding tests; never lower them to make a run pass.
export const MINIMUM_UNIT_TESTS = 19
export const MINIMUM_E2E_TESTS = 32

function check(
  label: string,
  counts: { passed: number; failed: number; skipped: number; flaky: number },
  minimum: number
) {
  const problems = [
    counts.failed && `${counts.failed} failed`,
    counts.skipped && `${counts.skipped} skipped`,
    counts.flaky && `${counts.flaky} only passed on retry`,
    counts.passed < minimum &&
      `${counts.passed} passed, expected at least ${minimum}`
  ].filter(Boolean)
  const summary = `${label}: ${counts.passed} passed, ${counts.failed} failed, ${counts.skipped} skipped, ${counts.flaky} flaky (minimum ${minimum})`
  if (problems.length) {
    console.error(
      `${summary}\n${label} results check failed: ${problems.join(', ')}`
    )
    return false
  }
  console.log(summary)
  return true
}

/** Reads Bun's JUnit report. */
export function verifyJunit(path: string, minimum = MINIMUM_UNIT_TESTS) {
  const xml = readFileSync(path, 'utf8')
  const cases = xml.match(/<testcase\b[\s\S]*?(?:\/>|<\/testcase>)/g) ?? []
  const failed = cases.filter((c) => /<(failure|error)\b/.test(c)).length
  const skipped = cases.filter((c) => /<skipped\b/.test(c)).length
  return check(
    'Unit tests',
    { passed: cases.length - failed - skipped, failed, skipped, flaky: 0 },
    minimum
  )
}

/** Reads Playwright's JSON reporter output. */
export function verifyPlaywright(path: string, minimum = MINIMUM_E2E_TESTS) {
  const { stats, errors } = JSON.parse(readFileSync(path, 'utf8')) as {
    stats: {
      expected: number
      unexpected: number
      skipped: number
      flaky: number
    }
    errors: unknown[]
  }
  return check(
    'End-to-end tests',
    {
      passed: stats.expected,
      failed: stats.unexpected + errors.length,
      skipped: stats.skipped,
      flaky: stats.flaky
    },
    minimum
  )
}
