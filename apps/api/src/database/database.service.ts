import { Injectable, OnModuleDestroy, OnModuleInit, ServiceUnavailableException } from '@nestjs/common';
import {
  assertRestrictedDatabaseRoles,
  checkDatabaseConnectivity,
  createDatabasePool,
  withTenantScope,
  withTransaction
} from '@sv/database';
import type { Pool, PoolClient } from 'pg';
import type { AppEnv } from '../config/env.js';

@Injectable()
export class DatabaseService implements OnModuleInit, OnModuleDestroy {
  private tenantPool: Pool | null = null;
  private platformPool: Pool | null = null;
  private authPool: Pool | null = null;
  private workerPool: Pool | null = null;

  constructor(private readonly env: AppEnv) {
    if (env.TENANT_DATABASE_URL && env.PLATFORM_DATABASE_URL) {
      this.tenantPool = createDatabasePool({
        connectionString: env.TENANT_DATABASE_URL,
        max: 10
      });
      this.platformPool = createDatabasePool({
        connectionString: env.PLATFORM_DATABASE_URL,
        max: 5
      });
    }
    if (env.AUTH_DATABASE_URL) {
      this.authPool = createDatabasePool({
        connectionString: env.AUTH_DATABASE_URL,
        max: 5
      });
    }
    if (env.WORKER_DATABASE_URL) {
      this.workerPool = createDatabasePool({
        connectionString: env.WORKER_DATABASE_URL,
        max: 6
      });
    }
  }

  get isWorkerConfigured(): boolean {
    return Boolean(this.workerPool);
  }

  get isConfigured(): boolean {
    return Boolean(this.tenantPool && this.platformPool);
  }

  async ping(): Promise<boolean> {
    if (!this.tenantPool || !this.platformPool) {
      return false;
    }
    const checks = [
      checkDatabaseConnectivity(this.tenantPool),
      checkDatabaseConnectivity(this.platformPool)
    ];
    if (this.authPool) {
      checks.push(checkDatabaseConnectivity(this.authPool));
    }
    const results = await Promise.all(checks);
    return results.every(Boolean);
  }

  async onModuleInit(): Promise<void> {
    if (!this.tenantPool || !this.platformPool) {
      return;
    }
    const checks: Array<{ pool: Pool; expectedRole: string }> = [
      { pool: this.tenantPool, expectedRole: 'sv_tenant_api' },
      { pool: this.platformPool, expectedRole: 'sv_platform_api' }
    ];
    if (this.authPool) {
      checks.push({ pool: this.authPool, expectedRole: 'sv_auth_api' });
    }
    if (this.workerPool) {
      checks.push({ pool: this.workerPool, expectedRole: 'sv_worker_api' });
    }
    await assertRestrictedDatabaseRoles(checks);
  }

  async onModuleDestroy(): Promise<void> {
    await Promise.all([
      this.tenantPool?.end(),
      this.platformPool?.end(),
      this.authPool?.end(),
      this.workerPool?.end()
    ]);
  }

  async withAuth<T>(work: (client: PoolClient) => Promise<T>): Promise<T> {
    if (!this.authPool) {
      throw new ServiceUnavailableException('Auth database pool is not configured');
    }
    return withTransaction(this.authPool, work);
  }

  async withTenant<T>(
    userId: string,
    tenantId: string | null,
    work: (client: PoolClient) => Promise<T>
  ): Promise<T> {
    if (!this.tenantPool) {
      throw new ServiceUnavailableException('Database is not configured');
    }
    return withTenantScope(this.tenantPool, userId, tenantId, work);
  }

  async withPlatform<T>(work: (client: PoolClient) => Promise<T>): Promise<T> {
    if (!this.platformPool) {
      throw new ServiceUnavailableException('Database is not configured');
    }
    return withTransaction(this.platformPool, work);
  }

  async withWorker<T>(
    userId: string,
    tenantId: string,
    work: (client: PoolClient) => Promise<T>
  ): Promise<T> {
    if (!this.workerPool) {
      throw new ServiceUnavailableException('Worker database pool is not configured');
    }
    return withTenantScope(this.workerPool, userId, tenantId, work);
  }

  async withWorkerControl<T>(work: (client: PoolClient) => Promise<T>): Promise<T> {
    if (!this.workerPool) {
      throw new ServiceUnavailableException('Worker database pool is not configured');
    }
    return withTransaction(this.workerPool, work);
  }
}
