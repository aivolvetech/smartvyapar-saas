import { Controller, Get } from '@nestjs/common';
import { ApiOperation, ApiTags } from '@nestjs/swagger';
import type { HealthResponse, ReadinessResponse } from '@sv/shared-types';
import { AuthService } from '../auth/auth.service.js';
import { DatabaseService } from '../database/database.service.js';

@ApiTags('Health')
@Controller('v1/health')
export class HealthController {
  constructor(
    private readonly authService: AuthService,
    private readonly databaseService: DatabaseService
  ) {}

  @Get()
  @ApiOperation({ summary: 'Process liveness check' })
  liveness(): HealthResponse {
    return {
      status: 'ok',
      scope: 'process-liveness',
      service: 'smartvyapar-api',
      version: '0.1.0',
      timestamp: new Date().toISOString()
    };
  }

  @Get('ready')
  @ApiOperation({ summary: 'Configuration readiness check (does not simulate external connectivity)' })
  readiness(): ReadinessResponse {
    const databaseConfigured = this.databaseService.isConfigured;
    const authConfigured = this.authService.isConfigured;
    return {
      status: databaseConfigured && authConfigured ? 'ready' : 'unconfigured',
      databaseConfigured,
      authConfigured,
      timestamp: new Date().toISOString()
    };
  }
}
