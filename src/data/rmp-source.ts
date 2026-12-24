import { rmpGrade } from "../../scripts/lib/rmp-grades.mjs";

// Request IDs and grades before fetching text. The displayed rating counts can lag, even at zero.
export const BC_SCHOOL = "U2Nob29sLTEyMg==";
export const SOURCE = "https://www.ratemyprofessors.com/search/professors/122";
const indexQuery = `query EagleEvalsIndex($schoolID: ID!, $after: String, $size: Int!) {
  newSearch { teachers(query: {schoolID: $schoolID, text: ""}, first: $size, after: $after) {
    resultCount pageInfo { hasNextPage endCursor }
    edges { node { id legacyId firstName lastName department numRatings school { id name }
      ratings(first: 100) { edges { node { id grade } } pageInfo { hasNextPage endCursor } }
    } }
  } }
}`;
const nextQuery = `query EagleEvalsMore($id: ID!, $after: String!) {
  node(id: $id) { ... on Teacher { id school { id }
    ratings(first: 100, after: $after) { edges { node { id grade } } pageInfo { hasNextPage endCursor } }
  } }
}`;

export type Teacher = {
  id: string; legacyId: number; firstName: string; lastName: string;
  department: string | null; numRatings: number; school: { id: string; name: string };
};
export type Rating = {
  id: string; legacyId: number; class: string | null; comment: string; date: string;
  grade: string | null; wouldTakeAgain: string | null; teacher: { id: string; school: { id: string } };
};
type Page<T> = { edges: { node: T }[]; pageInfo: { hasNextPage: boolean; endCursor: string | null } };
type Profile = Teacher & { ratings: Page<{ id: string; grade: string | null }> };
type Index = { newSearch: { teachers: Page<Profile> & { resultCount: number } } };
export type RequestData = <T>(query: string, variables: Record<string, string | number | null>) => Promise<T>;

export class SourceError extends Error {}

export function sourceClient() {
  const deadline = Date.now() + 150_000;
  let started = 0, calls = 0;
  const request: RequestData = async <T>(query: string, variables: Record<string, string | number | null>) => {
    if (++calls > 100 || Date.now() > deadline) throw new SourceError("budget");
    const wait = started + 500 - Date.now();
    if (wait > 0) await new Promise(resolve => setTimeout(resolve, wait));
    started = Date.now();
    const response = await fetch("https://www.ratemyprofessors.com/graphql", {
      method: "POST", cache: "no-store", redirect: "error", signal: AbortSignal.timeout(12_000),
      headers: { "Content-Type": "application/json", "User-Agent": "EagleEvals/1.0 (+https://eagleevals.com)" },
      body: JSON.stringify({ query, variables }),
    });
    if (!response.ok) throw new SourceError("http_" + response.status);
    const body = await response.json();
    if (body.errors?.length || !body.data) throw new SourceError("provider");
    return body.data as T;
  };
  return { request, calls: () => calls };
}

function checkId(id: string, kind: string, legacy?: number) {
  const decoded = Buffer.from(id, "base64").toString();
  if (!new RegExp("^" + kind + "-[1-9][0-9]*$").test(decoded) || Buffer.from(decoded).toString("base64") !== id
    || (legacy !== undefined && (!Number.isSafeInteger(legacy) || decoded !== kind + "-" + legacy))) {
    throw new SourceError("identity");
  }
}

function cursor<T>(page: Page<T>, seen: Set<string>) {
  const { hasNextPage, endCursor } = page.pageInfo;
  if (hasNextPage === false) return null;
  if (hasNextPage !== true || !page.edges.length || !endCursor || seen.has(endCursor)) throw new SourceError("cursor");
  seen.add(endCursor);
  return endCursor;
}

export async function scanSchool(request: RequestData) {
  const teachers = new Map<string, Teacher>();
  const owners = new Map<string, string>();
  const grades = new Map<string, string | null>();
  let total = 0;
  // Ties in the directory sort can straddle page boundaries twice. A second
  // page size shifts those boundaries. Never infer completeness from page count.
  for (const size of [100, 91, 83]) {
    let after: string | null = null;
    const seen = new Set<string>();
    do {
      const result: Index = await request<Index>(indexQuery, { schoolID: BC_SCHOOL, after, size });
      const page: Index["newSearch"]["teachers"] = result.newSearch.teachers;
      if (!Number.isSafeInteger(page.resultCount) || page.resultCount <= 0 || (total && total !== page.resultCount)) {
        throw new SourceError("inventory");
      }
      total = page.resultCount;
      for (const { node } of page.edges) {
        const { ratings, ...teacher } = node;
        checkId(teacher.id, "Teacher", teacher.legacyId);
        if (teacher.school.id !== BC_SCHOOL || !teacher.firstName.trim() || !teacher.lastName.trim()
          || !Number.isSafeInteger(teacher.numRatings) || teacher.numRatings < 0) throw new SourceError("profile");
        if (teachers.has(teacher.id)) continue;
        teachers.set(teacher.id, teacher);
        let reviews = ratings;
        const cursors = new Set<string>();
        while (true) {
          for (const { node: rating } of reviews.edges) {
            checkId(rating.id, "Rating");
            if (owners.has(rating.id) && owners.get(rating.id) !== teacher.id) throw new SourceError("conflict");
            owners.set(rating.id, teacher.id);
            if (rating.grade === null || typeof rating.grade === "string") {
              const grade = rmpGrade(rating.grade);
              if (grades.has(rating.id) && grades.get(rating.id) !== grade) throw new SourceError("grade_conflict");
              grades.set(rating.id, grade);
            }
          }
          const more = cursor(reviews, cursors);
          if (!more) break;
          const result = await request<{ node: Profile }>(nextQuery, { id: teacher.id, after: more });
          if (result.node.id !== teacher.id || result.node.school.id !== BC_SCHOOL) throw new SourceError("profile");
          reviews = result.node.ratings;
        }
      }
      after = cursor(page, seen);
    } while (after);
    if (teachers.size === total) break;
  }
  if (teachers.size !== total || !owners.size) throw new SourceError("incomplete");
  return { teachers, owners, grades };
}

// A few public ratings are accessible by ID but missing from the directory.
// Check at most one extra batch. A missing node is never evidence of a grade change.
export async function lookupUnlistedGrades(request: RequestData, ids: string[]) {
  const batch = ids.slice(0, 15);
  if (!batch.length) return [];
  const vars = batch.map((_, i) => `$id${i}:ID!`).join(",");
  const fields = batch.map((_, i) => `r${i}:node(id:$id${i}){... on Rating {
    id grade teacher { id school { id } }
  }}`).join("\n");
  const result = await request<Record<string, Pick<Rating, "id" | "grade" | "teacher"> | null>>(
    `query EagleEvalsGrades(${vars}){${fields}}`, Object.fromEntries(batch.map((id, i) => ["id" + i, id])));
  return batch.flatMap((id, i) => {
    const rating = result["r" + i];
    if (!rating) return [];
    if (rating.id !== id || rating.teacher?.school?.id !== BC_SCHOOL) throw new SourceError("identity");
    if (rating.grade !== null && typeof rating.grade !== "string") return [];
    return [{ id, teacher: rating.teacher.id, grade: rmpGrade(rating.grade) }];
  });
}

export async function fetchMissing(request: RequestData, owners: Map<string, string>, ids: string[]) {
  const reviews: Rating[] = [];
  for (let i = 0; i < ids.length; i += 15) {
    const batch = ids.slice(i, i + 15);
    const vars = batch.map((_, j) => `$id${j}:ID!`).join(",");
    const fields = batch.map((_, j) => `r${j}:node(id:$id${j}){... on Rating {
      id legacyId class comment date wouldTakeAgain grade helpfulRating clarityRating difficultyRating
      teacher { id school { id } }
    }}`).join("\n");
    const result = await request<Record<string, Rating>>(`query EagleEvalsNew(${vars}){${fields}}`,
      Object.fromEntries(batch.map((id, j) => ["id" + j, id])));
    batch.forEach((id, j) => {
      const review = result["r" + j];
      if (!review || review.id !== id || review.teacher.id !== owners.get(id) || review.teacher.school.id !== BC_SCHOOL
        || typeof review.comment !== "string" || !(review.class === null || typeof review.class === "string")
        || !Number.isSafeInteger(review.legacyId)) throw new SourceError("review");
      checkId(id, "Rating", review.legacyId);
      reviews.push(review);
    });
  }
  return reviews;
}
