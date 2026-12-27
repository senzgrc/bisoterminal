import { buildDashboardPayload } from '@/lib/dashboard';
import { requestLang } from '@/lib/i18n/server';
import { TerminalWorkspace } from '@/components/terminal/TerminalWorkspace';

export const dynamic = 'force-dynamic';
export const runtime = 'nodejs';

export default async function HomePage() {
  const initialData = buildDashboardPayload();
  return <TerminalWorkspace initialData={initialData} initialLang={await requestLang()} />;
}
