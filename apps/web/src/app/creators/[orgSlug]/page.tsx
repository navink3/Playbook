import { CreatorScreen } from '../../../features/library/screens';

export const metadata = { title: 'Author' };

export default async function CreatorPage({ params }: { params: Promise<{ orgSlug: string }> }) {
  return <CreatorScreen orgSlug={(await params).orgSlug} />;
}
