---
name: argonaut-tests
description: Writes self-tests for Argonaut, the user's study app, as JSON its Tests tab imports, checks them with Argonaut's own importer, and can import them into the running app. Use this whenever the user wants a test, quiz, exam, flashcard set or practice questions for Argonaut, about any topic or from their Argonaut notes, even if they just say "make me a test on X", "quiz me on my French notes", "a batch of Rust tests", or "turn this cheat sheet into questions". Also use it to fix or extend an existing Argonaut test file.
---

# Argonaut tests

Argonaut (this repository) has a Tests tab that imports tests as JSON and grades them
automatically: multiple choice by exact option, open answers by exact text, and code answers
by comparing the code with model solutions (layout and comments aside), the learner judging any
other solution. So a test is
only as good as its format. One broken question makes the whole file be refused, and a
missing spelling marks a right answer wrong.

## The format and the writing rules

They're in `documentation/agent-skills/test-maker.md`. Read it before writing: the fields and
limits, multiple choice versus open answers, how grading compares text, batches, and the
checklist. The same text is the "Test Maker" agent skill inside the app, so the two never
disagree. Where it speaks of "your prompt", read "the user's request". Unlike that agent, you
can also check and import what you write (below).

Where this file and test-maker.md differ, this file wins:
- **Language.** A language the user names ("European Portuguese please") is the language being
  learned. Answers and example sentences are in it; questions and explanations are in the
  language the user wrote the request in. Portuguese is always European Portuguese (pt-PT),
  never Brazilian.
- **Where the file goes** is step 3 below, not test-maker.md's `<title>.json`.

## Steps

1. **Pin down the request.**
   - What: the topic, and any material, such as the user's notes, a pasted text, or a file.
   - How many questions, and the share of open answers and code answers (code answers suit
     programming topics: "write a function that…").
   - The language, and the level.
   - One test or a batch.

   Use the defaults in test-maker.md for anything not said, and say which defaults you used.
   Ask only when the topic itself is unclear.

2. **From the user's notes**, if asked ("from my notes on X"): read them from the running
   Argonaut, which only reads and changes nothing:
   - `curl -s http://localhost:8787/api/groups` finds the group;
   - `curl -s http://localhost:8787/api/notes` gives the notes, each with its `groupId`.

   Then take every fact from those notes only, and say which notes you used. If Argonaut isn't
   running, ask for the material instead.

3. **Write the JSON** to the path the user gives. Otherwise use `generated-tests/<short-topic>.json`
   at the repository root, which git ignores.

4. **Check it with Argonaut's own importer.** This works from any folder inside the repository:
   ```
   root="$(git rev-parse --show-toplevel)" && node "$root/server/node_modules/tsx/dist/cli.mjs" "$root/.claude/skills/argonaut-tests/scripts/validate.ts" <file>
   ```
   - Exit 0 means the Tests tab will accept it. It prints the counts, plus warnings about what
     the importer allows but grades badly.
   - Fix every error and every fair warning, then run it again until it's clean.
   - It runs the real `parseImportBatch`, so trust it over your own reading of the rules.

5. **Report.** Give the file path, the number of tests and questions, the
   open/multiple-choice/code split, and the sources used. Show two or three sample questions.

6. **Import only when the user says so.** Importing adds the tests to their real Argonaut, with
   a sidebar folder and a weekly mission for the batch. So it's their call, even if you're
   confident in the file. When they say yes:
   ```
   curl -s -X POST http://localhost:8787/api/tests/import -H "Content-Type: application/json" --data-binary @<file>
   ```
   A 201 answer gives the folder name and the count; report them. Otherwise, tell them how to
   do it themselves: Tests tab, then **Import JSON file**.

## Quality bar

The validator proves the file imports. It can't prove the questions are good. Before
reporting, reread the questions as the learner would, and check that:
- every answer is right;
- every wrong option is wrong, but tempting;
- no question gives away another's answer;
- open questions accept every reasonable spelling, since accents count but case doesn't;
- code solutions compile, and when `rustc`/`cargo` (or the language's own tool) is installed,
  you have actually compiled them.

Mistakes in a test teach the wrong thing, which is worse than no test.
