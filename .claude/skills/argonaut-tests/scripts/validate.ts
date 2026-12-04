// Checks a test file with Argonaut's own importer (parseImportBatch in server/src/tests.ts),
// so "valid" here means the Tests tab will take it, then adds the checks the importer leaves
// to the writer. Reads nothing but the file and touches no database.
//
//   node server/node_modules/tsx/dist/cli.mjs .claude/skills/argonaut-tests/scripts/validate.ts <file.json>
//
// Exit code 0: importable (warnings may still be printed). 1: the importer would refuse it.
import { readFileSync } from "node:fs";
import { parseImportBatch } from "../../../../server/src/tests.ts";

const file = process.argv[2];
if (!file) {
  console.error("Usage: validate.ts <file.json>");
  process.exit(2);
}

let body: unknown;
try {
  body = JSON.parse(readFileSync(file, "utf8"));
} catch (error) {
  console.error(`Not valid JSON: ${error instanceof Error ? error.message : String(error)}`);
  process.exit(1);
}

let batch: ReturnType<typeof parseImportBatch>;
try {
  batch = parseImportBatch(body);
} catch (error) {
  console.error("Argonaut would refuse this file:");
  console.error(error instanceof Error ? error.message : String(error));
  process.exit(1);
}

const warnings: string[] = [];
let choice = 0;
let open = 0;
let code = 0;
for (const test of batch.drafts) {
  const seen = new Set<string>();
  test.questions.forEach((question, index) => {
    const where = `"${test.title}", question ${index + 1}`;
    if (question.type === "choice") {
      choice += 1;
      if (question.answer.length > 1 && !/choose all that apply/i.test(question.question)) {
        warnings.push(`${where}: several correct options, but the question doesn't say "Choose all that apply"`);
      }
      if (question.options.some((option) => /^(all|none) of the above$/i.test(option))) {
        warnings.push(`${where}: "all/none of the above" breaks when options are shuffled`);
      }
    } else if (question.type === "code") {
      code += 1;
      if (question.checks.length === 0) {
        warnings.push(`${where}: a code question with no "checks" gives no feedback beyond the model solution`);
      }
      if (question.starter !== "" && question.answer.every((solution) => solution === question.starter)) {
        warnings.push(`${where}: the starter is already the answer`);
      }
    } else {
      open += 1;
      if (question.answer.some((answer) => answer.split(/\s+/).length > 5)) {
        warnings.push(`${where}: an accepted answer is longer than five words; typed answers must match exactly`);
      }
    }
    if (question.explanation.trim() === "") warnings.push(`${where}: no explanation`);
    const key = question.question.trim().toLowerCase();
    if (seen.has(key)) warnings.push(`${where}: the same question appears twice`);
    seen.add(key);
  });
}

const total = choice + open + code;
console.log(
  `Importable: ${batch.drafts.length} test${batch.drafts.length === 1 ? "" : "s"}` +
    (batch.name ? ` in the batch "${batch.name}"` : "") +
    `, ${total} questions (${choice} multiple choice, ${open} open, ${code} code` +
    (total > 0 ? `, ${Math.round((open / total) * 100)}% open` : "") +
    ").",
);
for (const warning of warnings) console.log(`Warning: ${warning}`);
process.exit(0);
