# Entity Relationship Diagram — Smart Vyapar RDMS (M02)

```mermaid
erDiagram
    TENANT ||--o| TENANT_SETTINGS : configures
    TENANT ||--o{ TENANT_DOMAIN : owns
    TENANT ||--o{ SUBSCRIPTION : holds
    SUBSCRIPTION_PLAN ||--o{ SUBSCRIPTION : defines
    TENANT ||--o| LICENSE : governed_by
    TENANT ||--o{ TENANT_MEMBERSHIP : has
    USER ||--o{ USER_IDENTITY : links
    TENANT_MEMBERSHIP ||--o{ LICENSE_ASSIGNMENT : occupies
    TENANT ||--o{ ORGANIZATION : contains
    ORGANIZATION ||--o{ BRANCH : has
    ORGANIZATION ||--o{ WAREHOUSE : owns
    BRANCH ||--o{ WAREHOUSE : houses
    ORGANIZATION ||--o{ FINANCIAL_YEAR : tracks
    TENANT_MEMBERSHIP ||--o{ USER_BRANCH_ASSIGNMENT : scoped_to
    BRANCH ||--o{ USER_BRANCH_ASSIGNMENT : assigns
    TENANT ||--o{ ROLE : defines
    TENANT ||--o{ PROFILE : defines
    PROFILE ||--o{ PROFILE_PERMISSION : grants
    PERMISSION ||--o{ PROFILE_PERMISSION : referenced_by
    TENANT ||--o{ PERMISSION_SET : defines
    ORGANIZATION ||--o{ NUMBER_SEQUENCE : sequences
    BRANCH ||--o{ NUMBER_SEQUENCE : scopes
    TENANT ||--o{ IDEMPOTENCY_RECORD : deduplicates
    TENANT ||--o{ INTEGRATION_CONFIGURATION : configures
```
