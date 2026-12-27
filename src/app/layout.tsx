import type { Metadata } from 'next';
import { htmlLang } from '@/lib/i18n';
import { requestLang } from '@/lib/i18n/server';
import './globals.css';

export const metadata: Metadata = {
  title: 'BISO THREAT TERMINAL // Bloomberg-Style Sector Threat Intelligence',
  description:
    'Sector-adaptive real-time threat intelligence terminal combining CISA KEV, NVD CVE, EPSS, Security Advisories, and Cybersecurity RSS Wire.',
};

export default async function RootLayout({ children }: Readonly<{ children: React.ReactNode }>) {
  return (
    <html lang={htmlLang(await requestLang())} className="dark">
      <body className="bg-black text-[#e6edf3] antialiased selection:bg-[#ff9900] selection:text-black">
        {children}
      </body>
    </html>
  );
}
