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
import { ArrowUp, CircleAlert, Plus, Sparkles, Square, X } from "lucide-react";
import Image from "next/image";
import { useLocale, useTranslations } from "next-intl";
import { type FormEvent, type KeyboardEvent, useEffect, useId, useRef, useState } from "react";
import { cn } from "cn";
import { MessageText, TypingDots } from "@/components/assistant/mona-message";
import { ProposalCard, type ProposalAnswer } from "@/components/assistant/proposal-card";
import { Button } from "@/components/ui/button";
import { type AssistantRequest, streamAssistant, useAssistantStatus } from "@/lib/assistant";
import { api } from "@/lib/api";
import { ghostPillSm, pillButton } from "@/lib/v3";

/** Each has a message under assistant.errors. cap and daily also lock the composer until the limit resets. */
type ErrorKind = "off" | "cap" | "freeCap" | "daily" | "chatFull" | "declined" | "failed";
type Blocked = "cap" | "freeCap" | "daily";

interface Entry {
  id: number;
  from: "you" | "mona";
  text: string;
  error?: ErrorKind;
  /** A change she proposed, and where the person's answer to it stands. */
  proposal?: { actions: ActionPreview[]; answer: ProposalAnswer };
  /** The person pressed Stop before she finished. */
  stopped?: boolean;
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
  /** Whether the log is scrolled to the bottom, so new text should keep it there. */
  const stick = useRef(true);
  /** Set by Stop, so the abort it causes reads as "stopped" rather than as a failure. */
  const stopping = useRef(false);

  // A reply still streaming when the page goes away is abandoned; the server saves nothing for it.
  useEffect(() => () => inflight.current?.abort(), []);

  useEffect(() => {
    if (open) input.current?.focus();
  }, [open]);

  // Follow the reply as it grows, unless they have scrolled up to read something earlier.
  useEffect(() => {
    if (stick.current) log.current?.scrollTo({ top: log.current.scrollHeight });
  }, [entries, activity]);

  if (!status.data || status.data.reason === "OFF") return null;
  const unavailable: Blocked | null = blockedNow ?? blockedBy(status.data.reason);

  const close = () => {
    setOpen(false);
    launcher.current?.focus();
  };

  const newChat = () => {
    inflight.current?.abort();
    // The old conversation can't be reopened, so it isn't kept. If this fails, the server's own retention removes it later.
    if (conversationId) void api(`/salons/${salonId}/assistant/conversations/${conversationId}`, { method: "DELETE" }).catch(() => undefined);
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
    stick.current = true;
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
      if (abort.signal.aborted && stopping.current) {
        stopping.current = false;
        update((e) => ({ ...e, stopped: true }));
      }
      if (inflight.current === abort) {
        inflight.current = null;
        setBusy(false);
        setActivity(null);
      }
    }
    return accepted;
  }

  /**
   * Stops the reply being written. The server is told by the closed
   * connection and saves nothing for an unfinished turn; a change already
   * confirmed has still happened.
   */
  const stop = () => {
    stopping.current = true;
    inflight.current?.abort();
  };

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
          // A fixed height, so the panel doesn't grow and jump while a reply streams in.
          // Flat, like every Morrri surface: a Line ring separates it, not a shadow.
          className="fixed inset-x-4 bottom-[calc(5rem+env(safe-area-inset-bottom))] z-40 flex h-[min(600px,calc(100dvh-9rem))] flex-col overflow-hidden rounded-2xl bg-card text-foreground ring-1 ring-border sm:left-auto sm:w-[420px]"
        >
          <header className="flex items-center justify-between gap-2 bg-butter py-3 pr-3 pl-5">
            <div className="min-w-0">
              <h2 id={titleId} className="font-heading text-xl leading-tight">
                {t("title")}
              </h2>
              {/* Once they are talking, the conversation says what she is for. */}
              {entries.length === 0 && <p className="text-xs text-muted-foreground">{t("subtitle")}</p>}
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

          <div
            ref={log}
            role="log"
            aria-live="polite"
            aria-busy={busy}
            aria-label={t("logLabel")}
            onScroll={(e) => {
              const el = e.currentTarget;
              stick.current = el.scrollHeight - el.scrollTop - el.clientHeight < 48;
            }}
            className="min-h-0 flex-1 overflow-y-auto px-4 py-4"
          >
            {entries.length === 0 ? (
              <div className="grid justify-items-center gap-3 px-2 py-2 text-center" data-component="MonaWelcome">
                <Image src="/images/mona-magnifier.png" alt="" width={720} height={715} sizes="112px" className="h-auto w-28" />
                <p className="font-heading text-xl">{t("welcomeTitle")}</p>
                <p className="text-sm text-body">{t("welcomeBody")}</p>
                {!unavailable && (
                  <ul className="mt-2 flex flex-wrap justify-center gap-2">
                    {SUGGESTIONS.map((key) => (
                      <li key={key}>
                        {/* DESIGN.md chip: a 32px pill with a Line ring. */}
                        <button
                          type="button"
                          onClick={() => send(t(`suggestions.${key}`))}
                          className="min-h-8 rounded-full bg-card px-3 py-1 text-left text-sm text-foreground ring-1 ring-border transition-colors outline-none hover:bg-surface-muted focus-visible:ring-3 focus-visible:ring-ring"
                        >
                          {t(`suggestions.${key}`)}
                        </button>
                      </li>
                    ))}
                  </ul>
                )}
              </div>
            ) : (
              <ol className="grid gap-3">
                {entries.map((entry, index) => {
                  const live = busy && index === entries.length - 1;
                  if (entry.from === "you") {
                    return (
                      <li key={entry.id} className="max-w-[85%] justify-self-end">
                        <span className="sr-only">{t("you")}: </span>
                        <p className="rounded-2xl rounded-br-md bg-lavender px-4 py-2.5 text-sm whitespace-pre-wrap">{entry.text}</p>
                      </li>
                    );
                  }
                  const waiting = live && !entry.text && !entry.proposal && !entry.error;
                  return (
                    <li key={entry.id} className="grid max-w-[92%] justify-items-start gap-2 justify-self-start text-sm">
                      <span className="sr-only">{t("title")}: </span>
                      {(entry.text || waiting) && (
                        <div className="rounded-2xl rounded-bl-md bg-muted px-4 py-2.5">
                          {waiting ? <TypingDots /> : <MessageText text={entry.text} />}
                        </div>
                      )}
                      {entry.proposal && (
                        <ProposalCard
                          actions={entry.proposal.actions}
                          answer={entry.proposal.answer === "waiting" && busy ? "sending" : entry.proposal.answer}
                          onAnswer={(approve) => void answer(entry.id, approve)}
                        />
                      )}
                      {entry.stopped && <p className="px-1 text-xs text-muted-foreground">{t("stopped")}</p>}
                      {entry.error && (
                        <p className="flex items-start gap-2 px-1 text-destructive">
                          <CircleAlert aria-hidden className="mt-0.5 size-4 shrink-0" />
                          {t(`errors.${entry.error}`)}
                        </p>
                      )}
                    </li>
                  );
                })}
              </ol>
            )}
          </div>

          {/* Outside the busy log, so "Checking the schedule…" is announced while the reply is held back. */}
          <p role="status" className="flex items-center gap-2 px-5 pb-1 text-xs text-muted-foreground empty:hidden">
            {activity && (
              <>
                <Sparkles aria-hidden className="size-3.5 animate-pulse motion-reduce:animate-none" />
                {activity === "thinking" ? t("thinking") : activity === "action" ? t("preparing") : t(`tools.${activity}`)}
              </>
            )}
          </p>

          <form method="post" onSubmit={onSubmit} className="grid gap-2 border-t border-border px-4 pt-3 pb-3">
            {unavailable && <p className="text-sm text-muted-foreground">{t(`errors.${unavailable}`)}</p>}
            <div className="flex items-end gap-2">
              <label htmlFor={`${panelId}-input`} className="sr-only">
                {t("inputLabel")}
              </label>
              {/* DESIGN.md input: 48px, 16px text (which also stops iOS zooming in on focus), Muted edge. */}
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
                className="max-h-36 min-h-12 flex-1 resize-none rounded-3xl border border-input bg-card px-5 py-3 text-base leading-6 outline-none [field-sizing:content] placeholder:text-muted-foreground focus-visible:ring-2 focus-visible:ring-ring disabled:opacity-50"
              />
              {busy ? (
                <Button type="button" variant="outline" className="size-12 shrink-0 rounded-full border-input bg-card px-0" onClick={stop} aria-label={t("stop")}>
                  <Square aria-hidden className="size-3.5 fill-current" />
                </Button>
              ) : (
                <Button
                  type="submit"
                  className={cn(pillButton, "size-12 shrink-0 px-0")}
                  disabled={unavailable !== null || !draft.trim()}
                  aria-label={t("send")}
                >
                  <ArrowUp aria-hidden />
                </Button>
              )}
            </div>
            <p className="px-1 text-xs text-muted-foreground">{t("disclaimer")}</p>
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
        className="fixed right-4 bottom-[calc(1rem+env(safe-area-inset-bottom))] z-40 inline-flex h-12 items-center gap-2 rounded-full bg-butter px-5 text-sm font-semibold text-foreground ring-1 ring-border transition-transform outline-none hover:scale-[1.04] focus-visible:ring-3 focus-visible:ring-ring active:scale-[0.98] motion-reduce:transition-none motion-reduce:hover:scale-100"
      >
        {open ? <X aria-hidden className="size-4" /> : <Sparkles aria-hidden className="size-4" />}
        {open ? t("close") : t("open")}
      </button>
    </div>
  );
}

/** The limits that lock the composer; "OFF" hides Mona altogether, so it is not one of them. */
function blockedBy(reason: AssistantUnavailable | null): Blocked | null {
  return reason === "CAP_REACHED" ? "cap" : reason === "FREE_CAP_REACHED" ? "freeCap" : reason === "DAILY_LIMIT" ? "daily" : null;
}
