import { Body, Controller, Delete, Get, Header, HttpCode, NotFoundException, Param, Post } from '@nestjs/common';
import {
  createCalendarFeedSchema,
  type CalendarFeed,
  type CreateCalendarFeedInput,
  type IssuedCalendarFeed,
} from '@reserivo/shared';
import type { AuthenticatedUser } from '../auth/auth.types.js';
import { CurrentUser } from '../common/decorators/current-user.decorator.js';
import { Public } from '../common/decorators/public.decorator.js';
import { ZodValidationPipe } from '../common/pipes/zod-validation.pipe.js';
import { CalendarFeedsService } from './calendar-feeds.service.js';

/**
 * Managing one's own feeds. Under `me/` for every kind, business feeds
 * included: the service checks the membership itself, because the tenancy
 * guard would let a site admin through and a feed must not.
 */
@Controller('me/calendar-feeds')
export class MyCalendarFeedsController {
  constructor(private readonly feeds: CalendarFeedsService) {}

  @Get()
  list(@CurrentUser() user: AuthenticatedUser): Promise<CalendarFeed[]> {
    return this.feeds.list(user);
  }

  /** Makes a link, or a new one in place of the old. The response is the only time the URL is shown. */
  @Post()
  issue(
    @CurrentUser() user: AuthenticatedUser,
    @Body(new ZodValidationPipe(createCalendarFeedSchema)) body: CreateCalendarFeedInput,
  ): Promise<IssuedCalendarFeed> {
    return this.feeds.issue(user, body);
  }

  @HttpCode(204)
  @Delete(':id')
  revoke(@CurrentUser() user: AuthenticatedUser, @Param('id') id: string): Promise<void> {
    return this.feeds.revoke(user, id);
  }
}

/**
 * What calendar apps read. Public because they cannot sign in: the token in
 * the path is the credential, and only its hash is stored.
 */
@Controller('calendar')
export class CalendarFeedController {
  constructor(private readonly feeds: CalendarFeedsService) {}

  @Public()
  @Get(':file')
  @Header('Content-Type', 'text/calendar; charset=utf-8')
  @Header('Content-Disposition', 'inline; filename="morrri.ics"')
  // Private data: never kept by a shared cache between us and the calendar app.
  @Header('Cache-Control', 'private, no-store')
  async feed(@Param('file') file: string): Promise<string> {
    const body = await this.feeds.render(file.replace(/\.ics$/, ''));
    if (body === null) throw new NotFoundException();
    return body;
  }
}
