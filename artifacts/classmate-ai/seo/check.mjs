import { existsSync } from "node:fs";
import { join } from "node:path";
import { POSTS_DIR, ROOT, readFrontMatter, renderMarkdown } from "../scripts/blog.mjs";

/** Wording Kurspal never uses: promises a result, or sells hiding AI use from a school. */
const BANNED = /\b(undetect\w*|(bypass|beat|avoid|fool|trick)(ing|s)? (the )?(AI )?(detect\w*|turnitin|gptzero)|humaniz(e|er|es|ing)|won.t get caught|guarantee[ds]?|(write|writes|do|does) your (essay|homework|assignment) for you|not AI[- ]written|(get|earn) (an |straight )?A.?s?\b(?= (fast|easily|without)))/i;
/** Universities, government sites and journals. */
const SOURCE = /https:\/\/([\w-]+\.)+(edu|gov|ac\.uk)\/|https:\/\/(doi\.org|link\.springer\.com|journals\.sagepub\.com)\//g;
const PAGES = ["/", "/blog", "/privacy", "/terms", "/support", "/sign-up"];

/** Problems that must be fixed before a post can be approved. An empty list means it passed. */
export function checkPost(source) {
  let post;
  try {
    post = readFrontMatter(source);
  } catch (error) {
    return [error.message];
  }
  const { meta, body } = post;
  const problems = [];
  const add = (bad, message) => { if (bad) problems.push(message); };

  add(!meta.title || meta.title.length > 65, "The title must be 1 to 65 characters.");
  add(!meta.description || meta.description.length < 70 || meta.description.length > 160, "The description must be 70 to 160 characters.");
  add(!meta.keyword, "Add the keyword from keywords.csv.");
  add((body.match(/^# /gm) ?? []).length !== 1, "The post needs exactly one main heading (a line starting with #).");
  add(/\bTODO\b|\{\{/.test(source), "There are still TODO notes or unfilled blanks.");
  const words = body.split(/\s+/).length;
  add(words < 600, `The post has ${words} words; write at least 600.`);

  const banned = `${meta.title} ${meta.description} ${body}`.match(BANNED);
  add(!!banned, `Remove the wording "${banned?.[0]}": it promises a result or is about hiding AI use.`);
  add(/\bAI\b|Kurspal/.test(body) && !/school.s rules|instructor.s rules|syllabus says/i.test(body), "The post mentions AI or Kurspal, so it must tell readers to check their school's rules.");
  add(new Set(body.match(SOURCE)).size < 2, "Link at least two different sources (a university, government site or journal).");

  for (const link of new Set([...body.matchAll(/\]\((\/[^)#]*)/g)].map((m) => m[1]))) {
    const known = PAGES.includes(link) || (/^\/[\w.-]+$/.test(link) && existsSync(join(ROOT, "public", link)))
      || (link.startsWith("/blog/") && existsSync(join(POSTS_DIR, `${link.slice(6)}.md`)));
    add(!known, `The link ${link} doesn't lead to a page on the site.`);
  }
  // A link the page can't turn into a real link (http, a typo) would show up as raw brackets.
  add(/\]\(/.test(renderMarkdown(body)), "A link isn't in the form [text](https://…) or [text](/page).");
  return problems;
}
