import "server-only";

import { cache } from "react";
import { publicQuery } from "@/data/public-cache";
import { readDatabase } from "@/data/database";
import { catalogMatch, catalogSearchSql, normalizeCatalogQuery } from "@/data/catalog-search";
import { cleanTitle, semesterSortValue } from "@/data/format";
import type { QuickEvidence, QuickResults } from "@/data/quick-search";
import type {
  CourseDetail,
  CourseSummary,
  EvaluationRecord,
  InstructorCourseRow,
  MetricValue,
  PaginatedResult,
  ProfessorCourseRow,
  ProfessorDetail,
  ProfessorEvaluationRow,
  ProfessorSummary,
  ReviewSelection,
  SearchResults,
  SemesterSummary,
  SiteStats,
  StudentComment,
} from "@/data/types";

const PAGE_SIZE = 24;
const EVALUATION_PAGE_SIZE = 30;

type DbRow = Record<string, unknown>;

function asNumber(value: unknown): number | null {
  if (value === null || value === undefined || value === "") return null;
  const parsed = Number(value);
  return Number.isFinite(parsed) ? parsed : null;
}

function asCount(value: unknown): number {
  return asNumber(value) ?? 0;
}

function asStringArray(value: unknown): string[] {
  return Array.isArray(value)
    ? value.filter((item): item is string => typeof item === "string" && item.length > 0)
    : [];
}

function mapCourse(row: DbRow): CourseSummary {
  return {
    id: String(row.id),
    code: String(row.code),
    catalogSource: row.catalog_source === "historical_archive" ? "historical_archive" : "legacy_eagleeval",
    catalogEvidence: typeof row.catalog_evidence === "object" && row.catalog_evidence && "sources" in row.catalog_evidence && Array.isArray(row.catalog_evidence.sources)
      ? row.catalog_evidence.sources.flatMap((source: unknown) => {
        if (!source || typeof source !== "object" || !("url" in source) || typeof source.url !== "string") return [];
        try { const url = new URL(source.url); if (url.protocol !== "https:" || !/(^|\.)bc\.edu$/.test(url.hostname)) return []; }
        catch { return []; }
        return [{ url: source.url, label: "year" in source && typeof source.year === "string" ? `Boston College ${source.year} catalog` : "Boston College course reference" }];
      }) : [],
    title: String(row.title),
    subject: String(row.subject),
    college: row.college ? String(row.college) : null,
    description: String(row.description ?? ""),
    reviewCount: asCount(row.review_count),
    courseOverall: asNumber(row.course_overall),
    instructorOverall: asNumber(row.instructor_overall),
    commentCount: asCount(row.comment_count),
  };
}

function mapProfessor(row: DbRow): ProfessorSummary {
  return {
    id: String(row.id),
    name: String(row.name),
    catalogSource: row.catalog_source === "external_rmp" ? "external_rmp" : "legacy_eagleeval",
    titles: asStringArray(row.titles),
    education: asStringArray(row.education),
    phone: row.phone ? String(row.phone) : null,
    email: row.email ? String(row.email) : null,
    office: row.office ? String(row.office) : null,
    photoUrl: row.photo_url ? String(row.photo_url) : null,
    reviewCount: asCount(row.review_count),
    courseOverall: asNumber(row.course_overall),
    instructorOverall: asNumber(row.instructor_overall),
    commentCount: asCount(row.comment_count),
  };
}

function normalizeQuery(query: string): string {
  return query.replace(/[\\%_]+/g, " ").replace(/\s+/g, " ").trim().slice(0, 80);
}

function normalizePage(page: number): number {
  return Number.isFinite(page) && page > 0 ? Math.floor(page) : 1;
}

const readSiteStats = async (): Promise<SiteStats> => {
  const sql = readDatabase('stats');
  const rows = (await sql`
    SELECT
      (SELECT count(*)::integer FROM courses) AS courses,
      (SELECT count(*)::integer FROM professor_summaries) AS professors,
      (SELECT count(*)::integer FROM public_rating_records WHERE published) AS reviews,
      (SELECT count(*)::integer FROM public_written_reviews) AS comments
  `) as DbRow[];
  const row = rows[0] ?? {};
  return {
    courses: asCount(row.courses),
    professors: asCount(row.professors),
    reviews: asCount(row.reviews),
    comments: asCount(row.comments),
  };
};

const readFeaturedCourses = async (): Promise<CourseSummary[]> => {
  const sql = readDatabase('featured-courses');
  const rows = (await sql`
    SELECT * FROM course_summaries
    WHERE comment_count > 0
    ORDER BY comment_count DESC, review_count DESC, code ASC
    LIMIT 4
  `) as DbRow[];
  return rows.map(mapCourse);
};

const readFeaturedProfessors = async (): Promise<ProfessorSummary[]> => {
  const sql = readDatabase('featured-professors');
  const rows = (await sql`
    SELECT * FROM professor_summaries
    WHERE comment_count > 0
    ORDER BY comment_count DESC, review_count DESC, name ASC
    LIMIT 4
  `) as DbRow[];
  return rows.map(mapProfessor);
};

async function readQuickSearchCatalog(): Promise<QuickResults> {
  const sql = readDatabase('catalog-v2');
  // Only public suggestion fields: no review text, contact details, or legacy documents.
  const [courses, professors] = await Promise.all([
    sql`SELECT id, code, title, subject FROM courses ORDER BY code, id`,
    sql`SELECT id, name, titles, search_names FROM professor_summaries ORDER BY name, id`,
  ]) as [DbRow[], DbRow[]];
  return {
    courses: courses.map(row => ({ id: String(row.id), code: String(row.code), title: String(row.title), subject: String(row.subject) })),
    professors: professors.map(row => {
      const aliases = asStringArray(row.search_names).filter(name => name !== String(row.name));
      return { id: String(row.id), name: String(row.name), ...(aliases.length ? { aliases } : {}), title: cleanTitle(asStringArray(row.titles)[0]) };
    }),
  };
}

async function readShareIdentity(kind: "course" | "professor", id: string): Promise<{ title: string; subtitle: string } | null> {
  if (!/^[a-f0-9]{24}$/i.test(id)) return null;
  const sql = readDatabase('share-identity');
  if (kind === "course") {
    const rows = await sql`SELECT code, title FROM courses WHERE id = ${id} LIMIT 1` as DbRow[];
    return rows[0] ? { title: String(rows[0].code), subtitle: String(rows[0].title) } : null;
  }
  const rows = await sql`SELECT name FROM professors WHERE id = ${id} LIMIT 1` as DbRow[];
  return rows[0] ? { title: String(rows[0].name), subtitle: "Advice from students who took the class." } : null;
}

async function readSearchCatalog(rawQuery: string, limit = 12): Promise<SearchResults> {
  const query = normalizeCatalogQuery(rawQuery);
  if (!query) return { courses: [], professors: [] };
  const parameters = [query, query.replace(/ /g, ""), Math.max(1, Math.min(Math.floor(limit), 30))];
  const sql = readDatabase('search');
  const [courseRows, professorRows] = await Promise.all([
    sql.query(catalogSearchSql("course"), parameters),
    sql.query(catalogSearchSql("professor"), parameters),
  ]);
  return { courses: (courseRows as DbRow[]).map(mapCourse), professors: (professorRows as DbRow[]).map(mapProfessor) };
}

async function readCoursesPage(rawQuery: string, rawPage: number, rawSort = "evidence", rawMinRating = 0, rawSubject = "", writtenOnly = false): Promise<PaginatedResult<CourseSummary>> {
  const query = normalizeCatalogQuery(rawQuery);
  const page = normalizePage(rawPage);
  const offset = (page - 1) * PAGE_SIZE;
  const sql = readDatabase('courses');
  const sort = ["rating", "instructor", "name"].includes(rawSort) ? rawSort : "evidence";
  const minRating = [4, 4.5].includes(rawMinRating) ? rawMinRating : 0;
  const compact = query.replace(/ /g, "");
  const subject = rawSubject.trim().slice(0, 100);
  const order = sort === "rating"
    ? "ORDER BY course_overall DESC NULLS LAST, review_count DESC, code ASC"
    : sort === "instructor"
      ? "ORDER BY instructor_overall DESC NULLS LAST, review_count DESC, code ASC"
      : sort === "name"
        ? "ORDER BY code ASC"
        : "ORDER BY review_count DESC, code ASC";
  const where = `WHERE ($1 = '' OR ${catalogMatch('course')})
    AND ($3::numeric = 0 OR course_overall >= $3::numeric)
    AND ($4 = '' OR subject = $4)
    AND (NOT $5::boolean OR comment_count > 0)`;
  const parameters = [query, compact, minRating, subject, writtenOnly];
  const [rows, countRows] = (await Promise.all([
    sql.query(`SELECT * FROM course_summaries ${where} ${order}, id ASC LIMIT $6 OFFSET $7`,
      [...parameters, PAGE_SIZE, offset]),
    sql.query(`SELECT count(*)::integer AS total FROM course_summaries ${where}`, parameters),
  ])) as [DbRow[], DbRow[]];

  const total = asCount(countRows[0]?.total);
  return { items: rows.map(mapCourse), page, pageSize: PAGE_SIZE, total, totalPages: Math.max(1, Math.ceil(total / PAGE_SIZE)), query };
}

async function readProfessorsPage(rawQuery: string, rawPage: number, rawSort = "evidence", rawMinRating = 0, writtenOnly = false): Promise<PaginatedResult<ProfessorSummary>> {
  const query = normalizeCatalogQuery(rawQuery);
  const page = normalizePage(rawPage);
  const offset = (page - 1) * PAGE_SIZE;
  const sql = readDatabase('professors');
  const sort = ["rating", "course", "comments", "name"].includes(rawSort) ? rawSort : "evidence";
  const minRating = [4, 4.5].includes(rawMinRating) ? rawMinRating : 0;
  const compact = query.replace(/ /g, "");
  const order = sort === "rating"
    ? "ORDER BY instructor_overall DESC NULLS LAST, review_count DESC, name ASC"
    : sort === "course"
      ? "ORDER BY course_overall DESC NULLS LAST, review_count DESC, name ASC"
      : sort === "comments"
        ? "ORDER BY comment_count DESC, review_count DESC, name ASC"
      : sort === "name"
        ? "ORDER BY name ASC"
        : "ORDER BY review_count DESC, name ASC";
  const where = `WHERE ($1 = '' OR ${catalogMatch('professor')})
    AND ($3::numeric = 0 OR instructor_overall >= $3::numeric)
    AND (NOT $4::boolean OR comment_count > 0)`;
  const parameters = [query, compact, minRating, writtenOnly];
  const [rows, countRows] = (await Promise.all([
    sql.query(`SELECT * FROM professor_summaries ${where} ${order}, id ASC LIMIT $5 OFFSET $6`,
      [...parameters, PAGE_SIZE, offset]),
    sql.query(`SELECT count(*)::integer AS total FROM professor_summaries ${where}`, parameters),
  ])) as [DbRow[], DbRow[]];

  const total = asCount(countRows[0]?.total);
  return { items: rows.map(mapProfessor), page, pageSize: PAGE_SIZE, total, totalPages: Math.max(1, Math.ceil(total / PAGE_SIZE)), query };
}

// External source IDs remain namespaced, including profiles not yet linked to
// the native professor catalog. Their reviews still belong in the public archive.
function mapComment(row: DbRow): StudentComment {
  return {
    id: String(row.id),
    message: String(row.message),
    finalGrade: row.final_grade == null ? null : String(row.final_grade),
    wouldTakeAgain: row.would_take_again == null ? null : Boolean(row.would_take_again),
    createdAt: new Date(String(row.created_at)).toISOString(),
    semester: row.review_semester ? String(row.review_semester) : null,
    professorId: row.professor_id ? String(row.professor_id) : `rmp:${row.source_professor_id}`,
    professorName: String(row.professor_name),
    courseId: row.course_id ? String(row.course_id) : null,
    courseCode: row.course_code ? String(row.course_code) : null,
    courseTitle: row.course_title ? String(row.course_title) : null,
    source: String(row.source ?? "legacy_eagleeval"),
    ...(row.source_url ? { sourceUrl: String(row.source_url) } : {}),
    contextNote: row.context_note ? String(row.context_note) : null,
  };
}

function mapEvaluation(row: DbRow): EvaluationRecord {
  return {
    id: String(row.id),
    semester: String(row.semester),
    section: asNumber(row.section),
    sectionCode: row.section_code == null ? null : String(row.section_code),
    courseOverall: asNumber(row.course_overall),
    instructorOverall: asNumber(row.instructor_overall),
    courseId: row.course_id ? String(row.course_id) : null,
    courseCode: String(row.course_code),
    courseTitle: row.course_title ? String(row.course_title) : null,
    professorId: row.professor_id ? String(row.professor_id) : null,
    professorName: String(row.professor_name),
    source: String(row.source ?? "legacy_eagleeval"),
    submittedAt: row.submitted_at ? new Date(String(row.submitted_at)).toISOString() : null,
    metrics: [
      { label: "Organization", value: asNumber(row.course_well_organized) },
      { label: "Challenge", value: asNumber(row.course_intellectually_challenging) },
      { label: "Attendance", value: asNumber(row.attendance_necessary) },
      { label: "Assignments", value: asNumber(row.assignments_helpful) },
      { label: "Prepared", value: asNumber(row.instructor_prepared) },
      { label: "Clear explanations", value: asNumber(row.instructor_clear_explanations) },
      { label: "Available for help", value: asNumber(row.available_for_help_outside_class) },
      { label: "Stimulated interest", value: asNumber(row.stimulated_interest) },
      { label: "Weekly effort", value: asNumber(row.effort_average_hours_weekly), description: "1 is very light; 5 is very heavy" },
    ],
  };
}

const evaluationSelect = `
  SELECT r.id, r.semester, r.section, r.section_code,
    r.course_overall, r.instructor_overall, r.course_id, r.course_code,
    c.title AS course_title, r.professor_id, r.professor_name,
    r.source, r.submitted_at,
    m.attendance_necessary, m.available_for_help_outside_class,
    m.course_intellectually_challenging, m.course_well_organized,
    m.instructor_clear_explanations, m.instructor_prepared,
    m.stimulated_interest, m.assignments_helpful,
    m.effort_average_hours_weekly
  FROM public_rating_records r
  LEFT JOIN courses c ON c.id = r.course_id
  LEFT JOIN review_metrics m ON m.review_id = r.id
`;

async function readEvaluationsPage(rawQuery: string, rawPage: number): Promise<PaginatedResult<EvaluationRecord>> {
  const query = normalizeQuery(rawQuery);
  const page = normalizePage(rawPage);
  const offset = (page - 1) * EVALUATION_PAGE_SIZE;
  const sql = readDatabase('evaluations');
  const order = `
    ORDER BY
      CASE WHEN r.source = 'eagleevals_anonymous' THEN 0 ELSE 1 END,
      r.submitted_at DESC NULLS LAST,
      NULLIF(substring(r.semester from '([0-9]{4})'), '')::integer DESC NULLS LAST,
      CASE
        WHEN r.semester ILIKE 'Fall%' THEN 3
        WHEN r.semester ILIKE 'Summer%' THEN 2
        WHEN r.semester ILIKE 'Spring%' THEN 1
        ELSE 0
      END DESC,
      r.course_code ASC,
      r.section ASC,
      r.id ASC
  `;
  const pattern = `%${query}%`;
  const where = query ? `r.published AND (
    r.course_code ILIKE $1 OR c.title ILIKE $1 OR
    r.professor_name ILIKE $1 OR r.semester ILIKE $1
  )` : 'r.published';
  const parameters = query ? [pattern, EVALUATION_PAGE_SIZE, offset] : [EVALUATION_PAGE_SIZE, offset];
  const [rows, total] = await Promise.all([
    sql.query(`WITH page AS MATERIALIZED (
      SELECT r.id, r.semester, r.section, r.section_code, r.course_overall,
        r.instructor_overall, r.course_id, r.course_code, r.professor_id,
        r.professor_name, r.source, r.submitted_at FROM public_rating_records r
      ${query ? 'LEFT JOIN courses c ON c.id = r.course_id' : ''}
      WHERE ${where} ${order}
      LIMIT $${query ? 2 : 1} OFFSET $${query ? 3 : 2}
    ) ${evaluationSelect.replace('FROM public_rating_records r', 'FROM page r')} ${order}`, parameters) as Promise<DbRow[]>,
    getEvaluationCount(query),
  ]);
  return {
    items: rows.map(mapEvaluation),
    page,
    pageSize: EVALUATION_PAGE_SIZE,
    total,
    totalPages: Math.max(1, Math.ceil(total / EVALUATION_PAGE_SIZE)),
    query,
  };
}

async function readCommentsPage(rawQuery: string, rawPage: number): Promise<PaginatedResult<StudentComment>> {
  const query = normalizeQuery(rawQuery);
  const page = normalizePage(rawPage);
  const offset = (page - 1) * EVALUATION_PAGE_SIZE;
  const sql = readDatabase('comments');
  const select = `
    SELECT sc.id, sc.message, sc.would_take_again, sc.final_grade, sc.created_at, sc.source, sc.review_semester,
      sc.professor_id, sc.professor_name, sc.course_id, sc.course_code, sc.course_title,
      sc.source_url, sc.source_professor_id, sc.context_note
    FROM public_written_reviews sc
  `;
  let rows: DbRow[];
  let countRows: DbRow[];

  if (query) {
    const pattern = `%${query}%`;
    [rows, countRows] = (await Promise.all([
      sql.query(`${select}
        WHERE sc.published AND (
          sc.message ILIKE $1 OR sc.professor_name ILIKE $1 OR
          sc.course_code ILIKE $1 OR sc.course_title ILIKE $1
        )
        ORDER BY sc.created_at DESC, sc.id DESC
        LIMIT $2 OFFSET $3`, [pattern, EVALUATION_PAGE_SIZE, offset]),
      sql.query(`SELECT count(*)::integer AS total
        FROM public_written_reviews sc
        WHERE sc.published AND (
          sc.message ILIKE $1 OR sc.professor_name ILIKE $1 OR
          sc.course_code ILIKE $1 OR sc.course_title ILIKE $1
        )`, [pattern]),
    ])) as [DbRow[], DbRow[]];
  } else {
    [rows, countRows] = (await Promise.all([
      sql.query(`${select} WHERE sc.published ORDER BY sc.created_at DESC, sc.id DESC LIMIT $1 OFFSET $2`, [EVALUATION_PAGE_SIZE, offset]),
      sql`SELECT count(*)::integer AS total FROM public_written_reviews`,
    ])) as [DbRow[], DbRow[]];
  }

  const total = asCount(countRows[0]?.total);
  return {
    items: rows.map(mapComment),
    page,
    pageSize: EVALUATION_PAGE_SIZE,
    total,
    totalPages: Math.max(1, Math.ceil(total / EVALUATION_PAGE_SIZE)),
    query,
  };
}

async function readReviewSelections(courseId?: string, professorId?: string): Promise<{ course: ReviewSelection | null; professor: ReviewSelection | null }> {
  const validCourseId = courseId && /^[0-9a-f]{24}$/.test(courseId) ? courseId : null;
  const validProfessorId = professorId && /^[0-9a-f]{24}$/.test(professorId) ? professorId : null;
  if (!validCourseId && !validProfessorId) return { course: null, professor: null };
  const sql = readDatabase('review-selections');
  const [courseRows, professorRows] = (await Promise.all([
    validCourseId ? sql`SELECT id, code, title FROM courses WHERE id = ${validCourseId} LIMIT 1` : Promise.resolve([]),
    validProfessorId ? sql`SELECT p.id,p.name,p.titles FROM professors requested LEFT JOIN professor_aliases a ON a.alias_id=requested.id JOIN professors p ON p.id=COALESCE(a.canonical_id,requested.id) WHERE requested.id=${validProfessorId} LIMIT 1` : Promise.resolve([]),
  ])) as [DbRow[], DbRow[]];

  return {
    course: courseRows[0]
      ? { id: String(courseRows[0].id), primary: String(courseRows[0].code), secondary: String(courseRows[0].title) }
      : null,
    professor: professorRows[0]
      ? { id: String(professorRows[0].id), primary: String(professorRows[0].name), secondary: asStringArray(professorRows[0].titles)[0] ?? "Boston College faculty" }
      : null,
  };
}

const readCourseDetail = async (id: string): Promise<CourseDetail | null> => {
  if (!/^[0-9a-f]{24}$/.test(id)) return null;
  const sql = readDatabase('course-detail');
  const [courseRows, metricRows, instructorRows, commentRows, semesterRows] = (await Promise.all([
    sql`SELECT * FROM course_summaries WHERE id = ${id} LIMIT 1`,
    sql`
      SELECT
        avg(m.course_well_organized) AS organized,
        avg(m.course_intellectually_challenging) AS challenging,
        avg(m.attendance_necessary) AS attendance,
        avg(m.assignments_helpful) AS assignments,
        avg(m.effort_average_hours_weekly) AS effort,
        count(m.effort_average_hours_weekly)::integer AS effort_count
      FROM public_rating_records r
      JOIN review_metrics m ON m.review_id = r.id
      WHERE r.published AND r.course_id = ${id}
    `,
    sql`
      WITH known_instructors AS (
        SELECT professor_id FROM public_rating_records WHERE published AND course_id = ${id} AND professor_id IS NOT NULL
        UNION SELECT professor_id FROM public_written_reviews WHERE course_id = ${id} AND professor_id IS NOT NULL
      )
      SELECT p.id, p.name, p.titles, count(r.id)::integer AS review_count,
        avg(r.course_overall) AS course_overall,
        avg(r.instructor_overall) AS instructor_overall, array_agg(DISTINCT r.semester) AS semesters
      FROM known_instructors k
      JOIN professors p ON p.id = k.professor_id
      LEFT JOIN public_rating_records r ON r.professor_id = p.id AND r.published AND r.course_id = ${id}
      GROUP BY p.id, p.name, p.titles
      ORDER BY review_count DESC, p.name ASC
    `,
    sql`
      SELECT sc.id, sc.message, sc.would_take_again, sc.final_grade, sc.created_at, sc.source, sc.review_semester,
        sc.professor_id, sc.professor_name, sc.course_id, sc.course_code, sc.course_title,
        sc.source_url, sc.source_professor_id, sc.context_note
      FROM public_written_reviews sc
      WHERE sc.course_id = ${id}
      ORDER BY sc.created_at DESC, sc.id DESC
    `,
    sql`
      SELECT semester, count(*)::integer AS review_count,
        avg(course_overall) AS course_overall,
        avg(instructor_overall) AS instructor_overall
      FROM public_rating_records
      WHERE published AND course_id = ${id}
      GROUP BY semester
    `,
  ])) as [DbRow[], DbRow[], DbRow[], DbRow[], DbRow[]];

  if (!courseRows[0]) return null;
  const metric = metricRows[0] ?? {};
  const metrics: MetricValue[] = [
    { label: "Organization", value: asNumber(metric.organized), description: "How well the course was organized" },
    { label: "Challenge", value: asNumber(metric.challenging), description: "How intellectually challenging students found it" },
    { label: "Attendance", value: asNumber(metric.attendance), description: "How necessary attendance was" },
    { label: "Assignments", value: asNumber(metric.assignments), description: "How helpful assignments were" },
    { label: "Weekly effort", value: asNumber(metric.effort), sampleCount: asCount(metric.effort_count), description: "1 is very light; 5 is very heavy" },
  ];

  const instructors: InstructorCourseRow[] = instructorRows.map((row) => ({
    latestSemester: asStringArray(row.semesters).sort((a, b) => semesterSortValue(b) - semesterSortValue(a))[0] ?? null,
    id: String(row.id),
    name: String(row.name),
    titles: asStringArray(row.titles),
    reviewCount: asCount(row.review_count),
    courseOverall: asNumber(row.course_overall),
    instructorOverall: asNumber(row.instructor_overall),
  }));
  const semesters: SemesterSummary[] = semesterRows
    .map((row) => ({ semester: String(row.semester), reviewCount: asCount(row.review_count), courseOverall: asNumber(row.course_overall), instructorOverall: asNumber(row.instructor_overall) }))
    .sort((a, b) => semesterSortValue(b.semester) - semesterSortValue(a.semester));

  return {
    course: mapCourse(courseRows[0]),
    metrics,
    instructors,
    comments: commentRows.map(mapComment),
    semesters,
  };
};

const readProfessorDetail = async (id: string): Promise<ProfessorDetail | null> => {
  if (!/^[0-9a-f]{24}$/.test(id)) return null;
  const sql = readDatabase('professor-detail');
  const identity = await sql`SELECT COALESCE(a.canonical_id,p.id) AS id FROM professors p LEFT JOIN professor_aliases a ON a.alias_id=p.id WHERE p.id=${id}`;
  if (!identity[0]) return null;
  id = String(identity[0].id);
  const [professorRows, metricRows, courseRows, commentRows, evaluationRows] = (await Promise.all([
    sql`SELECT * FROM professor_summaries WHERE id = ${id} LIMIT 1`,
    sql`
      SELECT
        avg(m.attendance_necessary) AS attendance,
        count(m.attendance_necessary)::integer AS attendance_count,
        avg(m.available_for_help_outside_class) AS available,
        count(m.available_for_help_outside_class)::integer AS available_count,
        avg(m.course_intellectually_challenging) AS challenging,
        count(m.course_intellectually_challenging)::integer AS challenging_count,
        avg(m.course_well_organized) AS organized,
        count(m.course_well_organized)::integer AS organized_count,
        avg(m.instructor_prepared) AS prepared,
        count(m.instructor_prepared)::integer AS prepared_count,
        avg(m.instructor_clear_explanations) AS clear_explanations,
        count(m.instructor_clear_explanations)::integer AS clear_explanations_count,
        avg(m.stimulated_interest) AS stimulated_interest,
        count(m.stimulated_interest)::integer AS stimulated_interest_count,
        avg(m.assignments_helpful) AS assignments,
        count(m.assignments_helpful)::integer AS assignments_count,
        avg(m.effort_average_hours_weekly) AS effort,
        count(m.effort_average_hours_weekly)::integer AS effort_count
      FROM public_rating_records r
      JOIN review_metrics m ON m.review_id = r.id
      WHERE r.published AND r.professor_id = ${id}
    `,
    sql`
      WITH known_courses AS (
        SELECT course_id FROM public_rating_records WHERE published AND professor_id = ${id} AND course_id IS NOT NULL
        UNION SELECT course_id FROM public_written_reviews WHERE professor_id = ${id} AND course_id IS NOT NULL
      )
      SELECT c.id, c.code, c.title, c.subject, count(r.id)::integer AS review_count,
        avg(r.course_overall) AS course_overall,
        avg(r.instructor_overall) AS instructor_overall
      FROM known_courses k
      JOIN courses c ON c.id = k.course_id
      LEFT JOIN public_rating_records r ON r.course_id = c.id AND r.published AND r.professor_id = ${id}
      GROUP BY c.id, c.code, c.title, c.subject
      ORDER BY review_count DESC, c.code ASC
    `,
    sql`
      SELECT sc.id, sc.message, sc.would_take_again, sc.final_grade, sc.created_at, sc.source, sc.review_semester,
        sc.professor_id, sc.professor_name, sc.course_id, sc.course_code, sc.course_title,
        sc.source_url, sc.source_professor_id, sc.context_note
      FROM public_written_reviews sc
      WHERE sc.professor_id = ${id}
      ORDER BY sc.created_at DESC, sc.id DESC
    `,
    sql`
      SELECT r.id, r.semester, r.section, r.course_id, r.course_code,
        c.title AS course_title, r.course_overall, r.instructor_overall,
        r.source, r.submitted_at
      FROM public_rating_records r
      LEFT JOIN courses c ON c.id = r.course_id
      WHERE r.published AND r.professor_id = ${id}
    `,
  ])) as [DbRow[], DbRow[], DbRow[], DbRow[], DbRow[]];

  if (!professorRows[0]) return null;
  const metric = metricRows[0] ?? {};
  const metrics: MetricValue[] = [
    { label: "Available for help outside class", value: asNumber(metric.available), sampleCount: asCount(metric.available_count) },
    { label: "Course well organized", value: asNumber(metric.organized), sampleCount: asCount(metric.organized_count) },
    { label: "Stimulated interest", value: asNumber(metric.stimulated_interest), sampleCount: asCount(metric.stimulated_interest_count) },
    { label: "Assignments helpful", value: asNumber(metric.assignments), sampleCount: asCount(metric.assignments_count) },
    { label: "Attendance necessary", value: asNumber(metric.attendance), sampleCount: asCount(metric.attendance_count) },
    { label: "Course intellectually challenging", value: asNumber(metric.challenging), sampleCount: asCount(metric.challenging_count), description: "Higher means more challenging" },
    { label: "Weekly effort", value: asNumber(metric.effort), sampleCount: asCount(metric.effort_count), description: "1 is very light; 5 is very heavy" },
    { label: "Instructor prepared", value: asNumber(metric.prepared), sampleCount: asCount(metric.prepared_count) },
    { label: "Clear explanations", value: asNumber(metric.clear_explanations), sampleCount: asCount(metric.clear_explanations_count) },
  ];
  const courses: ProfessorCourseRow[] = courseRows.map((row) => ({
    id: String(row.id),
    code: String(row.code),
    title: String(row.title),
    subject: String(row.subject),
    reviewCount: asCount(row.review_count),
    courseOverall: asNumber(row.course_overall),
    instructorOverall: asNumber(row.instructor_overall),
  }));

  const evaluations: ProfessorEvaluationRow[] = evaluationRows
    .map((row) => ({
      id: String(row.id),
      semester: String(row.semester),
      section: asNumber(row.section),
      courseId: row.course_id ? String(row.course_id) : null,
      courseCode: String(row.course_code),
      courseTitle: row.course_title ? String(row.course_title) : null,
      courseOverall: asNumber(row.course_overall),
      instructorOverall: asNumber(row.instructor_overall),
      source: String(row.source ?? "legacy_eagleeval"),
      submittedAt: row.submitted_at ? new Date(String(row.submitted_at)).toISOString() : null,
    }))
    .sort((a, b) => {
      const semesterDifference = semesterSortValue(b.semester) - semesterSortValue(a.semester);
      if (semesterDifference !== 0) return semesterDifference;
      if (a.source === "eagleevals_anonymous" && b.source !== "eagleevals_anonymous") return -1;
      if (b.source === "eagleevals_anonymous" && a.source !== "eagleevals_anonymous") return 1;
      return a.courseCode.localeCompare(b.courseCode) || (a.section ?? Infinity) - (b.section ?? Infinity);
    });

  return { professor: mapProfessor(professorRows[0]), metrics, courses, comments: commentRows.map(mapComment), evaluations };
};

async function readCatalogPaths(): Promise<string[]> {
  const sql = readDatabase('paths');
  const rows = await sql`SELECT '/courses/' || id AS path FROM courses
    UNION ALL SELECT '/professors/' || id AS path FROM professor_summaries`;
  return rows.map(row => String(row.path));
}

async function readCourseProfessors(courseId: string): Promise<ReviewSelection[]> {
  if (!/^[0-9a-f]{24}$/.test(courseId)) return [];
  const sql = readDatabase('course-professors');
  const rows = await sql`SELECT p.id, p.name, p.titles
    FROM professor_summaries p
    WHERE EXISTS (SELECT 1 FROM public_rating_records r WHERE r.published AND r.course_id = ${courseId} AND r.professor_id = p.id)
      OR EXISTS (SELECT 1 FROM public_written_reviews sc WHERE sc.course_id = ${courseId} AND sc.professor_id = p.id)
    ORDER BY p.name, p.id`;
  return rows.map(row => ({ id: String(row.id), primary: String(row.name), secondary: asStringArray(row.titles).join(' · ') || 'Boston College faculty' }));
}

async function readEvaluationCount(query: string): Promise<number> {
  const sql = readDatabase('evaluation-count');
  const rows = query ? await sql.query(`SELECT count(*)::integer AS total
    FROM public_rating_records r LEFT JOIN courses c ON c.id = r.course_id
    WHERE r.published AND (r.course_code ILIKE $1 OR c.title ILIKE $1 OR
      r.professor_name ILIKE $1 OR r.semester ILIKE $1)`, [`%${query}%`])
    : await sql`SELECT count(*)::integer AS total FROM public_rating_records WHERE published`;
  return asCount(rows[0]?.total);
}

async function readQuickSearchEvidence(): Promise<QuickEvidence> {
  const sql = readDatabase('search-evidence');
  const [courses, professors] = await Promise.all([
    sql`SELECT id, comment_count, review_count FROM course_summaries ORDER BY id`,
    sql`SELECT id, comment_count, review_count FROM professor_summaries ORDER BY id`,
  ]);
  const counts = (rows: DbRow[]): [string, number, number][] => rows.map(row =>
    [String(row.id), asCount(row.comment_count), asCount(row.review_count)]);
  return { courses: counts(courses), professors: counts(professors) };
}

// Normalize before cache lookup to keep equivalent URLs on the same entry.
// All review-derived values share one tag: a write also affects cross-course
// professor summaries and comparisons, so expiring only two detail pages is insufficient.
export const getSiteStats = publicQuery('stats', readSiteStats);
export const getFeaturedCourses = publicQuery('featured-courses', readFeaturedCourses);
export const getFeaturedProfessors = publicQuery('featured-professors', readFeaturedProfessors);
export const getQuickSearchCatalog = publicQuery('catalog-v2', readQuickSearchCatalog, 'catalog');
export const getQuickSearchEvidence = publicQuery('search-evidence', readQuickSearchEvidence);
export const getCatalogPaths = publicQuery('paths', readCatalogPaths, 'catalog');
export const getShareIdentity = publicQuery('share-identity', readShareIdentity, 'catalog');
export const getReviewSelections = publicQuery('review-selections', readReviewSelections, 'catalog');
export const getCourseProfessors = publicQuery('course-professors', readCourseProfessors);
export const getCourseDetail = cache(publicQuery('course-detail-v2', readCourseDetail));
export const getProfessorDetail = cache(publicQuery('professor-detail-v2', readProfessorDetail));
const cachedSearch = publicQuery('search', readSearchCatalog);
export const searchCatalog = (query: string, limit = 12) => cachedSearch(normalizeCatalogQuery(query), Number.isFinite(limit) ? Math.max(1, Math.min(Math.floor(limit), 30)) : 12);
const cachedCourses = publicQuery('courses', readCoursesPage);
export const getCoursesPage = (query: string, page: number, sort = 'evidence', minRating = 0, subject = '', writtenOnly = false) =>
  cachedCourses(normalizeCatalogQuery(query), normalizePage(page), ['rating', 'instructor', 'name'].includes(sort) ? sort : 'evidence', [4, 4.5].includes(minRating) ? minRating : 0, subject.trim().slice(0, 100), writtenOnly);
const cachedProfessors = publicQuery('professors', readProfessorsPage);
export const getProfessorsPage = (query: string, page: number, sort = 'evidence', minRating = 0, writtenOnly = false) =>
  cachedProfessors(normalizeCatalogQuery(query), normalizePage(page), ['rating', 'course', 'comments', 'name'].includes(sort) ? sort : 'evidence', [4, 4.5].includes(minRating) ? minRating : 0, writtenOnly);
const getEvaluationCount = publicQuery('evaluation-count', readEvaluationCount);
const cachedEvaluations = publicQuery('evaluations', readEvaluationsPage);
export const getEvaluationsPage = (query: string, page: number) => cachedEvaluations(normalizeQuery(query), normalizePage(page));
const cachedComments = publicQuery('comments', readCommentsPage);
export const getCommentsPage = (query: string, page: number) => cachedComments(normalizeQuery(query), normalizePage(page));
