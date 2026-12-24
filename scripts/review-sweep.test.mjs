import assert from "node:assert/strict";
import test from "node:test";
import { readFileSync } from "node:fs";
import vm from "node:vm";
import crypto from "node:crypto";
import ts from "typescript";
import { PGlite } from "@electric-sql/pglite";
import { pg_trgm } from "@electric-sql/pglite/contrib/pg_trgm";
import { applyMigrations } from "./lib/database.mjs";
import { pgliteSql } from "./lib/review-refresh.mjs";
import * as grading from "./lib/rmp-grades.mjs";
import * as matching from "./lib/review-associations.mjs";
import * as validation from "../src/data/review-validation.ts";
import * as provider from "../src/data/rmp-source.ts";

function load(file, deps, env = {}) {
  const code = ts.transpileModule(readFileSync(file, "utf8"), {
    compilerOptions: { module: ts.ModuleKind.CommonJS, target: ts.ScriptTarget.ES2022 },
  }).outputText;
  const compiled = { exports: {} };
  vm.runInNewContext(code, { module: compiled, exports: compiled.exports, process: { env }, Buffer, Response,
    require(name) { assert.ok(name in deps, name); return deps[name]; } });
  return compiled.exports;
}
const { runReviewSweep } = load("src/data/review-sweep.ts", {
  "../../scripts/lib/rmp-grades.mjs": grading,
  "../../scripts/lib/review-associations.mjs": matching, "./rmp-source": provider, "./review-validation": validation,
});
const id = (kind, n) => Buffer.from(kind + "-" + n).toString("base64");
const teacher = { id: id("Teacher", 123), legacyId: 123, school: { id: provider.BC_SCHOOL },
  firstName: "Fixture", lastName: "Teacher", department: "Math", numRatings: 0 };
const page = (nodes, endCursor = null) => ({ edges: nodes.map(node => ({ node })), pageInfo: { endCursor, hasNextPage: !!endCursor } });
const directory = (nodes, total = nodes.length) => ({ newSearch: { teachers: { ...page(nodes), resultCount: total } } });
const entry = (legacyId, fields = {}) => ({ id: id("Rating", legacyId), legacyId, teacher, class: "MATH 1004",
  date: "2026-10-12 23:45:01 +0000 UTC", comment: "A synthetic comment for class " + legacyId, wouldTakeAgain: "Yes", ...fields });

test("BC inventory retries duplicate boundaries and follows rating cursors even with a zero count", async () => {
  const a = { ...teacher, ratings: page([entry(1, {grade:"A+"})], "next") };
  const b = { ...teacher, id: id("Teacher", 456), legacyId: 456, ratings: page([]) };
  const responses = [directory([a, a]), { node: { ...a, ratings: page([entry(2, {grade:"B-"})]) } }, directory([a, b])];
  const scan = await provider.scanSchool(async query => {
    assert.match(query, /node \{ id grade \}/);
    return responses.shift();
  });
  assert.deepEqual([...scan.grades.values()], ["A+", "B-"]);
  assert.equal(scan.teachers.size, 2);
  assert.equal(scan.owners.size, 2);
  assert.equal(responses.length, 0);
  await assert.rejects(provider.scanSchool(async () => directory([b], 2)), /incomplete/);
  await assert.rejects(provider.scanSchool(async () => directory([{ ...b, school: { id: "elsewhere" } }])), /profile/);
  await assert.rejects(provider.scanSchool(async () => directory([{ ...a, ratings: page([entry(1)]) },
    { ...b, ratings: page([entry(1)]) }])), /conflict/);
  await assert.rejects(provider.fetchMissing(async () => ({ r0: entry(1, { teacher: b }) }), scan.owners, [entry(1).id]), /review/);
  const direct = await provider.lookupUnlistedGrades(async (query, vars) => {
    assert.match(query, /id grade teacher/);
    assert.equal(Object.keys(vars).length, 15);
    return { r0: entry(1, { grade: "A-" }), r1: null, r2: entry(3) };
  }, Array.from({ length: 20 }, (_, i) => entry(i + 1).id));
  assert.deepEqual(direct, [{ id: entry(1).id, teacher: teacher.id, grade: "A-" }]);
  await assert.rejects(provider.lookupUnlistedGrades(async () => ({ r0: entry(2) }), [entry(1).id]), /identity/);
});

async function fixture(t) {
  const pg = await PGlite.create({ extensions: { pg_trgm } });
  t.after(() => pg.close());
  const sql = pgliteSql(pg);
  await applyMigrations(sql, "database/migrations");
  await sql.query("INSERT INTO migration_runs(snapshot_id,source_url,status,expected_counts,verification_manifest) VALUES ('old','fixture','verified','{}','{}')");
  await sql.query("INSERT INTO courses(id,code,title,subject,description,legacy_document,source_snapshot) VALUES('000000000000000000000001','MATH1004','Finite Probability','Math','Fixture','{}','old')");
  return sql;
}
function source(rows) {
  const requests = [];
  return { requests, calls: () => requests.length, async request(q, vars) {
    requests.push(vars);
    if (q.includes("EagleEvalsIndex")) return directory([{ ...teacher, ratings: page(rows) }]);
    return Object.fromEntries(Object.values(vars).map((key, i) => ["r" + i, rows.find(r => r.id === key)]));
  } };
}

test("nightly append preserves historical rows, holds contact info, and skips duplicate runs and known IDs", async t => {
  const sql = await fixture(t);
  const client = source([entry(1), entry(2, { class: "ambiguous" }), entry(3, { comment: "mail me@example.org" })]);
  const stats = await runReviewSweep(sql, client);
  assert.equal(stats.published, 2);
  assert.equal(stats.held, 1);
  assert.equal(stats.newProfessors, 1);
  assert.equal(stats.courseLinked, 1);
  assert.equal((await runReviewSweep(sql, client)).skipped, true);
  assert.equal(client.calls(), 2);
  const before = await sql.query("SELECT * FROM external_reviews ORDER BY source_review_id");
  assert.equal(before.length, 3);
  assert.equal((await sql.query("SELECT * FROM public_written_reviews")).length, 2);
  assert.equal((await sql.query("SELECT * FROM reviews")).length, 0);
  // Simulate tomorrow in an isolated database by changing the key used for the claim.
  const tomorrow = { ...sql, query: (q, vars) => sql.query(q.replace("rmp-daily-", "tomorrow-"), vars) };
  const second = source([entry(1, { comment: "edited" }), entry(3), entry(4)]);
  assert.equal((await runReviewSweep(tomorrow, second)).published, 1);
  assert.deepEqual(Object.values(second.requests[1]), [entry(2).id]);
  assert.deepEqual(Object.values(second.requests[2]), [entry(4).id]);
  assert.deepEqual(await sql.query("SELECT * FROM external_reviews WHERE source_review_id <> $1 ORDER BY source_review_id", [entry(4).id]), before);
  assert.equal((await sql.query("SELECT * FROM public_written_reviews")).length, 3);
  assert.equal((await sql.query("SELECT count(*)::int AS n FROM professors"))[0].n, 1);
  const following = { ...sql, query: (q, vars) => sql.query(q.replace("rmp-daily-", "following-"), vars) };
  const caughtUp = source([entry(1), entry(3), entry(4)]);
  assert.equal((await runReviewSweep(following, caughtUp)).inserted, 0);
  assert.equal(caughtUp.calls(), 2);
});

test("only final outcomes are accepted and mismatched, omitted or hidden records are left alone", () => {
  for (const value of [null, undefined, "Not sure yet", "Not_Sure_Yet", "Rather not say", "Rather_Not_Say", "Drop/Withdrawal", "Audit/No Grade", "Incomplete", "", "unknown", ["A"]]) {
    assert.equal(grading.rmpGrade(value), null);
  }
  assert.equal(grading.rmpGrade("Pass"), "P");
  assert.equal(grading.rmpGrade("Fail"), "Fail");
  const row = { source_review_id: "r", source_teacher_id: "teacher", visible: true, final_grade: "A" };
  const owners = new Map([["r", "teacher"]]);
  const grades = new Map([["r", "B"]]);
  assert.deepEqual(grading.planGradeChanges([row], owners, new Map()), []);
  assert.deepEqual(grading.planGradeChanges([row], new Map([["r","elsewhere"]]), grades), []);
  assert.deepEqual(grading.planGradeChanges([{ ...row, visible:false }], owners, grades), []);
});

test("daily grades follow exact source IDs, handle late grades and opt-outs, and preserve the reviews", async t => {
  const sql = await fixture(t);
  const initial = source([entry(1, {grade:"A+"}), entry(2, {grade:"Not sure yet"}), entry(3, {grade:"B",comment:""}), entry(4, {grade:"C-"})]);
  assert.equal((await runReviewSweep(sql, initial)).newGrades, 2);
  const values = async () => (await sql.query("SELECT final_grade FROM external_reviews ORDER BY source_document->>'legacyId'")).map(r => r.final_grade);
  assert.deepEqual(await values(), ["A+", null, null, "C-"]);
  const records = async () => sql.query("SELECT to_jsonb(er)-'final_grade' AS row FROM external_reviews er ORDER BY source_review_id");
  const before = await records();
  const day = key => ({ ...sql, query: (q, vars) => sql.query(q.replace("rmp-daily-", key), vars) });
  const changes = [entry(1, {grade:"Rather not say"}), entry(2, {grade:"Pass"}), entry(3, {grade:"B"})];
  const later = source(changes);
  const result = await runReviewSweep(day("next-"), later);
  assert.equal(later.calls(), 2);
  assert.equal(result.gradesUpdated, 2);
  assert.equal(result.published, 0);
  assert.deepEqual(await values(), [null, "P", null, "C-"]);
  assert.deepEqual(await records(), before);
  assert.equal((await sql.query("SELECT final_grade FROM public_written_reviews WHERE id=$1", ["rmp:"+entry(2).id]))[0].final_grade,"P");
  assert.equal((await runReviewSweep(day("later-"), source(changes))).gradesUpdated, 0);
  assert.equal((await sql.query("SELECT count(*)::int AS n FROM public_rating_records"))[0].n, 0);
});

test("a write failure rolls back the entire batch and leaves a bounded failure record", async t => {
  const sql = await fixture(t);
  await sql.query("ALTER TABLE external_reviews ADD CONSTRAINT fixture_failure CHECK (message <> 'fail')");
  await assert.rejects(runReviewSweep(sql, source([entry(1), entry(2, { comment: "fail" })])));
  for (const table of ["professors", "external_review_profiles", "external_reviews"]) {
    assert.equal((await sql.query("SELECT * FROM " + table)).length, 0);
  }
  const [failure] = await sql.query("SELECT status, verification_manifest FROM migration_runs WHERE snapshot_id LIKE 'rmp-daily-%'");
  assert.deepEqual(failure, { status: "failed", verification_manifest: { reason: "unexpected" } });
});

test("only Giulia's production project with a valid secret can run the sweep, and only changes clear caches", async () => {
  const env = { VERCEL_ENV: "production", VERCEL_PROJECT_ID: "prj_MoA1hH4qw5ndY372t5UTU42diXtY" };
  const calls = [];
  let result = { skipped: true };
  const { POST } = load("src/app/api/maintenance/reviews/route.ts", {
    "node:crypto": crypto, "@/data/rmp-source": provider,
    "@/data/database": { database: () => calls.push("sql") },
    "@/data/public-cache": { expireReviewData: () => calls.push("reviews"), expireCatalogData: () => calls.push("catalog") },
    "@/data/review-sweep": { runReviewSweep: async () => result },
  }, env);
  const post = auth => POST(new Request("https://example.org/api/maintenance/reviews", { method: "POST", headers: { authorization: auth } }));
  assert.equal((await post("Bearer undefined")).status, 404);
  env.CRON_SECRET = "a-random-test-only-value";
  const auth = "Bearer " + env.CRON_SECRET;
  assert.equal((await post(auth + "x")).status, 401);
  assert.equal((await post(auth.replace("random", "badval"))).status, 401);
  env.VERCEL_ENV = "preview";
  assert.equal((await post(auth)).status, 404);
  env.VERCEL_ENV = "production";
  const project = env.VERCEL_PROJECT_ID;
  env.VERCEL_PROJECT_ID = "other";
  assert.equal((await post(auth)).status, 404);
  assert.deepEqual(calls, []);
  env.VERCEL_PROJECT_ID = project;
  assert.equal((await post(auth)).status, 200);
  assert.deepEqual(calls, ["sql"]);
  result = { skipped: false, published: 2, newProfessors: 1 };
  assert.equal((await post(auth)).status, 200);
  assert.deepEqual(calls, ["sql", "sql", "reviews", "catalog"]);
  result = { skipped: false, published: 0, gradesUpdated: 1 };
  assert.equal((await post(auth)).status, 200);
  assert.deepEqual(calls.slice(-2), ["sql", "reviews"]);
  const { schedules } = JSON.parse(readFileSync("vercel.json", "utf8"));
  assert.deepEqual(schedules["bc-review-sweep"], { schedule: "0 0 * * *", timezone: "America/New_York",
    path: "/api/maintenance/reviews", requestMethod: "POST" });
});
