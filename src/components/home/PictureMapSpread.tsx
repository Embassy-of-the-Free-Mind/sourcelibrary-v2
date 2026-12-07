import Link from 'next/link';
import Image from 'next/image';
import { ArrowRight } from 'lucide-react';

// The Picture Map, featured on the homepage the way a collection is (EditorialSpread):
// a dark band, an eyebrow, a title, one button. The picture is the map's own opening view,
// the still /gallery/map shows while it loads (#1574), so the band shows what the reader
// will get. English homepage only: the map's own page has no other language yet.
const POSTER = 'https://images.sourcelibrary.org/picture-map/v1/poster.webp';

export default function PictureMapSpread() {
  return (
    <section className="relative overflow-hidden bg-[#1a1613]">
      <div className="relative max-w-[1500px] mx-auto px-6 md:px-12 py-16 md:py-24 grid md:grid-cols-2 gap-10 md:gap-16 items-center">
        <div className="max-w-xl">
          <span className="text-xs uppercase tracking-[0.2em] text-accent-gold/80 mb-4 block">
            Featured
          </span>
          <h2 className="text-4xl md:text-5xl lg:text-6xl font-serif text-white leading-[1.1] mb-4">
            The Picture Map
          </h2>
          <p className="text-xl text-white/70 leading-relaxed mb-4 font-body">
            Every picture in the library on one map, each placed near the pictures it looks like.
          </p>
          <p className="text-base text-white/50 leading-relaxed mb-8 font-body">
            Zoom in and the points turn into the pictures themselves. Search for a serpent or a
            furnace to see where they gather.
          </p>
          <Link
            href="/gallery/map"
            className="inline-flex items-center gap-2 bg-accent-gold/90 hover:bg-accent-gold text-white px-6 py-3 rounded-lg text-sm font-medium transition-colors"
          >
            Open the Picture Map
            <ArrowRight className="w-4 h-4" />
          </Link>
        </div>

        <Link
          href="/gallery/map"
          aria-label="Open the Picture Map"
          className="relative block aspect-square w-full max-w-[560px] mx-auto md:ml-auto group"
        >
          {/* A radial mask fades the still's edges into the band, so its square never shows. */}
          <Image
            src={POSTER}
            alt=""
            fill
            sizes="(min-width: 768px) 560px, 90vw"
            quality={85}
            className="object-contain picture-map-drift"
            style={{
              maskImage: 'radial-gradient(circle at center, #000 55%, transparent 72%)',
              WebkitMaskImage: 'radial-gradient(circle at center, #000 55%, transparent 72%)',
            }}
          />
        </Link>
      </div>
    </section>
  );
}
