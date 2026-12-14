/**
 * GET /api/v1/lightning/status/[invoiceId] — Check payment status
 * 
 * Returns: { paid: boolean, state: string }
 */
import { NextResponse } from 'next/server';
import { error } from '@/lib/api-helpers';
import { checkInvoiceStatus } from '@/lib/lightning';
import { enforceRateLimit } from '@/lib/api-rate-limit';

export async function GET(
  req: Request,
  { params }: { params: Promise<{ invoiceId: string }> }
) {
  const rl = await enforceRateLimit(req, { bucket: 'v1-lightning-status-invoiceId' });
  if (rl.response) return rl.response;

  try {
    const { invoiceId } = await params;
    if (!invoiceId) {
      return NextResponse.json({ error: 'Missing invoiceId' }, { status: 400 });
    }

    const result = await checkInvoiceStatus(invoiceId);
    return NextResponse.json(result);
  } catch (e: unknown) {
    return error('Failed to check payment status', 500, { cause: e });
  }
}
