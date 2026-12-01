export function qualify(testResults, files, { pattern, minimum = 1 } = {}) {
  if (!Array.isArray(testResults) || files.length === 0 || new Set(files).size !== files.length) {
    throw new Error("Invalid qualification inputs");
  }
  if (testResults.length !== files.length) throw new Error("Unexpected number of qualification suites");
  return files.map(file => {
    const suites = testResults.filter(suite => suite.name.replaceAll("\\", "/").endsWith("/" + file));
    if (suites.length !== 1) throw new Error("Missing or duplicate qualification suite: " + file);
    const tests = suites[0].assertionResults;
    const selected = pattern ? tests.filter(test => pattern.test(test.fullName ?? test.title)) : tests;
    if (selected.length < minimum || selected.some(test => test.status !== "passed")) {
      throw new Error("Missing, skipped or failed required tests: " + file);
    }
    if (pattern && tests.some(test => !selected.includes(test) && !["pending", "skipped", "todo"].includes(test.status))) {
      throw new Error("Unexpected execution outside required filter: " + file);
    }
    return { file, passed: selected.length, excluded: tests.length - selected.length };
  });
}
