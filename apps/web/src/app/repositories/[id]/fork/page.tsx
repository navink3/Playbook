import { ForkScreen } from '../../../../features/collaboration/fork-screen';

export const metadata = { title: 'Fork' };

export default async function ForkPage({ params }: { params: Promise<{ id: string }> }) {
  return <ForkScreen id={(await params).id} />;
}
