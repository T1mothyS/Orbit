// Only fixed vector shapes enter the SVG. No source markup, URLs or fonts.
export function modelCover(title: string, bleed = false) {
  if (!/模型|权重|多模态|大语言|神经网络|推理模型|LLM|GPT/i.test(title)) return null;
  const layers = [[100,180,260],[60,140,220,300],[100,180,260]];
  const mesh = layers.map((ys,i) => ys.map(y => {
    const x = 94 + i*100;
    return (layers[i+1] ?? []).map(n => `<path d="M${x} ${y}L${x+100} ${n}"/>`).join('');
  }).join('')).join('');
  const nodes = layers.map((ys,i) => ys.map(y =>
    `<circle cx="${94+i*100}" cy="${y}" r="11" fill="${i===1?'#fb6937':'#1748ab'}"/>`).join('')).join('');
  const matrix = Array.from({length:30},(_,i) =>
    `<rect x="${722+i%6*25}" y="${125+Math.floor(i/6)*25}" width="18" height="18" rx="4" fill="${['#bad5ff','#3670d6','#173d99','#ff763f','#669ef5'][i*i%7%5]}"/>`).join('');
  const height = bleed ? 1000 : 360;
  return `<svg xmlns="http://www.w3.org/2000/svg" width="1000" height="${height}" viewBox="0 0 1000 ${height}">
    <defs><pattern id="p" width="32" height="32" patternUnits="userSpaceOnUse"><path d="M32 0H0V32" fill="none" stroke="#ffffff" stroke-opacity=".65"/></pattern></defs>
    <rect width="1000" height="${height}" fill="#d6e7fb"/><rect width="1000" height="${height}" fill="url(#p)"/>
    <g transform="translate(0 ${(height-360)/2})"><circle cx="500" cy="180" r="156" fill="#fff"/><circle cx="500" cy="180" r="142" fill="#ff7842"/>
    <g stroke="#255299" stroke-width="2" fill="none">${mesh}<path d="M294 100L370 180H708M294 260L370 180M294 180H370"/></g>${nodes}
    <g stroke="#153c92" stroke-width="3" stroke-linejoin="round">
    ${[42,21,0].map((dy,i)=>`<path transform="translate(0 ${dy})" d="M334 159L500 61L666 159L500 257Z" fill="${['#142f72','#3970cd','#649fff'][i]}"/>`).join('')}
    <path fill="#153c92" d="M384 159L500 90L616 159L500 228Z"/>
    <g transform="rotate(-7 792 180)"><rect x="708" y="97" width="192" height="193" rx="14" fill="#194296"/>
    <rect x="697" y="84" width="192" height="193" rx="14" fill="white"/></g></g>
    <path d="M500 121V182M477 161L500 184L523 161" fill="none" stroke="white" stroke-width="10" stroke-linecap="round" stroke-linejoin="round"/>
    <g transform="rotate(-7 792 180)">${matrix}</g></g></svg>`;
}
