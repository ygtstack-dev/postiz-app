export const dynamic = 'force-dynamic';
import { Metadata } from 'next';
import { Comments } from '@gitroom/frontend/components/comments/comments';
import { isGeneralServerSide } from '@gitroom/helpers/utils/is.general.server.side';
export const metadata: Metadata = {
  title: `${isGeneralServerSide() ? 'Postiz' : 'Gitroom'} Comments`,
  description: '',
};
export default async function Index() {
  return <Comments />;
}
