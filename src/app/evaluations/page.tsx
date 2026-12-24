import type { Metadata } from "next";
import { directoryMetadata, type DirectoryParams } from "@/data/seo";
import { Archive } from "@/components/archive";
import { SiteFooter } from "@/components/site-footer";
import { SiteHeader } from "@/components/site-header";
import { getEvaluationsPage } from "@/data/queries";

export async function generateMetadata({ searchParams }: { searchParams: Promise<DirectoryParams> }): Promise<Metadata> {
  return directoryMetadata("/evaluations", "Boston College course evaluations", "Browse numerical Boston College course and professor rating records by course, instructor, and semester.", await searchParams);
}

export default async function EvaluationsPage({ searchParams }: { searchParams: Promise<{ q?: string; page?: string }> }) {
  const params = await searchParams;
  const query = params.q ?? "";
  const page = Number(params.page ?? 1);
  const result = await getEvaluationsPage(query, page);
  return (
    <>
      <SiteHeader />
      <Archive section="evaluations" result={result} />
      <SiteFooter />
    </>
  );
}
