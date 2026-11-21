import { NewReleaseScreen } from '../../../../../features/repository/release-screen';

export const metadata = { title: 'Publish a release' };

export default async function NewReleasePage({ params }: { params: Promise<{ id: string }> }) {
  return <NewReleaseScreen id={(await params).id} />;
}
