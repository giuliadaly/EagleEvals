import Link from "next/link";
import { SearchIcon } from "@/components/icons";
import { Pagination } from "@/components/page-parts";
import { formatCount, formatDate, formatRating, formatReviewGrade } from "@/data/format";
import { reportHref } from "@/data/report-validation";
import { reviewProfessorHref } from "@/data/review-browsing";
import type { EvaluationRecord, PaginatedResult, StudentComment } from "@/data/types";
import styles from "./archive.module.css";

type ArchiveProps =
  | { section: "comments"; result: PaginatedResult<StudentComment> }
  | { section: "evaluations"; result: PaginatedResult<EvaluationRecord> };

export function Archive({ section, result }: ArchiveProps) {
  const reviews = section === "comments";
  const { total, query, page, totalPages } = result;
  const title = reviews ? "Written reviews" : "Numerical ratings";
  const searchLabel = reviews ? "Search written reviews" : "Search evaluations";
  const searchId = reviews ? "comment-search" : "evaluation-search";
  return (
    <main className={`page-shell ${styles.archive}`}>
      <h1 className="reading-title">{title}</h1>
      <form role="search" aria-label={searchLabel} className={styles.search}>
        <button type="submit" aria-label={searchLabel}><SearchIcon className="size-5" /></button>
        <label className="sr-only" htmlFor={searchId}>{searchLabel}</label>
        <input key={query} id={searchId} type="search" name="q" defaultValue={query}
          placeholder={reviews ? "Course, professor or keyword" : "Course, professor or semester"} />
      </form>
      <div className={styles.tools}>
        <p>
          <strong>{formatCount(total)}</strong> {reviews ? "written review" : "rating record"}{total === 1 ? "" : "s"}
          {query ? <> matching “{query}” <Link href={`/${section}`}>Clear</Link></> : <> · {reviews ? "Newest first" : "Out of 5"}</>}
        </p>
        <details>
          <summary>About {reviews ? "reviews" : "ratings"}<span className="fold-mark" aria-hidden="true" /></summary>
          <div className={styles.help}>
            {reviews ? (
              <p>Students share their experiences in Boston College classes, newest first. Check when they took the class. The format may have changed since then.</p>
            ) : (
              <p>Older ratings summarize a whole course section. New anonymous reviews add individual ratings. A score can exist without a written review. You can also read feedback on course and professor pages.</p>
            )}
            <div>
              <Link href={reviews ? "/evaluations" : "/comments"}>{reviews ? "Browse numerical ratings" : "Browse written reviews"}</Link>
              <Link href="/review">Write anonymous review</Link>
            </div>
          </div>
        </details>
      </div>
      <div className={styles.list}>
        {!result.items.length ? <p className="py-8 text-[var(--muted)]">No {reviews ? "written reviews" : "evaluations"} matched that search.</p>
          : section === "comments"
            ? result.items.map(comment => <WrittenReview key={comment.id} comment={comment} />)
            : result.items.map(evaluation => <RatingRecord key={evaluation.id} evaluation={evaluation} />)}
      </div>
      <Pagination page={page} totalPages={totalPages} basePath={`/${section}`} query={query} />
    </main>
  );
}

function RecordHeading({ record, professorHref }: { record: StudentComment | EvaluationRecord; professorHref: string | null }) {
  const { courseCode, courseTitle, courseId, professorName, semester } = record;
  const professor = professorHref ? <Link href={professorHref}>{professorName}</Link> : professorName;
  const course = courseTitle || courseCode;
  return (
    <header>
      <div className={styles.context}>
        <strong>{courseTitle ? courseCode : null}</strong>
        <span>{semester ? `Taken ${semester}` : "Semester not recorded"}{"section" in record && record.section !== null ? ` · Section ${record.section}` : ""}</span>
      </div>
      {course ? <>
        <h2>{courseId ? <Link href={`/courses/${courseId}`}>{course}</Link> : course}</h2>
        <p>{professor}</p>
      </> : <h2>{professor}</h2>}
    </header>
  );
}

export function WrittenReview({ comment }: { comment: StudentComment }) {
  return (
    <article>
      <RecordHeading record={comment} professorHref={reviewProfessorHref(comment)} />
      {comment.contextNote ? <p className={styles.note}>{comment.contextNote}</p> : null}
      <p className={`whitespace-pre-wrap ${styles.message}`}>{comment.message}</p>
      {comment.finalGrade ? <p className={styles.note}>{formatReviewGrade(comment.finalGrade)}</p> : null}
      {comment.wouldTakeAgain !== null ? (
        <p className={styles.recommendation} data-again={comment.wouldTakeAgain}>
          {comment.wouldTakeAgain ? "Would take again" : "Would not take again"}
        </p>
      ) : null}
      <footer>
        <span>Posted {formatDate(comment.createdAt)}</span>
        {comment.sourceUrl ? <a href={comment.sourceUrl} target="_blank" rel="noopener noreferrer">Original review</a> : null}
        <Link href={reportHref("review", comment.id)}>Report review</Link>
      </footer>
    </article>
  );
}

function Score({ label, value }: { label: string; value: number | null }) {
  return (
    <div data-score={label}>
      <span>{label}</span>
      {value === null ? <span>No rating</span> : <span><strong>{formatRating(value)}</strong> / 5</span>}
    </div>
  );
}

export function RatingRecord({ evaluation }: { evaluation: EvaluationRecord }) {
  const { courseId, professorId, submittedAt, source, courseOverall, instructorOverall } = evaluation;
  const metrics = evaluation.metrics.filter(metric => metric.value !== null);
  return (
    <article>
      <RecordHeading record={evaluation} professorHref={professorId ? `/professors/${professorId}` : null} />
      <div className={styles.scores}>
        <Score label="Course" value={courseOverall} />
        <Score label="Instructor" value={instructorOverall} />
      </div>
      {metrics.length ? (
        <details className={styles.breakdown}>
          <summary>Detailed ratings<span className="fold-mark" aria-hidden="true" /></summary>
          {metrics.map(metric => (
            <div key={metric.label}><p>{metric.label}</p><p>{formatRating(metric.value)} / 5</p></div>
          ))}
        </details>
      ) : <p className={styles.note}>No detailed ratings were provided.</p>}
      <footer>
        <span>{source === "eagleevals_anonymous" ? "New anonymous review" : "Historical evaluation"}{submittedAt ? ` · ${formatDate(submittedAt)}` : ""}</span>
        {courseId && professorId ? <Link href={`/review?course=${courseId}&professor=${professorId}`}>Review this course and professor</Link> : null}
      </footer>
    </article>
  );
}
