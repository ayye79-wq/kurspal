import { WifiOff, Loader2 } from "lucide-react";
import { Button } from "@/components/ui/button";
import { failureReason } from "@/lib/utils";

/** Shown instead of an empty page when something couldn't be loaded, so nobody thinks their work is gone. */
export function LoadError({ what, error, onRetry, retrying }: { what: string; error: unknown; onRetry: () => void; retrying: boolean }) {
  return (
    <div role="alert" className="max-w-sm mx-auto text-center py-20">
      <WifiOff className="w-9 h-9 mx-auto mb-4 text-muted-foreground" />
      <h2 className="text-xl font-bold mb-2">Couldn't load {what}</h2>
      <p className="text-sm text-muted-foreground mb-5">Your work is safe. {failureReason(error)}</p>
      <Button onClick={onRetry} disabled={retrying}>
        {retrying && <Loader2 className="w-4 h-4 mr-2 animate-spin" />}Try again
      </Button>
    </div>
  );
}
