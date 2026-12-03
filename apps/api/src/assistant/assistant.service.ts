import Anthropic from '@anthropic-ai/sdk';
import { ConflictException, Injectable, Logger, NotFoundException } from '@nestjs/common';
import { ConfigService } from '@nestjs/config';
import {
  ASSISTANT_CHAT_TURNS,
  ASSISTANT_DAILY_MESSAGES,
  ASSISTANT_RETENTION_DAYS,
  type AssistantChatInput,
  type AssistantConfirmInput,
  type AssistantStatus,
  type AssistantStreamEvent,
  type AssistantUnavailable,
  DEFAULT_LOCALE,
} from '@reserivo/shared';
import type { AuthenticatedUser } from '../auth/auth.types.js';
import type { Env } from '../config/env.js';
import { Prisma } from '../generated/prisma/client.js';
import { BillingService } from '../billing/billing.service.js';
import { PrismaService } from '../prisma/prisma.service.js';
import { SalonsService } from '../salons/salons.service.js';
import { isManager } from '../tenancy/access.js';
import type { TenantContext } from '../tenancy/tenant.types.js';
import { SYSTEM_PROMPT, turnContext } from './assistant.prompt.js';
import { ACTION_TOOLS, AssistantActions, type Proposal } from './assistant.actions.js';
import { ASSISTANT_TOOLS, AssistantTools } from './assistant.tools.js';

/**
 * The owner's choice (2026-11-30), moved from Opus 5.5 for cost: half the
 * price per token, and her questions are lookups. Changing it changes every
 * answer; measure on real questions first.
 */
export const MONA_MODEL = 'claude-sonnet-5-5';

/**
 * List prices in micro-dollars per token, input / output. A turn rescued by a
 * fallback model is billed at that model's rates, which can be higher than
 * Opus 5.5's, so each hop is priced by the model that ran it. A model missing
 * here is priced at the most expensive row, so the cap errs on the safe side.
 */
const PRICES: Record<string, { input: number; output: number; cacheRead: number }> = {
  'claude-opus-5-5': { input: 4, output: 20, cacheRead: 0.2 },
  'claude-opus-5': { input: 5, output: 25, cacheRead: 0.5 },
  'claude-opus-4-8': { input: 5, output: 25, cacheRead: 0.5 },
  'claude-sonnet-5-5': { input: 2, output: 10, cacheRead: 0.1 },
  'claude-fable-5-2': { input: 8, output: 40, cacheRead: 0.2 },
};
const PRICE_CEILING = { input: 10, output: 50, cacheRead: 1 };
/** A 5-minute cache write costs 1.25× the model's input price. */
const CACHE_WRITE_FACTOR = 1.25;

/**
 * Chat is latency-sensitive and these questions are lookups, so the lowest
 * effort is the place to start. Raise it only if answers measurably suffer.
 */
const EFFORT = 'low' as const;
/**
 * Deliberately short. Her answers are a few lines, so this only ever bites on
 * someone trying to get an essay out of her, and it bounds what that costs.
 * It also covers her (low-effort) thinking, so don't cut it much further.
 */
const MAX_TOKENS = 4_096;
/** Model calls in one turn before giving up; each tool round is one call. */
const MAX_ROUNDS = 8;
/** On a policy decline the API re-runs the call on a fallback model it picks. */
const BETAS: Anthropic.Beta.AnthropicBeta[] = ['server-side-fallback-2026-07-01'];

type Emit = (event: AssistantStreamEvent) => void;
type Messages = Anthropic.Beta.BetaMessageParam[];
type TokenCounts = Pick<Anthropic.Beta.BetaUsage, 'input_tokens' | 'output_tokens'> & {
  cache_read_input_tokens?: number | null;
  cache_creation_input_tokens?: number | null;
};

type ToolResult = Anthropic.Beta.BetaToolResultBlockParam;

/** A proposal waits this long for an answer; after that, Confirm does nothing and she asks again. */
const PENDING_TTL_MS = 30 * 60_000;
/** Every tool she has, reads first, in one fixed order so the cached prefix never changes. */
const ALL_TOOLS = [...ASSISTANT_TOOLS, ...ACTION_TOOLS];

/** Changes waiting for the person's answer, with the results of the reads made in the same round. */
interface Pending {
  createdAt: string;
  results: ToolResult[];
  proposals: Proposal[];
}

interface StoredConversation {
  id: string;
  updatedAt: Date;
  messages: Messages;
  pending: Pending | null;
}

/** Where the conversation stands in the database; each save checks nobody else wrote in between. */
interface Saved {
  id: string | null;
  updatedAt: Date | null;
}

/** A turn whose conversation has been checked, ready to stream. */
export interface OpenTurn {
  tenant: TenantContext;
  user: AuthenticatedUser;
  input: AssistantChatInput;
  /** Null for the first turn of a new conversation. */
  conversation: StoredConversation | null;
}

/** An answer to a proposal, whose conversation has been checked and has one waiting. */
export interface OpenConfirm {
  tenant: TenantContext;
  user: AuthenticatedUser;
  approve: boolean;
  conversation: StoredConversation & { pending: Pending };
}

type TurnOutcome = { status: 'answered' } | { status: 'declined' } | { status: 'awaiting'; pending: Pending };

@Injectable()
export class AssistantService {
  private readonly logger = new Logger(AssistantService.name);
  private readonly client: Anthropic | null;

  constructor(
    private readonly prisma: PrismaService,
    private readonly config: ConfigService<Env, true>,
    private readonly salons: SalonsService,
    private readonly tools: AssistantTools,
    private readonly actions: AssistantActions,
    private readonly billing: BillingService,
  ) {
    const apiKey = this.config.get('ANTHROPIC_API_KEY', { infer: true });
    this.client = apiKey && this.config.get('MONA_ENABLED', { infer: true }) === 'true' ? new Anthropic({ apiKey }) : null;
  }

  async status(salonId: string, userId: string): Promise<AssistantStatus> {
    const reason = (await this.unavailable(salonId)) ?? (await this.dailyLimitReached(salonId, userId));
    return { available: reason === null, reason };
  }

  /** Deletes one of the person's own conversations: what "New chat" does with the one it leaves. */
  async forget(tenant: TenantContext, userId: string, id: string): Promise<void> {
    await this.prisma.assistantConversation.deleteMany({ where: { id, salonId: tenant.salonId, userId } });
  }

  /**
   * Deletes conversations nobody has written in for ASSISTANT_RETENTION_DAYS.
   * They hold client details and cannot be reopened from the panel. `now` is a
   * parameter so a test backdates its own row instead of moving the clock.
   */
  async sweepOldConversations(now = new Date()): Promise<number> {
    const cutoff = new Date(now.getTime() - ASSISTANT_RETENTION_DAYS * 86_400_000);
    return (await this.prisma.assistantConversation.deleteMany({ where: { updatedAt: { lt: cutoff } } })).count;
  }

  /**
   * Everything that can fail as an ordinary HTTP error, done before the
   * response turns into a stream: once the stream's headers are sent, a 404
   * can no longer be answered as one.
   */
  async open(tenant: TenantContext, user: AuthenticatedUser, input: AssistantChatInput): Promise<OpenTurn> {
    return { tenant, user, input, conversation: await this.load(tenant, user.id, input.conversationId) };
  }

  async openConfirm(tenant: TenantContext, user: AuthenticatedUser, input: AssistantConfirmInput): Promise<OpenConfirm> {
    const conversation = await this.load(tenant, user.id, input.conversationId);
    // A conversation that had to start over (see load) has nothing to confirm either.
    if (!conversation) throw new NotFoundException('Conversation not found');
    if (!conversation.pending) throw new ConflictException('Nothing is waiting for confirmation');
    return { tenant, user, approve: input.approve, conversation: { ...conversation, pending: conversation.pending } };
  }

  /**
   * One turn: the person's message, as many tool rounds as the model needs,
   * and the reply, streamed through `emit` as it is written. The conversation
   * is saved only when the turn finishes, so a failed, declined or abandoned
   * turn leaves the stored history exactly as it was, and a new conversation
   * is not created at all until its first turn succeeds.
   */
  async respond(turn: OpenTurn, emit: Emit, signal: AbortSignal): Promise<void> {
    const { tenant, input, conversation } = turn;
    const reason = await this.unavailable(tenant.salonId);
    if (reason || !this.client) {
      emit({ type: 'error', code: 'UNAVAILABLE', reason: reason ?? 'OFF' });
      return;
    }
    // A conversation is resent in full every turn, so its cost grows with its length.
    if (conversation && questionsIn(conversation.messages) >= ASSISTANT_CHAT_TURNS) {
      emit({ type: 'error', code: 'CHAT_FULL' });
      return;
    }
    // Counted before the model is called, so a message is spent whether it
    // succeeds, fails or is abandoned: that is what it cost us.
    if (!(await this.claimDailyMessage(tenant.salonId, turn.user.id))) {
      emit({ type: 'error', code: 'UNAVAILABLE', reason: 'DAILY_LIMIT' });
      return;
    }

    const salon = await this.salons.getById(tenant.salonId);
    // The facts that change from turn to turn travel inside the person's own
    // message, so they stay in view through every tool round of the turn and
    // the system prompt and tools stay byte-identical for the prompt cache.
    const context = turnContext({
      businessName: salon.name,
      timezone: salon.timezone,
      now: new Date(),
      locale: input.locale ?? DEFAULT_LOCALE,
      member: tenant.membership,
    });
    // A proposal still waiting when they write again is answered for them:
    // the model needs a result for every tool call, and nothing was done.
    const skipped = conversation?.pending
      ? answerAll(conversation.messages, conversation.pending, 'Not done: the person sent a new message instead of confirming. Propose it again only if they still want it.')
      : [];
    const messages: Messages = [
      ...(conversation?.messages ?? []),
      {
        role: 'user',
        content: [
          ...skipped,
          { type: 'text', text: `<context>\n${context}\n</context>` },
          { type: 'text', text: input.message },
        ],
      },
    ];
    const saved: Saved = { id: conversation?.id ?? null, updatedAt: conversation?.updatedAt ?? null };
    await this.continueTurn(this.client, tenant, turn.user, saved, messages, emit, signal);
  }

  /**
   * The person's answer to a proposal. The proposal is claimed first, so a
   * second click cannot run it twice; the changes and their results are then
   * saved before the model is called again, so what happened is on record
   * even if her reply fails.
   */
  async confirm(turn: OpenConfirm, emit: Emit, signal: AbortSignal): Promise<void> {
    const { tenant, user, conversation } = turn;
    const { pending } = conversation;
    const reason = await this.unavailable(tenant.salonId);
    if (reason || !this.client) {
      emit({ type: 'error', code: 'UNAVAILABLE', reason: reason ?? 'OFF' });
      return;
    }

    const claimedAt = new Date();
    const claim = await this.prisma.assistantConversation.updateMany({
      where: { id: conversation.id, updatedAt: conversation.updatedAt },
      data: { pending: Prisma.DbNull, updatedAt: claimedAt },
    });
    if (claim.count === 0) {
      emit({ type: 'error', code: 'FAILED' });
      return;
    }

    const expired = Date.now() - Date.parse(pending.createdAt) > PENDING_TTL_MS;
    const results = new Map(pending.results.map((r) => [r.tool_use_id, r]));
    let changed = false;
    for (const p of pending.proposals) {
      let outcome: { content: string; isError: boolean };
      if (!turn.approve) {
        outcome = { content: 'Not done: the person cancelled it in the app. Do not propose it again unless they ask.', isError: false };
      } else if (expired) {
        outcome = { content: 'Not done: it waited too long for confirmation. Ask whether they still want it.', isError: false };
      } else {
        const done = await this.actions.execute(tenant, user, p);
        changed ||= done.changed;
        outcome = done;
      }
      results.set(p.toolUseId, { type: 'tool_result', tool_use_id: p.toolUseId, content: outcome.content, is_error: outcome.isError });
    }
    if (changed) emit({ type: 'changed' });

    const messages: Messages = [
      ...conversation.messages,
      { role: 'user', content: toolUseIdsOfLastReply(conversation.messages).map((id) => results.get(id)!) },
    ];
    const saved = await this.save(tenant, user.id, { id: conversation.id, updatedAt: claimedAt }, messages, null);
    if (!saved) {
      emit({ type: 'error', code: 'FAILED' });
      return;
    }
    await this.continueTurn(this.client, tenant, user, saved, messages, emit, signal);
  }

  /** Runs the model from where `messages` ends, then saves the turn, or a proposal for the person to answer. */
  private async continueTurn(
    client: Anthropic,
    tenant: TenantContext,
    user: AuthenticatedUser,
    saved: Saved,
    messages: Messages,
    emit: Emit,
    signal: AbortSignal,
  ): Promise<void> {
    let outcome: TurnOutcome;
    try {
      outcome = await this.runTurn(client, tenant, messages, emit, signal);
    } catch (err) {
      if (signal.aborted) return; // They closed the panel; nothing to tell anyone.
      this.logger.error(`Mona turn failed for business ${tenant.salonId}`, err instanceof Error ? err.stack : String(err));
      emit({ type: 'error', code: 'FAILED' });
      return;
    }
    if (outcome.status === 'declined') {
      emit({ type: 'error', code: 'DECLINED' });
      return;
    }

    const pending = outcome.status === 'awaiting' ? outcome.pending : null;
    const result = await this.save(tenant, user.id, saved, messages, pending);
    if (!result) {
      emit({ type: 'error', code: 'FAILED' });
      return;
    }
    // Only once it is saved, so a Confirm click can never arrive before the proposal exists.
    if (pending) emit({ type: 'confirm', actions: pending.proposals.map((p) => p.preview) });
    emit({ type: 'conversation', conversationId: result.id });
    emit({ type: 'done' });
  }

  /**
   * Writes the conversation. An existing one is written only if nobody else
   * saved it since it was read: two tabs sending at once must not silently
   * drop one side's turn. Returns null when that check fails.
   */
  private async save(tenant: TenantContext, userId: string, saved: Saved, messages: Messages, pending: Pending | null): Promise<Saved & { id: string } | null> {
    const data = {
      messages: messages as unknown as Prisma.InputJsonValue,
      pending: pending ? (pending as unknown as Prisma.InputJsonValue) : Prisma.DbNull,
    };
    if (saved.id && saved.updatedAt) {
      const updatedAt = new Date();
      const result = await this.prisma.assistantConversation.updateMany({
        where: { id: saved.id, updatedAt: saved.updatedAt },
        data: { ...data, updatedAt },
      });
      return result.count === 0 ? null : { id: saved.id, updatedAt };
    }
    const row = await this.prisma.assistantConversation.create({
      data: { salonId: tenant.salonId, userId, contactVisible: isManager(tenant), ...data },
    });
    return { id: row.id, updatedAt: row.updatedAt };
  }

  private async runTurn(client: Anthropic, tenant: TenantContext, messages: Messages, emit: Emit, signal: AbortSignal): Promise<TurnOutcome> {
    for (let round = 0; round < MAX_ROUNDS; round++) {
      const message = await this.call(client, tenant.salonId, messages, emit, signal);

      // A refusal can cut a tool call off mid-input, so nothing from it runs.
      if (message.stop_reason === 'refusal') return { status: 'declined' };
      if (message.stop_reason === 'max_tokens') throw new Error('Mona reply hit max_tokens');

      const content = afterFallback(message.content);
      messages.push({ role: 'assistant', content });
      if (message.stop_reason !== 'tool_use') return { status: 'answered' };

      const calls = content.filter((b): b is Anthropic.Beta.BetaToolUseBlock => b.type === 'tool_use');
      for (const call of calls) emit({ type: 'tool', name: call.name });

      // Reads run now. A change is only checked and turned into a proposal; it
      // runs when the person confirms it, and the turn pauses until they do.
      const results = new Map<string, ToolResult>();
      const proposals: Proposal[] = [];
      await Promise.all(
        calls.map(async (call) => {
          if (this.actions.isAction(call.name)) {
            const prepared = await this.actions.prepare(tenant, call.name, call.input);
            if (prepared.ok) proposals.push({ toolUseId: call.id, ...prepared.proposal });
            else results.set(call.id, { type: 'tool_result', tool_use_id: call.id, content: prepared.error, is_error: true });
          } else {
            const outcome = await this.tools.run(tenant, call.name, call.input);
            results.set(call.id, { type: 'tool_result', tool_use_id: call.id, content: outcome.content, is_error: outcome.isError });
          }
        }),
      );
      if (proposals.length > 0) {
        const order = calls.map((c) => c.id);
        proposals.sort((a, b) => order.indexOf(a.toolUseId) - order.indexOf(b.toolUseId));
        return { status: 'awaiting', pending: { createdAt: new Date().toISOString(), results: [...results.values()], proposals } };
      }
      // All results go back in one user message, or the model learns to stop calling tools in parallel.
      messages.push({ role: 'user', content: calls.map((c) => results.get(c.id)!) });
    }
    throw new Error(`Mona turn used ${MAX_ROUNDS} rounds without finishing`);
  }

  /** One streamed model call, text forwarded as it arrives. Usage is recorded even when the call fails or is abandoned. */
  private async call(
    client: Anthropic,
    salonId: string,
    messages: Messages,
    emit: Emit,
    signal: AbortSignal,
  ): Promise<Anthropic.Beta.BetaMessage> {
    const stream = client.beta.messages.stream(
      {
        model: MONA_MODEL,
        max_tokens: MAX_TOKENS,
        // Tools and this prompt are the same for every chat at every business.
        // Marking them makes one cached copy that all of those chats read;
        // without it each new chat paid to write the same ~2,400 tokens again,
        // which was most of the cost of a short or off-topic message.
        system: [{ type: 'text', text: SYSTEM_PROMPT, cache_control: { type: 'ephemeral' } }],
        tools: ALL_TOOLS,
        messages,
        // And the conversation so far, for the next round and the next turn.
        cache_control: { type: 'ephemeral' },
        output_config: { effort: EFFORT },
        fallbacks: 'default',
        betas: BETAS,
      },
      { signal },
    );
    stream.on('text', (delta) => emit({ type: 'text', text: delta }));
    try {
      const message = await stream.finalMessage();
      await this.recordUsage(salonId, message.usage);
      return message;
    } catch (err) {
      // Tokens already generated are billed whether or not the call finished.
      const partial = stream.currentMessage?.usage;
      if (partial) await this.recordUsage(salonId, partial).catch(() => undefined);
      throw err;
    }
  }

  /**
   * A conversation is replayed in full every turn, tool results included. One
   * held while the person could see client contact details must not be
   * continued once they can't, or "what was that number again?" would bring
   * the details back. Such a conversation simply starts over.
   */
  private async load(tenant: TenantContext, userId: string, id: string | undefined): Promise<StoredConversation | null> {
    if (!id) return null;
    // Someone else's conversation, or one from another business, is simply not found.
    const row = await this.prisma.assistantConversation.findFirst({ where: { id, salonId: tenant.salonId, userId } });
    if (!row) throw new NotFoundException('Conversation not found');
    if (row.contactVisible !== isManager(tenant)) return null;
    return {
      id: row.id,
      updatedAt: row.updatedAt,
      messages: row.messages as unknown as Messages,
      pending: (row.pending as unknown as Pending | null) ?? null,
    };
  }

  private async unavailable(salonId: string): Promise<AssistantUnavailable | null> {
    if (!this.client) return 'OFF';
    const usage = await this.prisma.assistantUsage.findUnique({
      where: { salonId_month: { salonId, month: currentMonth() } },
      select: { costMicros: true },
    });
    // The business's plan, or its free account, sets the allowance (BillingService.monaAllowance).
    const allowance = await this.billing.monaAllowance(salonId);
    const capMicros = BigInt(Math.round(allowance.usd * 1_000_000));
    // Checked before each turn, not each round, so one turn can run slightly past the cap.
    if (!usage || usage.costMicros < capMicros) return null;
    return allowance.free ? 'FREE_CAP_REACHED' : 'CAP_REACHED';
  }

  private async dailyLimitReached(salonId: string, userId: string): Promise<'DAILY_LIMIT' | null> {
    const row = await this.prisma.assistantDailyUse.findUnique({
      where: { salonId_userId_day: { salonId, userId, day: currentDay() } },
      select: { messages: true },
    });
    return row && row.messages >= ASSISTANT_DAILY_MESSAGES ? 'DAILY_LIMIT' : null;
  }

  /**
   * Counts one message against today's limit, or refuses if it is used up. One
   * statement, so two tabs sending at once cannot both take the last message.
   */
  private async claimDailyMessage(salonId: string, userId: string): Promise<boolean> {
    const rows = await this.prisma.$queryRaw<{ messages: number }[]>`
      INSERT INTO "assistant_daily_use" ("salonId", "userId", "day", "messages")
      VALUES (${salonId}::uuid, ${userId}::uuid, ${currentDay()}, 1)
      ON CONFLICT ("salonId", "userId", "day")
      DO UPDATE SET "messages" = "assistant_daily_use"."messages" + 1
      WHERE "assistant_daily_use"."messages" < ${ASSISTANT_DAILY_MESSAGES}
      RETURNING "messages"`;
    return rows.length > 0;
  }

  private async recordUsage(salonId: string, usage: Anthropic.Beta.BetaUsage): Promise<void> {
    // With a fallback, each model that ran is a separate entry; otherwise the top level is the one call.
    const hops: (TokenCounts & { model: string | null })[] = usage.iterations?.filter(
      (i) => i.type === 'message' || i.type === 'fallback_message',
    ) ?? [{ ...usage, model: MONA_MODEL }];

    const sum = (pick: (h: TokenCounts) => number | null | undefined) => hops.reduce((n, h) => n + (pick(h) ?? 0), 0);
    const tokens = {
      inputTokens: sum((h) => h.input_tokens),
      outputTokens: sum((h) => h.output_tokens),
      cacheReadTokens: sum((h) => h.cache_read_input_tokens),
      cacheWriteTokens: sum((h) => h.cache_creation_input_tokens),
    };
    const micros = hops.reduce((n, h) => {
      const p = PRICES[h.model ?? MONA_MODEL] ?? PRICE_CEILING;
      return (
        n +
        h.input_tokens * p.input +
        h.output_tokens * p.output +
        (h.cache_read_input_tokens ?? 0) * p.cacheRead +
        (h.cache_creation_input_tokens ?? 0) * p.input * CACHE_WRITE_FACTOR
      );
    }, 0);
    const costMicros = BigInt(Math.ceil(micros));

    const month = currentMonth();
    await this.prisma.assistantUsage.upsert({
      where: { salonId_month: { salonId, month } },
      create: { salonId, month, ...tokens, costMicros },
      update: {
        inputTokens: { increment: tokens.inputTokens },
        outputTokens: { increment: tokens.outputTokens },
        cacheReadTokens: { increment: tokens.cacheReadTokens },
        cacheWriteTokens: { increment: tokens.cacheWriteTokens },
        costMicros: { increment: costMicros },
      },
    });
  }
}

/**
 * When a fallback model took over mid-reply, the declined model's tool calls
 * and thinking before the switch are not part of the answer: they are dropped
 * rather than run, and no result is sent back for them.
 */
function afterFallback(content: Anthropic.Beta.BetaContentBlock[]): Anthropic.Beta.BetaContentBlock[] {
  const switchAt = content.findLastIndex((b) => b.type === 'fallback');
  if (switchAt < 0) return content;
  return content.filter((b, i) => i >= switchAt || (b.type !== 'tool_use' && b.type !== 'thinking' && b.type !== 'redacted_thinking'));
}

/** Calendar month in UTC, e.g. "2026-11"; the cap resets when it changes. */
function currentMonth(now = new Date()): string {
  return now.toISOString().slice(0, 7);
}

/** Calendar day in UTC, e.g. "2026-11-30"; the daily limit resets when it changes. */
function currentDay(now = new Date()): string {
  return now.toISOString().slice(0, 10);
}

/** The person's own questions in a transcript, not counting the tool results that also travel as user messages. */
function questionsIn(messages: Messages): number {
  return messages.filter(
    (m) => m.role === 'user' && !(Array.isArray(m.content) && m.content.every((b) => b.type === 'tool_result')),
  ).length;
}

/** The tool calls in the newest assistant message, in order: the results must answer exactly these. */
function toolUseIdsOfLastReply(messages: Messages): string[] {
  const last = [...messages].reverse().find((m) => m.role === 'assistant');
  if (!last || typeof last.content === 'string') return [];
  return last.content.filter((b) => b.type === 'tool_use').map((b) => (b as { id: string }).id);
}

/** Results for every call of a paused round: the reads already made, and the same answer for each proposal. */
function answerAll(messages: Messages, pending: Pending, text: string): ToolResult[] {
  const results = new Map(pending.results.map((r) => [r.tool_use_id, r]));
  for (const p of pending.proposals) results.set(p.toolUseId, { type: 'tool_result', tool_use_id: p.toolUseId, content: text, is_error: false });
  return toolUseIdsOfLastReply(messages).map((id) => results.get(id)!);
}
