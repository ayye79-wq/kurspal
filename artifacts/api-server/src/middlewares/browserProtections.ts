import type { Request, Response, NextFunction } from "express";

/** Standard browser protections, sent with every answer. */
export function browserProtections(_req: Request, res: Response, next: NextFunction): void {
  res.set({
    // Other sites can't show Kurspal inside their own page and trick students into clicking there.
    "Content-Security-Policy": "frame-ancestors 'self'",
    "X-Frame-Options": "SAMEORIGIN",
    // Browsers go by the stated file type instead of guessing.
    "X-Content-Type-Options": "nosniff",
    // Links to other sites don't reveal which course or page the student came from.
    "Referrer-Policy": "strict-origin-when-cross-origin",
    // After the first visit, browsers use the encrypted address only (for one year).
    "Strict-Transport-Security": "max-age=31536000",
  });
  next();
}
