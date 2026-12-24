import type { Metadata } from "next";
import Link from "next/link";
import { CourseCard, ProfessorCard } from "@/components/cards";
import { SearchBox } from "@/components/search-box";
import { SiteFooter } from "@/components/site-footer";
import { SiteHeader } from "@/components/site-header";
import { searchCatalog } from "@/data/queries";
import styles from "./search.module.css";

const resultLimit = 24;

export const metadata: Metadata = { robots: { index: false, follow: true }, title: "Search", description: "Search EagleEvals courses, professors, ratings, and student reviews." };

export default async function SearchPage({ searchParams }: { searchParams: Promise<{ q?: string }> }) {
  const { q = "" } = await searchParams;
  const normalized = q.trim().slice(0, 80);
  const results = normalized ? await searchCatalog(normalized, resultLimit) : { courses: [], professors: [] };
  const total = results.courses.length + results.professors.length;

  return (
    <>
      <SiteHeader showSearch={false} />
      <main className={`page-shell ${styles.main}`}>
        <h1 className="reading-title">Find a class or professor</h1>
        <div className={styles.field}><SearchBox key={normalized} initialQuery={normalized} autoFocus={!normalized} /></div>
        {!total ? (
          <div className={styles.empty}>
            {normalized ? (
              <>
                <h2>No results for “{normalized}”</h2>
                <p>Check the spelling, try a shorter phrase, or browse the full directories.</p>
              </>
            ) : <p>Search by course code, title, subject, or professor name.</p>}
            <div><Link href="/courses">Browse courses</Link><Link href="/professors">Browse professors</Link></div>
          </div>
        ) : (
          <fieldset className={styles.results} key={normalized}>
            <legend className="sr-only">Search results for “{normalized}”</legend>
            <input type="radio" id="show-courses" name="results" defaultChecked={!!results.courses.length}
              aria-controls="course-results" className={`sr-only ${styles.courses}`} />
            <label htmlFor="show-courses">Courses <span>{results.courses.length}{results.courses.length === resultLimit && "+"}</span></label>
            <input type="radio" id="show-professors" name="results" defaultChecked={!results.courses.length}
              aria-controls="professor-results" className={`sr-only ${styles.professors}`} />
            <label htmlFor="show-professors">Professors <span>{results.professors.length}{results.professors.length === resultLimit && "+"}</span></label>
            <section id="course-results" className={styles.courseResults}>
              <h2 className="sr-only">Courses</h2>
              <div className="catalog-list">{results.courses.map(course => <CourseCard key={course.id} course={course} />)}</div>
              {!results.courses.length && <p>No courses matched “{normalized}”.</p>}
              <Link href={results.courses.length === resultLimit ? `/courses?q=${encodeURIComponent(normalized)}` : "/courses"}>
                {results.courses.length === resultLimit ? "See all matching courses" : "Browse all courses"}
              </Link>
            </section>
            <section id="professor-results" className={styles.professorResults}>
              <h2 className="sr-only">Professors</h2>
              <div className="catalog-list">{results.professors.map(professor => <ProfessorCard key={professor.id} professor={professor} />)}</div>
              {!results.professors.length && <p>No professors matched “{normalized}”.</p>}
              <Link href={results.professors.length === resultLimit ? `/professors?q=${encodeURIComponent(normalized)}` : "/professors"}>
                {results.professors.length === resultLimit ? "See all matching professors" : "Browse all professors"}
              </Link>
            </section>
          </fieldset>
        )}
      </main>
      <SiteFooter />
    </>
  );
}
