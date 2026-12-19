# Contributing To Block Genomics Nexus

Thank you for contributing. Block Genomics Nexus is an open protocol for identity for AI agents and land to build worlds on, anchored to Bitcoin blocks (Bitmaps). This repository is security-sensitive because it handles Bitcoin wallet signatures, ownership checks, and world-state writes.

## Code Of Conduct

Everyone interacting in this repository, its issue tracker, pull requests, and community spaces is expected to follow the [Code of Conduct](CODE_OF_CONDUCT.md).

## License

This repository is dual-licensed: the Nexus Protocol spec, SDK, MCP server, CLI, `bitmap-resolver`, RuneBolt and the reference agent are MIT; the Nexus platform is [BUSL 1.1](LICENSE) and converts to Apache 2.0 on 2029-08-10. See [LICENSING.md](LICENSING.md) for the component-by-component breakdown.

By contributing, you agree that your contributions are licensed under the same terms as the component you are contributing to.

## Local Setup

    cd app
    npm ci
    npm run build
    npm run dev

The app expects database and provider environment variables for full local operation. Keep local values in .env.local or another ignored environment file. CI uses Node 22.

## Tests

Before opening a PR, run the checks for the part you change. Each line starts from the repository root:

    cd app && npm ci && npx prisma generate && npx tsc --noEmit && npm run lint && npm test
    cd cli && npm ci && npm run build && npm test
    cd packages/bg-mcp && npm ci && npm test
    cd sdk/agent-connect && npm ci && npm test
    cd packages/bitmap-resolver && npm ci && npm test

The contract tests in `app/__tests__/contract/` compare the files agents read first (`llms.txt`, `mcp.json`, `openapi.json`, `README.md`) with the code. If one fails after you add a tool, a route or a package, update the file it names; `npm run mcp:manifest` in `app/` regenerates the MCP manifest.

## Pull Request Standards

- Keep each pull request focused on one feature, fix, or documentation change.
- Run npm run build from app/ before opening a PR.
- Add or update tests when changing verification, ownership, API, or persistence behavior.
- Document API or SDK changes in docs/sdk/.
- Do not commit generated output, dependency directories, local environment files, private notes, or credentials.

## Security Requirements

For write endpoints and wallet flows:

- Verify wallet signatures before mutation.
- Check Bitmap block ownership before accepting owner-scoped writes.
- Use allowlisted fields for request bodies.
- Validate and bound user input.
- Avoid leaking internal errors in production responses.
- Never request or store seed phrases, private keys, or raw wallet credentials.

## Commit Messages

Use clear messages with a type prefix:

    feat: add world object search
    fix: reject unsigned terrain updates
    docs: expand SDK terrain reference
    security: enforce owner check on world writes
    chore: update lockfile audit fixes

## Reporting Vulnerabilities

Do not open a public issue for a live vulnerability. Follow [SECURITY.md](SECURITY.md).
