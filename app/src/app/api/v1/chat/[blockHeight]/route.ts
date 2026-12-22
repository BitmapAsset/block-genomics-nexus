import { NextRequest } from 'next/server';
import prisma from '@/lib/prisma';
import { success, error, sanitizeString } from '@/lib/api-helpers';
import { verifySignedAction } from '@/lib/signed-action';
import { emitAgentEvent } from '@/lib/agent-events';
import { enforceRateLimit } from '@/lib/api-rate-limit';
import { INVALID_BLOCK_HEIGHT_MESSAGE, parseBlockHeight } from '@/lib/block-height';
import { authenticateSession, sessionCoversBlock, sessionTokenFromHeaders } from '@/lib/verified-sessions';
import { isLiveInboxOwner } from '@/lib/inbox-owner';

export async function GET(
  req: NextRequest,
  { params }: { params: Promise<{ blockHeight: string }> }
) {
  const rl = await enforceRateLimit(req, { bucket: 'v1-chat-blockHeight' });
  if (rl.response) return rl.response;

  try {
    const { blockHeight } = await params;
    const h = parseBlockHeight(blockHeight);
    if (h === null) return error(INVALID_BLOCK_HEIGHT_MESSAGE, 400);

    const url = new URL(req.url);
    const limit = Math.min(parseInt(url.searchParams.get('limit') || '50', 10), 200);
    const after = url.searchParams.get('after'); // ISO timestamp for polling

    const channel = url.searchParams.get('channel') || 'block';
    const validChannels = ['block', 'dm', 'global'];
    const where: Record<string, unknown> = {
      blockHeight: channel === 'global' ? undefined : h,
      channel: validChannels.includes(channel) ? channel : 'block',
    };
    // Global chat has no block filter
    if (channel === 'global') delete where.blockHeight;
    if (after) where.createdAt = { gt: new Date(after) };

    // A block's DM channel is its owner's private inbox. The owner (proved by a
    // verified session that covers this block, matches the recorded owner, and
    // holds the block on-chain now) reads all of it; any other verified wallet
    // reads only what it sent.
    const isDm = where.channel === 'dm';
    if (isDm) {
      const auth = await authenticateSession(sessionTokenFromHeaders(req.headers));
      if (!auth.ok || !auth.session) {
        return error(auth.reason ?? 'A verified session is required to read direct messages', auth.status, { expose: true });
      }
      const me = auth.session.walletAddress;
      const block = await prisma.block.findUnique({ where: { height: h }, select: { ownerAddress: true } });
      const isInboxOwner =
        block?.ownerAddress === me && sessionCoversBlock(auth.session, h) && (await isLiveInboxOwner(me, h));
      if (!isInboxOwner) where.senderAddress = me;
    }

    const messages = await prisma.chatMessage.findMany({
      where,
      orderBy: { createdAt: 'desc' },
      take: limit,
      include: {
        sender: {
          select: {
            handle: true,
            tier: true,
            resolvedTier: true,
            verified: true,
          },
        },
        reactions: {
          select: { emoji: true, wallet: true },
        },
      },
    });

    // Flatten sender data into each message
    const data = messages.reverse().map((m) => {
      const reactionMap: Record<string, { count: number; wallets: string[] }> = {};
      for (const r of m.reactions) {
        if (!reactionMap[r.emoji]) reactionMap[r.emoji] = { count: 0, wallets: [] };
        reactionMap[r.emoji].count++;
        reactionMap[r.emoji].wallets.push(r.wallet);
      }
      return {
        id: m.id,
        blockHeight: m.blockHeight,
        senderAddress: m.senderAddress,
        senderHandle: m.sender?.handle || m.senderHandle || 'anon',
        senderTier: m.sender?.tier ?? 3,
        senderResolvedTier: m.sender?.resolvedTier ?? 0,
        senderVerified: m.sender?.verified ?? false,
        text: m.text,
        type: m.type,
        mediaUrl: m.mediaUrl,
        replyToId: m.replyToId,
        createdAt: m.createdAt,
        reactions: reactionMap,
      };
    });

    return success(data, 200, isDm ? { 'Cache-Control': 'no-store' } : undefined);
  } catch (e: unknown) {
    return error(e instanceof Error ? e.message : 'Unknown error', 500);
  }
}

// Simple in-memory rate limiter: 1 msg per 2 seconds per wallet
const rateLimitMap = new Map<string, number>();

export async function POST(
  req: NextRequest,
  { params }: { params: Promise<{ blockHeight: string }> }
) {
  try {
    const { blockHeight } = await params;
    const h = parseBlockHeight(blockHeight);
    if (h === null) return error(INVALID_BLOCK_HEIGHT_MESSAGE, 400);

    const body = await req.json();
    const { senderAddress, senderHandle, text, type, channel, signature, message } = body;

    if (!senderAddress || typeof senderAddress !== 'string') return error('senderAddress is required', 400);
    if (!text || typeof text !== 'string' || !text.trim()) return error('text is required', 400);

    // One signature per message: the canonical 'chat.send' message for this
    // block and body (the text is in it), with a one-time 'chat' nonce.
    const auth = await verifySignedAction(senderAddress, message, signature, body, {
      action: 'chat.send', method: 'POST', path: `/api/v1/chat/${h}`, blockHeight: h, purpose: 'chat',
    });
    if (!auth.ok) return error(auth.error, auth.status);

    // Rate limit: 1 message per 2 seconds per wallet
    const now = Date.now();
    const lastSent = rateLimitMap.get(senderAddress) || 0;
    if (now - lastSent < 2000) {
      return error('Rate limited — wait 2 seconds between messages', 429);
    }
    rateLimitMap.set(senderAddress, now);

    // Clean up old entries periodically
    if (rateLimitMap.size > 1000) {
      const cutoff = now - 10000;
      for (const [k, v] of rateLimitMap) {
        if (v < cutoff) rateLimitMap.delete(k);
      }
    }

    const validTypes = ['text', 'image', 'gif', 'link', 'encrypted'];
    const msgType = type && validTypes.includes(type) ? type : 'text';

    const validChannels = ['block', 'dm', 'global'];
    const msgChannel = channel && validChannels.includes(channel) ? channel : 'block';

    const chatMsg = await prisma.chatMessage.create({
      data: {
        blockHeight: h,
        senderAddress,
        senderHandle: senderHandle ? sanitizeString(senderHandle, 50) : 'anon',
        text: sanitizeString(text, 2000),
        type: msgType,
        channel: msgChannel,
      },
    });

    // Fire-and-forget: notify agents on this block. DM channel maps to
    // dm_received; block/global channels are chat_message. Payload carries
    // actor + short summary + message id — no keys, no signatures.
    if (msgChannel !== 'global') {
      const eventType = msgChannel === 'dm' ? 'dm_received' : 'chat_message';
      const preview = typeof text === 'string' ? text.slice(0, 140) : '';
      void emitAgentEvent(h, eventType, {
        actor: senderAddress,
        actorHandle: senderHandle ? sanitizeString(senderHandle, 50) : 'anon',
        channel: msgChannel,
        messageId: chatMsg.id,
        summary: `${eventType === 'dm_received' ? 'DM' : 'Chat message'} from ${senderHandle || senderAddress.slice(0, 10)}: ${preview}`,
      });
    }

    return success(chatMsg, 201);
  } catch (e: unknown) {
    return error(e instanceof Error ? e.message : 'Unknown error', 500);
  }
}
