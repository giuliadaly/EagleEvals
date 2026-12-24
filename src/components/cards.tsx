import Link from "next/link";
import { BookIcon, PersonIcon } from "@/components/icons";
import { cleanTitle, commentSourceLabel, formatDate, formatEvaluationCount, formatRating, formatReviewAvailability, formatReviewGrade } from "@/data/format";
import { reviewProfessorHref } from "@/data/review-browsing";
import type { CourseSummary, MetricValue, ProfessorSummary, StudentComment } from "@/data/types";
import { reportHref } from "@/data/report-validation";

function DirectoryRow({ href, code, title, context, rating, evaluationCount, commentCount }: {
  href: string;
  code?: string;
  title: string;
  context: string;
  rating: number | null;
  evaluationCount: number;
  commentCount: number;
}) {
  return (
    <Link href={href} className="catalog-record">
      <div>
        {code ? <span className="catalog-code">{code}</span> : null}
        <h3>{title}</h3>
        {context ? <p className="catalog-context">{context}</p> : null}
      </div>
      <div className="catalog-score">
        <span className="sr-only">{code ? "Course rating " : "Instructor rating "}</span>
        {rating === null ? "No rating" : <><strong>{formatRating(rating)}</strong> / 5</>}
      </div>
      <p className="catalog-counts">
        {formatEvaluationCount(evaluationCount)} · <span data-empty={commentCount === 0}>{formatReviewAvailability(commentCount, evaluationCount, rating !== null)}</span>
      </p>
    </Link>
  );
}

export function CourseCard({ course, currentSubject = "" }: { course: CourseSummary; currentSubject?: string }) {
  const context = [course.subject !== currentSubject && course.subject,
    course.catalogSource === "historical_archive" && "Historical course archive"].filter(Boolean).join(" · ");
  return <DirectoryRow href={`/courses/${course.id}`} code={course.code} title={course.title} context={context}
    rating={course.courseOverall} evaluationCount={course.reviewCount} commentCount={course.commentCount} />;
}

export function ProfessorCard({ professor }: { professor: ProfessorSummary }) {
  return <DirectoryRow href={`/professors/${professor.id}`} title={professor.name}
    context={cleanTitle(professor.titles[0]) ?? "Boston College faculty"}
    rating={professor.instructorOverall} evaluationCount={professor.reviewCount} commentCount={professor.commentCount} />;
}

export function MetricGrid({ metrics }: { metrics: MetricValue[] }) {
  return (
    <div className="grid gap-4 sm:grid-cols-2">
      {metrics.map((metric) => {
        const percent = metric.value === null ? 0 : Math.max(0, Math.min(100, metric.value * 20));
        return (
          <div key={metric.label} className="metric-note">
            <div className="flex items-baseline justify-between gap-3">
              <p className="font-bold text-[var(--navy)]">{metric.label}</p>
              <p className="text-lg font-black text-[var(--navy)]">{formatRating(metric.value)}<span className="text-xs font-semibold text-[var(--muted)]"> / 5</span></p>
            </div>
            <div className="mt-3 h-2 overflow-hidden rounded-full bg-[var(--wash)]" aria-hidden="true">
              <div className="h-full rounded-full bg-[var(--gold)]" style={{ width: `${percent}%` }} />
            </div>
            {metric.description ? <p className="mt-2 text-xs leading-5 text-[var(--muted)]">{metric.description}</p> : null}
          </div>
        );
      })}
    </div>
  );
}

export function CommentCard({ comment, context }: { comment: StudentComment; context: "course" | "professor" }) {
  const href = context === "course" ? reviewProfessorHref(comment) : comment.courseId ? `/courses/${comment.courseId}` : null;
  const title = context === "course" ? comment.professorName : comment.courseCode ? [comment.courseCode, comment.courseTitle].filter(Boolean).join(" · ") : "General comment";
  return (
    <article className="review-paper">
      <div className="flex flex-wrap items-start justify-between gap-3">
        <div className="flex items-center gap-3">
          <span className="result-icon">{context === "course" ? <PersonIcon className="size-4" /> : <BookIcon className="size-4" />}</span>
          <div>
            {href ? <Link href={href} className="font-bold text-[var(--navy)] hover:text-[var(--blue)]">{title}</Link> : <p className="font-bold text-[var(--navy)]">{title}</p>}
            <p className="text-xs text-[var(--muted)]">Posted {formatDate(comment.createdAt)} · {commentSourceLabel(comment.source)}</p>
            <p className="text-xs text-[var(--muted)]">{comment.semester ? `Taken ${comment.semester}` : "Semester not recorded"}</p>
          </div>
        </div>
        {comment.wouldTakeAgain !== null ? <span className={`rounded-full px-3 py-1 text-xs font-bold ${comment.wouldTakeAgain ? "bg-[var(--green-pale)] text-[var(--green)]" : "bg-[var(--rose-pale)] text-[var(--rose)]"}`}>
          {comment.wouldTakeAgain ? "Would take again" : "Would not take again"}
        </span> : null}
      </div>
      <p className="mt-4 whitespace-pre-wrap text-sm leading-7 text-[var(--ink-soft)]">{comment.message}</p>
      {comment.finalGrade ? <p className="mt-2 text-xs text-[var(--muted)]">{formatReviewGrade(comment.finalGrade)}</p> : null}
      <Link className="mt-2 inline-flex min-h-11 items-center text-xs text-[var(--muted)] underline underline-offset-4" href={reportHref("review", comment.id)}>Report review</Link>
    </article>
  );
}
