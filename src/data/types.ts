export type SiteStats = {
  courses: number;
  professors: number;
  reviews: number;
  comments: number;
};

export type CourseSummary = {
  id: string;
  catalogSource?: "legacy_eagleeval" | "historical_archive";
  catalogEvidence?: { url: string; label: string }[];
  code: string;
  title: string;
  subject: string;
  college: string | null;
  description: string;
  reviewCount: number;
  courseOverall: number | null;
  instructorOverall: number | null;
  commentCount: number;
};

export type ProfessorSummary = {
  id: string;
  catalogSource?: "legacy_eagleeval" | "external_rmp";
  name: string;
  titles: string[];
  education: string[];
  phone: string | null;
  email: string | null;
  office: string | null;
  photoUrl: string | null;
  reviewCount: number;
  courseOverall: number | null;
  instructorOverall: number | null;
  commentCount: number;
};

export type SearchResults = {
  courses: CourseSummary[];
  professors: ProfessorSummary[];
};

export type MetricValue = {
  label: string;
  value: number | null;
  description?: string;
  sampleCount?: number;
};

export type InstructorCourseRow = {
  latestSemester: string | null;
  id: string;
  name: string;
  titles: string[];
  reviewCount: number;
  courseOverall: number | null;
  instructorOverall: number | null;
};

export type ProfessorCourseRow = {
  id: string;
  code: string;
  title: string;
  subject: string;
  reviewCount: number;
  courseOverall: number | null;
  instructorOverall: number | null;
};

export type ProfessorEvaluationRow = {
  id: string;
  semester: string;
  section: number | null;
  courseId: string | null;
  courseCode: string;
  courseTitle: string | null;
  courseOverall: number | null;
  instructorOverall: number | null;
  source: string;
  submittedAt: string | null;
};

export type StudentComment = {
  finalGrade?: string | null;
  semester: string | null;
  id: string;
  message: string;
  wouldTakeAgain: boolean | null;
  createdAt: string;
  professorId: string;
  professorName: string;
  courseId: string | null;
  courseCode: string | null;
  courseTitle: string | null;
  source: string;
  sourceUrl?: string;
  contextNote?: string | null;
};

export type RmpReviewsPage = {
  status: "matched" | "not_found" | "ambiguous";
  profile: { name: string; url: string; ratingCount: number } | null;
  comments: StudentComment[];
  hasNextPage: boolean;
  endCursor: string | null;
  courseCode: string | null;
};

export type EvaluationRecord = {
  id: string;
  semester: string;
  section: number | null;
  sectionCode: string | null;
  courseOverall: number | null;
  instructorOverall: number | null;
  courseId: string | null;
  courseCode: string;
  courseTitle: string | null;
  professorId: string | null;
  professorName: string;
  source: string;
  submittedAt: string | null;
  metrics: MetricValue[];
};

export type ReviewSelection = {
  id: string;
  primary: string;
  secondary: string;
};

export type SemesterSummary = {
  semester: string;
  reviewCount: number;
  courseOverall: number | null;
  instructorOverall: number | null;
};

export type CourseDetail = {
  course: CourseSummary;
  metrics: MetricValue[];
  instructors: InstructorCourseRow[];
  comments: StudentComment[];
  semesters: SemesterSummary[];
};

export type ProfessorDetail = {
  professor: ProfessorSummary;
  metrics: MetricValue[];
  courses: ProfessorCourseRow[];
  comments: StudentComment[];
  evaluations: ProfessorEvaluationRow[];
};

export type PaginatedResult<T> = {
  items: T[];
  page: number;
  pageSize: number;
  total: number;
  totalPages: number;
  query: string;
};
