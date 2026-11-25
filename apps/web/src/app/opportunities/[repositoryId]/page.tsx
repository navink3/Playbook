import { OpportunityScreen } from '../../../features/opportunities/screens';

export const metadata = { title: 'Opportunity' };

export default async function OpportunityPage({
  params,
}: {
  params: Promise<{ repositoryId: string }>;
}) {
  const { repositoryId } = await params;
  return <OpportunityScreen repositoryId={repositoryId} />;
}
