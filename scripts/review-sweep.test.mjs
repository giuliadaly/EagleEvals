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
  const a = { ...teacher, ratings: page([entry(1)], "next") };
  const b = { ...teacher, id: id("Teacher", 456), legacyId: 456, ratings: page([]) };
  const responses = [directory([a, a]), { node: { ...a, ratings: page([entry(2)]) } }, directory([a, b])];
  const scan = await provider.scanSchool(async () => responses.shift());
  assert.equal(scan.teachers.size, 2);
  assert.equal(scan.owners.size, 2);
  assert.equal(responses.length, 0);
  await assert.rejects(provider.scanSchool(async () => directory([b], 2)), /incomplete/);
  await assert.rejects(provider.scanSchool(async () => directory([{ ...b, school: { id: "elsewhere" } }])), /profile/);
  await assert.rejects(provider.scanSchool(async () => directory([{ ...a, ratings: page([entry(1)]) },
    { ...b, ratings: page([entry(1)]) }])), /conflict/);
  await assert.rejects(provider.fetchMissing(async () => ({ r0: entry(1, { teacher: b }) }), scan.owners, [entry(1).id]), /review/);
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
  assert.deepEqual(Object.values(second.requests[1]), [entry(4).id]);
  assert.deepEqual(await sql.query("SELECT * FROM external_reviews WHERE source_review_id <> $1 ORDER BY source_review_id", [entry(4).id]), before);
  assert.equal((await sql.query("SELECT * FROM public_written_reviews")).length, 3);
  assert.equal((await sql.query("SELECT count(*)::int AS n FROM professors"))[0].n, 1);
  const following = { ...sql, query: (q, vars) => sql.query(q.replace("rmp-daily-", "following-"), vars) };
  const caughtUp = source([entry(1), entry(3), entry(4)]);
  assert.equal((await runReviewSweep(following, caughtUp)).inserted, 0);
  assert.equal(caughtUp.calls(), 1);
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
  const { schedules } = JSON.parse(readFileSync("vercel.json", "utf8"));
  assert.deepEqual(schedules["bc-review-sweep"], { schedule: "0 0 * * *", timezone: "America/New_York",
    path: "/api/maintenance/reviews", requestMethod: "POST" });
});
