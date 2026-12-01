import { readFileSync, appendFileSync } from "node:fs";
import { qualify } from "./soatrix-vitest-qualification.mjs";
const [report, filter, minimum, ...files] = process.argv.slice(2);
const { testResults } = JSON.parse(readFileSync(report, "utf8"));
for (const { file, passed, excluded } of qualify(testResults, files, {
  pattern: filter === "-" ? undefined : new RegExp(filter), minimum: Number(minimum),
})) {
  const line = `${file}: ${passed} passed; ${excluded} excluded by explicit filter\n`;
  process.stdout.write(line);
  if (process.env.GITHUB_STEP_SUMMARY) appendFileSync(process.env.GITHUB_STEP_SUMMARY, line);
}
