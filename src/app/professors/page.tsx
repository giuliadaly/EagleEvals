import type { Metadata } from "next";
import Link from "next/link";
import { directoryMetadata, type DirectoryParams } from "@/data/seo";
import { ProfessorCard } from "@/components/cards";
import { DirectoryFilters } from "@/components/directory-filters";
import styles from "@/components/directory.module.css";
import { Pagination } from "@/components/page-parts";
import { SiteFooter } from "@/components/site-footer";
import { SiteHeader } from "@/components/site-header";
import { formatCount } from "@/data/format";
import { getProfessorsPage } from "@/data/queries";

export async function generateMetadata({ searchParams }: { searchParams: Promise<DirectoryParams> }): Promise<Metadata> {
  return directoryMetadata("/professors", "Boston College professor reviews", "Find Boston College professor ratings, courses taught, and anonymous student reviews.", await searchParams);
}

export default async function ProfessorsPage({ searchParams }: { searchParams: Promise<DirectoryParams> }) {
  const params = await searchParams;
  const sort = ["rating", "course", "comments", "name"].includes(params.sort ?? "") ? params.sort! : "evidence";
  const min = [4, 4.5].includes(Number(params.min)) ? Number(params.min) : 0;
  const writtenOnly = params.written === "1";
  const data = await getProfessorsPage(params.q ?? "", Number(params.page ?? 1), sort, min, writtenOnly);
  return (
    <>
      <SiteHeader />
      <main className={styles.directory}>
        <div className="page-shell">
          <div className={styles.heading}><h1>Who’s teaching?</h1></div>
          <DirectoryFilters directory="professors" query={data.query} sort={sort} min={min} writtenOnly={writtenOnly}
            count={`${formatCount(data.total)} ${data.total === 1 ? "professor" : "professors"}`} />
          {data.items.length ? <div className={styles.list}>{data.items.map(professor =>
            <ProfessorCard key={professor.id} professor={professor} />
          )}</div> : <div className={styles.empty}>
            <h2>{data.total ? "No professors on this page" : "No professors match those filters"}</h2>
            <Link href="/professors">Show all professors</Link>
          </div>}
          <Pagination page={data.page} totalPages={data.totalPages} basePath="/professors" query={data.query}
            params={{ sort, min: min ? String(min) : undefined, written: writtenOnly ? "1" : undefined }} />
        </div>
      </main>
      <SiteFooter />
    </>
  );
}
