/**
 * What the watch page's files may do: nothing, but for scripts, styles, pictures and connections
 * of its own origin, and nobody frames it. The rehearsal's browser test lives through the built
 * page under this policy and sees no violation.
 */
export const PAGE_CSP = [
  "default-src 'none'",
  "script-src 'self'",
  "connect-src 'self'",
  // React Aria writes one rule into the page, the same every time: by its hash and no other.
  "style-src 'self' 'sha256-38RhXrc7EdReTKsOm23ZPOCUgniTUUcjky8QOOrQx6o='",
  // The page's icons are pictures written into its own script and styles.
  "img-src 'self' data:",
  "base-uri 'none'",
  "form-action 'none'",
  "frame-ancestors 'none'",
].join("; ");
