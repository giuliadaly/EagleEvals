-- Only a student who opts in when submitting a written review supplies a grade.
-- Existing reviews and imported sources have no grade. Ratings stay independent.
ALTER TABLE student_comments
  ADD COLUMN final_grade text
  CONSTRAINT student_comments_final_grade_check CHECK (
    final_grade IS NULL OR (
      source = 'eagleevals_anonymous' AND
      final_grade IN ('A', 'A-', 'B+', 'B', 'B-', 'C+', 'C', 'C-', 'D+', 'D', 'D-', 'F', 'P')
    )
  );

-- migrate:split

-- Keep the association overrides and existing column order from migration 008.
CREATE OR REPLACE VIEW public_written_reviews AS
SELECT sc.id, sc.message, sc.would_take_again, sc.created_at, sc.source,
  r.semester AS review_semester,
  COALESCE(a.canonical_id,CASE WHEN o.review_id IS NOT NULL THEN o.professor_id ELSE sc.professor_id END) AS professor_id,
  p.name AS professor_name,
  CASE WHEN o.review_id IS NOT NULL THEN o.course_id ELSE sc.course_id END AS course_id,
  c.code AS course_code, c.title AS course_title,
  NULL::text AS source_url, NULL::text AS source_professor_id, true AS published,
  CASE WHEN o.context_note_replaced THEN o.context_note ELSE NULL::text END AS context_note,
  sc.final_grade
FROM student_comments sc
LEFT JOIN review_association_overrides o ON o.native_comment_id=sc.id
LEFT JOIN professor_aliases a ON a.alias_id=CASE WHEN o.review_id IS NOT NULL THEN o.professor_id ELSE sc.professor_id END
JOIN professors p ON p.id=COALESCE(a.canonical_id,CASE WHEN o.review_id IS NOT NULL THEN o.professor_id ELSE sc.professor_id END)
LEFT JOIN courses c ON c.id=CASE WHEN o.review_id IS NOT NULL THEN o.course_id ELSE sc.course_id END
LEFT JOIN reviews r ON r.id=sc.review_id AND r.published
  AND r.course_id=sc.course_id AND r.professor_id=sc.professor_id
WHERE sc.published
UNION ALL
SELECT 'rmp:' || er.source_review_id, er.message, er.would_take_again, er.created_at,
  'ratemyprofessors'::text, NULL::text,
  COALESCE(a.canonical_id,CASE WHEN o.review_id IS NOT NULL THEN o.professor_id ELSE ep.professor_id END),
  COALESCE(p.name,ep.display_name), CASE WHEN o.review_id IS NOT NULL THEN o.course_id ELSE er.course_id END,
  CASE WHEN o.review_id IS NOT NULL THEN c.code ELSE COALESCE(c.code,er.course_code) END, c.title,
  'https://www.ratemyprofessors.com/professor/' || ep.legacy_teacher_id,
  ep.legacy_teacher_id::text, true,
  CASE WHEN o.context_note_replaced THEN o.context_note ELSE er.context_note END,
  NULL::text AS final_grade
FROM external_reviews er
JOIN external_review_profiles ep ON ep.source_teacher_id=er.source_teacher_id
LEFT JOIN review_association_overrides o ON o.external_review_id=er.source_review_id
LEFT JOIN professor_aliases a ON a.alias_id=CASE WHEN o.review_id IS NOT NULL THEN o.professor_id ELSE ep.professor_id END
LEFT JOIN professors p ON p.id=COALESCE(a.canonical_id,CASE WHEN o.review_id IS NOT NULL THEN o.professor_id ELSE ep.professor_id END)
LEFT JOIN courses c ON c.id=CASE WHEN o.review_id IS NOT NULL THEN o.course_id ELSE er.course_id END
WHERE er.published AND char_length(btrim(er.message))>0;
