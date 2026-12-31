import { useEffect, useRef } from "react";
import { useLocation } from "wouter";

const CHECK_EVERY = 10 * 60 * 1000;
const LONG_AWAY = 30 * 60 * 1000;
const scriptIn = (html: string) => html.match(/\/assets\/index-[\w-]+\.js/)?.[0];

/**
 * A tab can stay open for days and keep running an old version of Kurspal. When the student opens another
 * screen, or comes back after a long time, this reloads the page if a newer version is live.
 * Text that hasn't been sent yet is never thrown away.
 */
export function useLatestVersion() {
  const [location] = useLocation();
  const lastCheck = useRef(Date.now());
  const firstLocation = useRef(location);

  const check = useRef(async () => {
    if (Date.now() - lastCheck.current < CHECK_EVERY) return;
    lastCheck.current = Date.now();
    const running = scriptIn(document.documentElement.innerHTML);
    const latest = await fetch(`${import.meta.env.BASE_URL}workspace`, { cache: "no-store" })
      .then((r) => (r.ok ? r.text() : ""))
      .then(scriptIn)
      .catch(() => undefined);
    if (!running || !latest || running === latest) return;
    const busy =
      !!document.querySelector("[role=dialog]") ||
      [...document.querySelectorAll<HTMLInputElement | HTMLTextAreaElement>("input, textarea")].some((field) => field.value.trim());
    if (busy) lastCheck.current = 0; // Try again on the next screen.
    else window.location.reload();
  }).current;

  useEffect(() => {
    if (location !== firstLocation.current) void check();
    firstLocation.current = location;
  }, [location, check]);

  useEffect(() => {
    let hiddenAt = 0;
    const onChange = () => {
      if (document.hidden) hiddenAt = Date.now();
      else if (hiddenAt && Date.now() - hiddenAt > LONG_AWAY) void check();
    };
    document.addEventListener("visibilitychange", onChange);
    return () => document.removeEventListener("visibilitychange", onChange);
  }, [check]);
}
