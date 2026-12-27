import { redirect } from 'next/navigation';

/** Reports are listed under Runs, beside everything else the agent has done. */
export default function ResearchPage() {
  redirect('/runs#research');
}
