import type { ReactElement } from "react";
import { renderToString } from "react-dom/server";
import { LandingContent } from "@/pages/landing";
import PrivacyPage, { TermsPage } from "@/pages/privacy";
import SupportPage from "@/pages/support";
import DeleteAccountPage from "@/pages/delete-account";
import NotFound from "@/pages/not-found";

/**
 * The public pages, saved as HTML at build time by scripts/prerender.mjs so search engines and link previews can read
 * them without running the app. Add a page here, in api-server/src/lib/webApps.ts and in public/sitemap.xml.
 */
export interface PublicPage {
  file: string;
  /** Address on kurspal.com. The 404 page has none. */
  path: string | null;
  title: string;
  description: string;
  html: string;
  jsonLd?: object;
}

const noop = () => {};

const page = (file: string, path: string | null, title: string, description: string, element: ReactElement, jsonLd?: object): PublicPage => ({
  file, path, title, description, html: renderToString(element), jsonLd,
});

export const pages: PublicPage[] = [
  page(
    "home.html", "/", "Kurspal: AI Study Companion for College Courses",
    "Upload your syllabus and notes. Kurspal breaks down assignments, explains hard topics and quizzes you on your own course. Free on the web, iPhone and Android.",
    <LandingContent signUp={noop} signIn={noop} />,
    {
      "@context": "https://schema.org",
      "@type": "SoftwareApplication",
      name: "Kurspal",
      url: "https://kurspal.com/",
      applicationCategory: "EducationalApplication",
      operatingSystem: "Web, iOS, Android",
      offers: { "@type": "Offer", price: "0", priceCurrency: "USD" },
    },
  ),
  page("privacy.html", "/privacy", "Privacy Policy | Kurspal", "What Kurspal collects, how it is used, which services process it, and how to delete your data.", <PrivacyPage />),
  page("terms.html", "/terms", "Terms of Service | Kurspal", "The terms for using Kurspal, including academic integrity, AI-generated content and subscriptions.", <TermsPage />),
  page("support.html", "/support", "Help & Support | Kurspal", "Answers about courses, daily limits, subscriptions and privacy in Kurspal, and how to contact us.", <SupportPage />),
  page("delete-account.html", "/delete-account", "Delete Your Account | Kurspal", "How to delete your Kurspal account and data, what is removed, and what may be kept.", <DeleteAccountPage />),
  page("404.html", null, "Page not found | Kurspal", "This page doesn't exist.", <NotFound />),
];
