import { parseMarkdown, type Span } from "@/lib/markdown";

const inline = (spans: Span[]) =>
  spans.map((s, i) =>
    s.bold ? <strong key={i} className="font-semibold">{s.text}</strong> : s.italic ? <em key={i}>{s.text}</em> : <span key={i}>{s.text}</span>,
  );

/** An AI answer with its headings, bullets and bold text shown as such, instead of as ## and ** symbols. */
export function RichText({ text, streaming }: { text: string; streaming?: boolean }) {
  const blocks = parseMarkdown(text);
  return (
    <div className="space-y-1.5 whitespace-normal break-words">
      {blocks.map((b, i) => {
        if (b.type === "gap") return <div key={i} className="h-1.5" />;
        const cursor = streaming && i === blocks.length - 1 && <span className="animate-pulse ml-0.5 text-primary-soft">▋</span>;
        if (b.type === "heading") return <p key={i} className="font-semibold text-foreground pt-1">{inline(b.spans)}{cursor}</p>;
        if (b.type === "bullet")
          return (
            <div key={i} className="flex gap-2.5">
              <span className="mt-[0.65em] w-1.5 h-1.5 rounded-full bg-current opacity-40 shrink-0" />
              <span className="min-w-0">{inline(b.spans)}{cursor}</span>
            </div>
          );
        return <p key={i}>{inline(b.spans)}{cursor}</p>;
      })}
    </div>
  );
}
