import { test } from "node:test";
import assert from "node:assert/strict";
import fs from "node:fs";
import vm from "node:vm";
import ts from "typescript";

const source = fs.readFileSync(new URL("../src/components/Dashboard.tsx", import.meta.url), "utf8");
// Render the actual Today JSX in isolation, with synthetic dashboard snapshots.
// The existing RPC, cache, auth and DailyJapaneseRoutine are not invoked.
const todayTitle = ">Today</p>";
const beforeToday = source.indexOf(todayTitle);
assert.ok(beforeToday > 0);
const start = source.lastIndexOf("{data.deck_size > 0 && (", beforeToday);
const end = source.indexOf("\n      )}", beforeToday);
assert.ok(start >= 0 && end > start);
const card = source.slice(start + 1, end) + ")";
const targetMatch = source.match(/const REVIEW_TARGET = (\d+);/);
assert.ok(targetMatch);
const configuredTarget = Number(targetMatch[1]);

const options = { jsx: ts.JsxEmit.ReactJSX, module: ts.ModuleKind.CommonJS, target: ts.ScriptTarget.ES2022 };
const fullParse = ts.transpileModule(source, { compilerOptions: options, reportDiagnostics: true });
assert.equal(fullParse.diagnostics.length, 0);
const compiled = ts.transpileModule(
  "export const render=(data, REVIEW_TARGET, MASTERED_GOAL)=>{const {daily_count,mastered_today}=data;return (" + card + ");};",
  { compilerOptions: options, reportDiagnostics: true }
);
assert.equal(compiled.diagnostics.length, 0);
const jsx = (type, props) => ({type, props});
const exports = {};
vm.runInNewContext(compiled.outputText, {
  exports,
  require: id => { assert.equal(id, "react/jsx-runtime"); return {jsx, jsxs: jsx}; },
  DailyJapaneseRoutine: "Routine", BarChart3: "Chart", ChevronRight: "Chevron",
});
function nodes(node) {
  if (Array.isArray(node)) return node.flatMap(nodes);
  if (!node || typeof node !== "object" || !node.props) return [];
  return [node, ...nodes(node.props.children)];
}
function label(node) {
  if (Array.isArray(node)) return node.map(label).join("");
  if (typeof node === "string" || typeof node === "number") return String(node);
  return node?.props ? label(node.props.children) : "";
}
function snapshot(daily_count, reviewGoal = configuredTarget, extra = {}) {
  const tree = exports.render({deck_size: 1000, mastered_today: 3, still_learning: 1875, daily_count, ...extra}, reviewGoal, 20);
  const grid = nodes(tree).find(n => n.props.className?.includes("grid-cols-3"));
  assert.ok(grid);
  const columns = grid.props.children.map(column => column.props.children.map(label));
  const routine = nodes(tree).find(n => n.type === "Routine");
  assert.ok(routine);
  assert.equal(routine.props.reviewsToday, daily_count);
  assert.equal(routine.props.reviewGoal, reviewGoal);
  return columns;
}
test("initial zero reviews shows entire existing review goal, not lifetime unmastered", () => {
  const cols = snapshot(0);
  assert.deepEqual(JSON.parse(JSON.stringify(cols)), [["0/"+configuredTarget,"Reviewed"],["3/20","Mastered"],[String(configuredTarget),"Reviews Remaining"]]);
});
test("partial count uses the exact same displayed Reviewed count", () => {
  for (const count of [1, 29, 99]) {
    const cols = snapshot(count);
    assert.equal(cols[0][0], count+"/"+configuredTarget);
    assert.equal(cols[2][0], String(Math.max(0,configuredTarget-count)));
  }
});
test("completion and over-target never show a negative remaining count", () => {
  for (const count of [configuredTarget, configuredTarget+1, configuredTarget+500]) {
    assert.equal(snapshot(count)[2][0], "0");
  }
});
test("same configured review target is used when goal changes; zero goal clamps to zero", () => {
  for (const goal of [0, 15, 50, 150]) {
    const cols = snapshot(17, goal);
    assert.equal(cols[0][0], "17/"+goal);
    assert.equal(cols[2][0], String(Math.max(0,goal-17)));
  }
});
test("snapshot updates and account-specific cached/fresh counts use the received count without pending or lifetime additions", () => {
  assert.equal(snapshot(8, configuredTarget, {account:"dummy-A", pending: 40})[2][0], String(Math.max(0,configuredTarget-8)));
  assert.equal(snapshot(19, configuredTarget, {account:"dummy-A", pending: 0})[2][0], String(Math.max(0,configuredTarget-19)));
  assert.equal(snapshot(2, configuredTarget, {account:"dummy-B", still_learning: 2000, pending: 5})[2][0], String(Math.max(0,configuredTarget-2)));
  assert.equal(snapshot(0, configuredTarget, {account:"dummy-B"})[2][0], String(configuredTarget));
});
test("empty deck still omits Today card, existing snapshot/account fences are wired", () => {
  assert.equal(exports.render({deck_size:0,daily_count:0,mastered_today:0},configuredTarget,20), false);
  assert.match(source, /daily_count:\s*raw\.daily_count\s*\?\?\s*0/);
  assert.match(source, /dashboardAccountRef\.current!==user\.id/);
  assert.match(source, /readDashboardCache\(user\.id\)/);
  assert.match(source, /setData\(fresh\)/);
  assert.match(source, /still_learning:\s*raw\.still_learning\s*\?\?\s*0/);
});
