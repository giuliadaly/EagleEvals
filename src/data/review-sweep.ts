import type { NeonQueryFunction } from "@neondatabase/serverless";
import {
  matchRecoveredProfessor, matchReviewCourse, normalizedName, sourceProfessorId, sourceCourseException,
} from "../../scripts/lib/review-associations.mjs";
import {
  BC_SCHOOL, SOURCE, scanSchool, fetchMissing, lookupUnlistedGrades, sourceClient, SourceError, type RequestData, type Rating,
} from "./rmp-source";
import { GRADE_INVENTORY, planGradeChanges, rmpGrade, UPDATE_GRADES } from "../../scripts/lib/rmp-grades.mjs";
import { contactOrLinkPattern } from "./review-validation";

type Sql = NeonQueryFunction<false, false>;
type StoredProfile = { source_teacher_id: string; professor_id: string | null; display_name: string };
type Course = { id: string; code: string; title: string; catalog_source: string };
type Run = { snapshot_id: string };
const maxNew = 450;
const maxGradeChanges = 450;

function postedAt(value: string) {
  const date = value.match(/^(\d{4}-\d\d-\d\d) (\d\d:\d\d:\d\d) ([+-]\d\d)(\d\d) UTC$/);
  if (!date) throw new SourceError("date");
  const ms = Date.parse(date[1] + "T" + date[2] + date[3] + ":" + date[4]);
  if (!Number.isFinite(ms)) throw new SourceError("date");
  return new Date(ms).toISOString();
}

// This daily key also covers simultaneous deliveries and the dashboard's Run Now.
async function claim(sql: Sql) {
  const [row] = await sql.query(`
    INSERT INTO migration_runs(snapshot_id,source_url,status,expected_counts,verification_manifest)
    VALUES ('rmp-daily-' || to_char(now() AT TIME ZONE 'America/New_York','YYYY-MM-DD'),
            $1,'importing','{}','{"completeSchoolInventory":false}')
    ON CONFLICT(snapshot_id) DO NOTHING RETURNING snapshot_id`, [SOURCE]) as Run[];
  return row?.snapshot_id;
}

async function prepare(sql: Sql, request: RequestData) {
  const { teachers, owners, grades } = await scanSchool(request);
  // Include hidden and moderated records. A nightly sweep must never republish them.
  const known = await sql.query(GRADE_INVENTORY);
  const unlisted = known.filter(row => row.visible && !owners.has(row.source_review_id)).map(row => row.source_review_id);
  for (const rating of await lookupUnlistedGrades(request, unlisted)) {
    owners.set(rating.id, rating.teacher);
    grades.set(rating.id, rating.grade);
  }
  const changes = planGradeChanges(known, owners, grades);
  const gradeChanges = changes.slice(0, maxGradeChanges);
  for (const row of known) {
    const owner = owners.get(row.source_review_id);
    if (owner && row.source_teacher_id !== owner) throw new SourceError("changed_owner");
    owners.delete(row.source_review_id);
  }
  const pending = [...owners.keys()];
  const fresh = await fetchMissing(request, owners, pending.slice(0, maxNew));
  const profiles = [], catalog = [], reviews = [];
  const stats = { profilesChecked: teachers.size, missing: pending.length, deferred: pending.length - fresh.length,
    inserted: fresh.length, published: 0, held: 0, courseLinked: 0, newProfessors: 0,
    newGrades: 0, gradesDeferred: changes.length - gradeChanges.length };
  if (fresh.length) {
    const affected = [...new Set(fresh.map(r => r.teacher.id))];
    const [stored, professors, courses, relationships] = await sql.transaction([
      sql.query("SELECT source_teacher_id,professor_id,display_name FROM external_review_profiles WHERE source_teacher_id=ANY($1::text[])", [affected]),
      sql.query("SELECT id,name,phone,catalog_source FROM professors"),
      sql.query("SELECT id,code,title,catalog_source FROM courses"),
      sql.query("SELECT DISTINCT professor_id,course_id FROM public_rating_records WHERE published AND professor_id IS NOT NULL AND course_id IS NOT NULL"),
    ], { readOnly: true });
    const existing = new Map((stored as StoredProfile[]).map(p => [p.source_teacher_id, p]));
    const directory = [...teachers.values()];
    const fetchedAt = new Date().toISOString();
    for (const id of affected) {
      const teacher = teachers.get(id)!;
      const name = teacher.firstName.trim() + " " + teacher.lastName.trim();
      const previous = existing.get(id);
      if (previous && normalizedName(previous.display_name) !== normalizedName(name)) throw new SourceError("changed_profile");
      const ratings = fresh.filter(r => r.teacher.id === id);
      const publishable = (r: Rating) => Boolean(r.comment.trim()) && !contactOrLinkPattern.test(r.comment);
      // Keep the stored identity. Only newly encountered/unlinked profiles need matching.
      const match = previous?.professor_id ? { professorId: previous.professor_id, method: "existing" }
        : matchRecoveredProfessor(teacher, professors, directory);
      if (!match.professorId && ratings.some(publishable)) {
        match.professorId = sourceProfessorId(teacher.legacyId);
        match.method = "source_archive_profile";
        if (professors.some(p => p.id === match.professorId)) throw new SourceError("catalog_collision");
        catalog.push({ id: match.professorId, name, title: (teacher.department || "Boston College") + " · Review archive" });
      }
      if (!previous?.professor_id) {
        profiles.push({ id, legacy: teacher.legacyId, name, department: teacher.department, professor: match.professorId,
          method: match.method, reported: teacher.numRatings, doc: teacher, fetched: fetchedAt });
      }
      const courseIds = relationships.filter(p => p.professor_id === match.professorId).map(p => p.course_id);
      for (const rating of ratings) {
        const exception = sourceCourseException(teacher, rating);
        const link = exception ? { courseId: null, method: exception.method ?? "other_campus_experience" }
          : matchReviewCourse(rating.class, courses as Course[], courseIds, teacher.legacyId);
        const published = publishable(rating);
        const grade = published ? rmpGrade(rating.grade) : null;
        if (published) {
          stats.published++;
          if (grade) stats.newGrades++;
          if (link.courseId) stats.courseLinked++;
        } else stats.held++;
        reviews.push({ id: rating.id, teacher: id, course: link.courseId, code: rating.class, message: rating.comment, grade,
          again: rating.wouldTakeAgain === "Yes" ? true : rating.wouldTakeAgain === "No" ? false : null,
          posted: postedAt(rating.date), published, doc: rating, fetched: fetchedAt, method: link.method, note: exception?.note ?? null });
      }
    }
  }
  stats.newProfessors = catalog.length;
  return { catalog, profiles, reviews, gradeChanges, stats };
}

async function commit(sql: Sql, key: string, plan: Awaited<ReturnType<typeof prepare>>, requests: number) {
  // No full-snapshot reconciliation. Everything below commits or rolls back together.
  const { catalog, profiles, reviews, gradeChanges, stats } = plan;
  const results = await sql.transaction([
    sql.query(`INSERT INTO professors(id,name,titles,legacy_document,source_snapshot,catalog_source)
      SELECT id,name,ARRAY[title],'{}',$1,'external_rmp'
      FROM jsonb_to_recordset($2::jsonb) AS p(id text,name text,title text)`, [key, JSON.stringify(catalog)]),
    sql.query(`INSERT INTO external_review_profiles
      (source_teacher_id,legacy_teacher_id,school_id,display_name,department,professor_id,match_method,
       reported_rating_count,source_document,source_snapshot,fetched_at)
      SELECT id,legacy,$3,name,department,professor,method,reported,doc,$1,fetched
      FROM jsonb_to_recordset($2::jsonb) AS p(id text,legacy integer,name text,department text,professor text,
        method text,reported integer,doc jsonb,fetched timestamptz)
      ON CONFLICT(source_teacher_id) DO UPDATE SET professor_id=EXCLUDED.professor_id,match_method=EXCLUDED.match_method
        WHERE external_review_profiles.professor_id IS NULL AND EXCLUDED.professor_id IS NOT NULL`,
    [key, JSON.stringify(profiles), BC_SCHOOL]),
    sql.query(`INSERT INTO external_reviews
      (source_review_id,source_teacher_id,course_id,course_code,message,would_take_again,final_grade,created_at,published,
       source_document,source_snapshot,fetched_at,course_match_method,context_note)
      SELECT id,teacher,course,code,message,again,grade,posted,published,doc,$1,fetched,method,note
      FROM jsonb_to_recordset($2::jsonb) AS r(id text,teacher text,course text,code text,message text,again boolean,grade text,
        posted timestamptz,published boolean,doc jsonb,fetched timestamptz,method text,note text)`, [key, JSON.stringify(reviews)]),
    sql.query(`WITH changed AS (${UPDATE_GRADES})
      UPDATE migration_runs SET status='verified',completed_at=now(),updated_at=now(),
      expected_counts=$3::jsonb || jsonb_build_object('gradesUpdated',(SELECT count(*) FROM changed)),
      verification_manifest=jsonb_build_object('daily',true,'completeSchoolInventory',false,
        'requests',$4::integer,'sourceCompletedAt',now())
      WHERE snapshot_id=$2 AND status='importing'
      RETURNING (expected_counts->>'gradesUpdated')::integer AS updated`,
    [JSON.stringify(gradeChanges), key, JSON.stringify(stats), requests]),
  ]);
  if (!results[3].length) throw new Error("Missing import confirmation");
  return Number(results[3][0].updated);
}

export async function runReviewSweep(sql: Sql, client = sourceClient()) {
  const key = await claim(sql);
  if (!key) return { skipped: true } as const;
  try {
    const plan = await prepare(sql, client.request);
    const gradesUpdated = await commit(sql, key, plan, client.calls());
    return { skipped: false, ...plan.stats, gradesUpdated, requests: client.calls() } as const;
  } catch (error) {
    const reason = error instanceof SourceError ? error.message : "unexpected";
    // An ambiguous network failure must never downgrade a committed transaction.
    await sql.query(`UPDATE migration_runs SET status='failed',updated_at=now(),
      verification_manifest=jsonb_build_object('reason',$2::text)
      WHERE snapshot_id=$1 AND status='importing'`, [key, reason]);
    throw error;
  }
}
