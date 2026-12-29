import test from "node:test";
import assert from "node:assert/strict";
import { readFileSync } from "node:fs";
import { readAloudKey, readAloudShelfKey, emptyReadAloudShelf, parseReadAloudShelf, saveReadAloudPassage, removeReadAloudPassage, readAloudPassageKey, completeReadAloud, setReadAloudTarget } from "../src/lib/readAloudSession.ts";
import { getRecentlyReviewedPeek } from "../src/lib/recentlyReviewedPeek.ts";

const passage = n => ({ text: "今日は散歩します。" + n, meaning: "Today I'll walk.", vocabulary: [{word:"散歩",reading:"さんぽ",meaning:"walk"}], questions:[{question:"What?",answer:"Walk."}] });
const session = n => ({version:1,level:"N4",minutes:2,target:5,completed:0,understood:false,passage:passage(n)});
const read = path => readFileSync(new URL("../" + path, import.meta.url), "utf8");

test("shelf retains exact passage, target, understanding and manual reads across restarts and switching",()=>{
  const a = {...session(1),understood:true,completed:2}, b = session(2);
  let shelf = saveReadAloudPassage(emptyReadAloudShelf(),a,"walk",100);
  shelf = saveReadAloudPassage(shelf,b,"",200);
  const restored = parseReadAloudShelf(JSON.stringify(shelf));
  assert.deepEqual(restored,shelf);
  const saved = restored.entries.find(entry=>readAloudPassageKey(entry.session)===readAloudPassageKey(a));
  assert.deepEqual(saved.session,a);
  const more = completeReadAloud(saved.session);
  const updated = saveReadAloudPassage(restored,setReadAloudTarget(more,7),"ignored",300);
  assert.equal(updated.entries.length,2);
  assert.equal(updated.entries[0].label,"walk");
  assert.equal(updated.entries[0].session.completed,3);
  assert.equal(updated.entries[0].session.target,7);
  assert.deepEqual(updated.entries[0].session.passage,a.passage);
  assert.deepEqual(updated.entries[1].session,b);
  assert.equal(completeReadAloud(b),b);
});
test("five-passage cap never evicts, updates and explicit exact removal preserve other passages",()=>{
  let shelf=emptyReadAloudShelf();
  for(let i=0;i<5;i++)shelf=saveReadAloudPassage(shelf,session(i),"",i);
  const before=JSON.stringify(shelf);
  assert.equal(saveReadAloudPassage(shelf,session(5),"",10),null);
  assert.equal(JSON.stringify(shelf),before);
  const a={...session(1),understood:true,completed:1};
  const updated=saveReadAloudPassage(shelf,a,"updated",11);
  assert.equal(updated.entries.length,5);
  const removed=removeReadAloudPassage(updated,readAloudPassageKey(a));
  assert.equal(removed.entries.length,4);
  assert.equal(removed.entries.some(x=>readAloudPassageKey(x.session)===readAloudPassageKey(a)),false);
  assert.equal(saveReadAloudPassage(removed,session(5),"",12).entries.length,5);
  assert.equal(updated.entries[0].session.completed,1);
});
test("invalid and duplicate stored entries cannot silently replace the shelf; keys isolate accounts",()=>{
  assert.deepEqual(parseReadAloudShelf(null),emptyReadAloudShelf());
  const shelf=saveReadAloudPassage(emptyReadAloudShelf(),session(1),"",1);
  for(const invalid of ["{",JSON.stringify({...shelf,version:2}),JSON.stringify({...shelf,entries:[...shelf.entries,...shelf.entries]}),JSON.stringify({...shelf,entries:[{...shelf.entries[0],session:{...session(1),completed:2}}]})])assert.equal(parseReadAloudShelf(invalid),null);
  assert.notEqual(readAloudShelfKey("a"),readAloudShelfKey("b"));
  assert.notEqual(readAloudShelfKey("a"),readAloudKey("a"));
});
test("quick peek returns only the selected loaded content, never a score or stale account",()=>{
  const cards=[{id:"1",japanese:"散歩",reading:"さんぽ",english:"walk",scores:{jp_to_en:{pass:1}},exampleSentence:{jp:"公園を散歩します。",en:"I walk in the park."}},{id:"2",japanese:"本",reading:"ほん",english:"book"}];
  const before=structuredClone(cards);
  let peek=getRecentlyReviewedPeek(cards,"1","a","a","a");
  assert.equal(peek.japanese,"散歩");
  assert.equal(peek.exampleSentence.jp,cards[0].exampleSentence.jp);
  assert.equal("scores" in peek,false);
  peek.exampleSentence.jp="changed";
  assert.deepEqual(cards,before);
  for(const args of [["1","a","b","a"],["1","a","a","b"],["1",undefined,"a","a"],["missing","a","a","a"]]) assert.equal(getRecentlyReviewedPeek(cards,...args),null);
});
test("Read Aloud uses explicit Generate only, account-keyed shelf and current draft confirmation",()=>{
  const ui=read("src/components/ReadingAloudDrill.tsx");
  assert.equal((ui.match(/authedFetch\("/g)||[]).length,1);
  assert.ok(ui.includes("if (current.current || pending.current) return"));
  assert.ok(ui.includes("window.localStorage.setItem(shelfKey, JSON.stringify(next))"));
  assert.ok(ui.includes("persist(latest.session)"));
  assert.ok(ui.includes("current unsaved passage will be replaced"));
  assert.ok(ui.includes("Finished reading once"));
  assert.ok(ui.includes("Save to shelf"));
  assert.ok(ui.includes("Shelf is full"));
  assert.ok(read("src/app/quizzes/page.tsx").includes("key={userId} userId={userId}"));
});
test("Recently Reviewed peek keeps same Study card and grade shortcuts disabled",()=>{
  const ui=read("src/components/StudyView.tsx");
  const block=ui.slice(ui.indexOf("{/* History Modal"),ui.indexOf("{/* Quick Settings Modal"));
  assert.ok(block.includes("setPeekCardId(c.id)"));
  assert.ok(block.includes("onClick={() => togglePriority(c)}"));
  assert.ok(block.includes("Back to history"));
  assert.ok(block.includes("Back to study"));
  assert.ok(block.includes("inert={!!peekCardId}"));
  assert.doesNotMatch(block,/setCurrentCard|setIsFlipped|handleScore|authedFetch|supabase\./);
  assert.ok(ui.includes("if (historyOpenRef.current) return;"));
  assert.ok(ui.includes("if (!currentCard || !user || historyOpenRef.current) return;"));
  assert.ok(ui.includes("inert={showHistoryModal}"));
  assert.ok(ui.includes("active && !isMiniMode && !reflexMode"));
  assert.ok(ui.includes("historyOwner?.userId === user?.id"));
});
