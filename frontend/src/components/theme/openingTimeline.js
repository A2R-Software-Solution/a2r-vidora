// When things happen in each opening, in milliseconds from its start. Every
// layer reads these (or the matching CSS variables) so they stay in step.
//   curtain / curtainFor: the curtains start to part / how long that takes
//   title:                the greeting starts to appear
//   exit:                 everything starts to fade into the site
export const TIMELINES = {
  new_year: { curtain: 1500, curtainFor: 1100, title: 2100, exit: 4900, total: 5500 },
  message: { curtain: 300, curtainFor: 1200, title: 1200, exit: 3800, total: 4400 },
  // The lantern drops, unfolds and lights up; its light spreads, the small
  // stars light one by one, and Santa rides in.
  christmas: { drop: 150, open: 950, lamp: 1650, spread: 1950, stars: 2700, title: 2850, ride: 2700, exit: 5900, total: 6500 },
};

// { curtainFor: 1100 } becomes { "--t-curtain-for": "1100ms" }.
export const timelineVars = (timeline) => Object.fromEntries(Object.entries(timeline)
  .map(([name, ms]) => [`--t-${name.replace(/[A-Z]/g, (c) => `-${c.toLowerCase()}`)}`, `${ms}ms`]));
