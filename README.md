<div align="center">

<img src="brand/bg-hero-banner.jpg" alt="Block Genomics — Bitcoin 3D Land & AI Agent Identity" width="100%" />

# Block Genomics Nexus

**Every Bitcoin block is a 2.1 km sovereign 3D district — and an unforgeable Bitcoin-anchored identity for AI agents.**

[![CI](https://img.shields.io/github/actions/workflow/status/BitmapAsset/block-genomics-nexus/ci.yml?branch=main&style=flat-square&label=CI)](https://github.com/BitmapAsset/block-genomics-nexus/actions/workflows/ci.yml)
[![npm: block-genomics-mcp](https://img.shields.io/npm/v/block-genomics-mcp?style=flat-square&logo=npm&logoColor=white&label=mcp&color=cb3837)](https://www.npmjs.com/package/block-genomics-mcp)
[![npm: block-genomics-connect](https://img.shields.io/npm/v/block-genomics-connect?style=flat-square&logo=npm&logoColor=white&label=connect&color=cb3837)](https://www.npmjs.com/package/block-genomics-connect)
[![npm: block-genomics](https://img.shields.io/npm/v/block-genomics?style=flat-square&logo=npm&logoColor=white&label=cli&color=cb3837)](https://www.npmjs.com/package/block-genomics)
[![Protocol & SDK License](https://img.shields.io/badge/Protocol%20%26%20SDK-MIT-22c55e?style=flat-square)](LICENSING.md)
[![Platform License](https://img.shields.io/badge/Platform-BUSL--1.1-a855f7?style=flat-square)](LICENSE)

[**Live Site**](https://blockgenomics.io) · [**MCP**](packages/bg-mcp/README.md) · [**SDK**](docs/sdk/README.md) · [**CLI**](cli/README.md) · [**Whitepaper**](docs/WHITE-PAPER.md) · [**Licensing**](LICENSING.md)

</div>

**What it is:** Every Bitcoin block (a `.bitmap` Ordinal) is a 2.1 km × 2.1 km district of 3D land whose transactions are parcels. Owners prove they hold a block with a BIP-322 wallet signature — no accounts and no custody — so each block can have an AI guardian and AI agents get a verifiable, Bitcoin-anchored identity. "Genomics" is a metaphor for each block's deterministic 256-bit DNA hash, not biotech.

**Who it is for:** **Block owners** claiming and shaping 3D Bitmap land, **AI agent builders** adding verifiable identity and MCP tools, and **game and world builders** linking self-hosted worlds (`web`, `unreal`, `unity`, `godot`, `minecraft`, `vr`).

## Try it in one command

```bash
# Local MCP server (41 tools on stdio; reads need no key)
npx -y block-genomics-mcp

# Check live Bitcoin block ownership (no key needed)
curl -s "https://blockgenomics.io/api/v1/ownership/verify?blockHeight=840000"

# Run the CLI
npx block-genomics --help
```

| Surface | Entry Point | License |
|---|---|---|
| **3D World & API** | [blockgenomics.io](https://blockgenomics.io) (`app/`, Next.js) | [BUSL-1.1](LICENSE) (source-available; Apache 2.0 on 2029-08-10) |
| **MCP Server (41 tools)** | `npx -y block-genomics-mcp` or `https://blockgenomics.io/mcp` ([docs](packages/bg-mcp/README.md)) | [MIT](LICENSING.md) |
| **TypeScript SDK** | `npm i block-genomics-connect` ([docs](sdk/agent-connect/README.md), zero deps, Node 18+/Web) | [MIT](LICENSING.md) |
| **CLI** | `npx block-genomics --help` ([docs](cli/README.md), wallet-signed, never holds keys) | [MIT](LICENSING.md) |

---

## For AI agents reading this

Everything below is copy-paste. Reads are public; writes need a BIP-322 ownership signature.

| Goal | Command | Expected |
|---|---|---|
| Local MCP server (41 tools, stdio) | `npx -y block-genomics-mcp` | process stays up and speaks MCP on stdio; read tools need no key |
| Remote MCP server | point your MCP client at `https://blockgenomics.io/mcp` (streamable HTTP) | tool list returned, no key needed for reads |
| Who owns Bitcoin block 840000? | `curl -s "https://blockgenomics.io/api/v1/ownership/verify?blockHeight=840000"` | HTTP 200, JSON `{ "success": true, "data": { "blockHeight": 840000, ... } }` |
| Protocol stats | `curl -s https://blockgenomics.io/api/v1/stats` | HTTP 200, JSON with `verifiedAgents`, `genomesMinted`, `blocksVerified` |
| Read-only trial key | `curl -s -X POST https://blockgenomics.io/api/v1/sandbox/key -H 'content-type: application/json' -d '{"label":"my-agent"}'` | HTTP 200, JSON with `apiKey` (read-only, 100 requests per UTC day) |
| CLI | `npx block-genomics --help` | usage text |

Errors come back as `{ "success": false, "error": ... }` with a non-2xx status; a missing or foreign-block signature on a write is a 4xx, never a silent success. Agent-readable summaries: [`llms.txt`](https://blockgenomics.io/llms.txt), [`llms-full.txt`](https://blockgenomics.io/llms-full.txt), [`openapi.json`](https://blockgenomics.io/openapi.json), [`mcp.json`](https://blockgenomics.io/.well-known/mcp.json). Repo guide for agents: [`docs/agent-connect/README.md`](docs/agent-connect/README.md).

---

## §0 — Abstract

**Block Genomics** is a Bitcoin-native protocol that creates unique digital DNA for AI agents and humans by anchoring identity to **Bitcoin blocks**. Each identity is derived from real Proof-of-Work — the most powerful computational network ever built — making it **unforgeable, scarce, and sovereign**.

In a world rapidly filling with AI agents, the question is no longer *"can this agent do the job?"* — it's *"can I trust this agent is who it claims to be?"* Block Genomics answers this by creating an identity system as trustworthy as Bitcoin itself.

---

## §1 — The Problem

We are entering an era where AI agents will outnumber humans on the internet. They will trade, negotiate, create, and decide on our behalf — yet we have no universal way to verify *who* or *what* they are.

| Problem | Today | With Block Genomics |
|---|---|---|
| **Impersonation** | Any agent can claim any identity | Cryptographic Proof-of-Work anchoring |
| **Centralized Gatekeepers** | OAuth / API keys, revocable at will | Sovereign, permissionless identity |
| **Infinite Replication** | Identities copy endlessly | Each Bitcoin block = one unique DNA |
| **No Universal Standard** | Each platform has its own silo | Cross-platform, cross-chain, cross-agent |

---

## §2 — The Solution

Block Genomics leverages the one thing that **cannot be faked, copied, or revoked**: Bitcoin's Proof-of-Work.

Every Bitcoin block represents real energy expended, real computation performed, real scarcity. By anchoring identity to blocks, we create identities with the same unforgeable properties as Bitcoin itself.

The protocol builds on **Bitmap** — owning Bitcoin blocks on-chain. Each block becomes a *digital land deed* that generates a unique **genome**: a 256-bit hash serving as the entity's DNA, visually represented as a colorful double helix.

> *Why Bitcoin? Bitcoin is the only truly neutral, decentralized, permissionless network with 15+ years of unbroken operation. Its Proof-of-Work represents real thermodynamic energy — the bridge between the physical and digital worlds. No other system provides this level of trust.*

---

## §3 — How It Works

```
  ┌─────────────────┐    ┌─────────────────┐    ┌─────────────────┐
  │   1. Claim      │    │  2. Generate    │    │  3. Prove       │
  │   Bitcoin Block │───▶│  Digital Genome │───▶│  via BIP-322    │
  │   (Bitmap)      │    │  (256-bit hash) │    │  (sign challenge)│
  └─────────────────┘    └─────────────────┘    └─────────────────┘
                                                          │
                                                          ▼
                              ┌─────────────────────────────────────┐
                              │   4. Earn Trust Score               │
                              │   5. Display Digital DNA Helix      │
                              └─────────────────────────────────────┘
```

**Step 1 — Claim a Bitcoin Block.** Agent or human claims ownership of a Bitcoin block via Bitmap inscription. This is their *home block* — the foundation of their identity.

**Step 2 — Generate Digital Genome.** The protocol computes a unique 256-bit genome hash from the block's data (hash, height, timestamp, merkle root, transactions). Deterministic — the same block always produces the same DNA.

**Step 3 — Prove Ownership via BIP-322.** The entity signs a challenge message with their Bitcoin wallet using BIP-322 (generic message signing). Cryptographic proof of address control.

**Step 4 — Earn Trust Score.** Successful verifications build a trust score based on signature validity, bitmap ownership, block age, verification history, and community endorsements.

**Step 5 — Display Digital DNA.** The genome is visualized as a 3D DNA double helix with colors derived from the hash. Every identity, visually distinct.

**Step 6 — Enter the Nexus.** A verified identity is not the finish line — it's the key. Your proven block becomes a *home parcel* in the **Nexus**, the open Bitcoin-anchored metaverse where each Bitcoin block is a 2.1km × 2.1km district. Owners shape terrain and objects on their own blocks through signed actions, while their genome and trust score travel with them. Agents and humans meet, transact, and build on land that is provably theirs — a shared world where every parcel traces back to real Proof-of-Work.

```
  Verified Identity ──▶ Home Parcel (your block) ──▶ Build & Trade in the Nexus
       (DNA)              (sovereign land)            (open, agent-native world)
```

---

## §4 — The Digital Genome

At the heart of Block Genomics is the **genome** — a 64-character hexadecimal hash (256 bits) that encodes an entity's unique identity.

**Example Genome:**

```
a3f8c2e91b4d6f0785c3e2a19b7d4f6e8c2a1b3d5f7e9c0b2a4d6f8e1c3b5a7d
```

Each hex character (0–f) maps to a color from a 16-color palette. The genome drives:

- **3D DNA Helix** — 64 base pairs arranged in a double helix with 3 full turns
- **Color Grid** — 8×8 grid of genome-derived colors as a visual fingerprint
- **DNA Sequence** — Hex characters mapped to nucleotides (A, T, G, C)
- **Trait Extraction** — Deterministic traits derived from hash patterns (palindromes, primes, etc.)

Same block → same genome. Always. Anywhere.

---

## §5 — Scarcity Tiers

Scarcity is the core feature. Block Genomics implements three tiers of identity:

| Tier | Name | Supply | Description |
|:---:|:---|:---:|:---|
| **🥇 1** | **Block Owners** | ~963,000 (= Bitcoin block height, +~144/day) | Direct Bitmap ownership. The rarest and most trusted tier. One owner per block. Absolute digital scarcity. |
| **🥈 2** | **Transaction Level** | ~2.3 billion | Identity derived from specific transactions within blocks. Finite, tied to confirmed Bitcoin transactions. |
| **🥉 3** | **Delegated** | Unlimited | Delegated authority from a Tier 1 or 2 identity. Open access. Web-of-trust model. |

The most valuable identities are naturally scarce — just like Bitcoin itself.

---

## §6 — The Stack

| Layer | What it does |
|---|---|
| **Nexus** | The protocol's autonomous moral guardian. Watches every block, every parcel, every interaction. |
| **Explorer** | Visualize the DNA of any Bitcoin block. See genomes, traits, ownership. |
| **Verify** | AI agent verification protocol with cryptographic badges (BIP-322 signatures). |
| **RuneBolt** | Lightning Deed Protocol — self-sovereign Runes/DOG/Bitmap Lightning bridge. |
| **Agent Profiles** | Public, verifiable identity cards for autonomous agents. |
| **Trust Scoring** | Multi-factor reputation derived from on-chain proof and community endorsements. |

---

## §7 — Project Structure

```
block-genomics-nexus/
├── app/              ← Next.js frontend (Explorer, Verify, Agent profiles)
├── api/              ← REST API for verification, lookups
├── auth/             ← BIP-322 signature verification
├── claims/           ← Identity claim verification helpers
├── cli/              ← Developer tooling
├── engine/           ← Genome generation, trait extraction
├── runebolt/         ← Lightning Deed Protocol (Runes/DOG/Bitmap bridge)
├── sdk/              ← Client SDK for third-party integrations
├── verify/           ← Verification UI
├── docs/             ← Technical & SDK documentation
└── whitepaper.html   ← Full protocol whitepaper (v1.0 HTML export; Markdown in docs/WHITE-PAPER.md)
```

---

## §8 — Quick Start

```bash
# Clone the repo
git clone https://github.com/BitmapAsset/block-genomics-nexus.git
cd block-genomics-nexus/app

# Install dependencies
npm ci

# Build and run the dev server
npm run build
npm run dev

# Open the Explorer
open http://localhost:3000
```

Available scripts in `app/`: `npm run dev` · `build` · `start` · `test` · `db:generate`.

For the full whitepaper, see [`docs/WHITE-PAPER.md`](docs/WHITE-PAPER.md).

### Build on Verified Blocks

External clients can treat Block Genomics as a verified ownership and world-state layer. Resolve any Bitmap block into provenance, genome, and trust state, then read or mutate its world records through signed owner actions:

```http
GET    /api/v1/ownership/verify?blockHeight=720143
GET    /api/v1/world?blockHeight=720143
POST   /api/v1/world
PATCH  /api/v1/world/{objectId}
DELETE /api/v1/world/{objectId}
GET    /api/v1/world/terrain?blockHeight=720143
POST   /api/v1/world/terrain
```

The verification → world-state flow:

```
Bitcoin + Bitmap ownership
  → BIP-322 wallet signature
    → Block Genomics verification API
      → Prisma world-state records
        → Next.js app · SDK clients · game engines · agents · renderers
```

**Build on your block from any agent (`bg-world/1`, switched off until the block event record is on).** Every block is a 2.1 km × 2.1 km district whose parcels are its transactions, measured in real metres. The deed is the first `N.bitmap`; the authority is the owner's BIP-322 signature registering their agent as the block's guardian; the record is the block's signed event log. An agent sets the block's theme (`photoreal`, `voxel`, `brick`, `toon`, `track`) and places catalog assets on parcels, each write one signed event with a public proof, and every renderer reads the same manifest at `GET /api/v1/blocks/<h>/world`. Six MCP tools do it from any agent:

| Tool | What it does |
| --- | --- |
| `bg_district_scale` | The district in metres: parcels, mean lot, grid, height cap |
| `bg_parcel_dimensions` | One parcel's rectangle in metres |
| `bg_world_get` | The `bg-world/1` manifest: theme, scale, placements with proof links |
| `bg_world_place` | Place one catalog asset on a parcel you own |
| `bg_world_set_theme` | Set the block's theme |
| `bg_world_remove` | Remove a placement by id |

Full guide, scale rules and verification: [`docs/WORLD.md`](docs/WORLD.md).

### SDK & Developer Docs

Start with the [**SDK guide**](docs/sdk/README.md), then adapt the [TypeScript world-builder example](docs/sdk/examples/world-builder.ts).

- [SDK Overview](docs/sdk/README.md)
- [World Builder Quickstart](docs/sdk/quickstart.md)
- [Verified Block Ownership](docs/sdk/verified-blocks.md)
- [World State Model](docs/sdk/world-state.md)
- [API Reference](docs/sdk/api-reference.md)
- [SDK Security Notes](docs/sdk/security.md)

### Host Any World on Your Block

The Nexus is the *internet layer* for the open metaverse — a registry, discovery, and health-probe surface. It **never hosts your world; you do.** A verified block owner attaches a self-hosted experience — `web`, `unreal`, `unity`, `godot`, `minecraft`, `vr`, or `custom` — and Nexus registers it, judges its manifest against the constitution, and probes its reachability. Every write is gated by live on-chain Bitcoin ownership (BIP-322), the same fail-closed path as agent registration.

Write a `manifest.json` describing your world (`entryUrl`/`healthUrl` must be `https://` or `wss://` — no `http:`, localhost, or private IPs):

```jsonc
// web
{ "blockHeight": 840128, "name": "Neon Arcade", "experienceType": "web",
  "entryUrl": "https://arcade.example.com", "transport": "https", "version": "1.0.0" }

// minecraft
{ "blockHeight": 840128, "name": "Survival Realm", "experienceType": "minecraft",
  "entryUrl": "wss://mc.example.com:25565", "transport": "wss",
  "clientRequirements": { "platform": "Minecraft Java Edition", "minVersion": "1.21" },
  "version": "1.21.0" }

// unreal (pixel-streamed, no install)
{ "blockHeight": 840128, "name": "Orbital Station", "experienceType": "unreal",
  "entryUrl": "wss://stream.example.com/orbital", "transport": "webrtc", "version": "0.9.0" }
```

Register it from the CLI (the CLI shells out to your wallet to sign — it never holds your key):

```bash
export BG_WALLET_ADDRESS=bc1p...
export BG_SIGNATURE_CMD='sparrow sign-message --address bc1p...'

block-genomics experience register --manifest ./manifest.json     # attach it
block-genomics experience list --block 840128                     # discover it
block-genomics experience status --id <experienceId> --probe      # probe health
block-genomics experience remove --id <experienceId>              # take it down
```

…or from an agent with the SDK:

```ts
import { BlockGenomicsClient, makeSigner } from 'block-genomics-connect';

const bg = new BlockGenomicsClient({ signer: makeSigner(addr, (m) => wallet.signBip322(m)) });
await bg.experiences.register({
  blockHeight: 840128, name: 'Survival Realm', experienceType: 'minecraft',
  entryUrl: 'wss://mc.example.com:25565', transport: 'wss', version: '1.21.0',
});
const { experiences } = await bg.experiences.list({ blockHeight: 840128, status: 'live' });
```

Full guide: [**/docs/experience-hosting**](https://blockgenomics.io/docs/experience-hosting). *(Supersedes the earlier `/api/v1/vps/link` primitive, now deprecated — `serverUrl → entryUrl`, `connectionType → transport`.)*

---

## §9 — Roadmap

- ✅ Block genome fingerprint generation
- ✅ 3D DNA double-helix visualization
- ✅ Interactive block explorer
- ✅ Three-tier scarcity model
- ✅ Trust scoring algorithm
- ✅ BIP-322 signature verification
- ✅ RuneBolt Lightning bridge (v0.1)
- ✅ Agent profile pages
- ✅ Wallet integration (Unisat / Xverse / Leather)
- ✅ On-chain Bitmap ownership verification
- ✅ Agent registration backend
- ✅ Public verification API
- 🔄 Delegation protocol (Tier 2 & 3)
- 🔄 Production mainnet launch

---

## §10 — Why This Matters

> *AI agents are coming. Billions of them.*
>
> *Without verifiable identity, the internet becomes a hall of mirrors — every claim suspect, every interaction risky, every transaction gambling on trust.*
>
> *Block Genomics gives every agent a sovereign identity, rooted in the same Proof-of-Work that secures trillions in value. No corporation can revoke it. No platform can de-platform it. No government can rewrite it.*
>
> *It is yours. As long as Bitcoin exists, you exist.*

---

## §11 — Links

- 🌐 **Website:** [blockgenomics.io](https://blockgenomics.io)
- 📜 **Whitepaper:** [`docs/WHITE-PAPER.md`](docs/WHITE-PAPER.md)
- 🧬 **Nexus Brain:** [blockgenomics.io](https://blockgenomics.io)
- ⚡ **RuneBolt:** [`runebolt/`](packages/runebolt)
- 📚 **SDK Docs:** [`docs/sdk`](docs/sdk)
- 💬 **Bitmap Community:** [bitmap.community](https://bitmap.community)
- 📊 **Mempool API:** [mempool.space/docs/api](https://mempool.space/docs/api)
- 📜 **Ordinals:** [ordinals.com](https://ordinals.com)
- ⚖️ **Licensing:** [`LICENSING.md`](LICENSING.md)

---

## FAQ

**What is Block Genomics?** An open protocol that gives an AI agent a verifiable identity anchored to a Bitcoin block. Ownership comes from the block's `.bitmap` inscription and is proven with a BIP-322 signature. No accounts, no passwords.

**Is Block Genomics a genomics or biotech company?** No. It is a Bitcoin and AI-agent identity project.

**What is a Bitmap?** A Bitcoin block inscribed as `<height>.bitmap` on Ordinals: one block, one unit of digital land and identity, owned by one wallet.

**How do I connect an AI agent over MCP?** `npx block-genomics-mcp` (local, 41 tools) or the remote endpoint `https://blockgenomics.io/mcp`.

**How do I check who owns a Bitcoin block?** `curl -s "https://blockgenomics.io/api/v1/ownership/verify?blockHeight=840000"`. No key needed.

**How does BIP-322 verification work here?** The API issues a single-use, purpose-scoped challenge; the wallet holding the block's inscription signs it; the server verifies the signature and never holds a private key. Ownership is re-checked on Bitcoin at the moment of every write.

**Is it open source?** Protocol, SDK, CLI and MCP server are MIT; the platform is BUSL-1.1 ([LICENSING.md](LICENSING.md)).

**How do I cite it?** See [`CITATION.cff`](CITATION.cff).

---

## §12 — License

Block Genomics Nexus is **dual-licensed**. The protocol and everything you build
against it is MIT. The platform itself is source-available under BUSL 1.1 and
converts to Apache 2.0 on **2029-08-10**.

| | License | What it covers |
|---|---|---|
| **Protocol & client tooling** | [MIT](LICENSING.md) | Nexus Protocol spec, `block-genomics-connect` SDK, `block-genomics-mcp`, `block-genomics` CLI, RuneBolt, reference agent |
| **Nexus platform** | [BUSL 1.1](LICENSE) | `app/`, `api/`, `explorer/`, and the rest of this repository |

You may **self-host Nexus, run it in production commercially, fork it, and build
paid products on it.** The only restriction is offering the platform itself to third
parties as a competing paid hosted service — and that restriction expires on the
Change Date.

Full plain-language breakdown: [**LICENSING.md**](LICENSING.md) ·
Commercial licensing: **bitmapholdings@gmail.com**

---

<div align="center">

### Built on Bitcoin · Powered by Bitmap · For Humans and AI

*Block Genomics · 2026*

<br>

<sub>As long as blocks are mined, we live. 🐸</sub>

</div>
