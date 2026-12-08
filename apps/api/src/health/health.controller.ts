import { Controller, Get, HttpStatus, Inject, Res } from '@nestjs/common';
import { ApiOperation, ApiTags } from '@nestjs/swagger';
import type { HealthResponse, ReadinessResponse } from '@sv/shared-types';
import type { Response } from 'express';
import { AuthService } from '../auth/auth.service.js';
import { DatabaseService } from '../database/database.service.js';

@ApiTags('Health')
@Controller('v1/health')
export class HealthController {
  constructor(
    @Inject(AuthService) private readonly authService: AuthService,
    @Inject(DatabaseService) private readonly databaseService: DatabaseService
  ) {}

  @Get()
  @ApiOperation({ summary: 'Process liveness check' })
  liveness(): HealthResponse {
    return {
      status: 'ok',
      scope: 'process-liveness',
      service: 'smartvyapar-rdms-api',
      version: '0.1.0',
      timestamp: new Date().toISOString()
    };
  }

  @Get('ready')
  @ApiOperation({
    summary: 'Dependency readiness check (returns HTTP 503 when mandatory dependencies are unavailable)'
  })
  async readiness(@Res() res: Response): Promise<void> {
    const databaseConfigured = this.databaseService.isConfigured;
    const authConfigured = this.authService.isConfigured;

    if (!databaseConfigured || !authConfigured) {
      const payload: ReadinessResponse = {
        status: 'unconfigured',
        databaseConfigured,
        authConfigured,
        timestamp: new Date().toISOString()
      };
      res.status(HttpStatus.SERVICE_UNAVAILABLE).json(payload);
      return;
    }

    const dbReachable = await this.databaseService.ping();
    if (!dbReachable) {
      const payload: ReadinessResponse = {
        status: 'unconfigured',
        databaseConfigured,
        authConfigured,
        timestamp: new Date().toISOString()
      };
      res.status(HttpStatus.SERVICE_UNAVAILABLE).json(payload);
      return;
    }

    const payload: ReadinessResponse = {
      status: 'ready',
      databaseConfigured,
      authConfigured,
      timestamp: new Date().toISOString()
    };
    res.status(HttpStatus.OK).json(payload);
  }
}
