// ../workbench-core/src/brand.ts
var BRAND_NAME = "\u8BF7\u5916\u63F4";
var BRAND_DESCRIPTION = "\u4FDD\u7559\u4E3B\u7EBF\uFF0C\u9080\u8BF7\u591A\u4E2A\u667A\u80FD\u4F53\u5E76\u884C\u7ED9\u51FA\u65B9\u6848\uFF0C\u5BF9\u6BD4\u540E\u9009\u4E00\u8DEF\u7EE7\u7EED\u3002";
var BRAND_ICON_SVG = `<svg xmlns="http://www.w3.org/2000/svg" viewBox="0 0 64 64" fill="none">
  <defs>
    <linearGradient id="backup-routes" x1="3" y1="4" x2="59" y2="60" gradientUnits="userSpaceOnUse">
      <stop stop-color="#70B8FF"/>
      <stop offset="1" stop-color="#5C6FF4"/>
    </linearGradient>
    <linearGradient id="backup-choice" x1="42" y1="24" x2="61" y2="40" gradientUnits="userSpaceOnUse">
      <stop stop-color="#67DED5"/>
      <stop offset="1" stop-color="#32B8D2"/>
    </linearGradient>
  </defs>
  <path d="M25 32C34 32 31 12 42 12M25 32C34 32 31 52 42 52" stroke="url(#backup-routes)" stroke-width="3.5" stroke-linecap="round"/>
  <path d="M25 32H42" stroke="url(#backup-choice)" stroke-width="3.5" stroke-linecap="round"/>
  <path d="M10 21H18C21.866 21 25 24.134 25 28V36C25 39.866 21.866 43 18 43H14L7 48V42.326C4.635 41.202 3 38.792 3 36V28C3 24.134 6.134 21 10 21Z" fill="url(#backup-routes)"/>
  <rect x="42" y="4" width="19" height="16" rx="5" fill="url(#backup-routes)"/>
  <rect x="42" y="24" width="19" height="16" rx="5" fill="url(#backup-choice)"/>
  <rect x="42" y="44" width="19" height="16" rx="5" fill="url(#backup-routes)"/>
  <path d="M9.5 29H18.5M9.5 35H15.5M48 12H55M48 52H55" stroke="white" stroke-opacity=".95" stroke-width="2.6" stroke-linecap="round"/>
  <path d="M47.5 32L50.5 35L56 29.5" stroke="white" stroke-width="2.6" stroke-linecap="round" stroke-linejoin="round"/>
</svg>
`;
var BRAND_ICON_URL = "data:image/svg+xml;charset=utf-8," + encodeURIComponent(BRAND_ICON_SVG);

export {
  BRAND_NAME,
  BRAND_DESCRIPTION,
  BRAND_ICON_SVG,
  BRAND_ICON_URL
};
