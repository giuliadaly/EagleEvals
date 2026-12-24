import assert from 'node:assert/strict';
import { readFileSync } from 'node:fs';
import test from 'node:test';
import vm from 'node:vm';
import ts from 'typescript';
import { createElement } from 'react';
import * as react from 'react';
import { reportHref } from '../src/data/report-validation.ts';
import * as jsxRuntime from 'react/jsx-runtime';
import { renderToStaticMarkup } from 'react-dom/server';

function loadTs(file, dependencies = {}) {
  const source = ts.transpileModule(readFileSync(file, 'utf8'), {
    compilerOptions: { module: ts.ModuleKind.CommonJS, target: ts.ScriptTarget.ES2022, jsx: ts.JsxEmit.ReactJSX },
  }).outputText;
  const compiled = { exports: {} };
  vm.runInNewContext(source, { module: compiled, exports: compiled.exports,
    require(name) {
      if (!(name in dependencies)) throw new Error(`Unexpected import ${name}`);
      return dependencies[name];
    },
  }, { filename: file });
  return compiled.exports;
}

const Link = ({ children, ...props }) => createElement('a', props, children);
const format = loadTs('src/data/format.ts');
const dependencies = {
  'react/jsx-runtime': jsxRuntime,
  'next/link': { default: Link },
  '@/components/icons': { ArrowIcon: () => null, BookIcon: () => null, PersonIcon: () => null, ChevronIcon: () => null },
  '@/data/format': format,
};
const { CourseCard, ProfessorCard } = loadTs('src/components/cards.tsx', {
  ...dependencies, '@/data/review-browsing': {}, '@/data/report-validation': {},
});

const { WrittenReview, RatingRecord } = loadTs('src/components/archive.tsx', {
  ...dependencies, '@/components/page-parts': {}, './archive.module.css': { default: {} },
  '@/data/review-browsing': loadTs('src/data/review-browsing.ts'), '@/data/report-validation': { reportHref },
});

const record = { id: 'example', courseId: 'class', courseCode: 'MATH4426', courseTitle: 'Probability',
  semester: 'Spring 2025', professorId: 'teacher', professorName: 'Fixture Professor' };

test('written archive keeps the full message, both dates, attribution, context, and actions', () => {
  const message = 'Long review. '.repeat(70) + '\nFinal sentence.';
  const comment = { ...record, message, wouldTakeAgain: false, createdAt: '2026-07-04T12:00:00Z',
    contextNote: 'Section changed', sourceUrl: 'https://example.org/original' };
  const html = renderToStaticMarkup(createElement(WrittenReview, { comment }));
  for (const text of [message, 'Taken Spring 2025', 'Posted Jul 4, 2026', 'Would not take again',
    'MATH4426', 'Probability', 'Fixture Professor', 'Section changed', '/professors/teacher',
    '/courses/class', comment.sourceUrl, reportHref('review', comment.id)]) assert.ok(html.includes(text), text);
  assert.doesNotMatch(html, /Final grade/);
  const graded = renderToStaticMarkup(createElement(WrittenReview, { comment: { ...comment, finalGrade: 'P' } }));
  assert.match(graded, /Final grade Pass \(self-reported\)/);
  const unlinked = renderToStaticMarkup(createElement(WrittenReview, {
    comment: { ...comment, professorId: 'rmp:123', courseId: null, courseTitle: null, semester: null, wouldTakeAgain: null },
  }));
  assert.match(unlinked, /Semester not recorded/);
  assert.match(unlinked, /MATH4426/);
  assert.match(unlinked, /comments\?q=Fixture%20Professor/);
  assert.doesNotMatch(unlinked, /Would .*take again|href="\/courses\//);
});

test('ratings archive renders all supplied scores in the HTML, including inside collapsed details', () => {
  const evaluation = { ...record, section: 7, courseOverall: 4.2, instructorOverall: 3,
    submittedAt: '2026-07-04T12:00:00Z', source: 'eagleevals_anonymous',
    metrics: [{ label: 'Organization', value: 3.5 }, { label: 'Attendance', value: null }, { label: 'Weekly effort', value: 5 }] };
  const html = renderToStaticMarkup(createElement(RatingRecord, { evaluation }));
  for (const text of ['MATH4426', 'Probability', 'Spring 2025 · Section 7', 'Fixture Professor',
    'New anonymous review', 'Jul 4, 2026', '/courses/class', '/professors/teacher', '/review?course=class&amp;professor=teacher'])
    assert.ok(html.includes(text), text);
  assert.match(html, /Course<\/span>.*4\.2.*Instructor<\/span>.*3\.0.*<details.*Organization.*3\.5 \/ 5.*Weekly effort.*5\.0 \/ 5.*<\/details>/);
  assert.doesNotMatch(html, /Attendance/);
  const missing = renderToStaticMarkup(createElement(RatingRecord, {
    evaluation: { ...evaluation, source: 'legacy_eagleeval', submittedAt: null, section: null, courseOverall: null, metrics: [] },
  }));
  assert.match(missing, /No rating.*Instructor.*3\.0.*No detailed ratings were provided.*Historical evaluation/);
  assert.doesNotMatch(missing, /Section |<details/);
});

test('catalog cards distinguish numerical records, written feedback and true unrated states', () => {
  const baseCourse = { id: 'course', code: 'MATH4426', title: 'Fixture course', subject: 'Mathematics', reviewCount: 22,
    commentCount: 14, courseOverall: 4.1, instructorOverall: 3.9 };
  const baseProfessor = { id: 'professor', name: 'Fixture Professor', titles: [], reviewCount: 22,
    commentCount: 14, instructorOverall: 4.1, courseOverall: 3.9 };
  for (const [Card, prop, base] of [[CourseCard, 'course', baseCourse], [ProfessorCard, 'professor', baseProfessor]]) {
    const render = updates => renderToStaticMarkup(createElement(Card, { [prop]: { ...base, ...updates } }));
    const withComments = render({});
    assert.ok(withComments.includes(prop === 'professor' ? 'Instructor rating' : 'Course rating'));
    assert.match(withComments, /<strong>4\.1<\/strong> \/ 5/);
    assert.match(withComments, /22 numerical evaluations/);
    assert.match(withComments, /14 written reviews/);
    assert.doesNotMatch(withComments, /22 (?:written )?reviews|Ratings only/);
    const ratingsOnly = render({ commentCount: 0 });
    assert.match(ratingsOnly, /Ratings only · no comments/);
    assert.doesNotMatch(ratingsOnly, /No written reviews yet/);
    const unanswered = render({ commentCount: 0, courseOverall: null, instructorOverall: null });
    assert.match(unanswered, /22 numerical evaluations/);
    assert.match(unanswered, /No written comments/);
    assert.match(unanswered, /No rating/);
    assert.doesNotMatch(unanswered, /Ratings only/);
    const unrated = render({ commentCount: 0, reviewCount: 0, courseOverall: null, instructorOverall: null });
    assert.match(unrated, /No written reviews yet/);
    assert.match(unrated, /No rating/);
    assert.doesNotMatch(unrated, /Ratings only/);
  }
});

test('professor and course filters keep distinct search targets and sort choices', () => {
  const { DirectoryFilters } = loadTs('src/components/directory-filters.tsx', {
    ...dependencies, 'next/form': { default: 'form' }, './directory.module.css': { default: {} },
    '@/components/icons': { SearchIcon: () => null },
  });
  const render = (directory, sort) => renderToStaticMarkup(createElement(DirectoryFilters, {
    directory, query: 'Sample', subject: 'English', sort, min: 4, writtenOnly: true, count: '1 result',
  }));
  const professors = render('professors', 'comments');
  assert.match(professors, /action="\/professors"/);
  assert.match(professors, /Professor name/);
  assert.match(professors, /value="comments" selected="">Most written reviews/);
  assert.match(professors, /value="course">Highest course rating/);
  assert.match(professors, /value="rating">Highest instructor rating/);
  assert.doesNotMatch(professors, /name="subject"/);
  const courses = render('courses', 'instructor');
  assert.match(courses, /action="\/courses"/);
  assert.match(courses, /name="subject" value="English"/);
  assert.match(courses, /value="instructor" selected="">Highest instructor rating/);
  assert.doesNotMatch(courses, /value="comments"/);
  for (const markup of [professors, courses]) {
    assert.match(markup, /name="written"[^>]*checked=""[^>]*value="1"/);
    assert.match(markup, /value="4" selected="">4.0 and above/);
  }
});

test('detail evidence explains score basis without treating every record as an answered rating', () => {
  const { DetailRatingEvidence } = loadTs('src/components/detail-page.tsx', {
    ...dependencies, './detail-page.module.css': { default: {} }, './detail-reviews': {},
  });
  const render = hasOverallRating => renderToStaticMarkup(createElement(DetailRatingEvidence, {
    evaluationCount: 20, writtenCount: 0, hasOverallRating,
  }));
  assert.match(render(true), /20 numerical evaluations/);
  assert.match(render(true), /Ratings only · no comments/);
  assert.match(render(true), /Scores average answered numerical ratings/);
  assert.match(render(true), /Written reviews are counted separately/);
  assert.doesNotMatch(render(true), /From 20/);
  assert.match(render(false), /No written comments/);
  assert.doesNotMatch(render(false), /Ratings only/);
  assert.equal(format.formatEvaluationCount(1), '1 numerical evaluation');
  assert.equal(format.formatWrittenReviewCount(1), '1 written review');
});

test('course and professor pages keep full reviews, attribution, terms and actions at every list size', () => {
  const components = { ...dependencies, react, './detail-page.module.css': { default: {} },
    '@/data/review-browsing': loadTs('src/data/review-browsing.ts'), '@/data/report-validation': { reportHref } };
  const { DetailReviews } = loadTs('src/components/detail-reviews.tsx', {
    ...components, '@/components/detail-review': loadTs('src/components/detail-review.tsx', components),
  });
  const examples = Array.from({length: 7}, (_, i) => ({
    id: 'comment-' + i, finalGrade: i === 6 ? 'B-' : null, message: 'Full text '.repeat(120) + 'last line ' + i, professorId: 'abc', professorName: 'Professor Example',
    courseId: 'def', courseCode: 'MATH4426', courseTitle: 'Probability', semester: i ? 'Fall 2025' : null,
    createdAt: '2026-04-19', wouldTakeAgain: Boolean(i), sourceUrl: 'https://example.org/reviews/' + i, contextNote: 'Context ' + i,
  }));
  for (const context of ['course', 'professor']) {
    const render = count => renderToStaticMarkup(createElement(DetailReviews, {
      context, comments: examples.slice(0, count), reviewHref: '/review?test=1',
      archiveHref: '/comments?q=test', instructors: [{id:'abc', name:'Professor Example'}],
    }));
    assert.doesNotMatch(render(0), /<select|type="search"/);
    assert.match(render(0), /No written reviews yet/);
    assert.match(render(1), /1 written review</);
    assert.match(render(2), /Search these reviews/);
    assert.doesNotMatch(render(2), /<details[^>]+open=/);
    const markup = render(7);
    assert.match(markup, /<details[^>]+open=/);
    assert.match(markup, /Read 2 more reviews/);
    assert.match(markup, /Posted Apr 19, 2026/);
    assert.match(markup, /Taken Fall 2025/);
    assert.equal(markup.match(/Final grade B- \(self-reported\)/g)?.length, 1);
    assert.doesNotMatch(render(1), /Final grade/);
    assert.match(markup, /Semester not recorded/);
    assert.match(markup, /Would take again/);
    assert.match(markup, /Would not take again/);
    assert.match(markup, /Browse the review archive/);
    assert.match(markup, /Write a review/);
    assert.ok(markup.includes(context === 'course' ? '/professors/abc' : '/courses/def'));
    for (const comment of examples) {
      assert.equal(markup.split(comment.message).length, 2, 'one full copy, including expanded reviews');
      assert.ok(markup.includes(comment.contextNote));
      assert.ok(markup.includes(comment.sourceUrl));
      assert.ok(markup.includes(reportHref('review', comment.id)));
    }
  }
});

test('comparison uses the same numerical and written distinctions for each selected pairing', async () => {
  const fixture = {
    course: { id: 'course', code: 'MATH4426', title: 'Fixture course' },
    instructors: [
      { id: 'a', name: 'Ratings Only', reviewCount: 20, courseOverall: 4.1, instructorOverall: 4.2, latestSemester: 'Fall 2025' },
      { id: 'b', name: 'Missing Answers', reviewCount: 1, courseOverall: null, instructorOverall: null, latestSemester: 'Spring 2025' },
    ],
    comments: [],
  };
  const { default: ComparePage } = loadTs('src/app/courses/[id]/compare/page.tsx', {
    ...dependencies, 'next/navigation': { notFound() { throw new Error('Unexpected missing course'); } },
    '@/components/detail-review': { DetailReview: () => null }, '@/components/page-parts': { Breadcrumbs: () => null },
    '@/components/site-header': { SiteHeader: () => null }, '@/components/site-footer': { SiteFooter: () => null },
    '@/data/queries': { getCourseDetail: async () => fixture },
    '@/data/comparison': loadTs('src/data/comparison.ts'), './page.module.css': { default: {} },
  });
  const page = await ComparePage({ params: Promise.resolve({ id: 'course' }), searchParams: Promise.resolve({ professor: ['a', 'b'] }) });
  const markup = renderToStaticMarkup(page);
  assert.match(markup, /<th scope="row">Numerical evaluations<\/th><td>20<\/td><td>1<\/td>/);
  assert.match(markup, /average answered numerical ratings/);
  assert.match(markup, /Written reviews are counted separately/);
  assert.match(markup, /Ratings only · no comments for this pairing/);
  assert.match(markup, /No written comments for this pairing/);
  assert.doesNotMatch(markup, /0 reviews|From 20/);
});
