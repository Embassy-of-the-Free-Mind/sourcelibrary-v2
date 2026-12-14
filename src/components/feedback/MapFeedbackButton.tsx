'use client';

import FeedbackWidget from './FeedbackWidget';

/**
 * The feedback entry for the two full-screen maps (/gallery/map, /explore/book-map). The site
 * footer, where every other page keeps its feedback link, is hidden under the maps (#1574), so
 * without this a reader on a map had nowhere to say what was wrong (#1897). Same widget, same
 * /api/feedback; it records the page path, so the row says which map. Styled by `.map-feedback`
 * in public/maps/poster.css, above the map's own layer (#pm / #bm are z-index 60).
 */
export default function MapFeedbackButton() {
  return <FeedbackWidget label="Feedback" className="map-feedback" />;
}
