import { useState } from "react";
import { format } from "date-fns";
import { Loader2, Pencil, Trash2 } from "lucide-react";
import { Button } from "@/components/ui/button";
import { Input } from "@/components/ui/input";
import { Dialog, DialogContent, DialogDescription, DialogHeader, DialogTitle } from "@/components/ui/dialog";
import type { ChatSummary } from "@/hooks/use-chats";

type Props = {
  open: boolean;
  onOpenChange: (open: boolean) => void;
  chats: ChatSummary[] | undefined;
  failed: boolean;
  currentId: number | null;
  onPick: (id: number) => void;
  /** Both resolve to false if it didn't work. */
  onRename: (id: number, title: string) => Promise<boolean>;
  onDelete: (id: number) => Promise<boolean>;
};

export function PastChats({ open, onOpenChange, chats, failed, currentId, onPick, onRename, onDelete }: Props) {
  const [action, setAction] = useState<{ type: "rename" | "delete"; id: number } | null>(null);
  const [name, setName] = useState("");
  const [busy, setBusy] = useState(false);

  const run = async (work: () => Promise<boolean>) => {
    setBusy(true);
    if (await work()) setAction(null);
    setBusy(false);
  };

  return (
    <Dialog open={open} onOpenChange={(o) => { setAction(null); onOpenChange(o); }}>
      <DialogContent className="max-w-md">
        <DialogHeader>
          <DialogTitle>Past chats</DialogTitle>
          <DialogDescription>Your saved chats in this course, newest first.</DialogDescription>
        </DialogHeader>
        <div className="max-h-[60vh] overflow-y-auto px-3 py-3 space-y-1">
          {!chats && !failed && <Loader2 className="w-4 h-4 animate-spin mx-auto my-6 text-muted-foreground" />}
          {failed && !chats && <p className="text-sm text-muted-foreground py-4">Couldn't load your chats. Close this and try again.</p>}
          {chats?.length === 0 && <p className="text-sm text-muted-foreground py-4">No chats yet. Ask something and it is saved here.</p>}
          {chats?.map((chat) => {
            const active = action?.id === chat.id ? action.type : null;
            if (active === "rename") {
              return (
                <form
                  key={chat.id}
                  className="flex items-center gap-2 p-2"
                  onSubmit={(e) => { e.preventDefault(); if (name.trim() && !busy) run(() => onRename(chat.id, name.trim())); }}
                >
                  <Input autoFocus aria-label="Chat name" value={name} maxLength={80} onChange={(e) => setName(e.target.value)} className="h-9" />
                  <Button type="submit" size="sm" disabled={!name.trim() || busy}>Save</Button>
                  <Button type="button" size="sm" variant="ghost" onClick={() => setAction(null)}>Cancel</Button>
                </form>
              );
            }
            if (active === "delete") {
              return (
                <div key={chat.id} role="alert" className="flex items-center gap-2 p-2 rounded-lg border border-destructive/40">
                  <p className="text-sm flex-1 min-w-0">Delete this chat for good?</p>
                  <Button size="sm" variant="destructive" disabled={busy} onClick={() => run(() => onDelete(chat.id))}>Delete</Button>
                  <Button size="sm" variant="ghost" onClick={() => setAction(null)}>Cancel</Button>
                </div>
              );
            }
            return (
              <div key={chat.id} className={`flex items-center gap-1 rounded-lg pr-1 hover:bg-muted/60 ${chat.id === currentId ? "bg-muted/50" : ""}`}>
                <button onClick={() => onPick(chat.id)} aria-current={chat.id === currentId || undefined} className="flex-1 min-w-0 text-left px-3 py-2.5">
                  <span className="block text-sm font-medium text-foreground truncate">{chat.title}</span>
                  <span className="block text-xs text-muted-foreground">
                    {format(new Date(chat.updatedAt), "MMM d, yyyy, h:mm a")}{chat.id === currentId && " · open now"}
                  </span>
                </button>
                <button aria-label={`Rename ${chat.title}`} title="Rename" onClick={() => { setName(chat.title); setAction({ type: "rename", id: chat.id }); }} className="p-2 rounded-md text-muted-foreground hover:text-foreground">
                  <Pencil className="w-3.5 h-3.5" />
                </button>
                <button aria-label={`Delete ${chat.title}`} title="Delete" onClick={() => setAction({ type: "delete", id: chat.id })} className="p-2 rounded-md text-muted-foreground hover:text-foreground">
                  <Trash2 className="w-3.5 h-3.5" />
                </button>
              </div>
            );
          })}
        </div>
      </DialogContent>
    </Dialog>
  );
}
