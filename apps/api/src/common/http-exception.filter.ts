import {
  ArgumentsHost,
  Catch,
  ExceptionFilter,
  HttpException,
  HttpStatus,
  Logger
} from '@nestjs/common';
import type { Response } from 'express';

/**
 * Prevents internal stack traces, PostgreSQL errors, or configuration details
 * from leaking in HTTP responses.
 */
@Catch()
export class AllExceptionsFilter implements ExceptionFilter {
  private readonly logger = new Logger(AllExceptionsFilter.name);

  catch(exception: unknown, host: ArgumentsHost): void {
    const ctx = host.switchToHttp();
    const response = ctx.getResponse<Response>();

    if (exception instanceof HttpException) {
      const status = exception.getStatus();
      const payload = exception.getResponse();
      response.status(status).json(
        typeof payload === 'string'
          ? { statusCode: status, message: payload }
          : payload
      );
      return;
    }

    // Never log arbitrary exception messages, stack traces, SQL, headers, or request data.
    // PostgreSQL SQLSTATE plus the server-defined route template is enough to diagnose
    // common schema, permission and query errors without exposing credentials/records.
    const code = exception && typeof exception === 'object' && 'code' in exception
      && typeof exception.code === 'string' && /^[0-9A-Z]{5}$/.test(exception.code)
      ? exception.code : 'UNKNOWN';
    const route = response.req?.route?.path;
    const safeRoute = typeof route === 'string' && /^\/[a-zA-Z0-9_:/.-]+$/.test(route)
      ? route : 'unknown-route';
    this.logger.error(`Internal request failure: route=${safeRoute} code=${code}`);

    response.status(HttpStatus.INTERNAL_SERVER_ERROR).json({
      statusCode: HttpStatus.INTERNAL_SERVER_ERROR,
      message: 'Internal server error'
    });
  }
}
