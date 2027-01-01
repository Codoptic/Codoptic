import { z } from 'zod';
import { BODY_LIMITS, readJsonBody } from '@/lib/security/bodyLimit';
import { disableTerminalApproval, enableTerminalApproval, terminalApprovalFile, terminalApprovalOn } from '@/lib/security/terminalApproval';

export const runtime = 'nodejs';
export const dynamic = 'force-dynamic';

const Body = z.strictObject({ on: z.boolean() });

/** Whether the switch is on. Never the secret itself: the file's text is not read here. */
export async function GET() {
  return Response.json({ on: terminalApprovalOn(terminalApprovalFile()) });
}

/**
 * Turns "Approve from the terminal and editors" on or off. Turning it on is an approval decision, so the page's nonce is
 * required (proxy.ts, approvalAuthority.ts). The response and any error carry no secret and no path.
 */
export async function POST(req: Request) {
  const read = await readJsonBody(req, BODY_LIMITS.decision);
  if (!read.ok) return read.response;
  const parsed = Body.safeParse(read.value);
  if (!parsed.success) return Response.json({ error: 'Choose on or off.' }, { status: 400 });
  const file = terminalApprovalFile();
  try {
    if (parsed.data.on) enableTerminalApproval(file);
    else disableTerminalApproval(file);
    return Response.json({ on: terminalApprovalOn(file) });
  } catch {
    return Response.json({ error: 'The setting could not be saved. Try again.' }, { status: 500 });
  }
}
