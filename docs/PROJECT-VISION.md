# Project Vision — Smart Vyapar Enterprise SaaS

## Overview
Smart Vyapar is an enterprise-grade, Salesforce-inspired, multi-tenant SaaS business management platform developed by **AIVOLVE Tech**. It modernizes the business workflows proven in the existing desktop application (`aivolvetech/smartvyapar`) into a cloud-native, strictly isolated, metadata-driven SaaS platform.

## Release Strategy
- **Phase 1**: Web SaaS platform (`apps/platform-admin`, `apps/client-web`, `apps/api`) backed by PostgreSQL (Supabase) and Supabase Auth.
- **Phase 2**: Desktop, Android, and iOS clients consuming the same versioned `/v1` REST APIs.

## Core Principles
1. **Strict Multi-Tenant Isolation**: Multiple independent organizations share the platform without ever exposing data or private customizations to one another.
2. **Metadata-Driven Extensibility**: No client-specific code forks. Custom fields, objects, layouts, validation rules, and workflows are driven by versioned metadata and tenant entitlements.
3. **Dual UI Modes**: Users can choose between **Classic Mode** (Tally-inspired, keyboard-first, compact tables) and **Modern Mode** (card-based, responsive, visual dashboards) on top of identical backend permissions and business logic.
4. **Security as P0**: Zero Trust, deny-by-default authorization, PostgreSQL RLS, and OWASP ASVS Level 2 verification.
