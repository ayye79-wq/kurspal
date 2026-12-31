import { useState, useEffect, useRef } from "react";
import { useAuth } from "@clerk/react";
import { useQueryClient } from "@tanstack/react-query";
import { useSSE, DailyLimitError, reasonOf } from "@/hooks/use-sse";
import { PaywallModal, type PaywallFeature } from "@/components/paywall-modal";
import { useGetToneProfile, useCreateAssignment, useSaveDraft, useGetCourse, useListCourses, getGetCourseQueryKey, getListAssignmentsQueryKey, getListCoursesQueryKey } from "@workspace/api-client-react";
import { Button } from "@/components/ui/button";
import { Textarea } from "@/components/ui/textarea";
import { Input } from "@/components/ui/input";
import { Label } from "@/components/ui/label";
import { useToast } from "@/hooks/use-toast";
import { Loader2, ArrowRight, Sparkles, Copy, Check, Save, RotateCcw, Mic } from "lucide-react";
import { Dialog, DialogContent, DialogHeader, DialogTitle, DialogDescription, DialogFooter, DialogTrigger } from "@/components/ui/dialog";
import { useSearch, Link } from "wouter";
import { copyText, failureReason, textColor } from "@/lib/utils";
import { RichText } from "@/components/rich-text";
import { Select, SelectContent, SelectItem, SelectTrigger, SelectValue } from "@/components/ui/select";

type Step = "input" | "analyzing" | "analyzed" | "drafting" | "drafted";

/** Everything on this page. Kept for this tab, so looking something up elsewhere doesn't throw it away. */
interface Work {
  step: Step;
  courseId: number | null;
  subject: string;
  prompt: string;
  analysis: string;
  direction: string;
  draft: string;
  classmatePost: string;
  reply: string;
}
const EMPTY: Work = { step: "input", courseId: null, subject: "", prompt: "", analysis: "", direction: "", draft: "", classmatePost: "", reply: "" };
const PREFILL = "classmate_prefill_prompt"; // Set by "Continue working" on a saved item.

function startingWork(key: string, courseId: number | null): Work {
  const prefill = sessionStorage.getItem(PREFILL);
  if (prefill) return { ...EMPTY, prompt: prefill, courseId };
  try {
    const kept = { ...EMPTY, ...JSON.parse(sessionStorage.getItem(key) ?? "{}") } as Work;
    // An answer that was still arriving is gone, so go back to the button that asks for it.
    if (kept.step === "analyzing") kept.step = "input";
    if (kept.step === "drafting") kept.step = "analyzed";
    if (kept.step === "input" && courseId) kept.courseId = courseId;
    return kept;
  } catch {
    return { ...EMPTY, courseId };
  }
}

const STEPS = [
  { n: 1, label: "Paste prompt" },
  { n: 2, label: "Break it down" },
  { n: 3, label: "Write it" },
];

function getStepNumber(step: Step): number {
  if (step === "input") return 1;
  if (step === "analyzing" || step === "analyzed") return 2;
  return 3;
}

export default function Workspace() {
  const { toast } = useToast();
  const queryClient = useQueryClient();
  const searchString = useSearch();
  const searchParams = new URLSearchParams(searchString);
  const courseIdParam = searchParams.get("courseId");
  const { userId } = useAuth();
  const storageKey = `kurspal_write_${userId}`;
  const [work, setWork] = useState(() => startingWork(storageKey, courseIdParam ? parseInt(courseIdParam, 10) || null : null));
  const update = (change: Partial<Work>) => setWork((now) => ({ ...now, ...change }));
  const { step, courseId, subject, prompt, analysis, direction, draft: currentDraft, classmatePost, reply } = work;

  useEffect(() => sessionStorage.removeItem(PREFILL), []);
  useEffect(() => {
    try {
      if (work === EMPTY) sessionStorage.removeItem(storageKey);
      else sessionStorage.setItem(storageKey, JSON.stringify(work));
    } catch {
      // Storage is full or blocked; the page still works.
    }
  }, [work, storageKey]);

  const { data: courses } = useListCourses();
  const { data: course } = useGetCourse(courseId!, {
    query: { enabled: !!courseId, queryKey: getGetCourseQueryKey(courseId!) }
  });

  const { data: toneProfile } = useGetToneProfile({ query: { retry: false, queryKey: ["tone-profile"] as const } });

  const { stream: analyzeStream, stop: stopAnalyzing, isStreaming: isAnalyzing, content: analyzeContent } = useSSE();
  const { stream: draftStream, stop: stopDrafting, isStreaming: isDrafting, content: draftContent } = useSSE();
  const { stream: refineStream, stop: stopRefining, isStreaming: isRefining, content: refineContent } = useSSE();
  const { stream: replyStream, stop: stopReplying, isStreaming: isReplying, content: replyContent } = useSSE();
  const [paywall, setPaywall] = useState<PaywallFeature | null>(null);
  const limitHit = (e: unknown) => {
    if (!(e instanceof DailyLimitError)) return false;
    setPaywall("explain_limit");
    return true;
  };

  const [customInstruction, setCustomInstruction] = useState("");

  const createAssignment = useCreateAssignment();
  const saveDraft = useSaveDraft();

  const handleReset = () => {
    stopAnalyzing(); stopDrafting(); stopRefining(); stopReplying();
    savedEntryId.current = null;
    setWork(EMPTY);
    setCustomInstruction("");
  };

  /** Says why an answer failed, unless the student stopped it. Returns false if they did. */
  const failed = (e: unknown, title: string) => {
    if ((e as Error)?.name === "AbortError") return false;
    if (!limitHit(e)) toast({ title, description: reasonOf(e) ?? "Check your connection and try again.", variant: "destructive" });
    return true;
  };

  const handleAnalyze = async () => {
    if (!prompt.trim()) return;
    update({ step: "analyzing", analysis: "" });
    try {
      const analysis = await analyzeStream("/api/ai/analyze", {
        prompt,
        subject: course ? course.name : (subject || undefined),
        courseId: course?.id || undefined
      });
      update({ step: "analyzed", analysis });
    } catch (e) {
      if (failed(e, "Couldn't read the prompt")) update({ step: "input" });
    }
  };

  const handleGenerateDraft = async () => {
    update({ step: "drafting" });
    try {
      const content = await draftStream("/api/ai/draft", {
        prompt,
        subject: course ? course.name : (subject || undefined),
        ideaDirection: direction || undefined,
        toneSummary: toneProfile?.toneSummary || undefined,
        courseId: course?.id || undefined
      });
      savedEntryId.current = null;
      update({ step: "drafted", draft: content });
    } catch (e) {
      if (failed(e, "Couldn't write the draft")) update({ step: "analyzed" });
    }
  };

  const handleRefine = async (instruction: string) => {
    if (!currentDraft) return;
    try {
      const content = await refineStream("/api/ai/refine", {
        currentDraft,
        instruction,
        prompt,
        toneSummary: toneProfile?.toneSummary || undefined,
        courseId: course?.id || undefined
      });
      update({ draft: content });
      setCustomInstruction("");
    } catch (e) {
      failed(e, "Couldn't change the draft");
    }
  };

  const handleGenerateReply = async () => {
    if (!prompt || !classmatePost) return;
    try {
      const reply = await replyStream("/api/ai/classmate-replies", {
        originalPrompt: prompt,
        classmatePost,
        toneSummary: toneProfile?.toneSummary || undefined,
        courseId: course?.id || undefined
      });
      update({ reply });
    } catch (e) {
      failed(e, "Couldn't write the replies");
    }
  };

  const [isCopied, setIsCopied] = useState(false);
  const [isCopiedReply, setIsCopiedReply] = useState(false);

  const copyToClipboard = async (text: string, which: "draft" | "reply" = "draft") => {
    if (!(await copyText(text))) {
      toast({ title: "Couldn't copy", description: "Select the text and copy it yourself.", variant: "destructive" });
      return;
    }
    if (which === "reply") {
      setIsCopiedReply(true);
      setTimeout(() => setIsCopiedReply(false), 2000);
    } else {
      setIsCopied(true);
      setTimeout(() => setIsCopied(false), 2000);
    }
    toast({ title: "Copied!" });
  };

  const [saveTitle, setSaveTitle] = useState("");
  const [saveDialogOpen, setSaveDialogOpen] = useState(false);

  // Set when the entry was made but its text wasn't stored, so trying again doesn't make a second entry.
  const savedEntryId = useRef<number | null>(null);

  const handleSaveToAssignment = async () => {
    if (!saveTitle || createAssignment.isPending || saveDraft.isPending) return;
    try {
      savedEntryId.current ??= (await createAssignment.mutateAsync({
        data: { title: saveTitle, prompt, subject: course ? course.name : (subject || undefined), courseId: course?.id || undefined },
      })).id;
      await saveDraft.mutateAsync({ id: savedEntryId.current, data: { content: currentDraft, draftType: "initial" } });
      savedEntryId.current = null;
      toast({ title: "Saved!", description: "Find it under Saved." });
      setSaveDialogOpen(false);
      setSaveTitle("");
      queryClient.invalidateQueries({ queryKey: getListAssignmentsQueryKey() });
      queryClient.invalidateQueries({ queryKey: getListCoursesQueryKey() });
      if (course) queryClient.invalidateQueries({ queryKey: getGetCourseQueryKey(course.id) });
    } catch (err) {
      toast({ title: "Couldn't save it", description: failureReason(err), variant: "destructive" });
    }
  };

  const currentStep = getStepNumber(step);
  const isInProgress = step !== "input";

  return (
    <div className="space-y-5 animate-in fade-in slide-in-from-bottom-4 duration-500 max-w-3xl mx-auto">
      <PaywallModal feature={paywall} onClose={() => setPaywall(null)} />

      {/* Header */}
      <div className="flex items-start justify-between gap-4">
        <div>
          <div className="flex items-center gap-2 mb-1.5">
            <span className="relative flex h-2 w-2">
              <span className="animate-ping absolute inline-flex h-full w-full rounded-full opacity-50" style={{ background: "#7c5cfc" }} />
              <span className="relative inline-flex rounded-full h-2 w-2" style={{ background: "#7c5cfc" }} />
            </span>
            <span className="text-xs font-semibold tracking-wide" style={{ color: "#9d80ff" }}>Your AI classmate is ready</span>
          </div>
          <h1 className="text-2xl font-bold tracking-tight text-white">What are you stuck on?</h1>
          <p className="text-sm mt-1" style={{ color: "hsl(220 14% 79%)" }}>Drop your prompt, get unstuck in seconds — always in your own voice.</p>
          {course ? (
            <div className="flex items-center gap-2 mt-2.5 px-3 py-1.5 rounded-lg w-fit" style={{ background: `${course.color || "#7c5cfc"}15`, border: `1px solid ${course.color || "#7c5cfc"}30` }}>
              <span className="w-2 h-2 rounded-full shrink-0" style={{ backgroundColor: course.color || "#7c5cfc" }} />
              <span className="text-xs font-semibold" style={{ color: textColor(course.color || "#9d80ff") }}>
                {course.name}
              </span>
              <span className="text-xs" style={{ color: "hsl(220 14% 79%)" }}>— context loaded</span>
            </div>
          ) : courses?.length === 0 && (
            <p className="text-sm mt-2" style={{ color: "hsl(220 14% 79%)" }}>
              <Link href="/courses" className="font-semibold hover:underline" style={{ color: "#9d80ff" }}>Add a course</Link>{" "}
              so your classmate knows what class this is for.
            </p>
          )}
        </div>
        {isInProgress && (
          <button
            onClick={handleReset}
            className="flex items-center gap-1.5 px-3 py-1.5 rounded-lg text-sm font-medium transition-colors shrink-0 mt-1"
            style={{ color: "hsl(220 14% 79%)", background: "hsl(258 14% 21%)", border: "1px solid hsl(258 12% 30%)" }}
            onMouseEnter={e => { (e.currentTarget as HTMLButtonElement).style.color = "hsl(220 20% 85%)"; }}
            onMouseLeave={e => { (e.currentTarget as HTMLButtonElement).style.color = "hsl(220 14% 79%)"; }}
          >
            <RotateCcw className="w-3.5 h-3.5" />
            Start over
          </button>
        )}
      </div>

      {/* Step indicator */}
      <div className="flex items-center gap-0">
        {STEPS.map((s, i) => {
          const done = currentStep > s.n;
          const active = currentStep === s.n;
          return (
            <div key={s.n} className="flex items-center flex-1 last:flex-none">
              <div className="flex items-center gap-2.5">
                <div
                  className="w-7 h-7 rounded-full flex items-center justify-center text-xs font-bold shrink-0 transition-all duration-300"
                  style={done
                    ? { background: "linear-gradient(135deg, #7c5cfc, #5037c8)", color: "white", boxShadow: "0 0 12px hsl(256 90% 67% / 0.4)" }
                    : active
                    ? { background: "hsl(256 90% 67% / 0.15)", color: "#9d80ff", border: "2px solid hsl(256 90% 67% / 0.6)" }
                    : { background: "hsl(258 14% 21%)", color: "hsl(220 14% 77%)", border: "1px solid hsl(258 12% 30%)" }
                  }
                >
                  {done ? <Check className="w-3.5 h-3.5" /> : s.n}
                </div>
                <span className="text-xs hidden sm:block whitespace-nowrap font-medium" style={{ color: active ? "hsl(220 20% 85%)" : "hsl(220 14% 77%)" }}>
                  {s.label}
                </span>
              </div>
              {i < STEPS.length - 1 && (
                <div className="flex-1 h-px mx-3 transition-all duration-500" style={{ background: done ? "linear-gradient(90deg, #7c5cfc, hsl(258 12% 32%))" : "hsl(258 12% 28%)" }} />
              )}
            </div>
          );
        })}
      </div>

      {/* Voice nudge — only when no profile set */}
      {!toneProfile?.toneSummary && step === "input" && (
        <div className="flex items-center gap-3 px-4 py-3 rounded-lg border" style={{ background: "hsl(256 90% 67% / 0.08)", borderColor: "hsl(256 90% 67% / 0.25)", color: "hsl(256 90% 75%)" }}>
          <Mic className="w-4 h-4 shrink-0" />
          <p className="text-xs leading-relaxed">
            Your classmate doesn't know your writing voice yet.{" "}
            <Link href="/tone-profile" className="underline font-medium hover:opacity-80">Set it up in 2 minutes</Link>
            {" "}and drafts will follow your style.
          </p>
        </div>
      )}

      {/* Step 1 — Prompt input */}
      <div className="rounded-2xl overflow-hidden" style={{ background: "hsl(258 14% 21%)", border: "1px solid hsl(258 12% 30%)" }}>
        <div className="p-5 space-y-4">
          {!!courses?.length && (
            <div className="space-y-1.5">
              <Label htmlFor="write-course" className="text-sm font-semibold" style={{ color: "hsl(220 14% 80%)" }}>Course <span className="font-normal" style={{ color: "hsl(220 14% 77%)" }}>(optional)</span></Label>
              <Select value={courseId ? String(courseId) : "none"} onValueChange={(v) => update({ courseId: v === "none" ? null : Number(v) })} disabled={step !== "input"}>
                <SelectTrigger id="write-course"><SelectValue /></SelectTrigger>
                <SelectContent>
                  <SelectItem value="none">No course</SelectItem>
                  {courses.map((c) => <SelectItem key={c.id} value={String(c.id)}>{c.name}</SelectItem>)}
                </SelectContent>
              </Select>
            </div>
          )}
          {!courseId && (
            <div className="space-y-1.5">
              <Label className="text-sm font-semibold" style={{ color: "hsl(220 14% 80%)" }}>Subject <span className="font-normal" style={{ color: "hsl(220 14% 77%)" }}>(optional)</span></Label>
              <Input
                placeholder="e.g. Cybersecurity 301"
                value={subject}
                onChange={(e) => update({ subject: e.target.value })}
                disabled={step !== "input"}
              />
            </div>
          )}
          <div className="space-y-1.5">
            <Label className="text-sm font-semibold" style={{ color: "hsl(220 14% 80%)" }}>Discussion prompt</Label>
            <Textarea
              placeholder="Paste the prompt or question here…"
              className="min-h-[140px] resize-none"
              style={{ background: "hsl(258 16% 18%)", borderColor: "hsl(258 12% 32%)" }}
              value={prompt}
              onChange={(e) => update({ prompt: e.target.value })}
              disabled={step !== "input"}
              onKeyDown={(e) => {
                if ((e.metaKey || e.ctrlKey) && e.key === "Enter" && step === "input" && prompt.trim()) {
                  e.preventDefault();
                  handleAnalyze();
                }
              }}
            />
          </div>
          {step === "input" && (
            <button
              onClick={handleAnalyze}
              disabled={!prompt.trim() || isAnalyzing}
              className="w-full flex items-center justify-center gap-2 py-3 rounded-xl text-sm font-bold text-white transition-all hover:-translate-y-0.5 active:scale-[0.98] disabled:opacity-40 disabled:cursor-not-allowed disabled:hover:translate-y-0"
              style={{ background: "linear-gradient(135deg, #7c5cfc 0%, #5037c8 100%)", boxShadow: "0 4px 20px hsl(256 90% 67% / 0.3)" }}
            >
              {isAnalyzing
                ? <><Loader2 className="w-4 h-4 animate-spin" /> Breaking it down…</>
                : <><Sparkles className="w-4 h-4" /> Break it down</>
              }
            </button>
          )}
        </div>
      </div>

      {/* Step 2 — Analysis */}
      {(step === "analyzing" || step === "analyzed" || step === "drafting" || step === "drafted") && (
        <div className="rounded-2xl overflow-hidden" style={{ background: "hsl(258 18% 21%)", border: "1px solid hsl(256 90% 67% / 0.2)", boxShadow: "0 0 0 1px hsl(256 90% 67% / 0.05) inset" }}>
          <div className="px-5 py-4 flex items-center gap-2.5" style={{ borderBottom: "1px solid hsl(256 90% 67% / 0.12)" }}>
            <div className="w-6 h-6 rounded-lg flex items-center justify-center shrink-0" style={{ background: "hsl(256 90% 67% / 0.15)" }}>
              <Sparkles className="w-3.5 h-3.5" style={{ color: "#9d80ff" }} />
            </div>
            <span className="text-sm font-semibold" style={{ color: "hsl(220 20% 82%)" }}>Here's what we're working with</span>
          </div>
          <div className="p-5 space-y-5">
            <div className="text-sm leading-relaxed font-sans" style={{ color: "hsl(220 10% 75%)" }}>
              {(isAnalyzing ? analyzeContent : analysis) ? <RichText text={isAnalyzing ? analyzeContent : analysis} streaming={isAnalyzing} /> : (
                <div className="flex items-center gap-2" style={{ color: "hsl(220 14% 78%)" }}>
                  <Loader2 className="w-4 h-4 animate-spin" /> Reading the prompt…
                </div>
              )}
            </div>

            {step === "analyzed" && (
              <div className="space-y-3 pt-4" style={{ borderTop: "1px solid hsl(256 90% 67% / 0.12)" }}>
                <Label className="text-sm font-semibold" style={{ color: "hsl(220 14% 80%)" }}>
                  Which angle do we go with?{" "}
                  <span className="font-normal" style={{ color: "hsl(220 14% 77%)" }}>(optional)</span>
                </Label>
                <Input
                  placeholder="e.g. Angle 2, or type your own direction…"
                  value={direction}
                  onChange={(e) => update({ direction: e.target.value })}
                  onKeyDown={(e) => e.key === "Enter" && handleGenerateDraft()}
                  style={{ background: "hsl(258 16% 18%)", borderColor: "hsl(258 12% 32%)" }}
                />
                <button
                  onClick={handleGenerateDraft}
                  className="w-full flex items-center justify-center gap-2 py-3 rounded-xl text-sm font-bold text-white transition-all hover:-translate-y-0.5 active:scale-[0.98]"
                  style={{ background: "linear-gradient(135deg, #7c5cfc 0%, #5037c8 100%)", boxShadow: "0 4px 20px hsl(256 90% 67% / 0.3)" }}
                >
                  Let's write it <ArrowRight className="w-4 h-4" />
                </button>
              </div>
            )}
          </div>
        </div>
      )}

      {/* Step 3 — Draft */}
      {(step === "drafting" || step === "drafted") && (
        <div className="rounded-2xl overflow-hidden" style={{ background: "hsl(258 14% 21%)", border: "1px solid hsl(258 12% 30%)" }}>
          <div className="px-5 py-4 flex items-center justify-between gap-3" style={{ borderBottom: "1px solid hsl(258 12% 28%)" }}>
            <span className="text-sm font-semibold" style={{ color: "hsl(220 20% 82%)" }}>Here's your draft</span>
            {step === "drafted" && !isDrafting && !isRefining && (
              <span className="flex items-center gap-1.5 text-xs font-semibold px-2.5 py-1 rounded-full" style={{ background: "hsl(142 70% 42% / 0.12)", color: "hsl(142 60% 55%)", border: "1px solid hsl(142 70% 42% / 0.2)" }}>
                <Check className="w-3 h-3" /> Ready
              </span>
            )}
          </div>
          <div className="p-5 space-y-4">
            <div className="rounded-xl p-5 min-h-[180px] text-sm leading-7 font-sans" style={{ background: "hsl(258 16% 18%)", border: "1px solid hsl(258 12% 28%)", color: "hsl(220 10% 82%)" }}>
              <RichText text={isRefining ? refineContent : isDrafting ? draftContent : currentDraft} streaming={isDrafting || isRefining} />
            </div>

            {step === "drafted" && !isRefining && (
              <div className="flex justify-end gap-2">
                <button
                  onClick={() => copyToClipboard(currentDraft)}
                  className="flex items-center gap-1.5 px-3.5 py-2 rounded-xl text-sm font-medium transition-all"
                  style={{ background: "hsl(258 14% 27%)", border: "1px solid hsl(258 12% 32%)", color: "hsl(220 14% 77%)" }}
                  onMouseEnter={e => { (e.currentTarget as HTMLButtonElement).style.color = "hsl(220 20% 82%)"; }}
                  onMouseLeave={e => { (e.currentTarget as HTMLButtonElement).style.color = "hsl(220 14% 77%)"; }}
                >
                  {isCopied ? <Check className="w-3.5 h-3.5 text-green-400" /> : <Copy className="w-3.5 h-3.5" />}
                  {isCopied ? "Copied" : "Copy"}
                </button>
                <Dialog open={saveDialogOpen} onOpenChange={setSaveDialogOpen}>
                  <DialogTrigger asChild>
                    <button
                      className="flex items-center gap-1.5 px-3.5 py-2 rounded-xl text-sm font-bold text-white transition-all hover:-translate-y-px"
                      style={{ background: "linear-gradient(135deg, #7c5cfc 0%, #5037c8 100%)", boxShadow: "0 4px 14px hsl(256 90% 67% / 0.3)" }}
                    >
                      <Save className="w-3.5 h-3.5" /> Save draft
                    </button>
                  </DialogTrigger>
                  <DialogContent>
                    <DialogHeader>
                      <DialogTitle>Save this draft</DialogTitle>
                      <DialogDescription>Give it a name to find it later under Saved.</DialogDescription>
                    </DialogHeader>
                    <div className="px-6 py-5 space-y-2">
                      <Label>Title</Label>
                      <Input
                        placeholder="e.g. Week 3 Discussion"
                        value={saveTitle}
                        onChange={(e) => setSaveTitle(e.target.value)}
                        onKeyDown={(e) => e.key === "Enter" && saveTitle && handleSaveToAssignment()}
                        autoFocus
                      />
                    </div>
                    <DialogFooter>
                      <Button variant="outline" onClick={() => setSaveDialogOpen(false)}>Cancel</Button>
                      <Button onClick={handleSaveToAssignment} disabled={!saveTitle || createAssignment.isPending || saveDraft.isPending}>
                        {(createAssignment.isPending || saveDraft.isPending) && <Loader2 className="w-4 h-4 mr-2 animate-spin" />}
                        Save
                      </Button>
                    </DialogFooter>
                  </DialogContent>
                </Dialog>
              </div>
            )}


            {step === "drafted" && (
              <div className="pt-4 space-y-3" style={{ borderTop: "1px solid hsl(258 12% 28%)" }}>
                <p className="text-[10px] font-bold uppercase tracking-widest" style={{ color: "hsl(220 14% 78%)" }}>Refine the tone</p>
                <div className="flex flex-wrap gap-2">
                  {["Shorter", "More like me", "Add detail", "More direct", "Less formal", "More academic"].map((opt) => (
                    <button
                      key={opt}
                      onClick={() => handleRefine(opt)}
                      disabled={isRefining}
                      className="text-xs px-3 py-1.5 rounded-lg font-medium transition-all disabled:opacity-40"
                      style={{ background: "hsl(258 14% 27%)", border: "1px solid hsl(258 12% 32%)", color: "hsl(220 14% 80%)" }}
                      onMouseEnter={e => { (e.currentTarget as HTMLButtonElement).style.borderColor = "hsl(256 90% 67% / 0.35)"; (e.currentTarget as HTMLButtonElement).style.color = "#9d80ff"; }}
                      onMouseLeave={e => { (e.currentTarget as HTMLButtonElement).style.borderColor = "hsl(258 12% 32%)"; (e.currentTarget as HTMLButtonElement).style.color = "hsl(220 14% 80%)"; }}
                    >
                      {opt}
                    </button>
                  ))}
                </div>
                <div className="flex gap-2">
                  <Input
                    placeholder="Tell me what to change…"
                    value={customInstruction}
                    onChange={(e) => setCustomInstruction(e.target.value)}
                    onKeyDown={(e) => e.key === "Enter" && customInstruction.trim() && handleRefine(customInstruction)}
                    disabled={isRefining}
                    className="text-sm"
                    style={{ background: "hsl(258 16% 18%)", borderColor: "hsl(258 12% 32%)" }}
                  />
                  <button
                    onClick={() => handleRefine(customInstruction)}
                    disabled={!customInstruction.trim() || isRefining}
                    className="px-4 py-2 rounded-xl text-sm font-bold text-white transition-all disabled:opacity-40 hover:-translate-y-px"
                    style={{ background: "linear-gradient(135deg, #7c5cfc 0%, #5037c8 100%)" }}
                  >
                    {isRefining ? <Loader2 className="w-4 h-4 animate-spin" /> : "Go"}
                  </button>
                </div>
              </div>
            )}
          </div>
        </div>
      )}

      {/* Reply to classmate */}
      {step === "drafted" && (
        <div className="rounded-2xl overflow-hidden" style={{ background: "hsl(258 14% 21%)", border: "1px solid hsl(258 12% 30%)" }}>
          <div className="px-5 py-4" style={{ borderBottom: "1px solid hsl(258 12% 28%)" }}>
            <p className="text-sm font-semibold" style={{ color: "hsl(220 20% 82%)" }}>Reply to a classmate</p>
            <p className="text-xs mt-0.5" style={{ color: "hsl(220 14% 79%)" }}>Paste their post — get two reply options, one agreeable, one that pushes back.</p>
          </div>
          <div className="p-5 space-y-3">
            <Textarea
              placeholder="Paste their post here…"
              className="min-h-[90px] resize-none text-sm"
              style={{ background: "hsl(258 16% 18%)", borderColor: "hsl(258 12% 32%)" }}
              value={classmatePost}
              onChange={(e) => update({ classmatePost: e.target.value })}
            />
            <button
              onClick={handleGenerateReply}
              disabled={!classmatePost.trim() || isReplying}
              className="flex items-center gap-2 px-4 py-2.5 rounded-xl text-sm font-semibold transition-all disabled:opacity-40 hover:-translate-y-px"
              style={{ background: "hsl(210 80% 58% / 0.12)", border: "1px solid hsl(210 80% 58% / 0.25)", color: "#7bb3f7" }}
            >
              {isReplying
                ? <><Loader2 className="w-4 h-4 animate-spin" /> Writing options…</>
                : <><Mic className="w-4 h-4" /> Get reply options</>
              }
            </button>

            {(reply || isReplying) && (
              <div className="rounded-xl p-5 text-sm font-sans leading-7" style={{ background: "hsl(258 16% 18%)", border: "1px solid hsl(258 12% 28%)", color: "hsl(220 10% 78%)" }}>
                <RichText text={isReplying ? replyContent : reply} streaming={isReplying} />
              </div>
            )}
            {reply && !isReplying && (
              <div className="flex justify-end">
                <button
                  onClick={() => copyToClipboard(reply, "reply")}
                  className="flex items-center gap-1.5 px-3 py-1.5 rounded-lg text-xs font-medium transition-colors"
                  style={{ color: "hsl(220 14% 75%)" }}
                  onMouseEnter={e => { (e.currentTarget as HTMLButtonElement).style.color = "hsl(220 20% 75%)"; }}
                  onMouseLeave={e => { (e.currentTarget as HTMLButtonElement).style.color = "hsl(220 14% 75%)"; }}
                >
                  {isCopiedReply ? <Check className="w-3.5 h-3.5 text-green-400" /> : <Copy className="w-3.5 h-3.5" />}
                  Copy reply
                </button>
              </div>
            )}
          </div>
        </div>
      )}
    </div>
  );
}
