// Renders public/og-default.png (1200x630). Run: node scripts/og.mjs
import sharp from 'sharp';
import { EXPLORER_SVG } from '../src/lib/explorer.js';
const svg = `<svg xmlns="http://www.w3.org/2000/svg" width="1200" height="630">
  <defs><pattern id="d" width="22" height="22" patternUnits="userSpaceOnUse"><circle cx="1" cy="1" r="1.2" fill="#17261f" fill-opacity=".12"/></pattern></defs>
  <rect width="1200" height="630" fill="#e6e9d8"/><rect width="1200" height="630" fill="url(#d)"/>
  <rect x="60" y="60" width="1080" height="510" rx="36" fill="#f6f5ea" stroke="#17261f" stroke-opacity=".1"/>
  <line x1="130" y1="60" x2="130" y2="570" stroke="#1f5c8f" stroke-opacity=".25"/>
  <rect x="170" y="130" width="64" height="64" rx="16" fill="#17261f"/>
  <g transform="translate(170 130) scale(2.667)"><path d="M6.2 14 C6.2 6.8 17.8 6.8 17.8 14 Z" fill="#d8b97c"/><path d="M6.3 12.2 C9.5 13.3 14.5 13.3 17.7 12.2 L17.8 13.8 C14.5 14.9 9.5 14.9 6.2 13.8 Z" fill="#c8743f"/><ellipse cx="12" cy="14.6" rx="9.6" ry="2.4" fill="#d8b97c"/><circle cx="12" cy="7.3" r="1" fill="#d8b97c"/></g>
  <g transform="translate(822 212) scale(1.38)">${EXPLORER_SVG}</g>
  <text x="170" y="318" font-family="Georgia, 'Times New Roman', serif" font-weight="700" font-size="64" fill="#17261f">Henry’s Adventure</text>
  <path d="M174 342 C 300 330, 460 352, 580 340 S 670 334, 700 340" fill="none" stroke="#1f5c8f" stroke-width="7" stroke-linecap="round"/>
  <text x="170" y="430" font-family="Menlo, monospace" font-size="30" fill="#2f6b4f">// expedition log: code smells · k8s</text>
  <text x="170" y="490" font-family="Menlo, monospace" font-size="26" fill="#4b5a50">blog.henry-chiang.com</text>
</svg>`;
await sharp(Buffer.from(svg)).png().toFile('public/og-default.png');
console.log('wrote public/og-default.png');
