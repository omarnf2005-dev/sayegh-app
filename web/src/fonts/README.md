# Fonts (U-fonts, 2027-01-01)

The app's own copies of the three fonts it uses, served from `/app/assets/` with the build, instead of Google Fonts. So a slow link doesn't block the first paint on a third-party request, the fonts work offline (the service worker stores the build's assets), and the CSP allows fonts from the app itself only.

| Font | Files | Use | Licence |
|---|---|---|---|
| Tajawal 400, 500, 700, 800 | `tajawal-<weight>-<arabic\|latin>.woff2` | the Arabic interface | SIL OFL 1.1, `OFL-tajawal.txt` |
| Amiri 700 | `amiri-700-<arabic\|latin>.woff2` | the «ذَهَب» wordmark and store names | SIL OFL 1.1, `OFL-amiri.txt` |
| Noto Sans Arabic 400–800 (variable) | `noto-sans-arabic-<arabic\|latin>.woff2` | Kurdish (Sorani letters that Tajawal lacks) and the Kurdish invoice | SIL OFL 1.1, `OFL-notosansarabic.txt` |

Source: the WOFF2 files that Google Fonts serves, in its `arabic` subset (U+0600–06FF and the rest of its range, which holds the Sorani letters) and `latin` subset, unchanged. `fonts.css` has the same `unicode-range` values, with `font-display: swap`. `web/index.html` preloads `tajawal-400-arabic.woff2`, the main text weight.
