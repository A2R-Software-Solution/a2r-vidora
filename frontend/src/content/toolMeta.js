// Search titles and descriptions for the tool pages. `seoTitle` is the full <title>;
// `label` is the short name used in breadcrumbs and llms.txt.
export const reelsMeta = {
  label: "Create Reel",
  seoTitle: "YouTube to Shorts AI – Turn Long Videos into Captioned Reels | Vidora AI",
  description: "Turn a long YouTube video into short vertical clips with captions. Paste a link, pick a suggested moment, and get a Short or Reel ready to post. Free credits when you sign up.",
};

export const analyzeMeta = {
  label: "Analyze Video",
  seoTitle: "Chat with YouTube Videos – AI Summary & Timestamped Answers | Vidora AI",
  description: "Paste a YouTube link to get an AI summary, then ask questions about the video. Every answer links to the moment it was said. Free credits when you sign up.",
};

export const pdfEditorMeta = {
  label: "PDF Editor",
  seoTitle: "Free PDF Editor – Edit Text, Sign, Merge & Reorder Pages | Vidora AI",
  description: "Edit a PDF in your browser: change its text, add new text in any language, draw or sign, highlight, add images, and rotate, delete, reorder or merge pages. Free, and your file is not uploaded.",
};

// noindex and not prerendered until PDF chat is open to everyone.
export const pdfChatMeta = {
  label: "PDF Chat",
  description: "Open a PDF, get a summary, and ask questions in English, Hindi or Hinglish. Answers link to the page they come from.",
  noindex: true,
};

// A personal page: not prerendered, and kept out of search, the sitemap and llms.txt.
export const libraryMeta = {
  label: "My Library",
  description: "Your analyzed videos and reels in Vidora AI.",
  noindex: true,
};
