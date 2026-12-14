/**
 * Allowlists for POST /api/analytics/event.
 *
 * These live in their own module (rather than inside the route) so a test can
 * import the REAL sets and check a caller's payload against them. The failure
 * mode they guard is silent: the route drops any prop key not listed here and
 * still answers 200, so a field added to a caller without being added here is
 * simply absent when someone queries for it weeks later — no error anywhere
 * (CLAUDE.md: "A silently-dropped field is the default failure").
 */

export const ALLOWED_EVENTS = new Set([
  'cite', 'share', 'quote_copy', 'doi_view', 'download', 'signin_view',
  // signup_start: fired when a visitor initiates sign-up from a surface, so we
  // can attribute signups by `source` (hero / signin_page / …) and `method`.
  'signup_start',
  // confirm_view / confirm_click: the two halves of the magic-link interstitial
  // at /auth/confirm. views-minus-clicks is the drop-off introduced by the
  // prefetch-safe second click; without them an unconsumed verification token
  // is indistinguishable from mail that was never opened at all.
  'confirm_view', 'confirm_click',
  // welcome_view / welcome_save / welcome_skip: the onboarding form at /welcome.
  // It shipped with no instrumentation at all, which is how it went unnoticed
  // that the interstitial never fired and the form had captured 4 profiles in
  // its lifetime (#3448). Without the view event a low completion rate and an
  // unreachable page look identical. `source` separates gate-redirected users
  // from people who navigated to /welcome themselves.
  'welcome_view', 'welcome_save', 'welcome_skip',
  // donate_click / inquiry_click: outbound handoffs to a payment page or an
  // inquiry mailto, emitted by <OutboundLink>. Every giving route on the site
  // ends at a destination we don't own and that sends nothing back, so before
  // these existed "nobody gives through /support/business" and "nobody ever
  // reaches it" were the same observation. Read them as intent, never revenue —
  // the gift lands in EFM's Stripe or NAF's DonorPerfect, not here.
  'donate_click', 'inquiry_click',
  // give_nav_click: someone pressed a control that navigates TO /give (the header
  // Support pill, the footer link). Fired at the control, not on arrival, because
  // referrers cannot recover this: /api/track deliberately collapses self-referrals
  // to 'direct', and Next's client-side navigation leaves document.referrer as the
  // ORIGINAL external referrer — so a reader who came from Google and then clicked
  // the pill is logged identically to one who typed the URL. Measured 2026-08-07,
  // /give had 7 visits (4 'direct', 3 Google) and the field could not attribute a
  // single one. Pairs with the /give pageview count (total arrivals) and
  // donate_click (actual gives) to make a three-step funnel.
  //
  // `source` names the CONTROL ('header' | 'header_mobile' | 'footer'; the
  // phone-width header button has its own value from 2026-10-29), `url` its DESTINATION —
  // they differ: the header pill goes to /give, the footer link to /support.
  // Recording only the control would silently merge two funnels with different
  // pages and different conversion odds. The year-end banner's two links send it
  // with source 'book_banner', and the note in a book's front page with
  // 'book_hero_note' or 'book_front_note' ('…_preview' for any of them on a preview link).
  'give_nav_click',
  // giving_banner_view / giving_banner_dismiss: the year-end appeal on book
  // pages (src/components/donate/GivingSeasonBanner.tsx). A view is logged once
  // per time it appears, so view → give_nav_click(source=book_banner) → donate_click
  // is its funnel, and dismissals separate "saw it, declined" from "never saw it".
  'giving_banner_view', 'giving_banner_dismiss',
  // giving_banner_held: a reader on a book page in the season (the second until 2026-11-23)
  // and the banner did not show. `reason` says which condition stopped it
  // (cookie_bar | pledged | closed_today | closed_recently), sent once per visit and reason. Added
  // 2026-11-21: in its first 19 hours the banner reached 85 of 10,407 book-page
  // addresses and nothing recorded why the rest never saw it.
  'giving_banner_held',
  // pledge_submit: a pledge was recorded from /pledge. The last step of the
  // banner's funnel since 2026-11-20, when its main button began going to /pledge:
  // giving_banner_view → give_nav_click(url=/pledge) → pledge_submit. Carries
  // `amount`, `frequency` and `variant`, never the person's name or email; those
  // are in the `pledges` collection.
  'pledge_submit',
  // give_step (#658, 2026-12-13): what happened on the give form between opening the page
  // (a pageview of /give) and leaving for a payment page (donate_click). `step` is
  // button_seen | amount | frequency | route, each sent once per page load, with the
  // choice made (`amount`, `frequency`, `channel`) and `surface`. Without it a reader who
  // never scrolled to the button and one who chose 50 and then left looked the same.
  'give_step',
  // give_thanks_view: someone reached /give/thanks, where the payment pages are asked to
  // send a donor after paying. `channel` says which one. A FLOOR and not proof of a gift:
  // donors close the tab, and anyone can open the address. The charities' own gift lists
  // are the count of money.
  'give_thanks_view',
  // web_vitals / scroll_depth: the two page measures (#804), sent by
  // src/components/analytics/PageMeasures.tsx. web_vitals is one row per page load
  // with `lcp` and `inp` in milliseconds and `cls` as a score; scroll_depth is one
  // row per leave of the homepage, a book front page or a collection page, with
  // `depth` as a percentage. Both carry `route` (a path pattern with every id
  // collapsed), `device` (phone | tablet | desktop) and `referred`. The route stores
  // NO ip and NO user agent for these two (MEASURE_EVENTS in src/lib/page-measures.ts)
  // and drops them for non-human traffic, so a row cannot be tied to a reader.
  'web_vitals', 'scroll_depth',
  // Four reader clicks nothing counted before PostHog went (#804 item 5):
  // read_book_click: "Read this book" on a book front page; `source` says which of
  //   the buttons (hero_phone | hero | front_text).
  // pane_switch: the pane picker in the phone reader; `pane` is scan | ocr | en | translit.
  // contents_open / book_search_open: the Contents and Search panels in the reader.
  // Page turns are `page_read` on /api/analytics/track, not here.
  'read_book_click', 'pane_switch', 'contents_open', 'book_search_open',
  // engaged_time (#850): how long a page was on screen and in focus, sent by
  // PageMeasures when the page is hidden or left. `path`, `route` (made on the server),
  // `ms`, `device` and the visit key; NO ip and NO user agent, human traffic only
  // (sanitizeEngaged in src/lib/page-measures.ts). A page view can have several rows:
  // sum them.
  'engaged_time',
  // code_view / code_submit / code_ok / code_fail (#1757): the six-digit sign-in code
  // on the Check-your-email card and the homepage hero (SignInCodeEntry). view = the
  // server said this address has a code and the field was shown; submit = six digits
  // were sent; ok = the code was right and the page went on to sign in; fail carries
  // `reason` (wrong | dead | limited | error). `source` is the surface, `channel` the
  // in-app browser if any. The sign-in that follows is an auth_events `code_ok` +
  // `signin` pair, written by the server. Never the code itself.
  'code_view', 'code_submit', 'code_ok', 'code_fail',
]);

// Only these prop keys are persisted; everything else is dropped.
export const ALLOWED_PROPS = new Set([
  'bookId', 'format', 'channel', 'page', 'title', 'url', 'hasDoi', 'edition', 'source', 'reason', 'method',
  // surface: which UI emitted a share (book page / gallery_image /
  // collection_anchor_bar). Share controls exist on several surfaces and until
  // #3399 two of them emitted nothing at all, so an undifferentiated `share`
  // count could not tell "nobody shares" from "that surface isn't wired up".
  'surface',
  // safe: on confirm_view/confirm_click, whether the `next` callback parameter
  // survived transit — separates "changed their mind" from "the link broke".
  'safe',
  // hasName / hasAbout / hasHelp / hasLanguage: on welcome_save, WHICH fields the
  // reader actually filled — never their contents, which live in users.profile. A
  // bare save count cannot tell "they answered everything" from "they typed a name
  // and left the two essay boxes empty", and that distinction is the whole
  // question about whether the form asks for the right things at the right time.
  //
  // ADDING A FIELD TO THE WELCOME FORM MEANS ADDING ITS FLAG HERE. A prop that is
  // not on this list is dropped silently — 200 response, no error, and the key is
  // simply absent when someone queries for it weeks later (CLAUDE.md: "A
  // silently-dropped field is the default failure").
  'hasName', 'hasAbout', 'hasHelp', 'hasLanguage',
  // locale: on donate_click/inquiry_click, which language the surface was serving.
  // /support renders in EN and ES from the same component, so without this every
  // Spanish giving click is filed under the English page and the two are
  // indistinguishable forever. `surface` + `channel` (both above) carry the rest:
  // which page emitted the click, and where it went.
  'locale',
  // amount / frequency: on donate_click from /give, what the donor selected
  // before we handed them off. This is INTENT, not revenue — the gift completes
  // in NAF's or the Embassy's system and nothing reports back, so a click at
  // amount=25 is a person who chose 25 and left our origin, never $25 received.
  // Stored because it is the only signal we will ever have about which rungs of
  // the ladder people actually reach for, and the ladder is the main lever we
  // control (see GIVE_PRESETS in src/lib/give-routes.ts).
  'amount', 'frequency',
  // variant: on giving_banner_view / giving_banner_dismiss / give_nav_click from
  // the year-end banner, WHICH of its rotating messages the reader was shown (the
  // message id in GivingSeasonBanner's MESSAGES). Without it the banner's clicks
  // are one undivided count and no message can be compared with another.
  // Also on pledge_submit and, since 2026-11-21, on donate_click: the message this
  // visit was shown before the pledge or the click on a payment link.
  'variant',
  // campaign / content: on donate_click, pledge_submit and give_step, the utm_campaign
  // and utm_content the visit arrived with: which letter, and which version of it.
  'campaign', 'content',
  // step: on give_step (see above).
  'step',
  // On web_vitals and scroll_depth (see above). `softNavs` is the number of in-site
  // navigations before the web_vitals row was sent; CLS and INP add up across them.
  'route', 'device', 'referred', 'softNavs', 'lcp', 'cls', 'inp', 'depth',
  // pane: on pane_switch, the pane the reader picked.
  'pane',
  // path / ms: on engaged_time (see above).
  'path', 'ms',
]);
