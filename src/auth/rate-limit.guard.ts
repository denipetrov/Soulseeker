import {
  HttpException,
  HttpStatus,
  Injectable,
  type CanActivate,
  type ExecutionContext,
} from '@nestjs/common';
import { ConfigService } from '@nestjs/config';
import { Reflector } from '@nestjs/core';
import type { Response } from 'express';
import { RunLogger } from '@denipetrov/spirit-link/logging';

import { describeError } from '../common/utils/errors.js';
import type { Env } from '../config/env.schema.js';
import { RedisService } from '../redis/redis.service.js';
import type { AuthenticatedRequest } from './access-token.guard.js';
import { clientSubject } from './auth.constants.js';
import { FixedWindowCounter } from './fixed-window-counter.js';
import { IS_PUBLIC } from './public.decorator.js';

/**
 * Per-minute ceilings on the API: one per token subject, one per client IP.
 *
 * Both, because each alone is easy to step around: a scraper behind one
 * address can start many sessions, and one session can be spread over many
 * addresses. Runs after `AccessTokenGuard`, which supplies the subject.
 *
 * The front end's server renderer is the exception: it renders every visitor's
 * first page from a few pod addresses, so its subject has its own, higher
 * ceiling (`RATE_LIMIT_RENDERER_PER_MINUTE`) and no per-IP limit.
 *
 * Fails open: if Redis cannot be reached the request goes through, logged.
 * A limit makes abuse expensive; refusing everyone during an outage would make
 * the outage worse. The upstream budgets are the opposite — they fail closed —
 * because overspending those costs this service its API access.
 */
@Injectable()
export class RateLimitGuard implements CanActivate {
  private readonly logger = new RunLogger(RateLimitGuard.name);
  private readonly perSubject: FixedWindowCounter;
  private readonly perIp: FixedWindowCounter;
  private readonly renderer: { subject: string; counter: FixedWindowCounter } | null;

  constructor(
    private readonly reflector: Reflector,
    redis: RedisService,
    config: ConfigService<Env, true>,
  ) {
    this.perSubject = new FixedWindowCounter(
      redis.client,
      redis.key('rl', 'sub', ''),
      config.get('RATE_LIMIT_API_PER_MINUTE', { infer: true }),
    );
    this.perIp = new FixedWindowCounter(
      redis.client,
      redis.key('rl', 'ip', ''),
      config.get('RATE_LIMIT_API_IP_PER_MINUTE', { infer: true }),
    );
    const rendererId = config.get('RENDERER_CLIENT_ID', { infer: true });
    this.renderer = rendererId
      ? {
          subject: clientSubject(rendererId),
          counter: new FixedWindowCounter(
            redis.client,
            redis.key('rl', 'renderer', ''),
            config.get('RATE_LIMIT_RENDERER_PER_MINUTE', { infer: true }),
          ),
        }
      : null;
  }

  async canActivate(context: ExecutionContext): Promise<boolean> {
    const isPublic = this.reflector.getAllAndOverride<boolean>(IS_PUBLIC, [
      context.getHandler(),
      context.getClass(),
    ]);
    if (isPublic) return true;

    const http = context.switchToHttp();
    const req = http.getRequest<AuthenticatedRequest>();

    const subject = req.auth?.subject ?? 'none';
    try {
      const results =
        this.renderer && subject === this.renderer.subject
          ? [await this.renderer.counter.hit(subject)]
          : await Promise.all([this.perSubject.hit(subject), this.perIp.hit(req.ip ?? 'unknown')]);

      const refused = results.find((result) => !result.allowed);
      if (!refused) return true;

      http.getResponse<Response>().setHeader('Retry-After', String(refused.retryAfterSeconds));
    } catch (error) {
      this.logger.warn(
        `Rate limit unavailable, letting the request through: ${describeError(error)}`,
      );
      return true;
    }

    throw new HttpException(
      { error: 'too_many_requests', error_description: 'rate limit reached' },
      HttpStatus.TOO_MANY_REQUESTS,
    );
  }
}
