import type { Metadata } from "next";
import { directoryMetadata, type DirectoryParams } from "@/data/seo";
import { Archive } from "@/components/archive";
import { SiteFooter } from "@/components/site-footer";
import { SiteHeader } from "@/components/site-header";
import { getCommentsPage } from "@/data/queries";

export async function generateMetadata({ searchParams }: { searchParams: Promise<DirectoryParams> }): Promise<Metadata> {
  return directoryMetadata("/comments", "Boston College student reviews", "Browse anonymous written reviews of Boston College courses and professors, including the original EagleEval archive.", await searchParams);
}

export default async function CommentsPage({ searchParams }: { searchParams: Promise<{ q?: string; page?: string }> }) {
  const params = await searchParams;
  const result = await getCommentsPage(params.q ?? "", Number(params.page ?? 1));
  return (
    <>
      <SiteHeader />
      <Archive section="comments" result={result} />
      <SiteFooter />
    </>
  );
}
