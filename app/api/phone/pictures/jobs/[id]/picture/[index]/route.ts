/** The phone reads and drives its Tic pictures through this route; the gateway lets only this address through. It does the same as the Mac's route. */
export const runtime = 'nodejs';
export const dynamic = 'force-dynamic';
export { GET } from '@/app/app/api/pictures/jobs/[id]/picture/[index]/route';
