# Agent Guidelines

This document contains guidelines for AI agents (like Claude Code) working on this codebase.

## Architecture

```
Controller → Service → Repository → Datasource → CacheFirstDataSource
```

- **Datasources** (`src/datasources/`): HTTP + caching, use `HttpErrorFactory` for errors
- **Repositories** (`src/modules/*/domain/`): Inject datasources, validate with Zod schemas
- **Services** (`src/modules/*/routes/`): Business logic, call repositories (never datasources)

Each external API gets its own datasource:

- Interface in `src/domain/interfaces/` (Symbol-based DI)
- Implementation in `src/datasources/<api-name>/`
- Own NestJS module exporting the interface

When adding constructor dependencies, update all spec files that instantiate the class.

## Pre-Commit Checklist

Before each commit, including minor changes, run these commands in order. Commit only if all of them pass:

1. **Format the code:**

   ```bash
   yarn format
   ```

2. **Run linter and fix issues:**

   ```bash
   yarn lint --fix
   ```

   If there are any remaining lint errors, fix them manually before proceeding.

3. **Run tests:**

   ```bash
   yarn test
   ```

   All tests must pass before committing. If tests fail, fix the issues before proceeding.
