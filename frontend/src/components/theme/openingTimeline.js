// When things happen in each opening, in milliseconds from its start. Every
// layer reads these (or the matching CSS variables) so they stay in step.
//   curtain / curtainFor: the curtains start to part / how long that takes
//   title:                the greeting starts to appear
//   exit:                 everything starts to fade into the site
export const TIMELINES = {
  new_year: { curtain: 1500, curtainFor: 1100, title: 2100, exit: 4900, total: 5500 },
  christmas: { curtain: 300, curtainFor: 1300, title: 2000, exit: 4900, total: 5500 },
  message: { curtain: 300, curtainFor: 1200, title: 1200, exit: 3800, total: 4400 },
};

export const timelineVars = (t) => ({
  "--t-curtain": `${t.curtain}ms`, "--t-curtain-for": `${t.curtainFor}ms`,
  "--t-title": `${t.title}ms`, "--t-exit": `${t.exit}ms`, "--t-total": `${t.total}ms`,
});
