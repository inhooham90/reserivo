import Anthropic from '@anthropic-ai/sdk';
import { Injectable, Logger, NotFoundException } from '@nestjs/common';
import { ConfigService } from '@nestjs/config';
import {
  type AssistantChatInput,
  type AssistantStatus,
  type AssistantStreamEvent,
  type AssistantUnavailable,
  DEFAULT_LOCALE,
} from '@reserivo/shared';
import type { AuthenticatedUser } from '../auth/auth.types.js';
import type { Env } from '../config/env.js';
import type { Prisma } from '../generated/prisma/client.js';
import { PrismaService } from '../prisma/prisma.service.js';
import { SalonsService } from '../salons/salons.service.js';
import { isManager } from '../tenancy/access.js';
import type { TenantContext } from '../tenancy/tenant.types.js';
import { SYSTEM_PROMPT, turnContext } from './assistant.prompt.js';
import { ASSISTANT_TOOLS, AssistantTools } from './assistant.tools.js';

/** Decided in CODEMAP (the Mona plan): the current Opus, nothing cheaper without the owner's say. */
export const MONA_MODEL = 'claude-opus-5-5';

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
const MAX_TOKENS = 16_000;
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

interface StoredConversation {
  id: string;
  updatedAt: Date;
  messages: Messages;
}

/** A turn whose conversation has been checked, ready to stream. */
export interface OpenTurn {
  tenant: TenantContext;
  userId: string;
  input: AssistantChatInput;
  /** Null for the first turn of a new conversation. */
  conversation: StoredConversation | null;
}

@Injectable()
export class AssistantService {
  private readonly logger = new Logger(AssistantService.name);
  private readonly client: Anthropic | null;

  constructor(
    private readonly prisma: PrismaService,
    private readonly config: ConfigService<Env, true>,
    private readonly salons: SalonsService,
    private readonly tools: AssistantTools,
  ) {
    const apiKey = this.config.get('ANTHROPIC_API_KEY', { infer: true });
    this.client = apiKey && this.config.get('MONA_ENABLED', { infer: true }) === 'true' ? new Anthropic({ apiKey }) : null;
  }

  async status(salonId: string): Promise<AssistantStatus> {
    const reason = await this.unavailable(salonId);
    return { available: reason === null, reason };
  }

  /**
   * Everything that can fail as an ordinary HTTP error, done before the
   * response turns into a stream: once the stream's headers are sent, a 404
   * can no longer be answered as one.
   */
  async open(tenant: TenantContext, user: AuthenticatedUser, input: AssistantChatInput): Promise<OpenTurn> {
    return { tenant, userId: user.id, input, conversation: await this.load(tenant, user.id, input.conversationId) };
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
    const messages: Messages = [
      ...(conversation?.messages ?? []),
      {
        role: 'user',
        content: [
          { type: 'text', text: `<context>\n${context}\n</context>` },
          { type: 'text', text: input.message },
        ],
      },
    ];

    try {
      if ((await this.runTurn(this.client, tenant, messages, emit, signal)) === 'declined') {
        emit({ type: 'error', code: 'DECLINED' });
        return;
      }
    } catch (err) {
      if (signal.aborted) return; // They closed the panel; nothing to tell anyone.
      this.logger.error(`Mona turn failed for business ${tenant.salonId}`, err instanceof Error ? err.stack : String(err));
      emit({ type: 'error', code: 'FAILED' });
      return;
    }

    const stored = messages as unknown as Prisma.InputJsonValue;
    let conversationId: string;
    if (conversation) {
      // Written only if nobody else saved this conversation since it was read:
      // two tabs sending at once must not silently drop one side's turn.
      const saved = await this.prisma.assistantConversation.updateMany({
        where: { id: conversation.id, updatedAt: conversation.updatedAt },
        data: { messages: stored, updatedAt: new Date() },
      });
      if (saved.count === 0) {
        emit({ type: 'error', code: 'FAILED' });
        return;
      }
      conversationId = conversation.id;
    } else {
      const row = await this.prisma.assistantConversation.create({
        data: { salonId: tenant.salonId, userId: turn.userId, contactVisible: isManager(tenant), messages: stored },
      });
      conversationId = row.id;
    }
    emit({ type: 'conversation', conversationId });
    emit({ type: 'done' });
  }

  private async runTurn(
    client: Anthropic,
    tenant: TenantContext,
    messages: Messages,
    emit: Emit,
    signal: AbortSignal,
  ): Promise<'answered' | 'declined'> {
    for (let round = 0; round < MAX_ROUNDS; round++) {
      const message = await this.call(client, tenant.salonId, messages, emit, signal);

      // A refusal can cut a tool call off mid-input, so nothing from it runs.
      if (message.stop_reason === 'refusal') return 'declined';
      if (message.stop_reason === 'max_tokens') throw new Error('Mona reply hit max_tokens');

      const content = afterFallback(message.content);
      messages.push({ role: 'assistant', content });
      if (message.stop_reason !== 'tool_use') return 'answered';

      const calls = content.filter((b): b is Anthropic.Beta.BetaToolUseBlock => b.type === 'tool_use');
      for (const call of calls) emit({ type: 'tool', name: call.name });
      // All results go back in one user message, or the model learns to stop calling tools in parallel.
      const results = await Promise.all(
        calls.map(async (call): Promise<Anthropic.Beta.BetaToolResultBlockParam> => {
          const outcome = await this.tools.run(tenant, call.name, call.input);
          return { type: 'tool_result', tool_use_id: call.id, content: outcome.content, is_error: outcome.isError };
        }),
      );
      messages.push({ role: 'user', content: results });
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
        system: [{ type: 'text', text: SYSTEM_PROMPT }],
        tools: ASSISTANT_TOOLS,
        messages,
        // Caches the longest stable prefix: tools, system prompt, history.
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
    return { id: row.id, updatedAt: row.updatedAt, messages: row.messages as unknown as Messages };
  }

  private async unavailable(salonId: string): Promise<AssistantUnavailable | null> {
    if (!this.client) return 'OFF';
    const usage = await this.prisma.assistantUsage.findUnique({
      where: { salonId_month: { salonId, month: currentMonth() } },
      select: { costMicros: true },
    });
    const capMicros = BigInt(Math.round(this.config.get('MONA_MONTHLY_CAP_USD', { infer: true }) * 1_000_000));
    // Checked before each turn, not each round, so one turn can run slightly past the cap.
    return usage && usage.costMicros >= capMicros ? 'CAP_REACHED' : null;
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
