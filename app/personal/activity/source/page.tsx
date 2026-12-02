import { headers } from 'next/headers';
import { redirect } from 'next/navigation';
import { PersonalPage } from '../../../../src/personal-candidate/personal-page';
import { ActivitySourceRevisionPage } from '../../../../src/personal-daily/activity-review/source-revision-page';
import { activitySourceLocation } from '../../../../src/personal-daily/activity-review/source-revision';
import { readPlatformPagePrincipal } from '../../../../src/platform/runtime';

export const dynamic = 'force-dynamic';
export const metadata = { title: 'LifeOS · 来源修订', robots: { index: false, follow: false } };

export default async function Page({ searchParams }: { searchParams: Promise<Parameters<typeof activitySourceLocation>[0]> }) {
  if (!await readPlatformPagePrincipal(await headers()).catch(() => null)) redirect('/login');
  const location = activitySourceLocation(await searchParams);
  return <PersonalPage title="来源修订" initialPage="overview">
    <ActivitySourceRevisionPage {...location} />
  </PersonalPage>;
}
