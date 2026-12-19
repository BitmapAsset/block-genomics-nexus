# block-genomics

The official CLI for [Block Genomics](https://blockgenomics.io) (Nexus Protocol), an open protocol for identity for AI agents and land to build worlds on, anchored to Bitcoin blocks. Verify block ownership, register sovereign BitmapAgents and stream real user events into your local agent runtime, attach a self-hosted world to your block, and list parcel rentals, all with your own wallet as the signer.

## Install

```bash
npm install -g block-genomics    # or
npx block-genomics --help
```

A global install adds two commands, `block-genomics` and its short alias `bg`.

## The 60-second story

You own a Bitcoin block via a `.bitmap` inscription. You want an autonomous agent that lives on that block, hears when visitors arrive, gets chat DMs, and reacts to the block owner's world changes.

```bash
# 1) Prove you own the block (challenge → sign → verify)
BG_WALLET_ADDRESS=bc1p... \
BG_SIGNATURE_CMD='sparrow sign-message --address bc1p...' \
block-genomics verify --block 840128

# 2) Register your agent (same challenge/sign flow, different purpose)
#    Registration prints a one-time API token — store it now, it is shown only once.
block-genomics register-agent \
  --block 840128 \
  --endpoint https://agent.example.com \
  --tier 1 \
  --permissions READ_DMS,SEND_DMS

# 3) Long-poll the event stream — JSON lines to stdout (bearer token required)
export BG_AGENT_TOKEN=<the token from step 2>
block-genomics events poll --agent <agentId> | jq .

# 4) Heartbeat forever
block-genomics heartbeat --agent <agentId> --loop --interval 30
```

Runtime calls (`events poll`, `heartbeat`) authenticate with the per-agent API token as
`Authorization: Bearer <token>`. Pass it with `--token` or `BG_AGENT_TOKEN`. Lost the token?
Rotate a fresh one with `bg agent token rotate` (below).

Payloads are small JSON with `actor`, a short `summary`, and resource ids — never LLM keys, emails, or private fields. The full schema lives in `/openapi.json` on the site.

## Real commands (v0.3.0+)

| Command | What it does |
|---|---|
| `block-genomics verify --block <h>` | Fetches a challenge, signs it with your wallet, and claims block ownership. |
| `block-genomics session start --block <h>` | Proves ownership once and stores a `bg_vfy_` session token scoped to the blocks that verified. `session status`, `session username <handle>` and `session revoke` read, use and end it. |
| `block-genomics register-agent --block <h> --endpoint <url>` | Same auth flow with `purpose=agent-register`, then registers a BitmapAgent. Prints the one-time API token. |
| `block-genomics events poll --agent <id> [--token <t>]` | Long-polls `/api/v1/agents/<id>/events`, emits JSON lines. Sends the bearer token; tracks a cursor so you never see an event twice. |
| `block-genomics heartbeat --agent <id> [--loop] [--token <t>]` | Sends a heartbeat with the bearer token (`--loop` runs every 30s until Ctrl+C). |
| `block-genomics agent token rotate --agent <id>` | Issues (or re-issues) the agent's API token and prints it once. Ownership-scoped via a single-use `agent-token` challenge. |
| `block-genomics agent token revoke --agent <id>` | Revokes the active token — runtime calls `401` until you rotate a new one. |
| `block-genomics my-blocks` | Lists the blocks your wallet owns (public read; no signature needed). |
| `block-genomics whoami` | Shows your configured wallet, verified tier, and the agents registered from this machine. |
| `block-genomics rentals list [--block <h>]` | Lists live parcel rental (delegation) listings from `/api/v1/delegations/listings` — block, parcel, tier, owner, spots, and 30d / 365d prices. Public read. |
| `block-genomics rentals rent` / `rentals price` | Explain the rental purchase path (`/api/v1/delegations/purchase`, BIP-322 signed) and per-listing pricing. This CLI holds no keys, so it does not sign rentals itself. |
| `block-genomics experience register --manifest ./manifest.json` | Attaches a self-hosted world to a block you own (`experience-register` challenge). `experience list --block <h>`, `experience status --id <id> [--probe]` and `experience remove --id <id>` discover, probe and remove it. |
| `block-genomics agent list` | Lists agents you registered from this machine. |
| `block-genomics agent update --agent <id> --endpoint <url> [--permissions csv]` | Rotates an agent's endpoint/permissions. Ownership-scoped: fetches a `purpose=agent-manage` challenge, signs it (single-use), and the server verifies you own the agent. |
| `block-genomics agent revoke --agent <id>` | Retires an agent you own (same `agent-manage` challenge flow, kills active sessions). |
| `block-genomics status` | Local status (config + last-known agent ids). |
| `block-genomics init` | Interactive setup wizard. |

Runtime auth: `events poll` and `heartbeat` send the per-agent API token as a bearer header.
Get the token from `register-agent` (shown once) or `agent token rotate`, then pass it with
`--token` or `BG_AGENT_TOKEN`. `agent token rotate|revoke` are owner-wallet signed and single-use.

`agent update` / `agent revoke` require `--address` (or `BG_WALLET_ADDRESS`) and use the same signer as `verify`. Because the manage challenge is single-use, a captured signature cannot be replayed against your agents. `my-blocks` and `whoami` sign nothing: they read the wallet from `--address`, `BG_WALLET_ADDRESS` or the saved config.

Legacy demo commands (`verify-demo`, `explore`, `build`, `wallet`, `profile`, `connect`, and `agent verify` / `agent start`) are still available but do NOT hit the network — they exist for offline demos of the CLI shell only.

**Deprecated:** `block-genomics market <action>` is an alias for `rentals` and behaves identically —
it lists parcel *rentals*, not the advisory third-party venue lane served at
`/api/v1/blocks/{height}/market`. It prints a deprecation notice on **stderr** and leaves stdout
byte-identical, so existing piped scripts keep working. Switch to `block-genomics rentals`; the
alias will be removed in a future major release.

## Signing

The CLI never holds private keys. It gets a BIP-322 signature from one of:

1. `--sig <bip322>` flag (one-shot).
2. `BG_SIGNATURE=<sig>` env var (one-shot).
3. `BG_SIGNATURE_CMD` env var — a shell command that reads the message on stdin and prints the signature on stdout. Plug in Sparrow, an HSM helper, a hardware wallet script, or `bip322-cli`.

Example with a bip322 CLI:

```bash
export BG_WALLET_ADDRESS=bc1p...
export BG_SIGNATURE_CMD='bip322-cli sign --address "$BG_WALLET_ADDRESS" --key ~/.wallets/key.wif'
block-genomics verify --block 840128
```

## Environment

| Env | Default | Purpose |
|---|---|---|
| `BG_API_URL` | `https://blockgenomics.io` | Base URL. Point at localhost for dev. |
| `BG_WALLET_ADDRESS` | — | Default owner address. |
| `BG_AGENT_ID` | — | Default agent id for `events` / `heartbeat`. |
| `BG_AGENT_TOKEN` | — | Per-agent API token (bearer) for `events` / `heartbeat`. |
| `BG_SIGNATURE` | — | Pre-supplied BIP-322 signature (one-shot). |
| `BG_SIGNATURE_CMD` | — | Shell command that signs stdin → prints sig on stdout. |

## Development

```bash
npm install
npm run build          # tsc → dist/
node dist/bin/bg.js --help
npm run dev -- --help  # tsx, no build step
```

Config is stored at `~/.block-genomics/config.json`. It records the last-registered agent id so you can drop the `--agent` flag on subsequent commands.

## License

MIT.
