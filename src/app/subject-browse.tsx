"use client";

import { useId, useState, type ReactNode } from "react";
import Link from "next/link";
import { CatalogPicker } from "@/components/catalog-picker";
import type { ReviewSelection } from "@/data/types";
import styles from "./home.module.css";

export function SubjectGroup({ name, initiallyOpen, children }: {
  name: string; initiallyOpen: boolean; children: ReactNode;
}) {
  const listId = useId();
  const [open, setOpen] = useState(initiallyOpen);
  return <div className={styles.subjectGroup}>
    <h3>
      <span>{name}</span>
      <button type="button" aria-expanded={open} aria-controls={listId} onClick={() => setOpen(!open)}>
        {name}<span className="fold-mark" aria-hidden="true" />
      </button>
    </h3>
    <ul id={listId} data-open={open}>{children}</ul>
  </div>;
}

export function ReviewNote() {
  const [course, setCourse] = useState<ReviewSelection | null>(null);
  const [open, setOpen] = useState(false);
  return <aside className={styles.note} aria-label="Write an anonymous review">
    <p>What do you wish you’d known <span>before class?
      <svg viewBox="0 0 130 10" preserveAspectRatio="none" aria-hidden="true">
        <path d="M2 8 Q60 -2 128 5 Q90 3 14 9" fill="currentColor" />
      </svg>
    </span></p>
    <details onToggle={event => setOpen(event.currentTarget.open)}>
      <summary>Write an anonymous review</summary>
      <div className={styles.startReview}>
        {open ? <CatalogPicker kind="course" label="Which class did you take?" selected={course} onSelect={setCourse} /> : null}
        <Link href={course ? `/review?course=${encodeURIComponent(course.id)}` : "/review"}>
          {course ? `Continue with ${course.primary}` : "Open the full review form"}
        </Link>
      </div>
    </details>
  </aside>;
}
