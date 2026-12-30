/** The phone reads Tic's files through this route; the gateway lets only this address through. It serves the same files as the Mac's route. */
export const runtime = 'nodejs';
export const dynamic = 'force-dynamic';
export { GET } from '@/app/api/tic/files/route';
