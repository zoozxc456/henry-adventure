// The explorer character (viewBox 0 0 240 240). Plain JS so scripts/og.mjs can import it too.
// Classes ex-* are animated by Explorer.astro; the OG image renders it static.
const ink = '#1e1a16';
const skin = '#f1d3b3';
const hat = '#d8b97c';
const brim = '#c9a66b';

export const EXPLORER_SVG = `
<g class="ex-trail">
  <path d="M14 222 C 40 196, 18 160, 52 138 S 70 96, 44 70" fill="none" stroke="${ink}" stroke-opacity=".35" stroke-width="2" stroke-linecap="round" stroke-dasharray="3 7"/>
  <path d="M8 216 l12 12 M20 216 l-12 12" stroke="#a4471f" stroke-width="3" stroke-linecap="round"/>
</g>
<circle cx="124" cy="122" r="98" fill="#efd9a0"/>
<path d="M44 150 C 70 132, 92 160, 120 146 S 176 128, 204 146" fill="none" stroke="${ink}" stroke-opacity=".1" stroke-width="2"/>
<path d="M54 178 C 82 162, 106 186, 132 174 S 182 160, 200 174" fill="none" stroke="${ink}" stroke-opacity=".1" stroke-width="2"/>

<!-- body -->
<path d="M44 240 C 48 198, 80 180, 124 178 C 168 180, 200 198, 204 240 Z" fill="#cdb184" stroke="${ink}" stroke-width="2.5" stroke-linejoin="round"/>
<path d="M92 196 L84 240 M156 196 L164 240" stroke="#8a6a3e" stroke-width="7" stroke-linecap="round"/>
<path d="M112 160 L112 182 Q124 190 136 182 L136 160 Z" fill="${skin}" stroke="${ink}" stroke-width="2.5" stroke-linejoin="round"/>
<path d="M102 178 Q124 196 146 178 L124 208 Z" fill="#1f5c8f" stroke="${ink}" stroke-width="2.5" stroke-linejoin="round"/>
<path d="M118 196 l-6 14 M130 196 l6 14" stroke="#1f5c8f" stroke-width="5" stroke-linecap="round"/>

<!-- head -->
<circle cx="89" cy="134" r="8" fill="${skin}" stroke="${ink}" stroke-width="2.5"/>
<circle cx="159" cy="134" r="8" fill="${skin}" stroke="${ink}" stroke-width="2.5"/>
<ellipse cx="124" cy="130" rx="35" ry="39" fill="${skin}" stroke="${ink}" stroke-width="2.5"/>
<path d="M90 116 Q92 102 104 98 L100 122 Z M158 116 Q156 102 144 98 L148 122 Z" fill="#3b2a20"/>
<ellipse cx="101" cy="149" rx="6" ry="3.5" fill="#e8a48a" opacity=".55"/>
<ellipse cx="147" cy="149" rx="6" ry="3.5" fill="#e8a48a" opacity=".55"/>
<path d="M101 117 Q109 112 117 116 M131 116 Q139 112 147 117" fill="none" stroke="${ink}" stroke-width="2.5" stroke-linecap="round"/>
<g fill="#fffdf8" fill-opacity=".35" stroke="${ink}" stroke-width="2.2">
  <circle cx="109" cy="132" r="11"/><circle cx="139" cy="132" r="11"/>
</g>
<g class="ex-eyes"><circle cx="109" cy="133" r="2.8" fill="${ink}"/><circle cx="139" cy="133" r="2.8" fill="${ink}"/></g>
<path d="M120 132 Q124 128 128 132 M98 130 L89 127 M150 130 L159 127" fill="none" stroke="${ink}" stroke-width="2.2" stroke-linecap="round"/>
<path d="M124 137 Q121 145 125 147" fill="none" stroke="${ink}" stroke-width="2" stroke-linecap="round"/>
<path d="M113 154 Q124 163 135 154" fill="none" stroke="${ink}" stroke-width="2.5" stroke-linecap="round"/>

<!-- pith helmet -->
<g class="ex-hat">
  <ellipse cx="124" cy="101" rx="64" ry="13" fill="${brim}" stroke="${ink}" stroke-width="2.5"/>
  <path d="M80 101 C 80 60, 168 60, 168 101 Z" fill="${hat}" stroke="${ink}" stroke-width="2.5" stroke-linejoin="round"/>
  <path d="M82 92 C 104 98, 144 98, 166 92 L167 100 C 144 106, 104 106, 81 100 Z" fill="#a4471f" stroke="${ink}" stroke-width="2" stroke-linejoin="round"/>
  <path d="M60 101 A 64 13 0 0 0 188 101" fill="${brim}" stroke="${ink}" stroke-width="2.5"/>
  <circle cx="124" cy="66" r="4" fill="${brim}" stroke="${ink}" stroke-width="2"/>
  <path d="M98 82 Q105 72 117 69" fill="none" stroke="#fffdf8" stroke-opacity=".7" stroke-width="3.5" stroke-linecap="round"/>
</g>

<!-- compass -->
<g transform="translate(200 196)">
  <circle r="24" fill="#fffdf8" stroke="${ink}" stroke-width="2.5"/>
  <circle r="17" fill="none" stroke="${ink}" stroke-opacity=".2" stroke-width="1.5"/>
  <path d="M0 -21 v4 M0 21 v-4 M-21 0 h4 M21 0 h-4" stroke="${ink}" stroke-width="2" stroke-linecap="round"/>
  <g class="ex-needle">
    <path d="M0 -15 L4.5 0 L-4.5 0 Z" fill="#a4471f"/>
    <path d="M0 15 L4.5 0 L-4.5 0 Z" fill="#5c544a"/>
    <circle r="2.2" fill="${ink}"/>
  </g>
</g>`;
