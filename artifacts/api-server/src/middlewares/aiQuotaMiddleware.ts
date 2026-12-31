import type { Request, Response, NextFunction } from "express";
import {
  FREE_DAILY_AI_LIMIT,
  ensureUserRow,
  getUsageToday,
  hasActivePremium,
  incrementUsageToday,
  rememberTimeZone,
  syncRevenueCatEntitlement,
  syncStripeEntitlement,
} from "../lib/premium";
import { track } from "../lib/analytics";

// Free accounts get FREE_DAILY_AI_LIMIT answered AI requests per local day; premium is unlimited.
// Runs after requireAuth. A request only counts once the route marks it answered
// (res.locals.aiAnswered), so an AI failure or a student leaving mid-answer costs nothing.
// The 429 status is what the web client already treats as "daily limit reached"; the
// error text is written so older app builds can show it as-is.
// Free requests being answered right now. They count only once answered, so without this a student with
// one request left could send many at the same moment.
const inProgress = new Map<string, number>();

export const requireAiQuota = async (req: Request, res: Response, next: NextFunction): Promise<void> => {
  const userId = req.clerkUserId!;
  try {
    const user = await ensureUserRow(userId);
    const timeZone = await rememberTimeZone(user, req.get("x-timezone"));
    if (hasActivePremium(user)) return next();

    const used = await getUsageToday(userId, timeZone);
    // At the limit, ask the stores directly before blocking: a paid user whose purchase
    // webhook was missed gets premium restored instead of a paywall.
    if (
      used < FREE_DAILY_AI_LIMIT ||
      (await syncStripeEntitlement(user)) ||
      (await syncRevenueCatEntitlement(userId))
    ) {
      const running = inProgress.get(userId) ?? 0;
      if (used < FREE_DAILY_AI_LIMIT && used + running >= FREE_DAILY_AI_LIMIT) {
        res.status(409).json({ error: "Your last answer is still being written. Please wait for it to finish.", code: "still_answering" });
        return;
      }
      inProgress.set(userId, running + 1);
      res.once("close", async () => {
        try {
          if (res.locals.aiAnswered) await incrementUsageToday(userId, timeZone);
        } catch (err) {
          req.log.error({ err }, "Failed to record AI usage");
        } finally {
          const left = inProgress.get(userId)! - 1;
          if (left > 0) inProgress.set(userId, left);
          else inProgress.delete(userId);
        }
      });
      return next();
    }

    track(userId, "daily_limit_hit", { limit: FREE_DAILY_AI_LIMIT, path: req.path });
    res.status(429).json({
      error: `You've used your ${FREE_DAILY_AI_LIMIT} free AI requests for today. Upgrade to Kurspal Premium for unlimited use, or come back tomorrow.`,
      code: "daily_limit",
      limit: FREE_DAILY_AI_LIMIT,
    });
  } catch (err) {
    // A usage-tracking failure shouldn't lock students out of studying.
    req.log.error({ err }, "AI quota check failed; allowing request");
    next();
  }
};
