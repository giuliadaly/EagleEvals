import type { Metadata } from "next";
import { directoryMetadata, type DirectoryParams } from "@/data/seo";
import Link from "next/link";
import { CourseCard } from "@/components/cards";
import { ChevronIcon } from "@/components/icons";
import { Pagination } from "@/components/page-parts";
import { SiteFooter } from "@/components/site-footer";
import { SiteHeader } from "@/components/site-header";
import { formatCount } from "@/data/format";
import { getCoursesPage } from "@/data/queries";
import { DirectoryFilters } from "@/components/directory-filters";
import styles from "@/components/directory.module.css";

export async function generateMetadata({ searchParams }: { searchParams: Promise<DirectoryParams> }): Promise<Metadata> {
  return directoryMetadata("/courses", "Boston College course reviews", "Browse Boston College courses, compare instructors, and read anonymous student reviews.", await searchParams);
}

export default async function CoursesPage({ searchParams }: { searchParams: Promise<DirectoryParams> }) {
  const params = await searchParams;
  const sort = ["rating", "instructor", "name"].includes(params.sort ?? "") ? params.sort! : "evidence";
  const min = [4, 4.5].includes(Number(params.min)) ? Number(params.min) : 0;
  const subject = (params.subject ?? "").trim().slice(0, 100);
  const writtenOnly = params.written === "1";
  const data = await getCoursesPage(params.q ?? "", Number(params.page ?? 1), sort, min, subject, writtenOnly);
  const reset = subject ? `/courses?subject=${encodeURIComponent(subject)}` : "/courses";
  return (
    <>
      <SiteHeader />
      <main className={styles.directory}>
        <div className="page-shell">
          <div className={styles.heading}>
            <h1>{subject ? `${subject} courses` : "Start with a course."}</h1>
            {subject ? <Link href="/courses"><ChevronIcon direction="left" /> All courses</Link> : null}
          </div>
          <DirectoryFilters directory="courses" query={data.query} subject={subject} sort={sort} min={min} writtenOnly={writtenOnly}
            count={`${formatCount(data.total)} ${data.total === 1 ? "course" : "courses"}`} />
          {data.items.length ? <div className={styles.list}>{data.items.map(course =>
            <CourseCard key={course.id} course={course} currentSubject={subject} />
          )}</div> : <div className={styles.empty}>
            <h2>{data.total ? "No courses on this page" : "No courses match those filters"}</h2>
            <Link href={reset}>Show all {subject || "available"} courses</Link>
          </div>}
          <Pagination page={data.page} totalPages={data.totalPages} basePath="/courses" query={data.query} params={{ subject: subject || undefined, sort, min: min ? String(min) : undefined, written: writtenOnly ? "1" : undefined }} />
        </div>
      </main>
      <SiteFooter />
    </>
  );
}
