import { vi } from "vitest";
import { PGlite } from "@electric-sql/pglite";
import { drizzle } from "drizzle-orm/pglite";
import { generateDrizzleJson, generateMigration } from "drizzle-kit/api";
import * as schema from "@workspace/db/schema";

// drizzle-kit, which only the tests load, adds an enumerable helper to every array.
// The PDF reader refuses to start with one there, so hide it.
for (const key of Object.keys(Array.prototype)) {
  Object.defineProperty(Array.prototype, key, { enumerable: false });
}

// Stands in for @workspace/db: the real schema in an in-memory Postgres (PGlite),
// so tests need no database server or DATABASE_URL.
export async function createTestDb() {
  const client = new PGlite();
  const statements = await generateMigration(generateDrizzleJson({}), generateDrizzleJson(schema));
  for (const statement of statements) await client.exec(statement);
  const db = drizzle(client, { schema });
  return { ...schema, db, pool: null };
}

// What the mocked OpenAI client does next: answer, or fail.
export const ai = {
  fail: false,
  // The answer stops halfway, as when the student leaves.
  cutOff: false,
  // The answer hits the AI's length limit.
  tooLong: false,
  // Milliseconds an answer takes.
  delay: 0,
  // Answer to "does this prompt ask for the student's own story?"
  ownStory: false,
  answer: "Here is an answer.",
  // Every message list sent to OpenAI, so tests can check what context a request got.
  calls: [] as { role: string; content: unknown }[][],
};

async function* fakeStream() {
  if (ai.delay) await new Promise((r) => setTimeout(r, ai.delay));
  yield { choices: [{ delta: { content: ai.answer } }], usage: null };
  if (ai.cutOff) return;
  yield { choices: [{ delta: {}, finish_reason: ai.tooLong ? "length" : "stop" }], usage: null };
  yield { choices: [], usage: { prompt_tokens: 120, completion_tokens: 30 } };
}

export const fakeOpenAI = {
  chat: {
    completions: {
      create: vi.fn(async (params: { stream?: boolean; messages: { role: string; content: unknown }[] }) => {
        ai.calls.push(params.messages);
        if (ai.fail) throw new Error("OpenAI is down");
        if (params.stream) return fakeStream();
        if (String(params.messages[0].content).includes("Answer only YES or NO")) {
          return { choices: [{ message: { content: ai.ownStory ? "YES" : "NO" } }], usage: { prompt_tokens: 80, completion_tokens: 1 } };
        }
        return {
          choices: [{ message: { content: '{"questions":[]}' } }],
          usage: { prompt_tokens: 100, completion_tokens: 20 },
        };
      }),
    },
  },
};

// Stripe: the sync library accepts any signature here (it is trusted to verify in
// production), and subscriptions.list answers from `stripe.liveSubscriptionFor`.
export const stripe = {
  liveSubscriptionFor: null as string | null,
  liveSubscriptionStatus: "active",
  openCheckouts: [] as { id: string; customer: string }[],
  // Error code customers.del fails with, if any.
  deleteError: null as string | null,
  deletedCustomers: [] as string[],
  portalConfigurations: [] as { id: string; metadata: Record<string, string> }[],
  portalSessions: [] as Record<string, unknown>[],
};
export const fakeStripeClient = {
  getStripeSync: async () => ({ processWebhook: async () => undefined }),
  getUncachableStripeClient: async () => ({
    prices: { retrieve: async (id: string) => ({ id, active: true, recurring: { interval: "month" } }) },
    checkout: {
      sessions: {
        list: async ({ customer }: { customer: string }) => ({ data: stripe.openCheckouts.filter((c) => c.customer === customer) }),
        expire: async (id: string) => {
          stripe.openCheckouts = stripe.openCheckouts.filter((c) => c.id !== id);
        },
        create: async ({ customer }: { customer: string }) => {
          const id = `cs_${customer}_${Math.random()}`;
          stripe.openCheckouts.push({ id, customer });
          return { id, url: `https://checkout.stripe.com/${id}` };
        },
      },
    },
    customers: {
      create: async ({ metadata }: { metadata: { userId: string } }) => ({ id: `cus_${metadata.userId}` }),
      del: async (id: string) => {
        if (stripe.deleteError) throw Object.assign(new Error("Stripe error"), { code: stripe.deleteError });
        stripe.deletedCustomers.push(id);
      },
    },
    billingPortal: {
      configurations: {
        list: async () => ({ data: stripe.portalConfigurations }),
        create: async (params: { metadata: Record<string, string> }) => {
          const made = { ...params, id: `bpc_${stripe.portalConfigurations.length + 1}` };
          stripe.portalConfigurations.push(made);
          return made;
        },
      },
      sessions: {
        create: async (params: Record<string, unknown>) => {
          stripe.portalSessions.push(params);
          return { url: "https://billing.stripe.com/p/session/test" };
        },
      },
    },
    subscriptions: {
      list: async ({ customer }: { customer: string }) => ({
        data: customer === stripe.liveSubscriptionFor ? [{ id: "sub_live_1", status: stripe.liveSubscriptionStatus }] : [],
      }),
    },
  }),
  getStripePublishableKey: async () => "pk_test_fake",
};

// Sign-in is simulated with an x-test-user header carrying the Clerk user id.
export const fakeClerk = {
  clerkMiddleware: () => (_req: unknown, _res: unknown, next: () => void) => next(),
  getAuth: (req: { headers: Record<string, string | undefined> }) => ({ userId: req.headers["x-test-user"] ?? null }),
  clerkClient: {
    users: {
      getUser: vi.fn(async (id: string) => ({ id, primaryEmailAddress: { emailAddress: `${id}@example.com` } })),
      deleteUser: vi.fn(async () => ({})),
    },
  },
};
