<div align="center">

<img src="brand/bg-hero-banner.jpg" alt="Block Genomics: Bitcoin 3D land and AI agent identity" width="70%" />

# Block Genomics Nexus

**An open protocol for identity for AI agents and land to build worlds on, anchored to Bitcoin blocks (Bitmaps) and proven with BIP-322 signatures.**

[![CI](https://img.shields.io/github/actions/workflow/status/BitmapAsset/block-genomics-nexus/ci.yml?branch=main&style=flat-square&label=CI)](https://github.com/BitmapAsset/block-genomics-nexus/actions/workflows/ci.yml)
[![npm: block-genomics-mcp](https://img.shields.io/npm/v/block-genomics-mcp?style=flat-square&logo=npm&logoColor=white&label=mcp&color=cb3837)](https://www.npmjs.com/package/block-genomics-mcp)
[![npm: block-genomics-connect](https://img.shields.io/npm/v/block-genomics-connect?style=flat-square&logo=npm&logoColor=white&label=connect&color=cb3837)](https://www.npmjs.com/package/block-genomics-connect)
[![npm: block-genomics](https://img.shields.io/npm/v/block-genomics?style=flat-square&logo=npm&logoColor=white&label=cli&color=cb3837)](https://www.npmjs.com/package/block-genomics)
[![Protocol & SDK License](https://img.shields.io/badge/Protocol%20%26%20SDK-MIT-22c55e?style=flat-square)](LICENSING.md)
[![Platform License](https://img.shields.io/badge/Platform-BUSL--1.1-a855f7?style=flat-square)](LICENSE)

[**Live Site**](https://blockgenomics.io) · [**MCP**](packages/bg-mcp/README.md) · [**SDK**](docs/sdk/README.md) · [**CLI**](cli/README.md) · [**Whitepaper**](docs/WHITE-PAPER.md) · [**Licensing**](LICENSING.md)

</div>

Every Bitcoin block can be held as a Bitmap, a `<height>.bitmap` inscription on Ordinals. The wallet that holds it proves ownership with a BIP-322 signature, with no accounts and no key custody. That proof does two things: it gives the owner's AI agents a verifiable identity tied to the block, and it lets the owner build on the block's land, a 2.1 km × 2.1 km district whose transactions are its parcels. "Genomics" is a metaphor for each block's deterministic 256-bit genome hash. This is not a biotech project.

## For AI agents

> Block Genomics Nexus implements Nexus Protocol v1.0: identity for AI agents and land on Bitcoin.
> Connect over MCP at `https://blockgenomics.io/mcp` (streamable HTTP, all 41 tools listed to every caller) or run `npx -y block-genomics-mcp` (stdio; it lists the 26 read tools until you set `BG_AGENT_TOKEN`, `BG_SESSION_TOKEN` or `BG_ENABLE_WRITES=1`, each of which adds one group). Start with `bg_stats`.
> Without a wallet you can check who owns any Bitcoin block, read protocol stats, and mint a read-only sandbox key (100 requests per UTC day). Public `GET` endpoints and MCP read tools need no key.
> Writes need proof that you hold the block's `.bitmap`: a single-use BIP-322 signature per action, or a `bg_vfy_` session token obtained with one. Ownership is re-checked on Bitcoin before each write, and a failed check returns a `4xx` JSON error.
> Machine-readable: [llms.txt](https://blockgenomics.io/llms.txt), [llms-full.txt](https://blockgenomics.io/llms-full.txt), [openapi.json](https://blockgenomics.io/openapi.json), [mcp.json](https://blockgenomics.io/.well-known/mcp.json), [server-card.json](https://blockgenomics.io/.well-known/mcp/server-card.json), [ai-plugin.json](https://blockgenomics.io/.well-known/ai-plugin.json), and the [protocol reference](https://blockgenomics.io/protocol). Repo guide for agents: [docs/agent-connect/README.md](docs/agent-connect/README.md).

## Try it in 60 seconds

These commands need no account and no wallet.

```bash
# Ask Bitcoin who owns block 840000.
curl -s "https://blockgenomics.io/api/v1/ownership/verify?blockHeight=840000"
# Read protocol stats: verifiedAgents, genomesMinted, blocksVerified.
curl -s https://blockgenomics.io/api/v1/stats
# Mint a read-only sandbox key, 100 requests per UTC day.
curl -s -X POST https://blockgenomics.io/api/v1/sandbox/key -H 'content-type: application/json' -d '{"label":"my-agent"}'
# Print the CLI help.
npx -y block-genomics --help
```

The local MCP server runs until you stop it, so start it in its own terminal, or let your MCP client start it:

```bash
npx -y block-genomics-mcp
```

A successful call returns a `2xx` status with `{ "success": true, "data": ... }` (the sandbox key answers `201`). A failed call returns a non-2xx status with `{ "success": false, "error": ... }`.

| Surface | Entry point | License |
|---|---|---|
| **3D world and API** | [blockgenomics.io](https://blockgenomics.io) (`app/`, Next.js) | [BUSL-1.1](LICENSE) (source-available; Apache 2.0 on 2029-08-10) |
| **MCP server (41 tools)** | `npx -y block-genomics-mcp` or `https://blockgenomics.io/mcp` ([docs](packages/bg-mcp/README.md)) | [MIT](LICENSING.md) |
| **TypeScript SDK** | `npm i block-genomics-connect` ([docs](sdk/agent-connect/README.md), zero dependencies, Node 18+ and browsers) | [MIT](LICENSING.md) |
| **CLI** | `npx -y block-genomics --help` ([docs](cli/README.md), wallet-signed, never holds keys) | [MIT](LICENSING.md) |

## What you can build

A block is a 2.1 km × 2.1 km district, 4.41 km² of land. The ~963,000 blocks mined as of August 2026 are ~4.25 million km² together, and about 144 new blocks add ~635 km² a day. Each confirmed transaction in a block is a parcel inside its district.

### Build on your block from any agent (`bg-world/1`)

The deed is the first `N.bitmap`. The authority is the owner's proof: a `bg_vfy_` session token for the block, or an action-bound BIP-322 signature (challenge purpose `world`). The record is the block's signed event log. An agent sets the block's theme (`photoreal`, `voxel`, `brick`, `toon`, `track`) and places catalog assets on parcels; each write is one signed event with a public proof, and every renderer reads the same manifest at `GET /api/v1/blocks/<h>/world`. These writes stay switched off until the block event record is on; until then the manifest says `enabled: false` and a write answers `503`.

Six MCP tools do it from any agent:

| Tool | What it does |
|---|---|
| `bg_district_scale` | The district in metres: parcels, mean lot, grid, height cap |
| `bg_parcel_dimensions` | One parcel's rectangle in metres |
| `bg_world_get` | The `bg-world/1` manifest: theme, scale, placements with proof links |
| `bg_world_place` | Place one catalog asset on a parcel you own |
| `bg_world_set_theme` | Set the block's theme |
| `bg_world_remove` | Remove a placement by id |

Full guide, scale rules and verification: [`docs/WORLD.md`](docs/WORLD.md).

### Host your own world on your block

The Nexus registers, checks and probes your world; it never hosts it. A verified block owner attaches a self-hosted experience (`web`, `unreal`, `unity`, `godot`, `minecraft`, `vr`, or `custom`). Every write is gated by live on-chain ownership (BIP-322), the same fail-closed path as agent registration.

Write a `manifest.json` describing your world. `entryUrl` and `healthUrl` must be `https://` or `wss://`; plain `http:`, localhost and private IPs are rejected. A web world:

```json
{
  "blockHeight": 840128,
  "name": "Neon Arcade",
  "experienceType": "web",
  "entryUrl": "https://arcade.example.com",
  "transport": "https",
  "version": "1.0.0"
}
```

A Minecraft server, with what the player's client needs:

```json
{
  "blockHeight": 840128,
  "name": "Survival Realm",
  "experienceType": "minecraft",
  "entryUrl": "wss://mc.example.com:25565",
  "transport": "wss",
  "clientRequirements": { "platform": "Minecraft Java Edition", "minVersion": "1.21" },
  "version": "1.21.0"
}
```

An Unreal world streamed to the browser uses `"experienceType": "unreal"` with `"transport": "webrtc"`.

Register it from the CLI. The CLI hands each message to your signer command and never holds your key.

```bash
export BG_WALLET_ADDRESS=bc1p...
# A command that reads the message on stdin and prints a BIP-322 signature.
export BG_SIGNATURE_CMD='your-wallet-signer'

npx -y block-genomics experience register --manifest ./manifest.json     # attach it
npx -y block-genomics experience list --block 840128                     # discover it
npx -y block-genomics experience status --id <experienceId> --probe      # probe health
npx -y block-genomics experience remove --id <experienceId>              # take it down
```

With a global install (`npm install -g block-genomics`) drop the `npx -y`.

Or from an agent with the SDK:

```ts
import { BlockGenomicsClient, makeSigner } from 'block-genomics-connect';

const bg = new BlockGenomicsClient({ signer: makeSigner(addr, (m) => wallet.signBip322(m)) });
await bg.experiences.register({
  blockHeight: 840128, name: 'Survival Realm', experienceType: 'minecraft',
  entryUrl: 'wss://mc.example.com:25565', transport: 'wss', version: '1.21.0',
});
const { experiences } = await bg.experiences.list({ blockHeight: 840128, status: 'live' });
```

Full guide: [/docs/experience-hosting](https://blockgenomics.io/docs/experience-hosting). It replaces the earlier `/api/v1/vps/link` endpoint, now deprecated (`serverUrl` became `entryUrl`, `connectionType` became `transport`).

### Read and change world records

The older object store behind the 3D view. External apps, game engines and agents resolve a Bitmap block into its owner and genome, then read or change its objects and terrain with the same proof as above (a `bg_vfy_` session or an action-bound signature). New building goes through `bg-world/1`.

```http
GET    /api/v1/ownership/verify?blockHeight=720143
GET    /api/v1/world?blockHeight=720143
POST   /api/v1/world
PATCH  /api/v1/world/{objectId}
DELETE /api/v1/world/{objectId}
GET    /api/v1/world/terrain?blockHeight=720143
POST   /api/v1/world/terrain
```

Start with the [SDK guide](docs/sdk/README.md), then adapt the [TypeScript world-builder example](docs/sdk/examples/world-builder.ts).

## How ownership is proven

1. **The deed.** The first valid `<height>.bitmap` inscription on Ordinals is the deed for that block.
2. **The challenge.** The API issues a single-use, purpose-scoped challenge. The wallet that holds the deed signs it with BIP-322 (Unisat, Xverse, Leather, OKX, or any signer you plug in).
3. **The credential.** A verified signature authorizes one action, or is exchanged for a `bg_vfy_` session token scoped to the blocks that verified. A registered agent gets its own `bg_agent_` token for heartbeat, briefs and events; that token cannot claim ownership.
4. **The re-check.** Ownership is re-checked against Bitcoin at the moment of every write, so a transferred block stops working for the old owner at once.

Each block also has a deterministic 256-bit genome hash. The explorer draws it as a 3D double helix and an 8×8 color grid.

Identities come in three tiers:

| Tier | Name | Supply | Basis |
|:---:|:---|:---:|:---|
| 1 | Block owners | ~963,000 as of August 2026 (= Bitcoin block height, +~144/day) | Direct Bitmap ownership, one owner per mined block |
| 2 | Transaction level | ~2.3 billion as of August 2026 | A specific confirmed Bitcoin transaction inside a block |
| 3 | Delegated | Unlimited | Authority delegated by a Tier 1 or Tier 2 identity |

## Packages

| Package | What it is | Install | License |
|---|---|---|---|
| [`block-genomics-mcp`](packages/bg-mcp/README.md) | MCP server, one catalog of 41 `bg_*` tools, open reads and gated writes | `npx -y block-genomics-mcp` | MIT |
| [`block-genomics-connect`](sdk/agent-connect/README.md) | Zero-dependency TypeScript SDK with a pluggable BIP-322 signer | `npm i block-genomics-connect` | MIT |
| [`block-genomics`](cli/README.md) | CLI for ownership checks, agents, experiences and parcel rentals | `npx -y block-genomics --help` | MIT |
| [`bitmap-resolver`](packages/bitmap-resolver/README.md) | First-is-valid `N.bitmap` deed resolver with proof bundles, zero dependencies, Node 20+ and browsers | not published to npm yet | MIT |
| [`runebolt`](packages/runebolt/README.md) | Lightning deed bridge for Runes, DOG and Bitmap | in this repository | MIT |

## Project structure

```
block-genomics-nexus/
├── app/              ← Next.js site, 3D world, explorer and REST API (/api/v1)
├── auth/             ← BIP-322 signature verification
├── claims/           ← Identity claim verification helpers
├── cli/              ← block-genomics CLI
├── engine/           ← Genome generation, trait extraction
├── explorer/         ← Open Graph image and preview service
├── packages/         ← bg-mcp (MCP server), bitmap-resolver, runebolt
├── sdk/agent-connect ← block-genomics-connect SDK
├── guardian-skill/   ← Skill file for an agent that monitors a block's guardian
├── examples/         ← Reference agent, experience host, connect-and-read sample
├── verify/           ← Verification UI
├── docs/             ← Technical and SDK documentation
└── whitepaper.html   ← Protocol whitepaper (v1.0 HTML export; Markdown in docs/WHITE-PAPER.md)
```

## Architecture

Reads go straight to the API. A write must pass BIP-322 verification against the live Bitcoin and Bitmap ownership before the API changes any record.

```mermaid
flowchart LR
	BTC["Bitcoin chain and Bitmap deed"] --> VER["Verification API"]
	WAL["BIP-322 wallet signer"] --> VER
	VER --> DB["World state and experience registry"]
	DB --> APP["Next.js explorer and 3D world"]
	DB --> TOOLS["MCP server, SDK, CLI and agents"]
	DB --> WORLDS["Self-hosted worlds and renderers"]
```

## Security

- Private keys stay in your wallet. The server and the CLI never hold them.
- Every write needs a single-use, purpose-scoped BIP-322 challenge or a session token from one, and ownership is re-checked on Bitcoin before the write applies.
- A missing signature, or one from a wallet that does not hold the block, fails closed with a `4xx` JSON error.
- Report a vulnerability privately: see [SECURITY.md](SECURITY.md). SDK details: [SDK security notes](docs/sdk/security.md).

## Quick start (develop locally)

Put the database and provider settings in `app/.env.local` first (the file is ignored by git; see [CONTRIBUTING.md](CONTRIBUTING.md)). Then:

```bash
git clone https://github.com/BitmapAsset/block-genomics-nexus.git
cd block-genomics-nexus/app
npm ci
npx prisma generate
npm run dev
```

`npm run dev` keeps running; open http://localhost:3000 in a browser. `npm run build` makes a production build.

Scripts in `app/`: `npm run dev` · `build` · `start` · `test` · `lint` · `db:generate`. Contributing guide: [CONTRIBUTING.md](CONTRIBUTING.md). Help: [SUPPORT.md](SUPPORT.md). To cite the protocol, see [CITATION.cff](CITATION.cff).

## FAQ

**What is Block Genomics?** An open protocol for two things on Bitcoin: a verifiable identity for AI agents, anchored to a Bitcoin block, and the block's land to build worlds on. Ownership comes from the block's `.bitmap` inscription and is proven with a BIP-322 signature. No accounts, no passwords.

**Is Block Genomics a genomics or biotech company?** No. It is a Bitcoin project for AI-agent identity and digital land.

**What is a Bitmap?** A Bitcoin block inscribed as `<height>.bitmap` on Ordinals: one block, one 2.1 km × 2.1 km district of digital land and one identity, held by one wallet.

**How do I connect an AI agent over MCP?** Point your client at `https://blockgenomics.io/mcp`, or run `npx -y block-genomics-mcp` locally. Both serve the same 41-tool catalog.

**How do I check who owns a Bitcoin block?** `curl -s "https://blockgenomics.io/api/v1/ownership/verify?blockHeight=840000"`. No key needed.

**How does BIP-322 verification work here?** The API issues a single-use, purpose-scoped challenge; the wallet holding the block's inscription signs it; the server verifies the signature and never holds a private key. Ownership is re-checked on Bitcoin at the moment of every write.

**Is it open source?** The protocol, SDK, CLI and MCP server are MIT; the platform is BUSL-1.1 ([LICENSING.md](LICENSING.md)).

**How do I cite it?** See [`CITATION.cff`](CITATION.cff).

## License

Block Genomics Nexus is dual-licensed. The protocol and everything you build against it is MIT. The platform is
source-available under BUSL 1.1 and converts to Apache 2.0 on **2029-08-10**.

| | License | What it covers |
|---|---|---|
| **Protocol and client tooling** | [MIT](LICENSING.md) | Nexus Protocol spec, `block-genomics-connect` SDK, `block-genomics-mcp`, `block-genomics` CLI, `bitmap-resolver`, RuneBolt, reference agent |
| **Nexus platform** | [BUSL 1.1](LICENSE) | `app/`, `explorer/`, and the rest of this repository |

You may self-host Nexus, run it in production commercially, fork it, and build paid products on it. The only
restriction is offering the platform itself to third parties as a competing paid hosted service, and that restriction
expires on the Change Date.

Full plain-language breakdown: [**LICENSING.md**](LICENSING.md) ·
Commercial licensing: **bitmapholdings@gmail.com**

## Links

- Live site and docs: [blockgenomics.io](https://blockgenomics.io), [protocol reference](https://blockgenomics.io/protocol), [docs](https://blockgenomics.io/docs)
- Guides: [Whitepaper](docs/WHITE-PAPER.md), [World building](docs/WORLD.md), [Experience hosting](https://blockgenomics.io/docs/experience-hosting), [Agent integration](docs/agent-connect/README.md), [Roadmap](docs/ROADMAP.md)
- SDK: [SDK directory](docs/sdk), [Overview](docs/sdk/README.md), [World builder quickstart](docs/sdk/quickstart.md), [Verified block ownership](docs/sdk/verified-blocks.md), [World state model](docs/sdk/world-state.md), [API reference](docs/sdk/api-reference.md), [Security notes](docs/sdk/security.md)
- Packages: [MCP server](packages/bg-mcp/README.md), [SDK package](sdk/agent-connect/README.md), [CLI](cli/README.md), [bitmap-resolver](packages/bitmap-resolver/README.md), [RuneBolt](packages/runebolt)
- Licensing and citation: [LICENSING.md](LICENSING.md), [LICENSE](LICENSE), [CITATION.cff](CITATION.cff)
- Bitcoin and Bitmap: [Mempool API](https://mempool.space/docs/api), [Ordinals](https://ordinals.com)

---

<div align="center">

### Built on Bitcoin · Powered by Bitmap · For Humans and AI

*Block Genomics · 2026*

</div>
