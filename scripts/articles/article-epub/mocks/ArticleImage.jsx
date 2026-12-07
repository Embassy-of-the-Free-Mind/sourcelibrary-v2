// The site's ArticleImage goes through next/image, which cannot render outside Next: in the book it is a plain
// picture (build.ts fetches and recompresses it like any other). Site-relative paths are read from public/.
export default function ArticleImage({ src, alt }) {
  const img = src.startsWith('/') ? `file://${process.env.PUBLIC_DIR}${src}` : src;
  return <img src={img} alt={alt} />;
}
