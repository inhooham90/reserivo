import { type ArgumentsHost, Catch, ConsoleLogger, HttpException } from '@nestjs/common';
import { BaseExceptionFilter } from '@nestjs/core';
import type { Request } from 'express';
import { reportError } from './posthog.js';

/**
 * Reports what Nest would answer with a bare 500, then lets Nest answer
 * exactly as before. HttpExceptions are deliberate answers (a 404, a 409, a
 * 503 we chose), so they are not errors to chase. The route is the pattern
 * (`/salons/:salonId/...`), never the filled-in path.
 */
@Catch()
export class ReportingExceptionFilter extends BaseExceptionFilter {
  override catch(exception: unknown, host: ArgumentsHost): void {
    if (!(exception instanceof HttpException) && host.getType() === 'http') {
      const req = host.switchToHttp().getRequest<Request & { user?: { id: string } | null }>();
      reportError(exception, {
        source: 'api.request',
        method: req.method,
        route: (req.route as { path?: string } | undefined)?.path ?? 'unmatched',
        userId: req.user?.id ?? null,
      });
    }
    super.catch(exception, host);
  }
}

/**
 * Every ERROR log line is reported too, which is what catches a failing cron
 * sweep, a webhook that threw, or a broken Stripe setup. The unhandled-request
 * line Nest logs itself ('ExceptionsHandler') is skipped: the filter above has
 * already reported that one, with its route.
 */
export class ReportingLogger extends ConsoleLogger {
  override error(message: unknown, ...optionalParams: unknown[]): void {
    super.error(message, ...(optionalParams as [string?, string?]));
    const context = typeof optionalParams.at(-1) === 'string' ? (optionalParams.at(-1) as string) : undefined;
    if (context === 'ExceptionsHandler') return;
    const stack = optionalParams.length >= 2 && typeof optionalParams[0] === 'string' ? optionalParams[0] : undefined;
    let error: unknown = message;
    if (!(message instanceof Error) && stack) {
      error = Object.assign(new Error(String(message)), { stack: `Error: ${String(message)}\n${stack.split('\n').slice(1).join('\n')}` });
    }
    reportError(error, { source: 'api.log', logContext: context ?? null });
  }
}
