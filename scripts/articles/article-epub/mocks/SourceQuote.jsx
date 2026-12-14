export default function SourceQuote({ book, page, printedPage, src, source, original, href, children }) {
  // A /q/ shortlink is the web page's citation; in the book the quoted page itself is carried at the back, so cite it
  // by book and page (the build collects /book/<slug>?page=N links), The Household Book, 2026-12-09.
  const h = href && !href.startsWith('/q/') ? href : `/book/${book}?page=${page}`;
  return <blockquote data-book={book} data-page={page} data-src={src}>
    {original && <p><i>{original}</i></p>}
    <div>{children}</div>
    <p className="cite">— {source}, <a href={'https://sourcelibrary.org' + h}>p. {printedPage ?? page}</a></p>
  </blockquote>;
}
