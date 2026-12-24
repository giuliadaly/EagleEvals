import type { Metadata } from "next";
import { AnonymousReviewForm } from "@/components/anonymous-review-form";
import { SiteFooter } from "@/components/site-footer";
import { SiteHeader } from "@/components/site-header";
import { getReviewSelections } from "@/data/queries";

export const metadata: Metadata = { alternates: { canonical: "/review" },
  title: "Write an anonymous review",
  description: "Share a fully anonymous Boston College course and professor review.",
};

export default async function ReviewPage({ searchParams }: { searchParams: Promise<{ course?: string; professor?: string }> }) {
  const params = await searchParams;
  const selections = await getReviewSelections(params.course, params.professor);
  const year = new Date().getUTCFullYear();
  return (
    <>
      <SiteHeader />
      <main className="page-shell flex-1 py-6 sm:py-12">
        <div className="review-form mb-5">
          <h1 className="reading-title">Leave a little advice.</h1>
          <p className="mt-2 text-sm text-[var(--muted)]">Anonymous. No account needed.</p>
        </div>
        <AnonymousReviewForm initialCourse={selections.course} initialProfessor={selections.professor} currentYear={year} />
      </main>
      <SiteFooter />
    </>
  );
}
