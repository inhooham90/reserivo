import { Body, Controller, Delete, Get, HttpCode, Param, ParseUUIDPipe, Post, Res } from '@nestjs/common';
import { Throttle } from '@nestjs/throttler';
import {
  type AssistantChatInput,
  type AssistantConfirmInput,
  type AssistantStatus,
  type AssistantStreamEvent,
  assistantChatSchema,
  assistantConfirmSchema,
} from '@reserivo/shared';
import type { Response } from 'express';
import type { AuthenticatedUser } from '../auth/auth.types.js';
import { CurrentUser } from '../common/decorators/current-user.decorator.js';
import { ZodValidationPipe } from '../common/pipes/zod-validation.pipe.js';
import { SalonRoles, Tenant } from '../tenancy/salon-roles.decorator.js';
import type { TenantContext } from '../tenancy/tenant.types.js';
import { AssistantService } from './assistant.service.js';

/** Heroku's router closes a connection that is silent for 55 s; a tool round can take a while. */
const KEEPALIVE_MS = 20_000;

/**
 * Mona, for anyone on the team. Each person's conversations are their own, and
 * her tools see and change only what that person could in the app; see
 * assistant.tools.ts and assistant.actions.ts.
 */
@Controller('salons/:salonId/assistant')
@SalonRoles()
export class AssistantController {
  constructor(private readonly assistant: AssistantService) {}

  @Get('status')
  status(@Tenant() tenant: TenantContext, @CurrentUser() user: AuthenticatedUser): Promise<AssistantStatus> {
    return this.assistant.status(tenant.salonId, user.id);
  }

  /** Deletes the caller's own conversation. Someone else's, or an unknown id, is a silent no-op. */
  @HttpCode(204)
  @Delete('conversations/:id')
  forget(@Tenant() tenant: TenantContext, @CurrentUser() user: AuthenticatedUser, @Param('id', ParseUUIDPipe) id: string): Promise<void> {
    return this.assistant.forget(tenant, user.id, id);
  }

  /**
   * Sends one message and streams the reply as Server-Sent Events
   * (`AssistantStreamEvent`, one JSON object per `data:` line). A POST rather
   * than EventSource for the same reason as /me/events: the access token is
   * sent as a header, and the message is a body.
   */
  @Throttle({ default: { limit: 20, ttl: 60_000 } })
  @Post('chat')
  async chat(
    @Tenant() tenant: TenantContext,
    @CurrentUser() user: AuthenticatedUser,
    @Body(new ZodValidationPipe(assistantChatSchema)) body: AssistantChatInput,
    @Res() res: Response,
  ): Promise<void> {
    // Fails as a normal 404 while that is still possible.
    const turn = await this.assistant.open(tenant, user, body);
    await stream(res, (emit, signal) => this.assistant.respond(turn, emit, signal));
  }

  /**
   * Confirms or cancels the change Mona proposed, then streams her follow-up.
   * Carries only yes or no: what runs is the proposal stored on the server.
   */
  @Throttle({ default: { limit: 20, ttl: 60_000 } })
  @Post('confirm')
  async confirm(
    @Tenant() tenant: TenantContext,
    @CurrentUser() user: AuthenticatedUser,
    @Body(new ZodValidationPipe(assistantConfirmSchema)) body: AssistantConfirmInput,
    @Res() res: Response,
  ): Promise<void> {
    // 404 or 409 while that is still possible.
    const turn = await this.assistant.openConfirm(tenant, user, body);
    await stream(res, (emit, signal) => this.assistant.confirm(turn, emit, signal));
  }
}

/** Turns the response into an event stream, kept alive, ended however `run` ends. */
async function stream(
  res: Response,
  run: (emit: (event: AssistantStreamEvent) => void, signal: AbortSignal) => Promise<void>,
): Promise<void> {
  res.status(200);
  res.setHeader('Content-Type', 'text/event-stream; charset=utf-8');
  res.setHeader('Cache-Control', 'no-cache, no-transform');
  res.setHeader('X-Accel-Buffering', 'no');
  res.flushHeaders();

  const abort = new AbortController();
  res.on('close', () => abort.abort());
  const keepalive = setInterval(() => res.write(': keepalive\n\n'), KEEPALIVE_MS);
  const emit = (event: AssistantStreamEvent) => {
    if (!res.writableEnded) res.write(`data: ${JSON.stringify(event)}\n\n`);
  };
  try {
    await run(emit, abort.signal);
  } finally {
    clearInterval(keepalive);
    if (!res.writableEnded) res.end();
  }
}
