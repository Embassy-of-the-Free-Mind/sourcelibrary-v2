// Failover drill client for the self-hosted MongoDB set (#346; README "Upkeep", quarterly).
// PRIOR ART: the 2026-11-17 failover test used a one-off client that was not kept; listener/check-listener.mjs
// proves access rules, not behaviour across a change of primary.
//
// Connects the way the website does (public listener, a user that is not pinned) and, every 200 ms, does one
// insert into the scratch collection `cutover_markers`, one primary read and one secondaryPreferred read.
// While it runs, step the primary down on the box:  rs.stepDown(60)   (as admin, on the primary).
// PASS = 0 errors in all three columns, every acknowledged insert found afterwards, and two primary changes
// logged (away and back by priority). It deletes its documents and drops the scratch collection when empty,
// so the data registry check does not see a new collection.
//
//   node infrastructure/mongo-selfhost/ops/failover-drill.mjs <file holding the connection string> [seconds, default 150]
//
// 2026-11-24, under production traffic: 942 rounds, 0 errors, 66 ms without a primary, slowest operation 370 ms.
import { MongoClient } from "mongodb"; import fs from "node:fs";
const uri = fs.readFileSync(process.argv[2], "utf8").trim(); const secs = Number(process.argv[3] || 150);
const c = new MongoClient(uri, { serverSelectionTimeoutMS: 30000, appName: "sl-failover-drill" });
const db = c.db("bookstore"); const m = db.collection("cutover_markers");
const tag = "drill-" + new Date().toISOString();
const stats = { w: [], r: [], s: [], werr: [], rerr: [], serr: [] }; let primary = null; const changes = [];
c.on("topologyDescriptionChanged", (e) => { const p = [...e.newDescription.servers.values()].find((s) => s.type === "RSPrimary"); const name = p ? p.address.split(".")[0] : "NONE"; if (name !== primary) { primary = name; changes.push(`${new Date().toISOString().slice(11, 23)} primary=${name}`); console.log(`>>> ${changes[changes.length - 1]}`); } });
await c.connect();
const t0 = Date.now(); let i = 0, sec = { w: 0, r: 0, s: 0, we: 0, re: 0, se: 0, max: 0 };
const timed = async (kind, fn) => { const t = Date.now(); try { await fn(); const d = Date.now() - t; stats[kind].push(d); sec[kind]++; sec.max = Math.max(sec.max, d); } catch (e) { const d = Date.now() - t; stats[kind + "err"].push({ at: new Date().toISOString().slice(11, 23), ms: d, e: String(e.codeName || e.name) + ": " + String(e.message).slice(0, 70) }); sec[kind + "e"]++; } };
const tick = setInterval(() => { const n = ++i;
  timed("w", () => m.insertOne({ tag, i: n, at: new Date() }));
  timed("r", () => db.collection("books").findOne({}, { projection: { _id: 1 }, maxTimeMS: 20000 }));
  timed("s", () => db.collection("books").findOne({}, { projection: { _id: 1 }, readPreference: "secondaryPreferred", maxTimeMS: 20000 }));
}, 200);
const rep = setInterval(() => { console.log(`${new Date().toISOString().slice(11, 19)} ok w${sec.w} r${sec.r} s${sec.s} | err w${sec.we} r${sec.re} s${sec.se} | slowest ${sec.max} ms`); sec = { w: 0, r: 0, s: 0, we: 0, re: 0, se: 0, max: 0 }; }, 1000);
await new Promise((r) => setTimeout(r, secs * 1000)); clearInterval(tick); clearInterval(rep); await new Promise((r) => setTimeout(r, 25000));
const pct = (a, p) => a.length ? a.slice().sort((x, y) => x - y)[Math.min(a.length - 1, Math.floor(a.length * p))] : null;
const landed = await m.countDocuments({ tag });
console.log(`SUMMARY ${tag}: ${i} rounds in ${secs} s`);
for (const k of ["w", "r", "s"]) console.log(`  ${k === "w" ? "insert" : k === "r" ? "primary read" : "secondary read"}: ok ${stats[k].length}, errors ${stats[k + "err"].length}, p50 ${pct(stats[k], 0.5)} ms, p99 ${pct(stats[k], 0.99)} ms, max ${Math.max(0, ...stats[k])} ms`);
console.log(`  inserts acknowledged ${stats.w.length}, documents found afterwards ${landed} (must be equal or more: a retried insert that was applied counts once)`);
console.log(`  primary changes: ${changes.join(" ; ")}`);
for (const k of ["werr", "rerr", "serr"]) for (const e of stats[k].slice(0, 6)) console.log(`  ${k} ${e.at} after ${e.ms} ms: ${e.e}`);
const del = await m.deleteMany({ tag }); console.log(`  cleaned up ${del.deletedCount} drill documents`);
if ((await m.countDocuments({})) === 0) { try { await m.drop(); console.log("  scratch collection dropped"); } catch (e) { console.log(`  scratch collection is empty but could not be dropped (${e.codeName || e.message}): drop cutover_markers as admin`); } }
const errors = stats.werr.length + stats.rerr.length + stats.serr.length;
const moves = changes.filter((x) => !x.endsWith("=NONE")).length - 1;   // the first entry is the primary found at connect
console.log(errors === 0 && landed >= stats.w.length && moves >= 2 ? "FAILOVER DRILL PASS" : `FAILOVER DRILL NOT PASSED: errors ${errors}, inserts ${stats.w.length} found ${landed}, primary changes seen ${moves} (2 expected: away and back)`);
await c.close();
