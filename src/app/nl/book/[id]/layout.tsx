import ReaderPass from '@/components/reader/ReaderPass';

/**
 * Dutch book routes reuse the English pages but not the English book layout, so the
 * reader pass (v3 #1935 C3) is mounted here too: the door check covers /nl/book/ as well.
 */
export default function DutchBookLayout({ children }: { children: React.ReactNode }) {
  return (
    <>
      {children}
      <ReaderPass />
    </>
  );
}
