import fs from 'node:fs';
import { pathToFileURL } from 'node:url';

// The model or reviewer sees only the prompts. Selection is never inferred from keywords.
export const cases = JSON.parse(fs.readFileSync(new URL('../tests/skill-routing.json', import.meta.url), 'utf8'));

export function scoreRouting(observations) {
  if (!Array.isArray(observations)) throw new Error('Expected an array of routing observations');
  const results = new Map();
  for (const observation of observations) {
    const { id } = observation;
    if (!cases.some((c) => c.id === id)) throw new Error(`Unknown case: ${id}`);
    if (results.has(id)) throw new Error(`Duplicate case: ${id}`);
    results.set(id, observation);
  }
  const failures = [];
  for (const { id, expected } of cases) {
    const actual = results.get(id);
    const mismatches = Object.keys(expected).filter((key) => actual?.[key] !== expected[key]);
    if (mismatches.length) failures.push({ id, mismatches });
  }
  return { total: cases.length, passed: cases.length - failures.length, failures };
}

if (process.argv[1] && pathToFileURL(process.argv[1]).href === import.meta.url) {
  const input = process.argv[2];
  if (!input) {
    console.log(JSON.stringify(cases.map(({ id, prompt }) => ({ id, prompt })), null, 2));
  } else {
    const data = fs.readFileSync(input === '-' ? 0 : input, 'utf8');
    const report = scoreRouting(JSON.parse(data));
    console.log(JSON.stringify(report, null, 2));
    if (report.failures.length) process.exitCode = 1;
  }
}
