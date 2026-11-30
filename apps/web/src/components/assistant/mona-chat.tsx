"use client";

import {
  ASSISTANT_ACTIONS,
  ASSISTANT_MESSAGE_MAX,
  type ActionPreview,
  type AssistantStreamEvent,
  type AssistantUnavailable,
  type Locale,
} from "@reserivo/shared";
import { useQueryClient } from "@tanstack/react-query";
import { ArrowUp, CircleAlert, Plus, Sparkles, X } from "lucide-react";
import Image from "next/image";
import { useLocale, useTranslations } from "next-intl";
import { type FormEvent, type KeyboardEvent, useEffect, useId, useRef, useState } from "react";
import { cn } from "cn";
import { ProposalCard, type ProposalAnswer } from "@/components/assistant/proposal-card";
import { Button } from "@/components/ui/button";
import { type AssistantRequest, streamAssistant, useAssistantStatus } from "@/lib/assistant";
import { ghostPillSm, pillButtonSm } from "@/lib/v3";

/** Each has a message under assistant.errors. cap and daily also lock the composer until the limit resets. */
type ErrorKind = "off" | "cap" | "daily" | "chatFull" | "declined" | "failed";
type Blocked = "cap" | "daily";

interface Entry {
  id: number;
  from: "you" | "mona";
  text: string;
  error?: ErrorKind;
  /** A change she proposed, and where the person's answer to it stands. */
  proposal?: { actions: ActionPreview[]; answer: ProposalAnswer };
}

const TOOL_KEYS = [
  "get_schedule",
  "find_clients",
  "get_client",
  "list_team",
  "list_services",
  "get_business",
  "get_team_member_hours",
  "find_open_times",
] as const;
type ToolKey = (typeof TOOL_KEYS)[number];
const isToolKey = (name: string): name is ToolKey => (TOOL_KEYS as readonly string[]).includes(name);
const isAction = (name: string) => (ASSISTANT_ACTIONS as readonly string[]).includes(name);
type Activity = ToolKey | "action" | "thinking";

const SUGGESTIONS = ["today", "openTomorrow", "setup"] as const;

/**
 * Mona's chat panel, for everyone on the team. A launcher pill sits in the
 * bottom corner of every business page; the panel opens over the page without
 * blocking it, so the schedule stays usable underneath. Hidden entirely while
 * Mona is switched off for the deployment.
 *
 * Replies arrive as plain text (her prompt asks for no Markdown) and stream in
 * as they are written; the log is a polite live region, so a screen reader
 * hears the reply once rather than token by token.
 */
export function MonaChat({ salonId }: { salonId: string }) {
  const t = useTranslations("assistant");
  const locale = useLocale() as Locale;
  const status = useAssistantStatus(salonId);
  const queryClient = useQueryClient();

  const [open, setOpen] = useState(false);
  const [entries, setEntries] = useState<Entry[]>([]);
  const [draft, setDraft] = useState("");
  const [busy, setBusy] = useState(false);
  const [activity, setActivity] = useState<Activity | null>(null);
  const [conversationId, setConversationId] = useState<string | undefined>();
  const [blockedNow, setBlockedNow] = useState<Blocked | null>(null);

  const panelId = useId();
  const titleId = useId();
  const launcher = useRef<HTMLButtonElement>(null);
  const input = useRef<HTMLTextAreaElement>(null);
  const log = useRef<HTMLDivElement>(null);
  const inflight = useRef<AbortController | null>(null);
  const nextId = useRef(0);

  // A reply still streaming when the page goes away is abandoned; the server saves nothing for it.
  useEffect(() => () => inflight.current?.abort(), []);

  useEffect(() => {
    if (open) input.current?.focus();
  }, [open]);

  // Follow the reply as it grows.
  useEffect(() => {
    log.current?.scrollTo({ top: log.current.scrollHeight });
  }, [entries, activity]);

  if (!status.data || status.data.reason === "OFF") return null;
  const unavailable: Blocked | null = blockedNow ?? blockedBy(status.data.reason);

  const close = () => {
    setOpen(false);
    launcher.current?.focus();
  };

  const newChat = () => {
    inflight.current?.abort();
    setEntries([]);
    setConversationId(undefined);
    setBusy(false);
    setActivity(null);
    input.current?.focus();
  };

  const setAnswer = (entryId: number, answer: ProposalAnswer) =>
    setEntries((list) => list.map((e) => (e.id === entryId && e.proposal ? { ...e, proposal: { ...e.proposal, answer } } : e)));

  function send(message: string) {
    const text = message.trim();
    if (!text || busy || unavailable) return;
    // Writing again instead of answering leaves the proposal undone; the server tells her so.
    setEntries((list) =>
      list.map((e) => (e.proposal?.answer === "waiting" ? { ...e, proposal: { ...e.proposal, answer: "skipped" } } : e)),
    );
    setEntries((list) => [...list, { id: ++nextId.current, from: "you", text }]);
    setDraft("");
    void run({ route: "chat", body: { conversationId, message: text, locale } });
  }

  async function answer(entryId: number, approve: boolean) {
    if (!conversationId || busy) return;
    setAnswer(entryId, "sending");
    const settled = await run({ route: "confirm", body: { conversationId, approve, locale } });
    // If the answer never reached the server, the card stays answerable.
    setAnswer(entryId, settled ? (approve ? "confirmed" : "cancelled") : "waiting");
  }

  /** Streams one request into a new reply from Mona. Resolves true once the server acted on it. */
  async function run(request: AssistantRequest): Promise<boolean> {
    const monaId = ++nextId.current;
    setEntries((list) => [...list, { id: monaId, from: "mona", text: "" }]);
    setBusy(true);
    setActivity("thinking");

    const update = (patch: (e: Entry) => Entry) => setEntries((list) => list.map((e) => (e.id === monaId ? patch(e) : e)));
    const fail = (error: ErrorKind) => update((e) => ({ ...e, error }));

    const abort = new AbortController();
    inflight.current = abort;
    let finished = false;
    let accepted = false;
    let refused = false;
    const onEvent = (event: AssistantStreamEvent) => {
      // A reply abandoned by "New chat" must not write into the next conversation.
      if (abort.signal.aborted) return;
      accepted = !refused;
      switch (event.type) {
        case "text":
          setActivity(null);
          update((e) => ({ ...e, text: e.text + event.text }));
          break;
        case "tool":
          // Text written before a lookup is her preamble; keep it and show what she is checking.
          setActivity(isToolKey(event.name) ? event.name : isAction(event.name) ? "action" : "thinking");
          update((e) => (e.text && !e.text.endsWith("\n") ? { ...e, text: `${e.text}\n\n` } : e));
          break;
        case "confirm":
          update((e) => ({ ...e, proposal: { actions: event.actions, answer: "waiting" } }));
          break;
        case "changed":
          // The schedule, settings and setup guide underneath all refetch.
          void queryClient.invalidateQueries();
          break;
        case "conversation":
          setConversationId(event.conversationId);
          break;
        case "done":
          finished = true;
          break;
        case "error":
          finished = true;
          if (event.code === "UNAVAILABLE") {
            // Turned away before anything ran: a proposal stays answerable.
            accepted = false;
            refused = true;
            const blocked = blockedBy(event.reason ?? null);
            if (blocked) setBlockedNow(blocked);
            fail(blocked ?? "off");
          } else {
            fail(event.code === "CHAT_FULL" ? "chatFull" : event.code === "DECLINED" ? "declined" : "failed");
          }
          break;
      }
    };

    try {
      await streamAssistant(salonId, request, onEvent, abort.signal);
      if (!finished && !abort.signal.aborted) fail("failed");
    } catch {
      if (!abort.signal.aborted) fail("failed");
    } finally {
      if (inflight.current === abort) {
        inflight.current = null;
        setBusy(false);
        setActivity(null);
      }
    }
    return accepted;
  }

  const onSubmit = (e: FormEvent) => {
    e.preventDefault();
    void send(draft);
  };

  // Enter sends; Shift+Enter is a new line, as in every chat box people already know.
  const onKeyDown = (e: KeyboardEvent<HTMLTextAreaElement>) => {
    if (e.key === "Enter" && !e.shiftKey && !e.nativeEvent.isComposing) {
      e.preventDefault();
      void send(draft);
    }
  };

  return (
    <div data-component="MonaChat">
      {open && (
        <section
          id={panelId}
          role="dialog"
          aria-modal="false"
          aria-labelledby={titleId}
          data-component="MonaPanel"
          onKeyDown={(e) => {
            // Escape also cancels a Korean or Chinese composition; that one is not ours.
            if (e.key === "Escape" && !e.nativeEvent.isComposing) close();
          }}
          className="fixed inset-x-4 bottom-20 z-40 flex max-h-[min(640px,calc(100dvh-7rem))] flex-col overflow-hidden rounded-2xl bg-card text-foreground shadow-[inset_0_0_0_1px_var(--border),0_12px_32px_-12px_rgba(18,18,42,0.25)] sm:left-auto sm:w-[400px]"
        >
          <header className="flex items-center justify-between gap-2 bg-butter px-5 py-3">
            <div className="min-w-0">
              <h2 id={titleId} className="font-heading text-xl leading-tight">
                {t("title")}
              </h2>
              <p className="text-xs text-muted-foreground">{t("subtitle")}</p>
            </div>
            <div className="flex shrink-0 items-center gap-1">
              {entries.length > 0 && (
                <Button type="button" variant="ghost" className={cn(ghostPillSm, "px-3")} onClick={newChat}>
                  <Plus aria-hidden />
                  {t("newChat")}
                </Button>
              )}
              <Button type="button" variant="ghost" size="icon" className="size-10 rounded-full" onClick={close} aria-label={t("close")}>
                <X aria-hidden />
              </Button>
            </div>
          </header>

          <div ref={log} role="log" aria-live="polite" aria-busy={busy} aria-label={t("logLabel")} className="min-h-0 flex-1 overflow-y-auto px-5 py-4">
            {entries.length === 0 ? (
              <div className="grid justify-items-center gap-3 py-2 text-center" data-component="MonaWelcome">
                <Image src="/images/mona-magnifier.png" alt="" width={720} height={715} sizes="112px" className="h-auto w-28" />
                <p className="font-heading text-lg">{t("welcomeTitle")}</p>
                <p className="text-sm text-body">{t("welcomeBody")}</p>
                {!unavailable && (
                  <ul className="mt-1 grid w-full gap-2">
                    {SUGGESTIONS.map((key) => (
                      <li key={key}>
                        <button
                          type="button"
                          onClick={() => void send(t(`suggestions.${key}`))}
                          className="w-full rounded-full bg-lavender px-4 py-2 text-left text-sm text-foreground outline-none hover:bg-surface-muted focus-visible:ring-3 focus-visible:ring-ring"
                        >
                          {t(`suggestions.${key}`)}
                        </button>
                      </li>
                    ))}
                  </ul>
                )}
              </div>
            ) : (
              <ol className="grid gap-4">
                {entries.map((entry) => (
                  <li key={entry.id} className={entry.from === "you" ? "max-w-[85%] justify-self-end" : "justify-self-start"}>
                    <span className="sr-only">{entry.from === "you" ? t("you") : t("title")}: </span>
                    {entry.from === "you" ? (
                      <p className="rounded-2xl bg-lavender px-4 py-2 text-sm whitespace-pre-wrap">{entry.text}</p>
                    ) : (
                      <div className="grid gap-2 text-sm">
                        {entry.text && <p className="whitespace-pre-wrap">{entry.text}</p>}
                        {entry.proposal && (
                          <ProposalCard
                            actions={entry.proposal.actions}
                            answer={entry.proposal.answer === "waiting" && busy ? "sending" : entry.proposal.answer}
                            onAnswer={(approve) => void answer(entry.id, approve)}
                          />
                        )}
                        {entry.error && (
                          <p className="flex items-start gap-2 text-destructive">
                            <CircleAlert aria-hidden className="mt-0.5 size-4 shrink-0" />
                            {t(`errors.${entry.error}`)}
                          </p>
                        )}
                      </div>
                    )}
                  </li>
                ))}
              </ol>
            )}
            {/* Outside the busy log, so "Checking the schedule…" is announced while the reply is held back. */}
            <p role="status" className="mt-3 flex items-center gap-2 text-sm text-muted-foreground empty:hidden">
              {activity && (
                <>
                  <Sparkles aria-hidden className="size-4 animate-pulse motion-reduce:animate-none" />
                  {activity === "thinking" ? t("thinking") : activity === "action" ? t("preparing") : t(`tools.${activity}`)}
                </>
              )}
            </p>
          </div>

          <form method="post" onSubmit={onSubmit} className="grid gap-2 border-t border-border px-4 py-3">
            {unavailable && <p className="text-sm text-muted-foreground">{t(`errors.${unavailable}`)}</p>}
            <div className="flex items-end gap-2">
              <label htmlFor={`${panelId}-input`} className="sr-only">
                {t("inputLabel")}
              </label>
              <textarea
                id={`${panelId}-input`}
                ref={input}
                name="message"
                rows={1}
                value={draft}
                maxLength={ASSISTANT_MESSAGE_MAX}
                disabled={unavailable !== null}
                onChange={(e) => setDraft(e.target.value)}
                onKeyDown={onKeyDown}
                placeholder={t("placeholder")}
                className="max-h-32 min-h-10 flex-1 resize-none rounded-[20px] border border-input bg-card px-4 py-2 text-sm outline-none [field-sizing:content] placeholder:text-muted-foreground focus-visible:ring-3 focus-visible:ring-ring disabled:opacity-50"
              />
              <Button
                type="submit"
                className={cn(pillButtonSm, "size-10 px-0")}
                disabled={busy || unavailable !== null || !draft.trim()}
                aria-label={t("send")}
              >
                <ArrowUp aria-hidden />
              </Button>
            </div>
            <p className="text-xs text-muted-foreground">{t("disclaimer")}</p>
          </form>
        </section>
      )}

      <button
        ref={launcher}
        type="button"
        aria-expanded={open}
        aria-controls={open ? panelId : undefined}
        onClick={() => (open ? close() : setOpen(true))}
        data-component="MonaLauncher"
        className="fixed right-4 bottom-4 z-40 inline-flex h-12 items-center gap-2 rounded-full bg-butter px-5 text-sm font-semibold text-foreground shadow-[inset_0_0_0_1px_var(--border),0_8px_24px_-12px_rgba(18,18,42,0.35)] outline-none transition-transform hover:scale-[1.04] focus-visible:ring-3 focus-visible:ring-ring active:scale-[0.98] motion-reduce:transition-none motion-reduce:hover:scale-100"
      >
        {open ? <X aria-hidden className="size-4" /> : <Sparkles aria-hidden className="size-4" />}
        {open ? t("close") : t("open")}
      </button>
    </div>
  );
}

/** The limits that lock the composer; "OFF" hides Mona altogether, so it is not one of them. */
function blockedBy(reason: AssistantUnavailable | null): Blocked | null {
  return reason === "CAP_REACHED" ? "cap" : reason === "DAILY_LIMIT" ? "daily" : null;
}
