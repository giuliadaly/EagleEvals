import assert from 'node:assert/strict';
import { readFileSync } from 'node:fs';
import path from 'node:path';
import vm from 'node:vm';
import { createHash, randomBytes } from 'node:crypto';
import test from 'node:test';
import ts from 'typescript';
import { PGlite } from '@electric-sql/pglite';
import { pg_trgm } from '@electric-sql/pglite/contrib/pg_trgm';
import { applyMigrations } from './lib/database.mjs';
import { normalizeCatalogQuery, catalogSearchSql } from '../src/data/catalog-search.ts';
import { browseReviews } from '../src/data/review-browsing.ts';
import { comparisonSelection } from '../src/data/comparison.ts';
import { validateReviewSubmission } from '../src/data/review-validation.ts';
import { readAnonymousJson } from '../src/data/anonymous-request.ts';

function loadTs(file, dependencies) {
  const source = ts.transpileModule(readFileSync(file, 'utf8'), { compilerOptions: { module: ts.ModuleKind.CommonJS, target: ts.ScriptTarget.ES2022 } }).outputText;
  const compiled = { exports: {} };
  vm.runInNewContext(source, { module: compiled, exports: compiled.exports, console, Request, Response,
    require(name) { if (!(name in dependencies)) throw new Error(`Unexpected import ${name}`); return dependencies[name]; } }, { filename: file });
  return compiled.exports;
}

const course = '000000000000000000000001';
const otherCourse = '000000000000000000000002';
const professor = '000000000000000000000003';
const otherProfessor = '000000000000000000000004';

test('search and real submission queries preserve course context and old reviews', async t => {
  const pg = await PGlite.create({ extensions: { pg_trgm } });
  t.after(() => pg.close());
  const lazy = (text, values = []) => ({ text, values, then(resolve, reject) { return pg.query(text, values).then(result => result.rows).then(resolve, reject); } });
  const sql = (strings, ...values) => lazy(strings.reduce((text, part, index) => text + (index ? `$${index}` : '') + part, ''), values);
  sql.query = lazy;
  sql.transaction = queries => pg.transaction(async tx => {
    const rows = [];
    for (const query of queries) rows.push((await tx.query(query.text, query.values)).rows);
    return rows;
  });
  await applyMigrations(sql, path.join(process.cwd(), 'database/migrations'));
  await pg.query(`INSERT INTO migration_runs (snapshot_id, source_url, status, expected_counts, verification_manifest)
    VALUES ('test', 'fixture', 'importing', '{}', '{}')`);
  await pg.query(`INSERT INTO courses (id, code, title, subject, description, legacy_document, source_snapshot) VALUES
    ($1, 'ENGL1010', 'First Year Writing Seminar', 'English', 'Fixture course', '{}', 'test'),
    ($2, 'ENGL2000', 'Literature', 'English', 'Fixture course', '{}', 'test')`, [course, otherCourse]);
  await pg.query(`INSERT INTO professors (id, name, legacy_document, source_snapshot) VALUES
    ($1, 'Brian Zimmerman', '{}', 'test'), ($2, 'Jane O’Neill', '{}', 'test')`, [professor, otherProfessor]);
  await pg.query(`INSERT INTO student_comments (id, course_id, professor_id, message, would_take_again, source)
    VALUES ('legacy', $1, $2, 'An existing review without a known semester.', false, 'legacy_eagleeval')`, [course, professor]);

  for (const input of ['ENGL1010', 'ENGL 1010', 'ENGL-1010', 'engl.1010', 'First Year Writng']) {
    const query = normalizeCatalogQuery(input);
    const results = await sql.query(catalogSearchSql('course'), [query, query.replace(/ /g, ''), 6]);
    assert.equal(results[0]?.id, course, input);
  }
  for (const input of ['Zimmerman', 'Zimerman', 'Brian Zimerman']) {
    const query = normalizeCatalogQuery(input);
    assert.equal((await sql.query(catalogSearchSql('professor'), [query, query.replace(/ /g, ''), 6]))[0]?.id, professor, input);
  }
  for (const input of ["O'Neill", 'O Neill', 'ONeill']) {
    const query = normalizeCatalogQuery(input);
    assert.equal((await sql.query(catalogSearchSql('professor'), [query, query.replace(/ /g, ''), 6]))[0]?.id, otherProfessor, input);
  }
  assert.equal((await sql.query(catalogSearchSql('course'), ['zzzzqqqq', 'zzzzqqqq', 6])).length, 0);

  const route = loadTs('src/app/api/reviews/route.ts', {
    '@/data/public-cache': { expireReviewData() {} },
    'node:crypto': { createHash, randomBytes }, 'next/cache': { revalidatePath() {} },
    'next/server': { NextResponse: Response }, '@/data/database': { database: () => sql },
    '@/data/review-validation': { validateReviewSubmission },
    '@/data/anonymous-request': { readAnonymousJson },
  });
  const payload = { courseId: course, professorId: professor, semester: 'Fall 2001', courseOverall: 4,
    instructorOverall: 5, message: 'Clear lectures with useful written feedback on every assignment.', firsthandConfirmed: true, guidelinesAccepted: true };
  const submit = data => route.POST(new Request('http://localhost/api/reviews', { method: 'POST', headers: { 'Content-Type': 'application/json' }, body: JSON.stringify(data) }));
  assert.equal((await submit({ ...payload, finalGrade: '98 percent' })).status, 400);
  const response = await submit({ ...payload, finalGrade: 'B+' });
  assert.equal(response.status, 201);
  const published = await response.json();
  const linked = (await pg.query(`SELECT r.semester, r.section, sc.would_take_again, sc.final_grade FROM student_comments sc JOIN reviews r ON r.id = sc.review_id WHERE r.id = $1`, [published.reviewId])).rows;
  assert.equal(linked[0].semester, 'Fall 2001');
  assert.equal(linked[0].section, null);
  assert.equal(linked[0].final_grade, 'B+');
  assert.ok(!('finalGrade' in published));
  await assert.rejects(pg.query("UPDATE student_comments SET final_grade='A+' WHERE review_id=$1", [published.reviewId]), error => error.code === '23514');
  assert.equal(linked[0].would_take_again, null);
  assert.equal((await submit(payload)).status, 409);
  assert.equal((await pg.query('SELECT count(*) FROM student_comments')).rows[0].count, 2);
  assert.equal((await submit({ ...payload, semester: 'Fall 1999' })).status, 400);
  assert.equal((await submit({ ...payload, courseId: '000000000000000000000099' })).status, 404);

  // One professor's unrelated course must not affect this course's comparison.
  assert.equal((await submit({ ...payload, courseId: otherCourse, courseOverall: 1, instructorOverall: 1 })).status, 201);
  assert.equal((await submit({ ...payload, professorId: otherProfessor, semester: 'Spring 2025', instructorOverall: 3 })).status, 201);
  const queries = loadTs('src/data/queries.ts', {
    '@/data/public-cache': { publicQuery: (_name, fn) => fn },
    'server-only': {}, react: { cache: fn => fn }, '@/data/database': { readDatabase: () => sql },
    '@/data/catalog-search': loadTs('src/data/catalog-search.ts', {}),
    '@/data/format': loadTs('src/data/format.ts', {}),
  });
  const detail = await queries.getCourseDetail(course);
  const quickCatalog = await queries.getQuickSearchCatalog();
  assert.equal(quickCatalog.courses.length, 2);
  assert.equal(quickCatalog.professors.length, 2);
  assert.deepEqual(Object.keys(quickCatalog.courses[0]).sort(), ['code', 'id', 'subject', 'title']);
  assert.deepEqual(Object.keys(quickCatalog.professors[0]).sort(), ['id', 'name', 'title']);
  assert.equal((await queries.searchCatalog('E')).courses.length, 2);
  assert.equal((await queries.getQuickSearchEvidence()).courses.find(row => row[0] === course)[1], 3);
  assert.equal((await queries.getEvaluationsPage('', 1)).total, 3);
  assert.equal((await queries.getEvaluationsPage('Literature', 1)).total, 1);
  const paired = detail.instructors.find(item => item.id === professor);
  assert.equal(paired.instructorOverall, 5);
  assert.equal(paired.reviewCount, 1);
  assert.equal(paired.latestSemester, 'Fall 2001');
  assert.equal(detail.comments.find(item => item.id === 'legacy').semester, null);
  assert.equal(detail.comments.find(item => item.id === 'legacy').finalGrade, null);
  assert.equal(detail.comments.find(item => item.professorId === otherProfessor).finalGrade, null);
  for (const comments of [detail.comments, (await queries.getProfessorDetail(professor)).comments, (await queries.getCommentsPage('', 1)).items]) {
    assert.deepEqual(Array.from(comments, c => c.finalGrade).filter(Boolean), ['B+']);
  }
  assert.equal(detail.comments.find(item => item.professorId === otherProfessor).semester, 'Spring 2025');
  assert.equal((await queries.getCourseProfessors(course)).length, 2);
  assert.equal((await queries.getCoursesPage('ENGL 1010', 1)).items[0].id, course);
  assert.equal((await queries.getCoursesPage('', 1, 'name', 0, 'English')).total, 2);
  assert.equal((await queries.getCoursesPage('ENGL 1010', 1, 'name', 0, 'English')).total, 1);
  assert.equal((await queries.getCoursesPage('ENGL 1010', 1, 'name', 0, 'Biology')).total, 0);
  assert.equal((await queries.getCoursesPage('', 1, 'name', 0, "English' OR 1=1 --")).total, 0);
  assert.equal((await queries.getShareIdentity('course', course)).title, 'ENGL1010');
  assert.equal((await queries.getShareIdentity('professor', professor)).title, 'Brian Zimmerman');
  assert.equal(await queries.getShareIdentity('course', '000000000000000000000099'), null);
  assert.equal(await queries.getShareIdentity('professor', '../invalid'), null);
  assert.equal((await queries.getProfessorsPage('Zimerman', 1)).items[0].id, professor);
  assert.equal((await queries.getCommentsPage('', 1)).total, 4);
  assert.equal((await queries.getCatalogPaths()).length, 4);
  const oldSchemaRows = await pg.query(`SELECT r.semester FROM (SELECT id, professor_id, course_id FROM student_comments) sc
    LEFT JOIN reviews r ON r.id = (to_jsonb(sc)->>'review_id')`);
  assert.ok(oldSchemaRows.rows.every(row => row.semester === null));
  // Multi-page archive keeps fresh submissions first, excludes unpublished rows,
  // and uses deterministic section ordering even after moving the metrics join.
  await pg.query(`INSERT INTO reviews (id, course_id, professor_id, course_code, professor_name,
    semester, section, source, published, legacy_document, source_snapshot)
    SELECT lpad(to_hex(100 + n), 24, '0'), $1, $2, 'ENGL1010', 'Brian Zimmerman',
      'Fall 2025', n, 'legacy_eagleeval', n <> 65, '{}', 'test'
    FROM generate_series(1,65) n`, [course, professor]);
  const archivePages = await Promise.all([1, 2, 3].map(page => queries.getEvaluationsPage('ENGL1010', page)));
  assert.deepEqual(archivePages.map(page => page.total), [66,66,66]);
  const archive = archivePages.flatMap(page => page.items);
  assert.equal(new Set(archive.map(item => item.id)).size, 66);
  assert.ok(archive.slice(0,2).every(item => item.source === 'eagleevals_anonymous'));
  assert.deepEqual(Array.from(archive.slice(2), item => item.section), Array.from({length:64}, (_, i) => i + 1));
  assert.ok(archive.slice(2).every(item => item.metrics.every(metric => metric.value === null)));
  // Written feedback alone also establishes a course/professor relationship.
  // Multiple comments must not multiply the numerical evaluation aggregates.
  const commentOnlyProfessor = '000000000000000000000005';
  await pg.query(`INSERT INTO professors (id, name, legacy_document, source_snapshot)
    VALUES ($1, 'Comment Only Professor', '{}', 'test')`, [commentOnlyProfessor]);
  await pg.query(`INSERT INTO student_comments (id, course_id, professor_id, message, source)
    VALUES ('comment-only-1', $1, $2, 'First fixture comment.', 'legacy_eagleeval'),
      ('comment-only-2', $1, $2, 'Second fixture comment.', 'legacy_eagleeval')`, [course, commentOnlyProfessor]);
  const withCommentOnly = await queries.getCourseDetail(course);
  const instructor = withCommentOnly.instructors.find(p => p.id === commentOnlyProfessor);
  assert.equal(instructor.reviewCount, 0);
  assert.equal(instructor.instructorOverall, null);
  assert.equal(instructor.latestSemester, null);
  assert.equal(withCommentOnly.instructors.find(p => p.id === professor).reviewCount, 65);
  const writtenCourses = (await queries.getProfessorDetail(commentOnlyProfessor)).courses;
  assert.equal(writtenCourses[0].id, course);
  assert.equal(writtenCourses[0].reviewCount, 0);
  // Reapplying migrations preserves the old comment and the new semester link.
  await applyMigrations(sql, path.join(process.cwd(), 'database/migrations'));
  assert.equal((await pg.query("SELECT review_id FROM student_comments WHERE id = 'legacy'")).rows[0].review_id, null);

  // Place a course with no comments before a page of courses with written feedback.
  await pg.query(`INSERT INTO courses (id, code, title, subject, description, legacy_document, source_snapshot)
    SELECT lpad(to_hex(2000+n), 24, '0'), 'TEST' || (1000+n), 'Example ' || n, 'Fixture', 'Fixture course', '{}', 'test'
    FROM generate_series(0,25) n`);
  await pg.query(`INSERT INTO student_comments (id, course_id, professor_id, message, source)
    SELECT 'entry-' || n, lpad(to_hex(2000+n), 24, '0'), $1, 'Written feedback ' || n, 'legacy_eagleeval'
    FROM generate_series(1,25) n`, [otherProfessor]);
  const filtered = await queries.getCoursesPage('', 1, 'name', 0, 'Fixture', true);
  assert.equal(filtered.total, 25);
  assert.equal(filtered.totalPages, 2);
  assert.equal(filtered.items.length, 24);
  assert.equal(filtered.items[0].code, 'TEST1001');
  assert.ok(filtered.items.every(item => item.commentCount === 1 && !item.reviewCount));
  const last = await queries.getCoursesPage('', 2, 'name', 0, 'Fixture', true);
  assert.equal(last.items.length, 1);
  assert.equal(last.items[0].code, 'TEST1025');
  assert.equal((await queries.getCoursesPage('', 1, 'name', 0, 'Fixture')).total, 26);
  assert.equal((await queries.getCoursesPage('TEST 1000', 1, 'rating', 0, 'Fixture', true)).total, 0);
  assert.equal((await queries.getCoursesPage('', 1, 'rating', 4, 'English', true)).total, 1);

  // The directory must filter published text before counting and paging, even
  // when several instructors share a name, or have comments without ratings.
  await pg.query(`INSERT INTO professors (id, name, legacy_document, source_snapshot)
    SELECT lpad(to_hex(3000+n), 24, '0'), CASE WHEN n = 0 THEN 'Fixture Alpha' ELSE 'Fixture Taylor' END, '{}', 'test'
    FROM generate_series(0,25) n`);
  await pg.query(`INSERT INTO student_comments (id, course_id, professor_id, message, source, published)
    SELECT 'feedback-' || n, $1, lpad(to_hex(3000+n), 24, '0'), 'Professor feedback ' || n, 'legacy_eagleeval', n > 0
    FROM generate_series(0,25) n`, [course]);
  await pg.query(`INSERT INTO reviews (id, course_id, professor_id, course_code, professor_name,
    semester, section, source, published, legacy_document, source_snapshot, instructor_overall)
    VALUES (lpad(to_hex(4000), 24, '0'), $1, lpad(to_hex(3000), 24, '0'), 'ENGL1010', 'Fixture Alpha',
      'Fall 2025', 99, 'legacy_eagleeval', true, '{}', 'test', 5)`, [course]);
  const everyone = await queries.getProfessorsPage('Fixture', 1, 'name');
  assert.equal(everyone.total, 26);
  assert.equal(everyone.items[0].instructorOverall, 5);
  const firstPage = await queries.getProfessorsPage('Fixture', 1, 'name', 0, true);
  const secondPage = await queries.getProfessorsPage('Fixture', 2, 'name', 0, true);
  assert.equal(firstPage.total, 25);
  assert.equal(firstPage.totalPages, 2);
  assert.equal(firstPage.items.length, 24);
  assert.equal(secondPage.items.length, 1);
  const writtenProfessors = [...firstPage.items, ...secondPage.items];
  assert.equal(new Set(writtenProfessors.map(item => item.id)).size, 25);
  assert.ok(writtenProfessors.every(item => item.commentCount === 1 && !item.reviewCount));
  assert.equal((await queries.getProfessorsPage('Fixture', 1, 'rating', 4, true)).total, 0);
  assert.equal((await queries.getProfessorsPage('ONeill', 1, 'comments', 0, true)).items[0].id, otherProfessor);
  assert.equal((await queries.getProfessorsPage('', 1, 'comments', 0, true)).items[0].id, otherProfessor);
  assert.equal((await queries.getProfessorsPage('Zimerman', 1, 'course', 0, true)).items[0].id, professor);
});

test('review filtering retains unknown terms and separates class recency from posting recency', () => {
  const comments = [
    { id: 'a', professorId: professor, courseId: course, semester: 'Fall 2001', createdAt: '2026-09-08' },
    { id: 'b', professorId: professor, courseId: course, semester: 'Spring 2025', createdAt: '2025-06-01' },
    { id: 'c', professorId: otherProfessor, courseId: null, semester: null, createdAt: '2026-09-09' },
  ];
  assert.deepEqual(browseReviews(comments, 'course', '', 'term').map(item => item.id), ['b', 'a', 'c']);
  assert.deepEqual(browseReviews(comments, 'course', professor, 'newest').map(item => item.id), ['a', 'b']);
  assert.deepEqual(browseReviews(comments, 'professor', course, 'oldest').map(item => item.id), ['b', 'a']);
  assert.deepEqual(browseReviews(comments, 'professor', 'general', 'newest').map(item => item.id), ['c']);
  assert.equal(comments.length, 3);
});

test('comparison accepts only two or three distinct eligible professors', () => {
  const eligible = ['a', 'b', 'c'];
  assert.deepEqual(comparisonSelection(['a', 'b', ''], eligible).ids, ['a', 'b']);
  assert.deepEqual(comparisonSelection(['a', 'b', 'c'], eligible).ids, eligible);
  for (const ids of [['a'], ['a', 'a'], ['a', 'outside'], ['a', 'b', 'c', 'd']]) assert.ok(comparisonSelection(ids, eligible).error);
});
