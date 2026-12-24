// Keep provider-specific outcomes (including A+ and pass/fail) separate from
// BC's native grade picker. Never display arbitrary strings from the feed.
const finalGrades = new Set(['A+', 'A', 'A-', 'B+', 'B', 'B-', 'C+', 'C', 'C-', 'D+', 'D', 'D-', 'F', 'P', 'Fail']);

export function rmpGrade(value) {
  if (typeof value !== 'string') return null;
  const grade = value.trim();
  if (grade === 'Pass') return 'P';
  return finalGrades.has(grade) ? grade : null;
}

// Only a returned rating from the original teacher can change an existing grade.
// Explicitly withdrawn grades take priority. Absent reviews are never inferred.
export function planGradeChanges(known, owners, grades) {
  const clear = [], set = [];
  for (const row of known) {
    const id = row.source_review_id;
    if (!row.visible || !grades.has(id) || owners.get(id) !== row.source_teacher_id) continue;
    const grade = grades.get(id);
    if (row.final_grade === grade) continue;
    (grade === null ? clear : set).push({ id, teacher: row.source_teacher_id, previous: row.final_grade, grade });
  }
  return [...clear, ...set];
}

// The previous-value check protects a concurrent edit between planning and commit.
export const UPDATE_GRADES = `UPDATE external_reviews er SET final_grade = g.grade
  FROM jsonb_to_recordset($1::jsonb) AS g(id text, teacher text, previous text, grade text)
  WHERE er.source_review_id = g.id AND er.source_teacher_id = g.teacher
    AND er.published AND char_length(btrim(er.message)) > 0
    AND er.final_grade IS NOT DISTINCT FROM g.previous
    AND er.final_grade IS DISTINCT FROM g.grade
  RETURNING er.source_review_id`;

export const GRADE_INVENTORY = `SELECT source_review_id, source_teacher_id, final_grade,
  published AND char_length(btrim(message)) > 0 AS visible FROM external_reviews`;
