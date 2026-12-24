"use client";

import { usePathname } from "next/navigation";
import { SearchIcon } from "@/components/icons";
import Link from "next/link";
import { BrandMark } from "@/components/brand-mark";
import { SearchBox } from "@/components/search-box";
import styles from "./site-header.module.css";

export function Brand() {
  return (
    <div className={styles.brand}>
      <Link href="/" className={styles.wordmark} aria-label="EagleEvals home">
        <BrandMark className={styles.mark} /><span>eagleevals</span>
      </Link>
      <small className={styles.independence}>Independent of Boston College</small>
    </div>
  );
}

const sections = [
  ["/courses", "Courses"],
  ["/professors", "Professors"],
  ["/comments", "Reviews"],
  ["/evaluations", "Ratings"],
];

export function SiteHeader({ showSearch = true }: { showSearch?: boolean }) {
  const pathname = usePathname();
  const writing = pathname === "/review";
  return (
    <header className={styles.header}>
      <div className={`page-shell ${styles.inner}`}>
        <Brand />
        {showSearch ? <>
          <div className={styles.search}><SearchBox compact /></div>
          <Link className={styles.mobileSearch} href="/search" aria-label="Find a course or professor"><SearchIcon className="size-5" /></Link>
        </> : null}
        <nav className={styles.nav} aria-label="Primary navigation">
          {sections.map(([href, label]) => (
            <Link key={href} href={href} aria-current={pathname === href ? "page" : pathname.startsWith(href + "/") ? "location" : undefined}>
              {label}
            </Link>
          ))}
        </nav>
        <Link className={styles.review} href={writing ? "/comments" : "/review"}>{writing ? "Read reviews" : "Write a review"}</Link>
      </div>
    </header>
  );
}
