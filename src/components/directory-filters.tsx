"use client";

import Form from "next/form";
import { SearchIcon } from "@/components/icons";
import styles from "./directory.module.css";

type Props = {
  directory: "courses" | "professors";
  query: string;
  subject?: string;
  sort: string;
  min: number;
  writtenOnly: boolean;
  count: string;
};

export function DirectoryFilters({ directory, query, subject, sort, min, writtenOnly, count }: Props) {
  const courses = directory === "courses";
  const active = Number(sort !== "evidence") + Number(min > 0);
  return <Form action={`/${directory}`} role="search" aria-label={`Filter ${directory}`} className={styles.form}>
    {courses && subject ? <input type="hidden" name="subject" value={subject} /> : null}
    <div className={styles.search}>
      <button type="submit" aria-label={`Search ${directory}`}><SearchIcon width={19} height={19} /></button>
      <input type="search" name="q" key={query} defaultValue={query} maxLength={160}
        aria-label={courses ? "Course code, title, or subject" : "Professor name"}
        placeholder={courses ? "Course name or code" : "Professor name"} />
    </div>
    <details className={styles.filters} data-active={active > 0}>
      <summary>Filters{active ? ` (${active})` : ""}<span className="fold-mark" aria-hidden="true" /></summary>
      <div className={styles.options}>
        <label><span className="form-label">Order by</span>
          <select name="sort" key={sort} defaultValue={sort} className="form-control" onChange={event => event.currentTarget.form?.requestSubmit()}>
            <option value="evidence">Most evaluations</option>
            {courses ? <>
              <option value="rating">Highest course rating</option>
              <option value="instructor">Highest instructor rating</option>
              <option value="name">Course code A–Z</option>
            </> : <>
              <option value="comments">Most written reviews</option>
              <option value="rating">Highest instructor rating</option>
              <option value="course">Highest course rating</option>
              <option value="name">Name A–Z</option>
            </>}
          </select>
        </label>
        <label><span className="form-label">{courses ? "Minimum rating" : "Minimum instructor rating"}</span>
          <select name="min" key={min} defaultValue={min} className="form-control" onChange={event => event.currentTarget.form?.requestSubmit()}>
            <option value="0">Any rating</option>
            <option value="4">4.0 and above</option>
            <option value="4.5">4.5 and above</option>
          </select>
        </label>
      </div>
    </details>
    <div className={styles.status}>
      <label><input type="checkbox" name="written" value="1" key={String(writtenOnly)} defaultChecked={writtenOnly}
        onChange={event => event.currentTarget.form?.requestSubmit()} />With written reviews</label>
      <span aria-live="polite">{count}</span>
    </div>
    <noscript><button type="submit" className="button-primary">Apply filters</button></noscript>
  </Form>;
}
