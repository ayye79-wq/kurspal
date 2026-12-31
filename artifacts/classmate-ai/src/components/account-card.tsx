import { useClerk, useUser } from "@clerk/react";
import { LogOut } from "lucide-react";
import { Link } from "wouter";

/** Who is signed in, with sign-out and help. The phone menu and Profile page show it. */
export function AccountCard() {
  const { user } = useUser();
  const { signOut } = useClerk();
  if (!user) return null;

  return (
    <div className="rounded-xl px-4 py-3 text-sm" style={{ background: "hsl(258 18% 19%)", border: "1px solid hsl(258 12% 28%)" }}>
      <p className="text-xs text-muted-foreground">Signed in as</p>
      <p className="truncate font-medium text-foreground">{user.primaryEmailAddress?.emailAddress}</p>
      <button
        onClick={() => signOut({ redirectUrl: import.meta.env.BASE_URL || "/" })}
        className="mt-3 w-full flex items-center justify-center gap-2 rounded-lg py-2.5 font-semibold text-foreground"
        style={{ background: "hsl(258 14% 28%)", border: "1px solid hsl(258 12% 34%)" }}
      >
        <LogOut className="w-4 h-4" />
        Sign out
      </button>
      <div className="mt-1 flex flex-wrap justify-between gap-x-3 text-xs text-muted-foreground">
        <Link href="/support" className="py-2 underline underline-offset-2">Help</Link>
        <Link href="/privacy" className="py-2 underline underline-offset-2">Privacy</Link>
        <Link href="/delete-account" className="py-2 underline underline-offset-2">Delete account</Link>
      </div>
    </div>
  );
}
