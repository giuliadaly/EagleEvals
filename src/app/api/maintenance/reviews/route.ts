import { timingSafeEqual } from "node:crypto";
import { database } from "@/data/database";
import { expireCatalogData, expireReviewData } from "@/data/public-cache";
import { runReviewSweep } from "@/data/review-sweep";
import { SourceError } from "@/data/rmp-source";

export const maxDuration = 180;
const response = (body: object, status = 200) => Response.json(body, {
  status, headers: { "Cache-Control": "private, no-store", "X-Robots-Tag": "noindex" },
});

export async function POST(request: Request) {
  const secret = process.env.CRON_SECRET;
  if (process.env.VERCEL_ENV !== "production" || process.env.VERCEL_PROJECT_ID !== "prj_MoA1hH4qw5ndY372t5UTU42diXtY"
    || !secret || secret.length < 16) return response({ error: "Unavailable" }, 404);
  const expected = Buffer.from("Bearer " + secret);
  const actual = Buffer.from(request.headers.get("authorization") ?? "");
  if (actual.length !== expected.length || !timingSafeEqual(actual, expected)) return response({ error: "Unauthorized" }, 401);
  try {
    const result = await runReviewSweep(database());
    if (!result.skipped && (result.published || result.gradesUpdated)) {
      expireReviewData();
      if (result.newProfessors) expireCatalogData();
    }
    console.info("bc-review-sweep", result);
    return response(result);
  } catch (error) {
    const reason = error instanceof SourceError ? error.message : "unexpected";
    console.error("bc-review-sweep", { reason });
    return response({ error: "Sweep failed", reason }, 503);
  }
}
