import 'reflect-metadata';
import { NestFactory } from '@nestjs/core';
import { DocumentBuilder, SwaggerModule } from '@nestjs/swagger';
import { DEFAULT_BRANDING } from '@sv/shared-types';
import { toNodeHandler } from 'better-auth/node';
import express, { type NextFunction, type Request, type Response } from 'express';
import helmet from 'helmet';
import { AppModule } from './app.module.js';
import { createBetterAuthInstances } from './auth/better-auth.server.js';
import { AllExceptionsFilter } from './common/http-exception.filter.js';
import { parseEnv } from './config/env.js';

async function bootstrap(): Promise<void> {
  const env = parseEnv(process.env);
  const app = await NestFactory.create(AppModule, { bodyParser: false });
  app.enableShutdownHooks();
  app.useGlobalFilters(new AllExceptionsFilter());

  // Enforce strict origin CORS BEFORE Better Auth handler so cross-origin auth & preflight OPTIONS work cleanly.
  const expressApp = app.getHttpAdapter().getInstance();
  const allowedOrigins = new Set([env.CLIENT_WEB_ORIGIN, env.PLATFORM_ADMIN_ORIGIN]);
  expressApp.use((req: Request, res: Response, next: NextFunction) => {
    const reqOrigin = req.headers.origin;
    if (reqOrigin && allowedOrigins.has(reqOrigin)) {
      res.setHeader('Access-Control-Allow-Origin', reqOrigin);
      res.setHeader('Vary', 'Origin');
      res.setHeader('Access-Control-Allow-Credentials', 'true');
      res.setHeader('Access-Control-Allow-Methods', 'GET,PATCH,POST,PUT,DELETE,OPTIONS');
      res.setHeader(
        'Access-Control-Allow-Headers',
        'Authorization, Content-Type, X-SV-Client-Channel, X-SV-Portal, X-Requested-With'
      );
      res.setHeader('Access-Control-Max-Age', '600');
    }
    if (req.method === 'OPTIONS') {
      res.status(204).end();
      return;
    }
    next();
  });

  // Mount portal-isolated Better Auth instances BEFORE express.json() as required by better-auth/node
  const betterAuthBundles = createBetterAuthInstances(env);
  if (betterAuthBundles) {
    expressApp.all('/api/auth/*splat', toNodeHandler(betterAuthBundles.clientAuth));
    expressApp.all('/api/platform-auth/*splat', toNodeHandler(betterAuthBundles.platformAuth));
  }

  app.use(express.json({ limit: '1mb' }));
  app.use(express.urlencoded({ extended: false, limit: '1mb' }));

  app.use(
    helmet({
      contentSecurityPolicy: {
        directives: {
          defaultSrc: ["'none'"],
          frameAncestors: ["'none'"]
        }
      },
      crossOriginEmbedderPolicy: true
    })
  );

  app.use((_req: Request, res: Response, next: NextFunction) => {
    res.setHeader('Cache-Control', 'no-store');
    next();
  });

  if (env.NODE_ENV !== 'production') {
    const swaggerConfig = new DocumentBuilder()
      .setTitle(`${DEFAULT_BRANDING.productName} API`)
      .setDescription(
        `${DEFAULT_BRANDING.description} — Multi-tenant control-plane and data-plane foundation API (v1)`
      )
      .setVersion('0.1.0')
      .addBearerAuth()
      .build();
    const document = SwaggerModule.createDocument(app, swaggerConfig);
    SwaggerModule.setup('v1/docs', app, document);
  }

  await app.listen(env.PORT, env.HOST);
  console.info(
    `${DEFAULT_BRANDING.productName} API listening on http://${env.HOST}:${env.PORT} (authConfigured=${env.authConfigured}, databaseConfigured=${env.databaseConfigured})`
  );
}

bootstrap().catch((error: unknown) => {
  const message = error instanceof Error ? error.message : 'Unknown startup error';
  console.error(`API startup failed: ${message}`);
  process.exit(1);
});
