import { CanActivate, ExecutionContext, Inject, Injectable } from '@nestjs/common';
import type { AuthenticatedIdentity } from '@sv/shared-types';
import type { Request } from 'express';
import { AuthService } from '../auth/auth.service.js';

export type RequestWithTenantIdentity = Request & { svAuthIdentity?: AuthenticatedIdentity };

@Injectable()
export class TenantAuthGuard implements CanActivate {
  constructor(@Inject(AuthService) private readonly auth: AuthService) {}

  async canActivate(context: ExecutionContext): Promise<boolean> {
    const req = context.switchToHttp().getRequest<RequestWithTenantIdentity>();
    req.svAuthIdentity = await this.auth.verifyRequest(req);
    return true;
  }
}
