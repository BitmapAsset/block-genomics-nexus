import type { Metadata } from 'next';
import NotFoundContent from '@/components/NotFoundContent';

export const metadata: Metadata = {
  title: 'Not found | Block Genomics',
};

// Same as (site)/not-found: notFound() from a (viewer) page is caught here,
// inside SiteChrome's error boundary, not by the boundary as an error.
export default function ViewerNotFound() {
  return <NotFoundContent />;
}
