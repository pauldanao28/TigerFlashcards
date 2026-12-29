import test from "node:test";
import assert from "node:assert/strict";
import { readFileSync } from "node:fs";
import { completeReadAloud, parseReadAloudPassage, parseReadAloudSession, readAloudKey,
  setReadAloudTarget, validMinutes, validTarget } from "../src/lib/readAloudSession.ts";

const passage = { text: "毎日公園を散歩します。", meaning: "I walk in the park every day.",
  vocabulary: [{ word: "散歩", reading: "さんぽ", meaning: "walk" }],
  questions: [{ question: "Where?", answer: "In the park." }] };
const session = { version: 1, level: "N4", minutes: 2, target: 5, completed: 0, understood: false, passage };
const read = path => readFileSync(new URL("../" + path, import.meta.url), "utf8");

test("duration 1–5 and repeat target 1–10, integers only", () => {
  assert.deepEqual([0, 1, 2, 5, 6, 1.5, "2", null].map(validMinutes), [false, true, true, true, false, false, false, false]);
  assert.deepEqual([0, 1, 5, 10, 11, 1.5, "5"].map(validTarget), [false, true, true, true, false, false, false]);
});
test("reject incomplete AI responses instead of saving an unusable passage", () => {
  assert.deepEqual(parseReadAloudPassage(passage), passage);
  for (const malformed of [null, {...passage, meaning: " "}, {...passage, vocabulary: []},
    {...passage, questions: [{question:"?", answer:""}]}]) assert.equal(parseReadAloudPassage(malformed), null);
});
test("must understand before any count", () => assert.equal(completeReadAloud(session), session));
test("manual repeats preserve identical passage and cap count", () => {
  let next = {...session, understood: true};
  for (let i = 0; i < 9; i++) next = completeReadAloud(next);
  assert.equal(next.completed, 5);
  assert.equal(next.passage, passage);
  assert.equal(completeReadAloud(next), next);
});
test("changing goal respects bounds and completed repeats", () => {
  const next = {...session, understood: true, completed: 3};
  assert.equal(setReadAloudTarget(next, 2), next);
  assert.equal(setReadAloudTarget(next, 11), next);
  assert.deepEqual(setReadAloudTarget(next, 10), {...next, target: 10});
});
test("resume persists understanding, exact passage and repeat count", () => {
  const next = {...session, understood: true, completed: 2};
  assert.deepEqual(parseReadAloudSession(JSON.stringify(next)), next);
});
test("corrupted or invalid saved data is not resumed", () => {
  for (const value of [null, "{", JSON.stringify({...session, level:"N6"}), JSON.stringify({...session, completed: 1}),
    JSON.stringify({...session, understood:true, completed:6}), JSON.stringify({...session, version:2})])
    assert.equal(parseReadAloudSession(value), null);
});
test("separate device storage keys and keyed account mount", () => {
  assert.notEqual(readAloudKey("account-a"), readAloudKey("account-b"));
  assert.match(read("src/app/quizzes/page.tsx"), /<ReadingAloudDrill key=\{userId\} userId=\{userId\}/);
});
test("entry point uses one authenticated generation, not per repetition or microphone; Reader retains old response", () => {
  const ui = read("src/components/ReadingAloudDrill.tsx");
  const api = read("src/app/api/reader/generate/route.ts");
  assert.equal((ui.match(/authedFetch\("/g) || []).length, 1);
  assert.match(ui, /if \(current.current \|\| pending.current\) return/);
  assert.match(ui, /useState\(session\?\.target \?\? 5\)/);
  assert.doesNotMatch(ui, /SpeechRecognition|getUserMedia/);
  assert.match(api, /expectedUserId !== user.id/);
  assert.match(api, /return NextResponse.json\(\{ text: text.trim\(\) \}\)/);
});
