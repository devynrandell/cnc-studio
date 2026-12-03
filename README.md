# cnc-studio

A Kinotic isomorphic TypeScript project. Entities are plain TypeScript classes, and
the Kinotic CLI turns them into typed repository classes you can use from both server
and client code.

## Layout

```
.config/kinotic.config.ts       Project config (organization, application, entity paths)
.config/templates/microservice  Starter microservice, copied into packages/microservices when one is needed
packages/domain/index.ts        Package entry — export your entities and repositories here
packages/domain/model           Entity classes you write
packages/domain/repositories    Repository classes generated from those entities
packages/microservices          Microservices, one package each (none until the project needs one)
packages/ui                     User interfaces
```

## Getting started

```bash
bun install
```

The Kinotic CLI is installed as a dev dependency, so no global install is required.

## Working with entities

1. Write an entity under `packages/domain/model`. Decorate the class with `@Entity`
   and mark its identifier with `@Id`:

   ```ts
   import { Entity, Id } from '@kinotic-ai/persistence'

   @Entity()
   export class Customer {
     @Id
     public id: string = ''
     public name: string = ''
   }
   ```

2. Generate the repository classes:

   ```bash
   bun run generate
   ```

   This writes `packages/domain/repositories/CustomerRepository.ts` along with
   `packages/domain/repositories/generated/BaseCustomerRepository.ts`. Edit the
   `CustomerRepository` class to add your own logic — the `Base*` classes under
   `generated/` are overwritten on every run.

3. Type check your work:

   ```bash
   bun run type-check
   ```

4. Commit and push. Kinotic OS reads entity definitions from the connected GitHub
   repository and synchronizes them for you, so there is nothing to log in to or push
   from your machine.

## Microservices and UI packages

Each microservice or UI is its own workspace package nested under
`packages/microservices/` or `packages/ui/`. The project starts with neither: entities and
their repositories need no microservice, so add one only when the project has services of
its own to publish with `@Publish`. Every package under `packages/microservices/` runs in a
VM of its own when the project is pushed.

To add a microservice named `<name>`:

1. Copy the starter microservice into place:

   ```bash
   cp -r .config/templates/microservice packages/microservices/<name>
   ```

   `.config/templates/microservice` is a complete package (`package.json`, `tsconfig.json`, and
   `src/main.ts`, the module the deployment runs). It sits outside `packages/microservices`, so it
   is never deployed itself.

2. In `packages/microservices/<name>/package.json`, set `name` to `@cnc-studio/<name>`. The
   unscoped part of `name` is the microservice's identity: lowercase letters, digits and interior
   dashes.

3. Publish the microservice's services from `src/main.ts`, where the comment marks the spot.

4. Run `bun install` so the workspace links it, then `bun run type-check`. `bunup.config.ts`
   finds every package under `packages/microservices` on its own, so `bun run build` includes the
   new microservice with no further change.

A UI is its own package under `packages/ui/<name>`, with a `build` script that writes
`dist/index.html`; it builds with that script rather than through `bunup.config.ts`. Inside
this repository the domain package resolves to its TypeScript source (the `development` and `bun` export conditions), so imports type-check and run
without a prior build; consumers that install it from a registry get the built `dist/`
output instead.

A Vite UI that imports the domain package needs two things in its `vite.config.ts`. The
deployment builds each UI without building the domain package, so the UI aliases the package
to its TypeScript source. And browsers cannot parse the entity decorators, so a UI that uses
an entity class as a value (`new Customer()`, `instanceof Customer`) compiles them with the
`kinoticDecorators()` plugin of `@kinotic-ai/persistence/vite`; add
`"@kinotic-ai/persistence": "catalog:"` and `typescript` to the UI's dev dependencies for it.
The domain package declares `"sideEffects": false`, so a UI that uses entities only as types
and calls their repositories leaves the decorated classes out of its bundle. For a UI at
`packages/ui/<name>`:

```ts
import { fileURLToPath } from 'node:url'
import { kinoticDecorators } from '@kinotic-ai/persistence/vite'
import { defineConfig } from 'vite'

export default defineConfig({
  // Compiles the TC39 decorators on entity and repository classes, which Vite leaves in the bundle
  plugins: [kinoticDecorators()],
  resolve: {
    // The deployment builds this UI without building the domain package, so bundle its source
    alias: {
      '@cnc-studio/domain': fileURLToPath(new URL('../../domain/index.ts', import.meta.url))
    }
  }
})
```

A UI signs its users in with `ApplicationLogin` of `@kinotic-ai/app-api`, built from
`serverFromEnv(import.meta.env)`, and follows the session through `Kinotic.session` of
`@kinotic-ai/core`; add both packages to the UI as `catalog:` dependencies.

For production, build a microservice into a single-file executable from its package
directory:

```bash
bun build --compile src/main.ts --outfile bin/<service-name>
```

This bundles the service together with the domain package's TypeScript source, so no
prior domain build is needed. Use `bun build --compile` directly for executables:
bunup's `compile` option currently drops an import binding when bundling the Kinotic
client libraries and produces a binary that crashes on startup.

## Scripts

| Script                | Description                                              |
| --------------------- | -------------------------------------------------------- |
| `bun run generate`    | Generate repository classes from `@Entity` classes        |
| `bun run type-check`  | Type check every package in the workspace                 |
| `bun run build`       | Build all packages with bunup                             |
| `bun run dev`         | Build all packages in watch mode                          |

`build` and `dev` need each package to have an entry point that bunup can find
(for example `packages/domain/index.ts`) before they produce any output.
