import { Suspense } from 'react';
import type { Metadata } from 'next';
import ChannelsPageClient from '@/components/ChannelsPageClient';
import MatchListSkeleton from '@/components/MatchListSkeleton';
import SiteHeader from '@/components/SiteHeader';
import { swizardChannels } from '@/lib/lpfEmbed';

export const metadata: Metadata = { title: 'Swizard' };

export default function SwizardPage() {
  return (
    <>
      <SiteHeader activeSection="swizard" />
      <main className="page-main">
        <Suspense fallback={<MatchListSkeleton />}>
          <ChannelsPageClient channels={swizardChannels} />
        </Suspense>
      </main>
    </>
  );
}
