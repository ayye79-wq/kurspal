import { afterEach, beforeEach, describe, expect, it, vi } from "vitest";
import request from "supertest";
import { readFileSync } from "node:fs";
import { ai, fakeClerk, fakeOpenAI, fakeStripeClient, stripe } from "./helpers";

vi.mock("@workspace/db", async () => (await import("./helpers")).createTestDb());
vi.mock("@workspace/integrations-openai-ai-server", () => ({ openai: fakeOpenAI }));
vi.mock("@clerk/express", () => fakeClerk);
vi.mock("../src/stripeClient", () => fakeStripeClient);

const { default: app } = await import("../src/app");
const { db, chatsTable, chatMessagesTable, aiUsageTable, usersTable, courseMaterialsTable, toneProfilesTable } = await import("@workspace/db");
const { getUsageToday, hasActivePremium, usageDate, FREE_DAILY_AI_LIMIT } = await import("../src/lib/premium");
const { eq } = await import("drizzle-orm");
const { chooseText, MAX_MATERIAL_CHARS } = await import("../src/lib/courseContext");
const { MAX_REQUESTS } = await import("../src/middlewares/aiGuards");
const { DAILY_CEILING } = await import("../src/lib/aiUsage");
const { readAiAnswer } = await import("../../../lib/api-client-react/src/sse");
const { htmlToText } = await import("../src/lib/readDocument");

let n = 0;
// A fresh Clerk user id per test keeps tests independent without resetting the database.
const newUser = () => `user_test_${++n}_${Date.now()}`;
const as = (userId: string) => ({ "x-test-user": userId, "x-timezone": "America/Chicago" });

async function createCourse(userId: string, name = "Biology 101") {
  const res = await request(app).post("/api/courses").set(as(userId)).send({ name });
  expect(res.status).toBe(201);
  return res.body as { id: number };
}

async function chat(userId: string, courseId?: number) {
  return request(app)
    .post("/api/ai/chat")
    .set(as(userId))
    .send({ courseId, messages: [{ role: "user", content: "Explain mitosis" }] });
}

beforeEach(() => {
  ai.fail = false;
  ai.ownStory = false;
  ai.cutOff = false;
  ai.tooLong = false;
  ai.answer = "Here is an answer.";
  ai.calls = [];
});

describe("sign-in", () => {
  it("rejects requests without a signed-in user", async () => {
    expect((await request(app).get("/api/courses")).status).toBe(401);
    expect((await request(app).post("/api/ai/chat").send({ messages: [] })).status).toBe(401);
  });
});

describe("course list", () => {
  it("counts each course's own materials and discussions", async () => {
    const alice = newUser();
    const bob = newUser();
    const biology = await createCourse(alice, "Biology");
    const empty = await createCourse(alice, "Empty");
    const bobs = await createCourse(bob, "Bob's");
    await db.insert(courseMaterialsTable).values([
      { courseId: biology.id, title: "A", materialType: "notes", content: "a" },
      { courseId: biology.id, title: "B", materialType: "notes", content: "b" },
      { courseId: bobs.id, title: "C", materialType: "notes", content: "c" },
    ]);
    const saved = await request(app).post("/api/assignments").set(as(alice)).send({ title: "Week 1", prompt: "Discuss", courseId: biology.id });
    expect(saved.status).toBe(201);

    const list = (await request(app).get("/api/courses").set(as(alice))).body as { id: number }[];
    expect(list).toHaveLength(2);
    expect(list.find((c) => c.id === biology.id)).toMatchObject({ name: "Biology", materialCount: 2, assignmentCount: 1 });
    expect(list.find((c) => c.id === empty.id)).toMatchObject({ materialCount: 0, assignmentCount: 0 });
  });
});

describe("editing a course", () => {
  it("changes only what was sent, only for its owner, and refuses an empty change", async () => {
    const alice = newUser();
    const { id } = await createCourse(alice, "Biology");
    const edit = (user: string, change: object) => request(app).put(`/api/courses/${id}`).set(as(user)).send(change);
    expect((await edit(alice, { term: "Fall" })).body).toMatchObject({ name: "Biology", term: "Fall" });
    expect((await edit(alice, { term: "" })).body.term).toBe("");
    expect((await edit(alice, {})).status).toBe(400);
    expect((await edit(newUser(), { name: "Mine" })).status).toBe(404);
  });
});

describe("data isolation", () => {
  it("never shows one student's course to another", async () => {
    const alice = newUser();
    const bob = newUser();
    const course = await createCourse(alice);

    expect((await request(app).get(`/api/courses/${course.id}`).set(as(bob))).status).toBe(404);
    const list = await request(app).get("/api/courses").set(as(bob));
    expect(list.body).toEqual([]);
    const rename = await request(app).put(`/api/courses/${course.id}`).set(as(bob)).send({ name: "Mine now" });
    expect(rename.status).toBe(404);
    expect((await request(app).delete(`/api/courses/${course.id}`).set(as(bob))).status).toBe(404);
    expect((await request(app).get(`/api/courses/${course.id}`).set(as(alice))).body.name).toBe("Biology 101");
  });

  it("won't let another student delete or read materials", async () => {
    const alice = newUser();
    const bob = newUser();
    const course = await createCourse(alice);
    const added = await request(app)
      .post(`/api/courses/${course.id}/materials`)
      .set(as(alice))
      .send({ title: "Week 1 notes", content: "Cells divide by mitosis.", materialType: "notes" });
    expect(added.status).toBe(201);

    expect((await request(app).get(`/api/courses/${course.id}/materials`).set(as(bob))).status).toBe(404);
    const del = await request(app).delete(`/api/courses/${course.id}/materials/${added.body.id}`).set(as(bob));
    expect(del.status).toBe(404);
    const rows = await db.select().from(courseMaterialsTable).where(eq(courseMaterialsTable.id, added.body.id));
    expect(rows).toHaveLength(1);
  });

  it("won't attach an assignment to another student's course", async () => {
    const alice = newUser();
    const bob = newUser();
    const course = await createCourse(alice);
    const res = await request(app)
      .post("/api/assignments")
      .set(as(bob))
      .send({ courseId: course.id, title: "Essay", prompt: "Write about cells" });
    expect(res.status).toBe(404);
  });

  it("keeps another student's course out of the AI's context", async () => {
    const alice = newUser();
    const bob = newUser();
    const course = await createCourse(alice, "Secret Seminar");
    expect((await chat(bob, course.id)).status).toBe(200);
    expect(JSON.stringify(ai.calls.at(-1))).not.toContain("Secret Seminar");
    expect((await chat(alice, course.id)).status).toBe(200);
    expect(JSON.stringify(ai.calls.at(-1))).toContain("Secret Seminar");
  });

  it("lets a student delete their account and everything in it", async () => {
    const alice = newUser();
    await createCourse(alice);
    expect((await request(app).delete("/api/me").set(as(alice))).status).toBe(204);
    expect((await request(app).get("/api/courses").set(as(alice))).body).toEqual([]);
  });
});

describe("free daily limit", () => {
  async function waitForUsage(userId: string, expected: number) {
    await vi.waitFor(async () => expect(await getUsageToday(userId, "America/Chicago")).toBe(expected));
  }

  it("allows the free limit, then answers 429", async () => {
    const student = newUser();
    for (let i = 1; i <= FREE_DAILY_AI_LIMIT; i++) {
      expect((await chat(student)).status).toBe(200);
      await waitForUsage(student, i);
    }
    const blocked = await chat(student);
    expect(blocked.status).toBe(429);
    expect(blocked.body.code).toBe("daily_limit");
  });

  it("doesn't count requests the AI failed to answer", async () => {
    const student = newUser();
    ai.fail = true;
    const res = await chat(student);
    expect(res.status).toBe(200);
    expect(res.text).toContain("Couldn't reach the AI");
    await new Promise((r) => setTimeout(r, 50));
    expect(await getUsageToday(student, "America/Chicago")).toBe(0);
  });

  it("gives active premium unlimited use, and limits expired premium", async () => {
    const premium = newUser();
    const expired = newUser();
    await db.insert(usersTable).values([
      { id: premium, isPremium: true, premiumExpiresAt: new Date(Date.now() + 86_400_000) },
      { id: expired, isPremium: true, premiumExpiresAt: new Date(Date.now() - 1000) },
    ]);
    const { dailyUsageTable } = await import("@workspace/db");
    const today = usageDate("America/Chicago");
    await db.insert(dailyUsageTable).values([
      { userId: premium, usageDate: today, count: FREE_DAILY_AI_LIMIT },
      { userId: expired, usageDate: today, count: FREE_DAILY_AI_LIMIT },
    ]);
    expect((await chat(premium)).status).toBe(200);
    expect((await chat(expired)).status).toBe(429);
  });

  it("remembers the student's time zone", async () => {
    const student = newUser();
    await chat(student);
    const [row] = await db.select().from(usersTable).where(eq(usersTable.id, student));
    expect(row.timeZone).toBe("America/Chicago");
  });
});

describe("web purchases", () => {
  it("turns premium on when Stripe reports a completed checkout", async () => {
    const student = newUser();
    await db.insert(usersTable).values({ id: student });
    const event = {
      type: "checkout.session.completed",
      data: { object: { metadata: { userId: student }, payment_status: "paid", subscription: "sub_123", customer: "cus_123" } },
    };
    const res = await request(app)
      .post("/api/stripe/webhook")
      .set("stripe-signature", "t=1,v1=verified-by-library")
      .set("content-type", "application/json")
      .send(JSON.stringify(event));
    expect(res.status).toBe(200);
    const [row] = await db.select().from(usersTable).where(eq(usersTable.id, student));
    expect(row.isPremium).toBe(true);
    expect(row.stripeSubscriptionId).toBe("sub_123");
  });

  it("restores premium from Stripe for a subscriber whose webhook was missed", async () => {
    const student = newUser();
    await db.insert(usersTable).values({ id: student, stripeCustomerId: "cus_missed" });
    const { dailyUsageTable } = await import("@workspace/db");
    await db.insert(dailyUsageTable).values({ userId: student, usageDate: usageDate("America/Chicago"), count: FREE_DAILY_AI_LIMIT });
    stripe.liveSubscriptionFor = "cus_missed";
    try {
      expect((await chat(student)).status).toBe(200);
      const [row] = await db.select().from(usersTable).where(eq(usersTable.id, student));
      expect(row.isPremium).toBe(true);
    } finally {
      stripe.liveSubscriptionFor = null;
    }
  });
});

describe("honest drafts", () => {
  const draft = async (prompt: string, courseId?: number, user = newUser()) => {
    const res = await request(app).post("/api/ai/draft").set(as(user)).send({ prompt, courseId });
    expect(res.status).toBe(200);
    return { text: res.text, rules: String(ai.calls.at(-1)!.at(-1)!.content) };
  };

  it("leaves blanks instead of inventing the student's story", async () => {
    ai.ownStory = true;
    const { text, rules } = await draft("Describe a time you worked in a team.");
    expect(text).toContain("fill in the [blanks]");
    expect(rules).toContain("must not tell one");
  });

  it("adds no note and allows no anecdotes for an ordinary question", async () => {
    const { text, rules } = await draft("Should schools ban phones?");
    expect(text).not.toContain("Note from Kurspal");
    expect(rules).toContain("Don't describe anything you did");
  });

  it("says so when it hasn't seen the reading, unless the course has notes", async () => {
    const without = await draft("Use one idea from this week's reading.");
    expect(without.text).toContain("I haven't seen your reading");
    expect(without.rules).toContain("You have not seen any class reading");

    const student = newUser();
    const course = await createCourse(student);
    expect((await draft("Use one idea from this week's reading.", course.id, student)).text).toContain("I haven't seen your reading");
    await db.insert(courseMaterialsTable).values({ courseId: course.id, title: "Week 5", materialType: "notes", content: "Echo chambers" });
    const withNotes = await draft("Use one idea from this week's reading.", course.id, student);
    expect(withNotes.text).not.toContain("I haven't seen");
    expect(withNotes.rules).toContain("only for points that appear in the course context");
  });

  it("shows no note when the AI fails", async () => {
    ai.fail = true;
    expect((await draft("Use one idea from this week's reading.")).text).not.toContain("Note from Kurspal");
  });
});

describe("web billing", () => {
  it("opens Stripe's billing page for the signed-in student only, and reuses its settings", async () => {
    const student = newUser();
    expect((await request(app).post("/api/stripe/portal")).status).toBe(401);
    expect((await request(app).post("/api/stripe/portal").set(as(student))).status).toBe(404);

    await db.insert(usersTable).values({ id: student, stripeCustomerId: "cus_portal", stripeSubscriptionId: "sub_portal" });
    for (let i = 0; i < 2; i++) {
      const res = await request(app).post("/api/stripe/portal").set(as(student)).send({ customer: "cus_someone_else" });
      expect([res.status, res.body.url]).toEqual([200, "https://billing.stripe.com/p/session/test"]);
    }
    expect(stripe.portalConfigurations).toHaveLength(1);
    expect(stripe.portalSessions.at(-1)).toMatchObject({ customer: "cus_portal", configuration: "bpc_1" });
    expect((await request(app).get("/api/me/usage").set(as(student))).body.webBilling).toBe(true);
    expect((await request(app).get("/api/me/usage").set(as(newUser()))).body.webBilling).toBe(false);
  });
});

describe("deleting an account with a web subscription", () => {
  const subscriber = async () => {
    const id = newUser();
    await db.insert(usersTable).values({ id, isPremium: true, stripeCustomerId: `cus_${id}`, stripeSubscriptionId: `sub_${id}` });
    return id;
  };
  const exists = async (id: string) => (await db.select().from(usersTable).where(eq(usersTable.id, id))).length === 1;

  it("stops billing and unlinks AI usage records", async () => {
    const student = await subscriber();
    await db.insert(aiUsageTable).values({ userId: student, feature: "chat", model: "test-unlink" });
    expect((await request(app).delete("/api/me").set(as(student))).status).toBe(204);
    expect(stripe.deletedCustomers).toContain(`cus_${student}`);
    expect(await exists(student)).toBe(false);
    const usage = await db.select().from(aiUsageTable).where(eq(aiUsageTable.model, "test-unlink"));
    expect(usage.map((u) => u.userId)).toEqual([null]);
  });

  it("keeps the account when Stripe fails, and goes ahead when the customer is already gone", async () => {
    const student = await subscriber();
    fakeClerk.clerkClient.users.deleteUser.mockClear();
    try {
      stripe.deleteError = "api_error";
      expect((await request(app).delete("/api/me").set(as(student))).status).toBe(500);
      expect(await exists(student)).toBe(true);
      expect(fakeClerk.clerkClient.users.deleteUser).not.toHaveBeenCalled();
      stripe.deleteError = "resource_missing";
      expect((await request(app).delete("/api/me").set(as(student))).status).toBe(204);
      expect(await exists(student)).toBe(false);
    } finally {
      stripe.deleteError = null;
    }
  });
});

describe("usage day", () => {
  it("resets at the student's local midnight", () => {
    const lateEveningInLA = new Date("2026-11-23T05:30:00Z"); // 21:30 on the 22nd in Los Angeles
    expect(usageDate("America/Los_Angeles", lateEveningInLA)).toBe("2026-11-22");
    expect(usageDate("Europe/Berlin", lateEveningInLA)).toBe("2026-11-23");
  });

  it("falls back to US Eastern for missing or invalid zones", () => {
    const at = new Date("2026-11-23T03:00:00Z"); // 22:00 on the 22nd in New York
    expect(usageDate(null, at)).toBe("2026-11-22");
    expect(usageDate("Not/AZone", at)).toBe("2026-11-22");
  });
});

describe("request size", () => {
  it("rejects oversized JSON outside photo scan", async () => {
    const big = "x".repeat(2 * 1024 * 1024);
    const res = await request(app).post("/api/courses").set(as(newUser())).send({ name: big });
    expect(res.status).toBe(413);
  });

  it("accepts a large photo for scan", async () => {
    const res = await request(app)
      .post("/api/ai/scan")
      .set(as(newUser()))
      .send({ imageBase64: "A".repeat(2 * 1024 * 1024), mimeType: "image/jpeg" });
    expect(res.status).toBe(200);
  });
});

// The smallest PDF that works: one page, with `text` on it (or nothing).
function makePdf(text: string): Buffer {
  const stream = text ? `BT /F1 18 Tf 72 700 Td (${text}) Tj ET` : "";
  const objects = [
    "<< /Type /Catalog /Pages 2 0 R >>",
    "<< /Type /Pages /Kids [3 0 R] /Count 1 >>",
    "<< /Type /Page /Parent 2 0 R /MediaBox [0 0 612 792] /Contents 4 0 R /Resources << /Font << /F1 5 0 R >> >> >>",
    `<< /Length ${stream.length} >>\nstream\n${stream}\nendstream`,
    "<< /Type /Font /Subtype /Type1 /BaseFont /Helvetica >>",
  ];
  let pdf = "%PDF-1.4\n";
  const offsets = objects.map((body, i) => {
    const at = pdf.length;
    pdf += `${i + 1} 0 obj\n${body}\nendobj\n`;
    return at;
  });
  const xref = pdf.length;
  pdf += `xref\n0 6\n0000000000 65535 f \n${offsets.map((o) => `${String(o).padStart(10, "0")} 00000 n \n`).join("")}`;
  pdf += `trailer\n<< /Size 6 /Root 1 0 R >>\nstartxref\n${xref}\n%%EOF`;
  return Buffer.from(pdf, "latin1");
}

describe("document upload", () => {
  const uploadFile = (userId: string, courseId: number, file: Buffer, filename: string, contentType: string) =>
    request(app)
      .post(`/api/courses/${courseId}/materials/upload`)
      .set(as(userId))
      .field("title", "Week 1")
      .field("materialType", "pdf")
      .attach("file", file, { filename, contentType });

  it("reads a PDF, also when only the file name says it is one", async () => {
    const alice = newUser();
    const course = await createCourse(alice);
    const res = await uploadFile(alice, course.id, makePdf("Mitosis has four phases."), "week1.pdf", "application/pdf");
    expect(res.status).toBe(201);
    expect(res.body).toMatchObject({ content: "Mitosis has four phases.", fileName: "week1.pdf" });
    const upper = await uploadFile(alice, course.id, makePdf("Meiosis"), "WEEK2.PDF", "application/octet-stream");
    expect(upper.body.content).toBe("Meiosis");
  });

  it("lists the document once when the phone app saves the returned text too", async () => {
    const alice = newUser();
    const course = await createCourse(alice);
    const uploaded = await uploadFile(alice, course.id, makePdf("Mitosis"), "week1.pdf", "application/pdf");
    const saveAgain = () => request(app).post(`/api/courses/${course.id}/materials`).set(as(alice))
      .send({ title: "Week 1", materialType: "pdf", content: uploaded.body.content });
    expect((await saveAgain()).body.id).toBe(uploaded.body.id);
    const list = await request(app).get(`/api/courses/${course.id}/materials`).set(as(alice));
    expect(list.body).toHaveLength(1);
  });

  // Files saved by Microsoft Word itself.
  const wordFile = (name: string) => readFileSync(new URL(`./fixtures/${name}`, import.meta.url));
  const docx = "application/vnd.openxmlformats-officedocument.wordprocessingml.document";

  it("reads a Word file, keeping lists and table rows together", async () => {
    const alice = newUser();
    const course = await createCourse(alice);
    const res = await uploadFile(alice, course.id, wordFile("syllabus.docx"), "syllabus.docx", docx);
    expect(res.status).toBe(201);
    expect(res.body.content).toBe(
      "Biology 101 Syllabus\n\nMitosis has four phases.\n\n- Bring a calculator\n- No late work\n\n" +
      "Week | Topic | Due\n1 | Cells | Jan 12\n2 | DNA | Jan 19",
    );
  });

  it("keeps a table cell with several lines in its row", () => {
    expect(htmlToText(
      '<table><tr><td colspan="2"><p>Week 1</p></td><td><p>Read ch. 1</p><ul><li>Quiz &amp; lab</li></ul></td></tr><tr><td></td><td><p>x &lt; 2</p></td></tr></table><p>End</p>',
    ).trim()).toBe("Week 1 | Read ch. 1 Quiz & lab\n | x < 2\n\nEnd");
  });

  it("says why when a Word file can't be used", async () => {
    const alice = newUser();
    const course = await createCourse(alice);
    const error = async (file: Buffer, name: string, type: string) => {
      const res = await uploadFile(alice, course.id, file, name, type);
      return `${res.status} ${res.body.error}`;
    };
    expect(await error(Buffer.from("d0cf11e0a1b11ae1", "hex"), "locked.docx", docx)).toMatch(/^422 .*locked with a password/);
    expect(await error(wordFile("empty.docx"), "empty.docx", docx)).toMatch(/^422 No text/);
    expect(await error(Buffer.from("nope"), "broken.docx", docx)).toMatch(/^422 Could not extract text from this Word file/);
    expect(await error(Buffer.from("nope"), "old.doc", "application/msword")).toMatch(/^415 .*Save it as \.docx or PDF/);
    // A zip that claims its text unpacks to 100 MB.
    const entry = Buffer.alloc(46);
    entry.write("PK\x01\x02", "latin1");
    entry.writeUInt32LE(100 * 1024 * 1024, 24);
    entry.writeUInt16LE("word/document.xml".length, 28);
    const bomb = Buffer.concat([Buffer.from("PK\x03\x04"), entry, Buffer.from("word/document.xml")]);
    expect(await error(bomb, "bomb.docx", docx)).toMatch(/^422 .*too big to read/);
  });

  it("reads PowerPoint and OpenDocument slides in the order they are shown, with notes", async () => {
    const alice = newUser();
    const course = await createCourse(alice);
    // The type is wrong on purpose: phones don't always know it, so the name decides.
    const pptx = await uploadFile(alice, course.id, wordFile("slides.pptx"), "slides.pptx", "application/octet-stream");
    expect(pptx.body.content).toBe(
      "Slide 1\nMoved to front\n\nSlide 2\nCell Division\nMitosis & meiosis\nFour phases < five\nNotes: This is on the exam.\n\n" +
      "Slide 3\nSchedule\nWeek | Due\n1 | Jan 12",
    );
    const odp = await uploadFile(alice, course.id, wordFile("slides.odp"), "slides.odp", "application/pdf");
    expect(odp.body.content.replace(/^- /gm, "")).toBe(pptx.body.content);
  });

  it("reads OpenDocument and Rich Text files", async () => {
    const alice = newUser();
    const course = await createCourse(alice);
    const expected =
      "Biology 101 Syllabus\nMitosis has four phases.\n- Bring a calculator\n- No late work\n" +
      "Week | Topic | Due\n1 | Cells | Jan 12\n2 | DNA | Jan 19\nCafé “quote” α-helix {x} \\ end";
    for (const name of ["syllabus.odt", "syllabus.rtf"]) {
      const res = await uploadFile(alice, course.id, wordFile(name), name, "application/octet-stream");
      expect(res.body.content.replace(/ +/g, " ")).toBe(expected);
    }
  });

  it("reads spreadsheets saved as CSV, also when they aren't UTF-8", async () => {
    const alice = newUser();
    const course = await createCourse(alice);
    const excel = "application/vnd.ms-excel";
    const ansi = await uploadFile(alice, course.id, Buffer.from("Week,Café\r\n1,Jan 12", "latin1"), "a.csv", excel);
    expect(ansi.body.content).toBe("Week,Café\r\n1,Jan 12");
    const utf16 = await uploadFile(alice, course.id, Buffer.from("\ufeffWeek\tCafé", "utf16le"), "b.txt", "text/plain");
    expect(utf16.body.content).toBe("Week\tCafé");
  });

  it("says what to do with files it can't read", async () => {
    const alice = newUser();
    const course = await createCourse(alice);
    const error = async (name: string, type: string, file = Buffer.from("nope")) => {
      const res = await uploadFile(alice, course.id, file, name, type);
      return `${res.status} ${res.body.error}`;
    };
    expect(await error("a.ppt", "application/vnd.ms-powerpoint")).toMatch(/^415 .*Save it as \.pptx or PDF/);
    expect(await error("a.xlsx", "application/octet-stream")).toMatch(/^415 .*Save it as CSV or PDF/);
    expect(await error("a.zip", "application/zip")).toMatch(/^415 This kind of file/);
    const old = Buffer.from("d0cf11e0a1b11ae1", "hex");
    expect(await error("a.pptx", "application/octet-stream", old)).toMatch(/^422 This PowerPoint file is locked/);
    expect(await error("a.pptx", "application/octet-stream")).toMatch(/^422 Could not extract text from this PowerPoint file/);
    expect(await error("a.odt", "application/octet-stream", wordFile("empty.docx"))).toMatch(/^422 Could not extract/);
    expect(await error("a.rtf", "application/rtf")).toMatch(/^422 Could not extract/);
  });

  it("reads text files and drops characters the database refuses", async () => {
    const alice = newUser();
    const course = await createCourse(alice);
    const res = await uploadFile(alice, course.id, Buffer.from("Cell\u0000s divide\n"), "notes.txt", "text/plain");
    expect(res.status).toBe(201);
    expect(res.body.content).toBe("Cells divide");
  });

  it("says why when a file can't be used", async () => {
    const alice = newUser();
    const course = await createCourse(alice);
    const scanned = await uploadFile(alice, course.id, makePdf(""), "scan.pdf", "application/pdf");
    expect(scanned.status).toBe(422);
    expect(scanned.body.error).toContain("only pictures of pages");
    const broken = await uploadFile(alice, course.id, Buffer.from("not a pdf"), "bad.pdf", "application/pdf");
    expect(broken.status).toBe(422);
    const huge = await uploadFile(alice, course.id, Buffer.alloc(10 * 1024 * 1024 + 1), "huge.pdf", "application/pdf");
    expect(huge.status).toBe(413);
    expect(huge.body.error).toContain("10 MB");
  });
});

describe("what the AI knows about a course", () => {
  const addMaterial = (userId: string, courseId: number, data: { title: string; materialType: string; content: string }) =>
    request(app).post(`/api/courses/${courseId}/materials`).set(as(userId)).send(data).expect(201);
  const contextOf = () => String(ai.calls.at(-1)![0].content);

  it("reads every material to the end when the course fits", async () => {
    const student = newUser();
    const course = await createCourse(student);
    for (let i = 1; i <= 5; i++) {
      await addMaterial(student, course.id, { title: `Reading ${i}`, materialType: "notes", content: `START${i} ${"word ".repeat(1500)}END${i}` });
    }
    expect((await chat(student, course.id)).status).toBe(200);
    for (let i = 1; i <= 5; i++) {
      expect(contextOf()).toContain(`START${i}`);
      expect(contextOf()).toContain(`END${i}`);
    }
    expect(contextOf()).not.toContain("part left out");
  });

  it("finds the part that answers the question in materials that don't fit", () => {
    const filler = "Ordinary sentences about another subject entirely. ".repeat(2000);
    const files = [
      { title: "Book", materialType: "pdf", content: `Book start. ${filler} Mitochondria produce chemical energy. ${filler}` },
      { title: "Notes", materialType: "notes", content: `Notes start. ${filler}` },
    ];
    const texts = chooseText(files, "What do mitochondria do?");
    expect(texts[0]).toContain("Mitochondria produce chemical energy.");
    expect(texts[0]).toMatch(/^Book start\./);
    expect(texts[1]).toMatch(/^Notes start\./);
    expect(texts[0]).toContain("part left out");
    // The gap marks add a little on top of the text itself.
    expect(texts.join("").length).toBeLessThan(MAX_MATERIAL_CHARS * 1.05);
  });

  it("stays quick with very large files and questions", () => {
    const words = (n: number, seed: string) => Array.from({ length: n }, (_, i) => `${seed}${i}`).join(" ");
    const started = Date.now();
    chooseText([{ title: "Huge", materialType: "pdf", content: words(900_000, "term") }], words(80_000, "term"));
    expect(Date.now() - started).toBeLessThan(5000);
  });

  it("recognises a syllabus uploaded from the phone app", async () => {
    const student = newUser();
    const course = await createCourse(student);
    await addMaterial(student, course.id, { title: "Week 1", materialType: "notes", content: "Cells" });
    await addMaterial(student, course.id, { title: "BIO101 Syllabus Fall", materialType: "pdf", content: "Exam on May 4" });
    await chat(student, course.id);
    expect(contextOf()).toContain("Syllabus:\nExam on May 4");
    expect(contextOf()).toContain("Week 1 (notes):\nCells");
  });

  it("uses the student's own writing style for discussion posts only", async () => {
    const alice = newUser();
    const bob = newUser();
    await db.insert(toneProfilesTable).values({ userId: alice, writingSample: "x", toneSummary: "Short, dry sentences." });
    const ask = (userId: string, mode?: string) =>
      request(app).post("/api/ai/chat").set(as(userId)).send({ mode, messages: [{ role: "user", content: "Write about sleep" }] });
    await ask(alice, "discussion");
    expect(contextOf()).toContain("Short, dry sentences.");
    await ask(alice, "explain");
    expect(contextOf()).not.toContain("Short, dry sentences.");
    await ask(bob, "discussion");
    expect(contextOf()).not.toContain("Short, dry sentences.");
  });
});

describe("failed renewal payments", () => {
  const report = (status: string, id: string) =>
    request(app)
      .post("/api/stripe/webhook")
      .set("stripe-signature", "t=1,v1=verified-by-library")
      .set("content-type", "application/json")
      .send(JSON.stringify({ type: "customer.subscription.updated", data: { object: { id, status } } }))
      .expect(200);
  const load = async (id: string) => (await db.select().from(usersTable).where(eq(usersTable.id, id)))[0];

  it("keeps premium for two weeks of retries, without extending it, and clears the end date once paid", async () => {
    const student = newUser();
    const sub = `sub_${student}`;
    await db.insert(usersTable).values({ id: student, isPremium: true, stripeSubscriptionId: sub });
    await report("past_due", sub);
    const first = await load(student);
    expect(hasActivePremium(first)).toBe(true);
    expect(hasActivePremium(first, new Date(Date.now() + 15 * 86_400_000))).toBe(false);
    await report("past_due", sub);
    expect((await load(student)).premiumExpiresAt).toEqual(first.premiumExpiresAt);
    await report("active", sub);
    expect(await load(student)).toMatchObject({ isPremium: true, premiumExpiresAt: null });
  });

  it("gives nothing to an account whose premium was already off, and stops when Stripe gives up", async () => {
    const student = newUser();
    const sub = `sub_${student}`;
    await db.insert(usersTable).values({ id: student, isPremium: false, stripeSubscriptionId: sub });
    await report("past_due", sub);
    expect(hasActivePremium(await load(student))).toBe(false);
    await report("active", sub);
    await report("unpaid", sub);
    expect(hasActivePremium(await load(student))).toBe(false);
  });
});

describe("reading a streamed answer", () => {
  it("loses nothing wherever the network splits it", async () => {
    const parts = ["Café ", "naïve — ", "the end."];
    const bytes = new TextEncoder().encode([...parts.map((content) => ({ content })), { done: true }].map((d) => `data: ${JSON.stringify(d)}\n\n`).join(""));
    for (let cut = 1; cut < bytes.length; cut++) {
      const chunks = [bytes.slice(0, cut), bytes.slice(cut)];
      const body = { getReader: () => ({ read: async () => ({ done: chunks.length === 0, value: chunks.shift() }) }) };
      expect(await readAiAnswer(body, () => {})).toBe("Café naïve — the end.");
    }
  });

  it("says when the answer hit the length limit", async () => {
    const alice = newUser();
    const { id } = await createCourse(alice);
    const send = () => request(app).post("/api/ai/chat").set(as(alice)).send({ courseId: id, messages: [{ role: "user", content: "Hello" }] });
    const readAll = async (text: string) => {
      const chunks = [new TextEncoder().encode(text)];
      const onCutOff = vi.fn();
      const answer = await readAiAnswer({ getReader: () => ({ read: async () => ({ done: chunks.length === 0, value: chunks.shift() }) }) }, () => {}, onCutOff);
      return { answer, cutOffs: onCutOff.mock.calls.length };
    };
    expect(await readAll((await send()).text)).toEqual({ answer: "Here is an answer.", cutOffs: 0 });
    ai.tooLong = true;
    expect(await readAll((await send()).text)).toEqual({ answer: "Here is an answer.", cutOffs: 1 });
  });

  it("reports the server's error", async () => {
    const chunks = [new TextEncoder().encode('data: {"error":"Please try again."}\n\n')];
    const body = { getReader: () => ({ read: async () => ({ done: chunks.length === 0, value: chunks.shift() }) }) };
    await expect(readAiAnswer(body, () => {})).rejects.toThrow("Please try again.");
  });
});

describe("subscribing on the website", () => {
  const subscribe = (userId: string) => request(app).post("/api/stripe/checkout").set(as(userId)).send({ priceId: "price_month" });
  afterEach(() => {
    stripe.liveSubscriptionFor = null;
    stripe.liveSubscriptionStatus = "active";
    stripe.openCheckouts = [];
  });

  it("opens checkout for a new student, and again after an old subscription ended", async () => {
    const student = newUser();
    expect((await subscribe(student)).body.url).toContain("checkout.stripe.com");
    stripe.liveSubscriptionFor = `cus_${student}`;
    stripe.liveSubscriptionStatus = "canceled";
    expect((await subscribe(student)).status).toBe(200);
  });

  it("leaves only the newest checkout page payable", async () => {
    const student = newUser();
    await subscribe(student);
    await subscribe(student);
    expect(stripe.openCheckouts).toHaveLength(1);
  });

  it("refuses a second subscription, also when the first purchase message was missed", async () => {
    const student = newUser();
    await db.insert(usersTable).values({ id: student, stripeCustomerId: `cus_${student}` });
    stripe.liveSubscriptionFor = `cus_${student}`;
    const res = await subscribe(student);
    expect(res.status).toBe(409);
    expect(res.body.code).toBe("already_premium");
    expect(stripe.openCheckouts).toHaveLength(0);
    const [row] = await db.select().from(usersTable).where(eq(usersTable.id, student));
    expect(hasActivePremium(row)).toBe(true);
  });

  it("sends a student whose payment failed to their card settings instead", async () => {
    const student = newUser();
    await db.insert(usersTable).values({ id: student, stripeCustomerId: `cus_${student}`, stripeSubscriptionId: "sub_live_1" });
    stripe.liveSubscriptionFor = `cus_${student}`;
    stripe.liveSubscriptionStatus = "past_due";
    const res = await subscribe(student);
    expect(res.status).toBe(409);
    expect(res.body.code).toBe("payment_failed");
  });

  it("refuses when Premium was bought in the phone app, until it runs out", async () => {
    const student = newUser();
    await db.insert(usersTable).values({ id: student, isPremium: true, premiumExpiresAt: new Date(Date.now() + 86_400_000) });
    expect((await subscribe(student)).status).toBe(409);
    await db.update(usersTable).set({ premiumExpiresAt: new Date(Date.now() - 1000) }).where(eq(usersTable.id, student));
    expect((await subscribe(student)).status).toBe(200);
  });
});

describe("AI cost limits", () => {
  const ask = (userId: string, body: object) => request(app).post("/api/ai/chat").set(as(userId)).send(body);
  const usedToday = (userId: string, feature: string, total: number) =>
    db.insert(aiUsageTable).values(Array.from({ length: total }, () => ({ userId, feature, model: "test" })));

  it("refuses a text that is too long, with a reason, and doesn't count it", async () => {
    const student = newUser();
    const res = await ask(student, { messages: [{ role: "user", content: "a".repeat(40_001) }] });
    expect(res.status).toBe(413);
    expect(res.body.error).toContain("too long");
    expect((await request(app).post("/api/ai/draft").set(as(student)).send({ prompt: "a".repeat(40_001) })).status).toBe(413);
    expect(ai.calls).toHaveLength(0);
    expect((await ask(student, { messages: [{ role: "user", content: "a".repeat(39_000) }] })).status).toBe(200);
  });

  it("refuses a huge list of messages before validating it", async () => {
    const res = await ask(newUser(), { messages: Array.from({ length: 400_000 }, () => 1) });
    expect(res.status).toBe(413);
    expect(res.body.code).toBe("too_long");
  });

  it("sends only the recent part of a very long chat", async () => {
    const messages = Array.from({ length: 41 }, (_, i) => ({ role: i % 2 ? "assistant" : "user", content: `M${i}. ${"x".repeat(5000)}` }));
    expect((await ask(newUser(), { messages })).status).toBe(200);
    const sent = ai.calls.at(-1)!.map((m) => String(m.content));
    expect(sent.at(-1)).toMatch(/^M40\./);
    expect(sent.some((c) => c.startsWith("M0."))).toBe(false);
    expect(sent.slice(1).join("").length).toBeLessThanOrEqual(60_000);
  });

  it("answers only as many requests as are left when many arrive together", async () => {
    const student = newUser();
    const { dailyUsageTable } = await import("@workspace/db");
    await db.insert(usersTable).values({ id: student });
    await db.insert(dailyUsageTable).values({ userId: student, usageDate: usageDate("America/Chicago"), count: FREE_DAILY_AI_LIMIT - 1 });
    ai.delay = 150;
    const statuses = (await Promise.all(Array.from({ length: 8 }, () => chat(student)))).map((r) => r.status);
    ai.delay = 0;
    expect(statuses.filter((s) => s === 200)).toHaveLength(1);
    expect(statuses.filter((s) => s === 409)).toHaveLength(7);
    await vi.waitFor(async () => expect((await chat(student)).status).toBe(429));
  });

  it("stops a script, also on Premium", async () => {
    const student = newUser();
    await db.insert(usersTable).values({ id: student, isPremium: true });
    for (let i = 0; i < MAX_REQUESTS; i++) expect((await chat(student)).status).toBe(200);
    expect((await chat(student)).status).toBe(503);
    expect((await chat(newUser())).status).toBe(200);
  });

  it("keeps saving files after the daily number of summaries, without calling the AI", async () => {
    const student = newUser();
    const course = await createCourse(student);
    await usedToday(student, "material-summary", DAILY_CEILING["material-summary"]);
    ai.calls = [];
    const res = await request(app).post(`/api/courses/${course.id}/materials`).set(as(student)).send({ title: "Notes", materialType: "notes", content: "Cells" });
    expect(res.status).toBe(201);
    expect(res.body.summary).toBeNull();
    expect(ai.calls).toHaveLength(0);
  });

  it("limits writing style updates per day, and keeps the saved style", async () => {
    const student = newUser();
    const save = (writingSample: string) => request(app).post("/api/tone-profile").set(as(student)).send({ writingSample });
    expect((await save("First sample")).status).toBe(200);
    await usedToday(student, "tone-profile", DAILY_CEILING["tone-profile"]);
    expect((await save("Second sample")).status).toBe(409);
    expect((await request(app).get("/api/tone-profile").set(as(student))).body.writingSample).toBe("First sample");
  });

  it("limits the demo per visitor, also with a made-up address", async () => {
    const demo = (visitor: string, fake: string) =>
      request(app).post("/api/ai/demo").set({ "cf-connecting-ip": visitor, "x-forwarded-for": `${fake}, ${visitor}` }).send({ prompt: "Hi" });
    for (let i = 0; i < 5; i++) expect((await demo("203.0.113.1", `1.1.1.${i}`)).status).toBe(200);
    expect((await demo("203.0.113.1", "1.1.1.99")).status).toBe(429);
    expect((await demo("203.0.113.2", "1.1.1.99")).status).toBe(200);
  });
});

describe("browser protections", () => {
  it("come with every answer, also refused ones and missing pages", async () => {
    for (const url of ["/api/healthz", "/api/courses", "/no-such-page"]) {
      const { headers } = await request(app).get(url);
      // Express answers a missing page with its own, stricter policy.
      expect(headers["content-security-policy"]).toBe(url === "/no-such-page" ? "default-src 'none'" : "frame-ancestors 'self'");
      expect(headers["x-frame-options"]).toBe("SAMEORIGIN");
      expect(headers["x-content-type-options"]).toBe("nosniff");
      expect(headers["referrer-policy"]).toBe("strict-origin-when-cross-origin");
      expect(headers["strict-transport-security"]).toContain("max-age=");
      expect(headers["x-powered-by"]).toBeUndefined();
    }
  });
});

describe("saved chats", () => {
  type Extra = { chatId?: number | null; retry?: boolean; mode?: string; save?: boolean };
  const ask = async (userId: string, courseId: number, text: string, extra: Extra = {}) => {
    const res = await request(app).post("/api/ai/chat").set(as(userId))
      .send({ courseId, save: true, messages: [{ role: "user", content: text }], ...extra });
    return { status: res.status, text: res.text, chatId: Number(res.headers["x-chat-id"]) || null };
  };
  const list = async (userId: string, courseId: number) =>
    (await request(app).get(`/api/courses/${courseId}/chats`).set(as(userId))).body as { id: number; title: string }[];
  const read = async (userId: string, chatId: number | null) => {
    const res = await request(app).get(`/api/chats/${chatId}`).set(as(userId));
    return (res.body.messages as { role: string; content: string; mode: string | null }[]).map((m) => m.content);
  };

  it("keeps questions and answers together, with the newest chat first", async () => {
    const alice = newUser();
    const { id } = await createCourse(alice);
    const first = await ask(alice, id, "What is\n mitosis?", { mode: "explain" });
    const second = await ask(alice, id, "x".repeat(300));
    expect((await list(alice, id)).map((c) => c.id)).toEqual([second.chatId, first.chatId]);
    ai.answer = "Another answer.";
    await ask(alice, id, "And meiosis?", { chatId: first.chatId });

    const chats = await list(alice, id);
    expect(chats.map((c) => c.id)).toEqual([first.chatId, second.chatId]);
    expect(chats[0].title).toBe("What is mitosis?");
    expect(chats[1].title).toHaveLength(80);
    const saved = (await request(app).get(`/api/chats/${first.chatId}`).set(as(alice))).body;
    expect(saved).toMatchObject({ courseId: id, title: "What is mitosis?" });
    expect(saved.messages).toEqual([
      { role: "user", content: "What is\n mitosis?", mode: "explain" },
      { role: "assistant", content: "Here is an answer.", mode: null },
      { role: "user", content: "And meiosis?", mode: null },
      { role: "assistant", content: "Another answer.", mode: null },
    ]);
  });

  it("never shows, changes or continues another student's chat", async () => {
    const alice = newUser();
    const bob = newUser();
    const { id } = await createCourse(alice);
    const bobs = await createCourse(bob);
    const { chatId } = await ask(alice, id, "My private question");

    expect(await list(bob, id)).toEqual([]);
    expect((await request(app).get(`/api/chats/${chatId}`).set(as(bob))).status).toBe(404);
    expect((await request(app).patch(`/api/chats/${chatId}`).set(as(bob)).send({ title: "Mine" })).status).toBe(404);
    expect((await request(app).delete(`/api/chats/${chatId}`).set(as(bob))).status).toBe(404);
    // Bob names Alice's chat, once with her course and once with his own.
    expect((await ask(bob, id, "Let me in", { chatId })).chatId).toBeNull();
    const other = await ask(bob, bobs.id, "Let me in", { chatId });
    expect(other.chatId).not.toBe(chatId);
    expect(other.chatId).not.toBeNull();
    expect(await read(alice, chatId)).toEqual(["My private question", "Here is an answer."]);
    expect(await list(alice, id)).toHaveLength(1);
    for (const url of [`/api/courses/${id}/chats`, `/api/chats/${chatId}`]) expect((await request(app).get(url)).status).toBe(401);
    expect((await request(app).get("/api/chats/abc").set(as(alice))).status).toBe(404);
  });

  it("keeps the question when the answer fails or is cut off, and answers it on Try again without asking twice", async () => {
    const alice = newUser();
    const { id } = await createCourse(alice);
    ai.fail = true;
    const { chatId } = await ask(alice, id, "Hello");
    expect(await read(alice, chatId)).toEqual(["Hello"]);
    ai.fail = false;
    ai.cutOff = true;
    await ask(alice, id, "Hello", { chatId, retry: true });
    expect(await read(alice, chatId)).toEqual(["Hello"]);
    ai.cutOff = false;
    await ask(alice, id, "Hello", { chatId, retry: true });
    expect(await read(alice, chatId)).toEqual(["Hello", "Here is an answer."]);
  });

  it("replaces an answer on Try again, but only once the new one is complete", async () => {
    const alice = newUser();
    const { id } = await createCourse(alice);
    const { chatId } = await ask(alice, id, "One");
    await ask(alice, id, "Two", { chatId });
    ai.fail = true;
    await ask(alice, id, "Two", { chatId, retry: true });
    expect(await read(alice, chatId)).toEqual(["One", "Here is an answer.", "Two", "Here is an answer."]);
    ai.fail = false;
    ai.answer = "Better.";
    await ask(alice, id, "Two", { chatId, retry: true });
    expect(await read(alice, chatId)).toEqual(["One", "Here is an answer.", "Two", "Better."]);
    // The chat went on in another tab: nothing there may be lost.
    await ask(alice, id, "One", { chatId, retry: true });
    expect(await read(alice, chatId)).toEqual(["One", "Here is an answer.", "Two", "Better.", "One", "Better."]);
  });

  it("renames and deletes a chat, and starts a new one if a deleted chat goes on in another tab", async () => {
    const alice = newUser();
    const { id } = await createCourse(alice);
    const { chatId } = await ask(alice, id, "Hello");
    const rename = (title: unknown) => request(app).patch(`/api/chats/${chatId}`).set(as(alice)).send({ title });
    expect((await rename("  Exam 1  ")).body.title).toBe("Exam 1");
    expect((await rename("   ")).status).toBe(400);
    expect((await list(alice, id))[0].title).toBe("Exam 1");

    expect((await request(app).delete(`/api/chats/${chatId}`).set(as(alice))).status).toBe(204);
    expect(await list(alice, id)).toEqual([]);
    expect(await db.select().from(chatMessagesTable).where(eq(chatMessagesTable.chatId, chatId!))).toEqual([]);
    const next = await ask(alice, id, "Still here", { chatId });
    expect(await read(alice, next.chatId)).toEqual(["Still here", "Here is an answer."]);
  });

  it("stores nothing for the phone app and older pages, which don't show saved chats", async () => {
    const alice = newUser();
    const { id } = await createCourse(alice);
    const res = await ask(alice, id, "Hello", { save: undefined });
    expect([res.status, res.chatId]).toEqual([200, null]);
    expect(await list(alice, id)).toEqual([]);
  });

  it("saves text with characters the database refuses", async () => {
    const alice = newUser();
    const { id } = await createCourse(alice);
    const { chatId } = await ask(alice, id, "a\u0000b");
    expect(await read(alice, chatId)).toEqual(["ab", "Here is an answer."]);
  });

  it("goes with its course and with the account", async () => {
    const alice = newUser();
    const one = await createCourse(alice);
    const two = await createCourse(alice);
    await ask(alice, one.id, "Hello");
    await ask(alice, two.id, "Hello");
    const left = () => db.select().from(chatsTable).where(eq(chatsTable.userId, alice));
    expect((await request(app).delete(`/api/courses/${one.id}`).set(as(alice))).status).toBeLessThan(300);
    expect(await left()).toHaveLength(1);
    expect((await request(app).delete("/api/me").set(as(alice))).status).toBe(204);
    expect(await left()).toEqual([]);
  });
});
